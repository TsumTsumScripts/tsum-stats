package stats

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/pocketbase/dbx"
)

// CompanionPublisher keeps a private copy of the player's stats in their GAP Companion account.
// This computer links once with a code the player confirms in Companion; after that it uploads
// the snapshot's data files (snapshot.go, DataOnly) whenever the stats change. Companion shows
// them in the stats viewer on the global site (`vite build --mode companion`), opened from
// Companion's Pages, and to anyone the player sends a share link from there. The server side is
// gap-companion's docs/PAGES.md.

// TopicCompanion carries the publisher's state to the page as it changes.
const TopicCompanion = "ts/companion"

// DefaultCompanionURL is GAP Companion's server (and its dashboard, where /link?code= is).
const DefaultCompanionURL = "https://companion.gapapp.app"

const (
	companionClient = "tsum-stats" // PAGE_VIEWERS key on the server
	companionName   = "Tsum Tsum Stats"
	companionTitle  = "Tsum Tsum Stats"
)

// Phases of CompanionState.
const (
	CompanionIdle       = "idle"
	CompanionLinking    = "linking"
	CompanionPublishing = "publishing"
	CompanionDone       = "done"
	CompanionFailed     = "error"
)

// CompanionState is what the page shows. It never holds the credential.
type CompanionState struct {
	Available bool `json:"available"` // a server is set (--companion-url)
	Linked    bool `json:"linked"`
	// While linking: the code to type in GAP Companion, a link that fills it in, and until when.
	Code      string `json:"code,omitempty"`
	LinkURL   string `json:"linkUrl,omitempty"`
	CodeUntil string `json:"codeUntil,omitempty"`

	Phase   string `json:"phase"`
	Message string `json:"message,omitempty"`
	Error   string `json:"error,omitempty"`

	// The choices, kept between publishes.
	Devices    string `json:"devices"`
	Collection bool   `json:"collection"`

	// How often it publishes by itself, for the page to say: within AfterMin minutes once the stats
	// stop changing (the rest plus one look), and every BusyMin minutes while they keep changing.
	AfterMin int `json:"afterMin"`
	BusyMin  int `json:"busyMin"`

	// Share links the page has in GAP Companion, as last heard (Links asks again). A change of
	// choices turns them off, so the page warns first.
	Shared int `json:"shared"`

	// The last publish.
	PublishedAt string `json:"publishedAt,omitempty"`
	Bytes       int64  `json:"bytes,omitempty"`
	Rounds      int    `json:"rounds,omitempty"`
}

// companionSaved is companion.json in the data folder: the link and the choices.
type companionSaved struct {
	Server      string `json:"server,omitempty"` // the server the link belongs to
	AppID       string `json:"appId,omitempty"`
	Credential  string `json:"credential,omitempty"`
	Devices     string `json:"devices,omitempty"`
	NoOwned     bool   `json:"noCollection,omitempty"`
	PublishedAt string `json:"publishedAt,omitempty"`
	Bytes       int64  `json:"bytes,omitempty"`
	Rounds      int    `json:"rounds,omitempty"`
}

// CompanionPublisher holds the link and the publish that may be running.
type CompanionPublisher struct {
	file    string
	server  string
	site    fs.FS // the built-in site: only its theme list goes, the viewer has the files
	db      func() dbx.Builder
	version string
	notify  func(CompanionState)
	http    *http.Client
	now     func() time.Time
	// Run's clock: how often it looks for changes, how long the stats must rest before a publish,
	// the shortest time between two publishes it starts itself (each costs GAP Companion writes),
	// how often it publishes while rounds keep coming, and the daily check for anything else.
	tick, settle, minGap, hourly, daily time.Duration
	pollMin                     time.Duration // the shortest wait between polls while linking

	mu        sync.Mutex
	saved     companionSaved
	state     CompanionState
	busy      bool // a publish is running
	linkGen   int  // counts link starts and cancels, so an old poll stops
	wake      chan struct{}
	seenFP    string    // the stats' fingerprint at the last look
	changedAt time.Time // when it last changed
	sentFP    string    // what the last good publish was of
	tried     time.Time // the last publish attempt
	shared    int       // the page's share links, as GAP Companion last said
}

