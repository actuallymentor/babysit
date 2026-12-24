#!/bin/bash
set -e

# Bootstrap gate. A `docker cp` into a STOPPED container mounts its rootfs and
# costs seconds on a busy daemon; into a running one it takes milliseconds. So
# the launcher starts us first, uploads credentials and generated config, and
# releases the gate with one exec once recovery bookkeeping is in place. Until
# then nothing below runs, so the agent never sees a half-staged home.
BOOTSTRAP_GATE=/run/babysit-bootstrap/ready
if [ "${BABYSIT_BOOTSTRAP_WAIT:-0}" = "1" ] && [ ! -f "$BOOTSTRAP_GATE" ]; then
    bootstrap_deadline=$(( $(date +%s) + ${BABYSIT_BOOTSTRAP_TIMEOUT_SECONDS:-180} ))
    while [ ! -f "$BOOTSTRAP_GATE" ]; do
        if [ "$(date +%s)" -ge "$bootstrap_deadline" ]; then
            printf 'Babysit did not release the credential bootstrap gate in time\n' >&2
            exit 1
        fi
        sleep 0.05
    done
    unset bootstrap_deadline
fi
# The gate file stays: a restarted container must not wait for a release that
# nobody will send again.

# UID remap — make the in-container `node` user match the host user that owns
# the bind-mounted /workspace, so files written by the agent inherit the host
# uid and the host can edit/commit them without git's "dubious ownership" or
# refs/lock permission errors. The image is shared with `node` baked in at
# uid 1000; we adjust it on each container start when the host uid differs.
WORKSPACE_UID=$(stat -c '%u' /workspace 2>/dev/null || echo "")
WORKSPACE_GID=$(stat -c '%g' /workspace 2>/dev/null || echo "")
HOST_UID="${WORKSPACE_UID:-1000}"
HOST_GID="${WORKSPACE_GID:-1000}"
# No workspace bind (sandbox): the launcher's own identity, passed for
# --read-transcripts, owns the 0700 archives under /transcripts.
if ! grep -q ' /workspace ' /proc/self/mountinfo && [ -n "${BABYSIT_HOST_UID:-}" ]; then
    HOST_UID="$BABYSIT_HOST_UID"
    HOST_GID="${BABYSIT_HOST_GID:-$HOST_UID}"
    ADOPT_WORKSPACE=1
fi
# Sandbox / mudbox-without-host bind: /workspace was prepped in the Dockerfile
# as node:node (uid 1000), so an apparent uid 0 just means "no host user to
# match" — leave node alone.
[ "$HOST_UID" = "0" ] && HOST_UID="${BABYSIT_HOST_UID:-1000}"
[ "$HOST_GID" = "0" ] && HOST_GID="${BABYSIT_HOST_GID:-1000}"
# A root launcher still never makes node root
[ "$HOST_UID" = "0" ] && HOST_UID=1000
[ "$HOST_GID" = "0" ] && HOST_GID=1000
# The image-baked sandbox workspace follows, or the agent can't write its own files
[ -n "${ADOPT_WORKSPACE:-}" ] && chown -R "$HOST_UID:$HOST_GID" /workspace 2>/dev/null || true

CURRENT_UID=$(id -u node)
CURRENT_GID=$(id -g node)

if [ "$HOST_UID" != "$CURRENT_UID" ] || [ "$HOST_GID" != "$CURRENT_GID" ]; then
    groupmod -o -g "$HOST_GID" node
    usermod  -o -u "$HOST_UID" -g "$HOST_GID" node

    # Reclaim image-baked + named-volume paths under /home/node. The
    # `! -uid` filter naturally skips bind-mounted files (those already
    # carry the host uid). Explicitly prune the recursive ~/.agents bind
    # so a stray uid mismatch there can't leak a chown back to the host.
    find /home/node \
        -path /home/node/.agents -prune -o \
        \( ! -uid "$HOST_UID" -o ! -gid "$HOST_GID" \) -print0 2>/dev/null \
        | xargs -0 -r chown -h "$HOST_UID:$HOST_GID" 2>/dev/null || true
fi

# Docker's --group-add (GPU nodes, Docker socket, ~/.agents) reaches only this
# root process: gosu rebuilds node's groups from /etc/group and drops them. So
# write each one into /etc/group, naming gids the image does not know.
for gid in $(id -G); do
    [ "$gid" = "0" ] && continue
    group=$(getent group "$gid" | cut -d: -f1)
    [ -n "$group" ] || { group="babysit-$gid"; groupadd -o -g "$gid" "$group" 2>/dev/null || true; }
    usermod -aG "$group" node 2>/dev/null || true
