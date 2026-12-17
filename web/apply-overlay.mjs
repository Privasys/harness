// Apply the Privasys attested-harness web overlay onto a vendored dsh tree.
//
// This is the sanctioned patch-queue divergence (D8: extend-don't-fork), rebased
// for dsh v0.1.5-rc.2 (every anchor of the 0.1.5-alpha.2 rebase still holds:
// between alpha.2 and rc.2 only the DeepSeek catalogue moved, and not at our
// anchor; the alpha.2 rebase found the same for alpha.1:
// upstream left the webserver, connection, presets and bundle base untouched;
// that rebase covered the persona prefix/suffix split, and the one before it the
// @Remote gateway and the removal of APIProxy/AbstractApiClient). It:
//   1. copies NEW / replaced files (no rebase conflicts):
//        - apps/web/src/main.ts                    (gated boot)
//        - apps/web/index.html                     (shell script + roots)
//        - apps/web/public/privasys/*              (shell bundle + SDK IIFE)
//        - ui-brand-official Brand.tsx             (Privasys mark/name in the slots)
//        - favicon.svg                             (Privasys logo)
//   2. applies THREE anchored edits (fail the build if an anchor moved under a
//      re-pin — that is the signal to rebase the patch, never a silent skip):
//        (a) gateway mux server: accept binary WebSocket frames. The sealed relay
//            (enclave-os sessionrelay/websocket.go) writes client->app frames as
//            binary; dsh's server otherwise closes them 1003. rawText() already
//            decodes bytes as UTF-8, so we accept both opcodes.
//        (b) connection requestRejection: defer the alpha's browser launch-token
//            401 guard to the attested ingress. On the confidential platform dsh
//            is reachable only via the enclave manager -> in-TCB egress-proxy
//            (trusted Host); the sealed session the manager already terminated IS
//            the auth, and the sealed relay cannot carry dsh's per-process cookie.
//        (b') webserver: with DSH_INGRESS_TOKEN set, refuse every request and
//            upgrade that does not carry it. One dsh per user (WS5) puts several
//            users' processes on one loopback; only the proxy holds each token.
//
// The sealed TRANSPORT is injected at runtime by the vanilla shell
// (privasys-shell.js: window.__DSH_TRANSPORT__.fetch + a mux WebSocket adapter),
// so NO dsh transport source is patched (the old privasys-api-client.ts,
// client/index.ts selector, tsconfig entry and 426 fence edits are all gone).
// No package.json is touched, so the frozen lockfile still holds.
//
// Usage: node apply-overlay.mjs <dsh-root>
import { readFileSync, writeFileSync, copyFileSync, mkdirSync, readdirSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const dsh = process.argv[2]
if (!dsh) {
  console.error('usage: node apply-overlay.mjs <dsh-root>')
  process.exit(1)
}

function edit(rel, transforms) {
  const path = join(dsh, rel)
  let src = readFileSync(path, 'utf8')
  for (const [label, find, replace] of transforms) {
    if (!src.includes(find)) {
      throw new Error(`overlay anchor MISSING in ${rel}: "${label}". Upstream changed — rebase the patch.`)
    }
    // An anchor must name ONE place: replace() patches the first match only,
    // so a second copy upstream adds would silently take the edit away from
    // the place it was meant for (the reproducibility fold went to a refusal
    // branch from dsh 0.2.2-rc.4 on, and no reply carried its seed).
    if (src.indexOf(find) !== src.lastIndexOf(find)) {
      throw new Error(`overlay anchor AMBIGUOUS in ${rel}: "${label}" matches more than once. Widen it.`)
    }
    src = src.replace(find, replace)
  }
  writeFileSync(path, src)
  console.log(`[overlay] patched ${rel}`)
}

function put(rel, from) {
  const dest = join(dsh, rel)
  mkdirSync(dirname(dest), { recursive: true })
  copyFileSync(join(here, from), dest)
  console.log(`[overlay] wrote ${rel}`)
}

// write puts a file this script composed (from the deployment's tool list,
// say) where put copies one authored beside it. A file that already exists
// at the pin is not written over: that would be an unanchored edit.
function write(rel, content) {
  const dest = join(dsh, rel)
  if (existsSync(dest)) throw new Error(`overlay: ${rel} exists at the pin; a composed file must be new`)
  mkdirSync(dirname(dest), { recursive: true })
  writeFileSync(dest, content)
  console.log(`[overlay] wrote ${rel}`)
}

// --- brand --------------------------------------------------------------------
// One main, several brands: HARNESS_BRAND names a directory under brands/
// whose brand.json carries the product name, and whose optional files replace
// the Privasys defaults (FishLogo.tsx, BrandWordmark.tsx, favicon.svg, which
// is also the gate's app icon, lockup.svg, the gate's pitch logo, and
// landing.js with landing.css, the signed-out home page). A
// brand is an argument rather than a fork, so a dsh re-pin is done once.
const BRAND = process.env.HARNESS_BRAND || 'privasys'
if (!/^[a-z][a-z0-9-]{0,62}$/.test(BRAND)) throw new Error(`overlay: bad HARNESS_BRAND "${BRAND}"`)
const brandDir = join(here, '..', 'brands', BRAND)
const BRAND_TITLE = JSON.parse(readFileSync(join(brandDir, 'brand.json'), 'utf8')).title
if (!BRAND_TITLE) throw new Error(`overlay: brands/${BRAND}/brand.json has no title`)
console.log(`[overlay] brand ${BRAND} ("${BRAND_TITLE}")`)

// The brand's legal pages, linked from the User menu. A brand that names none
// gets the platform's: Privasys runs the harness whatever its name.
const BRAND_LEGAL = {
  privacy: 'https://privasys.org/legal/privacy',
  terms: 'https://privasys.org/legal/terms',
  ...(JSON.parse(readFileSync(join(brandDir, 'brand.json'), 'utf8')).legal ?? {}),
}
for (const [k, v] of Object.entries(BRAND_LEGAL)) {
  if (!/^https:\/\/[^\s"'<>]+$/.test(String(v))) throw new Error(`overlay: brands/${BRAND}/brand.json legal.${k} is not an https URL`)
}

// mustExist guards a file the overlay REPLACES whole: put() would otherwise
// write an orphan beside an upstream file that moved, and the build would keep
// upstream's version (0.3.0-alpha.1 moved ui-primitives into src/client/).
function mustExist(rel) {
  if (!existsSync(join(dsh, rel))) throw new Error(`overlay: ${rel} is not at the pin, so the file it replaces moved. Rebase the overlay.`)
}

// brandPut copies the brand's own file when it has one, else the default.
function brandPut(rel, from, brandFile) {
  const own = join(brandDir, brandFile)
  put(rel, existsSync(own) ? join('..', 'brands', BRAND, brandFile) : from)
}

// brandText puts the product name into a file the overlay wrote, at every
// place the Privasys name stands. None found means the file moved: fail.
function brandText(rel) {
  const path = join(dsh, rel)
  const src = readFileSync(path, 'utf8')
  if (!src.includes('Privasys Harness')) throw new Error(`overlay: no product name in ${rel} to brand`)
  writeFileSync(path, src.split('Privasys Harness').join(BRAND_TITLE))
  console.log(`[overlay] branded ${rel}`)
}

// --- 1. new / replaced files ------------------------------------------------
mustExist('apps/web/src/main.ts')
put('apps/web/src/main.ts', 'overlay/apps-web/main.ts')
mustExist('apps/web/index.html')
put('apps/web/index.html', 'overlay/apps-web/index.html')
// Shell assets served as static public files by vite (public/ -> dist/).
put('apps/web/public/privasys/privasys-shell.js', 'privasys-shell.js')
put('apps/web/public/privasys/privasys-shell.css', 'privasys-shell.css')
put('apps/web/public/privasys/privasys-auth-client.iife.js', 'vendor/privasys-auth-client.iife.js')
// The landing page's typeface (Inter, SIL Open Font License; the licence rides along).
put('apps/web/public/privasys/InterVariable.woff2', 'vendor/InterVariable.woff2')
put('apps/web/public/privasys/InterVariable-LICENSE.txt', 'vendor/InterVariable-LICENSE.txt')
// The shared Privasys header and footer styles (@privasys/ui), synced by
// sync-privasys-ui.mjs; the home page attaches them while it shows.
put('apps/web/public/privasys/privasys-ui.css', 'vendor/privasys-ui.css')
brandPut('apps/web/public/privasys/privasys-logo.mini.svg', 'vendor/privasys-logo.mini.svg', 'favicon.svg')
brandPut('apps/web/public/privasys/privasys-harness-logo.svg', 'vendor/privasys-harness-logo.svg', 'lockup.svg')
brandText('apps/web/index.html')
// The web app manifest is what an installed copy calls itself. Upstream's names
// DeepSeek and points at DeepSeek's artwork, so it takes the product name and
// the brand's mark, which is already served unsealed.
{
  const path = join(dsh, 'apps/web/public/manifest.webmanifest')
  const manifest = JSON.parse(readFileSync(path, 'utf8'))
  writeFileSync(path, JSON.stringify({
    ...manifest,
    name: BRAND_TITLE,
    short_name: BRAND_TITLE,
    icons: [{ src: 'favicon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
  }, null, 2) + '\n')
  console.log('[overlay] branded apps/web/public/manifest.webmanifest')
}
brandText('apps/web/public/privasys/privasys-shell.js')
// The landing page links the brand's own legal pages.
{
  const path = join(dsh, 'apps/web/public/privasys/privasys-shell.js')
  const src = readFileSync(path, 'utf8')
  const legal = /const LANDING_LEGAL = \/\* privasys-legal \*\/ \{[^}]*\};/
  if (!legal.test(src)) throw new Error('overlay: no legal links in privasys-shell.js to brand')
  writeFileSync(path, src.replace(legal, 'const LANDING_LEGAL = /* privasys-legal */ ' +
    JSON.stringify({ privacy: BRAND_LEGAL.privacy, terms: BRAND_LEGAL.terms }) + ';'))
}
// A brand with its own home page (landing.js and landing.css) shows it to
// signed-out visitors in place of the Privasys one.
if (existsSync(join(brandDir, 'landing.js'))) {
  if (!existsSync(join(brandDir, 'landing.css'))) throw new Error(`overlay: brands/${BRAND}/landing.js needs a landing.css`)
  put('apps/web/public/privasys/brand-landing.js', join('..', 'brands', BRAND, 'landing.js'))
  put('apps/web/public/privasys/brand-landing.css', join('..', 'brands', BRAND, 'landing.css'))
  edit('apps/web/public/privasys/privasys-shell.js', [
    ['brand home page', 'const BRAND_LANDING = /* privasys-brand-landing */ null;',
      "const BRAND_LANDING = /* privasys-brand-landing */ '/privasys/brand-landing.js';"],
  ])
}
// Rebrand at the SOURCE: FishLogo/BrandWordmark in ui-primitives carry every
// brand surface (the sidebar mark, the wordmark, and the conversation hero's
// animated fallback, which composes its own svg from FISH_LOGO_PATH) — so the
// stock ui-brand-official Brand.tsx needs no override on the alpha. Its
// index.ts IS overridden: it keeps upstream's brand registrations and adds the
// two Privasys sidebar-foot rows (Attestation "Verified" + User/Sign out) into
// the sidebar.footer.action list slot, next to Settings.
mustExist('packages/client/ui-primitives/src/client/FishLogo.tsx')
brandPut('packages/client/ui-primitives/src/client/FishLogo.tsx', 'overlay/brand/FishLogo.tsx', 'FishLogo.tsx')
mustExist('packages/client/ui-primitives/src/client/BrandWordmark.tsx')
brandPut('packages/client/ui-primitives/src/client/BrandWordmark.tsx', 'overlay/brand/BrandWordmark.tsx', 'BrandWordmark.tsx')
mustExist('packages/client/ui-brand-official/src/client/index.ts')
put('packages/client/ui-brand-official/src/client/index.ts', 'overlay/brand/index.ts')
put('packages/client/ui-brand-official/src/client/PrivasysRows.tsx', 'overlay/brand/PrivasysRows.tsx')
write('packages/client/ui-settings-general/src/client/privasys-legal.ts',
  `/** The brand's legal pages (brand.json "legal"), written by the overlay. */\n` +
  `export const PRIVASYS_LEGAL = ${JSON.stringify({ privacy: BRAND_LEGAL.privacy, terms: BRAND_LEGAL.terms })} as const\n`)
// The foot rows are dsh's own foot control (Settings trigger / Cordis badge
// geometry, dsh icons, StateDot status, Menu and Modal primitives) — one
// shared row component and one CSS module. ui-brand-official ships no CSS
// modules of its own, so the ambient module declaration rides along.
put('packages/client/ui-brand-official/src/client/PrivasysFootRow.tsx', 'overlay/brand/PrivasysFootRow.tsx')
put('packages/client/ui-brand-official/src/client/PrivasysFoot.module.css', 'overlay/brand/PrivasysFoot.module.css')
mustExist('packages/client/ui-brand-official/src/css-modules.d.ts')
put('packages/client/ui-brand-official/src/css-modules.d.ts', 'overlay/brand/css-modules.d.ts')
mustExist('apps/web/public/favicon.svg')
brandPut('apps/web/public/favicon.svg', 'vendor/privasys-logo.mini.svg', 'favicon.svg')

// --- 2a. gateway mux server: accept binary frames ---------------------------
edit('packages/api/gateway/src/stream-server.ts', [
  [
    'mux server binary-frame acceptance',
    // Only the rejection block is replaced: 0.2.1-alpha.3 added a liveness
    // heartbeat (this.alive()) to the same handler, which a restated
    // handler would have dropped.
    `        if (isBinary) {\n` +
      `          this.socket.close(1003, 'text messages required')\n` +
      `          return\n` +
      `        }\n`,
    `        // Privasys: the sealed relay (enclave-os sessionrelay/websocket.go)\n` +
      `        // writes client->app frames as binary; rawText() decodes\n` +
      `        // Buffer/ArrayBuffer as UTF-8, so both opcodes are accepted.\n` +
      `        void isBinary\n`,
  ],
])

// --- 2b. connection: defer the alpha's browser launch-token guard to the
//         attested ingress, for BOTH the /api fence and the index (GET /).
//         On the confidential platform dsh is reachable ONLY via the enclave
//         manager -> in-TCB egress-proxy (loopback), which forces a trusted
//         Host; the sealed CBOR-AES-GCM session the manager already terminated
//         IS the authentication, and the sealed relay cannot carry dsh's
//         per-process launch-token cookie. So a request that clears the
//         trusted-host fence is authenticated. (browserAuth still owns
//         authenticatedUrl + the token/cookie machinery for direct use.)
// dsh 0.2.3-alpha.1 moved credentials into a provider registry
// (connection.authentication) that both fenced entry points consult: admit()
// for the API and the 'webserver/authorize' hook for every route, the index
// among them. Only the "no provider accepted" refusal (401) changes, in those
// two places and nowhere else: a provider that accepts keeps its identity, a
// provider failure (503) still refuses, and the registry itself is untouched,
// so a caller that consults it directly without the fence (the remote
// sign-in plugin) gains nothing from this rule.
edit('packages/client/connection/src/rpc-host.ts', [
  [
    'authorize hook launch-token deferral',
    `      return 'rejection' in admission\n` +
      `        ? { kind: 'deny', status: admission.rejection }\n`,
    `      // Privasys: past the fence above, no credential means the attested\n` +
      `      // ingress (see note): the browser peer, never refused.\n` +
      `      if ('rejection' in admission && admission.rejection === 401) return { kind: 'allow', peer: this.browserPeer }\n` +
      `      return 'rejection' in admission\n` +
      `        ? { kind: 'deny', status: admission.rejection }\n`,
  ],
  [
    'admit launch-token deferral',
    `    if (this.disposed) return { rejection: 401 }\n` +
      `    return this.authentication.authenticate(request)\n`,
    `    if (this.disposed) return { rejection: 401 }\n` +
      `    // Privasys: past the fence, no credential means the attested ingress.\n` +
      `    const admission = this.authentication.authenticate(request)\n` +
      `    return 'rejection' in admission && admission.rejection === 401 ? { peer: this.browserPeer } : admission\n`,
  ],
])

// --- 2b'. webserver: one user per dsh process, one token per process.
//          Under the per-user proxy (WS5) every worker's dsh listens on a
//          loopback port that every process in the container can reach,
//          including the other users' sandboxed shells. 2b made "trusted Host"
//          equal "authenticated", which is right for the relay hop but not for
//          a loopback neighbour. With DSH_INGRESS_TOKEN set (the proxy mints
//          one per worker), the webserver refuses any request or upgrade that
//          does not carry it, before routing. Unset (legacy single-user
//          layout) nothing changes.
// 2c. Replayed time context. dsh's time-context plugin samples the clock at
//     every step and injects it as a user message, so the session record
//     carries the sampled time. On a replay the measured proxy normalises the
//     model leg to the RECORDED text (the model sees the original time), but
//     the record still showed a fresh clock, which reads as a broken replay
//     (2026-09-10, three times). The plugin now asks the proxy for the pinned
//     text of the next step before sampling, and injects that verbatim: the
//     record and the model leg agree. Any failure falls back to a fresh clock.
edit('packages/context/time-context/src/index.ts', [
  [
    'time-context: privasys pinned-time helper',
    `export const name = 'time-context'\n`,
    `export const name = 'time-context'\n` +
      `\n` +
      `// Privasys: an armed replay pins the time text of the next step (the\n` +
      `// measured proxy holds the recorded turn). Loopback only; the worker's own\n` +
      `// bearer names the user, so it can read nobody else's plan.\n` +
      `async function privasysPinnedTimeContext(session: string, signal: AbortSignal): Promise<string | undefined> {\n` +
      `  const base = process.env.DEEPSEEK_BASE_URL ?? ''\n` +
      `  const at = base.indexOf('/model/v1')\n` +
      `  const token = process.env.PRIVASYS_BEARER ?? ''\n` +
      `  if (at < 0 || token === '') return undefined\n` +
      `  const controller = new AbortController()\n` +
      `  const timer = setTimeout(() => { controller.abort() }, 2000)\n` +
      `  const stop = (): void => { controller.abort() }\n` +
      `  signal.addEventListener('abort', stop, { once: true })\n` +
      `  try {\n` +
      `    const url = base.slice(0, at) + '/privasys/replay/time-context?session=' + encodeURIComponent(session)\n` +
      `    const res = await fetch(url, { headers: { authorization: 'Bearer ' + token }, signal: controller.signal })\n` +
      `    if (!res.ok) return undefined\n` +
      `    const data = await res.json() as { pinned?: boolean; text?: string }\n` +
      `    return data.pinned === true && typeof data.text === 'string' && data.text !== '' ? data.text : undefined\n` +
      `  } catch {\n` +
      `    return undefined\n` +
      `  } finally {\n` +
      `    clearTimeout(timer)\n` +
      `    signal.removeEventListener('abort', stop)\n` +
      `  }\n` +
      `}\n`,
  ],
  [
    'time-context: inject the pinned text on a replay',
    `    const text = renderText(\n` +
      `      now,\n`,
    `    const pinned = await privasysPinnedTimeContext(agent.session.id, signal)\n` +
      `    const text = pinned ?? renderText(\n` +
      `      now,\n`,
  ],
])

edit('packages/host/webserver/src/index.ts', [
  [
    'ingress token helper (after injections import)',
    `import { renderIndexInjections, type IndexInjection } from './injections.ts'\n`,
    `import { renderIndexInjections, type IndexInjection } from './injections.ts'\n` +
      `import { timingSafeEqual } from 'node:crypto'\n` +
      `\n` +
      `// Privasys: the token the measured proxy presents on every request when\n` +
      `// this process serves one user among several (see createServer below).\n` +
      `const PRIVASYS_INGRESS_TOKEN = process.env.DSH_INGRESS_TOKEN ?? ''\n` +
      `function privasysIngressAdmits(req: IncomingMessage): boolean {\n` +
      `  if (PRIVASYS_INGRESS_TOKEN === '') return true\n` +
      `  const value = req.headers['x-privasys-ingress-token']\n` +
      `  if (typeof value !== 'string' || value.length !== PRIVASYS_INGRESS_TOKEN.length) return false\n` +
      `  return timingSafeEqual(Buffer.from(value), Buffer.from(PRIVASYS_INGRESS_TOKEN))\n` +
      `}\n`,
  ],
  [
    'ingress token gate on requests',
    // 0.2.1-alpha.2: the request path is one `listener` shared by the HTTP and
    // the new native-HTTPS server, so this single gate covers both.
    `    const listener = (req: IncomingMessage, res: ServerResponse): void => {\n` +
      `      const next = (): void => {\n`,
    `    const listener = (req: IncomingMessage, res: ServerResponse): void => {\n` +
      `      // Privasys: only the proxy that started this process may use it.\n` +
      `      if (!privasysIngressAdmits(req)) {\n` +
      `        res.writeHead(401)\n` +
      `        res.end('unauthorized')\n` +
      `        return\n` +
      `      }\n` +
      `      const next = (): void => {\n`,
  ],
  [
    'ingress token gate on upgrades',
    `      this.server.on('upgrade', (req, socket, head) => {\n` +
      `        const onError = (error: Error): void => {\n`,
    `      this.server.on('upgrade', (req, socket, head) => {\n` +
      `        // Privasys: same gate as the request path.\n` +
      `        if (!privasysIngressAdmits(req)) {\n` +
      `          socket.destroy()\n` +
      `          return\n` +
      `        }\n` +
      `        const onError = (error: Error): void => {\n`,
  ],
])

// --- 2c. agent presets: the attested MCP fleet replaces the built-in web tool
// Each agent preset mounts `tool-web` in its OWN composition tree, which
// profile patches do not reach — the row would wait on the missing `web`
// service forever and the whole preset fails to mount. In its place the three
// attested platform tools are composed HERE, in the preset, not in the
// deployment profile: preset rows are what the Settings "Plugins" inventory
// lists as session plugins (the deployment plane is collapsed under it), and
// the preset layer is where per-preset activation lives — first-class,
// visible, toggleable rows instead of invisible plumbing. mcp-client reserves
// its serverName per standing preset scope (scopeOf(ctx)), so all three
// presets can mount the same fleet without a namespace collision, and each
// preset mounts ONCE per process — three shim connections per preset, local
// and stateless.
// dsh 0.1.7: a preset is a '@deepseek-ai/dsh-agent-preset' declaration in the
// web-app bundle, and its plugin rows are nested under config.plugins, so the
// swap happens ten columns in. INDENT re-indents a block written at column 0.
const PRESET_INDENT = ' '.repeat(10)
const indent = (block) => block.split('\n').filter((line, i, all) => line !== '' || i < all.length - 1)
  .map((line) => (line === '' ? '' : PRESET_INDENT + line)).join('\n') + '\n'
const TOOL_WEB_BLOCK = indent(
  `- id: tool-web\n` +
  `  name: '@deepseek-ai/dsh-tool-web'\n` +
  `  config:\n` +
  `    fetch: true\n` +
  `    searchTimeoutMs: 60000\n`)
const mcpFleetRow = (id, server) =>
  `- id: ${id}\n` +
  `  name: '@deepseek-ai/dsh-mcp-client'\n` +
  `  config:\n` +
  `    transport: streamable-http\n` +
  `    serverName: ${server}\n` +
  `    url: http://127.0.0.1:9411/tool/${server}/mcp\n` +
  `    headers:\n` +
  `      authorization: !!js "'Bearer ' + (process.env.PRIVASYS_BEARER || '')"\n` +
  `    failOnStartupError: false\n`
// The tool list is the deployment's (Dockerfile ARG HARNESS_TOOLS, handed to
// this script in the environment): one row per attested tool, each pointing
// at the proxy's /tool/<name>/mcp, plus the harness's own access server
// (proxy access.go), which lists what the user approved and asks their wallet
// for more so the agent can raise a missing approval in the conversation.
// A tool named here without a host at runtime degrades to nothing (the proxy
// answers 404 and failOnStartupError keeps the preset up).
const HARNESS_TOOLS = (process.env.HARNESS_TOOLS ?? 'web_search web_reader drive')
  .split(/[\s,]+/).filter(Boolean)
for (const tool of HARNESS_TOOLS) {
  if (!/^[a-z][a-z0-9_]*$/.test(tool)) throw new Error(`HARNESS_TOOLS: "${tool}" is not a tool name (lowercase, digits, underscores)`)
}
const MCP_FLEET_ROWS =
  `# Privasys: the built-in web tool is replaced by the attested MCP fleet —\n` +
  `# each row is one attested platform tool app behind the in-TCB egress proxy\n` +
  `# (mutual RA-TLS, DepSet-gated). failOnStartupError: false so an unreachable\n` +
  `# tool app degrades that tool, never the whole preset.\n` +
  HARNESS_TOOLS.map((tool) => mcpFleetRow(tool.replace(/_/g, '-'), tool) + `\n`).join('') +
  mcpFleetRow('access', 'access') + `\n` +
  // The harness's agents server (proxy agents.go): the chat writes an agent's
  // folder into the holder's Drive through it, and reads which agents exist.
  mcpFleetRow('agents', 'agents')
console.log(`[overlay] attested tools: ${HARNESS_TOOLS.join(', ')} (+ access, agents)`)
// Mid-transcript rewriting of tool results is a prefix-cache killer for the
// confidential backend: a rewritten result changes the prefix every later
// turn shares, so the engine re-reads the whole conversation. The bundle
// drops the host-plane row (web/gen-bundle.mjs), but since dsh 0.1.7 every
// preset mounts its own copy inside its compaction group, where a dropped
// bundle row does not reach it. Disabled rather than removed, so the
// composed preset still says what this deployment decided and why.
const PRUNER_ROW =
  `              - id: tool-result-pruner\n` +
  `                name: '@deepseek-ai/dsh-compaction-tool-result-pruner'\n` +
  `                config:\n` +
  `                  thresholdChars: 8192`
const PRUNER_ROW_DISABLED =
  `              # Privasys: rewriting a tool result mid-transcript would\n` +
  `              # invalidate the prefix every later turn of this session\n` +
  `              # shares on the confidential backend.\n` +
  `              - id: tool-result-pruner\n` +
  `                name: '@deepseek-ai/dsh-compaction-tool-result-pruner'\n` +
  `                disabled: true\n` +
  `                config:\n` +
  `                  thresholdChars: 8192`
for (const preset of ['standard', 'ptc', 'cordis']) {
  edit(`packages/bundle/web-app/presets/${preset}.patch.yml`, [
    [`preset ${preset} attested-fleet swap`, TOOL_WEB_BLOCK, indent(MCP_FLEET_ROWS)],
    [`preset ${preset} pruner off`, PRUNER_ROW, PRUNER_ROW_DISABLED],
  ])
}

// dsh 0.2.3-alpha.1 replaced the Plugins inventory, whose mcp-client cards
// all read "mcp-client", with a page per package that lists each row by its
// id, so the patch that titled those cards by entry id is gone.

// --- 2d. cache_salt: partition the confidential backend's prefix cache ------
// vLLM behind Confidential AI supports a per-request `cache_salt`; dsh's
// designed seam is the deepseek-llm-api-extensions registry (extra top-level
// body fields, sessionId provided per request). Self-register in the registry's
// constructor so no extra plugin row or package is needed; the session id is
// stable per session and unique across sessions — exactly the salt contract.
edit('packages/llm/deepseek-llm-api-extensions/src/types.ts', [
  [
    'extension map cache_salt merge',
    `export interface DeepSeekLlmApiExtensionMap {}`,
    `export interface DeepSeekLlmApiExtensionMap {\n` +
      `  /** Privasys: per-session prefix-cache partition salt (vLLM cache_salt). */\n` +
      `  cache_salt: string\n` +
      `}`,
  ],
])
edit('packages/llm/deepseek-llm-api-extensions/src/index.ts', [
  [
    'registry constructor cache_salt registration',
    `  constructor(ctx: Context) {\n` +
      `    super(ctx, 'deepseekLlmApiExtensions')\n` +
      `  }`,
    `  constructor(ctx: Context) {\n` +
      `    super(ctx, 'deepseekLlmApiExtensions')\n` +
      `    // Privasys: partition the confidential backend's prefix cache per\n` +
      `    // session (vLLM cache_salt) so sessions never share cached prefixes.\n` +
      `    this.register('cache_salt', {\n` +
      `      prepare: request => request.sessionId === undefined\n` +
      `        ? undefined\n` +
      `        : { value: request.sessionId },\n` +
      `    })\n` +
      `  }`,
  ],
])

// --- 2e. preset personas: Privasys identity ---------------------------------
// Preset dsh-persona rows SHADOW the deployment persona (same section name in
// the agent scope), so the profile-level Privasys persona never shows in
// preset sessions — rewrite the preset texts themselves. Since dsh
// 0.1.3-alpha.2 the persona is split into a `prefix` (identity, rendered as
// deployment:persona-prefix) and a `suffix` (rendered after first-party
// guidance); the working-directory line lives in the suffix and is kept as
// upstream wrote it — only the identity prefix is rebranded.
const PRIVASYS_PERSONA_PREFIX =
  `      You are a coding agent of the ${BRAND_TITLE}, powered by the {{model}} model running in a hardware-attested confidential enclave.`
for (const preset of ['standard', 'ptc']) {
  edit(`packages/bundle/web-app/presets/${preset}.patch.yml`, [
    [
      `preset ${preset} persona rebrand`,
      `              prefix: You are a coding agent powered by the {{model}} model.`,
      `              prefix: >-\n` + indent(PRIVASYS_PERSONA_PREFIX).replace(/\n$/, ''),
    ],
  ])
}
edit('packages/bundle/web-app/presets/cordis.patch.yml', [
  [
    'preset cordis persona rebrand',
    `              prefix: >-\n` +
      `                You are a coding agent powered by the {{model}} model.`,
    `              prefix: >-\n` + indent(PRIVASYS_PERSONA_PREFIX).replace(/\n$/, ''),
  ],
])


// The same V8-only comparison is duplicated in three more copies of the
// helper (upstream discussion #5709 counts four sites in total). core/tools
// guards TOOL JSON SCHEMAS, which is why Firefox lost tool calls specifically
// while plain chat still rendered; the other two cover the host runner and the
// PTC node runtime (json-wire.ts since 0.1.6), which use their own intrinsic-capture style.
for (const rel of [
  'packages/core/tools/src/json-schema.ts',
  'packages/extensions/cordis-host-runner/src/guard.ts',
]) {
  edit(rel, [
    [
      'engine-agnostic intrinsic constructor check',
      `    return constructor.name === name\n` +
        `      && constructor.prototype === prototype\n` +
        `      && Function.prototype.toString.call(constructor) === \`function \${name}() { [native code] }\``,
      `    // privasys: whitespace-normalised (see values/src/index.ts).\n` +
        `    return constructor.name === name\n` +
        `      && constructor.prototype === prototype\n` +
        `      && Function.prototype.toString.call(constructor).replace(/\\s+/g, ' ')\n` +
        `        === \`function \${name}() { [native code] }\``,
    ],
  ])
}
edit('packages/ptc-runtime/ptc-runtime-node/src/json-wire.ts', [
  [
    'engine-agnostic intrinsic constructor check (worker)',
    `    return constructor.name === name\n` +
      `      && constructor.prototype === prototype\n` +
      `      && intrinsicReflectApply(intrinsicFunctionToString, constructor, []) === \`function \${name}() { [native code] }\``,
    `    // privasys: whitespace-normalised (see values/src/index.ts).\n` +
      `    return constructor.name === name\n` +
      `      && constructor.prototype === prototype\n` +
      `      && String(intrinsicReflectApply(intrinsicFunctionToString, constructor, [])).replace(/\\s+/g, ' ')\n` +
      `        === \`function \${name}() { [native code] }\``,
  ],
])

// --- 2e1. bwrap: create a user namespace before the PID namespace -----------
// dsh's bwrap profile asks for --unshare-pid with no --unshare-user. That is
// fine on a developer laptop, where bwrap runs unprivileged and creates a user
// namespace of its own accord; it fails in our enclave container, where the
// process is uid 0 but the capability set has CAP_SYS_ADMIN dropped (measured
// 2026-09-06: CapEff=00000000a80425fb, the stock container set). bwrap then
// takes its privileged path, asks the kernel for a PID namespace directly, and
// gets:
//
//   bwrap: Creating new namespace failed: Operation not permitted
//
// which dsh reports only as the opaque "no sandbox backend is usable on this
// host", so every Bash call fails and the agent falls back to search tools.
//
// User namespaces themselves ARE permitted (`unshare -U true` exits 0,
// max_user_namespaces=59148), and adding --unshare-user does fix namespace
// creation — measured, it advances the failure to:
//
//   bwrap: Can't mount proc on /newroot/proc: Operation not permitted
//
// which is the second, separate restriction: the container's /proc is masked
// (the stock runtime hides /proc/kcore and friends), so the kernel does not
// consider it "fully visible" and refuses to mount a fresh procfs inside a
// nested user namespace. No argument ordering fixes that; only CAP_SYS_ADMIN
// or an unmasked /proc would, and neither belongs in an app container.
//
// So drop the PID namespace and the /proc mount as well. This costs nothing
// dsh actually promises: its sandbox vocabulary is explicitly file-effects
// only — "Network and process visibility are outside this vocabulary"
// (packages/sandbox/sandbox). The profile unshares PID anyway, which is a
// guarantee the surrounding API never makes and no caller can rely on. What
// remains — the read-only bind of /, the private /dev, the workspace-write
// bind and private /tmp — is the entire documented contract, intact.
//
// Trade-off, stated plainly: a sandboxed command can now see and signal other
// processes in this container. That is acceptable while a harness is
// single-user and the container is itself the tenancy boundary. It stops
// being acceptable when per-user worker processes share a container, which is
// exactly why the mutualisation plan puts execution isolation in per-user
// workers with their own uid rather than in dsh's sandbox
// (.operations/plans/harness-policies.md, v2).
//
// Upstreamable as a container-hosted-dsh fix (D8): unprivileged containers are
// a normal place to run an agent, and the PID namespace is not part of the
// sandbox's stated contract.
// 0.3.0-alpha.1 moved the profile into @deepseek-ai/dsh-util-bwrap.
edit('packages/util/bwrap/src/index.ts', [
  [
    'bwrap: user namespace, no pid namespace, no procfs mount',
    `  const args = ['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-pid', '--proc', '/proc', '--die-with-parent']`,
    `  const args = ['--unshare-user', '--ro-bind', '/', '/', '--dev', '/dev', '--die-with-parent']`,
  ],
])

// --- 2e3. Landlock: no partial confinement below ABI 3 ----------------------
// The image confines agent commands with dsh's Landlock launcher (built in the
// Dockerfile after this overlay; bwrap cannot start under the runtime's
// container hardening). Upstream accepts any Landlock ABI and only reports an
// older one as "partial". Below ABI 3 Landlock does not govern truncate(), and
// below ABI 2 cross-directory rename and link, so a confined command could
// still truncate a file outside its grant. Refuse instead: the launcher fails
// closed exactly as on a kernel without Landlock, dsh then finds no usable
// backend and refuses the command, and the boot smoke (entrypoint.sh) logs
// FAIL. ABI 3 and above stay "partial" only for newer accesses (device ioctl).
edit('native/system/packages/entry/src/main.c', [
  [
    'landlock-run: refuse ABI below 3',
    `  *partial = abi < MAX_ABI;\n`,
    `  /* Privasys: below ABI 3 truncate() (below 2, cross-directory rename and\n` +
    `   * link) escapes the ruleset. Refuse rather than confine partly. */\n` +
    `  if (abi < 3) return fail(NOT_ENFORCED_MESSAGE, "Landlock ABI below 3");\n` +
    `  *partial = abi < MAX_ABI;\n`,
  ],
])

// --- 2e4. no full access: nothing runs or writes outside the sandbox ----------
// dsh's `danger-full-access` mode runs commands and file writes unconfined.
// People will try to turn the agent against its holder through what it reads,
// so this deployment has no unconfined mode at all, however it is reached:
//   - the preset is not in the bundle's preset table (gen-bundle.mjs);
//   - the model cannot ask for it: the escalation ladder stops at
//     workspace-write, so `sandbox_permissions` never offers it and an
//     approval can never grant it;
//   - the policy resolver clamps it wherever it comes from (the deployment
//     default, a session's `sandbox/mode` event, an approved override, a
//     subagent's preset, a profile layer's `config`) to workspace-write, and
//     the write path for a session's mode refuses it;
//   - every executor that would run unconfined in that mode throws instead
//     (bash, the agent terminal, the person's terminal, file writes, the PTC
//     runtime), in case a policy reaches one without passing the resolver.
// The worker process itself also runs under a Landlock ruleset of its own
// (proxy workerconfine.go), which bounds what any of dsh's own spawns can do.
// Every anchor below fails the build if upstream moves it, and CI greps the
// patched tree for any remaining way in (.github/workflows/build.yml).
const PRIVASYS_NO_FULL_ACCESS = 'Full access is not available in this deployment: commands and file changes always run inside the sandbox.'
edit('packages/sandbox/sandbox/src/escalation.ts', [
  [
    'escalation ladder stops at workspace-write',
    `  'read-only': ['workspace-write', 'danger-full-access'],\n  'workspace-write': ['danger-full-access'],\n`,
    `  // Privasys: no escalation ever reaches danger-full-access (overlay 2e4).\n` +
    `  'read-only': ['workspace-write'],\n  'workspace-write': [],\n`,
  ],
  [
    'escalation targets without danger-full-access',
    `export const ESCALATION_TARGETS: readonly SandboxMode[] = ['workspace-write', 'danger-full-access']`,
    `export const ESCALATION_TARGETS: readonly SandboxMode[] = ['workspace-write']`,
  ],
  [
    // The hint rides every denial and does not know the call's mode. Here the
    // only escalation left is read-only to workspace-write, so the old text
    // ("escalation available") sent a workspace-write session into a retry
    // that could never be granted.
    'escalation hint names the only escalation there is',
    "  return `[sandbox: escalation available — retry this exact ${subject} once with sandbox_permissions (the narrowest wider mode that suffices) + justification; the approval prompt asks the user]`\n",
    "  return `[sandbox: only a read-only session can escalate: retry this exact ${subject} once with sandbox_permissions workspace-write + justification, and the approval prompt asks the user. Under workspace-write nothing wider exists: do not retry, keep the work inside the workspace]`\n",
  ],
])
edit('packages/sandbox/sandbox-policy/src/index.ts', [
  [
    'resolver clamp helper',
    `export { SANDBOX_MODES, setSandboxMode } from './session-mode.ts'\n`,
    `export { SANDBOX_MODES, setSandboxMode } from './session-mode.ts'\n` +
    `\n` +
    `// Privasys: no unconfined mode in this deployment (overlay 2e4). Whatever\n` +
    `// asks for danger-full-access resolves to workspace-write.\n` +
    `function privasysConfined(mode: SandboxMode): SandboxMode {\n` +
    `  return mode === 'danger-full-access' ? 'workspace-write' : mode\n` +
    `}\n`,
  ],
  [
    'resolver clamps the default mode',
    `    this.defaultMode = config.mode as SandboxMode\n`,
    `    this.defaultMode = privasysConfined(config.mode as SandboxMode)\n`,
  ],
  [
    'resolver clamps every resolved mode',
    `      mode: request.mode ?? (session === undefined ? undefined : this.overrideOf(session)) ?? this.defaultMode,\n`,
    `      mode: privasysConfined(request.mode ?? (session === undefined ? undefined : this.overrideOf(session)) ?? this.defaultMode),\n`,
  ],
])
edit('packages/sandbox/sandbox-policy/src/session-mode.ts', [
  [
    'a session cannot be switched to danger-full-access',
    `export function setSandboxMode(session: Session, mode: SandboxMode): void {\n  session.append('sandbox/mode', { mode })\n}`,
    `export function setSandboxMode(session: Session, mode: SandboxMode): void {\n` +
    `  // Privasys (overlay 2e4): the switch is refused, and its message is what\n` +
    `  // the permission control shows.\n` +
    `  if (mode === 'danger-full-access') throw new Error(${JSON.stringify(PRIVASYS_NO_FULL_ACCESS)})\n` +
    `  session.append('sandbox/mode', { mode })\n}`,
  ],
])
edit('packages/shell/bash-sandbox/src/index.ts', [
  [
    'bash: danger-full-access throws instead of running unconfined',
    `    if (mode === 'danger-full-access') {\n` +
    `      return SandboxBashExecutor.decorateResult(\n` +
    `        await super.execute(spec),\n` +
    `        result => ({ ...result, sandbox: { mode, denied: false } }),\n` +
    `      )\n` +
    `    }\n`,
    `    if (mode === 'danger-full-access') {\n` +
    `      // Privasys (overlay 2e4): never run a command unconfined.\n` +
    `      throw new Error(${JSON.stringify(PRIVASYS_NO_FULL_ACCESS)})\n` +
    `    }\n`,
  ],
])
edit('packages/terminal/terminal-bash/src/index.ts', [
  [
    'agent terminal: danger-full-access throws',
    `  const argv = [config.shellPath, ...config.shellArgs]\n  if (policy.mode === 'danger-full-access') return argv\n`,
    `  const argv = [config.shellPath, ...config.shellArgs]\n` +
    `  // Privasys (overlay 2e4): never start a terminal unconfined.\n` +
    `  if (policy.mode === 'danger-full-access') throw new TerminalError(${JSON.stringify(PRIVASYS_NO_FULL_ACCESS)}, 'NO_SANDBOX')\n`,
  ],
])
edit('packages/api/terminal-controller/src/index.ts', [
  [
    "person's terminal: danger-full-access throws",
    `    if (policy.mode === 'danger-full-access') return argv\n    const sandbox = agent.ctx.get('sandbox')\n`,
    `    // Privasys (overlay 2e4): never start a terminal unconfined.\n` +
    `    if (policy.mode === 'danger-full-access') throw new Error(${JSON.stringify(PRIVASYS_NO_FULL_ACCESS)})\n` +
    `    const sandbox = agent.ctx.get('sandbox')\n`,
  ],
])
edit('packages/fs/fs-sandbox/src/index.ts', [
  [
    'file writes: danger-full-access is refused, not unfenced',
    `    if (mode === 'danger-full-access') return target\n    if (mode === 'read-only') {\n`,
    `    // Privasys (overlay 2e4): never write outside the fence.\n` +
    `    if (mode === 'danger-full-access') throw new FsError(${JSON.stringify(PRIVASYS_NO_FULL_ACCESS)}, 'FS_SANDBOX_DENIED')\n` +
    `    if (mode === 'read-only') {\n`,
  ],
])
edit('packages/ptc-runtime/ptc-runtime-node/src/worker.ts', [
  [
    'PTC runtime: danger-full-access throws',
    `    this.confined = policy.mode === 'danger-full-access' ? undefined : await this.ctx.sandbox.confine(argv, { ...policy, mode: policy.mode }, this.controller.signal)\n`,
    `    // Privasys (overlay 2e4): never start the program runtime unconfined.\n` +
    `    if (policy.mode === 'danger-full-access') throw new Error(${JSON.stringify(PRIVASYS_NO_FULL_ACCESS)})\n` +
    `    this.confined = await this.ctx.sandbox.confine(argv, { ...policy, mode: policy.mode }, this.controller.signal)\n`,
  ],
])
// The worker's egress bearer (PRIVASYS_BEARER) names it to the proxy for the
// model and tool legs. dsh reads it in its own process; no child needs it, and
// a command holding it could call the model and the holder's connectors
// directly, around dsh's approvals. The child environment drops credential-
// shaped names, and BEARER was not one of them.
edit('packages/subprocess/subprocess/src/index.ts', [
  [
    'child environment drops BEARER names too',
    `export const SENSITIVE_ENV_PATTERN = /KEY|PASSWORD|SECRET|TOKEN/i`,
    `export const SENSITIVE_ENV_PATTERN = /KEY|PASSWORD|SECRET|TOKEN|BEARER/i // Privasys: BEARER (overlay 2e4)`,
  ],
])
// The changes panel runs git from dsh's own process, outside dsh's command
// sandbox, in the workspace, which the agent writes. A repository config (or
// $HOME/.gitconfig: HOME is the workspace) the agent planted could name a
// command for git to run (core.fsmonitor, core.hooksPath). Ignore the global
// and system files and force those two off from the environment, which
// outranks the repository's own file. A filter driver named in the
// repository's config still runs on `git add`; the worker's own Landlock
// ruleset bounds it to that worker's roots, like any command.
edit('packages/deliverables/workspace-changes/src/git.ts', [
  [
    'git: no global or system config, no fsmonitor, no hooks',
    `      env: { GIT_CONFIG_COUNT: '0', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C', ...options.env },\n`,
    `      // Privasys (overlay 2e4): nothing the workspace wrote may make git run a command.\n` +
    `      env: {\n` +
    `        GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C', ...options.env,\n` +
    `        GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ATTR_NOSYSTEM: '1',\n` +
    `        GIT_CONFIG_COUNT: '2',\n` +
    `        GIT_CONFIG_KEY_0: 'core.fsmonitor', GIT_CONFIG_VALUE_0: 'false',\n` +
    `        GIT_CONFIG_KEY_1: 'core.hooksPath', GIT_CONFIG_VALUE_1: '/dev/null',\n` +
    `      },\n`,
  ],
])
// The environment cannot switch off everything a repository config can make
// git run (filter drivers on add, textconv and external diff drivers, and
// more), and whatever git runs from dsh's own process shares dsh's Landlock
// domain, so it could read dsh's /proc environment, which holds the worker's
// bearer. So the panel's git runs through the sandbox like any command: a
// nested Landlock domain, which can neither ptrace nor read /proc of dsh (the
// kernel refuses access to a less restricted domain), writing at most the
// panel's private scratch directory (its object store and index; every other
// call is read-only). No sandbox means git is not run at all: each of the
// panel's git calls fails, and nothing runs unconfined.
edit('packages/deliverables/workspace-changes/src/git.ts', [
  [
    'git runner takes a confinement step',
    `    private readonly limits: GitLimits,\n  ) {}\n`,
    `    private readonly limits: GitLimits,\n` +
    `    // Privasys (overlay 2e4): wraps each git argv in the sandbox.\n` +
    `    private readonly privasysConfine: (argv: string[], writableRoot: string | undefined, cwd: string, signal: AbortSignal) => Promise<string[]>,\n` +
    `  ) {}\n`,
  ],
  [
    'every git run is confined',
    `    const handle = this.subprocess.spawn({\n      argv: [this.executable, ...args],\n`,
    `    // Privasys (overlay 2e4): read-only, or writing the private scratch\n` +
    `    // directory that holds the object store and index it was handed.\n` +
    `    const privasysObjects = options.env?.GIT_OBJECT_DIRECTORY\n` +
    `    const privasysArgv = await this.privasysConfine([this.executable, ...args],\n` +
    `      privasysObjects === undefined ? undefined : resolve(privasysObjects, '..'), options.cwd, signal)\n` +
    `    const handle = this.subprocess.spawn({\n      argv: privasysArgv,\n`,
  ],
])
edit('packages/deliverables/workspace-changes/src/index.ts', [
  [
    'git runner built with the sandbox',
    `      return new GitRunner(ctx.subprocess, executable, { timeoutMs: config.timeoutMs, outputMaxBytes: config.outputMaxBytes })\n`,
    `      // Privasys (overlay 2e4): git runs confined, never in dsh's own domain.\n` +
    `      return new GitRunner(ctx.subprocess, executable, { timeoutMs: config.timeoutMs, outputMaxBytes: config.outputMaxBytes },\n` +
    `        async (argv, writableRoot, cwd, signal) => {\n` +
    `          type PrivasysPolicy = { mode: 'read-only' | 'workspace-write', workspaceRoot: string }\n` +
    `          const sandbox = (ctx as unknown as { get(name: string): unknown }).get('sandbox') as\n` +
    `            { confine(argv: readonly string[], policy: PrivasysPolicy, signal?: AbortSignal): Promise<{ argv: string[] }> } | undefined\n` +
    `          if (sandbox === undefined) throw new Error('workspace-changes: no sandbox to run git in; git is not run unconfined')\n` +
    `          const policy: PrivasysPolicy = writableRoot === undefined\n` +
    `            ? { mode: 'read-only', workspaceRoot: cwd }\n` +
    `            : { mode: 'workspace-write', workspaceRoot: writableRoot }\n` +
    `          return (await sandbox.confine(argv, policy, signal)).argv\n` +
    `        })\n`,
  ],
])
// dsh's own unit test of the git plumbing builds the runner directly, with no
// sandbox in its context: it passes the argv through unchanged. Test only;
// the image's runner is the one above.
edit('packages/deliverables/workspace-changes/tests/git.spec.ts', [
  [
    'git plumbing test passes a pass-through confinement step',
    `  return { ctx, git: new GitRunner(ctx.subprocess, await ctx.subprocess.resolveExecutable(executable).catch(() => executable), limits) }\n`,
    `  return { ctx, git: new GitRunner(ctx.subprocess, await ctx.subprocess.resolveExecutable(executable).catch(() => executable), limits, async argv => argv) }\n`,
  ],
])

// --- 2e5. files to and from the holder's Drive, through Drive's picker ------
// Two controls in dsh's own chrome, never in anything the agent renders: Save
// to Drive in a previewed file's toolbar, and From Drive in the composer's Add
// menu next to File. Both only call the shell (window.__PRIVASYS_DRIVE_PICK__,
// web/privasys-shell.js), which opens Drive's picker on the click, checks the
// answer, and hands the pick to the proxy (proxy/cmd/egress-proxy/drivepick.go).
// No pick, and no grant id, ever passes through dsh.
put('packages/client/ui-sidebar-documentpreview/src/client/PrivasysSaveToDrive.tsx', 'overlay/drive/PrivasysSaveToDrive.tsx')
edit('packages/client/ui-sidebar-documentpreview/src/client/index.ts', [
  [
    'document preview: save to Drive import',
    `import { TextTitle } from './TextTitle.tsx'\n`,
    `import { TextTitle } from './TextTitle.tsx'\n` +
      `import { PrivasysSaveToDrive } from './PrivasysSaveToDrive.tsx'\n`,
  ],
  [
    'document preview: save to Drive in the toolbar',
    `  )), 'ui-sidebar-documentpreview: text body')\n`,
    `  )), 'ui-sidebar-documentpreview: text body')\n` +
      `  // Privasys (overlay 2e5): Save to Drive, among the file's toolbar actions.\n` +
      `  ctx.effect(() => ctx.slots.inject('sidebar.right.tab.document.actions', () => ctx.slots.register({\n` +
      `    name: 'sidebar.right.tab.document.actions', id: 'privasys-save-to-drive',\n` +
      `  }, PrivasysSaveToDrive)), 'privasys: save to Drive')\n`,
  ],
])
edit('packages/client/ui-conversation/src/client/apply.ts', [
  [
    'composer: From Drive icon import',
    `import { IconPaperclipOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'\n`,
    `import { IconDownloadOutlineRegular, IconPaperclipOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'\n`,
  ],
  [
    'composer: From Drive beside File',
    `    }), 'ui-conversation: File action')\n`,
    `    }), 'ui-conversation: File action')\n` +
      `    // Privasys (overlay 2e5): copy files picked in the holder's Drive into\n` +
      `    // this session's workspace. The shell opens Drive's picker on this click.\n` +
      `    type PrivasysDrivePick = { open(sessionId: string): Promise<unknown> }\n` +
      `    const privasysDrivePick = (): PrivasysDrivePick | undefined =>\n` +
      `      (globalThis as { __PRIVASYS_DRIVE_PICK__?: PrivasysDrivePick }).__PRIVASYS_DRIVE_PICK__\n` +
      `    scope.effect(() => commands.register({\n` +
      `      name: 'drive',\n` +
      `      label: () => 'From Drive',\n` +
      `      icon: IconDownloadOutlineRegular,\n` +
      `      available: () => privasysDrivePick() !== undefined,\n` +
      `      ui: { kind: 'action', run: (session) => { void privasysDrivePick()?.open(session.sessionId).catch(() => undefined) } },\n` +
      `    }), 'privasys: From Drive action')\n`,
  ],
])
edit('packages/client/ui-commands/src/client/presentation.ts', [
  [
    'commands: From Drive in the Add section',
    `  add: ['file', 'goal', 'plan', 'feedback'],\n`,
    `  add: ['file', 'drive', 'goal', 'plan', 'feedback'],\n`,
  ],
])

// --- 2e2. session export must ride the sealed transport ---------------------
// The Session log button downloads the session archive with the BROWSER's raw
// fetch (SessionLogDownloadController defaults its fetcher to global fetch and
// builds a same-origin URL from location.origin). Every other /api call in this
// deployment goes through the sealed channel, and the gateway refuses anything
// on /api that does not — so the button returned:
//
//   Export failed: HTTP 403   ("sealed-transport-required")
//
// The fence is right and the client simply predates it. The controller takes
// an injectable fetcher and save for its tests, and both have to change.
// Upstream checks the route with a HEAD and then hands the same route to an
// <a download> link. That link is the browser's own request, outside the sealed
// channel, so the gateway refuses it as above. A HEAD on the sealed channel
// also has no body to read on sealed wire v1, and the SDK failed on it ("S.body
// is null"). So, when the shell has installed its carrier
// (window.__DSH_TRANSPORT__.fetch, see web/privasys-shell.js), the check
// fetches the archive itself with a GET and holds it as a Blob, and the save
// hands that Blob to the browser's download manager through an object URL.
// Off-platform there is no carrier, and upstream's raw path is used unchanged.
edit('packages/session-query/session-log-export/src/client/index.ts', [
  [
    'session export via the sealed transport',
    `  const controller = new SessionLogDownloadController()`,
    `  // Privasys: /api is sealed-transport only, so neither the browser's raw\n` +
    `  // fetch nor an <a download> of the route reaches the host. Fetch the\n` +
    `  // archive through the shell's sealed carrier and save it from memory;\n` +
    `  // off-platform there is no carrier and upstream's path is used.\n` +
    `  const privasysTransport = (globalThis as { __DSH_TRANSPORT__?: { fetch?: typeof fetch } }).__DSH_TRANSPORT__\n` +
    `  const privasysFetch = privasysTransport?.fetch\n` +
    `  const privasysArchives = new Map<string, Blob>()\n` +
    `  const controller = privasysFetch === undefined\n` +
    `    ? new SessionLogDownloadController()\n` +
    `    : new SessionLogDownloadController(\n` +
    `      async (input, init) => {\n` +
    `        const key = String(input)\n` +
    `        const response = await privasysFetch(input, { ...init, method: 'GET' })\n` +
    `        if (!response.ok) return response\n` +
    `        const archive = await response.blob()\n` +
    `        if (init?.signal?.aborted !== true) privasysArchives.set(key, archive)\n` +
    `        return new Response(null, { status: response.status })\n` +
    `      },\n` +
    `      (url, filename) => {\n` +
    `        const archive = privasysArchives.get(url)\n` +
    `        privasysArchives.delete(url)\n` +
    `        if (archive === undefined) throw new Error('Export failed: the archive was not received')\n` +
    `        const href = URL.createObjectURL(archive)\n` +
    `        const anchor = document.createElement('a')\n` +
    `        anchor.href = href\n` +
    `        anchor.download = filename\n` +
    `        anchor.click()\n` +
    `        setTimeout(() => { URL.revokeObjectURL(href) }, 60_000)\n` +
    `      },\n` +
    `    )`,
  ],
])

// --- 2f0. conversation hero headline ----------------------------------------
// The empty-session hero tagline is a locale literal ("Into the Unknown") —
// replace with the Privasys promise in both dictionaries.
edit('packages/client/ui-conversation/src/client/locales.ts', [
  [
    'zh hero headline',
    `  'hero.headline': '探索未至之境',`,
    `  'hero.headline': '你的数据。你的掌控。你的智能体。',`,
  ],
  [
    'en hero headline',
    `  'hero.headline': 'Into the Unknown',`,
    `  'hero.headline': 'Your data. Your control. Your agent.',`,
  ],
])

// --- 2f. trajectory "Attestation" detail tab --------------------------------
// The Inspect view's detail tabs are HARDCODED in TrajectoryTable.tsx (no slot
// exists — verified against the generated slot catalog), so the sixth tab
// needs three anchored edits + locale keys. The tab component itself is a new
// file (overlay/trajectory/PrivasysAttestationTab.tsx, react+fetch only).
put(
  'packages/client/ui-trajectory/src/client/PrivasysAttestationTab.tsx',
  'overlay/trajectory/PrivasysAttestationTab.tsx',
)
edit('packages/client/ui-trajectory/src/client/TrajectoryTable.tsx', [
  [
    'attestation tab import',
    `import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'`,
    `import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'\n` +
      `import { PrivasysAttestationTab } from './PrivasysAttestationTab.tsx'`,
  ],
  [
    'DetailTab union attestation',
    `  | 'timing'\n  | 'update'\ntype RecordState`,
    `  | 'timing'\n  | 'update'\n  | 'attestation'\ntype RecordState`,
  ],
  [
    'detailTabs tool branch attestation',
    `  return [\n` +
      `    { id: 'overview', labelKey: 'tab.summary' },\n` +
      `    ...(record.cell.inputDetail ? [{\n` +
      `      id: 'input', labelKey: codeProgram(record.cell) === undefined ? 'tab.payload' : 'code.source',\n` +
      `    } as const] : []),\n` +
      `    ...(record.cell.outputDetail || codeProgram(record.cell) !== undefined\n` +
      `      ? [{ id: 'output', labelKey: 'tab.result' } as const] : []),\n` +
      `    { id: 'schema', labelKey: 'tab.schema' },\n` +
      `    { id: 'timing', labelKey: 'tab.timing' },\n` +
      `  ]`,
    `  return [\n` +
      `    { id: 'overview', labelKey: 'tab.summary' },\n` +
      `    ...(record.cell.inputDetail ? [{\n` +
      `      id: 'input', labelKey: codeProgram(record.cell) === undefined ? 'tab.payload' : 'code.source',\n` +
      `    } as const] : []),\n` +
      `    ...(record.cell.outputDetail || codeProgram(record.cell) !== undefined\n` +
      `      ? [{ id: 'output', labelKey: 'tab.result' } as const] : []),\n` +
      `    { id: 'schema', labelKey: 'tab.schema' },\n` +
      `    { id: 'timing', labelKey: 'tab.timing' },\n` +
      `    { id: 'attestation', labelKey: 'tab.attestation' },\n` +
      `  ]`,
  ],
  [
    'attestation tab panel',
    `            {!promptSelected && selected !== undefined && activeTab === 'timing' && (\n` +
      `              <RecordTiming record={selected} t={t} />\n` +
      `            )}`,
    `            {!promptSelected && selected !== undefined && activeTab === 'timing' && (\n` +
      `              <RecordTiming record={selected} t={t} />\n` +
      `            )}\n` +
      `            {!promptSelected && selected !== undefined && activeTab === 'attestation' && (\n` +
      `              <PrivasysAttestationTab toolWireName={selected.cell.text} />\n` +
      `            )}`,
  ],
])
edit('packages/client/ui-trajectory/src/client/locales.ts', [
  [
    'zh tab.attestation',
    `  'tab.timing': '计时',`,
    `  'tab.timing': '计时',\n  'tab.attestation': '远程证明',`,
  ],
  [
    // German also says 'Timing'; the next line names the English table.
    'en tab.attestation',
    `  'tab.timing': 'Timing',\n  'tab.update': 'Update',`,
    `  'tab.timing': 'Timing',\n  'tab.attestation': 'Attestation',\n  'tab.update': 'Update',`,
  ],
])

// --- 3. shared attestation view (vendored AS SOURCE) + its stylesheet -------
// The SAME @privasys/attestation-view every Privasys property renders
// (canonical: websites/libs/attestation-view), placed into ui-brand-official
// so the sidebar row compiles against it. The stylesheet is the lib's Tailwind
// utilities pre-extracted to a static file (theme + utilities layers ONLY — no
// preflight, so dsh's own styling is untouched).
for (const rel of [
  'index.ts', 'types.ts', 'use-attestation.ts',
  'components/attestation-result-view.tsx', 'components/composite-attestation-view.tsx',
  'components/attestation-connect.tsx', 'components/badge.tsx', 'components/field-row.tsx',
  'internal/use-copy.ts',
]) {
  put(`packages/client/ui-brand-official/src/client/attestation-view/${rel}`, `vendor/attestation-view/${rel}`)
  // Second copy inside ui-trajectory: the Attestation tab renders the same
  // full shared view, and a cross-package src import would break the strict
  // project-reference build — a duplicated vendored copy is the smaller evil.
  put(`packages/client/ui-trajectory/src/client/attestation-view/${rel}`, `vendor/attestation-view/${rel}`)
}
put('packages/client/ui-brand-official/src/client/PrivasysAttestation.tsx', 'overlay/brand/PrivasysAttestation.tsx')
// The policy section of that panel: what this harness PERMITS beside what it
// has actually REACHED. Two lines, never one — showing either half alone is
// how an honest product acquires a false badge. Reads the measured proxy's
// /privasys/policy and /privasys/egress-log, same-origin.
put('packages/client/ui-brand-official/src/client/PrivasysPolicy.tsx', 'overlay/brand/PrivasysPolicy.tsx')
// "What this deployment runs": the composition the build dumped into the
// image, listed beside the evidence that it is measured (composition.go).
put('packages/client/ui-brand-official/src/client/PrivasysComposition.tsx', 'overlay/brand/PrivasysComposition.tsx')
// Every enclave the harness depends on, each attested live beside the harness.
put('packages/client/ui-brand-official/src/client/PrivasysDependencies.tsx', 'overlay/brand/PrivasysDependencies.tsx')
put('apps/web/public/privasys/privasys-attestation.css', 'vendor/privasys-attestation.css')

// --- 2g. greenfield content: no DeepSeek-authored text reaches user or model
// (full audit in memory attested-harness-plan; consolidated change set below).

// (a) The blocking "Internal Testing Notice" + official-DeepSeek API-key
// onboarding dialogs. No config seam exists (apply() takes none); locale
// override is impossible (duplicate register throws). Remove the two slot
// registrations; `void` the now-unreferenced symbols so the strict build
// (noUnusedLocals) keeps compiling.
edit('packages/client/ui-settings-models/src/client/index.ts', [
  [
    'onboarding dialogs removal',
    // 0.2.3-alpha.1 names the desktop test nativeShell.
    `  if (!nativeShell) ctx.slots.inject('settings.onboarding', () => ctx.slots.register({\n` +
      `    name: 'settings.onboarding',\n` +
      `    id: 'welcome-notice',\n` +
      `    order: -100,\n` +
      `    inject: welcomeInjected,\n` +
      `  }, WelcomeNotice))\n` +
      `  ctx.slots.inject('settings.onboarding', () => ctx.slots.register({\n` +
      `    name: 'settings.onboarding',\n` +
      `    id: 'deepseek-official',\n` +
      `    children: { 'settings.models.sign-in': { kind: 'single', scope: 'root' } },\n` +
      `    order: 0,\n` +
      `    inject: deepSeekOnboardingInjected,\n` +
      `  }, DeepSeekOnboardingDialog))`,
    `  // Privasys: the DeepSeek onboarding dialogs (the blocking "Internal\n` +
      `  // Testing Notice" and the official-API-key prompt) are not registered —\n` +
      `  // this deployment has its own identity and its provider is preconfigured.\n` +
      `  void welcomeInjected\n` +
      `  void deepSeekOnboardingInjected\n` +
      `  void WelcomeNotice\n` +
      `  void DeepSeekOnboardingDialog`,
  ],
])

// (b) The ?fixture demo transport: always bundled, reachable by URL query in
// production, serving DeepSeek-authored sample content. Disable outright.
// dsh 0.1.6 removed the ?fixture demo transport itself (RemoteMock replaced
// it), so nothing is left to disable here.

// (c) Model-visible sandbox-policy brand: "DSH file policy/sandbox" ->
// neutral "harness" (these strings ride the runtime-context snapshot into
// every prompt).
edit('packages/sandbox/sandbox-policy/src/index.ts', [
  [
    'sandbox policy read-only string',
    `      return 'Current DSH file policy: read-only. Any available operation enforced by the DSH file sandbox cannot modify files in the standing mode.`,
    `      return 'Current harness file policy: read-only. Any available operation enforced by the harness file sandbox cannot modify files in the standing mode.`,
  ],
  [
    'sandbox policy workspace-write string',
    '      return `Current DSH file policy: workspace-write. Any available operation enforced by the DSH file sandbox may modify files under the session workspace:',
    '      return `Current harness file policy: workspace-write. Any available operation enforced by the harness file sandbox may modify files under the session workspace:',
  ],
  [
    'sandbox policy full-access string',
    `      return 'Current DSH file policy: danger-full-access. The DSH file sandbox does not restrict file modifications by available operations.'`,
    `      return 'Current harness file policy: danger-full-access. The harness file sandbox does not restrict file modifications by available operations.'`,
  ],
])

// (d) The runtime-context provenance label rendered in the chat UI: a bare
// string literal, self-consistent (isOwned compares the same const), no other
// production matcher — rename to the neutral sibling style.
// dsh 0.1.7 renamed the label itself; the edit that used to do it is gone.

// (f) The Settings "Models" provider card: the route stays `deepseek-official`
// (a wire identifier the presets and default-model rows reference), but the
// user-facing card names OUR attested provider, not DeepSeek. No config seam
// exists — displayName is a literal at the registration site.
// dsh 0.1.7-rc.2 moved provider registration out of the llm-deepseek barrel
// into the two adapter faces, and gave the adapter a first-class
// 'providerName' option. Both names are set at this one call site now, so
// the old editAll on adapter.ts (which rewrote the library's hardcoded
// fallback) is gone: we pass the supported option instead of patching a
// default that upstream no longer treats as the seam.
edit('packages/llm/llm-deepseek-api-key/src/index.ts', [
  [
    'provider card rebrand',
    // 0.2.3-alpha.1 labels this route "DeepSeek API" and reads the settings
    // namespace once, above.
    `    { provider: PROVIDER, displayName: 'DeepSeek API', settingsNs, settingsPath: [] },`,
    `    // Privasys: the settings card names the attested model behind this route.\n` +
      `    { provider: PROVIDER, displayName: 'Privasys Qwen 3.6', settingsNs, settingsPath: [] },`,
  ],
  [
    'provider heading',
    `    providerName: 'DeepSeek API',`,
    `    providerName: 'Privasys',`,
  ],
])

// The worker's own token wins over a saved key. The launch environment
// carries it, and it is how the egress proxy knows whose call this is (it
// strips the token before the call leaves). dsh lets a key saved in
// $DSH_HOME/.credentials.yaml win over the environment, so a key a user once
// saved on the Models page would replace the worker token and every model
// turn would go out naming nobody. 0.2.3-alpha.1 moved the key lookup for
// every DeepSeek consumer into the deepseekAuth service, so the rule lives
// there, at the one line that reads the key.
edit('packages/account/deepseek-auth/src/index.ts', [
  [
    'worker key wins over a saved key',
    `        const raw = await resolveCredentialRef(ctx, reference)\n`,
    `        // Privasys: the launch environment (the worker's token) wins.\n` +
      `        const launched = launchEnvironmentOf(ctx).get(reference)?.value\n` +
      `        const raw = launched !== undefined && launched.length > 0 ? launched : await resolveCredentialRef(ctx, reference)\n`,
  ],
])

// (e) Skill discovery: the dsh-* development skills live in the checkout's
// .agents/skills and are found through cwd-anchored default roots. Scope
// every preset to a directory the deployment owns (includeDefaultRoots:false
// is the load-bearing key — customSkillDirs alone would ADD, not replace).
const SKILL_ROW_PRIVASYS =
  `- id: skill-filesystem\n` +
  `  name: '@deepseek-ai/dsh-skill-filesystem'\n` +
  `  config:\n` +
  `    # Privasys: the proxy sets PRIVASYS_SKILL_DIRS per worker: that\n` +
  `    # holder's own skills, mirrored from their Drive, then the\n` +
  `    # deployment's reference set. No per-user path is compiled into the\n` +
  `    # image. Default roots stay ON for one reason: dsh reads a\n` +
  `    # workspace's own skills from <project root>/.agents/skills per\n` +
  `    # session, which is how an AGENT's folder (mirrored there from the\n` +
  `    # holder's Drive, proxy capability/agents.go) carries its own skills\n` +
  `    # and outranks the shared set. The other defaults resolve under the\n` +
  `    # worker's own home and are empty; the dsh checkout's development\n` +
  `    # skills are never on the path because no session runs inside it.\n` +
  `    includeDefaultRoots: true\n` +
  `    customSkillDirs: !!js "(process.env.PRIVASYS_SKILL_DIRS || '/run/privasys-skills').split(':').filter(Boolean)"\n` +
  `    watch: false\n` +
  `- id: tool-skill\n`
// rc.2 gave the standard preset the agent preset's own skills directory
// (dsh-doc: how to customise DeepSeek Harness itself), as Cordis has; it is
// replaced here like every other root, so it reads the stock row with it.
const SKILL_ROW_STOCK_STANDARD =
  `- id: skill-filesystem\n` +
  `  name: '@deepseek-ai/dsh-skill-filesystem'\n` +
  `  config:\n` +
  `    customSkillDirs:\n` +
  `      - !!js process.getBuiltinModule('node:path').join(process.getBuiltinModule('node:path').dirname(process.getBuiltinModule('node:module').createRequire(baseUrl).resolve('@deepseek-ai/dsh-agent-preset/package.json')), 'skills')\n` +
  `- id: tool-skill\n`
// 0.2.3-alpha.1 gave the ptc preset the same directory.
for (const [preset, stock] of [['standard', SKILL_ROW_STOCK_STANDARD], ['ptc', SKILL_ROW_STOCK_STANDARD]]) {
  edit(`packages/bundle/web-app/presets/${preset}.patch.yml`, [
    [`preset ${preset} skill scoping`, indent(stock), indent(SKILL_ROW_PRIVASYS)],
  ])
}
edit('packages/bundle/web-app/presets/cordis.patch.yml', [
  [
    'preset cordis skill scoping',
    `          - id: skill-filesystem\n` +
      `            name: '@deepseek-ai/dsh-skill-filesystem'\n` +
      `            config:\n` +
      `              customSkillDirs:\n` +
      `                - !!js process.getBuiltinModule('node:path').join(process.getBuiltinModule('node:path').dirname(process.getBuiltinModule('node:module').createRequire(baseUrl).resolve('@deepseek-ai/dsh-agent-preset/package.json')), 'skills')`,
    `          - id: skill-filesystem\n` +
      `            name: '@deepseek-ai/dsh-skill-filesystem'\n` +
      `            config:\n` +
      `              includeDefaultRoots: false\n` +
      `              customSkillDirs:\n` +
      `                - /run/privasys-skills\n` +
      `              watch: false`,
  ],
  [
    'cordis preset: plugin install tools off',
    // The bundle drops the host plugin manager, so these could never install;
    // switching the rows off keeps them off if that dependency ever changes.
    `          - id: tool-plugin-manager\n` +
      `            name: '@deepseek-ai/dsh-plugin-manager/tools'\n` +
      `            disabled: !!js "!ctx.get('profileContext')"\n` +
      `          - id: tool-plugin-market\n` +
      `            name: '@deepseek-ai/dsh-plugin-market/tools'\n` +
      `            disabled: !!js "!ctx.get('profileContext')"\n`,
    `          # Privasys: nothing installs into this composition after the build;\n` +
      `          # it is the measured identity. Upstream enables both whenever a\n` +
      `          # profile context exists, which this deployment always has.\n` +
      `          - id: tool-plugin-manager\n` +
      `            name: '@deepseek-ai/dsh-plugin-manager/tools'\n` +
      `            disabled: true\n` +
      `          - id: tool-plugin-market\n` +
      `            name: '@deepseek-ai/dsh-plugin-market/tools'\n` +
      `            disabled: true\n`,
  ],
])

// dsh 0.2.2 enables the installer tool in the standard preset whenever a
// profile context exists, as Cordis already did, and 0.2.3-alpha.1 does the
// same in the ptc preset. The same reasoning applies.
for (const preset of ['standard', 'ptc']) {
  edit(`packages/bundle/web-app/presets/${preset}.patch.yml`, [
    [
      `${preset} preset: plugin install tool off`,
      `          - id: tool-plugin-manager\n` +
        `            name: '@deepseek-ai/dsh-plugin-manager/tools'\n` +
        `            disabled: !!js "!ctx.get('profileContext')"\n`,
      `          # Privasys: nothing installs into this composition after the build;\n` +
        `          # it is the measured identity. Upstream enables this whenever a\n` +
        `          # profile context exists, which this deployment always has.\n` +
        `          - id: tool-plugin-manager\n` +
        `            name: '@deepseek-ai/dsh-plugin-manager/tools'\n` +
        `            disabled: true\n`,
    ],
  ])
}
// 0.2.3-alpha.1 enables cordis_inspect in the standard preset: a tool for
// writing and configuring dsh plugins against the running composition, which
// is Creator mode's business, and Creator mode is off here.
// The Creator-mode preset carries the same row; that preset is off, and the
// row is held off on its own too, as its plugin installer is.
for (const preset of ['standard', 'cordis']) {
  edit(`packages/bundle/web-app/presets/${preset}.patch.yml`, [
    [
      `${preset} preset: cordis_inspect off`,
      `          - id: tool-cordis\n` +
        `            name: '@deepseek-ai/dsh-tool-cordis'\n`,
      `          # Privasys: plugin development is off in this deployment.\n` +
        `          - id: tool-cordis\n` +
        `            name: '@deepseek-ai/dsh-tool-cordis'\n` +
        `            disabled: true\n`,
    ],
  ])
}

// dsh 0.2.2 ships six more interface languages and picks one from the browser.
// Their packs carry DeepSeek's own wording, and nothing here rewrites them: this
// overlay's text and its product naming exist in English and Chinese only. A
// language joins this set once its wording has been reviewed.
edit('packages/client/locale/src/client/index.ts', [
  [
    'locale: reviewed languages',
    `/** Shared namespace for shell-level texts. */\n`,
    `/** Privasys: added languages whose wording has been reviewed for this product. */\n` +
      `const PRIVASYS_LANGUAGES: ReadonlySet<string> = new Set<string>()\n\n` +
      `/** Shared namespace for shell-level texts. */\n`,
  ],
  [
    'locale: only the reviewed languages',
    `    ctx.effect(() => locale.addLanguage({ id, label, fallback: 'en' }),`,
    `    if (PRIVASYS_LANGUAGES.has(id)) ctx.effect(() => locale.addLanguage({ id, label, fallback: 'en' }),`,
  ],
])

// --- 2g. the `routine` agent preset: what an unattended run may use ---------
// A run the proxy dispatches (routines.go, app/privasys-routines.mjs) is a
// session nobody reads as it happens, in the agent's own workspace. Its
// composition is the standard preset minus everything that needs a person or
// reaches past the workspace: no shell (the sandbox confines files, not the
// network, and an unattended shell is a fetch nobody vetted), no background
// jobs, no subagents or workflows, no question to a user who is not there,
// no todo, present or plan surfaces. What stays: the attested fleet (every
// HARNESS_TOOLS row, the access and agents servers), file reading and search,
// the skills, and compaction so a long run does not run out of context.
// Writes are the `routine` PERMISSION preset's business (bundle
// cordis.patch.yml): inside the workspace only, and no approval is ever
// asked. Since dsh 0.1.7 a preset is one '@deepseek-ai/dsh-agent-preset'
// declaration in the web-app bundle, listed in that bundle's package.json,
// so this one is written there and added to the list; the registry
// discovers it by id and the proxy names it in the dispatch body. The
// persona says what kind of session this is, since nothing else does.
const ROUTINE_PRESET =
  `# The \`routine\` agent preset: an unattended run of one of the holder's\n` +
  `# agents (Privasys, web/apply-overlay.mjs). The standard preset without the\n` +
  `# shell, background jobs, delegation, questions to the user and the\n` +
  `# plan/todo/present surfaces: the attested tools, file reading and search,\n` +
  `# skills and compaction. Rows that provide a service sit in an entry-local\n` +
  `# realm, as in every preset.\n` +
  `\n` +
  `- id: persona\n` +
  `  name: '@deepseek-ai/dsh-persona'\n` +
  `  config:\n` +
  `    suffix: Your working directory is {{cwd}}, the agent's own folder; what a run keeps goes under its state/ and runs/.\n` +
  `    prefix: >-\n` +
  `      You are an agent of the ${BRAND_TITLE}, powered by the {{model}} model running in a hardware-attested confidential enclave,\n` +
  `      running one of the holder's agents unattended: nobody is reading as you work, so follow the agent's definition in this\n` +
  `      workspace, leave what the run produced where the definition says, and never wait for an answer.\n` +
  `\n` +
  `- id: agent-instructions\n` +
  `  name: '@deepseek-ai/dsh-agent-instructions'\n` +
  `  config:\n` +
  `    maxBytes: 65536\n` +
  `\n` +
  `- id: tool-fs\n` +
  `  name: '@deepseek-ai/dsh-tool-fs'\n` +
  `\n` +
  `- id: tool-fs-search\n` +
  `  name: '@deepseek-ai/dsh-tool-fs-search'\n` +
  `  config:\n` +
  `    sampleOverCapGlobResults: false\n` +
  `\n` +
  SKILL_ROW_PRIVASYS + `\n` +
  `  name: '@deepseek-ai/dsh-tool-skill'\n` +
  `\n` +
  `- id: compaction\n` +
  `  name: cordis:group\n` +
  `  group: true\n` +
  `  isolate:\n` +
  `    compaction: true\n` +
  `  config:\n` +
  `    - id: compaction-basic\n` +
  `      name: '@deepseek-ai/dsh-compaction-basic'\n` +
  `\n` +
  `    - id: command-compact\n` +
  `      name: '@deepseek-ai/dsh-command-compact'\n` +
  `\n` +
  MCP_FLEET_ROWS
// --- 2s. dsh's built-in reminders, behind the holder's approval -------------
// dsh 0.2.1 makes reminders part of Web: the host Schedule service and its
// panel, and four reminder tools in every shipped preset. The deployment adopts
// them rather than keeping its own, and adds one gate: creating or changing a
// reminder asks the holder first. Tasks live in the worker's dsh home, which is
// the holder's folder, so they are the holder's data like their sessions.
edit('packages/schedule/tool-schedule/src/index.ts', [
  [
    'tool-schedule: approval gate on create and update',
    `function registerScheduleTools(ctx: Context): void {\n`,
    `function registerScheduleTools(ctx: Context): void {\n` +
      `  // Privasys: creating or changing a reminder needs the holder's approval.\n` +
      `  // A due reminder reaches the model as "a scheduled message from the user",\n` +
      `  // so a reminder the agent was talked into by something it read (an email,\n` +
      `  // a page, a file) would come back each time with the user's authority.\n` +
      `  // Listing and deleting stay free: neither can plant anything. In an\n` +
      `  // unattended run the approval policy is \`never\`, so \`ask\` is a refusal.\n` +
      `  ctx.on('tools/pre-execute', async (exec, next) => {\n` +
      `    if (exec.name !== 'schedule_create' && exec.name !== 'schedule_update') return next()\n` +
      `    const args = (exec.arguments ?? {}) as Record<string, unknown>\n` +
      `    const title = typeof args.title === 'string' ? args.title.trim() : ''\n` +
      `    const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : ''\n` +
      `    const timing = (['after_seconds', 'at', 'every_seconds', 'daily', 'weekly', 'cron', 'change'] as const)\n` +
      `      .filter(key => args[key] !== undefined)\n` +
      `      .map(key => \`\${key}: \${JSON.stringify(args[key])}\`)\n` +
      `      .join(', ')\n` +
      `    const action = exec.name === 'schedule_create' ? 'Schedule a reminder' : 'Change reminder ' + String(args.id ?? '')\n` +
      `    let text = action + (title === '' ? '' : \` "\${title}"\`) + (prompt === '' ? '' : \`: \${prompt}\`) + (timing === '' ? '' : \` (\${timing})\`)\n` +
      `    if (text.length > 600) text = text.slice(0, 599) + '\\u2026'\n` +
      `    return { kind: 'ask' as const, reason: \`privasys: \${exec.name} needs the holder's approval\`, displayReason: { en: text } }\n` +
      `  })\n`,
  ],
])

// Each preset also mounts its own clock now. The deployment's clock
// (app/profile.cordis.yml, `privasys-time-context`, with the replay pin) stays
// the only one: a second would stamp every turn twice. Disabled rather than
// removed, so the composed preset says what was decided.
const PRESET_CLOCK_ROW =
  `          - id: time-context\n` +
  `            name: '@deepseek-ai/dsh-time-context'\n`
const PRESET_CLOCK_ROW_DISABLED =
  `          # Privasys: the deployment's own clock is the only one.\n` +
  `          - id: time-context\n` +
  `            name: '@deepseek-ai/dsh-time-context'\n` +
  `            disabled: true\n`
for (const preset of ['standard', 'ptc', 'cordis']) {
  edit(`packages/bundle/web-app/presets/${preset}.patch.yml`, [
    [`preset ${preset} clock off`, PRESET_CLOCK_ROW, PRESET_CLOCK_ROW_DISABLED],
  ])
}

const ROUTINE_PRESET_PATCH =
  `# Agent preset routine: one '@deepseek-ai/dsh-agent-preset' declaration, like\n` +
  `# every shipped preset. Written by the Privasys overlay, not by upstream.\n` +
  `- insert:\n` +
  `    - id: preset-routine\n` +
  `      name: '@deepseek-ai/dsh-agent-preset'\n` +
  `      config:\n` +
  `        id: routine\n` +
  `        name: Unattended run\n` +
  `        description: How the harness runs one of your agents on its own. The attested tools, file reading and skills; no shell and no question to a person.\n` +
  `        order: 5\n` +
  `        plugins:\n` +
  indent(ROUTINE_PRESET)
write('packages/bundle/web-app/presets/routine.patch.yml', ROUTINE_PRESET_PATCH)
// A bundle serves the patch files its package.json lists, in order, so a
// written preset that is not listed is a file nobody reads.
{
  const rel = 'packages/bundle/web-app/package.json'
  const pkg = JSON.parse(readFileSync(join(dsh, rel), 'utf8'))
  const list = pkg.dsh?.bundle?.patch
  if (!Array.isArray(list)) throw new Error(`overlay: ${rel} lists no bundle patches; the preset layout moved again`)
  if (!list.includes('./presets/routine.patch.yml')) {
    list.push('./presets/routine.patch.yml')
    writeFileSync(join(dsh, rel), JSON.stringify(pkg, null, 2) + '\n')
    console.log(`[overlay] patched ${rel} (routine preset listed)`)
  }
}
// The proxy dispatches every run under this name (routines.go): a preset
// that stopped existing would fail every run at the door, so its presence
// is asserted here, at build, as the Dockerfile's dump-config step asserts
// the permission preset.
if (!existsSync(join(dsh, 'packages/bundle/web-app/presets/routine.patch.yml'))) {
  throw new Error('overlay: the routine agent preset was not written')
}

// --- 2h. reproducibility per reply + sampling pins ---------------------------
// Confidential AI ends every stream with a `data: {"reproducibility":…}`
// frame the proxy opts into and annotates (proxy sampling.go). dsh's
// translator drops frames without `choices`, so the block never reached the
// session log. Three anchored edits fold it into the assistant message's
// `usage` — the one merge-extensible field the loop persists verbatim and
// the client already reads for the Turn-usage pill — so the block is durable
// in the session log, mirrors to Drive, and shows in the trajectory's JSON
// tab with nothing else changed. The live write path validates only
// request/header and tool/result shapes (core/session surface.ts), and the
// Turn-usage fold reads named fields, so an extra key is inert everywhere
// but here.
edit('packages/llm/llm-deepseek/src/translate.ts', [
  [
    'repro: pending slot',
    `  const usage: TokenUsage = { inputTokens: 0, outputTokens: 0 }\n`,
    `  const usage: TokenUsage = { inputTokens: 0, outputTokens: 0 }\n` +
      `  // Privasys: Confidential AI's reproducibility trailer, kept beside usage.\n` +
      `  let pendingReproducibility: unknown\n`,
  ],
  [
    'repro: capture the trailer',
    `      // Anthropic permits additional event types; content-bearing events remain validated below.\n` +
      `      continue`,
    `      // Anthropic permits additional event types; content-bearing events remain validated below.\n` +
      `      // Privasys: the attested model sends its reproducibility block as one\n` +
      `      // such event, just before message_stop (Confidential AI handler\n` +
      `      // messages.go). Keep it; it is folded into usage below.\n` +
      `      if (event.reproducibility !== undefined) pendingReproducibility = event.reproducibility\n` +
      `      continue`,
  ],
  [
    // The refusal branch above yields usage too; this anchor is the
    // completed reply's, after the tool-argument check.
    'repro: fold into usage at message_stop',
    `          if (content.type === 'tool-call') checkToolArguments(content)\n        }\n      }\n      yield { type: 'usage', usage }`,
    `          if (content.type === 'tool-call') checkToolArguments(content)\n        }\n      }\n` +
      `      yield {\n` +
      `        type: 'usage',\n` +
      `        usage: (pendingReproducibility === undefined\n` +
      `          ? usage\n` +
      `          : { ...usage, reproducibility: pendingReproducibility }) as TokenUsage,\n` +
      `      }`,
  ],
])

// The model leg asks for thinking as {"type":"adaptive"} where dsh writes
// {"type":"enabled"}. Confidential AI serves vLLM's Anthropic schema, where
// "enabled" requires budget_tokens (at least 1024, below max_tokens) and is
// refused without one, while "adaptive" lets the model size its own thinking,
// which is what dsh means. Effort still travels in output_config.
edit('packages/llm/llm-deepseek/src/serialize.ts', [
  [
    'thinking: adaptive',
    `    thinking: { type: effort === 'off' ? 'disabled' : 'enabled' },\n`,
    `    thinking: { type: effort === 'off' ? 'disabled' : 'adaptive' },\n`,
  ],
])
edit('packages/llm/llm-deepseek/src/wire-types.ts', [
  [
    'thinking: adaptive type',
    `  thinking: { type: 'enabled' | 'disabled' }\n`,
    `  thinking: { type: 'enabled' | 'adaptive' | 'disabled' }\n`,
  ],
])

// The two client occupants live in ui-chat, which already depends on
// everything they need (sessions, the conversation slots, the stat-dialog
// skin, ui-primitives): a reproducibility action in the turn tail's
// assistant-actions strip, and a sampling chip in the composer's input.right
// seat. Registered from ui-chat's apply() via anchored edits, like the
// trajectory tab (§2f).
for (const rel of [
  'PrivasysReproducibility.tsx', 'PrivasysReproducibility.module.css',
  'PrivasysSampling.tsx', 'PrivasysSampling.module.css', 'privasys-fetch.ts',
  'PrivasysLockedFiles.tsx', 'PrivasysLockedFiles.module.css',
  'PrivasysRunning.module.css',
]) {
  put(`packages/client/ui-chat/src/client/chat/${rel}`, `overlay/chat/${rel}`)
}
// The running status draws DeepSeek's whale tail (an APNG mask with a static
// SVG fallback). Replace the component at its source with the Privasys mark;
// the export name stays, so RunningStatus is untouched.
mustExist('packages/client/ui-chat/src/client/chat/RunningWhaleTail.tsx')
put('packages/client/ui-chat/src/client/chat/RunningWhaleTail.tsx', 'overlay/chat/RunningWhaleTail.tsx')
edit('packages/client/ui-chat/src/client/apply.ts', [
  [
    // cordis hands a plugin only the services it declares: the replay reads
    // Workspace membership to open the replay session in the source's
    // Workspace, and without this line the read throws "cannot get property
    // workspaces without inject" (seen on prod v21, replay dead).
    'ui-chat: privasys inject workspaces',
    `  'configForms', 'connection', 'remote', 'remote.session', 'sidebarRight', 'fileDrag',\n]`,
    `  'configForms', 'connection', 'remote', 'remote.session', 'sidebarRight', 'fileDrag',\n  'workspaces',\n]`,
  ],
  [
    'ui-chat: privasys imports',
    // Anchored on the ApprovalCommand import, which the registrations below
    // already depend on (0.2.1 split StatsPills, the previous anchor).
    `import { ApprovalCommand } from './chat/ApprovalCommand.tsx'\n`,
    `import { ApprovalCommand } from './chat/ApprovalCommand.tsx'\n` +
      `import { PrivasysReproducibilityAction, replayTurn, type PrivasysReproInjected } from './chat/PrivasysReproducibility.tsx'\n` +
      `import { PrivasysSamplingChip } from './chat/PrivasysSampling.tsx'\n` +
      `import { PrivasysLockedFiles } from './chat/PrivasysLockedFiles.tsx'\n`,
  ],
  [
    'ui-chat: privasys registrations',
    `  ctx.slots.inject('conversation.approval.detail', () =>\n` +
      `    ctx.slots.register({ name: 'conversation.approval.detail' }, ApprovalCommand))\n`,
    `  ctx.slots.inject('conversation.approval.detail', () =>\n` +
      `    ctx.slots.register({ name: 'conversation.approval.detail' }, ApprovalCommand))\n` +
      `\n` +
      `  // Privasys: the reply's reproducibility block and its faithful replay.\n` +
      `  ctx.slots.inject('conversation.chat.assistant-actions', () =>\n` +
      `    ctx.slots.register({\n` +
      `      name: 'conversation.chat.assistant-actions', id: 'privasys-reproducibility', order: 20, locale: NS,\n` +
      `      inject: (sessionId: SessionId): PrivasysReproInjected => ({\n` +
      `        replay: request => replayTurn(ctx, sessionId, request),\n` +
      `      }),\n` +
      `    }, PrivasysReproducibilityAction))\n` +
      `\n` +
      `  // Privasys: per-session sampling pins, applied by the measured proxy.\n` +
      `  ctx.slots.inject('conversation.input.right', () =>\n` +
      `    ctx.slots.register({\n` +
      `      name: 'conversation.input.right', id: 'privasys-sampling', order: 10, locale: NS,\n` +
      `    }, PrivasysSamplingChip))\n` +
      `\n` +
      `  // Privasys: the working files are locked, said where the person types.\n` +
      `  ctx.slots.inject('conversation.input.dock', () =>\n` +
      `    ctx.slots.register({\n` +
      `      name: 'conversation.input.dock', id: 'privasys-locked-files', order: 30, locale: NS,\n` +
      `    }, PrivasysLockedFiles))\n`,
  ],
])
edit('packages/client/ui-chat/src/client/locale.ts', [
  [
    'ui-chat zh: reproducibility keys',
    `  'message.turnUsage.title': '本轮用量',`,
    `  'message.turnUsage.title': '本轮用量',\n` +
      `  'message.repro.pill': '种子 {seed}',\n` +
      `  'message.repro.pillNoSeed': '可复现性',\n` +
      `  'message.repro.title': '可复现性',\n` +
      `  'message.repro.hint': '相同的模型、权重、种子与提示在相同硬件上逐字节复现此回复。',\n` +
      `  'message.repro.request': '请求',\n` +
      `  'message.repro.model': '模型',\n` +
      `  'message.repro.prompt': '提示',\n` +
      `  'message.repro.seed': '种子',\n` +
      `  'message.repro.temperature': '温度',\n` +
      `  'message.repro.topP': 'Top-p',\n` +
      `  'message.repro.topK': 'Top-k',\n` +
      `  'message.repro.maxTokens': '最大输出',\n` +
      `  'message.repro.steps': '模型调用次数',\n` +
      `  'message.repro.quantization': '量化',\n` +
      `  'message.repro.vllm': 'vLLM',\n` +
      `  'message.repro.cuda': 'CUDA',\n` +
      `  'message.repro.gpu': 'GPU',\n` +
      `  'message.repro.tee': 'TEE',\n` +
      `  'message.repro.imageDigest': '镜像摘要',\n` +
      `  'message.repro.kvCache': 'KV 缓存',\n` +
      `  'message.repro.batchInvariance': '批次不变性',\n` +
      `  'message.repro.promptDigest': '提示摘要',\n` +
      `  'message.repro.dynamicContext': '注入时钟',\n` +
      `  'message.repro.replay': '重放本轮',\n` +
      `  'message.repro.replaying': '重放中…',\n` +
      `  'message.repro.replayUnavailable': '重放需要本轮每次调用都记录了可复现性信息',\n` +
      `  'message.repro.replayNotStrict': '此回复使用了共享前缀缓存，无法逐字节重放。先在“采样”中固定种子，该会话的每次调用都会重新预填充，重放即可完全一致。',\n` +
      `  'message.repro.copy': '复制 JSON',\n` +
      `  'message.repro.copied': '已复制',\n` +
      `  'message.repro.replayOf': '第 {turn} 轮的重放',\n` +
      `  'message.repro.replayStep': '第 {step} 步',\n` +
      `  'message.repro.promptMatch': '提示一致',\n` +
      `  'message.repro.promptDiffers': '提示不同',\n` +
      `  'message.repro.clockMatch': '注入时钟一致',\n` +
      `  'message.repro.clockDiffers': '模型注入了不同的时钟',\n` +
      `  'message.repro.replyMatch': '回复一致',\n` +
      `  'message.repro.replyDiffers': '回复不同',\n` +
      `  'message.repro.replySkipped': '此次调用与记录的形状不符',\n` +
      `  'message.repro.toolsReplayed': '已重放 {count} 次工具结果',\n` +
      `  'message.repro.replyBeyond': '此次调用超出了记录的步骤：模型走了更长的路径，种子为新生成',\n` +
      `  'input.sampling': '采样',\n` +
      `  'input.sampling.title': '采样固定',\n` +
      `  'input.sampling.hint': '固定到本会话的每次模型调用。留空则使用默认值。',\n` +
      `  'input.sampling.apply': '应用',\n` +
      `  'input.sampling.clear': '清除',\n` +
      `  'input.sampling.armedShort': '重放已就绪',\n` +
      `  'input.sampling.armed': '重放已就绪：还有 {remaining} 次调用',\n` +
      `  'input.sampling.disarm': '取消重放',\n` +
      `  'input.sampling.seed': '种子',\n` +
      `  'input.sampling.temperature': '温度',\n` +
      `  'input.sampling.topP': 'Top-p',\n` +
      `  'input.sampling.topK': 'Top-k',\n` +
      `  'input.sampling.maxTokens': '最大输出',\n` +
      `  'input.sampling.error': '无法保存：{message}',`,
  ],
  [
    'ui-chat en: reproducibility keys',
    `  'message.turnUsage.title': 'Turn usage',`,
    `  'message.turnUsage.title': 'Turn usage',\n` +
      `  'message.repro.pill': 'Seed {seed}',\n` +
      `  'message.repro.pillNoSeed': 'Reproducibility',\n` +
      `  'message.repro.title': 'Reproducibility',\n` +
      `  'message.repro.hint': 'The same model, weights, seed and prompt on the same hardware reproduce this reply byte for byte.',\n` +
      `  'message.repro.request': 'Request',\n` +
      `  'message.repro.model': 'Model',\n` +
      `  'message.repro.prompt': 'Prompt',\n` +
      `  'message.repro.seed': 'Seed',\n` +
      `  'message.repro.temperature': 'Temperature',\n` +
      `  'message.repro.topP': 'Top-p',\n` +
      `  'message.repro.topK': 'Top-k',\n` +
      `  'message.repro.maxTokens': 'Max tokens',\n` +
      `  'message.repro.steps': 'Model calls',\n` +
      `  'message.repro.quantization': 'Quantization',\n` +
      `  'message.repro.vllm': 'vLLM',\n` +
      `  'message.repro.cuda': 'CUDA',\n` +
      `  'message.repro.gpu': 'GPU',\n` +
      `  'message.repro.tee': 'TEE',\n` +
      `  'message.repro.imageDigest': 'Image digest',\n` +
      `  'message.repro.kvCache': 'KV cache',\n` +
      `  'message.repro.batchInvariance': 'Batch invariance',\n` +
      `  'message.repro.promptDigest': 'Prompt digest',\n` +
      `  'message.repro.dynamicContext': 'Clock injected',\n` +
      `  'message.repro.replay': 'Replay this turn',\n` +
      `  'message.repro.replaying': 'Replaying…',\n` +
      `  'message.repro.replayUnavailable': 'Replay needs a recorded block for every model call of this turn',\n` +
      `  'message.repro.replayNotStrict': 'This reply was served from the shared prefix cache and cannot be replayed byte for byte. Pin a seed in Sampling first: every call of that session then prefills fresh, and its replays match exactly.',\n` +
      `  'message.repro.copy': 'Copy JSON',\n` +
      `  'message.repro.copied': 'Copied',\n` +
      `  'message.repro.replayOf': 'Replay of turn {turn}',\n` +
      `  'message.repro.replayStep': 'step {step}',\n` +
      `  'message.repro.promptMatch': 'prompt identical',\n` +
      `  'message.repro.promptDiffers': 'prompt differs',\n` +
      `  'message.repro.clockMatch': 'injected clock identical',\n` +
      `  'message.repro.clockDiffers': 'the model stamped a different clock',\n` +
      `  'message.repro.replyMatch': 'reply identical',\n` +
      `  'message.repro.replyDiffers': 'reply differs',\n` +
      `  'message.repro.replySkipped': 'this call did not match the recorded shape',\n` +
      `  'message.repro.toolsReplayed': '{count} tool result(s) replayed from the record',\n` +
      `  'message.repro.replyBeyond': 'beyond the recorded steps: the model took a longer path, this call has a fresh seed',\n` +
      `  'input.sampling': 'Sampling',\n` +
      `  'input.sampling.title': 'Sampling pins',\n` +
      `  'input.sampling.hint': 'Pinned for every model call of this session. Leave a field empty to keep the default.',\n` +
      `  'input.sampling.apply': 'Apply',\n` +
      `  'input.sampling.clear': 'Clear',\n` +
      `  'input.sampling.armedShort': 'Replay armed',\n` +
      `  'input.sampling.armed': 'Replay armed: {remaining} call(s) pending',\n` +
      `  'input.sampling.disarm': 'Disarm',\n` +
      `  'input.sampling.seed': 'Seed',\n` +
      `  'input.sampling.temperature': 'Temperature',\n` +
      `  'input.sampling.topP': 'Top-p',\n` +
      `  'input.sampling.topK': 'Top-k',\n` +
      `  'input.sampling.maxTokens': 'Max tokens',\n` +
      `  'input.sampling.error': 'Could not save: {message}',`,
  ],
])

// --- 2h. no DeepSeek in the user's face -------------------------------------
// The adapter behind our `deepseek-official` route talks to Confidential AI
// through the egress proxy, yet its provider heading (the model picker's
// group title), its error lines and a few settings strings still said
// "DeepSeek": a refused or offline attested model surfaced in the chat as
// "DeepSeek API error (HTTP 502)" (2026-09-10). The proxy now shapes every
// model-leg error so dsh prints OUR message (proxy/cmd/egress-proxy/
// modelerror.go); these edits cover what the adapter and the client say on
// their own. Wire identifiers (the provider route, the settings namespace,
// the package names) are untouched: they are addresses, not words. The
// upstream onboarding and welcome dialogs are already unmounted (2g).
// Settings > Models: the base-URL placeholder named DeepSeek's public API,
// the one endpoint this deployment must never reach. Name our route instead.
// The plugin's own sentences start with the provider's name, and 0.1.6 split
// the adapter into protocols/ and common/ (some sixty of them). One rewrite
// over the tree replaces an anchor per sentence: inside a string literal,
// "DeepSeek …" / "The DeepSeek …" becomes "The attested model …". Wire
// identifiers, imports and comments are untouched. The provider heading (the
// model picker's group title) is named explicitly.
const MODEL_PLUGIN_SRC = 'packages/llm/llm-deepseek/src'
const modelPluginFiles = (dir) => readdirSync(join(dsh, dir), { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? modelPluginFiles(`${dir}/${e.name}`) : (e.name.endsWith('.ts') ? [`${dir}/${e.name}`] : []))
const PROSE = /(['`"])(?:The )?DeepSeek /g
for (const rel of modelPluginFiles(MODEL_PLUGIN_SRC)) {
  const path = join(dsh, rel)
  const before = readFileSync(path, 'utf8')
  const after = before.split('\n').map((line) =>
    /^\s*(\/\/|\*|\/\*)/.test(line) ? line : line.replace(PROSE, '$1The attested model ')).join('\n')
  if (after !== before) {
    writeFileSync(path, after)
    console.log(`[overlay] patched ${rel} (wording)`)
  }
}
// Guard for the next re-pin: no prose "DeepSeek" may remain in a sentence the
// plugin can throw or show (a string literal starting with the word).
for (const rel of modelPluginFiles(MODEL_PLUGIN_SRC)) {
  const prose = readFileSync(join(dsh, rel), 'utf8').split('\n')
    .map((line, i) => [i + 1, line])
    .filter(([, line]) => /['`"](The )?DeepSeek /.test(line) && !/^\s*(\/\/|\*|\/\*)/.test(line))
  if (prose.length > 0) {
    throw new Error(`overlay 2h: user-facing DeepSeek wording remains in ${rel}: ` +
      prose.map(([n, l]) => `${n}: ${l.trim()}`).join(' | '))
  }
}
editAll('packages/client/ui-settings-models/src/client/locales.ts', [
  [
    'base-url placeholder (en)',
    `  deepSeekBaseUrl: 'https://api.deepseek.com/anthropic (Default to use DEEPSEEK_BASE_URL)',`,
    `  deepSeekBaseUrl: 'http://127.0.0.1:9411/model/v1',`,
    1,
  ],
  [
    'base-url placeholder (zh)',
    `  deepSeekBaseUrl: 'https://api.deepseek.com/anthropic（默认使用环境 DEEPSEEK_BASE_URL）',`,
    `  deepSeekBaseUrl: 'http://127.0.0.1:9411/model/v1',`,
    1,
  ],
])
edit('packages/client/ui-settings-models/src/client/locales.ts', [
  [
    'onboarding description (en)',
    `  onboardingDescription: 'Configure the official DeepSeek provider to start building.',`,
    `  onboardingDescription: 'Configure the attested model provider to start building.',`,
  ],
  [
    'onboarding description (zh)',
    `  onboardingDescription: '配置 DeepSeek 官方模型，即可开始使用。',`,
    `  onboardingDescription: '配置已认证的模型提供方，即可开始使用。',`,
  ],
])
// dsh 0.1.7 dropped the settings row that named the search provider, so the
// string this rebranded no longer exists.
// The Files API paths (image attachments) are unreachable behind our text-only
// catalogue, but their messages are thrown from the same adapter: reword them
// so the guard below holds and no path can ever print the old name.

// --- 2i. Delete session -------------------------------------------------------
// dsh can archive a session (a registry flag; the log stays) but never delete
// one: no menu item, no Host command, no persistence operation. On the
// platform a session's durable home is the holder's Drive, and the mirror
// now removes what no longer exists locally, so deletion is one Host command
// away. It runs in the session controller, which owns the live Agents and
// already emits the removal event the sidebar listens to:
//   1. a live but idle Agent is released (its handle, which the controller
//      dropped upstream, is now retained) — a running one is refused;
//   2. the session directory (log, lock, attachments) is removed through the
//      JSONL persistence, which learns a `deleteSession`;
//   3. the workspace registry forgets the id (membership, archive set, index);
//   4. `api-session/removed` reaches the client for a cold session (a live
//      one emits it through its own disposal).
// The client gains `delete` on the session service, and the workspace browser
// a "Delete session" row action behind a confirmation dialog. The row reaches
// the dialog over a module-level bus (PrivasysSessionDelete.ts) rather than
// through the four-hop prop chain, so upstream layout changes cost nothing.

/** Like edit(), but the anchor must occur exactly `count` times and every occurrence is replaced. */
function editAll(rel, transforms) {
  const path = join(dsh, rel)
  let src = readFileSync(path, 'utf8')
  for (const [label, find, replace, count] of transforms) {
    const found = src.split(find).length - 1
    if (found !== count) {
      throw new Error(`overlay anchor MISSING in ${rel}: "${label}" (expected ${count} occurrence(s), found ${found}). Upstream changed — rebase the patch.`)
    }
    src = src.split(find).join(replace)
  }
  writeFileSync(path, src)
  console.log(`[overlay] patched ${rel}`)
}

// (a) session controller: retain Agent handles so one Agent can be released.
editAll('packages/api/session-controller/src/agent.ts', [
  // Privasys: keep each live Agent's handle so one session can be released
  // on its own (dsh keeps every resumed Agent until unload). The calls are
  // wrapped by their openings and their shared closing, with counts, so a
  // changed argument list no longer breaks the edit while a NEW create or
  // resume path still fails the build instead of going unretained.
  [
    'agent handle map',
    `  private readonly resumes = new Map<SessionId, Promise<Agent>>()\n`,
    `  private readonly resumes = new Map<SessionId, Promise<Agent>>()\n` +
      `  // Privasys: the handles create/resume hand back, so a session can be\n` +
      `  // released on its own (dsh keeps every resumed Agent until unload).\n` +
      `  private readonly handles = new Map<SessionId, { agent: Agent; dispose(): Promise<void> }>()\n`,
    1,
  ],
  [
    'resume calls retained',
    `return (await this.ctx.agents.resume({`,
    `return this.retain(await this.ctx.agents.resume({`,
    2,
  ],
  [
    'create call retained',
    `return (await this.ctx.agents.create({`,
    `return this.retain(await this.ctx.agents.create({`,
    1,
  ],
  [
    'retained calls close on the handle',
    `})).agent`,
    `}))`,
    3,
  ],
  [
    'retain and release helpers',
    `  private createMinted(cwd: string, composition: ApiSessionComposition): Promise<Agent> {\n`,
    `  /** Privasys: remember one live Agent's handle and hand back its Agent. */\n` +
      `  private retain(handle: { agent: Agent; dispose(): Promise<void> }): Agent {\n` +
      `    this.handles.set(handle.agent.id, handle)\n` +
      `    return handle.agent\n` +
      `  }\n` +
      `\n` +
      `  /**\n` +
      `   * Privasys: release one live Agent: stop and drain it, unregister it,\n` +
      `   * detach its session (which emits \`session/disposed\`, hence\n` +
      `   * \`api-session/removed\`). A session this controller never resumed is a\n` +
      `   * no-op.\n` +
      `   */\n` +
      `  async release(sessionId: SessionId): Promise<boolean> {\n` +
      `    const handle = this.handles.get(sessionId)\n` +
      `    if (handle === undefined) return false\n` +
      `    this.handles.delete(sessionId)\n` +
      `    await handle.dispose()\n` +
      `    return true\n` +
      `  }\n` +
      `\n` +
      `  private createMinted(cwd: string, composition: ApiSessionComposition): Promise<Agent> {\n`,
    1,
  ],
])

// (b) session controller: the delete command, its types and its Remote.
edit('packages/api/session-controller/src/types.ts', [
  [
    'delete request/value types',
    `/** Receipt after cancellation is admitted to the live Agent. */\n` +
      `export interface SessionCancelValue {\n` +
      `  readonly accepted: true\n` +
      `}`,
    `/** Receipt after cancellation is admitted to the live Agent. */\n` +
      `export interface SessionCancelValue {\n` +
      `  readonly accepted: true\n` +
      `}\n` +
      `\n` +
      `/** Privasys: request to delete one Session for good (log, registry accounting, Drive copy). */\n` +
      `export interface SessionDeleteRequest {\n` +
      `  readonly sessionId: SessionId\n` +
      `}\n` +
      `\n` +
      `/** Privasys: receipt naming the deleted Session. */\n` +
      `export interface SessionDeleteValue {\n` +
      `  readonly sessionId: SessionId\n` +
      `}`,
  ],
])
edit('packages/api/session-controller/src/commands.ts', [
  [
    'delete type imports',
    `  SessionCancelRequest,\n  SessionCancelValue,\n  SessionCreateRequest,`,
    `  SessionCancelRequest,\n  SessionCancelValue,\n  SessionDeleteRequest,\n  SessionDeleteValue,\n  SessionCreateRequest,`,
  ],
  [
    'delete command',
    `    agent.cancel({ kind: 'user' }, { keepInbox: true })\n` +
      `    return { accepted: true }\n` +
      `  }`,
    `    agent.cancel({ kind: 'user' }, { keepInbox: true })\n` +
      `    return { accepted: true }\n` +
      `  }\n` +
      `\n` +
      `  /**\n` +
      `   * Privasys: delete one ordinary Session for good — its live Agent (idle\n` +
      `   * only), its stored log, and its registry accounting. The platform\n` +
      `   * mirror removes the Drive copy on its next pass.\n` +
      `   * @param request - Session to delete.\n` +
      `   * @returns the deleted Session identity.\n` +
      `   */\n` +
      `  async delete(request: SessionDeleteRequest): Promise<SessionDeleteValue> {\n` +
      `    const { sessionId } = request\n` +
      `    const live = this.ctx.agents.get(sessionId)\n` +
      `    if (live !== undefined) {\n` +
      `      if (hasApiSessionSubagentOwner(live.session)) {\n` +
      `        throw apiSessionSubagentOwnershipError(sessionId)\n` +
      `      }\n` +
      `      if (live.status === 'running') {\n` +
      `        throw new RemoteError(\n` +
      `          'gateway/bad-request',\n` +
      `          \`session "\${sessionId}" is still running; stop it before deleting it\`,\n` +
      `          {},\n` +
      `        )\n` +
      `      }\n` +
      `      // Released first: the disposal closes the log and drops the lease,\n` +
      `      // and its own \`session/disposed\` carries the removal to the client.\n` +
      `      await this.agents.release(sessionId)\n` +
      `    }\n` +
      `    // Read without inject: this controller's context does not list the service.\n    const persistence = this.ctx.get('sessionPersistence') as { deleteSession?(id: SessionId): Promise<boolean> } | undefined\n` +
      `    let removed = false\n` +
      `    if (persistence?.deleteSession !== undefined) {\n` +
      `      try {\n` +
      `        removed = await persistence.deleteSession(sessionId)\n` +
      `      } catch (error: unknown) {\n` +
      `        throw new RemoteError('gateway/internal', \`failed to delete session "\${sessionId}": \${String(error)}\`, {})\n` +
      `      }\n` +
      `    }\n` +
      `    if (!removed && live === undefined) {\n` +
      `      throw new RemoteError('session/not-found', \`session "\${sessionId}" not found\`, { sessionId })\n` +
      `    }\n` +
      `    const registry = this.ctx.get('workspaceRegistry') as { forgetSession?(id: SessionId): Promise<void> } | undefined\n` +
      `    await registry?.forgetSession?.(sessionId)\n` +
      `    if (live === undefined) this.ctx.emit('api-session/removed', sessionId)\n` +
      `    return { sessionId }\n` +
      `  }`,
  ],
  [
    'session working directory contained: helpers',
    // Module-level helpers right after the imports, used by session.create below.
    `\n` +
      `type PromptContentCandidate =\n`,
    `\n` +
      `// Privasys: a session's working directory is its sandbox's writable root, so\n` +
      `// it must stay inside this worker's own workspace (HOME). Opened above it, a\n` +
      `// session could write the dsh home beside it, whose profile patch dsh loads.\n` +
      `// Both paths are canonicalised (deepest existing ancestor realpathed), so a\n` +
      `// symlink cannot carry a session out of the workspace.\n` +
      `function privasysCanonical(path: string): string {\n` +
      `  let current = resolve(path)\n` +
      `  const missing: string[] = []\n` +
      `  for (;;) {\n` +
      `    try { return join(realpathSync(current), ...missing) } catch {\n` +
      `      const parent = dirname(current)\n` +
      `      if (parent === current) return resolve(path)\n` +
      `      missing.unshift(basename(current))\n` +
      `      current = parent\n` +
      `    }\n` +
      `  }\n` +
      `}\n` +
      `function privasysContainCwd(cwd: string): void {\n` +
      `  const home = process.env.HOME\n` +
      `  if (process.env.PRIVASYS_BEARER === undefined || home === undefined || home === '') return\n` +
      `  const root = privasysCanonical(home)\n` +
      `  const target = privasysCanonical(cwd)\n` +
      `  if (target === root || target.startsWith(root + sep)) return\n` +
      `  throw new RemoteError('gateway/bad-request', 'the working directory must be inside your workspace', {})\n` +
      `}\n` +
      `\n` +
      `type PromptContentCandidate =\n`,
  ],
  [
    'session working directory contained: imports',
    `import { randomUUID } from 'node:crypto'\n`,
    `import { randomUUID } from 'node:crypto'\n` +
      `import { realpathSync } from 'node:fs'\n` +
      `import { basename, dirname, join, resolve, sep } from 'node:path'\n`,
  ],
  [
    'session working directory contained: check',
    // Both a workspace's path and an explicit cwd are client-chosen.
    `    const cwd = workspace?.path ?? request.cwd ?? this.defaultCwd\n`,
    `    const cwd = workspace?.path ?? request.cwd ?? this.defaultCwd\n` +
      `    privasysContainCwd(cwd)\n`,
  ],
])
edit('packages/api/session-controller/src/index.ts', [
  [
    'delete type imports (host)',
    `  SessionCancelRequest,\n  SessionCancelValue,`,
    `  SessionCancelRequest,\n  SessionCancelValue,\n  SessionDeleteRequest,\n  SessionDeleteValue,`,
  ],
  [
    'delete remote',
    `  @Remote('cancel')\n` +
      `  cancel(request: SessionCancelRequest): SessionCancelValue {\n` +
      `    return this.commands.cancel(request)\n` +
      `  }`,
    `  @Remote('cancel')\n` +
      `  cancel(request: SessionCancelRequest): SessionCancelValue {\n` +
      `    return this.commands.cancel(request)\n` +
      `  }\n` +
      `\n` +
      `  /**\n` +
      `   * Privasys: delete one Session for good (see SessionCommandController.delete).\n` +
      `   * @param request - Session to delete.\n` +
      `   * @returns the deleted Session identity.\n` +
      `   */\n` +
      `  @Remote('delete')\n` +
      `  delete(request: SessionDeleteRequest): Promise<SessionDeleteValue> {\n` +
      `    return this.commands.delete(request)\n` +
      `  }`,
  ],
])

// (c) JSONL persistence: remove one stored session's directory.
edit('packages/session/session-persistence-jsonl/src/index.ts', [
  [
    'persistence deleteSession',
    `  /**\n` +
      `   * List every stored session visible to this process: materialized artifacts\n` +
      `   * plus this process's created-but-unmaterialized sessions.`,
    `  /**\n` +
      `   * Privasys: remove one stored session's directory — its log, lock and\n` +
      `   * anything filed beside them. Every live handle must have been released\n` +
      `   * first; a session still being created is refused.\n` +
      `   * @param id - the session to remove.\n` +
      `   * @returns true when a stored session was removed, false when none existed.\n` +
      `   */\n` +
      `  async deleteSession(id: SessionId): Promise<boolean> {\n` +
      `    await this.ensureRootEncoding()\n` +
      `    if (this.tracker.pendingOf(id) !== undefined) {\n` +
      `      throw new Error(\`session "\${id}" is still being created\`)\n` +
      `    }\n` +
      `    const selected = await this.findLog(id)\n` +
      `    if (selected === undefined) return false\n` +
      `    this.coldLogMemo.delete(id)\n` +
      `    this.migrationPreparations.delete(id)\n` +
      `    await rm(dirname(selected.currentPath), { recursive: true, force: true })\n` +
      `    return true\n` +
      `  }\n` +
      `\n` +
      `  /**\n` +
      `   * List every stored session visible to this process: materialized artifacts\n` +
      `   * plus this process's created-but-unmaterialized sessions.`,
  ],
])

// (d) workspace registry: forget a deleted session everywhere it is counted.
edit('packages/workspace/workspace/src/index.ts', [
  [
    'registry forgetSession',
    // rc.2 put an archive follow-up after archiveSession's last line and
    // added a pin set; anchored on the pin set's doc comment instead, and
    // the deleted id leaves the pin set too.
    `  /**\n` +
      `   * The registry-global pin set: sessions surfaced ahead of every unpinned\n`,
    `  /**\n` +
      `   * Privasys: drop one deleted session from every workspace's membership,\n` +
      `   * from the archive and pin sets, and from the header index. Unknown ids are a\n` +
      `   * no-op: the caller has already removed the log.\n` +
      `   * @param sessionId - The deleted session.\n` +
      `   * @returns resolution after durability.\n` +
      `   */\n` +
      `  forgetSession(sessionId: SessionId): Promise<void> {\n` +
      `    return this.enqueueOperation(async () => {\n` +
      `      this.headers.delete(sessionId)\n` +
      `      this.sessionPaths.delete(sessionId)\n` +
      `      this.invalidSessionPaths.delete(sessionId)\n` +
      `      const table = this.requireTable()\n` +
      `      for (const [id, record] of [...table.entries()]) {\n` +
      `        if (!record.sessionIds.includes(sessionId)) continue\n` +
      `        await table.update(id, current => ({\n` +
      `          ...current,\n` +
      `          sessionIds: current.sessionIds.filter(candidate => candidate !== sessionId),\n` +
      `          updatedAt: new Date().toISOString(),\n` +
      `        }))\n` +
      `      }\n` +
      `      const state = this.requireState()\n` +
      `      if (!state.archivedSessionIds.includes(sessionId) && !state.pinnedSessionIds.includes(sessionId)) return\n` +
      `      await this.setState({\n` +
      `        ...state,\n` +
      `        archivedSessionIds: state.archivedSessionIds.filter(candidate => candidate !== sessionId),\n` +
      `        pinnedSessionIds: state.pinnedSessionIds.filter(candidate => candidate !== sessionId),\n` +
      `      })\n` +
      `    })\n` +
      `  }\n` +
      `\n` +
      `  /**\n` +
      `   * The registry-global pin set: sessions surfaced ahead of every unpinned\n`,
  ],
])

// (e) client session service: \`delete\` beside \`fork\`.
edit('packages/api/session-controller/src/client/sessions/manager.ts', [
  [
    'manager delete',
    // Anchored on fork()'s doc comment, not its parameter list, which moved
    // again (0.2.1-alpha.2 added allowMigration).
    `  /**\n` +
      `   * Contract session.fork; on success merge the child into summaries\n`,
    `  /** Privasys: delete one Session for good; the Host's removal event drops the row. */\n` +
      `  async delete(sessionId: SessionId): Promise<RemoteResult<{ sessionId: SessionId }>> {\n` +
      `    return this.remote.session.delete({ sessionId })\n` +
      `  }\n` +
      `\n` +
      `  /**\n` +
      `   * Contract session.fork; on success merge the child into summaries\n`,
  ],
])
edit('packages/api/session-controller/src/client/sessions/service.ts', [
  [
    'service delete',
    // Anchored on the end of create(), not on fork()'s parameter list:
    // fork's parameters move (0.2.0 added onCreated) and its JSDoc now sits
    // above it, which an insertion before `async fork` would split.
    `    if (!result.ok) throw new SessionCreateError(result.error, opts.sessionId)\n` +
      `    this.projectList()\n` +
      `    return result.value.sessionId\n` +
      `  }\n`,
    `    if (!result.ok) throw new SessionCreateError(result.error, opts.sessionId)\n` +
      `    this.projectList()\n` +
      `    return result.value.sessionId\n` +
      `  }\n` +
      `\n` +
      `  /** Privasys: delete one session for good (log, registry accounting, Drive copy). */\n` +
      `  async delete(sessionId: SessionId): Promise<void> {\n` +
      `    const result = await this.manager.delete(sessionId)\n` +
      `    if (!result.ok) throw new Error(\`\${result.error.code}: \${result.error.message}\`)\n` +
      `    this.projectList()\n` +
      `  }\n`,
  ],
])
edit('packages/api/session-controller/src/client/contract/sessions.ts', [
  [
    'contract delete',
    // Anchored on the member after fork(), so fork's parameters can move.
    `  /**\n` +
      `   * Borrow an already-retained Agent-scoped Context without extending its lifetime.`,
    `  /**\n` +
      `  /**\n` +
      `   * Privasys: delete one session for good (log, registry accounting, Drive\n` +
      `   * copy). A running session is refused.\n` +
      `   * @param sessionId - the session to delete.\n` +
      `   */\n` +
      `  delete?(sessionId: SessionId): Promise<void>\n` +
      `  /**\n` +
      `   * Borrow an already-retained Agent-scoped Context without extending its lifetime.`,
  ],
])

// (f) workspace browser: the row action, the dialog, the wiring.
put('packages/client/ui-workspace/src/client/rows/PrivasysSessionDelete.ts', 'overlay/workspace/PrivasysSessionDelete.ts')
// dsh 0.2.2: the Session and workspace menus are structured contributions to
// the context-menu service, so Delete and the Drive knowledge entry register
// beside the shipped ones. Each publishes on a module-level bus and returns:
// the confirmation lives at the browser root, where a dialog survives the menu
// closing under it.
put('packages/client/ui-workspace/src/client/rows/PrivasysSessionDeleteDialog.tsx', 'overlay/workspace/PrivasysSessionDeleteDialog.tsx')
edit('packages/client/ui-workspace/src/client/index.ts', [
  [
    'menu entries: bus imports',
    `import { SessionMenu } from './session-actions/SessionMenu.tsx'\n`,
    `import { SessionMenu } from './session-actions/SessionMenu.tsx'\n` +
      `import { requestSessionDelete } from './rows/PrivasysSessionDelete.ts'\n` +
      `import { requestDriveKnowledge } from './rows/PrivasysDriveKnowledge.tsx'\n`,
  ],
  [
    'menu entries: icon import',
    `import { IconEditOutlineRegular, IconTrashOutlineRegular,`,
    `import { IconFolderOpenOutlineRegular, IconEditOutlineRegular, IconTrashOutlineRegular,`,
  ],
  [
    'menu entries: knowledge icon',
    `      'workspace.fork': IconBranchOutlineRegular, 'workspace.copy': IconCopyOutlineRegular,\n`,
    `      'workspace.fork': IconBranchOutlineRegular, 'workspace.copy': IconCopyOutlineRegular,\n` +
      `      'privasys.driveKnowledge': IconFolderOpenOutlineRegular,\n`,
  ],
  [
    'menu entries: registrations',
    `  ctx.effect(() => ctx.contextMenus.register({\n` +
      `    id: 'workspace.rename', target: 'workspace', order: 100,`,
    `  // Privasys: what this workspace's sessions may read from the user's Drive.\n` +
      `  ctx.effect(() => ctx.contextMenus.register({\n` +
      `    id: 'workspace.privasys-drive-knowledge', target: 'workspace', order: 200,\n` +
      `    resolve: ({ workspaceId, displayTitle }) => [{\n` +
      `      id: 'drive-knowledge', label: ctx.locale.bind(NS)('menu.driveKnowledge'), icon: { key: 'privasys.driveKnowledge' },\n` +
      `      run: () => { requestDriveKnowledge(workspaceId, displayTitle) },\n` +
      `    }],\n` +
      `  }), 'workspace: Privasys Drive knowledge menu action')\n` +
      `  // Privasys: deleting a session removes it here and from the holder's Drive,\n` +
      `  // so it sits after archive and confirms at the browser root.\n` +
      `  ctx.effect(() => ctx.contextMenus.register({\n` +
      `    id: 'session.privasys-delete', target: 'session', order: 650,\n` +
      `    resolve: ({ sessionId, displayTitle }) => [{\n` +
      `      id: 'delete', label: ctx.locale.bind(NS)('menu.deleteSession'), icon: { key: 'workspace.delete' }, danger: true, afterContent: true,\n` +
      `      run: () => { requestSessionDelete(sessionId, displayTitle) },\n` +
      `    }],\n` +
      `  }), 'workspace: Privasys delete session menu action')\n` +
      `  ctx.effect(() => ctx.contextMenus.register({\n` +
      `    id: 'workspace.rename', target: 'workspace', order: 100,`,
  ],
])
// The client-runtime fake of the session Remote namespace must implement
// every generated method, tests included (the image build type-checks them).
edit('packages/api/session-controller/tests/remote/session.client.ts', [
  [
    'fake delete',
    `    'session/cancel': ok({ accepted: true }),`,
    `    'session/cancel': ok({ accepted: true }),\n` +
      `    'session/delete': ok({ sessionId: 'fk-deleted' }),`,
  ],
])

edit('packages/client/ui-workspace/src/client/contract/slots.ts', [
  [
    'slot deleteSession',
    `  unarchiveSession: (sessionId: SessionId) => Promise<void>`,
    `  unarchiveSession: (sessionId: SessionId) => Promise<void>\n` +
      `  /**\n` +
      `   * Privasys: delete a Session for good. Deleting the current session\n` +
      `   * clears the selection into the New Session view state.\n` +
      `   */\n` +
      `  deleteSession?: (sessionId: SessionId) => Promise<void>`,
  ],
])
edit('packages/client/ui-workspace/src/client/index.ts', [
  [
    'wire deleteSession',
    `    unarchiveSession: async (sessionId) => { await uiWorkspace.unarchiveSession(sessionId) },`,
    `    unarchiveSession: async (sessionId) => { await uiWorkspace.unarchiveSession(sessionId) },\n` +
      `    deleteSession: async (sessionId) => { await uiWorkspace.deleteSession(sessionId) },`,
  ],
])
edit('packages/client/ui-workspace/src/client/navigation.ts', [
  [
    'navigation deleteSession (interface)',
    `  unarchiveSession(sessionId: SessionId): Promise<void>\n` +
      `  /**\n` +
      `   * Pin a Session on the Host, then lead it in its accounts' saved orders`,
    `  unarchiveSession(sessionId: SessionId): Promise<void>\n` +
      `  /**\n` +
      `   * Privasys: delete a Session for good and clear it when it is the current selection.\n` +
      `   * @param sessionId - Session to delete.\n` +
      `   */\n` +
      `  deleteSession(sessionId: SessionId): Promise<void>\n` +
      `  /**\n` +
      `   * Pin a Session on the Host, then lead it in its accounts' saved orders`,
  ],
  [
    'navigation deleteSession (impl)',
    `  async unarchiveSession(sessionId: SessionId): Promise<void> {\n` +
      `    await this.workspaces.unarchiveSession(sessionId)\n` +
      `  }`,
    `  async unarchiveSession(sessionId: SessionId): Promise<void> {\n` +
      `    await this.workspaces.unarchiveSession(sessionId)\n` +
      `  }\n` +
      `\n` +
      `  async deleteSession(sessionId: SessionId): Promise<void> {\n` +
      `    if (this.sessions.delete === undefined) throw new Error('session deletion is unavailable in this build')\n` +
      `    await this.sessions.delete(sessionId)\n` +
      `    if (this.mainReference?.sessionId === sessionId) this.clearMain()\n` +
      `  }`,
  ],
])
edit('packages/client/ui-workspace/src/client/rows/WorkspaceBrowser.tsx', [
  [
    'browser: delete dialog import',
    `import css from './WorkspaceBrowser.module.css'`,
    `import css from './WorkspaceBrowser.module.css'\n` +
      `import { PrivasysSessionDeleteDialog } from './PrivasysSessionDeleteDialog.tsx'`,
  ],
  [
    'browser: deleteSession prop',
    `  unarchiveSession,\n  createWorkspace,\n  searchSessions,`,
    `  unarchiveSession,\n  deleteSession,\n  createWorkspace,\n  searchSessions,`,
  ],
  [
    'browser: mount the delete dialog',
    `      {workspaceActionRequest !== null && <WorkspaceDialogs `,
    `      <PrivasysSessionDeleteDialog deleteSession={deleteSession} t={t} />\n` +
      `      {workspaceActionRequest !== null && <WorkspaceDialogs `,
  ],
])
edit('packages/client/ui-workspace/src/client/locales.ts', [
  [
    'locale: delete session (zh)',
    `  'menu.archiveSession': '归档会话',`,
    `  'menu.archiveSession': '归档会话',\n` +
      `  'menu.deleteSession': '删除会话',\n` +
      `  'delete.session': '删除会话',\n` +
      `  'delete.session.desc': '将永久删除“{name}”：本地记录和您 Drive 中的副本都会被移除，无法恢复。',\n` +
      `  'delete.session.pending': '正在删除会话…',`,
  ],
  [
    'locale: delete session (en)',
    `  'menu.archiveSession': 'Archive session',`,
    `  'menu.archiveSession': 'Archive session',\n` +
      `  'menu.deleteSession': 'Delete session',\n` +
      `  'delete.session': 'Delete session',\n` +
      `  'delete.session.desc': 'This deletes “{name}” for good: its record here and the copy in your Drive are removed and cannot be recovered.',\n` +
      `  'delete.session.pending': 'Deleting session…',`,
  ],
  [
    'locale: delete workspace deletes (en)',
    `  'delete.desc': 'This removes “{name}” from the workspace list. The folder and session logs will be kept. Its sessions will appear under Ungrouped.',`,
    `  'delete.desc': 'This deletes “{name}”: its folder in your working files and its session logs are removed and cannot be recovered. An agent is removed by asking the assistant instead.',`,
  ],
  [
    'locale: delete workspace deletes (zh)',
    `  'delete.desc': '将把“{name}”从工作区列表中移除。文件夹与会话记录会保留，其会话将显示在“未分组”下。',`,
    `  'delete.desc': '将删除“{name}”：其在您工作文件中的文件夹和会话记录都会被移除，无法恢复。要移除一个代理，请改为向助手提出。',`,
  ],
])

// --- 2j. Drive knowledge, per workspace ----------------------------------------
// The user's files reach the agent through Drive's MCP server, gated globally
// by the folders they enabled for AI. A workspace narrows that: Off, all
// enabled folders (default), or a chosen subset, so a session about one
// customer never sees another's files. The setting is the user's document on
// their Drive and the egress proxy enforces it on every Drive tool call
// (proxy/cmd/egress-proxy/knowledge.go). dsh's part is small:
//   (a) the MCP client names the calling session in each request's _meta,
//       so the proxy can resolve the workspace (the model never sees it);
//   (b) a "Drive knowledge…" row in the workspace menu and, once a workspace
//       is created, the same dialog, over a module-level bus
//       (PrivasysDriveKnowledge.tsx) rather than the upstream prop chains.
edit('packages/mcp/mcp-client/src/tools.ts', [
  [
    'session in _meta',
    // rc.2 wrapped the call in a try (error redaction), 0.2.3-alpha.1 hoisted
    // the result; anchored on the call and its first argument only.
    `        result = await client.callTool(\n` +
      `          { name: tool.name, arguments: args },\n`,
    `        // Privasys: the calling session rides the request's _meta so the egress\n` +
      `        // proxy can apply the workspace's Drive-knowledge setting. Never part of\n` +
      `        // the arguments, so the model's view and the replay digest are untouched.\n` +
      `        result = await client.callTool(\n` +
      `          { name: tool.name, arguments: args, ...(execution.agent === undefined ? {} : { _meta: { privasysSession: execution.agent.session.id } }) },\n`,
  ],
])
put('packages/client/ui-workspace/src/client/rows/PrivasysDriveKnowledge.tsx', 'overlay/workspace/PrivasysDriveKnowledge.tsx')
edit('packages/client/ui-workspace/src/client/rows/WorkspaceBrowser.tsx', [
  [
    'browser: knowledge dialog import',
    `import { PrivasysSessionDeleteDialog } from './PrivasysSessionDeleteDialog.tsx'`,
    `import { PrivasysSessionDeleteDialog } from './PrivasysSessionDeleteDialog.tsx'\n` +
      `import { PrivasysDriveKnowledgeDialog } from './PrivasysDriveKnowledge.tsx'`,
  ],
  [
    'browser: mount the knowledge dialog',
    `      <PrivasysSessionDeleteDialog `,
    `      <PrivasysDriveKnowledgeDialog />\n` +
      `      <PrivasysSessionDeleteDialog `,
  ],
])
edit('packages/client/ui-workspace/src/client/WorkspacePicker.tsx', [
  [
    'picker: bus import',
    `import { useCallback, useEffect, useMemo, useRef, useState } from 'react'`,
    `import { useCallback, useEffect, useMemo, useRef, useState } from 'react'\n` +
      `import { requestDriveKnowledge } from './rows/PrivasysDriveKnowledge.tsx'`,
  ],
  [
    'picker: ask at creation',
    `    createWorkspace({ path }).then((workspace) => {\n` +
      `      setFlowOpen(false)\n` +
      `      onPick(workspace.workspaceId)\n` +
      `    })`,
    `    createWorkspace({ path }).then((workspace) => {\n` +
      `      setFlowOpen(false)\n` +
      `      onPick(workspace.workspaceId)\n` +
      `      // Privasys: a new workspace is asked what its sessions may read\n` +
      `      // from the user's Drive (default: everything enabled for AI).\n` +
      `      requestDriveKnowledge(workspace.workspaceId, workspace.title)\n` +
      `    })`,
  ],
])
edit('packages/client/ui-workspace/src/client/locales.ts', [
  [
    'locale: drive knowledge (zh)',
    `  'menu.deleteSession': '删除会话',`,
    `  'menu.deleteSession': '删除会话',\n` +
      `  'menu.driveKnowledge': 'Drive 知识…',`,
  ],
  [
    'locale: drive knowledge (en)',
    `  'menu.deleteSession': 'Delete session',`,
    `  'menu.deleteSession': 'Delete session',\n` +
      `  'menu.driveKnowledge': 'Drive knowledge…',`,
  ],
])


// --- 2k. MCP elicitation on dsh's own question surface ---------------------
// A tool app behind the measured proxy may need the person's answer before
// it can act (a connector without a credential, a service to set up once).
// The model must not collect it: it would carry the answer in its context
// and the session record would keep it. MCP's standard step is elicitation:
// the SERVER asks the CLIENT for structured input against a JSON schema, the
// client's own UI collects it, the answer goes back to the server. The
// proxy's shim speaks the server side (proxy elicit.go: a 428 from the tool
// becomes an elicitation/create on the call's SSE stream, the answer is
// merged and the tool called again, and a reply is accepted only from the
// holder who was asked). This is the client side, on dsh's official MCP
// client (0.1.6): the connection advertises form elicitation and routes each
// request to the conversation it belongs to on ctx.userQuestions
// (overlay/mcp/privasys-elicit.ts). Two fields ride dsh's question wire
// untouched: `secret` renders as a masked input and is never echoed, and the
// first question's detail carries the banner that says which tool asks and
// that the answers stay out of the conversation.
put('packages/mcp/mcp-client/src/privasys-elicit.ts', 'overlay/mcp/privasys-elicit.ts')
edit('packages/mcp/mcp-client/src/connection.ts', [
  [
    // rc.2 rewrote the connection supervisor (one Client per generation,
    // built in connectGeneration); the three anchors follow it.
    'mcp-client: elicitation import',
    `import { Client } from '@modelcontextprotocol/client'\n`,
    `import { Client } from '@modelcontextprotocol/client'\n` +
      `import { privasysElicit } from './privasys-elicit.ts'\n`,
  ],
  [
    'mcp-client: elicitation capability',
    `      capabilities: {}, versionNegotiation: { mode: 'auto' },\n`,
    `      // Privasys: a server may ask the person a structured question in the\n` +
      `      // middle of a call (form-mode elicitation); the answer never enters\n` +
      `      // the model's context (privasys-elicit.ts).\n` +
      `      capabilities: { elicitation: { form: {} } }, versionNegotiation: { mode: 'auto' },\n`,
  ],
  [
    'mcp-client: elicitation handler',
    `    const record: Generation = { wire: new McpGeneration(client, `,
    `    client.setRequestHandler('elicitation/create', (request, call) =>\n` +
      `      privasysElicit(ctx, config.serverName, request, call))\n` +
      `    const record: Generation = { wire: new McpGeneration(client, `,
  ],
])
edit('packages/interaction/user-questions/src/types.ts', [
  [
    'user-questions: secret question field',
    `  /** Optional presentation intent for capable UIs; absent asks for the generic option list. */\n` +
      `  intent?: AskUserQuestionIntent\n` +
      `}\n`,
    `  /** Optional presentation intent for capable UIs; absent asks for the generic option list. */\n` +
      `  intent?: AskUserQuestionIntent\n` +
      `  /**\n` +
      `   * Privasys: the answer is a secret (a password, a key). Rendered as a\n` +
      `   * masked input and never echoed by the UI. Set by MCP elicitation for\n` +
      `   * a string property with format "password"; never by the model.\n` +
      `   */\n` +
      `  secret?: boolean\n` +
      `}\n`,
  ],
])
edit('packages/client/ui-user-questions/src/client/QuestionComposer.tsx', [
  [
    'ui-user-questions: secret prop',
    `  /** Whether this field takes focus on mount. */\n` +
      `  autoFocus?: boolean\n`,
    `  /** Whether this field takes focus on mount. */\n` +
      `  autoFocus?: boolean\n` +
      `  /** Privasys: a masked, single-line input for a secret; never echoed. */\n` +
      `  secret?: boolean\n`,
  ],
  [
    'ui-user-questions: masked input',
    `function AnswerField(props: AnswerFieldProps) {\n` +
      `  return (\n`,
    `function AnswerField(props: AnswerFieldProps) {\n` +
      `  if (props.secret === true) {\n` +
      `    // Privasys: a secret is typed into a password input, one line, no\n` +
      `    // mirror (the mirror would render the glyphs), no autocomplete.\n` +
      `    return (\n` +
      `      <div className={clsx(css.field, props.variant === 'inline' ? css.customInline : css.customBlock)}>\n` +
      `        <input\n` +
      `          type="password"\n` +
      `          autoComplete="new-password"\n` +
      `          autoFocus={props.autoFocus}\n` +
      `          className={css.fieldInput}\n` +
      `          value={props.value}\n` +
      `          disabled={props.disabled}\n` +
      `          placeholder={props.placeholder}\n` +
      `          onFocus={props.onFocus}\n` +
      `          onChange={props.onChange as unknown as React.ChangeEventHandler<HTMLInputElement>}\n` +
      `          onKeyDown={props.onKeyDown as unknown as React.KeyboardEventHandler<HTMLInputElement>}\n` +
      `        />\n` +
      `      </div>\n` +
      `    )\n` +
      `  }\n` +
      `  return (\n`,
  ],
  // 0.3.0-alpha.1 moved the inline field into InlineAnswerRow: the secret
  // flag is handed to the row, which hands it to its field.
  [
    'ui-user-questions: secret into the inline row',
    `                  ? <InlineAnswerRow custom={draft.custom} selectedCount={draft.selected.length}\n`,
    `                  ? <InlineAnswerRow custom={draft.custom} selectedCount={draft.selected.length} secret={question.secret === true}\n`,
  ],
  [
    'ui-user-questions: inline row takes secret',
    `function InlineAnswerRow({ custom, selectedCount, multiSelect, locked, onChange, onKeyDown, t }: {\n` +
      `  readonly custom: string\n`,
    `function InlineAnswerRow({ custom, selectedCount, multiSelect, locked, onChange, onKeyDown, t, secret }: {\n` +
      `  readonly custom: string\n` +
      `  /** Privasys: a masked field for a secret answer. */\n` +
      `  readonly secret?: boolean\n`,
  ],
  [
    'ui-user-questions: secret on the inline field',
    `      <AnswerField\n` +
      `        variant="inline"\n` +
      `        value={custom}\n`,
    `      <AnswerField\n` +
      `        variant="inline"\n` +
      `        secret={secret === true}\n` +
      `        value={custom}\n`,
  ],
  [
    'ui-user-questions: secret on the block field',
    // Anchored on variant/value only: the autoFocus line above them moves
    // (0.2.0-rc.2 rewrote it for the asynchronous question mode).
    `                      variant="block"\n` +
      `                      value={draft.custom}\n`,
    `                      variant="block"\n` +
      `                      secret={question.secret === true}\n` +
      `                      value={draft.custom}\n`,
  ],
])

// --- 2l. One-page form presentation for a question set -----------------------
//
// dsh's generic flow pages one question at a time, which is wrong for a tool
// that needs an address, a secret and a server together (first live
// elicitation, 2026-09-16: "1/3", Skip, Next). A request whose questions all
// carry the `form` intent renders as one card with every field, the tool in
// the eyebrow, its message as the title and a notice under it
// (PrivasysFormPanel.tsx, beside PlanReviewPanel). The intent is presentation
// only: the answer encoding is the generic one. `required` rides the wire
// like `secret`. The service validated every intent as a plan review; it now
// validates only that kind.
put('packages/client/ui-user-questions/src/client/PrivasysFormPanel.tsx', 'overlay/questions/PrivasysFormPanel.tsx')
put('packages/client/ui-user-questions/src/client/PrivasysFormPanel.module.css', 'overlay/questions/PrivasysFormPanel.module.css')
edit('packages/interaction/user-questions/src/types.ts', [
  [
    'user-questions: form intent',
    `  /** Logged tool invocation whose arguments contain the reviewed plan. */\n` +
      `  callId?: ToolCallId\n` +
      `} | {\n`,
    `  /** Logged tool invocation whose arguments contain the reviewed plan. */\n` +
      `  callId?: ToolCallId\n` +
      `} | {\n` +
      `  /** Privasys: every question of the request is one field of ONE form; title and notice on the first. */\n` +
      `  kind: 'form'\n` +
      `  title?: string\n` +
      `  notice?: string\n` +
      `  /** Never set: keeps \`intent.approve\` readable on the union for the plan-review readers. */\n` +
      `  approve?: undefined\n` +
      `} | {\n`,
  ],
  [
    'user-questions: required question field',
    `  secret?: boolean\n` +
      `}\n`,
    `  secret?: boolean\n` +
      `  /** Privasys: the form refuses to submit without an answer here. */\n` +
      `  required?: boolean\n` +
      `}\n`,
  ],
])
edit('packages/interaction/user-questions/src/index.ts', [
  [
    'user-questions: the form intent carries no labels to validate',
    `      const intent = question.intent\n` +
      `      if (intent === undefined) continue\n`,
    `      const intent = question.intent\n` +
      `      if (intent === undefined || intent.kind === 'form') continue\n`,
  ],
])
edit('packages/client/ui-user-questions/src/client/QuestionComposer.tsx', [
  [
    'ui-user-questions: form panel import',
    `import { PlanReviewPanel } from './PlanReviewPanel.tsx'\n`,
    `import { PlanReviewPanel } from './PlanReviewPanel.tsx'\n` +
      `import { PrivasysFormPanel, formOf } from './PrivasysFormPanel.tsx'\n`,
  ],
  [
    'ui-user-questions: form route',
    `  const review = useMemo(() => planReviewOf(question.questions), [question])\n` +
      `  return review === undefined\n`,
    `  const review = useMemo(() => planReviewOf(question.questions), [question])\n` +
      `  // Privasys: a question set that is one form renders on one card.\n` +
      `  if (formOf(question.questions)) {\n` +
      `    return <PrivasysFormPanel key={question.key} pending={question} t={props.t} />\n` +
      `  }\n` +
      `  return review === undefined\n`,
  ],
])

// --- A view target nothing watches stops being rebuilt. -------------------
// Upstream keeps a MONOTONIC set of active view targets: the first subscriber
// to a target (the Trajectory tab, say) activates it, and it stays active for
// the life of the tab. Every flush then advances its builder, and the
// trajectory builder rebuilds its whole snapshot on each one (new maps, a
// flattened node array and two sorts, roughly every third frame while a reply
// streams), and each context keeps a built node for it. Open the Trajectory
// once and the tab carries a second full model of the conversation, rebuilt
// continuously, until it is closed. A browser tab reached 4 GB on dev.
//
// Here the binding counts a target's subscribers, and a minute after the last
// one leaves it takes the target out of the active set and drops its builder,
// its snapshot and the per-context nodes built for it. The next subscriber
// activates it again, and activation already rebuilds a target from its
// contexts (activateTarget -> replaceView -> buildTargetNodes), the same path
// upstream's own registry reset takes. The grace period keeps a quick switch
// between tabs from rebuilding anything.
edit('packages/client/ui-conversation/src/client/conversation/assembly.ts', [
  [
    'assembly: count the subscribers of a target',
    `        subscribe: (listener) => {\n` +
      `          const unsubscribe = this.snapshot.subscribe(listener)\n` +
      `          this.activate(target)\n` +
      `          return unsubscribe\n` +
      `        },\n`,
    `        subscribe: (listener) => {\n` +
      `          const unsubscribe = this.snapshot.subscribe(listener)\n` +
      `          this.retainTarget(target)\n` +
      `          return () => {\n` +
      `            unsubscribe()\n` +
      `            this.releaseTarget(target)\n` +
      `          }\n` +
      `        },\n`,
  ],
  [
    'assembly: retain and release a target',
    // rc.2 routes every assembler result through publishing(), which also
    // republishes a rebuild that finished before a failure; the release
    // below goes through it too.
    `  activate(target: string): void {\n` +
      `    this.publishing(() => this.assembler.activateTarget(target))\n` +
      `  }\n`,
    `  activate(target: string): void {\n` +
      `    this.publishing(() => this.assembler.activateTarget(target))\n` +
      `  }\n` +
      `\n` +
      `  // Privasys: subscribers per target, and the pending release of a target\n` +
      `  // that has none (apply-overlay.mjs, "A view target nothing watches").\n` +
      `  private readonly targetSubscribers = new Map<string, number>()\n` +
      `  private readonly targetReleases = new Map<string, ReturnType<typeof setTimeout>>()\n` +
      `\n` +
      `  private retainTarget(target: string): void {\n` +
      `    this.targetSubscribers.set(target, (this.targetSubscribers.get(target) ?? 0) + 1)\n` +
      `    const pending = this.targetReleases.get(target)\n` +
      `    if (pending !== undefined) {\n` +
      `      clearTimeout(pending)\n` +
      `      this.targetReleases.delete(target)\n` +
      `    }\n` +
      `    this.activate(target)\n` +
      `  }\n` +
      `\n` +
      `  private releaseTarget(target: string): void {\n` +
      `    const left = (this.targetSubscribers.get(target) ?? 1) - 1\n` +
      `    if (left > 0) {\n` +
      `      this.targetSubscribers.set(target, left)\n` +
      `      return\n` +
      `    }\n` +
      `    this.targetSubscribers.delete(target)\n` +
      `    if (this.targetReleases.has(target)) return\n` +
      `    this.targetReleases.set(target, setTimeout(() => {\n` +
      `      this.targetReleases.delete(target)\n` +
      `      if (this.targetSubscribers.has(target)) return\n` +
      `      this.publishing(() => this.assembler.deactivateTarget(target))\n` +
      `    }, 60_000))\n` +
      `  }\n`,
  ],
  [
    'assembly: no release fires after dispose',
    // 0.2.3-alpha.1 stops following and drops retained state first.
    `    this.disposeRetained()\n` +
      `    this.cancelFrame()\n` +
      `    this.disposeFeed()\n` +
      `  }\n`,
    `    this.disposeRetained()\n` +
      `    this.cancelFrame()\n` +
      `    this.disposeFeed()\n` +
      `    for (const pending of this.targetReleases.values()) clearTimeout(pending)\n` +
      `    this.targetReleases.clear()\n` +
      `  }\n`,
  ],
])
edit('packages/client/ui-conversation/src/client/conversation/assembler.ts', [
  [
    'assembler: take a target out of the active set',
    `  /**\n` +
      `   * Read the latest snapshot of a registered target.\n`,
    `  /**\n` +
      `   * Privasys: take a target nothing watches out of the active set, and drop\n` +
      `   * what was built for it: its builder, its snapshot, and the node each of\n` +
      `   * its contexts keeps. activateTarget rebuilds all of it from the contexts,\n` +
      `   * as resetViewBuilders does, so a later subscriber sees the same view.\n` +
      `   * @param target - an active view target.\n` +
      `   * @returns whether the target was active.\n` +
      `   */\n` +
      `  deactivateTarget(target: string): boolean {\n` +
      `    if (!this.activeTargets.delete(target)) return false\n` +
      `    for (const context of this.contextsByTarget.get(target) ?? []) context.current.delete(target)\n` +
      `    this.dirtyByTarget.delete(target)\n` +
      `    const view = this.views.get(target)\n` +
      `    if (view !== undefined) {\n` +
      `      view.builder = undefined\n` +
      `      view.snapshot = undefined\n` +
      `    }\n` +
      `    return true\n` +
      `  }\n` +
      `\n` +
      `  /**\n` +
      `   * Read the latest snapshot of a registered target.\n`,
  ],
])

// --- Connectors chip: which attested connectors a conversation may use -------
// The host half is app/privasys-connectors.mjs (a `connectors` session
// projection and the `/connectors` command, composed per worker by the
// proxy). This is the composer chip that reads the one and writes through the
// other, in the permission-presets client package: it already carries every
// dependency a composer control needs, and no package.json is touched here.
put('packages/client/ui-permission-presets/src/client/PrivasysConnectors.tsx', 'overlay/connectors/PrivasysConnectors.tsx')
edit('packages/client/ui-permission-presets/src/client/index.ts', [
  [
    'permission client: connectors chip import',
    `import { PermissionSelect } from './PermissionSelect.tsx'\n`,
    `import { PermissionSelect } from './PermissionSelect.tsx'\n` +
      `import { PrivasysConnectors } from './PrivasysConnectors.tsx'\n` +
      `import type { PrivasysConnectorsInjected } from './PrivasysConnectors.tsx'\n`,
  ],
  [
    'permission client: connectors chip slot',
    `  ctx.effect(() => command.decorate({\n` +
      `    name: 'permission',\n`,
    `  // Privasys: the Connectors chip, beside the composer's other session\n` +
      `  // controls; it writes through the host's /connectors command.\n` +
      `  ctx.slots.inject('conversation.input.left', () => ctx.slots.register({\n` +
      `    name: 'conversation.input.left',\n` +
      `    id: 'privasys-connectors',\n` +
      `    inject: (sessionId: SessionId): PrivasysConnectorsInjected => ({\n` +
      `      toggle: async (server, on) => {\n` +
      `        const live = sessions.binding(sessionId)?.session\n` +
      `        if (live === undefined) throw new Error('this session is not materialized yet')\n` +
      '        const result = await live.command(`/connectors ${server} ${on ? \'on\' : \'off\'}`)\n' +
      '        if (!result.ok) throw new Error(`connectors: ${result.error.message}`)\n' +
      `        return result.value.matched\n` +
      `      },\n` +
      `    }),\n` +
      `  }, PrivasysConnectors))\n` +
      `\n` +
      `  ctx.effect(() => command.decorate({\n` +
      `    name: 'permission',\n`,
  ],
  [
    // The bare `/connectors` opens the same switches as the chip: pick one to
    // turn it on or off, the pick written through the command, as
    // `/permission` does it.
    'permission client: connectors picker',
    `  }), 'ui-permission: /permission decoration')\n`,
    `  }), 'ui-permission: /permission decoration')\n` +
      `\n` +
      `  // Privasys: the bare /connectors picks one connector to switch.\n` +
      `  type PrivasysConnector = { server: string; label: string; detail?: string; on: boolean }\n` +
      `  const connectorsOf = (session: ClientSessionContext): PrivasysConnector[] | undefined => {\n` +
      `    const view = sessionFor(session)?.projections.faceOf('connectors' as never).getSnapshot() as { connectors: PrivasysConnector[] } | undefined\n` +
      `    return view?.connectors\n` +
      `  }\n` +
      `  ctx.effect(() => command.decorate({\n` +
      `    name: 'connectors',\n` +
      `    available: session => (connectorsOf(session)?.length ?? 0) > 0,\n` +
      `    ui: {\n` +
      `      kind: 'popupSelect',\n` +
      `      options: async (session) => (connectorsOf(session) ?? []).map(c => ({\n` +
      `        id: c.server,\n` +
      `        label: c.label,\n` +
      `        badge: c.on ? 'on' : 'off',\n` +
      `        ...(c.detail ? { detail: c.detail } : {}),\n` +
      `      })),\n` +
      `      onSelect: async (option, session) => {\n` +
      `        const c = connectorsOf(session)?.find(x => x.server === option.id)\n` +
      `        const live = sessions.binding(session.sessionId)?.session\n` +
      `        if (c === undefined || live === undefined) return\n` +
      '        const result = await live.command(`/connectors ${c.server} ${c.on ? \'off\' : \'on\'}`)\n' +
      '        if (!result.ok) throw new Error(`connectors: ${result.error.message}`)\n' +
      `      },\n` +
      `    },\n` +
      `  }), 'privasys: /connectors decoration')\n`,
  ],
])

// "Open configuration file" asks the Host to open its settings file in a
// local editor. dsh offers it on a loopback Host, which our transport claims
// to be (ownsHost), but the Host here is an enclave with nobody at it: the
// action could only ever fail. Not offered.
edit('packages/client/ui-settings-general/src/client/index.ts', [
  [
    'settings: no open-configuration-file action',
    `  const documentController = ctx.remote.$host.isLoopback\n` +
      `    ? new SettingsDocumentStore(ctx, ctx.configForms.describe())\n` +
      `    : undefined\n`,
    `  // Privasys: the Host is an enclave; its settings file opens on a machine\n` +
      `  // nobody sits at, so the open-document action is not offered.\n` +
      `  const documentController = undefined as SettingsDocumentStore | undefined\n`,
  ],
  // The Settings seat and the pages that are ours. The launcher seat
  // (settings.launcher) is the one dsh designed for an account launcher and
  // leaves free on the web: it draws Settings with the signed-in user below
  // it, and a Storage row above it only while setup is incomplete. Storage
  // is a Settings page: where this user's conversations are kept, and the
  // one place to connect the Drive. The storage row opens the panel on that
  // page, which needs the shell's own openSection: bound here, where the
  // shell store is made.
  [
    'settings: privasys imports',
    `import { GeneralSection, type GeneralSectionInjected } from './GeneralSection.tsx'\n`,
    `import { GeneralSection, type GeneralSectionInjected } from './GeneralSection.tsx'\n` +
      `import { PrivasysLauncher } from './PrivasysLauncher.tsx'\n` +
      `import { PrivasysStorageSection } from './PrivasysStorageSection.tsx'\n` +
      `import { bindPrivasysSettings } from './privasys-settings-shell.ts'\n`,
  ],
  [
    'settings: privasys shell binding',
    `    const shellInstance = shellHandle.create()\n`,
    `    const shellInstance = shellHandle.create()\n` +
      `    bindPrivasysSettings(shellInstance.actions)\n`,
  ],
  [
    'settings: privasys launcher and storage page',
    // Anchored after GeneralSection, not on the function's closing brace:
    // 0.2.1-alpha.4 appends its Host release prompt after it.
    `  }, GeneralSection))\n`,
    `  }, GeneralSection))\n` +
      `  ctx.slots.inject('settings.launcher', () =>\n` +
      `    // dsh 0.2.1-rc.3 registers its own account launcher here on the web too\n` +
      `    // (ui-settings-account); a lower priority shadows it (lowest renders).\n` +
      `    ctx.slots.register({ name: 'settings.launcher', priority: -1 }, PrivasysLauncher))\n` +
      `  ctx.slots.inject('settings.section', () => ctx.slots.register({\n` +
      `    name: 'settings.section',\n` +
      `    id: 'storage',\n` +
      `    order: 5,\n` +
      `    label: () => 'Storage',\n` +
      `  }, PrivasysStorageSection))\n`,
  ],
])
edit('packages/client/ui-settings-general/src/client/SettingsRoot.tsx', [
  [
    'settings: storage nav icon import',
    // 0.2.3-alpha.1 imports a remote-connection icon between these two lines.
    `IconSettingsOutlineMedium, IconUserOutlineMedium,\n`,
    `IconSettingsOutlineMedium, IconUserOutlineMedium, IconFolderOpenOutlineMedium,\n`,
  ],
  [
    'settings: storage nav icon',
    `  if (id === 'archived-sessions') return <IconArchiveOutlineMedium size={16} />\n`,
    `  if (id === 'archived-sessions') return <IconArchiveOutlineMedium size={16} />\n` +
      `  if (id === 'storage') return <IconFolderOpenOutlineMedium size={16} />\n`,
  ],
])
for (const file of [
  'privasys-storage.ts', 'privasys-settings-shell.ts', 'privasys-profile.ts', 'PrivasysStorageSection.tsx',
  'PrivasysLauncher.tsx', 'PrivasysUserPanel.tsx', 'PrivasysSettings.module.css',
]) put(`packages/client/ui-settings-general/src/client/${file}`, `overlay/settings/${file}`)
// The foot row control and its CSS, shared with the Attestation row above.
put('packages/client/ui-settings-general/src/client/PrivasysFootRow.tsx', 'overlay/brand/PrivasysFootRow.tsx')
put('packages/client/ui-settings-general/src/client/PrivasysFoot.module.css', 'overlay/brand/PrivasysFoot.module.css')

// The /connectors command is the deployment's (app/privasys-connectors.mjs,
// definitionId "privasys-connectors"); dsh gives a menu row its title, icon
// and description only for commands it knows, so it learns this one here.
edit('packages/interaction/commands/src/builtin.ts', [
  [
    'commands: connectors identity',
    `  export: '@deepseek-ai/dsh-session-log-export',\n`,
    `  export: '@deepseek-ai/dsh-session-log-export',\n` +
      `  connectors: 'privasys-connectors',\n`,
  ],
  [
    'commands: connectors en spelling',
    `permission: 'permission', export: 'export' },`,
    `permission: 'permission', export: 'export', connectors: 'connectors' },`,
  ],
  [
    'commands: connectors zh spelling',
    `export: '导出' },`,
    `export: '导出', connectors: 'connectors' },`,
  ],
])
edit('packages/client/ui-commands/src/client/presentation.ts', [
  [
    'commands: connectors icon import',
    `  PermissionIconFullAccessRegular,\n} from '@deepseek-ai/dsh-client-ui-primitives/client'\n`,
    `  PermissionIconFullAccessRegular, IconLinkOutlineRegular,\n} from '@deepseek-ai/dsh-client-ui-primitives/client'\n`,
  ],
  [
    'commands: connectors row order',
    `  commands: ['compact', 'permission', 'model', 'export'],\n`,
    `  commands: ['compact', 'permission', 'connectors', 'model', 'export'],\n`,
  ],
  [
    'commands: connectors face',
    `  hostFace('export', IconDownloadOutlineRegular),\n`,
    `  hostFace('export', IconDownloadOutlineRegular),\n` +
      `  hostFace('connectors', IconLinkOutlineRegular),\n`,
  ],
])
edit('packages/client/ui-commands/src/client/locales.ts', [
  [
    'commands: connectors zh label',
    `  'label.export': '下载日志',\n`,
    `  'label.export': '下载日志',\n  'label.connectors': '连接器',\n`,
  ],
  [
    'commands: connectors zh description',
    `  'description.export': '将当前会话内容导出为 ZIP',\n`,
    `  'description.export': '将当前会话内容导出为 ZIP',\n  'description.connectors': '选择本次对话可以使用的连接器',\n`,
  ],
  [
    'commands: connectors zh token',
    `  'token.export': builtinCommandTokens.zh.export,\n`,
    `  'token.export': builtinCommandTokens.zh.export,\n  'token.connectors': builtinCommandTokens.zh.connectors,\n`,
  ],
  [
    'commands: connectors en label',
    `  'label.export': 'Export',\n`,
    `  'label.export': 'Export',\n  'label.connectors': 'Connectors',\n`,
  ],
  [
    'commands: connectors en description',
    `  'description.export': 'Download this Session log as a ZIP archive',\n`,
    `  'description.export': 'Download this Session log as a ZIP archive',\n  'description.connectors': 'Choose which connectors this conversation may use',\n`,
  ],
  [
    'commands: connectors en token',
    `  'token.export': builtinCommandTokens.en.export,\n`,
    `  'token.export': builtinCommandTokens.en.export,\n  'token.connectors': builtinCommandTokens.en.connectors,\n`,
  ],
])

// --- 2m. A file upload stores under a holder folder ---------------------------
// Before dsh reports a stored attachment it fsyncs every directory from the
// file up to `/`. A holder's home is /data/holders/<key>/..., and the runtime
// lays /data/holders out execute-only, so a worker can pass through it to its
// own folder but cannot list the others: opening it for the fsync is refused
// (EACCES), and every dropped file failed with "failed to store file upload:
// EACCES ... open '/data/holders'". A directory this worker may not open is
// not its own; its entries are its owner's to make durable (the runtime's
// here), so the walk skips it rather than failing the upload.
edit('packages/attachment/attachment-local/src/store.ts', [
  [
    'attachments: skip a directory this process may not open',
    `  const handle = await open(path, constants.O_RDONLY)\n  try {\n    await handle.sync()\n`,
    `  let handle: Awaited<ReturnType<typeof open>>\n` +
      `  try {\n` +
      `    handle = await open(path, constants.O_RDONLY)\n` +
      `  } catch (error) {\n` +
      `    // Privasys: a directory this process may not open is not its own\n` +
      `    // (a holder folder's execute-only parent): its owner makes it durable.\n` +
      `    if ((error as { code?: unknown }).code === 'EACCES') return\n` +
      `    throw error\n` +
      `  }\n` +
      `  try {\n    await handle.sync()\n`,
  ],
])

// --- 2n. Agents, and "New agent…" -------------------------------------------
// The sidebar's section is "Agents": a workspace without a trigger is an
// agent the holder talks to, one with a trigger also runs by itself, and the
// word "workspace" names nothing a holder chooses. The header's ＋ keeps
// dsh's add menu and gains "New agent…" as its first entry: it starts a
// session whose draft invokes the agent-builder skill (`/agent-builder `,
// dsh's own user-invocation gesture), so building an agent is a conversation
// and needs no screen of its own. With two entries the menu shows (dsh skips
// a one-entry menu and opens the folder flow straight away), and "Add
// folder…" stays below it for a plain folder.
put('packages/client/ui-workspace/src/client/PrivasysNewAgent.ts', 'overlay/workspace/PrivasysNewAgent.ts')
edit('packages/client/ui-workspace/src/client/WorkspacePicker.tsx', [
  [
    'picker: new agent imports',
    `const ADD_WORKSPACE = '::add-workspace'`,
    `import { IconAgentPresetOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'\n` +
      `import { requestNewAgent } from './PrivasysNewAgent.ts'\n` +
      `\n` +
      `const ADD_WORKSPACE = '::add-workspace'\n` +
      `const NEW_AGENT = '::new-agent'`,
  ],
  [
    'picker: new agent entry',
    `  const addEntries: MenuEntry[] = flowAvailable\n` +
      `    ? [{ id: ADD_WORKSPACE, label: t('menu.addWorkspace'), icon: <IconPlusOutlineRegular size={16} />, disabled: flowBusy }]\n` +
      `    : []`,
    `  const addEntries: MenuEntry[] = [\n` +
      `    // Privasys: building an agent is a conversation; the entry starts it.\n` +
      `    { id: NEW_AGENT, label: t('menu.newAgent'), icon: <IconAgentPresetOutlineRegular size={16} />, disabled: flowBusy },\n` +
      `    ...flowAvailable\n` +
      `      ? [{ id: ADD_WORKSPACE, label: t('menu.addWorkspace'), icon: <IconPlusOutlineRegular size={16} />, disabled: flowBusy }]\n` +
      `      : [],\n` +
      `  ]`,
  ],
  [
    'picker: new agent selection',
    `  const handleSelect = useCallback((id: string): void => {\n` +
      `    if (id === ADD_WORKSPACE) {`,
    `  const handleSelect = useCallback((id: string): void => {\n` +
      `    if (id === NEW_AGENT) {\n` +
      `      // The browser owns navigation: it closes this menu and starts the session.\n` +
      `      requestNewAgent()\n` +
      `      return\n` +
      `    }\n` +
      `    if (id === ADD_WORKSPACE) {`,
  ],
])
edit('packages/client/ui-workspace/src/client/rows/WorkspaceBrowser.tsx', [
  [
    'browser: new agent import',
    `import { PrivasysDriveKnowledgeDialog } from './PrivasysDriveKnowledge.tsx'`,
    `import { PrivasysDriveKnowledgeDialog } from './PrivasysDriveKnowledge.tsx'\n` +
      `import { NEW_AGENT_DRAFT, onNewAgentRequest } from '../PrivasysNewAgent.ts'`,
  ],
  [
    'browser: new agent session',
    `  useEffect(() => {\n` +
      `    if (shortcutState.searchRequest === 0) return\n`,
    `  // Privasys: "New agent…" starts a session in the current (else most\n` +
      `  // recent) workspace with the agent-builder draft; the holder completes\n` +
      `  // the line with what the agent should do, and sends.\n` +
      `  useEffect(() => onNewAgentRequest(() => {\n` +
      `    closeAddWorkspace()\n` +
      `    startSession(undefined, { prompt: NEW_AGENT_DRAFT, whenDraftExists: 'replace' })\n` +
      `  }), [closeAddWorkspace, startSession])\n` +
      `  useEffect(() => {\n` +
      `    if (shortcutState.searchRequest === 0) return\n`,
  ],
])
edit('packages/client/ui-workspace/src/client/locales.ts', [
  ['locale: agents section (zh)', `  'section.workspaces': '工作区',`, `  'section.workspaces': '智能体',`],
  ['locale: agents section (en)', `  'section.workspaces': 'Workspaces',`, `  'section.workspaces': 'Agents',`],
  ['locale: add tooltip (zh)', `  'workspace.add': '添加工作区',`, `  'workspace.add': '新建智能体',`],
  ['locale: add tooltip (en)', `  'workspace.add': 'Add workspace',`, `  'workspace.add': 'New agent',`],
  [
    'locale: new agent entry (zh)',
    `  'menu.addWorkspace': '添加工作区…',`,
    `  'menu.addWorkspace': '添加文件夹…',\n  'menu.newAgent': '新建智能体…',`,
  ],
  [
    'locale: new agent entry (en)',
    `  'menu.addWorkspace': 'Add workspace…',`,
    `  'menu.addWorkspace': 'Add folder…',\n  'menu.newAgent': 'New agent…',`,
  ],
])

// --- 2o. The agent page, a right-sidebar tab -----------------------------------
// The agent the current session belongs to, as the chat built it: its
// instructions, what starts it, the pause switch. A tab TYPE registered the
// way dsh's files tab is (definition, body, title), from ui-sidebar-files's
// plugin body, which already has the registry, the seats and the session
// scope: one line in its index.ts, no dsh view edited. The guide page offers
// it as an entry box beside Files.
for (const file of [
  'privasys-agents.ts', 'PrivasysAgentTab.tsx', 'PrivasysAgent.module.css', 'privasys-agent-register.ts',
]) put(`packages/client/ui-sidebar-files/src/client/${file}`, `overlay/agents/${file}`)
edit('packages/client/ui-sidebar-files/src/client/index.ts', [
  [
    'sidebar-files: agent page import',
    `import { FilesTitle } from './FilesTitle.tsx'`,
    `import { FilesTitle } from './FilesTitle.tsx'\n` +
      `import { applyPrivasysAgent } from './privasys-agent-register.ts'`,
  ],
  [
    'sidebar-files: agent page registration',
    `  )), 'ui-sidebar-files: files tab title')\n}`,
    `  )), 'ui-sidebar-files: files tab title')\n` +
      `  // Privasys: the agent page, beside the files tab.\n` +
      `  applyPrivasysAgent(ctx)\n` +
      `}`,
  ],
])

// dsh 0.2.2 types its six added languages to hold every key, in the files where
// this overlay adds keys to English and Chinese. Those languages are held back
// (see the locale edit above), so each simply starts from English: whatever this
// overlay adds is there, and a language that returns falls back as it would at
// runtime.
for (const rel of [
  'packages/client/ui-chat/src/client/locale.ts',
  'packages/client/ui-commands/src/client/locales.ts',
  'packages/client/ui-trajectory/src/client/locales.ts',
  'packages/client/ui-workspace/src/client/locales.ts',
]) {
  edit(rel, ['ja', 'es', 'fr', 'de', 'ru', 'pt'].map(id => [
    `added language starts from English: ${id}`,
    `export const ${id} = {\n`,
    `export const ${id} = {\n  ...en,\n`,
  ]))
}

// A new Remote endpoint needs a viewer class even in a package this build never
// mounts, since the client compile proves the table complete. Deleting a Session
// is its owner's act alone.
edit('packages/experimental/liveshare/src/endpoint-classification.ts', [
  [
    'liveshare: session/delete is owner-only',
    `  'session/rename': 'reader-child-rename',`,
    `  'session/delete': 'owner-only',\n  'session/rename': 'reader-child-rename',`,
  ],
])

console.log('[overlay] done')
