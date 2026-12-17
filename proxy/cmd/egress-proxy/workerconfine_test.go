// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

package main

import (
	"bufio"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

var onPlatform = workerMode{platform: true, useUIDs: true}

func testLauncher(t *testing.T) string {
	t.Helper()
	launcher := filepath.Join(t.TempDir(), "landlock-run")
	if err := os.WriteFile(launcher, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	return launcher
}

func TestWorkerArgvConfinesTheWholeWorker(t *testing.T) {
	launcher := testLauncher(t)
	w := &Worker{UID: 10001, Dir: "/var/tmp/privasys-users/k1",
		Workspace: "/var/tmp/privasys-users/k1/workspace", Home: "/var/tmp/privasys-users/k1/dsh-home",
		Sessions: "/dev/shm/privasys-users/k1/sessions", Skills: "/dev/shm/privasys-users/k1/skills"}
	argv, err := workerArgv(w, []string{"node", "/dsh/apps/cli/lib/bin.js", "--profile", "web"}, launcher, onPlatform)
	if err != nil {
		t.Fatal(err)
	}
	got := strings.Join(argv, " ")
	for _, want := range []string{
		"setpriv --reuid=10001 --regid=10001 --clear-groups --no-new-privs --inh-caps=-all --bounding-set=-all -- " + launcher + " --ro / ",
		"--rw /var/tmp/privasys-users/k1 ",
		"--rw /dev/shm/privasys-users/k1/sessions ",
		"--rw /dev/shm/privasys-users/k1/skills ",
		"--rw /tmp ",
		" -- node /dsh/apps/cli/lib/bin.js --profile web",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("argv lacks %q:\n%s", want, got)
		}
	}
	if strings.Index(got, launcher) > strings.Index(got, " node ") {
		t.Errorf("node precedes the launcher: %s", got)
	}
	for i, a := range argv {
		if a != "--rw" {
			continue
		}
		p := argv[i+1]
		ok := p == "/tmp" || strings.HasPrefix(p, "/dev/") ||
			strings.HasPrefix(p, "/var/tmp/privasys-users/k1") || strings.HasPrefix(p, "/dev/shm/privasys-users/k1/")
		if !ok {
			t.Errorf("unexpected writable grant %s", p)
		}
		if p == "/" || p == "/var/tmp" || p == "/dev/shm" || p == "/var/tmp/privasys-users" {
			t.Errorf("a shared root is writable: %s", p)
		}
	}
}

func TestWorkerArgvNeverBareOnThePlatform(t *testing.T) {
	launcher := testLauncher(t)
	w := &Worker{UID: 10001, Dir: "/x"}
	prog := []string{"node", "bin.js"}
	for name, c := range map[string]struct {
		w        *Worker
		launcher string
		mode     workerMode
	}{
		"missing launcher":      {w, filepath.Join(t.TempDir(), "missing"), onPlatform},
		"worker without a uid":  {&Worker{UID: 0}, launcher, onPlatform},
		"uids off":              {w, launcher, workerMode{platform: true}},
		"refused (no caps)":     {w, launcher, workerMode{platform: true, refused: "this process lacks CAP_SETUID"}},
		"refused with uids too": {w, launcher, workerMode{platform: true, useUIDs: true, refused: "x"}},
	} {
		argv, err := workerArgv(c.w, prog, c.launcher, c.mode)
		if err == nil {
			t.Errorf("%s: started with %v, want refused", name, argv)
		}
	}
	// Off the platform: no uids, no launcher, node as before.
	argv, err := workerArgv(&Worker{}, prog, "/missing", workerMode{})
	if err != nil || strings.Join(argv, " ") != "node bin.js" {
		t.Fatalf("off-platform argv %v, %v", argv, err)
	}
}

func TestDecideWorkerMode(t *testing.T) {
	const launch = uint64(1)<<capSetuid | 1<<capSetgid | 1<<capSetpcap
	const own = uint64(1)<<capChown | 1<<capDacOverride | 1<<capFowner
	const rootSet = launch | own | 1<<capKill
	env := func(kv map[string]string) func(string) string { return func(k string) string { return kv[k] } }
	caps := func(eff, prm uint64, err error) func() (uint64, uint64, error) {
		return func() (uint64, uint64, error) { return eff, prm, err }
	}
	found := func(name string) (string, error) { return "/usr/bin/" + name, nil }
	notFound := func(string) (string, error) { return "", errors.New("not found") }
	root := func() int { return 0 }
	proxyUID := func() int { return 9400 }
	sockYes := func(string) bool { return true }
	sockNo := func(string) bool { return false }
	const sock = "/run/harness/launch.sock"
	platform := map[string]string{"PRIVASYS_MANAGER_URL": "http://10.88.0.1:9443"}
	proxyPlatform := map[string]string{"PRIVASYS_MANAGER_URL": "http://10.88.0.1:9443", "HARNESS_WORKER_LAUNCH_SOCKET": sock}
	tokenOnly := map[string]string{"PRIVASYS_CONTAINER_TOKEN": "t"}
	uidsOff := map[string]string{"PRIVASYS_MANAGER_URL": "http://10.88.0.1:9443", "HARNESS_WORKER_UIDS": "0"}

	cases := []struct {
		name                           string
		m                              workerMode
		useUIDs, refused, fatal, onPlt bool
		launcher, socket               string
	}{
		// Root: plain setpriv inherits root's set, which must hold all seven.
		{"platform, root, all caps", decideWorkerMode(env(platform), caps(rootSet, rootSet, nil), found, root, sockNo), true, false, false, true, "/usr/bin/setpriv", ""},
		{"platform by token alone", decideWorkerMode(env(tokenOnly), caps(rootSet, rootSet, nil), found, root, sockNo), true, false, false, true, "/usr/bin/setpriv", ""},
		{"platform ignores HARNESS_WORKER_UIDS=0", decideWorkerMode(env(uidsOff), caps(rootSet, rootSet, nil), found, root, sockNo), true, false, false, true, "/usr/bin/setpriv", ""},
		{"platform, root, setpriv missing", decideWorkerMode(env(platform), caps(rootSet, rootSet, nil), notFound, root, sockNo), false, false, true, true, "", ""},
		{"platform, root, no CAP_SETUID", decideWorkerMode(env(platform), caps(rootSet&^(1<<capSetuid), rootSet, nil), found, root, sockNo), false, true, false, true, "", ""},
		{"platform, root, no CAP_SETPCAP", decideWorkerMode(env(platform), caps(rootSet&^(1<<capSetpcap), rootSet, nil), found, root, sockNo), false, true, false, true, "", ""},
		{"platform, root, no CAP_KILL", decideWorkerMode(env(platform), caps(rootSet&^(1<<capKill), rootSet, nil), found, root, sockNo), false, true, false, true, "", ""},
		{"platform, caps unreadable", decideWorkerMode(env(platform), caps(0, 0, errors.New("no proc")), found, root, sockNo), false, true, false, true, "", ""},
		// harness-proxy (9400): the root launcher starts workers, and this
		// process holds its own three and no set*id capability at all.
		{"platform, proxy uid, launcher socket", decideWorkerMode(env(proxyPlatform), caps(own, own, nil), found, proxyUID, sockYes), true, false, false, true, "", sock},
		{"platform, proxy uid, no socket named", decideWorkerMode(env(platform), caps(own, own, nil), found, proxyUID, sockYes), false, true, false, true, "", ""},
		{"platform, proxy uid, socket not there", decideWorkerMode(env(proxyPlatform), caps(own, own, nil), found, proxyUID, sockNo), false, true, false, true, "", ""},
		// v63's layout (the proxy carrying the launch caps) is refused now,
		// effective or only permitted.
		{"platform, proxy uid, set*id effective (v63)", decideWorkerMode(env(proxyPlatform), caps(own|launch, own|launch, nil), found, proxyUID, sockYes), false, true, false, true, "", ""},
		{"platform, proxy uid, setuid permitted only", decideWorkerMode(env(proxyPlatform), caps(own, own|1<<capSetuid, nil), found, proxyUID, sockYes), false, true, false, true, "", ""},
		{"platform, proxy uid, no CAP_DAC_OVERRIDE", decideWorkerMode(env(proxyPlatform), caps(own&^(1<<capDacOverride), own, nil), found, proxyUID, sockYes), false, true, false, true, "", ""},
		{"platform, proxy uid, no CAP_CHOWN", decideWorkerMode(env(proxyPlatform), caps(own&^(1<<capChown), own, nil), found, proxyUID, sockYes), false, true, false, true, "", ""},
		// Off the platform, the old rule.
		{"off platform, root", decideWorkerMode(env(nil), caps(0, 0, nil), found, root, sockNo), true, false, false, false, "setpriv", ""},
		{"off platform, uids off", decideWorkerMode(env(map[string]string{"HARNESS_WORKER_UIDS": "0"}), caps(0, 0, nil), found, root, sockNo), false, false, false, false, "setpriv", ""},
		{"off platform, non-root", decideWorkerMode(env(nil), caps(0, 0, nil), found, proxyUID, sockNo), false, false, false, false, "setpriv", ""},
		{"off platform, no setpriv", decideWorkerMode(env(nil), caps(0, 0, nil), notFound, root, sockNo), false, false, false, false, "setpriv", ""},
	}
	launcher := testLauncher(t)
	for _, c := range cases {
		if c.m.useUIDs != c.useUIDs || (c.m.refused != "") != c.refused || (c.m.fatal != "") != c.fatal || c.m.platform != c.onPlt {
			t.Errorf("%s: got %+v", c.name, c.m)
		}
		if c.launcher != "" && c.m.launcher != c.launcher {
			t.Errorf("%s: launcher %q, want %q", c.name, c.m.launcher, c.launcher)
		}
		if c.m.socket != c.socket {
			t.Errorf("%s: socket %q, want %q", c.name, c.m.socket, c.socket)
		}
		// A platform mode that cannot confine never yields a bare node
		// command line.
		if c.m.platform && c.m.fatal == "" && c.m.socket == "" {
			argv, err := workerArgv(&Worker{UID: 10001, Dir: "/x"}, []string{"node", "bin.js"}, launcher, c.m)
			if err == nil && argv[0] != c.m.launcher {
				t.Errorf("%s: started through %q, want %q", c.name, argv[0], c.m.launcher)
			}
			if !c.m.useUIDs && err == nil {
				t.Errorf("%s: started without uids", c.name)
			}
		}
	}
}

func TestParseCaps(t *testing.T) {
	status := "Name:\tegress-proxy\nCapInh:\t0000000000000000\nCapPrm:\t000000000000000b\nCapEff:\t00000000a80425fb\n"
	eff, prm, err := parseCaps(bufio.NewScanner(strings.NewReader(status)))
	if err != nil || eff != 0xa80425fb || prm != 0xb {
		t.Fatalf("got %x %x, %v", eff, prm, err)
	}
	// The stock container set measured on 2026-09-06 carries all three.
	for _, b := range []uint{capSetuid, capSetgid, capSetpcap} {
		if eff&(1<<b) == 0 {
			t.Errorf("bit %d missing from the measured set", b)
		}
	}
	for name, s := range map[string]string{"no CapEff": "CapPrm:\t0\n", "no CapPrm": "CapEff:\t0\n", "neither": "Name:\tx\n"} {
		if _, _, err := parseCaps(bufio.NewScanner(strings.NewReader(s))); err == nil {
			t.Errorf("%s: want an error", name)
		}
	}
}

// The proxy's roots and the launcher's must be the same paths, or a worker
// is refused before the launcher is asked.
func TestLaunchRequestMatchesTheLauncherLayout(t *testing.T) {
	m := &WorkerManager{}
	key := "0123456789abcdef"
	scratch := func() *Worker {
		return &Worker{Key: key, UID: 10001, Token: strings.Repeat("a", 48), Ingress: strings.Repeat("b", 48),
			Dir: "/var/tmp/privasys-users/" + key, Workspace: "/var/tmp/privasys-users/" + key + "/workspace",
			Home: "/var/tmp/privasys-users/" + key + "/dsh-home", Sessions: "/dev/shm/privasys-users/" + key + "/sessions",
			Skills: "/dev/shm/privasys-users/" + key + "/skills"}
	}
	w := scratch()
	t.Setenv("HARNESS_USERS_DIR", "")
	t.Setenv("HARNESS_SESSIONS_TMPFS", "")
	req, err := m.launchRequest(w, "dsh")
	if err != nil || req.Holder != "" || req.Bearer != w.Token {
		t.Fatalf("scratch worker: %+v %v", req, err)
	}
	h := "8cf2ba3ef96c1bc94d009901f279358d"
	hw := scratch()
	hw.holder = true
	hw.Dir, hw.Workspace, hw.Home = "/data/holders/"+h, "/data/holders/"+h+"/workspace", "/data/holders/"+h+"/dsh-home"
	hw.Sessions, hw.Skills = "/data/holders/"+h+"/sessions", "/data/holders/"+h+"/skills"
	if req, err := m.launchRequest(hw, "dsh"); err != nil || req.Holder != h {
		t.Fatalf("holder worker: %+v %v", req, err)
	}
	drift := scratch()
	drift.Sessions = "/tmp/elsewhere"
	if _, err := m.launchRequest(drift, "dsh"); err == nil {
		t.Fatal("a worker whose roots differ from the launcher's was not refused")
	}
	pre, err := m.launchRequest(w, "preflight")
	if err != nil || pre.Bearer != "" || pre.Ingress != "" {
		t.Fatalf("a preflight request carried tokens: %+v %v", pre, err)
	}
}

func TestStatusField(t *testing.T) {
	status := "Name:\tegress-proxy\nNoNewPrivs:\t1\nSeccomp:\t2\n"
	if v := statusField(bufio.NewScanner(strings.NewReader(status)), "NoNewPrivs"); v != "1" {
		t.Fatalf("NoNewPrivs = %q", v)
	}
	if v := statusField(bufio.NewScanner(strings.NewReader(status)), "CapAmb"); v != "?" {
		t.Fatalf("absent field = %q", v)
	}
}
