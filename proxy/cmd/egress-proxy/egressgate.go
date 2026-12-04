// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

package main

import (
	"crypto/subtle"
	"log"
	"net"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"
)

// Who may call the egress listener, and what of their request travels.
//
// Every process in the container shares its network, so an address says
// nothing about the caller. In the per-user layout each dsh worker holds a
// token this proxy minted for it: a request without one is answered 401
// before any route sees it.

const (
	// modelPath is the one model route dsh's adapter calls (Messages wire).
	modelPath = "/model/v1/messages"
	// smokeDonePath ends the boot smoke's credential (app/entrypoint.sh).
	smokeDonePath = "/smoke/done"
	// smokeTokenEnv carries that credential from the entrypoint, to this
	// process and to the smoke alone.
	smokeTokenEnv = "HARNESS_SMOKE_TOKEN"
	// smokeLife bounds it when the entrypoint never says the smoke is over.
	smokeLife = 10 * time.Minute
)

// smokeCredential is the token of the boot smoke: one headless model turn that
// belongs to no user and is paid by the harness itself.
type smokeCredential struct {
	mu    sync.Mutex
	token string
	until time.Time
}

var bootSmoke smokeCredential

// loadSmokeToken takes the token out of the environment, so that no process
// started from here inherits it.
func (s *smokeCredential) loadSmokeToken() {
	s.set(os.Getenv(smokeTokenEnv), time.Now().Add(smokeLife))
	_ = os.Unsetenv(smokeTokenEnv)
}

func (s *smokeCredential) set(token string, until time.Time) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.token, s.until = token, until
}

// presentedBy reports whether r carries the token while it is still good.
func (s *smokeCredential) presentedBy(r *http.Request) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.token != "" && time.Now().Before(s.until) &&
		subtle.ConstantTimeCompare([]byte(workerToken(r)), []byte(s.token)) == 1
}

// egressGate admits known callers to the egress routes. In the single-user
// layout there is one dsh and no token, and every route is its own.
func egressGate(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if bootSmoke.presentedBy(r) && r.Method == http.MethodPost {
			switch r.URL.Path {
			case modelPath:
				next.ServeHTTP(w, r)
				return
			case smokeDonePath:
				bootSmoke.set("", time.Time{})
				w.WriteHeader(http.StatusNoContent)
				return
			}
		}
		if workerMgr != nil && workerMgr.ByToken(workerToken(r)) == nil && !isBootProbe(r) {
			log.Printf("[egress-proxy] refused: %s %.80q from a caller without a worker token", r.Method, r.URL.Path)
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "egress-proxy: unknown caller"})
			return
		}
		next.ServeHTTP(w, r)
	})
}

// isBootProbe names the two questions the entrypoint asks before any worker
// exists. Neither answer says anything about a user.
func isBootProbe(r *http.Request) bool {
	return r.Method == http.MethodGet && (r.URL.Path == "/healthz" || r.URL.Path == "/storage/ready")
}

// modelHeaders is what of dsh's request travels to the model. Everything else
// on that leg is set by this proxy: no caller can name a user, a payer or a
// consent, whatever it sends.
func modelHeaders(in http.Header, keepCredentials bool) http.Header {
	keep := []string{"Content-Type", "Accept", "User-Agent", "Anthropic-Version", "Anthropic-Beta", sessionHeader}
	if keepCredentials {
		keep = append(keep, "Authorization", "X-Api-Key")
	}
	out := http.Header{}
	for _, k := range keep {
		if v := in.Get(k); v != "" {
			out.Set(k, v)
		}
	}
	return out
}

// ingressGuard drops the signed-in user's name from a request that comes from
// this container itself. The name is the enclave manager's assertion and the
// manager connects from its own address; a process in here can reach the port
// too, on loopback or on the container's address, and may not name anyone.
func ingressGuard(next http.Handler, isOwn func(remoteAddr string) bool) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if isOwn(r.RemoteAddr) {
			r.Header.Del("X-Privasys-Sub")
		}
		next.ServeHTTP(w, r)
	})
}

// isOwnAddress reports whether remoteAddr is an address of this container. An
// address that cannot be read counts as one.
func isOwnAddress(remoteAddr string) bool {
	host, _, err := net.SplitHostPort(remoteAddr)
	if err != nil {
		host = remoteAddr
	}
	host, _, _ = strings.Cut(host, "%")
	ip := net.ParseIP(host)
	if ip == nil || ip.IsLoopback() || ip.IsUnspecified() {
		return true
	}
	addrs, err := net.InterfaceAddrs()
	if err != nil {
		return true
	}
	for _, a := range addrs {
		if n, ok := a.(*net.IPNet); ok && n.IP.Equal(ip) {
			return true
		}
	}
	return false
}
