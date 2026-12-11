package attested

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	rc "enclave-os-mini/clients/go/ratls"
)

// DepSet is this workload's attested dependency set as the RUNTIME declares
// it — the same bytes the enclave manager stamps into our serving
// certificate at OID 1.3.6.1.4.1.65230.7.1.
//
// Sourcing the pins from here, rather than from the tool catalogue, is what
// makes "declared == enforced" true by construction: the platform decides
// the set (an operator signs it off, the manager stamps it, wallets consent
// to it), the app can only READ it, and every tool dial is verified against
// exactly what verifiers can see on our leaf. A catalogue that starts
// advertising a tool on an unpinned host is refused, which also bounds what
// a compromised control plane can redirect us to.
//
// On the platform nothing is dialled until the runtime has answered with the
// set, and without a declared entry only a peer with a grant of its own is
// accepted: no set, an empty set and a runtime that has none refuse the rest.
// An environment set in part counts as the platform, so a missing variable
// refuses too.
//
// Off the platform (none of the manager's variables) there is no set to read
// and only the per-host digest pins apply: local development and tests.
type DepSet struct {
	mu      sync.RWMutex
	set     rc.DependencySet
	loaded  bool
	fetched time.Time

	managerURL string
	container  string
	token      string
	client     *http.Client

	// OnChange fires after the first load and whenever the declared set
	// CHANGES (fold moved). The transport hooks it to evict pooled verified
	// connections, so a peer is verified against the new set on its next
	// dial. Set it before Start.
	OnChange func()
}

// ErrStarting is the refusal of every attested dial until the runtime has
// answered with the declared set.
var ErrStarting = errors.New("the service is starting: the list of services it may call has not loaded yet, try again in a few seconds")

// onPlatform reports whether the enclave manager set any of its variables.
func (d *DepSet) onPlatform() bool {
	return d.managerURL != "" || d.container != "" || d.token != ""
}

// Ready is nil when attested peers may be dialled: off the platform, or once
// the runtime's declared set has loaded.
func (d *DepSet) Ready() error {
	if !d.onPlatform() {
		return nil
	}
	d.mu.RLock()
	defer d.mu.RUnlock()
	if !d.loaded {
		return ErrStarting
	}
	return nil
}

// NewDepSet builds the runtime dependency-set client from the container's
// environment. Returns a usable (disabled) value off platform.
func NewDepSet() *DepSet {
	return &DepSet{
		managerURL: strings.TrimRight(os.Getenv("PRIVASYS_MANAGER_URL"), "/"),
		container:  os.Getenv("PRIVASYS_CONTAINER_NAME"),
		token:      os.Getenv("PRIVASYS_CONTAINER_TOKEN"),
		// Proxy:nil, explicitly. A bare &http.Client{} uses
		// http.DefaultTransport, which honours HTTP_PROXY from the
		// environment — and the container environment now sets it so the
		// agent's shell tools route through our own forward proxy. The
		// manager lives on the GATEWAY IP, not loopback, so no plausible
		// NO_PROXY covers it: without this the dependency-set refresh (a
		// control-plane call) would be tunnelled through the very egress
		// policy it is fetching, at boot, before any policy is loaded.
		client: &http.Client{
			Timeout:   10 * time.Second,
			Transport: &http.Transport{Proxy: nil},
		},
	}
}

