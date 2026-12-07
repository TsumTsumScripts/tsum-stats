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
	"sort"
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
// on, and returns them (own serial -> device). Off in watch.json takes effect at once.
func (w *Watcher) helpScan(ctx context.Context) map[string]helped {
	w.mu.Lock()
	if !w.helpOnLocked() {
		w.helped, w.helpWhy = nil, "Restart help is off in watch.json."
		if w.cfgErr != "" || !w.cfgOK {
			w.helpWhy = "Restart help is off until watch.json can be read."
		}
		w.mu.Unlock()
		return nil
	}
	if !w.helpAt.IsZero() && time.Since(w.helpAt) < helpEvery {
		out := w.helped
		w.mu.Unlock()
		return out
	}
	w.helpAt = time.Now()
	w.mu.Unlock()

	set, why := w.helpFind(ctx)
	w.mu.Lock()
	defer w.mu.Unlock()
	now := time.Now()
	for own, h := range w.helped { // keep one mid-restart, so GAP is started after it
		d := w.devs[own]
		if _, ok := set[own]; ok || why != "" || !now.Before(h.until) || d == nil || !(now.Before(d.state.GraceUntil) || d.state.StartAfter) {
			continue
		}
		if off, watched := w.excludedLocked(own, h.inst, d.state.BootID); !off && !watched {
			set[own] = h
		}
	}
	w.helped, w.helpWhy = set, why
	return set
}

