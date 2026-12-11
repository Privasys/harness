// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

package attested

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	rc "enclave-os-mini/clients/go/ratls"
)

// verdictWindow is how long a pooled verified connection may be reused before
// it is retired. The callee's runtime records the caller's attestation as a
// verdict PER CONNECTION and forgets it after its re-attestation window
// (enclave-os-virtual ingress, six minutes): from then on every request over
// that connection is refused with "caller presented a certificate without
// current evidence on this connection". A connection that is never idle for
// IdleConnTimeout (a sync loop every fifteen seconds keeps it warm) would
// otherwise live past the window and turn into a permanent refusal. Idle
// connections are evicted every half window, so a fresh dial, which attests
// again, happens well inside it.
const verdictWindow = 5 * time.Minute

// staleVerdictMarker is the callee runtime's wording when its verdict for the
// connection is gone: the window passed, or its manager restarted and lost
// the verdict while the TLS connection survived.
const staleVerdictMarker = "without current evidence on this connection"

// RATLSTransport is an http.RoundTripper that carries each request over a
// freshly attested RA-TLS connection to the target enclave, instead of a
// gateway-terminated TLS leg.
//
// Why: the enclave gateways refuse plaintext app traffic on the terminated
// leg (403 sealed-transport-required) so user data can never transit the
// gateway in the clear — which is exactly what the agent loop's MCP calls
// are (tool arguments and results). RA-TLS terminates at the peer enclave
// itself (the gateway splices it through untouched, same hostname), passes
// that gate, AND attests the tool enclave before any data is sent — the
// enclave-to-enclave transport the platform's governance model expects.
//
// Per CONNECTION: dial with a fresh ClientHello challenge, check that the
// peer's quote binds it (challenge-response report data) plus the
// dependency gate and digest pins, then hand the *tls.Conn to a pooled
// http.Transport. The quote's signature and TCB are NOT yet checked with an
// attestation server: no server is configured here, so the measurements it
// carries are taken as presented. That moves to the standard RA-TLS client,
// which always asks Privasys's attestation server. Requests multiplexed over that connection inherit
// its handshake-bound attestation — the same verify-once-per-channel
// argument the sealed relay's pooled gateway legs use. Pooling matters:
// the old per-request shape re-ran the full handshake, the evidence checks,
// AND a manager-minted client certificate on every tool call, which
// dominated tool latency. On a declared-dependency change the DepSet's
// OnChange hook evicts idle connections, so a revoked build cannot keep
// serving over a stale verified channel. Non-HTTPS URLs (local dev against
// plain-HTTP MCP servers) fall through to the standard transport.
type RATLSTransport struct {
	// Timeout bounds connect + attestation verification per request.
	Timeout time.Duration
	// Plain serves non-HTTPS requests (local dev). Defaults to
	// http.DefaultTransport.
	Plain http.RoundTripper
	// ExpectedDigests optionally pins the workload the peer must be
	// running, keyed by lowercase hostname: after the attestation
	// verifies, the peer leaf's workload code hash (OID
	// 1.3.6.1.4.1.65230.4.2) must equal the pinned bare-hex digest or the
	// request is refused. This is what makes a granted tool's
	// expected_digest an enforced promise, not just UI copy: a tool
	// enclave that was redeployed with different code since the user
	// admitted it fails closed. Hosts without an entry are not pinned.
	ExpectedDigests map[string]string

	// Deps is the runtime-declared attested dependency set (OID 6.1). On the
	// platform EVERY dial must match a declared entry — measured identity +
	// required OIDs — so what this enclave advertises on its own leaf is
	// exactly what it will talk to, and nothing is dialled until the set has
	// loaded. The per-host digest pin above still applies on top (a grant
	// admits a specific build), giving one verifier with two pin sources.
	// Nil is for local development only: with a platform identity it refuses.
	Deps *DepSet

	// id is THIS enclave's attested identity, presented when a tool enclave
	// asks for one (ingress mutual RA-TLS on the callee). The manager keeps
	// the identity key and makes the connection with it
	// (EgressIdentity.ConnectCompat), so this container never holds it. Nil
	// off platform (no manager), which leaves the dial server-auth only, so a
	// tool that does not require a client certificate is unaffected.
	//
	// This is what lets a callee identify the CALLER by attestation instead
	// of a shared secret: the certificate carries this workload's app id and
	// code hash, which the callee's enclave-os verifies and republishes as
	// X-Privasys-Peer-*.
	id *rc.EgressIdentity

	// pool multiplexes requests over verified connections (built lazily;
	// dialVerified is the only way a connection enters it). An eviction
	// replaces it: a connection in use at that moment goes back to the old
	// pool, which closes it, and never serves a later request.
	poolMu    sync.Mutex
	pool      *http.Transport
	evictOnce sync.Once
	// dial replaces dialVerified in tests.
	dial func(ctx context.Context, network, addr string) (net.Conn, error)

	// peers records, per lowercase host, the app id (OID 3.6) of the
	// attested workload that last answered there. It is what a verified
	// dial PROVED about the host, so a caller that knows a host by name can
	// learn which app it is without trusting any catalogue: the routine
	// engine uses it to match a tool to the declared resource the runtime
	// says that app serves (resources.go).
	peersMu sync.RWMutex
	peers   map[string]string
}

