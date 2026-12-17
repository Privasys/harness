// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

//go:build linux

// worker-launcher starts the harness's per-user workers. It is the only
// process in the container that can make a process with another uid: the
// entrypoint starts it as root before the proxy, and the proxy (uid 9400)
// holds no set*id capability.
//
// It answers one peer, uid and gid 9400, on a pathname socket in a
// directory it makes itself (0750 root:9400, so the proxy can connect but
// never unlink or replace it). A connection carries one start, for a uid in
// 10000-10999 that no other connection holds, of one of two command lines
// built here (workerlaunch), on the roots derived here from the worker's key.
// The worker's output comes back as a pipe passed over the socket. Closing
// the connection, or a stop, ends the worker: SIGTERM to its group, SIGKILL
// after a grace, then every process of its uid until none is left.
//
// No network code, no configuration from the peer beyond the request, and
// the logs name refusals by reason, never by value.
package main

import (
	"bufio"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"strconv"
	"sync"
	"syscall"
	"time"

	"github.com/Privasys/attested-harness/proxy/internal/workerlaunch"
)

const (
	defaultDir     = "/run/harness"
	socketName     = "launch.sock"
	firstRequest   = 10 * time.Second
	stopGrace      = 20 * time.Second
	defaultSetpriv = "/usr/bin/setpriv"
	defaultLL      = "/dsh/native/system/packages/linux-x64/bin/landlock-run"
)

func main() {
	log.SetFlags(0)
	log.SetPrefix("[launcher] ")
	if os.Getuid() != 0 {
		log.Fatal("must run as root: only this process may create worker uids")
	}
	dir := envOr("HARNESS_LAUNCH_DIR", defaultDir)
	ln, err := listen(dir, workerlaunch.ProxyUID)
	if err != nil {
		log.Fatalf("socket: %v", err)
	}
	l := &launcher{live: map[int]bool{}}
	go func() {
		ch := make(chan os.Signal, 1)
		signal.Notify(ch, syscall.SIGTERM, syscall.SIGINT)
		<-ch
		_ = ln.Close()
		os.Exit(0)
	}()
	log.Printf("listening on %s (peer uid %d only; worker uids %d-%d)", ln.Addr(), workerlaunch.ProxyUID, workerlaunch.MinUID, workerlaunch.MaxUID)
	for {
		c, err := ln.AcceptUnix()
		if err != nil {
			if errors.Is(err, net.ErrClosed) {
				return
			}
			log.Printf("accept: %v", err)
			continue
		}
		go l.serve(c)
	}
}

func envOr(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}

// listen makes dir (0750 root:gid) and the socket in it (0660 root:gid). An
// existing dir is accepted only if it is exactly that: a directory, not a
// link, root-owned, group gid, mode 0750.
func listen(dir string, gid int) (*net.UnixListener, error) {
	fi, err := os.Lstat(dir)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		if err := os.Mkdir(dir, 0o750); err != nil {
			return nil, err
		}
		if err := os.Chown(dir, 0, gid); err != nil {
			return nil, err
		}
		if err := os.Chmod(dir, 0o750); err != nil {
			return nil, err
		}
	case err != nil:
		return nil, err
	default:
		st, ok := fi.Sys().(*syscall.Stat_t)
		if !fi.IsDir() || fi.Mode()&fs.ModeSymlink != 0 || !ok || st.Uid != 0 || int(st.Gid) != gid || fi.Mode().Perm() != 0o750 {
			return nil, fmt.Errorf("%s exists and is not a 0750 root:%d directory; refusing it", dir, gid)
		}
	}
	sock := dir + "/" + socketName
	if fi, err := os.Lstat(sock); err == nil {
		st, ok := fi.Sys().(*syscall.Stat_t)
		if fi.Mode()&fs.ModeSocket == 0 || !ok || st.Uid != 0 {
			return nil, fmt.Errorf("%s exists and is not this launcher's socket; refusing it", sock)
		}
		if err := os.Remove(sock); err != nil {
			return nil, err
		}
	}
	ln, err := net.ListenUnix("unix", &net.UnixAddr{Name: sock, Net: "unix"})
	if err != nil {
		return nil, err
	}
	ln.SetUnlinkOnClose(true)
	if err := os.Chown(sock, 0, gid); err != nil {
		ln.Close()
		return nil, err
	}
	if err := os.Chmod(sock, 0o660); err != nil {
		ln.Close()
		return nil, err
	}
	return ln, nil
}

type launcher struct {
	mu   sync.Mutex
	live map[int]bool
}

// claim marks uid live, refusing one another connection holds.
func (l *launcher) claim(uid int) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.live[uid] {
		return false
	}
	l.live[uid] = true
	return true
}

func (l *launcher) release(uid int) {
	l.mu.Lock()
	delete(l.live, uid)
	l.mu.Unlock()
}

func refuse(c *net.UnixConn, why string) {
	log.Printf("refused: %s", why)
	_ = workerlaunch.WriteLine(c, workerlaunch.Reply{Error: why})
	_ = c.Close()
}

