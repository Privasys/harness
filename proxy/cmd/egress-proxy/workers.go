// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

package main

// One dsh process per signed-in user (WS5, the multi-tenancy rails).
//
// dsh is one trust domain per process: every client of a host sees every
// session, and users are not a concept it has. A mutualised harness therefore
// runs one dsh WORKER per subject, and this measured Go layer is the only
// thing that knows which worker is whose:
//
//   - ingress: the relay-asserted X-Privasys-Sub picks the worker; a request
//     without a subject reaches only the SYSTEM worker, which serves the
//     public shell and the plugin bundles and is never handed an /api call;
//   - egress (model + tools): each worker holds a private bearer the proxy
//     minted for it, and that bearer names the subject a call acts for — the
//     model or dsh cannot pick another user's identity, they can only present
//     the token they were started with;
//   - shell egress (the forward proxy): each worker runs as its own uid, and
//     the connecting uid names the subject.
//
// Drive holds the memory; the holder folder holds the agent (plan §5.9).
// A worker's roots (working trees and the agents among them, dsh home,
// skills, sessions) are the holder's folder when the runtime opens it: the
// holder's own data, under their own key, in this app's custody. Their
// conversations are also mirrored to their Drive while the worker runs,
// which is what makes them a memory other sessions can use. Without a
// folder (no approval yet) the same layout is a scratch on the volume, wiped
// at stop once the Drive verifiably holds the conversations, and at boot.

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/Privasys/attested-harness/proxy/internal/capability"
	"github.com/Privasys/attested-harness/proxy/internal/workerlaunch"
)

const (
	workerBasePort    = 3080
	workerBaseUID     = 10000
	workerReadyWait   = 180 * time.Second
	workerIdleDefault = 30 * time.Minute
	// After a failed start, how long before the next request may retry it.
	workerRestartCooldown = 20 * time.Second
	systemSubject         = "" // the subject-less worker
)

// Worker is one dsh process bound to one subject.
type Worker struct {
	Subject   string
	Key       string // subjectKey(Subject); "" is the system worker's dir "system"
	UID       int
	Port      int
	Token     string // the worker's egress bearer: names its subject to this proxy
	Ingress   string // the token this proxy presents to the worker's dsh on every request
	Dir       string // per-user scratch on the encrypted volume, wiped at stop and at boot
	Sessions  string
	Workspace string
	Home      string
	// Skills is this holder's own behaviour directory, mirrored from their
	// Drive. tmpfs like the other user roots: the enclave keeps no durable
	// copy of anything that is theirs.
	Skills string

	cmd *exec.Cmd
	// proc is the worker when the root launcher started it (launchclient).
	proc   *launched
	syncer *capability.Syncer
	// holder is set when the worker's roots are the holder's folder
	// (holders.go), which persists locked instead of being wiped.
	holder bool

	mu    sync.Mutex
	ready bool
	// holderState is how opening the holder folder ended (holders.go).
	holderState string
	lastSeen    time.Time
	started     time.Time
	exited      chan struct{}
}

// Upstream is the worker's loopback web server.
func (w *Worker) Upstream() string { return fmt.Sprintf("http://127.0.0.1:%d", w.Port) }

// routineDoorPath is the route on the worker's own server through which this
// proxy starts an unattended run (app/privasys-routines.mjs). It sits behind
// the worker's ingress token like every other route there, and the ingress
// never forwards /privasys/internal/ from outside (main.go), so the proxy is
// its only caller.
const routineDoorPath = "/privasys/internal/run"

// RoutineDoor is where this proxy starts an unattended run in the worker.
func (w *Worker) RoutineDoor() string { return w.Upstream() + routineDoorPath }

func (w *Worker) touch() {
	w.mu.Lock()
	w.lastSeen = time.Now()
	w.mu.Unlock()
}

func (w *Worker) isReady() bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.ready
}

// WorkerManager owns the workers and the maps that attribute requests.
type WorkerManager struct {
	cfg config
	// holders is the app_storage broker (holders.go); nil when not declared.
	holders   *capability.Broker
	broker    *capability.Broker
	client    *http.Client
	driveHost string
	appID     string
	useUIDs   bool
	mode      workerMode
	idle      time.Duration

	// OnChange, when set, is told the subject whose worker just became ready
	// or stopped, so whoever pushes status to the browser (capability_api.go)
	// does so at once.
	OnChange func(sub string)

	mu        sync.Mutex
	bySub     map[string]*Worker
	byToken   map[string]*Worker
	byUID     map[int]*Worker
	freePorts []int
	cooldown  map[string]time.Time // key -> earliest next start after a failed one
	// reminderWakes holds, per subject, the timer that starts a reaped
	// holder's worker again before their next reminder (reminders.go).
	reminderWakes map[string]*time.Timer
	// holderLocks serialises, per subject, every open and close of the
	// holder's folder (holders.go): the runtime closes per subject, not per
	// open, so a retry's probe must never interleave with a start or a stop.
	holderLocks map[string]*sync.Mutex
	nextPort    int
	nextUID     int
}

