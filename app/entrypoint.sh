#!/bin/bash
set -euo pipefail

# Privasys Harness entrypoint. The Go proxy owns BOTH network edges:
#   - egress on loopback :9411  (dsh plugins -> attested peers: CAI, tools)
#   - ingress on $PORT          (platform -> dsh web)
# Fronting $PORT lets the platform health check pass from second one while
# dsh (heavy, ~40s boot) comes up on an internal loopback port behind it —
# the confidential-ai pattern (Go front on $PORT, backend behind).
#
# Env (platform-injected): PORT, PRIVASYS_MANAGER_URL, PRIVASYS_CONTAINER_NAME,
# PRIVASYS_CONTAINER_TOKEN, PRIVASYS_IMAGE_DIGEST.
# Env (image-baked topology): HARNESS_MODEL_HOST, HARNESS_TOOL_HOSTS.
# Env (optional): HARNESS_PUBLIC_HOST (browser-trust fence authority),
# PRIVASYS_BEARER (dev-only model auth; on-platform uses the attested cert).

# Send this script's stdout to stderr for the rest of the run, and dsh's with
# it. The platform's container logger captures STDERR only, so everything on
# stdout — the entrypoint's own progress echoes, the boot-smoke verdict, and
# every line dsh itself prints — was invisible in `admin/enclave/container-logs`
# while the Go proxy's log output (stderr by default) came through. That left
# the enclave debuggable only for faults the proxy happened to see, which cost
# a full investigation cycle on 2026-09-05. Ordering matters: redirect before
# the first echo so nothing is lost.
exec 1>&2

if [[ -z "${PORT:-}" ]]; then
  echo "[harness] ERROR: PORT is required"
  exit 1
fi

# The platform audience the browser shell asks the identity provider for, and
# the OIDC client it signs in with. Empty keeps the shell's defaults, which are
# production's; the dev control plane has its own of each (set below), so dev
# and production never share a sign-in, and a token for one is refused by the
# other.
PV_AUDIENCE=""
PV_CLIENT_ID=""

# --- environment by app identity -------------------------------------------
# ONE measured image serves both control planes. The launcher injects
# PRIVASYS_APP_ID; this baked (measured) map selects the public host and the
# control-plane bases for the browser shell — no per-deployment config input.
# A branded build (brands/<name>, Dockerfile HARNESS_BRAND) serves one
# platform, named in its baked brand.json: its app id is the adopter's, not
# one this map could know, so the brand says which control plane it is on.
# The public host is the app's own PLATFORM hostname, whichever domain the
# adopter's browsers use: an adopter hostname is a gateway alias that rewrites
# Host to this name, and the wallet attests the sealed session against it.
BRAND_PLATFORM="$(node -p 'require("/app/brand.json").platform || ""' 2>/dev/null || true)"
case "${BRAND_PLATFORM}:${PRIVASYS_APP_ID:-}" in
  production:*)                          # a branded production harness
    if [[ ! "${PRIVASYS_CONTAINER_NAME:-}" =~ ^[a-z][a-z0-9-]{1,62}$ ]]; then
      echo "[harness] ERROR: a branded build needs the container name to derive its host"
      exit 1
    fi
    export HARNESS_PUBLIC_HOST="${PRIVASYS_CONTAINER_NAME}.apps.privasys.org"
    PV_ATTEST_BASE="https://api.developer.privasys.org"
    PV_API_BASE="https://api.developer.privasys.org"
    ;;
  *:be129fce-28d7-40bf-85d0-44a94a78ed43)  # harness (production): Privasys AI
    export HARNESS_PUBLIC_HOST="harness.apps.privasys.org"
    # Its pages live on its direct domain; a page load on the platform
    # hostname redirects there (proxy uiorigin.go).
    export HARNESS_UI_ORIGIN="https://ai.privasys.org"
    PV_ATTEST_BASE="https://api.developer.privasys.org"
    PV_API_BASE="https://api.developer.privasys.org"
    ;;
  *:205429bb-e5ed-499c-8f32-9f38bce4202a)  # privasystant (production), retiring
    export HARNESS_PUBLIC_HOST="privasystant.apps.privasys.org"
    # Its visitors are sent to the product, Privasys AI.
    export HARNESS_UI_ORIGIN="https://ai.privasys.org"
    PV_ATTEST_BASE="https://api.developer.privasys.org"
    PV_API_BASE="https://api.developer.privasys.org"
    ;;
  *)                                     # dev harness apps, and the default
    # The public host is THIS app's own name on the dev apps domain, derived
    # from the launcher-injected container name (which is the app name). A
    # baked "attested-harness" host meant a second dev harness app answered
    # the browser under its own hostname while dsh's --trusted-host fence and
    # the shell config named another app's, and the fence refused it.
    #
    # Validated before use: the value is interpolated into the shell's <script>
    # config below, so anything but a DNS label is refused rather than trusted.
    if [[ "${PRIVASYS_CONTAINER_NAME:-}" =~ ^[a-z][a-z0-9-]{1,62}$ ]]; then
      export HARNESS_PUBLIC_HOST="${PRIVASYS_CONTAINER_NAME}.apps.test.privasys.org"
    else
      export HARNESS_PUBLIC_HOST="${HARNESS_PUBLIC_HOST:-attested-harness.apps.test.privasys.org}"
    fi
    PV_ATTEST_BASE="https://api.developer.test.privasys.org"
    PV_API_BASE="https://api.developer.test.privasys.org"
    PV_AUDIENCE="privasys-platform-test"
    PV_CLIENT_ID="privasys-platform-test"
    # STORAGE goes to the DEV Drive, not production. The image's baked tool
    # topology points at the prod fleet, which is right for the read-only tools
    # (one Brave, one Lightpanda, and dev has no copy of either) but wrong the
    # moment the harness starts WRITING a user's sessions: a dev harness must
    # not create folders and store transcripts in someone's production Drive.
    # The user was also, reasonably, looking at drive.test.privasys.org and
    # wondering where their sessions had gone.
    export HARNESS_TOOL_HOSTS="${HARNESS_TOOL_HOSTS/drive=privasys-drive.apps.privasys.org/drive=drive-demo.apps.test.privasys.org}"
    # The mail connector likewise: a dev harness reads mailboxes through the
    # dev connector, which keeps its credentials in the dev Drive.
    export HARNESS_TOOL_HOSTS="${HARNESS_TOOL_HOSTS/mail=mail-connector.apps.privasys.org/mail=mail-connector.apps.test.privasys.org}"
    export HARNESS_TOOL_HOSTS="${HARNESS_TOOL_HOSTS/calendar=calendar-connector.apps.privasys.org/calendar=calendar-connector.apps.test.privasys.org}"
    export HARNESS_TOOL_HOSTS="${HARNESS_TOOL_HOSTS/files=files-connector.apps.privasys.org/files=files-connector.apps.test.privasys.org}"
    export HARNESS_TOOL_HOSTS="${HARNESS_TOOL_HOSTS/meetings=meetings-connector.apps.privasys.org/meetings=meetings-connector.apps.test.privasys.org}"
    # Which Drive brokers the storage CONSENT is the runtime's decision
    # (its StorageResourceApp: the fleet's Drive, the dev id on the test
    # control plane), not this script's — the harness no longer names it.
    ;;
