// Privasys Harness — browser auth + attestation shell.
//
// This is the Privasys fork layer over the stock dsh web UI. It runs as a
// SEPARATE bundle from dsh (its own DOM roots, no shared framework) and owns
// three things the stock UI cannot do on the confidential platform:
//
//   1. Sign-in gate. The enclave gateway enforces sealed transport
//      (X-Privasys-Edge: terminate -> manager requireSealed), so a plain
//      browser load is 403'd "sealed-transport-required". We gate the whole
//      app behind a Privasys wallet/passkey/social ceremony (@privasys/auth
//      AuthFrame) that also establishes a sealed CBOR-AES-GCM session against
//      the harness enclave — the same transport chat.privasys.org uses.
//
//   2. Sealed transport hand-off. On a live sealed session we publish it to
//      dsh via `window.__PRIVASYS_SEALED__` and boot dsh through
//      `window.__PRIVASYS_BOOT__` (installed by the patched apps/web/main.ts).
//      dsh's connection plugin then routes its whole API — unary RPC + the
//      SSE event downlinks — through the sealed session instead of plain
//      fetch + WebSockets (which cannot traverse the sealed relay).
//
//   3. Attestation panel. A shield in the top-right opens a drawer that shows
//      the live evidence: the enclave your wallet attested at sign-in, the
//      harness measurement, and the attested dependency set (Confidential AI +
//      each tool) the agent loop is pinned to. "Trust you can verify."
//
// The SDK's frame-client is loaded first as a classic <script>
// (vendor/privasys-auth-client.iife.js -> window.Privasys); this module uses
// window.Privasys.AuthFrame. No bundler, no npm install in the enclave image.

/** @typedef {import('@privasys/auth').AppChannel} SealedSession */

// --- configuration ---------------------------------------------------------
// Deploy-time overridable via a `window.__PRIVASYS_CFG__ = {...}` <script>
// injected into index.html (see the Dockerfile / entrypoint). Defaults target
// the dev control plane + the apps.test enclave gateway the harness runs on.
const CFG = Object.assign(
    {
        // Management-service API base (session-relay metadata, attribute billing).
        apiBase: 'https://api.developer.test.privasys.org',
        // Hosted auth iframe origin (privasys.id OIDC PKCE + wallet broker).
        authOrigin: 'https://privasys.id',
        // OIDC relying-party id (the IdP), NOT the app.
        rpId: 'privasys.id',
        // Shared platform OIDC client.
        clientId: 'privasys-platform',
        // Human name the SDK puts in the QR descriptor / wallet push — the
        // wallet SNAPSHOTS this string into its session cards and consent
        // records (it never resolves the app id itself), so it must be the
        // product name, never an identifier.
        appName: 'Privasys Harness',
        // The app as registered on the platform (attest-report lookups).
        appId: '590ebdc3-1b63-401f-bbb8-22d5f3886c5e',
        // The enclave host the sealed session is attested against.
        appHost: 'attested-harness.apps.test.privasys.org',
        // Control plane that owns THIS app's row (the /attest report) — the
        // dev CP for the apps.test harness. Anonymous endpoint.
        attestBase: 'https://api.developer.test.privasys.org',
        // Attestation server quote verification (needs an audience token).
        verifyQuoteUrl: 'https://as.privasys.org/verify-quote',
        // Broker relay for the wallet QR / push channel.
        brokerUrl: 'wss://relay.privasys.org/relay'
    },
    /** @type {any} */ (window).__PRIVASYS_CFG__ || {}
);

const AuthFrame = /** @type {any} */ (window).Privasys?.AuthFrame;

// --- DOM scaffolding -------------------------------------------------------
const shellRoot = document.getElementById('privasys-shell');
if (!shellRoot) throw new Error('privasys-shell: missing #privasys-shell mount');

function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    if (attrs) {
        for (const [k, v] of Object.entries(attrs)) {
            if (k === 'class') node.className = v;
            else if (k === 'style') node.setAttribute('style', v);
            else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
            else if (v != null) node.setAttribute(k, String(v));
        }
    }
    for (const c of children) {
        if (c == null) continue;
        node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return node;
}

// Full-viewport gate container the SDK renders its ceremony into.
const gate = el('div', { id: 'privasys-gate', class: 'pv-gate' });
// Persistent top-right chrome (attestation shield) shown once signed in.
const chrome = el('div', { id: 'privasys-chrome', class: 'pv-chrome pv-hidden' });
shellRoot.appendChild(gate);
shellRoot.appendChild(chrome);

function setGate(...children) {
    gate.replaceChildren(...children);
    gate.classList.remove('pv-hidden');
}
function hideGate() {
    gate.classList.add('pv-hidden');
    gate.replaceChildren();
}

// --- sign-in flow ----------------------------------------------------------
let sealed = /** @type {SealedSession | null} */ (null);
// The live AuthFrame instance, hoisted so sign-out can clear its session.
let frame = /** @type {any} */ (null);

