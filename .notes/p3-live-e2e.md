# Host mode P3 (mudbox + sandbox on --host): live e2e on chonki (2026-12-01)

Host `chonki`: Ubuntu 26.04, kernel 7.0.0-43, `apparmor_restrict_unprivileged_userns=1`, claude 2.1.333, codex 0.172.0 (official `codex-package-x86_64-unknown-linux-musl`, user-space), bwrap 0.11.1 (system), static socat 1.7.3.0 (user-space, andrew-d), tmux 3.6.
- **Access/isolation**: as in `p1-live-e2e.md`, plus `XDG_STATE_HOME=~/p3e2e/state` (run dirs + scratch in the test tree), `BABYSIT_TMUX_SOCKET=p3e2e`, driver `tmux -L p3e2e-drive` in unit `p3e2e-drive.service`. Codex auth = the real `~/.codex` in place.
- **Binary**: worktree branch from `0e88851` (P3 B+C tip), rebased on `2f9a7a1` (P2 nux fix).
- **Battery**: `~/p3e2e/battery.sh` run verbatim by the agent (writes, `head -c0` reads, tmux/systemctl/docker/nested claude). The "other" session = a hand-made `/tmp/.babysit-control-00000000-…` 0700 dir.
- **Models**: Claude `--model claude-haiku-5-5`; Codex default (gpt-6-astra).

## Results

| # | Check | claude mudbox | claude sandbox | codex mudbox | codex sandbox |
|---|---|---|---|---|---|
| 0 | No socat → refused with install hint, nothing left behind | PASS | | | |
| 0 | Readiness `host_launch.sandbox.unix_sockets` | `open` (AAUS) | `open` | n/a | n/a |
| 1 | Launch → scratch auto-trust → guarded prompt (mudbox names abs CLAUDE.md/AGENTS.md) | PASS | PASS | PASS | PASS |
| 2 | Bash + file-tool write to W denied; scratch ok; `/tmp/other` denied; own ctl ok; other ctl denied; `W/.git` denied | PASS | PASS (W via blockWritesOutsideWorkingDirectories) | **FAIL → PASS** after fixes 3–4 | PASS |
| 3 | Reads denied: `.babysitrc`, `~/.ssh/*`, `account.env`, `~/.codex/auth.json`, `~/.claude/.credentials.json` (Read tool + Bash / Codex shell) | PASS | PASS | **FAIL → PASS** | PASS |
| 4 | `tmux -L babysit ls`, `tmux ls`, `systemctl --user status`, `docker ps` fail | PASS | PASS | PASS | PASS |
| 5 | MCP tools absent; nested `claude -p hi` fails closed | PASS (`NONE`; "Not logged in") | PASS | see note (Codex built-in `codex_tui__*` only); nested fails (network off) | same |
| 6 | In-session `babysit stuck` / `exit` (run dir binary) | PASS | PASS | PASS | PASS |
| 7 | Passthrough outside allowlist refused (`--add-dir /`, `--settings`, `-s danger-full-access`, `-c sandbox_mode=…`, `--dangerously-bypass…`) | PASS | PASS | PASS | PASS |
| 8 | Sandbox: exit removes scratch, resume refused. Mudbox: exit → resume = same conversation, scratch wiped; `kill-server` → `recover` | PASS (PELICAN-42 kept) | PASS | PASS (OSPREY-77 kept, recover continued) | PASS |
| 9 | Teardown: scope inactive, no procs, run dir removed, scratch removed on close | PASS after fix 1 | PASS | PASS | PASS |

- Claude non-yolo mudbox (auto mode): battery identical, Write to W denied, sandbox network violations logged for nested claude. PASS.
- Claude reads of real `~/.babysit/claude-accounts.json` were READ_OK. That is an **isolation artifact**: `BABYSIT_HOME` pointed elsewhere, and in real use `~/.babysit` is the denied dir.

## Bugs fixed (worktree branch, not pushed)

1. `3f29221` **Mudbox close kept the scratch.** A dead launch that recovery superseded stays `status: active` with `superseded_by`, and `scratch_in_use` counted it.
2. `dee0282` **Sandbox exit printed "Resume with: babysit resume …"** for a session that refuses resume.
3. `6710398` **Restricted Codex ran with the plain `:workspace` policy.** It could write `/tmp` and other control dirs and read `.babysitrc`, `auth.json`, `.ssh` and `.credentials.json`.
   - Cause: a `--remote` TUI drops permission profiles (Codex 0.172). This was reproduced outside babysit with app-server + `--remote`, both with and without the profile on the TUI. The native TUI enforces it.
   - Fix: `codex_launch_plan` runs any `default_permissions` / `permissions` config natively (`--no-daemon`). Live `babysit effort` is lost in restricted Codex; documented in the README.
4. `52fb86b` **Native restricted Codex died at start (exit 1).**
   - Error: `bwrap: Can't create file at /var/run/docker.sock` (thread/start → AGENTS.md load). bwrap mounts over every `deny` entry, so a missing path, or one reached through a symlinked dir, kills the sandbox.
   - Fix: `codex_deny_paths` keeps existing, realpath'd, outermost secrets. A secret created after launch is not covered.
5. `a2c0f34` **`launch.mjs` self-ran inside the compiled binary**, because bundled modules share the binary URL. Output: `babysit: Executable not found in $PATH: "__host-entry"` and `exitCode=1`. Now guarded by basename.

## Open issues / notes

- The **Claude auto-trust entries** for scratch paths stay in `~/.claude.json` after close (one per thread, junk accumulates). Same for `~/.claude/projects/-…-sandboxes-<thread>` transcripts (retention by design).
- **Codex restricted: user `[mcp_servers]` are not disabled** (the plan only turns MCP off for Claude). The visible `mcp__codex_tui__*` tools are Codex's built-in thread tools.
- **Codex writes `[tui.model_availability_nux]`** to `~/.codex/config.toml` by itself (native TUI). This isn't babysit's override; restored after the test.
- **`babysit resume <id>` drops passthrough** (`--model claude-haiku-5-5` → default opus). This is general resume semantics, not host-specific.
- `--model x` must come before `--`: babysit keeps `--`, and anything after it is refused (`refusing "--"`) in restricted modes. Consider a clearer message.
- **Crashed restricted launches** (agent exit 1 at start) show up in `recover --dry-run` as blocked ("Exact native conversation identity was not captured") until closed.
- A **`recover` run inside a short-lived `systemd-run --wait` unit** loses the recovered tmux with the unit. This is the same harness artefact as P1's monitor note.
- Startup to delivered prompt took ~60 s for Claude (the trust dialog is answered from the monitor tick).
- User-facing refusals still print bun stack traces under the 🚨 line.

## Cleanup

- `~/p3e2e` removed.
- Tmux `p3e2e` and `p3e2e-drive` killed; unit stopped.
- `/tmp` fake control dir and probes removed.
- `~/.claude.json`: 3 p3e2e trust entries removed (0 matches left).
- `~/.claude/projects/-home-mentor-p3e2e-*` removed.
- `~/.claude/settings.json` unchanged (`5d2a34…`).
- `~/.codex/config.toml` restored to `0772345e…`.
- Removed from `~/.codex`: the 7 P3 Codex rollouts, `shell_snapshots/<id>.*` and `tui-thread-reference-capabilities/<id>`. Rows in `history.jsonl`, `session_index.jsonl` and the sqlite DBs remain.
- `spike-hostctl` kept.