func newWorkerManager(cfg config, broker *capability.Broker, client *http.Client) *WorkerManager {
	idle := workerIdleDefault
	if v := os.Getenv("HARNESS_WORKER_IDLE"); v != "" {
		if d, err := time.ParseDuration(v); err == nil && d > 0 {
			idle = d
		}
	}
	// How workers are started, and whether they may start at all
	// (workerconfine.go). On the platform a worker that cannot be confined is
	// never started bare.
	// What this process actually holds, on every boot: the capability sets
	// and no_new_privs, read from the kernel, not from the image.
	if eff, prm, err := readCaps(); err == nil {
		log.Printf("[workers] this process: uid %d CapEff=%016x CapPrm=%016x NoNewPrivs=%s", os.Getuid(), eff, prm, readStatusField("NoNewPrivs"))
	} else {
		log.Printf("[workers] this process's capabilities cannot be read: %v", err)
	}
	mode := decideWorkerMode(os.Getenv, readCaps, exec.LookPath, os.Getuid, isSocket)
	if mode.fatal != "" {
		log.Fatalf("[workers] FATAL: %s", mode.fatal)
	}
	if mode.refused != "" {
		log.Printf("[workers] REFUSED: %s; no worker will start until this is fixed", mode.refused)
	}
	if mode.useUIDs && mode.socket != "" {
		log.Printf("[workers] workers start through the root launcher at %s (this process: uid %d, no set*id capability)", mode.socket, os.Getuid())
	} else if mode.useUIDs {
		log.Printf("[workers] workers start through %s (this process: uid %d)", mode.launcher, os.Getuid())
	}
	useUIDs := mode.useUIDs
	return &WorkerManager{
		cfg: cfg, broker: broker, client: client,
		driveHost: cfg.toolHosts["drive"], appID: os.Getenv("HARNESS_APP_ID"),
		useUIDs: useUIDs, mode: mode, idle: idle,
		bySub: map[string]*Worker{}, byToken: map[string]*Worker{}, byUID: map[int]*Worker{},
		cooldown: map[string]time.Time{},
		nextPort: workerBasePort, nextUID: workerBaseUID,
	}
}

// allocPort hands out the lowest free loopback port; a stopped worker's port
// is reused, so a restart does not walk up the range. Caller holds m.mu.
func (m *WorkerManager) allocPort() int {
	if n := len(m.freePorts); n > 0 {
		p := m.freePorts[n-1]
		m.freePorts = m.freePorts[:n-1]
		return p
	}
	p := m.nextPort
	m.nextPort++
	return p
}

// workersEnabled reports whether this process supervises dsh itself. Off
// (the legacy single-user layout) the entrypoint runs one dsh and the
// process-wide acting subject applies.
func workersEnabled() bool { return os.Getenv("HARNESS_WORKERS") == "1" }

func workerKey(sub string) string {
	if sub == systemSubject {
		return "system"
	}
	sum := sha256.Sum256([]byte(sub))
	return hex.EncodeToString(sum[:8])
}

// Get returns the worker for a subject without starting one.
// Each visits every worker, running or not, outside the lock.
func (m *WorkerManager) Each(fn func(*Worker)) {
	m.mu.Lock()
	ws := make([]*Worker, 0, len(m.bySub))
	for _, w := range m.bySub {
		ws = append(ws, w)
	}
	m.mu.Unlock()
	for _, w := range ws {
		fn(w)
	}
}

// Syncer returns the worker's mirror, nil for the system worker or before start.
func (w *Worker) Syncer() *capability.Syncer {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.syncer
}

// IsReady reports whether dsh answers on the worker's port.
func (w *Worker) IsReady() bool { return w.isReady() }

func (m *WorkerManager) Get(sub string) *Worker {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.bySub[sub]
}

