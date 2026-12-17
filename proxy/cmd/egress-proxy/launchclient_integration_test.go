// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

//go:build linux && launcherintegration

// Run as root with IT_LAUNCHER naming a built worker-launcher (the image
// build does): go test -tags launcherintegration -run Integration
package main

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/Privasys/attested-harness/proxy/internal/workerlaunch"
)

const itKey = "0123456789abcdef"

// The proxy half, run as uid 9400: the real client against the real launcher.
func TestHelperProxyClient(t *testing.T) {
	sock := os.Getenv("IT_SOCKET")
	if sock == "" {
		t.Skip("helper only")
	}
	tok := strings.Repeat("a", 48)
	// A preflight runs to its end and reports its status and output.
	var pre bytes.Buffer
	p, err := launchWorker(sock, workerlaunch.Request{Op: workerlaunch.OpStart, Kind: workerlaunch.KindPreflight,
		UID: 10778, Key: itKey}, &pre)
	if err != nil {
		t.Fatalf("preflight start: %v", err)
	}
	if err := p.Wait(); err == nil || !strings.Contains(pre.String(), "profile unreadable") {
		t.Fatalf("preflight: want its own refusal on an empty home, got %v %q", err, pre.String())
	}
	// A refused start is an error, not a worker.
	if _, err := launchWorker(sock, workerlaunch.Request{Op: workerlaunch.OpStart, Kind: workerlaunch.KindDsh,
		UID: 0, Key: itKey, Bearer: tok, Ingress: tok}, &bytes.Buffer{}); err == nil || !strings.Contains(err.Error(), "outside the worker range") {
		t.Fatalf("uid 0 start: %v", err)
	}
	// A dsh start, its output, and a stop that ends it.
	var out bytes.Buffer
	l, err := launchWorker(sock, workerlaunch.Request{Op: workerlaunch.OpStart, Kind: workerlaunch.KindDsh,
		UID: 10778, Key: itKey, Bearer: tok, Ingress: tok}, &out)
	if err != nil {
		t.Fatalf("dsh start: %v", err)
	}
	if l.pid <= 0 {
		t.Fatalf("pid %d", l.pid)
	}
	time.Sleep(1500 * time.Millisecond)
	l.Stop()
	done := make(chan error, 1)
	go func() { done <- l.Wait() }()
	select {
	case <-done:
	case <-time.After(40 * time.Second):
		t.Fatal("the stop was not reported")
	}
	if !strings.Contains(out.String(), "seed=none detached") {
		t.Fatalf("the worker's output did not come through: %q", out.String())
	}
}

func TestIntegrationProxyClient(t *testing.T) {
	bin := os.Getenv("IT_LAUNCHER")
	if os.Getuid() != 0 || bin == "" {
		t.Skip("needs root and IT_LAUNCHER")
	}
	base, err := os.MkdirTemp("/tmp", "proxy-it-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(base)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(os.Chmod(base, 0o755))
	users, shm := filepath.Join(base, "users"), filepath.Join(base, "shm")
	for _, d := range []string{filepath.Join(users, itKey, "workspace"), filepath.Join(users, itKey, "dsh-home"),
		filepath.Join(shm, itKey, "sessions"), filepath.Join(shm, itKey, "skills")} {
		must(os.MkdirAll(d, 0o777))
		must(os.Chmod(d, 0o777))
	}
	ll := filepath.Join(base, "landlock-run")
	must(os.WriteFile(ll, []byte("#!/bin/sh\nwhile [ \"$1\" != -- ]; do shift; done; shift; exec \"$@\"\n"), 0o755))
	dsh := filepath.Join(base, "dsh.sh")
	must(os.WriteFile(dsh, []byte("setsid sleep 600 </dev/null >/dev/null 2>&1 &\necho \"seed=${FOO_SEED:-none} detached\"\nexec sleep 600\n"), 0o755))
	run := filepath.Join(base, "run")
	launcher := exec.Command(bin)
	launcher.Env = append(os.Environ(), "HARNESS_LAUNCH_DIR="+run, "HARNESS_USERS_DIR="+users, "HARNESS_SESSIONS_TMPFS="+shm,
		"HARNESS_LANDLOCK_RUN="+ll, "HARNESS_NODE=/bin/sh", "HARNESS_DSH_BIN="+dsh, "FOO_SEED=x")
	var llog bytes.Buffer
	launcher.Stdout, launcher.Stderr = &llog, &llog
	must(launcher.Start())
	defer func() { _ = launcher.Process.Signal(syscall.SIGTERM); _ = launcher.Wait() }()
	sock := filepath.Join(run, "launch.sock")
	for i := 0; i < 50 && !isSocket(sock); i++ {
		time.Sleep(100 * time.Millisecond)
	}
	if !isSocket(sock) {
		t.Fatalf("no launcher socket: %s", llog.String())
	}
	self, err := os.Executable()
	must(err)
	must(os.Chmod(filepath.Dir(self), 0o755))
	cmd := exec.Command("setpriv", "--reuid=9400", "--regid=9400", "--clear-groups", "--",
		self, "-test.run=^TestHelperProxyClient$", "-test.v")
	cmd.Env = append(os.Environ(), "IT_SOCKET="+sock)
	out, err := cmd.CombinedOutput()
	if err != nil || !strings.Contains(string(out), "--- PASS: TestHelperProxyClient") {
		t.Fatalf("proxy client as uid 9400: %v\n%s\nlauncher:\n%s", err, out, llog.String())
	}
	if strings.Contains(llog.String(), tok48()) {
		t.Fatal("the launcher logged a token")
	}
}

func tok48() string { return strings.Repeat("a", 48) }