done
unset gid group

# Fresh nocopy volumes are root-owned even when no UID remap was needed.
# Initialize only root-owned roots: a UID-1000 auth probe must not take
# ownership back from an existing session remapped to the host's UID.
mkdir -p /home/node/.npm /home/node/.npm-global /home/node/.cache
find /home/node/.npm /home/node/.npm-global /home/node/.cache -maxdepth 0 -uid 0 \
    -exec chown "$HOST_UID:$HOST_GID" {} +

# Mark /workspace as safe for git — write to node's ~/.gitconfig, not root's.
gosu node git config --global --add safe.directory /workspace 2>/dev/null || true

# GitHub over HTTPS. No SSH identity reaches a Docker session, so
# `git@github.com:` remotes fail ("Host key verification failed", then no key).
# Rewrite them to HTTPS and let gh answer credentials: it reads GH_TOKEN or the
# staged hosts.yml at call time, so a token set later by ~/.babysitrc counts.
# System scope is Babysit's own: the user's ~/.gitconfig is never touched. An
# explicit `ssh://git@github.com:22/…` remote matches neither rule and stays SSH
# (GIT_CONFIG_NOSYSTEM would also drop Debian's LFS filters). Reset each boot
# so a restarted container never stacks entries.
git config --system --unset-all url."https://github.com/".insteadOf 2>/dev/null || true
git config --system --unset-all credential."https://github.com".helper 2>/dev/null || true
git config --system --add url."https://github.com/".insteadOf "git@github.com:"
git config --system --add url."https://github.com/".insteadOf "ssh://git@github.com/"
git config --system --add credential."https://github.com".helper "!gh auth git-credential"

# Fix ownership on isolated node_modules if present
if [ "${BABYSIT_NM_ISOLATED:-0}" = "1" ] && [ -d /workspace/node_modules ]; then
    chown -R "$HOST_UID:$HOST_GID" /workspace/node_modules 2>/dev/null || true
fi

# Fix ownership on isolated .venv if present
if [ "${BABYSIT_VENV_ISOLATED:-0}" = "1" ] && [ -d /workspace/.venv ]; then
    chown -R "$HOST_UID:$HOST_GID" /workspace/.venv 2>/dev/null || true
fi

# --adb: one root-owned key pair in the shared volume, copied into a
# container-local ~/.android. Sessions run as different uids (macOS host 501,
# sandbox 1000), so they must never fight over ownership of shared files.
# Mint the key once under a lock (concurrent first launches would otherwise
# each mint one), validate it, and publish atomically: adb never regenerates
# an existing key, so a truncated one would poison every later session.
ADB_KEYS=/opt/babysit-adb
if [ "${BABYSIT_ADB:-0}" = "1" ] && [ -d "$ADB_KEYS" ]; then
    if ! flock "$ADB_KEYS/.keygen.lock" sh -c '
        cd "$1" || exit 1
        openssl rsa -check -noout -in adbkey >/dev/null 2>&1 && [ -s adbkey.pub ] && exit 0
        rm -f .adbkey.tmp .adbkey.tmp.pub
        adb keygen .adbkey.tmp >/dev/null 2>&1 \
            && openssl rsa -check -noout -in .adbkey.tmp >/dev/null 2>&1 \
            && mv .adbkey.tmp.pub adbkey.pub && mv .adbkey.tmp adbkey
    ' _ "$ADB_KEYS"; then
        echo "babysit: could not initialise the shared adb key; devices will ask to authorise this session" >&2
    fi
    mkdir -p /home/node/.android
    cp "$ADB_KEYS/adbkey" "$ADB_KEYS/adbkey.pub" /home/node/.android/ 2>/dev/null || true
    chown -R "$HOST_UID:$HOST_GID" /home/node/.android
    chmod 700 /home/node/.android
    chmod 600 /home/node/.android/adbkey 2>/dev/null || true

    # Device registry: plain JSON (hosts and ports, no secrets) that every
    # session uid can rewrite, so a phone added once is known to all sessions.
    mkdir -p "$ADB_KEYS/devices" && chmod 777 "$ADB_KEYS/devices"

    # Reconnect recorded devices in the background as the session user, so the
    # adb server and its key belong to them. Never delays the agent launch.
    gosu node env HOME=/home/node setsid sh -c \
        'babysit adb up --quiet > /tmp/babysit-adb-up.log 2>&1' < /dev/null > /dev/null 2>&1 &
