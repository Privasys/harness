// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

package main

import (
	"bufio"
	"errors"
	"fmt"
	"os"
	"path"
	"runtime"
	"strconv"
	"strings"
)

// defaultLandlockRun is dsh's Landlock launcher as the image builds it
// (Dockerfile, dsh-builder stage).
const defaultLandlockRun = "/dsh/native/system/packages/linux-x64/bin/landlock-run"

// workerDevices are the device paths a worker may write: /dev/null for
// redirections, and the pseudo-terminal pair for the terminal panel (opening
// /dev/ptmx and the /dev/pts/N it hands out, and their ioctls from ABI 5).
var workerDevices = []string{"/dev/null", "/dev/ptmx", "/dev/pts", "/dev/tty"}

// Capability bits (linux/capability.h) the worker launch needs: setgid and
// setuid to become the worker's ids, setpcap to empty its bounding set.
const (
	capSetgid  = 6
	capSetuid  = 7
	capSetpcap = 8
)

// workerMode is how workers start, decided once at boot.
type workerMode struct {
	// platform: the enclave runtime handed this process its coordinates.
	platform bool
	// useUIDs: each worker runs as its own uid, confined (workerArgv).
	useUIDs bool
	// refused, on the platform: workers cannot be confined, so none starts.
	refused string
	// fatal, on the platform: the proxy must not run at all.
	fatal string
}

// decideWorkerMode reads the environment and this process's effective
// capabilities. On the platform there is no switch that turns confinement
// off: HARNESS_WORKER_UIDS is ignored, a missing setpriv is fatal, and
// without the capabilities to change uid (whatever this process's own uid)
// every worker is refused instead of started bare. Off the platform (a
// laptop) the old rule stands: per-user uids only as root with setpriv, and
// HARNESS_WORKER_UIDS=0 turns them off.
func decideWorkerMode(getenv func(string) string, capEff func() (uint64, error),
	lookPath func(string) (string, error), getuid func() int) workerMode {
	platform := platformEnv(getenv)
	_, setprivErr := lookPath("setpriv")
	if !platform {
		return workerMode{useUIDs: getenv("HARNESS_WORKER_UIDS") != "0" && getuid() == 0 && setprivErr == nil}
	}
	m := workerMode{platform: true}
	if setprivErr != nil {
		m.fatal = "setpriv is missing, so no worker could be confined; the image is broken"
		return m
	}
	caps, err := capEff()
	if err != nil {
		m.refused = fmt.Sprintf("this process's capabilities cannot be read (%v)", err)
		return m
	}
	var missing []string
	for _, c := range []struct {
		bit  uint
		name string
	}{{capSetuid, "CAP_SETUID"}, {capSetgid, "CAP_SETGID"}, {capSetpcap, "CAP_SETPCAP"}} {
		if caps&(1<<c.bit) == 0 {
			missing = append(missing, c.name)
		}
	}
	if len(missing) > 0 {
		m.refused = "this process lacks " + strings.Join(missing, ", ") + ", so a worker could not be given its own uid and an empty capability set"
		return m
	}
	m.useUIDs = true
	return m
}

// readCapEff is this process's effective capability set, from
// /proc/self/status.
func readCapEff() (uint64, error) {
	f, err := os.Open("/proc/self/status")
	if err != nil {
		return 0, err
	}
	defer f.Close()
	return parseCapEff(bufio.NewScanner(f))
}

func parseCapEff(sc *bufio.Scanner) (uint64, error) {
	for sc.Scan() {
		if v, ok := strings.CutPrefix(sc.Text(), "CapEff:"); ok {
			return strconv.ParseUint(strings.TrimSpace(v), 16, 64)
		}
	}
	if err := sc.Err(); err != nil {
		return 0, err
	}
	return 0, errors.New("no CapEff line")
}

// workerArgv is the whole worker's command line for prog (the program and
// its arguments: node and dsh, or the preflight's shell). The worker is
// confined as a whole, dsh itself included, not only the commands dsh runs:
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
// On the platform every path that cannot confine is an error, never a bare
// start: a refused mode, no per-user uids, a worker without its own uid, or a
// missing launcher. Off the platform (a laptop, no per-user uids) there is no
// launcher and the worker runs as before.
func workerArgv(w *Worker, prog []string, launcher string, mode workerMode) ([]string, error) {
	if mode.refused != "" {
		return nil, errors.New("workers: refused: " + mode.refused)
	}
	if !mode.useUIDs {
		if mode.platform {
			return nil, errors.New("workers: per-user uids are off; a worker is never started unconfined on the platform")
		}
		return prog, nil
	}
	if w.UID == 0 {
		return nil, errors.New("workers: a worker without its own uid is refused")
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
	return append(argv, prog...), nil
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

// platformEnv reports whether the runtime handed this container its manager
// coordinates: the harness then runs on the platform, where a worker is
// never started unconfined.
func platformEnv(getenv func(string) string) bool {
	return getenv("PRIVASYS_MANAGER_URL") != "" || getenv("PRIVASYS_CONTAINER_TOKEN") != ""
}

// runsOnPlatform is platformEnv for this process.
func runsOnPlatform() bool { return platformEnv(os.Getenv) }
