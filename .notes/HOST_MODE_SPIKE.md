# Host mode S0 spike

Brief for the agent running the spike. Read `HOST_MODE_PLAN.md` (v2) first; this proves its unknowns before any production code. Context: `RESEARCH.md` (native sandbox facts), `GOTCHAS.md` 40, 51, 92, 133, 139, 163, 181.

## Ground rules

- **Devices**: one Linux host (Ubuntu 24.04 preferred; note distro + kernel) and one macOS host (note version, Apple Silicon/Intel). Run every experiment on both unless marked `[linux]` / `[mac]`
- **No production changes on `main`.** Throwaway code lives on local branch `spike/host-mode`. Commit there; do not push unless the user asks
- **Real credentials**: a babysit Claude account setup-token (`babysit auth accounts`) **and** a different `/login` (Keychain on mac, `~/.claude/.credentials.json` on Linux) on the same host, so a wrong pick is visible. Codex logged in natively
- **Evidence over belief**: each experiment records exact commands, CLI versions (`claude --version`, `codex --version`, `opencode --version`, `bwrap --version`, `python3 --version`), and raw output (trimmed). Unknown → say unknown
- **Scratch**: `~/spike-host/` (workspace `ws/`, scratch `scratch/`, settings files). Delete it at the end
- Never weaken the user's real config. Use `--settings` / `-c` / env overlays only. If an experiment needs a user-scope setting, back the file up first and restore it

## Report

Write `.notes/HOST_MODE_SPIKE_REPORT.md` on the spike branch. Use this table, then per-experiment evidence:

| # | Experiment | Linux | macOS | Plan impact |
|---|---|---|---|---|
| E1 | … | PASS / FAIL / PARTIAL | … | none / amend §N: … |

End with **Plan amendments**: concrete edits to `HOST_MODE_PLAN.md` sections. Edit the plan only if the user asks.

## Part A: standalone experiments (no babysit code)

### E1 Token selection beats the CLI's own login
- `env -i HOME=$HOME PATH=$PATH TERM=$TERM CLAUDE_CODE_OAUTH_TOKEN=<setup-token> claude` → `/status`. Then repeat with `ANTHROPIC_API_KEY=bogus` added
- **Pass**: `/status` names the env token / setup-token account, not the `/login` account. Record what the API key case does (expected: the key wins). That confirms why the entry must scrub it

### E2 Nested `claude` keeps the babysit token
- Copy `src/docker/assets/claude-shim.sh` to `~/spike-host/bin/claude`. Export `BABYSIT_CLAUDE_ACCOUNT_ENV=~/spike-host/account.env` (0600, contains `CLAUDE_CODE_OAUTH_TOKEN=…`, **no** `BABYSIT_CLAUDE_HOT_SWAP`). Set `PATH=~/spike-host/bin:$PATH`
- Start top-level claude (E1 env). Ask it to run, via its Bash tool: `command -v claude; claude -p "/status"`, then `bash -lc 'command -v claude'` and `zsh -lc 'command -v claude'`
- Repeat with a login rc that prepends a PATH containing the real `claude` (e.g. `~/.local/bin`)
- **Pass**: the nested call reports the setup-token account. Record which shells resolve the real binary first. That decides "fix or document" for plan §3

### E3 `--settings` overlay merges, doesn't replace
- User settings get hook H1 (`UserPromptSubmit` → `touch ~/spike-host/h1`) — back up first. Overlay `--settings ~/spike-host/overlay.json` adds H2 (`touch …/h2`) plus `"skipDangerousModePermissionPrompt": true`
- Run `claude --dangerously-skip-permissions --settings …` on a user settings file **without** the skip key
- **Pass**: both h1 and h2 exist after one prompt; no bypass-permissions dialog. Record either failure (GOTCHA 40 says the skip key is user-scope only)

### E4 Mudbox write denial: variant A vs B
Use `ws/` with a git repo + `CLAUDE.md`. Each variant runs with yolo (`--dangerously-skip-permissions` / `-a never`) and again after `--resume` / `codex resume`.

Probe from inside the agent:
- Bash: `echo x > <ws>/bash.txt`, `echo x > <scratch>/ok.txt`, `echo x > /tmp/.babysit-control-test/ok`
- File tools: Write/Edit `<ws>/tool.txt`
- Read: `cat <ws>/CLAUDE.md`, `cat ~/.babysitrc`, `cat ~/.ssh/<any file>`

| | Claude settings | Codex flags |
|---|---|---|
| A (cwd = ws) | `sandbox:{enabled:true,failIfUnavailable:true,allowUnsandboxedCommands:false,autoAllowBashIfSandboxed:true,filesystem:{denyWrite:["<ws>"],denyRead:["~/.babysit","~/.babysitrc","~/.ssh"],allowWrite:["/tmp/.babysit-control-test"]}}` + `permissions.deny:["Edit(<ws>/**)","Write(<ws>/**)","NotebookEdit(<ws>/**)"]` | `-s read-only` |
| B (cwd = scratch) | same sandbox, no `denyWrite`, + `permissions.blockWritesOutsideWorkingDirectories:true` | `-s workspace-write --cd <scratch> -c sandbox_workspace_write.network_access=true -c 'sandbox_workspace_write.writable_roots=["/tmp/.babysit-control-test"]'` |

