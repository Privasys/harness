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
    // branded surface when a ceremony is needed. Everything around the sealed
    // channel is the SDK's own screens too (sdk 1.6.0): "Connecting securely"
    // while it opens, the approval of an updated harness or platform (asked
    // only after the person's tap), the wait on the phone, a busy or
    // restarting enclave. The shell draws none of it.
    gate.replaceChildren();
    gate.classList.remove('pv-hidden');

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
        if (channel.transport !== 'sealed') {
            showAuthFallback(
                'Signed in, but the enclave returned no sealed session. The harness ' +
                'requires end-to-end encryption. Please try again.',
                false
            );
            return;
        }
        sealed = channel;
        // The Privasys ID session ended (signed out in another tab, expired):
        // back to the product page, which offers the sign-in. The gate this
        // page mounted is hidden by now, so a sign-in drawn in it would not
        // be seen; and a reload asks nothing of the phone.
        // Another person signing in, in another tab, also starts again: this
        // page's dsh (its workers, files and UI) belongs to the person who
        // signed in here, and must never carry on over a channel bound to
        // someone else's session.
        const signedInAs = claimFromJwt(session.token, 'sub');
        frame.onSessionChange((s) => {
            if (!s || !s.token) { location.reload(); return; }
            if (signedInAs && claimFromJwt(s.token, 'sub') !== signedInAs) location.reload();
        });
        // Sealed or nothing: dsh's traffic runs over this channel object, so it
        // carries on only while the channel stays sealed. The SDK never
        // downgrades a sealed channel in place; this is insurance.
        channel.onState(() => { if (channel.transport !== 'sealed') location.reload(); });
        onAuthenticated();
    } catch (err) {
        const code = /** @type {any} */ (err)?.code;
        if (code === 'cancelled') {
            // Closing the sign-in, or "Not now" on the SDK's approval
            // screen, returns to the product page.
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

// --- sealed transport injection (dsh @Remote gateway) ----------------------
// dsh reads one global seam, `window.__DSH_TRANSPORT__ = { fetch }`, for all
// unary /api RPC, and opens ONE multiplexed WebSocket at `/api/remote.mux` for
// events and every @Remote stream. Both go over the sealed channel to the
// harness enclave, so no dsh transport source is patched:
//   * fetch -> channel.fetch(): the SDK puts concurrent sealed requests on
//     the wire in counter order (the relay refuses an out-of-order frame as a
//     replay), and releases a call that has hung for 30 s.
//   * /api/remote.mux and the harness's own /privasys/*/events sockets ->
//     channel.webSocket(path, { messages: 'text' }), which has the browser
//     WebSocket's surface; dsh's mux client and the overlay sockets each
//     redial with their own back-off.
const MUX_PATH = '/api/remote.mux';
// The proxy's own sealed event sockets (capability_api.go): /privasys/*/events.
const HARNESS_EVENTS_PREFIX = '/privasys/';

// Sealed wire v1 carries the app's status but none of its headers: the SDK
// hands the page the envelope's own content-type
// (application/privasys-sealed+cbor or ...-sealed-stream+cbor). dsh picks the
// parser of an /api RPC answer by its content-type, and answers carrying bytes
// (workspaceFiles.readBytes: the file preview) are multipart/form-data, so the
// page parsed the multipart body as JSON and failed ("JSON.parse: unexpected
// non-digit"). On v1 only, an RPC answer that opens with a multipart boundary
// line is given back its multipart content-type with that boundary; any other
// is given no content-type rather than the envelope's. Sealed wire v2 seals the
// app's own headers, so an answer on v2 never carries the envelope's type and
// passes through untouched: this retires itself once the runtime offers v2.
const SEALED_ENVELOPE_TYPE = 'application/privasys-sealed';
const MULTIPART_BOUNDARY = /^[0-9A-Za-z'()+_,\-./:=? ]{0,69}[0-9A-Za-z'()+_,\-./:=?]$/;

/** The boundary named by a multipart body's opening line, or null. */
function multipartBoundary(head) {
    if (head.length < 4 || head[0] !== 0x2d || head[1] !== 0x2d) return null;
    const end = head.indexOf(0x0d, 2);
    if (end < 3 || end > 72 || head[end + 1] !== 0x0a) return null;
    const boundary = new TextDecoder().decode(head.subarray(2, end));
    return MULTIPART_BOUNDARY.test(boundary) ? boundary : null;
}

async function withRpcContentType(response) {
    const type = response.headers.get('content-type') || '';
    if (!type.startsWith(SEALED_ENVELOPE_TYPE) || response.body === null) return response;
    const reader = response.body.getReader();
    const first = await reader.read();
    const head = first.done ? new Uint8Array(0) : first.value;
    const headers = new Headers(response.headers);
    headers.delete('content-type');
    const boundary = multipartBoundary(head);
    if (boundary !== null) headers.set('content-type', `multipart/form-data; boundary="${boundary}"`);
    const body = new ReadableStream({
        start(controller) {
            if (head.length > 0) controller.enqueue(head);
            if (first.done) controller.close();
        },
        async pull(controller) {
            const next = await reader.read();
            if (next.done) controller.close();
            else controller.enqueue(next.value);
        },
        cancel(reason) { return reader.cancel(reason); },
    });
    return new Response(body, { status: response.status, statusText: response.statusText, headers });
}

function installSealedTransport(channel) {
    // Sealed or nothing, checked on every call and socket, not only on a
    // state event: a channel whose transport changed in place sends nothing.
    function requireSealed() {
        if (channel.transport === 'sealed') return;
        location.reload();
        throw new Error('the harness channel is no longer sealed');
    }
    async function sealedFetch(input, init) {
        requireSealed();
        const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const url = new URL(raw, location.origin);
        // dsh's hot-module-reload channel: an event stream the client opens at
        // boot. The hmr row is not in this composition (gen-bundle.mjs), so
        // the right answer is the 404 the Host gives, and it is given here
        // without a sealed frame: as a sealed call it answered nothing and
        // held the calls behind it for 30 s (2026-10-27).
        if (url.pathname === '/plugins/events') return new Response(null, { status: 404 });
        // The path only: the page's origin is not the enclave's host.
        // timeout 0: no deadline of the SDK's own (60 s by default). Some
        // calls rightly wait longer (an upload, a request held for the
        // wallet), and dsh aborts its own through init.signal, as before.
        const response = await channel.fetch(url.pathname + url.search, { ...init, timeout: 0 });
        const method = (init && init.method ? init.method : 'GET').toUpperCase();
        if (method === 'POST' && url.pathname.startsWith('/api/')) return withRpcContentType(response);
        return response;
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
    // composer showed "Upload failed"). The hook sends it over the channel
    // like any other call; channel.fetch reads a Blob or stream body in full.
    /** @type {any} */ (window).__DSH_FILE_UPLOAD__ = { fetch: sealedFetch };

    // Files to and from the holder's Drive, through Drive's own picker.
    installDrivePick(sealedFetch);

    // Event downlink: route ONLY the mux socket and the harness's own event
    // sockets over the channel. A socket is the one carrier the relay does
    // not serialise, so a push that must wait for the wallet never sits in
    // front of dsh's calls (a request the proxy held for 25 s made every
    // workspace action queue behind it, 2026-09-18). Every other URL gets
    // the native WebSocket.
    const NativeWebSocket = window.WebSocket;
    function sealedPath(u) {
        try {
            const url = new URL(u, location.origin);
            const p = url.pathname;
            if (p === MUX_PATH || (p.startsWith(HARNESS_EVENTS_PREFIX) && p.endsWith('/events'))) {
                return p + url.search;
            }
        } catch { /* not a URL: native */ }
        return null;
    }
    function InterceptingWebSocket(url, protocols) {
        const path = sealedPath(url);
        if (path !== null) {
            requireSealed();
            return channel.webSocket(path, { messages: 'text' });
        }
        return new NativeWebSocket(url, protocols);
    }
    InterceptingWebSocket.prototype = NativeWebSocket.prototype;
    for (const k of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) {
        InterceptingWebSocket[k] = NativeWebSocket[k];
    }
    /** @type {any} */ (window).WebSocket = InterceptingWebSocket;
}

// --- Drive picker -------------------------------------------------------------
// window.__PRIVASYS_DRIVE_PICK__ = { open(sessionId), save(path) }, called by
// two controls in dsh's own chrome (overlay 2e5), never by anything the agent
// renders. Each call opens Drive's picker in a top-level popup on the click
// itself, where the holder chooses (Drive draws the choice and the confirm),
// and accepts exactly one answer: from that popup, from Drive's origin, with
// this click's nonce. The pick's grant ids go from that answer straight to the
// proxy over the sealed session (proxy/cmd/egress-proxy/drivepick.go); they
// are not logged, not stored, and never handed to dsh.
const DRIVE_PICK_TYPE = 'privasys-drive-pick';
const DRIVE_PICK_DEADLINE_MS = 15 * 60 * 1000;

function installDrivePick(sealedFetch) {
    /** @type {Promise<any> | null} */
    let config = null;
    function loadConfig() {
        if (config === null) {
            config = sealedFetch('/privasys/drive/pick/config')
                .then((r) => (r.ok ? r.json() : { available: false }))
                .catch(() => { config = null; return { available: false }; });
        }
        return config;
    }
    void loadConfig();

    function randomNonce() {
        const b = new Uint8Array(32);
        crypto.getRandomValues(b);
        return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    }

    // Opens the popup synchronously (the click is the gesture), then points it
    // at Drive once the coordinates are known, and waits for its one answer.
    function pick(mode, name) {
        const popup = window.open('about:blank', '_blank', 'popup,width=760,height=680');
        if (!popup) return Promise.reject(new Error('The browser blocked the Drive window. Allow pop-ups for this site and try again.'));
        const nonce = randomNonce();
        return loadConfig().then((cfg) => {
            if (!cfg || !cfg.available || typeof cfg.drive_origin !== 'string' || typeof cfg.app_id !== 'string') {
                try { popup.close(); } catch { /* already closed */ }
                throw new Error('Drive is not available in this harness.');
            }
            const driveOrigin = new URL(cfg.drive_origin).origin;
            const url = new URL('/pick', driveOrigin);
            url.searchParams.set('mode', mode);
            url.searchParams.set('app', cfg.app_id);
            url.searchParams.set('nonce', nonce);
            if (mode === 'save' && name) url.searchParams.set('name', name);
            popup.location.replace(url.href);
            return new Promise((resolve, reject) => {
                let settled = false;
                const finish = (fn, value) => {
                    if (settled) return;
                    settled = true;
                    window.removeEventListener('message', onMessage);
                    clearInterval(watch);
                    clearTimeout(deadline);
                    try { popup.close(); } catch { /* already closed */ }
                    fn(value);
                };
                function onMessage(event) {
                    if (event.source !== popup || event.origin !== driveOrigin) return;
                    const d = event.data;
                    if (!d || d.type !== DRIVE_PICK_TYPE || d.nonce !== nonce) return;
                    if (d.mode !== mode || d.app_id !== cfg.app_id) {
                        finish(reject, new Error('Drive answered for another request.'));
                        return;
                    }
                    if (d.cancelled) { finish(resolve, null); return; }
                    finish(resolve, Array.isArray(d.items) ? d.items : []);
                }
                window.addEventListener('message', onMessage);
                const watch = setInterval(() => { if (popup.closed) finish(resolve, null); }, 1000);
                const deadline = setTimeout(() => finish(reject, new Error('The Drive window timed out.')), DRIVE_PICK_DEADLINE_MS);
            });
        });
    }

    // Only the fields the proxy needs, so nothing else from the answer travels.
    function pickItem(it) {
        return {
            grant_id: String(it.grant_id || ''),
            tenant_id: String(it.tenant_id || ''),
            node_id: String(it.node_id || ''),
            name: String(it.name || ''),
            expires_unix: Number(it.expires_unix || 0),
        };
    }

    async function post(path, body) {
        const r = await sealedFetch(path, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
        });
        let out = {};
        try { out = await r.json(); } catch { /* status alone */ }
        if (!r.ok) throw new Error(out.error || `HTTP ${r.status}`);
        return out;
    }

    async function open(sessionId) {
        try {
            const items = await pick('open');
            if (items === null) return null;
            if (items.length === 0) return null;
            const out = await post('/privasys/drive/pick/open', {
                session_id: typeof sessionId === 'string' ? sessionId : '',
                items: items.map(pickItem),
            });
            const saved = Array.isArray(out.saved) ? out.saved : [];
            const errors = Array.isArray(out.errors) ? out.errors : [];
            if (saved.length > 0) {
                driveNotice(`${saved.length === 1 ? `${saved[0].name} was` : `${saved.length} files were`} copied into the workspace, in "From Drive".`);
            }
            if (errors.length > 0) driveNotice(`${errors[0].name}: ${errors[0].error}`, true);
            return { copied: saved.map((s) => s.name) };
        } catch (e) {
            driveNotice(e instanceof Error ? e.message : 'Adding from Drive failed.', true);
            throw e;
        }
    }

    async function save(path) {
        try {
            const name = String(path || '').split('/').pop() || '';
            const items = await pick('save', name);
            if (items === null || items.length === 0) return null;
            const out = await post('/privasys/drive/pick/save', { path, item: pickItem(items[0]) });
            driveNotice(`Saved to Drive as ${out.name || name}.`);
            return { name: out.name || name };
        } catch (e) {
            driveNotice(e instanceof Error ? e.message : 'Saving to Drive failed.', true);
            throw e;
        }
    }

    // The controls are drawn only where the hook exists, so it is installed
    // only once the proxy says the picker is on for this deployment: no
    // button that can only fail.
    void loadConfig().then((cfg) => {
        if (cfg && cfg.available === true) {
            /** @type {any} */ (window).__PRIVASYS_DRIVE_PICK__ = Object.freeze({ open, save });
        }
    });
}

// A short notice in the shell's own layer, as text only.
let driveNoticeTimer = 0;
function driveNotice(text, isError) {
    let box = document.getElementById('privasys-drive-notice');
    if (!box) {
        box = document.createElement('div');
        box.id = 'privasys-drive-notice';
        box.setAttribute('role', 'status');
        box.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147483000;'
            + 'max-width:min(560px,90vw);padding:10px 14px;border-radius:10px;font:14px/1.4 system-ui,sans-serif;'
            + 'box-shadow:0 4px 18px rgba(0,0,0,.18);background:#fff;color:#1f2329;border:1px solid #e3e5e8';
        document.body.appendChild(box);
    }
    box.textContent = String(text);
    box.style.borderColor = isError ? '#e5484d' : '#e3e5e8';
    box.hidden = false;
    clearTimeout(driveNoticeTimer);
    driveNoticeTimer = window.setTimeout(() => { box.hidden = true; }, 7000);
}

// The channel's health is the SDK's (sdk 1.6.0): a banner while it
// reconnects on its own; when it cannot go on without the person (the harness
// or the platform under it changed, the Privasys ID session ended), the
// screen that explains why, which asks the wallet only after a tap and brings
// back the same channel object dsh holds. The shell does nothing here.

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