// NewCompanionPublisher reads any saved link from dataDir. server "" turns it off. site is the
// built-in site, for the manifest's theme list (not --web-dir's: the viewer has only these).
func NewCompanionPublisher(dataDir, server string, site fs.FS, db func() dbx.Builder, version string, notify func(CompanionState)) *CompanionPublisher {
	c := &CompanionPublisher{
		file: filepath.Join(dataDir, "companion.json"), server: strings.TrimRight(server, "/"), site: site, db: db, version: version, notify: notify,
		http: &http.Client{Timeout: 2 * time.Minute}, now: time.Now,
		tick: 5 * time.Minute, settle: 5 * time.Minute, minGap: 15 * time.Minute, hourly: time.Hour, daily: 24 * time.Hour, pollMin: time.Second,
		wake: make(chan struct{}, 1),
	}
	if data, err := os.ReadFile(c.file); err == nil {
		_ = json.Unmarshal(data, &c.saved)
	}
	// A link to another server (a test --companion-url) is not this one's.
	if c.saved.Server != "" && c.saved.Server != c.server {
		c.saved.AppID, c.saved.Credential = "", ""
	}
	c.state = CompanionState{Phase: CompanionIdle}
	return c
}

// publishing is why a restart now would cut a publish short (Quiet), or "".
func (c *CompanionPublisher) publishing() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.busy {
		return "a GAP Companion publish is running"
	}
	return ""
}

// view fills the state from what is saved. The caller holds the lock.
func (c *CompanionPublisher) view() CompanionState {
	s := c.state
	s.Available = c.server != ""
	s.Linked = c.saved.Credential != ""
	s.Devices = cmpOr(c.saved.Devices, DevicesAnonymous)
	s.Collection = !c.saved.NoOwned
	s.PublishedAt, s.Bytes, s.Rounds = c.saved.PublishedAt, c.saved.Bytes, c.saved.Rounds
	s.AfterMin, s.BusyMin = int((max(c.settle, c.minGap)+c.tick)/time.Minute), int(c.hourly/time.Minute)
	s.Shared = c.shared
	return s
}

// State is what the page shows now.
func (c *CompanionPublisher) State() CompanionState {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.view()
}

// set changes the state and tells the page. The caller holds the lock.
func (c *CompanionPublisher) set(f func(*CompanionState)) {
	f(&c.state)
	if c.notify != nil {
		go c.notify(c.view())
	}
}

// persist writes companion.json with only the owner able to read it: it holds the credential.
func (c *CompanionPublisher) persist() error {
	c.saved.Server = c.server
	data, _ := json.MarshalIndent(c.saved, "", "  ")
	tmp := c.file + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, c.file)
}

// --- Linking ---

// Link asks the server for a code the player confirms in GAP Companion, then waits for it.
func (c *CompanionPublisher) Link() error {
	c.mu.Lock()
	if c.server == "" {
		c.mu.Unlock()
		return errors.New("GAP Companion is turned off (--companion-url)")
	}
	if c.saved.Credential != "" {
		c.mu.Unlock()
		return errors.New("already linked to GAP Companion")
	}
	c.linkGen++
	gen := c.linkGen
	c.set(func(s *CompanionState) {
		*s = CompanionState{Phase: CompanionLinking, Message: "Asking GAP Companion for a code"}
	})
	c.mu.Unlock()

	var start struct {
		Code      string `json:"code"`
		PollToken string `json:"pollToken"`
		Interval  int    `json:"interval"`
		ExpiresIn int    `json:"expiresIn"`
	}
	body, _ := json.Marshal(map[string]string{"name": companionName, "client": companionClient})
	if err := c.call(context.Background(), http.MethodPost, "/v1/apps/link/start", "", "application/json", body, &start); err != nil {
		c.mu.Lock()
		defer c.mu.Unlock()
		if gen == c.linkGen {
			c.set(func(s *CompanionState) { *s = CompanionState{Phase: CompanionFailed, Error: "Couldn't get a code: " + err.Error()} })
		}
		return err
	}
	until := c.now().Add(time.Duration(start.ExpiresIn) * time.Second)
	c.mu.Lock()
	if gen == c.linkGen {
		c.set(func(s *CompanionState) {
			*s = CompanionState{Phase: CompanionLinking, Code: start.Code, LinkURL: c.server + "/link?code=" + url.QueryEscape(start.Code),
				CodeUntil: until.UTC().Format(time.RFC3339), Message: "Type the code in GAP Companion: Devices → Link a device"}
		})
	}
	c.mu.Unlock()
	go c.poll(gen, start.PollToken, max(time.Duration(start.Interval)*time.Second, c.pollMin), until)
	return nil
}

