package stats

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/pocketbase/pocketbase/core"
	"github.com/pocketbase/pocketbase/tools/router"
	"github.com/pocketbase/pocketbase/tools/subscriptions"
)

// Config is set from the command line.
type Config struct {
	EventsAddr    string   // listen for devices dialling in; "" disables
	EventsConnect []string // dial a device's listener through adb forward
	EventsToken   string
	ImportDirs    []string
	ScanInterval  time.Duration
	PullInterval  time.Duration // how often devices imported from before are imported again; 0 turns it off
	WebDir        string        // files here override the embedded site's
	ADB           string        // adb for importing from devices; "" looks for one
	DeviceStorage string        // the app's storage root on the device
	Version       string        // this build's, for WebDir's override.json
	Starter       StarterHook   // the service starter's page and routes; nil without --starter
	GlobalURL     string        // the global stats site Contribute sends to; "" turns it off
	CompanionURL  string        // GAP Companion's server, for publishing to the player's account; "" turns it off
}

// StarterHook mounts the service starter (internal/starter) beside the stats
// site. It supplies the adb, so the stats site does not download its own, and
// restarts onto updates through quiet.
type StarterHook interface {
	Mount(se *core.ServeEvent, puller *Puller, quiet *Quiet)
}

// Realtime topics the page subscribes to through PocketBase's /api/realtime.
const (
	TopicDevices = "ts/devices"
	TopicRounds  = "ts/rounds"
	TopicImports = "ts/imports"
	// TopicPublish is in publish.go, TopicGlobal in global.go.
)

// Register wires the tables, the listener, the importer, the routes and the
// site (see SiteFS) into app. The Quiet it returns says when a restart would
// cut nothing short; it knows the site's work once the app serves.
func Register(app core.App, cfg *Config, embedded fs.FS) *Quiet {
	var (
		events   *Events
		importer *Importer
		stop     = make(chan struct{})
		quiet    = &Quiet{}
	)

	app.OnBootstrap().BindFunc(func(e *core.BootstrapEvent) error {
		if err := e.Next(); err != nil {
			return err
		}
		return migrate(e.App)
	})

	app.OnServe().BindFunc(func(se *core.ServeEvent) error {
		// No superuser prompt on first run: the site needs no login, and the
		// admin UI stays reachable through `tsum-stats superuser upsert`.
		se.InstallerFunc = nil
		se.Router.BindFunc(quiet.track)

		bc := newBroadcaster(se.App, stop)
		events = NewEvents(se.App, cfg.EventsToken,
			func(d []Device) { bc.send(TopicDevices, d) },
			func(r Round) { bc.send(TopicRounds, r) })
		quiet.Add(events.roundUnderway)
		if cfg.EventsAddr != "" {
			l, err := events.Listen(cfg.EventsAddr)
			if err != nil {
				return err
			}
			se.App.Logger().Info("Listening for script events", "addr", l.Addr().String())
			if !IsLoopback(cfg.EventsAddr) && cfg.EventsToken == "" {
				log.Printf("Script events are accepted from any device on the network at %s; --events-token asks them for a shared word", cfg.EventsAddr)
			}
			se.App.OnTerminate().BindFunc(func(e *core.TerminateEvent) error {
				l.Close()
				return e.Next()
			})
		}
		se.App.OnTerminate().BindFunc(func(e *core.TerminateEvent) error {
			// Hang up on the devices too, so they dial whatever runs next.
			events.Close()
			return e.Next()
		})
		for _, addr := range cfg.EventsConnect {
			go events.Dial(addr, stop)
		}

		// Files pulled from devices go to the first --import-dir, else to one beside the database.
		dirs := append(append([]string{}, cfg.ImportDirs...), DefaultImportDirs()...)
		pullDest := filepath.Join(se.App.DataDir(), "collected")
		if len(cfg.ImportDirs) > 0 {
			pullDest = cfg.ImportDirs[0]
		} else {
			dirs = append(dirs, pullDest)
		}
		importer = NewImporter(se.App, dirs, func(r ImportResult) { bc.send(TopicImports, r) })
		puller := NewPuller(cfg.ADB, cfg.DeviceStorage, pullDest, importer)
		go importer.Run(cfg.ScanInterval, stop)
		if cfg.Starter != nil {
			cfg.Starter.Mount(se, puller, quiet)
		} else if puller.ADB() == "" {
			go puller.InstallADB(filepath.Join(se.App.DataDir(), "adb"))
		}
		se.App.OnTerminate().BindFunc(func(e *core.TerminateEvent) error {
			close(stop)
			return e.Next()
		})

		// After the starter has had its say on which adb.
		go puller.Run(cfg.PullInterval, stop)

		site, overlay, err := SiteFS(embedded, cfg.WebDir, cfg.Version)
		if err != nil {
			return fmt.Errorf("--web-dir: %w", err)
		}
		publisher := NewPublisher(se.App.DataDir(), site, se.App.DB, cfg.Version,
			func(st PublishState) { bc.send(TopicPublish, st) })
		quiet.Add(publisher.publishing)
		contributor := NewContributor(se.App.DataDir(), cfg.GlobalURL, CatalogMedalTsums(embedded), se.App.DB, cfg.Version,
			func(st GlobalState) { bc.send(TopicGlobal, st) })
		go contributor.Run(stop)
		companion := NewCompanionPublisher(se.App.DataDir(), cfg.CompanionURL, embedded, se.App.DB, cfg.Version,
			func(st CompanionState) { bc.send(TopicCompanion, st) })
		quiet.Add(companion.publishing)
		go companion.Run(stop)
		registerRoutes(se, events, importer, puller, publisher, contributor, companion, overlay, embedded, cfg)
		se.Router.GET("/{path...}", serveSite(site))
		return se.Next()
	})
	return quiet
}

