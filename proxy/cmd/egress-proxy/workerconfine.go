// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

package main

import (
	"errors"
	"fmt"
	"os"
	"path"
	"runtime"
	"strconv"
)

// defaultLandlockRun is dsh's Landlock launcher as the image builds it
// (Dockerfile, dsh-builder stage).
const defaultLandlockRun = "/dsh/native/system/packages/linux-x64/bin/landlock-run"

// workerDevices are the device paths a worker may write: /dev/null for
// redirections, and the pseudo-terminal pair for the terminal panel (opening
// /dev/ptmx and the /dev/pts/N it hands out, and their ioctls from ABI 5).
var workerDevices = []string{"/dev/null", "/dev/ptmx", "/dev/pts", "/dev/tty"}

// workerArgv is the whole worker's command line for prog (the program and
// its arguments: node and dsh, or the preflight's shell). The worker is confined as a
// whole, dsh itself included, not only the commands dsh runs:
//
//   - setpriv drops to the worker's own uid and gid with no supplementary
//     groups, sets no_new_privs (a setuid binary gains nothing), and empties
//     the inheritable and bounding capability sets, so nothing the worker
//     execs can take a capability back.
//   - landlock-run then confines every file the worker and anything it
//     starts can write to that worker's own roots, /tmp and the devices
//     above; everything else is read and execute only. dsh's own spawns
//     (git for the changes panel, Poppler, the PTC runtime, a terminal) are
//     inside this ruleset even where dsh does not confine them itself, and
//     dsh's per-command Landlock nests inside it and can only narrow it.
//
// On the platform (useUIDs) a missing launcher is an error: the worker does
// not start rather than start unconfined. Off the platform (a laptop, no
// per-user uids) there is no launcher and the worker runs as before.
func workerArgv(w *Worker, prog []string, launcher string, useUIDs bool) ([]string, error) {
	node := prog
	if !useUIDs || w.UID == 0 {
		if useUIDs {
			return nil, errors.New("workers: a worker without its own uid is refused on the platform")
		}
		return node, nil
	}
	if st, err := os.Stat(launcher); err != nil || st.IsDir() || (runtime.GOOS != "windows" && st.Mode()&0o111 == 0) {
		return nil, fmt.Errorf("workers: the Landlock launcher %s is missing; the worker is not started unconfined", launcher)
	}
	argv := []string{"setpriv",
		"--reuid=" + strconv.Itoa(w.UID), "--regid=" + strconv.Itoa(w.UID), "--clear-groups",
		"--no-new-privs", "--inh-caps=-all", "--bounding-set=-all",
		"--", launcher, "--ro", "/"}
	for _, p := range workerWritable(w) {
		argv = append(argv, "--rw", p)
	}
	argv = append(argv, "--")
	return append(argv, node...), nil
}

// workerWritable lists the paths a worker may write, each once: its own
// roots (the directory with its workspace, dsh home and profile patch; the
// sessions and skills, which sit on tmpfs beside it unless the holder's
// folder holds them), /tmp, and the devices.
func workerWritable(w *Worker) []string {
	var out []string
	seen := map[string]bool{}
	add := func(p string) {
		if p == "" {
			return
		}
		p = path.Clean(p) // Linux paths: the launcher runs in the container
		if !seen[p] {
			seen[p] = true
			out = append(out, p)
		}
	}
	add(w.Dir)
	add(w.Workspace)
	add(w.Home)
	add(w.Sessions)
	add(w.Skills)
	add("/tmp")
	// The launcher refuses a grant it cannot open, so a device the container
	// does not have (no controlling tty, say) is left out rather than
	// stopping the worker.
	for _, d := range workerDevices {
		if _, err := os.Stat(d); err == nil {
			add(d)
		}
	}
	return out
}