// recordPeer remembers the app id a verified dial found behind host.
func (t *RATLSTransport) recordPeer(host, appID string) {
	if host == "" || appID == "" {
		return
	}
	t.peersMu.Lock()
	if t.peers == nil {
		t.peers = map[string]string{}
	}
	t.peers[strings.ToLower(host)] = appID
	t.peersMu.Unlock()
}

// PeerAppID is the app id of the attested workload a verified dial last
// found behind host, or "" when no dial to it has succeeded yet.
func (t *RATLSTransport) PeerAppID(host string) string {
	t.peersMu.RLock()
	defer t.peersMu.RUnlock()
	return t.peers[strings.ToLower(host)]
}

// CloseIdleConnections evicts pooled verified connections. Wired to the
// DepSet's OnChange hook: a dependency-set change must re-verify peers on
// the next dial rather than ride an existing channel.
func (t *RATLSTransport) CloseIdleConnections() {
	t.poolMu.Lock()
	old := t.pool
	t.pool = nil
	t.poolMu.Unlock()
	if old != nil {
		old.CloseIdleConnections()
	}
}

// verifiedPool is the pool new requests use.
func (t *RATLSTransport) verifiedPool() *http.Transport {
	// Retire verified connections inside the callee's verdict window (see
	// verdictWindow). The transport lives as long as the process.
	t.evictOnce.Do(func() {
		go func() {
			for range time.Tick(verdictWindow / 2) {
				t.CloseIdleConnections()
			}
		}()
	})
	t.poolMu.Lock()
	defer t.poolMu.Unlock()
	if t.pool == nil {
		dial := t.dial
		if dial == nil {
			dial = t.dialVerified
		}
		t.pool = &http.Transport{
			DialTLSContext: dial,
			// HTTP/1.1 keep-alive over the verified channel. h2 is never
			// negotiated: the RA-TLS dial advertises the splice marker +
			// http/1.1 only (see rc.Connect).
			ForceAttemptHTTP2:   false,
			MaxIdleConns:        16,
			MaxIdleConnsPerHost: 4,
			IdleConnTimeout:     90 * time.Second,
		}
	}
	return t.pool
}

// NewRATLSTransport returns a RoundTripper with sane defaults.
func NewRATLSTransport() *RATLSTransport {
	t := &RATLSTransport{Timeout: 15 * time.Second}
	if mgrURL := os.Getenv("PRIVASYS_MANAGER_URL"); mgrURL != "" {
		// The manager keeps the identity and makes attested connections with
		// it; off-platform dials stay server-auth only.
		t.id = rc.NewEgressIdentity(mgrURL, os.Getenv("PRIVASYS_CONTAINER_TOKEN"))
	}
	return t
}

