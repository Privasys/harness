# Privasys Harness — measured app image (WS3).
#
# Three stages: the egress proxy on upstream Go (RA-TLS v2 needs no patched
# TLS stack), the vendored dsh tree at the pin, and a
# node runtime that runs both under one entrypoint. The dsh source is
# vendored AT IMAGE BUILD from the public repo at the pinned commit — the
# composition (app/profile.cordis.yml) plus this file IS the measured
# identity of the harness (D-decisions: extend, don't fork).

# ---- egress proxy (attestation authority; never Node) ---------------------
FROM golang:1.26-bookworm AS proxy-builder
ARG RA_TLS_CLIENTS_REF=e8d5041fa00d5aed5de5b535fdd73190c66a56ba
RUN git clone https://github.com/Privasys/ra-tls-clients /build/attested-harness/ra-tls-clients \
 && git -C /build/attested-harness/ra-tls-clients checkout "${RA_TLS_CLIENTS_REF}"
COPY proxy /build/attested-harness/proxy
WORKDIR /build/attested-harness/proxy
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" \
      -o /egress-proxy ./cmd/egress-proxy \
 && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" \
      -o /worker-launcher ./cmd/worker-launcher
# The proxy's tests, and the worker launcher's integration test as root (a
# real launcher, a client as uid 9400, a worker that detaches a setsid'd
# grandchild, which the stop must leave no trace of). Required to PASS.
RUN bash -euo pipefail -c '\
    go test -count=1 ./... ; \
    IT_LAUNCHER=/worker-launcher go test -count=1 -tags launcherintegration -run Integration -v \
      ./cmd/worker-launcher ./cmd/egress-proxy 2>&1 | tee /tmp/launcher-it.log ; \
    grep -q "^--- PASS: TestIntegrationSetsidGrandchild" /tmp/launcher-it.log ; \
    grep -q "^--- PASS: TestIntegrationProxyClient" /tmp/launcher-it.log'