func registerRoutes(se *core.ServeEvent, events *Events, importer *Importer, puller *Puller, publisher *Publisher, contributor *Contributor, companion *CompanionPublisher, overlay *Overlay, embedded fs.FS, cfg *Config) {
	g := se.Router.Group("/api/stats")

	// The Theme menu: built-in themes, plus the player's in --web-dir/themes.
	g.GET("/themes", func(e *core.RequestEvent) error {
		if overlay != nil {
			return e.JSON(http.StatusOK, overlay.Themes())
		}
		return e.JSON(http.StatusOK, Themes(embedded))
	})

	// A Tsum's portrait, for a copied card's picture (art.go).
	art := NewArt()
	g.GET("/art/{id}", func(e *core.RequestEvent) error {
		art.Serve(e.Response, e.Request.PathValue("id"))
		return nil
	})

	g.GET("/rounds", func(e *core.RequestEvent) error {
		q := e.Request.URL.Query()
		page, _ := strconv.Atoi(q.Get("page"))
		perPage, _ := strconv.Atoi(q.Get("perPage"))
		rows, err := RoundsPage(e.App.DB(), ParseFilter(q), q.Get("sort"), page, perPage)
		if err != nil {
			return e.InternalServerError("", err)
		}
		return e.JSON(http.StatusOK, map[string]any{"items": rows, "page": max(page, 1)})
	})

	g.GET("/summary", func(e *core.RequestEvent) error {
		q := e.Request.URL.Query()
		tz, _ := strconv.Atoi(q.Get("tz"))
		s, err := Summarize(e.App.DB(), ParseFilter(q), tz)
		if err != nil {
			return e.InternalServerError("", err)
		}
		return e.JSON(http.StatusOK, s)
	})

	g.GET("/tsum", func(e *core.RequestEvent) error {
		q := e.Request.URL.Query()
		tsum := strings.TrimSpace(q.Get("id"))
		if tsum == "" {
			return e.BadRequestError("id is required", nil)
		}
		tz, _ := strconv.Atoi(q.Get("tz"))
		d, err := DescribeTsum(e.App.DB(), ParseFilter(q), tsum, tz, intCell(q.Get("target")), intCell(q.Get("top")))
		if err != nil {
			return e.InternalServerError("", err)
		}
		return e.JSON(http.StatusOK, d)
	})

	g.GET("/health", func(e *core.RequestEvent) error {
		h, err := DescribeHealth(e.App.DB(), ParseFilter(e.Request.URL.Query()))
		if err != nil {
			return e.InternalServerError("", err)
		}
		return e.JSON(http.StatusOK, h)
	})

	g.GET("/tsums", func(e *core.RequestEvent) error {
		t, err := PlayedTsums(e.App.DB())
		if err != nil {
			return e.InternalServerError("", err)
		}
		return e.JSON(http.StatusOK, t)
	})

	g.GET("/skill-types", func(e *core.RequestEvent) error {
		s, err := PlayedSkillTypes(e.App.DB())
		if err != nil {
			return e.InternalServerError("", err)
		}
		return e.JSON(http.StatusOK, s)
	})

	g.GET("/play-settings", func(e *core.RequestEvent) error {
		s, err := PlayedPlaySettings(e.App.DB())
		if err != nil {
			return e.InternalServerError("", err)
		}
		return e.JSON(http.StatusOK, s)
	})

	g.GET("/skill-levels", func(e *core.RequestEvent) error {
		s, err := PlayedSkillLevels(e.App.DB(), e.Request.URL.Query().Get("levels") == "recorded")
		if err != nil {
			return e.InternalServerError("", err)
		}
		return e.JSON(http.StatusOK, s)
	})

	// The runs of rounds counted at another skill level than recorded, and why (skillfix.go).
	g.GET("/skill-fixes", func(e *core.RequestEvent) error {
		s, err := SkillFixes(e.App.DB(), strings.TrimSpace(e.Request.URL.Query().Get("tsum")))
		if err != nil {
			return e.InternalServerError("", err)
		}
		return e.JSON(http.StatusOK, s)
	})

	// The game accounts the Tsum Lists show, and which one each stretch of rounds was played on (accounts.go).
	g.GET("/accounts", func(e *core.RequestEvent) error {
		a, err := DescribeAccounts(e.App.DB())
		if err != nil {
			return e.InternalServerError("", err)
		}
		return e.JSON(http.StatusOK, a)
	})
	// The player's answer for one stretch: a list of the account, "" for not known, null to forget it.
	g.POST("/accounts/link", func(e *core.RequestEvent) error {
		var body struct {
			Build  string  `json:"build"`
			Device string  `json:"device"`
			Tag    string  `json:"tag"`
			List   *string `json:"list"`
		}
		if err := e.BindBody(&body); err != nil {
			return e.BadRequestError("Expected the stretch and the list.", err)
		}
		if err := LinkAccount(e.App.DB(), body.Build, body.Device, body.Tag, body.List); err != nil {
			return e.InternalServerError("", err)
		}
		a, err := DescribeAccounts(e.App.DB())
		if err != nil {
			return e.InternalServerError("", err)
		}
		return e.JSON(http.StatusOK, a)
	}).BindFunc(sameOrigin)

	g.GET("/round-devices", func(e *core.RequestEvent) error {
		d, err := PlayedDevices(e.App.DB())
		if err != nil {
			return e.InternalServerError("", err)
		}
		return e.JSON(http.StatusOK, d)
	})

	g.GET("/owned", func(e *core.RequestEvent) error {
		build := e.Request.URL.Query().Get("build")
		if build != "jp" {
			build = "global"
		}
		l, err := LatestTsumList(e.App.DB(), build, e.Request.URL.Query().Get("device"))
		if err != nil {
			return e.InternalServerError("", err)
		}
		return e.JSON(http.StatusOK, map[string]any{"list": l})
	})

	// Every Tsum list one device sent for a build, oldest first: the Catalog's skill progress.
	g.GET("/owned-history", func(e *core.RequestEvent) error {
		build := e.Request.URL.Query().Get("build")
		if build != "jp" {
			build = "global"
		}
		h, err := TsumListHistory(e.App.DB(), build, e.Request.URL.Query().Get("device"))
		if err != nil {
			return e.InternalServerError("", err)
		}
		return e.JSON(http.StatusOK, h)
	})

	// Which devices have a Tsum list, and for which build: the Catalog's picker.
	g.GET("/owned-sources", func(e *core.RequestEvent) error {
		s, err := TsumListSources(e.App.DB())
		if err != nil {
			return e.InternalServerError("", err)
		}
		return e.JSON(http.StatusOK, s)
	})

	g.GET("/devices", func(e *core.RequestEvent) error {
		return e.JSON(http.StatusOK, events.Devices())
	})

	g.GET("/status", func(e *core.RequestEvent) error {
		var rounds int64
		_ = e.App.DB().NewQuery("SELECT COUNT(*) FROM ts_rounds").Row(&rounds)
		status := map[string]any{
			"rounds": rounds, "importDirs": importer.Dirs(), "version": cfg.Version,
			"eventsAddr": cfg.EventsAddr, "eventsConnect": cfg.EventsConnect, "token": cfg.EventsToken != "",
			"eventsLoopback": IsLoopback(cfg.EventsAddr), "lanAddrs": LANAddrs(), "adb": puller.ADB() != "",
		}
		if overlay != nil {
			status["override"] = overlay.State()
		}
		return e.JSON(http.StatusOK, status)
	})

	g.POST("/rescan", func(e *core.RequestEvent) error {
		return e.JSON(http.StatusOK, importer.Scan())
	}).BindFunc(sameOrigin)

	// Devices adb can see, for Help's "Import from devices".
	g.GET("/adb/devices", func(e *core.RequestEvent) error {
		list, err := puller.Devices(e.Request.Context())
		if err != nil {
			return e.JSON(http.StatusOK, map[string]any{"adb": puller.ADB(), "devices": []ADBDevice{}, "error": err.Error()})
		}
		return e.JSON(http.StatusOK, map[string]any{"adb": puller.ADB(), "devices": list})
	})

	g.POST("/adb/import", func(e *core.RequestEvent) error {
		var body struct {
			Serials []string `json:"serials"`
		}
		if err := e.BindBody(&body); err != nil || len(body.Serials) == 0 {
			return e.BadRequestError("Choose at least one device.", err)
		}
		res, err := puller.Pull(e.Request.Context(), body.Serials)
		if errors.Is(err, ErrPullBusy) {
			return e.JSON(http.StatusConflict, map[string]any{"message": "An import is already running."})
		}
		if err != nil {
			return e.BadRequestError(err.Error(), err)
		}
		return e.JSON(http.StatusOK, map[string]any{"devices": res})
	}).BindFunc(sameOrigin)

	// Share: publish a snapshot to the player's GitHub Pages (publish.go).
	g.GET("/publish", func(e *core.RequestEvent) error {
		return e.JSON(http.StatusOK, publisher.State())
	})
	g.POST("/publish/check", func(e *core.RequestEvent) error {
		return e.JSON(http.StatusOK, publisher.Check())
	})
	g.POST("/publish/token", func(e *core.RequestEvent) error {
		var body struct {
			Token string `json:"token"`
		}
		if err := e.BindBody(&body); err != nil {
			return e.BadRequestError("Expected the token.", err)
		}
		if err := publisher.SaveToken(body.Token); err != nil {
			return e.BadRequestError(err.Error(), err)
		}
		return e.JSON(http.StatusOK, publisher.State())
	}).BindFunc(sameOrigin)
	g.POST("/publish/logout", func(e *core.RequestEvent) error {
		if err := publisher.Logout(); err != nil {
			return e.BadRequestError(err.Error(), err)
		}
		return e.JSON(http.StatusOK, publisher.State())
	}).BindFunc(sameOrigin)
	g.POST("/publish/run", func(e *core.RequestEvent) error {
		var body PublishOptions
		if err := e.BindBody(&body); err != nil {
			return e.BadRequestError("Expected the publish options.", err)
		}
		if err := publisher.Run(body); err != nil {
			return e.BadRequestError(err.Error(), err)
		}
		return e.JSON(http.StatusOK, publisher.State())
	}).BindFunc(sameOrigin)

	// GAP Companion: link this computer and publish the stats' data to the player's account (companion.go).
	g.GET("/companion", func(e *core.RequestEvent) error {
		return e.JSON(http.StatusOK, companion.State())
	})
	// Asks Companion how many share links the page has, before a change of choices turns them off.
	g.GET("/companion/links", func(e *core.RequestEvent) error {
		return e.JSON(http.StatusOK, map[string]int{"shared": companion.Links()})
	})
	g.POST("/companion/link", func(e *core.RequestEvent) error {
		if err := companion.Link(); err != nil {
			return e.BadRequestError(err.Error(), err)
		}
		return e.JSON(http.StatusOK, companion.State())
	}).BindFunc(sameOrigin)
	g.POST("/companion/cancel", func(e *core.RequestEvent) error {
		companion.Cancel()
		return e.JSON(http.StatusOK, companion.State())
	}).BindFunc(sameOrigin)
	g.POST("/companion/publish", func(e *core.RequestEvent) error {
		companion.Wake()
		return e.JSON(http.StatusOK, companion.State())
	}).BindFunc(sameOrigin)
	g.POST("/companion/unlink", func(e *core.RequestEvent) error {
		if err := companion.Unlink(); err != nil {
			return e.BadRequestError(err.Error(), err)
		}
		return e.JSON(http.StatusOK, companion.State())
	}).BindFunc(sameOrigin)
	g.POST("/companion/options", func(e *core.RequestEvent) error {
		var body CompanionOptions
		if err := e.BindBody(&body); err != nil {
			return e.BadRequestError("Expected the publish options.", err)
		}
		if err := companion.SetOptions(body); err != nil {
			return e.BadRequestError(err.Error(), err)
		}
		return e.JSON(http.StatusOK, companion.State())
	}).BindFunc(sameOrigin)

	registerGlobalRoutes(g, contributor)

	g.POST("/import", func(e *core.RequestEvent) error {
		if err := e.Request.ParseMultipartForm(32 << 20); err != nil {
			return e.BadRequestError("Expected a multipart upload.", err)
		}
		var total ImportResult
		for _, fh := range e.Request.MultipartForm.File["files"] {
			f, err := fh.Open()
			if err != nil {
				total.Errors = append(total.Errors, err.Error())
				continue
			}
			res, err := importer.Import(fh.Filename, f)
			f.Close()
			if err != nil {
				total.Errors = append(total.Errors, err.Error())
				continue
			}
			total.Files += res.Files
			total.Rounds += res.Rounds
			total.Lists += res.Lists
		}
		return e.JSON(http.StatusOK, total)
	}).BindFunc(sameOrigin)
}