// ByToken attributes an egress call to the worker holding that bearer.
func (m *WorkerManager) ByToken(token string) *Worker {
	if token == "" {
		return nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.byToken[token]
}

// ByUID attributes a shell connection to the worker running as that uid.
func (m *WorkerManager) ByUID(uid int) *Worker {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.byUID[uid]
}

// Ensure returns the subject's worker, starting one if needed. Starting is
// asynchronous: the caller gets the record at once and the ingress answers
// "starting" until the worker's web server is up.
func (m *WorkerManager) Ensure(sub string) *Worker {
	m.mu.Lock()
	if w := m.bySub[sub]; w != nil {
		m.mu.Unlock()
		w.touch()
		return w
	}
	key := workerKey(sub)
	if until, held := m.cooldown[key]; held && time.Now().Before(until) {
		// A start just failed; do not hammer it. The caller sees a worker
		// that is not ready and answers "starting"; the next request after
		// the cooldown retries the start.
		m.mu.Unlock()
		return &Worker{Subject: sub, Key: key, exited: make(chan struct{})}
	}
	w := &Worker{
		Subject: sub, Key: key,
		Port:     m.allocPort(),
		Token:    randomToken(),
		Ingress:  randomToken(),
		Dir:      filepath.Join(envOr("HARNESS_USERS_DIR", "/var/tmp/privasys-users"), key),
		exited:   make(chan struct{}),
		lastSeen: time.Now(), started: time.Now(),
	}
	if m.useUIDs {
		w.UID = m.loadOrAssignUID(w)
	}
	w.Sessions = filepath.Join(envOr("HARNESS_SESSIONS_TMPFS", "/dev/shm/privasys-users"), key, "sessions")
	w.Workspace = filepath.Join(w.Dir, "workspace")
	w.Home = filepath.Join(w.Dir, "dsh-home")
	// Beside the sessions on tmpfs: what the holder's assistant DOES is their
	// data, mirrored from their Drive, and the enclave keeps no durable copy.
	w.Skills = filepath.Join(envOr("HARNESS_SESSIONS_TMPFS", "/dev/shm/privasys-users"), key, "skills")
	m.bySub[sub] = w
	m.byToken[w.Token] = w
	if w.UID != 0 {
		m.byUID[w.UID] = w
	}
	m.mu.Unlock()
	go m.start(w)
	return w
}

// loadOrAssignUID keeps one uid per user for the life of the container (a
// scratch kept after an incomplete mirror is owned by it), from a small file
// beside the scratch.
func (m *WorkerManager) loadOrAssignUID(w *Worker) int {
	if w.Subject == systemSubject {
		return workerBaseUID
	}
	path := filepath.Join(w.Dir, ".uid")
	if raw, err := os.ReadFile(path); err == nil {
		if v, err := strconv.Atoi(strings.TrimSpace(string(raw))); err == nil && v > workerBaseUID {
			if v >= m.nextUID {
				m.nextUID = v + 1
			}
			return v
		}
	}
	m.nextUID++
	uid := m.nextUID
	_ = os.MkdirAll(w.Dir, 0o700)
	_ = os.WriteFile(path, []byte(strconv.Itoa(uid)+"\n"), 0o600)
	return uid
}

func randomToken() string {
	b := make([]byte, 24)
	if _, err := rand.Read(b); err != nil {
		panic("no entropy for worker tokens")
	}
	return hex.EncodeToString(b)
}

// start prepares the worker's roots, restores the user's data from their
// Drive, and launches dsh. Errors are logged; the ingress keeps answering
// "starting" and a later request retries a failed start.
func (m *WorkerManager) start(w *Worker) {
	// The holder's folder first: when the runtime opens it, the worker's
	// roots move there before anything is laid out (holders.go).
	m.openHolderFolder(w)
	err := m.prepare(w)
	if err != nil && w.holder && errors.Is(err, syscall.ENOKEY) {
		// The runtime recorded the folder open but its key is not loaded (a
		// volume remounted under that record, 2026-09-18): close it, which
		// drops the record, and open it again, which loads the key from the
		// runtime's wrapped copy.
		log.Printf("[workers] %s: holder folder open without its key; closing and opening it again", w.Key)
		hl := m.holderLock(w.Subject)
		hl.Lock()
		if _, cerr := m.holders.CloseHolderFolder(w.Subject); cerr != nil {
			log.Printf("[workers] %s: holder folder close: %v", w.Key, cerr)
		}
		hl.Unlock()
		w.holder = false
		w.Dir = filepath.Join(envOr("HARNESS_USERS_DIR", "/var/tmp/privasys-users"), w.Key)
		w.Workspace = filepath.Join(w.Dir, "workspace")
		w.Home = filepath.Join(w.Dir, "dsh-home")
		m.openHolderFolder(w)
		err = m.prepare(w)
	}
	if err != nil {
		log.Printf("[workers] %s: prepare: %v", w.Key, err)
		m.failed(w)
		return
	}
	if err := m.preflight(w); err != nil {
		// Named here, once, instead of as an EACCES stack trace from dsh on
		// every restart: the fix is in the volume layout, not in dsh.
		log.Printf("[workers] %s: uid %d cannot use its roots: %v", w.Key, w.UID, err)
		m.failed(w)
		return
	}
	if w.Subject != systemSubject {
		// Restore BEFORE dsh starts: it lists its workspaces once at boot.
		sy := capability.NewSyncerFor(m.broker, m.client, m.driveHost, m.appID, w.Sessions, w.Workspace, w.Subject)
		// The holder's skills: theirs, in their folder, seeded once from the
		// deployment's reference set when the directory does not exist yet.
		if n, err := seedSkills(w.Skills, envOr("HARNESS_SEED_SKILLS", "/run/privasys-skills")); err != nil {
			log.Printf("[workers] %s: skills: %v", w.Key, err)
		} else if n > 0 {
			log.Printf("[workers] %s: %d reference skill(s) seeded into the holder's skills", w.Key, n)
		}
		// The holder's agents: a folder each among their workspaces
		// (capability/agents.go); the mirror needs to know them to tell an
		// agent's run from a conversation.
		sy.SetAgentsRoot(w.Workspace, w.UID)
		// dsh's workspace registry (titles, archived set) names the Drive
		// folders the mirror files conversations under.
		sy.SetRegistryFile(filepath.Join(w.Home, "storages", "workspace.json"))
		// The holder withdrew this harness in Drive: the memory stops being
		// written, nothing asks Drive again on a timer, and the worker goes on
		// with its folder; the row says "Withdrawn" (capability_api.go). A
		// fresh approval is a runtime event (events.go) and restarts the
		// mirror by itself.
		sy.OnWithdrawn = func() {
			log.Printf("[workers] %s: the holder withdrew this harness's access in their Drive; conversations are no longer kept there", w.Key)
		}
		sy.LoadState()
		if n, err := sy.RestoreFor(w.Subject); err != nil {
			log.Printf("[workers] %s: restore: %v", w.Key, err)
		} else if n > 0 {
			log.Printf("[workers] %s: restored %d conversation file(s) from the holder's Drive", w.Key, n)
		}
		// A registry naming folders that are gone (an earlier scratch) keeps
		// dsh's workspace domain from activating at all.
		if g := sy.PruneRegistry(); g > 0 {
			log.Printf("[workers] %s: %d registry entr(y/ies) naming a folder that is gone were removed", w.Key, g)
		}
		sy.SetReady()
		// Published only now: the routine engine reads it from another
		// goroutine (Syncer()), and a mirror that is not restored yet has
		// no agents to report.
		w.mu.Lock()
		w.syncer = sy
		w.mu.Unlock()
		if w.UID != 0 {
			chownTree(w.Sessions, w.UID)
			chownTree(w.Workspace, w.UID)
			chownTree(w.Skills, w.UID)
			chownTree(w.Home, w.UID)
		}
		// A grant approved under other permissions than this image declares
		// is asked again, once per worker start: the holder sees the ask in
		// their wallet and in the storage row, and the old grant keeps
		// working until they answer.
		if st, serr := m.broker.Status(w.Subject); serr == nil && st.Stale {
			if out, rerr := m.broker.Request(w.Subject, false); rerr != nil {
				log.Printf("[capability] %s: re-ask for the updated permissions: %v", w.Key, rerr)
			} else {
				log.Printf("[capability] %s: asked the holder to approve %v (approved so far: %v): %v",
					w.Key, st.Permissions, st.GrantedPermissions, out["status"])
			}
		}
	}
	var wait func() error
	if m.mode.socket != "" {
		// The root launcher starts it; this process holds no set*id
		// capability (workerconfine.go, cmd/worker-launcher).
		req, err := m.launchRequest(w, workerlaunch.KindDsh)
		if err != nil {
			log.Printf("[workers] %s: %v", w.Key, err)
			m.failed(w)
			return
		}
		out := &tokenRedactor{out: os.Stderr}
		proc, err := launchWorker(m.mode.socket, req, out)
		if err != nil {
			log.Printf("[workers] %s: start dsh: %v", w.Key, err)
			m.failed(w)
			return
		}
		w.proc = proc
		log.Printf("[workers] %s: dsh started by the launcher (pid %d, port %d, uid %d, subject %.8s…)", w.Key, proc.pid, w.Port, w.UID, w.Subject)
		wait = func() error {
			err := proc.Wait()
			out.Flush()
			return err
		}
	} else {
		cmd, err := m.command(w)
		if err != nil {
			log.Printf("[workers] %s: %v", w.Key, err)
			m.failed(w)
			return
		}
		w.cmd = cmd
		if err := cmd.Start(); err != nil {
			log.Printf("[workers] %s: start dsh: %v", w.Key, err)
			m.failed(w)
			return
		}
		log.Printf("[workers] %s: dsh started (pid %d, port %d, uid %d, subject %.8s…)", w.Key, cmd.Process.Pid, w.Port, w.UID, w.Subject)
		wait = func() error {
			err := cmd.Wait()
			if t, ok := cmd.Stdout.(*tokenRedactor); ok {
				t.Flush()
			}
			return err
		}
	}
	go func() {
		err := wait()
		log.Printf("[workers] %s: dsh exited: %v", w.Key, err)
		close(w.exited)
		if !w.isReady() {
			// Died before serving: a crash loop, not an idle stop.
			m.failed(w)
			return
		}
		m.forget(w)
	}()
	// Readiness: dsh serves its index once booted.
	deadline := time.Now().Add(workerReadyWait)
	for time.Now().Before(deadline) {
		select {
		case <-w.exited:
			return
		default:
		}
		answers, detail := m.dshAnswers(w)
		if !answers && detail != "" && time.Since(w.started) > 30*time.Second && m.dshServesIndex(w) {
			// dsh serves its index but not the call: rather than keeping the
			// holder out, go on as before this probe existed, and say why.
			log.Printf("[workers] %s: dsh serves its index but not directoryPicker/list (%s); treating it as ready", w.Key, detail)
			answers = true
		}
		if answers {
			{
				w.mu.Lock()
				w.ready = true
				w.mu.Unlock()
				log.Printf("[workers] %s: ready after %s", w.Key, time.Since(w.started).Round(time.Second))
				if m.OnChange != nil && w.Subject != systemSubject {
					m.OnChange(w.Subject)
				}
				if w.Subject != systemSubject {
					go m.watchWorkspaces(w)
				}
				if s := w.Syncer(); s != nil {
					if s.AccessWithdrawn() {
						// Drive refused the restore: the worker runs on its
						// holder folder alone, and the mirror is not started
						// against a Drive that said no (a fresh approval is
						// a runtime event, events.go).
						log.Printf("[workers] %s: the holder's Drive refuses this harness; running without the mirror", w.Key)
					} else {
						s.Start(15 * time.Second)
					}
				}
				return
			}
		}
		time.Sleep(500 * time.Millisecond)
	}
	log.Printf("[workers] %s: dsh did not become ready within %s; stopping it", w.Key, workerReadyWait)
	m.Stop(w)
	m.failed(w)
}

// prepare lays out the worker's directories. The dsh home is per worker so
// settings, the KV store and attachments never mix between users; the
// measured profiles are shared read-only through a symlink.
func (m *WorkerManager) prepare(w *Worker) error {
	// The roots ABOVE the worker's directories stay root-owned, and every
	// worker uid must traverse them to reach its own: execute-only (0711), so
	// a worker can neither list the other users' keys nor open their trees
	// (each of those is 0700 and theirs). MkdirAll would create them 0700
	// like the leaf, which is exactly the EACCES a first boot showed.
	var roots []string
	if !w.holder {
		// On a holder folder every root is inside it: its parent
		// (/data/holders) is the runtime's, laid out execute-only by it and
		// immutable, so a chmod there is refused and would end the start
		// (2026-09-18, and again with the sessions inside the folder).
		roots = append(roots, filepath.Dir(w.Dir), filepath.Dir(filepath.Dir(w.Sessions)))
	}
	for _, root := range roots {
		if err := os.MkdirAll(root, 0o711); err != nil {
			return err
		}
		if err := os.Chmod(root, 0o711); err != nil {
			return fmt.Errorf("%s: %w", root, err)
		}
	}
	for _, d := range []string{w.Dir, filepath.Dir(w.Sessions), w.Sessions, w.Workspace, w.Home, w.Skills} {
		if err := mkdirWorker(d, 0o700); err != nil {
			return err
		}
	}
	// The profiles are the worker's own COPY of the measured ones, refreshed
	// from the image on every start: dsh rewrites the composed root
	// (cordis.yml) and may heal module fallbacks inside the profile tree at
	// boot, so a shared read-only tree is not usable by an unprivileged
	// worker, and a stale per-user copy would let one user run yesterday's
	// bundle. Only the user layer (cordis.patch.yml, where the Settings
	// toggles land) survives the refresh.
	if err := refreshProfiles(filepath.Join(envOr("DSH_HOME", "/dsh-home"), "profiles"), filepath.Join(w.Home, "profiles")); err != nil {
		return fmt.Errorf("profiles: %w", err)
	}
	// The home-level patch sits between the profile and the deployment patch
	// and nothing in this deployment writes it; one found there is removed
	// rather than composed (profilelayer.go).
	if removed, err := removeWorkerFile(filepath.Join(w.Home, "cordis.patch.yml")); err == nil && removed {
		log.Printf("[workers] %s: removed a home-level profile patch; this deployment composes none", w.Key)
	}
	patch := fmt.Sprintf("- id: webserver\n  name: \"@deepseek-ai/dsh-host-webserver\"\n  config:\n    host: \"127.0.0.1\"\n    port: %d\n"+
		"- id: session-persistence-jsonl\n  name: \"@deepseek-ai/dsh-session-persistence-jsonl\"\n  config:\n    root: %s\n", w.Port, w.Sessions)
	// The routines door: dsh's webhook runtime plus the one plugin that turns
	// a POST from this proxy into a new session in an agent's workspace, as a
	// route on the worker's own server (app/privasys-routines.mjs). The
	// presets a run gets ride the dispatch body (routines.go); the config
	// names the same ones as the door's fallback.
	// Both by absolute path: this patch lives in the worker's directory, and dsh
	// resolves a bare package name from the file naming it, where there is no
	// node_modules. The image build checks the webhook path exists.
	patch += fmt.Sprintf("- insert:\n"+
		"    - id: webhook-runtime\n      name: %q\n"+
		"    - id: privasys-routines\n      name: %q\n      config: { path: %q, agentPreset: %s, permissionPreset: %s }\n",
		envOr("HARNESS_WEBHOOK_PLUGIN", "/dsh/apps/cli/node_modules/@deepseek-ai/dsh-webhook/lib/index.js"),
		envOr("HARNESS_ROUTINES_PLUGIN", "/dsh/apps/cli/config/privasys/privasys-routines.mjs"), routineDoorPath,
		routineAgentPreset, routinePermissionPreset)
	// The connectors switch: which of the attested connectors a conversation
	// may use (app/privasys-connectors.mjs), one row per tool this deployment
	// mounts.
	patch += connectorsPatch()
	// What the assistant calls this user (profile.go, app/privasys-profile.mjs):
	// the agent reads a copy in the worker's own directory on every prompt.
	patch += profilePatch(w)
	if profiles != nil {
		if err := writeWorkerProfile(w, profiles.Get(w.Subject)); err != nil {
			log.Printf("[profile] %.8s…: worker copy: %v", w.Subject, err)
		}
	}
	if err := writeWorkerFile(filepath.Join(w.Dir, "worker.cordis.yml"), []byte(patch), 0o600, 0); err != nil {
		return err
	}
	if w.UID != 0 {
		if err := chownTree(w.Dir, w.UID); err != nil {
			return err
		}
		if err := chownTree(filepath.Dir(w.Sessions), w.UID); err != nil {
			return err
		}
	}
	return nil
}

// connectorsPatch composes the connectors switch for a worker: every tool in
// HARNESS_TOOL_HOSTS, grouped by the category the deployment gives it
// (HARNESS_CONNECTOR_CATEGORIES, name=category pairs), named as the
// deployment names it (HARNESS_CONNECTOR_LABELS, "name=Label|Detail" entries
// separated by ";", so a detail may carry commas), else from its name.
// On by default; a conversation switches one off from the composer.
func connectorsPatch() string {
	categories := map[string]string{}
	for _, pair := range strings.Split(os.Getenv("HARNESS_CONNECTOR_CATEGORIES"), ",") {
		if name, category, ok := strings.Cut(strings.TrimSpace(pair), "="); ok && name != "" {
			categories[name] = strings.TrimSpace(category)
		}
	}
	labels := connectorLabels()
	rows := []map[string]string{}
	for _, pair := range strings.Split(os.Getenv("HARNESS_TOOL_HOSTS"), ",") {
		name, _, ok := strings.Cut(strings.TrimSpace(pair), "=")
		if !ok || name == "" {
			continue
		}
		row := map[string]string{"server": name, "label": connectorLabel(name)}
		if c := categories[name]; c != "" {
			row["category"] = c
		}
		if l := labels[name]; l[0] != "" {
			row["label"] = l[0]
		}
		if d := labels[name][1]; d != "" {
			row["detail"] = d
		}
		rows = append(rows, row)
	}
	// JSON is YAML's flow style, so the config goes in as it is.
	cfg, _ := json.Marshal(map[string]any{"connectors": rows})
	return fmt.Sprintf("    - id: privasys-connectors\n      name: %q\n      config: %s\n",
		envOr("HARNESS_CONNECTORS_PLUGIN", "/dsh/apps/cli/config/privasys/privasys-connectors.mjs"), cfg)
}

// connectorLabels reads HARNESS_CONNECTOR_LABELS: per tool, its label and
// the line saying what it reaches.
func connectorLabels() map[string][2]string {
	labels := map[string][2]string{}
	for _, entry := range strings.Split(os.Getenv("HARNESS_CONNECTOR_LABELS"), ";") {
		name, text, ok := strings.Cut(strings.TrimSpace(entry), "=")
		if !ok || name == "" {
			continue
		}
		label, detail, _ := strings.Cut(text, "|")
		labels[name] = [2]string{strings.TrimSpace(label), strings.TrimSpace(detail)}
	}
	return labels
}

// connectorLabel is a tool's name as a person reads it: "web_search" is
// "Web search".
func connectorLabel(name string) string {
	words := strings.ReplaceAll(name, "_", " ")
	if words == "" {
		return words
	}
	return strings.ToUpper(words[:1]) + words[1:]
}

// refreshProfiles replaces dst with a copy of src (symlinks preserved, so
// module-fallback links keep pointing into the installation), keeping each
// profile's user layer from the previous copy.
func refreshProfiles(src, dst string) error {
	// Through the parent of the worker's roots (workerroot.go): the profiles
	// sit in the worker's own home, which it could have filled with links.
	p, err := openWorkerPath(dst, true)
	if err != nil {
		return err
	}
	defer p.Close()
	if fi, err := p.root.Lstat(p.rel); err == nil && fi.Mode()&fs.ModeSymlink != 0 {
		_ = p.root.Remove(p.rel) // the first WS5 layout linked the shared tree
	}
	userLayers := map[string][]byte{}
	if entries, err := fs.ReadDir(p.root.FS(), p.rel); err == nil {
		for _, e := range entries {
			if !e.IsDir() || e.Name() == "node_modules" {
				continue
			}
			layer := p.rel + "/" + e.Name() + "/cordis.patch.yml"
			if fi, err := p.root.Lstat(layer); err != nil || !fi.Mode().IsRegular() {
				continue
			}
			if raw, err := p.root.ReadFile(layer); err == nil {
				userLayers[e.Name()] = raw
			}
		}
	}
	if err := p.root.RemoveAll(p.rel); err != nil {
		return err
	}
	if err := p.root.MkdirAll(p.rel, 0o700); err != nil {
		return err
	}
	sub, err := p.root.OpenRoot(p.rel)
	if err != nil {
		return err
	}
	defer sub.Close()
	// The copy runs in this process, never in a cp child: an exec'd cp does
	// not inherit this process's file capabilities, and the worker's home is
	// 0700 under the worker's uid (2026-12-17, every restart after the first
	// refused with EACCES).
	if err := copyTreeRoot(src, sub); err != nil {
		return fmt.Errorf("copy %s: %w", src, err)
	}
	var offered map[string]bool
	if raw, err := os.ReadFile(envOr("HARNESS_PROFILE_PATCH", "/app/profile.cordis.yml")); err == nil {
		offered = offeredModels(raw)
	}
	for name, raw := range userLayers {
		// Only what dsh's own settings writers produce survives a restart
		// (profilelayer.go).
		kept, dropped := sanitizeUserLayer(raw)
		if len(dropped) > 0 {
			log.Printf("[workers] profile %s: dropped %d user-layer entries this deployment does not compose: %s", name, len(dropped), strings.Join(dropped, ", "))
		}
		// A saved default model this deployment no longer offers gives way
		// to the deployment's own default.
		var retired bool
		if kept, retired = dropRetiredDefaultModel(kept, offered); retired {
			log.Printf("[workers] profile %s: the saved default model is no longer offered; the deployment default applies", name)
		}
		if kept == nil {
			continue
		}
		if err := sub.WriteFile(name+"/cordis.patch.yml", kept, 0o600); err != nil {
			return err
		}
	}
	return nil
}

// copyTree copies the measured tree src into the empty directory dst: modes,
// symlinks (as links, never followed) and modification times, like cp -a
// less the ownership (chownTree hands the tree to the worker after). Every
// write goes through an os.Root on dst, so a link planted inside dst cannot
// carry a write made with this process's capabilities out of it.
func copyTree(src, dst string) error {
	root, err := os.OpenRoot(dst)
	if err != nil {
		return err
	}
	defer root.Close()
	return copyTreeRoot(src, root)
}

// copyTreeRoot is copyTree into an open root.
func copyTreeRoot(src string, root *os.Root) error {
	type stamp struct {
		rel  string
		mode fs.FileMode
		mod  time.Time
	}
	var dirs []stamp
	err := filepath.WalkDir(src, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		switch {
		case d.IsDir():
			if rel != "." {
				if err := root.Mkdir(rel, 0o700); err != nil {
					return err
				}
			}
			dirs = append(dirs, stamp{rel, info.Mode().Perm(), info.ModTime()})
		case info.Mode()&fs.ModeSymlink != 0:
			target, err := os.Readlink(path)
			if err != nil {
				return err
			}
			return root.Symlink(target, rel)
		case info.Mode().IsRegular():
			return copyFileInto(root, path, rel, info)
		default:
			return fmt.Errorf("%s: not a file, directory or link", rel)
		}
		return nil
	})
	if err != nil {
		return err
	}
	// Directory modes and times last, deepest first: a read-only directory
	// must be filled before it is closed, and each write moves its time.
	for i := len(dirs) - 1; i >= 0; i-- {
		if err := root.Chmod(dirs[i].rel, dirs[i].mode); err != nil {
			return err
		}
		if err := root.Chtimes(dirs[i].rel, dirs[i].mod, dirs[i].mod); err != nil {
			return err
		}
	}
	return nil
}

