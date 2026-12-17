// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

//go:build linux

package main

import (
	"bufio"
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

// Syscall numbers, the same on every Linux architecture (the unified table
// from 5.1 on).
const (
	sysPidfdSendSignal = 424
	sysPidfdOpen       = 434
	sysOpenat2         = 437
)

const (
	sweepRounds = 50
	sweepPause  = 100 * time.Millisecond
)

// procUIDs reads a process's real, effective and saved uids and whether it
// is a zombie (which runs nothing and only waits to be reaped).
func procUIDs(pid int) (ids [3]int, zombie bool, err error) {
	f, err := os.Open("/proc/" + itoa(pid) + "/status")
	if err != nil {
		return ids, false, err
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	got := false
	for sc.Scan() {
		line := sc.Text()
		if v, ok := strings.CutPrefix(line, "State:"); ok {
			zombie = strings.HasPrefix(strings.TrimSpace(v), "Z")
		}
		if v, ok := strings.CutPrefix(line, "Uid:"); ok {
			f := strings.Fields(v)
			if len(f) < 3 {
				return ids, false, errors.New("short Uid line")
			}
			for i := 0; i < 3; i++ {
				if ids[i], err = strconv.Atoi(f[i]); err != nil {
					return ids, false, err
				}
			}
			got = true
		}
	}
	if !got {
		return ids, false, errors.New("no Uid line")
	}
	return ids, zombie, sc.Err()
}

func holds(ids [3]int, uid int) bool { return ids[0] == uid || ids[1] == uid || ids[2] == uid }

// sweepUID kills every live process whose real, effective or saved uid is
// uid, and returns only once a whole scan of /proc finds none. Each kill is
// through a pidfd opened first and the uid checked again after it, so a pid
// recycled between the scan and the signal is never hit.
func sweepUID(uid int) error {
	for round := 0; round < sweepRounds; round++ {
		entries, err := os.ReadDir("/proc")
		if err != nil {
			return err
		}
		left := 0
		for _, e := range entries {
			pid, err := strconv.Atoi(e.Name())
			if err != nil || pid == os.Getpid() {
				continue
			}
			ids, zombie, err := procUIDs(pid)
			if err != nil || zombie || !holds(ids, uid) {
				continue
			}
			left++
			fd, _, errno := syscall.Syscall(sysPidfdOpen, uintptr(pid), 0, 0)
			if errno != 0 {
				continue // gone already
			}
			// The pidfd pins this process: check it is still one of the
			// uid's before signalling it.
			if ids, zombie, err := procUIDs(pid); err == nil && !zombie && holds(ids, uid) {
				_, _, _ = syscall.Syscall6(sysPidfdSendSignal, fd, uintptr(syscall.SIGKILL), 0, 0, 0, 0)
			}
			syscall.Close(int(fd))
		}
		if left == 0 {
			return nil
		}
		time.Sleep(sweepPause)
	}
	return fmt.Errorf("processes of uid %d survived %d sweeps; the uid stays held", uid, sweepRounds)
}

// openHow is struct open_how for openat2.
type openHow struct {
	flags   uint64
	mode    uint64
	resolve uint64
}

const (
	resolveNoSymlinks = 0x04
	oPath             = 0x200000
)

// noLinks refuses a path with a symbolic link in any component, or one that
// does not exist.
func noLinks(p string) error {
	if !strings.HasPrefix(p, "/") {
		return errors.New("not absolute")
	}
	how := openHow{flags: oPath | syscall.O_CLOEXEC, resolve: resolveNoSymlinks}
	b, err := syscall.BytePtrFromString(p)
	if err != nil {
		return err
	}
	fd, _, errno := syscall.Syscall6(sysOpenat2, uintptr(^uintptr(99)), uintptr(unsafe.Pointer(b)),
		uintptr(unsafe.Pointer(&how)), unsafe.Sizeof(how), 0, 0) // dirfd AT_FDCWD (-100)
	if errno != 0 {
		if errno == syscall.ELOOP {
			return errors.New("a component is a symbolic link")
		}
		return errno
	}
	syscall.Close(int(fd))
	return nil
}
