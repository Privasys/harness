// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

// egress-proxy is the attested egress leg of the harness app: a localhost
// listener through which every outbound attested call — Confidential AI
// inference, tool apps — must pass. It terminates plain HTTP from the dsh
// plugins and dials the peer over mutual RA-TLS (challenge extension via the
// Privasys Go fork), enforcing the app's declared dependency set (OID
// 65230.7.1) fail-closed.
//
// Design rule (D2): attestation authority never lives in Node. The dsh-side
// plugins route through this proxy and render its verdicts; they cannot
// weaken them.
//
// Routes:
//
//	GET  /healthz                 liveness + current dependency fold
//	ANY  /model/<path>            -> https://$HARNESS_MODEL_HOST/<path>
//	ANY  /tool/{name}/<path>      -> https://<host from $HARNESS_TOOL_HOSTS>/<path>
//
// Every upstream dial is attested per request (fresh challenge nonce, quote
// verification, declared-dependency gate, mutual client cert when the callee
// asks). A peer that is not in the 6.1 set is refused — the WS1 posture has
// no tool-grant passthrough yet (grantPinned is always false); per-session
// user tools arrive with WS2.
//
// Build: upstream Go (RA-TLS v2 needs no patched TLS stack).
package main

import (
	"enclave-os-mini/clients/go/spend"

	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	neturl "net/url"
	"os"
	"strings"
	"time"

	"github.com/Privasys/attested-harness/proxy/internal/attested"
	"github.com/Privasys/attested-harness/proxy/internal/capability"
	"github.com/Privasys/attested-harness/proxy/internal/policy"
)

// splitList parses a comma-separated environment list, dropping blanks.
func splitList(v string) []string {
	var out []string
	for _, s := range strings.Split(v, ",") {
		if s = strings.TrimSpace(s); s != "" {
			out = append(out, s)
		}
	}
	return out
}

type config struct {
	// listenAddr is the loopback address the dsh plugins call.
	listenAddr string
	// modelHost is the Confidential AI hostname behind /model/*.
	modelHost string
	// toolHosts maps a tool name (the /tool/{name}/ segment) to its
	// hostname. WS1: static from HARNESS_TOOL_HOSTS
	// ("drive=privasys-drive.apps.privasys.org,web_search=...");
	// WS2 replaces this with the fleet tool-spec.
	toolHosts map[string]string
	// onPlatform is true when the enclave manager is reachable
	// (PRIVASYS_MANAGER_URL set): the proxy then has an attested client
	// identity and dials peers with it, so CAI authenticates the harness as
	// an attested APP (X-Privasys-Peer-*) and the dsh-supplied bearer is
	// dropped. Off platform (dev) the bearer is the only credential and is
	// forwarded unchanged.
	onPlatform bool
	// ingressListen ($PORT via INGRESS_LISTEN) is the platform-facing port
	// the Go proxy fronts so health passes instantly while dsh boots;
	// dshUpstream is the loopback dsh web server it reverse-proxies to. Both
	// empty off platform (dev drives dsh directly).
	ingressListen string
	dshUpstream   string
	// forwardListen is the governed fast path for non-attested egress: the
	// address exported as HTTP_PROXY/HTTPS_PROXY into the agent's shell
	// tools. See forward.go for why interposition beats prohibition here.
	forwardListen string
}

func loadConfig() config {
	c := config{
		listenAddr:    envOr("EGRESS_PROXY_LISTEN", "127.0.0.1:9411"),
		modelHost:     os.Getenv("HARNESS_MODEL_HOST"),
		toolHosts:     map[string]string{},
		onPlatform:    os.Getenv("PRIVASYS_MANAGER_URL") != "",
		ingressListen: os.Getenv("INGRESS_LISTEN"),
		dshUpstream:   os.Getenv("DSH_UPSTREAM"),
		forwardListen: envOr("EGRESS_FORWARD_LISTEN", "127.0.0.1:9412"),
	}
	for _, kv := range strings.Split(os.Getenv("HARNESS_TOOL_HOSTS"), ",") {
		if name, host, ok := strings.Cut(strings.TrimSpace(kv), "="); ok && name != "" && host != "" {
			c.toolHosts[name] = host
		}
	}
	return c
}

func envOr(k, d string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return d
}

