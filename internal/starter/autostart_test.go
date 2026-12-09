package starter

import (
	"os"
	"strings"
	"testing"
)

func TestAutostart(t *testing.T) {
	old := autostartSupported
	autostartSupported = true
	t.Cleanup(func() { autostartSupported = old })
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