// poll waits for the player to confirm the code, until it expires or Cancel.
func (c *CompanionPublisher) poll(gen int, token string, every time.Duration, until time.Time) {
	body, _ := json.Marshal(map[string]string{"pollToken": token})
	for c.now().Before(until) {
		time.Sleep(every)
		c.mu.Lock()
		stale := gen != c.linkGen
		c.mu.Unlock()
		if stale {
			return
		}
		var got struct {
			Status     string `json:"status"`
			AppID      string `json:"appId"`
			Credential string `json:"credential"`
		}
		err := c.call(context.Background(), http.MethodPost, "/v1/pair/poll", "", "application/json", body, &got)
		var ce *CompanionError
		if errors.As(err, &ce) && ce.Status == http.StatusGone {
			break
		}
		if err != nil || got.Status != "linked" || got.Credential == "" {
			continue // pending, or a network blip: ask again
		}
		c.mu.Lock()
		if gen == c.linkGen {
			c.saved.AppID, c.saved.Credential = got.AppID, got.Credential
			_ = c.persist()
			c.sentFP = ""
			c.set(func(s *CompanionState) { *s = CompanionState{Phase: CompanionDone, Message: "Linked. Publishing your stats"} })
		}
		c.mu.Unlock()
		c.Wake()
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if gen == c.linkGen && c.saved.Credential == "" {
		c.set(func(s *CompanionState) { *s = CompanionState{Phase: CompanionFailed, Error: "The code expired. Start again for a new one."} })
	}
}

// Cancel stops a link that is waiting for its code.
func (c *CompanionPublisher) Cancel() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.linkGen++
	c.set(func(s *CompanionState) { *s = CompanionState{Phase: CompanionIdle} })
}

// Unlink removes this computer's link, on the server too (its page and files go with it).
// Offline, it forgets the link here and says to remove it in GAP Companion too.
func (c *CompanionPublisher) Unlink() error {
	c.mu.Lock()
	if c.busy {
		c.mu.Unlock()
		return errors.New("a publish is running; try again when it ends")
	}
	cred := c.saved.Credential
	c.mu.Unlock()
	if cred == "" {
		return nil
	}
	err := c.call(context.Background(), http.MethodDelete, "/v1/app", cred, "", nil, nil)
	var ce *CompanionError
	gone := err == nil || (errors.As(err, &ce) && (ce.Code == "revoked" || ce.Status == http.StatusNotFound))
	c.mu.Lock()
	defer c.mu.Unlock()
	c.forget()
	if !gone {
		c.set(func(s *CompanionState) {
			*s = CompanionState{Phase: CompanionFailed, Error: "Unlinked here, but GAP Companion couldn't be reached: remove it there too, under Account → Linked apps."}
		})
		return nil
	}
	c.set(func(s *CompanionState) { *s = CompanionState{Phase: CompanionIdle, Message: "Unlinked"} })
	return nil
}

// forget drops the link. The caller holds the lock.
func (c *CompanionPublisher) forget() {
	c.saved.AppID, c.saved.Credential = "", ""
	c.saved.PublishedAt, c.saved.Bytes, c.saved.Rounds = "", 0, 0
	c.sentFP = ""
	_ = c.persist()
}

// CompanionOptions are the player's choices for what is published.
type CompanionOptions struct {
	Devices    string `json:"devices"`
	Collection bool   `json:"collection"`
}