func copyFileInto(root *os.Root, path, rel string, info fs.FileInfo) error {
	in, err := os.Open(path)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := root.OpenFile(rel, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	if err := out.Chmod(info.Mode().Perm()); err != nil {
		out.Close()
		return err
	}
	if err := out.Close(); err != nil {
		return err
	}
	return root.Chtimes(rel, info.ModTime(), info.ModTime())
}

// preflight proves, AS the worker's uid, that dsh will be able to read its
// profile and write its roots before dsh is started. Under root it is a
// plain access check.
func (m *WorkerManager) preflight(w *Worker) error {
	if m.mode.socket != "" {
		// The launcher runs the same script, in the same confinement as the
		// worker's own start, as the worker's uid.
		req, err := m.launchRequest(w, workerlaunch.KindPreflight)
		if err != nil {
			return err
		}
		req.Confined = m.useUIDs
		var out bytes.Buffer
		proc, err := launchWorker(m.mode.socket, req, &out)
		if err != nil {
			return err
		}
		if err := proc.Wait(); err != nil {
			return fmt.Errorf("%s (%v)", strings.TrimSpace(out.String()), err)
		}
		return nil
	}
	confined := "0"
	if m.useUIDs {
		confined = "1"
	}
	// The same launch as the worker's own (workerArgv), so a launcher that
	// cannot confine this worker stops it here, with the launcher's message.
	argv, err := workerArgv(w, []string{"sh", "-c", workerlaunch.PreflightScript, "preflight", w.Home, w.Workspace, w.Sessions, confined},
		envOr("HARNESS_LANDLOCK_RUN", defaultLandlockRun), m.mode)
	if err != nil {
		return err
	}
	cmd := exec.Command(argv[0], argv[1:]...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("%s (%v)", strings.TrimSpace(string(out)), err)
	}
	return nil
}

// command builds the dsh launch: the measured profile plus the worker's own
// patch, the worker's home and workspace, and the bearer that names it on
// every egress call.
func (m *WorkerManager) command(w *Worker) (*exec.Cmd, error) {
	bin := envOr("HARNESS_DSH_BIN", "/dsh/apps/cli/lib/bin.js")
	args := []string{bin, "--profile", "web",
		"--patch", envOr("HARNESS_PROFILE_PATCH", "/app/profile.cordis.yml"),
		"--patch", filepath.Join(w.Dir, "worker.cordis.yml"),
		"--", "--no-open"}
	if h := os.Getenv("HARNESS_PUBLIC_HOST"); h != "" {
		args = append(args, "--trusted-host", h)
	}
	argv, err := workerArgv(w, append([]string{"node"}, args...), envOr("HARNESS_LANDLOCK_RUN", defaultLandlockRun), m.mode)
	if err != nil {
		return nil, err
	}
	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Dir = w.Workspace
	env := map[string]string{}
	for _, kv := range os.Environ() {
		if k, v, ok := strings.Cut(kv, "="); ok {
			env[k] = v
		}
	}
	env["HOME"] = w.Workspace
	env["DSH_HOME"] = w.Home
	// Where this worker's agent finds skills: the deployment's reference set
	// first, then the holder's own (mirrored from their Drive), read by the
	// measured preset. Naming them here rather than in the image keeps the
	// per-user path out of the measurement.
	// The holder's own skills FIRST: dsh breaks a duplicate name within one
	// rank by registration order, so listed the other way round the
	// deployment's reference copy would shadow the holder's edited one.
	env["PRIVASYS_SKILL_DIRS"] = w.Skills + ":" + envOr("HARNESS_SEED_SKILLS", "/run/privasys-skills")
	env["PRIVASYS_BEARER"] = w.Token
	env["DEEPSEEK_API_KEY"] = w.Token
	// dsh (overlay 2b) refuses any request without this token, so the
	// worker's loopback port is usable by this proxy alone: another user's
	// sandboxed shell shares the network namespace but not this value.
	env["DSH_INGRESS_TOKEN"] = w.Ingress
	env["DEEPSEEK_BASE_URL"] = "http://" + m.cfg.listenAddr + "/model/v1"
	env["USER"] = "harness-" + w.Key
	// dsh asks the system for the login shell when SHELL is unset, and a
	// worker uid may have no passwd entry (the terminal failed with
	// uv_os_get_passwd ENOENT).
	env["SHELL"] = "/bin/bash"
	// The governed fast path for the worker's shell: every child inherits
	// these. Only loopback stays direct. The enclave manager is not on the
	// list: a worker never calls it (only this process does, with Proxy:nil),
	// and under proxy-only egress a direct dial from a worker uid is dropped
	// anyway. Set here rather than inherited: the proxy's own environment must
	// never route through itself.
	if m.cfg.forwardListen != "" {
		proxyURL := "http://" + m.cfg.forwardListen
		noProxy := "localhost,127.0.0.1,::1,[::1]"
		for _, k := range []string{"HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"} {
			env[k] = proxyURL
		}
		env["NO_PROXY"], env["no_proxy"] = noProxy, noProxy
	}
	delete(env, "PRIVASYS_MANAGER_URL")     // the manager is the proxy's to call, never a worker's
	delete(env, "HARNESS_WORKER_LAUNCHER")  // nor does a worker need to know how it was started
	delete(env, "PRIVASYS_CONTAINER_TOKEN") // the runtime's credential is the proxy's, never a worker's
	delete(env, smokeTokenEnv)              // nor is the boot smoke's
	delete(env, "HARNESS_WORKERS")
	for k, v := range env {
		cmd.Env = append(cmd.Env, k+"="+v)
	}
	// One writer for both, so exec never runs two copies at once.
	out := &tokenRedactor{out: os.Stderr}
	cmd.Stdout, cmd.Stderr = out, out
	// A grandchild that keeps the pipe open must not hold Wait back.
	cmd.WaitDelay = 5 * time.Second
	setProcessGroup(cmd)
	return cmd, nil
}

// forget drops a worker from the maps and frees
// its port.
func (m *WorkerManager) forget(w *Worker) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.bySub[w.Subject] == w {
		delete(m.bySub, w.Subject)
	}
	delete(m.byToken, w.Token)
	if w.UID != 0 && m.byUID[w.UID] == w {
		delete(m.byUID, w.UID)
	}
	if w.Port != 0 {
		m.freePorts = append(m.freePorts, w.Port)
		w.Port = 0
	}
	if s := w.Syncer(); s != nil {
		s.SaveState()
	}
}

