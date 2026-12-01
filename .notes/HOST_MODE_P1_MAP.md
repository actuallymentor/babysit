# Host mode P1: implementation map (Linux, Claude, regular + clone, experimental `--host`)

I checked every line number below against `feat/host-mode` at `430c9be`. I edited nothing. "Inert" means the change only fires for records with `runtime: 'host'`, so it can merge before the flag exists.

## Shared contracts (decide before the lanes split)

**Record (host).**
- `runtime: 'host'` is the source of truth. `modifiers` also gets `host`, which drives the list/status/web badge and flag rebuilds through `flags_from_modifiers`.
- `container_id: null`, `container_name: null`, `image_id: null`, `docker_id: null`, `host: hostname()`.
- No `claude_hot_swap`.
- `host_launch: { version: 1, python, agent_bin }` holds non-secret data only.
- Add `session_runtime(s) => s?.runtime === 'host' ? 'host' : 'docker'` to `src/sessions/store.js`.
- `container_name` must be null for host records. `recover.js:169,193,337`, `start.js:298` and `monitor.js:446` fall back to `container_id || container_name`.

**Layout.** `~/.babysit/sessions/<id>.json` is already the registry. `inspect_stored_sessions` filters on `.json`, so a `<id>/` directory next to it is safe.
- `sessions/<id>/` (0700): `launch.json` (0600 snapshot plus token; the entry deletes it after reading), `account.env` (0600), `owned.json`, `receipts/`, `initial_prompt.txt`.
- `run/<id>/` holds non-secret files: `bin/claude` (shim), `bin/babysit` (the launcher's own binary), `capture.py`, `claude-settings.json`, `shell/{bash_env,zdotdir/}`.

**New module `src/runtime/host/` (Lane B). Its API:**
- `prepare_host_launch()` returns a `prepared_launch` with `command`, `container_id: null`, `deferred: false`, `await_started`, `handoff`, `abort`.
- `host_entry(dir)`
- `build_host_env()`
- `host_identity()`
- `stop_host_session(session, { grace_ms })`
- `remove_host_secrets(id)`
- `host_state_roots(agent, env)`
- `host_session_dir(id)`, `host_run_dir(id)`

---

## 1. Runtime selection, inheritance, preflight, non-Linux

**`src/cli/registry.js:67` (next to `ignore-host-agents-md`)**
- Add `{ name: 'host', type: 'boolean', scope: 'launch', yaml: 'host', modifier: 'host', menu: { group: 'advanced', label: 'Host (experimental)' } }` plus a summary.
- The menu entry is required:
  - `launch_from_menu` (`launcher.js:538`) rebuilds the launch from menu toggles only, so a bare `babysit --host` loses the flag without it.
  - `restart_from_menu` (`launcher.js:462,494`) copies `RESTART_KEYS`, which include every modifier, from the menu choice.
- Add `host` to `fixed:` at `launcher.js:490`, because a restart can't change runtime.
- In the launcher `validate`, refuse host combined with docker, devices, ports, sandbox or mudbox.
- Advanced toggles never persist per workspace, which suits an experimental flag.
- Add a `yaml_template: false` attribute and skip it in `build_launch_yaml`, so `babysit init` doesn't write `host:` into every new yaml. `validate_launch` still accepts it, so `--config DIR/` and launcher prefill work.
- Update the `mode` usage text at registry `:234`.
- README flag-table row (enforced by `tests/registry.test.js:38`).

**`src/cli/start.js:1057-1065` (mode).**
- `host = flags.host || session_runtime(stored_resume_session) === 'host'`.
- Refuse `flags.host` on a stored Docker session ("runtime is fixed per conversation").
- `cmd.fork` with host is refused (see item 11).
- Refusals, all before the record is saved:
  - `process.platform !== 'linux'`
  - `agent.name !== 'claude'`
  - `mode.sandbox || mode.mudbox` ("P3")
  - `mode.docker`, any `pick_devices`, `flags.ports?.length`
  - `ignore_host_agents_md` (the v2 plan lists it, because overlays can't hide native host files)

**`src/cli/resume.js:172-199`.** `merge_resume_flags` drops explicit `false`, and the `host` modifier already rides along. Because runtime is fixed, this only matters for future negatable flags. Fix it anyway: keep `false` for keys present in `flags`, and drop only `undefined`. Existing callers `recover.js:204` and `fork.js:107` pass `{}`, so they don't change.

**`src/index.js:186-191` (dependency preflight).**
- Call `check_dependencies({ runtime })`, with `runtime = runtime_hint(cmd)`:
  - `cmd.flags.host` gives host.
  - `resume`/`restart` with an id: load the record and use `session_runtime`.
  - Otherwise docker.
- Host checks:
  - `tmux`, `git`, `python3` at 3.9 or newer (Claude path only, after the lazy tomllib change).
  - A real `claude` on PATH that is not a shim.
  - A soft warning below the spike-tested Claude version 2.1.330.
- Docker missing and not host: print "Docker not found: install it, or run with --host".
- Refuse `--host` when not on Linux here too, so the error comes early. `resolve_launch` stays the authority, because recovery and web paths skip the preflight.

**`src/deps/check.js:1-31`.** Turn the dependency list into a small table `{ cmd, name, hint, runtimes }` plus a `python3` version probe. This is not the full P4 installer.
- Risk: medium. `list`, `watch` and `open` currently require Docker (`deps: true`).
- P1 minimum: Docker is required only for launch verbs that resolve to docker, and for docker-only verbs (`prune`, `freeze`, `update`).

**Tests**
- `tests/registry.test.js`: README row.
- `tests/parse.test.js`, `parse_golden`: `--host` is consumed and never reaches the agent.
- `tests/launcher.test.js`: the menu keeps host; restart keeps host fixed; host plus docker is refused.
- `tests/resume.test.js`: `merge_resume_flags` keeps explicit false; the host modifier is inherited.
- New `tests/runtime.test.js`:
  - `runtime_hint` cases (flag, stored host, stored docker plus `--host` refused).
  - Non-Linux refusal (stub `platform`).
  - Refusal matrix: codex, sandbox, mudbox, docker, adb, port.
- `tests/launch_config.test.js`: `launch: host: true` gives `--host`, and the init template has no `host:` line.
- Dependency check tests with a host context (no docker needed).

## 2. Docker calls on the host path

| Site | Change |
|---|---|
| `start.js:1083-1096` docker socket and `docker_daemon_status` | Skip for host. Use `{ available: true, id: null }`. |
| `start.js:1102` watchtower, `:1577` await | `null` for host. Awaiting `null` is a no-op. |
| `start.js:1105` `image_facts()` | Skip. |
| `start.js:1108` restricted confirm | Already unreachable, because docker is refused. |
| `start.js:1138` `claude_hot_swap` | `&& !mode.host`. |
| `start.js:1273` `docker_identity()` | `mode.host ? host_identity() : docker_identity(...)`. `host_identity()` returns `{ host: hostname(), docker_id: null }`. `recovery_blocker:66` keeps working. |
| `start.js:1284` `container_name` | `null` for host. |
| `start.js:1748-1751` `recover_clone_container` on every resume | Return false for host, at the top of `start.js:288`. |
| `start.js:1755` `acquire_credentials` (lease, `setup_credentials`, auth gate `:1413`, cache contexts) | Host: set `launch.credentials = { mounts: [], sync: null, states: {}, tmpfiles: {} }` and `auth_cache_contexts = {}`. The real gate is already `start.js:1131` (no account and no route means refuse), which enforces babysit-credentials-only. |
| `start.js:1517-1562` gh/rc/remote mounts, `prepare_docker_launch`, `sync.connect`, `container_image` | Host branch: `prepare_host_launch(...)`, then record `completion_capture`, `control_id`, `agent_exit_sentinel`, `container_id: null`. |
| `start.js:1591-1604` `await_started`, deferred upload, release | `await_started` waits up to about 10 s for `owned.json`, so a missing python or claude fails early. `deferred: false`. |
| Post-detach and watch hints: `disk_health.js:56-95` `refresh_disk_health` → `measure_build_cache` and `docker_root_dir` (`docker/disk_usage.js:89,104`) | Measure Docker only when `command_exists('docker')` and at least one stored session has runtime docker. The cached `docker_root_dir` in `disk_warnings` stays harmless. |
| Transcript archive: `cli/monitor.js:398` `start_transcript_archiver`, `transcript_archive.js:187-249` `docker run … image` | Don't start the archiver for host, and return false early in `archive_session_transcripts`. A host mirror is P4. |
| Forced close: `cli/monitor.js:442-450` | Host: `stop_host_session(session)` (item 3), then `kill_session`. Skip unpause and `stop_docker_container`. |
| `close_session` `recover.js:326-338` | Host: skip `identity()` and the docker_id check (`:326-327`) and unpause (`:334`). Replace `stop(...)` (`:337`) with `stop_host_session`. Skip `reconcile` (`:339`), or make it a host no-op. |
| Monitor credentials: `cli/monitor.js:389-394` `setup_credentials` | Skip for host. Set `credential_setup_complete = true` and `creds_sync = null`. |
| Freeze and stats: `freeze.js:225` already refuses containerless sessions; `cli/monitor.js:396` sampler is gated on `container_id`; `list.js:719` prints `-` | No change. Add tests. `reconcile_frozen` (`monitor.js:558`) can't trigger, because `frozen_at` is never set for host. |
| `restart.js:126,134` `local_image_id` (`docker image inspect`) | Skip for host and say "host runtime" in the note. |

- Risk: low per site. All of it is inert until host records exist.
- Tests:
  - `tests/launch_phases.test.js`: host launch with stubbed seams; assert zero Docker runner calls through credentials, prepare and handoff.
  - `tests/start_docker.test.js`: Docker path unchanged.
  - `tests/disk_health.test.js`: no docker binary or no docker sessions means no measurement.
  - `tests/transcript_archive.test.js`: host returns false with no runner call.
  - `tests/monitor.test.js`: host `force_close` calls `stop_host_session`, never docker.
  - `tests/freeze.test.js`: host refused.
  - `tests/restart.test.js`: no image inspect for host.

## 3. `__host-entry`, snapshot, shim, receipts, ownership, teardown

**Dispatch before `boot_babysitrc`.** Static imports are hoisted: `index.js:4` sources the rc, and `paths.js:24` computes `BABYSIT_DIR` from the tmux server's environment.
- Recommended: move `index.js` to `src/cli/main.js` with `git mv`. The new `index.js` becomes `if (argv[2] === '__host-entry') await import('./runtime/host/entry.js').then(m => m.host_entry(argv[3])); else await import('./cli/main.js')`.
- Fallback: guard `boot_babysitrc.js:5` with `if (process.argv[2] !== '__host-entry')`, and dispatch first in `main()`.
- Either way the entry module imports only `fs`, `child_process`, `path` and `lock.js`.

**Pane command.**
- `cd '<ws>' && exec '<execPath>' ['<script>'] __host-entry '<abs sessions/<id>>'`.
- Detect compiled versus script the same way as `start.js:1804-1810` (`/$bunfs` check). The spike's `.endsWith('.js')` check is weaker. Extract a shared `self_command()` from `start.js:1796` and `utils/run_babysit.js`.
- `create_session` (`tmux/session.js:130-137`) runs `sh -c`. Its `exec` keeps the pane pid, so the entry is the pane's process group leader.

**Snapshot: `build_host_env({ launch_env, claude_login, mode, agent, ids, paths })`.** This is a pure function, and the judge reuses it.
- Base: `launch_env` (`start.js:1070`), i.e. `process.env` after the rc, minus `env_exclude`.
- Drop:
  - `TMUX` and `TMUX_PANE`. Otherwise agent tools would drive babysit's tmux server.
  - `BABYSIT_*` except `BABYSIT_HOME` and `BABYSIT_TMUX_SOCKET`.
  - `BABYSIT_MODIFIERS`, so `babysit mode` prints `host`.
  - `BABYSIT_DOCKER`, `BABYSIT_HOST_WORKSPACE`.
  - Parent-Claude leftovers: `CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_CODE_SSE_PORT`.
- Don't blanket-drop `CLAUDE_CODE_*` (the spike did). It deletes legitimate user settings.
- Keep `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `OPENCODE_CONFIG_DIR`.
- Auth, using `OUTRANKING_ENV` from `claude_token.js:60` (export it):
  - Account: set `CLAUDE_CODE_OAUTH_TOKEN`, and delete `OUTRANKING_ENV` minus `CLAUDE_CONFIG_DIR`.
  - Route: leave the route variables as they are (Docker parity).
  - Warn when `--account` is used and settings.json carries `apiKeyHelper` or `awsAuth*`, which babysit can't scrub.
- Add:
  - `PATH = run/<id>/bin:` plus the snapshot PATH.
  - `BABYSIT_RC_LOADED=1`, `BABYSIT_RC_EXCLUDE`, `BABYSIT_CLAUDE_ACCOUNT_ENV`, `BABYSIT_CLAUDE_RC=~/.babysitrc`.
  - `BABYSIT_SUPERVISED_SESSION=1`, `BABYSIT_EXIT_SENTINEL`, `BABYSIT_COMPLETION_LAUNCH_ID/FILE`, `BABYSIT_CONTROL_ID/AGENT`.
  - `BABYSIT_RECOVERY_IDENTITY=1`, `BABYSIT_RECEIPT_DIR`.
  - `AGENT_AUTONOMY_MODE` (yolo), `agent.extra_env()` (`DISABLE_AUTOUPDATER=1`), `BABYSIT_HOST_SESSION=<id>`.
  - `BASH_ENV` and `ZDOTDIR` (nested fix below).
- Agent binary: walk PATH and skip any file whose second line is `# Installed ahead of the real claude on PATH.` and any `run/*/bin`. Store the absolute path. Resolve `python3` to an absolute path too.

**Shim and wrapper.**
- `claude-shim.sh` can't be read from a compiled binary.
- Add `src/docker/assets/claude_shim.js` exporting the source as a string. A test asserts it is byte-identical to the `.sh` file, which the Dockerfile still copies.
- Write `account.env` without `BABYSIT_CLAUDE_HOT_SWAP`; otherwise the shim's line 29 unsets the token.
- `bin/babysit` is `#!/bin/sh\nexec '<execPath>' ['<script>'] "$@"`. It fixes in-session version skew, and in-session verbs reach `control_store` in-process (`index.js:133`).

**Nested-claude wrong account: fix.**
- Cause: Claude strips `CLAUDE_CODE_OAUTH_TOKEN` from tool environments. Stock Ubuntu `~/.profile` (and zsh rc files) prepend `~/.local/bin`, so `bash -lc` and `zsh -ic` reach the real binary and silently use the user's own `/login`.
- `run/<id>/shell/bash_env`:
  1. Source the user's original `BASH_ENV` if set.
  2. Remove every occurrence of `<bin>` from PATH.
  3. Prepend `<bin>`.
- Non-interactive bash reads `BASH_ENV` after the profile files for `--login -c`. Verify that on 24.04 and 26.04.
- `run/<id>/shell/zdotdir/{.zshenv,.zprofile,.zshrc,.zlogin}`: each sets `ZDOTDIR=$BABYSIT_USER_ZDOTDIR` (or `$HOME`), sources the user's file of the same name, sets `ZDOTDIR` back to the wrapper (except in the last file read), and re-prepends `<bin>`.
- Residual gaps, documented: `bash -ic` with a `~/.bashrc` that prepends, a user `.zshenv` that sets `ZDOTDIR` itself, and fish.
- Risk: medium. `ZDOTDIR` handling touches the user's zsh startup inside the agent.
- Live matrix (e2e): `bash -lc`, `bash -ic`, `zsh -lc`, `zsh -ic`, `sh -c`, each running `claude auth status`, must report `authMethod: oauth_token`.

**Entry behaviour (`host_entry(dir)`).**
- Validate the directory before reading: `lstat` shows uid equals the current user, mode `0o077` bits clear, not a symlink. Open `launch.json` with `O_NOFOLLOW`, require `nlink 1`, then delete it.
- Environment = snapshot plus `TERM` and `COLORTERM` from `process.env`. Ignore the tmux server's environment.
- `spawn(python, [capture.py, 'launch', 'claude', agent_bin, ...args, '--settings', settings], { stdio: 'inherit', env, cwd })`. Not detached: the agent must share the pane's foreground process group, or it stops on `SIGTTIN`.
- Write `owned.json` with:
  - `entry_pid`
  - `pgid` (from `/proc/self/stat` field 5; only group-kill if it equals the pid)
  - `start_time` (`get_process_identity`, `lock.js:19`)
  - `boot_id` (`lock.js:8`)
  - `agent_pid`
  - `scope`: from `/proc/self/cgroup`, kept only if it matches `/user@<uid>\.service\/.*\/(tmux-spawn-[0-9a-f-]+\.scope)$/`
- Forward `HUP` and `TERM` (setting interrupted to 1). Ignore `INT`: the TUI's raw-mode tty never generates it.
- On exit, run `python capture.py exit claude <status> <interrupted>` (writes the receipt and the exit event).
- Print `\r\n__BABYSIT_AGENT_EXIT__:<sentinel>:<interrupted && 0 ? 143 : status>\r\n`, matching `entrypoint.sh:331-332`.

**Teardown: `stop_host_session(session)`.**
1. Read `owned.json`. Verify `boot_id` and `get_process_identity(pid) === start_time`.
2. Send `TERM` to `-pgid` (or the pid alone). Wait up to the grace period.
3. If a scope was recorded and is still active, run `systemctl --user stop <scope>` with a 10 s timeout. That kills setsid'd and `detached` escapees.
4. Fallback: `KILL` to `-pgid`.
5. `kill_session`.

- Also call it at normal session end, from the `on_exit` and `finally` blocks at `cli/monitor.js:567-609`, to sweep leftovers the way a stopped container does.
- Note for users: a babysit session nested inside the agent loses its monitor when the scope stops, and boot recovery without a user D-Bus falls back to the pgid path.
- Risk: medium. Unit-test with fakes; prove on real hardware (tmux 3.4 is unverified).

**Abort (the spike's `abort()` bug).** Kill the tmux session if it exists, run `stop_host_session` if `owned.json` exists, then `rm -rf` both `sessions/<id>/` and `run/<id>/` and the `/tmp` capture and control dirs. `cleanup_failed_launch_credentials` (`start.js:511`) calls it, and `mark_failed` then clears the stale `preparing` state.

**Tests**
- New `tests/host_env.test.js`:
  - Account route: token set, API, Bedrock and Vertex scrubbed.
  - API route: the route variable is kept.
  - Config dirs kept.
  - No `TMUX*`, `BABYSIT_MODIFIERS` or `CLAUDECODE`.
  - `BABYSIT_HOME` kept.
  - `detect_mode({ env }) === 'host'`.
  - `env_exclude` keys absent.
  - No hot-swap flag in `account.env`.
- Agent-bin resolution skips shims.
- New `tests/host_entry.test.js`: fake agent script. Checks the sentinel format, the receipt call, `owned.json` fields, HUP forwarding with `interrupted=1` and marker 143, rejection of a directory with mode 0755 or a symlink, and `launch.json` deleted.
- New `tests/host_teardown.test.js`:
  - An identity mismatch sends no signal.
  - Scope path versus pgid fallback (stub `systemctl`).
  - Cgroup regex.
- `tests/claude_shim.test.js`: JS string equals the `.sh` file; nested exec with an `account.env` that has no hot swap.
- Shell-shim test: bash with `BASH_ENV` and a `--login` profile that prepends; zsh when available.
- Pane command quoting with a space or quote in the path.

## 4. Capture and control gates

- **`launch_channel.js:46-90,97-105,251-276`**
  - Extract the reader into `read_capture_snapshot(fs, argv)`. `READ_LAUNCH_CHANNEL` becomes `(${read_capture_snapshot})(require('fs'), process.argv.slice(1))`.
  - Host `poll` calls it in-process; no external `node`.
  - `launch_channel_directory` accepts `runtime === 'host'` in place of the `container_id` check at `:103`.
  - Before reading, the host path checks with `lstat` that the directory is owned by the user, mode 0700, not a symlink.
- **Pre-create (start.js host branch, before tmux).** `mkdirSync('/tmp/.babysit-completion-<id>', 0o700)` and `/tmp/.babysit-control-<id>`, non-recursive, so an existing directory throws. Then `chmod` and an `lstat` owner check. `abort` removes both.
- **`control/bridge.js:27,35-42`**
  - Gate: `session.runtime === 'host' || container regex`.
  - Host `store`: `control_store({ ...input, launch_id }, { BABYSIT_CONTROL_ID: launch_id })`, imported from `control-store.mjs`. It is already exported; the `-bin.mjs` wrapper stays for Docker.
- **`control-store.mjs`**: after `mkdirSync` (`:45`), verify `lstat` ownership, no symlink, mode `& 0o077 === 0`. This is safe in the container too (same uid).
- **`completion_capture.js` (Docker-safe, can ship first)**
  - `:14-15`: drop the top-level `tomllib` import. Import it inside `codex_notify` (`:268`). At `:320` catch `(OSError, UnicodeError, ValueError)`; `TOMLDecodeError` subclasses `ValueError`.
  - `:76-86` `persist_receipt`: if `BABYSIT_RECEIPT_DIR` is set, write `<dir>/<launch_id><name>.json` (mkdir 0700, fsync the parent). Otherwise keep the container roots.
  - `:38` hook-runner allowlist: add `zsh`.
  - `:100-104` `lock_capture`: keep `exist_ok`, but abort if `lstat` shows a symlink, a foreign uid, or a mode looser than 0700.
  - Don't swallow silently: the outer `except` at `:398` appends a one-line error to `<capture dir>/hook-errors.log`.
  - `:418-438` `add_completion_hooks(settings, agent, { python, helper })`: shell-quote both paths (host passes absolute ones).
- **Host overlay** `run/<id>/claude-settings.json`: completion hooks, plus `skipDangerousModePermissionPrompt` only when `--yolo`.
- Risk: low to medium. `persist_receipt` is the spike's P1 blocker.
- Tests:
  - `tests/completion_capture.test.js`: `BABYSIT_RECEIPT_DIR` receives receipts off `/home/node`; identity is still written; module import without tomllib (python 3.10 shim); zsh hook runner accepted; a symlinked capture dir is refused.
  - `tests/launch_channel.test.js`: in-process versus script parity on the same fixtures; host gate; foreign-owner dir rejected.
  - `tests/control_bridge.test.js`: host store in-process, no runner call.
  - `tests/control_store.test.js`: owner and mode check.

## 5. System prompt fragments and every builder caller

- **`system_prompt/index.js`**
  - Add `base_host(workspace)`: no container, the user's real machine, real workspace path, read `~/.agents/AGENTS.md` first, no Co-Authored-By. Drop the sudo, Puppeteer/xvfb and `host.docker.internal` lines.
  - Add `clone_host(workspace, original)`: real paths, with "modify the original only when instructed".
  - Start `base_host` with a fixed marker, e.g. `Running under Babysit on this host.`
- **`modes/prompt.js:9-22`**: `build_system_prompt(mode, { workspace, original } = {})`. `mode.host` selects the host fragments.
- **Move `ensure_clone_safety_prompt` (`start.js:365-368`) into `modes/prompt.js`** with the signature `(prompt, mode, paths)`, and re-export it from `start.js`. It currently matches the Docker `clone` text only.
- **Callers**
  - `start.js:1446`: pass `{ workspace, original: launch.original_workspace }`.
  - `start.js:1471`: pass `(…, mode, paths)`.
  - `cli/monitor.js:128`: `load_monitor_config` passes `session_workspace(s)` and `session_original_workspace(s)`. `mode_from_modifiers` already yields `host`.
  - `cli/monitor.js:470`: reset prompt passes paths.
  - `babysit/yaml.js:34,205,222,274` (`init` and default): no change, Docker text.
- **Markers**
  - `threads/ingest.js:39,66` and `sessions/handoff.js:19,43`: accept both markers, exported from `system_prompt/index.js`.
  - Without this, a host launch prompt shows up as the person's first message in the web journal and in fork handoffs.
- **Custom `initial_prompt`**: a yaml containing the Docker marker gets a warning on host launches.
- Mirror in `SPECIFICATION.md`.
- Tests:
  - `tests/prompt.test.js`: host base has no `/workspace`, sudo or xvfb text and has the real path; host clone; Docker output byte-identical.
  - `ensure_clone_safety_prompt` host variant, idempotent.
  - `tests/web_threads_ingest.test.js` and `tests/handoff.test.js`: both markers skipped.

## 6. Readiness, dialogs, queueing the initial prompt

- **`agents/claude.js:24-31`** (ship on its own; Docker benefits too): add `/Quick safety check/i`, `/Yes, I trust this folder/i`, `/Detected a custom API key/i` and `/Do you want to use this API key/i`. Keep the stale `/Do you trust the files in this folder/i`.
- **Add `startup_dialog(screen)` to the adapter.** It returns `'trust' | 'api_key' | 'onboarding' | null`, anchored at the bottom of the pane.
- **`start.js:625-672` `wait_for_initial_prompt_ready`.** Return early with `{ ready: false, blocked }` when `startup_dialog` fires. The user can't answer the dialog yet: attach only happens after handoff (`start.js:1717`).
- **`start.js:1611-1623`: never drop the prompt.**
  - On a blocker or timeout, write `sessions/<id>/initial_prompt.txt` (0600) and set `initial_prompt_state: 'pending'`.
  - Print "Claude is asking to trust <ws>; answer in the session. Babysit sends the task once Claude is ready."
  - Never send a bare Enter.
- **`sessions/continuation.js:23-62`**: generalize to `deliver_pending_prompt(session, { kind: 'initial' | 'recovery' })`. The `initial` kind skips the identity check at `:37`. It reuses the claim, sending and sent states.
- **`cli/monitor.js:418-427`**: deliver right after the continuation, with a long readiness wait (30 min) and polling.
- **Input safety, critical.** On the trust dialog the default is "No, exit", so any Enter kills Claude.
  - `cli/monitor.js:89` `input_allowed` also returns false while `initial_prompt_state` is pending or sending.
  - `babysit/monitor.js:504-557` treats `agent.startup_dialog(clean_output)` as `!input_allowed()`. That blocks rules, the idle loop, the watchdog and the control bridge.
  - `find_yolo_dialog` already refuses the trust dialog, because its default isn't an approving answer. Pin that with a fixture.
- **Scope note.** The deferral path is shared with Docker. It only changes "skipped" into "sent later", and the same readiness check gates it.
- Risk: medium. Wording drifts with Claude versions.
- Tests:
  - `tests/agent_screens.test.js` or `agents.test.js`: fixtures with the spike's verbatim trust and API-key text are not ready and `startup_dialog` names them; both numbered and unnumbered variants.
  - `tests/claude_dangerous_dialog.test.js`: the trust dialog returns null.
  - `tests/launch_phases.test.js`: a blocker defers and writes the prompt file.
  - `tests/monitor.test.js`: a pending initial prompt is sent once ready; no rule fires while the dialog is visible.
  - Continuation tests: the initial kind skips the identity check.

## 7. Recovery and resume fail-closed

- **`recover.js:59-77` `recovery_blocker`**
  - Host: replace the image check at `:71` with:
    - "Host recovery is Linux-only" (non-Linux)
    - "Host session files are missing" (`!existsSync(host_session_dir(id))`)
  - The `:72` structured native id requirement stays.
- **`recover.js:105-222` `recover_session`** (host branches):
  - `:137-138` skip the docker identity check.
  - `:145` replace `inspect` with `host_entry_alive(owned)` (pid plus start_time plus boot_id).
  - `:168-169` and `:191-195` skip reconcile and container inspect.
  - `:197` skip `BABYSIT_DOCKER_IMAGE`.
  - `use_launch_environment` (`:89`) already restores `CLAUDE_CONFIG_DIR`, which is right for host.
- **`sessions/transcript.js`**: dispatch inside the three exports so `recover.js` seams and `was_clean_native_exit` (`monitor.js:96`) stay unchanged.
  - `verify_session_transcript:53-75`: host runs `CHECK_TRANSCRIPT` through `host_python()` (`ingest.js:256`) against `host_state_roots` (`<CLAUDE_CONFIG_DIR or ~/.claude>/projects`).
  - `read_durable_receipt:101-127`: host reads `sessions/<id>/receipts/<launch><suffix>.json` in-process (O_NOFOLLOW, regular file, nlink 1, at most 4096 bytes, same validation).
- **Resume fail-closed**
  - `resolve_launch`, after the mode is built: if host and `resolve_agent_resume_target(cmd, agent).resume_latest` (`start.js:527-578`; `resume.js:210-227` feeds it), refuse ("no native id; resuming latest on a shared ~/.claude could open someone else's conversation").
  - A raw native UUID typed by the user is still allowed.
  - Also refuse a host passthrough that has `--continue` or `-c`, or `--resume` with no value.
  - `restart.js:40-46` `restart_blocker`: host without a native id is a hard block, even with `--force`.
  - `account_switch.js:274` already skips.
- Risk: medium.
- Tests:
  - `tests/recover.test.js` and `recovery_lifecycle.test.js`: a host record isn't blocked on the image; missing files block; dry-run reaches `recoverable` with stubbed host readers; no docker seam is called.
  - `tests/transcript.test.js`: host receipt reader (valid, oversized, symlink, wrong launch_id); host verify through a stubbed `run_python`.
  - `tests/resume.test.js` and `restart.test.js`: host without an id is refused, including `--force`.

## 8. Session-end cleanup of secrets

- Monitor `finally` (`cli/monitor.js:584-609`) and `on_exit` (`:567-581`): for host, call `remove_host_secrets(id)` (`account.env`, `launch.json` if still there, `initial_prompt.txt`) and `rm -rf run/<id>/`. Keep `owned.json` and `receipts/`; recovery and the clean-exit check need them.
- `close_session` (`recover.js:300-345`) removes the whole `sessions/<id>/` on a user close (not on shutdown).
- `recover_session`, after a successful relaunch: remove the superseded launch's directories.
- Launch-time sweep next to `cleanup_stale_ephemeral_credential_mounts` (`start.js:1049`): delete `sessions/*/account.env` and `run/*` for records that are `exited`, `failed` or superseded and have no live monitor. `cli/prune.js` removes the directories of pruned records.
- Risk: low.
- Tests: new `tests/host_cleanup.test.js` (the monitor teardown removes secrets and keeps receipts; close removes all; the sweep skips live sessions); `tests/prune.test.js`.

## 9. `--env-exclude`: warn, don't merge

- `start.js:421-431` stays as it is: the launcher sends the complete list, and tests rely on empty meaning "pass everything".
- In `resolve_launch` after `:1068`: if `flags.env_exclude && !cmd.env_picks` and `default_env_exclude(rc_groups)` has keys missing from the list, warn: "--env-exclude replaces the default exclusions; X, Y will reach the agent. List them to keep them out." Make it louder when host.
- `cmd.env_picks` is only set by `launch_from_menu` (`launcher.js:556`).
- Tests (`tests/babysitrc.test.js` or `launch_phases`): a CLI list that drops a `default: false` group warns; launcher picks don't; empty list warns, listing all defaults.

## 10. `host` badge in list and web; `babysit mode`

- `list.js:253` `format_session_flags` and the tmux status label (`list.js:289`) pick up the modifier automatically; the spike confirmed it.
- `web/src/components/molecules/ThreadRow.jsx:111`: add `host` to `MODE_BADGES`. The bridge already forwards modifiers (`web_bridge/bridge.js:472`).
- Web launch protocol (`protocol.js:279`): unchanged, so the web can't launch host sessions in P1.
- `babysit mode`: `index.js:109` (`detect_mode`) prints `host` as long as the snapshot has no `BABYSIT_MODIFIERS`, which item 3's tests cover. `bin.mjs:19` (container helper) is unchanged.
- Tests: `tests/list.test.js` (host modifier rendered); `tests/platform.test.js` (snapshot environment gives `host`); a web unit test if `ThreadRow` has one.

## 11. Other things on the path that would break a host session

- **Thread runtime.** `threads/runtime.js:117-118` sets `run_python = null` when there's no `container_id`, so the journal, TL;DRs and live ingest are dead for host. Fix: host uses `host_python()` and `host_state_roots`. `recover.js:33-56` `final_transcript_read` uses the same host path. Medium; the web depends on it.
- **Web attachments.** `web_bridge/bridge.js:353` gives `stage_fn = null`, so attachments are off for host. Accept for P1 and document.
- **Judge.** `cli/monitor.js:482` (watchdog only when `container_id`) and `babysit/judge.js:103-131`.
  - Host judge: `run(claude, args, { env: build_host_env(...), cwd: os.tmpdir() })`, where `build_host_env` gets the account token from `list_claude_accounts` and `session.claude_account`.
  - Claude only; skip codex, which starts a daemon (P2).
  - No `--user node`, GNU `timeout` or `/proc`; use the run timeout.
  - Optional within P1: disabled stays a non-regression.
- **Fork.** `fork.js:107` inherits host through `merge_resume_flags`, then makes Docker copies (`:361-408`). Refuse forking a host parent and `fork --host` (P4).
- **Codex/OpenCode `--host`**: refused (item 1). Their capture and supervisor paths are still container-only.
- **tmux socket.** Keep `-L babysit` for P1. `-S ~/.babysit/tmux/host.sock` only matters for sandboxed modes (P3).
- **Monitor logout handler** (`monitor.js:532`): `restage` is `creds_sync?.flush`, which is null for host. That's fine; the host auth probe still alerts.
- **`recover init`** (`recover_init.js:208-244`) hard-requires Docker. Host-only machines get no boot-recovery unit in P1. Document; P4 makes it conditional.
- **GitHub CLI.** Excluding `GH_TOKEN` on host falls back to the host gh login, unlike Docker. Document, or point `GH_CONFIG_DIR` at an empty directory when it's excluded.
- **`spawn_monitor_daemon` environment** (`start.js:1817`) is the full launcher environment, without `env_exclude`. Harmless (the monitor never runs agent code), but the judge must use `build_host_env`, not `process.env`.
- **`watch(SESSIONS_DIR)`** (`watch.js:298`) fires on writes inside `sessions/<id>/`. That only causes harmless refreshes, but debounce or ignore non-`.json` names.

---

## Lanes (minimal file overlap) and merge order

- **Lane A: selection and launch wiring.**
  - Files: `cli/registry.js`, `cli/launcher.js`, `babysit/launch_config.js`, `cli/resume.js`, `index.js` (preflight only), `deps/check.js`, `cli/start.js` (all hunks), `cli/restart.js`, `cli/fork.js`, README.
  - Items: 1, 2 (start/restart rows), 7b, 9, the fork part of 11.
- **Lane B: host runtime package.**
  - Files: new `src/runtime/host/{layout,env,entry,shim,teardown,identity,prepare}.js`, `docker/assets/claude_shim.js`, the `index.js` split into `cli/main.js` (entry dispatch), `sessions/recovery.js` (`host_identity` export), `cli/prune.js` (sweep).
  - Items: 3, 8 (helpers), nested-claude fix.
- **Lane C: gates, readers, recovery, monitor teardown.**
  - Files: `agents/completion_capture.js`, `sessions/launch_channel.js`, `control/bridge.js`, `effort/control-store.mjs`, `sessions/transcript.js`, `cli/recover.js`, `threads/{runtime,ingest}.js`, `sessions/transcript_archive.js`, `disk_health.js`, `babysit/judge.js`.
  - `cli/monitor.js` hunks: `:389-398`, `:442-450`, `:482-496`, `:567-609`.
  - Items: 2 (non-start rows), 4, 7a, 8 (call sites), 11.
- **Lane D: prompt, readiness, UI.**
  - Files: `system_prompt/index.js`, `modes/prompt.js`, `sessions/handoff.js`, the `threads/ingest.js` marker line only, `agents/claude.js`, `agents/screens/claude.js`, `sessions/continuation.js`, `babysit/monitor.js`, `web/.../ThreadRow.jsx`, `SPECIFICATION.md`.
  - `cli/monitor.js` hunks: `:89`, `:127-131`, `:418-427`, `:466-471`.
  - Items: 5, 6, 10.

**Overlap**
- `cli/monitor.js`: C and D, in disjoint hunks.
- `threads/ingest.js`: C does roots, D does one marker line.
- `start.js`: A only. D exposes `deliver_pending_prompt`, the moved `ensure_clone_safety_prompt` and the `startup_dialog`-aware wait; A wires them.

**Merge order.** The flag lands last, so everything before it is inert or Docker-safe.
1. D-0 `claude.js` trust and API-key regex. Independent; fixes Docker too.
2. C-0 `capture.py` portability (`BABYSIT_RECEIPT_DIR`, lazy tomllib, zsh, lstat). Docker-safe.
3. B: new modules and the index split. No behaviour change.
4. C: runtime-keyed gates, readers, recovery, monitor teardown. Inert.
5. D: prompts, deferral, input gating, badge.
6. A: flag, preflight, `start.js` host branch, refusals, resume fail-closed. This turns host mode on.

Then run the live e2e on Linux: launch, trust answer, deferred prompt, rules, `effort`, `exit`, resume, `tmux kill-server`, recover, and the nested-shell matrix. Run it on both 26.04 and 24.04 (tmux 3.4 scope).

### Critical Files for Implementation
- /workspace/src/cli/start.js
- /workspace/src/cli/monitor.js
- /workspace/src/cli/recover.js
- /workspace/src/agents/completion_capture.js
- /workspace/src/index.js (plus new /workspace/src/runtime/host/)