// forward re-issues the inbound request against https://<host><path> over the
// attested client and streams the response back. The upstream transport does
// the whole trust dance; this function only rewrites the target.
func forward(w http.ResponseWriter, r *http.Request, client *http.Client, host, path string, repro bool) {
	if path == "" || path[0] != '/' {
		path = "/" + path
	}
	url := "https://" + host + path
	if r.URL.RawQuery != "" {
		url += "?" + r.URL.RawQuery
	}
	req, err := http.NewRequestWithContext(r.Context(), r.Method, url, r.Body)
	if err != nil {
		http.Error(w, fmt.Sprintf(`{"error":"egress-proxy: build request: %v"}`, err), http.StatusBadGateway)
		return
	}
	req.Header = r.Header.Clone()
	if forwardableAuthorization(r) == "" {
		req.Header.Del("Authorization") // a worker's bearer never leaves this proxy
	}
	dropWorkerAPIKey(req.Header) // nor does it as an x-api-key (subject.go)
	// A body the proxy rewrote (sampling.go) or one dsh sent with a known
	// length travels with that length; only an unknown length is chunked.
	req.ContentLength = r.ContentLength
	// The plugin-to-proxy hop is loopback: upstream compression only turns
	// the SSE stream into opaque bytes the repro scanner (and any future
	// in-proxy policy) cannot read. Plaintext end-to-end.
	req.Header.Del("Accept-Encoding")
	req.Host = host
	if repro {
		injectReproOptIn(req)
	}
	resp, err := client.Do(req)
	if err != nil {
		// Attestation refusals land here: surface the exact verdict to the
		// plugin so the session log records WHY the leg was refused — AND log
		// it. Without this line a refused dial is completely silent on the
		// server: the caller sees only its own generic "HTTP 502" (dsh prints
		// the status, never our body), and the success path's "model leg"
		// line never runs, so the logs look like no request happened at all.
		// That combination cost a full day's debugging on 2026-09-05.
		log.Printf("[egress-proxy] %s leg REFUSED: %s %s -> %v",
			map[bool]string{true: "model", false: "tool"}[repro], r.Method, host, err)
		if repro {
			// The model leg's body reaches the person in the chat: shape it
			// so dsh shows OUR verdict, not its provider's generic line
			// (modelerror.go).
			writeJSONBytes(w, http.StatusBadGateway, refusedModelLegBody(err))
			return
		}
		http.Error(w, fmt.Sprintf(`{"error":"egress-proxy: %v"}`, err), http.StatusBadGateway)
		return
	}
	defer resp.Body.Close()
	body := resp.Body
	rewritten := false
	if repro && resp.StatusCode >= 400 {
		// A refused model leg used to log its status alone, and dsh shows
		// the user a generic "API key is invalid" for any 4xx, so the
		// callee's reason was visible nowhere. Errors are small JSON
		// bodies, never streams: read, log, and pass along, in the one
		// shape dsh renders verbatim (modelerror.go).
		peek, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
		log.Printf("[egress-proxy] model leg: %s %s -> %d %s: %s", r.Method, path, resp.StatusCode,
			resp.Header.Get("Content-Type"), truncate(peek, 300))
		peek, rewritten = normaliseModelError(resp.StatusCode, peek)
		if resp.StatusCode == http.StatusPaymentRequired && modelPaymentRefused != nil {
			// An unattended run must not go on against an account that
			// says no: the routine engine pauses the holder's agents when
			// the refused session is a run's (routines.go).
			modelPaymentRefused(subjectOfEgress(r), strings.TrimSpace(r.Header.Get(sessionHeader)))
		}
		if resp.StatusCode == http.StatusPaymentRequired && spendConsentMissing(subjectOfEgress(r)) {
			// The leg went out unnamed because the holder never allowed
			// this harness to spend: say that, and what to do, instead of
			// the callee's "no billing account".
			peek, rewritten = spendConsentBody(), true
		}
		body = io.NopCloser(bytes.NewReader(peek))
	} else if repro {
		log.Printf("[egress-proxy] model leg: %s %s -> %d %s", r.Method, path, resp.StatusCode, resp.Header.Get("Content-Type"))
	} else if resp.StatusCode >= 400 {
		// Tool legs were silent unless the DIAL was refused, so a shim that
		// connected and then got a 401 mounted an EMPTY tool set and the agent
		// simply reported having no such tool — indistinguishable, from the
		// outside, from a tool that was never configured. Name the status.
		log.Printf("[egress-proxy] tool leg: %s %s%s -> %d (the tool will mount with no capabilities)",
			r.Method, host, path, resp.StatusCode)
	}
	if repro && strings.HasPrefix(resp.Header.Get("Content-Type"), "text/event-stream") {
		body = newReproScanBody(resp.Body, modelCallOf(r))
	}
	for k, vs := range resp.Header {
		if rewritten && (k == "Content-Length" || k == "Content-Type") {
			continue // the body served is not the one upstream described
		}
		for _, v := range vs {
			w.Header().Add(k, v)
		}
	}
	if rewritten {
		w.Header().Set("Content-Type", "application/json")
	}
	w.WriteHeader(resp.StatusCode)
	// Flush per read so SSE deltas reach the plugin as they arrive instead
	// of buffering into one burst at stream end.
	if f, ok := w.(http.Flusher); ok {
		buf := make([]byte, 32<<10)
		for {
			n, rerr := body.Read(buf)
			if n > 0 {
				w.Write(buf[:n])
				f.Flush()
			}
			if rerr != nil {
				return
			}
		}
	}
	io.Copy(w, body)
}