// failed is forget for a start that did not get to "ready": the subject is
// held back for a while so a broken layout does not restart dsh every
// request, and the log says so once per attempt rather than once per second.
func (m *WorkerManager) failed(w *Worker) {
	m.forget(w)
	m.mu.Lock()
	m.cooldown[w.Key] = time.Now().Add(workerRestartCooldown)
	m.mu.Unlock()
}

// Stop ends a worker: SIGTERM to its process group, then a last mirror of
// what it left, and the scratch on the volume is wiped once the holder's
// Drive verifiably holds all of it. This enclave keeps a holder's files only
// while their worker runs.
func (m *WorkerManager) Stop(w *Worker) {
	// Hold the subject back while this runs: a request landing mid-flush
	// would start a new worker in the very directories being wiped.
	m.mu.Lock()
	m.cooldown[w.Key] = time.Now().Add(10 * time.Minute)
	m.mu.Unlock()
	defer func() {
		m.mu.Lock()
		delete(m.cooldown, w.Key)
		m.mu.Unlock()
	}()
	if w.proc != nil {
		// The launcher signals the group, then ends every process of the
		// worker's uid; the worker's exit is reported once none is left.
		w.proc.Stop()
		select {
		case <-w.exited:
		case <-time.After(45 * time.Second):
			log.Printf("[workers] %s: the launcher did not report the worker gone within 45s", w.Key)
		}
	} else if w.cmd != nil && w.cmd.Process != nil {
		_ = signalGroup(w.cmd.Process.Pid, syscall.SIGTERM)
		select {
		case <-w.exited:
		case <-time.After(20 * time.Second):
			_ = signalGroup(w.cmd.Process.Pid, syscall.SIGKILL)
		}
	}
	if s := w.Syncer(); s != nil {
		s.StopTicks()
		switch {
		case w.holder:
			// The holder's folder is theirs and persists locked; nothing to
			// wipe, the mirror still carries what belongs in their Drive.
			_ = s.Flush()
		case s.Flush():
			w.wipeScratch()
		default:
			log.Printf("[workers] %s: the last mirror was not complete; the scratch is kept until it is", w.Key)
		}
		s.SaveState()
	}
	m.closeHolderFolder(w)
	m.forget(w)
	if m.OnChange != nil && w.Subject != systemSubject {
		m.OnChange(w.Subject)
	}
}