// Pitch strings for the SDK gate's left panel (page presentation). The SDK
// styles them; we supply copy only — the header, the "Secured by Privasys ID"
// seal, the ceremony states, and the terms footer are all the SDK's global,
// branded UI. We render NO chrome of our own around it (mirrors
// chat.privasys.org's SignInGate).
const HARNESS_PITCH = {
    // Brand lockup above the pitch title. Passing a pitch replaces the SDK's
    // default brand panel (logo + wordmark + ceremony status), so the pitch
    // must carry its own logo or the gate loses all branding on the left.
    logoUrl: location.origin + '/privasys/privasys-harness-logo.svg',
    title: 'Your AI assistant, private by design.',
    description:
        'Privasys Harness runs the assistant, the model and every tool inside ' +
        'hardware-protected enclaves. Your conversations stay sealed, and you ' +
        'can check that for yourself with remote attestation.',
    bullets: [
        'Sealed browser-to-enclave transport. The network carries only ciphertext.',
        'Every model call goes to attested Confidential AI.',
        'Each tool the assistant uses is a separately verified enclave.',
        'No passwords. Sign in with the Privasys Wallet on your phone.'
    ]
};

// The visitor's first view. Someone with a Privasys ID session goes straight
// to connect(), which restores it silently. Anyone else sees the product page
// (showLanding) and starts the sign-in when they choose to, so a first visit
// opens on what the product is rather than on a ceremony.
async function start() {
    if (!AuthFrame) {
        showAuthFallback(
            'The Privasys authentication script did not load. Reload the page.',
            false
        );
        return;
    }
    setGate(el('div', { class: 'pv-connecting' }, spinnerCard('Loading…', null)));
    const existing = await storedSession();
    if (!existing || !existing.token) {
        showLanding();
        countLandingVisit();
        return;
    }
    await run();
}

async function run() {
    if (!AuthFrame) {
        showAuthFallback(
            'The Privasys authentication script did not load. Reload the page.',
            false
        );
        return;
    }
    gate.classList.remove('pv-gate-landing');
    useLandingStyles(null);

    // One container; the SDK's `page` presentation fills it with the ENTIRE
    // branded surface when an interactive ceremony is needed. But during
    // connect()'s silent restore AND the one-tap push re-approval (relay TTL
    // expired -> wallet push, no browser interaction) the SDK paints nothing —
    // a blank white page for as long as the approval takes. The SDK exposes no
    // status events, so: keep a NON-BLOCKING connecting toast (pointer-events:
    // none, top-centred — a real ceremony iframe underneath stays fully
    // usable) until connect() settles, whatever the flow.
    gate.replaceChildren();
    gate.classList.remove('pv-hidden');
    const connecting = el('div', { class: 'pv-connecting' },
        spinnerCard('Connecting…',
            'Restoring your secure session. If your phone shows a Privasys ' +
            'approval request, approve it there.'));
    gate.appendChild(connecting);
    const clearConnecting = () => { connecting.remove(); };

    ensureFrame();

    try {
        // connect(): silent restore or the full ceremony, rendered by the SDK.
        // It resolves with the Privasys ID session; app() then opens the
        // sealed channel to the harness enclave, attested, which the wallet
        // approved in the same ceremony (config.apps).
        const session = await frame.connect();
        // The user's Display Name (`name` claim, granted under the `profile`
        // scope) rides the session access token — decode it for the sidebar
        // User row. Presentation only: authorisation stays claim-blind.
        userDisplayName = claimFromJwt(session.token, 'name');
        const channel = await frame.app(CFG.appHost);
        clearConnecting();
        if (channel.transport !== 'sealed') {
            showAuthFallback(
                'Signed in, but the enclave returned no sealed session. The harness ' +
                'requires end-to-end encryption. Please try again.',
                false
            );
            return;
        }
        sealed = channel;
        followSession(sealed);
        onAuthenticated();
    } catch (err) {
        clearConnecting();
        const code = /** @type {any} */ (err)?.code;
        if (code === 'cancelled') {
            // Closing the sign-in returns to the product page.
            showLanding();
            return;
        }
        showAuthFallback(
            String(/** @type {any} */ (err)?.message || err || 'Sign-in failed') + '.',
            false
        );
    }
}

// The product page a signed-out visitor sees. Static copy only, built from
// this measured file: nothing on it is fetched, and nothing on it needs a
// session. Its sign-in buttons start the same wallet ceremony as before.
const PRODUCT_NAME = 'Privasys Harness';
const WALLET_STORES = [
    ['the App Store', 'https://apps.apple.com/app/privasys-wallet/id6761209489'],
    ['Google Play', 'https://play.google.com/store/apps/details?id=org.privasys.wallet']
];
const LANDING_FEATURES = [
    ['Sealed from end to end',
        'Your browser talks to the enclave over an encrypted channel. The network ' +
        'and the people who run it carry only ciphertext.'],
    ['Proof you can check',
        'Every part publishes its hardware attestation. The Attestation panel shows ' +
        'the exact code serving you, the model it calls and each tool it uses.'],
    ['Works with your tools',
        'Connect your mail, calendar, files, meetings, Privasys Drive and the web. ' +
        'Each connector runs in its own verified enclave, and its credentials stay ' +
        'in your wallet.'],
    ['Agents that keep working',
        'Give an assistant its own instructions and skills, and let it run tasks on ' +
        'a schedule. Its memory lives in your own sealed folder.'],
    ['Pay for what you use',
        'The model and priced tools draw on your Privasys credits, under a monthly ' +
        'limit you approve in the wallet.'],
    ['No passwords',
        'You sign in by scanning a code with the Privasys Wallet on your phone. ' +
        'Nobody can sign in as you without it.']
];
// The brand's legal pages: the overlay writes brand.json "legal" here.
const LANDING_LEGAL = /* privasys-legal */ {"privacy":"https://privasys.org/legal/privacy","terms":"https://privasys.org/legal/terms"};
const LANDING_STEPS = [
    ['Install the Privasys Wallet', 'It is free on the App Store and Google Play.'],
    ['Scan to sign in', 'Choose Sign in, then scan the code with the wallet.'],
    ['Start a conversation', 'Ask a question, connect your tools or set up an agent.']
];