// SetOptions keeps the choices and publishes with them.
func (c *CompanionPublisher) SetOptions(o CompanionOptions) error {
	if o.Devices != DevicesAnonymous && o.Devices != DevicesKeep && o.Devices != DevicesHide {
		return errors.New("unknown device setting")
	}
	c.mu.Lock()
	c.saved.Devices, c.saved.NoOwned = o.Devices, !o.Collection
	_ = c.persist()
	c.set(func(*CompanionState) {})
	c.mu.Unlock()
	c.Wake()
	return nil
}

// --- Publishing ---

// Wake publishes now (Publish now, a new link, new choices).
func (c *CompanionPublisher) Wake() {
	select {
	case c.wake <- struct{}{}:
	default:
	}
}

// Run looks for changes every tick and publishes: once the stats have rested `settle` (and at least
// `minGap` after its last publish), hourly
// while rounds keep coming, daily anyway (it costs nothing when nothing changed), or when woken.
// It returns when stop closes.
func (c *CompanionPublisher) Run(stop <-chan struct{}) {
	t := time.NewTicker(c.tick)
	defer t.Stop()
	for {
		select {
		case <-stop:
			return
		case <-c.wake:
			c.check(true)
		case <-t.C:
			c.check(false)
		}
	}
}

// check publishes when it is due (see Run).
func (c *CompanionPublisher) check(force bool) {
	c.mu.Lock()
	linked := c.saved.Credential != ""
	c.mu.Unlock()
	if !linked {
		return
	}
	fp, err := c.fingerprint()
	if err != nil {
		return
	}
	now := c.now()
	c.mu.Lock()
	if fp != c.seenFP {
		c.seenFP, c.changedAt = fp, now
	}
	changed := fp != c.sentFP
	due := force ||
		// minGap less half a tick: the last try was stamped a little after its tick's look.
		(changed && now.Sub(c.changedAt) >= c.settle && now.Sub(c.tried) >= c.minGap-c.tick/2) ||
		(changed && now.Sub(c.tried) >= c.hourly) ||
		now.Sub(c.tried) >= c.daily
	c.mu.Unlock()
	if due {
		c.publish(fp)
	}
}

