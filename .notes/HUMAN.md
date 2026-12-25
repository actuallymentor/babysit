# Human Review

- 2026-09-10: Push deferred at the user’s request. The configured GitHub token has `repo` but lacks `workflow`; updating the newly added CI workflow requires that scope or an authorized SSH key. Finish pushing the committed fixes when credentials are updated.

- 2026-09-20: Prior push restriction superseded: user explicitly requested pushing the resume fixes; current GitHub token includes workflow scope.

- 2026-10-02: Boot speed follow-ups needing a decision. (a) `docker create` takes 8-10s on this host even idle (alpine too; ZFS-backed overlay2, 991 volumes, 51 containers) — outside Babysit; consider `babysit prune` / `docker system prune` or testing on another daemon. (b) The first upload into a stopped container pays a ~5s rootfs mount; eliminating it needs an image change (entrypoint waits for a sentinel so credentials can be `docker cp`'d into the *running* container) with version gating for older images. (c) Requested "persistent auth check loop" was planned as a monitor-side warmer and dropped after review: shared credential staging with the live sync could overwrite rotated tokens, the global auth lease would block the next launch for the whole probe, and monitor shutdown had no ownership of in-flight probes. Safe version needs its own staging files, a lease that yields to foreground launches, and awaited cancellation at teardown.
- 2026-10-03: Item (c) above resolved as a host-level scheduled checker (`babysit auth init`), not a monitor-side warmer: own staging through the doctor path, non-blocking lease acquire, foreground-wanted marker cancels the probe, awaited recovery before release, SIGTERM-aware. Residual: a probe that starts <1s before a launch still delays that launch by the cancellation+recovery time (~3s measured). Linux `systemctl --user` timers stop at logout unless `loginctl enable-linger`; `auth init` prints the hint. `auth init` cannot be exercised in this container (no systemd/launchd); unit rendering is unit-tested and the user should run it once on the host. Pre-existing: Claude file credentials lack the Codex logout guard (`source_path` only set for Codex), so a logout during a probe could be resurrected by sync-back; unchanged, window is seconds.
- 2026-10-03 (post-review residuals, auth checker): (1) SIGTERM during a scheduled probe is handled by the probe launcher, which retains the container + private sync files for `credential-recovery` and re-raises; the checker does not add its own handler. The lease directory is then reclaimed by the dead-pid check. (2) The yield marker cannot interrupt credential setup or `docker image inspect` (≤30s timeout); a yield seen before probes start skips them. (3) If a probe rotated a token and was then cancelled, the cache stays keyed to the old content and the next launch probes once. (4) OpenCode is excluded from the scheduled checker because its cache identity includes the launching project's route; it is verified at launch. (5) Non-auth probe failures no longer un-enrol an agent from the checker; explicit `unauthenticated` still does.
- 2026-10-06 (done in v1.15.0): colorize `babysit list` STATUS (grey idle / green running / orange waiting), drop TMUX column from default view, cache CPU/MEM instead of querying in the command, format memory as integer with a space before the unit, add a color-coded totals row (green <50% of host capacity incl. cores, yellow <70%, red above).
- 2026-10-06 (done in 1.16.0, verified): implement `babysit exit` that gracefully closes the current tmux session; callable by the LLM from inside a session.
- 2026-10-06 (done in 1.16.0): `babysit stuck` sets the session's list status to "stuck" until user typing is seen in that tmux session.

## 2026-10-07 — bootstrap gate review leftovers

- Pre-existing sync race: FIXED in 1.25.2 (host changes seen without a transport are deferred until connect). No action needed.
- GitHub returned `Internal Server Error` on every push (even ref-only pushes of commits it already has) from 16:55Z; githubstatus.com said all green. A retry loop was left running; if `3f7cd67` is not on origin/main, push it by hand.

## 2026-10-08 — `--loop` vs `--config` idle rule
- Decision: an explicit `--config FILE` with its own `on: idle` rule now wins over `--loop`, including a deliberate `--loop` flag and the live `babysit loop` toggle (which then reports enabled/disabled without changing the idle action). Chosen because the launch menu remembers the loop toggle and silently clobbered the user's config loop. Reviewers flagged that a deliberately typed `--loop` can no longer force LOOP.md over such a config. Distinguishing remembered-default from explicit flag would need source tracking through the menu; skipped for simplicity. Revisit if you want `--loop` to force LOOP.md.

## 2026-10-08 — CI cache commit needs a `workflow`-scoped token
- `.github/workflows/test.yml` change (cache pinned Codex/Claude CLIs under `~/.npm-global`, ~1 min per regression run) is committed locally on `main` but not pushed: the token in `.env.local` lacks the `workflow` scope and gh is not logged in here. Push it from a host with a scoped token or SSH key. Docker builds already use `type=gha` layer cache; `RUNTIME_REFRESH` intentionally rebuilds the agent layers nightly. Bun/npm caches are in place; Puppeteer uses system Chrome (puppeteer-core), nothing to cache there.

## 2026-10-09 — `--adb` scope calls
- USB devices are not passed through (impossible on Docker Desktop/macOS). Use network adb (`adb pair`/`adb connect`) or a host-forwarded emulator via `host.docker.internal`.
- Not baked in: Maestro (needs a JRE, ~200MB), mobile-mcp / uiautomator2 MCP servers (each needs per-agent MCP config), scrcpy (needs a display). Add these if agents need them.
- Outbound container traffic was already unrestricted (default bridge), so `--adb` does not open any extra ports.

## 2026-10-09 — Babysit Web session trade-offs (accepted)
- Session cookies are HMAC-keyed on the stored token hash. Anyone who can read `~/.babysit/web-bridge/access/access.json` can forge a session. That already takes host-user access, which can rewrite the file anyway. A separate secret in the same directory would add nothing.
- Logout revokes the login's whole cookie family, but only in memory. After a server restart, a stolen cookie from a logged-out login works again until it expires (≤30d). Run `babysit web init` (token rotation) to kill every session for certain. Fixing this needs writable server state, which the read-only container avoids.
- 2026-10-10: Logout detection 1.32.0 needs `babysit auth init` re-run on the host: the installed unit still says 1h. Known blind spots: (1) a session whose own container token died while the host login is fine gets no alert (the forced probe sees a healthy host); (2) Claude on macOS (Keychain) has no offline check; (3) while sessions run and the access token is near expiry, host probes defer, so detection falls back to the pane trigger and the 6h container probe. Next request queued: automated Claude re-login via email link (brainstorm only). 2026-10-21: (1) fixed by per-session monitor alert after a re-stage attempt; (2) fixed, Keychain content is read (untested on real macOS: a launchd `security` call may hit a Keychain ACL prompt; it times out at 10s and reads as unknown); (3) bounded by the 6h container re-probe (test added) plus (1) for sessions that hit the error.
- 2026-10-10 (pre-existing, not changed): the 6h container re-verification in `auth check` still runs while sessions are live, so a container probe can rotate a refresh token a session holds (same race since 1.2x). Applying the `refresh_free` guard there would let launch-cache entries expire, and then launches probe under the same race. Decided 2026-10-21: guarded (gotcha 182); session rotations now renew launch-cache trust, so launches with a live rotating session hit instead of probing. Residual: a launch whose entry lapsed (no rotation for 12h, near-expiry token) still probes, but that launch's own session would refresh the same token anyway.
- 2026-10-10: Try option A on the host: `babysit auth init` (prompts for the Claude token), then restart sessions. Resolved in 1.34.0: `babysit auth init` mints and saves the token, and usage falls back to a 1-token request (user accepted the inference). Tell me if a setup-token login ever drops; the triggers for building B/D are in `AUTO_LOGIN_DESIGN.md`. Root cause of the ~3h logouts is still unconfirmed (suspected refresh-token race); with A in place, sessions stop rotating tokens, so if logouts stop that confirms it.

## 2026-10-11 — automated re-login removed (1.37.0)
- Leftovers on the host: `docker volume rm babysit-relogin`, `rm ~/.babysit/relogin.json`, drop `GMAIL_USER`/`GMAIL_APP_PASSWORD` from `~/.babysitrc` and revoke the Gmail app password. The pending Gmail forwarding confirmation can be ignored.

## `babysit fork` design decisions (2026-10-17, user-approved, implemented on branch worktree-agent-ab0d9d55f773468da)

- Filesystem: interactive. Default share if parent exited/stuck; clone snapshot if parent live + fork writable; mudbox fork = read-only share, no prompt. `--share`/`--clone` skip prompt; `--yes`/yolo take default.
- Clone fork = full snapshot: ignores `config.clone.changes`, carries untracked non-ignored + carry − exclude; copy-mode fallback when mid-merge/rebase. New branch from parent HEAD, store base sha. Prompt warns not to push to parent branch.
- History: same agent → native fork (claude `--fork-session`, codex `fork`, opencode `--fork`); cross-agent → babysit-generated handoff md from transcript as first prompt (+ transcript path). `--no-history` opt-out. Copy per-workspace chat volumes (codex/opencode/agy) into clone fork's volume.
- Lineage: new `forked_from` field; never `resumed_from`/`superseded_by`.
- List: forks as tree children; exited parent stays (status exited) while any descendant live.
- Takeover: prompt "close parent?" if live; `--takeover` skips.
- Sandbox parent: allowed, handoff only, warn.
- v1 scope adds: launcher fork action, fork-of-fork nesting. Out: web companion, diff/merge helper.
- Executive calls while building (review): native fork sends no launch prompt, only fork notes (none at all for a plain share); ports never inherited; fork name `<parent>-fork`; clone-of-a-clone keeps the real original as `/original` (manifest keyed to it); `--regular` and `--no-yolo|docker|adb|loop` added for mode/switch overrides; non-TTY without `--share/--clone/--yes` errors; launcher fork via `f` key.
- Resolved 1.49.0: the OpenCode 1.19.3 skipped prompt was the `…` placeholder, not the banner. Open: OpenCode 1.19.3 showed an "/update to upgrade to OpenCode 2.0" banner and Babysit skipped the initial prompt (readiness timeout), so its handoff instruction was not typed (pre-existing readiness issue, not fork-specific). Antigravity handoffs carry no transcript text (no documented format; only the conversation db path). Codex quota exhausted here, so codex native fork was verified with the fake agent only.

## `babysit watch` USAGE column (2026-10-17, implemented 3dcac74)

- Per session row: worst remaining % across the session agent's metered limits (`limit_percent` in `src/cli/watch.js`, remaining = 100 − used). Reuses watch's existing usage report; no extra fetch.
- Waterfall on worst remaining %, first hit wins: <5% critical red → <20% low yellow/orange → <40% fine green → else plenty green. Unknown/no data → dim `—`.
- Rate windows only; exclude `extra usage`, spend caps, credit balances.

## `babysit audit --config FILE|DIR/` (2026-10-17, implemented e4dbc53)

- Target: one yaml or every `DIR/*.yaml|yml` (same set as directory launch). Goal: file passes `validate_launch(…, { strict: true })`.
- Required missing → fill with `default_launch()` values; missing `agent` → picker (no silent claude). Show diff, `Write? [Y/n]`.
- Invalid value / unknown key → offer fix per item (reset to default / remove key).
- Optional offers (each y/N): `launch.name` (file stem), top-level tuning (idle_timeout_s, watchdog_idle_s/_waiting_s, isolate_dependencies, yolo_approve_dangerous_commands, initial_prompt), `clone:` section (only if launch.clone), commands/rules skeletons.
- Must preserve user comments/order → yaml `parseDocument` round-trip, not parse+stringify.
- Non-TTY: report only, exit 1 when strict fails; `--yes` = required fills + fixes, no optionals, no Write prompt.
- Executive calls to review: optional offers asked even on passing files; accepting `config.initial_prompt` freezes today's generated prompt (no longer mode-following, prompt warns); OpenRouter free-models daily counts as a window.

## Multiple Claude subscriptions with auto-switch (2026-10-17, queued with fork plan, not yet implemented)

- Registry: named setup-tokens (`babysit auth init --claude-token --name X`, list/remove) in a 0600 store; the `~/.babysitrc` managed export stays as the fallback/default.
- Transport: a per-session token file copied in with `docker cp` and sourced after the rc. Never an env var (Docker `Config.Env` is inspectable).
- Launch: pick the account with the most headroom (`claude_header_request` quota headers, cached); record it on the session record; `--account X` override (also usable on fork).
- Usage: `babysit watch` shows bars per account; the USAGE column uses the session's own account.
- Auto-switch: monitor detects the limit-hit message → next account with headroom → restart with chat resume → continue prompt. Guard: an account the session left is never a target until its window resets (A→B→C ok, no ping-pong), checked before probing; no switch while a tmux client is attached (one Pushover, retried each scan). All spent → one Pushover per window with the recorded reset (current account probed once only when no reset is known; 10 min grace after a switch for the resumed transcript's stale line).
- Risks: turn lost mid-flight; restart during a tool call.
- Open: Anthropic consumer terms on using several accounts to get around limits. User to verify.
## 2026-10-17 — Multiple Claude subscriptions (built, needs review)
- Open: Anthropic consumer terms on using several subscriptions to get around limits. User to verify before relying on auto-switch (`claude_account_auto_switch: false` disables it).
- Not live-verified: minting a named token (needs a browser), auto-switch on a real limit (needs an exhausted account; limit wording taken from the 2.1.302 binary strings, fixture is reconstructed), restart onto a new account (needs a resumable non-sandbox session; skipped to spare the default account's 95%-used weekly quota). 2026-10-21 (1.49.0): limit screens re-captured from real Claude 2.1.304 against a fake 429 (fixtures `usage-limit-*.txt`); found and fixed 3 misses. Restart onto another account is still verified by unit tests only (a full run needs host root or an identical workspace path); the host already runs sessions launched on `OliviaSub`.
- Pre-existing: the rc default token reaches containers as `docker run -e CLAUDE_CODE_OAUTH_TOKEN=…` (inspectable). Named accounts never do. Moving the default to the staged file too is a one-line change in `account_credential_mounts` plus dropping the env mount; not done to keep single-token behaviour identical.
- Auto-switch restarts the session detached: an attached terminal gets dropped; reopen with `babysit open`. A failed continuation leaves the session `blocked` like recovery does (`babysit recover <id> --no-continue` clears it).
- `babysit watch` per-account rows are wired through `collect_account_usage`; the USAGE-column lane should key `session_usage_limits` on `session.claude_account` against `account_usage_report()` entries (`agent: claude, account: <name>`).
## 2026-10-29 — Latency options (S5, K1, K2, S3 built in 1.60.0)
- Research only; see RESEARCH.md "Latency audit". User to pick from: per-container swap off, zswap, pre-created/hot-standby containers, ping instead of info, cached image identity, async account probe, early attach, BuildKit cache prune/GC policy, zfs_txg_timeout, ext4 data-root/second daemon, monitor exec reduction, tmux-socket bypass.
- Host-level options (txg, zswap, data-root, build cache) change the whole server, not just babysit.
- Host edits made: /etc/tmpfiles.d/zswap.conf (zswap on), /etc/docker/daemon.json builder.gc (backup .bak-2026-10-29, effective at next dockerd restart; live-restore off). K1 untested on Docker Desktop macOS (limit = Mac RAM may exceed VM RAM).
- 2026-10-29: Incident caused by me (docker0 deleted by a host-netns test dockerd). User doing cleanup by hand. S7 = dataset `internalnvme/docker-babysit` exists; second babysit daemon not built; zfs driver judged not worth it vs overlay2 on the quiet dataset (unmeasured).
- Open: `babysit prune` network prune + global unused image removal is risky on shared hosts — user to decide whether to scope it to babysit resources.


## 2026-10-31 — Recovery readiness probe (not changed)
- Suspected cause of every Docker session reporting "Agent input did not become ready" on 10-29: Claude's `is_initial_prompt_ready` requires `Claude Code v\d` in the visible pane; a resumed conversation can scroll the banner off. Unverified. Suggested fix: on recovery require only the composer footer and no startup blocker.
- Also unsurfaced: sessions in `blocked` silently skip rules/loops. Consider a `babysit list` status for it.
- Segmented Babysit actions still pause web sending (up to 10 min per wait, to avoid interleaved keystrokes). Could narrow the lock to actual typing.
- 2026-11-07: Transcript archive defaults to ON at `~/.babysit/transcripts` (you asked to save everything). The first pass over the shared Claude volume copied 3.6 GB / 28k files in ~2 min; incremental passes take ~2 s. Tokens printed in tool output are not redacted, the archive is only 0700/0600. Say if you want redaction or a default of off.
- 2026-11-07: Hot swap applies only to sessions launched after the upgrade with ≥ 2 Claude accounts; running sessions keep restart-based switching. Those sessions no longer get the host /login file (nested `claude` uses the session's setup-token instead).

- 2026-11-08: `--mac` built (2.2.0, committed locally, not pushed/released). Verified end to end: image builds (asyncvnc+pillow layer), real `prepare_docker_launch` (deferred upload) installs creds 0700/0600 under ~/.config/babysit-mac and removes /tmp/.babysit-mac, secret absent from docker inspect/env/process argv+environ/docker logs, `babysit mac list|ssh|sudo|shot` work in-container against the test Mac (`macbook` = mentor12345@192.168.2.236, Remote Login enabled via launchctl, ssh key installed, display name set to `mentor`); a session without --mac has no creds and a clear error. Not released: run `babysit update`/publish when ready. `.env` still holds MAC_PASSWORD (delete; consider rotating, earlier garbled typing may have left fragments in the Mac's Terminal history).
- 2026-11-08: On request, changed the test Mac's (macbook, mentor12345) auto-lock to ~3 h: `pmset -a displaysleep 180` (was 2 min battery / 10 min AC), `com.apple.screensaver` idleTime=10800 (-currentHost), askForPassword=1, askForPasswordDelay=0 (keys did not exist before). `sysadminctl -screenLock status` still reports a 300 s delay, so the lock may land ~5 min after the 3 h mark. To revert: `sudo pmset -a displaysleep 10` and `defaults -currentHost delete com.apple.screensaver idleTime`. Also noticed `pmset -g custom` shows `sleep 1` (minute) on both power sources, not off; not changed.

## 2026-11-10 — pending: real-Mac test of `babysit mac password` (shipped untested in 2.2.1 at user request)
Blocked: session lacked `--mac` creds + Docker socket. In a `--mac` session, run workspace code (image still 2.2.0):
1. `babysit mac ssh macbook "osascript -e 'text returned of (display dialog \"t\" default answer \"\" with hidden answer)'"` in background (may need `launchctl asuser $(id -u)`), shot, click field
2. `python3 src/docker/assets/remote/vnc.py macbook run 'password; key Return'`
3. Compare returned text's sha256 to `~/.config/babysit-mac/macbook/password` sha256 — never print either.
Then push (HTTPS + gh credential helper) → publish workflow; verify per DEPLOYMENTS.md.

## 2026-11-14 — pending: real-PC test of `--windows`
Windows PC 192.168.2.85: fully set up (RDP + OpenSSH running, verified live 2026-11-14). Remaining: register it on the HOST with babysit 2.6.0 (`babysit windows`, user = WIN_USER email), which needs the unpushed commits released.
- Resolved: Windows screen moved to RDP (TLS), so the unencrypted-VNC concern now applies to Macs only (Apple Screen Sharing keystrokes).

## 2026-11-14 — reboot notice (2.7.0), needs a real reboot test
- Built and unit-tested; watcher verified against a scratch tmux with a faked logind signal. No real reboot was performed. See RECOVERY_RESEARCH.md "Reboot notice" for the unverified assumptions.
- This host (cubini): `babysit-recover-1000.service` was never installed (journal back to Sep 10 has no trace), so no boot recovery happened on Oct 29 or Nov 14. Needs `babysit recover init` with a 2.7.0 binary, as mentor, no sudo prefix, in a TTY.
- `Unattended-Upgrade::Automatic-Reboot` is "false" on cubini: update reboots do not currently happen here.
- Pre-existing, untouched: recovery unit `TimeoutStopSec=120` with sequential `docker stop --time 10` is marginal beyond ~10 sessions.
- 2026-11-15: `babysit mac unlock` sets `RestoreMachineState=NO` (sudo, /Library/Preferences/com.apple.RemoteManagement) so the Mac stays unlocked after the agent's VNC connection closes. Side effect: any Screen Sharing session that unlocks the Mac leaves it unlocked until the normal idle lock. Revert per Mac: `sudo defaults delete /Library/Preferences/com.apple.RemoteManagement RestoreMachineState`.
- 2026-11-15: ArjunMacbook went offline overnight from memory exhaustion (Safari Gratis tabs with in-browser LLMs, ~11.6 GB on 8 GB RAM, disk 94% full). Wi-Fi driver crashed and stayed OFF; needed a hard reset. Prevent: keep ≤1 Gratis tab loading a model, free disk (13 GiB free), consider Ethernet or a watchdog that re-enables Wi-Fi (`networksetup -setairportpower en0 on`).
- 2026-11-17 env picker calls made in yolo mode: (1) picks remembered per workspace (unlike Advanced); (2) unpicking GH_TOKEN skips GitHub creds entirely, not a fallback to host `gh auth token`; (3) plain CLI launches honour rc `# default: false` groups. Revisit if surprising.
- 2026-11-20 GPU passthrough (2.11.0) yolo calls: auto-on whenever host `/dev/kfd`/`/dev/dri` exist (no flag; `config.gpu: false` opts out). Only for the default context or a plain local unix socket (Docker Desktop/remote hosts skipped: their /dev differs). gid 0 nodes and eGPU unplug on retained containers left unhandled (Codex review, judged edge cases). NVIDIA (`--gpus`, needs container toolkit) not done. No ROCm userland in the image (GBs); Mesa Vulkan only.
- 2026-11-20 entrypoint now copies every `--group-add` gid into node's groups, so `--docker` sessions get plain `docker` (was sudo-only; sudo is passwordless anyway, so no posture change).

## Host mode plan decisions (2026-11-29, see HOST_MODE_PLAN.md v2)
- APPROVED 2026-11-29: `--host` regular = unsandboxed host; clone = no sandbox either (Docker `/original` is writable, prompt-guarded). Native sandboxes only for mudbox/sandbox. Sandboxes = guard rails, not containment
- Babysit-configured API/Bedrock/Vertex routes stay valid on host (same as Docker); only the CLI's own `/login`/Keychain is forbidden
- OpenCode on host v1: native OpenCode auth required (no Codex-login lending); mudbox/sandbox refused
- Cut from v1: freeze, usage stats, cross-runtime fork, `--ignore-host-agents-md` with `--host`
- DECIDED 2026-11-29: in-session `babysit mode` → `host`. Shapeshift's `grep container` gate then skips self model/effort in host sessions; skill could check `$BABYSIT_CONTROL_ID`
- S0 spike approved; user hands `HOST_MODE_SPIKE.md` to an agent with Linux + macOS device access
- Claude account switch on host = restart via `--resume`, no hot swap

## 2026-11-30 · Removing built-in Pushover
Round 3 answer: "we're just gonna remove push notifications for now". Plan removes Babysit's Pushover alerts (logout, 90% usage) entirely; in-app notifications replace them. Isolated lane, easy to drop if this was misread.

## 2026-11-30 · Web thread app 2.13.0 needs two human checks
- Run `systemctl --user restart babysit-web` and `stop` while a web-launched session runs; the session should survive (it should sit under a `run-*.scope`). This could not be tested in the container.
- Codex placeholder phrases for detecting an empty composer (src/agents/screens/codex.js) partly come from memory. Watch whether queued items stall on Codex threads with an "unknown" blocked state.
- Shipped as v2.13.0 on main (2026-11-30).
- OPEN 2026-11-29 (S0 spike): spike ran without a Mac or bare Ubuntu 24.04 host (inside a babysit container). Rerun E2/E4/E5/E6/E10 + Part B on real devices before P1's macOS smoke. See HOST_MODE_SPIKE_REPORT.md
- DECIDED 2026-11-30 (yolo exec call, review?): Claude restricted modes use `allowAllUnixSockets` only as a probed fallback + denyRead tmux dirs; host tmux on `~/.babysit/tmux/host.sock`. Codex restricted modes run with **network off** (it reaches tmux sockets and reads `~/.babysitrc` otherwise); revisit via codex permission profiles
- DECIDED 2026-12-01: host mode is **Linux only** (macOS dropped from host mode; Docker-on-Mac untouched). P1 (Claude, regular + clone) gets implemented, **shipped** in the next release as experimental `--host`, branch pushed + PR. Ubuntu 26.04 accepted as the test host (24.04 assumed similar)
- SHIPPED 2026-12-01: v2.14.0 experimental `--host` (PR #18). Open, minor: `exit_status` never stored on records (Docker too); `--loop` vs a YAML `on: idle` rule race; Docker-less host machines get no `recover init` unit; Ubuntu 24.04 (tmux 3.4) scope teardown untested. Next phases: P2 Codex, P3 mudbox/sandbox, P4 extract/docs (HOST_MODE_PLAN.md v4)

## Host mode P2–P4 (2026-12-01, branch feat/host-mode-p2-p4)

- DECIDED (yolo exec call after Codex ×5 plan review, 4/5 for cutting): **OpenCode on host, web Host switch, Claude clone-fork transcript copy and the runtime factory are deferred to P5**. P4 ships fork (same runtime/agent/cwd), archive mirror, Docker-less preflight + `recover init`, compare cleanup, docs. Reverse if you want OpenCode on host now
- DECIDED: restricted Codex (`--host --mudbox/--sandbox`) ships only if Codex permission profiles can deny reading secrets (`~/.babysit`, `~/.ssh`, rc); otherwise refused on host. Spike: `p3-spike.md`
- KEPT (reviewers objected): Claude's `allowAllUnixSockets` fallback on kernels where socket filtering can't run (your chonki: Ubuntu 26.04 restricted userns). Refusing would make Claude mudbox/sandbox unusable there. Mitigation: deny the resolved tmux/docker/D-Bus/ssh-agent endpoints. Custom sockets elsewhere (e.g. `tmux -S /tmp/x.sock`) stay reachable: documented
- REVIEW (P3 e2e side effects on chonki, 2026-12-01): the test agent removed its 3 trust entries from your real `~/.claude.json` (rewritten while other Claude sessions may write it) and ran `systemctl --user reset-failed` (clears failed status for all your user units). `~/.codex/config.toml` restored to original bytes (sha256 0772345e…6c88); host Codex rewrites its own nux counters there on every launch (like plain `codex`)
- OPEN (host P3): restricted Codex = native TUI (a `--remote` TUI drops permission profiles, codex 0.172) → no live `babysit effort`; Codex secret denies cover only paths existing at launch; Claude auto-trust entries for scratch dirs accumulate in `~/.claude.json`; resume doesn't carry passthrough args (general); ~60 s launch→prompt
- OPEN (host P2): `-c model=…` is overridden by babysit's default `--model` (Docker too); a rule pattern matches the user's own prompt line
## 2026-12-01 · UX round 4 picks: interpretations
- Home: user picked "none" + note "I'd like the card status column thing" → read as: desktop home = Board-style status columns of cards (needs/running/waiting/idle). Verify.
- th-header not picked, note "very unclear what this is or what it does" → header left as is apart from th-name/th-notify/m-inline. Ask whether the note meant the proposal or the current header.
- Follow-ups from 2.15.1 review (not done, bigger): Resend/Queue drop image attachments; failed-send bubbles vanish after the bridge's 120 s receipt expiry or a reload (previews in memory only); slow image sends can sit on "Sending…" after 30 s polling window; slug-shaped explicit renames lose to the agent title (host has no user-set flag); queue chip "next" ignores executor order; th-smart catch-up counting nuance.
- OPEN 2026-12-10: v2.39.0 released but chonki not updated (session lacked Docker socket). Run `babysit update` on the host; until then the live dispatcher refuses 2000-char notes (>500) and keeps serving brief.json.

## Clone source pull follow-ups (2.59.1, 2026-12-17)
Known, not fixed (reviewers' remaining items, judged lower risk than the hotfix scope):
- Agent can change `remote.<r>.url`; host fetch then uses host creds against it. Only matters with wildcard credential helpers / unscoped `http.extraHeader`. Fix idea: pin URL host-side at session creation.
- 2.74.0 widens this: a refused GitHub remote is retried with the host's token, so an agent that rewrites `origin` to another private repo sharing history gets it fetched on the next clone. Bounded by the ancestry check. A fine-grained `GH_TOKEN` on the host limits it.
- ⟳ with another branch checked out does not notice a linked worktree that is mid-rebase on the default branch (its HEAD is detached).
- A disk or permission error halfway through `read-tree -u` puts the branch back but can leave some files updated; the message still says the checkout was not changed.
- ⟳ and Launch are independent in New thread: launching a non-clone thread mid-pull lets its checkout move under the agent, like pulling by hand would.
- ms window between CAS `update-ref` and `read-tree` where a concurrent `git commit -a` in the source could revert upstream changes. Fix idea: temp index + own index.lock.
- Pre-existing clone code (not the pull) still runs git on the source with its config: `status`, `stash create`, copy-mode `switch -c` can run repo-local clean filters.
- Scratch repo lives in tmpdir: global `includeIf gitdir:` rules for the source don't apply to the fetch.
- `spawnSync` timeout kills git only; a grandchild holding pipes (host ssh without ControlMaster=no) could stretch the wait.

## Answer pages in their own tab: open points (2.64.1, 2026-12-22)
- Closing a thread while a page has unsent answers keeps Submit active and the host accepts it (same in the in-app viewer, older than this change).
- The whole-tab viewer has no link back to the thread (not asked for). Matters only if the installed app captures the link.
- Bun 1.5.0 fails `tests/config.test.js` "config --transcripts"; CI pins 1.3.14, where it passes. Run `npx bun@1.3.14 test` locally.
- The e2e step "sidebar server load" can time out when 6+ browser suites run at once; passes alone.

## Artifact view keys (2.64.1 council, 2026-12-22)
- Astra + Sol: a copied, valid view link serves that artifact's files without a login (≤12 h, one artifact, dies on logout). Accepted design (sandboxed pages can't send cookies), kept. Stricter privacy between colleagues would need a different design for subresources.
- app.e2e context-menu / sidebar steps are timing-flaky and can hold up a release: snooze (right-click while the card changes lane), rail flyout.

## 2026-12-24: long-press needs one check on a real iPhone (2.68.0)
- Threads rows have no ⋯ on phones, so long-press is the only way to their menu there. It was only tested in Chromium touch emulation: hold a row on an iPhone, check that the menu opens (no Safari link preview) and that lifting the finger presses nothing.

## 2.72.0 council: left open (2026-12-25)
- Editing a launch that waits on every repo, then picking the already-checked "When all threads are closed" again, narrows the wait to one repo: it can start early (`LaunchButton.jsx`, reported by one reviewer, not reproduced).
- Phones: two repos with the same name look alike in New thread once picked; the path is only in the footer, which truncates.
- Phones, 200% text: a picked repo's × may overlap the Agent button (from reading the CSS, not reproduced).
- Phones: after picking a search hit, or when a note saves slowly, keyboard focus is lost as the full header folds.
- Agent radios in New thread: arrow keys move focus without changing the pick.