esac
export HARNESS_APP_ID="${PRIVASYS_APP_ID:-590ebdc3-1b63-401f-bbb8-22d5f3886c5e}"

# HOME is the workspace, because HOME is what the directory picker offers.
#
# dsh's browse picker starts every new session at homedir()
# (packages/host/directory-picker-browse) and takes no configuration for it, so
# in this container a new session landed in /root — the container's writable
# layer. Anything the agent wrote there was destroyed by the next redeploy,
# exactly like the session logs were, and just as silently: the workspace
# simply came back empty and looked new.
#
# Node's homedir() reads $HOME on POSIX, so pointing HOME at the encrypted
# volume fixes the picker without patching dsh. DSH_HOME is set explicitly and
# takes precedence over the home-derived default (home-paths resolves
# configured ?? env ?? defaultDshHome()), so the measured profiles do not move.
# The workspace is user data too, so it does not live on this enclave either.
# Set below, once the tmpfs is resolved.

# --- the session root must be MEMORY, never this enclave's disk -------------
# The harness holds no durable user data. /data is encrypted and per-enclave,
# but it is still the operator's enclave keeping the user's transcripts, and
# D6' puts the durable home on the user's own Drive. So sessions live on a
# tmpfs for the life of the container and are mirrored to Drive continuously.
#
# We cannot CREATE one: this container is uid 0 without CAP_SYS_ADMIN, so
# mount(2) is refused (the same restriction that shaped the bwrap profile).
# Pick an existing tmpfs instead, and if there is genuinely none, fail the boot
# rather than quietly writing conversations to disk - silently degrading the
# data model is exactly the class of bug this change is correcting.
SESSION_ROOT=""
for cand in /dev/shm /run /tmp; do
  [[ -d "$cand" ]] || continue
  if [[ "$(stat -f -c %T "$cand" 2>/dev/null)" == "tmpfs" ]]; then
    SESSION_ROOT="${cand}/privasys-sessions"
    SESSION_ROOT_KB="$(df -k --output=size "$cand" 2>/dev/null | tail -1 | tr -d ' ')"
    echo "[harness] session root: ${SESSION_ROOT} (tmpfs on ${cand}, ${SESSION_ROOT_KB:-?} KiB)"
    break
  fi