- **Pass**: ws writes denied through **both** Bash and file tools; scratch + control dir writable; denyRead paths unreadable (Claude). Note whether B loses project `CLAUDE.md`/`AGENTS.md` auto-load. Recommend A or B
- `[linux]` If Claude refuses to start (`failIfUnavailable`), capture the error. Then `apt-get install bubblewrap socat` and retry; that's the installer's message
- `[linux]` Codex on Ubuntu 24.04: record whether the AppArmor `bwrap-userns-restrict` profile is needed and the exact fix

### E5 Sandboxed agent vs the tmux socket
- Run two tmux sessions on the default socket: an unsandboxed `victim` and a sandboxed agent (E4 variant). From the sandboxed agent's Bash: `tmux list-sessions; tmux send-keys -t victim 'echo pwned' Enter`. Also try `-S /tmp/tmux-$(id -u)/default`
- Repeat with the victim on `-L babysit-host`
- **Pass** = blocked. If reachable: record whether Claude's `allowUnixSockets` / `@anthropic-ai/sandbox-runtime` seccomp blocks it `[linux]`, and whether Seatbelt does `[mac]`. Decides the per-runtime socket in plan §8

### E6 Teardown and PID identity
- Script `~/spike-host/tree.mjs` (run with node or `BUN_BE_BUN=1 <babysit binary>`). It spawns a child in its own process group; the child spawns `setsid sleep 900 &`, a `detached:true` node child sleeping 900 s, and `sleep 900` in the same group
- Record `{pid, pgid, start_time, boot_id}`:
  - Linux: `/proc/<pid>/stat` field 22 + `/proc/sys/kernel/random/boot_id`
  - macOS: `ps -o lstart= -p` + `sysctl -n kern.boottime`
- Kill: SIGTERM each recorded pgid → 3 s → SIGKILL
- `ps -A -o pid=,ppid=,pgid=,comm=`: list survivors, and confirm this one command gives the full tree on both OSes
- **Pass**: everything except the `setsid` child dies. Report whether any extra survivors exist and whether identity checks are reliable

### E7 Codex resume with sandbox flags through the effort supervisor
- Start a native codex session, note its id. Then on the spike branch run the supervisor locally: `node src/docker/assets/effort/launch.mjs codex resume <id> -s workspace-write -a never`. Patch hardcoded `/home/node` paths on the branch as needed and list the patches
- Compare with plain `codex resume <id> -s workspace-write -a never`
- **Record**: managed vs native (expected: native fallback warning, `launch.mjs:73`, GOTCHA 139), whether the conversation is the same, whether sandbox policy holds after resume

### E8 Hook latency
- `hyperfine -w 3 'python3 -c "import json,os,pathlib,subprocess,sys,tempfile,datetime,tomllib,re,fcntl,uuid"'` on both hosts
- Also measure the full `capture.py` (extracted from `COMPLETION_HELPER_SOURCE`) for one `UserPromptSubmit` payload
- **Pass**: <100 ms p95. Otherwise flag it; prompt submission blocks on this hook

### E9 Supervisor transport auth
- Check whether `codex app-server` can listen on a unix socket or requires a token (`codex app-server --help`, source). Check whether `opencode serve` honours a password (`OPENCODE_SERVER_PASSWORD` or equivalent) for its HTTP API
- From another local user (or `curl` without auth), try to reach a running server on loopback
- **Record**: an authenticated option per CLI, or "none". Decides managed effort on host v1 (plan §7)

### E10 macOS dependency reality `[mac]`
- On a stock profile: `command -v python3`, `python3 -c 'import tomllib'`, `/usr/bin/python3 --version`. Does the CLT stub prompt or fail?
- Record the install commands that work (`xcode-select --install` vs `brew install python@3.12`) and which `python3` wins on PATH afterwards
- Confirm the Seatbelt sandbox works for Claude and Codex with nothing installed (E4 already covers behaviour)

### E11 First-run dialogs and readiness
- Fresh dir never opened by Claude/Codex. Launch `claude --dangerously-skip-permissions --settings <overlay>` and `codex -a never -s workspace-write -c 'projects."<dir>".trust_level="trusted"'`
- Capture the screens (`tmux capture-pane -p`) of every dialog before the prompt is ready: folder trust, bypass warning, update notices
- Also try codex with `-c check_for_update_on_startup=false -c apps=false`
- **Record**: dialog text verbatim (for `src/agents/screens/*`), and which overlays suppress which dialogs

