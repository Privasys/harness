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
	const allCaps = uint64(1)<<capSetuid | 1<<capSetgid | 1<<capSetpcap
	env := func(kv map[string]string) func(string) string { return func(k string) string { return kv[k] } }
	caps := func(v uint64, err error) func() (uint64, error) { return func() (uint64, error) { return v, err } }
	found := func(string) (string, error) { return "/usr/bin/setpriv", nil }
	notFound := func(string) (string, error) { return "", errors.New("not found") }
	root := func() int { return 0 }
	nonRoot := func() int { return 1500 }
	platform := map[string]string{"PRIVASYS_MANAGER_URL": "http://10.88.0.1:9443"}
	tokenOnly := map[string]string{"PRIVASYS_CONTAINER_TOKEN": "t"}
	uidsOff := map[string]string{"PRIVASYS_MANAGER_URL": "http://10.88.0.1:9443", "HARNESS_WORKER_UIDS": "0"}

	cases := []struct {
		name                           string
		m                              workerMode
		useUIDs, refused, fatal, onPlt bool
	}{
		{"platform, root, all caps", decideWorkerMode(env(platform), caps(allCaps, nil), found, root), true, false, false, true},
		{"platform by token alone", decideWorkerMode(env(tokenOnly), caps(allCaps, nil), found, root), true, false, false, true},
		{"platform ignores HARNESS_WORKER_UIDS=0", decideWorkerMode(env(uidsOff), caps(allCaps, nil), found, root), true, false, false, true},
		{"platform, non-root with the caps", decideWorkerMode(env(platform), caps(allCaps, nil), found, nonRoot), true, false, false, true},
		{"platform, setpriv missing", decideWorkerMode(env(platform), caps(allCaps, nil), notFound, root), false, false, true, true},
		{"platform, no CAP_SETUID", decideWorkerMode(env(platform), caps(allCaps&^(1<<capSetuid), nil), found, root), false, true, false, true},
		{"platform, no CAP_SETGID", decideWorkerMode(env(platform), caps(allCaps&^(1<<capSetgid), nil), found, root), false, true, false, true},
		{"platform, no CAP_SETPCAP", decideWorkerMode(env(platform), caps(allCaps&^(1<<capSetpcap), nil), found, root), false, true, false, true},
		{"platform, caps unreadable", decideWorkerMode(env(platform), caps(0, errors.New("no proc")), found, root), false, true, false, true},
		{"off platform, root", decideWorkerMode(env(nil), caps(0, nil), found, root), true, false, false, false},
		{"off platform, uids off", decideWorkerMode(env(map[string]string{"HARNESS_WORKER_UIDS": "0"}), caps(0, nil), found, root), false, false, false, false},
		{"off platform, non-root", decideWorkerMode(env(nil), caps(0, nil), found, nonRoot), false, false, false, false},
		{"off platform, no setpriv", decideWorkerMode(env(nil), caps(0, nil), notFound, root), false, false, false, false},
	}
	launcher := testLauncher(t)
	for _, c := range cases {
		if c.m.useUIDs != c.useUIDs || (c.m.refused != "") != c.refused || (c.m.fatal != "") != c.fatal || c.m.platform != c.onPlt {
			t.Errorf("%s: got %+v", c.name, c.m)
		}
		// Whatever the cause, a platform mode that cannot confine never
		// yields a bare node command line.
		if c.m.platform && c.m.fatal == "" {
			argv, err := workerArgv(&Worker{UID: 10001, Dir: "/x"}, []string{"node", "bin.js"}, launcher, c.m)
			if err == nil && argv[0] != "setpriv" {
				t.Errorf("%s: bare start %v", c.name, argv)
			}
			if !c.m.useUIDs && err == nil {
				t.Errorf("%s: started without uids", c.name)
			}
		}
	}
}

func TestParseCapEff(t *testing.T) {
	status := "Name:\tegress-proxy\nCapInh:\t0000000000000000\nCapPrm:\t00000000a80425fb\nCapEff:\t00000000a80425fb\n"
	v, err := parseCapEff(bufio.NewScanner(strings.NewReader(status)))
	if err != nil || v != 0xa80425fb {
		t.Fatalf("got %x, %v", v, err)
	}
	// The stock container set measured on 2026-09-06 carries all three.
	for _, b := range []uint{capSetuid, capSetgid, capSetpcap} {
		if v&(1<<b) == 0 {
			t.Errorf("bit %d missing from the measured set", b)
		}
	}
	if _, err := parseCapEff(bufio.NewScanner(strings.NewReader("Name:\tx\n"))); err == nil {
		t.Error("a status without CapEff must be an error")
	}
}
