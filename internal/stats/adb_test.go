package stats

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"
)

// A fake adb: `shell` lists two files (and noise), `pull -a REMOTE LOCAL`
// copies $FAKE_CSV, keeping its mtime as -a does.
const fakeADB = `#!/bin/sh
case "$3" in
  shell) printf '/sdcard/Download/GeneralAutomationPlatform/tsum/tsum_record/stats_20260904.csv\r\n/sdcard/other/stats_20260905.csv\r\nfind: denied\r\n' ;;
  pull)  cp -p "$FAKE_CSV" "$6" ;;
esac
`

func TestPullImportsDeviceFiles(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the fake adb is a shell script")
	}
	dir := t.TempDir()
	adb := filepath.Join(dir, "adb")
	csv := filepath.Join(dir, "src.csv")
	_ = os.WriteFile(adb, []byte(fakeADB), 0o755)
	_ = os.WriteFile(csv, []byte(statsCSV), 0o644)
	t.Setenv("FAKE_CSV", csv)

	app := testApp(t)
	dest := filepath.Join(dir, "collected")
	p := NewPuller(adb, "", dest, NewImporter(app, []string{dest}, nil))

	res, err := p.Pull(context.Background(), []string{"127.0.0.1:16384"})
	if err != nil {
		t.Fatal(err)
	}
	r := res[0]
	if r.Found != 1 || r.Copied != 1 || r.Result.Rounds != 2 || r.Error != "" {
		t.Fatalf("first pull: %+v", r)
	}
	if _, err := os.Stat(filepath.Join(dest, "127.0.0.1_16384", "tsum", "tsum_record", "stats_20260904.csv")); err != nil {
		t.Fatal("the device layout should be kept under collected/<serial>/")
	}
	// The same file again is recognised, not re-read.
	res, _ = p.Pull(context.Background(), []string{"127.0.0.1:16384"})
	if res[0].Result.Unchanged != 1 || res[0].Result.Rounds != 0 {
		t.Fatalf("second pull: %+v", res[0])
	}
}

// A fake adb with one ready device, one unauthorized and one without stats.
// The size and mtime `stat` reports are the source file's; pulls are logged.
const fakeAutoADB = `#!/bin/sh
F=/sdcard/Download/GeneralAutomationPlatform/tsum/tsum_record/tsum_list_20260904-101500.csv
case "$1" in
  devices) printf 'List of devices attached\nemu-1 device model:A\nphone-2 unauthorized\nphone-3 device model:B\n'; exit ;;
  connect) exit ;;
esac
case "$3" in
  shell)
    case "$4" in
      *boot_id*) echo "boot-$2" ;;
      *) echo "$2" >> "$FAKE_CSV.asked"; [ "$2" = emu-1 ] || exit 0
        case "$4" in
          *"stat -c"*) echo "$(wc -c < "$FAKE_CSV" | tr -d ' ') $(cat "$FAKE_CSV.mtime") $F" ;;
          *) echo "$F" ;;
        esac ;;
    esac ;;
  pull) echo "$2" >> "$FAKE_CSV.pulls"
    if [ -f "$FAKE_CSV.cut" ]; then head -c "$(cat "$FAKE_CSV.cut")" "$FAKE_CSV" > "$6"; exit 1; fi
    cp -p "$FAKE_CSV" "$6" ;;
esac
`