// A brand may bring its own home page (brands/<name>/landing.js and
// landing.css): the overlay points this at the module, which exports
// renderLanding({ signIn, el }) and returns the page element.
const BRAND_LANDING = /* privasys-brand-landing */ null;

// One visit to the signed-out front page of ai.privasys.org, counted by
// Privasys's own Plausible at stats.privasys.org (named on the privacy page).
// Sent from start() only, before any sign-in, and once per page load: the
// chat is also "/", so a path list would count signed-in visits too, and the
// landing shown again after a cancelled sign-in is the same visit. Another
// host (a brand's own deployment, a test one) sends nothing. The page is
// sent by name, never the browser's path; the referrer as its origin only;
// utm_source/medium/campaign and nothing else from the query. Whoever asks
// not to be followed (Global Privacy Control, Do Not Track) sends nothing.
const COUNT_HOST = 'ai.privasys.org';
function countLandingVisit() {
    if (location.hostname !== COUNT_HOST) return;
    if (/** @type {any} */ (navigator).globalPrivacyControl === true || navigator.doNotTrack === '1') return;
    const q = new URLSearchParams(location.search);
    const c = new URLSearchParams();
    for (const k of ['utm_source', 'utm_medium', 'utm_campaign']) {
        const v = q.get(k);
        if (v) c.set(k, v.slice(0, 80));
    }
    let r = '';
    try {
        if (document.referrer && new URL(document.referrer).host !== location.host) r = new URL(document.referrer).origin;
    } catch { /* none */ }
    const query = c.toString();
    fetch('https://stats.privasys.org/event', {
        method: 'POST', keepalive: true, credentials: 'omit', referrerPolicy: 'no-referrer',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ n: 'pageview', d: COUNT_HOST, u: 'https://' + COUNT_HOST + '/' + (query ? '?' + query : ''), r })
    }).catch(() => {});
}

// The home page's stylesheet (the shared header and footer styles, or the
// brand's own) is attached only while the home page shows: it carries
// page-wide rules (an svg transition among them) that must not reach the app
// after sign-in. Pass null to detach it.
function useLandingStyles(href) {
    const id = 'privasys-landing-css';
    const link = document.getElementById(id);
    if (link && link.getAttribute('href') === href) return;
    if (link) link.remove();
    if (href) document.head.appendChild(el('link', { id, rel: 'stylesheet', href }));
}