fi

# --ios: pair records live in the shared babysit-ios volume (records/*.plist,
# devices.json). The dir is world-writable because sessions run as different
# uids; `babysit ios up` mirrors records into ~/.pymobiledevice3 and relaunches
# each recorded device's WebDriverAgent as the session user, in the background.
IOS_ROOT=/opt/babysit-ios
if [ "${BABYSIT_IOS:-0}" = "1" ] && [ -d "$IOS_ROOT" ]; then
    mkdir -p "$IOS_ROOT/records" && chmod 777 "$IOS_ROOT" "$IOS_ROOT/records"
    mkdir -p /home/node/.pymobiledevice3 && chown "$HOST_UID:$HOST_GID" /home/node/.pymobiledevice3
    gosu node env HOME=/home/node setsid sh -c \
        'babysit ios up --quiet > /tmp/babysit-ios-up.log 2>&1' < /dev/null > /dev/null 2>&1 &
fi

# Materialize the credential-only GitHub profile uploaded into the stopped
# container through `docker cp`. The bootstrap never appears in Config.Env or
# bind-mount metadata, and is removed before the coding agent starts.
GH_CREDENTIALS_BOOTSTRAP=/tmp/.babysit-gh-hosts.yml
if [ -f "$GH_CREDENTIALS_BOOTSTRAP" ]; then
    GH_CREDENTIALS_DIR=/home/node/.config/babysit-gh

    install -d -m 700 -o "$HOST_UID" -g "$HOST_GID" "$GH_CREDENTIALS_DIR"
    printf 'version: 1\n' > "$GH_CREDENTIALS_DIR/config.yml"
    install -m 600 -o "$HOST_UID" -g "$HOST_GID" \
        "$GH_CREDENTIALS_BOOTSTRAP" "$GH_CREDENTIALS_DIR/hosts.yml"
    chown "$HOST_UID:$HOST_GID" "$GH_CREDENTIALS_DIR/config.yml" "$GH_CREDENTIALS_DIR/hosts.yml"
    chmod 600 "$GH_CREDENTIALS_DIR/config.yml" "$GH_CREDENTIALS_DIR/hosts.yml"
    rm -f "$GH_CREDENTIALS_BOOTSTRAP"

    unset GH_CREDENTIALS_BOOTSTRAP GH_CREDENTIALS_DIR
fi

# Import credential environment values uploaded into the stopped container.
# Reading literal KEY=value lines avoids evaluating shell syntax while keeping
# secrets out of Docker's inspectable Config.Env metadata.
CREDENTIAL_ENV_BOOTSTRAP=/tmp/.babysit-credentials.env
if [ -f "$CREDENTIAL_ENV_BOOTSTRAP" ]; then
    while IFS= read -r credential_line || [ -n "$credential_line" ]; do
        [ -n "$credential_line" ] && export "${credential_line?}"
    done < "$CREDENTIAL_ENV_BOOTSTRAP"

    rm -f "$CREDENTIAL_ENV_BOOTSTRAP"
    unset credential_line CREDENTIAL_ENV_BOOTSTRAP
fi

# A chosen Claude account (babysit --account, or picked by headroom) arrives
# the same way. Keep it in the agent's home so a container restart still has
# it; run_agent applies it after ~/.babysitrc, so it outranks the rc token.
CLAUDE_ACCOUNT_BOOTSTRAP=/tmp/.babysit-claude-account.env
if [ -f "$CLAUDE_ACCOUNT_BOOTSTRAP" ]; then
    install -m 600 -o "$HOST_UID" -g "$HOST_GID" \
        "$CLAUDE_ACCOUNT_BOOTSTRAP" /home/node/.babysit-claude-account.env
    rm -f "$CLAUDE_ACCOUNT_BOOTSTRAP"
fi
unset CLAUDE_ACCOUNT_BOOTSTRAP

