package starter

// Restart help: what a running MuMu instance with GAP installed gets while the
// starter runs, without watch mode (decideHelp). It runs on the instance's own
// port (127.0.0.1:16384 + 32i), which maps to the instance directly; a second
// port (5555, emulator-5554, ...) of the same boot only shares its locks.
// watch.json "restartHelp": "off" turns it off; an explicit device entry wins.

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	helpEvery = time.Minute      // how often the helped set is worked out again
	helpKeep  = 10 * time.Minute // a helped device mid-restart stays helped this long
	leaseFor  = 90 * time.Second // another starter's lease older than this is taken over
	gapPkg    = "com.generalautomation.platform"
)

// helped is one device restart help runs on.
type helped struct {
	inst  string    // MuMu instance index
	twins []string  // its other serials in the same boot: their locks are taken too
	until time.Time // kept this long after it stops qualifying, while a restart is under way
}

// instKey is the watch.json key that follows a MuMu instance across its serials.
func instKey(id string) string { return "mumu:" + id }

// helpOn: restart help is on in watch.json, and watch.json parsed. Caller holds mu.
func (w *Watcher) helpOnLocked() bool {
	return w.cfgErr == "" && w.cfgOK && w.cfg.RestartHelp != "off"
}

// helpScan works out, at most once a minute, which devices restart help runs
// on, and returns them (own serial -> device).
func (w *Watcher) helpScan(ctx context.Context) map[string]helped {
	w.mu.Lock()
	if !w.helpAt.IsZero() && time.Since(w.helpAt) < helpEvery {
		out := w.helped
		w.mu.Unlock()
		return out
	}
	w.helpAt = time.Now()
	on := w.helpOnLocked()
	w.mu.Unlock()

	set := map[string]helped{}
	why := ""
	switch {
	case !on:
		why = "Restart help is off in watch.json."
	case !w.lease():
		why = "Restart help runs in another starter on this computer: " + w.leaseOwner() + "."
	default:
		set, why = w.helpFind(ctx)
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	now := time.Now()
	for own, h := range w.helped { // keep one mid-restart, so GAP is started after it
		d := w.devs[own]
		if _, ok := set[own]; !ok && on && why == "" && now.Before(h.until) && d != nil && (now.Before(d.state.GraceUntil) || d.state.StartAfter) && !w.offLocked(own, h.inst) {
			set[own] = h
		}
	}
	w.helped, w.helpWhy = set, why
	return set
}

// helpFind lists the running MuMu instances with GAP installed and no explicit entry.
func (w *Watcher) helpFind(ctx context.Context) (map[string]helped, string) {
	w.refreshEmus(ctx, false)
	w.mu.Lock()
	var insts []EmuInstance
	for _, f := range w.found {
		for _, in := range f.Inst {
			if f.Host == "mumu" && in.Running {
				insts = append(insts, in)
			}
		}
	}
	w.mu.Unlock()
	if len(insts) == 0 {
		return map[string]helped{}, "No MuMu instance is running."
	}
	state := map[string]string{}
	for _, d := range w.s.listDevices(ctx) {
		state[d.serial] = d.state
	}
	type probe struct {
		boot      string
		installed bool
	}
	probes := map[string]probe{}
	var mu sync.Mutex
	var wg sync.WaitGroup
	for _, in := range insts {
		own := ownSerial(in)
		wg.Add(1)
		go func() {
			defer wg.Done()
			if state[own] != "device" {
				_, _ = w.s.run(ctx, 5*time.Second, "connect", own)
			}
			out, _ := w.s.run(ctx, 8*time.Second, "-s", own, "shell", "cat /proc/sys/kernel/random/boot_id; pm path "+gapPkg)
			boot, rest, _ := strings.Cut(strings.TrimSpace(out), "\n")
			if len(strings.TrimSpace(boot)) != 36 { // not a boot id: no answer
				return
			}
			mu.Lock()
			probes[own] = probe{strings.TrimSpace(boot), strings.Contains(rest, "package:")}
			mu.Unlock()
		}()
	}
	wg.Wait()

	w.mu.Lock()
	defer w.mu.Unlock()
	set := map[string]helped{}
	w.helpNot = map[string]string{}
	twins, _ := w.s.twins.Load().(map[string][]twin)
	for _, in := range insts {
		own := ownSerial(in)
		p, ok := probes[own]
		switch {
		case !ok:
			w.helpNot[own] = "Its adb port " + strconv.Itoa(in.Port) + " does not answer."
			continue
		case !p.installed:
			w.helpNot[own] = "GAP is not installed."
			continue
		case w.offLocked(own, in.ID):
			w.helpNot[own] = "Turned off for this emulator."
			continue
		case w.watchedLocked(in, p.boot):
			continue // watch mode covers it
		}
		h := helped{inst: in.ID, until: time.Now().Add(helpKeep)}
		for kept, ts := range twins { // the page's device list: serials seen in the same boot
			group := []string{kept}
			in := false
			for _, t := range ts {
				group = append(group, t.serial)
				in = in || t.boot == p.boot && (t.serial == own || kept == own)
			}
			if !in {
				continue
			}
			for _, serial := range group {
				if serial != own {
					h.twins = appendNew(h.twins, serial)
				}
			}
		}
		set[own] = h
	}
	return set, ""
}

func appendNew(list []string, s string) []string {
	for _, x := range list {
		if x == s {
			return list
		}
	}
	return append(list, s)
}

func ownSerial(in EmuInstance) string { return net.JoinHostPort("127.0.0.1", strconv.Itoa(in.Port)) }

// offLocked: an explicit off for the instance, its own serial, or a serial that
// maps to it. Caller holds mu.
func (w *Watcher) offLocked(own, inst string) bool {
	if c, ok := w.cfg.Devices[instKey(inst)]; ok && !c.On {
		return true
	}
	for serial, c := range w.cfg.Devices {
		if c.On || strings.HasPrefix(serial, "mumu:") {
			continue
		}
		if serial == own {
			return true
		}
		if m := w.mappingLocked(serial); m.Match != nil && m.Match.Host == "mumu" && m.Match.ID == inst {
			return true
		}
	}
	return false
}

// watchedLocked: watch mode is on for a serial of this instance. Caller holds mu.
func (w *Watcher) watchedLocked(in EmuInstance, boot string) bool {
	if w.cfg.Devices[instKey(in.ID)].On || w.cfg.Devices[ownSerial(in)].On {
		return true
	}
	for serial, c := range w.cfg.Devices {
		if !c.On {
			continue
		}
		if m := w.mappingLocked(serial); m.Match != nil && m.Match.Host == "mumu" && m.Match.ID == in.ID {
			return true
		}
		if d := w.devs[serial]; d != nil && d.state.BootID == boot {
			return true
		}
	}
	return false
}

// helpOf is the helped device a serial is, or is a twin of: its own serial.
func (w *Watcher) helpOfLocked(serial string) (string, bool) {
	if _, ok := w.helped[serial]; ok {
		return serial, true
	}
	for own, h := range w.helped {
		for _, t := range h.twins {
			if t == serial {
				return own, true
			}
		}
		if m := w.mappingLocked(serial); m.Match != nil && m.Match.Host == "mumu" && m.Match.ID == h.inst {
			return own, true
		}
	}
	return "", false
}

// ------------------------------------------------------------------ the lease

// lease holds restart help for this starter folder: one per computer, so two
// starters never both serve one request. A file in the user's config dir,
// renewed every scan; one not renewed for leaseFor is taken over.
func (w *Watcher) lease() bool {
	if w.leasePath == "" {
		return true // no config dir: nothing to share it with
	}
	b, err := os.ReadFile(w.leasePath)
	if err == nil {
		owner, at, _ := strings.Cut(strings.TrimSpace(string(b)), "\n")
		sec, _ := strconv.ParseInt(at, 10, 64)
		if owner != w.s.bundle && time.Since(time.Unix(sec, 0)) < leaseFor {
			return false
		}
	}
	_ = os.MkdirAll(filepath.Dir(w.leasePath), 0o755)
	tmp := w.leasePath + "." + strconv.Itoa(os.Getpid())
	if os.WriteFile(tmp, []byte(fmt.Sprintf("%s\n%d\n", w.s.bundle, time.Now().Unix())), 0o644) != nil {
		return true // can't share it: act alone, as before
	}
	if os.Rename(tmp, w.leasePath) != nil {
		os.Remove(tmp)
	}
	return true
}

func (w *Watcher) leaseOwner() string {
	b, _ := os.ReadFile(w.leasePath)
	owner, _, _ := strings.Cut(strings.TrimSpace(string(b)), "\n")
	return orDash(owner)
}

func defaultLeasePath() string {
	dir, err := os.UserConfigDir()
	if err != nil {
		return ""
	}
	return filepath.Join(dir, "gap-starter", "restart-help.lease")
}

// ------------------------------------------------------------ remembered state

// statePath is watch-state.json: each device's watchState, so a restart of the
// starter (its own updates) keeps Stop, the restart counts and limits.
func (w *Watcher) loadState() {
	b, err := os.ReadFile(w.statePath)
	if err != nil {
		return
	}
	var m map[string]watchState
	if json.Unmarshal(b, &m) != nil {
		return
	}
	for serial, st := range m {
		w.dev(serial).state = st
	}
}

// saveStateLocked writes watch-state.json when a state changed. Caller holds mu.
func (w *Watcher) saveStateLocked() {
	m := map[string]watchState{}
	for serial, d := range w.devs {
		if d.state.BootID != "" || d.state.UserStopped || len(d.state.EmuRestarts) > 0 || d.state.EmuFailures > 0 || d.state.StartAfter {
			m[serial] = d.state
		}
	}
	b, err := json.MarshalIndent(m, "", "  ")
	if err != nil || string(b) == w.stateSaved {
		return
	}
	tmp := w.statePath + ".tmp"
	if os.WriteFile(tmp, b, 0o644) == nil && os.Rename(tmp, w.statePath) == nil {
		w.stateSaved = string(b)
	}
}

// ------------------------------------------------------------------ migration

// seedOffs is run once when watch.json is older than restart help: a device whose
// last on/off in watch.log was "turned off" gets an explicit off, so restart
// help does not take over a device the user turned off. Caller holds mu.
func (w *Watcher) seedOffs() {
	last := map[string]bool{}
	for _, p := range []string{strings.TrimSuffix(w.logPath, ".log") + ".1.log", w.logPath} {
		f, err := os.Open(p)
		if err != nil {
			continue
		}
		sc := bufio.NewScanner(f)
		for sc.Scan() {
			// "2026-12-07 05:00:00 <serial> = Watch mode turned off."
			fields := strings.SplitN(sc.Text(), " ", 4)
			if len(fields) < 4 {
				continue
			}
			switch fields[3] {
			case "= Watch mode turned off.":
				last[fields[2]] = false
			case "= Watch mode turned on.":
				last[fields[2]] = true
			}
		}
		f.Close()
	}
	for serial, on := range last {
		if _, set := w.cfg.Devices[serial]; !set && !on {
			w.cfg.Devices[serial] = watchDeviceConfig{On: false}
		}
	}
}