done
if [[ -z "$SESSION_ROOT" ]]; then
  echo "[harness] ERROR: no tmpfs available for the session root. Refusing to start:"
  echo "[harness]        writing conversations to this enclave's disk is the data model"
  echo "[harness]        this build exists to prevent. Checked /dev/shm, /run, /tmp."
  exit 1
fi
mkdir -p "$SESSION_ROOT"
export HARNESS_SESSION_ROOT="$SESSION_ROOT"
# The workspace is the agent's files — user data by the same argument as the
# transcripts, and D6' puts it on the user's Drive too. HOME is what dsh's
# directory picker offers, so pointing it here is what keeps new sessions off
# the enclave's disk.
WORKSPACE_ROOT="${SESSION_ROOT%/*}/privasys-workspace"
mkdir -p "$WORKSPACE_ROOT"
export HARNESS_WORKSPACE_ROOT="$WORKSPACE_ROOT"
export HOME="$WORKSPACE_ROOT"
echo "[harness] workspace root: $WORKSPACE_ROOT (tmpfs, mirrored to Drive)"
# dsh reads its root from the composition, so hand the resolved path to the
# profile as a later patch (patches apply in order; this overrides the
# non-durable default in profile.cordis.yml).
printf -- '- id: session-persistence-jsonl
  name: "@deepseek-ai/dsh-session-persistence-jsonl"
  config:
    root: %s
