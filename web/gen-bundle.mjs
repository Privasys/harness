// Generate @privasys/harness-bundle's cordis.patch.yml from dsh-base's,
// dropping the rows the Privasys deployment does not admit. One-shot tool:
// the OUTPUT is the reviewed artifact committed to the harness repo.
import { readFileSync, writeFileSync } from 'node:fs'

const [src, dst] = process.argv.slice(2)
const DROP = new Set([
  // Built-in public web surface: the agent's only egress is the attested fleet.
  'web', 'web-search-deepseek', 'web-fetch-http', 'tool-web',
  // Generic external-provider adapter: the attested deployment serves exactly
  // one provider (Confidential AI); external models are a future enterprise
  // composition decision, not a default.
  'llm-pi-ai',
  // The DeepSeek-cloud ACCOUNT route (dsh 0.1.7-rc.2 split the adapter into an
  // api-key face and an account face). It bills a DeepSeek account and sends
  // the prompt to DeepSeek's servers, which is exactly the egress this
  // deployment does not have.
  'llm-deepseek-account',
  // DeepSeek-cloud reporting surfaces: session-log upload, plugin-inventory
  // metadata in requests, OTEL telemetry.
  'session-log-deepseek', 'plugin-package-inventory-deepseek', 'session-telemetry-otel',
  // The shared OTel transport (dsh 0.2.0 split it out of session telemetry).
  // Inert on its own; its only consumers are the telemetry plugins.
  'otel',
  // Mid-transcript in-place tool-result rewriting: a prefix-cache killer for
  // the confidential inference backend.
  'tool-result-pruner',
  // DeepSeek's Search and Fetch API providers (dsh 0.2.1-rc.2), configured
  // with DEEPSEEK_API_KEY, which here holds the worker's own token.
  'web-deepseek-api',
  // Live reload of the profile patch files (and module roots): any write to
  // them would recompose a running dsh, new rows and !!js included. Settings
  // apply their own writes without it; nothing else here needs it.
  'hmr',
  // Runtime plugin installation (dsh 0.1.6-alpha.2): the composition IS the
  // measured identity, so nothing may add a plugin to it after the build, by
  // a person or by the model's tool.
  'plugin-manager', 'tool-plugin-manager',
  // Windows-only shell surface: dead weight in a Linux enclave.
  'tool-pwsh', 'pwsh-sandbox',
  // Vendor CLI accounts and the upstream skill downloader (dsh 0.2.3-alpha.1):
  // only DeepSeek's optional connector plugins register with them, none is
  // composed here, and a connector's credential belongs in the wallet.
  'cli-account', 'upstream-skills',
])

const lines = readFileSync(src, 'utf8').split('\n')
const insertAt = lines.findIndex(l => l === '- insert:')
if (insertAt < 0) throw new Error('no insert block')