func main() {
	cfg := loadConfig()

	// Spend tokens: the key that names the paying user on every attested
	// leg, published at the well-known path on the ingress port.
	initSpendSigner(cfg.onPlatform)

	// The declared dependency set is the proxy's routing authority: refresh
	// it from the enclave manager for the life of the process. On the
	// platform no attested peer is called before it has loaded, and only the
	// declared ones after. Off the platform there is none and every attested
	// dial relies on quote verification alone (local development only).
	deps := attested.NewDepSet()

	transport := attested.NewRATLSTransport()
	transport.Deps = deps
	// A dependency-set change evicts pooled verified connections: the next
	// dial re-runs the gate against the new set.
	deps.OnChange = transport.CloseIdleConnections
	deps.Start(time.Minute)
	waitDeclared = func(ctx context.Context) { deps.WaitDeclared(ctx, declaredWait) }
	client := &http.Client{Transport: transport, Timeout: 5 * time.Minute}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprintf(w, `{"status":"ok","component":"egress-proxy","dependency_fold":%q}`+"\n", deps.Fold())
	})
	mux.HandleFunc("/model/", func(w http.ResponseWriter, r *http.Request) {
		if cfg.modelHost == "" {
			http.Error(w, `{"error":"egress-proxy: HARNESS_MODEL_HOST not configured"}`, http.StatusNotImplemented)
			return
		}
		// On-platform: drop dsh's Authorization bearer so CAI authenticates
		// the harness as an attested app (mutual RA-TLS peer identity), not a
		// token. Off platform the bearer is the only credential — keep it.
		//
		// The acting user pays for inference (decision 2026-09-08): the same
		// relay-asserted subject the tool leg stamps is named here too, so
		// CAI meters the turn to the user's own account instead of the
		// harness app's. The header is set only from the measured binding —
		// any value dsh or the model supplied is discarded first.
		r.Header.Del("X-Privasys-On-Behalf-Of")
		// Attributed BEFORE the bearer is dropped: in the per-user layout the
		// bearer is the worker's own token and the only thing that names it.
		sub := subjectOfEgress(r)
		if cfg.onPlatform {
			// On the platform the credential is the attested identity and the
			// spend token below; nothing dsh sends as a key travels, whichever
			// header its model adapter puts it in.
			r.Header.Del("Authorization")
			r.Header.Del("X-Api-Key")
			// The spend token + proof name the payer to CAI's runtime
			// (spendtoken.go). Without one the turn is not sent.
			// The proof's audience is the request's Host, and here that is
			// still this proxy's loopback listener (dsh dialled 127.0.0.1):
			// name the callee first, or CAI's runtime refuses the proof as
			// "audience is not this host" and dsh shows "API key is
			// invalid" (found 2026-09-09; forward() sets the same Host).
			r.Host = cfg.modelHost
			if refuseWhileLocked(w, sub) {
				return
			}
			if err := decorateSpend(r, sub); err != nil {
				refuseUnpaidModelLeg(w, r, sub, err)
				return
			}
		} else if forwardableAuthorization(r) == "" {
			r.Header.Del("Authorization") // a worker's bearer never leaves this proxy
		}
		// The user's sampling pins and any armed replay ride the request
		// (sampling.go); the call record they produce annotates the
		// reproducibility trailer on the way back.
		r = prepareModelCall(r, sampling, sub)
		forward(w, r, client, cfg.modelHost, strings.TrimPrefix(r.URL.Path, "/model"), true)
	})
	// dsh's time-context plugin asks, before each step, whether an armed
	// replay pins the time text of that step (sampling.go); the worker is
	// named by its own bearer, so it can only read its own user's plans.
	mux.HandleFunc("GET /privasys/replay/time-context", func(w http.ResponseWriter, r *http.Request) {
		sub := subjectOfEgress(r)
		if sub == "" {
			http.Error(w, `{"error":"egress-proxy: no subject"}`, http.StatusUnauthorized)
			return
		}
		text, pinned := sampling.peekReplayTimeContext(sub, strings.TrimSpace(r.URL.Query().Get("session")))
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"pinned": pinned, "text": text})
	})
	mux.HandleFunc("/tool/", func(w http.ResponseWriter, r *http.Request) {
		rest := strings.TrimPrefix(r.URL.Path, "/tool/")
		name, path, _ := strings.Cut(rest, "/")
		// The harness's own access server (access.go) has no upstream: it
		// reports and requests the user's approvals through the runtime.
		if name == accessServerName && path == "mcp" {
			accessShim(w, r)
			return
		}
		// And its agents server (agents.go): the holder's agents, written
		// into their Drive by the chat and mirrored back as workspaces.
		if name == agentsServerName && path == "mcp" {
			agentsShim(w, r)
			return
		}
		host := cfg.toolHosts[name]
		if host == "" {
			http.Error(w, fmt.Sprintf(`{"error":"egress-proxy: unknown tool %q"}`, name), http.StatusNotFound)
			return
		}
		// /tool/{name}/mcp speaks MCP (Streamable HTTP) so dsh's stock
		// mcp-client mounts the tool app by configuration alone; any other
		// path forwards verbatim for direct callers.
		if path == "mcp" {
			mcpShim(w, r, client, name, host)
			return
		}
		forward(w, r, client, host, "/"+path, false)
	})
	// Anything else is a routing bug in the caller, never a passthrough.
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, `{"error":"egress-proxy: unrouted path; only /model/* and /tool/{name}/* egress"}`, http.StatusNotFound)
	})

	log.Printf("[egress-proxy] listening on %s (model=%s tools=%d on_platform=%v deps_enabled=%v)",
		cfg.listenAddr, cfg.modelHost, len(cfg.toolHosts), cfg.onPlatform, deps.Enabled())

	// The policy object this proxy enforces: the service ceiling, narrowed at
	// each request by the acting tenant's own policy. A deployment that has
	// never been handed a document bootstraps its ceiling from the measured
	// image environment, so a harness predating this work behaves exactly as
	// its image says rather than failing closed on an absent file.
	store := policy.NewStore(envOr("HARNESS_POLICY_DIR", "/run/privasys-policy"))
	stamp := newStamper()
	store.OnCeilingChange = stamp.Stamp
	ceiling, err := store.LoadCeiling(
		envOr("HARNESS_CEILING_FILE", "/app/ceiling.json"),
		policy.Mode(envOr("HARNESS_EGRESS_MODE", string(policy.ModeTeeOnly))),
		splitList(os.Getenv("HARNESS_EGRESS_ALLOWLIST")),
		os.Getenv("HARNESS_APP_ID"),
	)
	if err != nil {
		// A ceiling that exists but cannot be parsed is fatal. Falling back to
		// the image default would turn a corrupt file into a WIDENING, which
		// is the one failure mode a policy engine must never have.
		log.Fatalf("[policy] %v", err)
	}
	stamp.Stamp(ceiling)

	// Storage consent is brokered by the enclave runtime (P2 of the
	// drive-as-remote-disk plan): it holds this app's sealed binding key,
	// keeps the pending ask, pushes the holder's wallet and answers the
	// wallet's attested fetch on this hostname. The resource name must match
	// the `resources` entry in the measured manifest (Dockerfile LABEL).
	// One broker per declared resource (resources.go): the deployment's
	// manifest, read back from the environment. The storage folder's broker
	// is also the mirror's.
	broker, legs := resourceLegsFor(declaredResources(), envOr("HARNESS_STORAGE_RESOURCE", "storage"))
	// Drive knowledge through the holder's files.ai grant, when declared.
	setAIGrant(legs, cfg.toolHosts["drive"])
	if !broker.Enabled() {
		log.Printf("[capability] no runtime broker in the environment: consent and persistence are unavailable off-platform")
	} else {
		log.Printf("[capability] declared resources: %s", resourceNames(legs))
	}
	// The storage leg rides the ATTESTED client (same transport as the tool
	// shims): Drive matches the verified peer app id against the grant subject,
	// and an unattested connection would silently get the weaker key-only check.
	registerStorageAPI(mux, broker, client, cfg.toolHosts["drive"])
	// The same declared resources, offered to the agent through the access
	// server (access.go): it reports what the user approved and asks their
	// wallet for more, so a missing approval is raised in the conversation.
	// The browser endpoints for them are mounted ON THE INGRESS (serveIngress),
	// because consent is a person's gesture over the sealed session, not
	// something the agent's loopback plugins reach.
	setAccessLegs(legs...)
	// A tenant's policy is their data too: it lives in their Drive folder,
	// never on this volume (D6'). In memory until they connect one.
	tenantDocs := newDriveTenantBackend(broker, client, cfg.toolHosts["drive"])
	store.SetTenantBackend(tenantDocs)
	// Per-workspace Drive knowledge (knowledge.go): the same per-user
	// document storage, a second file, enforced on the tool leg.
	knowledge = newKnowledgeStore(tenantDocs, client, cfg.toolHosts["drive"])
	// What the assistant calls each user (profile.go): a third file there.
	profiles = newProfileStore(tenantDocs)
	// Standing consent to per-call tool fees comes from that same document;
	// the meter turns it into the byte-exact header and keeps the running
	// total the per-session figure bounds.
	meter := installSpendMeter(store)

	// Carry the holder's data out to their Drive: session logs mirrored one
	// file per file, the working tree as a content-addressed snapshot. dsh
	// keeps its own JSONL store exactly as upstream wrote it. Both roots are
	// tmpfs: the enclave holds no durable user data, so this is not a backup,
	// it is where the data actually lives.
	capability.SetSubjectSource(currentSubject)
	syncer := capability.NewSyncer(broker, client, cfg.toolHosts["drive"], os.Getenv("HARNESS_APP_ID"),
		envOr("HARNESS_SESSION_ROOT", "/dev/shm/privasys-sessions"),
		envOr("HARNESS_WORKSPACE_ROOT", "/dev/shm/privasys-workspace"))
	// One dsh per user (WS5): this process supervises the workers, and each
	// worker gets its own mirror, restored before its dsh starts. The
	// process-wide syncer above then serves only the legacy single-user
	// layout, where the entrypoint runs one dsh for whoever signs in.
	var mgr *WorkerManager
	if workersEnabled() {
		mgr = newWorkerManager(cfg, broker, client)
		workerOf = mgr.Get
		holderStateOf = func(sub string) string {
			if w := mgr.Get(sub); w != nil {
				return w.HolderState()
			}
			return ""
		}
		mgr.holders = holderBroker(declaredResources(), legs)
		if mgr.holders != nil {
			log.Printf("[workers] holder folders declared as %q: a worker's roots are the holder's folder when the runtime opens it", mgr.holders.Resource())
		}
		workerMgr = mgr
		mgr.Ensure(systemSubject)
		go mgr.Reap(context.Background())
		syncer.SetReady()
		log.Printf("[workers] per-user dsh workers enabled (uids=%v idle=%s)", mgr.useUIDs, mgr.idle)
		// Unattended runs of the holders' agents (routines.go): the proxy
		// owns the clock and holds each agent's change feed on whichever
		// mounted tool serves it; a run is a session dispatched into the
		// worker through its routines door.
		routines := newRoutineEngine(mgr, client, cfg.toolHosts)
		routineEng = routines
		// A feed that needs the holder is put to their device once, for the
		// resource the tool's attested app serves (resources.go), and held
		// until the runtime's stream reports their answer.
		peerAppIDOf = transport.PeerAppID
		routines.resourceFor = func(sub, tool string) string {
			return resourceForTool(sub, tool, cfg.toolHosts[tool])
		}
		routines.askHolder = func(sub, resource string) error {
			for _, l := range legs {
				if l.name == resource {
					_, err := l.broker.Request(sub, true)
					return err
				}
			}
			return fmt.Errorf("no declared resource %q", resource)
		}
		// What unattended runs may cost the holder: a count per agent and
		// UTC day from their policy, and a full stop when the model service
		// refuses a run for payment.
		routines.runsPerDay = func(sub string) uint64 { return store.Effective(sub).RoutineRunsPerDay() }
		routines.sessionCwd = func(sub, session string) string {
			w := mgr.Get(sub)
			if w == nil {
				return ""
			}
			return capability.SessionCwd(w.Sessions, session)
		}
		routines.pauser = func(sub string) func(name, why string, at time.Time) error {
			if w := mgr.Get(sub); w != nil {
				if s := w.Syncer(); s != nil {
					return s.PauseAgent
				}
			}
			return nil
		}
		modelPaymentRefused = routines.paymentRefused
		routines.Start(context.Background())
		// The runtime's record of approved holders re-arms their routines at
		// boot, and its event stream keeps every status current (events.go).
		go func() { time.Sleep(3 * time.Second); rearmRoutines(broker, mgr) }()
	} else {
		syncer.LoadState()
		// This enclave remembers nobody across restarts, so the holder's Drive
		// data comes back at their first request, not at boot. dsh lists its
		// workspaces once at start, so sessions restored after that show on
		// its next start; the per-user layout above restores before each
		// worker's dsh starts and has no such gap.
		onFirstSubject = func(sub string) {
			if n, err := syncer.RestoreFor(sub); err != nil {
				log.Printf("[sync] restore for %.8s…: %v", sub, err)
			} else if n > 0 {
				log.Printf("[sync] restore for %.8s…: %d file(s)", sub, n)
			}
		}
		syncer.SetReady()
		// 15s, not a minute. The session root is MEMORY: anything not yet
		// mirrored is lost if the container dies, so the interval IS the
		// exposure window. Uploads are content-addressed, so a quiet harness
		// still sends nothing — the cost of the shorter tick is a walk.
		syncer.Start(15 * time.Second)
	}
	registerSyncAPI(mux, syncer)

	// The governed fast path for everything that is not an attested peer
	// call. Started before ingress so the shell's HTTP_PROXY is answerable
	// from the moment dsh accepts a turn.
	if cfg.forwardListen != "" {
		go serveForward(cfg.forwardListen, store)
	}

	// Ingress front (INGRESS_LISTEN, the platform-allocated $PORT): the Go
	// proxy owns $PORT from second one so the platform health check passes
	// immediately while dsh (heavy, ~40s boot) comes up behind it — the same
	// pattern confidential-ai uses (Go front on $PORT, 503 until the backend
	// is ready). /healthz answers instantly; everything else reverse-proxies
	// to dsh on the loopback upstream, 503 until dsh is listening. Putting
	// ingress here too means the measured Go layer owns every network edge.
	if cfg.ingressListen != "" && (cfg.dshUpstream != "" || mgr != nil) {
		go serveIngress(cfg, deps, store, stamp, broker, legs, syncer, meter, mgr)
	}

	if err := http.ListenAndServe(cfg.listenAddr, mux); err != nil {
		log.Fatalf("[egress-proxy] listen: %v", err)
	}
}

