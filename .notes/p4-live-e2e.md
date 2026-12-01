# Host mode P4 + review fixes: live e2e on chonki (2026-12-01)

Same host and access as P1–P3 (`p1-live-e2e.md`). Versions: Claude 2.1.333, Codex 0.172.0 (official musl package in `~/p4e2e/codex`), tmux 3.6. socat is static 1.7.3.0 in user space (`~/p4e2e/socat-bin`), because Ubuntu here has none and a restricted Claude launch refuses without it.

**Binary.** Built from `feat/host-mode-p2-p4` with `bun build --compile`.
- Rows 2, 3 and the first half of row 4 ran on `b53d9f9`.
- Everything else ran after rebasing onto `4d4e10c` (P3 fixes merged).
- Swapping it in: `cp` to `.new`, then `mv`. A plain copy would overwrite the file that live monitors were started from.

**Isolation.**
- `BABYSIT_HOME=~/p4e2e/babysit-home`, holding only `claude-accounts.json`.
- `BABYSIT_TMUX_SOCKET=p4e2e`.
- `XDG_STATE_HOME=~/p4e2e/state`.
- Driver: `tmux -L p4e2e-drive` inside the unit `p4e2e-drive.service` (`-p Type=forking`).
- Models: `claude-haiku-5-5` and `gpt-6-luna`.

**Harness gotchas.**
- **Driver windows stay attached.** A driver window that launched a session is attached to that session afterwards, so later keystrokes go to the agent. Use a fresh window for every launch.
- **`spike-hostctl` stops after 2 h.** Its command is `sleep 7200`. Restart it with `docker start spike-hostctl`.
- **`systemd-run --user --wait` kills its whole cgroup on exit.** That includes:
  - a tmux server that `recover` started inside the unit (row 5);
  - the monitor of a session launched or forked from it.

  Drive launches from the driver tmux. Recover from a unit with `RemainAfterExit=yes`.
- **Some launches can't be replayed.** A positional prompt or `--no-daemon` sets `launch_spec.unsupported` (by design), and recovery then refuses with "unsupported replay arguments". Recovery tests need a launch without them.
- **`~/.codex/config.toml` was already dirty at the start.** sha `674950cb…`: a native nux count left by earlier runs.

## Results

| # | Check | Result |
|---|---|---|
| 1 | Docker-less CLI | PASS |
| 2 | Host Claude share fork | PASS |
| 3 | Host Codex fork | PASS |
| 4 | Host transcript archive | PASS |
| 5 | Recovered-session scope + teardown | PASS (harness caveat) |
| 6a | Restricted Claude TMPDIR | PASS |
| 6b | Malformed Codex config | PASS |
| 6c | Explicit `--no-daemon` | PASS |
| 6d | Crash sweep | PASS |
| 7 | P1 Claude regular smoke | PASS |

### 1. Docker-less CLI: PASS

- **PATH:** `~/p4e2e/{bin,codex/bin,nodocker}`. `nodocker` holds symlinks to everything in `/usr/{local/,}bin` and `/{s,}bin` except `docker*`, `containerd*` and `runc`.
- **Commands that work:** `list`, `resume` (the table), `recover --dry-run` and `watch` (the TUI, with usage bars).
- **Resume by number:** `babysit resume 3` resumed host Claude `ee42f0e4-…` (cmdline `…/nodocker/claude … --resume ee42f0e4-…`).
- **Launch without `--host`:** `babysit claude --yolo` printed `Docker not found` and `Install: https://docs.docker.com/get-docker/, or run with --host (Linux, experimental)`, rc 1.

### 2. Host Claude share fork: PASS

- **Fork:** the parent `3f394d98-…` replied `PARENT-ALPHA-42`. `babysit fork 1` asked "Close #1?" (answered `n`) and no filesystem question, as expected on the host.
  - Child cmdline: `--resume 3f394d98-… --fork-session`.
  - The record has `agent_session_id ee42f0e4-…` and `forked_from` pointing at the parent.
  - The child's screen shows the parent's history followed by the fork notice.
