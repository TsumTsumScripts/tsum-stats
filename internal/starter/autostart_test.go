package starter

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestAutostart(t *testing.T) {
	old := autostartOS
	autostartOS = "windows"
	t.Cleanup(func() { autostartOS = old })
	t.Setenv("APPDATA", t.TempDir())

	s := &Starter{bundle: t.TempDir()}
	if a := s.autostart(); !a.Supported || a.On || a.Other != "" {
		t.Fatalf("fresh: %+v", a)
	}
	a, err := s.setAutostart(true)
	if err != nil || !a.On {
		t.Fatalf("on: %+v %v", a, err)
	}
	b, _ := os.ReadFile(a.Path)
	if !strings.Contains(string(b), "GAP_STARTER_NO_BROWSER=1") || !strings.Contains(string(b), "\r\n") {
		t.Fatalf("script: %q", b)
	}

	// Another bundle sees the file as someone else's.
	other := &Starter{bundle: t.TempDir()}
	if o := other.autostart(); o.On || o.Other != s.launcher() {
		t.Fatalf("other: %+v", o)
	}

	if a, err = s.setAutostart(false); err != nil || a.On {
		t.Fatalf("off: %+v %v", a, err)
	}
	if _, err := s.setAutostart(false); err != nil {
		t.Fatalf("off twice: %v", err)
	}
}

func TestAutostartMac(t *testing.T) {
	old := autostartOS
	autostartOS = "darwin"
	t.Cleanup(func() { autostartOS = old })
	t.Setenv("HOME", t.TempDir())
	t.Setenv("USERPROFILE", os.Getenv("HOME")) // os.UserHomeDir on Windows

	s := &Starter{bundle: filepath.Join(t.TempDir(), "Tom & <Jerry>")}
	if a := s.autostart(); !a.Supported || !a.Mac || a.On || a.Other != "" {
		t.Fatalf("fresh: %+v", a)
	}
	a, err := s.setAutostart(true)
	if err != nil || !a.On || filepath.Base(a.Path) != "app.gap.tsum-starter.plist" {
		t.Fatalf("on: %+v %v", a, err)
	}
	if lint, err := exec.LookPath("plutil"); err == nil {
		if out, err := exec.Command(lint, "-lint", a.Path).CombinedOutput(); err != nil {
			t.Fatalf("plutil: %s", out)
		}
	}
	other := &Starter{bundle: t.TempDir()}
	if o := other.autostart(); o.On || o.Other != s.launcher() {
		t.Fatalf("other: %+v", o)
	}
	if a, err = s.setAutostart(false); err != nil || a.On {
		t.Fatalf("off: %+v %v", a, err)
	}
}
