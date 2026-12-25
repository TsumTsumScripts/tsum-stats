package starter

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func fixture(t *testing.T, name string) []byte {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("testdata", name))
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestSerialPort(t *testing.T) {
	cases := []struct {
		serial string
		host   string
		port   int
		ok     bool
	}{
		{"127.0.0.1:16384", "127.0.0.1", 16384, true},
		{"localhost:5555", "localhost", 5555, true},
		{"emulator-5554", "127.0.0.1", 5555, true}, // console port + 1
		{"[::1]:5565", "::1", 5565, true},
		{"192.168.1.50:5555", "192.168.1.50", 5555, true},
		{"R58M12ABCDE", "", 0, false},
		{"emulator-x", "127.0.0.1", 1, false},
		{"127.0.0.1:abc", "", 0, false},
	}
	for _, c := range cases {
		host, port, ok := serialPort(c.serial)
		if ok != c.ok || ok && (host != c.host || port != c.port) {
			t.Errorf("%s: got %s %d %v", c.serial, host, port, ok)
		}
	}
}

func TestParseMuMuInfo(t *testing.T) {
	list, err := parseMuMuInfo(fixture(t, "mumu_info_all.json"))
	if err != nil {
		t.Fatal(err)
	}
	want := []EmuInstance{
		{ID: "0", Name: "MuMu Player 12", Port: 16384, Running: true},
		{ID: "1", Name: "MuMu Player 12-1", Port: 16416}, // stopped: no adb_port, so 16384 + 32i
		{ID: "2", Name: "Farm 3", Port: 16448, Running: true},
	}
	if len(list) != len(want) {
		t.Fatalf("got %+v", list)
	}
	for i := range want {
		if list[i] != want[i] {
			t.Errorf("instance %d: got %+v, want %+v", i, list[i], want[i])
		}
	}
	// One instance comes back bare, sometimes after a warning line.
	one, err := parseMuMuInfo(append([]byte("warning: something\n"), fixture(t, "mumu_info_one.json")...))
	if err != nil || len(one) != 1 || one[0].Port != 16384 || !one[0].Running {
		t.Fatalf("single: %+v %v", one, err)
	}
	if _, err := parseMuMuInfo([]byte("not json")); err == nil {
		t.Fatal("garbage should be an error")
	}
}

func TestParseLDList2(t *testing.T) {
	list := parseLDList2(string(fixture(t, "ldconsole_list2.txt")))
	want := []EmuInstance{
		{ID: "0", Name: "LDPlayer", Port: 5555, Running: true},
		{ID: "1", Name: "LDPlayer-1", Port: 5557},
		{ID: "2", Name: "Farm", Port: 5559},
	}
	if len(list) != len(want) {
		t.Fatalf("got %+v", list)
	}
	for i := range want {
		if list[i] != want[i] {
			t.Errorf("instance %d: got %+v, want %+v", i, list[i], want[i])
		}
	}
	if got := parseLDList2("error: not found\n\n"); len(got) != 0 {
		t.Fatalf("noise: %+v", got)
	}
}

func TestParseBlueStacks(t *testing.T) {
	list := parseBlueStacksConf(string(fixture(t, "bluestacks.conf")))
	got := []string{}
	for _, in := range list {
		got = append(got, in.ID+":"+strconv.Itoa(in.Port))
	}
	if strings.Join(got, " ") != "Pie64:5555 Pie64_1:5565 Rvc64:5575" {
		t.Fatalf("instances: %v", got)
	}
	procs := parseWinProcs(fixture(t, "win_procs.json"))
	if len(procs) != 2 || procs[0].PID != 4120 || bsInstanceOf(procs[0].Cmdline) != "Pie64_1" || bsInstanceOf(procs[1].Cmdline) != "Rvc64" {
		t.Fatalf("procs: %+v", procs)
	}
	if one := parseWinProcs([]byte(`{"ProcessId":7,"CommandLine":"HD-Player.exe"}`)); len(one) != 1 || bsInstanceOf(one[0].Cmdline) != "" {
		t.Fatalf("one bare object: %+v", one)
	}
	if parseWinProcs([]byte("  ")) != nil {
		t.Fatal("no processes is an empty list")
	}
}