# Babysit settings from the web (src/settings/store.js) arrive the same way,
# installed private to the agent user; run_agent reads them after the rc
SETTINGS_BOOTSTRAP=/tmp/.babysit-settings.env
if [ -f "$SETTINGS_BOOTSTRAP" ]; then
    install -m 600 -o "$HOST_UID" -g "$HOST_GID" \
        "$SETTINGS_BOOTSTRAP" /home/node/.babysit-settings.env
    rm -f "$SETTINGS_BOOTSTRAP"
fi
unset SETTINGS_BOOTSTRAP

# --mac / --windows: remote machine registry and secrets (passwords, ssh keys)
# uploaded into the container, like the GitHub profile above. Only launches
# with the kind carry its bootstrap. ~/.config/babysit-<kind> is a tmpfs mount
# (docker/run.js), so the secrets exist in memory only and vanish with the
# container; the bootstrap copy is removed so nothing lingers in /tmp.
for REMOTE_KIND in mac windows; do
    REMOTE_BOOTSTRAP=/tmp/.babysit-$REMOTE_KIND
    [ -d "$REMOTE_BOOTSTRAP" ] || continue
    REMOTE_HOME=/home/node/.config/babysit-$REMOTE_KIND

    # A mount point cannot be removed, only emptied; install -d also hands the
    # root-owned tmpfs (and the .config Docker created above it) to the user
    install -d -m 700 -o "$HOST_UID" -g "$HOST_GID" /home/node/.config "$REMOTE_HOME"
    cp -R "$REMOTE_BOOTSTRAP/." "$REMOTE_HOME/"
    chown -R "$HOST_UID:$HOST_GID" "$REMOTE_HOME"
    chmod -R u=rwX,go= "$REMOTE_HOME"
    rm -rf "$REMOTE_BOOTSTRAP"
done
unset REMOTE_KIND REMOTE_BOOTSTRAP REMOTE_HOME

# Bring claude into the cross-agent skills convention. Codex and OpenCode
# already discover ~/.agents/skills/ natively; claude only looks at
# ~/.claude/skills/, so symlink the cross-agent path into place when the
# user has populated it. Skipped if the target already exists (e.g. a
# claude-specific skills dir was bind-mounted in by setup.js).
if [ -d /home/node/.agents/skills ] && [ ! -e /home/node/.claude/skills ]; then
    gosu node ln -s /home/node/.agents/skills /home/node/.claude/skills 2>/dev/null || true
fi

# Source the host-mounted ~/.babysitrc as the runtime user so environment
# customisations use the same HOME and uid as the coding agent. `set -a`
# exports plain KEY=value assignments as child-process environment variables.
run_agent() {
    exec gosu node env HOME=/home/node bash -c '
        if [ -f /home/node/.babysitrc ]; then
            set -a
            # shellcheck source=/dev/null
            source /home/node/.babysitrc || exit $?
            set +a
            # Variables this session keeps out (launch menu / --env-exclude).
            # Unset before the account file, so only rc values are dropped.
            # The rc may leave set -u or a custom IFS behind; neither applies here.
            IFS=, read -ra babysit_rc_excluded <<< "${BABYSIT_RC_EXCLUDE:-}"
            for babysit_rc_name in "${babysit_rc_excluded[@]}"; do
                unset "$babysit_rc_name"
            done
            unset babysit_rc_excluded babysit_rc_name
        fi
        # Babysit settings from the web (src/settings/store.js) win over the
        # rc and its exclusions: Babysit itself needs them. Literal KEY=value lines.
        if [ -f /home/node/.babysit-settings.env ]; then
            while IFS= read -r setting_line || [ -n "$setting_line" ]; do
                [ -n "$setting_line" ] && export "${setting_line?}"
            done < /home/node/.babysit-settings.env
            unset setting_line
        fi
        # The Claude account chosen for this session wins over the rc.
        # Literal KEY=value lines, never evaluated as shell.
        if [ -f /home/node/.babysit-claude-account.env ]; then
            while IFS= read -r account_line || [ -n "$account_line" ]; do
                [ -n "$account_line" ] && export "${account_line?}"
            done < /home/node/.babysit-claude-account.env
            unset account_line
        fi
        # Hot-swappable account: the token moves into the Claude credentials
        # file, which Claude re-reads before every request, so Babysit can
        # switch subscriptions mid-session. The env token would outrank it.
        if [ "${BABYSIT_CLAUDE_HOT_SWAP:-}" = 1 ]; then
            babysit-claude-token < /home/node/.babysit-claude-account.env || exit $?
            unset CLAUDE_CODE_OAUTH_TOKEN
        fi
        # Antigravity settings: host snapshot merged into the state volume,
        # after the rc so an rc GEMINI_API_KEY can pick the API provider
        if [ -f /usr/local/bin/antigravity-settings.py ]; then
            python3 /usr/local/bin/antigravity-settings.py "$@" || exit $?
        fi
        exec "$@"
    ' babysit-agent "$@"
}

