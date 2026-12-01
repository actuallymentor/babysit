# Host mode P4: implementation map (extract `src/runtime/`, OpenCode, fork, archive mirror, Docker-less recovery/preflight, launcher/web, docs)

Checked against `feat/host-mode-p2-p4` @ `6c8bcd0` (v2.14.0 + notes). Edited nothing in src/tests. **Line numbers are pre-P2/P3**: P2 (Codex) and P3 (mudbox/sandbox) land first and will shift them and add branches → re-run the inventory grep (§1) before starting. Plan precedence: `HOST_MODE_PLAN.md` v4 + P1 amendments > this map.

## Assumptions about P2/P3 (verify when they merge)

- P2 generalises `src/runtime/host/prepare.js` per agent (Claude-only today: shim `:113`, `account.env` `:110`, `CLAUDE_ENV_FILE` `:117-119`, `--settings` `:122,137`), runs the effort supervisor (`docker/assets/effort/launch.mjs`) on the host, replaces the hardcoded capture path (`launch.mjs:238`, `completion_capture.js:4`) with `BABYSIT_CAPTURE_HELPER`, makes `host_state_roots` agent-aware (`layout.js:52-58`, Claude-only today), and decides nested-`claude` auth inside non-Claude host sessions. P4-OpenCode plugs into all of these.
- P3 allows mudbox/sandbox for Claude/Codex in `modes/host.js:20-21`; OpenCode stays refused (no OS sandbox).

---

## 1. Runtime extraction (`src/runtime/`)

### Inventory: every runtime branch outside `src/runtime/host/` (grep `runtime === .host.|session_runtime|mode\.host|flags\.host|runtime/host`)

| Site | What | Seam? |
|---|---|---|
| `cli/start.js:304` | `recover_clone_container` → false for host | no (one-liner) |
| `cli/start.js:1027` | `host_settings_refusal` (Claude settings routes) | no (agent policy) |
| `cli/start.js:1041` | `prepare_runtime`: skip socket/daemon/watchtower | already a seam |
| `cli/start.js:1172-1186` | `mode.host` + `host_refusal` / `host_resume_refusal` | no (policy, `modes/host.js`) |
| `cli/start.js:1190,1239,1398,1437-1439` | env-exclude warning, no hot swap, `container_name`/`image_id` null, `runtime: 'host'` | no |
| `cli/start.js:1387` | `host_identity()` vs `docker_identity()` | **identity** |
| `cli/start.js:1503-1507` | `acquire_credentials` skipped | no |
| `cli/start.js:1565-1598,1686` | `prepare_host` vs Docker lane | no (Docker lane ~70 lines, interleaved with launch ctx; moving it = the risky v1 refactor) |
| `cli/start.js:1752,1770,1797` | runtime label, prompt deferral | no |
| `cli/start.js:1978` | `monitor_environment` | no |
| `cli/restart.js:46,144` | blocker text; no image inspect | no |
| `cli/fork.js:481` | refusal (§3 removes) | — |
| `cli/monitor.js:287,380-390,430,439,484,527,537` | host flag, teardown, creds skip, archiver skip, force close, judge | **stop** (484) |
| `cli/recover.js:36-50` | final read: roots + python by runtime | **transcript access** |
| `cli/recover.js:74-76` | blocker: host files vs image pin | no |
| `cli/recover.js:149-153` | identity + `agent_running` | **identity** |
| `cli/recover.js:353-359` (close_session) | identity, unpause, stop | **identity**, **stop** |
| `control/bridge.js:30,32` | host store in-process | no (local) |
| `sessions/launch_channel.js:113,182` | capture dir gate | no |
| `sessions/transcript.js:79,156` | verify/receipt dispatch (already internal) | no |
| `sessions/transcript_archive.js:195` | host skipped (§4) | **transcript access** |
| `threads/runtime.js:119-121` | roots + python by runtime | **transcript access** |
| `disk_health.js:56` | `docker_in_use` | no |
| `deps/check.js:32` | `runtime_hint` (§6) | — |
| `cli/prune.js:21,542` | host sweep | no |
| `modes/prompt.js:15,49` | host prompt fragments | no (mode, not runtime) |
| `index.js:10` | `__host-entry` dispatch | no |
| `runtime/host/layout.js:64` | `is_host_session` — exported, **zero callers** | delete |

