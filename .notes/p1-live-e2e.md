# Host mode P1: live e2e on chonki (2026-12-01)

The real Linux host `chonki`: Ubuntu 26.04.1, kernel 7.0.0-43, tmux 3.6, Python 3.14.4. Claude Code had auto-updated to **2.1.333**.
- **Access:** Docker socket → `spike-hostctl` (alpine, `--pid=host --privileged`) → `nsenter -t 1 -m -u -i -n -p -r -w` → `systemd-run --user -M mentor@ --wait --pipe`. The busybox `nsenter` has no `-a`, so the namespace flags are spelled out.
- **Binary:** `bun build --compile --target=bun-linux-x64` from `feat/host-mode`, copied to `~/p1e2e/bin/babysit`.
- **Isolation:**
  - `BABYSIT_HOME=~/p1e2e/babysit-home`, which held only a copy of `claude-accounts.json`.
  - `BABYSIT_TMUX_SOCKET=p1e2e`.
  - The launcher ran in a driver tmux (`-L p1e2e-drive`) inside the transient unit `p1e2e-drive.service`.
- **Launch:**
  ```
  SPIKE_SECRET_X=leak babysit claude --host --yolo --loop --env-exclude=SPIKE_SECRET_X,GMAIL_USER,GMAIL_APP_PASSWORD,APPLE_ID,APPLE_ID_PASSWORD,PHONE_NUMBER
  ```
  The workspace was a fresh git repo containing `LOOP.md` and `babysit.yaml`, with `idle_timeout_s: 45` and the rule `/RULETEST-PING/`.

| # | Check | Result | Evidence |
|---|---|---|---|
| 1 | Trust dialog → prompt deferred → host prompt delivered | PASS | The pane showed "Quick safety check… ❯ No, exit". The record had `initial_prompt_state: pending`, `sessions/<id>/initial_prompt.txt` existed (0600) and `launch.json` was already consumed. After Down+Enter, the monitor typed the host text ("Running under Babysit on this host. No container… Workspace: /home/mentor/p1e2e/ws…"). The state went to `sent` and the file was deleted |
| 2 | `/status` | PASS | `Auth token: CLAUDE_CODE_OAUTH_TOKEN`, `Setting sources: User settings, Command line arguments` |
| 3 | Nested-shell matrix (`CLAUDE_ENV_FILE`) | **PASS** | All six forms (direct, `sh -c`, `bash -lc`, `bash -ic`, `zsh -lc`, `zsh -ic`) report `"authMethod": "oauth_token"`. `bash -lc` and `zsh -ic` resolved the **real** `~/.local/bin/claude` (stock `~/.profile` and `~/.zshrc` prepend it) and still used the babysit token |
| 4 | list badge / rule / loop | PASS | `list`: `idle claude yolo,host,loop,on:/RULETEST-PING/,on:idle`. The rule fired (`❯ Reply with exactly: RULE-PONG` → `● RULE-PONG`). The loop fired repeatedly (`● LOOPED`) after the resume. Caveat below |
| 5 | In-session `babysit` | PASS | The in-session `babysit` is **v2.13.2**, the session's own `run/<id>/bin/babysit` (the user's install is 2.13.1). `babysit mode` → `host`. `babysit effort high` → "effort set to high for the main Claude thread". `babysit stuck` → marked stuck |
| 6 | Capture | PASS | `/tmp/.babysit-completion-<launch>/` holds `identity.json`, `events.jsonl` (9 events: session_id, turn_started and turn_completed), `message.json` and `session`, all 0600 in a 0700 dir. `sessions/<id>/receipts/<launch>.json` exists. The record has `agent_session_id: 1e1a84ea-…` with `agent_session_id_source: structured`. No `hook-errors.log` |
| 7 | Teardown on `babysit exit` | PASS | `owned.json` held `scope: tmux-spawn-930c5653-….scope`. The agent ran `setsid sleep 987 & disown`, which was reparented to `systemd --user` (pid 5399) and stayed in the pane scope. After `babysit exit --yes`: the escapee is **gone**, the scope is `inactive`, there are no entry, monitor or agent processes, and the tmux server is gone. `sessions/<id>/` now holds only `owned.json` and `receipts/` (`<launch>.json` and `.exit.json`). `account.env`, `initial_prompt.txt`, `run/<id>/` and both `/tmp` dirs were removed |
| 8 | Resume / fail-closed | PASS | `babysit resume 1e1a84ea-…` reopened the same conversation with its history. `babysit claude --host -c` → "-c without a session id picks the latest conversation, which on the host may be another one; pass the native session id." `--host --mudbox` → refused |
| 9 | `kill-server` → recover | **PASS after fix** | `recover --dry-run` → `recoverable`. The first `recover` relaunched the same conversation but finished `blocked — Agent input did not become ready` (bug 1). With the fix: `recovered → 20261201-101339-…`, `continuation: sent`, and the agent answered "You were interrupted…" in the same conversation |
| 10 | Agent env | PASS | `/proc/<claude>/environ` has no `TMUX`/`TMUX_PANE`, no `SPIKE_SECRET_X`, `GMAIL_*`, `APPLE_ID*` or `PHONE_NUMBER`, and no `BABYSIT_MODIFIERS`. `PATH` starts with `run/<id>/bin`. `CLAUDE_ENV_FILE` is set |
| 11 | Close from outside | PASS | `babysit close <id>` with `setsid sleep 988` running: the escapee is gone, the scope is `inactive`, and the tmux server is gone. `sessions/<id>/` was removed entirely (only the `.json` record remains), and `run/` is empty |
| 12 | Docker regression smoke | PASS | The same binary and isolated home ran `babysit claude --yolo`. The container came up, the prompt was delivered and answered, `list` showed CPU/MEM, and `close` removed the container. The record has no `runtime` (Docker) |