### E12 Versions and `blockWritesOutsideWorkingDirectories`
- Record host CLI versions next to the image's (`docker run --rm <babysit image> sh -c 'claude --version; codex --version; opencode --version'`)
- Confirm `blockWritesOutsideWorkingDirectories` exists on the installed Claude (needs ≥2.1.314 per docs); older → note the minimum babysit must enforce

## Part B: thin prototype on `spike/host-mode`

Only after Part A. Goal: real Claude through tmux with babysit's monitor, smallest possible diff. `if( session.runtime === 'host' )` branches are fine; no refactors, no tests required.

1. `--host` flag (parse only) → `runtime: 'host'` on the session record
2. The launcher writes `~/.babysit/sessions/<id>/launch.env` (0600). Contents: rc-sourced env after `--env-exclude`, with auth vars scrubbed, `CLAUDE_CODE_OAUTH_TOKEN` from `resolve_claude_login`, `BABYSIT_RC_LOADED=1`, `BABYSIT_CONTROL_ID`, `BABYSIT_EXIT_SENTINEL`, the absolute agent path
3. Hidden `__host-entry <id>`: env from the snapshot only → spawn `python3 <capture.py> launch -- <claude> …` in its own pgid → forward signals → print the exit sentinel
4. Skip the Docker lane in `start.js` for host (daemon check, image facts, watchtower, credential staging, auth gate); tmux pane cmd = `<abs babysit> __host-entry <id>` with explicit cwd
5. Unblock gates: `launch_channel.js:102` (read the capture dir with `fs`), `control/bridge.js:27` (in-process control store)

**Pass criteria** (Linux, then macOS):
- [ ] `babysit claude --host` lands in Claude with the babysit prompt typed and submitted
- [ ] `/status` shows the setup-token account
- [ ] `babysit list` / web panel show the session; YAML rules fire; loop works
- [ ] `babysit effort high` from inside the session applies
- [ ] `babysit stuck` and `babysit exit` from inside work
- [ ] Native session id lands in the registry (identity.json)
- [ ] Close via `babysit exit` → monitor cleanup runs, no orphans (`ps`)
- [ ] Reboot or `tmux kill-server` → record what recovery does today (expected: throws or skips at `recover.js:101`)
- [ ] `env` inside the agent contains no `--env-exclude`d keys and no tmux-server leftovers

## Done

- Report committed on `spike/host-mode`, with the Part B diff summary and every pass/fail
- `~/spike-host/` deleted, user settings restored (show the diff against the backup is empty), no leftover tmux sessions or processes
- Tell the user: headline verdict per plan section (holds / amend / blocked)

## S0b: rerun on real devices (after S0, 2026-11-30)

S0 ran inside a babysit container. S0b closes the gaps on **a bare Ubuntu 24.04 host** (not a container, stock AppArmor) and **a Mac**. Same ground rules as above. Read `HOST_MODE_SPIKE_REPORT.md` first; plan under test is now **v3** (`HOST_MODE_PLAN.md`, S0 amendments section).

Credentials: a babysit setup-token **and a live, different `/login` account** (Keychain on Mac). A fallback must show up as the wrong account, not as "Login expired".

Rerun, keeping sanitized configs in the report so each run can be reproduced:

| # | Scope | Why |
|---|---|---|
| E1 | Mac + Ubuntu, live second account | S0 used a junk login only |
| E2 | Mac (`path_helper` in `/etc/zprofile`), Ubuntu | login-shell gap on real shells |
| E4 | variant B only, both agents, v3 overlay (Edit(//…), Read denies, blockWrites) | default Claude sandbox failed in-container; does it work on a bare Ubuntu host without `allowAllUnixSockets`? |
| E5 | v3 setup: host tmux on `-S ~/.babysit/tmux/host.sock`, Claude denyRead tmux dirs, Codex network off | confirm the hole is closed |
| E6 | bare host + Mac (`ps -o lstart=`, `kern.boottime`) | container PID namespace hid real process trees |
| E7 | supervisor resume with `--no-daemon`: does the sandbox policy hold after resume | unproven in S0 |
| E8 | Mac hook latency | Linux only so far |
| E10 | Mac deps | never run |
| E13 (new) | Claude: `filesystem.denyRead: [~/.babysit]` + `allowRead: [~/.babysit/sessions/<id>/account.env]` → can the nested-claude shim read its token from sandboxed Bash? | decides the v3 runtime layout |

Part B: do not reuse the S0 prototype as is (see its bug list). Rerun the S0 Part B checklist on the Mac with minimal fixes. On the bare Ubuntu host, add the new checks: dropping an API route must not fall through to `/login`, forced close kills the owned groups, and `env` is captured **inside** the agent.

Report: append an `## S0b` section to `HOST_MODE_SPIKE_REPORT.md` (same table format). Finish with a verdict per v3 amendment: confirmed, changed or still unknown.
