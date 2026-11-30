package stats

import (
	"bufio"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/pocketbase/pocketbase/core"
	"github.com/pocketbase/pocketbase/tools/router"
)

// quietMux serves q.track in front of a route that blocks until release is
// closed, and a realtime route, both bound after the middleware like the
// server's own routes are.
func quietMux(t *testing.T, q *Quiet, entered chan<- struct{}, release <-chan struct{}) http.Handler {
	t.Helper()
	r := router.NewRouter(func(w http.ResponseWriter, r *http.Request) (*core.RequestEvent, router.EventCleanupFunc) {
		e := new(core.RequestEvent)
		e.Response, e.Request = w, r
		return e, nil
	})
	r.BindFunc(q.track)
	g := r.Group("/api/stats")
	g.POST("/slow", func(e *core.RequestEvent) error {
		entered <- struct{}{}
		<-release
		return e.NoContent(http.StatusNoContent)
	})
	g.GET("/rounds", func(e *core.RequestEvent) error { return e.NoContent(http.StatusNoContent) })
	r.POST("/api/realtime", func(e *core.RequestEvent) error { return e.NoContent(http.StatusNoContent) })
	mux, err := r.BuildMux()
	if err != nil {
		t.Fatal(err)
	}
	return mux
}

func serve(mux http.Handler, method, path string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest(method, "http://127.0.0.1:8090"+path, nil))
	return w
}

func TestQuietTracksRequests(t *testing.T) {
	q := &Quiet{}
	entered, release := make(chan struct{}), make(chan struct{})
	mux := quietMux(t, q, entered, release)

	if why := q.Busy(); why != "" {
		t.Fatalf("a fresh program is busy: %q", why)
	}
	serve(mux, "GET", "/api/stats/rounds")
	serve(mux, "POST", "/api/realtime")
	if why := q.Busy(); why != "" {
		t.Fatalf("reading, or subscribing to realtime, counted as use: %q", why)
	}

	var wg sync.WaitGroup
	wg.Add(1)
	go func() { defer wg.Done(); serve(mux, "POST", "/api/stats/slow") }()
	<-entered
	if why := q.Busy(); !strings.Contains(why, "waiting on something") {
		t.Fatalf("a running POST: %q", why)
	}
	if q.Hold(time.Now(), nil) {
		t.Fatal("held while a POST was running")
	}
	close(release)
	wg.Wait()
	if why := q.Busy(); !strings.Contains(why, "last minute") {
		t.Fatalf("just after a POST: %q", why)
	}
	q.mu.Lock()
	q.lastWrite = time.Now().Add(-quietAfterWrite)
	q.mu.Unlock()
	if why := q.Busy(); why != "" {
		t.Fatalf("a minute after a POST: %q", why)
	}
}

func TestQuietHoldRefusesWrites(t *testing.T) {
	q := &Quiet{}
	entered, release := make(chan struct{}, 1), make(chan struct{})
	close(release)
	mux := quietMux(t, q, entered, release)

	var heard []string
	if !q.Hold(time.Now().Add(time.Second), func(why string) { heard = append(heard, why) }) {
		t.Fatal("a quiet program was not held")
	}
	if len(heard) != 1 || heard[0] != "" {
		t.Fatalf("waiting heard %q, want only the all-clear", heard)
	}
	if w := serve(mux, "POST", "/api/stats/slow"); w.Code != http.StatusServiceUnavailable || !strings.Contains(w.Body.String(), "restarting") {
		t.Fatalf("a POST while held: %d %s", w.Code, w.Body.String())
	}
	if w := serve(mux, "GET", "/api/stats/rounds"); w.Code != http.StatusNoContent {
		t.Fatalf("a GET while held: %d", w.Code)
	}
	if w := serve(mux, "POST", "/api/realtime"); w.Code != http.StatusNoContent {
		t.Fatalf("a realtime subscribe while held: %d", w.Code)
	}
	q.Release()
	if w := serve(mux, "POST", "/api/stats/slow"); w.Code != http.StatusNoContent {
		t.Fatalf("a POST after Release: %d", w.Code)
	}
}

