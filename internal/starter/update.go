package starter

import (
	"log"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/pocketbase/pocketbase/core"
	"github.com/pocketbase/pocketbase/tools/router"

	"github.com/TsumTsumScripts/tsum-stats/internal/stats"
)

// Updater is how the page updates the program serving it. main supplies it,
// since only main knows the pin address and its own binary.
type Updater struct {
	Latest func() (string, error)                // the newest published version
	Apply  func(logf func(string)) (bool, error) // replaces the binary when newer
	// The exit status the launcher answers by starting the program again; 0
	// when nothing waits for it, and the player restarts it by hand.
	RestartCode int
}

// How often the running program looks for newer versions by itself.
const updateEvery = time.Hour

// UpdateState is what the page shows about one of the two updates.
type UpdateState struct {
	Current    string `json:"current"`
	Latest     string `json:"latest,omitempty"`
	Available  bool   `json:"available"`
	Error      string `json:"error,omitempty"`
	Disabled   bool   `json:"disabled"`   // nothing to update from
	CanRestart bool   `json:"canRestart"` // the launcher starts the new version
	Installed  bool   `json:"installed"`  // in place; takes effect on a restart
}

// Updates is GET /api/starter/update: tsum-stats, the bundle's scripts, and
// when they were last checked.
type Updates struct {
	Stats   UpdateState `json:"stats"`
	Starter UpdateState `json:"starter"`
	Checked string      `json:"checked,omitempty"` // RFC 3339
	Boot    string      `json:"boot"`              // this process; a restart changes it
	// Auto: updates are looked for every updateEvery and put in by themselves
	// (autoUpdate). Waiting is why the restart onto them has not happened yet.
	Auto    bool   `json:"auto"`
	Waiting string `json:"waiting,omitempty"`
}

// Tells the page a restarted starter from the one it asked to restart.
var boot = strconv.FormatInt(time.Now().UnixNano(), 36)

type updates struct {
	mu       sync.Mutex
	u        *Updater
	stats    UpdateState
	starter  UpdateState
	checked  string
	auto     bool   // autoUpdate is running
	waiting  string // why autoUpdate has not restarted yet
	applying sync.Mutex
	exitCode int // set once an update asked the launcher for a restart
}

// SetUpdater turns on updating tsum-stats from the page. Call it before serving.
func (s *Starter) SetUpdater(u Updater) { s.upd.u = &u }

// RestartCode is the exit status to leave with: non-zero once an update asked
// for a restart.
func (s *Starter) RestartCode() int {
	s.upd.mu.Lock()
	defer s.upd.mu.Unlock()
	return s.upd.exitCode
}

// The exit status the launcher answers by starting itself again, scripts and
// all (GAP_STARTER_RELOAD_CODE); 0 for a launcher that cannot.
func reloadCode() int {
	n, _ := strconv.Atoi(os.Getenv("GAP_STARTER_RELOAD_CODE"))
	return n
}

func (s *Starter) updateState() Updates {
	s.upd.mu.Lock()
	defer s.upd.mu.Unlock()
	st := s.upd.stats
	st.Current = s.version
	st.Disabled = s.upd.u == nil
	st.CanRestart = s.upd.u != nil && s.upd.u.RestartCode != 0
	bs := s.upd.starter
	bs.Current, _ = s.bundleVersion()
	bs.Disabled = !s.bundleUpdatable()
	bs.CanRestart = reloadCode() != 0
	return Updates{Stats: st, Starter: bs, Checked: s.upd.checked, Boot: boot, Auto: s.upd.auto, Waiting: s.upd.waiting}
}

// checkUpdates asks both pins for their newest version and remembers the answers.
func (s *Starter) checkUpdates() Updates {
	var statsLatest, starterLatest string
	var statsErr, starterErr error
	var wg sync.WaitGroup
	if s.upd.u != nil {
		wg.Add(1)
		go func() { defer wg.Done(); statsLatest, statsErr = s.upd.u.Latest() }()
	}
	if s.bundleUpdatable() {
		wg.Add(1)
		go func() { defer wg.Done(); starterLatest, starterErr = s.latestBundle() }()
	}
	wg.Wait()
	current, _ := s.bundleVersion()

	s.upd.mu.Lock()
	s.upd.checked = time.Now().UTC().Format(time.RFC3339)
	note := func(st *UpdateState, latest, current string, err error) {
		if err != nil {
			st.Error = err.Error()
			return
		}
		st.Error, st.Latest = "", latest
		st.Available = !st.Installed && newerVersion(latest, current)
	}
	if s.upd.u != nil {
		note(&s.upd.stats, statsLatest, s.version, statsErr)
	}
	if s.bundleUpdatable() {
		note(&s.upd.starter, starterLatest, current, starterErr)
	}
	s.upd.mu.Unlock()
	return s.updateState()
}