# ---- dsh at the pin -------------------------------------------------------
FROM node:24-bookworm AS dsh-builder
# dsh-v0.1.7-alpha.1 (2026-09-22). Release audit: 1299 commits past
# 0.1.6-alpha.2, and two restructures under the overlay. (1) The agent
# presets left the preset package for the web-app bundle, where each is one
# 'dsh-agent-preset' declaration whose rows nest under config.plugins and
# which that bundle's package.json must list — the routine preset is written
# and listed there now. (2) The model plugin un-split (protocols/ gone) and
# speaks ONLY the Anthropic Messages wire: 'protocol' is no longer
# configurable, so profile.cordis.yml points at the proxy's /model/v1 and
# Confidential AI serves /v1/messages beside chat completions (CAI v0.8.7,
# handler messages.go). The reproducibility trailer moved with it, and the
# row menu became a slot, so Delete session is a registered entry.
#
# dsh-v0.1.7-alpha.2 (2026-09-23) is a point release on the same minor: no
# restructure, and of our ~75 overlay anchors it touches one file in a region
# we do not anchor on. Its one config rename does reach us: spill-policy's
# budget became 'maxInlineTokens' (bundle/harness-bundle/cordis.patch.yml).
# The plugin declares the budget optional and installs no listeners without
# one, so the old key would have disabled tool-result spill in silence rather
# than failing this build; assert-composition.sh now checks for the budget.
#
# dsh-v0.1.7-rc.2 (2026-09-24), 502 commits on. Three things reach us.
# (1) The model adapter SPLIT: '@deepseek-ai/dsh-llm-deepseek' is now a
# library with no plugin entry, and the mountable faces are an api-key one
# (what we use, same shared config fields, apiKeyEnv defaulting to the
# DEEPSEEK_API_KEY entrypoint.sh already exports) and an account one that
# bills a DeepSeek account, dropped in web/gen-bundle.mjs. Provider naming
# moved with it to a real 'providerName' option, so the overlay sets it
# instead of rewriting the library's hardcoded fallback. (2) A time-context
# row arrived in the WEB-APP bundle, disabled, colliding with the id this
# deployment inserts its own clock under, in one face but not the other;
# ours is 'privasys-time-context' now and the build counts enabled clocks.
# (3) Scheduled tasks are new and ship disabled; the excluded-row check
# keeps them that way, since a timer that wakes the agent is an unattended
# run and those go through the proxy's routines, not a plugin.
#
# dsh-v0.2.0-rc.1 (2026-09-28), 261 commits on. Three overlay anchors moved,
# and one of them is gone for good: upstream now checks intrinsic prototypes
# against the engine's own native text, so our Firefox patch is dropped. The
# session-delete additions are anchored on neighbouring members now instead
# of on fork()'s parameter list, which moved again. Automation left the
# web-app bundle (time-context, schedule), so the rc.2 clock collision is gone.
# New: product analytics in the web-app bundle, exporting to DeepSeek and off
# for a web profile only through an expression; the deployment switches it
# off literally, the allow-list drops the shared otel transport, and the
# build asserts no telemetry row is enabled in the composition that boots.
#
# dsh-v0.2.0-rc.2 (2026-09-29): no bundle composes differently (base, web-app
# and headless roll the same rows). One anchor moved: the question composer's
# block field, whose autoFocus line upstream rewrote for an opt-in
# asynchronous question mode; the secret edit now anchors on variant/value.
#
# dsh-v0.2.1-alpha.1 (2026-10-05). Reminders became part of Web: the host
# Schedule service and its panel, and four reminder tools in every shipped
# preset. Adopted rather than kept off (built-in beats ours to maintain),
# with one gate: creating or changing a reminder asks the holder, because a
# due reminder reaches the model as "a scheduled message from the user".
# Tasks live in the worker's dsh home, the holder's folder. Each preset also
# mounts its own clock now; those are switched off so the deployment's clock
# stays the only one. One overlay anchor moved: StatsPills split into Activity
# and Usage, so the chat imports anchor on ApprovalCommand instead.
#
# dsh-v0.2.1-alpha.2 (2026-10-09). Upstream reworked the web server for native
# HTTPS and IPv6, which moved the two security edits: the ingress-token gate now
# sits on the one listener shared by HTTP and HTTPS, and the launch-token
# deferral replaces only the browser-auth step, keeping upstream's Host/Origin
# fence (it now takes the carrier's host and protocol). Session delete anchors
# on fork()'s doc comment (fork gained allowMigration). New base rows: a
# working-directory tool, confined by the sandboxed fs it stats through. The
# reasoning-translation plugin (Bing/Google/DeepSeek) is an optional
# experimental bundle, not composed here, and the plugin manager stays dropped.
#
# dsh-v0.2.1-alpha.3 (2026-10-14). Trust moved into connection admit(): only
# its final 401 is deferred now, after upstream's fence and both auth paths.
# The stream server's binary-frame edit replaces only the rejection, keeping
# the liveness heartbeat upstream added to the same handler. Session delete's
# handle tracking wraps create/resume by opening and shared closing, with
# counts. A saved key now outranks the environment in web, so the model leg
# keeps the worker's launch-environment token first: it is how the proxy
# attributes the call. New rows: remote-access (peer access control the
# gateway needs) admitted; harness-dev-context switched off.
#
# dsh-v0.2.1-alpha.5 (2026-10-16), through alpha.4. One anchor moved: the
# settings registrations hang after GeneralSection, since upstream now appends
# a Host release prompt (offered on reconnecting to another release, kept).
# alpha.4 added plugin installs from custom index sources: the market service
# needs the plugin manager this allow-list drops, and its model-facing
# tool-plugin-market ships disabled in every preset; the build holds it off.
#
# dsh-v0.2.1-rc.3 (2026-10-23). One anchor moved (providerName on its own
# line). rc.2 added DeepSeek Search/Fetch to the base bundle with
# DEEPSEEK_API_KEY, which here is the worker's token: dropped. The profile
# patch files in a worker's dsh home can recompose dsh (new rows, !!js) and
# outlive a restart, so hmr is dropped, the proxy keeps only config entries
# of the user layer at start, and a session cannot open outside its
# workspace. Creator mode and the Cordis runners are off. The profile
# manifests lose patchReload, which no dsh code reads.
#
# dsh-v0.2.2-rc.1 (2026-11-04), through rc.4 and rc.5. Needs Node 24.9, hence
# node:24. Fifteen anchors moved. The Session and workspace menus became
# context-menu contributions, so Delete and Drive knowledge register there and
# the patches into Rows and the browser's dialogs are gone; command identities
# moved to dsh-commands. New rows admitted after review: ui-context-menu,
# ui-file-actions, ui-file-drag, message-quotes, deliverable-file-references
# (no egress of their own) and tool-executor-native; tool-executor-ptc and
# fs-observation-policy ship disabled. The standard preset now enables
# tool-plugin-manager under a profile context, as Cordis did: off. Six interface
# languages arrive with DeepSeek's wording and no Privasys text: held back until
# reviewed. WebSocket compression, on by default, is off in the deployment
# patch. Schedule storage is v2 and reads v1; the reminder wake reads the same
# fields.
#
# dsh-v0.2.2-rc.2 (2026-11-11), 1568 commits on. Nine anchors moved: the
# model key resolution became a shared resolveDeepSeekApiKey (the worker
# token still wins), the MCP connection supervisor was rewritten (the
# elicitation capability and handler follow the new Client construction),
# the tool call gained error redaction (_meta rides the same call), the
# conversation binding publishes through publishing(), the registry gained a
# pin set (a deleted session leaves it too), and the standard preset now
# ships the agent preset's dsh-doc skills (replaced like every other root).
# Web search now defaults to DeepSeek's Search API: those rows stay out of the
# bundle, so search is the attested connector's alone. Admitted after review:
# agent-team and its tool and panel (no egress), the Office tools (render,
# convert, recalculate through the WASM LibreOffice kit installed at build;
# Python authoring falls back to the user's environment). Off in the
# deployment patch: mcp-manager, a browser-configurable MCP fleet with stdio
# servers, and ui-account-notifications. deepseek-account-platform is now
# deepseek-account, same service and still without egress here.
#
# dsh-v0.2.3-alpha.2 (2026-11-22), 2367 commits on, through rc.3 to rc.5 and
# alpha.1. Needs Node ^24.22.3, which node:24 resolves to. Cordis Core moved
# to 4.0.0-rc.12 and credentials became plugins: browser sign-in is a provider
# in a registry (connection.authentication), so the attested-ingress rule moves
# to the two fenced places that consult it, and every DeepSeek consumer reads
# its key through deepseekAuth, where the worker token keeps winning. Twelve
# anchors moved; the Plugins inventory patch is gone with the page. Off in the
# deployment patch and asserted: connector accounts (OAuth tokens kept in the
# worker's home), remote sign-in, personalised recommendations (six rows) and
# the session messaging tool; cordis_inspect and the ptc preset's plugin
# installer are off in their presets. Left out of the bundle: cli-account and
# upstream-skills, which only DeepSeek's optional vendor connectors use. The
# working_directory tool is gone upstream; sessions move only through the Host.
#
# dsh-v0.3.0-alpha.1 (2026-12-11), 2631 commits on, through alpha.3 and
# alpha.4. Same Node and pnpm. Client packages export their browser half from
# a /client subpath and the bare package root is now an empty Host stub, so
# every overlay import moves to /client. Tools are composed by registries
# (tool-registry-native/-ptc) instead of executors, the agent loop takes no
# declarative `agents` config, and the bwrap profile moved to
# @deepseek-ai/dsh-util-bwrap. Seven anchors moved. Off in the deployment
# patch and asserted: the browser device directory (device-hub,
# ui-device-info) and the DeepSeek chat import. Reviewed and left as they
# are: the experimental SSH execution environment, messaging bots, read-aloud
# and voice plugins (in no bundle composed here), session-log uploads and
# their new request headers (the uploader stays out of the bundle).
#
# dsh-v0.3.0-rc.1 (2026-12-12), 21 commits on. No anchor moved and dsh-base's
# rows are unchanged, so the bundle regenerates byte for byte. Upstream
# removed the experimental rewind plugin (never composed here); the rest is
# computer-use and app-cast work (not composed) and session panel and
# subagent row UI. No new third-party dependencies.
ARG DSH_PIN=bb6cdc38265d7e445b9ae6e18ff025cc918a9b87
RUN corepack enable \
 && git clone https://github.com/deepseek-ai/deepseek-harness /dsh \
 && git -C /dsh checkout "${DSH_PIN}"