// wipeScratch removes the holder's working files and dsh home from the
// volume. Only ever called after Flush said their Drive holds everything.
func (w *Worker) wipeScratch() {
	for _, d := range []string{w.Workspace, w.Home} {
		if err := removeAllWorker(d); err != nil {
			log.Printf("[workers] %s: wiping %s: %v", w.Key, filepath.Base(d), err)
		}
	}
	log.Printf("[workers] %s: scratch wiped; the holder's Drive holds their files", w.Key)
}

// Reap stops workers idle for longer than the configured window. The system
// worker is never reaped: it serves the public shell.
func (m *WorkerManager) Reap(ctx context.Context) {
	t := time.NewTicker(time.Minute)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		var idle []*Worker
		m.mu.Lock()
		for _, w := range m.bySub {
			if w.Subject == systemSubject {
				continue
			}
			w.mu.Lock()
			if w.ready && time.Since(w.lastSeen) > m.idle {
				idle = append(idle, w)
			}
			w.mu.Unlock()
		}
		m.mu.Unlock()
		for _, w := range idle {
			// A holder's reminder due soon keeps the worker; a later one is armed
			// to start it again before it falls due (reminders.go).
			if m.reapReminder(w) {
				continue
			}
			log.Printf("[workers] %s: idle for %s, stopping", w.Key, m.idle)
			m.Stop(w)
		}
	}
}