function showLanding() {
    if (BRAND_LANDING) {
        void showBrandLanding(BRAND_LANDING);
        return;
    }
    const signIn = (label, cls) =>
        el('button', { class: 'pv-pill ' + cls, onclick: () => void run() }, label);
    const ext = (href, label, cls) =>
        el('a', { class: cls || null, href, target: '_blank', rel: 'noopener noreferrer' }, label);
    const page = el('div', { class: 'pv-landing' },
        // The shared Privasys header (@privasys/ui Navbar): its markup and
        // class names, styled by the synced shared stylesheet. Sign in sits
        // in the slot the component keeps visible at every width.
        el('nav', { class: 'pui-navbar px-6 lg:px-0' },
            el('div', { class: 'px-6 lg:px-0 pui-navbar-inner' },
                el('span', { class: 'pui-navbar-brand' },
                    el('img', {
                        src: location.origin + '/privasys/privasys-logo.mini.svg',
                        alt: '',
                        width: '20',
                        height: '20',
                        'aria-hidden': 'true'
                    }),
                    el('span', null, PRODUCT_NAME)),
                el('div', { class: 'pui-navbar-right' },
                    el('div', { class: 'pui-navbar-desktop' },
                        ext('https://docs.privasys.org/solutions/ai/chat-and-agents', 'Docs', 'pui-navbar-link')),
                    el('button', { class: 'pui-navbar-cta', onclick: () => void run() }, 'Sign in')))),
        el('main', { class: 'pv-landing-main' },
            el('section', { class: 'pv-landing-hero' },
                el('p', { class: 'pv-landing-eyebrow' }, 'Confidential AI assistant'),
                el('h1', null, 'Your AI assistant,', el('br'), 'private by design.'),
                el('p', { class: 'pv-landing-intro' },
                    PRODUCT_NAME + ' runs the assistant, the model and every tool inside ' +
                    'hardware-protected enclaves. Your conversations, mail and files stay ' +
                    'sealed, and you can check that for yourself.'),
                el('div', { class: 'pv-landing-cta' },
                    signIn('Sign in with the Privasys Wallet', 'pv-pill-solid'),
                    el('a', { class: 'pv-pill pv-pill-outline', href: '#how' }, 'How it works'))),
            el('section', { class: 'pv-landing-section' },
                el('h2', null, 'What every session gives you.'),
                el('div', { class: 'pv-landing-cols' },
                    ...LANDING_FEATURES.map(([title, body]) =>
                        el('div', null, el('h3', null, title), el('p', null, body))))),
            el('section', { class: 'pv-landing-section', id: 'how' },
                el('h2', null, 'How it works.'),
                el('ol', { class: 'pv-landing-cols pv-landing-steps' },
                    ...LANDING_STEPS.map(([title, body]) =>
                        el('li', null, el('h3', null, title), el('p', null, body)))),
                el('div', { class: 'pv-landing-cta' },
                    ...WALLET_STORES.map(([name, href]) =>
                        ext(href, 'Get the wallet on ' + name, 'pv-pill pv-pill-outline'))))),
        // The shared Privasys footer (@privasys/ui Footer).
        el('footer', { class: 'pui-footer px-6 lg:px-0' },
            el('div', { class: 'pui-footer-inner' },
                el('div', { class: 'pui-footer-company' },
                    el('span', { class: 'pui-footer-copyright' },
                        '© ' + new Date().getFullYear() + ' Privasys Ltd. All rights reserved.')),
                el('div', { class: 'pui-footer-links' },
                    ext('https://docs.privasys.org/solutions/ai/chat-and-agents', 'Documentation', 'pui-footer-link'),
                    ext(LANDING_LEGAL.privacy, 'Privacy', 'pui-footer-link'),
                    ext(LANDING_LEGAL.terms, 'Terms', 'pui-footer-link'),
                    ext('https://privasys.org', 'privasys.org', 'pui-footer-link')))));
    useLandingStyles('/privasys/privasys-ui.css');
    gate.classList.add('pv-gate-landing');
    setGate(page);
}

// The brand's own home page. Its module ships in this image, so it is
// measured like the rest of the shell. If it fails to load, the visitor goes
// straight to sign-in rather than to another brand's page.
async function showBrandLanding(src) {
    try {
        const mod = await import(src);
        const page = mod.renderLanding({ signIn: () => void run(), el });
        useLandingStyles(src.replace(/\.js$/, '.css'));
        gate.classList.add('pv-gate-landing');
        setGate(page);
    } catch (err) {
        console.error('[privasys-shell] brand home page failed:', err);
        await run();
    }
}

// One AuthFrame for the page, created on first use: the landing page asks it
// for an existing session, and the sign-in reuses the same instance.
function ensureFrame() {
    if (frame) return frame;
    frame = new AuthFrame({
        authOrigin: CFG.authOrigin,
        clientId: CFG.clientId,
        // The platform audience the sign-in token is for. Unset keeps the
        // identity provider's default (production); a deployment on another
        // control plane names its own through window.__PRIVASYS_CFG__.
        ...(CFG.audience ? { audience: CFG.audience } : {}),
        appName: CFG.appName,
        brokerUrl: CFG.brokerUrl,
        // Data minimisation: the harness needs the user's Display Name (the
        // `name` attribute, scope `profile`) and nothing else — no email.
        // The SDK's audience-token mint (getTokenForAudience, used to verify
        // the attestation quote signature) rides the session's own granted
        // scopes as of sdk-v0.11.1, so nothing forces a wider grant here.
        scope: ['openid', 'profile', 'offline_access'],
        // Spend consent (acting-subject plan v2): the harness pays for the
        // user's inference and priced tools with the USER's credits, under
        // a monthly cap the wallet asks them to approve at sign-in.
        // Suggested cap £5 (credits, 1 credit = £0.000001).
        spend: { cap: 5000000 },
        container: gate,
        presentation: 'page',
        // Sealed instance: the end-to-end encrypted session is established only
        // over the wallet-attested channel (same constraint as chat).
        methods: ['wallet'],
        pitch: HARNESS_PITCH,
        // App identity for the gate header + the "Secured by Privasys ID" seal.
        app: {
            displayName: 'Privasys Harness',
            logoUrl: location.origin + '/privasys/privasys-logo.mini.svg'
        },
        // The harness enclave the wallet approves in the same ceremony, so
        // app() opens the sealed channel without a second request.
        apps: [CFG.appHost]
    });
    return frame;
}

/** The stored Privasys ID session, or null: the frame's first report. */
function storedSession() {
    return new Promise((resolve) => {
        let done = false;
        let off = null;
        const finish = (s) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            if (off) off();
            resolve(s && s.token ? s : null);
        };
        const timer = setTimeout(() => finish(null), 8000);
        try {
            off = ensureFrame().onSessionChange(finish);
            if (done) off();
        } catch {
            finish(null);
        }
    });
}

