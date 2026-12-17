// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

//go:build unix

package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"sync"
	"syscall"
	"time"

	"github.com/Privasys/attested-harness/proxy/internal/workerlaunch"
)

// launched is a worker the root launcher started for this process: its
// output arrives on a pipe the launcher passed over the socket, and its end
// (with every other process of its uid) as a line on the same connection.
type launched struct {
	conn     *net.UnixConn
	pid      int
	out      *os.File
	copied   chan struct{}
	done     chan struct{}
	status   int
	err      error
	stopOnce sync.Once
}

// launchWorker asks the launcher at socket to start req, copying the
// worker's output to out.
func launchWorker(socket string, req workerlaunch.Request, out io.Writer) (*launched, error) {
	c, err := net.DialUnix("unix", nil, &net.UnixAddr{Name: socket, Net: "unix"})
	if err != nil {
		return nil, fmt.Errorf("launcher: %w", err)
	}
	if err := workerlaunch.WriteLine(c, req); err != nil {
		c.Close()
		return nil, fmt.Errorf("launcher: %w", err)
	}
	_ = c.SetReadDeadline(time.Now().Add(30 * time.Second))
	buf, oob := make([]byte, 4096), make([]byte, syscall.CmsgSpace(4))
	n, oobn, _, _, err := c.ReadMsgUnix(buf, oob)
	if err != nil {
		c.Close()
		return nil, fmt.Errorf("launcher: %w", err)
	}
	_ = c.SetReadDeadline(time.Time{})
	var pipe *os.File
	if oobn > 0 {
		if msgs, perr := syscall.ParseSocketControlMessage(oob[:oobn]); perr == nil && len(msgs) == 1 {
			if fds, ferr := syscall.ParseUnixRights(&msgs[0]); ferr == nil && len(fds) == 1 {
				pipe = os.NewFile(uintptr(fds[0]), "worker-output")
			}
		}
	}
	r := bufio.NewReader(io.MultiReader(bytes.NewReader(buf[:n]), c))
	var first workerlaunch.Reply
	if err := readReply(r, &first); err != nil || !first.Started {
		if pipe != nil {
			pipe.Close()
		}
		c.Close()
		if err == nil {
			err = errors.New(first.Error)
		}
		return nil, fmt.Errorf("launcher refused: %w", err)
	}
	if pipe == nil {
		c.Close()
		return nil, errors.New("launcher: no output pipe came with the start")
	}
	l := &launched{conn: c, pid: first.Pid, out: pipe, copied: make(chan struct{}), done: make(chan struct{})}
	go func() {
		_, _ = io.Copy(out, pipe)
		pipe.Close()
		close(l.copied)
	}()
	go func() {
		var last workerlaunch.Reply
		if err := readReply(r, &last); err != nil {
			l.err = fmt.Errorf("launcher: %w", err)
		} else if last.Error != "" {
			l.err = errors.New(last.Error)
		} else {
			l.status = last.Status
		}
		c.Close()
		// The worker's output ends before its end is reported only when no
		// process of its uid holds the pipe; a short wait keeps a stray
		// descriptor from holding the report back.
		select {
		case <-l.copied:
		case <-time.After(5 * time.Second):
		}
		close(l.done)
	}()
	return l, nil
}

func readReply(r *bufio.Reader, v *workerlaunch.Reply) error {
	line, err := r.ReadBytes('\n')
	if err != nil {
		return err
	}
	return json.Unmarshal(line, v)
}

// Wait returns when the worker and every process of its uid are gone.
func (l *launched) Wait() error {
	<-l.done
	if l.err != nil {
		return l.err
	}
	if l.status != 0 {
		return fmt.Errorf("exit status %d", l.status)
	}
	return nil
}

// Stop asks the launcher to end the worker (SIGTERM, SIGKILL after its
// grace, then every process of the uid).
func (l *launched) Stop() {
	l.stopOnce.Do(func() {
		if err := workerlaunch.WriteLine(l.conn, workerlaunch.Request{Op: workerlaunch.OpStop}); err != nil {
			l.conn.Close() // a closed connection is a stop too
		}
	})
}