# Headless probes and other one-shot Docker commands keep ordinary exec
# semantics. Only the tmux-supervised agent needs the early-exit handshake.
if [ "${BABYSIT_SUPERVISED_SESSION:-0}" != "1" ]; then
    run_agent "$@"
fi

if [ -z "${BABYSIT_EXIT_SENTINEL:-}" ]; then
    printf 'Missing supervised-session exit sentinel\n' >&2
    exit 1
fi

# Preserve the frontend before wrapping Codex/OpenCode in their supervisor.
capture_agent=""
case "${1:-}" in
    claude|codex|opencode) capture_agent="$1" ;;
    agy) capture_agent="antigravity" ;;
    python3)
        if [ "${2:-}" = "/home/node/.babysit-capture/capture.py" ] && [ "${3:-}" = "launch" ]; then
            capture_agent="${4:-}"
        fi
        ;;
esac

# Only supervised interactive sessions own effort controls. Authentication
# probes above keep their original process and protocol.
case "${1:-}" in
    codex|opencode) set -- node /opt/babysit-effort/launch.mjs "$@" ;;
    python3)
        # Completion capture execs the native agent. Keep that prefix around
        # both managed children so effort controls and completion hooks coexist.
        if [ "${2:-}" = "/home/node/.babysit-capture/capture.py" ] && [ "${3:-}" = "launch" ]; then
            case "${4:-}" in
                codex|opencode) set -- node /opt/babysit-effort/launch.mjs "$@" ;;
            esac
        fi
        ;;
esac

# Docker can spend seconds closing attach streams after the agent process has
# already exited. Keep a tiny supervisor around so Babysit's monitor sees this
# marker immediately and can release the foreground tmux client while Docker
# finishes its bookkeeping in the detached cleanup process.
agent_pid=""
agent_interrupted=0

# Invoked indirectly by the signal traps below.
# shellcheck disable=SC2317
forward_signal() {
    local signal="$1"
    agent_interrupted=1

    [ -n "$agent_pid" ] || return
    kill "-$signal" "$agent_pid" 2>/dev/null || true
}

trap 'forward_signal HUP' HUP
trap 'forward_signal INT' INT
trap 'forward_signal TERM' TERM

set +e
# An explicit stdin duplication prevents non-interactive Bash from replacing
# the asynchronous child's terminal input with /dev/null.
run_agent "$@" <&0 >&1 2>&2 &
agent_pid=$!

# A trapped signal interrupts wait before the child necessarily exits. Reap it
# fully so the marker never races a still-running agent or credential write.
while kill -0 "$agent_pid" 2>/dev/null; do
    wait "$agent_pid"
    agent_status=$?
done
wait "$agent_pid" 2>/dev/null
wait_status=$?
if [ "$wait_status" -ne 127 ]; then agent_status=$wait_status; fi
set -e

# The pane can vanish before the host polls its terminal marker. Persist the
# native exit first; host shutdown remains recoverable even if a signal handler
# made the child return zero. Receipt failure must never masquerade as success.
# The helper also appends the live `exit` event; it persists the durable
# receipt only when BABYSIT_RECOVERY_IDENTITY=1 (sandboxes keep no receipt).
if [ -n "$capture_agent" ] && [ -n "${BABYSIT_COMPLETION_LAUNCH_ID:-}" ]; then
    if ! gosu node python3 /home/node/.babysit-capture/capture.py exit "$capture_agent" "${agent_status:-1}" "$agent_interrupted"; then
        printf 'Could not persist native session exit receipt\n' >&2
    fi
fi

trap - HUP INT TERM
marker_status="${agent_status:-1}"
# Keep old monitors from treating a signal-handling CLI's zero as user closure.
if [ "$agent_interrupted" = "1" ] && [ "$marker_status" = "0" ]; then marker_status=143; fi
printf '\r\n__BABYSIT_AGENT_EXIT__:%s:%s\r\n' "$BABYSIT_EXIT_SENTINEL" "$marker_status"
exit "${agent_status:-1}"