func TestAutomaticImport(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the fake adb is a shell script")
	}
	dir := t.TempDir()
	adb := filepath.Join(dir, "adb")
	csv := filepath.Join(dir, "src.csv")
	write := func(text string, at int64) {
		t.Helper()
		for f, s := range map[string]string{csv: text, csv + ".mtime": strconv.FormatInt(at, 10)} {
			if err := os.WriteFile(f, []byte(s), 0o644); err != nil {
				t.Fatal(err)
			}
		}
		if err := os.Chtimes(csv, time.Unix(at, 0), time.Unix(at, 0)); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(adb, []byte(fakeAutoADB), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("FAKE_CSV", csv)
	const header = "order,tsum,name,level,level_cap,skill,skill_max,acquired\n"
	write(header+"1,tsum_mickey,Mickey,10,50,1,6,2026-01-01\n", 1700000000)

	app := testApp(t)
	dest := filepath.Join(dir, "collected")
	imported := make(chan ImportResult, 10)
	p := NewPuller(adb, "", dest, NewImporter(app, []string{dest}, func(r ImportResult) { imported <- r }))
	pulls := func() int {
		b, _ := os.ReadFile(csv + ".pulls")
		return strings.Count(string(b), "\n")
	}

	// Nothing was ever imported from a device: not one is even asked.
	p.pullAll(context.Background())
	if _, err := os.Stat(csv + ".asked"); len(imported) != 0 || !os.IsNotExist(err) {
		t.Fatal("a device never imported from should be left alone")
	}
	if _, err := p.Pull(context.Background(), []string{"emu-1"}); err != nil {
		t.Fatal(err)
	}
	if len(imported) != 1 || (<-imported).Lists != 1 || pulls() != 1 {
		t.Fatalf("first import: %d pulls", pulls())
	}
	p.pullAll(context.Background())
	if len(imported) != 0 || pulls() != 1 {
		t.Fatalf("an unchanged file should not be copied again: %d pulls", pulls())
	}
	if b, _ := os.ReadFile(csv + ".asked"); strings.Contains(string(b), "phone") {
		t.Fatalf("only the device imported from before should be asked for files: %q", b)
	}
	write(header+"1,tsum_mickey,Mickey,11,50,2,6,2026-01-01\n2,tsum_minnie,Minnie,1,50,1,6,2026-01-02\n", 1700000100)

	// The timer picks up the change, and stops when told to.
	old := autoPullDelay
	autoPullDelay = time.Millisecond
	defer func() { autoPullDelay = old }()
	stop, done := make(chan struct{}), make(chan struct{})
	go func() { p.Run(50*time.Millisecond, stop); close(done) }()
	select {
	case r := <-imported:
		if r.Lists != 1 {
			t.Fatalf("changed list: %+v", r)
		}
	case <-time.After(20 * time.Second):
		t.Fatal("the timer imported nothing")
	}
	// And again an interval later.
	write(header+"1,tsum_mickey,Mickey,12,50,2,6,2026-01-01\n", 1700000200)
	select {
	case <-imported:
	case <-time.After(20 * time.Second):
		t.Fatal("the timer ran only once")
	}
	close(stop)
	select {
	case <-done:
	case <-time.After(20 * time.Second):
		t.Fatal("Run should end when stop is closed")
	}
	p.Run(0, nil) // off: returns at once
}

// A copy cut short is not imported, and the good copy from before stays.
func TestPullCutShort(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the fake adb is a shell script")
	}
	dir := t.TempDir()
	adb, csv := filepath.Join(dir, "adb"), filepath.Join(dir, "src.csv")
	list := "order,tsum,name,level,level_cap,skill,skill_max,acquired\n1,tsum_mickey,Mickey,10,50,1,6,2026-01-01\n"
	for f, s := range map[string]string{adb: fakeAutoADB, csv: list, csv + ".mtime": "1", csv + ".cut": "70"} {
		if err := os.WriteFile(f, []byte(s), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("FAKE_CSV", csv)
	dest := filepath.Join(dir, "collected")
	p := NewPuller(adb, "", dest, NewImporter(testApp(t), []string{dest}, nil))
	to := filepath.Join(dest, "emu-1", "tsum", "tsum_record", "tsum_list_20260904-101500.csv")

	for _, before := range []string{"", list} {
		if before != "" {
			if err := os.WriteFile(to, []byte(before), 0o644); err != nil {
				t.Fatal(err)
			}
		}
		res, err := p.Pull(context.Background(), []string{"emu-1"})
		if err != nil {
			t.Fatal(err)
		}
		if r := res[0]; r.Copied != 0 || r.Result.Files != 0 || len(r.Result.Errors) != 1 {
			t.Fatalf("a cut copy should only be an error: %+v", r)
		}
		if b, _ := os.ReadFile(to); string(b) != before {
			t.Fatalf("the copy from before should stay: %q", b)
		}
		if _, err := os.Stat(to + ".part"); !os.IsNotExist(err) {
			t.Fatal("the cut copy should be removed")
		}
	}
}

// A press waits for the timer's import of a device instead of being refused.
func TestPullWaitsForTheTimer(t *testing.T) {
	p := NewPuller("unused", "", t.TempDir(), nil)
	p.busy.Lock()
	done := make(chan error, 1)
	go func() { _, err := p.Pull(context.Background(), nil); done <- err }()
	select {
	case err := <-done:
		t.Fatalf("Pull should wait, got %v", err)
	case <-time.After(100 * time.Millisecond):
	}
	p.busy.Unlock()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

// A list without a device column keeps its device when found in another folder.
func TestListKeepsItsDevice(t *testing.T) {
	dir := t.TempDir()
	list := "order,tsum,name,level,level_cap,skill,skill_max,acquired\n1,tsum_mickey,Mickey,10,50,1,6,2026-01-01\n"
	app := testApp(t)
	im := NewImporter(app, []string{dir}, nil)
	for _, folder := range []string{"first", "second"} {
		f := filepath.Join(dir, folder, "tsum_list_20260904-101500.csv")
		_ = os.MkdirAll(filepath.Dir(f), 0o755)
		if err := os.WriteFile(f, []byte(list), 0o644); err != nil {
			t.Fatal(err)
		}
		if res := im.ImportFiles([]string{f}); res.Lists != 1 {
			t.Fatalf("%s: %+v", folder, res)
		}
	}
	var device string
	if err := app.DB().NewQuery("SELECT device FROM ts_tsum_lists").Row(&device); err != nil || device != "first" {
		t.Fatalf("device %q, %v", device, err)
	}
}
