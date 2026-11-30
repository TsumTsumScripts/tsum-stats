package main

import (
	"bufio"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/TsumTsumScripts/tsum-stats/internal/stats"
)

// The pin file Tsum Tsum Stats updates itself from (version, then url_/sha256_/size_
// per system), written by tools/build.sh. Set by the build; empty
// turns updating off, as in a `go run` checkout.
var updateURL = ""

// This program's file, as it was when it started (main sets it first thing).
// Asked later, Linux answers with where the running file went: after an update
// that is the removed .old.
var exePath string

// executable is this program's file, symlinks resolved.
func executable() (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	return filepath.EvalSymlinks(exe)
}

// parsePin reads the pin's key=value lines; comments and blanks are skipped.
func parsePin(text string) map[string]string {
	kv := map[string]string{}
	sc := bufio.NewScanner(strings.NewReader(text))
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if k, v, ok := strings.Cut(line, "="); ok {
			kv[strings.TrimSpace(k)] = strings.TrimSpace(v)
		}
	}
	return kv
}

// newerVersion reports whether dotted version a is newer than b.
func newerVersion(a, b string) bool {
	as, bs := strings.Split(a, "."), strings.Split(b, ".")
	for i := 0; i < len(as) || i < len(bs); i++ {
		var x, y int
		if i < len(as) {
			x, _ = strconv.Atoi(as[i])
		}
		if i < len(bs) {
			y, _ = strconv.Atoi(bs[i])
		}
		if x != y {
			return x > y
		}
	}
	return false
}

// fetchPin reads the published pin.
func fetchPin(pinURL string) (map[string]string, error) {
	client := &http.Client{Timeout: 5 * time.Second}
	resp, err := client.Get(pinURL)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%s answered %s", pinURL, resp.Status)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, err
	}
	return parsePin(string(body)), nil
}

// latestVersion is the version the pin publishes.
func latestVersion(pinURL string) (string, error) {
	pin, err := fetchPin(pinURL)
	if err != nil {
		return "", err
	}
	if pin["version"] == "" {
		return "", fmt.Errorf("%s names no version", pinURL)
	}
	return pin["version"], nil
}

// selfUpdate replaces this binary with the pinned one when the pin is newer.
// It returns true when it did, so the caller can start the new one. A failed
// check or download changes nothing: the running version stays usable.
func selfUpdate(pinURL string, log func(string, ...any)) (bool, error) {
	pin, err := fetchPin(pinURL)
	if err != nil {
		return false, err
	}
	if !newerVersion(pin["version"], version) {
		return false, nil
	}

	key := runtime.GOOS + "_" + runtime.GOARCH
	url, want := pin["url_"+key], pin["sha256_"+key]
	if url == "" || want == "" {
		return false, fmt.Errorf("version %s is not built for %s", pin["version"], key)
	}
	exe := exePath
	if exe == "" {
		if exe, err = executable(); err != nil {
			return false, err
		}
	}
	// Already the published file, though it reports an older version (a build
	// stamped wrong): installing it again would restart onto itself for ever.
	if have, err := fileSHA256(exe); err == nil && have == want {
		log("This copy is the published %s already, though it reports %s; not updating.", pin["version"], version)
		return false, nil
	}

	log("Updating Tsum Tsum Stats %s -> %s ...", version, pin["version"])
	tmp := exe + ".download"
	got, err := download(url, tmp)
	if err != nil {
		os.Remove(tmp)
		return false, err
	}
	if got != want {
		os.Remove(tmp)
		return false, fmt.Errorf("the download did not match its checksum and was deleted")
	}
	log("sha256 ok")
	if err := os.Chmod(tmp, 0o755); err != nil {
		os.Remove(tmp)
		return false, err
	}
	if err := swapBinary(exe, tmp); err != nil {
		os.Remove(tmp)
		return false, err
	}
	log("Installed tsum-stats %s.", pin["version"])
	return true, nil
}

