package starter

// BlueStacks Air on macOS. The instances and their adb ports come from
// bluestacks.conf; an instance is its "BlueStacks --instance <Name>" process.
// Asking the app to quit (osascript) brings up its confirm dialog, so a restart
// sends SIGTERM to that one process, then opens the instance again.

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"time"
)

func hostEmulators() []Emulator {
	return []Emulator{&bsAirEmu{}}
}

type bsAirEmu struct{ app, conf string }

func (*bsAirEmu) Host() string  { return "bluestacks" }
func (*bsAirEmu) Label() string { return bsAirLabel }

func (*bsAirEmu) Find() Emulator {
	home, _ := os.UserHomeDir()
	conf := os.Getenv("GAP_BLUESTACKS_CONF")
	if conf == "" {
		conf = "/Users/Shared/Library/Application Support/BlueStacks/bluestacks.conf"
	}
	for _, p := range []string{os.Getenv("GAP_BLUESTACKS_APP"), "/Applications/BlueStacks.app", filepath.Join(home, "Applications", "BlueStacks.app")} {
		if st, err := os.Stat(p); p != "" && err == nil && st.IsDir() {
			return &bsAirEmu{app: p, conf: conf}
		}
	}
	return nil
}

func (b *bsAirEmu) Instances(ctx context.Context) ([]EmuInstance, error) {
	list, _, err := b.list(ctx)
	return list, err
}

// list is the instances and the processes running each of them.
func (b *bsAirEmu) list(ctx context.Context) ([]EmuInstance, map[string][]bsAirProc, error) {
	conf, err := os.ReadFile(b.conf)
	if err != nil {
		return nil, nil, err
	}
	ps, err := runCmd(ctx, 5*time.Second, "ps", "-axww", "-o", "pid=,command=")
	if err != nil {
		return nil, nil, fmt.Errorf("could not list the running programs: %w", err)
	}
	// lsof exits 1 when it has nothing to list or skipped something.
	ls, _ := runCmd(ctx, 10*time.Second, "lsof", "-nP", "-iTCP", "-sTCP:LISTEN", "-Fpn")
	list, procs := bsAirInstances(parseBlueStacksConf(string(conf)), parseBsAirProcs(ps), parseListeners(ls))
	return list, procs, nil
}

// Restart ends the instance's own process (SIGTERM, then SIGKILL after 20 s)
// and opens it again, hidden if it was. Other instances are left alone.
func (b *bsAirEmu) Restart(ctx context.Context, in EmuInstance, logf func(string)) error {
	hidden := false
	for _, step := range []struct {
		sig  string
		wait time.Duration
	}{{"-TERM", 20 * time.Second}, {"-KILL", 10 * time.Second}} {
		_, procs, err := b.list(ctx)
		if err != nil {
			return err
		}
		if len(procs[in.ID]) == 0 {
			break
		}
		for _, p := range procs[in.ID] {
			hidden = hidden || p.Hidden
			logf(fmt.Sprintf("kill %s %d (BlueStacks %s)", step.sig, p.PID, in.ID))
			out, _ := runCmd(ctx, 5*time.Second, "kill", step.sig, strconv.Itoa(p.PID))
			logLines(logf, out)
		}
		if !waitStopped(ctx, b, in.ID, step.wait) && step.sig == "-KILL" {
			return fmt.Errorf("BlueStacks Air instance %s did not close", in.ID)
		}
	}
	// -n: with another instance running, open would only bring that one forward.
	args := []string{"-g", "-n", "-a", b.app, "--args", "--instance", in.ID}
	if hidden {
		args = append(args, "--hidden")
	}
	logf("open " + b.app + " --instance " + in.ID)
	out, err := runCmd(ctx, 30*time.Second, "open", args...)
	logLines(logf, out)
	return err
}
