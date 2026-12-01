# Host mode P2 (Codex on --host): live e2e on chonki (2026-12-01)

Same host/access as P1 (`p1-live-e2e.md`). Codex **0.172.0** from the official `codex-package-x86_64-unknown-linux-musl` tarball in `~/p2e2e/codex` (first on PATH). Auth: the user's real `~/.codex/auth.json` in place.
- **Binary:** `bun build --compile --target=bun-linux-x64` from `feat/host-mode-p2-p4` (rebuilt after each fix; final 2f9a7a1 + P3/P4 merges).
- **Isolation:** `BABYSIT_HOME=~/p2e2e/babysit-home` (only `claude-accounts.json`), `BABYSIT_TMUX_SOCKET=p2e2e`, `XDG_STATE_HOME=~/p2e2e/state` (P3 moved run dirs there), driver `tmux -L p2e2e-drive` in unit `p2e2e-drive.service`.
- **Launch:** `babysit codex --host --yolo --loop -m gpt-6-luna` in a fresh git repo with `LOOP.md` + `babysit.yaml` (`idle_timeout_s: 45`, rule `/RULETEST-PING/`).
- **Harness gotcha:** `systemd-run ... bash -lc '<cmd>'` expands `${VAR}` and `%x` itself; pipe the script on stdin (`bash -l -s`).
- The user's own long-lived daemon (`app-server daemon pid-update-loop` pid 12199 from Nov 19, `--managed-daemon` pid 2470959 from Nov 24) existed before and after; "no daemon" below means no new one.

| # | Check | Result | Evidence |
|---|---|---|---|
| 1 | Ready, no trust/update dialog, host prompt, reply | **PASS after fix 1** | First run: prompt stayed `pending` forever (0.172 keeps the logo above the settled composer). Fixed: prompt typed ("Running under Babysit on this host…"), agent read AGENTS.md and replied |
| 2 | Rule fires; loop fires | PASS | `RULE-PONG` typed and answered; `Reply with exactly: LOOPED` → `• LOOPED` after 45 s idle. Caveat: the rule also matches the user's own prompt line containing the pattern |
| 3 | In-session effort/model (bearer); ws without bearer rejected | **PASS after fix 2** | `effort high` → footer `GPT-6-Luna high`; `model` lists models. curl upgrade to app-server `ws://127.0.0.1:<port>` without / with wrong bearer → `401 missing websocket bearer token`. Before fix 2 the agent's `babysit` was the user's `~/.local/bin/babysit` (v2.14.0) → "Cannot connect to Codex effort server" |
| 4 | Completion capture | PASS | `/tmp/.babysit-completion-<id>/` 0700: `identity.json`, `events.jsonl` (24 events), `message.json`, `session` (0600); record `agent_session_id: 01a23201-…`, source `structured`; receipt present |
| 5 | Processes | PASS | Pane scope holds `__host-entry`, `codex app-server --listen ws://127.0.0.1:… --ws-auth capability-token --ws-token-sha256 …`, TUI `--remote … --remote-auth-token-env BABYSIT_EFFORT_AUTH`, `codex-code-mode-host`. No new daemon. `owned.json.groups`: `codex-app-server`, `codex-completion-helper` |
| 6 | `babysit exit --yes` | PASS | No entry/codex/app-server processes, scope `inactive`, `run/<id>` gone, both `/tmp/.babysit-*` gone, `sessions/<id>/` = `owned.json` + receipts (`.json`, `.exit.json`); `close_reason: agent_exit` |
| 7 | `babysit resume <uuid>` | PASS | Same conversation; one codex process, cmdline `--no-daemon … resume 01a23201-…`; no daemon. In-session `babysit effort` → "unavailable" (native resume, by design, GOTCHA 139) |
| 8 | Fail-closed resume | **PASS after fix 3** | Before: `babysit codex --host resume --last` passed `--last` to codex (codex usage error), bare `resume` launched a fresh session. After: `resume`, `resume --last`, `resume --all`, `fork`, `fork --last` all refused. `-c model=…` not refused (but see open 1) |
| 9 | kill-server → recover | PASS | All processes died; `recover --dry-run` → recoverable; `recover` → `recovered → 20261201-144102-…`, `continuation: sent`, same conversation, `--no-daemon resume 01a23201-…`, run dir under `$XDG_STATE_HOME/babysit/run` |
| 10 | `--clone` | PASS | Agent cwd `…/babysit-home/clones/<id>`, branch `babysit/<id>`, file written there only; source ws untouched; no trust dialog |
| 11 | Nested codex / claude | PASS | `which -a codex` → `run/<id>/bin/codex` first (shim; the user also has `~/.nvm/.../bin/codex`); `codex --version` 0.172.0, `codex exec --help` OK, no daemon. `claude auth status` → `oauth_token` direct, `bash -lc` and `zsh -ic` (the user's plain claude reports `claude.ai`) |
| 12 | User config / trusted projects | **FAIL → fixed (fix 4), restored** | The user has no trusted projects (config.toml = `[tui] screen_reader_detection_done`). Codex rewrote config.toml with our `-c tui.model_availability_nux` table + its own count. Restored byte-identical: sha256 `0772345e…6c88` before, dirty `cba36a74…`, restored `0772345e…6c88` |
| 13 | Docker codex smoke | PASS | `babysit codex --yolo -m gpt-6-luna`: container up, prompt answered, `list` CPU/MEM, `close` removed it; record has no `runtime` |

## Bugs fixed

1. `52c3adb` Codex 0.172 settled welcome keeps the logo above the composer; the `⣿` intro-frame blocker never cleared → initial prompt never delivered. Logo blocks only without the `<model> <effort> · <cwd>` footer. Fixture `welcome-settled-0.172.txt`.
2. `fcc5415` Codex tool shells source a snapshot of the user's rc (`zsh`, `bash -lc`); stock rc prepends `~/.local/bin`, so the session's `babysit`/`codex`/`claude` shims lost. Host launch now passes `-c shell_environment_policy.set.PATH=<agent PATH>` (applied after the snapshot; a user `set.PATH` wins). Closes the "PATH-reorder gap" the shims documented.
3. `ef6db4a` `babysit codex resume [--last|--all]` with no selector: the parser eats `resume`, so the refusal saw only `--last`. `host_resume_refusal({ bare_resume })` judges it as Codex's own form.
4. `2f9a7a1` When Codex counts a new-model notice it persists the whole effective `tui.model_availability_nux` table, `-c` values included, into the user's config.toml. Host overrides no longer send nux (0.172's notice does not block).