// serveIngress fronts the platform port: instant health, the browser
// attestation summary, and a reverse-proxy to dsh once it is up.
// upstreamKey carries the per-request dsh upstream (a worker's loopback
// port) from the routing handler to the reverse proxy's director.
type upstreamKey struct{}

// ingressTokenKey carries the chosen worker's ingress token alongside.
type ingressTokenKey struct{}

// isLoopbackPeer reports whether a connection came from inside this
// container's network namespace rather than from the enclave manager.
func isLoopbackPeer(remoteAddr string) bool {
	host, _, err := net.SplitHostPort(remoteAddr)
	if err != nil {
		host = remoteAddr
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func serveIngress(cfg config, deps *attested.DepSet, store *policy.Store, stamp *stamper, broker *capability.Broker, legs []resourceLeg, syncer *capability.Syncer, meter *spendMeter, mgr *WorkerManager) {
	listen, upstream := cfg.ingressListen, cfg.dshUpstream
	var target *neturl.URL
	if upstream != "" {
		var err error
		if target, err = neturl.Parse(upstream); err != nil {
			log.Fatalf("[ingress] bad DSH_UPSTREAM %q: %v", upstream, err)
		}
	} else {
		// Per-user layout: the worker chosen per request supplies the host.
		target, _ = neturl.Parse("http://127.0.0.1:0")
	}
	rp := httputil.NewSingleHostReverseProxy(target)
	// dsh guards /api with a DNS-rebinding + cross-site fence
	// (api-request-trust.ts): the Host header must be loopback or a
	// --trusted-host; a `sec-fetch-site: cross-site` marker is refused
	// outright; and any browser Origin must equal the Host authority. That
	// fence assumes a browser talking DIRECTLY to a local dsh over plain HTTP.
	// Our topology is different: the browser's sealed frames originate in the
	// Privasys IdP iframe (privasys.id) — a DIFFERENT origin from the app host
	// — so they carry `origin: https://privasys.id` and
	// `sec-fetch-site: cross-site`, both of which trip the fence (verified:
	// dsh returns 403 for either, and 200 once they are absent). The fence is
	// redundant here: the manager already terminated the sealed CBOR-AES-GCM
	// channel and authenticated an attested session before this loopback hop,
	// so there is no untrusted browser and no rebinding surface left. We
	// therefore (a) pin Host to the measured public host (a declared
	// --trusted-host), and (b) strip the browser-trust markers so dsh sees a
	// clean trusted-host, non-browser request — exactly the shape the fence
	// documents as allowed for remote/non-browser clients. The egress-proxy
	// runs inside the enclave TCB, so this rewrite is inside the trust
	// boundary, not a bypass of it.
	// Flush every write straight through: the /api/events.* SSE downlinks must
	// reach the sealing manager frame-by-frame, not buffered into a burst.
	rp.FlushInterval = -1
	publicHost := os.Getenv("HARNESS_PUBLIC_HOST")
	// Page loads on the platform hostname move to the direct domain, when
	// this deployment has one (uiorigin.go).
	ui := loadUIOrigin(log.Printf)
	if ui.origin != "" {
		log.Printf("[ingress] pages on the platform hostname redirect to %s", ui.origin)
	}
	baseDirector := rp.Director
	rp.Director = func(req *http.Request) {
		baseDirector(req)
		// Per-user layout: the routing handler chose the worker for this
		// request and left its upstream on the context.
		if u, ok := req.Context().Value(upstreamKey{}).(*neturl.URL); ok && u != nil {
			req.URL.Scheme = u.Scheme
			req.URL.Host = u.Host
		}
		// Every worker's dsh answers only requests carrying the token this
		// process minted for it (DSH_INGRESS_TOKEN in its environment). Its
		// loopback port is otherwise reachable by every process in the
		// container, including the other users' sandboxed shells.
		if tok, ok := req.Context().Value(ingressTokenKey{}).(string); ok && tok != "" {
			req.Header.Set("X-Privasys-Ingress-Token", tok)
		}
		// Bind the acting user: the sealed relay asserts the signed-in
		// subject on every unsealed request (see subject.go).
		recordSubject(req.Header.Get("X-Privasys-Sub"))
		if publicHost != "" {
			req.Host = publicHost
		}
		// Drop the cross-origin browser markers the sealed relay carries from
		// the IdP-iframe origin; without them the trusted Host alone satisfies
		// dsh's fence.
		req.Header.Del("Origin")
		req.Header.Del("Referer")
		req.Header.Del("Sec-Fetch-Site")
		req.Header.Del("Sec-Fetch-Mode")
		req.Header.Del("Sec-Fetch-Dest")
		req.Header.Del("Sec-Fetch-User")
		restoreUploadContentType(req)
	}
	rp.ErrorHandler = func(w http.ResponseWriter, _ *http.Request, err error) {
		// dsh not yet listening (still booting) — 503, so the platform's
		// health check on / can distinguish "starting" from "dead" while the
		// dedicated /healthz stays 200 to keep the container alive.
		http.Error(w, `{"status":"starting","component":"harness"}`, http.StatusServiceUnavailable)
	}
	mux := http.NewServeMux()
	// The platform container health check probes /health (mgmt
	// versions.go: http://localhost:$PORT/health) every 5s. Answer it here
	// instantly so the container stays alive while dsh boots behind the
	// proxy; /healthz is the same for anything using the conventional name.
	health := func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprintln(w, `{"status":"ok","component":"harness-ingress"}`)
	}
	mux.HandleFunc("GET /health", health)
	mux.HandleFunc("GET /healthz", health)
	// The spend-key JWKS the identity provider fetches from this origin
	// before issuing a spend token to this harness (spendtoken.go). Public,
	// unsealed, no user data: one P-256 public key.
	mux.HandleFunc("GET "+spend.WellKnownPath, func(w http.ResponseWriter, r *http.Request) {
		if spendSigner == nil {
			http.NotFound(w, r)
			return
		}
		spendSigner.ServeJWKS(w, r)
	})
	// Browser attestation summary (reached over the sealed session by the
	// Privasys shell): the harness's own identity plus the live attested
	// dependency set the agent loop is fenced to. Read-only, no secrets.
	mux.HandleFunc("GET /privasys/attestation", func(w http.ResponseWriter, _ *http.Request) {
		resp := map[string]any{
			"app": map[string]any{
				"public_host":  os.Getenv("HARNESS_PUBLIC_HOST"),
				"tee":          "Intel TDX",
				"image_digest": os.Getenv("PRIVASYS_IMAGE_DIGEST"),
				"app_id":       os.Getenv("HARNESS_APP_ID"),
			},
			"deps_enabled":    deps.Enabled(),
			"dependency_fold": deps.Fold(),
			"dependencies":    deps.Pinned(),
			"model_host":      cfg.modelHost,
			// The app the model host proved to be, so the panel can name the
			// model among the pinned dependencies.
			"model_app_id": func() string {
				if peerAppIDOf == nil {
					return ""
				}
				return peerAppIDOf(cfg.modelHost)
			}(),
			"tool_hosts": cfg.toolHosts,
			// Each tool, the app its host proved to be on the last verified
			// connection, and what the deployment calls it: what the page
			// attests a tool call against (the trajectory Attestation tab).
			"tools": attestedTools(cfg.toolHosts, peerAppIDOf),
			// The non-attested egress posture. The panel must show this
			// beside the attested set, never instead of it: what this
			// harness PERMITS and what a session actually USED are
			// different claims, and conflating them is how an honest
			// product acquires a false badge.
			//
			// This is the CEILING, which is the same for every viewer and
			// safe on an anonymous endpoint. A caller's own effective
			// policy comes from /privasys/policy, which reads the
			// relay-asserted subject.
			"egress": map[string]any{
				"mode":      string(store.Ceiling().Egress.Mode),
				"allowlist": store.Ceiling().Egress.Allowlist,
			},
			"policy": map[string]any{
				"ceiling_digest": store.Ceiling().Digest(),
				"digest_oid":     OIDPolicyDigest,
			},
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(resp)
	})
	// The verification API: how a user checks which policy this enclave is
	// applying to them, and how a third party checks the product's posture.
	registerPolicyAPI(mux, store, stamp)
	// Every declared resource, under one generic pair of paths. Storage keeps
	// its own unprefixed endpoints below as well, because its answer is
	// Drive-shaped (a folder, a path, a withdrawal the mirror noticed).
	registerResourceCapabilityAPI(mux, legs...)
	withdrawnFor := func(sub string) bool {
		if mgr != nil {
			if w := mgr.Get(sub); w != nil {
				if s := w.Syncer(); s != nil {
					return s.AccessWithdrawn()
				}
			}
			return false
		}
		return syncer.AccessWithdrawn()
	}
	notify := newSubjectNotifier()
	if mgr != nil {
		mgr.OnChange = notify.Notify
	}
	go followRuntimeEvents(context.Background(), broker, legs, broker.Resource(), mgr, notify, routineEng)
	var holdersBroker *capability.Broker
	if mgr != nil {
		holdersBroker = mgr.holders
	}
	registerCapabilityAPI(mux, broker, holdersBroker, withdrawnFor, notify, func(sub string) string {
		if mgr == nil {
			return ""
		}
		if w := mgr.Get(sub); w != nil && w.IsReady() {
			return w.started.UTC().Format(time.RFC3339Nano)
		}
		return ""
	})
	// Where each connector stands for the holder, pushed to the composer chip
	// on every event about them (connectors_events.go).
	registerConnectorsAPI(mux, cfg.toolHosts, legs, notify)
	// The access server tells the agent the same truth the Sessions row
	// shows: the storage resource is the one the mirror exercises.
	accessWithdrawn = func(sub, resource string) bool {
		return resource == broker.Resource() && withdrawnFor(sub)
	}
	toolNames := make([]string, 0, len(cfg.toolHosts))
	for name := range cfg.toolHosts {
		toolNames = append(toolNames, name)
	}
	registerSpendAPI(mux, store, meter, toolNames)
	// Per-session sampling pins and faithful replay (sampling.go); read and
	// written by the chat UI over the sealed session, applied on the model leg.
	registerSamplingAPI(mux, sampling)
	// Per-workspace Drive knowledge (knowledge.go), read and written by the
	// workspace dialog over the sealed session.
	if knowledge != nil {
		registerKnowledgeAPI(mux, knowledge)
	}
	if profiles != nil {
		registerProfileAPI(mux, profiles)
	}
	// The agent page (agents_api.go): the holder's agents as the chat built
	// them, and the pause switch.
	registerAgentsAPI(mux)
	// What this deployment runs (composition.go), for the Attestation panel.
	registerCompositionAPI(mux)
	if mgr != nil {
		// Operators' view of the workers (no subjects, only keys).
		mux.HandleFunc("GET /privasys/workers", func(w http.ResponseWriter, _ *http.Request) {
			writeJSON(w, http.StatusOK, map[string]any{"workers": mgr.Snapshot()})
		})
		// The workers' internal routes (the routines door) are this proxy's
		// to call, never the browser's: nothing under the prefix is forwarded.
		mux.HandleFunc("/privasys/internal/", func(w http.ResponseWriter, _ *http.Request) {
			http.Error(w, "not found", http.StatusNotFound)
		})
		mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
			// The subject is the relay's assertion, and the relay reaches
			// this port from the enclave manager's address. A connection from
			// INSIDE the container (a worker's shell on loopback) is not the
			// relay, whatever header it sends: strip the claim so such a
			// caller is anonymous and can reach only the public shell.
			if isLoopbackPeer(r.RemoteAddr) {
				r.Header.Del("X-Privasys-Sub")
			}
			// Only this process adds the worker token dsh checks.
			r.Header.Del("X-Privasys-Ingress-Token")
			if ui.redirect(w, r) {
				return
			}
			sub := r.Header.Get("X-Privasys-Sub")
			var worker *Worker
			if sub == "" {
				// No signed-in subject: only the public shell and its
				// bundles, which the system worker serves. The app itself
				// is never reachable anonymously — sessions belong to
				// someone.
				if strings.HasPrefix(r.URL.Path, "/api/") {
					writeJSON(w, http.StatusUnauthorized, map[string]string{
						"error": "a signed-in session is required",
					})
					return
				}
				worker = mgr.Ensure(systemSubject)
			} else {
				worker = mgr.Ensure(sub)
			}
			if !worker.isReady() {
				w.Header().Set("Retry-After", "5")
				http.Error(w, `{"status":"starting","component":"harness"}`, http.StatusServiceUnavailable)
				return
			}
			u, _ := neturl.Parse(worker.Upstream())
			ctx := context.WithValue(r.Context(), upstreamKey{}, u)
			ctx = context.WithValue(ctx, ingressTokenKey{}, worker.Ingress)
			if sub != "" && r.Method == http.MethodPost && r.URL.Path == workspaceDeletePath {
				// A deleted workspace is deleted (workspace_delete.go), not
				// merely forgotten by dsh.
				serveWorkspaceDelete(w, r.WithContext(ctx), rp, worker)
				return
			}
			rp.ServeHTTP(w, r.WithContext(ctx))
		})
		log.Printf("[ingress] listening on %s -> per-user dsh workers", listen)
		if err := http.ListenAndServe(listen, mux); err != nil {
			log.Fatalf("[ingress] listen: %v", err)
		}
		return
	}
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if ui.redirect(w, r) {
			return
		}
		rp.ServeHTTP(w, r)
	})
	log.Printf("[ingress] listening on %s -> %s", listen, upstream)
	if err := http.ListenAndServe(listen, mux); err != nil {
		log.Fatalf("[ingress] listen: %v", err)
	}
}
