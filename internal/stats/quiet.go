package stats

import (
	"context"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/pocketbase/pocketbase/core"
)

// Quiet says when the program can restart without cutting anything short, so
// an update found while it runs goes into use at such a moment rather than at
// once. It waits while:
//
//   - a request that changes something is running, or one was made in the last
//     minute (someone is using a page);
//   - a publish is running;
//   - a device sending events is past the start of a round: a device does not
//     hold events back while it dials again, so a round.end sent while the
//     program is down would only be stored once its CSV is imported;
//   - anything added with Add says so (the starter: watch mode at work).
//
// Hold takes such a moment and keeps it, refusing requests that would change
// something until the program has stopped.
type Quiet struct {
	mu        sync.Mutex
	inflight  int       // requests that may change something, running now
	lastWrite time.Time // when the last of them ended
	held      bool      // a restart is under way: refuse new ones
	checks    []func() string
}

const (
	// round.start comes on the pre-round screen, and the board that follows
	// lasts a minute, so a round younger than this cannot end before a restart
	// is over and the device has dialled back in.
	roundStartGrace = 20 * time.Second
	// How long after a request that changed something the program counts as in use.
	quietAfterWrite = time.Minute
)

// How often Hold looks again. A var so tests can shorten it.
var quietPoll = 15 * time.Second

// Add makes check one more reason to wait: it returns why, or "" when it has none.
func (q *Quiet) Add(check func() string) {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.checks = append(q.checks, check)
}

// Busy is why a restart now would cut something short, or "".
func (q *Quiet) Busy() string {
	q.mu.Lock()
	inflight, last, checks := q.inflight, q.lastWrite, append([]func() string(nil), q.checks...)
	q.mu.Unlock()
	if inflight > 0 {
		return "a page is waiting on something it asked for"
	}
	if !last.IsZero() && time.Since(last) < quietAfterWrite {
		return "a page was used in the last minute"
	}
	for _, check := range checks {
		if why := check(); why != "" {
			return why
		}
	}
	return ""
}

// Hold waits until Busy is "", then refuses requests that would change
// something until Release, so none starts while the program restarts. waiting
// hears each reason it is still waiting, and "" once held. False when until
// comes first.
func (q *Quiet) Hold(until time.Time, waiting func(why string)) bool {
	note := func(why string) {
		if waiting != nil {
			waiting(why)
		}
	}
	for {
		why := q.Busy()
		if why == "" {
			q.mu.Lock()
			// A request may have come in since Busy looked.
			if q.inflight == 0 {
				q.held = true
				q.mu.Unlock()
				note("")
				return true
			}
			q.mu.Unlock()
			why = "a page is waiting on something it asked for"
		}
		note(why)
		if time.Until(until) < quietPoll {
			return false
		}
		time.Sleep(quietPoll)
	}
}

// Release lets requests through again, after a Hold that did not end in a restart.
func (q *Quiet) Release() {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.held = false
}

// track is the middleware that counts requests which may change something
// (anything but GET, HEAD and OPTIONS; PocketBase's realtime subscribe is not
// one), and refuses them while a restart is under way.
func (q *Quiet) track(e *core.RequestEvent) error {
	switch e.Request.Method {
	case http.MethodGet, http.MethodHead, http.MethodOptions:
		return e.Next()
	}
	if strings.HasPrefix(e.Request.URL.Path, "/api/realtime") {
		return e.Next()
	}
	q.mu.Lock()
	if q.held {
		q.mu.Unlock()
		return e.JSON(http.StatusServiceUnavailable, map[string]any{
			"message": "Tsum Tsum Stats is restarting on a new version. Try again in a few seconds.",
		})
	}
	q.inflight++
	q.mu.Unlock()
	defer func() {
		q.mu.Lock()
		q.inflight--
		q.lastWrite = time.Now()
		q.mu.Unlock()
	}()
	return e.Next()
}

// StopServing ends the HTTP server once a reply has gone out, so the program
// exits: for a restart onto a new version, or the starter's Stop button.
func StopServing(server *http.Server) {
	time.Sleep(300 * time.Millisecond)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	// The stats page's realtime stream never goes idle; cut it.
	if server.Shutdown(ctx) != nil {
		server.Close()
	}
}