// Snapshot lists the workers for the attestation panel and for operators.
func (m *WorkerManager) Snapshot() []map[string]any {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]map[string]any, 0, len(m.bySub))
	for _, w := range m.bySub {
		w.mu.Lock()
		out = append(out, map[string]any{
			"key": w.Key, "system": w.Subject == systemSubject, "uid": w.UID, "port": w.Port,
			"ready": w.ready, "started": w.started, "last_seen": w.lastSeen,
		})
		w.mu.Unlock()
	}
	return out
}

// uidOfLoopbackPeer finds the uid owning the client end of a loopback TCP
// connection, from /proc/net/tcp{,6}: the kernel's own record of who holds
// the socket, which no process can forge for another. addr is the peer's
// address as the server saw it.
func uidOfLoopbackPeer(addr string) (int, error) {
	host, portStr, err := net.SplitHostPort(addr)
	if err != nil {
		return 0, err
	}
	port, err := strconv.Atoi(portStr)
	if err != nil {
		return 0, err
	}
	ip := net.ParseIP(host)
	if ip == nil {
		return 0, errors.New("not an ip")
	}
	for _, table := range []string{"/proc/net/tcp", "/proc/net/tcp6"} {
		raw, err := os.ReadFile(table)
		if err != nil {
			continue
		}
		for _, line := range strings.Split(string(raw), "\n")[1:] {
			f := strings.Fields(line)
			if len(f) < 8 {
				continue
			}
			// local_address is "HEXIP:HEXPORT"; we want the socket whose LOCAL
			// end is the peer's port (the client side of our connection).
			lp, ok := hexPort(f[1])
			if !ok || lp != port {
				continue
			}
			uid, err := strconv.Atoi(f[7])
			if err != nil {
				continue
			}
			return uid, nil
		}
	}
	return 0, errors.New("socket not found")
}

