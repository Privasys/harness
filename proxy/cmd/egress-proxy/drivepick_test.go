// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/Privasys/attested-harness/proxy/internal/capability"
)

type testSigner struct{ key ed25519.PrivateKey }

func (s testSigner) Sign(p []byte) ([]byte, error) { return ed25519.Sign(s.key, p), nil }
func (s testSigner) PublicKeyB64() string {
	return base64.StdEncoding.EncodeToString(s.key.Public().(ed25519.PublicKey))
}

const testHolderToken = "holder-token-for-alice"

// fakeDrive answers /v1/pick/{id}/content like Drive and checks both tokens.
// A grant id ending in a status code (secret401, …) answers that code.
type fakeDrive struct {
	t       *testing.T
	signer  testSigner
	files   map[string][]byte // grant id -> content served on GET
	stored  map[string][]byte // grant id -> body received on PUT
	expires map[string]int64
}

func (d *fakeDrive) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	t := d.t
	id := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/v1/pick/"), "/content")
	if r.Header.Get("X-Drive-Holder-Grant") != "AppGrant "+testHolderToken {
		t.Errorf("holder grant header = %q", r.Header.Get("X-Drive-Holder-Grant"))
	}
	tok := strings.TrimPrefix(r.Header.Get("Authorization"), "AppGrant ")
	body, sig, ok := strings.Cut(tok, ".")
	if !ok {
		t.Fatalf("token has no signature")
	}
	raw, _ := base64.RawURLEncoding.DecodeString(body)
	s, _ := base64.RawURLEncoding.DecodeString(sig)
	if !ed25519.Verify(d.signer.key.Public().(ed25519.PublicKey), raw, s) {
		t.Errorf("token signature does not verify")
	}
	var env struct {
		Aud, Sub, Node, JTI, PK string
		Scope                   []string
		Exp                     int64
	}
	_ = json.Unmarshal(raw, &env)
	if env.Aud != "privasys-drive" || env.JTI != id || env.Sub != "tenant-1" || env.Node != "node-"+id || env.PK != d.signer.PublicKeyB64() {
		t.Errorf("envelope = %+v for grant %s", env, id)
	}
	if env.Exp > d.expires[id] {
		t.Errorf("token outlives the pick: exp %d > %d", env.Exp, d.expires[id])
	}
	for _, c := range []int{401, 403, 410, 413} {
		if strings.HasSuffix(id, strconv.Itoa(c)) {
			w.WriteHeader(c)
			_, _ = w.Write([]byte(`{"error":"grant ` + id + ` refused"}`))
			return
		}
	}
	switch r.Method {
	case http.MethodGet:
		if len(env.Scope) != 1 || env.Scope[0] != "read" {
			t.Errorf("open scope = %v", env.Scope)
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		_, _ = w.Write(d.files[id])
	case http.MethodPut:
		if len(env.Scope) != 1 || env.Scope[0] != "create" {
			t.Errorf("save scope = %v", env.Scope)
		}
		b, _ := io.ReadAll(r.Body)
		d.stored[id] = b
		w.WriteHeader(http.StatusCreated)
		_ = json.NewEncoder(w).Encode(map[string]any{"name": "out (2).xlsx", "size": len(b)})
	}
}

type pickFixture struct {
	drive  *fakeDrive
	h      http.Handler
	own    bool
	worker *Worker
}

func newPickFixture(t *testing.T) *pickFixture {
	t.Helper()
	_, key, _ := ed25519.GenerateKey(rand.Reader)
	d := &fakeDrive{t: t, signer: testSigner{key}, files: map[string][]byte{}, stored: map[string][]byte{}, expires: map[string]int64{}}
	srv := httptest.NewTLSServer(d)
	t.Cleanup(srv.Close)
	ws := t.TempDir()
	wk := &Worker{Workspace: ws, Home: t.TempDir(), Sessions: t.TempDir(), ready: true}
	p := &drivePicker{
		client:      srv.Client(),
		driveHost:   strings.TrimPrefix(srv.URL, "https://"),
		appID:       "be129fce-28d7-40bf-85d0-44a94a78ed43",
		signer:      d.signer,
		enabled:     true,
		holderToken: func(sub string) (string, error) { return testHolderToken, nil },
		worker: func(sub string) *Worker {
			if sub == "alice" {
				return wk
			}
			return nil
		},
		now: time.Now,
	}
	mux := http.NewServeMux()
	registerDrivePickAPI(mux, p)
	f := &pickFixture{drive: d, worker: wk}
	f.h = ingressGuard(mux, func(string) bool { return f.own })
	return f
}