// registerGlobalRoutes is Contribute: sending rounds to the global stats site (global.go).
func registerGlobalRoutes(g *router.RouterGroup[*core.RequestEvent], contributor *Contributor) {
	// The global site's published files, for the page's own global engine (globaldata.go).
	data := NewGlobalData(contributor.url)
	g.GET("/global-data/{name...}", func(e *core.RequestEvent) error {
		status, body, err := data.Get(e.Request.PathValue("name"), e.Request.URL.Query().Get("fresh") == "1")
		if err != nil {
			return e.Error(http.StatusBadGateway, "the global site could not be reached", err)
		}
		if status != http.StatusOK {
			return e.NoContent(status)
		}
		return e.Blob(http.StatusOK, "application/json", body)
	})
	// Opening the dialog counts the waiting rounds afresh.
	g.GET("/global", func(e *core.RequestEvent) error {
		return e.JSON(http.StatusOK, contributor.Refresh())
	})
	g.POST("/global/join", func(e *core.RequestEvent) error {
		if err := contributor.Join(); err != nil {
			return e.BadRequestError(err.Error(), err)
		}
		return e.JSON(http.StatusOK, contributor.State())
	}).BindFunc(sameOrigin)
	g.POST("/global/run", func(e *core.RequestEvent) error {
		if err := contributor.UploadNow(); err != nil {
			return e.BadRequestError(err.Error(), err)
		}
		return e.JSON(http.StatusOK, contributor.State())
	}).BindFunc(sameOrigin)
	g.POST("/global/leave", func(e *core.RequestEvent) error {
		var body struct {
			Unlink bool `json:"unlink"`
		}
		if err := e.BindBody(&body); err != nil {
			return e.BadRequestError("Expected {\"unlink\": true or false}.", err)
		}
		if err := contributor.Leave(body.Unlink); err != nil {
			return e.BadRequestError(err.Error(), err)
		}
		return e.JSON(http.StatusOK, contributor.State())
	}).BindFunc(sameOrigin)

	// The preset gallery (presets.go): the site takes these only with the key kept here.
	g.GET("/global/presets", func(e *core.RequestEvent) error {
		list, err := contributor.MyPresets()
		if err != nil {
			return e.JSON(galleryError(err))
		}
		return e.JSON(http.StatusOK, map[string]any{"presets": list})
	})
	g.POST("/global/presets", func(e *core.RequestEvent) error {
		var body PresetSubmit
		if err := e.BindBody(&body); err != nil || body.Code == "" {
			return e.JSON(http.StatusBadRequest, map[string]string{"code": "bad-code"})
		}
		id, err := contributor.SubmitPreset(body)
		if err != nil {
			return e.JSON(galleryError(err))
		}
		return e.JSON(http.StatusOK, map[string]int64{"id": id})
	}).BindFunc(sameOrigin)
	g.POST("/global/presets/delete", func(e *core.RequestEvent) error {
		var body struct {
			ID int64 `json:"id"`
		}
		if err := e.BindBody(&body); err != nil || body.ID <= 0 {
			return e.JSON(http.StatusBadRequest, map[string]string{"code": "bad-request"})
		}
		if err := contributor.DeletePreset(body.ID); err != nil {
			return e.JSON(galleryError(err))
		}
		return e.JSON(http.StatusOK, map[string]bool{"ok": true})
	}).BindFunc(sameOrigin)
}