// newerVersion reports whether dotted version a is newer than b; a missing
// part counts as 0.
func newerVersion(a, b string) bool {
	as, bs := strings.Split(a, "."), strings.Split(b, ".")
	for i := 0; i < len(as) || i < len(bs); i++ {
		var x, y int
		if i < len(as) {
			x, _ = strconv.Atoi(as[i])
		}
		if i < len(bs) {
			y, _ = strconv.Atoi(bs[i])
		}
		if x != y {
			return x > y
		}
	}
	return false
}

// autoUpdate looks for updates every updateEvery and puts them in by itself.
// A newer tsum-stats is installed at once: the new binary waits on disk while
// this process runs on. The bundle's scripts are downloaded and unpacked ahead,
// but moved in only together with the restart, since the running program
// pushes them to devices. The restart waits until nothing would be cut short
// (stats.Quiet), and what is left to do then takes moments; the launcher then
// starts the new versions and the page reloads onto them. With no launcher
// that restarts the program, the new tsum-stats is used from the next start
// and the scripts wait for the page's button, as before.
func (s *Starter) autoUpdate(server *http.Server) {
	for {
		next := time.Now().Add(updateEvery)
		s.checkUpdates()
		s.installStats()
		scripts := s.stageScripts()
		if !s.restartPending(scripts != nil) {
			s.noteWaiting("")
		} else if s.quiet.Hold(next, s.noteWaiting) {
			if code := s.installForRestart(scripts); code != 0 {
				s.upd.mu.Lock()
				s.upd.exitCode = code
				s.upd.mu.Unlock()
				log.Print("Restarting the starter on the new version ...")
				stats.StopServing(server)
				return
			}
			s.quiet.Release()
		}
		s.discardScripts(scripts)
		time.Sleep(time.Until(next))
	}
}

func (s *Starter) noteWaiting(why string) {
	s.upd.mu.Lock()
	defer s.upd.mu.Unlock()
	s.upd.waiting = why
}

// installStats puts a newer tsum-stats on disk as soon as one is out.
func (s *Starter) installStats() {
	s.upd.mu.Lock()
	want := s.upd.u != nil && s.upd.stats.Available
	s.upd.mu.Unlock()
	if !want || !s.upd.applying.TryLock() {
		return
	}
	defer s.upd.applying.Unlock()
	done, err := s.upd.u.Apply(func(line string) { log.Print(line) })
	s.upd.mu.Lock()
	defer s.upd.mu.Unlock()
	if err != nil {
		s.upd.stats.Error = "the update failed (tried again within the hour): " + err.Error()
		log.Printf("The tsum-stats update failed and is tried again within the hour: %v", err)
		return
	}
	if done {
		s.upd.stats.Installed, s.upd.stats.Available = true, false
	}
}

// stageScripts downloads and unpacks newer bundle scripts ahead of the restart
// that moves them in, when a launcher will restart onto them; nil otherwise.
func (s *Starter) stageScripts() *stagedBundle {
	s.upd.mu.Lock()
	want := reloadCode() != 0 && s.upd.starter.Available
	s.upd.mu.Unlock()
	if !want || !s.upd.applying.TryLock() {
		return nil
	}
	defer s.upd.applying.Unlock()
	st, err := s.stageBundle(func(line string) { log.Print(line) })
	if err != nil {
		s.upd.mu.Lock()
		s.upd.starter.Error = "the update failed (tried again within the hour): " + err.Error()
		s.upd.mu.Unlock()
		log.Printf("The starter update failed and is tried again within the hour: %v", err)
	}
	return st
}

// discardScripts removes scripts staged for a restart that did not come,
// unless the page's own update is using the staging folder.
func (s *Starter) discardScripts(st *stagedBundle) {
	if st == nil || !s.upd.applying.TryLock() {
		return
	}
	defer s.upd.applying.Unlock()
	os.RemoveAll(st.dir)
}

// restartPending: an update waits for a restart the launcher can do.
// scripts: newer bundle scripts are staged.
func (s *Starter) restartPending(scripts bool) bool {
	s.upd.mu.Lock()
	defer s.upd.mu.Unlock()
	statsReady := s.upd.u != nil && s.upd.u.RestartCode != 0 && s.upd.stats.Installed
	return statsReady || (scripts && reloadCode() != 0)
}

