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
	if got := scanNow(w); len(got) != 0 {
		t.Fatalf("not installed is remembered for a while: %+v", got)
	}
	w.mu.Lock()
	w.notInstalled = map[string]time.Time{}
	w.mu.Unlock()
	if got := scanNow(w); len(got) != 1 {
		t.Fatalf("installed again: %+v", got)
	}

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
	if err := w.setHelpOff(ownMuMu); err != nil {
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

// Turning watch mode off brings restart help back: only its own button turns it off.
func TestWatchOffKeepsRestartHelp(t *testing.T) {
	s, _, _ := helpStarter(t, "")
	w := s.watch
	if err := w.setOn(ownMuMu, true); err != nil {
		t.Fatal(err)
	}
	if got := scanNow(w); len(got) != 0 {
		t.Fatalf("watch mode on covers it: %+v", got)
	}
	if err := w.setOn(ownMuMu, false); err != nil {
		t.Fatal(err)
	}
	if got := scanNow(w); len(got) != 1 || len(w.cfg.Devices) != 0 {
		t.Fatalf("watch mode off: restart help again: %+v %+v", got, w.cfg.Devices)
	}
	// Watch mode off on a device whose restart help is off leaves that off.
	_ = w.setHelpOff(ownMuMu)
	_ = w.setOn(ownMuMu, false)
	if got := scanNow(w); len(got) != 0 {
		t.Fatalf("restart help off stays off: %+v", got)
	}
}

// watch.json from 0.60 (version 2): its offs came from the watch mode switch or
// watch.log, so they are dropped; watch mode stays on where it was.
func TestMigrationDropsOldOffs(t *testing.T) {
	s, _ := watchStarter(t, "")
	_ = os.WriteFile(filepath.Join(s.bundle, "watch.json"), []byte(`{"version":2,"restartHelp":"mumu","devices":{"127.0.0.1:5555":{"on":false},"mumu:0":{"on":false},"127.0.0.1:5557":{"on":true}}}`), 0o644)
	w := newWatcher(s)
	if len(w.cfg.Devices) != 1 || !w.cfg.Devices["127.0.0.1:5557"].On || w.cfg.Version != watchConfigVersion {
		t.Fatalf("migrated: %+v", w.cfg)
	}
	var onDisk watchConfig
	b, _ := os.ReadFile(filepath.Join(s.bundle, "watch.json"))
	if json.Unmarshal(b, &onDisk) != nil || onDisk.Version != watchConfigVersion || len(onDisk.Devices) != 1 {
		t.Fatalf("written back: %s", b)
	}
	// A version 3 file keeps its offs.
	_ = os.WriteFile(filepath.Join(s.bundle, "watch.json"), []byte(`{"version":3,"devices":{"mumu:0":{"on":false}}}`), 0o644)
	if w := newWatcher(s); len(w.cfg.Devices) != 1 {
		t.Fatalf("v3 offs kept: %+v", w.cfg.Devices)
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

// An entry on a second port (5555, emulator-5554) counts for the instance with
// the page closed: restart help reads every local serial's boot id itself.
func TestHelpEntryOnSecondPort(t *testing.T) {
	for _, second := range []string{"127.0.0.1:5555", "emulator-5554"} {
		for _, on := range []bool{false, true} {
			s, _, _ := helpStarter(t, "")
			w := s.watch
			t.Setenv("FAKE_MORE_DEVICES", second)
			t.Setenv("FAKE_BOOT_SERIAL", ownMuMu+" "+second)
			w.mu.Lock()
			w.cfg.Devices = map[string]watchDeviceConfig{second: {On: on}}
			w.mu.Unlock()
			if got := scanNow(w); len(got) != 0 {
				t.Fatalf("%s on=%v: helped %+v", second, on, got)
			}
			w.mu.Lock()
			w.cfg.Devices = map[string]watchDeviceConfig{}
			w.mu.Unlock()
			got := scanNow(w)
			if h, ok := got[ownMuMu]; !ok || len(h.twins) != 1 || h.twins[0] != second {
				t.Fatalf("%s: no entry: helped with its twin locked: %+v", second, got)
			}
			// Another boot on that port is another device: its entry does not count.
			t.Setenv("FAKE_BOOT_SERIAL", ownMuMu)
			w.mu.Lock()
			w.cfg.Devices = map[string]watchDeviceConfig{second: {On: false}}
			w.mu.Unlock()
			if got := scanNow(w); len(got) != 1 {
				t.Fatalf("%s off, another device: %+v", second, got)
			}
		}
	}
}

// What adb saw is not restored after a restart of the starter: the recovery
// ladder waits again rather than act on a dead spell from before.
func TestWatchStateKeepsOnlyWhatOutlivesARestart(t *testing.T) {
	s, _ := watchStarter(t, "")
	w := s.watch
	w.mu.Lock()
	st := &w.dev("127.0.0.1:16384").state
	st.BootID, st.UserStopped, st.Rooted = helpBoot1, true, true
	st.DeadSince, st.GraceUntil, st.RebootTried, st.EmuPending = time.Now().Add(-time.Hour), time.Now().Add(time.Hour), true, true
	w.saveStateLocked()
	w.mu.Unlock()
	got := newWatcher(s).devs["127.0.0.1:16384"].state
	if !got.UserStopped || got.BootID != helpBoot1 {
		t.Fatalf("kept: %+v", got)
	}
	if got.Rooted || !got.DeadSince.IsZero() || !got.GraceUntil.IsZero() || got.RebootTried || got.EmuPending {
		t.Fatalf("restored what adb saw: %+v", got)
	}
}

// Restart help never adb reboots and never opens a closed instance.
func TestHelpRestartOnlyWhileRunning(t *testing.T) {
	d := decideHelp(watchState{}, watchObs{Reachable: true, Booted: true, Running: true, Now: 1000, RequestAt: 995},
		time.Unix(1000, 0), defaultWatchLimits(), hostInfo{Local: true, Mapped: true, Emu: "mumu", TCP: true})
	if d.Act != watchEmulator || !d.NoReboot || !d.Running {
		t.Fatalf("decision: %+v", d)
	}
	s, fe, _ := helpStarter(t, "")
	fe.stopped = true
	err := s.watch.restartEmulator(context.Background(), ownMuMu, true, func(string) {})
	if fe.ran || err == nil || !strings.Contains(err.Error(), "not running") {
		t.Fatalf("closed instance: ran=%v err=%v", fe.ran, err)
	}
}

// A device kept mid-restart is dropped as soon as watch mode or an off covers
// it, on any of its serials, while its port does not answer.
func TestHelpStickyRespectsEntries(t *testing.T) {
	for _, on := range []bool{true, false} {
		s, _, _ := helpStarter(t, "")
		w := s.watch
		t.Setenv("FAKE_MORE_DEVICES", "127.0.0.1:5555")
		t.Setenv("FAKE_BOOT_SERIAL", ownMuMu+" 127.0.0.1:5555")
		if len(scanNow(w)) != 1 {
			t.Fatal("not helped")
		}
		w.mu.Lock()
		w.dev(ownMuMu).state.StartAfter = true
		w.mu.Unlock()
		t.Setenv("FAKE_BOOT", "") // mid-restart: no port answers
		if got := scanNow(w); len(got) != 1 {
			t.Fatalf("kept mid-restart: %+v", got)
		}
		w.mu.Lock()
		w.cfg.Devices = map[string]watchDeviceConfig{"127.0.0.1:5555": {On: on}}
		w.mu.Unlock()
		if got := scanNow(w); len(got) != 0 {
			t.Fatalf("entry on=%v on 5555 mid-restart: %+v", on, got)
		}
	}
}

// While Android starts, pm may not list GAP yet: that is not remembered as not installed.
func TestHelpBootingIsNotNotInstalled(t *testing.T) {
	s, _, _ := helpStarter(t, "")
	w := s.watch
	t.Setenv("FAKE_PM", "")
	t.Setenv("FAKE_BOOTING", "1")
	if got := scanNow(w); len(got) != 0 || !strings.Contains(w.helpNot[ownMuMu], "starting") {
		t.Fatalf("booting: %+v %v", got, w.helpNot)
	}
	t.Setenv("FAKE_PM", "1")
	t.Setenv("FAKE_BOOTING", "")
	if got := scanNow(w); len(got) != 1 {
		t.Fatalf("booted, with GAP: %+v %v", got, w.helpNot)
	}
}

// Use restart help again clears the off on every serial of the instance.
func TestSetAutoClearsTheGroup(t *testing.T) {
	s, _, _ := helpStarter(t, "")
	w := s.watch
	t.Setenv("FAKE_MORE_DEVICES", "127.0.0.1:5555")
	t.Setenv("FAKE_BOOT_SERIAL", ownMuMu+" 127.0.0.1:5555")
	scanNow(w)
	w.mu.Lock()
	w.cfg.Devices = map[string]watchDeviceConfig{"127.0.0.1:5555": {On: false}, ownMuMu: {On: false}, "127.0.0.1:5557": {On: true}}
	w.mu.Unlock()
	if err := w.setAuto(ownMuMu); err != nil {
		t.Fatal(err)
	}
	if len(w.cfg.Devices) != 1 || !w.cfg.Devices["127.0.0.1:5557"].On {
		t.Fatalf("after: %+v", w.cfg.Devices)
	}
}

// A request another watcher took (gone=1) is not acted on.
func TestTakenByAnotherWatcher(t *testing.T) {
	s, fe, calls := helpStarter(t, helpReply(helpBoot1, true, 900, "995 slow"))
	t.Setenv("FAKE_TAKE_GONE", "1")
	w := s.watch
	help := scanNow(w)[ownMuMu]
	w.check(context.Background(), ownMuMu, "device", &help)
	b, _ := os.ReadFile(calls)
	if fe.ran || strings.Contains(string(b), " reboot") {
		t.Fatalf("acted on a request it did not take: ran=%v\n%s", fe.ran, b)
	}
	w.mu.Lock()
	status := w.devs[ownMuMu].status
	w.mu.Unlock()
	if !strings.Contains(status, "already taken") {
		t.Fatalf("status: %q", status)
	}
}

// A lease from the future (the clock was set back) does not block for ever.
func TestLeaseFromTheFuture(t *testing.T) {
	s, _, _ := helpStarter(t, "")
	w := s.watch
	if !w.lease() {
		t.Fatal("first take")
	}
	_ = os.WriteFile(w.leasePath, []byte(fmt.Sprintf("/other\n%d\n", time.Now().Add(time.Hour).Unix())), 0o644)
	if !w.lease() {
		t.Fatal("a lease from the future (clock set back) is taken over")
	}
}

// BlueStacks Air gets restart help like MuMu; BlueStacks 5 on Windows does not.
func TestHelpBlueStacksAir(t *testing.T) {
	const own = "127.0.0.1:5555"
	s, fe, calls := helpStarter(t, helpReply(helpBoot1, true, 900, "995 slow"))
	w := s.watch
	fe.host, fe.label = "bluestacks", bsAirLabel
	fe.inst = &EmuInstance{ID: "Tiramisu64", Name: "Tiramisu64", Port: 5555, Running: true}
	t.Setenv("FAKE_BOOT_SERIAL", own)
	got := scanNow(w)
	help, ok := got[own]
	if !ok || help.inst != "Tiramisu64" {
		t.Fatalf("a running BlueStacks Air with GAP: %+v (%s) %v", got, w.helpWhy, w.helpNot)
	}
	w.check(context.Background(), own, "device", &help)
	if !fe.ran {
		t.Fatal("GAP's request did not restart it")
	}
	if b, _ := os.ReadFile(calls); !strings.Contains(string(b), "-s "+own+" shell sync") {
		t.Fatalf("Android's files were not saved before closing it:\n%s", b)
	}
	if err := w.setHelpOff(own); err != nil {
		t.Fatal(err)
	}
	if c, ok := w.cfg.Devices["bluestacks:Tiramisu64"]; !ok || c.On {
		t.Fatalf("off is kept for the instance: %+v", w.cfg.Devices)
	}
	if got := scanNow(w); len(got) != 0 {
		t.Fatalf("turned off: %+v", got)
	}
	if err := w.setAuto(own); err != nil || len(w.cfg.Devices) != 0 {
		t.Fatalf("on again: %v %+v", err, w.cfg.Devices)
	}
	fe.label = "BlueStacks 5"
	w.mu.Lock()
	w.foundAt = time.Time{}
	w.mu.Unlock()
	if got := scanNow(w); len(got) != 0 {
		t.Fatalf("BlueStacks 5: %+v", got)
	}
}
