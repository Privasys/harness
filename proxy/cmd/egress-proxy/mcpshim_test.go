// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

package main

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

type rtFunc func(*http.Request) (*http.Response, error)

func (f rtFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

// A worker that asks for a tool's catalogue before the declared set has loaded
// gets the tools once it has, in the same call.
func TestTheCatalogueWaitsForTheDeclaredSet(t *testing.T) {
	var loaded atomic.Bool
	old := waitDeclared
	defer func() { waitDeclared = old }()
	waiting := make(chan struct{})
	release := make(chan struct{})
	waitDeclared = func(context.Context) { close(waiting); <-release }
	client := &http.Client{Transport: rtFunc(func(r *http.Request) (*http.Response, error) {
		if !loaded.Load() {
			return nil, errors.New("starting")
		}
		return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"application/json"}},
			Body: io.NopCloser(strings.NewReader(`{"tools":[{"name":"lookup","description":"d"}]}`))}, nil
	})}
	rec := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		defer close(done)
		mcpShim(rec, httptest.NewRequest("POST", "/tool/x/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`)), client, "x", "tool.example")
	}()
	select {
	case <-waiting:
	case <-time.After(5 * time.Second):
		t.Fatal("the catalogue did not wait")
	}
	loaded.Store(true)
	close(release)
	<-done
	if !strings.Contains(rec.Body.String(), `"lookup"`) {
		t.Fatalf("no tools: %s", rec.Body.String())
	}
}
