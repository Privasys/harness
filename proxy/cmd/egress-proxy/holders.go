// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

package main

import (
	"errors"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/Privasys/attested-harness/proxy/internal/capability"
)

// The holder's folder: one directory of this app's volume, encrypted with
// the holder's own key, that the runtime opens for their worker under their
// consent and locks when the worker stops. When it is open it is the
// worker's root (workspace and dsh home); this process never sees the key
// and never names the path, the runtime does. Without it (no declaration, a
// runtime without holder folders, an approval not given yet) the worker
// runs on the scratch, which is wiped at stop and at boot.
const holderResourceKind = "app_storage"

// holderBroker returns the broker of the declared app_storage resource, or
// nil when the deployment declares none.
func holderBroker(decls []resourceDecl, legs []resourceLeg) *capability.Broker {
	for _, d := range decls {
		if d.Kind != holderResourceKind {
			continue
		}
		for _, l := range legs {
			if l.name == d.Name && l.broker.Enabled() {
				return l.broker
			}
		}
	}
	return nil
}

// openHolderFolder asks the runtime for the worker's holder folder and, when
// it is open, moves the worker's roots into it. Any other answer leaves the
// scratch in place and is logged once per start.
func (m *WorkerManager) openHolderFolder(w *Worker) {
	if m.holders == nil || w.Subject == systemSubject {
		return
	}
	hl := m.holderLock(w.Subject)
	hl.Lock()
	defer hl.Unlock()
	hf, err := m.holders.OpenHolderFolder(w.Subject, w.UID)
	if err != nil {
		log.Printf("[workers] %s: holder folder: %v (running on the scratch)", w.Key, err)
		// The one failure a person can mend: the runtime holds the grant but
		// its wrapped key no longer unwraps (the app's data key changed under
		// it); the wallet re-sends the key on the holder's say-so. The page
		// shows this as "locked" with that one action, and anything else as
		// unavailable, which is the operator's.
		if strings.Contains(err.Error(), "could not be unwrapped") {
			w.setHolderState("locked")
		} else {
			w.setHolderState("unavailable")
			// The folder is opened only when a worker starts, so a failed
			// call (a manager timing out while it replays after a runtime
			// roll, 2026-12-16) would otherwise leave an active holder on
			// the scratch until their worker is next reaped.
			m.retryHolderFolder(w)
		}
		return
	}
	switch hf.Status {
	case "open":
		w.setHolderState("open")
		// Everything the agent works with lives here (plan §5.9): the
		// working trees and the agents among them, the dsh home, the
		// holder's skills, and the sessions (an agent's runs stay; the
		// conversations are also mirrored to the holder's Drive).
		w.Dir = hf.Path
		w.Workspace = filepath.Join(hf.Path, "workspace")
		w.Home = filepath.Join(hf.Path, "dsh-home")
		w.Skills = filepath.Join(hf.Path, "skills")
		w.Sessions = filepath.Join(hf.Path, "sessions")
		w.holder = true
		log.Printf("[workers] %s: holder folder open at %s", w.Key, hf.Path)
	case "needs_holder":
		w.setHolderState("needs_holder")
		log.Printf("[workers] %s: holder folder needs the holder's approval (ask %.8s… on %s); running on the scratch", w.Key, hf.Nonce, hf.AppHost)
	default:
		w.setHolderState(hf.Status)
		log.Printf("[workers] %s: holder folder %s; running on the scratch", w.Key, hf.Status)
	}
}

// holderStateOf reports a signed-in user's working-files folder as their
// worker last found it: "open", "locked" (the wrapped key no longer
// unwraps; the wallet mends it), "needs_holder" (never approved), another
// runtime status, "unavailable", or "" when no worker runs. Set in main.go
// with the worker manager; "" in the single-worker layout.
var holderStateOf = func(string) string { return "" }

// refuseWhileLocked answers a model call of a person whose working files are
// locked, and reports whether it did. The folder opens as soon as their
// wallet sends the key again: the worker restarts on it (events.go).
func refuseWhileLocked(w http.ResponseWriter, sub string) bool {
	if sub == "" || holderStateOf(sub) != "locked" {
		return false
	}
	log.Printf("[egress-proxy] model leg: not sent, the working files of %.8s… are locked", sub)
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusLocked)
	_, _ = w.Write(filesLockedBody())
	return true
}

// holderRetryDelays spaces the background attempts to open a holder folder
// after a failed call: quickly at first, since the usual cause is a manager
// busy for a minute or two, then backing off, and giving up after about 20
// minutes (the worker's next start tries again).
var holderRetryDelays = []time.Duration{30 * time.Second, time.Minute, 2 * time.Minute, 5 * time.Minute, 10 * time.Minute}

// retryHolderFolder tries the open again in the background while w is still
// the subject's worker and still on the scratch. Each attempt is a probe that
// closes any folder it opened before it lets go of the subject's lock, so no
// probe's open outlives it, whoever owns the subject next. The first definite
// answer restarts the worker so its normal start handles it: an open folder
// becomes its roots, and an ask or a refusal is surfaced as at any start. A
// runtime saying it has no holder folders ends the retries.
func (m *WorkerManager) retryHolderFolder(w *Worker) {
	if m.holders == nil {
		return
	}
	go func() {
		still := func() bool { return m.Get(w.Subject) == w && w.HolderState() == "unavailable" }
		runHolderRetry(func() (*capability.HolderFolder, error) { return m.probeHolderFolder(w, still) },
			still, holderRetryDelays, time.Sleep,
			func(err error) {
				log.Printf("[workers] %s: holder folder retry: %v (still on the scratch)", w.Key, err)
			},
			func(hf *capability.HolderFolder) {
				log.Printf("[workers] %s: holder folder answered %q on retry: the worker restarts on it", w.Key, hf.Status)
				m.Stop(w)
				m.Ensure(w.Subject)
			})
	}()
}