func TestMapSerial(t *testing.T) {
	mumu := emuFound{Host: "mumu", Label: "MuMu Player 12", Inst: []EmuInstance{{ID: "0", Name: "MuMu Player 12", Port: 16384, Running: true}, {ID: "1", Name: "M2", Port: 16416}}}
	mumuBoth := emuFound{Host: "mumu", Label: "MuMu Player 12", Inst: []EmuInstance{{ID: "0", Name: "MuMu Player 12", Port: 16384, Running: true}, {ID: "1", Name: "M2", Port: 16416, Running: true}}}
	ld := emuFound{Host: "ldplayer", Label: "LDPlayer 9", Inst: []EmuInstance{{ID: "0", Name: "LDPlayer", Port: 5555}}}
	ld1 := emuFound{Host: "ldplayer", Label: "LDPlayer 9", Inst: []EmuInstance{{ID: "1", Name: "LDPlayer-1", Port: 5557}}}
	bs := emuFound{Host: "bluestacks", Label: "BlueStacks 5", Inst: []EmuInstance{{ID: "Pie64", Name: "Pie64", Port: 5555}}}
	bsOn := bs
	bsOn.Inst = []EmuInstance{{ID: "Pie64", Name: "Pie64", Port: 5555, Running: true}}
	supported := []string{"MuMu Player 12", "LDPlayer 9"}

	cases := []struct {
		name, serial string
		found        []emuFound
		match        string // host:id, "" for none
		local, tcp   bool
		why          string // part of the reason, when no match
		alias        int    // the MuMu own port shown by boot id
	}{
		{"mumu by port", "127.0.0.1:16384", []emuFound{mumu, ld}, "mumu:0", true, true, "", 0},
		{"mumu old port, shown by boot id", "127.0.0.1:7555", []emuFound{mumu}, "mumu:0", true, true, "", 16384},
		{"mumu old port, not yet shown", "127.0.0.1:7555", []emuFound{mumu}, "", true, true, "No emulator instance found on port 7555", 0},
		{"stopped instance", "127.0.0.1:16416", []emuFound{mumu}, "mumu:1", true, true, "", 0},
		{"mumu alt port, shown by boot id", "127.0.0.1:5555", []emuFound{mumu}, "mumu:0", true, true, "", 16384},
		{"mumu alt port, not yet shown", "127.0.0.1:5555", []emuFound{mumu}, "", true, true, "No emulator instance found on port 5555", 0},
		{"5555 can be any instance", "127.0.0.1:5555", []emuFound{mumuBoth}, "mumu:1", true, true, "", 16416},
		{"mumu alt port: stopped instance is no alias", "127.0.0.1:5557", []emuFound{mumu}, "", true, true, "No emulator instance found on port 5557", 16416},
		{"mumu running, ldplayer stopped on 5555", "127.0.0.1:5555", []emuFound{mumu, ld}, "mumu:0", true, true, "", 16384},
		{"stopped mumu on 5557 leaves ldplayer", "127.0.0.1:5557", []emuFound{mumu, ld1}, "ldplayer:1", true, true, "", 0},
		{"mumu alt port as emulator-5554", "emulator-5554", []emuFound{mumu}, "mumu:0", true, false, "", 16384},
		{"emulator- serial", "emulator-5554", []emuFound{ld}, "ldplayer:0", true, false, "", 0},
		{"two on 5555 both stopped", "127.0.0.1:5555", []emuFound{ld, bs}, "", true, true, "2 emulator instances use port 5555", 0},
		{"two on 5555, one running", "127.0.0.1:5555", []emuFound{ld, bsOn}, "bluestacks:Pie64", true, true, "", 0},
		{"nothing on the port", "127.0.0.1:21503", []emuFound{mumu}, "", true, true, "No emulator instance found on port 21503", 0},
		{"none installed", "127.0.0.1:16384", nil, "", true, true, "None of MuMu Player 12 or LDPlayer 9 is installed", 0},
		{"remote", "192.168.1.50:16384", []emuFound{mumu}, "", false, true, "another computer", 0},
		{"usb", "R58M12ABCDE", []emuFound{mumu}, "", false, false, "USB", 0},
	}
	for _, c := range cases {
		m := mapSerial(c.serial, c.found, supported, c.alias)
		got := ""
		if m.Match != nil {
			got = m.Match.Host + ":" + m.Match.ID
		}
		if got != c.match || m.Local != c.local || m.TCP != c.tcp || !strings.Contains(m.Why, c.why) {
			t.Errorf("%s: got %q local=%v tcp=%v why=%q", c.name, got, m.Local, m.TCP, m.Why)
		}
		if info := m.info(); info.Mapped != (m.Match != nil) {
			t.Errorf("%s: info %+v", c.name, info)
		}
	}
	if m := mapSerial("127.0.0.1:5555", []emuFound{mumu}, supported, 16384); m.Match == nil || !m.Match.Alias {
		t.Errorf("5555 is MuMu's alias: %+v", m.Match)
	}
	if m := mapSerial("127.0.0.1:16384", []emuFound{mumu}, supported, 0); m.Match == nil || m.Match.Alias {
		t.Errorf("16384 is the instance's own port: %+v", m.Match)
	}
	if m := mapSerial("127.0.0.1:5555", nil, nil, 0); !strings.Contains(m.Why, "not supported") {
		t.Errorf("no back ends on this OS: %q", m.Why)
	}
}

