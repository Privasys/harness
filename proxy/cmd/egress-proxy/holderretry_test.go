// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

package main

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Privasys/attested-harness/proxy/internal/capability"
)

var errTimeout = errors.New(`Post "http://10.88.0.1:9443/api/v1/resources/holders/open": context deadline exceeded`)

// answers returns a probe that gives the answers in order, and its call count.
func answers(seq ...any) (func() (*capability.HolderFolder, error), *int) {
	n := 0
	return func() (*capability.HolderFolder, error) {
		a := seq[n]
		n++
		if err, ok := a.(error); ok {
			return nil, err
		}
		return &capability.HolderFolder{Status: a.(string)}, nil
	}, &n
}

func TestRunHolderRetry(t *testing.T) {
	delays := []time.Duration{1, 2, 3, 4}
	noSleep := func(time.Duration) {}
	always := func() bool { return true }
	run := func(probe func() (*capability.HolderFolder, error), still func() bool) *capability.HolderFolder {
		var got *capability.HolderFolder
		runHolderRetry(probe, still, delays, noSleep, func(error) {}, func(hf *capability.HolderFolder) { got = hf })
		return got
	}

	probe, n := answers(errTimeout, errTimeout, "open")
	if hf := run(probe, always); hf == nil || hf.Status != "open" || *n != 3 {
		t.Fatalf("timeouts then open: restart %+v after %d probes", hf, *n)
	}
	probe, n = answers(errTimeout, errTimeout, errTimeout, errTimeout)
	if hf := run(probe, always); hf != nil || *n != 4 {
		t.Fatalf("all timeouts: restart %+v after %d probes", hf, *n)
	}
	probe, n = answers("unavailable")
	if hf := run(probe, always); hf != nil || *n != 1 {
		t.Fatalf("unavailable: restart %+v after %d probes", hf, *n)
	}
	probe, _ = answers(errTimeout, "needs_holder")
	if hf := run(probe, always); hf == nil || hf.Status != "needs_holder" {
		t.Fatalf("needs_holder: restart %+v", hf)
	}
	probe, n = answers(errors.New("capability: open holder folder: HTTP 500: wrapped key could not be unwrapped"))
	if hf := run(probe, always); hf == nil || hf.Status != "locked" || *n != 1 {
		t.Fatalf("unwrap: restart %+v after %d probes", hf, *n)
	}
	probe, n = answers("open")
	if hf := run(probe, func() bool { return false }); hf != nil || *n != 0 {
		t.Fatalf("not still: restart %+v after %d probes", hf, *n)
	}
	probe, n = answers(errProbeStale)
	if hf := run(probe, always); hf != nil || *n != 1 {
		t.Fatalf("stale probe: restart %+v after %d probes", hf, *n)
	}
}

// (a) The worker changes while the probe's open is in flight: the open is
// closed all the same, and there is no restart.
func TestProbeClosesWhenWorkerChanges(t *testing.T) {
	stillOK := true
	still := func() bool { return stillOK }
	closes := 0
	open := func() (*capability.HolderFolder, error) {
		stillOK = false // reaped or replaced between the open and anything after it
		return &capability.HolderFolder{Status: "open", Path: "/x"}, nil
	}
	probe := func() (*capability.HolderFolder, error) {
		return probeHolder(&sync.Mutex{}, still, open, func() error { closes++; return nil }, t.Logf)
	}
	restarted := false
	runHolderRetry(probe, still, []time.Duration{1}, func(time.Duration) {}, func(error) {},
		func(*capability.HolderFolder) { restarted = true })
	if closes != 1 || restarted {
		t.Fatalf("closes=%d restarted=%v, want 1 close and no restart", closes, restarted)
	}

	// A probe that finds the worker changed once it holds the lock asks nothing.
	opened := false
	hf, err := probeHolder(&sync.Mutex{}, func() bool { return false },
		func() (*capability.HolderFolder, error) { opened = true; return nil, nil },
		func() error { return nil }, t.Logf)
	if hf != nil || !errors.Is(err, errProbeStale) || opened {
		t.Fatalf("stale: hf=%v err=%v opened=%v", hf, err, opened)
	}
}

// (b) A start's open for the same subject cannot run between the probe's
// open and its close: the runtime (a fake broker) sees open, close, open.
func TestProbeAndStartDoNotInterleave(t *testing.T) {
	var mu sync.Mutex
	var calls []string
	firstOpen := make(chan struct{})
	release := make(chan struct{})
	var once sync.Once
	unblock := func() { once.Do(func() { close(release) }) }
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		op := r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:]
		mu.Lock()
		calls = append(calls, op)
		n := len(calls)
		mu.Unlock()
		if n == 1 {
			close(firstOpen)
			<-release
		}
		w.Header().Set("Content-Type", "application/json")
		if op == "open" {
			_, _ = w.Write([]byte(`{"path":"/holders/x"}`))
			return
		}
		_, _ = w.Write([]byte(`{}`))
	}))
	defer srv.Close()
	defer unblock() // runs before Close, so a failing test does not hang on the held handler
	t.Setenv("PRIVASYS_MANAGER_URL", srv.URL)
	t.Setenv("PRIVASYS_CONTAINER_TOKEN", "test")
	m := &WorkerManager{holders: capability.NewBroker("holders"), bySub: map[string]*Worker{}}
	scratch := &Worker{Subject: "alice", Key: "k1", UID: 10001}
	next := &Worker{Subject: "alice", Key: "k1", UID: 10001}

	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		if _, err := m.probeHolderFolder(scratch, func() bool { return true }); err != nil {
			t.Errorf("probe: %v", err)
		}
	}()
	<-firstOpen
	go func() { defer wg.Done(); m.openHolderFolder(next) }()
	time.Sleep(200 * time.Millisecond)
	mu.Lock()
	during := len(calls)
	mu.Unlock()
	if during != 1 {
		t.Fatalf("the start reached the runtime while the probe held its open: %d calls", during)
	}
	unblock()
	wg.Wait()
	if got := strings.Join(calls, ","); got != "open,close,open" {
		t.Fatalf("runtime saw %s, want open,close,open", got)
	}
	if next.HolderState() != "open" {
		t.Fatalf("the start's folder is %q, want open", next.HolderState())
	}
}
