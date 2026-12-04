// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

package main

import (
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"enclave-os-mini/clients/go/spend"
)

// upstreamSpy records what leaves for the model and the tools.
type upstreamSpy struct{ got []*http.Request }

func (s *upstreamSpy) RoundTrip(r *http.Request) (*http.Response, error) {
	s.got = append(s.got, r)
	return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(`{"tools":[]}`))}, nil
}

// egressOnPlatform is the real listener, as a process in the container sees
// it, with alice's worker and the subject-less one.
func egressOnPlatform(t *testing.T) (string, *upstreamSpy) {
	t.Helper()
	withIssuer(t, http.StatusOK)
	savedMgr := workerMgr
	workerMgr = &WorkerManager{byToken: map[string]*Worker{
		"w-alice": {Subject: "alice", Token: "w-alice"}, "w-system": {Token: "w-system"}}}
	spy := &upstreamSpy{}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(http.ResponseWriter, *http.Request) {})
	registerEgress(mux, config{onPlatform: true, modelHost: "model.example",
		toolHosts: map[string]string{"drive": "drive.example"}}, &http.Client{Transport: spy})
	srv := httptest.NewServer(egressGate(mux))
	t.Cleanup(func() { srv.Close(); workerMgr = savedMgr; bootSmoke.set("", time.Time{}) })
	return srv.URL, spy
}

var forged = map[string]string{
	"X-Privasys-On-Behalf-Of": "bob", "X-Privasys-Grant": "bobs", "X-Privasys-Connector-Grant": "bobs",
	"X-Privasys-Sub": "bob", "X-Privasys-Elicitation": "yes", "X-Billing-Approved": "999 credits",
	"X-Privasys-Dynamic-Context": "x", "X-Privasys-Anything": "x", "X-Billing-Anything": "x",
	spend.HeaderToken: "bobs", spend.HeaderProof: "bobs", "Cookie": "x",
}

