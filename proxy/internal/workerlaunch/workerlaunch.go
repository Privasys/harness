// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

// Package workerlaunch is the contract between the egress proxy and the root
// worker launcher (cmd/worker-launcher).
//
// The proxy runs as harness-proxy (uid 9400) and holds no set*id capability.
// Only the launcher, started as root by the entrypoint before the proxy, can
// make a process with another uid, and it does so only for a worker uid
// (10000-10999), only with one of the two command lines this package builds,
// and only on the paths this package derives from the worker's key. The
// proxy names a worker; it never names a program, a flag, a path or an
// environment variable beyond the worker's own two tokens.
package workerlaunch

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"path"
	"regexp"
	"sort"
	"strings"
)

// Worker uids: the only ones the launcher creates a process for.
const (
	MinUID = 10000
	MaxUID = 10999
)

// ProxyUID is the only peer the launcher answers.
const ProxyUID = 9400

// MaxRequest caps one request line.
const MaxRequest = 4096

// Kinds: the two command lines the launcher can run.
const (
	KindDsh       = "dsh"
	KindPreflight = "preflight"
)

// Ops on a connection.
const (
	OpStart = "start"
	OpStop  = "stop"
)

// Request is one line of JSON from the proxy. A connection carries one start
// and then, optionally, one stop; closing it is a stop too.
type Request struct {
	Op   string `json:"op"`
	Kind string `json:"kind,omitempty"`
	UID  int    `json:"uid,omitempty"`
	// Key is the worker's key: "system" or 16 lower-case hex digits.
	Key string `json:"key,omitempty"`
	// Holder is the holder folder's id (32 lower-case hex digits) when the
	// worker's roots are in the holder's folder, else empty.
	Holder string `json:"holder,omitempty"`
	// Bearer and Ingress are the worker's own tokens (48 hex digits each).
	Bearer  string `json:"bearer,omitempty"`
	Ingress string `json:"ingress,omitempty"`
	// Confined asks the preflight to prove the Landlock confinement too.
	Confined bool `json:"confined,omitempty"`
}

// Reply is one line of JSON from the launcher.
type Reply struct {
	// Started: the process runs; Pid is in the launcher's (the container's)
	// pid namespace, for the logs only.
	Started bool `json:"started,omitempty"`
	Pid     int  `json:"pid,omitempty"`
	// Exited: the process and every other process of its uid are gone.
	Exited bool `json:"exited,omitempty"`
	Status int  `json:"status,omitempty"`
	// Error: refused or failed; the connection closes after it.
	Error string `json:"error,omitempty"`
}

var (
	keyRe    = regexp.MustCompile(`^(system|[0-9a-f]{16})$`)
	holderRe = regexp.MustCompile(`^[0-9a-f]{32}$`)
	tokenRe  = regexp.MustCompile(`^[0-9a-f]{48}$`)
)

// ReadRequest reads one request line, refusing anything over MaxRequest and
// any field this package does not know.
func ReadRequest(r *bufio.Reader) (Request, error) {
	var req Request
	line, err := readLine(r)
	if err != nil {
		return req, err
	}
	dec := json.NewDecoder(strings.NewReader(line))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		return req, fmt.Errorf("request: %w", err)
	}
	if dec.More() {
		return req, errors.New("request: trailing data")
	}
	return req, nil
}

func readLine(r *bufio.Reader) (string, error) {
	var b strings.Builder
	for {
		frag, isPrefix, err := r.ReadLine()
		if err != nil {
			return "", err
		}
		if b.Len()+len(frag) > MaxRequest {
			return "", errors.New("request: too long")
		}
		b.Write(frag)
		if !isPrefix {
			return b.String(), nil
		}
	}
}

// WriteLine writes v as one line of JSON.
func WriteLine(w io.Writer, v any) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return err
	}
	_, err = w.Write(append(raw, '\n'))
	return err
}