// fileSHA256 is the sha256 of the file at path.
func fileSHA256(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// download saves url to path and returns the file's sha256. A download that
// stalls gives up, so an update running in the background cannot hang for ever.
func download(url, path string) (string, error) {
	client := &http.Client{Timeout: 15 * time.Minute}
	resp, err := client.Get(url)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("%s answered %s", url, resp.Status)
	}
	f, err := os.Create(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(io.MultiWriter(f, h), resp.Body); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// How often a running tsum-stats looks for a newer version.
const updateEvery = time.Hour

// autoUpdate is tsum-stats serving without the starter (which has its own,
// internal/starter/update.go): every updateEvery it installs a newer version
// as soon as one is out (the new binary waits on disk while this one runs on),
// then, once a restart would cut nothing short (stats.Quiet), stops the server
// so main starts the new binary.
func autoUpdate(server *http.Server, quiet *stats.Quiet, relaunch *atomic.Bool) {
	installed := false
	for {
		next := time.Now().Add(updateEvery)
		if !installed {
			done, err := selfUpdate(updateURL, log.Printf)
			if err != nil {
				log.Printf("update check skipped: %v", err)
			}
			installed = done
		}
		if installed && quiet.Hold(next, nil) {
			log.Printf("Restarting on the new version ...")
			relaunch.Store(true)
			stats.StopServing(server)
			return
		}
		time.Sleep(time.Until(next))
	}
}

// withoutOpen is args less --open: a restart's page is already open, and
// reloads itself.
func withoutOpen(args []string) []string {
	out := make([]string, 0, len(args))
	for _, a := range args {
		if a == "--open" || strings.HasPrefix(a, "--open=") {
			continue
		}
		out = append(out, a)
	}
	return out
}

// restart starts the (just replaced) binary with args in place of this one.
// Where the system can, the process becomes the new program: same process, its
// files and sockets closed on the way. Windows cannot, so there it runs the new
// one and exits with its status.
func restart(args []string) {
	exe := exePath
	if exe == "" {
		var err error
		if exe, err = executable(); err != nil {
			return
		}
	}
	if runtime.GOOS != "windows" {
		err := syscall.Exec(exe, append([]string{exe}, args...), os.Environ())
		log.Printf("could not restart in place (%v); starting the new version beside this one", err)
	}
	cmd := exec.Command(exe, args...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	if err := cmd.Run(); err != nil {
		if ee, ok := err.(*exec.ExitError); ok {
			os.Exit(ee.ExitCode())
		}
		os.Exit(1)
	}
	os.Exit(0)
}

// clearOld removes the binaries earlier updates renamed away.
func clearOld() {
	if exePath != "" {
		clearOldOf(exePath)
	}
}

// clearOldOf removes exe.old and every exe.old-<n>; one still running stays
// until a later start.
func clearOldOf(exe string) {
	os.Remove(exe + ".old")
	dir, base := filepath.Split(exe)
	entries, _ := os.ReadDir(filepath.Clean(dir))
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), base+".old-") {
			os.Remove(filepath.Join(dir, e.Name()))
		}
	}
}

// How long swapBinary waits between tries of a rename that failed: antivirus
// scanning a fresh exe holds it for a moment. A var so tests can shorten it.
var renameWaits = []time.Duration{250 * time.Millisecond, 500 * time.Millisecond, time.Second, 2 * time.Second}

// swapBinary puts the checked download tmp in place of exe. Windows cannot
// overwrite a running exe but can rename it away, to exe.old, which the next
// start deletes. On failure exe is left as it was.
func swapBinary(exe, tmp string) error {
	old := exe + ".old"
	if err := os.Remove(old); err != nil && !errors.Is(err, fs.ErrNotExist) {
		// An earlier update's .old is still locked (that copy still running,
		// or read-only): step around it rather than fail on it.
		old = fmt.Sprintf("%s.old-%d", exe, time.Now().UnixNano())
	}
	if err := retryRename(exe, old); err != nil {
		return lockedHint(err)
	}
	if err := retryRename(tmp, exe); err != nil {
		os.Rename(old, exe)
		return lockedHint(err)
	}
	os.Remove(old) // fails on Windows while running; the next start clears it
	return nil
}

// retryRename renames from to to, trying again after each of renameWaits.
func retryRename(from, to string) error {
	err := os.Rename(from, to)
	for _, d := range renameWaits {
		if err == nil {
			break
		}
		time.Sleep(d)
		err = os.Rename(from, to)
	}
	return err
}

// lockedHint adds what to do to an access-denied error, which here means
// something else holds the program open.
func lockedHint(err error) error {
	if !errors.Is(err, fs.ErrPermission) {
		return err
	}
	return fmt.Errorf("%w (another copy of tsum-stats may still be running, or antivirus may be scanning it: "+
		"close the starter, end any tsum-stats in Task Manager, and start it again)", err)
}