// fingerprint changes whenever a publish would: rounds, their corrected skill levels, Tsum Lists
// and the choices. Cheap enough to take every few minutes.
func (c *CompanionPublisher) fingerprint() (string, error) {
	var r struct {
		N    int     `db:"n"`
		Last string  `db:"last"`
		Eff  float64 `db:"eff"`
	}
	if err := c.db().NewQuery("SELECT COUNT(*) AS n, IFNULL(MAX(played_at), '') AS last, IFNULL(SUM(skill_eff), 0) AS eff FROM ts_rounds").One(&r); err != nil {
		return "", err
	}
	var l struct {
		N    int    `db:"n"`
		Last string `db:"last"`
	}
	if err := c.db().NewQuery("SELECT COUNT(*) AS n, IFNULL(MAX(imported_at), '') AS last FROM ts_tsum_lists").One(&l); err != nil {
		return "", err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return fmt.Sprintf("%d|%s|%g|%d|%s|%s|%t", r.N, r.Last, r.Eff, l.N, l.Last, c.saved.Devices, c.saved.NoOwned), nil
}

// companionFile is one data file, gzip, ready to upload.
type companionFile struct {
	gz  []byte
	sha string // sha256 of gz, hex
}

// publish exports, uploads what the server lacks and commits the page.
func (c *CompanionPublisher) publish(fp string) {
	c.mu.Lock()
	if c.busy || c.saved.Credential == "" {
		c.mu.Unlock()
		return
	}
	c.busy = true
	c.tried = c.now()
	cred := c.saved.Credential
	o := SnapshotOptions{Devices: cmpOr(c.saved.Devices, DevicesAnonymous), NoOwned: c.saved.NoOwned, Version: c.version, DataOnly: true}
	c.set(func(s *CompanionState) { *s = CompanionState{Phase: CompanionPublishing, Message: "Collecting your stats"} })
	c.mu.Unlock()

	res, err := c.upload(cred, o)
	c.mu.Lock()
	defer c.mu.Unlock()
	c.busy = false
	var ce *CompanionError
	switch {
	case err == nil:
		c.sentFP = fp
		if res.sent {
			c.saved.PublishedAt, c.saved.Bytes, c.saved.Rounds = c.now().UTC().Format(time.RFC3339), res.bytes, res.rounds
			_ = c.persist()
		}
		c.set(func(s *CompanionState) {
			*s = CompanionState{Phase: CompanionDone, Message: map[bool]string{true: "Published", false: "Up to date"}[res.sent]}
		})
	case errors.As(err, &ce) && ce.Code == "revoked":
		c.forget()
		c.set(func(s *CompanionState) {
			*s = CompanionState{Phase: CompanionFailed, Error: "This computer was unlinked in GAP Companion. Link it again to keep publishing."}
		})
	default:
		c.set(func(s *CompanionState) { *s = CompanionState{Phase: CompanionFailed, Error: companionWords(err)} })
	}
}

type uploadResult struct {
	sent   bool // false: the server already had exactly this
	bytes  int64
	rounds int
}

func (c *CompanionPublisher) upload(cred string, o SnapshotOptions) (uploadResult, error) {
	var out uploadResult
	dir, err := os.MkdirTemp("", "tsum-stats-companion-")
	if err != nil {
		return out, err
	}
	defer os.RemoveAll(dir)
	exp, err := ExportSnapshot(c.db(), c.site, dir, o)
	if err != nil {
		return out, err
	}
	out.rounds = exp.Rounds
	files, err := companionFiles(filepath.Join(dir, filepath.FromSlash(SnapshotDir)))
	if err != nil {
		return out, err
	}
	for _, f := range files {
		out.bytes += int64(len(f.gz))
	}

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Minute)
	defer cancel()
	var page struct {
		Files      map[string]string `json:"files"`
		About      *[]string         `json:"about"` // nil: a server from before share links
		Shared     int               `json:"shared"`
		Credential string            `json:"credential"`
	}
	if err := c.call(ctx, http.MethodGet, "/v1/app/page", cred, "", nil, &page); err != nil {
		return out, err
	}
	cred = c.renew(cred, page.Credential)
	c.noteShared(page.Shared)
	about := companionAbout(o)
	// New words alone are a commit too (the blobs are all there): Companion shows them, and turns
	// the share links off, which showed the page as the old words said. A server too old to know
	// them answers none: nothing new to send it.
	newAbout := page.About != nil && !slices.Equal(about, *page.About)
	if sameData(files, page.Files) && !newAbout {
		return out, nil
	}
	have := map[string]bool{}
	for _, sha := range page.Files {
		have[sha] = true
	}
	names := make([]string, 0, len(files))
	for n := range files {
		names = append(names, n)
	}
	sort.Strings(names)
	c.progress("Uploading to GAP Companion")
	for _, n := range names {
		if f := files[n]; !have[f.sha] {
			if err := c.call(ctx, http.MethodPut, "/v1/app/page/blobs/"+f.sha, cred, "application/gzip", f.gz, nil); err != nil {
				return out, err
			}
			have[f.sha] = true
		}
	}
	shas := map[string]string{}
	for n, f := range files {
		shas[n] = f.sha
	}
	body, _ := json.Marshal(map[string]any{"title": companionTitle, "files": shas, "about": about})
	var done struct {
		Credential string `json:"credential"`
	}
	if err := c.call(ctx, http.MethodPut, "/v1/app/page", cred, "application/json", body, &done); err != nil {
		return out, err
	}
	c.renew(cred, done.Credential)
	if newAbout {
		c.noteShared(0)
	}
	out.sent = true
	return out, nil
}

// companionAbout says what the page holds, in the words GAP Companion shows before the player
// shares it (gap-companion docs/PAGES.md, "about"). Companion turns the page's share links off
// when they change, so a link never shows more than the player agreed to.
func companionAbout(o SnapshotOptions) []string {
	devices := map[string]string{
		DevicesAnonymous: "Device names are hidden (Device 1, Device 2)",
		DevicesHide:      "Device names are left out",
		DevicesKeep:      "Device names are shown as they are",
	}[cmpOr(o.Devices, DevicesAnonymous)]
	owned := "Includes which Tsums you own"
	if o.NoOwned {
		owned = "Leaves out which Tsums you own"
	}
	return []string{devices, owned}
}