// errProbeStale is a probe that, once it held the subject's lock, found w no
// longer the subject's scratch worker, and so asked nothing.
var errProbeStale = errors.New("holder folder probe: the worker changed")

// probeHolderFolder asks the runtime to open w's folder and, if it opens,
// closes it again, all under the subject's lock: a start's open or a stop's
// close for the subject can never fall between the two (the runtime closes
// per subject, not per open).
func (m *WorkerManager) probeHolderFolder(w *Worker, still func() bool) (*capability.HolderFolder, error) {
	return probeHolder(m.holderLock(w.Subject), still,
		func() (*capability.HolderFolder, error) { return m.holders.OpenHolderFolder(w.Subject, w.UID) },
		func() error { _, err := m.holders.CloseHolderFolder(w.Subject); return err },
		func(format string, args ...any) {
			log.Printf("[workers] %s: "+format, append([]any{w.Key}, args...)...)
		})
}

func probeHolder(lock sync.Locker, still func() bool, open func() (*capability.HolderFolder, error),
	closeFn func() error, logf func(string, ...any)) (*capability.HolderFolder, error) {
	lock.Lock()
	defer lock.Unlock()
	if !still() {
		return nil, errProbeStale
	}
	hf, err := open()
	if err != nil || hf.Status != "open" {
		return hf, err
	}
	// Always closed, whatever happens next: a probe's open is nobody's.
	for i := 1; i <= 3; i++ {
		cerr := closeFn()
		if cerr == nil {
			return hf, nil
		}
		logf("holder folder retry: closing the probe's open (attempt %d): %v", i, cerr)
		if i < 3 {
			time.Sleep(time.Second)
		}
	}
	logf("holder folder retry: the probe's open could not be closed; it stays open until the next close for this holder")
	return hf, nil
}

// runHolderRetry probes after each delay while still holds, and hands the
// first definite answer (not an error, not "unavailable") to restart, and
// only if still holds after the probe.
func runHolderRetry(probe func() (*capability.HolderFolder, error), still func() bool,
	delays []time.Duration, sleep func(time.Duration), logErr func(error), restart func(*capability.HolderFolder)) {
	for _, d := range delays {
		sleep(d)
		if !still() {
			return
		}
		hf, err := probe()
		if errors.Is(err, errProbeStale) {
			return
		}
		if err != nil {
			logErr(err)
			if !strings.Contains(err.Error(), "could not be unwrapped") {
				continue
			}
			// Definite: the restarted worker shows it as "locked".
			hf = &capability.HolderFolder{Status: "locked"}
		}
		if hf.Status == "unavailable" {
			return
		}
		if still() {
			restart(hf)
		}
		return
	}
}

// holderLock is the subject's lock over its holder folder's opens and closes.
func (m *WorkerManager) holderLock(sub string) *sync.Mutex {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.holderLocks == nil {
		m.holderLocks = map[string]*sync.Mutex{}
	}
	l := m.holderLocks[sub]
	if l == nil {
		l = &sync.Mutex{}
		m.holderLocks[sub] = l
	}
	return l
}

func (w *Worker) setHolderState(state string) {
	w.mu.Lock()
	w.holderState = state
	w.mu.Unlock()
}

// HolderState is the last outcome of opening the holder folder (holderStateOf).
func (w *Worker) HolderState() string {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.holderState
}

// closeHolderFolder locks the folder after the worker's process is gone.
func (m *WorkerManager) closeHolderFolder(w *Worker) {
	if m.holders == nil || !w.holder {
		return
	}
	hl := m.holderLock(w.Subject)
	hl.Lock()
	defer hl.Unlock()
	busy, err := m.holders.CloseHolderFolder(w.Subject)
	switch {
	case err != nil:
		log.Printf("[workers] %s: holder folder close: %v", w.Key, err)
	case busy:
		log.Printf("[workers] %s: holder folder still in use; the runtime keeps it open until the files are released", w.Key)
	default:
		log.Printf("[workers] %s: holder folder locked", w.Key)
	}
}

// seedSkills copies the deployment's reference skills into the holder's
// skills directory once: only when that directory is absent or empty (the
// worker's layout creates it empty before this runs). After
// that the directory is theirs; a reference skill they removed stays
// removed, one they changed stays changed. The reference set itself is still
// on dsh's skill path (PRIVASYS_SKILL_DIRS), so a holder who deletes
// everything keeps the deployment's behaviour. Returns how many files were
// copied.
func seedSkills(dir, seeds string) (int, error) {
	if dir == "" {
		return 0, nil
	}
	if entries, err := os.ReadDir(dir); err == nil && len(entries) > 0 {
		return 0, nil
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return 0, err
	}
	n := 0
	err := filepath.WalkDir(seeds, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		rel, rerr := filepath.Rel(seeds, p)
		if rerr != nil || rel == "." {
			return nil
		}
		target := filepath.Join(dir, rel)
		if d.IsDir() {
			return os.MkdirAll(target, 0o700)
		}
		data, rerr := os.ReadFile(p)
		if rerr != nil {
			return nil
		}
		if werr := os.WriteFile(target, data, 0o600); werr != nil {
			return werr
		}
		n++
		return nil
	})
	return n, err
}