func TestBlueStacksAir(t *testing.T) {
	const app = "/Applications/BlueStacks.app/Contents/MacOS/BlueStacks"
	procs := parseBsAirProcs("  580 /Applications/BlueStacks Air multi-instance manager.app/Contents/MacOS/BlueStacks Air multi-instance manager\n" +
		"34642 " + app + " --instance Tiramisu64 --hidden\n" +
		"  700 " + app + "\n" +
		"  701 /bin/zsh -c grep " + app + " x\n")
	if len(procs) != 2 || procs[0] != (bsAirProc{34642, "Tiramisu64", true}) || procs[1] != (bsAirProc{PID: 700}) {
		t.Fatalf("procs: %+v", procs)
	}
	two := func() []EmuInstance {
		return []EmuInstance{{ID: "Tiramisu64", Port: 5555}, {ID: "Tiramisu64_1", Port: 5565}}
	}
	ports := parseListeners("p34642\nf62\nn*:5555\np700\nf9\nn127.0.0.1:5565\nf10\nn[::1]:9000\n")
	list, by := bsAirInstances(two(), procs, ports)
	if !list[0].Running || !list[1].Running || list[0].Port != 5555 || by["Tiramisu64_1"][0].PID != 700 || len(by["Tiramisu64"]) != 1 {
		t.Fatalf("two running, one named by its port: %+v %+v", list, by)
	}
	list, by = bsAirInstances(two(), procs[1:], nil)
	if list[0].Running || list[1].Running || len(by) != 0 {
		t.Fatalf("an unnamed player that could be either is neither: %+v", list)
	}
	list, _ = bsAirInstances(two()[:1], procs[1:], nil)
	if !list[0].Running {
		t.Fatal("an unnamed player is the only instance")
	}
	// An Android Studio emulator on 127.0.0.1:5555 beside BlueStacks' *:5555.
	list, _ = bsAirInstances(two(), procs, map[int][]int{5555: {34642, 99}})
	if list[0].Port != 0 || !list[0].Running {
		t.Fatalf("a shared port is not trusted: %+v", list)
	}
}