// sameOrigin refuses a write sent by another site's page in this browser.
// PocketBase allows any CORS origin, and a form post needs no preflight.
func sameOrigin(e *core.RequestEvent) error {
	origin := e.Request.Header.Get("Origin")
	if origin == "" {
		return e.Next()
	}
	u, err := url.Parse(origin)
	if err != nil || !strings.EqualFold(u.Host, e.Request.Host) {
		return e.ForbiddenError("Cross-origin request refused.", nil)
	}
	return e.Next()
}

// broadcaster sends realtime messages from one goroutine, so a device's event
// reader never waits on a browser. PocketBase's Send blocks until the page's
// stream takes the message, and a stream to a sleeping PC can stall for minutes.
type broadcaster struct {
	app   core.App
	queue chan subscriptions.Message
}

const (
	broadcastQueue = 256
	// A page that has not taken a message in this long is dropped; its
	// EventSource reconnects if it is still there.
	broadcastTimeout = 2 * time.Second
)

func newBroadcaster(app core.App, stop <-chan struct{}) *broadcaster {
	b := &broadcaster{app: app, queue: make(chan subscriptions.Message, broadcastQueue)}
	go b.run(stop)
	return b
}

func (b *broadcaster) send(topic string, v any) {
	data, err := json.Marshal(v)
	if err != nil {
		return
	}
	select {
	case b.queue <- subscriptions.Message{Name: topic, Data: data}:
	default:
		b.app.Logger().Warn("Realtime queue full, dropped a message", slog.String("topic", topic))
	}
}