WORKDIR /dsh
RUN pnpm install --frozen-lockfile
# Apply the Privasys web overlay (D8 extend-don't-fork patch queue): the sealed
# transport carrier (privasys-api-client.ts), the gated boot (apps/web main.ts),
# the auth + attestation shell and its assets, and the removal of the WebSocket
# 426 fence so the event downlinks ride SSE. apply-overlay.mjs asserts every
# anchor and FAILS the build if upstream moved one — the signal to rebase, never
# a silent skip. No package.json is touched, so the frozen lockfile still holds.
COPY web /build/web
# The brand this image carries (brands/<name>: product name, logo, favicon).
# One main builds every brand; the argument picks one, and the default is
# Privasys. The brand is in the measurement like everything else here.
ARG HARNESS_BRAND=privasys
COPY brands /build/brands
COPY app/assert-composition.sh /app/assert-composition.sh
# The deployment patch layer, so the build can dump the composition that
# actually RUNS (entrypoint.sh boots dsh with this same --patch). Without it
# the dumps below show the bundle and the overlay only, and the layer that
# carries the model route, the clock and the persona goes unchecked.
COPY app/profile.cordis.yml /app/profile.cordis.yml
# The attested tools this deployment mounts (space-separated names). Each is
# one MCP row in every agent preset (overlay 2c) pointing at the proxy's
# /tool/<name>/mcp; HARNESS_TOOL_HOSTS below says which attested app answers
# for it. The rows are baked here because presets compose their own tree,
# which no runtime patch reaches. The harness's own access server is always
# mounted. A deployment with a connector adds its name here and its host below.
ARG HARNESS_TOOLS="web_search web_reader drive mail calendar files meetings"
RUN HARNESS_TOOLS="${HARNESS_TOOLS}" HARNESS_BRAND="${HARNESS_BRAND}" node /build/web/apply-overlay.mjs /dsh  && node -e 'const fs = require("fs"), p = "/app/profile.cordis.yml";       const t = JSON.parse(fs.readFileSync(process.argv[1], "utf8")).title;       const s = fs.readFileSync(p, "utf8");       if (!s.includes("the Privasys Harness")) throw new Error("profile persona anchor moved");       fs.writeFileSync(p, s.split("the Privasys Harness").join("the " + t))' "/build/brands/${HARNESS_BRAND}/brand.json"
# No full access (overlay 2e4): check the PATCHED tree and the bundle, so a new
# upstream way to run or write outside the sandbox fails the build.
COPY bundle/harness-bundle/cordis.patch.yml /build/harness-bundle.patch.yml
RUN node /build/web/assert-no-full-access.mjs /dsh /build/harness-bundle.patch.yml
# dsh's command sandbox. Its bwrap backend needs an unprivileged user
# namespace, which the runtime's container hardening (seccomp RuntimeDefault,
# no unprivileged user namespaces) rightly refuses, so it cannot start. The
# Landlock backend needs no namespace and no privilege: the launcher sets
# no_new_privs, restricts itself (read everywhere, write only the workspace,
# /tmp and /dev/null) and execs the command, which inherits the ruleset. The TD
# kernel has Landlock active and the container's seccomp profile allows its
# calls. dsh's release pipeline compiles the launcher into
# @deepseek-ai/node-addon-system-linux-x64; a source build never does, which
# left dsh with no backend at all. Build it here from the pinned source, with
# the release's own flags (native/system/scripts/build.ts), AFTER the overlay:
# overlay 2e3 makes it refuse a kernel below Landlock ABI 3.
RUN apt-get update && apt-get install -y --no-install-recommends musl-tools \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p native/system/packages/linux-x64/bin \
 && musl-gcc -std=c11 -Os -Wall -Wextra -Werror -static -s \
      -o native/system/packages/linux-x64/bin/landlock-run \
      native/system/packages/entry/src/main.c \
 && test -x native/system/packages/linux-x64/bin/landlock-run \
 && { native/system/packages/linux-x64/bin/landlock-run --probe || echo "landlock probe failed on the build host (informational)"; }
