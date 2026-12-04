// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

package main

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestTokenRedactor(t *testing.T) {
	var out bytes.Buffer
	r := &tokenRedactor{out: &out}
	// The token arrives split over two writes, as a pipe may deliver it.
	for _, p := range []string{"ready\ndsh web: http://127.0.0.1:3081/?tok", "en=98t8bCfv9-_x&a=1\nplain token=kept\n", "tail"} {
		if n, err := r.Write([]byte(p)); err != nil || n != len(p) {
			t.Fatalf("write: %d %v", n, err)
		}
	}
	want := "ready\ndsh web: http://127.0.0.1:3081/?token=…&a=1\nplain token=kept\n"
	if out.String() != want {
		t.Fatalf("got %q", out.String())
	}
	_, _ = r.Write([]byte(" ?token=abc"))
	r.Flush()
	r.Flush()
	if got := strings.TrimPrefix(out.String(), want); got != "tail ?token=…\n" {
		t.Fatalf("the last line of a process that ended: %q", got)
	}
	out.Reset()
	r = &tokenRedactor{out: &out}
	if _, err := r.Write([]byte(strings.Repeat("x", maxRedactLine+10))); err != nil || out.Len() != maxRedactLine+10 {
		t.Fatalf("a long line must not be held: %d %v", out.Len(), err)
	}
}

func TestModelLegRefusedWhileLocked(t *testing.T) {
	state := "locked"
	old := holderStateOf
	holderStateOf = func(string) string { return state }
	defer func() { holderStateOf = old }()

	rec := httptest.NewRecorder()
	if !refuseWhileLocked(rec, "user") || rec.Code != http.StatusLocked || !strings.Contains(rec.Body.String(), "files_locked") {
		t.Fatalf("locked: %d %s", rec.Code, rec.Body)
	}
	if refuseWhileLocked(httptest.NewRecorder(), "") {
		t.Fatal("the harness's own call has no folder")
	}
	for _, state = range []string{"open", "", "needs_holder", "declined", "unavailable"} {
		rec = httptest.NewRecorder()
		if refuseWhileLocked(rec, "user") || rec.Body.Len() != 0 {
			t.Fatalf("%q must not stop the turn", state)
		}
	}
}