// Minimal fallback shown ONLY on error/cancel (never during the normal SDK
// flow) — a single button that re-enters the SDK gate. Mirrors chat's
// closed/error panel.
function showAuthFallback(message, closed) {
    setGate(el('div', { class: 'pv-card pv-center' },
        el('div', { class: 'pv-card-title' }, closed ? 'Sign-in closed' : 'Sign-in problem'),
        el('div', { class: 'pv-card-sub' }, message),
        el('button', { class: 'pv-btn pv-btn-primary', onclick: () => void run() }, 'Sign in')));
}

function onAuthenticated() {
    // Hide the gate FIRST: even if transport install or dsh boot throws, the
    // page must never stay stuck behind the auth surface.
    hideGate();
    mountChrome();
    // Hand the sealed transport to dsh and boot it. The patched apps/web
    // main.ts reads __PRIVASYS_SEALED__ when its connection plugin applies.
    /** @type {any} */ (window).__PRIVASYS_SEALED__ = sealed;
    // Install the sealed transport BEFORE boot: dsh's connection plugin reads
    // window.__DSH_TRANSPORT__ when it applies, and its event client opens the
    // mux WebSocket during boot — both must already be sealed-routed.
    try {
        installSealedTransport(sealed);
    } catch (err) {
        console.error('[privasys-shell] sealed transport install threw:', err);
    }
    const boot = /** @type {any} */ (window).__PRIVASYS_BOOT__;
    if (typeof boot === 'function') {
        try {
            boot();
        } catch (err) {
            console.error('[privasys-shell] dsh boot threw:', err);
        }
    } else {
        console.warn('[privasys-shell] __PRIVASYS_BOOT__ not installed; dsh entry missing?');
    }
}

// --- sealed transport injection (dsh alpha @Remote gateway) ----------------
// The alpha removed the legacy APIProxy (AbstractApiClient) that our old
// overlay subclassed. dsh now reads a single global seam,
// `window.__DSH_TRANSPORT__ = { fetch }`, for all unary /api RPC, and — when no
// in-process stream carrier is provided — opens ONE multiplexed WebSocket at
// `/api/remote.mux` for events + every @Remote stream. We inject both here
// from our vanilla shell, so NO dsh transport source is patched:
//   * unary /api  -> sealed.request() over sealed HTTP (FIFO-ordered: the relay
//     enforces a strict monotonic c2s HTTP counter, so concurrent frames must
//     arrive in order — same fix as before, now here instead of in a TS carrier)
//   * /api/remote.mux -> sealed.openWebSocket(); we intercept ONLY that URL and
//     adapt the SDK's SealedWebSocket (ready/onMessage/onClose callbacks, binary
//     sealed frames) to the native WebSocket API dsh's mux client expects
//     (addEventListener + string message data). dsh's mux code is untouched.
const SEALED_WS_SUBPROTOCOL = 'privasys.sealed.v1';
const MUX_PATH = '/api/remote.mux';
// The proxy's own sealed event sockets (capability_api.go): /privasys/*/events.
const HARNESS_EVENTS_PREFIX = '/privasys/';

// The session the transport uses. Replaced in place when an expired session
// is renewed (recoverSession), so dsh's own reconnects land on the new one.
const transport = { session: /** @type {any} */ (null) };