# Build the frontend dist (dsh-web-app refuses to load without it) and
# materialize the web profile so its plugin node_modules are baked into the
# image — an enclave has no egress for a boot-time install, and the profile
# is deterministic from the pin, so it belongs in the measured identity.
ENV DSH_HOME=/dsh-home
# Rebrand the dsh client chrome: the document/app title (DSH_CLIENT_TITLE,
# read at vite build time from the brand's title in the build step below) and
# the brand-slot occupants (Brand.tsx overlay) carry the brand, not DeepSeek.
# DSH_CLIENT_BUILD_PROFILE=official keeps the brand slots filled (now with the
# brand's overridden mark/name).
ENV DSH_CLIENT_BUILD_PROFILE=official
# ALLOW-LIST COMPOSITION: the web + headless profiles are pre-written to use
# @privasys/harness-bundle (bundle/harness-bundle — a reviewed allow-list
# replacement for @deepseek-ai/dsh-base: attested egress only, no
# DeepSeek-cloud reporting, cache-safe compaction) instead of dsh-base. The
# bundle package is placed in $DSH_HOME/profiles/node_modules where dsh's
# two-anchor bundle resolution finds it (installation first, then the profile
# directory); initProfile keeps pre-existing manifests, normalizeShippedProfile
# leaves non-template bundle lists untouched, and the module-fallback heal only
# manages its own installation entries — the @privasys scope is never pruned.
COPY bundle/harness-bundle /tmp/harness-bundle
RUN mkdir -p /dsh-home/profiles/node_modules/@privasys /dsh-home/profiles/web /dsh-home/profiles/headless \
 && cp -r /tmp/harness-bundle /dsh-home/profiles/node_modules/@privasys/harness-bundle \
 && printf '%s\n' \
      '{' \
      '  "name": "dsh-profile-web",' \
      '  "private": true,' \
      '  "dependencies": {},' \
      '  "dsh": { "profile": { "bundles": ["@privasys/harness-bundle", "@deepseek-ai/dsh-web-app"] } }' \
      '}' > /dsh-home/profiles/web/package.json \
 && printf '%s\n' \
      '{' \
      '  "name": "dsh-profile-headless",' \
      '  "private": true,' \
      '  "dependencies": {},' \
      '  "dsh": { "profile": { "bundles": ["@privasys/harness-bundle", "@deepseek-ai/dsh-headless"] } }' \
      '}' > /dsh-home/profiles/headless/package.json
