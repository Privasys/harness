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

// Capability bits (linux/capability.h). The worker launch needs setgid and
// setuid to become the worker's ids and setpcap to empty its bounding set.
// The proxy needs chown, dac_override and fowner for what it does to the
// workers' trees, which belong to other uids; as root it also signals the
// workers itself (kill), which under the launcher is the launcher's.
const (
	capChown       = 0
	capDacOverride = 1
	capFowner      = 3
	capKill        = 5
	capSetgid      = 6
	capSetuid      = 7
	capSetpcap     = 8
)

type capBit struct {
	bit  uint
	name string
}

var (
	launchCaps = []capBit{{capSetuid, "CAP_SETUID"}, {capSetgid, "CAP_SETGID"}, {capSetpcap, "CAP_SETPCAP"}}
	proxyCaps  = []capBit{{capChown, "CAP_CHOWN"}, {capDacOverride, "CAP_DAC_OVERRIDE"}, {capFowner, "CAP_FOWNER"}}
	rootCaps   = append(append([]capBit{}, proxyCaps...), capBit{capKill, "CAP_KILL"})
)

// missingCaps names the bits of want that set lacks.
func missingCaps(set uint64, want []capBit) []string {
	var missing []string
	for _, c := range want {
		if set&(1<<c.bit) == 0 {
			missing = append(missing, c.name)
		}
	}
	return missing
}

// workerMode is how workers start, decided once at boot.
type workerMode struct {
	// platform: the enclave runtime handed this process its coordinates.
	platform bool
	// useUIDs: each worker runs as its own uid, confined.
	useUIDs bool
	// launcher is the setpriv this process runs for each worker when it is
	// root (the old layout and a laptop).
	launcher string
	// socket is the root worker launcher's socket (cmd/worker-launcher) when
	// this process is not root: the launcher then starts every worker, and
	// this process holds no set*id capability at all.
	socket string
	// refused, on the platform: workers cannot be confined, so none starts.
	refused string
	// fatal, on the platform: the proxy must not run at all.
	fatal string
}

// decideWorkerMode reads the environment and the capabilities that matter.
// On the platform there is no switch that turns confinement off:
// HARNESS_WORKER_UIDS is ignored, a missing launcher is fatal, and a worker
// that could not be started confined is refused instead of started bare.
//
// As root (the old layout), this process runs plain setpriv for each worker,
// which inherits root's set, so it must hold setuid, setgid and setpcap
// beside its own. As harness-proxy (uid 9400, the layout for proxy-only
// egress), the root launcher starts workers (HARNESS_WORKER_LAUNCH_SOCKET),
// and this process must hold NO set*id capability, effective or permitted:
// one that shows up (an image that gave the proxy file caps again, as v63
// had to) refuses every worker, so it is seen at boot. Its own are chown,
// dac_override and fowner, for the workers' trees.
//
// Off the platform (a laptop) the old rule stands: per-user uids only as
// root with setpriv, and HARNESS_WORKER_UIDS=0 turns them off.
func decideWorkerMode(getenv func(string) string, caps func() (eff, prm uint64, err error),
	lookPath func(string) (string, error), getuid func() int,
	isSocket func(string) bool) workerMode {
	platform := platformEnv(getenv)
	if !platform {
		_, setprivErr := lookPath("setpriv")
		return workerMode{useUIDs: getenv("HARNESS_WORKER_UIDS") != "0" && getuid() == 0 && setprivErr == nil, launcher: "setpriv"}
	}
	m := workerMode{platform: true}
	eff, prm, err := caps()
	if err != nil {
		m.refused = fmt.Sprintf("this process's capabilities cannot be read (%v)", err)
		return m
	}
	if getuid() == 0 {
		path, err := lookPath("setpriv")
		if err != nil {
			m.fatal = "setpriv is missing, so no worker could be confined; the image is broken"
			return m
		}
		m.launcher = path
		need := append(append([]capBit{}, launchCaps...), rootCaps...)
		if missing := missingCaps(eff, need); len(missing) > 0 {
			m.refused = "this process lacks " + strings.Join(missing, ", ") + ", so a worker could not be started as its own uid and tended"
			return m
		}
		m.useUIDs = true
		return m
	}
	sock := getenv("HARNESS_WORKER_LAUNCH_SOCKET")
	if sock == "" || !isSocket(sock) {
		m.refused = "this process is not root and no worker launcher socket is there (HARNESS_WORKER_LAUNCH_SOCKET), so a worker could not be given its own uid"
		return m
	}
	if held := heldCaps(eff|prm, launchCaps); len(held) > 0 {
		m.refused = "this process holds " + strings.Join(held, ", ") + "; the proxy must hold no set*id capability, workers are the root launcher's to start"
		return m
	}
	if missing := missingCaps(eff, proxyCaps); len(missing) > 0 {
		m.refused = "this process lacks " + strings.Join(missing, ", ") + ", so a worker's trees could not be laid out and tended"
		return m
	}
	m.socket = sock
	m.useUIDs = true
	return m
}

// heldCaps names the bits of want that set holds.
func heldCaps(set uint64, want []capBit) []string {
	var held []string
	for _, c := range want {
		if set&(1<<c.bit) != 0 {
			held = append(held, c.name)
		}
	}
	return held
}

// readCaps is this process's effective and permitted capability sets, from
// /proc/self/status.
func readCaps() (eff, prm uint64, err error) {
	f, err := os.Open("/proc/self/status")
	if err != nil {
		return 0, 0, err
	}
	defer f.Close()
	return parseCaps(bufio.NewScanner(f))
}

func parseCaps(sc *bufio.Scanner) (eff, prm uint64, err error) {
	var gotEff, gotPrm bool
	for sc.Scan() {
		line := sc.Text()
		if v, ok := strings.CutPrefix(line, "CapEff:"); ok {
			if eff, err = strconv.ParseUint(strings.TrimSpace(v), 16, 64); err != nil {
				return 0, 0, err
			}
			gotEff = true
		}
		if v, ok := strings.CutPrefix(line, "CapPrm:"); ok {
			if prm, err = strconv.ParseUint(strings.TrimSpace(v), 16, 64); err != nil {
				return 0, 0, err
			}
			gotPrm = true
		}
	}
	if err := sc.Err(); err != nil {
		return 0, 0, err
	}
	if !gotEff || !gotPrm {
		return 0, 0, errors.New("no CapEff or CapPrm line")
	}
	return eff, prm, nil
}

// readStatusField is one field of /proc/self/status, or "?" when absent.
func readStatusField(name string) string {
	f, err := os.Open("/proc/self/status")
	if err != nil {
		return "?"
	}
	defer f.Close()
	return statusField(bufio.NewScanner(f), name)
}

func statusField(sc *bufio.Scanner, name string) string {
	for sc.Scan() {
		if v, ok := strings.CutPrefix(sc.Text(), name+":"); ok {
			return strings.TrimSpace(v)
		}
	}
	return "?"
}

// isSocket reports whether p is a socket (not followed through a link).
func isSocket(p string) bool {
	fi, err := os.Lstat(p)
	return err == nil && fi.Mode()&os.ModeSocket != 0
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
	setpriv := mode.launcher
	if setpriv == "" {
		setpriv = "setpriv"
	}
	argv := []string{setpriv,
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