// ValidateStart refuses a start that is not exactly a worker start.
func ValidateStart(req Request) error {
	if req.Op != OpStart {
		return fmt.Errorf("op %q: the first request must be a start", req.Op)
	}
	if req.Kind != KindDsh && req.Kind != KindPreflight {
		return fmt.Errorf("kind %q is not a worker command", req.Kind)
	}
	if req.UID < MinUID || req.UID > MaxUID {
		return fmt.Errorf("uid %d is outside the worker range %d-%d", req.UID, MinUID, MaxUID)
	}
	if !keyRe.MatchString(req.Key) {
		return errors.New("key is not a worker key")
	}
	if req.Holder != "" && !holderRe.MatchString(req.Holder) {
		return errors.New("holder is not a holder folder id")
	}
	if req.Kind == KindDsh {
		if !tokenRe.MatchString(req.Bearer) || !tokenRe.MatchString(req.Ingress) {
			return errors.New("a dsh start needs the worker's two tokens")
		}
	} else if req.Bearer != "" || req.Ingress != "" {
		return errors.New("a preflight carries no tokens")
	}
	if req.Confined && req.Kind != KindPreflight {
		return errors.New("confined is a preflight flag")
	}
	return nil
}

// Getenv reads the launcher's (or the proxy's) own configuration.
type Getenv func(string) string

func envOr(getenv Getenv, k, def string) string {
	if v := getenv(k); v != "" {
		return v
	}
	return def
}

// HoldersDir is where the runtime opens holder folders.
const HoldersDir = "/data/holders"

// Layout is a worker's roots.
type Layout struct {
	Dir, Workspace, Home, Sessions, Skills string
}

// LayoutFor derives a worker's roots from its key and, for a worker whose
// roots are the holder's folder, the folder's id. The proxy lays them out;
// the launcher derives the same ones and grants the worker only those.
func LayoutFor(getenv Getenv, key, holder string) Layout {
	if holder != "" {
		dir := path.Join(HoldersDir, holder)
		return Layout{Dir: dir, Workspace: path.Join(dir, "workspace"), Home: path.Join(dir, "dsh-home"),
			Sessions: path.Join(dir, "sessions"), Skills: path.Join(dir, "skills")}
	}
	dir := path.Join(envOr(getenv, "HARNESS_USERS_DIR", "/var/tmp/privasys-users"), key)
	tmpfs := envOr(getenv, "HARNESS_SESSIONS_TMPFS", "/dev/shm/privasys-users")
	return Layout{Dir: dir, Workspace: path.Join(dir, "workspace"), Home: path.Join(dir, "dsh-home"),
		Sessions: path.Join(tmpfs, key, "sessions"), Skills: path.Join(tmpfs, key, "skills")}
}

// Devices a worker may write besides its roots and /tmp, when present.
var Devices = []string{"/dev/null", "/dev/ptmx", "/dev/pts", "/dev/tty"}

// Writable lists the paths a worker may write, each once, in a stable order.
func Writable(l Layout, devices []string) []string {
	var out []string
	seen := map[string]bool{}
	for _, p := range append([]string{l.Dir, l.Workspace, l.Home, l.Sessions, l.Skills, "/tmp"}, devices...) {
		if p == "" {
			continue
		}
		p = path.Clean(p)
		if !seen[p] {
			seen[p] = true
			out = append(out, p)
		}
	}
	return out
}

// Confine is the whole worker command line around prog: setpriv drops to
// the worker's uid and gid with no supplementary groups, sets no_new_privs
// and empties the inheritable and bounding sets; landlock-run then confines
// every write to the worker's roots, /tmp and the devices.
func Confine(setpriv string, uid int, landlockRun string, writable, prog []string) []string {
	argv := []string{setpriv,
		fmt.Sprintf("--reuid=%d", uid), fmt.Sprintf("--regid=%d", uid), "--clear-groups",
		"--no-new-privs", "--inh-caps=-all", "--bounding-set=-all",
		"--", landlockRun, "--ro", "/"}
	for _, p := range writable {
		argv = append(argv, "--rw", p)
	}
	argv = append(argv, "--")
	return append(argv, prog...)
}