- **Refusals:**

  | Case | Message |
  |---|---|
  | `--clone` | "A host fork shares the parent's workspace; --clone is not supported…" |
  | `fork 1 codex` | "A host fork keeps its agent (claude)…" |
  | `--mudbox` flag, and a live mudbox parent | "Host --sandbox/--mudbox sessions cannot be forked, nor forked into…" |
  | Docker parent + `--host` | "This conversation runs in Docker and its runtime is fixed; fork it without --host." |

  The Docker parent was a synthetic record with its own `thread_id`. A copy that kept the source's `thread_id` resolved to that thread's host leaf and forked it instead.

### 3. Host Codex fork: PASS

- The parent `01a2323f-…` replied `CODEX-PARENT-77`.
- `babysit fork 1` started a child with codex argv `--no-daemon … fork 01a2323f-… -m gpt-6-luna`, in the pane scope.
- No app-server was started. The child got the new id `01a23240-…`, and the parent's turn is visible in it.
- The only daemons were the user's existing ones (pids 12199 and 2470959).

### 4. Host transcript archive: PASS

Root: `$BABYSIT_HOME/transcripts`.

- **Claude:** the archive holds only `host/<id>/claude/projects/-home-mentor-p4e2e-ws/<own id>.jsonl`. After a subagent turn it also holds `<own id>/subagents/agent-*.jsonl` and `.meta.json`. The parent's and sibling's jsonl sat in the same project dir and were **not** copied.
- **Codex:** only `host/<id>/codex/sessions/2026/12/01/rollout-…-<own id>.jsonl`, although 6 rollouts existed that day.
- **Index:** `sessions/<id>.json` has `transcripts: ["host/<id>/claude/projects"]`.
- **When it runs:** on close (final archive), and on the 10-minute tick for a live session: launched 16:50:24, its jsonl was archived by 17:00:49 while the session was still running.

### 5. Recovered-session scope + teardown: PASS (harness caveat)

- **Setup:** `tmux kill-server`, then `recover --dry-run` reported the session as recoverable.
- **Recovery without a pane scope:** recover ran from `systemd-run --user -p RemainAfterExit=yes` with `env -u DBUS_SESSION_BUS_ADDRESS -u XDG_RUNTIME_DIR`. That mirrors the system boot unit, where tmux has no user bus and so no pane scope.
  - `owned.json.scope` = `babysit-host-20261201-154328-…-0837bf.scope`.
  - Same conversation (`--resume 411bd727-…`).
- **Escapee:** the agent ran `setsid sleep 999 & disown`. The sleep was reparented to `systemd --user`, and its cgroup is the babysit-host scope.
- **Teardown without bus env:** `env -u XDG_RUNTIME_DIR -u DBUS_SESSION_BUS_ADDRESS babysit close` left no sleep, the scope `inactive` and no tmux server.
- **Caveat:** recover from a plain `systemd-run --wait` unit (bus env present) does start the session. tmux gives the pane a `tmux-spawn-*` scope, but the tmux server lives in the unit's cgroup and dies when the unit ends, so the recovered session is lost. Its record stays recoverable. The real boot unit has `RemainAfterExit=yes` and does not hit this.

### 6a. Restricted Claude TMPDIR: PASS

- `--host --mudbox` set `CLAUDE_CODE_TMPDIR=/tmp/bsy-da99563b`.
- Inside the agent, `echo $TMPDIR` gave `/tmp/bsy-da99563b/claude-1000` (28 bytes, under the 44 limit), and `mktemp` created its file there.
- After `close`: no `/tmp/bsy-*` left, and `sandboxes/` and `run/` are empty.
- The scratch-dir trust dialog was answered automatically about 60 s after launch.

### 6b. Malformed Codex config: PASS

- **Setup:** a temporary `CODEX_HOME` with no `auth.json`. Its `config.toml` held `secret_token = "SECRETLEAK-…"` and a `[broken` line.
- **Runs:** `--mudbox` and `--sandbox`, each with and without `OPENAI_API_KEY`.
- **Every run printed only:** `…/config.toml: Invalid Codex config.toml at line 3, column 2. Fix the host configuration before launching.`
- `grep -c SECRETLEAK` on the output = 0, and no session was created.

### 6c. Explicit `--no-daemon`: PASS

`babysit codex --host --yolo -m gpt-6-luna --no-daemon` ran one codex process with exactly one `--no-daemon`, in the native TUI: no app-server and no `--remote`.