Raw `.runtime === 'host'` string compares: 13 (monitor 287; recover 36,74,149,353; bridge 30; launch_channel 113,182; transcript 79,156; archive 195; threads/runtime 119,121). `session_runtime` (`store.js:47`) used in 6 others.

### Proposed seam (minimal, 90%)

```
src/runtime/index.js    runtime_of(session|mode) → docker | host;  re-export session_runtime
src/runtime/docker.js   thin wrappers over src/docker/* (no code moves)
src/runtime/host/       unchanged dir; host/index.js gains the same 3 names
```
Only three methods have ≥2 callers:
- `identity()` — start 1387, recover 150, recover 354. Docker `docker_identity`, host `host_identity`.
- `stop(session)` — monitor 484, close_session 359, recover_session reconcile/stop 207-208. Docker `stop_docker_container(id||name)`, host `stop_host_session`.
- `transcript_access(session)` → `{ roots, run_python }` — recover 48-49, threads/runtime 119-121, archive mirror (§4), host handoff reader if ever (§3). Docker `{ live_roots(s), container_python(id) }`, host `{ session_host_roots(s), host_python(s.host_launch.python) }`.

Plus: replace the 13 raw compares with `session_runtime(s) === 'host'` (or `runtime_of(s).name`), delete `is_host_session`.

**Keep every DI seam name** (`identity`, `stop`, `stop_host`, `inspect`, `entry_alive`, `remove_host` in `recover_session`/`close_session` `:120-132,330-336`; `prepare_host_launch`/`host_identity` in `LAUNCH_SEAMS`): defaults change to `runtime_of(...)` calls, tests that inject them stay byte-identical → "Docker suite unchanged". Don't move the Docker prepare lane, monitor credential teardown or `recover_session` control flow.

- Risk: low (mechanical). Main risk is churn vs P2/P3 branches → do it **first** in P4, one commit, after P2/P3 merge.
- Tests: new `tests/runtime.test.js` (exists? P1 put cases in `host_launch.test.js`; add `runtime_of` + `transcript_access` both runtimes); full `bun test` must pass with zero test edits outside new files.

## 2. OpenCode on host (regular + clone; mudbox/sandbox refused)