// PreflightScript proves, as the worker's uid, that dsh will be able to read
// its profile and write its roots; with "1" as $4 it also proves that a write
// outside them is refused.
const PreflightScript = `test -r "$1/profiles/web/package.json" || { echo "profile unreadable: $1/profiles/web/package.json"; exit 1; }
test -w "$2" || { echo "workspace not writable: $2"; exit 1; }
test -w "$3" || { echo "session root not writable: $3"; exit 1; }
test -w "$1" || { echo "home not writable: $1"; exit 1; }
: > "$2/.privasys-preflight" 2>/dev/null || { echo "workspace refuses a write: $2"; exit 1; }
rm -f "$2/.privasys-preflight"
if [ "$4" = 1 ]; then
  # /var/tmp is world-writable, so only the worker's Landlock ruleset can
  # refuse this write; a worker that could make it is not confined.
  f=/var/tmp/.privasys-confine-$$
  if ( : > "$f" ) 2>/dev/null; then rm -f "$f"; echo "not confined: a write outside the worker's roots succeeded"; exit 1; fi
fi`

// Program is the command a worker kind runs inside the confinement.
func Program(getenv Getenv, req Request, l Layout) []string {
	if req.Kind == KindPreflight {
		confined := "0"
		if req.Confined {
			confined = "1"
		}
		return []string{"sh", "-c", PreflightScript, "preflight", l.Home, l.Workspace, l.Sessions, confined}
	}
	prog := []string{envOr(getenv, "HARNESS_NODE", "node"), envOr(getenv, "HARNESS_DSH_BIN", "/dsh/apps/cli/lib/bin.js"),
		"--profile", "web",
		"--patch", envOr(getenv, "HARNESS_PROFILE_PATCH", "/app/profile.cordis.yml"),
		"--patch", path.Join(l.Dir, "worker.cordis.yml"),
		"--", "--no-open"}
	if h := getenv("HARNESS_PUBLIC_HOST"); h != "" {
		prog = append(prog, "--trusted-host", h)
	}
	return prog
}

// Passed lists the only names a worker takes from the launcher's own
// environment, when set there: the process basics, and what dsh (at the pin)
// reads at run time besides what the launcher sets itself. Every other name
// is dropped, whatever it is called: the launcher is root and its environment
// is the container's, platform configuration and credentials included.
var Passed = map[string]bool{
	"PATH": true, "LANG": true, "LANGUAGE": true, "LC_ALL": true, "LC_CTYPE": true, "LC_MESSAGES": true,
	"TZ": true, "TERM": true, "TMPDIR": true,
	"NODE_OPTIONS": true, "NODE_ENV": true,
	"DSH_TELEMETRY_DISABLED": true,
}

// Env is a worker's environment: the allowlisted names from the launcher's
// own, then the worker's coordinates and its two tokens, set here.
func Env(getenv Getenv, environ []string, req Request, l Layout) []string {
	env := map[string]string{}
	for _, kv := range environ {
		k, v, ok := strings.Cut(kv, "=")
		if !ok || !Passed[k] {
			continue
		}
		env[k] = v
	}
	env["HOME"] = l.Workspace
	env["DSH_HOME"] = l.Home
	env["USER"] = "harness-" + req.Key
	env["SHELL"] = "/bin/bash"
	if req.Kind == KindDsh {
		// The holder's own skills first: dsh breaks a duplicate name by
		// registration order (workers.go).
		env["PRIVASYS_SKILL_DIRS"] = l.Skills + ":" + envOr(getenv, "HARNESS_SEED_SKILLS", "/run/privasys-skills")
		env["PRIVASYS_BEARER"] = req.Bearer
		env["DEEPSEEK_API_KEY"] = req.Bearer
		env["DSH_INGRESS_TOKEN"] = req.Ingress
		env["DEEPSEEK_BASE_URL"] = "http://" + envOr(getenv, "EGRESS_PROXY_LISTEN", "127.0.0.1:9411") + "/model/v1"
		if fwd := getenv("EGRESS_FORWARD_LISTEN"); fwd != "" {
			proxyURL := "http://" + fwd
			noProxy := "localhost,127.0.0.1,::1,[::1]"
			for _, k := range []string{"HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"} {
				env[k] = proxyURL
			}
			env["NO_PROXY"], env["no_proxy"] = noProxy, noProxy
		}
	}
	out := make([]string, 0, len(env))
	for k, v := range env {
		out = append(out, k+"="+v)
	}
	sort.Strings(out)
	return out
}