## Open

1. **`-c model=…` is silently overridden**: `build_agent_command` only recognises `--model`/`-m` as explicit, appends `--model <default>` (gpt-6-astra), which wins. Docker has the same behaviour (pre-existing). Treat `-c|--config model=` as explicit.
2. **Native nux count still written**: without our override Codex still writes `[tui.model_availability_nux] "gpt-6.1-sol" = N` into config.toml on launch, exactly as plain `codex` does. Native behaviour; only a byte-identical requirement breaks.
3. **Concurrent P3 e2e dirtied config.toml again** at 16:00:34 (its host codex launch from a pre-`2f9a7a1` binary wrote the full nux table). Restored at the end of this run; re-check after P3's run.
4. ChatGPT 429s on `gpt-6-astra` stalled turns for minutes (codex retries silently, "Working"). Not babysit; use a cheap model in e2e.
5. Agent `CLAUDE_CODE_OAUTH_TOKEN` is in the Codex processes' environ (same-user readable); acceptable per plan, noted.

## Codex files created by this run (left in place, the user's codex history)

- `~/.codex/sessions/2026/12/01/rollout-2026-12-01T15-28-22-01a23201-…jsonl` (main conversation, resumed + recovered)
- `…T15-32-42-01a23205-…jsonl` (`codex exec` PATH probe)
- `…T15-38-17-01a2320a-…jsonl` (stray `-- resume` launch: prompt "resume")
- `…T15-55-16-01a2321a-…jsonl` (clone)
- plus native state: `shell_snapshots/01a23201-*.sh`, `tui-thread-reference-capabilities/<ids>`, `history.jsonl`, `session_index.jsonl`, sqlite dbs. `…16-00-34-01a2321f-…` is P3's.

## Cleanup

`~/p2e2e` deleted; tmux `p2e2e`/`p2e2e-drive` killed, sockets gone; `p2e2e-drive.service` stopped; own failed `run-*` units reset; no p2e2e processes; my `/tmp/.babysit-*` dirs gone (remaining ones are P3's); `~/.local/state/babysit` never created; config.toml sha `0772345e…6c88`; `spike-hostctl` kept.