// installForRestart runs under the Hold: it moves staged scripts in and
// returns the exit status that has the launcher start what is new; 0 when
// there is nothing to restart onto.
func (s *Starter) installForRestart(scripts *stagedBundle) int {
	if !s.upd.applying.TryLock() {
		return 0 // the page's own update is running
	}
	defer s.upd.applying.Unlock()
	s.upd.mu.Lock()
	code := 0
	if s.upd.u != nil && s.upd.stats.Installed {
		code = s.upd.u.RestartCode
	}
	s.upd.mu.Unlock()
	if scripts != nil && reloadCode() != 0 {
		err := s.commitBundle(scripts, func(line string) { log.Print(line) })
		s.upd.mu.Lock()
		if err != nil {
			s.upd.starter.Error = "the update failed (tried again within the hour): " + err.Error()
			log.Printf("The starter update failed and is tried again within the hour: %v", err)
		} else {
			s.upd.starter.Installed, s.upd.starter.Available = true, false
			code = reloadCode()
		}
		s.upd.mu.Unlock()
	}
	return code
}

// mountUpdates adds /api/starter/update{,/check,/apply,/starter} and the
// background updates.
func (s *Starter) mountUpdates(se *core.ServeEvent, g *router.RouterGroup[*core.RequestEvent]) {
	server := se.Server
	if os.Getenv("TSUM_STATS_NO_UPDATE") == "" && (s.upd.u != nil || s.bundleUpdatable()) {
		s.upd.auto = true
		go s.autoUpdate(server)
	}

	g.GET("/update", func(e *core.RequestEvent) error {
		return e.JSON(http.StatusOK, s.updateState())
	})

	g.POST("/update/check", func(e *core.RequestEvent) error {
		return e.JSON(http.StatusOK, s.checkUpdates())
	})

	// Installs an update, then, when the launcher waits for it, stops serving
	// so the launcher starts the new one. The page reloads once it answers.
	apply := func(e *core.RequestEvent, what string, state *UpdateState, code int,
		run func(logf func(string)) (bool, error)) error {
		if !s.upd.applying.TryLock() {
			return e.JSON(http.StatusConflict, map[string]any{"message": "An update is already running."})
		}
		defer s.upd.applying.Unlock()
		restart := false
		err := stream(e, func(logf func(string)) Result {
			done, err := run(logf)
			if err != nil {
				return Result{Msg: "The update failed: " + err.Error() + ". Nothing was changed."}
			}
			if !done {
				return Result{OK: true, Msg: "The " + what + " is already the newest version."}
			}
			s.upd.mu.Lock()
			state.Installed, state.Available = true, false
			restart = code != 0
			if restart {
				s.upd.exitCode = code
			}
			s.upd.mu.Unlock()
			if restart {
				return Result{OK: true, Restart: true, Msg: "Updated. Restarting the starter with the new version ..."}
			}
			return Result{OK: true, Msg: "Updated. Close this window's terminal and start the starter again to use it."}
		})
		if restart {
			go stats.StopServing(server)
		}
		return err
	}

	g.POST("/update/apply", func(e *core.RequestEvent) error {
		if s.upd.u == nil {
			return e.BadRequestError("This build cannot update itself.", nil)
		}
		return apply(e, "tsum-stats", &s.upd.stats, s.upd.u.RestartCode, s.upd.u.Apply)
	})

	// Restarts onto a tsum-stats already installed now, rather than at the
	// quiet moment autoUpdate waits for.
	g.POST("/update/restart", func(e *core.RequestEvent) error {
		s.upd.mu.Lock()
		ok := s.upd.u != nil && s.upd.u.RestartCode != 0 && s.upd.stats.Installed
		if ok {
			s.upd.exitCode = s.upd.u.RestartCode
		}
		s.upd.mu.Unlock()
		if !ok {
			return e.BadRequestError("No installed update is waiting for a restart.", nil)
		}
		go stats.StopServing(server)
		return e.JSON(http.StatusOK, map[string]any{"ok": true})
	})

	g.POST("/update/starter", func(e *core.RequestEvent) error {
		if !s.bundleUpdatable() {
			return e.BadRequestError("This copy of the starter has no update address.", nil)
		}
		return apply(e, "starter", &s.upd.starter, reloadCode(), s.applyBundle)
	})
}