func (f *pickFixture) post(t *testing.T, path, sub string, body any) (int, map[string]any) {
	t.Helper()
	raw, _ := json.Marshal(body)
	req := httptest.NewRequest(http.MethodPost, path, bytes.NewReader(raw))
	if sub != "" {
		req.Header.Set("X-Privasys-Sub", sub)
	}
	rec := httptest.NewRecorder()
	f.h.ServeHTTP(rec, req)
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	if strings.Contains(rec.Body.String(), "secret") {
		t.Errorf("a grant id leaked into the response: %s", rec.Body.String())
	}
	return rec.Code, out
}

func (f *pickFixture) item(id, name string, content []byte) capability.PickItem {
	exp := time.Now().Add(2 * time.Minute).Unix()
	f.drive.files[id] = content
	f.drive.expires[id] = exp
	return capability.PickItem{GrantID: id, TenantID: "tenant-1", NodeID: "node-" + id, Name: name, ExpiresUnix: exp}
}

func TestPickOpenStreamsIntoWorkspace(t *testing.T) {
	f := newPickFixture(t)
	big := bytes.Repeat([]byte("x"), 3<<20)
	code, out := f.post(t, "/privasys/drive/pick/open", "alice", map[string]any{"items": []capability.PickItem{
		f.item("secretA", "report.xlsx", []byte("one")),
		f.item("secretB", "report.xlsx", []byte("two")),
		f.item("secretC", "big.bin", big),
	}})
	if code != http.StatusOK {
		t.Fatalf("open: %d %v", code, out)
	}
	dir := filepath.Join(f.worker.Workspace, pickInbox)
	for name, want := range map[string][]byte{"report.xlsx": []byte("one"), "report (2).xlsx": []byte("two"), "big.bin": big} {
		got, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil || !bytes.Equal(got, want) {
			t.Errorf("%s: %d bytes, err %v", name, len(got), err)
		}
	}
}

func TestPickOpenRefusesUnsafeNames(t *testing.T) {
	f := newPickFixture(t)
	code, out := f.post(t, "/privasys/drive/pick/open", "alice", map[string]any{"items": []capability.PickItem{
		f.item("secretD", "../escape.txt", []byte("x")),
		f.item("secretE", `a\b.txt`, []byte("x")),
		f.item("secretF", ".bashrc", []byte("x")),
	}})
	if code != http.StatusOK {
		t.Fatalf("open: %d", code)
	}
	if errs, _ := out["errors"].([]any); len(errs) != 3 {
		t.Fatalf("errors = %v", out["errors"])
	}
	if _, err := os.Stat(filepath.Join(filepath.Dir(f.worker.Workspace), "escape.txt")); err == nil {
		t.Fatalf("a file was written outside the workspace")
	}
	if len(f.drive.stored) != 0 {
		t.Fatalf("unexpected uploads")
	}
}

func TestPickSaveStreamsWorkspaceFile(t *testing.T) {
	f := newPickFixture(t)
	src := filepath.Join(f.worker.Workspace, "Demno", "out.xlsx")
	_ = os.MkdirAll(filepath.Dir(src), 0o755)
	want := bytes.Repeat([]byte("y"), 2<<20)
	_ = os.WriteFile(src, want, 0o644)
	code, out := f.post(t, "/privasys/drive/pick/save", "alice", map[string]any{"path": src, "item": f.item("secretS", "", nil)})
	if code != http.StatusCreated || out["name"] != "out (2).xlsx" {
		t.Fatalf("save: %d %v", code, out)
	}
	if !bytes.Equal(f.drive.stored["secretS"], want) {
		t.Fatalf("Drive received %d bytes", len(f.drive.stored["secretS"]))
	}
}