function installSealedTransport(session) {
    transport.session = session;
    // Unary RPC: FIFO chain so sealed HTTP frames reach the relay in counter
    // order (out-of-order = 401 replay -> "connection lost" storm).
    // A call that has not answered in STALL_MS no longer holds the queue:
    // its frame left in order long ago (the counter is taken when the task
    // starts, and the relay accepts a gap), so the calls behind it may go.
    // Without this, one hung call left every later press with nothing on
    // the wire and no error (Settings → Storage, 2026-10-27). The culprit
    // is named in the console so it can be found.
    const STALL_MS = 30000;
    let chain = Promise.resolve();
    const enqueue = (task, label) => {
        const run = chain.then(task, task);
        const released = new Promise((resolve) => {
            const t = setTimeout(() => {
                console.warn(`[privasys] sealed call still unanswered after ${STALL_MS / 1000} s, releasing the queue: ${label}`);
                resolve();
            }, STALL_MS);
            run.then(() => { clearTimeout(t); resolve(); }, () => { clearTimeout(t); resolve(); });
        });
        chain = released;
        return run;
    };
    async function sealedFetch(input, init) {
        const url = typeof input === 'string' ? new URL(input, location.origin) : input;
        const path = url.pathname + url.search;
        const method = (init && init.method ? init.method : 'GET').toUpperCase();
        // dsh's hot-module-reload channel: an event stream the client opens at
        // boot. The hmr row is not in this composition (gen-bundle.mjs), so
        // the right answer is the 404 the Host gives, and it is given here
        // without a sealed frame: as a sealed call it answered nothing and
        // held the unary queue behind it for 30 s (2026-10-27).
        if (url.pathname === '/plugins/events') return new Response(null, { status: 404 });
        const body = init && init.body != null ? init.body : undefined;
        /** @type {any} */
        let opts;
        if (init && init.signal) opts = { signal: init.signal };
        if (init && init.headers) opts = { ...(opts || {}), headers: init.headers };
        let r;
        try {
            r = await enqueue(() => transport.session.request(method, path, body, opts), `${method} ${path}`);
        } catch (err) {
            // A rejected request (not an HTTP status) means the sealed channel
            // itself is gone.
            if (!(init && init.signal && init.signal.aborted)) socketFailed();
            throw err;
        }
        return new Response(/** @type {any} */ (r.body), { status: r.status });
    }
    // ownsHost: dsh gates its privileged surface (writable Settings, the
    // Models/provider directory, native-open capabilities) on "is the browser
    // on the operator's own machine" — loopback, by default. Our page owns the
    // Host in exactly the sense the flag documents: dsh runs inside the
    // enclave, reachable ONLY through this authenticated sealed session, so
    // the loopback stand-in is vacuous. Without it the Models settings page
    // fails with "settings are unavailable in this browser".
    // ⚠ Known open question (multi-tenancy): every authenticated Privasys user
    // currently reaches the SAME dsh host; per-user isolation is a separate
    // workstream and this flag is correct only while the harness is
    // effectively single-tenant.
    /** @type {any} */ (window).__DSH_TRANSPORT__ = { fetch: sealedFetch, ownsHost: true };

    // File uploads. Without a hook, dsh posts a dropped file from a Web
    // Worker with a plain XMLHttpRequest to the host, which bypasses the
    // sealed session, and the enclave refuses an unsealed /api request (the
    // composer showed "Upload failed"). The hook sends it through the sealed
    // session like any other call. The body arrives as a Blob or a stream;
    // the sealed channel carries bytes, so it is read in full first.
    /** @type {any} */ (window).__DSH_FILE_UPLOAD__ = {
        fetch: async (input, init) => sealedFetch(input, { ...init, body: await bytesOf(init && init.body) }),
    };

    // Event downlink: route ONLY the mux socket through the sealed session.
    // Everything else (incl. the SDK's own sealed socket, which carries the
    // sealed subprotocol) falls through to the native WebSocket, so we never
    // recurse into our own interception.
    const NativeWebSocket = window.WebSocket;
    function isMux(u) {
        try { return new URL(u, location.origin).pathname === MUX_PATH; } catch { return false; }
    }
    function carriesSealedProto(protocols) {
        if (!protocols) return false;
        const arr = Array.isArray(protocols) ? protocols : [protocols];
        return arr.indexOf(SEALED_WS_SUBPROTOCOL) !== -1;
    }
    // The harness's own event sockets ride the same sealed carrier: a socket
    // is the one channel the relay does not serialise, so a push that must
    // wait for the wallet never sits in the unary FIFO in front of dsh's
    // calls (a request the proxy held for 25 s made every workspace action
    // queue behind it, 2026-09-18).
    function isHarnessEvents(u) {
        try {
            const p = new URL(u, location.origin).pathname;
            return p.startsWith(HARNESS_EVENTS_PREFIX) && p.endsWith('/events');
        } catch { return false; }
    }
    function InterceptingWebSocket(url, protocols) {
        if (isMux(url) && !carriesSealedProto(protocols)) {
            return new SealedWebSocketAdapter(transport.session, MUX_PATH);
        }
        if (isHarnessEvents(url) && !carriesSealedProto(protocols)) {
            const u = new URL(url, location.origin);
            return new SealedWebSocketAdapter(transport.session, u.pathname + u.search);
        }
        return new NativeWebSocket(url, protocols);
    }
    InterceptingWebSocket.prototype = NativeWebSocket.prototype;
    for (const k of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) {
        InterceptingWebSocket[k] = NativeWebSocket[k];
    }
    /** @type {any} */ (window).WebSocket = InterceptingWebSocket;
}

// Transport health, across every sealed socket this page opens.
//
// The sealed session slides: the relay ends it after a quarter of an hour
// without traffic, which is what a tab left alone runs into. The SDK owns
// the recovery: a socket the enclave refuses for a forgotten session is
// re-opened on a renewed session by the SDK itself (sdk 0.14.1), silently,
// with its queued frames intact, and the session object dsh holds stays
// the same. This shell only FOLLOWS the session's state: when the enclave
// needs the holder again (the harness or the platform under it changed, or
// the Privasys ID session ended) the gate asks for one click, and the click
// runs connect() on the same frame, which may put an approval on the phone.
// Never automatically: that would send a wallet request to a phone nobody
// is watching.
//
// Socket opens that fail for any other reason (the enclave is down) are
// paced (exponential, up to a minute) and dsh's carrier keeps trying.
const transportHealth = { failures: 0 };
const SOCKET_OPEN_TIMEOUT_MS = 20000;
let recovering = false;

function socketOpened() {
    transportHealth.failures = 0;
}

/** Count a socket that never opened; returns how long to wait before the next try. */
function socketFailed() {
    transportHealth.failures++;
    return Math.min(60000, 500 * 2 ** Math.min(transportHealth.failures - 1, 7));
}

/** The channel works again: show the page. The SDK re-opens the same
 *  channel object, so dsh's transport needs no swap. */
function sessionRenewed() {
    transportHealth.failures = 0;
    recovering = false;
    hideGate();
}