func (b *broadcaster) run(stop <-chan struct{}) {
	for {
		select {
		case <-stop:
			return
		case msg := <-b.queue:
			for _, c := range b.app.SubscriptionsBroker().Clients() {
				if c.IsDiscarded() || !c.HasSubscription(msg.Name) {
					continue
				}
				if !deliver(c, msg) {
					b.app.SubscriptionsBroker().Unregister(c.Id())
				}
			}
		}
	}
}

// deliver is Send with a time limit. False means the page is not reading.
func deliver(c subscriptions.Client, msg subscriptions.Message) (ok bool) {
	// The channel is closed when the page disconnects mid-send.
	defer func() {
		if recover() != nil {
			ok = true
		}
	}()
	t := time.NewTimer(broadcastTimeout)
	defer t.Stop()
	select {
	case c.Channel() <- msg:
		return true
	case <-t.C:
		return false
	}
}

// IsLoopback reports whether addr binds only this machine.
func IsLoopback(addr string) bool {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return false
	}
	ip := net.ParseIP(host)
	return host == "localhost" || (ip != nil && ip.IsLoopback())
}

// LANAddrs is this computer's IPv4 addresses on the network, for the Help
// page: a phone or another PC dials one of these. Loopback and link-local
// (169.254.x) are left out, since no other device can reach them.
func LANAddrs() []string {
	addrs := []string{}
	ifaces, _ := net.Interfaces()
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		list, _ := iface.Addrs()
		for _, a := range list {
			n, ok := a.(*net.IPNet)
			if ok && n.IP.To4() != nil && !n.IP.IsLoopback() && !n.IP.IsLinkLocalUnicast() {
				addrs = append(addrs, n.IP.String())
			}
		}
	}
	return addrs
}