# Build the frontend, then dump-config the two shipped profiles AND the
# deployment patch layer on top of the web one, and assert what they composed
# (app/assert-composition.sh): the agent core is present, no row the bundle
# excludes is enabled, every bundle actually loaded, the two `routine` presets
# an unattended run is dispatched under exist, and the composition that really
# boots carries exactly one clock on the model route this deployment owns. A
# composition mistake fails the build here rather than in production, and each
# check names itself when it fails.
RUN DSH_CLIENT_TITLE="$(node -p 'require(process.argv[1]).title' "/build/brands/${HARNESS_BRAND}/brand.json")" pnpm run build \
 && { pnpm dsh --profile web --dump-config > /tmp/web-dump.yml 2>/tmp/web-dump.err \
      || { echo '--- the web profile did not compose:'; cat /tmp/web-dump.err; false; }; } \
 && { pnpm dsh --profile headless --dump-config > /tmp/headless-dump.yml 2>/tmp/headless-dump.err \
      || { echo '--- the headless profile did not compose:'; cat /tmp/headless-dump.err; false; }; } \
 && { pnpm dsh --profile web --patch /app/profile.cordis.yml --dump-config > /tmp/deploy-dump.yml 2>/tmp/deploy-dump.err \
      || { echo '--- the deployment patch did not compose:'; cat /tmp/deploy-dump.err; false; }; } \
 && sh /app/assert-composition.sh /tmp/web-dump.yml /tmp/web-dump.err /tmp/headless-dump.yml /tmp/headless-dump.err \
      /tmp/deploy-dump.yml /tmp/deploy-dump.err \
 && cp /tmp/deploy-dump.yml /app/composition.yml \
 && rm -f /tmp/web-dump.yml /tmp/headless-dump.yml /tmp/web-dump.err /tmp/headless-dump.err \
      /tmp/deploy-dump.yml /tmp/deploy-dump.err && rm -rf /dsh/.git /tmp/harness-bundle \
 && find /dsh \( -name 'AGENTS.md' -o -name 'CLAUDE.md' -o -name 'AGENTS.local.md' -o -name 'CLAUDE.local.md' \) \( -type f -o -type l \) -delete \
 && rm -rf /dsh/docs /dsh/website /dsh/snapshots /dsh/.agents \
      /dsh/README.md /dsh/README.zh.md /dsh/BRAND_GUIDELINES.md /dsh/BRAND_GUIDELINES.zh.md \
      /dsh/SAFETY.md /dsh/SAFETY.zh.md /dsh/CONTRIBUTING.md /dsh/CONTRIBUTING.zh.md
# ^ Greenfield content sweep: every AGENTS.md/CLAUDE.md in the checkout would
#   inject as workspace instructions for any session whose workspace lands in
#   /dsh (including the persisted pre-/data/workspace ones) — the
#   agent-instructions feature stays ON for users' OWN projects, only dsh's
#   files go. .agents/ additionally held the dsh-* development skills (also
#   scoped out by config), snapshots/ is test data, and the marketing/docs
#   trees are DeepSeek-authored content an fs tool could surface. LICENSE and
#   THIRD_PARTY_NOTICES.md are deliberately KEPT (MIT attribution).

# ---- reference skills at a pin --------------------------------------------
# What the assistant DOES is a folder of Markdown, not code: these are the
# deployment's reference skills, copied once into each holder's Drive and
# theirs to edit from then on (proxy capability/sync.go). Pinned and cloned
# rather than vendored, so the public repo stays the one place they live, and
# so the image's identity commits to exactly this text.
FROM node:24-bookworm AS skills-builder
ARG SKILLS_PIN=1f341fa62ab336814e00a72800fda3cc0cdf3448
RUN git clone https://github.com/Privasys/agent-skills /skills \
 && git -C /skills checkout "${SKILLS_PIN}" \
 && rm -rf /skills/.git

