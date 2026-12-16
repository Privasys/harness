// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

package main

import (
	"errors"
	"testing"
	"time"

	"github.com/Privasys/attested-harness/proxy/internal/capability"
)

func TestRetryHolderOpen(t *testing.T) {
	delays := []time.Duration{1, 2, 3, 4}
	noSleep := func(time.Duration) {}
	always := func() bool { return true }
	timeout := errors.New(`Post "http://10.88.0.1:9443/api/v1/resources/holders/open": context deadline exceeded`)

	answers := func(seq ...any) (func() (*capability.HolderFolder, error), *int) {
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

	// Two timeouts, then the folder opens: the third attempt's answer.
	open, n := answers(timeout, timeout, "open")
	if hf := retryHolderOpen(open, always, delays, noSleep, func(error) {}); hf == nil || hf.Status != "open" || *n != 3 {
		t.Fatalf("timeouts then open: got %+v after %d calls", hf, *n)
	}

	// Timeouts every time: gives up after the last delay.
	open, n = answers(timeout, timeout, timeout, timeout)
	if hf := retryHolderOpen(open, always, delays, noSleep, func(error) {}); hf != nil || *n != 4 {
		t.Fatalf("all timeouts: got %+v after %d calls", hf, *n)
	}

	// A runtime without holder folders ends the retries at once.
	open, n = answers("unavailable")
	if hf := retryHolderOpen(open, always, delays, noSleep, func(error) {}); hf != nil || *n != 1 {
		t.Fatalf("unavailable: got %+v after %d calls", hf, *n)
	}

	// An ask is a definite answer, passed back for the restart to surface.
	open, n = answers(timeout, "needs_holder")
	if hf := retryHolderOpen(open, always, delays, noSleep, func(error) {}); hf == nil || hf.Status != "needs_holder" {
		t.Fatalf("needs_holder: got %+v after %d calls", hf, *n)
	}

	// A key that no longer unwraps is definite too: "locked".
	open, n = answers(errors.New("capability: open holder folder: HTTP 500: wrapped key could not be unwrapped"))
	if hf := retryHolderOpen(open, always, delays, noSleep, func(error) {}); hf == nil || hf.Status != "locked" || *n != 1 {
		t.Fatalf("unwrap: got %+v after %d calls", hf, *n)
	}

	// The worker was replaced or the state changed: no call at all.
	open, n = answers("open")
	if hf := retryHolderOpen(open, func() bool { return false }, delays, noSleep, func(error) {}); hf != nil || *n != 0 {
		t.Fatalf("not still: got %+v after %d calls", hf, *n)
	}
}
