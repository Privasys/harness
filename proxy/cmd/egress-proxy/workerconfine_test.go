// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestWorkerArgvConfinesTheWholeWorker(t *testing.T) {
	dir := t.TempDir()
	launcher := filepath.Join(dir, "landlock-run")
	if err := os.WriteFile(launcher, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	w := &Worker{UID: 10001, Dir: "/var/tmp/privasys-users/k1",
		Workspace: "/var/tmp/privasys-users/k1/workspace", Home: "/var/tmp/privasys-users/k1/dsh-home",
		Sessions: "/dev/shm/privasys-users/k1/sessions", Skills: "/dev/shm/privasys-users/k1/skills"}
	argv, err := workerArgv(w, []string{"node", "/dsh/apps/cli/lib/bin.js", "--profile", "web"}, launcher, true)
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
	// node runs only after the launcher, never before it.
	if strings.Index(got, launcher) > strings.Index(got, " node ") {
		t.Errorf("node precedes the launcher: %s", got)
	}
	// Nothing outside the worker's own roots, /tmp and the devices is writable.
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

func TestWorkerArgvFailsClosedOnThePlatform(t *testing.T) {
	w := &Worker{UID: 10001, Dir: "/x"}
	if _, err := workerArgv(w, nil, filepath.Join(t.TempDir(), "missing"), true); err == nil {
		t.Fatal("a missing launcher must refuse the worker on the platform")
	}
	if _, err := workerArgv(&Worker{UID: 0}, nil, "/whatever", true); err == nil {
		t.Fatal("a worker without its own uid must be refused on the platform")
	}
	// Off the platform: no uids, no launcher, node as before.
	argv, err := workerArgv(&Worker{}, []string{"node", "bin.js"}, "/missing", false)
	if err != nil || strings.Join(argv, " ") != "node bin.js" {
		t.Fatalf("off-platform argv %v, %v", argv, err)
	}
}
