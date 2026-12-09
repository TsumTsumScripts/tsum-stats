package starter

// Run at sign-in (Windows): a small .cmd in the user's Startup folder that
// starts the bundle's Start-Windows.cmd minimized, without opening the browser.
// The bundle's gap.ps1 (-Autostart on|off) writes the very same file.

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

const autostartName = "Tsum Tsum Starter.cmd"

// A var so tests can run it off Windows.
var autostartSupported = runtime.GOOS == "windows"

// Autostart is what the page shows: whether the file is there, and for which folder.
type Autostart struct {
	Supported bool   `json:"supported"`
	On        bool   `json:"on"`    // set for this bundle
	Other     string `json:"other"` // set, but for another folder's Start-Windows.cmd
	Path      string `json:"path"`  // the Startup file
}

func startupDir() string {
	appData := os.Getenv("APPDATA")
	if appData == "" {
		return ""
	}
	return filepath.Join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "Startup")
}

// autostartScript is the file's text. chcp 65001 lets cmd read a non-ASCII
// folder name from this UTF-8 file; GAP_STARTER_NO_BROWSER keeps the browser shut.
func autostartScript(launcher string) string {
	return strings.Join([]string{
		"@echo off",
		"rem Starts the Tsum Tsum starter at sign-in. Turn it off on the starter page, or delete this file.",
		"chcp 65001 >nul",
		`set "GAP_STARTER_NO_BROWSER=1"`,
		`start "Tsum Tsum Starter" /min "` + launcher + `"`,
		"",
	}, "\r\n")
}

func (s *Starter) launcher() string { return filepath.Join(s.bundle, "Start-Windows.cmd") }

func (s *Starter) autostart() Autostart {
	a := Autostart{Supported: autostartSupported && startupDir() != ""}
	if !a.Supported {
		return a
	}
	a.Path = filepath.Join(startupDir(), autostartName)
	b, err := os.ReadFile(a.Path)
	if err != nil {
		return a
	}
	for _, line := range strings.Split(string(b), "\n") {
		line = strings.TrimSpace(line)
		if i := strings.LastIndex(line, `/min "`); strings.HasPrefix(line, "start ") && i >= 0 {
			target := strings.TrimSuffix(line[i+len(`/min "`):], `"`)
			if strings.EqualFold(filepath.Clean(target), filepath.Clean(s.launcher())) {
				a.On = true
			} else {
				a.Other = target
			}
		}
	}
	return a
}

func (s *Starter) setAutostart(on bool) (Autostart, error) {
	a := s.autostart()
	if !a.Supported {
		return a, errors.New("starting at sign-in is offered on Windows only")
	}
	if on {
		if err := os.MkdirAll(filepath.Dir(a.Path), 0o755); err != nil {
			return a, err
		}
		if err := os.WriteFile(a.Path, []byte(autostartScript(s.launcher())), 0o644); err != nil {
			return a, err
		}
	} else if err := os.Remove(a.Path); err != nil && !os.IsNotExist(err) {
		return a, err
	}
	return s.autostart(), nil
}