func hexPort(local string) (int, bool) {
	_, p, ok := strings.Cut(local, ":")
	if !ok {
		return 0, false
	}
	v, err := strconv.ParseInt(p, 16, 32)
	if err != nil {
		return 0, false
	}
	return int(v), true
}

// dshAnswers reports whether the worker's dsh serves a real call: one unary
// RPC through its gateway, on a service the browser calls first. dsh serves
// its index before its services are registered, and a page that arrived in
// that gap was told 'active Service "sessionController" is unavailable'
// (2026-09-19). The index alone therefore proves nothing.
func (m *WorkerManager) dshAnswers(w *Worker) (bool, string) {
	body := `{"type":"client-request","rpcId":"privasys-ready","method":"directoryPicker/list","payload":{"args":{}}}`
	probe, err := http.NewRequest(http.MethodPost, w.Upstream()+"/api/directoryPicker/list", strings.NewReader(body))
	if err != nil {
		return false, ""
	}
	probe.Header.Set("Content-Type", "application/json")
	probe.Header.Set("X-Privasys-Ingress-Token", w.Ingress)
	client := &http.Client{Timeout: 5 * time.Second}
	resp, err := client.Do(probe)
	if err != nil {
		return false, ""
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return false, fmt.Sprintf("HTTP %d", resp.StatusCode)
	}
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	var answer struct {
		Result struct {
			OK bool `json:"ok"`
		} `json:"result"`
	}
	if json.Unmarshal(raw, &answer) != nil {
		return false, "not a JSON envelope: " + truncate(raw, 200)
	}
	if !answer.Result.OK {
		return false, truncate(raw, 300)
	}
	return true, ""
}

// dshServesIndex is the readiness this proxy used before dshAnswers.
func (m *WorkerManager) dshServesIndex(w *Worker) bool {
	probe, err := http.NewRequest(http.MethodGet, w.Upstream()+"/", nil)
	if err != nil {
		return false
	}
	probe.Header.Set("X-Privasys-Ingress-Token", w.Ingress)
	client := &http.Client{Timeout: 5 * time.Second}
	resp, err := client.Do(probe)
	if err != nil {
		return false
	}
	resp.Body.Close()
	return resp.StatusCode < 500
}
