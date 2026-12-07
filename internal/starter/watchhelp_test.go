package starter

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const (
	helpBoot1 = "11111111-1111-1111-1111-111111111111"
	helpBoot2 = "22222222-2222-2222-2222-222222222222"
	ownMuMu   = "127.0.0.1:16384"
)

// helpReply is a watch reply from the MuMu instance on its own port.
func helpReply(boot string, running bool, uptime int, request string) string {
	r := "0"
	if running {
		r = "1"
	}
	return fmt.Sprintf("proto=1\nnow=1000\nboot_id=%s\nbooted=1\nuptime=%d\nrunning=%s\nuid=2000\nalive=995\nalive_active=1\nrequest=%s\nrc=0\n", boot, uptime, r, request)
}

// helpStarter is a starter on a computer with one running MuMu instance (16384)
// with GAP installed, as restart help sees it.
func helpStarter(t *testing.T, reply string) (*Starter, *fakeEmu, string) {
	s, calls := watchStarter(t, reply)
	fe := &fakeEmu{}
	s.watch.emus = []Emulator{fe}
	t.Setenv("FAKE_BOOT_SERIAL", ownMuMu)
	t.Setenv("FAKE_BOOT", helpBoot1)
	t.Setenv("FAKE_PM", "1")
	return s, fe, calls
}

func scanNow(w *Watcher) map[string]helped {
	w.mu.Lock()
	w.helpAt = time.Time{}
	w.mu.Unlock()
	return w.helpScan(context.Background())
}

func TestDecideHelp(t *testing.T) {
	now := time.Unix(1000, 0)
	lim := defaultWatchLimits()
	mumu := hostInfo{Local: true, Mapped: true, Emu: "mumu", TCP: true}
	ld := hostInfo{Local: true, Mapped: false} // a request it cannot serve by emulator
	up := watchObs{Reachable: true, Booted: true, Running: true, BootID: "b1", Now: 1000, Uptime: 900, Alive: 995}
	stopped := up
	stopped.Running, stopped.BootID = false, "b2"
	frozen := up
	frozen.Alive = 1 // GAP has not answered for ages
	booting := up
	booting.Booted, booting.Uptime = false, 9999
	request := up
	request.RequestAt = 995
	after := watchState{StartAfter: true, StartFrom: "b1"}
	cases := []struct {
		name string
		st   watchState
		o    watchObs
		host hostInfo
		act  watchAction
		take bool
	}{
		{"unreachable: nothing, ever", watchState{DeadSince: now.Add(-time.Hour)}, watchObs{}, mumu, watchWait, false},
		{"request: restart the emulator", watchState{}, request, mumu, watchEmulator, true},
		{"request it can't serve: taken, never adb reboot", watchState{}, request, ld, watchWait, true},
		{"request over the limits: taken, not acted on", watchState{EmuRestarts: []time.Time{now, now, now}}, request, mumu, watchWait, true},
		{"GAP not running after an ordinary boot: left alone", watchState{}, stopped, mumu, watchWait, false},
		{"GAP not running after our restart: started", after, stopped, mumu, watchStart, false},
		{"our restart, but the same boot still: wait", after, func() watchObs { o := stopped; o.BootID = "b1"; return o }(), mumu, watchWait, false},
		{"our restart, but stopped on the page", watchState{StartAfter: true, StartFrom: "b1", UserStopped: true}, stopped, mumu, watchWait, false},
		{"GAP frozen: no force start", watchState{}, frozen, mumu, watchWait, false},
		{"stuck booting: no restart", watchState{}, booting, mumu, watchWait, false},
	}
	for _, c := range cases {
		d := decideHelp(c.st, c.o, now, lim, c.host)
		if d.Act != c.act || d.Take != c.take {
			t.Errorf("%s: got %q take=%v (%s)", c.name, d.Act, d.Take, d.Why)
		}
	}
}

func TestStartAfterOurRestart(t *testing.T) {
	now := time.Unix(1000, 0)
	st := record(watchState{BootID: "b1"}, decision{Act: watchEmulator}, true, now)
	if !st.StartAfter || st.StartFrom != "b1" {
		t.Fatalf("after a restart: %+v", st)
	}
	if st2 := observe(st, watchObs{Reachable: true, BootID: "b2", Running: true, Booted: true}, now); st2.StartAfter {
		t.Fatal("GAP running in the new boot ends it")
	}
	if st2 := observe(st, watchObs{Reachable: true, BootID: "b2", Booted: true}, now.Add(startAfterFor+time.Minute)); st2.StartAfter {
		t.Fatal("it expires")
	}
	if st2 := record(st, decision{Act: watchStart}, true, now); st2.StartAfter {
		t.Fatal("a start ends it")
	}
}