/** Follow the sealed channel's state (the SDK's AppChannel.state):
 *  `reconnecting` is the SDK's own silent recovery; `signed-out` needs the
 *  holder. A silent app() first: it re-opens the channel when no approval
 *  is needed, and otherwise says why one is, without asking the wallet. */
function followSession(channel) {
    if (!channel || typeof channel.onState !== 'function') return;
    channel.onState((state) => {
        if (state !== 'signed-out' || recovering) return;
        frame.app(CFG.appHost, { silent: true }).then(
            () => sessionRenewed(),
            (err) => {
                const m = msg(err);
                const reason = m.startsWith('approval-required:') ? m.slice('approval-required:'.length) : null;
                showSessionEnded({ reason: reason || (frame.session ? null : 'session-expired') });
            }
        );
    });
}

const ENDED_COPY = {
    'workload-changed': 'The harness was updated since you last approved it. Your wallet will ask you to verify the new version.',
    'enc-changed': 'The platform under the harness was upgraded since you last approved it. Your wallet will ask you to verify it again.',
    'session-expired': 'Your Privasys ID session ended. Sign in again to carry on where you left off.'
};

function showSessionEnded(state) {
    if (recovering) return;
    const why = (state && ENDED_COPY[state.reason]) ||
        'The encrypted session with the harness needs your approval again. Reconnect to carry on where you left off; your phone may ask you to approve it.';
    setGate(el('div', { class: 'pv-card pv-center' },
        el('div', { class: 'pv-card-title' }, 'Your secure session needs you'),
        el('div', { class: 'pv-card-sub' }, why),
        el('button', { class: 'pv-btn pv-btn-primary', onclick: () => void reconnect() }, 'Reconnect')));
}

/** The click: connect() on the same frame (the sign-in in the gate, only
 *  when the Privasys ID session ended), then app(), which may put an
 *  approval on the phone and re-opens the channel dsh already holds. */
async function reconnect() {
    if (recovering || !frame) return;
    recovering = true;
    gate.replaceChildren();
    gate.classList.remove('pv-hidden');
    try {
        await frame.connect();
        const channel = await frame.app(CFG.appHost);
        if (channel !== sealed) throw new Error('a different channel');
        sessionRenewed();
    } catch (err) {
        recovering = false;
        console.warn('[privasys-shell] reconnect failed:', msg(err));
        // A different account or a refused approval: start again cleanly.
        location.reload();
    }
}

/** A request body as bytes: a Blob or a stream is read in full; anything else is passed as it is. */
async function bytesOf(body) {
    if (body == null) return undefined;
    if (typeof Blob !== 'undefined' && body instanceof Blob) return new Uint8Array(await body.arrayBuffer());
    if (typeof ReadableStream !== 'undefined' && body instanceof ReadableStream) {
        const reader = body.getReader();
        const chunks = [];
        let size = 0;
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(value);
            size += value.length;
        }
        const out = new Uint8Array(size);
        let at = 0;
        for (const c of chunks) { out.set(c, at); at += c.length; }
        return out;
    }
    return body;
}

