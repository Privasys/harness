// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

package attested

import (
	"context"
	"encoding/hex"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	rc "enclave-os-mini/clients/go/ratls"
)

const (
	declaredApp = "0123456789abcdef0123456789abcdef"
	otherApp    = "ffffffffffffffffffffffffffffffff"
	declaredSet = `{"dependencies":{"entries":[{"app_id":"` + declaredApp + `","measurements":[],"required_oids":[]}]}}`
)

func peerOf(t *testing.T, appID string) rc.CertInfo {
	t.Helper()
	raw, err := hex.DecodeString(appID)
	if err != nil {
		t.Fatal(err)
	}
	var info rc.CertInfo
	info.CustomOids = append(info.CustomOids, rc.OidExtension{OID: rc.OidWorkloadAppID, Value: raw})
	return info
}

// manager answers the dependency read; status and body may change.
type manager struct {
	mu     sync.Mutex
	status int
	body   string
	reads  int
}

func (m *manager) set(status int, body string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.status, m.body = status, body
}

func (m *manager) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.reads++
	w.WriteHeader(m.status)
	io.WriteString(w, m.body)
}

func platformDeps(t *testing.T) (*DepSet, *manager) {
	t.Helper()
	m := &manager{status: 500}
	srv := httptest.NewServer(m)
	t.Cleanup(srv.Close)
	t.Setenv("PRIVASYS_MANAGER_URL", srv.URL)
	t.Setenv("PRIVASYS_CONTAINER_NAME", "harness")
	t.Setenv("PRIVASYS_CONTAINER_TOKEN", "token")
	return NewDepSet(), m
}

// Until the runtime has answered with the set, every peer is refused, one
// with a grant included: a failed read and a runtime without a set load
// nothing.
func TestNothingIsAcceptedBeforeTheFirstLoad(t *testing.T) {
	d, m := platformDeps(t)
	check := func(when string) {
		t.Helper()
		if err := d.Ready(); !errors.Is(err, ErrStarting) {
			t.Fatalf("%s: Ready = %v", when, err)
		}
		for _, app := range []string{declaredApp, otherApp} {
			for _, grant := range []bool{false, true} {
				if d.VerifyPeer(peerOf(t, app), rc.TeeTypeTDX, grant) == nil {
					t.Fatalf("%s: peer %s (grant %v) accepted", when, app, grant)
				}
			}
		}
	}
	check("never read")
	for _, a := range []struct {
		status int
		body   string
	}{{500, "no"}, {404, `{"error":"unknown container"}`}, {403, "no"}, {200, "not json"}} {
		m.set(a.status, a.body)
		if d.Refresh() == nil {
			t.Fatalf("HTTP %d %q: no error", a.status, a.body)
		}
		check(a.body)
	}
}

// With an empty set only a peer with a grant of its own is accepted.
func TestAnEmptySetAcceptsOnlyAGrant(t *testing.T) {
	for _, body := range []string{`{"dependencies":{"entries":[]}}`, `{"dependencies":null}`, `{}`} {
		d, m := platformDeps(t)
		m.set(200, body)
		if err := d.Refresh(); err != nil {
			t.Fatal(err)
		}
		if d.VerifyPeer(peerOf(t, otherApp), rc.TeeTypeTDX, false) == nil {
			t.Fatalf("%s: an undeclared peer was accepted", body)
		}
		if err := d.VerifyPeer(peerOf(t, otherApp), rc.TeeTypeTDX, true); err != nil {
			t.Fatalf("%s: a granted peer was refused: %v", body, err)
		}
	}
}

// A failed read after a good one, a 404 included, keeps the set: an undeclared
// peer stays refused and the declared one is still matched to its entry.
func TestAFailedRefreshKeepsTheSet(t *testing.T) {
	d, m := platformDeps(t)
	m.set(200, declaredSet)
	if err := d.Refresh(); err != nil {
		t.Fatal(err)
	}
	for _, status := range []int{500, 404} {
		m.set(status, "no")
		if d.Refresh() == nil {
			t.Fatalf("HTTP %d: no error", status)
		}
		if d.Ready() != nil || !d.Enabled() {
			t.Fatalf("HTTP %d: the set was dropped", status)
		}
		if err := d.VerifyPeer(peerOf(t, otherApp), rc.TeeTypeTDX, false); err == nil || !strings.Contains(err.Error(), "not a declared dependency") {
			t.Fatalf("undeclared peer: %v", err)
		}
		// The entry pins no measurement, so reaching it refuses with its name.
		if err := d.VerifyPeer(peerOf(t, declaredApp), rc.TeeTypeTDX, true); err == nil || !strings.Contains(err.Error(), declaredApp) {
			t.Fatalf("declared peer was not matched to its entry: %v", err)
		}
	}
}