func TestQuietHoldWaitsForChecks(t *testing.T) {
	defer func(d time.Duration) { quietPoll = d }(quietPoll)
	quietPoll = 5 * time.Millisecond

	q := &Quiet{}
	var mu sync.Mutex
	why := "a publish is running"
	q.Add(func() string { mu.Lock(); defer mu.Unlock(); return why })

	var heard []string
	if q.Hold(time.Now().Add(20*time.Millisecond), func(w string) { heard = append(heard, w) }) {
		t.Fatal("held while a check was busy")
	}
	if len(heard) == 0 || heard[len(heard)-1] != "a publish is running" {
		t.Fatalf("waiting heard %q", heard)
	}
	go func() {
		time.Sleep(15 * time.Millisecond)
		mu.Lock()
		why = ""
		mu.Unlock()
	}()
	if !q.Hold(time.Now().Add(time.Second), nil) {
		t.Fatal("not held once the check cleared")
	}
}

func TestRoundUnderway(t *testing.T) {
	ev := NewEvents(nil, "", nil, nil)
	connect := func(device string, active bool) {
		ev.update(device, func(d *Device) { d.conns++; d.Active = active })
	}
	event := func(device, name, id string) {
		ev.handleEvent(device, wireLine{Event: name, Data: []byte(`{"id":"` + id + `"}`)})
	}
	age := func(device string, by time.Duration) {
		ev.mu.Lock()
		defer ev.mu.Unlock()
		d := ev.devices[device]
		d.firstSeen = d.firstSeen.Add(-by)
		if d.Round != nil {
			d.Round.arrived = d.Round.arrived.Add(-by)
		}
	}

	connect("idle", false)
	if why := ev.roundUnderway(); why != "" {
		t.Fatalf("a device with its script stopped: %q", why)
	}

	connect("A", true)
	if why := ev.roundUnderway(); !strings.Contains(why, "whether A is in a round") {
		t.Fatalf("a device first heard mid-run: %q", why)
	}
	age("A", roundUnknownFor)
	if why := ev.roundUnderway(); why != "" {
		t.Fatalf("no round event in %v: %q", roundUnknownFor, why)
	}

	event("A", "round.start", "r1")
	if why := ev.roundUnderway(); why != "" {
		t.Fatalf("a round that just started cannot end within a restart: %q", why)
	}
	age("A", roundStartGrace)
	if why := ev.roundUnderway(); !strings.Contains(why, "played on A") {
		t.Fatalf("a round past its grace: %q", why)
	}

	event("A", "round.start", "r2")
	event("A", "round.over", "r2")
	if why := ev.roundUnderway(); !strings.Contains(why, "played on A") {
		t.Fatalf("a round being tallied: %q", why)
	}

	ev.update("A", func(d *Device) { d.Paused = true })
	if why := ev.roundUnderway(); why != "" {
		t.Fatalf("a paused device sends no round.end: %q", why)
	}
	ev.update("A", func(d *Device) { d.Paused = false })

	ev.update("A", func(d *Device) { d.conns = 0 })
	if why := ev.roundUnderway(); why != "" {
		t.Fatalf("an offline device: %q", why)
	}

	connect("B", true)
	event("B", "run.stopped", "")
	if why := ev.roundUnderway(); why != "" {
		t.Fatalf("a device whose run stopped: %q", why)
	}
}

func TestEventsCloseHangsUp(t *testing.T) {
	ev := NewEvents(nil, "", nil, nil)
	l, err := ev.Listen("127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	conn, err := net.Dial("tcp", l.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	conn.Write([]byte(`{"type":"hello","device":"A","active":true}` + "\n"))
	deadline := time.Now().Add(5 * time.Second)
	for len(ev.Devices()) == 0 || ev.Devices()[0].conns == 0 {
		if time.Now().After(deadline) {
			t.Fatal("the hello was never read")
		}
		time.Sleep(10 * time.Millisecond)
	}

	ev.Close()
	conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	if _, err := bufio.NewReader(conn).ReadByte(); err == nil || isTimeout(err) {
		t.Fatalf("the device was not hung up on: %v", err)
	}

	late, err := net.Dial("tcp", l.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer late.Close()
	late.SetReadDeadline(time.Now().Add(5 * time.Second))
	if _, err := bufio.NewReader(late).ReadByte(); err == nil || isTimeout(err) {
		t.Fatalf("a device that dialled after Close was kept: %v", err)
	}
}

func isTimeout(err error) bool {
	ne, ok := err.(net.Error)
	return ok && ne.Timeout()
}