func (t *RATLSTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	if req.URL.Scheme != "https" {
		p := t.Plain
		if p == nil {
			p = http.DefaultTransport
		}
		return p.RoundTrip(req)
	}
	return roundTripStaleVerdict(poolFunc(func(r *http.Request) (*http.Response, error) {
		return t.verifiedPool().RoundTrip(r)
	}), t.CloseIdleConnections, req)
}

// poolFunc sends each try over the pool of that moment.
type poolFunc func(*http.Request) (*http.Response, error)

func (f poolFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

// roundTripStaleVerdict sends the request and, when the callee's runtime
// answers that it holds no current verdict for the connection, evicts the
// pooled connections and sends the request once more over a fresh, newly
// attested dial. A request whose body cannot be replayed is not retried: the
// refusal is returned as is, and the eviction happens when the caller closes
// the body (the connection is only idle, hence evictable, after that), so the
// NEXT request dials anew. Any other 403 passes through untouched: those are
// the callee's decisions about the caller, not about the channel.
func roundTripStaleVerdict(rt http.RoundTripper, evict func(), req *http.Request) (*http.Response, error) {
	resp, err := rt.RoundTrip(req)
	if err != nil || resp.StatusCode != http.StatusForbidden {
		return resp, err
	}
	if !peekStaleVerdict(resp) {
		return resp, nil
	}
	replayable := req.Body == nil || req.Body == http.NoBody || req.GetBody != nil
	if !replayable {
		resp.Body = &evictOnClose{ReadCloser: resp.Body, evict: evict}
		return resp, nil
	}
	log.Printf("[ratls] %s: the callee holds no current verdict for the pooled connection; re-attesting on a fresh dial", req.URL.Host)
	io.Copy(io.Discard, resp.Body)
	resp.Body.Close()
	evict()
	retry := req.Clone(req.Context())
	if req.GetBody != nil {
		body, gerr := req.GetBody()
		if gerr != nil {
			return nil, fmt.Errorf("ratls: replaying the request after re-attestation: %w", gerr)
		}
		retry.Body = body
	}
	return rt.RoundTrip(retry)
}

// peekStaleVerdict reads the head of a 403 body, reports whether it carries
// the callee runtime's lapsed-verdict wording, and puts the bytes back so the
// caller still reads the whole body.
func peekStaleVerdict(resp *http.Response) bool {
	if resp.Body == nil {
		return false
	}
	head := make([]byte, 4096)
	n, _ := io.ReadFull(resp.Body, head)
	head = head[:n]
	resp.Body = &prefixedBody{Reader: io.MultiReader(bytes.NewReader(head), resp.Body), Closer: resp.Body}
	return bytes.Contains(head, []byte(staleVerdictMarker))
}

// prefixedBody is a response body whose first bytes were already read.
type prefixedBody struct {
	io.Reader
	io.Closer
}

// evictOnClose evicts the pool's idle connections once the caller has closed
// a response that proved the connection's verdict lapsed.
type evictOnClose struct {
	io.ReadCloser
	evict func()
}

func (e *evictOnClose) Close() error {
	err := e.ReadCloser.Close()
	e.evict()
	return err
}

// dialVerified performs one attested RA-TLS dial: fresh challenge, evidence
// bound to THIS handshake (report data, measurements, OIDs), the
// declared-dependency gate, and the per-host workload digest pin — all BEFORE
// the connection is handed to the pool. No attestation server is asked, so
// the quote's signature is not authenticated yet (see RATLSTransport). The
// pool multiplexes requests over it until it idles out or the dependency
// set changes (OnChange evicts idles).
func (t *RATLSTransport) dialVerified(_ context.Context, _ string, addr string) (net.Conn, error) {
	host, portStr, err := net.SplitHostPort(addr)
	if err != nil {
		host, portStr = addr, "443"
	}
	port, err := strconv.Atoi(portStr)
	if err != nil {
		port = 443
	}

	// No peer is reached before there is a set to check it against.
	if err := t.ready(); err != nil {
		return nil, fmt.Errorf("ratls: %s not called: %w", host, err)
	}

	// Fresh nonce per connection: the peer must bind its quote to THIS
	// handshake (challenge-response report data), so a replayed cert or
	// intercepted session cannot pass verification.
	timeout := t.Timeout
	if timeout <= 0 {
		timeout = 15 * time.Second
	}
	// Challenge mode (the default): the callee's evidence is bound to the
	// connection's exporter value and a fresh context, so a replayed quote or
	// an intercepted session cannot pass verification.
	opts := &rc.Options{ServerName: host, Timeout: timeout}
	var cli *rc.Client
	if t.id != nil {
		// On the platform the manager makes the connection with this
		// enclave's identity (the old flow only on a host before
		// tdx-v0.2.157).
		cli, err = t.id.ConnectCompat(host, port, opts)
	} else {
		cli, err = rc.Connect(host, port, opts)
	}
	if err != nil {
		return nil, fmt.Errorf("ratls: connect %s: %w", host, err)
	}

	// Check the enclave's evidence BEFORE the connection can carry any tool
	// data. The TEE type here is the evidence's own; the dependency gate below
	// refuses a declared peer whose evidence is not the type it was declared
	// with.
	tee := teeOf(cli.Evidence())
	policy := &rc.VerificationPolicy{TEE: tee}
	info, verr := cli.VerifyCertificate(policy)
	if verr != nil {
		cli.Close()
		return nil, fmt.Errorf("ratls: %s attestation failed — refusing to send tool data: %w", host, verr)
	}

	// Declared-dependency gate: the peer must BE one of the dependencies
	// this workload advertises at OID 6.1 (app-id selects the entry, then
	// measurement any-of + required OIDs must all hold). Fails closed, and
	// refuses a peer whose app-id we never declared — so a catalogue or
	// control plane that starts pointing a tool at an unpinned host cannot
	// move our traffic there.
	if t.Deps != nil {
		grantPinned := t.ExpectedDigests[strings.ToLower(host)] != ""
		if derr := t.Deps.VerifyPeer(info, tee, grantPinned); derr != nil {
			cli.Close()
			return nil, fmt.Errorf("ratls: %s failed the declared-dependency gate — refusing to send tool data: %w", host, derr)
		}
	}

	// Per-host workload pinning: the attested leaf must carry the exact
	// workload code hash the caller admitted (OID 3.2).
	if want := t.ExpectedDigests[strings.ToLower(host)]; want != "" {
		got := ""
		for _, ext := range info.CustomOids {
			if ext.OID == rc.OidWorkloadCodeHash {
				got = strings.ToLower(fmt.Sprintf("%x", ext.Value))
				break
			}
		}
		if !strings.EqualFold(got, want) {
			cli.Close()
			return nil, fmt.Errorf(
				"ratls: %s workload digest mismatch — enclave runs %s but the tool was admitted at %s; refusing to send tool data (the app changed since it was added)",
				host, orUnset(got), want)
		}
	}

	// The host is now a proven app: keep the finding for whoever needs to
	// know which app answers there (PeerAppID).
	t.recordPeer(host, rc.AppIDFromCert(info))
	return cli.NetConn(), nil
}

// ready is nil when this transport may dial a peer (DepSet.Ready).
func (t *RATLSTransport) ready() error {
	if t.Deps != nil {
		return t.Deps.Ready()
	}
	if t.id != nil {
		return errors.New("this transport has no declared dependency set")
	}
	return nil
}

// orUnset renders an empty digest readably in refusal messages.
func orUnset(v string) string {
	if v == "" {
		return "(no workload digest)"
	}
	return v
}

// teeOf maps the evidence family of a connection to the TEE type the
// verification policy expects ("tdx" and "tdx-gpu" are TDX; anything else SGX).
func teeOf(ev *rc.Evidence) rc.TeeType {
	if ev != nil && strings.HasPrefix(ev.TEE, "tdx") {
		return rc.TeeTypeTDX
	}
	return rc.TeeTypeSGX
}