func TestHelpScan(t *testing.T) {
	s, fe, _ := helpStarter(t, "")
	w := s.watch
	if got := scanNow(w); len(got) != 1 || got[ownMuMu].inst != "0" {
		t.Fatalf("a running MuMu with GAP: %+v (%s)", got, w.helpWhy)
	}

	t.Setenv("FAKE_PM", "")
	if got := scanNow(w); len(got) != 0 || !strings.Contains(w.helpNot[ownMuMu], "not installed") {
		t.Fatalf("GAP not installed: %+v %v", got, w.helpNot)
	}
	t.Setenv("FAKE_PM", "1")

	fe.stopped = true
	w.mu.Lock()
	w.foundAt = time.Time{}
	w.mu.Unlock()
	if got := scanNow(w); len(got) != 0 {
		t.Fatalf("a stopped instance is never helped: %+v", got)
	}
	fe.stopped = false
	w.mu.Lock()
	w.foundAt = time.Time{}
	w.mu.Unlock()

	t.Setenv("FAKE_BOOT", "")
	if got := scanNow(w); len(got) != 0 {
		t.Fatalf("own port not answering: %+v", got)
	}
	t.Setenv("FAKE_BOOT", helpBoot1)

	for _, entry := range []string{"mumu:0", ownMuMu} {
		w.mu.Lock()
		w.cfg.Devices = map[string]watchDeviceConfig{entry: {On: false}}
		w.mu.Unlock()
		if got := scanNow(w); len(got) != 0 || !strings.Contains(w.helpNot[ownMuMu], "Turned off") {
			t.Fatalf("explicit off on %s: %+v", entry, got)
		}
	}
	w.mu.Lock()
	w.cfg.Devices = map[string]watchDeviceConfig{ownMuMu: {On: true}}
	w.mu.Unlock()
	if got := scanNow(w); len(got) != 0 {
		t.Fatalf("watch mode on: watch mode covers it: %+v", got)
	}
	w.mu.Lock()
	w.cfg.Devices = map[string]watchDeviceConfig{}
	w.cfg.RestartHelp = "off"
	w.mu.Unlock()
	if got := scanNow(w); len(got) != 0 || !strings.Contains(w.helpWhy, "off") {
		t.Fatalf("restartHelp off: %+v", got)
	}
}

func TestHelpLease(t *testing.T) {
	s, _, _ := helpStarter(t, "")
	w := s.watch
	_ = os.WriteFile(w.leasePath, []byte(fmt.Sprintf("/other/starter\n%d\n", time.Now().Unix())), 0o644)
	if got := scanNow(w); len(got) != 0 || !strings.Contains(w.helpWhy, "/other/starter") {
		t.Fatalf("another starter holds it: %+v %q", got, w.helpWhy)
	}
	_ = os.WriteFile(w.leasePath, []byte(fmt.Sprintf("/other/starter\n%d\n", time.Now().Add(-time.Hour).Unix())), 0o644)
	if got := scanNow(w); len(got) != 1 {
		t.Fatalf("a stale lease is taken over: %+v %q", got, w.helpWhy)
	}
	if b, _ := os.ReadFile(w.leasePath); !strings.HasPrefix(string(b), s.bundle+"\n") {
		t.Fatalf("lease: %q", b)
	}
}

// A watch.json that does not parse at start leaves restart help off.
func TestHelpOffWithBadWatchJSON(t *testing.T) {
	s, fe, _ := helpStarter(t, "")
	_ = os.WriteFile(filepath.Join(s.bundle, "watch.json"), []byte("{oops"), 0o644)
	w := newWatcher(s)
	w.emus, w.leasePath = []Emulator{fe}, s.watch.leasePath
	if got := scanNow(w); len(got) != 0 {
		t.Fatalf("bad watch.json: %+v", got)
	}
}

// Restart help serves GAP's request by restarting the instance, never adb
// reboot, and starts GAP in the next boot only.
func TestHelpServesRequestThenStarts(t *testing.T) {
	s, fe, calls := helpStarter(t, helpReply(helpBoot1, true, 900, "995 slow"))
	w := s.watch
	help := scanNow(w)[ownMuMu]
	w.check(context.Background(), ownMuMu, "device", &help)
	b, _ := os.ReadFile(calls)
	if !fe.ran || strings.Contains(string(b), " reboot") || !strings.Contains(string(b), "watch --take") {
		t.Fatalf("ran=%v calls:\n%s", fe.ran, b)
	}
	// Back in a new boot, GAP not running yet: started once.
	_ = os.WriteFile(os.Getenv("FAKE_WATCH"), []byte(helpReply(helpBoot2, false, 100, "")), 0o644)
	_ = os.WriteFile(calls, nil, 0o644)
	w.check(context.Background(), ownMuMu, "device", &help)
	if b, _ := os.ReadFile(calls); !strings.Contains(string(b), " start") {
		t.Fatalf("GAP not started after our restart:\n%s", b)
	}
	// Not again: a later stop in this boot is left alone.
	w.mu.Lock()
	w.devs[ownMuMu].state.Starts = nil
	w.mu.Unlock()
	_ = os.WriteFile(calls, nil, 0o644)
	w.check(context.Background(), ownMuMu, "device", &help)
	if b, _ := os.ReadFile(calls); strings.Contains(string(b), " start") {
		t.Fatalf("started twice:\n%s", b)
	}
}