func TestPickSaveRefusesOutsideWorkspace(t *testing.T) {
	f := newPickFixture(t)
	outside := filepath.Join(t.TempDir(), "secret.txt")
	_ = os.WriteFile(outside, []byte("not yours"), 0o644)
	for _, p := range []string{outside, filepath.Join(f.worker.Workspace, "..", "x"), f.worker.Workspace} {
		code, _ := f.post(t, "/privasys/drive/pick/save", "alice", map[string]any{"path": p, "item": f.item("secretT", "", nil)})
		if code != http.StatusForbidden {
			t.Errorf("save %s: %d, want 403", p, code)
		}
	}
	// A symlink the agent planted inside the workspace, pointing out of it.
	link := filepath.Join(f.worker.Workspace, "link.txt")
	if err := os.Symlink(outside, link); err == nil {
		code, _ := f.post(t, "/privasys/drive/pick/save", "alice", map[string]any{"path": link, "item": f.item("secretU", "", nil)})
		if code == http.StatusCreated {
			t.Errorf("a symlink out of the workspace was followed")
		}
	}
	if len(f.drive.stored) != 0 {
		t.Fatalf("something outside the workspace reached Drive")
	}
}

func TestPickRoutesRefuseCallersInsideTheContainer(t *testing.T) {
	f := newPickFixture(t)
	f.own = true // a worker, or a command the agent runs, on loopback
	for _, path := range []string{"/privasys/drive/pick/open", "/privasys/drive/pick/save"} {
		if code, _ := f.post(t, path, "alice", map[string]any{}); code != http.StatusUnauthorized {
			t.Errorf("%s from inside the container: %d, want 401", path, code)
		}
	}
	f.own = false
	if code, _ := f.post(t, "/privasys/drive/pick/open", "", map[string]any{}); code != http.StatusUnauthorized {
		t.Errorf("no subject: %d", code)
	}
	if code, _ := f.post(t, "/privasys/drive/pick/open", "bob", map[string]any{"items": []capability.PickItem{f.item("secretV", "a.txt", nil)}}); code != http.StatusConflict {
		t.Errorf("a holder with no worker: %d", code)
	}
}

func TestPickErrorsAreMapped(t *testing.T) {
	f := newPickFixture(t)
	src := filepath.Join(f.worker.Workspace, "a.txt")
	_ = os.WriteFile(src, []byte("a"), 0o644)
	for c, want := range map[int]int{401: http.StatusBadGateway, 403: http.StatusForbidden, 410: http.StatusGone, 413: http.StatusRequestEntityTooLarge} {
		id := "secret" + strconv.Itoa(c)
		code, out := f.post(t, "/privasys/drive/pick/save", "alice", map[string]any{"path": src, "item": f.item(id, "", nil)})
		if code != want || out["error"] == "" {
			t.Errorf("Drive %d: %d %v", c, code, out)
		}
		_, out = f.post(t, "/privasys/drive/pick/open", "alice", map[string]any{"items": []capability.PickItem{f.item(id, "b.txt", nil)}})
		if errs, _ := out["errors"].([]any); len(errs) != 1 {
			t.Errorf("open with Drive %d: %v", c, out)
		}
	}
}

func TestPickTokenNeverOutlivesThePick(t *testing.T) {
	_, key, _ := ed25519.GenerateKey(rand.Reader)
	now := time.Now()
	item := capability.PickItem{GrantID: "g", TenantID: "t", NodeID: "n", ExpiresUnix: now.Add(30 * time.Second).Unix()}
	tok, err := capability.PickToken(testSigner{key}, item, capability.PickScopeOpen, now)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := base64.RawURLEncoding.DecodeString(strings.Split(tok, ".")[0])
	var env struct{ Exp int64 }
	_ = json.Unmarshal(raw, &env)
	if env.Exp != item.ExpiresUnix {
		t.Fatalf("exp %d, want the pick's %d", env.Exp, item.ExpiresUnix)
	}
	item.ExpiresUnix = now.Add(-time.Second).Unix()
	if _, err := capability.PickToken(testSigner{key}, item, capability.PickScopeOpen, now); err == nil {
		t.Fatal("an expired pick was signed")
	}
	item.ExpiresUnix = now.Add(time.Minute).Unix()
	item.GrantID = "../../v1/tenants"
	if _, err := capability.PickToken(testSigner{key}, item, capability.PickScopeOpen, now); err == nil {
		t.Fatal("a grant id with a path in it was signed")
	}
}