### 6d. Crash sweep: PASS

- **Crash:** a session started `setsid sleep 997`, then its monitor and entry got `kill -9`. Afterwards the tmux server was gone, the sleep alive, the scope `active` and the record `active`.
- **Sweep:** two launches started in the same second (`…155024-1738…` and `…155024-5fd9…`). The next launch's sweep:
  - stopped the sleep and left the scope `inactive`;
  - removed the crashed session's run dir and its `/tmp/.babysit-*` dirs;
  - left both new sessions' run dirs and `/tmp` dirs intact, and both new sessions reached idle.
- **Crashed records** keep `owned.json` and receipts, and stay `recoverable`.

### 7. P1 Claude regular smoke: PASS

Launch → reply `SMOKE-OK-9` → the agent ran `babysit exit --yes`. Afterwards the record has `status exited` and `close_reason agent_exit`, the session dir holds only `owned.json` and `receipts`, and the run dir is gone.

## Bugs fixed

None. No P4 or review-fix failure reproduced.

## Open items and observations (not P4 regressions)

1. **Every user-facing error prints a stack trace** (`at <anonymous> (/$bunfs/root/babysit:…)` after the 🚨 line). The released v2.15.1 binary does the same (mentie `log.error`), so this predates P4. A plain refusal reads like a crash.
2. **`babysit resume <n>` drops the launch model.** A session launched with `--model claude-haiku-5-5` resumed with `--model opus`: only the resume command's own passthrough counts. Fork inherits model and effort; resume does not. Docker takes the same code path.
3. **Fork and recovery cmdlines repeat `--effort medium`** (the adapter default plus the inherited or replayed args). Claude takes the last one, so this is cosmetic.
4. **Recover from a `systemd-run --wait` or cron-like unit** loses the recovered sessions when that unit exits (the row 5 caveat). This is the same family as P1's "monitor killed with the launcher's cgroup".
5. **`--no-daemon` and positional prompts make a launch non-replayable** ("unsupported replay arguments"). This is by design. `--no-daemon` is implied on the host anyway, so it could be made replayable.
6. **A record closed while it had no live monitor keeps `status: active`.** This happened to the fork made from a `--wait` unit, and to the recovered session after its unit was stopped. `expected_open` is false, so `recover` and `list` skip it. Cosmetic, like P1's `exit_status: None`.

## Codex files this run created in `~/.codex` (left in place)

- Rollouts in `sessions/2026/12/01/`:
  - `rollout-2026-12-01T16-35-30-01a2323f-…jsonl` (parent)
  - `…T16-36-33-01a23240-…jsonl` (fork)
  - `…T16-47-54-01a2324a-…jsonl` (the `--no-daemon` run)
- `shell_snapshots/01a23240-*.sh` and `01a2324a-*.sh`.
- `tui-thread-reference-capabilities/{01a2323f,01a23240,01a2324a}-…`.
- `thread-writer-locks/01a2324a-….lock`.
- Appends to `history.jsonl`, `session_index.jsonl`, the sqlite dbs and `models_cache.json`.

## Cleanup

- **Files:** `~/p4e2e` deleted, including the codex install, socat and the babysit binary.
- **tmux:** servers `p4e2e` and `p4e2e-drive` killed, and their stale sockets removed. `/tmp/tmux-1000` now holds only `babysit`, `babysit-scope-probe` and `default`.
- **Units:**
  - `p4e2e-drive` and `p4e2e-recover` stopped and reset.
  - No `babysit-host-*` units remain.
  - This run's eight failed `run-p*` helper units were reset (pid ≥ the run's first).
- **Processes:** none left from this run.
- **`/tmp`:** no `/tmp/bsy-*`.
- **`~/.local/state/babysit`:** never created.
- **Claude state:** two trust entries removed from `~/.claude.json` (`~/p4e2e/ws` and the mudbox scratch dir); a backup was taken before the edit, then deleted along with `~/p4e2e`. `~/.claude/projects/-home-mentor-p4e2e-*` deleted.
- **`~/.codex/config.toml`:** restored to the original 42 bytes, sha `0772345e…6c88`.
- **Kept:** `spike-hostctl`. It was restarted once after its `sleep 7200` expired.