// Any one of the manager's variables makes it the platform; only none of them
// is local development.
func TestAPartlySetEnvironmentIsThePlatform(t *testing.T) {
	vars := []string{"PRIVASYS_MANAGER_URL", "PRIVASYS_CONTAINER_NAME", "PRIVASYS_CONTAINER_TOKEN"}
	for mask := 0; mask < 7; mask++ {
		for i, v := range vars {
			value := ""
			if mask&(1<<i) != 0 {
				value = "http://127.0.0.1:1"
			}
			t.Setenv(v, value)
		}
		d := NewDepSet()
		rerr, verr := d.Refresh(), d.VerifyPeer(peerOf(t, otherApp), rc.TeeTypeTDX, false)
		if mask == 0 && (rerr != nil || verr != nil || d.Ready() != nil) {
			t.Fatalf("off the platform: %v, %v, %v", rerr, verr, d.Ready())
		}
		if mask != 0 && (rerr == nil || verr == nil || d.Ready() == nil) {
			t.Fatalf("variables %03b: %v, %v, %v", mask, rerr, verr, d.Ready())
		}
	}
}

// Start retries a failed first load at once and tells the transport.
func TestStartRetriesTheFirstLoad(t *testing.T) {
	d, m := platformDeps(t)
	changed := make(chan struct{}, 4)
	d.OnChange = func() { changed <- struct{}{} }
	d.Start(50 * time.Millisecond)
	if d.Ready() == nil {
		t.Fatal("ready without a set")
	}
	m.set(200, declaredSet)
	select {
	case <-changed:
	case <-time.After(10 * time.Second):
		t.Fatal("the first load was not retried")
	}
	if d.Ready() != nil {
		t.Fatal("loaded and not ready")
	}
	if got := d.nextRefresh(time.Minute); got != time.Minute {
		t.Fatalf("a loaded set is read again after %v", got)
	}
	if got := (&DepSet{container: "x"}).nextRefresh(time.Minute); got != firstLoadRetry {
		t.Fatalf("a first load is retried after %v", got)
	}
	if got := (&DepSet{container: "x", loaded: true}).nextRefresh(time.Minute); got != emptySetRetry {
		t.Fatalf("an empty set is read again after %v", got)
	}
}

// The transport refuses before it connects: while the set has not loaded, and
// when it has a platform identity and no set to check against.
func TestTheTransportDoesNotConnectWithoutASet(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	var connected atomic.Int32
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			connected.Add(1)
			c.Close()
		}
	}()
	d, m := platformDeps(t)
	m.set(404, "no")
	for _, tr := range []*RATLSTransport{
		{Timeout: time.Second, Deps: d},
		{Timeout: time.Second, Deps: d, ExpectedDigests: map[string]string{"127.0.0.1": "aa"}},
		{Timeout: time.Second, id: rc.NewEgressIdentity("http://127.0.0.1:1", "t")},
	} {
		req, _ := http.NewRequest("GET", "https://"+ln.Addr().String()+"/", nil)
		if resp, err := tr.RoundTrip(req); err == nil {
			resp.Body.Close()
			t.Fatal("a request went out")
		} else if tr.Deps != nil && !errors.Is(err, ErrStarting) {
			t.Fatalf("refusal: %v", err)
		}
	}
	if n := connected.Load(); n != 0 {
		t.Fatalf("%d connections were made", n)
	}
}