// Split rows: a block = optional comment/blank run + "    - id: X" + body.
const blocks = []
let pending = [] // comments/blanks awaiting their row
let current = null
for (const line of lines.slice(insertAt + 1)) {
  const m = /^    - id: (\S+)/.exec(line)
  if (m) {
    if (current) blocks.push(current)
    current = { id: m[1], lines: [...pending, line] }
    pending = []
  } else if (current && (/^\s*$/.test(line) || /^    #/.test(line))) {
    // could belong to the NEXT row — buffer, attach on decision
    pending.push(line)
  } else if (current) {
    current.lines.push(...pending, line)
    pending = []
  } else {
    pending.push(line)
  }
}
if (current) blocks.push(current)

const seen = blocks.map(b => b.id)
const missing = [...DROP].filter(id => !seen.includes(id))
if (missing.length) throw new Error(`DROP ids not found in base: ${missing.join(', ')} — rebase the list.`)

const kept = blocks.filter(b => !DROP.has(b.id))

// Privasys defaults, pinned at the bundle level so no profile composed over
// it can start on DeepSeek's cloud model or public endpoint. The same values
// are restated in app/profile.cordis.yml (a patch replaces a row's whole
// config); keep the two in step.
const MODEL_ROW = [
  '      config:',
  '        baseURL: http://127.0.0.1:9411/model/v1',
  '        thinking: enabled',
  '        reasoningEffort: low',
  '        models:',
  '          - id: qwen4-35b-a3b-fp8',
  '            name: Qwen4 35B (Privasys attested)',
  '            contextWindow: 131072',
  '            maxTokens: 8192',
]
for (const b of kept) {
  if (b.id === 'agent-default-model') {
    const i = b.lines.findIndex(l => /^\s+model: /.test(l))
    if (i < 0) throw new Error('agent-default-model row has no model line')
    b.lines[i] = b.lines[i].replace(/model: .*/, 'model: qwen4-35b-a3b-fp8')
    const row = b.lines.findIndex(l => /^    - id: /.test(l))
    b.lines.splice(row, 0,
      '    # Privasys: the default is OUR attested model, not DeepSeek\x27s cloud one, so',
      '    # every profile composed over this bundle (deployment, smoke, headless)',
      '    # starts on it even before app/profile.cordis.yml restates it.')
  }
  if (b.id === 'permission') {
    // Privasys: the preset an unattended run is dispatched under (proxy
    // routines.go, app/privasys-routines.mjs). Writes stay inside the run's
    // workspace, the agent's own folder; nobody is there to answer an
    // approval, so every escalation is refused rather than left hanging.
    // Which tools the run has is the `routine` AGENT preset's business
    // (web/apply-overlay.mjs); this row only sets the two knobs a
    // permission preset carries.
    //
    // Privasys: and the upstream full-access preset is REPLACED, not kept:
    // nothing in this deployment runs or writes outside the sandbox
    // (web/apply-overlay.mjs 2e4). Its key line and every deeper-indented
    // line after it go.
    const anchor = b.lines.findIndex(l => /^\s+danger-full-access:$/.test(l))
    if (anchor < 0) throw new Error('permission row has no danger-full-access preset; merge the routine preset by hand')
    const depth = /^(\s*)/.exec(b.lines[anchor])[1].length
    let end = anchor + 1
    while (end < b.lines.length && /^(\s*)\S/.test(b.lines[end]) && /^(\s*)/.exec(b.lines[end])[1].length > depth) end++
    b.lines.splice(anchor, end - anchor,
      '          # Privasys: no full-access preset. Nothing in this deployment runs',
      '          # or writes outside the sandbox (web/apply-overlay.mjs 2e4).')
    b.lines.splice(anchor, 0,
      '          # Privasys: an unattended run of one of the holder\x27s agents. It',
      '          # writes only inside its workspace and nobody answers an approval,',
      '          # so every escalation is refused at once instead of waiting.',
      '          routine:',
      '            sandbox: workspace-write',
      '            approval: never',
      '            name: Unattended run',
      '            description: For an agent\x27s unattended runs. Writes stay inside the workspace and no approval is ever asked, so a wider retry is refused at once.')
  }
  if (b.id === 'llm-deepseek') {
    if (b.lines.some(l => /^\s+config:/.test(l))) throw new Error('llm-deepseek row now carries config upstream; merge by hand')
    const name = b.lines.findIndex(l => /^      name: /.test(l))
    b.lines.splice(name + 1, 0,
      '      # Privasys: the route is pinned to the attested egress proxy and the',
      '      # catalogue is our model alone, at the bundle level too, so no profile',
      '      # can fall back to the adapter\x27s DeepSeek catalogue or public endpoint.',
      '      # app/profile.cordis.yml restates the same values (a patch replaces the',
      '      # whole config); keep the two in step.',
      ...MODEL_ROW)
  }
}
const header = `# @privasys/harness-bundle — the Privasys Privasys Harness core composition.
#
# ALLOW-LIST fork of @deepseek-ai/dsh-base (generated from the pinned dsh tree,
# then reviewed + committed — regenerate with web/gen-bundle.mjs on a re-pin
# and REVIEW THE DIFF). Every row here is explicitly admitted; a new upstream
# default plugin does NOT flow into this deployment until it is added here.
#
# Rows deliberately absent (vs dsh-base):
#   web, web-search-deepseek, web-fetch-http, tool-web  — the agent's only
#     egress is the attested tool fleet via the egress proxy (fail closed)
#   llm-pi-ai                — no external model providers by default
#   web-deepseek-api         — DeepSeek Search/Fetch API, would present the
#     worker's token to DeepSeek
#   hmr                      — no live recompose from the profile patch files
#   llm-deepseek-account     — the DeepSeek-cloud account route; this
#     deployment's only model leg is the attested one
#   session-log-deepseek     — no session-log upload to DeepSeek
#   plugin-package-inventory-deepseek — no plugin metadata in model requests
#   session-telemetry-otel, otel — no telemetry, and not its transport
#   tool-result-pruner       — mid-transcript in-place rewrites bust the
#     confidential backend's prefix cache
#   tool-pwsh, pwsh-sandbox  — Windows-only, dead weight in a Linux enclave
#
# Deployment config (persona, time-context, model route, attested MCP tools)
# stays in app/profile.cordis.yml — the launcher --patch layer over this.

- insert:
`
writeFileSync(dst, header + kept.map(b => b.lines.join('\n').replace(/\s+$/,'')).join('\n\n') + '\n')
console.log(`kept ${kept.length}/${blocks.length} rows; dropped: ${blocks.filter(b=>DROP.has(b.id)).map(b=>b.id).join(', ')}`)
