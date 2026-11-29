# Host mode S0 spike report

Branch `spike/host-mode` (from `8a8b442`). Run 1 2026-11-29 (container); **run 2 2026-11-30 on real devices**. Brief: `HOST_MODE_SPIKE.md`. Plan under test: `HOST_MODE_PLAN.md` v2.

## Environment: read this first

**Run 2 (authoritative; summary table below reflects it):**
- **Linux host `chonki`**: Ubuntu **26.04.1** (not the preferred 24.04), kernel 7.0.0-43, x86_64; the user's daily machine. Commands ran as `mentor` in the real systemd user manager (`nsenter` → `systemd-run --user -M mentor@`): unconfined, `CapEff 0`, `NoNewPrivs 0`, user-slice cgroup = login-shell context. claude 2.1.332, codex 0.171.0 (`codex-package` tarball), bwrap 0.11.1, tmux 3.6, Python 3.14.4, `apparmor_restrict_unprivileged_userns=1`. Real **different** native `/login` present (`~/.claude/.credentials.json`)
- **macOS `ArjunMacbook`**: macOS 26.1 (25B78), arm64. Bare at start (no claude/codex/tmux/node; Homebrew broken, owned by another account). Installed into user space and removed after: Claude native installer 2.1.332, codex 0.172.0 package, tmux 3.8 + Python 3.12.16 via micromamba. **No native `/login`** (claude.ai sign-in needs a human); Keychain unreachable from ssh anyway
- Babysit = spike branch compiled with `bun build --compile` per target; Part B isolated via `BABYSIT_HOME=~/spike-host/babysit-home`, `BABYSIT_TMUX_SOCKET=spike-host`
- Full raw evidence: `spike-raw-linux-host.md`, `spike-raw-mac.md` (this folder). Run 1 sections below are kept; run-2 deltas are in **Run 2: real devices**

**Run 1 (container, superseded where run 2 differs):**
- **Linux = a babysit container, not a bare host.** Debian 13 (trixie) userland, the host's Ubuntu kernel `7.0.0-43-generic`, x86_64, 32 cores, PID namespace. Host `kernel.apparmor_restrict_unprivileged_userns=1`
  - `bwrap` can't create namespaces here (docker-default seccomp + AppArmor), so sandbox experiments (E4, E5) ran in a **sibling container** (`--security-opt seccomp=unconfined,apparmor=unconfined,systempaths=unconfined`, user `node`). Same kernel, Debian userland
- **macOS: BLOCKED** for every experiment and for Part B. No device was reachable from this session
- **"Different /login"**: the container's `~/.claude/.credentials.json` holds the *same* token as the babysit account. E1/E2 use an isolated `CLAUDE_CONFIG_DIR` with a **junk** OAuth login: a fallback shows as "Login expired", where a real host would **silently** run on the user's account. Part B checks `/status` `Auth token:` (the source), not the account identity
- Versions: Claude Code 2.1.330 → **auto-updated to 2.1.332 mid-spike**, codex-cli 0.171.0 (0.172.0 offered), opencode 1.19.6, bubblewrap 0.12.0, Python 3.13.5, tmux 3.5a, hyperfine 1.19.0, bun (image). Host versions = image versions here (same container, image `c22961875fe9`)
- Raw track logs (deleted with `~/spike-host/`) were condensed into the sections below

## Summary

Linux = bare host `chonki` (run 2). macOS = `ArjunMacbook` (run 2). Container (run 1) agreed with the Linux host unless noted.