func (l *launcher) serve(c *net.UnixConn) {
	if err := checkPeer(c); err != nil {
		refuse(c, err.Error())
		return
	}
	_ = c.SetReadDeadline(time.Now().Add(firstRequest))
	r := bufio.NewReader(c)
	req, err := workerlaunch.ReadRequest(r)
	if err != nil {
		refuse(c, err.Error())
		return
	}
	if err := workerlaunch.ValidateStart(req); err != nil {
		refuse(c, err.Error())
		return
	}
	if !l.claim(req.UID) {
		refuse(c, fmt.Sprintf("uid %d already has a live worker", req.UID))
		return
	}
	defer l.release(req.UID)
	lay := workerlaunch.LayoutFor(os.Getenv, req.Key, req.Holder)
	for _, p := range []string{lay.Dir, lay.Workspace, lay.Home, lay.Sessions, lay.Skills} {
		if err := noLinks(p); err != nil {
			refuse(c, fmt.Sprintf("worker root %s: %v", p, err))
			return
		}
	}
	var devices []string
	for _, d := range workerlaunch.Devices {
		if _, err := os.Stat(d); err == nil {
			devices = append(devices, d)
		}
	}
	argv := workerlaunch.Confine(envOr("HARNESS_SETPRIV", defaultSetpriv), req.UID,
		envOr("HARNESS_LANDLOCK_RUN", defaultLL), workerlaunch.Writable(lay, devices),
		workerlaunch.Program(os.Getenv, req, lay))
	pr, pw, err := os.Pipe()
	if err != nil {
		refuse(c, "pipe: "+err.Error())
		return
	}
	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Env = workerlaunch.Env(os.Getenv, os.Environ(), req, lay)
	cmd.Dir = "/"
	if req.Kind == workerlaunch.KindDsh {
		cmd.Dir = lay.Workspace
	}
	cmd.Stdout, cmd.Stderr = pw, pw
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if err := cmd.Start(); err != nil {
		pr.Close()
		pw.Close()
		refuse(c, "start: "+err.Error())
		return
	}
	pw.Close()
	pid := cmd.Process.Pid
	log.Printf("started %s for uid %d (key %.8s, pid %d)", req.Kind, req.UID, req.Key, pid)
	raw := mustLine(workerlaunch.Reply{Started: true, Pid: pid})
	_, _, err = c.WriteMsgUnix(raw, syscall.UnixRights(int(pr.Fd())), nil)
	pr.Close()
	if err != nil {
		log.Printf("uid %d: the proxy went away before the start was answered; stopping", req.UID)
	}
	_ = c.SetReadDeadline(time.Time{})

	exited := make(chan int, 1)
	go func() {
		status := 0
		if werr := cmd.Wait(); werr != nil {
			status = -1
			var ee *exec.ExitError
			if errors.As(werr, &ee) {
				status = ee.ExitCode()
			}
		}
		exited <- status
	}()
	stop := make(chan struct{})
	go func() {
		// A stop, or the proxy closing the connection, ends the worker.
		if err == nil {
			if req2, rerr := workerlaunch.ReadRequest(r); rerr == nil && req2.Op != workerlaunch.OpStop {
				log.Printf("uid %d: op %q after a start; stopping the worker", req.UID, req2.Op)
			}
		}
		close(stop)
	}()
	var status int
	select {
	case status = <-exited:
	case <-stop:
		_ = syscall.Kill(-pid, syscall.SIGTERM)
		select {
		case status = <-exited:
		case <-time.After(stopGrace):
			_ = syscall.Kill(-pid, syscall.SIGKILL)
			status = <-exited
		}
	}
	// Whatever the worker left behind under its uid (a setsid'd child
	// escapes the group) goes too, before the uid is free again.
	if serr := sweepUID(req.UID); serr != nil {
		log.Printf("uid %d: %v", req.UID, serr)
		_ = workerlaunch.WriteLine(c, workerlaunch.Reply{Error: serr.Error()})
		_ = c.Close()
		// The uid stays claimed: nothing may start on it while a process of
		// it may still run.
		select {}
	}
	log.Printf("uid %d: %s exited (status %d); no process of the uid is left", req.UID, req.Kind, status)
	_ = workerlaunch.WriteLine(c, workerlaunch.Reply{Exited: true, Status: status})
	_ = c.Close()
}

func mustLine(v any) []byte {
	var b lineBuf
	_ = workerlaunch.WriteLine(&b, v)
	return b
}

type lineBuf []byte

func (b *lineBuf) Write(p []byte) (int, error) { *b = append(*b, p...); return len(p), nil }

// checkPeer accepts only uid and gid ProxyUID.
func checkPeer(c *net.UnixConn) error {
	rc, err := c.SyscallConn()
	if err != nil {
		return err
	}
	var cred *syscall.Ucred
	var cerr error
	if err := rc.Control(func(fd uintptr) {
		cred, cerr = syscall.GetsockoptUcred(int(fd), syscall.SOL_SOCKET, syscall.SO_PEERCRED)
	}); err != nil {
		return err
	}
	if cerr != nil {
		return cerr
	}
	if int(cred.Uid) != workerlaunch.ProxyUID || int(cred.Gid) != workerlaunch.ProxyUID {
		return fmt.Errorf("peer uid %d gid %d is not the proxy", cred.Uid, cred.Gid)
	}
	return nil
}

// itoa avoids fmt in the hot path of the sweep.
func itoa(n int) string { return strconv.Itoa(n) }
