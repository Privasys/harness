// Fail the build if any way to run or write outside the sandbox has come back
// (web/apply-overlay.mjs 2e4). Run on the PATCHED dsh tree in the image build,
// and on the bundle alone in CI before the build:
//
//   node web/assert-no-full-access.mjs <dsh-root|-> <bundle cordis.patch.yml>
//
// The overlay's anchored edits already fail when upstream moves a line; this
// checks the result, so a new upstream path (a second escalation table, a
// re-added preset) is caught too.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const [dsh, bundle] = process.argv.slice(2)
if (!dsh || !bundle) {
  console.error('usage: node assert-no-full-access.mjs <dsh-root|-> <bundle cordis.patch.yml>')
  process.exit(2)
}
const problems = []

// The bundle's preset table: no full-access preset, by key or by sandbox.
const presets = readFileSync(bundle, 'utf8').split('\n')
presets.forEach((line, i) => {
  if (/^\s+danger-full-access:\s*$/.test(line) || /^\s+sandbox:\s*['"]?danger-full-access/.test(line)) {
    problems.push(`${bundle}:${i + 1}: a danger-full-access preset is back in the bundle`)
  }
})

if (dsh !== '-') {
  const read = rel => readFileSync(join(dsh, rel), 'utf8')
  // The escalation ladder and the targets the tools advertise.
  const esc = read('packages/sandbox/sandbox/src/escalation.ts')
  const targets = /export const ESCALATION_TARGETS[^\n]*/.exec(esc)?.[0] ?? ''
  if (targets === '' || targets.includes('danger-full-access')) problems.push('escalation.ts: ESCALATION_TARGETS offers danger-full-access (or moved)')
  const wider = /export const WIDER_MODES[\s\S]*?\n\}/.exec(esc)?.[0] ?? ''
  if (wider === '' || wider.includes("'danger-full-access'")) problems.push('escalation.ts: WIDER_MODES reaches danger-full-access (or moved)')
  // The resolver clamps; the session switch refuses.
  const policy = read('packages/sandbox/sandbox-policy/src/index.ts')
  if ((policy.match(/privasysConfined\(/g) ?? []).length < 3) problems.push('sandbox-policy: the resolver clamp is missing')
  if (!read('packages/sandbox/sandbox-policy/src/session-mode.ts').includes("if (mode === 'danger-full-access') throw")) problems.push('session-mode.ts: setSandboxMode accepts danger-full-access')
  // No executor runs unconfined in that mode.
  const executors = [
    'packages/shell/bash-sandbox/src/index.ts',
    'packages/terminal/terminal-bash/src/index.ts',
    'packages/api/terminal-controller/src/index.ts',
    'packages/fs/fs-sandbox/src/index.ts',
    'packages/ptc-runtime/ptc-runtime-node/src/worker.ts',
  ]
  for (const rel of executors) {
    const src = read(rel)
    if (/=== 'danger-full-access'\)\s*(\{\s*)?return\b/.test(src) || /'danger-full-access' \? undefined/.test(src)) {
      problems.push(`${rel}: runs unconfined under danger-full-access`)
    }
    if (!src.includes('Full access is not available in this deployment')) problems.push(`${rel}: the refusal is missing`)
  }
  // The child environment drops the worker's bearer.
  if (!/SENSITIVE_ENV_PATTERN = \/[^/]*BEARER/.test(read('packages/subprocess/subprocess/src/index.ts'))) problems.push('subprocess: BEARER names reach child processes')
  // git from dsh's own process cannot be made to run a command.
  const git = read('packages/deliverables/workspace-changes/src/git.ts')
  for (const k of ["GIT_CONFIG_GLOBAL: '/dev/null'", "GIT_CONFIG_NOSYSTEM: '1'", "GIT_CONFIG_KEY_0: 'core.fsmonitor'", "GIT_CONFIG_KEY_1: 'core.hooksPath'"]) {
    if (!git.includes(k)) problems.push(`workspace-changes git.ts: ${k} is missing`)
  }
  // ...and it runs confined: every spawn takes the sandbox-wrapped argv, and
  // the runner is built with the sandbox step.
  if (!git.includes('argv: privasysArgv,') || git.includes('argv: [this.executable, ...args]')) problems.push('workspace-changes git.ts: git is spawned unconfined')
  if ((git.match(/this\.subprocess\.spawn\(/g) ?? []).length !== 1) problems.push('workspace-changes git.ts: a second spawn site appeared; confine it too')
  const changes = read('packages/deliverables/workspace-changes/src/index.ts')
  if (!changes.includes("get('sandbox')") || !changes.includes('sandbox.confine(argv, policy, signal)')) problems.push('workspace-changes index.ts: the git runner is built without the sandbox')
}

if (problems.length > 0) {
  for (const p of problems) console.error(`[no-full-access] FAIL ${p}`)
  process.exit(1)
}
console.log(`[no-full-access] OK: no full-access path${dsh === '-' ? ' in the bundle' : ' in the bundle or the patched tree'}`)