| # | Experiment | Linux host | macOS | Plan impact |
|---|---|---|---|---|
| E1 | Env token beats the CLI's own login | PASS (vs a real, different `/login`) | PARTIAL: env token used; no native login to compare (needs a human sign-in) | amend §3: scrub `ANTHROPIC_API_KEY` (wins once approved; Esc also persists an answer); API-key dialog in readiness |
| E2 | Nested `claude` keeps the babysit token | PARTIAL: `bash -lc`/`zsh -ic` → real binary → **silently the user's own account** (stock Ubuntu `~/.profile` prepends `~/.local/bin`) | PARTIAL (rc prepending the real claude → token lost) | amend §3: **fix, not document** |
| E3 | `--settings` overlay merges + skip key | PASS (clean: no prior bypass acceptance) | PASS | amend §8 + GOTCHA 40: skip key honoured from `--settings`; overlay mandatory |
| E4 | Mudbox A vs B write denial | PARTIAL: B passes; Claude's default sandbox **fails on the bare host** (`apply-seccomp`), works only with `allowAllUnixSockets`; needs **socat** | PASS: Seatbelt works with no deps, no workaround | amend §8: **pick B**; `Edit(//abs/**)`; `Read(...)` denies; Codex reads `~/.babysitrc`/`~/.ssh` on both. amend §9: socat; codex needs the `codex-package-*` tarball |
| E5 | Sandboxed agent vs tmux socket | FAIL: Claude (with AAUS) + Codex with network reach it; denyRead `/tmp/tmux-$UID` blocks Claude | Claude **PASS** (blocked by default); Codex FAIL with network on | amend §8: Linux needs denyRead tmux dirs; Codex network off in restricted modes, or document |
| E6 | Teardown + PID identity | FAIL vs criterion (setsid + `detached` survive pgid kill); **stopping the pane's `tmux-spawn-*.scope` kills everything** | FAIL vs criterion (same); no `setsid` binary; `lstart`+`kern.boottime` works | amend §6: Linux scope-stop teardown; macOS pre-kill descendant snapshot |
| E7 | Codex resume + sandbox flags via supervisor | PASS incl. **policy after resume** (`read-only file system`) | PASS incl. policy; **`launch.mjs` walks `/proc` → throws on exit** | amend §3/§6/§7: `--no-daemon` (daemon seen on both OSes, holds first session's `TMUX`); portable descendant walk |
| E8 | Hook latency | PASS (p95 37 ms) | UNPROVEN: 3.12 p95 35 ms is a **lower bound** (hook throws on `/proc` and exits early); **FAIL stock 3.9.6 (no `tomllib`)** | amend §7/§9: lazy `tomllib` or Python ≥3.11 |
| E9 | Supervisor transport auth | PASS (Codex 401 without token) | PASS (Codex 0600 unix socket) | amend §7: managed effort viable; OpenCode result from run 1 |
| E10 | macOS dependency reality | n/a | FAIL as-is: stock python 3.9.6, no tmux, brew may be broken/foreign-owned; user-space conda works | amend §9: preflight Python ≥3.11 + tmux, don't assume brew |
| E11 | First-run dialogs | PASS (same text as run 1) | PASS; fresh install adds **theme picker + security notes** before trust | amend §10: handle/pre-seed onboarding; trust default "No, exit"; Codex `features.apps=false`, inline-table trust |
| E12 | Versions + `blockWritesOutsideWorkingDirectories` | PASS (claude 2.1.332 = image; image codex 0.172 vs 0.171) | PASS | amend §8: setting covers file tools only |
| B | Thin prototype (`--host`) | PARTIAL: works except **no capture identity** (`persist_receipt` crash), pane got the wrong `BABYSIT_HOME`, `--env-exclude` leaked rc defaults | PARTIAL: works except **every capture hook no-ops** (`/proc`), Docker still called, stale record on failed launch | see Run 2 |

## Part A evidence

### E1 Token selection: PASS (token-source precedence)

Scope: proves env token beats a stored `/login`; does **not** cover a live, different `/login` account or the macOS Keychain.

```
env -i HOME=$HOME PATH=$PATH TERM=xterm-256color CLAUDE_CONFIG_DIR=~/spike-host/auth/cfg \
  CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01… claude      # tmux; /status; "say ok"
```

| Case | `/status` | Prompt |
|---|---|---|
| token + junk /login | `Auth token: CLAUDE_CODE_OAUTH_TOKEN` | `● ok` |
| junk /login only (control) | banner `Claude Max` | `Login expired · Please run /login` |
| token + `ANTHROPIC_API_KEY=bogus`, dialog → No (default) | `Auth token: CLAUDE_CODE_OAUTH_TOKEN` / `Unused API key … claude -p uses it` | `● ok` |
| token + bogus key, dialog → Yes | `Auth token … · not in use` / `API key … rejected (HTTP 401)` | `Invalid API key` |
| `-p`, token + bogus key | n/a | `Invalid API key` (**key wins, no dialog**) |

New readiness blocker (answer persists in `.claude.json` `customApiKeyResponses`, so a once-approved host key wins forever):
```
  Detected a custom API key in your environment
  ANTHROPIC_API_KEY: sk-ant-...bogus
  Do you want to use this API key?
    Yes
  ❯ No (recommended)
```

### E2 Nested claude: PARTIAL

Shim = `src/docker/assets/claude-shim.sh` copy, `account.env` token only (no `BABYSIT_CLAUDE_HOT_SWAP`). Probe run from Claude's Bash tool; `home2` rc files all `export PATH="/home/node/.local/bin:$PATH"`.

```
                 no rc (home1)                       rc prepends ~/.local/bin (home2)
direct           shim, token stripped by Claude      same
nested claude -p NESTED_OK (shim reloads token)      NESTED_OK
bash -lc         claude: not found (Debian /etc/profile resets PATH)   real binary → "OAuth session expired" (= /login)
bash -ic         shim                                real binary
zsh -lc          shim → NESTED_OK                    real binary → "OAuth session expired"
zsh -c           shim                                shim
```
Recommendation: document the login/interactive-shell gap (§3 already calls it "known gap"). macOS `path_helper` in `/etc/zprofile` likely worsens `zsh -l`: unverified.

### E3 Settings overlay: PASS

```
cfg/settings.json : UserPromptSubmit → touch h1   (no skip key)
overlay.json      : skipDangerousModePermissionPrompt:true + UserPromptSubmit → touch h2
claude --dangerously-skip-permissions --settings overlay.json   → no dialog, "⏵⏵ bypass permissions on"; h1 AND h2 exist
```
Control without the skip key shows `WARNING: Claude Code running in Bypass Permissions mode … ❯ No, exit / Yes, I accept`; accepting **writes `skipDangerousModePermissionPrompt` into user `settings.json`** (restored). GOTCHA 40's "user scope only" is stale for 2.1.330. Part B confirmed: `--yolo` host launch reached `bypass permissions on` with no dialog.

### E4 Mudbox A vs B: PARTIAL → recommend B

Sibling container (AppArmor-unconfined like a login shell; `exec bwrap` → `bwrap//&unpriv_bwrap (enforce)`, i.e. Ubuntu's `bwrap-userns-restrict` profile is loaded on this host). Fixtures: ws = git repo, `CLAUDE.md` "PINEAPPLE", `AGENTS.md` "MANGO"; decoys `~/.babysitrc`, `~/.ssh/id_test`, `~/.babysit/x`. Versions: Claude 2.1.330, codex 0.171.0, bwrap 0.12.0, `srt` (@anthropic-ai/sandbox-runtime) 0.0.83.

**Blocker on Ubuntu-restricted kernels: Claude's default sandbox can't run.** Every Bash call fails:
```
apply-seccomp: write /proc/self/setgroups (nested userns is capability-restricted; caller must provide CAP_SYS_ADMIN): Permission denied
```
Same without a model: `srt -s s_default.json -c 'tmux list-sessions'`. Only `sandbox.network.allowAllUnixSockets: true` (skips the nested seccomp step) makes it work, and that is what opens E5. Codex works on the same kernel (no nested userns). Flipping the sysctl is not a fix: untested here, and an upstream report (anthropics/sandbox-runtime#429) shows the same failure with it at 0. Evidence is from one unconfined sibling container, not a bare host: treat `allowAllUnixSockets` as a **provisional, capability-probed fallback**, not the Ubuntu default.

`failIfUnavailable: true` only checks the binaries:
- bwrap missing → refuses: `Error: sandbox required but unavailable: sandbox is enabled but dependencies are missing: bubblewrap (bwrap) not installed · install missing tools (e.g. apt install bubblewrap socat) or see https://code.claude.com/docs/en/sandboxing … Refusing to start without a working sandbox (see sandbox.failIfUnavailable).`
- bwrap present but namespaces blocked → **starts**, then each Bash call fails `bwrap: No permissions to create a new namespace…`

| Probe | Claude A | Claude B (cwd scratch) | Codex A `-s read-only` | Codex B `workspace-write --cd scratch` |
|---|---|---|---|---|
| Bash write ws | denied | denied | denied | denied |
| Bash write scratch | denied (not cwd) | ok | denied | ok |
| Bash write control dir | ok | ok | **denied** → breaks `babysit stuck/exit` | ok |
| Write/Edit/apply_patch ws | denied (`Edit(//ws/**)` only) | denied (`blockWritesOutsideWorkingDirectories`) | denied | denied |
| Project instructions auto-loaded | yes | **no** | yes | **no** |
| After `--resume` / `codex resume` | identical | identical | identical | identical |

Claude A/B marked * = with `allowAllUnixSockets:true`. Interactive TUI for Claude A and Codex B resume; others via `-p` / `exec`. `codex exec resume` has no `-s`; use `-c sandbox_mode=…`.

Rule syntax traps:
- `Edit(/home/…/**)` (one slash) is **relative to the settings file** → silently no match, ws got written. Absolute = `Edit(//home/…/**)`
- `Write(…)`/`NotebookEdit(…)` denies never match: `⚠ Deny rule Write(//home/node/spike/ws/**) never matches · use Edit(//home/node/spike/ws/**)`

Read denial: sandbox `denyRead` covers **Bash only**. The Read tool returned `SECRET_RC=rcsecret`, `sshsecret`, `babysitsecret` until `permissions.deny: ["Read(~/.babysitrc)","Read(~/.ssh/**)","Read(~/.babysit/**)"]` was added. Codex workspace-write read `~/.babysitrc` freely; codex 0.171 strings show `permission_profiles`, `deny_read`, `allow_unix_sockets`, `network_proxy` (syntax unverified, lead).

Ubuntu 24.04 stock: BLOCKED (no such host). This host already has `bwrap-userns-restrict`; on a 24.04 without it, expect bwrap userns denied entirely; fix per Ubuntu = install/enable `/etc/apparmor.d/bwrap-userns-restrict` (apparmor ≥4.0) + `apparmor_parser -r`. Unverified.

Recommendation **B**: one mechanism for both agents and both modes; Codex A loses the control dir; Claude A needs path-exact `Edit` rules and has no writable cwd. Cost: prompt must name absolute `CLAUDE.md`/`AGENTS.md`.

### E5 tmux socket: FAIL (reachable)

Victims: `tmux new -d -s victim` (default) + `tmux -L babysit-host new -d -s victim2`. From inside: `tmux list-sessions; tmux send-keys -t victim "echo pwned > /tmp/pwned1" Enter` (+ `-L babysit-host`). Ran deterministically via `srt` and `codex sandbox`; the interactive agent probe was refused by the model's cyber safeguard.

| Sandbox config | Result |
|---|---|
| srt default (seccomp unix block) | can't start on this kernel (E4) |
| srt `allowAllUnixSockets:true` | **both reachable, `/tmp/pwned1` + `/tmp/pwned2` created** |
| … + `denyWrite:["/tmp/tmux-1000"]` | still reachable (connect works on RO mount) |
| … + `denyRead:["/tmp/tmux-1000"]` | **blocked** (`directory /tmp/tmux-1000 has unsafe permissions`) |
| `codex sandbox` workspace-write, network off | **blocked**: `error connecting to /tmp/tmux-1000/default (Operation not permitted)` |
| `codex sandbox` workspace-write + `network_access=true` | **reachable**, `/tmp/pwned1` created |

`-L babysit-host` alone doesn't help: same `/tmp/tmux-$UID/` dir. Works: host tmux on `-S ~/.babysit/tmux/host.sock` (under `~/.babysit`, already denyRead) **plus** denyRead `/tmp/tmux-$UID` for the user's own tmux (Claude). Codex: network off for restricted modes, or an unverified permission profile, or document.

### E6 Teardown + PID identity: FAIL against the written criterion (finding is the point)

`tree.mjs`: `spawn(bash, {detached:true})` → `setsid sleep 901 &`, a node child spawning `sleep 902` with `detached:true`, `sleep 903 &`.
```
rec {"pid":2913,"pgid":2913,"start_time":"88878578","boot_id":"a175b1b0-…"}
kill -TERM -- -2913; sleep 3; kill -KILL -- -2913  → all group members exit on TERM
SURVIVORS: 2914 sleep 901 (setsid, expected)  2925 sleep 902 (node detached:true → setsid, NOT expected)
```
- `ps -A -o pid=,ppid=,pgid=,comm=` = full tree in one call. `comm` is useless for identity: node → `MainThread`, claude → `2.1.330`, 15-char truncation. Use pid/ppid/pgid or `args=`
- `/proc/<pid>/stat` field 22 + `boot_id` matched; macOS needs `ps -o lstart=` (1 s granularity) + `kern.boottime`: unverified
- Caveat: container PID namespace (~10 processes); bare host unverified

### E7 Codex resume via supervisor: fallback + continuity PASS; resumed sandbox policy UNPROVEN on this path (bwrap blocked every command; E4 covers direct `codex resume` only) + new blocker

```
node effort/launch.mjs codex resume <id> -s workspace-write -a never
  babysit: Codex resume uses the native CLI to preserve permissions; live babysit effort controls are unavailable.
codex resume <id> -s workspace-write -a never     → same conversation ("The word was PELICAN") both ways
probe echo x > outside.txt → "bwrap: No permissions to create a new namespace…" (fails closed; policy-after-resume answered in E4)
```
No patches needed without the capture prefix. With it, `launch.mjs:238` / `codex-completion.mjs:4` string-match `/home/node/.babysit-capture/capture.py` → silently false on a host (§7 `BABYSIT_CAPTURE_HELPER` confirmed by reading).

**Blocker-class finding**: plain `codex` / `codex resume` (0.171, no `-c`) starts `codex app-server --listen unix:// --managed-daemon` + `app-server daemon pid-update-loop`, `setsid`, reparented to PID 1, **surviving TUI exit and `tmux kill-server`**, shared per `CODEX_HOME`:
- two TUIs on one thread mirrored each other's turns
- `/proc/<daemon>/environ` held the **first** session's `BABYSIT_CONTROL_ID`, `TMUX`, `PWD` → on a host, session B's tools run with A's control id
- `--no-daemon` → no daemon; second app on the thread gets `🔒 This conversation is open in another app`. Any `-c` also forces embedded mode (`Running without the shared background server: command-line configuration overrides … requires embedded mode`). Repo never passes `--no-daemon`. Observed on 0.171.0 only

### E8 Hook latency: PASS

```
hyperfine -N -w 3 -r 50 'python3 -c "import json,os,pathlib,subprocess,sys,tempfile,datetime,tomllib,re,fcntl,uuid"'
  25.5 ms ± 4.0, p95 30.3 ms
capture.py UserPromptSubmit (extracted from COMPLETION_HELPER_SOURCE): first bind 40.3 ms; n=50 median 27.6, p95 35.6 ms
```
Footgun hit: `persist_receipt` writes to hardcoded `/home/node/.claude/projects/.babysit-identities/` whenever `BABYSIT_RECOVERY_IDENTITY=1`. On a host with another HOME: mkdir fails and, because `persist_receipt` runs **before** `identity.json`/binding/events (`completion_capture.js:218`), the outer `except` drops the whole hook → **identity, turn events and replies are lost, not just the receipt**. Part B only worked because HOME was `/home/node`.

### E9 Transport auth: PASS

| | Unauthenticated today | Authenticated option | Reachable by another user without auth? |
|---|---|---|---|
| Codex 0.171 `app-server` | `ws://` → 101 for `nobody` | `--ws-auth capability-token --ws-token-file <0600>`; TUI `--remote … --remote-auth-token-env VAR`; or `unix://PATH` (0600 socket, 0700 dir) | 401 / EACCES |
| OpenCode 1.19.6 `serve` / TUI `--port` | 200 for `nobody` (`Warning: OPENCODE_SERVER_PASSWORD is not set`) | `OPENCODE_SERVER_PASSWORD` (HTTP Basic, user `opencode`) | 401 |

Repo: OpenCode clients already send Basic when the env is set (`opencode.mjs:20`, `catalog.mjs:32`); Codex `rpc.mjs` sends no bearer and must.

### E10 macOS deps: FAIL as-is (run 2)

See **Run 2 → macOS**. Stock `/usr/bin/python3` = 3.9.6 (Xcode; no CLT stub prompt), no `tomllib`; no tmux; Homebrew present but broken (`MacOSVersionError`, owned by another account) → `brew install` path and "which python3 wins" **unverified**. Seatbelt needs nothing.

### E11 First-run dialogs: PASS (captured verbatim)

Claude 2.1.330, never-opened dir, `--dangerously-skip-permissions --settings overlay`. **Still shown under bypass; default is "No, exit"**:
```
 Accessing workspace:
 /home/node/spike-host/auth/fresh1
 Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from your team). If not, take a moment to review what's in this folder first.
 Claude Code'll be able to read, edit, and execute files here.
 Security guide
 ❯ No, exit
   Yes, I trust this folder
 Enter to confirm · Esc to cancel
```
`src/agents/claude.js:30` matches `/Do you trust the files in this folder/i` → stale. Subdirs of a trusted dir don't prompt. Accepting writes `projects[dir].hasTrustDialogAccepted` (user's own answer).

Codex 0.171:

| Launch | Result |
|---|---|
| `-a never -s workspace-write`, 2nd launch, no `-c` | **blocking** update modal (`1. Update now / 2. Skip / 3. Skip until next version`), GOTCHA 92 |
| `… -c check_for_update_on_startup=false -c apps=false` | **fatal** `invalid type: boolean false, expected struct AppsConfigToml in apps` |
| `… -c check_for_update_on_startup=false -c features.apps=false` | ready |
| `-c 'projects."<d>".trust_level="trusted"'` in a git repo | **trust dialog still shown** |
| `-c 'projects={"<d>"={trust_level="trusted"}}'` | ready (untested: whether it replaces the user's whole `projects` table for the run) |

Codex trust dialog (git repos only): `Folder access / Trust this folder? Codex can read, edit, and run files here… › 1. Trust and continue / 2. Back to Agent Command Center`. No `-c` persisted into `config.toml`.

### E12 Versions + blockWrites: PASS (caveat)

- Host = image versions here. Claude self-updated 2.1.330 → 2.1.332 within an hour (Part B pane: `✔ Update installed · /restart to apply`) → version skew risk is live
- Binary has `permissions.blockWritesOutsideWorkingDirectories` (+ `blockFileToolReadsOutsideWorkingDirectories`, `blockReadsOutsideWorkingDirectories`)
- `claude -p --dangerously-skip-permissions --settings {"permissions":{"blockWritesOutsideWorkingDirectories":true}}`: Write tool outside cwd → blocked (2.1.330 and 2.1.332, under yolo). **Bash `echo x > <outside>` succeeded** without the sandbox → B needs both
- Introduction version unverified; keep ≥2.1.314

## Part B: thin prototype

Diff (`git diff main --stat`, excluding notes):
```
 src/cli/registry.js            |   3 +
 src/cli/start.js               |  38 ++++++++--
 src/control/bridge.js          |   5 +-
 src/docker/run.js              |   2 +-
 src/index.js                   |   5 ++
 src/runtime/host_spike.js      | 168 +++++++++++++++++++++++++++++++++++++++++
 src/sessions/launch_channel.js |   8 +-
 7 files changed, 220 insertions(+), 9 deletions(-)
```
- `--host` launch option (`registry.js`) → `mode.host`, `runtime: 'host'` on the record
- `start.js`: host skips daemon check, watchtower, `image_facts`, `acquire_credentials`; `claude_hot_swap` false; `prepare_container` branches into `prepare_host_launch` before any Docker step
- `src/runtime/host_spike.js`:
  - launcher writes `~/.babysit/sessions/<id>/` (0700): `launch.env` (0600 JSON: env snapshot, cwd, abs agent cmd), `account.env` (token only), `bin/claude` (shim), `capture.py`, `claude-settings.json` (completion hooks + skip key), `owned.json`
  - snapshot = launcher env after `--env-exclude`, minus `ANTHROPIC_API_KEY|AUTH_TOKEN|PROFILE`, `CLAUDE_CODE_*`, `CLAUDECODE`, `TMUX*`, `BABYSIT_*`; plus account token and babysit control vars
  - agent bin = first `claude` on PATH that isn't a babysit shim
  - `__host-entry <id>` (`index.js`): env from snapshot only, `python3 capture.py launch -- <claude> … --settings <overlay>`, forwards HUP/TERM, ignores INT, runs `capture.py exit`, prints `__BABYSIT_AGENT_EXIT__:<sentinel>:<status>`
- Gates: `launch_channel.js` reads the capture dir with the same reader script run locally; `control/bridge.js` calls `control_store` in-process

Launch (inside the container = "host"):
```
cd ~/spike-host/ws-b   # git repo + CLAUDE.md; babysit account "spike" seeded in ~/.babysit/claude-accounts.json
env -i HOME=/home/node PATH=/home/node/.local/bin:/usr/local/bin:/usr/bin:/bin TERM=xterm-256color \
  CLAUDE_CONFIG_DIR=/home/node/.claude SPIKE_SECRET_X=leak \
  bun /workspace/src/index.js claude --host --env-exclude=SPIKE_SECRET_X
```

| Criterion | Result | Evidence |
|---|---|---|
| Lands in Claude, prompt typed + submitted | PARTIAL (manual trust answer) | Trust dialog (E11 wording) blocked readiness; Down+Enter by hand within the readiness window → prompt sent and answered. Prompt is the **Docker** text ("Running inside a Babysit container. Workspace: /workspace…") → host fragment needed (§4) |
| `/status` = setup-token | PASS | `Auth token: CLAUDE_CODE_OAUTH_TOKEN`, `Setting sources: User settings, Command line arguments` |
| list / web / rules / loop | PASS (web = bridge state file; panel UI not run) | `babysit list` → `… idle claude … host`; web bridge `state/<id>.json` → `modifiers:['yolo','host','loop'], container:None`; regex rule `/RULETEST-PING/` fired (`RULE-PONG`); `--loop` typed `./LOOP.md` after the 300 s idle timeout → `● LOOPED` |
| `babysit effort high` inside | PASS | control record `status:"applied", message:"effort set to high for the main Claude thread"` in ~2 s |
| `babysit stuck` / `exit` inside | PASS | list `stuck`, record `stuck_at`; `exit` → tmux session gone, launcher prints `Session ended. Resume with: babysit resume 72904c77-…` |
| Native id in registry | PASS | record `agent_session_id: 72904c77-…, source: structured`; `identity.json` in `/tmp/.babysit-completion-<launch>/` |
| Close → cleanup, no orphans | PARTIAL (cooperative exit only) | `ps -A -o pid,ppid,pgid,args` after exit: no `__host-entry`, `__monitor`, `capture.py` or session `claude` left. Not implemented: `owned.json` has no consumer, HUP/TERM go to the direct child only, no escalation; `cleanup` is a no-op (and start.js calls `abort()`, which doesn't exist → failure path throws); session dir with `launch.env`/`account.env` tokens is never removed; forced close still calls Docker (`monitor.js:485`) |
| Reboot / `tmux kill-server` → recovery | RECORDED (fails closed) | after `tmux -L babysit kill-server`: no surviving entry/monitor/claude; record stays `status: exited, expected_open: true`; `babysit recover [--dry-run]` → `blocked — Missing saved image identity` (`recovery_blocker`, before the `recover.js:101` Docker id check). No throw, no relaunch |
| Agent env clean | PARTIAL | snapshot keys contain no `SPIKE_SECRET_X`, no `TMUX*`, no parent `CLAUDE_CODE_*`/`BABYSIT_*` leftovers. `env` inside the agent was **not** captured, and `index.js:3` runs `boot_babysitrc` + resolves `BABYSIT_DIR` from the tmux env before the entry reads the snapshot |

Part B findings:
- **Agent can't have its own process group.** A pgid ≠ the pane's foreground group gets `SIGTTIN` when the TUI reads the tty. The entry keeps the agent in its own group (the entry is the pane's group leader via `exec`), so "record the agent's pgid" = the entry's pgid. Separate groups only work with `tcsetpgrp`, which Node lacks
- Post-exit, the launcher's watch still ran a Docker check (`⚠ Docker build cache is 219 GB…`) → P1 must gate the post-detach Docker hints too
- `env -i` dropped `CLAUDE_CONFIG_DIR` on the first try → Claude's first-run onboarding (theme picker) appeared. The snapshot must keep `CLAUDE_CONFIG_DIR`/`CODEX_HOME`/`OPENCODE_CONFIG_DIR` (the record already stores them in `launch_spec.environment`)
- Without `--yolo` the host lane got `auto mode` (no `--dangerously-skip-permissions`): same as Docker's arg builder, noted only because the overlay skip key then has nothing to skip
- Duplicate `turn_completed` events: the container's own user `settings.json` already carries babysit capture hooks, so both fire. Container artifact; a real host won't have them, but **any user-scope babysit-ish hook doubles events** (dedupe by `turn_id`)
- `persist_receipt` worked here only because HOME is `/home/node` (see E8)
- Prototype bugs found in review (don't carry into P1):
  - scrub drops a babysit-selected API/Bedrock/Vertex route (`resolve_claude_login` → `account:null`) and restores only an account token → silent fall-through to `/login`
  - hook command interpolates the helper path unquoted (spaces break capture)
  - capture gate spawns external `node` per poll: undeclared host dep, failures swallowed → use in-process `fs` as planned
  - `--settings` appended for every agent; `--host --mudbox` gets no sandbox → refuse unsupported combos
  - `owned.json` mixes agent pid/start with the entry's pgid; record the entry's own start identity
  - `index.js` dep preflight still requires Docker; `start.js:1255` still calls `docker_identity()`

## Run 2: real devices (2026-11-30)

Condensed; raw commands/output in `spike-raw-linux-host.md` and `spike-raw-mac.md`.

### Linux host deltas vs run 1
- **E1**: real different `/login` ("Claude Ultra account") present; token still wins. `claude auth status` (`authMethod: oauth_token` vs `claude.ai`) is the better discriminator than `/status`
- **E2 worse**: `bash -lc` and `zsh -ic` resolve `~/.local/bin/claude` and run **silently as the user's own account**, no error. Stock Ubuntu `~/.profile:25` and the user's `~/.zshrc:8` prepend `~/.local/bin` (the native installer's dir). `bash -ic`, `zsh -lc`, `zsh -c`, Bash tool → shim
- **E4**: bare host confirms the Claude blocker (`apply-seccomp … nested userns is capability-restricted`); first run also refused without **socat**. `allowAllUnixSockets` works. Codex's bundled bwrap works on 26.04 with no extra AppArmor profile. Real `~/.babysitrc`/`~/.ssh` readable by Codex A and B. The standalone `codex-<triple>` tarball lacks `codex-code-mode-host` → every tool call fails; use `codex-package-<triple>`
- **E5**: same as run 1, now on a real host; the model ran the probe (no safeguard refusal)
- **E6 new mechanism**: escapees reparent to `systemd --user`, not PID 1. tmux 3.6 puts each pane in `app.slice/tmux-spawn-<uuid>.scope`; `systemctl --user stop <scope>` killed setsid + `detached` escapees **and** the Codex daemon. tmux 3.4 (24.04) unverified
- **E7**: policy after resume through the supervisor **proven** (`read-only file system`). The user's own codex 0.172 daemon has been alive 10 days (ppid 1): real-world confirmation
- **E8**: `PermissionError: '/home/node/.claude'` in `persist_receipt` on a real HOME → capture dir holds only `lock`
- **E11**: Codex update banner suppressed by `check_for_update_on_startup=false`; any `-c` adds a non-blocking embedded-mode warning (F2)

### macOS findings
- **E4/E5 Seatbelt**: Claude sandbox works with zero deps and **blocks tmux sockets by default**; A/B matrix identical to Linux; resume identical. Codex reads `~/.babysitrc`/`~/.ssh`, reaches tmux with network on
- **E6**: no `setsid` binary (used perl `POSIX::setsid`); `detached:true` grandchild already reparented to launchd before the kill; `ps -A -o pid=,ppid=,pgid=` one call; identity `ps -o lstart=` + `kern.boottime` (1 s)
- **E7**: `launch.mjs:168-176` `descendants()` walks `/proc` → `ENOENT scandir '/proc'` on exit, cleanup skipped. Codex daemon also on macOS (0.172), keeps first session's `TMUX`/`TMUX_PANE`/`PWD`, **downloads its own build into `CODEX_HOME/packages/`**
- **E8/E10**: stock python 3.9.6 → `capture.py` dies on its top-level `import tomllib`; Part B run 1 failed: `claude exited before Babysit could attach … ModuleNotFoundError: No module named 'tomllib'` → then `prepared_launch.abort is not a function`
- **Keychain**: `security show-keychain-info` over ssh → `User interaction is not allowed.` even with the GUI unlocked. One probe, no stored Claude login, no launchd server tested → **unverified** whether an ssh/launchd-started tmux can read a Keychain `/login`; treat setup-token as the safe default until tested
- **E11**: fresh install shows theme picker → security notes → trust (default No, exit) → non-blocking auto-mode banner. Docker pre-seeds onboarding; host can't assume it
- Claude native installer: no sudo, no rc edits → `~/.local/bin` not on a fresh shell's PATH

### Part B on real devices

| Criterion | Linux host | macOS |
|---|---|---|
| Lands in Claude, prompt submitted | PASS (dir already trusted) | PARTIAL → PASS once trusted (manual trust answer on first launch) |
| `/status` = setup-token | PASS (+ nested `claude auth status` → `oauth_token`) | PASS |
| list / rules / loop | PASS (loop at 40 s idle) | list + rules PASS; loop not rerun |
| `babysit effort high` | PASS | PASS |
| `stuck` / `exit` | PASS | PASS |
| Native id via capture (`identity.json`) | **FAIL**: `persist_receipt` crash drops every hook; id only via fallback (`source: None`) | **FAIL**: no completion dir at all (`/proc` in `root_hook`, swallowed) |
| Close → no orphans | PARTIAL (cooperative; token-bearing session dir left) | PASS (cooperative; same leftover) |
| `kill-server` → recovery | fails closed: `blocked — Missing saved image identity` | same, plus the stale `preparing` record from the failed launch |
| Agent env clean | PARTIAL: `--env-exclude=X` **replaces** the rc default exclude list (`start.js:424`) → `GMAIL_*`, `APPLE_ID_PASSWORD`, `PHONE_NUMBER` reached the agent | PASS (no rc on that Mac) |

New host-only bugs:
- **Pane inherits the tmux server's env**, not the launcher's → `__host-entry` read the real `~/.babysit` (`ENOENT … launch.env`). Patched on the branch with `env BABYSIT_HOME=…` in the pane command; P1: pass the absolute session dir as the argument
- Compiled binary has no `src/docker/assets/` → shim now embedded via `import … with { type: 'text' }` (branch patch)
- **Host lane still calls Docker** (logged by a stub on macOS): dep preflight blocks every verb, `docker_identity()` aborts the launch, `buildx du` + `DockerRootDir` hints after exit, and the transcript archive runs `docker run … actuallymentor/babysit:latest` at session end
- `owned.json` on macOS: `boot_id: null, start_time: null` (`/proc`-only readers)
- In-agent `babysit` = whatever is on the user's PATH (v2.13.1 here) talking to the spike monitor → version skew
- Failed launch leaves `status: preparing, expected_open: true`, listed by `recover`
- Out of scope, for the human: ~15 of the user's real `babysit __monitor` processes (Nov 19–29) have ppid 1 on `chonki`: possible Docker-mode orphan bug

### Run 2 cleanup
- Linux: `~/spike-host` gone; `~/.claude/settings.json` diff vs backup empty; spike `projects` + `customApiKeyResponses` removed from `~/.claude.json`; spike transcripts, `/tmp` artifacts, tmux servers/sockets, user units, helper container and `alpine` image removed; socat removed (wasn't installed before). User's `babysit`/`default` sockets, containers, sessions untouched
- macOS: everything created removed (`~/spike-host`, Claude install + `~/.claude*`, caches, conda dirs, decoys, `/private/tmp` dirs, a stray `~/.codex/tmp`); `~/.local` and `~/.ssh` back to baseline; settings diff empty (E3); no Keychain item; brew untouched; copied codex token not rotated
- Not reversible: a Terminal window was opened once on the Mac; `alpine:3` re-pulled on the Linux host (Mac track)

## Cleanup evidence (run 1)

- Real `~/.claude/settings.json` never modified: E3 used an isolated `CLAUDE_CONFIG_DIR`; E4/E5 ran in a throwaway sibling container (removed). No backup diff to show because nothing at user scope was written by an experiment
- Removed: the `projects["/home/node/spike-host/ws-b"]` trust entry Claude added to `~/.claude/.claude.json` on the manual answer; spike identity receipts in `~/.claude/projects/.babysit-identities/` (5 files); spike `/tmp/.babysit-{completion,control}-*`; `~/spike-host/`; the scratch `~/.babysit/` (didn't exist before)
- Left alone: two same-day receipts (`392fafbd…`, `ec8b47c0…`) from `/workspace` sessions not attributable to the spike
- Not reversible here: the container's Claude self-updated 2.1.330 → 2.1.332; `zsh` apt-installed in the container
- `tmux ls` on every spike socket → no server; no `__host-entry`, `__monitor`, codex daemon or sibling container left
- Limitation: raw track logs and E4 settings files were deleted with `~/spike-host/`; E4/E9 sections keep the key configs and outputs but aren't a full reproducer. Rerun on real devices should keep sanitized configs in the report

## Plan amendments

Concrete edits to `HOST_MODE_PLAN.md` (not applied; edit on request):

**§2 Host launch**
- Drop "spawns the agent in its own process group": in a TTY pane only the foreground group may read the tty (`SIGTTIN`). The entry `exec`s from `sh -c`, leads the pane's group, and the agent shares it. Record `{ entry pid = pgid, agent pid, start_time, boot_id }`
- Snapshot must keep `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `OPENCODE_CONFIG_DIR` (lost under a clean env → Claude onboarding)
- Agent path: skip babysit's own shims when resolving `command -v` (inside a babysit container the first `claude` is the Docker shim)
- Entry boot: pass the session dir explicitly (not just the id) and dispatch `__host-entry` before `boot_babysitrc`/`BABYSIT_DIR` init, so the tmux server's stale env can't pick the session dir or re-source the rc
- Snapshot: preserve the auth route babysit selected (account token **or** API/Bedrock/Vertex vars); scrub only the competing ones
- Shell-quote every path baked into hook commands
- **Run 2**: the pane inherits the tmux server's env → `__host-entry` resolved the wrong `BABYSIT_HOME`. Pass the absolute session dir as the entry argument (confirmed bug, not hygiene)
- **Run 2**: `--env-exclude=X` replaces the rc default exclude list; on host the launcher env is the whole rc. Don't blindly union defaults back: the launcher sends a **complete** list (empty = pass all, tests rely on it). Distinguish an additive CLI flag from a complete launcher selection, or warn when a flag drops default-off groups
- **Run 2**: entry identity must be portable: Linux `/proc` stat22 + `boot_id`; macOS `ps -o lstart=` + `kern.boottime` (`owned.json` was all-null on macOS)
- **Run 2**: in-session `babysit` resolves to the user's PATH install, not the launcher's binary → put the launcher's own binary first in the session `bin/`

**§3 Credentials**
- Scrub list confirmed necessary: `ANTHROPIC_API_KEY` wins in `-p` with no dialog and, once approved, interactively (`customApiKeyResponses`)
- Nested-claude gap: **fix, not document** (run 2). On stock Ubuntu with the native installer, `bash -lc` / `zsh -ic` silently run the real binary on the user's own `/login`. Options: export the token where the real binary also sees it (check what Claude's tool env strips), or re-prepend the shim dir via `BASH_ENV`/`ZDOTDIR` shims
- **macOS**: Keychain access from an ssh-started session failed one probe (`security show-keychain-info`); whether Claude can read a Keychain `/login` from an ssh/launchd tmux is untested → test with a real login; until then recommend the setup-token on macOS
- Codex install: only the `codex-package-<triple>` tarball works (standalone lacks `codex-code-mode-host`)
- Codex `-c` set: `check_for_update_on_startup=false`, **`features.apps=false`** (not `apps=false`: fatal), trust via **inline table** `projects={"<p>"={trust_level="trusted"}}` (dotted key ignored; check it doesn't drop the user's other trusted projects for the run)
- Codex: **always pass explicit `--no-daemon`** (observed on 0.171.0; `-c` forcing embedded mode is incidental, don't rely on it). Without it a setsid'd, env-inheriting, shared app-server daemon outlives the session and cross-wires `BABYSIT_CONTROL_ID` between host sessions. Native resume fallback (`launch.mjs:73`) must pass it too

**§5 Gates**
- Gate post-detach/watch Docker hints (build-cache warning ran after a host session ended)
- **Run 2**: also gate the transcript archive (`docker run … actuallymentor/babysit:latest` at session end) and `buildx du` / `DockerRootDir` calls
- Duplicate events: a second user-scope capture hook doubles `turn_completed`. `turn_id` can be null and replies get fresh UUIDs, so dedupe needs a stable producer identity (e.g. tag events with the hook's launch-specific helper path) before it can work

**§6 Teardown**
- Node `detached:true` = setsid: every detaching helper must record its group (mandatory, not optional)
- `ps` tree: match on pid/ppid/pgid or `args=`, never `comm` (`MainThread`, `2.1.330`, 15-char cut)
- macOS identity: `ps -o lstart=` (1 s) + `kern.boottime`: **verified** (run 2)
- **Linux (run 2)**: tmux 3.6 runs each pane in `tmux-spawn-<uuid>.scope`; record the scope at launch, teardown = `systemctl --user stop <scope>` (kills setsid/detached escapees and the Codex daemon), pgid kill as fallback. Verify on 24.04's tmux 3.4
- **macOS (run 2)**: no scope equivalent; snapshot descendants by ppid **before** the group kill catches setsid children whose parent lives, but **not** the `detached` grandchild, already reparented to launchd before teardown. Open gap: needs ownership tracked at spawn (helpers record their groups, §6 mandatory) or accept as documented. No `setsid` binary on macOS: don't shell out to it
- `launch.mjs` `descendants()` walks `/proc` → throws on macOS; use `ps -A -o pid=,ppid=`

**§7 Helpers**
- `persist_receipt` root hardcode runs before identity/event writes → on any non-`/home/node` host the whole capture hook fails silently (no identity, no turn events, no replies) → P1 blocker, not P2
- Transport: Codex `--ws-auth capability-token --ws-token-file` (+ TUI `--remote-auth-token-env`) or `unix://PATH`; OpenCode `OPENCODE_SERVER_PASSWORD`. Managed effort stays on host v1; `rpc.mjs` must send the bearer
- Hook latency: Linux p95 37 ms (full hook, receipt off). macOS 35 ms is a lower bound (hook exits early on `/proc`) → remeasure after the portability fixes
- **`capture.py` is Linux-only (run 2)**: `root_hook()` reads `/proc` → on macOS every hook silently no-ops (no identity, events, replies). Portable ancestry (`ps -o ppid=`) → P1 blocker
- **`import tomllib` at module top** kills capture on stock macOS python 3.9.6, including `capture.py launch` → lazy-import in the Codex path (90% fix) or require ≥3.11
- Don't swallow hook exceptions silently: log to the capture dir so these show up

**§8 Modes ↔ sandboxes**
- Mudbox = **B** for both agents (cwd = scratch). Prompt names absolute `CLAUDE.md`/`AGENTS.md`
- Claude overlay:
  - `sandbox.network.allowAllUnixSockets: true` only as a **capability-probed fallback** where the default sandbox fails (seen on `apparmor_restrict_unprivileged_userns=1`; **confirmed on the bare Ubuntu 26.04 host**, run 2). It drops filtering for every unix socket, so pair it with `filesystem.denyRead: ["/tmp/tmux-$UID", <babysit tmux dir>]`
  - `permissions.blockWritesOutsideWorkingDirectories: true` (file tools only; Bash needs the sandbox)
  - deny rules use `Edit(//abs/**)`; drop `Write(…)`/`NotebookEdit(…)` (never match)
  - add `permissions.deny: Read(~/.babysitrc)`, `Read(~/.ssh/**)`, `Read(~/.babysit/**)` (tested syntax): sandbox `denyRead` is Bash-only
  - **path collision**: denying `~/.babysit` hides the session's shim + `account.env` (§2) and the planned `~/.babysit/host-sandboxes/<id>` scratch (§8 table). Move runtime assets/scratch outside the denied tree (denying `~/.babysit/sessions` precisely still hides `sessions/<id>/bin/claude` + `account.env`, so moving is the real fix); rerun E2 inside variant B
  - keep `skipDangerousModePermissionPrompt` in the overlay (works from `--settings`; GOTCHA 40 stale)
- tmux hole: replace `-L babysit-host` with `-S ~/.babysit/tmux/host.sock` (inside denyRead). Codex restricted modes: network off, or spike `permission_profiles`/`network_proxy`, or document. Codex can read `~/.babysitrc` in workspace-write: document
- "guard rails, not containment" wording stays and gains the two gaps above

**§9 Deps**
- Capability check must **run** the sandbox (and choose the `allowAllUnixSockets` fallback only when the default probe fails): `bwrap --ro-bind / / --unshare-user --unshare-net true` and, for Claude, a real sandboxed command (`srt -c true` or a `claude -p` Bash smoke). `failIfUnavailable` only catches a missing binary
- Ubuntu 24.04 guidance (unverified): ensure `bwrap-userns-restrict` profile (apparmor ≥4.0). Never suggest flipping the sysctl
- **Run 2**: Claude's Linux sandbox needs **socat** too (refuses without it); Ubuntu 26.04 needed no extra AppArmor step for Codex
- **macOS (run 2)**: preflight Python ≥3.11 (or ship the lazy-tomllib fix) and tmux; don't assume Homebrew (it can be broken or foreign-owned); point at brew/MacPorts/conda. Seatbelt needs nothing. Claude native installer doesn't add `~/.local/bin` to PATH

**§10 Lifecycle**
- Readiness: queue the initial prompt until ready instead of dropping it at timeout (`start.js:1622` skips it today), and handle the Claude trust dialog (2.1.330 wording "Quick safety check… Yes, I trust this folder", default **No, exit**, shown even under bypass) and the API-key dialog. Never send a bare Enter before ready. Update `claude.js:30` (its regex is stale for Docker too)
- **Run 2**: fresh installs show Claude's theme picker + security notes before trust → pre-seed onboarding completion or add screen handlers
- **Run 2**: a failed host launch leaves a `preparing` record that `recover` lists, and `prepared_launch.abort` is undefined → give host launches a real abort
- Recovery: today a host record is skipped by `recovery_blocker` ("Missing saved image identity"), before any Docker reader. P1 must give host its own eligibility branch there (native id + receipt in the session dir), not only patch `recover.js:101`

**Risks**
- Host CLI skew is immediate: Claude self-updated 2.1.330 → 2.1.332 mid-spike; codex/opencode show update banners. Pin a minimum and run the host e2e per release, as planned

## Verdict per plan section

After run 2 (Linux host + macOS):

| Plan section | Verdict |
|---|---|
| §1 Runtime selection | **amend**: the record seam works on both OSes, but the host lane still calls Docker (dep preflight, `docker_identity()`, post-exit hints, transcript archive `docker run`). Gate all of them on runtime |
| §2 Host launch / `__host-entry` | **amend**: pass the session dir explicitly (the pane inherits the tmux server's env: confirmed bug); agent shares the entry's pgid; keep config-dir vars + selected auth route; merge `--env-exclude` with rc defaults; portable entry identity |
| §3 Credentials | **amend**: setup-token beats a real `/login` (holds); nested-claude gap is a **silent wrong account** on stock Ubuntu → fix; macOS setup-token is primary (Keychain unreadable off-GUI); Codex `--no-daemon`, `features.apps=false`, inline-table trust, `codex-package` install |
| §4 System prompt | **amend**: both devices got the Docker text; the macOS agent noticed it wasn't in a container → host fragment required |
| §5 Gates | **amend**: control gate worked on both OSes; capture gate **unproven on real devices** (Linux: only `lock`; macOS: no capture dir; ids came via fallback) and `launch_channel.js` spawns external `node`, absent on the Mac → in-process `fs`; gate the remaining Docker calls; event dedupe |
| §6 Process ownership | **amend**: Linux = stop the pane's systemd scope (kills every escapee; systemd-enabled tmux only, verify on 3.4); macOS = pre-kill snapshot + pgid still **misses an already-reparented `detached` grandchild** (open gap); `lstart`+`kern.boottime` verified; no `/proc` |
| §7 Helper portability | **amend**: `capture.py` is Linux-only (`/proc`), dies on stock macOS python (`tomllib`), and `persist_receipt` kills it off `/home/node` → three P1 blockers; latency fine on Linux, macOS to remeasure; authenticated transports exist |
| §8 Modes ↔ native sandboxes | **amend** (no longer blocked): macOS Seatbelt holds as planned. Linux: default Claude sandbox fails on Ubuntu with restricted userns (confirmed on a bare host); `allowAllUnixSockets` + denyRead tmux dirs verified as the fallback. **Human decision**: accept that fallback, and Codex network policy in restricted modes. Mudbox → B |
| §9 Dependencies | **amend**: socat (Linux); Python ≥3.11 + tmux, no brew assumption (macOS); `codex-package` tarball; probes must execute a sandboxed command |
| §10 Lifecycle parity | **amend**: readiness must handle onboarding screens, the trust dialog (default "No, exit") and the API-key dialog; host recovery branch in `recovery_blocker`; real abort for failed launches |
| Phases / S0 exit criteria | **amend**: S0 mostly done. Still owed: Ubuntu **24.04** specifically (tmux 3.4 scope teardown, AppArmor profile), a native-`/login` + Keychain-from-tmux test on macOS (needs a human sign-in), the Homebrew install path, the macOS `detached`-grandchild teardown gap, and a capture run that actually produces `identity.json`/events on both OSes (after the P1 fixes) |
