# Host mode plan v5: P2–P4 execution (2026-12-01)

Status: v5 wins over v4/v3/v2 for P2–P4. Details per item: `HOST_MODE_P2_MAP.md`, `HOST_MODE_P3_MAP.md`, `HOST_MODE_P4_MAP.md` (file:line, tests, e2e). Branch `feat/host-mode-p2-p4` (local; push only when asked). Decisions below close each map's open questions.

## Decisions

**P2 Codex (regular + clone)**
- Supervisor (`effort/launch.mjs`) runs **in-process** in `__host-entry`; `launch(argv, { env, no_daemon, ws_auth, on_spawn })`, defaults = Docker today
- `--no-daemon` only on native passthrough (bare/resume/fork without `--remote`); never managed TUI (`--remote` + `--no-daemon` fatal) or `app-server`
- Transport auth: `--ws-auth capability-token --ws-token-sha256 <hex>`, TUI `--remote-auth-token-env BABYSIT_EFFORT_AUTH`, `rpc.mjs` sends bearer from env. No token file
- Capture: `BABYSIT_CAPTURE_HELPER` env replaces the `/home/node` string match; `capture.py` CODEX_HOME default = `~/.codex`, notify argv = `sys.executable`
- `codex.extra_env` host → `{}` (no `/home/node` SQLite); env sets `CODEX_HOME`
- Overrides `-c`: `check_for_update_on_startup=false`, `features.apps=false` only if user unset, `projects={"<ws>"={trust_level="trusted"}}` (+ git toplevel), nux keys. Claude-only `--settings` not passed to Codex
- Auth = host `${CODEX_HOME:-~/.codex}/auth.json` in place (+ env keys); host gate refuses `missing`
- Parity: non-yolo keeps `--sandbox danger-full-access` (real sandbox = P3)
- Python ≥3.11 for Codex host; capability probes `--no-daemon`, `--ws-token-sha256`
- Teardown: `owned.json.groups[]` (app-server pgid + start time) signalled with identity check
- `host_state_roots(agent, env)`; judge uses real `claude` from PATH (never `host_launch.agent_bin`), codex judge off
- Nested `codex` shim (`--no-daemon` injection); nested `claude` from Codex tools: documented login-shell gap
- Fail-closed resume per agent: codex `resume|fork --last`, bare `resume`/`fork` (picker); never `-c` as continue
- Startup dialogs: codex trust/update/onboarding classifier (update default = installs mid-session)

**P3 mudbox + sandbox (Claude, Codex; OpenCode refused)**
- Variant B: agent cwd = scratch `${XDG_STATE_HOME:-~/.local/state}/babysit/sandboxes/<thread_id>`; record `run_workspace`; `session_workspace` unchanged, new `session_agent_cwd`
- **Run root moves for all host sessions** to `${XDG_STATE_HOME:-~/.local/state}/babysit/run/<id>` (old `~/.babysit/run` swept); `~/.babysit` is denyRead
- Claude overlay (map §3): sandbox enabled/failIfUnavailable/no unsandboxed; denyRead babysit dir, rc, `.ssh`, `.credentials.json`, tmux dir, `/run/user/$UID`, docker sockets, `~/.docker`, ssh-agent dir; `blockWritesOutsideWorkingDirectories`; `Read(...)` denies; mudbox `denyWrite W` + `Edit(//W/**)`; `allowAllUnixSockets` only when probe says filtering unavailable. Network: Claude default
- Codex restricted args: `-a never|on-request -s workspace-write -C <scratch> -c sandbox_workspace_write.network_access=false -c sandbox_workspace_write.writable_roots=[]`, never bypass
- Readiness gate in `resolve_launch` (resume/recovery hit it): settings refusals, Claude ≥2.1.314, bwrap+socat, run a bwrap probe; nested-userns proxy decides socket mode (verify on chonki); codex `sandbox -P :workspace` probe
- No `-S host.sock`; nested claude unsupported in restricted modes (fail closed)
- Auto-trust Claude dialog only when its path == `run_workspace`
- Sandbox: no recover/restart/resume-after-close; mudbox: all allowed (same scratch path)

**P4**
- Seam: `src/runtime/index.js` `runtime_of()` with `identity`, `stop`, `transcript_access` only; raw compares → `session_runtime`; DI seam names kept (Docker tests untouched)
- OpenCode host regular/clone: plugins as real files in `run/<id>/opencode/plugins/` via `OPENCODE_CONFIG_CONTENT`, `OPENCODE_SERVER_PASSWORD` per launch, native auth only (refuse with `opencode auth login`), ingest no newest-session fallback
- Fork: same runtime + same agent only; native fork; no volume copy; Claude clone-fork copies transcript into the new project slug (verify live)
- Archive mirror for host: session files only (Claude jsonl + subagents, Codex rollout + descendants); OpenCode skipped
- `recover init` needs Docker only when Docker is present or Docker records exist
- Preflight split: main checks tmux/git; runtime deps checked in `start` once runtime is known
- Web: optional Host switch behind `host_capable` (lane W, last)
- Launcher: keep advanced unpersisted `host:`

## v5 review amendments (Codex ×5, 2026-12-01; win over v5 decisions and the maps)