func send(t *testing.T, method, url, token, body string) int {
	t.Helper()
	req, _ := http.NewRequest(method, url, strings.NewReader(body))
	for k, v := range forged {
		req.Header.Set(k, v)
	}
	if token != "" {
		req.Header.Set("X-Api-Key", token)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	return resp.StatusCode
}

func TestEgressRefusesCallersItDoesNotKnow(t *testing.T) {
	base, spy := egressOnPlatform(t)
	for _, token := range []string{"", "nobody"} {
		for _, rt := range [][2]string{
			{"POST", modelPath}, {"POST", "/model/v1/models/unload"}, {"POST", "/tool/drive/mcp"},
			{"POST", "/tool/drive/api/v1/mcp/tools/read"}, {"GET", "/privasys/replay/time-context"},
			{"GET", "/storage/files"}, {"PUT", "/storage/files/x"}, {"POST", "/storage/ready"},
			{"POST", "/healthz"}, {"POST", smokeDonePath}, {"GET", "/"},
		} {
			if got := send(t, rt[0], base+rt[1], token, "{}"); got != http.StatusUnauthorized {
				t.Errorf("%s %s with token %q: %d, want 401", rt[0], rt[1], token, got)
			}
		}
	}
	if got := send(t, "GET", base+"/healthz", "", ""); got != http.StatusOK {
		t.Errorf("healthz: %d", got)
	}
	if len(spy.got) != 0 {
		t.Fatalf("%d request(s) left the harness", len(spy.got))
	}
}

func TestEgressRoutesAreTheOnesDshUses(t *testing.T) {
	base, spy := egressOnPlatform(t)
	for _, rt := range [][2]string{
		{"POST", "/tool/drive/api/v1/mcp/tools/read"}, {"GET", "/tool/drive/"}, {"POST", "/tool/drive/mcp/x"},
		{"POST", "/tool/drive/x/../api"}, {"POST", "/tool/drive%2Fx/mcp"}, {"POST", "/tool/other/mcp"},
		{"POST", "/model/v1/models/unload"}, {"GET", modelPath}, {"POST", "/model/v1/chat/completions"},
		{"POST", modelPath + "/count_tokens"}, {"POST", "/model/"},
	} {
		if got := send(t, rt[0], base+rt[1], "w-alice", "{}"); got != http.StatusNotFound {
			t.Errorf("%s %s: %d, want 404", rt[0], rt[1], got)
		}
	}
	for _, name := range []string{"../../../files", "..", ".", "a/b", "a?b=c", "a%2Fb", ""} {
		send(t, "POST", base+"/tool/drive/mcp", "w-alice",
			`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"`+name+`","arguments":{}}}`)
	}
	if len(spy.got) != 0 {
		t.Fatalf("%d request(s) left the harness, first %s", len(spy.got), spy.got[0].URL)
	}
}

// Whatever a known caller sends, only its own user and consent go out.
func TestEgressCarriesNoHeaderOfTheCallers(t *testing.T) {
	base, spy := egressOnPlatform(t)
	if got := send(t, "POST", base+modelPath+"?x=1", "w-alice", "{}"); got != http.StatusOK {
		t.Fatalf("model: %d", got)
	}
	send(t, "POST", base+"/tool/drive/mcp", "w-alice", `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`)
	send(t, "POST", base+"/tool/drive/mcp", "w-alice",
		`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"read_file","arguments":{}}}`)
	if len(spy.got) != 3 {
		t.Fatalf("%d requests left, want 3", len(spy.got))
	}
	for _, r := range spy.got {
		for k, v := range forged {
			if r.Header.Get(k) == v {
				t.Errorf("%s: %s reaches the callee as %q", r.URL, k, v)
			}
		}
		for k, vs := range r.Header {
			if strings.Contains(strings.Join(vs, " "), "w-alice") {
				t.Errorf("%s: the worker's token leaves in %s", r.URL, k)
			}
		}
		if r.Header.Get(spend.HeaderToken) != "tok" {
			t.Errorf("%s: no payer", r.URL)
		}
	}
	if got := spy.got[0].URL.String(); got != "https://model.example/v1/messages" {
		t.Errorf("model url %s", got)
	}
	if got := spy.got[2].Header.Get("X-Privasys-On-Behalf-Of"); got != "alice" {
		t.Errorf("the tool is told %q", got)
	}
}

// The worker that serves the public page belongs to nobody: nobody pays.
func TestEgressSubjectlessWorkerHasNoModel(t *testing.T) {
	base, spy := egressOnPlatform(t)
	if got := send(t, "POST", base+modelPath, "w-system", "{}"); got != http.StatusServiceUnavailable || len(spy.got) != 0 {
		t.Fatalf("status %d, %d request(s) left", got, len(spy.got))
	}
}

func TestBootSmokeToken(t *testing.T) {
	base, spy := egressOnPlatform(t)
	t.Setenv(smokeTokenEnv, "smoke")
	bootSmoke.loadSmokeToken()
	if v := os.Getenv(smokeTokenEnv); v != "" {
		t.Fatal("the token stays in the environment")
	}
	if got := send(t, "POST", base+modelPath, "smoke", "{}"); got != http.StatusOK || len(spy.got) != 1 {
		t.Fatalf("model: %d", got)
	}
	if h := spy.got[0].Header; h.Get(spend.HeaderToken) != "" || h.Get("X-Privasys-On-Behalf-Of") != "" {
		t.Fatalf("the smoke names somebody: %v", h)
	}
	for _, p := range []string{"/tool/drive/mcp", "/privasys/replay/time-context", "/storage/files"} {
		if got := send(t, "POST", base+p, "smoke", "{}"); got != http.StatusUnauthorized {
			t.Errorf("%s: %d, want 401", p, got)
		}
	}
	if got := send(t, "POST", base+smokeDonePath, "smoke", ""); got != http.StatusNoContent {
		t.Fatalf("done: %d", got)
	}
	if got := send(t, "POST", base+modelPath, "smoke", "{}"); got != http.StatusUnauthorized {
		t.Fatalf("after the smoke: %d", got)
	}
	bootSmoke.set("smoke", time.Now().Add(-time.Second))
	if got := send(t, "POST", base+modelPath, "smoke", "{}"); got != http.StatusUnauthorized {
		t.Fatalf("lapsed: %d", got)
	}
	if len(spy.got) != 1 {
		t.Fatalf("%d requests left", len(spy.got))
	}
}

// A process in the container reaches the ingress port on loopback or on the
// container's own address, and names nobody on either.
func TestIngressTakesNoNameFromInside(t *testing.T) {
	ask := func(remote string, isOwn func(string) bool) string {
		var sub string
		h := ingressGuard(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) { sub = r.Header.Get("X-Privasys-Sub") }), isOwn)
		r := httptest.NewRequest("GET", "/privasys/policy", nil)
		r.RemoteAddr = remote
		r.Header.Set("X-Privasys-Sub", "bob")
		h.ServeHTTP(httptest.NewRecorder(), r)
		return sub
	}
	for _, a := range []string{"127.0.0.1:9", "127.8.8.8:9", "[::1]:9", "[::ffff:127.0.0.1]:9", "0.0.0.0:9", "", "x"} {
		if ask(a, isOwnAddress) != "" {
			t.Errorf("%q may name a user", a)
		}
	}
	if ask("203.0.113.7:9", isOwnAddress) != "bob" {
		t.Error("the enclave manager's word was dropped")
	}
	addrs, err := net.InterfaceAddrs()
	if err != nil {
		t.Fatal(err)
	}
	for _, a := range addrs {
		ip := a.(*net.IPNet).IP.String()
		if ask(net.JoinHostPort(ip, "9"), isOwnAddress) != "" || ask(net.JoinHostPort(ip+"%eth0", "9"), isOwnAddress) != "" {
			t.Errorf("own address %s may name a user", ip)
		}
	}
}