// After an eviction every request dials again, also when the connection was
// in use at that moment.
func TestAnEvictedPoolNeverServesALaterRequest(t *testing.T) {
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/slow" {
			w.(http.Flusher).Flush()
			<-release
		}
		io.WriteString(w, "ok")
	}))
	defer srv.Close()
	var dials atomic.Int32
	tr := &RATLSTransport{dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
		dials.Add(1)
		return (&net.Dialer{}).DialContext(ctx, network, srv.Listener.Addr().String())
	}}
	get := func(path string) *http.Response {
		t.Helper()
		req, _ := http.NewRequest("GET", "https://peer.example"+path, nil)
		resp, err := tr.RoundTrip(req)
		if err != nil {
			t.Fatal(err)
		}
		return resp
	}
	finish := func(r *http.Response) { io.Copy(io.Discard, r.Body); r.Body.Close() }

	finish(get("/"))
	finish(get("/"))
	if n := dials.Load(); n != 1 {
		t.Fatalf("%d dials, want the connection reused", n)
	}
	slow := get("/slow")
	tr.CloseIdleConnections()
	close(release)
	finish(slow)
	time.Sleep(50 * time.Millisecond)
	finish(get("/"))
	if n := dials.Load(); n != 2 {
		t.Fatalf("%d dials, want a new one after the eviction", n)
	}
}

// A catalogue call waits for the first declared peer, past an empty set, and
// for no longer than its limit.
func TestWaitDeclared(t *testing.T) {
	d, m := platformDeps(t)
	m.set(200, `{}`)
	if err := d.Refresh(); err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	d.WaitDeclared(context.Background(), 200*time.Millisecond)
	if waited := time.Since(start); waited < 200*time.Millisecond || waited > 5*time.Second {
		t.Fatalf("an empty set: waited %v", waited)
	}
	done := make(chan struct{})
	go func() { d.WaitDeclared(context.Background(), time.Minute); close(done) }()
	select {
	case <-done:
		t.Fatal("did not wait")
	case <-time.After(150 * time.Millisecond):
	}
	m.set(200, declaredSet)
	if err := d.Refresh(); err != nil {
		t.Fatal(err)
	}
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("still waiting with a declared set")
	}
	(&DepSet{}).WaitDeclared(context.Background(), time.Minute) // off the platform: at once
}

// The TEE type a peer is checked as is the one its dependency declares: a
// declared TDX app presenting SGX evidence is refused before its measurements
// are looked at.
func TestThePeerDoesNotChooseItsTEE(t *testing.T) {
	d, m := platformDeps(t)
	h := strings.Repeat("ab", 48)
	m.set(200, `{"dependencies":{"entries":[{"app_id":"`+declaredApp+`","measurements":[{"tdx":{"mrtd":"`+h+`","rtmr1":"`+h+`","rtmr2":"`+h+`"}}],"required_oids":[]}]}}`)
	if err := d.Refresh(); err != nil {
		t.Fatal(err)
	}
	err := d.VerifyPeer(peerOf(t, declaredApp), rc.TeeTypeSGX, false)
	if err == nil || !strings.Contains(err.Error(), "is declared as tdx") {
		t.Fatalf("SGX evidence for a TDX dependency: %v", err)
	}
}

func TestDeclaredTEE(t *testing.T) {
	h := strings.Repeat("ab", 48)
	tdx := rc.DepMeasurement{TDX: &rc.DepTdxMeasurement{MRTD: h, RTMR1: h, RTMR2: h}}
	sgx := rc.DepMeasurement{SGX: strings.Repeat("cd", 32)}
	both := rc.DepMeasurement{SGX: sgx.SGX, TDX: tdx.TDX}
	for name, tc := range map[string]struct {
		ms   []rc.DepMeasurement
		want rc.TeeType
		ok   bool
	}{
		"tdx":     {[]rc.DepMeasurement{tdx, tdx}, rc.TeeTypeTDX, true},
		"sgx":     {[]rc.DepMeasurement{sgx}, rc.TeeTypeSGX, true},
		"mixed":   {[]rc.DepMeasurement{tdx, sgx}, 0, false},
		"both":    {[]rc.DepMeasurement{both}, 0, false},
		"neither": {[]rc.DepMeasurement{{}}, 0, false},
		"none":    {nil, 0, false},
	} {
		got, err := declaredTEE(rc.DependencyEntry{AppID: declaredApp, Measurements: tc.ms})
		if (err == nil) != tc.ok || (tc.ok && got != tc.want) {
			t.Errorf("%s: got %v, %v", name, got, err)
		}
	}
}