| Site | Current | Change | Risk |
|---|---|---|---|
| `modes/host.js:42` | Claude only (P2 adds Codex) | `HOST_AGENTS = [claude, codex, opencode]`; opencode + `mudbox|sandbox` → "OpenCode has no OS sandbox; regular or clone only" | low |
| `cli/launcher.js:30-35` `refuse_host_choice` | "Host supports Claude only" | delegate to `host_refusal`-style shared check (one agent list) | low |
| `runtime/host/prepare.js` (P2's per-agent hook) | Claude files | new `runtime/host/opencode.js`: no shim/account.env/`--settings`; writes `run/<id>/opencode/plugins/{babysit-completion.js,babysit-effort.mjs}` as **real files**; routes through P2's host supervisor | med |
| `agents/completion_capture.js:359` plugin source | `spawn('python3','/home/node/.babysit-capture/capture.py')` | `process.env.BABYSIT_CAPTURE_PYTHON || 'python3'`, `process.env.BABYSIT_CAPTURE_HELPER || <container path>` (Docker unchanged: env unset) | low |
| `agents/completion_capture.js:5,428` | plugin seeded into `OPENCODE_CONFIG_DIR/plugins` (auto-discovered) | host never writes the user's config dir; plugin loaded via inline config (next row) | low |
| `docker/assets/effort/launch.mjs:140-141` | effort plugin = `new URL('./opencode-plugin.mjs', import.meta.url)` (points into `/$bunfs` in a compiled binary) | `env.BABYSIT_OPENCODE_PLUGINS` (colon list of `file://` paths) appended to `config.plugin`; fallback to `import.meta.url` (Docker) | med (needs live proof OpenCode loads `file://` plugins from `OPENCODE_CONFIG_CONTENT`) |
| `launch.mjs:310-313` managed server | `--hostname 127.0.0.1 --port N`, no auth (spike E9: 200 for `nobody`) | host env gets `OPENCODE_SERVER_PASSWORD=<32B hex>` per launch (in `launch.json` env, secret dir); OpenCode enforces Basic; clients already send it (`effort/opencode.mjs:20-23`, `catalog.mjs:32`) | low |
| `control/bridge.js:28-32` | opencode = terminal agent, host store in-process | none (correction: the OpenCode explorer flagged it; P1 already handles host) | — |
| `runtime/host/env.js:56` extra_env | `agent.extra_env()`; opencode `{}` (`opencode.js:280`) | host adds `OPENCODE_DISABLE_AUTOUPDATE=1` (Claude parity `DISABLE_AUTOUPDATER`) | low |
| `runtime/host/env.js` | keeps user `OPENCODE_CONFIG_DIR` (P1) | never set Docker's `/home/node/.config/opencode` (`opencode.js:183-186`) | low |
| **Auth** `agents/opencode.js:44-72` `resolve_opencode_auth_providers` | composes host `auth.json` + lent Codex login | host call passes `read_codex: () => null`; host env keys **are** evidence (GOTCHA 36 rule `:119` inverts: env is forwarded) | med |
| new host auth gate (in `modes/host.js` or `start.js` next to `host_settings_refusal` `:1026`) | — | no native provider (auth.json empty, no provider env key, no configured route) → refuse: "OpenCode on --host needs its own login: run `opencode auth login` (Docker lends Codex's login; host doesn't)". Also refuse when the only route resolved is the lent `openai` | low |
| model resolution `opencode.js:79,147` | evidence = container view | thread a `host` option so the resolver uses host evidence without the lent login | med |
| `runtime/host/layout.js:52-58` (P2 makes it per agent) | Claude dirs | opencode: `${XDG_DATA_HOME:-~/.local/share}/opencode` | low |
| `threads/ingest.js:195` | `ident or newest root session` | host: no fallback (`if not ident: return`, like `claude()` `:115`); shared global db would journal a stranger's session | **must** |
| `threads/ingest.js:192`, `transcript.js` CHECK_TRANSCRIPT opencode branch | `newest(**/*.db)` | host root is global → prefer `opencode.db` exactly; note `isolated_sqlite` copies the whole db per poll → cost grows with user history (measure) | med |
| readiness `opencode.js:272` | pattern | none; no `startup_dialog` (monitor uses `?.`, `babysit/monitor.js:392`) | low (version skew: dep check soft-warns below 1.19.6, the spike version) |
| resume/recovery | `--session <id>` (`opencode.js:206-212`); fail-closed list `modes/host.js:54-55` is Claude's (`--continue`/`-c`) | add OpenCode latest forms (`--continue`, `-c`, bare `--session`) to `host_resume_refusal`; `resume_latest` refusal already generic | low |
| deps `deps/check.js:59-63,108-113` | `find_real_claude` | agent-aware: `resolve_host_bin(agent.bin)` (reuse `runtime/host/env.js:134`, delete the duplicate SHIM walk) + per-agent tested version | low |

Tests: `tests/host_env.test.js` (opencode env: password set, autoupdate off, no Claude vars), `tests/host_launch.test.js` (opencode prepare writes plugin files 0600 under `run/<id>/opencode/plugins`, nothing under `~/.config/opencode`), `tests/effort_opencode.test.js` (`BABYSIT_OPENCODE_PLUGINS` merged, Docker URL unchanged), `tests/completion_capture.test.js` (plugin honours env paths), `tests/opencode_codex_login.test.js`/`model_opencode_selection.test.js` (host: lent login ignored, env evidence counts), `tests/web_threads_ingest.test.js` (host opencode without ident reads nothing), refusal matrix (opencode+mudbox/sandbox, no native auth). Live: OpenCode host launch → prompt → turn_completed → `babysit effort` → unauth curl to port = 401 → exit → resume by `ses_` → kill-server → recover.

## 3. Fork on host (same runtime, native only)

| Site | Current | Change | Risk |
|---|---|---|---|
| `cli/fork.js:480-481` | refuses host parent and `--host` | refuse only **cross-runtime**: host parent + Docker request, Docker parent + `--host` ("runtime is fixed per conversation") | low |
| `modes/host.js:43` | `if(fork) refuse` | drop | low |
| `cli/fork.js:105-133` `merge_fork_flags` | `host` not negatable → never inherited (switches only carry `FORK_NEGATABLE_FLAGS`) | `host: session_runtime(parent) === 'host'` | low |
| `cli/fork.js:296-306` `plan_fork_history` | native / handoff / none | host: `handoff` → refuse ("host forks keep the same agent; or --no-history"). Handoff needs Docker readers (`handoff.js:134-150`) + container copy mounts (`fork.js:571-572`) | low |
| `cli/fork.js:615` prepare | `copy_volumes` (Docker volume copy, `:353-376`) | skip for host: shared native store | low |
| `cli/start.js:1565` `prepare_host` | ignores `fork_launch.mounts` silently | throw if a host launch gets mounts (guard) | low |
| agent args | Claude `--resume id --fork-session` (`claude.js:234`), Codex `fork id` (`codex.js:153`), OpenCode `--session id --fork` (`opencode.js:210`) | unchanged | — |
| **Claude clone fork cwd** | Docker cwd is always `/workspace` → same project slug | host `--clone` fork runs in a new dir → Claude looks for `<id>.jsonl` under `projects/<new-slug>/` and likely refuses "different directory". Fix: before launch copy `projects/<parent-slug>/<id>.jsonl` (+ `<id>/` subagents) into `<new-slug>/` (slug = cwd, non-alnum → `-`). Share forks (same cwd) unaffected | **med, verify live** |
| Codex/OpenCode clone fork | Codex rollouts global (`CODEX_HOME/sessions`); OpenCode project = git root commit (clone keeps it) | verify; expected no copy | low |

Tests (`tests/fork.test.js`): host parent native fork → `agent_args` from adapter, no `copy_volumes` call, flags carry `host`; cross-runtime refused both ways; host + handoff refused; host + `--no-history` ok; Claude clone-fork slug copy (tmp HOME). Live: share fork + clone fork of a live host Claude session.

## 4. Archive mirror with host roots

`cli/archive.js` = list hiding (`archived_at`), runtime-neutral → **no change**. The mirror is `sessions/transcript_archive.js`.

| Site | Current | Change | Risk |
|---|---|---|---|
| `transcript_archive.js:195` | host → false | host branch: run `MIRROR_SCRIPT` with host python (`-I`, `transcript_access`) directly, no `docker run` | low |
| `MIRROR_SCRIPT :80-104` | (dir, name) pairs, `os.walk` | accept a **file** source (copy one file) so host pairs can be filtered; dirs behave as today | low (Docker path unchanged for dirs) |
| host pairs, filtered by native id + descendants | — | Claude: `projects/*/<id>.jsonl` + `projects/*/<id>/` (subagents). Codex: root rollout `**/rollout-*<id>.jsonl` + descendants = rollouts whose `session_meta.source` names the parent thread, scanned only in date dirs ≥ `started_at`. OpenCode: **skip v1** (one global SQLite; row-level export = later). Never mirror whole `~/.claude`/`~/.codex` (user's non-babysit history; Docker volumes are babysit-only) | med (Codex descendant scan cost) |
| layout | `<root>/volumes/<volume>/` | host: `<root>/host/<babysit_id>/<agent>/…`; `archive_index_entry :164-178` lists those paths | low |
| `cli/monitor.js:438-439` | `if(!host)` archiver | start for host too | low |
| `SECRET_FILE` filter (`archive_remote.js`) | applied in script | unchanged | — |

Tests (`tests/transcript_archive.test.js`): host session → no runner `docker` call, only the session's files + subagent dir copied (tmp `CLAUDE_CONFIG_DIR` with a stranger's jsonl that must not appear), index paths, file-pair support; Docker cases unchanged. `tests/host_monitor.test.js`: archiver started for host.

## 5. `recover init` + boot recovery without Docker

`recover` itself has no `deps` (`registry.js:203`) and P1's host recovery path never calls Docker; a Docker session on a Docker-less box just ends `blocked` via `identity()` throwing. Only `recover init` hard-requires Docker.

| Site | Current | Change | Risk |
|---|---|---|---|
| `recover_init.js:230` | refuses non-default `DOCKER_CONTEXT/HOST` | only when Docker is needed | low |
| `recover_init.js:244-246` | `docker.service` must be loaded | only when needed | low |
| `recover_init.js:204-212,221` | probes `docker --version`, `docker info` | `needs_docker = command_exists('docker') || any expected_open docker record` (reuse `workspace_mounts :154` record scan); host probes when host records exist or Docker absent: `python3` + each host agent bin found on the service PATH (`claude|codex|opencode`) | low |
| `recover_init.js:50-51,58,176` | `Wants/After=docker.service`, `DOCKER_HOST` env | keep (a missing `Wants=` unit is harmless); drop only if you want a clean unit on host-only boxes | low |
| boot semantics (doc, not code) | — | recovered host agents run under the **system** recovery unit's tmux: no `tmux-spawn-*.scope`, no user D-Bus → teardown takes the pgid fallback (`teardown.js`); env = unit env + `~/.babysitrc` + `AUTH_ENVIRONMENT` restore (`recover.js:92`), not the original snapshot (`launch.json` is deleted by the entry). Docker parity; document | med |

Tests (`tests/recover_init.test.js`): no docker on PATH + only host records → no docker probe/LoadState call, python probed; docker present → today's sequence byte-identical. `tests/recovery_lifecycle.test.js`: host recovery with a `docker` seam that throws → still recovers.

## 6. Docker-less preflight (YAML / numbered host resumes, list/watch/open)

Today `runtime_hint` (`deps/check.js:32`) = `--host` typed → host, else Docker preflight for every `deps: true` verb (`registry.js:157-263`, applied `cli/main.js:184-189`). On a Docker-less Linux box this blocks **`babysit list`, `watch`, `open`**, `resume <n>`, `fork <n>`, `--config DIR/` with `host: true`, launcher-free numbered resumes. P1 documented it as P4.

Recommendation (simplest uniform fix): **split the preflight.**
- `cli/main.js:184-189`: runtime-neutral check only (`tmux`, `git`) for all deps verbs; keep the Docker check up front only for Docker-only verbs (`doctor`, `auth`, `update`, `prune`, `freeze`) and when `runtime_hint` says host-typed (early, friendly error stays).
- `cli/start.js` after the host blocker (`:1183-1186`): `check_dependencies({ runtime: mode.host ? 'host' : 'docker', agent })` → covers YAML (`compose.js:72` → start), numbered/ID resumes (stored runtime already resolved at `:1172`), forks, launcher, web launches and recovery relaunches in one place.
- `deps/check.js`: `runtime: 'any'` (tmux+git), agent-aware host checks (§2 row).
- Risk: low–med. Web/recovery paths gain a cheap check they skipped before (a missing python now reads as a clear `blocked`). Don't touch `merge_resume_flags` (P1 amendment).
- Tests: `tests/host_launch.test.js` (`check_dependencies` cases: `any`, host+opencode), new main-level test that `list` passes with `exists('docker') === false`, start-level test that a stored host record resumes with no docker binary and a stored Docker record fails with "Docker not found … or run with --host".

## 7. Launcher Host switch / yaml `host:` / web launch

**P1 already did** (`registry.js:70`): `host` flag, `yaml: host`, `yaml_template: false` (init never writes it), modifier, menu `advanced` "Host (experimental)", `launcher.js:507` fixed on restart, `launcher.js:247` refusal on submit. Advanced toggles are never remembered per workspace (`launcher.js:10-11`). YAML `launch: host: true` works via `--config DIR/` (`compose.js:66-72`) and launcher prefill (`launcher.js:527`); `babysit claude --config f.yaml` ignores `launch:` for every toggle (consistent).

- Plan §10 asked for a persisted switch (`launch: runtime: host`). **Recommend: keep `host:` (not `runtime:`) and keep it advanced/unpersisted while experimental**; promote to a `top` toggle (persisted) when the experimental label drops. Only P4 change: `refuse_host_choice` agent list (§2).
- Web launch (P1: impossible). What it takes:
  - `web_bridge/protocol.js:279` add optional `host`; `:313` boolean check; refuse `host` + `docker`/sandbox/mudbox there.
  - `web_host/dispatcher.js:164` flag list; `web_host/op.js:64-71` `launch_argv` emits `--host`.
  - `web/src/components/organisms/NewThreadSheet.jsx:118,149,231` Host switch, shown only when the bridge publishes `host_capable` (Linux, the agent's host bin found); mutually exclusive with Docker.
  - Already safe: children get their own `systemd-run --user --scope` (`web_host/spawn.js:21`, `service.js:70` KillMode=process) so a dispatcher restart doesn't kill host agents; `start` validates everything (refusals, §6 late preflight).
  - Risk: the dispatcher's service env (PATH, no interactive profile) is the host agent's base env → `claude` in `~/.local/bin` may be missing; account must be a babysit setup-token. Errors surface as the op's failure message.
  - **Recommend: include as an optional last lane (W)**, small (~4 files), after §6; skip if time-boxed. Presets (`config_path`) don't carry `launch:` toggles today → no host via preset (fine).
- Tests: `tests/web_host_dispatcher.test.js` (host flag forwarded, host+docker refused), op `launch_argv` case, protocol validation, web unit for the switch gating.

## 8. Docs

- `README.md:58` flag row (summary from `registry.js:70`; `tests/registry.test.js` enforces sync): "Linux; Claude, Codex, OpenCode".
- `README.md:90-97` host section: agents per mode (OpenCode regular/clone only, native `opencode auth login` required), fork (same agent, same runtime; Claude clone forks copy the transcript), archive (host mirror = session files only; OpenCode not mirrored), boot recovery without Docker (pgid teardown, boot env), Docker-less `list/watch/open/resume`, web Host switch (if W ships), OpenCode server password. Rewrite the "Not yet" line.
- `README.md:129` `babysit mode` row: unchanged.
- `SPECIFICATION.md:145,161` host prompt/mode text: add OpenCode/Codex (P2 may already), fork/archive/recovery behaviour; keep the marker text.
- `cli/registry.js:70` summary + `cli/help_topics.js` (recover init page: Docker optional; fork page: host same-runtime).
- `CHANGELOG.md` + version via `changelog` skill; `.notes/HUMAN.md` close the "Docker-less host machines get no `recover init` unit" item.

---

## Lanes (disjoint files) and order

Order: **P2 → P3 → P4-R → {O, F, A, B, W} in parallel → D → live e2e.**

| Lane | Files | Depends on |
|---|---|---|
| **R** runtime seam | new `runtime/index.js`, `runtime/docker.js`; `runtime/host/{index,layout}.js` (exports, drop `is_host_session`); compare-swaps in `cli/recover.js`, `cli/monitor.js:287`, `control/bridge.js`, `sessions/launch_channel.js`, `sessions/transcript.js:79,156`, `threads/runtime.js`; `start.js:1387` default | P2, P3 merged |
| **O** OpenCode | `modes/host.js`, `cli/launcher.js:30-35`, `runtime/host/{prepare,opencode,env,layout}.js`, `agents/completion_capture.js:359`, `docker/assets/effort/launch.mjs:140`, `agents/opencode.js`, `threads/ingest.js`, `sessions/transcript.js` (CHECK_TRANSCRIPT only), `deps/check.js` (agent-aware bin) | R |
| **F** fork | `cli/fork.js`, `cli/start.js:1565` guard (+ Claude slug copy helper in `runtime/host/` new file `fork.js`) | R; `modes/host.js:43` one-liner rides with O (or F after O) |
| **A** archive | `sessions/transcript_archive.js`, `cli/monitor.js:438-439` | R (`transcript_access`) |
| **B** boot + preflight | `cli/recover_init.js`, `cli/main.js:184-189`, `cli/start.js:1183-1186` hook, `deps/check.js` (`any` runtime) | R; shares `deps/check.js` with O → B owns the `runtime` param, O owns the agent-bin function (disjoint hunks) or merge O first |
| **W** web (optional) | `web_bridge/protocol.js`, `web_bridge/bridge.js` (publish `host_capable`), `web_host/{dispatcher,op}.js`, `web/src/components/organisms/NewThreadSheet.jsx` | B (late preflight) |
| **D** docs | `README.md`, `SPECIFICATION.md`, `cli/registry.js:70`, `cli/help_topics.js`, `CHANGELOG.md` | all |

Overlaps: `start.js` (F `:1565`, B `:1183`, R `:1387`) disjoint hunks; `cli/monitor.js` (R `:287`, A `:439`) disjoint; `deps/check.js` (O/B) see table.

**Exit**: `bun test` green with Docker-path tests unmodified; live on Linux: OpenCode host launch/resume/recover, Claude + Codex host share/clone forks, archive contains only the session's files, `recover init` on a box with Docker uninstalled (or `PATH` without docker) + reboot, `babysit list` without Docker.

## Open questions (recommended answers)

1. Extraction depth? → **Seam only for identity/stop/transcript_access + compare cleanup**; leave start/monitor/recover control flow. Moving the Docker prepare lane buys nothing and breaks "Docker suite unchanged".
2. OpenCode plugin loading: `file://` entries in `OPENCODE_CONFIG_CONTENT.plugin` vs a session `OPENCODE_CONFIG_DIR`? → **inline config** (never shadows the user's `OPENCODE_CONFIG_DIR`); spike on the host OpenCode version first ("V2 requires a dir" note: write each plugin into `run/<id>/opencode/plugins/` regardless).
3. OpenCode archive on host? → **skip v1**, document; row-level SQLite export later if asked.
4. Host cross-agent fork (handoff)? → **refuse v1** ("same agent or --no-history"); plan says native only.
5. Claude host clone fork: copy the transcript into the new slug, or refuse clone forks? → **copy** `<id>.jsonl` + `<id>/` (small, Claude forks to a new id anyway); verify on 2.1.33x first.
6. Persisted launcher Host switch? → **no while experimental** (keep advanced, `host:` yaml key).
7. Web launch in P4? → **yes as optional lane W**, behind `host_capable`; drop if the release is time-boxed.
8. Preflight: lazy in `start` vs record lookup in `runtime_hint`? → **lazy in start** (one place covers YAML, numbers, forks, web, recovery); main keeps tmux/git.
9. Boot-recovered host sessions lose the original env snapshot (deleted `launch.json`). Keep a non-secret snapshot for recovery? → **no**, Docker parity (unit env + rc + `AUTH_ENVIRONMENT`); document.
10. Codex descendant mirroring cost? → bound the scan to date dirs ≥ `started_at`; fall back to root rollout only if it's slow (measure on the host store).
