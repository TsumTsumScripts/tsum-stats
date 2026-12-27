package starter

// Run at sign-in (Windows): a small .cmd in the user's Startup folder that
// starts the bundle's Start-Windows.cmd minimized, without opening the browser.
// The bundle's gap.ps1 (-Autostart on|off) writes the very same file.
// On a Mac: a LaunchAgent that runs the bundle's Start-Linux.sh at login.

import (
	"encoding/xml"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

const (
	autostartName  = "Tsum Tsum Starter.cmd"
	autostartLabel = "app.gap.tsum-starter" // the LaunchAgent; its file is <label>.plist
)

// A var so tests can run each on any OS.
var autostartOS = runtime.GOOS

// Autostart is what the page shows: whether the file is there, and for which folder.
type Autostart struct {
	Supported bool   `json:"supported"`
	On        bool   `json:"on"`    // set for this bundle
	Other     string `json:"other"` // set, but for another folder's Start-Windows.cmd
	Path      string `json:"path"`  // the Startup file, or the LaunchAgent
	Mac       bool   `json:"mac"`
}

func startupDir() string {
	if autostartOS == "darwin" {
		home, err := os.UserHomeDir()
		if err != nil {
			return ""
		}
		return filepath.Join(home, "Library", "LaunchAgents")
	}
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

// autostartPlist runs the launcher at login, once: Stop on the page ends it until
// the next login. AbandonProcessGroup leaves adb's server up when it ends.
// The PATH is for an adb from Homebrew; launchd's own has only the system folders.
func autostartPlist(launcher, log string) string {
	esc := func(s string) string {
		var b strings.Builder
		_ = xml.EscapeText(&b, []byte(s))
		return b.String()
	}
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Starts the Tsum Tsum starter at login. Turn it off on the starter page, or delete this file. -->
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>` + autostartLabel + `</string>
	<key>ProgramArguments</key>
	<array>
		<string>/bin/bash</string>
		<string>` + esc(launcher) + `</string>
		<string>--yes</string>
	</array>
	<key>EnvironmentVariables</key>
	<dict>
		<key>GAP_STARTER_NO_BROWSER</key>
		<string>1</string>
		<key>PATH</key>
		<string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
	</dict>
	<key>RunAtLoad</key>
	<true/>
	<key>AbandonProcessGroup</key>
	<true/>
	<key>LimitLoadToSessionType</key>
	<string>Aqua</string>
	<key>StandardOutPath</key>
	<string>` + esc(log) + `</string>
	<key>StandardErrorPath</key>
	<string>` + esc(log) + `</string>
</dict>
</plist>
`
}

// plistLauncher is the Start-Linux.sh a LaunchAgent of ours runs, "" when unreadable.
func plistLauncher(b []byte) string {
	d := xml.NewDecoder(strings.NewReader(string(b)))
	for {
		t, err := d.Token()
		if err != nil {
			return ""
		}
		if el, ok := t.(xml.StartElement); ok && el.Name.Local == "string" {
			var v string
			if d.DecodeElement(&v, &el) == nil && filepath.Base(v) == "Start-Linux.sh" {
				return v
			}
		}
	}
}

func (s *Starter) launcher() string {
	if autostartOS == "darwin" {
		return filepath.Join(s.bundle, "Start-Linux.sh") // one script for macOS and Linux
	}
	return filepath.Join(s.bundle, "Start-Windows.cmd")
}

func (s *Starter) autostart() Autostart {
	mac := autostartOS == "darwin"
	a := Autostart{Supported: (mac || autostartOS == "windows") && startupDir() != "", Mac: mac}
	if !a.Supported {
		return a
	}
	a.Path = filepath.Join(startupDir(), autostartName)
	if mac {
		a.Path = filepath.Join(startupDir(), autostartLabel+".plist")
	}
	b, err := os.ReadFile(a.Path)
	if err != nil {
		return a
	}
	if mac {
		target := plistLauncher(b)
		a.On = target == s.launcher()
		if !a.On {
			a.Other = target
		}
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
		return a, errors.New("starting at sign-in is offered on Windows and macOS only")
	}
	if on {
		if err := os.MkdirAll(filepath.Dir(a.Path), 0o755); err != nil {
			return a, err
		}
		text := autostartScript(s.launcher())
		if a.Mac {
			text = autostartPlist(s.launcher(), filepath.Join(s.bundle, "autostart.log"))
		}
		if err := os.WriteFile(a.Path, []byte(text), 0o644); err != nil {
			return a, err
		}
	} else if err := os.Remove(a.Path); err != nil && !os.IsNotExist(err) {
		return a, err
	}
	return s.autostart(), nil
}
