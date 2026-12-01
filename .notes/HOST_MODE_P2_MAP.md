# Host mode P2: implementation map (Linux, Codex, regular + clone, `--host`)

Checked against `feat/host-mode-p2-p4` @ `6c8bcd0` (v2.14.0, P1 shipped). Read-only survey; nothing edited. Plan precedence: v4 + P1 review amendments > v3 > v2 (`HOST_MODE_PLAN.md`). "Inert" = only fires for `runtime: 'host'` + `agent: 'codex'`, which `modes/host.js:42` refuses until lane H2 lands.

## Verified in this container (codex-cli 0.171.0, node 24.22, bun)

| Fact | Evidence |
|---|---|
| `--no-daemon` exists on root, `resume`, `fork` | `codex --help`, `codex resume --help`, `codex fork --help` |
| **`--no-daemon` + `--remote` is fatal** | `ERROR: --no-daemon cannot be used with --remote.` (root and `resume`) |
| `app-server` rejects `--no-daemon` | usage error |
| `codex exec` has no `--no-daemon` | `codex exec --help` (does exec start a daemon? unverified → judge item) |
| `features.daemon_auto_start` (stable, default true) exists | `codex features list` |
| `-c table={k=v}` **deep-merges** with config.toml (doesn't replace the table) | config `[features] step_model_switching=true` + `-c 'features={apps=false}'` → both effective. Same override path as `projects=` → user's other trusted projects survive (closes the spike's open question; confirm `projects` in e2e) |
| `app-server --ws-auth capability-token --ws-token-sha256 <hex>` works, **no token file needed** | live: no header → handshake rejected; `Authorization: Bearer <token>` → `initialize` OK; wrong bearer → rejected |
| Node 24 **and** Bun `new WebSocket(url, { headers })` send the bearer | same live test, both runtimes |
| `app-server` flags present: `--listen ws://IP:PORT|unix://PATH`, `--ws-auth`, `--ws-token-file`, `--ws-token-sha256` | `codex app-server --help` |
| TUI: `--remote <ADDR>`, `--remote-auth-token-env <VAR>` | `codex --help` (E9 proved TUI auth on chonki) |

## Shared contracts (fix before lanes split)

- **Supervisor runs in-process in the entry.** No `node` on hosts; `launch.mjs` is pure ESM (node: builtins + `rpc.mjs` + `codex-completion.mjs`), already bundle-safe (`cli/main.js:45` imports `command.mjs`). Entry: `await import('../../docker/assets/effort/launch.mjs')` only when `launch.agent === 'codex'`.
- **`launch(argv, options)`** (Docker CLI tail `launch.mjs:338-345` keeps calling `launch(argv)` → defaults = today):
  `{ env = process.env, no_daemon = false, ws_auth = null /* { token } */, on_spawn = null /* ({ role, pid, pgid, start_time }) */ }`.
  `env` is mandatory on host: the entry's `process.env` is the stale tmux-server env (`launch.mjs:272` copies `process.env` today).
- **Auth env var: `BABYSIT_EFFORT_AUTH`** (bearer). Name must avoid `KEY`/`SECRET`/`TOKEN`: Codex's `shell_environment_policy` default excludes drop those from tool shells, and in-session `babysit effort` runs from a tool shell (verify default on 0.171; the name is safe either way). Server gets `--ws-token-sha256 sha256(token)` (argv-safe, no file, no cleanup).
- **`BABYSIT_CAPTURE_HELPER`** (abs `run/<id>/capture.py`) in the host snapshot; capture prefix detection = `argv[1] === (env.BABYSIT_CAPTURE_HELPER || '/home/node/.babysit-capture/capture.py') && argv[2] === 'launch' && /^python3(\.\d+)?$/.test(basename(argv[0]))`. Python + helper paths flow to `observe_completions`.
- **`owned.json` v1 + optional `groups: [{ role: 'codex-app-server', pgid, start_time }]`**, appended by the entry from `on_spawn` (atomic `write_private_file`). Absent = P1 behaviour.
- **`host_state_roots(agent, env)`**: claude → `<CLAUDE_CONFIG_DIR|~/.claude>/{projects,plans,todos}` (today); codex → `[<CODEX_HOME|~/.codex>/sessions, <CODEX_SQLITE_HOME|CODEX_HOME|~/.codex>]` (mirrors `live_roots` = Docker volume targets `codex.js:117-121`; readers use `roots[0]`).
- **Codex auth = the host's own `${CODEX_HOME:-~/.codex}/auth.json`**, read in place: it's exactly what Docker stages + two-way syncs (`credentials/setup.js:38-70`, `codex.js:94-103`). Codex's AuthManager does guarded reloads on 401/refresh (RESEARCH.md:32), so sharing the file beats Docker's copy. No staging, no sync, no lease. `CODEX_API_KEY` / `OPENAI_API_KEY` ride the snapshot (unless `--env-exclude`d).

---

## 1. Selection, refusals, deps (lane H2)

| Site | Now | Change | Risk |
|---|---|---|---|
| `modes/host.js:42` | `agent !== 'claude'` refused | refuse only `opencode` ("P4") | low |
| `modes/host.js:54-80` `host_resume_refusal` | Claude forms only; **`-c` = `--continue`** → every `babysit codex --host -c k=v` would be refused; message hardcodes "Claude" / `~/.claude` (`:67`) | take `agent`: claude = today; codex = refuse `resume_latest`, `resume\|fork --last`, `resume\|fork` with no id (picker), `--all`; never treat `-c` as latest; agent-named message ("…shared ~/.codex…; babysit codex resume <uuid>") | medium |
| `start.js:1176-1182` | passes `passthrough` | also pass `agent: agent.name` | low |
| `cli/launcher.js:31` `refuse_host_choice` | "Host supports Claude only" | allow codex | low |
| `cli/registry.js:70-71`, README `:58,92-98`, help topics | "Linux + Claude only" | "Linux; Claude, Codex"; deps line adds python ≥3.11 for Codex | low |
| `deps/check.js:32,87-117`, `cli/main.js:185` | host checks `python3 ≥3.9` + real `claude`; no agent context | `check_dependencies({ runtime, agent: cmd.agent })`. Codex host: `codex` on PATH; **python ≥3.11** (`tomllib`: without it `notify-command` fails → `observe_completions` throws → `launch()` throws → session dies, `launch.mjs:297`); capability probe: `codex --help` has `--no-daemon`, `codex app-server --help` has `--ws-token-sha256` (else refuse: "codex ≥0.171 needed"). Real `claude` only warns for codex (nested claude). | medium (Ubuntu 22.04 python 3.10 → refused) |
| `start.js:1025-1029,1250-1256,1384` `host_settings_refusal` | refuses any host launch with an account when Claude settings carry a competing route | codex sessions: warn ("nested claude will use <key>"), don't refuse | low |

Tests: `tests/launcher.test.js` (codex+host allowed, opencode refused), `tests/registry.test.js` (README row), new cases in `tests/host_launch.test.js` or `tests/resume.test.js` for `host_resume_refusal` codex matrix (`-c model=x` allowed, `resume --last`/bare `resume`/`fork --last` refused, `resume <uuid>` allowed), deps tests (python 3.10 + codex → refused; claude missing + codex → warn only; probe without `--no-daemon` → refused).

## 2. Host auth gate (lane H2)

- `start.js:1501-1507` host branch skips `acquire_credentials` entirely → no Codex gate today.
- Add `host_auth_state(agent, launch_env)` in `agents/auth_gate.js` (next to `local_auth_state:71`): synthesize `{ source: expand(<CODEX_HOME|~/.codex>/auth.json from launch_env), target: agent.container_paths.creds }` + env key presence → `agent.credentials.gate()` (`codex.js:74-87`). In the host branch: `missing` → same confirm/abort as `start.js:1537-1547` (recovery/batch skip). `unknown`/`refreshable` pass.
- Logout while running: pane `failure_pattern` (`codex.js:168`) → monitor logout handler; `restage` = `creds_sync?.flush` = null on host (fine, `monitor.js:583`). Host probes keep GOTCHA 160's `refresh_free` guard (applies to every `babysit_` tmux session).
- Risk: low. Tests: `tests/auth_gate.test.js` (missing/usable/refreshable from a temp CODEX_HOME; env key = usable), `tests/launch_phases.test.js` (host codex + missing auth → abort, no Docker seam).

## 3. Agent command, `-c` overrides, env (lane G)

| Site | Now | Change | Risk |
|---|---|---|---|
| `start.js:1570` `build_agent_command` → `docker/run.js:881-948` | yolo → `--dangerously-bypass-approvals-and-sandbox`; else `--sandbox danger-full-access` (`codex.js:142,147`); `--model gpt-6-astra`, `-c model_reasoning_effort="medium"` | unchanged (parity, see Q1) | — |
| `runtime/host/prepare.js:105-106,122-123,137` | always writes `claude-settings.json` and appends `--settings <file>` | **claude only**. Codex: `[binary, ...codex_host_overrides, ...args]` (insert after `[0]`; root `-c` works before `resume <id>`) | high if missed: codex rejects `--settings` |
| `agents/setup.js:208,228-264` | `inject_codex_first_run_bypass` writes a staged config.toml | export pure `codex_host_overrides(raw_config, { workspaces })` sharing the same knowledge: `-c check_for_update_on_startup=false`; `-c features.apps=false` only if the user's config doesn't set it (`??=` parity; parse error → same "Invalid Codex config.toml at line…" refusal); `-c projects={"<ws>"={trust_level="trusted"}}` (inline table; keys via `JSON.stringify`, TOML-compatible; add git toplevel when ≠ ws; clone = clone dir); `-c tui.model_availability_nux={…=2}` for `CODEX_KNOWN_MODELS_FOR_NUX`. Never `apps=false` (fatal), never dotted `projects."<p>".trust_level` (ignored) | medium |
| `prepare.js:80-83` | `python3` any version | codex: require `import tomllib` (`python -c`), else throw "python ≥3.11" | low |
| `prepare.js:113` shim | `bin/claude` | keep (nested claude); add `bin/codex` shim (Q4) | low |
| `runtime/host/env.js:56` | merges `agent.extra_env(mode)` | **`codex.js:212-214` returns `CODEX_SQLITE_HOME=/home/node/.codex/sqlite`** → on host Codex writes its SQLite under `/home/node`. Fix in `codex.js`: `extra_env: (mode = {}) => mode.host ? {} : {…}` (the adapter owns it; Docker `start.js:1709` unchanged) | high if missed |
| `env.js:58-78` | ids + paths | add `BABYSIT_CAPTURE_HELPER: paths.helper`; codex: `CODEX_HOME` = expanded host codex home (explicit beats capture.py's container default) | low |
| `env.js:68-78` | `CLAUDE_ENV_FILE`, `BABYSIT_CLAUDE_*` | keep for codex sessions (nested claude); harmless to Codex | — |

Tests: `tests/setup.test.js` (`codex_host_overrides`: user `features.apps=true` kept; trust inline table quoting with spaces/quotes; nux list; invalid TOML refuses without echoing content), `tests/host_launch.test.js` (codex: no `--settings`, overrides after binary, no `claude-settings.json`), `tests/host_env.test.js` (codex: no `CODEX_SQLITE_HOME`, `CODEX_HOME` set, `BABYSIT_CAPTURE_HELPER` set), `tests/agents.test.js` (`codex.extra_env({ host: true })` empty; Docker unchanged).

## 4. Supervisor: daemon, transport auth, capture path, env (lane E, Docker-safe)

| Site | Now | Change | Risk |
|---|---|---|---|
| `effort/launch.mjs:234` signature | `launch(argv)` | `launch(argv, { env, no_daemon, ws_auth, on_spawn })` (contract above) | low |
| `launch.mjs:238-240` capture detection | `argv[0] === 'python3' && argv[1] === '/home/node/.babysit-capture/capture.py'` → **silently no capture on host** (abs python, `run/<id>/capture.py`) | contract detection (`BABYSIT_CAPTURE_HELPER`) | high if missed |
| `launch.mjs:272-280` env | `{ ...process.env }`; drops stale `BABYSIT_EFFORT_*` | `{ ...options.env }`; also delete `BABYSIT_EFFORT_AUTH` | high if missed (stale tmux env) |
| `launch.mjs:68-76,316` passthrough | native CLI, args untouched (codex resume/fork with explicit permissions always lands here: babysit passes bypass/sandbox flags → `permission_override`) | `no_daemon && agent === 'codex' && command ∈ {undefined, resume, fork} && !args.includes('--remote')` → insert `--no-daemon` after the executable. **Never on the managed TUI** (`--remote` + `--no-daemon` fatal) or `app-server` (rejects it) | high: without it host resume/recovery spawns the setsid'd shared daemon (spike blocker) |
| `launch.mjs:283-285` server | `ws://127.0.0.1:<free>`, unauthenticated, `detached: true` (setsid) | `ws_auth` → env `BABYSIT_EFFORT_AUTH=<token>`; server args `+ --ws-auth capability-token --ws-token-sha256 <hex>`; `on_spawn({ role: 'codex-app-server', pid, pgid: pid, start_time })` | medium |
| `launch.mjs:307` TUI args | `--remote <ep>` | `+ --remote-auth-token-env BABYSIT_EFFORT_AUTH` when `ws_auth` | medium |
| `launch.mjs:217` `wait_for_server`, `:297` observer | `connect_rpc(ep)` | token from env (see rpc) | — |
| `effort/rpc.mjs:2,9` | `new WebSocket(address)`; loopback ws only | `connect_rpc(ep, { token = process.env.BABYSIT_EFFORT_AUTH })` → `new WebSocket(address, token ? { headers: { Authorization: \`Bearer ${token}\` } } : undefined)` (verified node 24 + bun). `codex.mjs:18`, `codex-model.mjs:7` then work unchanged in-session | low |
| `effort/codex-completion.mjs:4,125,158,168` | `python3` + hardcoded `/home/node/.babysit-capture/capture.py` | `observe_completions(ep, { env, args, python, helper })`, defaults = today | medium |
| `launch.mjs:258-265` signals | SIGINT/TERM/HUP → interrupted 130/143/129 → `stop_children` | unchanged (a stray SIGINT ends the session, Docker parity) | low |
| `launch.mjs:168-187` `descendants` | walks `/proc` | fine (Linux only) | — |

Tests: `tests/effort_launch.test.js` (host capture detection with abs python + env helper; Docker argv still detected; `no_daemon` inserted on passthrough resume/fork/bare, **not** with `--remote`, not managed, not `app-server`; `ws_auth` adds server/TUI flags; `env` option used instead of `process.env`; `on_spawn` fires with server pgid), `tests/effort_codex.test.js` / `tests/model_codex.test.js` (bearer header when env set, none otherwise), `tests/effort_completion.test.js` (python/helper injected into identity, notify-command, notify chain).

## 5. capture.py portability for Codex (lane F, Docker-safe)

| Site (`agents/completion_capture.js`) | Now | Change | Risk |
|---|---|---|---|
| `:52` `codex_root_session`, `:275` `codex_notify` | `CODEX_HOME` default `/home/node/.codex` → on host without `CODEX_HOME` no rollout found → `save` drops the identity (`:210`) → **resume fails closed forever** | default `pathlib.Path.home() / '.codex'` (Docker HOME=/home/node: identical). Env sets CODEX_HOME anyway (§3) | high if missed |
| `:300` notify argv | `['python3', __file__, 'codex', …]` (PATH python may be <3.11 or differ) | `sys.executable` | low |
| `:18-46` `root_hook` | `/proc` ancestry; npm `node codex.js` exception | fine on Linux; host codex may be npm shim or native: both handled. In-process supervisor: observer helpers get `ROOT_PID = entry pid`, helper's parent is the entry → passes | — |
| `:286-316` `launch` | catches `ImportError` → runs without notify | keep; deps/prepare guarantee ≥3.11 | — |
| `:359` OpenCode plugin path | hardcoded | P4 (OpenCode) | — |

Tests: `tests/completion_capture.test.js` (HOME-relative CODEX_HOME default finds a rollout under a temp HOME; notify argv[0] = `sys.executable`; Docker paths unchanged).

## 6. Entry, ownership, teardown (lane G)

| Site | Now | Change | Risk |
|---|---|---|---|
| `runtime/host/entry.js:97-98` | `helper('launch', agent, ...command)` child | codex: `status = await launch([python, helper, 'launch', 'codex', ...command], { env, no_daemon: true, ws_auth: { token: randomBytes(32).hex }, on_spawn })` | medium |
| `entry.js:102-110` owned.json | `agent_pid` = capture child | codex: write at start without `agent_pid`, rewrite with `groups` from `on_spawn` | low |
| `entry.js:114-121` signals | HUP/TERM → `agent.kill` | codex: only set `interrupted = 1`; `launch()` handles its children. Keep SIGINT no-op (launch's own handler still fires: parity) | medium |
| `entry.js:124-133` exit | `capture.py exit <agent> …`, sentinel | unchanged | — |
| `runtime/host/teardown.js:105-150` `stop_host_session` | entry pgid TERM → scope stop → pgid KILL | add: for each `owned.groups[]` with matching `get_process_identity(pgid) === start_time` + boot id → TERM `-pgid` with the entry group, KILL at the end. Covers no-scope hosts (tmux outside systemd) where the setsid'd app-server escapes the pane group | medium |
| `teardown.js:26-27` | `HOST_FILES`, `SECRETS` | unchanged with `--ws-token-sha256` (no token file). If a file fallback is chosen: add `app-server.token` to both | low |
| `runtime/host/layout.js:6-15,52-58` | Claude roots only | `host_state_roots(agent, env)`; `session_host_roots` passes `session.agent`. Callers unchanged: `sessions/transcript.js:66`, `threads/runtime.js:121`, `cli/recover.js:48` | high if missed (codex transcript/receipt/journal read Claude dirs) |

Tests: `tests/host_entry.test.js` (codex path calls an injected `launch` seam with env/no_daemon/ws_auth; owned.json gains `groups`; HUP → marker 143, no `agent.kill`), `tests/host_teardown.test.js` (groups signalled only on identity match; reused pid skipped; no-scope path kills groups), `tests/transcript.test.js` (codex host verify passes `<CODEX_HOME>/sessions` first; receipt reader unchanged), `tests/host_env.test.js` or new `tests/host_codex.test.js` (`host_state_roots('codex', { CODEX_HOME })`).

## 7. Startup dialogs, readiness, input gate (lane H1, Docker-safe)

- `agents/codex.js:47-54` `INITIAL_PROMPT_BLOCKERS`: add 0.171 trust (`/Trust this folder\?/i`, `/Trust and continue/i`) and update modal (`/Update now/i`, `/Skip until next version/i`). Keep the stale `Do you trust the contents of this directory`.
- Add `startup_dialog(screen)` to the codex adapter (shape = `claude.js:76-87`, bottom-anchored, `null` when the codex `composer` is live): `trust` (above), `update` (above + `Update available`), `onboarding` (`Sign in to Codex`, `Choose an approval mode`, `Press enter to continue`). Defaults are dangerous: trust Enter persists trust into the user's `config.toml`; update Enter **updates the codex binary mid-session**.
- Consumers already generic: `babysit/monitor.js:392-394,511` (input gate + deferred delivery), `start.js:1797-1800` (defer). Warn text at `start.js:1800` says "asking to trust": make it `startup_dialog`-kind aware (lane H2, one line).
- With `-c` trust + `check_for_update_on_startup=false` these shouldn't appear; the gate is the safety net (fresh `CODEX_HOME`, untrusted git toplevel, version skew).
- Risk: medium (wording drifts per Codex release). Tests: `tests/startup_dialog.test.js` (codex trust/update/onboarding fixtures verbatim from E11; composer + history mentioning "Trust this folder" → null), `tests/agent_screens.test.js` (blockers make `initial_prompt_ready` false).

## 8. Recovery, resume, restart (lanes G/H2; mostly already generic)

- `recover.js:62-80` `recovery_blocker`, `:127-231` `recover_session`, `:332-370` `close_session`: runtime-keyed, agent-agnostic. `AUTH_ENVIRONMENT` (`recover.js:92`) restores `CODEX_HOME`. Only the roots fix (§6) is needed.
- Recovery relaunch = `codex … resume <uuid>` + bypass flags → passthrough → `--no-daemon` (§4). Live effort absent after resume (GOTCHA 139, Docker parity).
- `restart.js:46` hard block without native id: generic. `account_switch.js`: Claude-only, n/a.
- Fail-closed: `resolve_agent_resume_target` (`start.js:524-578`) → `resume_latest` for codex = `resume --last` (`codex.js:151`) → refused by the agent-aware `host_resume_refusal` (§1).
- Tests: `tests/recover.test.js` / `tests/recovery_lifecycle.test.js` (host codex record: dry-run `recoverable` with stubbed readers, roots = codex), `tests/restart.test.js` (host codex without id hard-blocked).

## 9. Judge (lane H2)

- **Bug-in-waiting:** `cli/monitor.js:122-128` `host_judge` uses `claude_bin: session.host_launch?.agent_bin` → for a codex session that's the **codex binary run with Claude args** (`judge.js:36`).
- Change: `claude_bin = resolve_host_bin('claude', env.PATH, { run_root })` (`runtime/host/env.js:134`); no real claude or no Claude login/route → return `null` → `judge_session` (`judge.js:131-134`) returns null (watchdog behaves as "no verdict"). Codex judge on host stays off until `codex exec` is proven daemon-free (Q7).
- Tests: `tests/host_monitor.test.js` (codex session → claude bin resolved from PATH, never `host_launch.agent_bin`; no claude → null), `tests/watchdog.test.js` unchanged.

## 10. Nested CLIs inside a host Codex session (lane G)

- **Nested `codex`**: plain `codex` from a tool shell auto-starts the shared daemon (`features.daemon_auto_start`), setsid'd, carrying this session's env (`BABYSIT_CONTROL_ID`, `TMUX`) → the user's later own `codex` connects to it and its tools can drive this session; the scope stop then kills the user's work. Fix: `run/<id>/bin/codex` shim (`exec <real codex> --no-daemon "$@"` for no-subcommand/`resume`/`fork` without `--remote`; everything else passes through). Same PATH-reorder gap as P1's claude shim; document.
- **Nested `claude`**: shim + `account.env` work when the shim leads PATH. Codex runs commands through a login shell, and its default env excludes likely drop `CLAUDE_CODE_OAUTH_TOKEN` → with `~/.profile` prepending `~/.local/bin` a nested claude uses the user's `/login`. `CLAUDE_ENV_FILE` (P1 fix) is Claude-only. Accept + document for P2 (Q5); live matrix records the result.
- **In-session `babysit`**: `bin/babysit` → `cli/main.js:131-134` IN_SESSION → `command.mjs` → `codex.mjs:18` `connect_rpc` → bearer from `BABYSIT_EFFORT_AUTH` (§4). `exit`/`stuck` ride the control store (`control/bridge.js:28-51`, host store already in-process).
- Tests: shim unit test (args matrix → `--no-daemon` placement) in `tests/host_launch.test.js`.

## 11. Unchanged on the host path (checked)

`sessions/launch_channel.js:103-113,267-283` and `control/bridge.js:28-51` (runtime-keyed, agent-agnostic); `threads/ingest.js:147-151` codex reader (needs roots only); `modes/prompt.js:15-17` host fragments (agent-neutral; `base_host` already says read `~/.agents/AGENTS.md`, which covers Docker's copy of it into `CODEX_HOME/AGENTS.md`, `setup.js:276-292`); list/web badge; monitor teardown and `cleanup_host_launch` (`monitor.js:377-391`); `start.js:1232` Claude-login requirement (claude only); OpenCode lent login (P4).

---

## Lanes (disjoint files) and merge order

| Lane | Files | Items | Docker impact |
|---|---|---|---|
| **E** supervisor | `docker/assets/effort/{launch,rpc,codex-completion}.mjs` | §4 | none (defaults = today) |
| **F** capture.py | `agents/completion_capture.js` | §5 | none (HOME=/home/node) |
| **H1** codex screens | `agents/codex.js` (blockers, `startup_dialog`, `extra_env` host guard), `agents/screens/codex.js` (only if the composer helper is reused) | §7, §3 extra_env row | stricter blockers (benefit) |
| **G** host runtime | `runtime/host/{prepare,entry,env,layout,teardown}.js`, new `runtime/host/codex.js` (shim source, override assembly), `agents/setup.js` (export `codex_host_overrides`) | §3 (minus extra_env), §6, §10 | none |
| **H2** wiring + docs | `modes/host.js`, `cli/launcher.js`, `cli/registry.js`, `deps/check.js`, `cli/main.js` (dep call), `cli/start.js` (gate, settings warn, refusal args, defer text), `agents/auth_gate.js`, `cli/monitor.js` (`host_judge`), README, `help_topics.js`, `SPECIFICATION.md`, CHANGELOG | §1, §2, §8 wiring, §9 | none |

- Overlap: none. `codex.js` only in H1; `setup.js` only in G; `start.js`/`monitor.js` only in H2.
- G depends on E's `launch()` options and F's defaults at runtime, not at compile time (seams in tests).
- **Merge order:** E, F, H1 (any order, Docker-safe) → G (inert: codex still refused) → H2 (removes the refusal; turns P2 on).
- Live e2e on chonki (copy P1's isolation recipe, `p1-live-e2e.md`): `babysit codex --host --yolo --loop` → ready without trust/update dialog → prompt delivered → rule fires → `babysit effort high` in-session (bearer) → `curl`/ws to the port without bearer = rejected → `babysit model` → completion events + identity in `/tmp/.babysit-completion-*` → `exit` → `ps` shows no `app-server`, no `--managed-daemon`, scope inactive → `babysit resume <uuid>` (passthrough, `--no-daemon` in `/proc/<pid>/cmdline`) → `tmux kill-server` → `recover` → clone mode once → nested `codex` and nested `claude` (`bash -lc`, `zsh -ic`) → user's other trusted project still trusted in a parallel plain `codex` run → Docker codex regression smoke.

## Open questions (recommended answer first)

1. **Non-yolo sandbox on host?** → Parity: keep `--sandbox danger-full-access` + approvals (plan §8: regular = full host). `workspace-write` turns network off, which blocks the loopback effort server, `npm install`, `babysit effort`. Real sandboxing is P3.
2. **Supervisor in-process vs `babysit __effort-launch` subprocess?** → In-process (no extra pid layer, shares the pane's foreground group, bundle-safe). Subprocess only if signal interplay misbehaves in e2e.
3. **Token transport?** → `--ws-token-sha256` (verified; no file). Fallback `--ws-token-file` in `sessions/<id>/` (then add it to `SECRETS`). `unix://` rejected: the WebSocket clients can't dial a UDS without new code.
4. **Nested `codex` shim in P2?** → Yes: small, and it closes the spike's cross-wire class for the common PATH case.
5. **Nested `claude` from Codex tools?** → Document the login-shell gap for P2; don't put the token on argv via `-c shell_environment_policy.set` (world-readable cmdline). Revisit with a Codex env file or `BASH_ENV` if the matrix shows `bash -lc` falls through.
6. **`features.apps`: force or respect the user?** → Respect an explicit user value (Docker `??=` parity); set false only when absent.
7. **Codex judge on host?** → Off in P2 (Claude judge via the resolved real claude only). Turn on once `codex exec` is shown to start no daemon (it has no `--no-daemon`; `-c` may force embedded mode: verify).
8. **Codex minimum?** → Capability probes (`--no-daemon`, `--ws-token-sha256`), not a version number; warn below 0.171.
9. **Python floor?** → ≥3.11 for Codex host (`tomllib`), refuse below. No vendored TOML parser.
10. **Picker resume (`resume` without id)?** → Refuse on host, matching P1's bare `--resume` refusal.
11. **Also adopt bearer + `--no-daemon` in Docker?** → Not in P2 (keep Docker byte-identical); consider in P4 once host proves them.
12. **Claude settings route refusal on codex sessions?** → Warn only; the route affects nested claude, not the agent.

### Critical files
- /workspace/src/docker/assets/effort/launch.mjs
- /workspace/src/runtime/host/{entry,prepare,env,layout,teardown}.js
- /workspace/src/agents/completion_capture.js
- /workspace/src/agents/codex.js
- /workspace/src/modes/host.js
- /workspace/src/cli/monitor.js (`host_judge`)