## Bugs fixed

1. **Claude readiness missed a resumed composer** (`f4de25c`). `has_bottom_composer` used `findIndex`, which picked the first `❯` line among the last 8. In a short resumed conversation that is a past prompt (`❯ Reply with exactly: LOOPED`), not the live input line.
   - Effect: recovery's continuation (and any readiness wait after a resume with no banner on screen) never became ready.
   - This bug predates host mode, so Docker sessions were affected too.
   - Fix: `findLastIndex`, plus a regression fixture in `tests/prompt.test.js`.

## Notes / still open

- **Loop vs an explicit idle rule.** With `--loop`, a yaml `on: idle → enter` rule races the loop's repeat queue item at the same idle threshold. The rule wins and presses Enter on an empty composer, so the loop never types. This is not host-specific; it comes from the current queue design. The yaml template comment ("--loop replaces the idle rule's action") no longer describes the behaviour.
- **`exit_status: None`** after `babysit exit`, even though the `.exit.json` receipt exists. Same as the S0 Mac run; cosmetic.
- **Phase names in user errors.** User-facing refusals mention internal phase names, e.g. "--host cannot be combined with --mudbox (P3)". Consider plain wording.
- **Monitor killed with the launcher's cgroup.** When the launcher runs inside a transient `systemd-run --wait` unit, its detached monitor is killed with the unit. That's a harness artefact here, but it is how a real user's `systemd-run` or cron launch would behave. The stale record `20261201-100822-…` stayed `active` with no monitor; the next launch's sweep should clear it.
- **Claude auto-update.** The host CLI auto-updated 2.1.332 → 2.1.333 during the day, and the screens were unchanged.

## Cleanup

- `~/p1e2e` deleted.
- `~/.claude/settings.json`: empty diff against the backup.
- `~/.claude.json`: the `/home/mentor/p1e2e/ws` trust entry was removed (`p1e2e` no longer appears).
- `~/.claude/projects/-home-mentor-p1e2e-ws` transcripts deleted.
- tmux servers `p1e2e` and `p1e2e-drive` killed and their sockets removed; `/tmp/tmux-1000` holds only `babysit` and `default`.
- The `p1e2e-drive` unit stopped and the failed `run-*` units reset.
- No `p1e2e` or escapee processes remain.
- No `/tmp/.babysit-*` dirs from these sessions remain.
- The helper container `spike-hostctl` and the `alpine:3` image were removed.
- The user's `babysit` socket, containers and monitors were not touched.
