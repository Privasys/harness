// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// A reply that keeps streaming outlives modelLegIdle, and the client's own
// total deadline, however long it runs; one that stops is cut after
// modelLegIdle.
func TestModelLegIdleNotTotal(t *testing.T) {
	saved := modelLegIdle
	modelLegIdle = 150 * time.Millisecond
	defer func() { modelLegIdle = saved }()

	stall := false
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain")
		f := w.(http.Flusher)
		for i := 0; i < 8; i++ {
			w.Write([]byte("x"))
			f.Flush()
			if stall && i == 2 {
				select {
				case <-r.Context().Done():
					return
				case <-time.After(2 * time.Second):
				}
			}
			time.Sleep(60 * time.Millisecond) // 8 x 60 ms is past the idle limit and the client timeout
		}
	}))
	defer upstream.Close()
	client := upstream.Client()
	client.Timeout = 200 * time.Millisecond
	host := strings.TrimPrefix(upstream.URL, "https://")

	run := func() string {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, "/model/v1/messages", strings.NewReader("{}"))
		forwardModel(rec, req, client, host, "/v1/messages", "")
		return rec.Body.String()
	}
	if got := run(); got != "xxxxxxxx" {
		t.Fatalf("a steady stream was cut: got %q", got)
	}
	stall = true
	if got := run(); got != "xxx" {
		t.Fatalf("a stalled stream was not cut after the idle limit: got %q", got)
	}
}
