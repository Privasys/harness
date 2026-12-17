// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

//go:build linux && launcherintegration

// Run as root (the image build does): go test -tags launcherintegration -run Integration
package main

import (
	"bufio"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/Privasys/attested-harness/proxy/internal/workerlaunch"
)

const (
	itUID = 10777
	itKey = "0123456789abcdef"
	tok1  = "0123456789abcdef0123456789abcdef0123456789abcdef"
	tok2  = "fedcba9876543210fedcba9876543210fedcba9876543210"
)

// The client half, run as uid 9400 by TestIntegrationSetsidGrandchild.
func TestHelperClient(t *testing.T) {
	sock := os.Getenv("IT_SOCKET")
	if sock == "" {
		t.Skip("helper only")
	}
	c, err := net.DialUnix("unix", nil, &net.UnixAddr{Name: sock, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	if err := workerlaunch.WriteLine(c, workerlaunch.Request{Op: workerlaunch.OpStart, Kind: workerlaunch.KindDsh,
		UID: itUID, Key: itKey, Bearer: tok1, Ingress: tok2}); err != nil {
		t.Fatal(err)
	}
	buf, oob := make([]byte, 4096), make([]byte, 64)
	n, oobn, _, _, err := c.ReadMsgUnix(buf, oob)
	if err != nil {
		t.Fatal(err)
	}
	msgs, err := syscall.ParseSocketControlMessage(oob[:oobn])
	if err != nil || len(msgs) != 1 {
		t.Fatalf("no pipe passed: %v", err)
	}
	fds, err := syscall.ParseUnixRights(&msgs[0])
	if err != nil || len(fds) != 1 {
		t.Fatalf("no pipe passed: %v", err)
	}
	out := os.NewFile(uintptr(fds[0]), "worker-output")
	r := bufio.NewReader(io.MultiReader(strings.NewReader(string(buf[:n])), c))
	line, _ := r.ReadString('\n')
	if !strings.Contains(line, `"started":true`) {
		t.Fatalf("start: %s", line)
	}
	// The worker says when its grandchild is detached.
	ready := make([]byte, 64)
	_ = out.SetReadDeadline(time.Now().Add(10 * time.Second))
	if k, _ := out.Read(ready); !strings.Contains(string(ready[:k]), "detached") {
		t.Fatalf("worker never detached its grandchild: %q", ready[:k])
	}
	if err := workerlaunch.WriteLine(c, workerlaunch.Request{Op: workerlaunch.OpStop}); err != nil {
		t.Fatal(err)
	}
	line, _ = r.ReadString('\n')
	if !strings.Contains(line, `"exited":true`) {
		t.Fatalf("stop: %s", line)
	}
}

func uidProcs(uid int) int {
	n := 0
	entries, _ := os.ReadDir("/proc")
	for _, e := range entries {
		pid, err := strconv.Atoi(e.Name())
		if err != nil {
			continue
		}
		if ids, zombie, err := procUIDs(pid); err == nil && !zombie && holds(ids, uid) {
			n++
		}
	}
	return n
}

func TestIntegrationSetsidGrandchild(t *testing.T) {
	if os.Getuid() != 0 {
		t.Skip("needs root")
	}
	base, err := os.MkdirTemp("/tmp", "launcher-it-")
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
		must(os.MkdirAll(d, 0o755))
	}
	// landlock-run's stand-in runs what follows "--"; the "dsh" detaches a
	// grandchild into its own session (out of the worker's group), then waits.
	ll := filepath.Join(base, "landlock-run")
	must(os.WriteFile(ll, []byte("#!/bin/sh\nwhile [ \"$1\" != -- ]; do shift; done; shift; exec \"$@\"\n"), 0o755))
	dsh := filepath.Join(base, "dsh.sh")
	must(os.WriteFile(dsh, []byte("setsid sleep 600 </dev/null >/dev/null 2>&1 &\nsleep 1; echo detached\nexec sleep 600\n"), 0o755))
	run := filepath.Join(base, "run")
	for k, v := range map[string]string{"HARNESS_LAUNCH_DIR": run, "HARNESS_USERS_DIR": users, "HARNESS_SESSIONS_TMPFS": shm,
		"HARNESS_LANDLOCK_RUN": ll, "HARNESS_NODE": "/bin/sh", "HARNESS_DSH_BIN": dsh} {
		t.Setenv(k, v)
	}
	ln, err := listen(run, workerlaunch.ProxyUID)
	must(err)
	defer ln.Close()
	fi, err := os.Lstat(run)
	must(err)
	if st := fi.Sys().(*syscall.Stat_t); fi.Mode().Perm() != 0o750 || st.Uid != 0 || st.Gid != workerlaunch.ProxyUID {
		t.Fatalf("launch dir is %v %d:%d", fi.Mode(), st.Uid, st.Gid)
	}
	l := &launcher{live: map[int]bool{}}
	go func() {
		for {
			c, err := ln.AcceptUnix()
			if err != nil {
				return
			}
			go l.serve(c)
		}
	}()
	sock := filepath.Join(run, socketName)

	// A peer that is not the proxy (this test, root) is refused.
	c, err := net.Dial("unix", sock)
	must(err)
	line, _ := bufio.NewReader(c).ReadString('\n')
	c.Close()
	if !strings.Contains(line, "is not the proxy") {
		t.Fatalf("root peer was not refused: %s", line)
	}

	// The proxy's uid starts a worker, which detaches a grandchild; the stop
	// leaves no process of the worker's uid.
	self, err := os.Executable()
	must(err)
	must(os.Chmod(filepath.Dir(self), 0o755))
	cmd := exec.Command("setpriv", "--reuid=9400", "--regid=9400", "--clear-groups", "--",
		self, "-test.run=^TestHelperClient$", "-test.v")
	cmd.Env = append(os.Environ(), "IT_SOCKET="+sock)
	out, err := cmd.CombinedOutput()
	if err != nil || !strings.Contains(string(out), "--- PASS: TestHelperClient") {
		t.Fatalf("client as uid 9400: %v\n%s", err, out)
	}
	if n := uidProcs(itUID); n != 0 {
		t.Fatalf("%d process(es) of uid %d survived the stop", n, itUID)
	}
}