# ---- runtime --------------------------------------------------------------
FROM node:24-bookworm-slim
# corepack prepare pins pnpm INSIDE the image: an enclave has no free
# egress for a boot-time registry fetch.
RUN corepack enable && corepack prepare pnpm@11.7.0 --activate \
 && apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl git poppler-utils \
      python3 python3-openpyxl python3-docx python3-pypdf && rm -rf /var/lib/apt/lists/*
# Names for the workers' uids (workers.go: 10000 for the public shell, then
# one per signed-in holder). Without an entry, git refuses to commit ("unable
# to look up current user in the passwd file") and Node's os.userInfo() fails
# (the terminal: uv_os_get_passwd ENOENT). No password, no login shell, no home.
# uid 9400 is the egress proxy's own (entrypoint.sh starts it as this user):
# with the runtime's proxy-only egress, only this uid's sockets may leave the
# container, so root and the workers reach the network only through it.
RUN for i in $(seq 10000 10999); do \
      echo "harness${i}:x:${i}:${i}:harness worker:/nonexistent:/usr/sbin/nologin" >> /etc/passwd; \
      echo "harness${i}:x:${i}:" >> /etc/group; \
    done \
 && echo "harness-proxy:x:9400:9400:harness egress proxy:/nonexistent:/usr/sbin/nologin" >> /etc/passwd \
 && echo "harness-proxy:x:9400:" >> /etc/group
# python3 and the libraries the office skill names (openpyxl, python-docx,
# pypdf), from Debian's signed archive: the skill expects a Python, and
# without one the agent rewrote a spreadsheet edit by hand in Node, at the
# cost of most of a turn. python-pptx has no bookworm package and is left out.
# poppler-utils gives the agent pdftotext and pdfinfo: dsh's read tool takes
# UTF-8 text only, so a PDF dropped in the composer could not be read at all
# (the agent looked for python3, pdftotext and strings, and found none).
# git lets the agent version its work and drives the changes panel. A
# repository's own config can make git run commands (filters, textconv,
# external diff): the agent's git runs inside the command sandbox, and the
# panel's git is confined the same way (overlay 2e4), never in dsh's domain.
# No bubblewrap: it needs a user namespace, which the runtime's container
# hardening refuses, so it could never start here. dsh confines every command
# with Landlock instead (the launcher built in the dsh stage, checked at boot
# by entrypoint.sh). Without a usable backend dsh refuses to run ANY shell
# command ("no sandbox backend is usable on this host; refusing to run the
# command unconfined"). dsh's sandbox vocabulary is deliberately
# file-effects-only (packages/sandbox/sandbox: "Network and process visibility
# are outside this vocabulary"): Landlock confines the filesystem and our
# forward proxy governs the network.
COPY --from=dsh-builder /dsh /dsh
COPY --from=dsh-builder /dsh-home /dsh-home
COPY --from=proxy-builder /egress-proxy /usr/local/bin/egress-proxy
COPY --from=proxy-builder /worker-launcher /usr/local/lib/harness/worker-launcher
# The proxy runs as harness-proxy (9400), not root, and holds only what its
# work on the workers' trees needs, as FILE capabilities (permitted and
# effective; none inheritable, none ambient), for files that belong to other
# uids:
#   chown             hand a worker its trees (chownTree, Lchown, fd chown)
#   dac_override      read, write and remove inside workers' 0700 trees (the
#                     mirror to Drive, restore, profiles, wiping a scratch)
#   fowner            chmod and remove what it does not own (sticky /dev/shm)
#   net_bind_service  the ingress listener on $PORT, in case it is below 1024
# No set*id and no kill: workers are started and stopped by the root worker
# launcher (cmd/worker-launcher), which the entrypoint starts before the proxy
# and which answers the proxy's uid alone, for worker uids 10000-10999 only,
# with command lines it builds itself. The proxy refuses every worker at boot
# if it ever holds a set*id capability again. The platform's containers run
# with no_new_privs, under which a file capability applies only where the
# caller holds it already: root does when it starts the proxy. The launcher
# is root's alone (0700); the proxy binary is 0750 root:harness-proxy, so a
# worker uid cannot exec it. libcap2-bin is needed only to set these and is
# purged in the same layer; the build fails if the set is not exactly this.
RUN apt-get update && apt-get install -y --no-install-recommends libcap2-bin \
 && chown root:root /usr/local/lib/harness/worker-launcher && chmod 0700 /usr/local/lib/harness/worker-launcher \
 && chown root:9400 /usr/local/bin/egress-proxy && chmod 0750 /usr/local/bin/egress-proxy \
 && setcap 'cap_chown,cap_dac_override,cap_fowner,cap_net_bind_service=ep' /usr/local/bin/egress-proxy \
 && test "$(getcap /usr/local/bin/egress-proxy)" = '/usr/local/bin/egress-proxy cap_chown,cap_dac_override,cap_fowner,cap_net_bind_service=ep' \
 && test -z "$(getcap /usr/local/lib/harness/worker-launcher)" \
 && apt-get purge -y libcap2-bin && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*
# Branded in the build stage (the persona names the product).
COPY --from=dsh-builder /app/profile.cordis.yml /app/profile.cordis.yml
# What the attestation panel lists as this deployment's composition: the dump the
# build asserted on, so the list is the one that was checked (composition.go).
COPY --from=dsh-builder /app/composition.yml /app/composition.yml
# Which platform a branded build serves (brands/<name>/brand.json "platform";
# entrypoint.sh reads it). Absent for the Privasys brand, whose one image
# serves both control planes and is told apart by app id.
ARG HARNESS_BRAND=privasys
COPY brands/${HARNESS_BRAND}/brand.json /app/brand.json
# The routines door (a dsh plugin the proxy composes per worker) lives INSIDE
# the CLI's tree so its bare imports of dsh packages resolve from there.
COPY app/privasys-routines.mjs /dsh/apps/cli/config/privasys/privasys-routines.mjs
# The proxy names the webhook runtime by this path (workers.go): a bare name in a
# worker patch resolves from the worker directory, where nothing is installed.
RUN test -f /dsh/apps/cli/node_modules/@deepseek-ai/dsh-webhook/lib/index.js
# The connectors switch (which attested connectors a conversation may use),
# composed per worker next to the routines door.
COPY app/privasys-connectors.mjs /dsh/apps/cli/config/privasys/privasys-connectors.mjs
# What the assistant calls the user (the proxy keeps the name current).
COPY app/privasys-profile.mjs /dsh/apps/cli/config/privasys/privasys-profile.mjs
COPY app/smoke.cordis.yml /app/smoke.cordis.yml
# The service ceiling, IN THE IMAGE and therefore in the measurement. The
# proxy also publishes its digest at OID 5.4.9, but baking it here gives the
# stronger property: the code hash already commits to this posture, so a
# verifier who checks the measurement has checked the policy too. An
# enterprise-owned harness sets its own ceiling on the volume instead (see
# policy.Store.LoadCeiling).
COPY app/ceiling.json /app/ceiling.json
# The reference skills, in the measurement: a verifier who checks the image
# has checked the behaviour this deployment offers, before any holder edits
# their own copy.
COPY --from=skills-builder /skills /app/skills
COPY app/entrypoint.sh /app/entrypoint.sh
RUN chmod +x /app/entrypoint.sh
# The measured web profile (plugins + frontend) is baked at /dsh-home. Only
# sessions/settings persist, on the encrypted volume — profile.cordis.yml roots
# the JSONL session store at /data/sessions (the stock bundle roots it at
# $DSH_HOME/sessions, i.e. the container layer, where a redeploy destroys it).
ENV DSH_HOME=/dsh-home
# Fixed attested topology — the harness always calls Confidential AI and the
# platform tool apps; the 6.1 DepSet + allowed_callers enforce the actual
# attestation regardless of hostname, so these belong in the measured image
# (override at deploy for a different fleet). Model auth on-platform is the
# attested client cert, not a bearer (see the proxy's onPlatform path).
# The app's stable public host (name.domain), used for dsh's --trusted-host and
# the ingress Director's Host pinning so dsh's /api DNS-rebinding fence accepts
# the browser's sealed same-origin requests. Stable across enclaves for this app.
ENV HARNESS_PUBLIC_HOST=attested-harness.apps.test.privasys.org
# Non-attested egress posture for the agent's shell tools: tee_only |
# allowlist | open | none (proxy/forward.go). `open` is the decided default
# for the hosted product — permission to reach the wider web, not a bypass:
# every connection still goes through the measured proxy, is policed by
# hostname and is logged. The attested legs (/model, /tool) are unaffected and
# keep their dependency-set gate. Override per deployment; an unrecognised
# value falls back to `none`, never to something more permissive.
ENV HARNESS_EGRESS_MODE=open
# ENV HARNESS_EGRESS_ALLOWLIST=  # comma-separated; "*.example.com" allowed
# No telemetry leaves the enclave: any non-empty value hard-disables dsh's
# telemetry row at profile composition (profile-boot resolveTelemetryPatch).
ENV DSH_TELEMETRY_DISABLED=1
ENV HARNESS_MODEL_HOST=cai-imperial.apps.privasys.org
# How the composer groups the connectors (name=category). A deployment word,
# not the connectors' own: each still declares its product to the wallet.
ENV HARNESS_CONNECTOR_CATEGORIES=mail=Mail,calendar=Calendar,files=Files,drive=Files,meetings=Meetings,web_search=Web,web_reader=Web
# And what each one is called, with a line saying whose service it reaches,
# so Privasys Drive is never mistaken for Google Drive (name=Label|Detail;...).
ENV HARNESS_CONNECTOR_LABELS="web_search=Web search|Search the web through Privasys;web_reader=Web reader|Open and read a web page;drive=Privasys Drive|Your files in Privasys Drive;files=Google Drive & OneDrive|Files in your Google Drive or OneDrive;mail=Email|Gmail, Outlook or any IMAP mailbox;calendar=Calendar|Google, Outlook or any CalDAV calendar;meetings=Meetings|Zoom and Microsoft Teams transcripts"
# One host per tool named in HARNESS_TOOLS (name=host, comma-separated).
ENV HARNESS_TOOL_HOSTS=web_search=web-search-brave.apps.privasys.org,web_reader=web-browser-lightpanda.apps.privasys.org,drive=privasys-drive.apps.privasys.org,mail=mail-connector.apps.privasys.org,calendar=calendar-connector.apps.privasys.org,files=files-connector.apps.privasys.org,meetings=meetings-connector.apps.privasys.org
# Public browser-UI shell: these prefixes are the forked dsh SPA + Privasys
# auth/attestation shell (HTML/JS/CSS — public measured code, no user data).
# The enclave session-relay serves them in the CLEAR on the gateway-terminated
# leg so the page can load before a sealed session exists; the data plane
# (/api, /privasys/attestation over sealed) stays sealed. This label is
# measured (it rides the image config), so a verifier sees exactly which paths
# are served unsealed. enclave-os requires tdx runtime with the static-unsealed
# exemption (manager.go isStaticUnsealedPath).
LABEL org.privasys.static-unsealed-prefixes="/,/assets/,/privasys/,/plugins/,/favicon.svg,/manifest.webmanifest"
# The measured manifest. The harness exposes no tools of its own; it declares
# the user-owned RESOURCES it wants brokered by the enclave runtime (consent
# on the holder's device, per-app sealed binding key, wallet push). The
# control plane reads this label on every version and hands the declaration
# to the runtime at deploy; what a user is told the app wants is therefore
# attested. The first entry is the folder in the holder's Drive, which Drive
# places under AppData/<label>/ and where sessions, policy and skills live;
# its name must match HARNESS_STORAGE_RESOURCE (default "storage") in the
# proxy. The second is the mailbox the platform's mail connector serves: the
# hosted product offers it to everyone by default, and a fleet that has no
# connector simply has no resource service for the kind, so the runtime
# refuses the ask rather than showing the holder a screen it cannot honour.
# The calendar connector is declared the same way, as the third connector
# kind: one tool name, one host, one resource line, nothing else.
#
# A fork adds or removes entries here; the proxy reads the same text back
# from HARNESS_RESOURCES and builds one broker per entry (proxy
# resources.go), so the declaration is the only place a resource is named.
ARG HARNESS_RESOURCES='[{"kind":"storage.folder","name":"storage","label":"Harness","permissions":["read","write","delete"]},{"kind":"files.ai","name":"knowledge","label":"Your Drive knowledge","permissions":["read"]},{"kind":"app_storage","name":"holders","label":"Your working files","permissions":["read","write"],"options":{"unattended":true}},{"kind":"mail.mailbox","name":"mailbox","label":"Mail Connector","permissions":["read","write"]},{"kind":"calendar.events","name":"calendar","label":"Calendar Connector","permissions":["read","write"]},{"kind":"files.cloud","name":"files","label":"Files Connector","permissions":["read","write"]},{"kind":"meeting.transcripts","name":"meetings","label":"Meetings Connector","permissions":["read"]}]'
ENV HARNESS_RESOURCES=${HARNESS_RESOURCES}
# The runtime's egress mode for this container, in the attested manifest (a
# new version re-reads the manifest from this label, so it lives here, and a
# brand build of this Dockerfile carries it too). proxy-only: only the
# proxy's uid (9400, harness-proxy) may open sockets that leave the
# container; root, the workers and everything they start go through it. The
# boot smoke expects the same mode and reports FAIL if a worker uid's own
# socket still reaches out.
ARG HARNESS_EGRESS=proxy-only
ENV HARNESS_EGRESS_EXPECT=${HARNESS_EGRESS}
LABEL org.privasys.manifest="{\"tools\":[],\"resources\":${HARNESS_RESOURCES},\"network\":{\"egress\":\"${HARNESS_EGRESS}\",\"proxy_uid\":9400}}"
# Link the GHCR package to this repo so its Actions inherit write access
# (avoids a personal access token — the package is published by CI).
LABEL org.opencontainers.image.source="https://github.com/Privasys/attested-harness"
WORKDIR /dsh
ENTRYPOINT ["/app/entrypoint.sh"]