**P2**
- Supervisor threads the generated bearer **explicitly** to its own connections (readiness, observer); `process.env` default only for in-session CLIs
- `on_spawn` covers **every** detached group (app-server, completion helpers, notify chain); group stop follows the existing entry-group rule (a dead leader doesn't strand live members)
- **Sweep stops owned groups + scope before deleting files** (crashed entry/monitor)
- Judge: explicit "unavailable" path; `null` host must never fall through to Docker
- Nested `codex` shim stays (PATH-first case); scope stop bounds a stray daemon's life; documented

**P3**
- Monitor control writes: exclusive + `O_NOFOLLOW` temp files (symlink plant in agent-writable `/tmp`); fix for Docker too
- **Per-session write confinement**: restricted agents may write scratch + **own** control dir only, not `/tmp` broadly (Codex: `exclude_slash_tmp`, `exclude_tmpdir_env_var`, `writable_roots=[own control dir]`; Claude: `allowWrite` own dir; verify defaults in spike). Closes cross-session control forgery and mudbox projects under `/tmp`
- **Passthrough in restricted modes: allowlist only** (model/effort-type args); everything else refused. Claude `permissions.additionalDirectories` → refuse, not warn
- **MCP off in restricted Claude** (`--strict-mcp-config`, no config); user hooks stay (user's own code, outside agent control)
- One secret list feeds both `denyRead` and `Read(...)`: babysit dir, rc, `.ssh`, `.docker`, `.credentials.json`, `~/.codex/auth.json`, OpenCode auth, resolved `DOCKER_HOST`/`DBUS_SESSION_BUS_ADDRESS`/`SSH_AUTH_SOCK` endpoints, tmux dir, `/run/user/$UID`
- **Restricted Codex only if read-deny of secrets works** (permission profile `deny_read`, spike); else refused on host with a clear message
- Scratch: stable path per thread, **wiped and recreated empty at every launch** → auto-trust only that fresh empty dir; no reused-settings problem; release under the thread lock
- Path overlap refusals: scratch inside W, W inside scratch, state root inside babysit dir
- Mode context survives a custom startup prompt (like the clone guard)
- Record stores resolved non-secret roots (`host_launch.roots`: run, scratch, agent state roots)
- Unix-socket fallback (`allowAllUnixSockets`) kept per HUMAN.md decision, with resolved endpoint denies; probe errs closed (a wrong "filtered" fails every Bash call, never opens). Claude version floor = soft; behaviour proven in e2e
- Retention documented: native transcripts outlive the sandbox scratch

**P3 spike facts → design (`p3-spike.md`, chonki 26.04, claude 2.1.333, codex 0.172)**
- Claude default sandbox fails here (apply-seccomp nested userns); probe `bwrap … -- unshare -Ur true` matches → `allowAllUnixSockets` fallback. **socat hard dep** (refuse with install hint)
- Claude writable by default: cwd + `$TMPDIR` (`/tmp/claude-$UID`, shared by all Claude sessions) → set `CLAUDE_CODE_TMPDIR` per session (`run/<id>/tmp`); `allowWrite: [own control dir]`; `denyWrite` wins
- Bypass mode lets the Write tool overwrite `<cwd>/.claude/settings*.json` → deny `Edit(//S/.claude/**)`, `Edit(//S/.mcp.json)`
- MCP off = `permissions.deny: ["mcp__*"]` in the overlay (no flag)
- **Restricted Codex ships** via a permission profile, never `-s`: `-c 'permissions.babysit={extends=":workspace", filesystem={…}}' -c default_permissions="babysit"`; filesystem: `:slash_tmp`/`:tmpdir` = read, own control dir = write, secrets + tmux dir + `/run/user/$UID` = deny. `-s` silently overrides a profile. `network.unix_sockets` deny is macOS-only; the fs deny on the tmux dir blocks
- `-c projects={…}` merges (other trusted projects kept)

**P4 (scope cut, executive call, HUMAN.md)**
- **Deferred to P5**: OpenCode on host, web Host switch, Claude clone-fork transcript copy, runtime factory
- P4 = compare cleanup (`session_runtime`, drop `is_host_session`), fork (same runtime + agent + cwd; refuse clone/restricted/handoff forks on host), archive (root + ancestry from the conversation, not `started_at`), Docker-less preflight split, `recover init`/boot recovery needing Docker only for recoverable Docker records, recovered host sessions get their own scope (`systemd-run --user --scope` when the user manager is reachable) else pgid fallback + warning, docs

## Waves (parallel lanes, disjoint files)

| Wave | Lanes | Docker impact |
|---|---|---|
| 1 | P2-E+F (effort mjs, capture.py) · P2-H1 (codex screens, extra_env guard) · P3 pure (`runtime/host/sandbox.js`, prompt fragments) | none |
| 2 | P2-G (host runtime Codex) · P2-H2 (wiring, auth gate, deps, judge) | none; turns Codex on |
| 3 | P3-B (layout run-root, prepare, teardown scratch) · P3-C (Codex restricted args) · P3-A+D (selection, records, trust auto-answer) | none; turns P3 on |
| 4 | P4-R seam (first) → O (OpenCode) · F+A (fork, archive) · B+W (boot/preflight, web) | Docker suite unchanged |
| 5 | docs, changelog, live e2e on chonki (P2+P3+P4 matrices from the maps), Codex review ×N | |

---

# Host mode plan v4 (Linux only)

Status: v4 2026-12-01. **Host mode is Linux only** (user decision; macOS stays Docker-only). v4 wins over v3 amendments, which win over the v2 body. Evidence: `HOST_MODE_SPIKE_REPORT.md` (run 1 container + run 2 real Linux host / Mac). P1 implementation reference (file:line map, lanes, tests): `HOST_MODE_P1_MAP.md`.

## v4 changes

- **Linux only**: `--host` refused off Linux (preflight + `resolve_launch`). Drop every macOS item (Keychain, Seatbelt, `lstart`/`kern.boottime`, brew, macOS smoke). `/proc` is fine; `capture.py` ancestry stays
- **P1 ships** as experimental `--host` (Claude, regular + clone) in the next release. Mudbox/sandbox/Codex/OpenCode/fork/devices/ports/docker refused with `--host`
- **Nested claude: fix, don't document** (run 2: stock Ubuntu `~/.profile` puts `~/.local/bin` first → `bash -lc`/`zsh -ic` silently use the user's `/login`). Session `BASH_ENV` + `ZDOTDIR` wrappers re-prepend the shim dir; live matrix must report `oauth_token` for `bash -lc|-ic`, `zsh -lc|-ic`, `sh -c`. Residual gaps (fish, `.zshenv` that sets `ZDOTDIR`) documented
- **Teardown**: record the pane's `tmux-spawn-*.scope` (tmux 3.6 on 26.04) in `owned.json`; stop = TERM owned pgid → grace → `systemctl --user stop <scope>` → KILL pgid. Identity = `/proc` stat22 + `boot_id`. Ubuntu 24.04 (tmux 3.4) assumed similar, pgid fallback covers it
- **Capture**: `BABYSIT_RECEIPT_DIR` (receipts in `sessions/<id>/receipts/`), lazy `tomllib`, zsh allowed, no silent swallow (`hook-errors.log`). Reader in-process (no external `node`)
- **Docker calls gated on runtime** incl. transcript archive `docker run`, `buildx du`/`DockerRootDir` hints, forced close, credential setup in the monitor, restart image inspect
- **Pane cmd passes the session dir**; `index.js` dispatches `__host-entry` before rc/paths init (split `index.js` → `cli/main.js`)
- **In-session `babysit`** = launcher's own binary via `run/<id>/bin/babysit` (no version skew)
- **`--env-exclude`**: keep "complete list" semantics (launcher, tests); warn when a CLI list drops default-off groups
- **Initial prompt never dropped**: deferred to `sessions/<id>/initial_prompt.txt` while a startup dialog (trust: default "No, exit"; API key; onboarding) is up; input (rules/loop/watchdog/control) gated while a dialog is visible; monitor delivers once ready
- **Recovery**: host branch in `recovery_blocker`/`recover_session`; host transcript + receipt readers; resume without a native id fails closed (incl. `--force`, `--continue`, bare `--resume`)
- **Web**: `host` badge; journal/ingest via host python + host roots; attachments off for host (documented); web can't launch host sessions in P1
- P1 limits (documented): no boot-recovery unit on Docker-less machines (`recover init` needs Docker), no transcript archive mirror, judge Claude-only

## P1 review amendments (Codex ×5, 2026-12-01; win over `HOST_MODE_P1_MAP.md`)

- **Don't touch `merge_resume_flags`**: the parser fills absent switches with `false`; "keep false" would wipe inherited yolo/loop/sandbox on every resume
- **Nested claude = `CLAUDE_ENV_FILE`**, not BASH_ENV/ZDOTDIR wrappers (BASH_ENV ignores `bash -i`; ZDOTDIR restore breaks inheritance). Session env file (sourced by Claude before each Bash command, after its auth scrub) exports the selected token and unsets competing routes → every nested `claude`, whatever PATH, uses the babysit account. Shim stays on PATH as a second layer. Live matrix still required
- **Effective settings auth**: with an account route, refuse a host launch when the user's Claude `settings.json` `env` carries a competing route (`ANTHROPIC_API_KEY`, `*_AUTH_TOKEN`, `CLAUDE_CODE_USE_*`) or `apiKeyHelper`; the env scrub can't reach those. Fail closed with the file + key named
- **Teardown doesn't need a live entry**: `owned.json` (0600, ours) records the scope; stop it whenever it's still active, independent of the entry pid (the entry is dead at normal exit; the monitor kills tmux first). Pid identity check only guards pgid signalling. No scope (non-systemd tmux) → pgid kill + a one-line warning that detached processes may survive. Don't claim the fallback covers escapees
- **Readiness keeps its boolean contract**. Add a separate `startup_dialog(screen)` classifier; startup waits as today, and if not ready the prompt is deferred (no 30-min pre-monitor wait). Delivery runs from the **monitor tick** once `is_initial_prompt_ready && !startup_dialog`. Recovery/reset untouched
- **Input gate covers web**: while `startup_dialog` is visible, rules, loop, watchdog, control and **web message submission** don't press Enter (trust default is "No, exit"). Deliberate key presses (web keys, user typing) still pass
- **Undelivered prompt survives**: `initial_prompt.txt` is removed only after delivery or user close; recovery carries it
- **Cleanup**: normal teardown also removes the `/tmp/.babysit-{completion,control}-<id>` dirs after final reads; crash sweep keys on liveness (launcher/monitor/entry pids + start time), covering `preparing`/`active` records, and removes `launch.json` + `account.env`
- **Preflight (90%)**: `--host` on the command line → host deps; everything else keeps today's Docker preflight. Docker-less YAML/numbered host resumes = P4, documented
- **Monitor env for host** = the filtered launch env (rule shell commands run in it), not the raw launcher env
- **Agent args**: reuse `build_agent_command` (yolo bypass flag, default model/effort); no second builder
- **Fail-closed resume** also covers `-r` and optional-value forms

## Phases (v4)

| # | Work | Exit |
|---|---|---|
| S0 ✅ | spike, run 1 container + run 2 real devices | report |
| P1 | Claude regular + clone on Linux (map lanes A–D) | live e2e on `chonki`: launch → trust → deferred prompt → rules/loop/effort/stuck → exit → resume → `kill-server` → recover; nested-shell matrix; no orphans; secrets removed |
| P2 | Codex (`--no-daemon`, `-c` set, supervisor transport auth, `launch.mjs` capture path env) | Codex regular/clone parity |
| P3 | Mudbox + sandbox (variant B), AAUS probed fallback, Codex network off | S0 write-denial tests as e2e |
| P4 | extract `src/runtime/`, OpenCode, fork, archive mirror, `recover init` without Docker, docs | Docker suite unchanged |

---

# Host mode plan v3 (option 3: runtime seam + native agent sandboxes)

Status: v3 2026-11-30. v2 (2026-11-29, reviewed by Codex ×5 personalities + Fable) + **S0 spike amendments** below, which win wherever they conflict with the v2 body. Evidence: `HOST_MODE_SPIKE_REPORT.md`. S0b rerun on real devices: `HOST_MODE_SPIKE.md` § S0b. Decisions: `HUMAN.md`.

## v3: S0 spike amendments (supersede the v2 body)

S0 ran inside a babysit container (Linux), sandbox tests in an unconfined sibling container; no Mac, no bare Ubuntu 24.04. Linux findings are strong signals, not host proof → S0b.

**§1 Runtime selection**: also gate the dep preflight (`index.js:181`) and `docker_identity()` (`start.js:1255`) on runtime; post-detach/watch Docker hints (build-cache warning) too.

**§2 Host entry**
- Agent shares the entry's process group: in a TTY pane only the foreground group may read the tty (`SIGTTIN`); Node has no `tcsetpgrp`. The entry `exec`s from `sh -c`, leads the pane group. Record `{ entry pid = pgid, entry start_time, boot_id, agent pid }`
- Pane cmd passes the **session dir**, and `index.js` dispatches `__host-entry` **before** `boot_babysitrc` / `BABYSIT_DIR` init (the tmux server env must not choose the dir or re-source the rc)
- Snapshot keeps `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `OPENCODE_CONFIG_DIR` (lost → Claude onboarding) and **the auth route babysit selected** (account token *or* API/Bedrock/Vertex vars); scrub only competing routes. The spike prototype dropped API routes → silent `/login` fall-through
- Agent path resolution skips babysit's own shims
- Shell-quote every path baked into hook commands

**Runtime file layout** (fixes the `~/.babysit` denyRead collision):
- `~/.babysit/sessions/<id>/`: `launch.env`, `account.env`, receipts, `owned.json`. Never readable by restricted-mode agents
- `~/.babysit/run/<id>/`: shim `bin/`, `capture.py`, overlays, plugin dirs. Agent-readable (non-secret)
- Nested `claude` in restricted modes needs the token → shim reads `account.env` via `filesystem.allowRead: [<own sessions/<id>/account.env>]` over `denyRead: [~/.babysit]` (precedence unverified → S0b E13). If allowRead can't punch through: restricted modes keep the token in the agent env only (nested claude falls back = documented)
- Host sandbox scratch: `${XDG_STATE_HOME:-~/.local/state}/babysit/sandboxes/<id>` (outside `~/.babysit`)
- Remove `sessions/<id>/` secrets on close (prototype never did)

**§3 Credentials**
- `ANTHROPIC_API_KEY` scrub proven necessary: wins in `-p` silently; interactive approval persists in `.claude.json` `customApiKeyResponses`
- Nested-claude gap (`bash -l`, `bash -i`, `zsh -l` with an rc prepending the claude dir) → document, don't fix
- Codex `-c`: `check_for_update_on_startup=false`, **`features.apps=false`** (`apps=false` is fatal), trust via **inline table** `projects={"<p>"={trust_level="trusted"}}` (dotted key ignored; verify it doesn't hide the user's other trusted projects)
- Codex: **always explicit `--no-daemon`**, incl. the native resume fallback (`launch.mjs:73`). 0.171 otherwise starts a setsid'd app-server daemon per `CODEX_HOME` that outlives tmux and keeps the *first* session's env (`BABYSIT_CONTROL_ID` cross-wired)

**§5 Gates**: capture + control gates worked with ~10 lines each. Capture reads in-process with `fs` (the prototype spawned `node` per poll: undeclared dep). Event dedupe needs a producer identity (tag events with the launch-specific helper path); `turn_id` can be null.

**§6 Teardown**: node `detached:true` = setsid → every detaching helper must record its group (mandatory). Match `ps` on pid/ppid/pgid or `args=`, never `comm` (`MainThread`, `2.1.330`, 15-char cut). Forced close must not call Docker (`monitor.js:485`). Escalate TERM→KILL over owned groups. macOS identity = `ps -o lstart=` + `kern.boottime` (S0b).

**§7 Helpers**
- `persist_receipt` hardcodes `/home/node/...` and runs **before** identity/event writes → off `/home/node` the whole capture hook dies silently (no identity, events, replies). **P1 blocker**
- Transports with auth exist: Codex `app-server --ws-auth capability-token --ws-token-file <0600>` (TUI `--remote-auth-token-env`) or `unix://PATH`; OpenCode `OPENCODE_SERVER_PASSWORD` (clients already send Basic). `rpc.mjs` must send the bearer. Managed effort stays in host v1
- Hook latency fine on Linux (p95 36 ms); measure macOS

**§8 Modes ↔ sandboxes**
- Mudbox = **variant B** (cwd = scratch) for both agents; prompt names absolute `CLAUDE.md`/`AGENTS.md` (not auto-loaded)
- Claude overlay:
  - `permissions.blockWritesOutsideWorkingDirectories` (file tools only) + the sandbox (Bash)
  - deny rules use `Edit(//abs/**)`; drop `Write(…)`/`NotebookEdit(…)` (never match)
  - `permissions.deny: Read(~/.babysitrc), Read(~/.ssh/**), Read(~/.babysit/**)`: sandbox `denyRead` is Bash-only
  - `skipDangerousModePermissionPrompt` works from `--settings` (GOTCHA 40 stale) and avoids the dialog rewriting user `settings.json`
  - `allowAllUnixSockets: true` only as a **probed fallback** when the default sandbox fails (Ubuntu `apparmor_restrict_unprivileged_userns=1` in a container; anthropics/sandbox-runtime#429), always paired with `denyRead: [/tmp/tmux-$UID, ~/.babysit/tmux]`
- tmux socket: host sessions run on `-S ~/.babysit/tmux/host.sock` (`-L` shares `/tmp/tmux-$UID`)
- **Codex restricted modes: network off** (executive call, HUMAN.md): with `network_access=true` Codex reaches any tmux socket and reads `~/.babysitrc`. Revisit with `permission_profiles` / `deny_read` / `network_proxy` (present in 0.171 strings, unverified)
- `failIfUnavailable` only checks binaries; bwrap present but namespaces blocked → Claude starts and every Bash call fails

**§9 Deps**: capability probes must **run** a sandboxed command (`bwrap --ro-bind / / --unshare-user --unshare-net true`; Claude: `srt -c true` or a `claude -p` Bash smoke) and pick the unix-socket fallback only when the default probe fails. Ubuntu 24.04 guidance (unverified): `bwrap-userns-restrict` AppArmor profile. Never suggest flipping the sysctl.

**§10 Lifecycle**
- Readiness: queue the initial prompt until ready (`start.js:1622` drops it at timeout today); handle the Claude trust dialog (2.1.330: "Quick safety check… ❯ No, exit / Yes, I trust this folder", shown under bypass, default exit) and the API-key dialog; never a bare Enter before ready. Fix `claude.js:30` regex (stale for Docker too → ship independently)
- Recovery: host records are skipped at `recovery_blocker` ("Missing saved image identity") before any Docker reader → host eligibility branch there (native id + receipt in `sessions/<id>/`)

**Risks**: skew is live (Claude 2.1.330 → 2.1.332 mid-spike). Minimum versions + host e2e per release.

**Prototype (`spike/host-mode`) is reference only**, not a base: bugs listed in the report (dropped API routes, unquoted hook paths, `--settings` for every agent, unsandboxed `--host --mudbox`, missing `abort()`, no teardown).


## Goal

`babysit claude --host` → same babysit (tmux, registry, monitor, rules, loop, judge, list/web, notifications, logs, recovery, resume, clone, account selection); agent = host process, not `docker run`. Linux first-class, macOS supported.

## User constraints (2026-11-29)

- Babysit's credentials, never the CLI's own login (`/login`, Keychain). Long-lived setup-tokens are the norm
- Missing dep → offer install (TTY) or print the exact command. No workarounds that dodge the dep
- YOLO: no extra confirmation
- Host variant of the system prompt
- Linux primary, macOS should work

## What changed from v1 (review consensus)

- **Spike first, seams second.** Branch on `session.runtime` at the real gates; pull out `src/runtime/` once both lanes work. Moving every call site up front with "zero behaviour change" was the riskiest and least informative step
- **Prompt delivery unchanged.** The babysit prompt is the typed initial message (`config.initial_prompt`, GOTCHA 51). No `--append-system-prompt` or `developer_instructions`. Host = a runtime-aware `build_system_prompt`
- **Pane env ≠ launcher env.** The pane gets the tmux server's env (stale, minimal after reboot). The launcher writes a 0600 env snapshot; the entry builds env from it alone
- **Process groups aren't ownership.** Codex's server and completion helpers detach. Freeze and usage stats are cut from v1
- **Helpers aren't portable yet.** `capture.py` needs Python ≥3.11 (`tomllib`), hardcodes `/home/node`, reads `/proc`. `launch.mjs` scans `/proc`. The capture path is hardcoded in 4 files
- **Docker clone's `/original` is writable** (`run.js:652`) → host clone needs no sandbox
- **Cut:** `__helper` dispatch, `paths()` relocation, trust edits in `~/.claude.json`, the `apiKeyHelper` refusal, a new auth policy, cross-runtime fork, a 6-package-manager matrix, `--yes` auto-sudo, the doctor version comparison

## Key insight (still holds)

tmux lives on the host; the pane command is `docker run -it … entrypoint.sh agent …`. Pane-driven logic (monitor, rules, activity, exit sentinel, list, web bridge) works for any runtime. The work sits in about 5 container-id gates, the start path's Docker lane, recovery's Docker readers, agent arg builders, and helper portability.

## Architecture

### 1. Runtime selection (before anything Docker)

- `runtime: 'host' | 'docker'` lives on the session record; absent = docker
- It's resolved **before** the dependency preflight: flags, launcher, `launch:` yaml, resume/fork inheritance. Fix `merge_resume_flags` dropping explicit `false` (`resume.js:193`)
- `index.js:175` `check_dependencies()` gets a context `{ runtime, agent, mode }`
- No Docker and no `--host` → one line: "Docker not found: install it, or run with --host"
- Host lane in `start.js` skips `docker_daemon_status` (1070), watchtower (1083), `image_facts` (1085), `container_image` (1536), deferred upload/gate (1568–1578), `setup_credentials` sync + lease, and the container auth gate (1353–1392)

### 2. Host launch: `babysit __host-entry`

The foreground launcher:
1. Resolves everything (login, env, flags, absolute agent path via `command -v`)
2. Writes `~/.babysit/sessions/<id>/launch.env` (0600, dir 0700): the env snapshot after rc sourcing, `--env-exclude` and scrubbing, plus the account token
3. Creates tmux with an explicit cwd and pane cmd `<abs babysit> __host-entry <id>`; dev: `bun src/index.js`

`__host-entry`, the JS port of the relevant `entrypoint.sh` parts:
1. Sets `BABYSIT_RC_LOADED=1` before boot so `boot_babysitrc.js` doesn't re-source
2. Env = snapshot only, plus `TERM`/`COLORTERM` from tmux. Ignores the tmux server env
3. `PATH` = `<session>/bin` (claude shim: the existing `claude-shim.sh`, parametrised by `BABYSIT_CLAUDE_RC` / `BABYSIT_CLAUDE_ACCOUNT_ENV`) + snapshot PATH
4. Agent = `python3 capture.py launch -- <abs agent> …`. This keeps today's root-pid mechanism; `BABYSIT_COMPLETION_ROOT_PID` is set by `capture.py`, not the entry. Codex/OpenCode go through the effort supervisor (§7)
5. Forwards signals, reaps, writes the durable exit receipt to the session dir (not a temp dir), prints the exit sentinel. Monitor cleanup is unchanged

Capture/control dirs keep their validated `/tmp/.babysit-{completion,control}-<uuid>` paths (`launch_channel.js:100`, `control-store.mjs:7`). On a shared host: pre-create 0700 with `O_EXCL`, fail on EEXIST. Fix `mkdir(exist_ok=True)` at `completion_capture.js:103`.

### 3. Credentials: babysit's, never the CLI's own

- **Claude**: reuse `resolve_claude_login` unchanged. The selected setup-token (account → rc) or a babysit-configured API/Bedrock/Vertex route (same as Docker today) goes into the snapshot
  - Hard rule: no babysit login → refuse ("needs a setup-token"). Never fall through to host `/login` or the Keychain
  - Host-specific account env: **omit `BABYSIT_CLAUDE_HOT_SWAP`** (`claude_accounts.js:300`); otherwise the shim unsets the token (`claude-shim.sh:29`)
  - Scrub inherited auth vars not set by babysit (`CLAUDE_CODE_USE_*`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY`, `ANTHROPIC_PROFILE`). Reuse Docker's env key list, no second policy
- The account env file lives in `<session>/` for the session lifetime (0600, 0700 dir). It's needed for the nested-`claude` shim and for restarts. Removed on close
- Account switch on limit = existing restart path (`--resume <native id>` + next token). `claude_hot_swap` is false for host
- Known gap: a login-shell rc that prepends PATH can put the real `claude` ahead of the shim. A nested `claude -p` then falls through to the host login. The spike proves whether this happens; if it does, document it
- **Codex**: the host `~/.codex/auth.json` is the store babysit already reads. No staging or flush. Docker-staged config becomes `-c` overrides: `check_for_update_on_startup=false`, model nux keys, `apps=false` (`setup.js:249–258`; otherwise an update dialog eats the launch Enter, GOTCHA 92)
- **OpenCode**: Docker lends Codex's login (`opencode_codex_login.js`). Host v1 requires native OpenCode auth; refuse with the command to run

### 4. System prompt: host fragments, same delivery

- `build_system_prompt( mode, { runtime, workspace, original } )` gains `base_host`
  - Content: no container, the user's real machine, real workspace path, read `~/.agents/AGENTS.md` first, no Co-Authored-By, `babysit model|effort|exit|stuck`
  - Dropped vs Docker: Puppeteer/xvfb, sudo and `host.docker.internal` lines
- Host clone/mudbox/sandbox fragments use real paths and say honestly: "guard rails, not isolation"
- Thread runtime and paths through every builder caller: start (1421), monitor reload (`monitor.js:169`), reset, the clone guard (`start.js:364`, 1443). Mirror in SPECIFICATION.md

### 5. Gates and call sites (branch now, extract later)

| Gate | Host behaviour |
|---|---|
| `launch_channel.js:102` (container id required) | Read the capture dir in-process with `fs`; same parser |
| `control/bridge.js:27` | Import `control-store.mjs` in-process (precedent `index.js:44`). Extract a callable from `control-store-bin.mjs` (it runs on import) |
| `monitor.js:520` watchdog, `judge.js:115` | Judge spawns locally with the snapshot env; drop `--user node`, GNU `timeout`, `/proc` (replace with `deadline.js`) |
| `monitor.js:485` force close, cleanup | Signal recorded owned groups (§6), escalate, wait, then remove the session run files |
| `account_switch.js:277` | `hot_swap` false → restart |
| `freeze.js`, `stats.js` | Refuse/skip for host (v1) |
| `store.js:39` `session_workspace()` | Honour a stored `run_workspace` (host sandbox/mudbox scratch dir) |
| `agents/{claude,codex,opencode}.js` arg builders | Take `{ runtime, mode }`. Codex `codex.js:142` currently always bypasses its sandbox |

In-session `babysit model|effort|exit|stuck|…` already routes in-binary (`index.js:126`). It needs `BABYSIT_CONTROL_ID` in the snapshot. In-session `babysit mode` prints `host` (user call 2026-11-29), same as outside a session. Consequence: skills gating self-control on `babysit mode | grep container` (shapeshift) skip it in host sessions; they could test `$BABYSIT_CONTROL_ID` instead (user's skills, not this repo).

After the slice works: pull these branches into `src/runtime/{docker,host}.js` with only the methods that ended up used.

### 6. Process ownership and teardown

- The entry spawns the agent in its own process group and records `{ pid, pgid, start_time, boot_id }` in the session dir
- The supervisor also records the groups it detaches: the Codex app-server and the completion helpers
- Stop: SIGTERM each recorded group → grace → SIGKILL, then wait. Before signalling, verify the PID identity (start time + boot id) against reuse
- One process-tree path for both OSes: `ps -A -o pid=,ppid=,pgid=,comm=`. It replaces the `/proc` walks in `capture.py` and `launch.mjs`
- Known gap: a tool that `setsid`s itself escapes. Same as running the agent natively; documented

### 7. Helper portability (blocks every agent)

- `capture.py`: Python ≥3.11 is required (dep §9). Parameterise `persist_receipt` roots (`completion_capture.js:80`). Replace the `/proc` ancestry with `ps`. Allow the user's shell (zsh) in the hook-runner allowlist (line 38)
- The capture helper path becomes an env var (`BABYSIT_CAPTURE_HELPER`) instead of the string-matched `/home/node/.babysit-capture/capture.py` in `launch.mjs:238`, `codex-completion.mjs:4` and `completion_capture.js:340`
- OpenCode plugins: write them as real directories into `<session>/` (V2 requires a dir; `import.meta.url` can't point into the binary)
- Effort supervisor loopback exposure (Theo):
  - Codex WS and OpenCode HTTP on shared host loopback are unauthenticated
  - Host v1: authenticated transport (unix socket or random token) if the CLIs support it — spike
  - Otherwise: no managed effort for Codex/OpenCode on host. Native `/model` via terminal control still works for OpenCode

### 8. Modes ↔ native sandboxes: guard rails, not containment

| Mode | Docker | Host |
|---|---|---|
| regular | RW workspace, rest of the FS isolated | full host, no sandbox |
| clone | copy; `/original` **writable**, prompt-guarded | cwd = clone dir (already on host), no sandbox, same prompt guard |
| mudbox | RO workspace | native sandbox (spike picks A or B) |
| sandbox | empty throwaway workspace | `~/.babysit/host-sandboxes/<id>` + native sandbox, cwd there; removed on close |

Mudbox variants to spike:
- **A**: cwd = workspace, plus a write deny on it
  - Claude: `filesystem.denyWrite:[ws]` + `permissions.deny: Edit(ws/**)`, `Write(ws/**)`, `NotebookEdit(ws/**)`
  - Codex: `read-only` breaks `babysit stuck/exit` and temp writes
- **B**: cwd = scratch dir, the workspace is read via its absolute path (both sandboxes allow reads everywhere). Writes are limited to the scratch dir and tmp
  - Codex: `workspace-write --cd <scratch>`
  - Claude: sandbox + `blockWritesOutsideWorkingDirectories`
  - Cost: project `CLAUDE.md`/`AGENTS.md` aren't auto-loaded; the prompt points at them
  - Leaning B: one mechanism for mudbox and sandbox, and it works the same for both agents

Agent mechanics (docs-verified, see RESEARCH.md):
- **Claude**: `--settings <session>/claude-settings.json`. Hooks merge additively
  - Sandbox block: `enabled`, `failIfUnavailable`, `allowUnsandboxedCommands:false`, `autoAllowBashIfSandboxed`
  - `denyRead`: `~/.babysit`, `~/.babysitrc`, `~/.ssh`
  - Refuse restricted modes if the effective host settings carry `excludedCommands` or `filesystem.disabled`
  - The sandbox covers Bash only; hooks and MCP run outside it
  - Minimum Claude version 2.1.314 (`blockWritesOutsideWorkingDirectories`)
  - Linux deps: `bwrap` + `socat`
- **Codex**: `-a never` plus the sandbox flag (never `--yolo`, which drops the sandbox). `-c sandbox_workspace_write.network_access=true` for Docker parity. `notify` overrides replace the user's array → the helper chains the host's own (as today)
  - Managed resume rejects permission flags (`launch.mjs:73`, GOTCHA 139) → native fallback; live effort is lost on resume. Accepted for v1
  - Linux: `bwrap` on PATH; Ubuntu 24.04 needs AppArmor `bwrap-userns-restrict`
- **OpenCode**: no OS sandbox → host + mudbox/sandbox refused
- Open hole: the tmux socket is reachable from a sandboxed agent. It could `send-keys` into an unsandboxed session. The spike tests whether the native sandboxes block unix sockets (Claude `allowUnixSockets` defaults to block on Linux with seccomp). Otherwise run host sessions on a per-runtime tmux socket (`-L babysit-host`) and document
- Host sandbox conversations live in the shared native store (not ephemeral). Restart and account switch are allowed while the session is live; resume after close is refused (dir gone)

### 9. Dependencies: offer install, never dodge

- `deps/check.js` becomes a registry: `{ check, name, needed_for: { runtime, agent, modes, platform }, install: { apt, dnf, pacman, brew } }`
- Checks test **capability**, not existence:
  - `python3 -c 'import tomllib'` (the macOS CLT stub "exists")
  - `claude --version` ≥ minimum
  - `bwrap --version`
- Host deps:
  - always: `tmux`, `git`, `python3 ≥3.11`, the agent CLI (official installer / `npm i -g`)
  - Linux + sandboxed modes: `bwrap` (Claude + Codex), `socat` (Claude)
- Async preflight; missing + TTY → `Install bubblewrap? Runs: sudo apt-get install -y bubblewrap [Y/n]`. Declined, non-TTY or unknown package manager → print the command and exit 1
- `babysit doctor` shows the host dep table

### 10. Lifecycle parity

- **Recovery** (boot sweep):
  - Must not throw on host sessions (`recover.js:101` docker id check, `:108`, `:132–157` inspect, `:160` image pin)
  - Host eligibility: a native id is known, the exact conversation is verified by `fs` readers of the host store (reuse `state_readers.js`), the receipt sits in the session dir
  - `transcript.js` readers get host variants
  - `recover_init.js` requires Docker only when Docker sessions exist
  - The relaunch uses the snapshot, refreshed with the absolute agent path
- **Resume**: same runtime only. A missing native id fails closed for host (`resume.js:219` "latest" against a shared store would pick a stranger's conversation)
- **Fork**: same runtime only. Host native fork = native `--fork-session` / `fork` on the shared store; no copying
- **Archive**: reuse the existing mirror (SQLite backup, subagents) with host roots, filtered by native id + descendants
- **Prune/clean**: host sessions own no volumes; remove session run files and host sandboxes
- **list / web**: a `host` badge, no usage columns
- **Launcher**: a Host switch, which disables devices/ports/Docker. Persists per workspace; `launch: runtime: host`
- **Rejected with `--host` (v1)**: `--adb/--ios/--mac/--windows/--devices`, `--port`, `--docker`, `--ignore-host-agents-md` (overlays can't hide native host instructions)
- **Startup**: readiness waits through a trust/bypass dialog. The initial prompt is queued until ready, so a trust prompt answered by the user or a rule doesn't drop the task (`start.js:1586`, 1670). Codex trust via `-c projects."<p>".trust_level`. No `~/.claude.json` edits

## Phases

| # | Work | Exit criteria | Parallel lanes |
|---|---|---|---|
| S0 ✅ Linux (container) / S0b ⏳ | Spike on Linux + macOS: fake agent + real Claude through `__host-entry` with `if host` branches | Proven: token selection (Keychain/`/login` ignored), nested-claude shim per shell, `--settings` hook merge + `skipDangerousModePermissionPrompt`, mudbox A vs B write denial (Bash + file tools, yolo + resume), sandboxed write to control dir, unix-socket/tmux reachability, teardown of detached descendants, Codex managed resume with sandbox flags, hook latency (python start) | spike tracks: auth · sandbox · process/helpers |
| P1 | Claude-only vertical slice, regular + clone: runtime selection, deps installer, env snapshot, credentials, host prompt, gates (capture, control, judge, close), recovery skip→host recovery, resume fail-closed | launch → monitor → rules → exit → resume → reboot recovery on a Linux host, then a macOS smoke | deps · prompt · entry/credentials · recovery |
| P2 | Helper portability + Codex: `ps` tree, capture path env, Python 3.11, codex `-c` overrides, supervisor transport | Codex regular/clone parity minus live effort if transport unproven | |
| P3 | Mudbox + sandbox via native sandboxes (Claude, Codex), OpenCode refusals | the S0 write-denial tests are now e2e | |
| P4 | Extract `src/runtime/`; OpenCode (native auth), fork, archive, launcher, docs, CHANGELOG, SPEC | Docker suite green and unchanged | |

## Testing

- **Unit**: runtime resolution (incl. resume inheritance and false flags), dep registry × platform, snapshot env (no hot-swap flag, scrubbed auth vars, `--env-exclude`), Claude settings overlay per mode, host prompt fragments, PID identity checks
- **E2E**: fake agent in a host tmux session → list, rules, exit sentinel, close, recovery relaunch
- **Live**: Claude (setup-token) + Codex on Linux per mode; macOS checklist (Keychain login present but ignored, `ps` tree, Seatbelt, CLT python stub → installer)
- Budget one e2e run against the host CLI versions per release. The screen parsers are tuned to image versions (GOTCHAs 92, 100, 182)

## Risks

- **Host CLI version skew**: host CLIs auto-update, but babysit's screen parsers are tuned to the image's CLI versions → minimum versions + an e2e on host versions
- **Guard rails ≠ isolation**: full-disk read and open network stay possible. Say so in the prompt, help text and README
- **Shared native stores**: many concurrent sessions in one `~/.claude` / `~/.codex`. The CLIs cope; babysit code must not assume exclusive ownership