// helpFind lists the running MuMu instances with GAP installed that no entry
// turns off or puts under watch mode. It reads the boot id of every local serial,
// so an entry on any of an instance's serials (5555, emulator-5554, 16384) counts.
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
	if !w.lease() {
		return map[string]helped{}, "Restart help runs in another starter on this computer: " + w.leaseOwner() + "."
	}
	state := map[string]string{}
	for _, d := range w.s.listDevices(ctx) {
		state[d.serial] = d.state
	}
	w.mu.Lock()
	own := map[string]bool{}
	for _, in := range insts {
		if until, skip := w.notInstalled[ownSerial(in)]; !skip || time.Now().After(until) {
			own[ownSerial(in)] = true
		}
	}
	w.mu.Unlock()
	read := map[string]bool{} // serial -> also ask whether GAP is installed
	for serial := range own {
		read[serial] = true
	}
	for serial, st := range state {
		if host, _, ok := serialPort(serial); ok && isLoopback(host) && st == "device" && !own[serial] {
			read[serial] = false
		}
	}
	type probe struct {
		boot      string
		installed bool
		booted    bool // sys.boot_completed: pm answers for certain only then
	}
	probes := map[string]probe{}
	var mu sync.Mutex
	var wg sync.WaitGroup
	for serial, pm := range read {
		wg.Add(1)
		go func() {
			defer wg.Done()
			cmd := "cat /proc/sys/kernel/random/boot_id"
			if pm {
				if state[serial] != "device" {
					_, _ = w.s.run(ctx, 5*time.Second, "connect", serial)
				}
				cmd += "; echo booted=$(getprop sys.boot_completed); pm path " + gapPkg
			}
			out, _ := w.s.run(ctx, 8*time.Second, "-s", serial, "shell", cmd)
			boot, rest, _ := strings.Cut(strings.TrimSpace(out), "\n")
			if boot = strings.TrimSpace(boot); len(boot) != 36 { // not a boot id: no answer
				return
			}
			mu.Lock()
			probes[serial] = probe{boot, strings.Contains(rest, "package:"), strings.Contains(rest, "booted=1")}
			mu.Unlock()
		}()
	}
	wg.Wait()

	w.mu.Lock()
	defer w.mu.Unlock()
	set := map[string]helped{}
	last := w.helpGroup
	w.helpNot, w.helpGroup = map[string]string{}, map[string][]string{}
	for _, in := range insts {
		o := ownSerial(in)
		p, ok := probes[o]
		switch {
		case !own[o]:
			w.helpNot[o] = "GAP is not installed."
			continue
		case !ok:
			w.helpNot[o] = "Its adb port " + strconv.Itoa(in.Port) + " does not answer."
			if g, had := last[o]; had { // mid-restart: its serials still count for entries
				w.helpGroup[o] = g
			}
			continue
		case !p.installed && !p.booted: // pm may not answer yet: asked again next minute
			w.helpNot[o] = "Android is starting."
			continue
		case !p.installed:
			w.notInstalled[o] = time.Now().Add(helpKeep) // asked again in 10 minutes
			w.helpNot[o] = "GAP is not installed."
			continue
		}
		group := []string{o}
		for serial, q := range probes {
			if serial != o && q.boot == p.boot {
				group = append(group, serial)
			}
		}
		sort.Strings(group[1:])
		w.helpGroup[o] = group
		off, watched := w.excludedLocked(o, in.ID, p.boot)
		if off {
			w.helpNot[o] = "Turned off for this emulator."
			continue
		}
		if watched {
			continue // watch mode covers it
		}
		set[o] = helped{inst: in.ID, twins: group[1:], until: time.Now().Add(helpKeep)}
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

// excludedLocked: an entry turns restart help off for this instance (off), or
// puts it under watch mode (watched). An entry counts on the instance key, on
// any serial seen in its boot (helpGroup), or on a serial that maps to it.
// Caller holds mu.
func (w *Watcher) excludedLocked(own, inst, boot string) (off, watched bool) {
	serials := append([]string{instKey(inst), own}, w.helpGroup[own]...)
	for _, serial := range serials {
		if c, ok := w.cfg.Devices[serial]; ok {
			if c.On {
				watched = true
			} else {
				off = true
			}
		}
	}
	for serial, c := range w.cfg.Devices {
		if strings.HasPrefix(serial, "mumu:") {
			continue
		}
		mapped := false
		if m := w.mappingLocked(serial); m.Match != nil && m.Match.Host == "mumu" && m.Match.ID == inst {
			mapped = true
		}
		if d := w.devs[serial]; d != nil && boot != "" && d.state.BootID == boot {
			mapped = true
		}
		if mapped {
			if c.On {
				watched = true
			} else {
				off = true
			}
		}
	}
	return off, watched
}

// offLocked: restart help is turned off for this instance. Caller holds mu.
func (w *Watcher) offLocked(own, inst string) bool {
	off, _ := w.excludedLocked(own, inst, "")
	return off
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
		age := time.Since(time.Unix(sec, 0))
		if owner != w.s.bundle && age < leaseFor && age > -leaseFor { // one from the future: the clock went back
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
	// Two starters taking it at once both rename; the file says who won.
	b, _ = os.ReadFile(w.leasePath)
	owner, _, _ := strings.Cut(strings.TrimSpace(string(b)), "\n")
	return owner == w.s.bundle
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

// kept is the part of a device's watchState that outlives a restart of the
// starter (watch-state.json): Stop, the emulator restart history and limits, and
// restart help's start after its own restart. What adb saw (dead since, grace,
// reconnects, rooted) is not kept: it is seen again within a check.
type kept struct {
	BootID      string      `json:"bootId,omitempty"`
	UserStopped bool        `json:"userStopped,omitempty"`
	EmuRestarts []time.Time `json:"emuRestarts,omitempty"`
	EmuAt       time.Time   `json:"emuAt,omitzero"`
	EmuFailures int         `json:"emuFailures,omitempty"`
	StartAfter  bool        `json:"startAfter,omitempty"`
	StartFrom   string      `json:"startFrom,omitempty"`
}

func keptOf(st watchState) kept {
	return kept{st.BootID, st.UserStopped, st.EmuRestarts, st.EmuAt, st.EmuFailures, st.StartAfter, st.StartFrom}
}

// loadState reads watch-state.json. Caller holds mu.
func (w *Watcher) loadState() {
	b, err := os.ReadFile(w.statePath)
	if err != nil {
		return
	}
	var m map[string]kept
	if json.Unmarshal(b, &m) != nil {
		return
	}
	for serial, k := range m {
		st := &w.dev(serial).state
		st.BootID, st.UserStopped, st.EmuRestarts, st.EmuAt, st.EmuFailures = k.BootID, k.UserStopped, k.EmuRestarts, k.EmuAt, k.EmuFailures
		st.StartAfter, st.StartFrom = k.StartAfter, k.StartFrom
	}
}

// saveStateLocked writes watch-state.json when it changed. Caller holds mu.
func (w *Watcher) saveStateLocked() {
	m := map[string]kept{}
	for serial, d := range w.devs {
		if k := keptOf(d.state); k.BootID != "" || k.UserStopped || len(k.EmuRestarts) > 0 || k.EmuFailures > 0 || k.StartAfter {
			m[serial] = k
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