func (c *CompanionPublisher) noteShared(n int) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.shared = n
}

// Links asks GAP Companion how many share links the page has now, so the page can warn before a
// change of choices turns them off. When Companion can't say, the last count it gave.
func (c *CompanionPublisher) Links() int {
	c.mu.Lock()
	cred := c.saved.Credential
	c.mu.Unlock()
	if cred == "" {
		return 0
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	var page struct {
		Shared     int    `json:"shared"`
		Credential string `json:"credential"`
	}
	if err := c.call(ctx, http.MethodGet, "/v1/app/page", cred, "", nil, &page); err == nil {
		c.renew(cred, page.Credential)
		c.noteShared(page.Shared)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.shared
}

// sameData: the server's page already holds these files, the manifest aside (it changes on
// every export, with its generatedAt stamp).
func sameData(files map[string]companionFile, server map[string]string) bool {
	if len(files) != len(server) || server["manifest.json"] == "" {
		return false
	}
	for n, f := range files {
		if n != "manifest.json" && server[n] != f.sha {
			return false
		}
	}
	return true
}

// companionFiles reads the snapshot's data files and gzips each the same way every time, so a
// file that did not change keeps its sha and is not sent again.
func companionFiles(dir string) (map[string]companionFile, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	out := map[string]companionFile{}
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil {
			return nil, err
		}
		var buf bytes.Buffer
		zw, _ := gzip.NewWriterLevel(&buf, gzip.BestCompression) // no name or time in the header
		if _, err := zw.Write(raw); err != nil {
			return nil, err
		}
		if err := zw.Close(); err != nil {
			return nil, err
		}
		sum := sha256.Sum256(buf.Bytes())
		out[e.Name()] = companionFile{gz: buf.Bytes(), sha: hex.EncodeToString(sum[:])}
	}
	return out, nil
}

// renew keeps a fresh credential the server handed back (a key rotation); answers the one to use.
func (c *CompanionPublisher) renew(cred, fresh string) string {
	if fresh == "" || fresh == cred {
		return cred
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.saved.Credential == cred {
		c.saved.Credential = fresh
		_ = c.persist()
	}
	return fresh
}

func (c *CompanionPublisher) progress(msg string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.set(func(s *CompanionState) { s.Message = msg })
}

// CompanionError is the server's refusal: its status and error code.
type CompanionError struct {
	Status int
	Code   string
}

func (e *CompanionError) Error() string { return fmt.Sprintf("GAP Companion: %s (HTTP %d)", e.Code, e.Status) }

// companionWords says a failed publish in the player's words. It tries again within the hour.
func companionWords(err error) string {
	var ce *CompanionError
	if errors.As(err, &ce) {
		switch {
		case ce.Status == http.StatusPaymentRequired:
			return "Your GAP Companion plan isn't active, so nothing was published."
		case ce.Status == http.StatusRequestEntityTooLarge:
			return "Your stats are too large for GAP Companion. Try leaving out the collection."
		}
		return "GAP Companion refused the upload (" + ce.Code + "). It tries again within the hour."
	}
	return "Couldn't reach GAP Companion. It tries again within the hour."
}

// call sends one request to the server. cred: the app credential, or "" for the link routes.
func (c *CompanionPublisher) call(ctx context.Context, method, path, cred, contentType string, body []byte, out any) error {
	var rd io.Reader
	if body != nil {
		rd = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.server+path, rd)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "tsum-stats/"+c.version)
	if cred != "" {
		req.Header.Set("Authorization", "Bearer "+cred)
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	res, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if res.StatusCode >= 300 {
		var reply struct {
			Error string `json:"error"`
		}
		_ = json.Unmarshal(data, &reply)
		return &CompanionError{Status: res.StatusCode, Code: cmpOr(reply.Error, http.StatusText(res.StatusCode))}
	}
	if out != nil && len(data) > 0 {
		return json.Unmarshal(data, out)
	}
	return nil
}
