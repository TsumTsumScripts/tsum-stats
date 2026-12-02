package stats

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/pocketbase/pocketbase/core"
)

// fakeCompanion is GAP Companion's server (gap-companion docs/PAGES.md) as far as the publisher uses it.
type fakeCompanion struct {
	t   *testing.T
	srv *httptest.Server

	mu       sync.Mutex
	claimed  bool              // the player confirmed the code
	cred     string            // the live credential
	renewTo  string            // handed back once by GET /v1/app/page, as in a key rotation
	revoked  bool              // unlinked in Companion
	refuse   int               // answer blob and commit calls with this status
	blobs    map[string][]byte // sha -> gzip bytes
	files    map[string]string // the committed page
	about    []string          // what the page says it holds
	shared   int               // its live share links; a commit with new words turns them off
	old      bool              // a server from before share links: no "about" in its answers
	uploads  []string          // every blob sha taken, in order
	commits  int
	unlinked int
}

func newFakeCompanion(t *testing.T) *fakeCompanion {
	f := &fakeCompanion{t: t, cred: "cred-1", blobs: map[string][]byte{}, files: map[string]string{}}
	f.srv = httptest.NewServer(http.HandlerFunc(f.api))
	t.Cleanup(f.srv.Close)
	return f
}

func (f *fakeCompanion) api(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	answer := func(status int, v any) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(v)
	}
	switch {
	case r.Method == http.MethodPost && r.URL.Path == "/v1/apps/link/start":
		var body map[string]string
		_ = json.NewDecoder(r.Body).Decode(&body)
		if body["client"] != "tsum-stats" || body["name"] == "" {
			answer(400, map[string]string{"error": "bad-request"})
			return
		}
		answer(200, map[string]any{"code": "K7Q3-9MZD", "pollToken": "poll-1", "interval": 0, "expiresIn": 600})
		return
	case r.Method == http.MethodPost && r.URL.Path == "/v1/pair/poll":
		if !f.claimed {
			answer(202, map[string]string{"status": "pending"})
			return
		}
		answer(200, map[string]string{"status": "linked", "appId": "app-1", "credential": f.cred})
		return
	}
	// The app's own routes.
	if f.revoked {
		answer(401, map[string]string{"error": "revoked"})
		return
	}
	if r.Header.Get("Authorization") != "Bearer "+f.cred {
		answer(401, map[string]string{"error": "unauthorized"})
		return
	}
	switch {
	case r.Method == http.MethodGet && r.URL.Path == "/v1/app/page":
		out := map[string]any{"id": "app-1", "files": f.files, "shared": f.shared}
		if !f.old {
			out["about"] = f.about
			if f.about == nil {
				out["about"] = []string{}
			}
		}
		if f.renewTo != "" {
			out["credential"], f.cred, f.renewTo = f.renewTo, f.renewTo, ""
		}
		answer(200, out)
	case r.Method == http.MethodPut && strings.HasPrefix(r.URL.Path, "/v1/app/page/blobs/"):
		if f.refuse != 0 {
			answer(f.refuse, map[string]string{"error": "refused"})
			return
		}
		data, _ := io.ReadAll(r.Body)
		sum := sha256.Sum256(data)
		sha := strings.TrimPrefix(r.URL.Path, "/v1/app/page/blobs/")
		if hex.EncodeToString(sum[:]) != sha || len(data) < 2 || data[0] != 0x1f || data[1] != 0x8b {
			answer(400, map[string]string{"error": "sha-mismatch"})
			return
		}
		f.blobs[sha] = data
		f.uploads = append(f.uploads, sha)
		w.WriteHeader(201)
	case r.Method == http.MethodPut && r.URL.Path == "/v1/app/page":
		if f.refuse != 0 {
			answer(f.refuse, map[string]string{"error": "refused"})
			return
		}
		var body struct {
			Title string            `json:"title"`
			Files map[string]string `json:"files"`
			About []string          `json:"about"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		for _, sha := range body.Files {
			if f.blobs[sha] == nil {
				answer(409, map[string]any{"error": "missing-blob", "missing": []string{sha}})
				return
			}
		}
		if strings.Join(body.About, "\n") != strings.Join(f.about, "\n") {
			f.shared = 0
		}
		f.files, f.about, f.commits = body.Files, body.About, f.commits+1
		answer(200, map[string]any{"id": "app-1"})
	case r.Method == http.MethodDelete && r.URL.Path == "/v1/app":
		f.unlinked++
		f.revoked = true
		w.WriteHeader(204)
	default:
		answer(404, map[string]string{"error": "not-found"})
	}
}

func (f *fakeCompanion) counts() (uploads, commits int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.uploads), f.commits
}

// testCompanion is a publisher of app's rounds to f with its data folder at dir.
func testCompanion(t *testing.T, app core.App, f *fakeCompanion, dir string) *CompanionPublisher {
	c := NewCompanionPublisher(dir, f.srv.URL, nil, app.DB, "0.30", nil)
	c.pollMin = 10 * time.Millisecond
	return c
}

// linked is a publisher already holding f's credential.
func linked(t *testing.T, app core.App, f *fakeCompanion) *CompanionPublisher {
	c := testCompanion(t, app, f, t.TempDir())
	c.saved.AppID, c.saved.Credential = "app-1", f.cred
	_ = c.persist()
	return c
}

func publishNow(t *testing.T, c *CompanionPublisher) CompanionState {
	t.Helper()
	fp, err := c.fingerprint()
	if err != nil {
		t.Fatal(err)
	}
	c.publish(fp)
	return c.State()
}

func TestCompanionLink(t *testing.T) {
	app := testApp(t)
	f := newFakeCompanion(t)
	dir := t.TempDir()
	c := testCompanion(t, app, f, dir)
	if err := c.Link(); err != nil {
		t.Fatal(err)
	}
	st := c.State()
	if st.Phase != CompanionLinking || st.Code != "K7Q3-9MZD" || st.LinkURL != f.srv.URL+"/link?code=K7Q3-9MZD" || st.Linked {
		t.Fatalf("linking: %+v", st)
	}
	f.mu.Lock()
	f.claimed = true
	f.mu.Unlock()
	deadline := time.Now().Add(5 * time.Second)
	for !c.State().Linked {
		if time.Now().After(deadline) {
			t.Fatal("never linked")
		}
		time.Sleep(10 * time.Millisecond)
	}
	// Saved for the owner only, and only for this server.
	info, err := os.Stat(filepath.Join(dir, "companion.json"))
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("companion.json: %v %v", info, err)
	}
	again := NewCompanionPublisher(dir, f.srv.URL, nil, app.DB, "0.30", nil)
	if st := again.State(); !st.Linked {
		t.Fatal("the link did not survive a restart")
	} else if st.AfterMin != 20 || st.BusyMin != 60 {
		t.Fatalf("the page's schedule: within %d min, every %d min; want 20 and 60", st.AfterMin, st.BusyMin)
	}
	if other := NewCompanionPublisher(dir, "http://elsewhere.test", nil, app.DB, "0.30", nil); other.State().Linked {
		t.Fatal("a link to one server counted for another")
	}
	if err := c.Link(); err == nil {
		t.Fatal("linked twice")
	}
}

func TestCompanionCancelStopsTheCode(t *testing.T) {
	app := testApp(t)
	f := newFakeCompanion(t)
	c := testCompanion(t, app, f, t.TempDir())
	if err := c.Link(); err != nil {
		t.Fatal(err)
	}
	c.Cancel()
	f.mu.Lock()
	f.claimed = true
	f.mu.Unlock()
	time.Sleep(100 * time.Millisecond)
	if st := c.State(); st.Linked || st.Code != "" {
		t.Fatalf("a cancelled link went on: %+v", st)
	}
}

func TestCompanionPublishSendsOnlyWhatChanged(t *testing.T) {
	app := testApp(t)
	addRounds(t, app, globalRound("0192a-1", 3*time.Hour), globalRound("0192a-2", 2*time.Hour))
	f := newFakeCompanion(t)
	c := linked(t, app, f)

	st := publishNow(t, c)
	up, commits := f.counts()
	if st.Phase != CompanionDone || st.Message != "Published" || commits != 1 || up == 0 || st.Rounds != 2 || st.Bytes == 0 {
		t.Fatalf("first publish: %+v, %d uploads, %d commits", st, up, commits)
	}
	if f.files["manifest.json"] == "" || len(f.files) != up {
		t.Fatalf("committed %v from %d uploads", f.files, up)
	}

	// Nothing changed: the manifest's new stamp alone sends nothing.
	st = publishNow(t, c)
	up2, commits2 := f.counts()
	if st.Message != "Up to date" || up2 != up || commits2 != 1 {
		t.Fatalf("an unchanged publish sent: %+v, %d uploads, %d commits", st, up2, commits2)
	}

	// A round in a new month: that month and the manifest go; the old month is not sent again.
	r := globalRound("0192a-3", 0)
	r.PlayedAt = globalNow.AddDate(0, 1, 0).Format(sqlTime)
	addRounds(t, app, r)
	publishNow(t, c)
	up3, commits3 := f.counts()
	if commits3 != 2 || up3-up2 != 2 {
		t.Fatalf("after one new round: %d new uploads, %d commits", up3-up2, commits3)
	}
}

func TestCompanionRenewsAndForgetsOnlyWhenRevoked(t *testing.T) {
	app := testApp(t)
	addRounds(t, app, globalRound("0192a-1", time.Hour))
	f := newFakeCompanion(t)
	c := linked(t, app, f)
	f.mu.Lock()
	f.renewTo = "cred-2"
	f.mu.Unlock()
	publishNow(t, c)
	if c.saved.Credential != "cred-2" {
		t.Fatalf("kept %q, not the renewed credential", c.saved.Credential)
	}

	// Refused (a lapsed plan): kept, says why.
	f.mu.Lock()
	f.refuse = http.StatusPaymentRequired
	f.files = map[string]string{}
	f.mu.Unlock()
	st := publishNow(t, c)
	if !st.Linked || st.Phase != CompanionFailed || !strings.Contains(st.Error, "plan") {
		t.Fatalf("402: %+v", st)
	}
	// Some other 401: kept.
	f.mu.Lock()
	f.refuse, f.cred = 0, "someone-else"
	f.mu.Unlock()
	if st := publishNow(t, c); !st.Linked {
		t.Fatalf("a bare 401 forgot the link: %+v", st)
	}
	// Unlinked in Companion: forgotten.
	f.mu.Lock()
	f.revoked = true
	f.mu.Unlock()
	if st := publishNow(t, c); st.Linked || !strings.Contains(st.Error, "unlinked") {
		t.Fatalf("revoked: %+v", st)
	}
}

func TestCompanionCheckTiming(t *testing.T) {
	app := testApp(t)
	f := newFakeCompanion(t)
	c := linked(t, app, f)
	now := globalNow
	c.now = func() time.Time { return now }
	commits := func() int { _, n := f.counts(); return n }

	addRounds(t, app, globalRound("0192a-1", time.Hour))
	// The first look after a start publishes (the stats may have changed while it was closed).
	c.check(false)
	if commits() != 1 {
		t.Fatalf("the first look: %d commits", commits())
	}
	addRounds(t, app, globalRound("0192a-2", -time.Minute))
	now = now.Add(c.tick)
	c.check(false)
	if commits() != 1 {
		t.Fatal("published before the stats rested")
	}
	now = now.Add(c.settle)
	c.check(false)
	if commits() != 1 {
		t.Fatal("published sooner than minGap after the last publish")
	}
	now = now.Add(c.minGap - c.tick - c.settle)
	c.check(false)
	if commits() != 2 {
		t.Fatalf("not published after resting and minGap: %d", commits())
	}
	// Rounds every few minutes: published hourly, not at every look.
	for i := 3; i <= 15; i++ {
		now = now.Add(c.tick)
		addRounds(t, app, globalRound("0192a-"+string(rune('a'+i)), -time.Duration(i)*time.Minute))
		c.check(false)
	}
	if commits() != 3 {
		t.Fatalf("an hour of rounds: %d commits, want 3", commits())
	}
	// Woken: at once.
	addRounds(t, app, globalRound("0192a-z", -2*time.Hour))
	c.check(true)
	if commits() != 4 {
		t.Fatalf("woken: %d commits", commits())
	}
}

func TestCompanionUnlink(t *testing.T) {
	app := testApp(t)
	f := newFakeCompanion(t)
	c := linked(t, app, f)
	if err := c.Unlink(); err != nil {
		t.Fatal(err)
	}
	if st := c.State(); st.Linked || f.unlinked != 1 {
		t.Fatalf("unlink: %+v, server told %d times", st, f.unlinked)
	}
	// Offline: forgotten here, and it says to remove it in Companion too.
	c2 := linked(t, app, f)
	c2.server = "http://127.0.0.1:1"
	_ = c2.Unlink()
	if st := c2.State(); st.Linked || !strings.Contains(st.Error, "Linked apps") {
		t.Fatalf("offline unlink: %+v", st)
	}
}

// What the page holds goes with every commit; new words alone commit (and Companion turns the
// share links off), and the page hears how many links there are.
func TestCompanionAboutAndShareLinks(t *testing.T) {
	app := testApp(t)
	addRounds(t, app, globalRound("0192b-1", 3*time.Hour))
	f := newFakeCompanion(t)
	c := linked(t, app, f)

	publishNow(t, c)
	if want := []string{"Device names are hidden (Device 1, Device 2)", "Includes which Tsums you own"}; strings.Join(f.about, "|") != strings.Join(want, "|") {
		t.Fatalf("about: %q", f.about)
	}
	f.mu.Lock()
	f.shared = 2
	f.mu.Unlock()
	if st := publishNow(t, c); st.Message != "Up to date" || st.Shared != 2 {
		t.Fatalf("unchanged: %+v", st)
	}
	f.mu.Lock()
	f.shared = 3
	f.mu.Unlock()
	if n := c.Links(); n != 3 || c.State().Shared != 3 {
		t.Fatalf("Links: %d, state %d", n, c.State().Shared)
	}

	// Only the words change (no Tsum lists to leave out): a commit all the same, and the links go.
	_, commits := f.counts()
	if err := c.SetOptions(CompanionOptions{Devices: DevicesAnonymous, Collection: false}); err != nil {
		t.Fatal(err)
	}
	st := publishNow(t, c)
	_, commits2 := f.counts()
	if commits2 != commits+1 || f.about[1] != "Leaves out which Tsums you own" || st.Shared != 0 || f.shared != 0 {
		t.Fatalf("new words: %d commits (was %d), about %q, state %+v", commits2, commits, f.about, st)
	}
}

// A server from before share links says nothing about the words: an unchanged page stays unsent.
func TestCompanionOlderServer(t *testing.T) {
	app := testApp(t)
	addRounds(t, app, globalRound("0192c-1", 3*time.Hour))
	f := newFakeCompanion(t)
	f.old = true
	c := linked(t, app, f)
	publishNow(t, c)
	if st := publishNow(t, c); st.Message != "Up to date" {
		t.Fatalf("an unchanged page went again: %+v", st)
	}
	if _, commits := f.counts(); commits != 1 {
		t.Fatalf("%d commits", commits)
	}
}
