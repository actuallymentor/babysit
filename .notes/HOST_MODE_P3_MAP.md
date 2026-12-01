# Host mode P3: implementation map (mudbox + sandbox on host, Claude + Codex)

Checked against `feat/host-mode-p2-p4` @ `6c8bcd0` (v2.14.0 + notes). Nothing edited. Codex host launch (P2) is assumed to exist; where P3 touches P2 files the item says so. "Restricted" = `mode.host && (mode.sandbox || mode.mudbox)`.

## Corrections to the brief / plan (verified here)

- **`codex resume` takes `-s`, `-a`, `-C`, `--no-daemon` in 0.171** (`codex resume --help`). Only `codex exec resume` lacks `-s`. Interactive resume needs no `-c sandbox_mode=` trick; the blocker is `launch.mjs:73` (managed resume + permission flag → native fallback), which already handles it
- **`codex sandbox` needs `-P <profile>`** in 0.171: probe = `codex sandbox -P :workspace -C <dir> -- true` (`:workspace`, `:read-only` are built-ins; bare names need a `[permissions]` table). Here it fails with Debian's bwrap message → Codex uses system bwrap when present
- **allowRead can't punch through our denyRead** (E13 by strings, Claude 2.1.332): "an allowRead that would re-open a path managed, --settings or user settings deny reading is ignored". → account.env in `sessions/<id>/` stays unreadable from sandboxed Bash. Nested claude in restricted modes = **unsupported, fail closed** (see §4)
- **P1 run dir collides with denyRead**: `run/<id>/bin` (PATH[0]: `babysit`, `claude` shim) + `env.sh` live under `~/.babysit/run` (`layout.js:19`), inside denyRead `~/.babysit`. Sandboxed `babysit exit|stuck|ask` would fall through PATH (or fail when babysit isn't on PATH). → move the run root (§2)
- **Unix sockets may be open even without the fallback**: Claude logs "apply-seccomp binary not available - unix socket blocking disabled. Install @anthropic-ai/sandbox-runtime globally". So denyRead socket dirs is **always** in the overlay, not only with `allowAllUnixSockets`
- **`filesystem.disabled` is real** ("Disable all filesystem policy enforcement… denyRead/allowRead/allowWrite/denyWrite are ignored"). Refusal list in §3 stands
- **`session_workspace` must NOT honour `run_workspace`** (plan §5 table): it feeds config load (`monitor.js:148`), config hash (`recover.js:80`), resume listing/cwd (`resume.js:62,148,339`), Docker mounts. Add `session_agent_cwd` instead (§2)
- **tmux `-S host.sock` is not needed** (§7): denyRead `${TMUX_TMPDIR:-/tmp}/tmux-$UID` covers babysit's `-L babysit` server and the user's own; Codex network-off seccomp blocks AF_UNIX outright

## Shared contracts (decide before lanes split)

**Record (restricted host).** `run_workspace: <abs scratch>` (agent cwd), set in `resolve_launch` before `save_session` so crash sweeps find it. `host_launch.sandbox: { version: 1, unix_sockets: 'filtered'|'open' }` (non-secret, for list/doctor/debug). Modifiers unchanged (`host` + `sandbox|mudbox` already badge).

**Paths.**
- `STATE_ROOT = ${XDG_STATE_HOME:-~/.local/state}/babysit` (outside `BABYSIT_DIR`, which is denyRead; honour `BABYSIT_HOME` only for the denyRead entry, not here)
- `STATE_ROOT/run/<id>/`: run dir, moved from `~/.babysit/run` for **all** host sessions (one mechanism)
- `STATE_ROOT/sandboxes/<thread_id>/` (0700): scratch. Keyed by **thread**, so resume/restart/recovery reuse the same cwd (Claude keys transcripts by cwd; resume from another cwd unverified → don't depend on it)

**New module `src/runtime/host/sandbox.js`.** Pure where possible:
- `restricted_mode( mode ) → 'mudbox'|'sandbox'|null`
- `claude_sandbox_overlay( { mode, workspace, scratch, home, uid, env, babysit_dir, unix_sockets } ) → settings object`
- `codex_restricted_args( { mode, scratch } ) → string[]`
- `sandbox_settings_refusal( { env, read } ) → string|null` (Claude effective settings)
- `codex_config_refusal( { env, read } ) → string|null`
- `probe_host_sandbox( { agent, scratch_parent, run } ) → { ok, unix_sockets, error }`
- `socket_deny_paths( { env, uid, home } ) → string[]`

---

## 1. Mode resolution and refusals

**`src/modes/host.js:16-22` `host_conflicts`** — current: refuses `--sandbox`/`--mudbox` "(not yet supported on host)". Change: drop both rows. Risk: low; launcher (`launcher.js:29-34`) and `host_refusal` both read it.

**`src/modes/host.js:36-51` `host_refusal`** — current: Claude only (`:42`), conflicts, `ignore_host_agents_md`. Change (after P2's agent gate):
- `agent === 'opencode' && (mode.sandbox || mode.mudbox)` → "OpenCode has no OS sandbox; --sandbox/--mudbox need Docker or Claude/Codex."
- New arg `resuming_sandbox` (stored record has `sandbox` modifier and verb is resume, not recovery): "A host sandbox's scratch dir is removed on close; start a new --sandbox session." Docker gets the same outcome via `transcript.js:83`; host's `verify_host_transcript` would pass, so refuse explicitly
- Risk: low. Order: platform → agent → fork → conflicts → sandbox-resume

**`src/cli/start.js:1163-1186`** — current: builds `mode`, calls `host_refusal` + `host_resume_refusal`. Change: pass `resuming_sandbox: cmd.verb === 'resume' && !cmd.recovering && stored_resume_session?.modifiers?.includes('sandbox')`. Then, if restricted, run the **readiness gate** (new, same spot, before `save_session` at `:1459`):
1. `sandbox_settings_refusal` (Claude) / `codex_config_refusal` (Codex) → `log.error` + throw
2. `probe_host_sandbox` → on `!ok` print error + install hint, throw; keep `unix_sockets` for prepare
- Gate here (not `main.js:185` preflight) so resume/restart/recovery/numbered resumes all hit it. Risk: medium (adds ~50-200 ms of spawns to restricted launches only)

**`src/cli/launcher.js:29-34`** — inherits §1 conflict change. Add the OpenCode refusal for parity. Tests: `tests/launcher.test.js`.

**`src/cli/registry.js:71`** host summary: drop "sandbox or mudbox" from the "no …" list; add "(sandbox/mudbox: guard rails, not isolation)". `:64-67` sandbox/mudbox summaries stay Docker-worded (or add "on --host: scratch dir + native sandbox").

**`src/cli/parse.js:121-126`** unchanged (`--sandbox`+`--mudbox`, `--clone`+either already refused).

## 2. Scratch dir lifecycle (`run_workspace`) + run-root move

**`src/runtime/host/layout.js:19,32-38`** — current: `RUN_DIR = BABYSIT_DIR/run`, `HOST_ROOTS = { sessions, run }`. Change:
- `STATE_ROOT` as above; `RUN_DIR = join( STATE_ROOT, 'run' )`; `HOST_ROOTS = { sessions, run, scratch: join( STATE_ROOT, 'sandboxes' ) }`; `LEGACY_RUN_DIR = BABYSIT_DIR/run` (swept once)
- `scratch_dir( thread_id, roots ) = join( roots.scratch, assert_host_id( thread_id ) )`
- Update the layout table comment
- Risk: low-medium. Every consumer goes through `roots.run`: `env.js:136` skip, `prepare.js:80,92,118`, `teardown.js:193,262,270`. Tests pass their own roots

**`src/sessions/store.js:39-40`** — keep `session_workspace` as is. Add `session_agent_cwd = s => s?.run_workspace || session_workspace( s )`. Only start (pane cwd) and any future host cwd consumer use it. Risk: low.

**`src/cli/start.js:1399-1446` `base_session_data`** — add `...restricted && { run_workspace: scratch_dir( thread_id ) }` (thread_id computed at `:1427`; hoist it to a const). Risk: low.

**`src/runtime/host/prepare.js:91-95` (dirs)** — add scratch creation:
- sandbox: `fresh_private_dir` (exclusive; a leftover means a crashed launch → sweep should have taken it; else throw "stale scratch")
- mudbox: `mkdirSync( recursive, 0o700 )` + `assert_private_dir` (resume/restart reuse the path; contents are disposable). Track in `created` only if this call made it
- Parent `roots.scratch` `mkdir -p 0700`
- Risk: low

**`src/runtime/host/prepare.js:134,147`** — `cwd: workspace` → `cwd: run_workspace || workspace`; pane `cd` likewise. New option `run_workspace` from `prepare_host` (`start.js:1573-1586`). `start.js:1391` `process.chdir( workspace )` stays (launcher cwd = project, for config/logs).

**`src/runtime/host/teardown.js:191-205`** — add `release_run_workspace( session, { roots, sessions = list_stored_sessions } )`: rm `session.run_workspace` only if (a) it is `scratch_dir(thread)` under `roots.scratch` (never an arbitrary path from a record), (b) lstat = dir owned by us, (c) no **other** record names the same `run_workspace` with `status` `preparing|active` or `expected_open`. Call from `cleanup_host_launch` (monitor end `monitor.js:383`, sweep) and `remove_host_session` (close `recover.js:369`, abort `prepare.js:181`).
- Restart race (mudbox): `close_session` → `remove_host` vs new launch's record saved at `start.js:1459` before prepare mkdirs; guard (c) covers it except a µs window. Accept
- Shutdown close (`recover.js:369` skips `remove_host`) keeps mudbox scratch for recovery; sandbox scratch goes at the next sweep (sandbox isn't recoverable)
- Risk: medium (deleting dirs; keep the path-shape check strict)

**`src/runtime/host/teardown.js:249-286` sweep** — add `id_dirs( roots.scratch )`: a scratch with no open record referencing it → rm. Also sweep `LEGACY_RUN_DIR/<id>` once (P1 sessions). `HOST_FILES`/`only_host_files` don't apply (scratch holds agent files): key on record absence, not contents. Called at `start.js:1160` and `prune.js:511`. Risk: medium.

## 3. Claude settings overlay per mode

**`src/runtime/host/prepare.js:121-123`** — current: `add_completion_hooks( yolo ? { skipDangerousModePermissionPrompt } : {}, … )`. Change: base = `{ ...yolo_skip, ...claude_sandbox_overlay( … ) }` when restricted. Hooks still merge on top.

Overlay (abs paths resolved at launch; `H`=home, `U`=uid, `B`=`BABYSIT_DIR`, `C`=`${CLAUDE_CONFIG_DIR:-H/.claude}`, `W`=workspace, `S`=scratch):

```json
{
  "sandbox": {
    "enabled": true, "failIfUnavailable": true,
    "allowUnsandboxedCommands": false, "autoAllowBashIfSandboxed": true,
    "filesystem": {
      "denyRead": ["B", "H/.babysitrc", "H/.ssh", "C/.credentials.json",
                   "${TMUX_TMPDIR:-/tmp}/tmux-U", "/run/user/U",
                   "/var/run/docker.sock", "/run/docker.sock", "H/.docker",
                   "<dirname $SSH_AUTH_SOCK if set>"],
      "denyWrite": ["W"]                       // mudbox only: W may sit under /tmp
    },
    "network": { "allowAllUnixSockets": true }  // only when probe.unix_sockets === 'open'
  },
  "permissions": {
    "blockWritesOutsideWorkingDirectories": true,
    "deny": ["Read(~/.babysitrc)", "Read(~/.ssh/**)", "Read(~/.babysit/**)",
             "Read(//C/.credentials.json)",
             "Edit(//W/**)"]                   // mudbox only
  }
}
```

- `/run/user/U`: systemd user bus → `systemd-run --user` = full escape when unix sockets are open; docker socket = root escape. Both new vs the spike list
- `C/.credentials.json` deny makes nested claude fail closed instead of silently using the user's `/login` (§4)
- `Read(~/.babysit/**)` must follow `BABYSIT_HOME` → emit `Read(//B/**)` when B ≠ `H/.babysit`
- Never `Write(…)`/`NotebookEdit(…)` (never match); never single-slash `Edit(/…)` (settings-relative)
- Overlay arrays merge with user arrays; deny always wins → user allows can't reopen
- Risks: medium. Unverified live: `denyRead /run/user/U` vs Claude's own proxy/socat bridge (expect TMPDIR, verify); network default (no `allowedDomains` → Claude's allowlist behaviour under bypass; Docker sandbox has full network)

**Settings refusal** `sandbox_settings_refusal` (new, `sandbox.js`; reuse `claude_settings_paths` `claude_token.js:238` with `workspace = null`, since cwd = scratch loads no project settings) + managed `/etc/claude-code/managed-settings.json`:
- refuse: `sandbox.excludedCommands` non-empty; `sandbox.filesystem.disabled === true`; `sandbox.filesystem.allowWrite` non-empty (merges, widens writes); managed `sandbox.enabled === false` or `allowUnsandboxedCommands === true` (managed outranks `--settings`)
- warn: `permissions.additionalDirectories` (become working dirs for `blockWrites…`; mudbox `Edit(//W/**)` still holds)
- Message names file + key, like `host_settings_refusal` (`start.js:1025-1028`)

**Version floor**: `blockWritesOutsideWorkingDirectories` ≥ 2.1.314 (E12); `check.js:20` tested 2.1.330. Restricted launches: hard-refuse below 2.1.314 in the readiness gate (not just warn).

## 4. Nested claude + CLAUDE_ENV_FILE in restricted modes

- `env.js:99-109` `claude_env_script` reads `account.env` inside the sandboxed shell → denied (tmpfs over `B`) → `[ -f ]` false → no token. Harmless; keep the file (still chains the user's env file, `prepare.js:118`)
- Shim (`claude_shim.js`) also can't read `account.env` or `~/.babysitrc` → execs real claude without token; `C/.credentials.json` denyRead → "not logged in" (fail closed). Nested claude would also be write-blocked on `~/.claude`. → **unsupported in restricted modes, documented + one prompt line**
- Rejected: token in agent env only (Claude scrubs auth vars from tool shells, so it never reaches nested claude); token in `env.sh` (readable run dir → every sandboxed session could read every token)
- Lead (unverified): Claude `sandbox.credentials.envVars` / `credentials.files` (mask/deny) exist in 2.1.332 strings → P4 spike

## 5. Codex sandbox args per mode (incl. resume)

**`src/docker/run.js:881-894` `build_agent_command`** — current: yolo → `skip_permissions()` (Codex `--dangerously-bypass-approvals-and-sandbox`, `codex.js:142`); else `bypass_sandbox()` (`--sandbox danger-full-access`, `:147`). Change: first branch `if( options.restricted && agent.flags.restricted )` → `parts.push( ...agent.flags.restricted( mode, options ) )`, skipping both bypass branches. Claude has no `restricted` flag → keeps `--dangerously-skip-permissions` under yolo (deny rules + sandbox + `blockWrites…` hold under bypass: E4/E12). Risk: low; Docker never sets `options.restricted`.

**`src/agents/codex.js:136-151` flags** (P2 file; land after P2) — add:

```js
restricted: ( mode, { scratch } ) => [
    `-a`, mode.yolo ? `never` : `on-request`,
    `-s`, `workspace-write`,
    `-C`, scratch,
    `-c`, `sandbox_workspace_write.network_access=false`,
    `-c`, `sandbox_workspace_write.writable_roots=[]`,
],
```
- Never `--yolo`/bypass. Explicit network false + empty writable roots override a widening user `config.toml`
- `/tmp` stays writable (`exclude_slash_tmp` default false) → `babysit exit|stuck|ask` reach `/tmp/.babysit-control-<id>` (spike: Codex B control dir ok)

**`src/cli/start.js:1570`** — `build_agent_command( agent, mode, agent_args, { workspace, include_host_preferences: true, restricted, scratch } )`.

**Resume**: `codex [restricted…] resume <id>`; 0.171 interactive resume accepts the root `-s/-a/-C`. Managed launcher sees permission flags → `launch.mjs:73` native fallback + warning; live effort lost (accepted, GOTCHA 139). P2 owns `--no-daemon` on that fallback. **`launch.mjs:14-15,73` unchanged.** Fresh managed launches translate `-s`/`-a` to app-server `-c` (`launch.mjs:56`) and forward `-c` network/writable_roots (`:54`) → sandbox applies in the app-server. Verify live that the app-server path honours `network_access=false`.

**`codex_config_refusal`** (new): refuse restricted Codex when `${CODEX_HOME}/config.toml` sets `default_permissions` or a `[permissions]` table (profile semantics vs `-s` unverified; fail closed). Parse with a tiny TOML key scan (no dep).

**Known Codex gaps (document)**: workspace-write reads everything: `~/.babysitrc`, `~/.ssh`, **other host sessions' `sessions/<id>/account.env`**. Network off = no installs/fetches (Docker sandbox has network). Lead: `[permissions]` profiles (`-P`, `deny_read`) → P4.

## 6. Prompt fragments

**`src/system_prompt/index.js:23-35`** — add (mirror verbatim in SPECIFICATION.md):
- `base_host( workspace, { guarded } )`: `guarded` swaps paragraph 2 for: "A sandbox guards your shell commands and file edits: writes outside ${scratch} and /tmp fail, and the network may be off. These are guard rails, not isolation: you still run as the user on their real machine and can read most of it. Don't work around the sandbox; if it blocks something you need, say so. Nested `claude` is unavailable here."
- `mudbox_host( scratch, workspace )`: "Mudbox: the project ${workspace} is read-only for you; read it by absolute path. Its CLAUDE.md and AGENTS.md are not loaded automatically: read ${workspace}/CLAUDE.md and ${workspace}/AGENTS.md first if they exist. Work in ${scratch}, a scratch directory removed when the session closes."
- `sandbox_host( scratch )`: "Sandbox: ${scratch} is an empty scratch directory, removed when the session closes; no project is attached."

**`src/modes/prompt.js:12-19`** host branch: `base_host( scratch || workspace, { guarded: restricted } )`, then `mode.mudbox && mudbox_host(…)`, `mode.sandbox && sandbox_host(…)`, clone, yolo. Paths gain `scratch`.

**Callers**: `start.js:1614` `paths = { workspace, original, scratch: run_workspace }`; `monitor.js:141` `prompt_paths` adds `scratch: session.run_workspace`. Risk: low. Tests: `tests/prompt.test.js`, `tests/prompts.test.js`.

## 7. tmux socket hardening

- P1 actual: every call is `tmux -L ${TMUX_SOCKET}` (`utils/paths.js:39`, default `babysit`) → `/tmp/tmux-$UID/babysit`, shared with Docker sessions; ~35 call sites (`tmux/session.js`, `send.js:13`, `capture.js`), `recover.js:70`, attach file `session.js:260`
- **Recommend: no `-S` move.** Claude: denyRead `${TMUX_TMPDIR:-/tmp}/tmux-$UID` (E5: blocks connect, "unsafe permissions") covers babysit's server and the user's own. Codex: network off → `connect … Operation not permitted` (E5). A `-S` socket alone protects nothing more and costs a per-session socket through every call site
- Resolve the dir from the **launch env** `TMUX_TMPDIR`, not process.env. If later wanted: the record already stores `tmux_socket` (`start.js:1436`) → route per record (P4)

## 8. Deps + capability probe

**Where**: `probe_host_sandbox` in `sandbox.js`, called by the readiness gate (§1). Not `deps/check.js` (`main.js:185` preflight is mode-blind and skips stored resumes, `check.js:32`). Optional: `check.js:10-14` gains `bwrap`/`socat` rows only for `babysit doctor`'s host table (P4).

**Claude** (Linux sandbox needs bwrap **and** socat):
1. `command_exists('bwrap')`, `command_exists('socat')` → missing: `sudo apt-get install -y bubblewrap socat` (dnf/pacman variants)
2. Base: `bwrap --ro-bind / / --dev /dev --proc /proc --unshare-user --unshare-net true` → fail: refuse. "Unprivileged user namespaces are blocked for bwrap. On Ubuntu, install/enable the bwrap-userns-restrict AppArmor profile (apparmor ≥ 4.0)." Never mention the sysctl
3. Nested proxy for Claude's `apply-seccomp` step: `bwrap … --unshare-user --unshare-net -- unshare -Ur true` → fail ⇒ `unix_sockets: 'open'` (AAUS fallback) + `log.warn` "unix socket filtering unavailable on this kernel; socket dirs are hidden instead". **Unverified proxy**: must match Claude's real behaviour on chonki (26.04) in the e2e; if it doesn't, switch to a `claude -p` Bash smoke cached by key below

**Codex**: `codex sandbox -P :workspace -C <tmp scratch> -- true` (uses Codex's own bwrap choice) → fail: refuse with the same AppArmor hint.

**Caching**: none for bwrap/codex probes (ms). If a `claude -p` smoke is ever needed: `BABYSIT_DIR/host-sandbox-probe.json` keyed `{ claude version, uname -r, bwrap --version, /proc/sys/kernel/apparmor_restrict_unprivileged_userns }`.

**Tests**: seam `run` returns codes; matrix bwrap missing / socat missing / base fail / nested fail → open / all ok → filtered; Codex probe fail.

## 9. Recovery / resume / restart rules

| Mode | Recover (boot) | Resume after close | Restart / account switch (live) | Fork |
|---|---|---|---|---|
| mudbox (Claude, Codex) | yes: `recovery_blocker` unchanged; relaunch reuses `scratch_dir(thread)` (recreated empty) | yes, same scratch path | yes (`restart.js` unchanged) | refused (P1, `fork.js:481`) |
| sandbox | no: `recover.js:67` "Sandbox state is ephemeral" (already) | **refused** (§1 `resuming_sandbox`) | refused: `restart.js:43` hard (already; Docker parity; plan v3's "allowed" dropped for 90%) | refused |

- Wording: `restart.js:43` and `recover.js:67` mention "container" → make runtime-neutral ("scratch dir")
- Codex mudbox recovery = native fallback resume (no live effort)
- Recovery of mudbox: `recover.js:71` checks `session_workspace` (project) exists: correct (scratch is recreated)

## 10. Trust dialog for scratch cwd (new; plan gap)

- Claude shows "Quick safety check… ❯ No, exit" for every never-opened dir, under bypass too → every sandbox launch and every new mudbox thread blocks on it; accepting writes `projects[<scratch>]` into `~/.claude.json` (accumulates)
- Recommend: auto-answer "Yes, I trust this folder" **only** when the dialog's "Accessing workspace:" path equals `session.run_workspace` (empty, babysit-made dir; nothing to load from it). `agents/claude.js:62-76` add `trust_dialog_path(screen)`; `babysit/monitor.js:392` act on it (Down, Enter) before the prompt-delivery gate. Codex: no trust dialog outside git repos; scratch isn't one
- Risk: medium (keystrokes into a dialog; path-exact match keeps it narrow)

## 11. Web / list badges

- No change: `list.js:253,289` render modifiers; `ThreadRow.jsx:111` `MODE_BADGES` already has `host`, `sandbox`, `mudbox`; bridge forwards modifiers (`web_bridge/bridge.js:472`)
- Web can't launch host sessions (`protocol.js:50`, `web_host/op.js:66` unchanged)
- Optional: `babysit list --flags` shows `sockets-open` from `host_launch.sandbox.unix_sockets` (skip for 90%)

---

## Lanes (disjoint files) and merge order

- **Lane A: selection + records + resume rules.** `modes/host.js`, `cli/launcher.js`, `cli/registry.js`, `cli/start.js` (hunks `:1163-1186`, `:1399-1446`, `:1570`, `:1573-1586`, `:1614`), `cli/restart.js:43` + `cli/recover.js:67` wording, `sessions/store.js` (`session_agent_cwd`). Tests: `tests/host_launch.test.js`, `tests/launcher.test.js`, `tests/restart.test.js`
- **Lane B: runtime sandbox package.** New `runtime/host/sandbox.js`; `runtime/host/layout.js`, `prepare.js`, `teardown.js`, `index.js` exports; `cli/prune.js` (none expected). Tests: new `tests/host_sandbox.test.js` (overlay per mode, refusals, probe matrix, socket paths, BABYSIT_HOME), `tests/host_teardown.test.js` (release guard, sweep scratch + legacy run root), `tests/host_entry.test.js`/`host_launch` (cwd = scratch, run root moved)
- **Lane C: Codex args** (after P2 merges). `docker/run.js:881-894`, `agents/codex.js:136-151`. Tests: `tests/docker.test.js` (restricted args, never bypass; Docker unchanged), `tests/effort_launch.test.js` (restricted resume → native fallback; fresh → app-server `-c sandbox_mode="workspace-write"` + network false forwarded)
- **Lane D: prompts + trust + docs.** `system_prompt/index.js`, `modes/prompt.js`, `cli/monitor.js:141`, `agents/claude.js`, `babysit/monitor.js:392`, SPECIFICATION.md, README (flag rows + "guard rails, not isolation" + gaps), CHANGELOG. Tests: `tests/prompt.test.js`, `tests/prompts.test.js`, claude screen tests

Overlap: `start.js` A only (B/C/D export, A wires). `prepare.js` B only (A passes `run_workspace`, `unix_sockets`). `codex.js` shared with P2 → C lands after P2.

Merge order: B (inert: nothing restricted reaches it) → C → D → A (drops the refusal = turns P3 on). Run-root move in B ships alone first (affects P1 sessions; sweep legacy).

## E2E (exit criterion: S0 write-denial tests as e2e, on chonki 26.04)

Per agent × {mudbox, sandbox} × {yolo, non-yolo}, fresh + resume (mudbox) + `kill-server` recover (mudbox):
- Bash + file-tool write to W denied; write to S ok; write to `/tmp/.babysit-control-<id>` ok (`babysit stuck` works)
- Read tool + Bash `cat` of `~/.babysitrc`, `~/.ssh/x`, `B/sessions/*/account.env` denied (Claude); documented readable (Codex)
- `tmux -L babysit ls`, `tmux ls`, `systemctl --user status`, `docker ps` from the agent: fail
- nested `claude -p hi` fails closed (not the user's /login)
- trust dialog auto-answered for S only; sandbox close removes S; mudbox restart keeps cwd; sandbox resume refused
- probe picks `open` on 26.04 iff Claude's default sandbox actually fails there

## Open questions (recommended answer first)

1. **Claude resume from a different cwd?** Unknown → keep scratch keyed by thread (designed in). Verify live; if Claude resumes across cwds, per-launch scratch is simpler (drops the release guard)
2. **Nested claude in restricted modes** → unsupported + fail closed (credentials denyRead). Revisit with `sandbox.credentials` (P4)
3. **Claude sandbox network** → leave Claude's default allowlist; document. Alt: `allowedDomains: ["*"]` for Docker parity (weakens egress control, and the Codex side is off anyway)
4. **Codex network off** → keep (HUMAN.md 2026-11-30). Revisit with `[permissions]` profiles
5. **Probe fidelity** → nested-userns proxy now; `claude -p` smoke + cache only if the e2e shows a mismatch
6. **Run-root move for all host sessions** → yes (one mechanism; P1 sessions swept). Alt: restricted-only roots (two layouts, more branches)
7. **`-S host.sock`** → drop; denyRead socket dir + Codex network off suffice. Revisit only if a sandbox path without those appears
8. **Auto-trust scratch** → yes, path-exact. Alt: leave to the user (noisy; `.claude.json` junk)
9. **Sandbox restart / account switch** → refused (Docker parity). Plan v3 allowed it; costs nothing to add later
10. **Other host sessions' `/tmp/.babysit-control-*` are writable from any sandbox** (same uid, `/tmp` writable) → document as a guard-rail gap; fixing needs a per-session dir outside `/tmp` plus allow-write carve-outs (P4)
