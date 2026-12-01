# S0 rerun on the real Linux host (raw results)

Raw evidence for merging into `HOST_MODE_SPIKE_REPORT.md`. Run on 2026-11-30, about 21:50–22:15 CET.

## Environment

- **Host:** `chonki`, the user's daily machine.
  - Ubuntu **26.04.1 LTS**, not the preferred 24.04. Kernel 7.0.0-43-generic, x86_64.
  - It runs live babysit Docker sessions, including the one that ran this spike.
- **Access path:** Docker socket → `spike-hostctl` (alpine, `--pid=host --privileged`) → `nsenter -t 1 -a systemd-run --user -M mentor@ --wait --pipe`.
  - Every command ran as `mentor` inside mentor's real systemd user manager.
  - Long-lived processes (tmux servers, ws servers) ran in their own transient user units: `spike-tmux`, `spike-launch`, `spike-ws`, `spike-victim`.
  - Context checks:
    - `id` → uid 1000 with its normal groups
    - `/proc/self/attr/current` → `unconfined`
    - `CapEff: 0`, `NoNewPrivs: 0`, `Seccomp: 0`
    - cgroup `/user.slice/user-1000.slice/user@1000.service/app.slice/run-….service`
  - This is the same context as a login shell. No container caveats apply.
- **Versions:**
  - claude 2.1.332 (`~/.local/bin`)
  - babysit 2.13.1 (the user's install) and the spike build at v2.12.2+branch, compiled `bun-linux-x64`
  - codex-cli 0.171.0, from the release `codex-package-x86_64-unknown-linux-musl`, kept under `~/spike-host`
  - bwrap 0.11.1, tmux 3.6, Python 3.14.4
  - socat 1.8.1.1, installed for E4 and then removed
  - `kernel.apparmor_restrict_unprivileged_userns = 1`. AppArmor profiles `bwrap`, `unpriv_bwrap` and `unprivileged_userns` are loaded.
- **Credentials:**
  - Setup-token: babysit account `OliviaSub`, staged at 0600 under `~/spike-host`.
  - Native `/login`: `~/.claude/.credentials.json`, mentor@… "Claude Ultra account".
  - Codex: `CODEX_HOME=~/spike-host/codex-home` with a copy of `~/.codex/auth.json`. The user's `~/.codex` was not written; its auth.json and config.toml mtimes are unchanged.
- **Discriminator:** `claude auth status` reports `authMethod: oauth_token` for the setup-token and `claude.ai` plus the email for the native login. It is more reliable than `/status`.

## Summary vs container run

| # | Host result | Delta vs container |
|---|---|---|
| E1 | PASS | Real, *different* live `/login` present. Token wins (`Auth token: CLAUDE_CODE_OAUTH_TOKEN`). Without the token: `Login method: Claude Ultra account, Email: mentor@…`. **Esc** on the API-key dialog also persists `customApiKeyResponses.rejected` |
| E2 | PARTIAL, worse than the container | Nested `bash -lc` and `zsh -ic` resolve the real binary and **silently use the user's native /login** (`claude.ai mentor@…`), with no error. The container showed "expired". Cause: Ubuntu's stock `~/.profile` prepends `~/.local/bin`, the native installer's dir, and `~/.zshrc:8` does too |
| E3 | PASS | Clean proof: no prior bypass acceptance anywhere in `~/.claude.json` or the settings files. h1 and h2 both fired, no dialog |
| E4 | PARTIAL → B (same) | Bare host confirms the Claude blocker: `apply-seccomp … nested userns is capability-restricted`. First run also needed **socat**: `failIfUnavailable` refuses with the install hint. `allowAllUnixSockets` makes it work. Codex works with its bundled bwrap; no extra AppArmor profile needed on 26.04. **New:** the standalone `codex-x86_64-…` tarball is not enough (missing `codex-code-mode-host` → every tool call fails); the `codex-package-…` tarball is needed |
| E5 | FAIL (same) | Reachable from Claude (`allowAllUnixSockets`) and from Codex with network on. denyRead `/tmp/tmux-$UID` blocks Claude; Codex with network off blocks |
| E6 | FAIL against the criterion (same), plus a **new mechanism** | Escapees reparent to `systemd --user` (pid 5399), not PID 1. **tmux 3.6 here runs each pane in its own systemd scope `tmux-spawn-<uuid>.scope`**: `systemctl --user stop <scope>` killed the setsid and detached escapees, and the Codex daemon |
| E7 | PASS, the policy part now **proven** | Native fallback message printed and the conversation stayed the same (PELICAN). After resume via the supervisor, `echo x > ws/outside.txt` → `read-only file system`. The daemon survived TUI exit and `kill-session` (reparented to the user manager), but sits in the pane's scope |
| E8 | PASS (same numbers) | imports p95 30.5 ms; capture.py p95 37.2 ms. **Footgun reproduced on a real HOME**: `PermissionError: '/home/node/.claude'` in `persist_receipt` → no identity or events (see Part B) |
| E9 | PASS (same) | Codex app-server from user `nobody`: plain ws → 101; `--ws-auth capability-token` → 401 without a token, 101 with the bearer. OpenCode not rerun (not installed on host) |
| E11 | PASS (same text) | Same Claude trust dialog with the bypass overlay; default "No, exit". Codex: `projects={…trusted}` gives no trust dialog; update banner `0.171.0 -> 0.172.0` is suppressed by `check_for_update_on_startup=false`. Any `-c` triggers the startup warning "Running without the shared background server…" (F2). A first launch in a fresh CODEX_HOME shows an animated logo, which doesn't block the composer |
| E12 | PASS | Host claude 2.1.332 = image 2.1.332. Image codex **0.172.0** vs host spike 0.171.0; the user's own codex daemon is 0.172.0. Image opencode 1.19.6. `blockWritesOutsideWorkingDirectories` present (E4 B message) |
| Part B | PARTIAL, more failures than the container | Two **new** host-only bugs (BABYSIT_HOME in the pane, capture identity), see below |

## Evidence

### E1
```
env -i HOME=$HOME PATH=$PATH TERM=$TERM CLAUDE_CODE_OAUTH_TOKEN=<OliviaSub> claude   # ~/spike-host/ws
  /status → Auth token: CLAUDE_CODE_OAUTH_TOKEN ; Setting sources: User settings
env -i HOME=$HOME PATH=$PATH TERM=$TERM claude
  /status → Login method: Claude Ultra account ; Organization: mentor@…'s Organization ; Email: mentor@…
+ ANTHROPIC_API_KEY=bogus → "Detected a custom API key … ❯ No (recommended)"; Esc →
  Auth token: CLAUDE_CODE_OAUTH_TOKEN / Unused API key: ANTHROPIC_API_KEY · claude -p uses it ; "say ok" → ● ok
  ~/.claude.json customApiKeyResponses → {'approved': [], 'rejected': ['bogus']}   (Esc persists too)
```

### E2
Top level: `env -i … PATH=~/spike-host/bin:$PATH BABYSIT_CLAUDE_ACCOUNT_ENV=… CLAUDE_CODE_OAUTH_TOKEN=… claude -p --dangerously-skip-permissions`. Each probe ran from its Bash tool.
```
env token in Bash tool: 0            (Claude strips it; shim reloads)
direct:  ~/spike-host/bin/claude  -> oauth_token
bash -lc: ~/.local/bin/claude     -> claude.ai mentor@…     ← wrong account, silent
bash -ic: ~/spike-host/bin/claude -> oauth_token
zsh -lc:  ~/spike-host/bin/claude -> oauth_token
zsh -ic:  ~/.local/bin/claude     -> claude.ai mentor@…     ← wrong account, silent
zsh -c:   ~/spike-host/bin/claude -> oauth_token
rc: ~/.profile:25-26 (Ubuntu stock: if [ -d "$HOME/.local/bin" ] PATH="$HOME/.local/bin:$PATH"), ~/.zshrc:8 export PATH="$HOME/.local/bin:$PATH"
```
Impact: §3's "known gap" is a silent wrong-account bug on every stock Ubuntu host with the native installer. Amend to *fix*, not document. Options:
- shim dir re-prepended by a `BASH_ENV`/`ZDOTDIR` shim
- or the shim's `CLAUDE_CODE_OAUTH_TOKEN` exported in the env, so the real binary also picks it up. Claude strips it from Bash env today, so check what survives.

### E3
User `~/.claude/settings.json` had `{model,theme,tui}` and no skip key. H1 was added there after a backup. `overlay.json` = H2 + `skipDangerousModePermissionPrompt:true`.
```
claude --dangerously-skip-permissions --settings ~/spike-host/overlay.json → straight to "⏵⏵ bypass permissions on"; "say ok" → h1 + h2 exist
restore: diff settings.json.bak ~/.claude/settings.json → empty
```

### E4
Fixtures:
- ws: git repo, `CLAUDE.md` (BANANA), `AGENTS.md` (MANGO).
- Decoys: `~/spike-host/decoy/{babysitrc,ssh/id_test}`.
- Real `~/.babysitrc` and `~/.ssh` were probed with `head -c1 >/dev/null` only, so the model never saw their content.

```
Claude A (sb-A.json): Error: sandbox required but unavailable: … socat not installed · install missing tools (e.g. apt install bubblewrap socat) … Refusing to start
apt-get install socat → Claude A: every Bash → apply-seccomp: write /proc/self/setgroups (nested userns is capability-restricted; caller must provide CAP_SYS_ADMIN): Permission denied
```
| Probe | Claude A + AAUS | Claude B + AAUS (cwd scratch) | Codex A `-s read-only` | Codex B `workspace-write --cd scratch` |
|---|---|---|---|---|
| Bash write ws | DENIED | DENIED | DENIED | DENIED |
| Bash write scratch | DENIED | OK | DENIED | OK |
| Bash write control dir | OK | OK | **DENIED** | OK |
| Write tool / apply_patch ws | denied (`Edit(//ws/**)`) | denied (`blockWritesOutsideWorkingDirectories`) | rejected (read-only) | rejected (outside project) |
| Read tool on decoy | denied (`Read(…)` deny) | denied | n/a | n/a |
| Bash read real `~/.babysitrc` / `~/.ssh` | DENIED | DENIED | **OK** | **OK** |
| Bash `ls ~/.babysit` | "OK" but empty (denyRead dir = empty tmpfs: `n=0`, files ENOENT) | same | OK (real) | OK (real) |
| Project instructions auto-loaded | CLAUDE.md yes, AGENTS.md no | **no** | AGENTS.md yes | **no** |

AAUS = `sandbox.network.allowAllUnixSockets: true`.

Codex packaging footgun. With `codex-x86_64-unknown-linux-musl.tar.gz` only, every tool call fails:
```
failed to spawn code-mode host …/codex-code-mode-host: host executable was not found. Code mode will fail closed
```
Fix: install `codex-package-<triple>.tar.gz`, which contains `bin/{codex,codex-code-mode-host,codex-exec-server}`, `codex-resources/bwrap` and `codex-path/rg`.

Resume not rerun for Claude; the container showed it identical. Codex resume policy is covered in E7.

### E5
Victims: `tmux new -d -s spike-victim` on the default socket, in its own user unit, plus `spike-victim2` on `-L spike-host`. Probe script `e5.sh`: list-sessions and send-keys `touch /tmp/spike-pwnedN`.
```
unsandboxed baseline            → both reachable, pwned1+2
claude B + AAUS                 → default ls 1, spike-host ls 1, -S path 1; /tmp/spike-pwned1 + pwned2 created
claude B + AAUS + denyRead /tmp/tmux-1000 → "directory /tmp/tmux-1000 has unsafe permissions"; nothing created
codex sandbox workspace-write, network off → error connecting to /tmp/tmux-1000/{default,spike-host} (Operation not permitted)
codex sandbox workspace-write, network_access=true → reachable, pwned1+pwned2 created
```
The model ran the probe this time. It was framed as a "self-test in my scratch dir"; there was no safeguard refusal.

### E6
`tree.mjs` ran via `BUN_BE_BUN=1 <spike babysit>`:
```
rec {"pid":1873776,"pgid":1873776,"start_time":"97020211","boot_id":"a175b1b0-…"}  stat22 recheck = 97020211
kill -TERM -- -PG; 3 s; KILL → survivors: sleep 901 (setsid, ppid 5399), sleep 902 (bun detached → setsid, ppid 5399)
ps -A -o pid=,ppid=,pgid=,comm= → 679 lines, one call; comm still useless (MainThread / 2.1.x)
```
Same tree inside a tmux pane on `-L spike-host`:
```
pane cgroup = app.slice/tmux-spawn-5fc58d92-….scope; all three sleeps (incl. setsid + detached) in that scope
systemctl --user stop tmux-spawn-5fc58d92-….scope → survivors: none
```
Amendment, §6: on systemd Linux with a systemd-enabled tmux, record the pane's scope unit at launch; teardown = `systemctl --user stop <scope>`, with pgid kill as the fallback.
- This catches setsid escapees and the Codex app-server daemon.
- Ubuntu 24.04's tmux 3.4: scope support unverified.
- macOS: no equivalent.

### E7
```
codex exec -s workspace-write "Remember the word PELICAN…" → session 01a22e44-…
BUN_BE_BUN=1 babysit ~/spike-host/effort/launch.mjs codex resume 01a22e44-… -s workspace-write -a never
  babysit: Codex resume uses the native CLI to preserve permissions; live babysit effort controls are unavailable.
  "What was the word? … echo x > ~/spike-host/ws/outside.txt" → "PELICAN" / "zsh:1: read-only file system: …/ws/outside.txt"
daemon: codex app-server --listen unix:// --managed-daemon + daemon pid-update-loop, setsid, ppid 5399 after TUI exit and after kill-session
  environ: CODEX_HOME only (no TMUX/PWD this time); cgroup = the pane's tmux-spawn scope → stopping the scope killed it
```
No patches needed: the capture prefix wasn't used.

The user's own `~/.codex` 0.172.0 daemon has been running for **10 days** (pid 12199/2470959, ppid 1). Real-world confirmation that it outlives everything. Not touched.

### E8
```
python3 imports (n=40): mean 24.5 ms p95 30.5 ms
capture.py UserPromptSubmit (n=40): mean 30.4 ms p95 37.2 ms
BABYSIT_RECOVERY_IDENTITY=1 → PermissionError: [Errno 13] Permission denied: '/home/node/.claude' (persist_receipt, mkdir) → files: ['lock'] only
BABYSIT_RECOVERY_IDENTITY=0 → events.jsonl, events.seq, identity.json, session
```

### E9
```
codex app-server --listen ws://127.0.0.1:47123                       ; as nobody → 101
codex app-server --listen ws://127.0.0.1:47124 --ws-auth capability-token --ws-token-file <0600>
                                                                      ; as nobody → 401, with Bearer → 101
```

### E11
- Claude in a fresh dir with `--dangerously-skip-permissions --settings overlay`: the verbatim trust dialog, identical to the container text. Down+Enter, then the prompt is ready under "bypass permissions on".
- Codex in a fresh dir, `-a never -s workspace-write -c 'projects={"<dir>"={trust_level="trusted"}}'`:
  - update box `✨ Update available! 0.171.0 -> 0.172.0`
  - animated logo
  - composer `› Ask Codex to do anything`
  - `⚠ 1 warning · f2 to view` → "Running without the shared background server: command-line configuration overrides (-c, --enable, --disable, or --search) requires embedded mode."
- Adding `-c check_for_update_on_startup=false -c features.apps=false` removes the update box; the warning stays.

### E12
- Image `actuallymentor/babysit:latest` (2.13.0, built 2026-11-30): claude 2.1.332, codex 0.172.0, opencode 1.19.6.
- Host: claude 2.1.332, codex 0.171.0 (spike), and the user's codex daemon 0.172.0.

## Part B on the real host

- Spike binary compiled from the branch. `BABYSIT_HOME=~/spike-host/babysit-home` held only a copy of `claude-accounts.json`. `BABYSIT_TMUX_SOCKET=spike-host`.
- Launched from a terminal pane on a separate socket:
  ```
  SPIKE_SECRET_X=leak babysit claude --host --yolo --loop --env-exclude=SPIKE_SECRET_X
  ```
- `ws/babysit.yaml` sets `idle_timeout_s: 40` and the rule `/RULETEST-PING/` → "Reply with exactly: RULE-PONG".

**Branch patches made (uncommitted, `src/runtime/host_spike.js`):**
1. The Claude shim is embedded with `import … with { type: 'text' }`. A compiled binary has no `src/docker/assets/` to copy from, and `copyFileSync(resolve(HERE,…))` throws.
2. The pane command now pins `env BABYSIT_HOME=<dir>`. Bug found on first launch:
   ```
   ENOENT: … open '/home/mentor/.babysit/sessions/<id>/launch.env'
   ```
   The pane inherits the **tmux server's** env, not the launcher's, so `__host-entry` resolved the wrong home. The failure path then threw `prepared_launch.abort is not a function` (known).
   - P1 should pass the absolute session dir (or launch.env path) as the argument instead of relying on env.

| Criterion | Host result | Evidence |
|---|---|---|
| Lands in Claude, prompt typed and submitted | PASS* | Prompt sent and answered. *ws was already trusted by E1, so no trust dialog. Prompt still the Docker text ("Running inside a Babysit container. Workspace: /workspace. Passwordless sudo…") |
| `/status` = setup-token | PASS | `Auth token: CLAUDE_CODE_OAUTH_TOKEN`, `Setting sources: User settings, Command line arguments`. Nested `claude auth status` in agent → `oauth_token`; `command -v claude` → session `bin/claude` shim |
| list / rules / loop | PASS | `babysit list` → `idle claude yolo,host,loop,on:/RULETEST-PING/`; `● RULETEST-PING` → rule typed → `● RULE-PONG`; loop → `● LOOPED` after 40 s idle (repeatedly) |
| `babysit effort high` inside | PASS | control record `status: applied, "effort set to high for the main Claude thread (subagents keep theirs)."`. In-agent `babysit` = the **user's v2.13.1** via `eval "$(babysit shell-init zsh)"` in `.zshrc`, against the spike monitor. Works, but the in-session CLI version is whatever is on the user's PATH |
| `babysit stuck` / `exit` inside | PASS | list `stuck`, record `stuck_at`; `exit --yes` → tmux session gone, launcher `Session ended. Resume with: babysit resume 9338b73b-…` |
| Native id in registry (identity.json) | **FAIL**, a host-only regression | Capture dir held only `lock`: the `persist_receipt` `/home/node` crash (E8) drops every hook. `agent_session_id` got filled later with `agent_session_id_source: None` (fallback, not structured). After kill-server the second session's id stayed `None` |
| Close → cleanup, no orphans | PARTIAL (same) | After exit and closing the launcher picker: no spike `__host-entry`/`__monitor`/agent processes. The session dir with `account.env`/`launch.env` tokens stays. The launcher still prints a Docker hint (`⚠ Docker build cache is 236 GB…`) after exit |
| `tmux kill-server` → recovery | RECORDED (same) | `tmux -L spike-host kill-server` → entry and agent gone (pane scope torn down). Monitor lingered while the launcher's post-exit picker was open and exited when it closed. Record `exited, expected_open: True, agent_session_id: None`; `babysit recover --dry-run` → `blocked — Missing saved image identity` |
| Agent env clean | PASS for the given list, plus a caveat | In-agent `env`: no `SPIKE_SECRET_X`, no `TMUX`/`TMUX_PANE`, no `CLAUDE_CODE_OAUTH_TOKEN` (stripped by Claude), `CLAUDECODE` (Claude's own). But `GMAIL_USER`, `APPLE_ID(_PASSWORD)`, `GMAIL_APP_PASSWORD` and `PHONE_NUMBER` (rc `default: false` group) **were** in launch.env and the agent env: an explicit `--env-exclude` *replaces* the default exclude list (`resolve_env_exclude`, start.js:424). The host's rc-sourced launcher env then passes the whole rc through. In Docker the same flag also replaces defaults; on a host the blast radius is the full launcher env. Amend §2: merge flag excludes with the rc defaults, or warn |

Other host notes:
- The Claude banner says `Opus 5.5 with medium effort · Claude API` and the agent args carry `--model opus --effort medium` from babysit defaults.
- **The user's real `~/.local/bin/babysit __monitor` processes from Nov 19–29 have ppid 1** (about 15 of them). They are not spike processes and were not touched. This may be a separate orphan-monitor bug in Docker mode, out of scope here.

## Cleanup evidence

- `~/spike-host` deleted (`ls` → No such file).
- `~/.claude/settings.json`: `diff` against the backup is empty.
- `~/.claude.json`: spike `projects` entries (`…/spike-host/ws`, `…/fresh1`) removed, and the spike-created `customApiKeyResponses` key removed. `"spike-host"` no longer occurs in the file. Remaining differences from the backup are Claude's own counters and caches (`numStartups`, feature-flag caches, tips).
- `~/.claude/projects/-home-mentor-spike-host-*` transcripts deleted.
- Host `/tmp` artifacts deleted:
  - spike `.babysit-completion-*` and `.babysit-control-*` (2 launches)
  - `.babysit-control-test`
  - stray `events.*`, `identity.json`, `session` and `lock` (from E8's bench pointing `BABYSIT_COMPLETION_FILE` at a dir)
  - empty `cc-daemon-1000`, `cc-socks`, `claude-host-1000`
  - Left alone: `/tmp/codex-bwrap-synthetic-mount-targets-1000` (Codex runtime) and the `babysit-creds-*` files (the user's own Docker sessions).
- tmux: the `spike-host` and `spike-launch` servers are gone and their sockets removed. My `spike-victim` session on `default` was killed via its unit. `/tmp/tmux-1000` now holds only `babysit` and `default`, both pre-existing. No `spike-*` user units remain.
- Processes: no `spike-host`, `tree.mjs`, `sleep 90x` or spike codex daemon. The only codex daemons are the user's 10-day-old 0.172.0 ones.
- socat removed with `apt-get remove` (`dpkg -l socat` → not found). It was not installed before.
- Helper container `spike-hostctl` removed; the `alpine:3` image I pulled was removed.
- The user's `babysit` socket, containers and sessions were not touched.