// Adapts an SDK SealedWebSocket to the browser WebSocket surface dsh's mux
// client uses: addEventListener('open'|'message'|'close'|'error'), readyState
// vs WebSocket.OPEN, send(string), close(code,reason). dsh requires text
// message data, so inbound sealed bytes are UTF-8 decoded to a string.
//
// The SDK keeps the callbacks registered here for as long as it keeps the
// socket, which for a dead session is for ever. They therefore reach the
// adapter only through `ref`, cut when the socket is over, so what the SDK
// retains is an empty box and not the adapter with every listener dsh hung
// on it.
class SealedWebSocketAdapter extends EventTarget {
    constructor(session, path) {
        super();
        this.CONNECTING = 0; this.OPEN = 1; this.CLOSING = 2; this.CLOSED = 3;
        this.readyState = 0;
        this.binaryType = 'blob';
        this._decoder = new TextDecoder();
        this._done = false;
        const ref = { a: this };
        this._ref = ref;
        this._sws = null;
        this._timer = setTimeout(() => {
            const a = ref.a;
            if (a && a.readyState === 0) {
                try { a._sws && a._sws.close(4008, 'open timed out'); } catch { /* ignore */ }
                a._finish(1006, 'the sealed socket did not open in time', false);
            }
        }, SOCKET_OPEN_TIMEOUT_MS);
        // The channel hands the socket over asynchronously (SDK 1.x).
        Promise.resolve()
            .then(() => session.openWebSocket(path))
            .then(
                (sws) => {
                    const a = ref.a;
                    if (!a || a._done) {
                        try { sws.close(1000, 'closed before open'); } catch { /* ignore */ }
                        return;
                    }
                    a._attach(sws, ref);
                },
                (err) => { const a = ref.a; if (a) a._finish(1006, msg(err), false); }
            );
    }
    /** Wire the SDK socket's events to this adapter, through `ref`. */
    _attach(sws, ref) {
        this._sws = sws;
        this._sws.ready.then(
            () => {
                const a = ref.a;
                if (!a || a._done) return;
                clearTimeout(a._timer);
                a.readyState = 1;
                socketOpened();
                a.dispatchEvent(new Event('open'));
            },
            (err) => { const a = ref.a; if (a) a._finish(1006, msg(err), false); }
        );
        this._unsub = this._sws.onMessage((bytes) => {
            const a = ref.a;
            if (a && a.readyState === 1) {
                a.dispatchEvent(new MessageEvent('message', { data: a._decoder.decode(bytes) }));
            }
        });
        this._sws.onClose((info) => {
            const a = ref.a;
            if (a) a._finish(info.code, info.reason, info.wasClean);
        });
        this._sws.onError(() => {
            const a = ref.a;
            if (a && !a._done) a.dispatchEvent(new Event('error'));
        });
    }
    send(data) {
        // dsh sends JSON text; the SDK seals it into a binary frame.
        if (this.readyState !== 1 || !this._sws) throw new Error('the sealed socket is not open');
        this._sws.send(data);
    }
    close(code, reason) {
        if (this._done) return;
        try { if (this._sws) this._sws.close(code, reason); } catch { /* ignore */ }
        // A native socket reports its close on its own; this one waits for the
        // sealed frame to confirm, which a dead session never does. Say it now.
        this._finish(typeof code === 'number' ? code : 1000, reason || '', true);
    }
    /** The socket is over: say so once, and let go of everything. */
    _finish(code, reason, wasClean) {
        if (this._done) return;
        this._done = true;
        const opened = this.readyState === 1;
        this.readyState = 3;
        clearTimeout(this._timer);
        try { if (this._unsub) this._unsub(); } catch { /* ignore */ }
        this._unsub = null;
        this._sws = null;
        if (this._ref) this._ref.a = null;
        // A socket that never opened is paced, so a dead session costs one
        // attempt a minute at worst rather than a tight loop.
        const delay = opened ? 0 : socketFailed();
        const fire = () => {
            if (!opened && !wasClean) this.dispatchEvent(new Event('error'));
            this.dispatchEvent(new CloseEvent('close', { code, reason, wasClean }));
        };
        if (delay > 0) setTimeout(fire, delay);
        else queueMicrotask(fire);
    }
}
function msg(err) { return String((err && err.message) || err || 'error'); }
function noop() { /* keep the FIFO chain alive regardless of task outcome */ }

// The Secure Hardware Attestation and User (Sign out) controls live in dsh's
// left sidebar foot (overlay/brand/PrivasysAttestation.tsx + PrivasysRows.tsx)
// — rendered by dsh itself on the SHARED @privasys/attestation-view component.
// The shell owns only auth, transport, and logout; chrome stays empty.
function mountChrome() {
    chrome.replaceChildren();
    chrome.classList.remove('pv-hidden');
}

// Clear the session and re-gate. signOut() tells the SDK's session frame to
// forget the stored session so the reload shows the ceremony again instead of
// silently restoring. Best-effort: even if signOut throws, we still reload
// into the gate.
let loggingOut = false;
async function logout() {
    if (loggingOut) return;
    loggingOut = true;
    try {
        if (frame) await frame.signOut();
    } catch (err) {
        console.warn('[privasys-shell] signOut failed; reloading anyway:', err);
    }
    try {
        delete (/** @type {any} */ (window)).__PRIVASYS_SEALED__;
    } catch { /* ignore */ }
    sealed = null;
    location.reload();
}

// --- small view helpers ----------------------------------------------------
function spinnerCard(title, sub) {
    return el('div', { class: 'pv-card pv-center' },
        el('div', { class: 'pv-spinner' }),
        el('div', { class: 'pv-card-title' }, title),
        sub ? el('div', { class: 'pv-card-sub' }, sub) : null);
}
// Publish shell actions + attestation config for the React sidebar rows and
// the trajectory Attestation tab (overlay/brand + overlay/trajectory). The
// "Secure Hardware Attestation" row renders the SHARED @privasys/
// attestation-view against these; getTokenForAudience mints the
// attestation-server-audience token through the sealed AuthFrame (the same
// pattern chat.privasys.org uses).
// The signed-in user's Display Name, set once connect() resolves (the React
// rows mount only after the post-auth dsh boot, so it is ready by then).
let userDisplayName;

/** Decode one claim from a JWT payload (presentation only, no verification). */
function claimFromJwt(jwt, claim) {
    try {
        const b64 = String(jwt).split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
        const value = JSON.parse(atob(b64))[claim];
        return typeof value === 'string' && value.trim() ? value.trim() : undefined;
    } catch {
        return undefined;
    }
}

/** @type {any} */ (window).__PRIVASYS_SHELL__ = {
    logout: () => void logout(),
    userName: () => userDisplayName,
    attestUrl: CFG.attestBase + '/api/v1/apps/' + CFG.appId + '/attest',
    verifyQuoteUrl: CFG.verifyQuoteUrl,
    getTokenForAudience: async (audience) => {
        if (!frame) throw new Error('auth frame not ready');
        // Minted by the persistent session frame, beside the session's own token.
        return frame.token(audience);
    }
};

// --- go --------------------------------------------------------------------
start();