func TestHelpLeavesStoppedGAPAlone(t *testing.T) {
	s, _, calls := helpStarter(t, helpReply(helpBoot1, false, 900, ""))
	w := s.watch
	help := scanNow(w)[ownMuMu]
	w.check(context.Background(), ownMuMu, "device", &help)
	if b, _ := os.ReadFile(calls); strings.Contains(string(b), " start") || strings.Contains(string(b), " reboot") {
		t.Fatalf("restart help started GAP after an ordinary boot:\n%s", b)
	}
}

func TestOffIsKeptAndFollowsTheInstance(t *testing.T) {
	s, _, _ := helpStarter(t, "")
	w := s.watch
	scanNow(w) // finds the instances
	if err := w.setOn(ownMuMu, false); err != nil {
		t.Fatal(err)
	}
	w.mu.Lock()
	off, inst := w.cfg.Devices[ownMuMu], w.cfg.Devices["mumu:0"]
	w.mu.Unlock()
	if _, ok := w.cfg.Devices[ownMuMu]; !ok || off.On || inst.On {
		t.Fatalf("off kept: %+v", w.cfg.Devices)
	}
	if err := w.setAuto(ownMuMu); err != nil {
		t.Fatal(err)
	}
	if len(w.cfg.Devices) != 0 {
		t.Fatalf("automatic again: %+v", w.cfg.Devices)
	}
	if got := scanNow(w); len(got) != 1 {
		t.Fatalf("helped again: %+v", got)
	}
}

// watch.json from before restart help: a device last turned off in watch.log stays off.
func TestMigrationSeedsOffs(t *testing.T) {
	s, _ := watchStarter(t, "")
	log := "2026-12-01 10:00:00 127.0.0.1:5555 = Watch mode turned on.\n" +
		"2026-12-01 11:00:00 127.0.0.1:5555 = Watch mode turned off.\n" +
		"2026-12-01 12:00:00 127.0.0.1:5557 = Watch mode turned off.\n" +
		"2026-12-01 13:00:00 127.0.0.1:5557 = Watch mode turned on.\n"
	_ = os.WriteFile(filepath.Join(s.bundle, "watch.log"), []byte(log), 0o644)
	_ = os.WriteFile(filepath.Join(s.bundle, "watch.json"), []byte(`{"devices":{"127.0.0.1:5557":{"on":true}}}`), 0o644)
	w := newWatcher(s)
	if c, ok := w.cfg.Devices["127.0.0.1:5555"]; !ok || c.On {
		t.Fatalf("5555 was turned off: %+v", w.cfg.Devices)
	}
	if !w.cfg.Devices["127.0.0.1:5557"].On || w.cfg.Version != watchConfigVersion || w.cfg.RestartHelp != "mumu" {
		t.Fatalf("migrated: %+v", w.cfg)
	}
	var onDisk watchConfig
	b, _ := os.ReadFile(filepath.Join(s.bundle, "watch.json"))
	if json.Unmarshal(b, &onDisk) != nil || onDisk.Version != watchConfigVersion {
		t.Fatalf("written back: %s", b)
	}
}

// A restart of the starter keeps Stop and the restart counts (watch-state.json).
func TestWatchStatePersists(t *testing.T) {
	s, _ := watchStarter(t, helpReply(helpBoot1, true, 900, ""))
	w := s.watch
	w.setUserStopped("127.0.0.1:16384", true)
	w.mu.Lock()
	w.devs["127.0.0.1:16384"].state.EmuRestarts = []time.Time{time.Now()}
	w.mu.Unlock()
	w.check(context.Background(), "127.0.0.1:16384", "device", nil)
	w2 := newWatcher(s)
	st := w2.devs["127.0.0.1:16384"].state
	if !st.UserStopped || len(st.EmuRestarts) != 1 || st.BootID != helpBoot1 {
		t.Fatalf("after a restart: %+v", st)
	}
}