// WaitDeclared waits until the set names a peer, until the limit or until ctx
// ends. Off the platform there is nothing to wait for.
func (d *DepSet) WaitDeclared(ctx context.Context, limit time.Duration) {
	ctx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	t := time.NewTicker(100 * time.Millisecond)
	defer t.Stop()
	for d.onPlatform() && !d.Enabled() {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// Enabled reports whether a non-empty dependency set is loaded, for display.
// It decides nothing: Ready and VerifyPeer do.
func (d *DepSet) Enabled() bool {
	d.mu.RLock()
	defer d.mu.RUnlock()
	return d.loaded && len(d.set.Entries) > 0
}

// Set returns a copy of the current set.
func (d *DepSet) Set() rc.DependencySet {
	d.mu.RLock()
	defer d.mu.RUnlock()
	out := rc.DependencySet{Entries: make([]rc.DependencyEntry, len(d.set.Entries))}
	copy(out.Entries, d.set.Entries)
	return out
}

// PinnedMeasurement is one attested measurement of a pinned peer, flattened
// for the browser attestation panel (TDX MRTD or SGX MRENCLAVE).
type PinnedMeasurement struct {
	MRTD      string `json:"mrtd,omitempty"`
	MRENCLAVE string `json:"mrenclave,omitempty"`
}

// PinnedPeer is one entry of the attested dependency set as shown to the user:
// the app id, its pinned code hash (OID 3.2), and its measurements. The agent
// loop dials each of these over mutual RA-TLS and refuses any peer that does
// not match (fail-closed).
type PinnedPeer struct {
	AppID        string              `json:"app_id"`
	CodeHash     string              `json:"code_hash,omitempty"`
	Measurements []PinnedMeasurement `json:"measurements,omitempty"`
}

// Pinned returns the current dependency set as a browser-facing summary. Empty
// when no set is loaded (off platform, or before the first refresh).
func (d *DepSet) Pinned() []PinnedPeer {
	d.mu.RLock()
	defer d.mu.RUnlock()
	out := make([]PinnedPeer, 0, len(d.set.Entries))
	for _, e := range d.set.Entries {
		p := PinnedPeer{AppID: e.AppID}
		for _, o := range e.RequiredOids {
			if o.OID == rc.OidWorkloadCodeHash {
				p.CodeHash = base64.StdEncoding.EncodeToString(o.ExpectedValue)
			}
		}
		for _, m := range e.Measurements {
			pm := PinnedMeasurement{}
			if m.TDX != nil {
				pm.MRTD = m.TDX.MRTD
			}
			if m.SGX != "" {
				pm.MRENCLAVE = m.SGX
			}
			if pm.MRTD != "" || pm.MRENCLAVE != "" {
				p.Measurements = append(p.Measurements, pm)
			}
		}
		out = append(out, p)
	}
	return out
}

// Fold returns the identity fold of the current set: the value that
// distinguishes this tool surface from any other, surfaced in the
// reproducibility block so a response is attributable to the dependency set
// that served it even away from the certificate.
func (d *DepSet) Fold() string {
	d.mu.RLock()
	defer d.mu.RUnlock()
	if !d.loaded || len(d.set.Entries) == 0 {
		return ""
	}
	return rc.FoldIdentityHex(nil, nil, d.set)
}

// Refresh re-reads the set from the local enclave manager. Safe to call
// often; it is a loopback request. A failure leaves the previous set in
// place (a transient manager blip must not silently unpin our tools).
func (d *DepSet) Refresh() error {
	if !d.onPlatform() {
		return nil // nothing to read
	}
	if d.managerURL == "" || d.container == "" || d.token == "" {
		return errors.New("dependency set: the platform's variables (manager URL, container name, container token) are only set in part")
	}
	url := fmt.Sprintf("%s/api/v1/containers/%s/dependencies", d.managerURL, d.container)
	req, err := http.NewRequest(http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+d.token)
	resp, err := d.client.Do(req)
	if err != nil {
		return fmt.Errorf("dependency set: %w", err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return fmt.Errorf("dependency set: read: %w", err)
	}
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("dependency set: manager returned HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	var payload struct {
		Dependencies *rc.DependencySet `json:"dependencies"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return fmt.Errorf("dependency set: parse: %w", err)
	}
	next := rc.DependencySet{}
	if payload.Dependencies != nil {
		next = *payload.Dependencies
	}

	d.mu.Lock()
	prevFold, prevLoaded := "", d.loaded
	if prevLoaded && len(d.set.Entries) > 0 {
		prevFold = rc.FoldIdentityHex(nil, nil, d.set)
	}
	d.loaded = true
	d.fetched = time.Now()
	d.set = next
	nextFold := ""
	if len(next.Entries) > 0 {
		nextFold = rc.FoldIdentityHex(nil, nil, next)
	}
	d.mu.Unlock()

	// Audit line on every CHANGE of the declared surface: an operator
	// sign-off re-mints our certificate and swaps what this enclave will
	// talk to, so the container log should say so — with the fold that ends
	// up in each response's reproducibility block.
	if !prevLoaded {
		log.Printf("[egress-proxy deps] runtime dependency set loaded: %d entries (fold=%s)", len(next.Entries), orNone(nextFold))
		if d.OnChange != nil {
			d.OnChange()
		}
	} else if prevFold != nextFold {
		log.Printf("[egress-proxy deps] declared dependency set CHANGED: %d entries, fold %s -> %s",
			len(next.Entries), orNone(prevFold), orNone(nextFold))
		if d.OnChange != nil {
			d.OnChange()
		}
	}
	return nil
}

func orNone(s string) string {
	if s == "" {
		return "(none)"
	}
	return s
}

// While nothing is loaded every attested call is refused, so the load is
// retried at once; an empty set is read again soon, as a runtime that has just
// restarted may not have been given the app's set yet.
const (
	firstLoadRetry = time.Second
	emptySetRetry  = 5 * time.Second
	failureLogGap  = 30 * time.Second
)

// Start loads the set and refreshes it on an interval, so an
// operator-approved change (a re-mint on the running container) takes effect
// without a restart — the same latency the serving certificate has.
func (d *DepSet) Start(interval time.Duration) {
	if interval <= 0 {
		interval = time.Minute
	}
	if !d.onPlatform() {
		return
	}
	var logged time.Time
	refresh := func() {
		err := d.Refresh()
		if err == nil {
			return
		}
		if d.Ready() == nil {
			log.Printf("[egress-proxy deps] dependency-set refresh failed (keeping the previous set): %v", err)
		} else if time.Since(logged) >= failureLogGap {
			logged = time.Now()
			log.Printf("[egress-proxy deps] dependency set not loaded, every attested call is refused until it is: %v", err)
		}
	}
	refresh()
	go func() {
		for {
			time.Sleep(d.nextRefresh(interval))
			refresh()
		}
	}()
}

// nextRefresh is the wait before the set is read again.
func (d *DepSet) nextRefresh(interval time.Duration) time.Duration {
	switch {
	case d.Ready() != nil:
		return min(interval, firstLoadRetry)
	case !d.Enabled():
		return min(interval, emptySetRetry)
	default:
		return interval
	}
}

// VerifyPeer enforces the declared set against an attested peer.
//
// Two legitimate pin sources exist and this is the single gate for both:
//   - PLATFORM tools (the fleet's defaults) are declared in the 6.1 set and
//     must match their entry: measured identity any-of + required OIDs.
//   - USER tools arrive through a signed per-request grant and are
//     deliberately NOT in the set (the set is per-app and durable; user
//     tools are per-user and per-session). They are pinned by the grant's
//     expected digest, which the caller enforces separately — so pass them
//     through here, signalled by grantPinned.
//
// A peer that is NEITHER declared NOR grant-pinned is refused. That is the
// point of the sign-off flow: a tool the catalogue starts advertising, on a
// host nobody approved, cannot receive tool data.
//
// Before the first load every peer is refused, and with an empty set every
// peer without a grant. Off the platform it accepts: there is no set.
func (d *DepSet) VerifyPeer(peer rc.CertInfo, tee rc.TeeType, grantPinned bool) error {
	if !d.onPlatform() {
		return nil
	}
	if err := d.Ready(); err != nil {
		return err
	}
	appID := rc.AppIDFromCert(peer)
	set := d.Set()
	for _, e := range set.Entries {
		if e.AppID == appID && appID != "" {
			// The TEE type is the one the dependency declares, never the one
			// the peer's evidence names: a peer cannot choose which kind of
			// measurement it is checked against.
			want, err := declaredTEE(e)
			if err != nil {
				return fmt.Errorf("dependency %s: %w (fail closed)", appID, err)
			}
			if tee != want {
				return fmt.Errorf("peer app-id %s presented %s evidence but is declared as %s (fail closed)", appID, tee, want)
			}
			return rc.MatchDependency(peer, want, e)
		}
	}
	if grantPinned {
		return nil // user tool: the grant's expected digest is its pin
	}
	return fmt.Errorf("peer app-id %s is not a declared dependency of this enclave and carries no tool grant (fail closed)", orUnknownAppID(appID))
}

// declaredTEE is the TEE type a dependency entry pins: every measurement in
// its any-of set must be of the same kind.
func declaredTEE(e rc.DependencyEntry) (rc.TeeType, error) {
	var tee rc.TeeType
	for i, m := range e.Measurements {
		var t rc.TeeType
		switch {
		case m.TDX != nil && m.SGX == "":
			t = rc.TeeTypeTDX
		case m.TDX == nil && m.SGX != "":
			t = rc.TeeTypeSGX
		default:
			return tee, fmt.Errorf("measurement %d declares neither or both of SGX and TDX", i)
		}
		if i > 0 && t != tee {
			return tee, errors.New("measurements mix SGX and TDX")
		}
		tee = t
	}
	if len(e.Measurements) == 0 {
		return tee, errors.New("no measurements declared")
	}
	return tee, nil
}

func orUnknownAppID(s string) string {
	if s == "" {
		return "(absent)"
	}
	return s
}