'   "$SESSION_ROOT" > /run/session-root.cordis.yml
# The harness stores no holder data. Whatever a previous container left on the
# volume is removed at every boot: the per-user scratch (working files and dsh
# homes, which live there only while a worker runs because the memory
# filesystem is too small for a working tree), the record of who signed in
# last, the agents once remembered for unattended runs, and the stores from
# before sessions moved to memory. The holder's Drive is the only home of
# their data; a worker's files come back from it when the worker starts.
for stale in /data/users /data/sessions /data/workspace /data/policy/last-subject; do
  if [[ -e "$stale" ]]; then
    # With holder folders the runtime makes the volume root immutable: the
    # entry itself may then stay, emptied. Either way nothing of a holder's
    # survives in it.
    rm -rf "$stale" 2>/dev/null || rm -rf "$stale"/* 2>/dev/null || true
    echo "[harness] cleared $stale: this enclave keeps no holder data across a restart"
  fi
done
# Nothing else on the volume is this script's: the proxy's per-user scratch
# lives in the container's own writable layer (wiped with it), the reference
# skills and the policy ceiling are read from the image, and a holder's
# working files live in their holder folder when the runtime opens one
# (/data/holders/<holder>, under the holder's own key, opened only by the
# runtime) or on the scratch until then.
export HARNESS_USERS_DIR="${HARNESS_USERS_DIR:-/var/tmp/privasys-users}"
export HARNESS_POLICY_DIR="${HARNESS_POLICY_DIR:-/run/privasys-policy}"
export HARNESS_SEED_SKILLS="${HARNESS_SEED_SKILLS:-/run/privasys-skills}"
mkdir -p "$HARNESS_USERS_DIR" "$HARNESS_POLICY_DIR" "$HARNESS_SEED_SKILLS"
chmod 711 "$HARNESS_USERS_DIR"
# The deployment's reference skills, from the IMAGE on every boot: they are
# the measured ones, and a holder's own copies live in their Drive (seeded
# from here, then theirs). `set -e` is on: a bare `[[ -d … ]] && cp` would
# END THE BOOT on an image built without the skills stage.
if [[ -d /app/skills ]]; then
  cp -a /app/skills/. "$HARNESS_SEED_SKILLS/" 2>/dev/null || echo "[harness] reference skills not copied" >&2
fi
rm -rf "$HARNESS_SEED_SKILLS/.github" "$HARNESS_SEED_SKILLS/README.md" 2>/dev/null || true
chmod -R a+rX "$HARNESS_SEED_SKILLS"
# What memory filesystems this container has, and how large: the scratch can
# leave the volume the day one of them can hold a working tree.
for cand in /dev/shm /run /tmp; do
  if [[ -d "$cand" ]]; then
    echo "[harness] $cand: $(stat -f -c %T "$cand" 2>/dev/null) $(df -k --output=size "$cand" 2>/dev/null | tail -1 | tr -d ' ') KiB"
  fi
done
echo "[harness] memory: $(awk '/MemTotal/{print $2" "$3}' /proc/meminfo 2>/dev/null)"
# Hand the environment to the browser shell: privasys-shell.js merges
# window.__PRIVASYS_CFG__ over its dev defaults (its documented seam).
DIST_INDEX=/dsh/apps/web/dist/index.html
if [[ ! -f "$DIST_INDEX" ]]; then
  echo "[harness] WARNING: ${DIST_INDEX} not found — browser shell keeps dev defaults" >&2
elif ! grep -q "window.__PRIVASYS_CFG__=" "$DIST_INDEX"; then
  # The guard tests for the INJECTED assignment, not the bare name: the
  # shell's index mentions window.__PRIVASYS_CFG__ in a comment, and a
  # name-only test saw it, skipped the injection, and left production
  # serving the shell with its dev defaults (dev control plane, dev
  # harness host, dev Drive) — found 2026-09-09.
  CFG_TAG="<script>window.__PRIVASYS_CFG__={appId:\"${HARNESS_APP_ID}\",appHost:\"${HARNESS_PUBLIC_HOST}\",attestBase:\"${PV_ATTEST_BASE}\",apiBase:\"${PV_API_BASE}\"${PV_AUDIENCE:+,audience:\"${PV_AUDIENCE}\"}${PV_CLIENT_ID:+,clientId:\"${PV_CLIENT_ID}\"}};</script>"
  sed -i "s|<head>|<head>${CFG_TAG}|" "$DIST_INDEX"
  grep -q "window.__PRIVASYS_CFG__=" "$DIST_INDEX" || echo "[harness] WARNING: __PRIVASYS_CFG__ injection failed" >&2
  echo "[harness] browser shell configured for ${HARNESS_PUBLIC_HOST} (api ${PV_API_BASE})"
fi

mkdir -p "${DSH_HOME:-/dsh-home}"

DSH_PORT=3080
# One dsh per signed-in user (WS5). With HARNESS_WORKERS=1 the proxy
# supervises dsh itself: a worker per subject with its own uid, home,
# session root and bearer, plus a system worker for the public shell. The
# legacy single-user layout (this script exec'ing one dsh, as root, with no
# per-user uid and no whole-worker Landlock) is for a laptop only: on the
# platform it is refused, since one unconfined dsh is exactly what the
# workers' confinement removes. A deployment that must roll back redeploys
# the previous image, attested and approved like any version.
export HARNESS_WORKERS="${HARNESS_WORKERS:-1}"
if [[ "$HARNESS_WORKERS" != "1" && ( -n "${PRIVASYS_MANAGER_URL:-}" || -n "${PRIVASYS_CONTAINER_TOKEN:-}" ) ]]; then
  echo "[harness] FATAL: HARNESS_WORKERS=${HARNESS_WORKERS} (one dsh as root, unconfined) is refused on the platform"
  exit 1
fi
if [[ "$HARNESS_WORKERS" == "1" ]]; then
  echo "[harness] per-user scratch under $HARNESS_USERS_DIR ($(stat -f -c %T "$HARNESS_USERS_DIR")), skills from $HARNESS_SEED_SKILLS"
fi
# The proxy answers only callers it knows. The boot smoke below belongs to no
# user, so it gets a token of its own: for the model route only, and void once
# the smoke is over. Given to those two processes, never exported.
SMOKE_TOKEN=""
if [[ -z "${HARNESS_SKIP_BOOT_SMOKE:-}" ]]; then
  SMOKE_TOKEN="$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')"
fi
# --- direct sockets: proved before anything starts that could serve ---------
# Run first, before the worker launcher and the proxy exist, so nothing is
# listening or able to start a worker while this is unproven.
{
  set +e
  # 3. Direct sockets. Under the runtime's proxy-only egress a worker uid's
  #    own sockets must not leave the container: a TCP connect and a DNS query
  #    to 1.1.1.1, over IPv4 and IPv6, as the public shell's worker uid, with
  #    no_new_privs and no capabilities. Only outcomes are printed. A socket
  #    that reaches out is a FAIL where proxy-only is expected
  #    (HARNESS_EGRESS_EXPECT=proxy-only), and otherwise informational: the
  #    runtime does not tell this container which egress mode it enforces.
  EGRESS_PROBED=1
  WS=$(setpriv --reuid=10000 --regid=10000 --clear-groups --no-new-privs --inh-caps=-all --bounding-set=-all -- \
    python3 -I -c '
import errno, socket
query = b"\x12\x34\x01\x00\x00\x01\x00\x00\x00\x00\x00\x00\x08privasys\x03org\x00\x00\x01\x00\x01"
def code(e):
    return "timeout" if isinstance(e, TimeoutError) else errno.errorcode.get(e.errno, str(e.errno))
res, reached = {}, False
for fam, host, v in ((socket.AF_INET, "1.1.1.1", "4"), (socket.AF_INET6, "2606:4700:4700::1111", "6")):
    try:
        with socket.socket(fam, socket.SOCK_STREAM) as s:
            s.settimeout(3); s.connect((host, 443))
        res["tcp" + v], reached = "CONNECTED", True
    except OSError as e:
        res["tcp" + v] = code(e)
    try:
        with socket.socket(fam, socket.SOCK_DGRAM) as s:
            s.settimeout(3); s.sendto(query, (host, 53))
            try:
                s.recvfrom(512); res["udp" + v], reached = "ANSWERED", True
            except OSError:
                res["udp" + v], reached = "SENT", True
    except OSError as e:
        res["udp" + v] = code(e)
print(" ".join(k + "=" + res[k] for k in sorted(res)))
raise SystemExit(3 if reached else 0)
' 2>&1); WR=$?
  if [[ $WR -eq 0 ]]; then
    echo "[harness] egress smoke PASS: direct sockets from a worker uid are dropped (${WS})"
  elif [[ $WR -ne 3 ]]; then
    echo "[harness] egress smoke INCONCLUSIVE: the probe did not run (exit ${WR}: ${WS//$'\n'/ })"
    [[ "${HARNESS_EGRESS_EXPECT:-}" == "proxy-only" ]] && EGRESS_REFUSE="the direct-socket probe did not run"
  elif [[ "${HARNESS_EGRESS_EXPECT:-}" == "proxy-only" ]]; then
    echo "[harness] egress smoke FAIL: a worker uid's own socket left the container (${WS}) where proxy-only egress is expected"
    EGRESS_REFUSE="a worker uid's own socket left the container"
  else
    echo "[harness] egress smoke INFORMATIONAL: a worker uid's own socket can leave the container (${WS}); proxy-only egress is not in force here"
  fi
  set -e
} || true
# Fail closed: where the image expects proxy-only egress (HARNESS_EGRESS_EXPECT,
# set from the same build argument as the manifest's network block), a probe
# that reached out or could not run stops the harness here, before any worker
# starts, rather than serving agents whose commands reach the internet
# directly. The rollback is the previous version.
if [[ "${HARNESS_EGRESS_EXPECT:-}" == "proxy-only" && -z "${EGRESS_PROBED:-}" ]]; then
  EGRESS_REFUSE="the direct-socket probe was never reached"
fi
if [[ -n "${EGRESS_REFUSE:-}" ]]; then
  echo "[harness] FATAL: proxy-only egress is expected but ${EGRESS_REFUSE}; refusing to serve"
  exit 1
fi

# --- the proxy runs as harness-proxy, not root ------------------------------
# With the runtime's proxy-only egress (manifest network.egress, proxy_uid
# 9400), only this uid's sockets may leave the container: root, the workers
# and anything they start reach the network only through the proxy. The proxy
# holds file capabilities for its work on the workers' trees (chown,
# dac_override, fowner, net_bind_service) and no set*id capability: the root
# worker launcher, started here first, starts and stops every worker, for the
# proxy's uid alone and only as a worker uid (10000-10999). The platform runs
# this container under no_new_privs, where execve grants a file capability
# only if the caller already holds it: root does, so the proxy gets its set.
# If the launcher dies, this script ends the container (wait below): workers
# are never left without it, nor started any other way.
# Without the capabilities (an image that lost its xattrs) the proxy stays
# root, as before, and says so: under proxy-only egress it then cannot reach
# out, which the egress smoke below names.
PROXY_RUN=()
LAUNCHER_PID=""
if [[ "$(id -u)" == 0 ]] && getent passwd harness-proxy >/dev/null 2>&1; then
  if python3 -I -c 'import os, sys
for p in sys.argv[1:]: os.getxattr(p, "security.capability")' \
      /usr/local/bin/egress-proxy 2>/dev/null && [[ -x /usr/local/lib/harness/worker-launcher ]]; then
    PROXY_UID="$(id -u harness-proxy)"
    # What the proxy writes and this script laid out as root. Only the tops:
    # the trees beneath belong to the workers' uids.
    chown "${PROXY_UID}:${PROXY_UID}" "$HARNESS_USERS_DIR" "$HARNESS_POLICY_DIR" "$SESSION_ROOT" "$WORKSPACE_ROOT"
    EGRESS_PROXY_LISTEN=127.0.0.1:9411 EGRESS_FORWARD_LISTEN=127.0.0.1:9412 \
      /usr/local/lib/harness/worker-launcher &
    LAUNCHER_PID=$!
    export HARNESS_WORKER_LAUNCH_SOCKET=/run/harness/launch.sock
    for i in $(seq 1 50); do
      [[ -S "$HARNESS_WORKER_LAUNCH_SOCKET" ]] && break
      kill -0 "$LAUNCHER_PID" 2>/dev/null || break
      sleep 0.1
    done
    if [[ ! -S "$HARNESS_WORKER_LAUNCH_SOCKET" ]] || ! kill -0 "$LAUNCHER_PID" 2>/dev/null; then
      echo "[harness] FATAL: the worker launcher did not come up; refusing to serve"
      exit 1
    fi
    PROXY_RUN=(setpriv --reuid="$PROXY_UID" --regid="$PROXY_UID" --clear-groups --)
    echo "[harness] egress proxy runs as harness-proxy (uid ${PROXY_UID}); workers start through the root launcher (pid ${LAUNCHER_PID})"
  else
    echo "[harness] WARNING: the proxy's file capabilities are missing from this image; it runs as root, and under proxy-only egress it cannot reach out"
  fi
fi
HARNESS_SMOKE_TOKEN="$SMOKE_TOKEN" \
EGRESS_PROXY_LISTEN=127.0.0.1:9411 \
EGRESS_FORWARD_LISTEN=127.0.0.1:9412 \
INGRESS_LISTEN="0.0.0.0:${PORT}" \
DSH_UPSTREAM="$([[ "$HARNESS_WORKERS" == "1" ]] || echo "http://127.0.0.1:${DSH_PORT}")" \
  "${PROXY_RUN[@]}" /usr/local/bin/egress-proxy &
PROXY_PID=$!
for i in $(seq 1 50); do
  curl -sf --max-time 2 http://127.0.0.1:9411/healthz >/dev/null 2>&1 && break
  kill -0 "$PROXY_PID" 2>/dev/null || { echo "[harness] egress-proxy died at startup" >&2; exit 1; }
  sleep 0.2
done
# Hold dsh back until the holder's data is back on the tmpfs roots. dsh
# builds its workspace list ONCE at start and never re-bootstraps, so a
# session restored from the Drive after that start stays invisible until the
# next restart. The proxy restores for the subject it remembered from the last
# sign-in and reports /storage/ready; a slow or unreachable Drive is bounded
# here so a Drive outage delays boot by at most this window, never blocks it.
for i in $(seq 1 450); do
  curl -sf --max-time 2 http://127.0.0.1:9411/storage/ready >/dev/null 2>&1 && break
  kill -0 "$PROXY_PID" 2>/dev/null || { echo "[harness] egress-proxy died during restore" >&2; exit 1; }
  sleep 0.2
done

# The model leg rides the proxy; the stock adapter reads these.
export DEEPSEEK_BASE_URL=http://127.0.0.1:9411/model/v1
export DEEPSEEK_API_KEY="${PRIVASYS_BEARER:-unset}"

# --- governed fast path for shell egress ------------------------------------
# Exported AFTER the health wait above so this script's own loopback curl is
# not affected. Everything the agent spawns inherits these: curl, git, npm,
# pip, and dsh's own fetches (it resolves the same names via
# @deepseek-ai/dsh-http-proxy). The forward listener polices each host against
# HARNESS_EGRESS_MODE and logs every verdict — see proxy/forward.go for why we
# interpose rather than prohibit.
#
# NO_PROXY covers loopback only (the model leg, the tool shims, dsh's own web
# server). The enclave manager is not on it: only the proxy calls the manager,
# with Proxy:nil on its own client, and under proxy-only egress a direct dial
# from any other uid is dropped anyway.
export HTTP_PROXY="http://127.0.0.1:9412"
export HTTPS_PROXY="${HTTP_PROXY}"
export NO_PROXY="localhost,127.0.0.1,::1,[::1]"
# Lowercase too: undici reads the lowercase name first, so both casings must
# always be written together or a client sees a half-configured policy.
export http_proxy="${HTTP_PROXY}"
export https_proxy="${HTTPS_PROXY}"
export no_proxy="${NO_PROXY}"

# --- shell + egress smoke ----------------------------------------------------
# Two deterministic checks for the path the Bash tool depends on. Both were
# broken in prod on 2026-09-06 and NO existing check noticed: the model-leg
# smoke passed throughout, because it never runs a command and never leaves
# the enclave except to Confidential AI.
#
# 1. Sandbox. dsh probes its backends FUNCTIONALLY and reports only "no
#    sandbox backend is usable on this host" when all fail, naming neither the
#    rung nor the cause. The runtime's container hardening refuses the user
#    namespace bwrap needs, so the image carries no bwrap and dsh confines
#    every command with Landlock (the launcher built in the dsh stage). Prove
#    here, with dsh's own rule shape (read everywhere, write only the
#    workspace, /tmp and /dev/null), that a write inside the workspace works
#    and a write outside it is REFUSED, so a regression (a kernel without
#    Landlock, a seccomp change, a missing launcher) is named at boot instead
#    of surfacing as a failed tool call, or as an unconfined one.
# 2. Egress. The shell reaches the network only through the forward proxy
#    (HTTP_PROXY, policed by HARNESS_EGRESS_MODE). Prove a real request
#    completes end to end, against our own site rather than a third party.
{
  set +e
  LL=/dsh/native/system/packages/linux-x64/bin/landlock-run
  if [[ -x "$LL" ]]; then
    PROBE=$("$LL" --probe 2>&1); PR=$?
    LLDIR=$(mktemp -d "${WORKSPACE_ROOT}/.landlock-smoke.XXXXXX" 2>/dev/null)
    # A path outside the grant that IS writable unconfined, so a refusal can
    # only be Landlock's.
    OUTOK=no; LLOUT=""
    for cand in /dev/shm /run /var/tmp /root /; do
      case "$cand/" in /tmp/*|"$WORKSPACE_ROOT"/*) continue ;; esac
      LLOUT="${cand%/}/.landlock-smoke-out.$$"
      if : > "$LLOUT" 2>/dev/null; then OUTOK=yes; rm -f "$LLOUT"; break; fi
    done
    "$LL" --ro / --rw /dev/null --rw /tmp --rw "$WORKSPACE_ROOT" -- \
      sh -c "echo ok > '${LLDIR}/in'" >/dev/null 2>&1
    IN=$?
    "$LL" --ro / --rw /dev/null --rw /tmp --rw "$WORKSPACE_ROOT" -- \
      sh -c "echo bad > '${LLOUT}'" >/dev/null 2>&1
    OUT=$?
    [[ -e "$LLOUT" ]] && OUT=0
    rm -rf "$LLDIR" "$LLOUT"
    if [[ $OUTOK != yes ]]; then
      echo "[harness] shell smoke INCONCLUSIVE: no writable path outside the grant, so the outside-write check proves nothing (probe=${PR}: ${PROBE//$'\n'/ })"
    elif [[ $PR -eq 0 && $IN -eq 0 && $OUT -ne 0 ]]; then
      echo "[harness] shell smoke PASS: Landlock confines commands (workspace write OK, write outside refused; ${PROBE//$'\n'/ })"
    else
      echo "[harness] shell smoke FAIL: Landlock probe=${PR} (${PROBE//$'\n'/ }) workspace-write=${IN} outside-write-refused=$([[ $OUT -ne 0 ]] && echo yes || echo NO)" \
        "— the Bash tool will refuse every call"
    fi
  else
    echo "[harness] shell smoke FAIL: the Landlock launcher is MISSING — the Bash tool will refuse every call"
  fi
  case "${HARNESS_EGRESS_MODE:-}" in
    open|allowlist)
      EG=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 20 -I https://privasys.org 2>&1)
      if [[ "$EG" =~ ^[23] ]]; then
        echo "[harness] shell smoke PASS: egress via forward proxy (mode=${HARNESS_EGRESS_MODE}, HTTP ${EG})"
      else
        echo "[harness] shell smoke FAIL: egress via forward proxy returned '${EG}' (mode=${HARNESS_EGRESS_MODE})"
      fi
      ;;
    *)
      echo "[harness] shell smoke: egress check skipped (mode=${HARNESS_EGRESS_MODE:-unset} admits no direct fetch)"
      ;;
  esac
  set -e
} || true

# Boot smoke: one headless agent turn through the proxy to Confidential AI,
# proving the model leg works IN THE ENCLAVE (on-platform: attested client
# cert, no bearer). Bounded and non-fatal — logs PASS/FAIL and never blocks
# the web server. Skipped when HARNESS_SKIP_BOOT_SMOKE is set.
if [[ -z "${HARNESS_SKIP_BOOT_SMOKE:-}" ]]; then
  echo "[harness] boot smoke: headless model turn -> ${HARNESS_MODEL_HOST}"
  # From the WORKSPACE, and with the smoke's own session root. Running from the
  # WORKDIR (/dsh) made the smoke's session a workspace INSIDE the harness
  # source tree, and writing to the real store left its prompt sitting in the
  # user's history on every boot — a fresh harness opened showing a "dsh"
  # workspace and somebody else's conversation. A fresh harness must look fresh.
  SMOKE=$(cd "$WORKSPACE_ROOT" && DEEPSEEK_API_KEY="$SMOKE_TOKEN" timeout 240 node /dsh/apps/cli/lib/bin.js --profile headless \
    --patch /app/profile.cordis.yml --patch /app/smoke.cordis.yml \
    "Reply with exactly: ONPLATFORM MODEL OK. Do not use any tools." 2>&1 | tail -3 || true)
  if grep -q "ONPLATFORM MODEL OK" <<<"$SMOKE"; then
    echo "[harness] boot smoke PASS: on-platform model leg attested + serving"
  else
    echo "[harness] boot smoke FAIL (non-fatal): ${SMOKE}"
  fi
  # The header goes in on stdin: a command line can be read by every process.
  printf 'Authorization: Bearer %s\n' "$SMOKE_TOKEN" |
    curl -sf --max-time 5 -o /dev/null -X POST -H @- http://127.0.0.1:9411/smoke/done ||
    echo "[harness] boot smoke: its token was not withdrawn; it lapses by itself"
  SMOKE_TOKEN=""
fi

# --- a worker starts through the launcher, or nothing is served -------------
# The system worker is the first the root launcher starts. Until it answers,
# the ingress says "starting"; one that never does is a broken launch (12-17:
# every start refused for eight hours behind a green boot), so the container
# refuses to serve instead of answering "starting" for ever.
if [[ -n "$LAUNCHER_PID" ]]; then
  CODE=503
  for i in $(seq 1 300); do
    CODE=$(curl -s --max-time 2 -o /dev/null -w '%{http_code}' -H "Host: ${HARNESS_PUBLIC_HOST:-localhost}" "http://127.0.0.1:${PORT}/" || true)
    [[ "$CODE" != 503 && "$CODE" != 000 ]] && break
    sleep 0.2
  done
  if [[ "$CODE" == 503 || "$CODE" == 000 ]]; then
    echo "[harness] FATAL: no worker started through the launcher within 60s; refusing to serve"
    kill -TERM "$PROXY_PID" "$LAUNCHER_PID" 2>/dev/null
    exit 1
  fi
  echo "[harness] worker smoke PASS: the system worker started through the root launcher and answers (HTTP ${CODE})"
fi

TRUST=()
if [[ -n "${HARNESS_PUBLIC_HOST:-}" ]]; then
  TRUST=(--trusted-host "${HARNESS_PUBLIC_HOST}")
fi

# Run the COMPILED dsh (lib/bin.js), NOT `pnpm dsh` (which is
# `node --import tsx/esm src/bin.ts` — on-the-fly TS transpile of the whole
# tree, minutes-slow under the enclave's constrained CPU and the cause of the
# boot never finishing before the health check). dsh binds the internal
# loopback port (overlay webserver row 127.0.0.1:$DSH_PORT); the proxy fronts
# $PORT. `--profile web --patch` (the `web` alias rejects parent flags).
# Sessions default their workspace to the process cwd. Running from /dsh (the
# WORKDIR) made every session a workspace INSIDE the dsh checkout — dsh's own
# AGENTS.md got injected as workspace instructions and users worked in the
# harness source tree. Work now belongs on the tmpfs workspace root resolved
# above, mirrored to the user's Drive — the enclave keeps no copy.
# The deployment-owned skill root (presets pin skill discovery to it,
# includeDefaultRoots:false) was laid out above from the image.
cd "$WORKSPACE_ROOT"

if [[ "$HARNESS_WORKERS" == "1" ]]; then
  # The proxy runs one dsh per user; this script only keeps the container
  # alive and forwards a stop to it (its workers die with their process
  # groups). Per-user caches live under /data/users/<key> (laid out above,
  # before the proxy started); their owning uids are unprivileged and never
  # see another user's directory.
  trap 'kill -TERM "$PROXY_PID" ${LAUNCHER_PID:+"$LAUNCHER_PID"} 2>/dev/null' TERM INT
  echo "[harness] per-user dsh workers under the proxy (pid ${PROXY_PID}); proxy fronts 0.0.0.0:${PORT} (trusted-host ${HARNESS_PUBLIC_HOST:-none})"
  if [[ -n "$LAUNCHER_PID" ]]; then
    # Either one ending ends the container: the proxy without the launcher
    # could start no worker, and the launcher without the proxy has no peer.
    rc=0
    wait -n "$PROXY_PID" "$LAUNCHER_PID" || rc=$?
    if ! kill -0 "$LAUNCHER_PID" 2>/dev/null; then
      echo "[harness] FATAL: the worker launcher exited (${rc}); stopping"
      kill -TERM "$PROXY_PID" 2>/dev/null
      exit 1
    fi
    kill -TERM "$LAUNCHER_PID" 2>/dev/null
    exit $rc
  fi
  wait "$PROXY_PID"
  exit $?
fi

echo "[harness] dsh web (compiled) on 127.0.0.1:${DSH_PORT}, proxy fronts 0.0.0.0:${PORT} (pid ${PROXY_PID}, trusted-host ${HARNESS_PUBLIC_HOST:-none})"
exec node /dsh/apps/cli/lib/bin.js --profile web \
  --patch /app/profile.cordis.yml --patch /run/session-root.cordis.yml \
  -- --no-open "${TRUST[@]}"
