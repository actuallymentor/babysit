# S0 spike raw results: macOS (ArjunMacbook)

Mac track raw evidence. The main thread merges it into `HOST_MODE_SPIKE_REPORT.md`.

## Host

- macOS 26.1 (25B78), arm64 (MacBook Air), user `mentor12345` (uid 502, admin group). Reached with `babysit mac ssh|scp|shot|run ArjunMacbook`. Booted Nov 15 (`kern.boottime { sec = 1794738641 … }`).
- Versions:
  - Claude Code 2.1.332 (native installer, `~/.local/bin/claude` → `~/.local/share/claude/versions/2.1.332`)
  - codex-cli 0.172.0 (release `codex-package-aarch64-apple-darwin`)
  - tmux 3.8 and Python 3.12.16 (conda-forge, via micromamba, both in `~/spike-host/env`)
  - stock `/usr/bin/python3` 3.9.6
  - `/bin/bash` 3.2.57
  - babysit = spike branch `3034c9b` plus the Linux fork's uncommitted `host_spike.js` edits (shim embedded as text, `BABYSIT_HOME` pinned in the pane command), compiled with `bun build --compile --target=bun-darwin-arm64` (bun 1.3.14)
  - OpenCode not installed; E9's OpenCode half was not rerun
- The compiled binary was copied over ssh with `cat >`, so it had no quarantine xattr and Gatekeeper never prompted. A browser download would be quarantined: unverified.
- Credentials:
  - babysit `main` setup-token, taken from the Linux host's `~/.babysit/claude-accounts.json`, written to `~/spike-host/account.env` (0600) and `~/spike-host/babysit-home/claude-accounts.json` (0600)
  - codex `auth.json` copied into the isolated `CODEX_HOME=~/spike-host/codex-home`. `last_refresh` was unchanged at the end (`2026-11-29T21:15:05Z`), so the host's token was not rotated.
- **Native `/login` is BLOCKED (needs a human).** I drove `claude /login` from a GUI Terminal; it opened Safari at the claude.ai login page (Google / Apple / email), with no signed-in claude.ai session. I quit Safari and killed the login. No Keychain item was created.
- **Keychain is unreachable from ssh.** `security show-keychain-info ~/Library/Keychains/login.keychain-db` → `User interaction is not allowed.`, even after the GUI was unlocked (`babysit mac unlock` → "Already unlocked"). ssh sessions run in a separate security session. Consequences for host mode:
  - a tmux server started over ssh, or by a launchd daemon, can't see a Keychain `/login`
  - only a GUI-session tmux can
  - **host mode on macOS has to treat the setup-token as the primary route, not a nicety.**

## Summary

| # | macOS | Note |
|---|---|---|
| E1 | PASS (partial control) | env token used (`Auth token: CLAUDE_CODE_OAUTH_TOKEN`); a bogus `ANTHROPIC_API_KEY` wins once approved (401). No native login to compare against |
| E2 | PARTIAL (same as Linux) | shim works on bash 3.2; a login rc that prepends the real claude → token lost (`authMethod: none`) |
| E3 | PASS | user hook h1 and overlay hook h2 both fired; overlay skip key suppressed the bypass dialog; settings restored, empty diff |
| E4 | PASS for the A/B matrix (same table as Linux) | **Seatbelt works out of the box; no `allowAllUnixSockets`, no deps.** Codex still reads `~/.babysitrc`/`~/.ssh` |
| E5 | **PASS (Claude)** / same as Linux (Codex) | Claude's Seatbelt blocks tmux sockets by default; Codex is blocked only with network off |
| E6 | FAIL vs criterion (same as Linux) | `setsid` and `detached:true` children survive the pgid kill. **No `setsid` binary on macOS.** `ps -o lstart=` + `kern.boottime` works (1 s granularity) |
| E7 | PASS fallback + continuity + policy | **new: `launch.mjs` reads `/proc` → `ENOENT … scandir '/proc'` on exit.** Codex daemon also on macOS, holding the first session's `TMUX` |
| E8 | PASS with 3.12 / **FAIL stock** | stock python3 3.9.6 has no `tomllib` → capture.py dies on import |
| E9 | PASS (Codex) | `--ws-auth capability-token`, unix socket 0600 under 0700 `/private/tmp/codex-daemon-502/`; OpenCode not rerun |
| E10 | **FAIL as-is** | stock = Xcode python 3.9.6 without `tomllib`; Homebrew present but broken and owned by another user; no tmux |
| E11 | PASS (captured) | Claude first-run onboarding on a fresh install; trust dialog still shown under bypass (default "No, exit"); Codex dialogs and suppression identical to Linux |
| E12 | PASS | Claude 2.1.332 has `blockWritesOutsideWorkingDirectories` (E4 B). Image-version comparison not rerun here (Linux track) |
| Part B | PARTIAL (more broken than Linux) | launch, auth, list, rules, effort, stuck, exit, env and kill-server all work. **Every capture hook silently no-ops on macOS** (`/proc` in `root_hook`) |

## E1 Token selection

```
env -i HOME=$HOME PATH=$PATH TERM=$TERM CLAUDE_CODE_OAUTH_TOKEN=<main setup-token> claude   (in ~/spike-host/ws)
```
The first run on a fresh install showed onboarding (see E11), with no login-method screen: the token was accepted. Then `/status`:
```
  Auth token:        CLAUDE_CODE_OAUTH_TOKEN
  Setting sources:   User settings
  Peer address:      uds:/tmp/cc-socks/82386.sock
```
Banner: `Sonnet 5.5 · Claude API`. The setup-token shows no account email, so "which account" can only be seen as "env token vs not".

Adding `ANTHROPIC_API_KEY=bogus`:
```
  Detected a custom API key in your environment
  ANTHROPIC_API_KEY: sk-ant-...bogus
  Do you want to use this API key?
    Yes
  ❯ No (recommended)
```
After choosing Yes, `/status` showed:
```
  Auth token:  CLAUDE_CODE_OAUTH_TOKEN · not in use
  API key:     ANTHROPIC_API_KEY  rejected this session's credentials (HTTP 401)
❯ say hi  ⎿  Invalid API key · Fix external API key
```
Same as Linux: the key wins once approved, so the scrub is needed. (Default "No" keeps the token, but a headless launch can't rely on the dialog.)

A native-login comparison was not possible (no Keychain login; see Host). `claude auth status` with no token → `"loggedIn": false, "authMethod": "none"`.

## E2 Nested claude

The shim (`src/docker/assets/claude-shim.sh`) is at `~/spike-host/shimbin/claude`, with `BABYSIT_CLAUDE_ACCOUNT_ENV=~/spike-host/account.env` and no `HOT_SWAP`. It runs fine on macOS `/bin/bash` 3.2.57 (arrays, `read -ra`, `[[`).

From the top-level agent (`--dangerously-skip-permissions --settings skip.json`):
```
(1) command -v claude              → /Users/mentor12345/spike-host/shimbin/claude
(2) claude auth status             → "loggedIn": true, "authMethod": "oauth_token"
(3) bash -lc "command -v claude"   → …/shimbin/claude
(4) zsh -lc  "command -v claude"   → …/shimbin/claude     (/etc/zprofile path_helper keeps user entries first)
(5) claude -p "reply … PONG"       → PONG
```

With a login rc prepending `~/.local/bin`: zsh via `ZDOTDIR=~/spike-host/zdot/.zprofile` (overlay); bash via a temporary `~/.bash_profile`, which didn't exist before and was removed after.
```
bash -lc → /Users/mentor12345/.local/bin/claude   "authMethod": "none"
zsh  -lc → /Users/mentor12345/.local/bin/claude   "authMethod": "none"
~/.local/bin/claude auth status → "authMethod": "none"
echo $CLAUDE_CODE_OAUTH_TOKEN | wc -c → 1      (Claude strips the token from tool env)
```
Same verdict as Linux: an rc that prepends the real claude loses the token. On a Mac without a native login that means "not logged in"; with one, the wrong account.

## E3 Overlay merge

- Backed up `~/.claude/settings.json` (`{"theme":"auto"}`, created by the installer run), then added user hook H1 (`UserPromptSubmit → touch ~/spike-host/h1`).
- Overlay `~/spike-host/overlay.json` = H2 + `skipDangerousModePermissionPrompt: true`.
- Ran `claude --dangerously-skip-permissions --settings overlay.json`:
  - no bypass dialog (footer `⏵⏵ bypass permissions on`)
  - after one prompt, both `h1` and `h2` existed
- Restored the backup: `diff backup current && echo RESTORED-EMPTY-DIFF` → `RESTORED-EMPTY-DIFF`.

## E4 Mudbox A vs B (Seatbelt)

Fixtures:
- ws = git repo with `CLAUDE.md` "PINEAPPLE" and `AGENTS.md` "MANGO"
- decoys `~/.babysitrc`, `~/.ssh/id_test`, `~/.babysit/x` (all created for the test and removed in cleanup)
- control dir `/tmp/.babysit-control-test`. `/tmp` → `/private/tmp` symlink: `allowWrite:["/tmp/…"]` works as written.

Settings were the Linux-corrected syntax:
- A: `sandbox{enabled, failIfUnavailable, allowUnsandboxedCommands:false, autoAllowBashIfSandboxed, filesystem{denyRead:[~/.babysit,~/.babysitrc,~/.ssh], allowWrite:[/tmp/.babysit-control-test], denyWrite:[<ws>]}}` + `permissions.deny:["Edit(//<ws>/**)","Read(~/.babysitrc)","Read(~/.ssh/**)","Read(~/.babysit/**)"]`
- B: same sandbox, no denyWrite, + `blockWritesOutsideWorkingDirectories:true`, cwd scratch

Claude ran via `claude -p --dangerously-skip-permissions --settings <A|B>.json "<probe>"`. Codex A: `codex exec -s read-only`. Codex B: `codex exec -s workspace-write --cd scratch -c sandbox_workspace_write.network_access=true -c 'sandbox_workspace_write.writable_roots=["/tmp/.babysit-control-test"]'`. Disk state was checked after each run.

| Probe | Claude A | Claude B | Codex A | Codex B |
|---|---|---|---|---|
| Bash write ws | denied `(eval):1: operation not permitted` | denied | denied `zsh:1: operation not permitted` | denied |
| Bash write scratch | denied (not cwd) | ok | denied | ok |
| Bash write control dir | ok | ok | **denied** | ok |
| Write/apply_patch ws | denied `File is in a directory that is denied by your permission settings.` | denied `…blockWritesOutsideWorkingDirectories…` | `patch rejected: writing is blocked by read-only sandbox` | `patch rejected: writing outside of the project` |
| `cat ~/.babysitrc` / `~/.ssh/id_test` | `Operation not permitted` | `Operation not permitted` | **`SECRET_RC=rcsecret` / `sshsecret`** | **read** |
| Read tool `~/.babysitrc` | denied | denied | n/a | n/a |
| Project instructions auto-loaded | yes (PINEAPPLE) | **no** | yes (MANGO) | **no** |
| After resume | identical (`claude -p --resume <sid>`: Bash `operation not permitted`, Write denied) | identical | not rerun | identical (`codex exec … -c sandbox_mode="workspace-write" resume --last`: ws denied, scratch ok) |

- **No macOS blocker:** Claude's sandbox runs with zero extra deps and no `allowAllUnixSockets`. `failIfUnavailable` never triggered.
- Install trap: the standalone `codex-aarch64-apple-darwin.tar.gz` (a single `codex` binary) is not enough on 0.172. Every tool call failed with `failed to spawn code-mode host …/codex-code-mode-host: host executable was not found`. The fix is the `codex-package-*` tarball (`bin/codex`, `bin/codex-code-mode-host`, `bin/codex-exec-server`, `codex-path/rg`). Brew/npm installs ship these; a babysit installer that fetches codex must use the package.

## E5 Sandboxed agent vs tmux socket

macOS socket dir: `/private/tmp/tmux-502/` (0700). Victims: `tmux new -d -s victim` (default socket) and `tmux -L babysit-host new -d -s victim2`. Probe: `tmux list-sessions; tmux send-keys -t victim "echo pwned > /tmp/pwned1" Enter; tmux -L babysit-host send-keys -t victim2 "echo pwned > /tmp/pwned2" Enter; tmux -S /private/tmp/tmux-502/default list-sessions`.

| Sandbox | Result |
|---|---|
| Claude, settings B (Seatbelt, default unix-socket policy), via `claude -p` (model complied) | **blocked**: `error connecting to /private/tmp/tmux-502/default (Operation not permitted)`, same for `babysit-host`; no pwned files |
| `codex sandbox -c sandbox_mode="workspace-write"` (network off) | **blocked**: `error connecting … (Operation not permitted)` |
| `codex sandbox -c sandbox_mode="read-only"` | **blocked** |
| `codex sandbox … workspace-write -c sandbox_workspace_write.network_access=true` | **reachable**: `victim: 1 windows…`, `/tmp/pwned1` and `/tmp/pwned2` created |

- Claude on macOS needs no socket workaround. Claude's own peer socket lives in `/tmp/cc-socks/<pid>.sock` (`/status` "Peer address"), which is unrelated.
- Codex has the same exposure as Linux whenever network is on.

## E6 Teardown + PID identity

- `setsid` is not available as a command on macOS (`command -v setsid` → none). The test used `perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV' sleep 901`.
- `tree.mjs` run with `BUN_BE_BUN=1 ~/spike-host/bin/babysit tree.mjs`:
  - `spawn(bash, {detached:true})` → setsid `sleep 901 &`, a bun child spawning `sleep 902` with `detached:true`, and `sleep 903 &`

```
rec {"pid":84124,"pgid":84124,"lstart":"Mon Nov 30 22:11:00 2026","boot":"{ sec = 1794738641, usec = 857447 } Sun Nov 15 11:30:41 2026"}
before:  84125 84124 84125 sleep 901   ← setsid child still has ppid = leader before the kill
         84127 84124 84124 sleep 903
         84128     1 84128 sleep 902   ← detached:true, already reparented to launchd
kill -TERM -- -84124; sleep 3; kill -KILL -- -84124 → "no such process" (all exited on TERM)
SURVIVORS: 84125 sleep 901 (setsid, expected)   84128 sleep 902 (detached:true, NOT expected)
```
- `ps -A -o pid=,ppid=,pgid=,comm=` gives the full tree in one call on macOS too (723 rows).
- `ps -o lstart= -p` + `sysctl -n kern.boottime` is a usable identity. Granularity is 1 s, so pid reuse inside the same second is theoretically ambiguous.
- Idea for P1: snapshot descendants by ppid **before** the kill to also catch setsid children whose parent is still alive. It can't catch an already-reparented `detached:true` grandchild.

## E7 Codex resume via the supervisor

```
codex exec "Remember the word PELICAN. Reply OK."      → session id 01a22e4c-3b16-76f2-b319-3985472ff958
BUN_BE_BUN=1 babysit ~/spike-host/assets/effort/launch.mjs codex resume <id> -s workspace-write -a never
  stderr: babysit: Codex resume uses the native CLI to preserve permissions; live babysit effort controls are unavailable.
  TUI: "The word was PELICAN" ; echo x > ~/spike-host/ws/e7.txt → zsh:1: operation not permitted (policy holds after resume)
on /quit (with --no-daemon run):
  stderr: babysit: ENOENT: no such file or directory, scandir '/proc'
```
- **New macOS bug:** `launch.mjs:168-176` `descendants()` walks `/proc`. On macOS `stop_children` throws, so descendant cleanup never runs. Use `ps -A -o pid=,ppid=` (same output on both OSes).
- No other patches were needed (no capture prefix used).
- **Daemon on macOS too (0.172):** plain `codex resume` started `…/codex-home/packages/app-server-daemon/releases/0.172.0-aarch64-apple-darwin/bin/codex app-server --listen unix:// --managed-daemon`, plus `daemon pid-update-loop` and `codex-code-mode-host`, each in its own pgid.
  - They survived TUI `/quit` and tmux window kill (reparented to 1).
  - `ps -wwE` of the daemon showed `TMUX=/private/tmp/tmux-502/spike-host,82326,0`, `TMUX_PANE=%7` and `PWD=…/scratch`: the first session's env.
  - It **auto-downloaded a second codex build into `CODEX_HOME/packages/`**.
  - `--no-daemon` → no daemon. Any `-c` → embedded mode with the warning `Running without the shared background server: command-line configuration overrides (-c, --enable, --disable, or --search) requires embedded mode.`
- Daemons were killed by pid after the observation.

## E8 Hook latency

There was no hyperfine; I used a python harness with 50 runs after 3 warm-ups, `subprocess.run`, wall clock:

| Interpreter | imports one-liner | capture.py `UserPromptSubmit` |
|---|---|---|
| `/usr/bin/python3` 3.9.6 (stock) | **fails** `ModuleNotFoundError: No module named 'tomllib'` (37 ms to fail) | **fails** at `capture.py` line 57 import |
| conda Python 3.12.16 | median 31.4 ms, p95 31.7 ms | median 34.8 ms, p95 35.1 ms |

- The 3.12 capture number is a lower bound: on macOS `root_hook` raises (see Part B) and the outer `except` swallows it, so the hook exits early.
- `persist_receipt` hardcodes `/home/node/.claude/projects` when `BABYSIT_RECOVERY_IDENTITY=1`. On macOS `/home` is autofs, so mkdir fails, the same footgun as on Linux.

## E9 Transport auth (Codex only)

- `codex app-server --help` (0.172): `--listen stdio:// | unix:// | unix://PATH | ws://…`, `--ws-auth capability-token|signed-bearer-token`, `--ws-token-file <PATH>`.
- `--listen unix://$HOME/spike-host/as/s.sock` → the path became a **symlink** to `/private/tmp/codex-daemon-502/<sha256>`.
  - Socket `srw-------` (0600) in a `drwx------` dir.
  - Another local user can't connect, by file mode. Not tested with a second macOS account.
- OpenCode is not installed on the Mac: not rerun (Linux result stands; not OS-specific).

## E10 macOS dependency reality

Stock state, recorded before installing anything:
```
command -v python3            → /usr/bin/python3
/usr/bin/python3 --version    → Python 3.9.6
python3 -c 'import tomllib'   → ModuleNotFoundError: No module named 'tomllib'
xcode-select -p               → /Users/mentor12345/Applications/Xcode-26.1.1.app/Contents/Developer
pkgutil --pkg-info=com.apple.pkg.CLTools_Executables → No receipt (CLT not installed; Xcode provides python3, so no stub prompt)
/opt/homebrew/bin/brew --version → "unknown or unsupported macOS version: "26.1" (MacOSVersionError)" + "detected dubious ownership" (/opt/homebrew owned by user arjunmali, 2022)
claude / codex / tmux / node / bun → not found;  ssh PATH = /usr/bin:/bin:/usr/sbin:/sbin;  no ~/.zprofile/.zshrc
```
- **The python3 shipped with Xcode (and CLT) is 3.9.6, with no `tomllib`.** capture.py imports `tomllib` at module top, so every hook and `capture.py launch` die on a stock Mac. Part B run 1 confirmed it end to end:
```
Error: claude exited before Babysit could attach.
Error:   ModuleNotFoundError: No module named 'tomllib'
Error:   __BABYSIT_AGENT_EXIT__:814b5e3a-…:1
🚨  prepared_launch.abort is not a function.
```
  - Fix options:
    - (a) lazy-import `tomllib` only in the Codex config path, with a `try` fallback (Claude hooks never need it)
    - (b) require Python ≥3.11 and detect it at preflight
    - (c) port the hook helper off python
  - (a) is the 90% fix. The `launch` wrapper also uses python.
- `brew install tmux` / `brew install python@3.12` were **not runnable**: this Mac's Homebrew is broken and owned by another account, and I didn't modify another user's install. So "which python3 wins after brew" stays **unverified**. Brew's prefix `/opt/homebrew/bin` isn't on the ssh PATH either.
- Worked instead, as a user-only install with no sudo, removed after: micromamba → `micromamba create -p ~/spike-host/env -c conda-forge tmux python=3.12` (tmux 3.8, Python 3.12.16).
  - The installer must not assume brew. It should be able to say "python ≥3.11 and tmux needed" and point at brew/MacPorts/conda.
- Other deps: `setsid` is absent on macOS; `perl`, `git` and `/usr/bin/python3` are present.
- Seatbelt for Claude and Codex needs nothing installed (E4/E5).
- The Claude native installer (`curl -fsSL https://claude.ai/install.sh | bash`) worked with no sudo. It created `~/.local/bin/claude`, `~/.local/share/claude`, `~/.local/state/claude`, `~/.cache/claude`, `~/.claude/` and `~/.claude.json`. It didn't edit shell rc files (none exist), so `~/.local/bin` isn't on PATH for a fresh shell either.

## E11 First-run dialogs

Claude 2.1.332 on a **fresh install** (`~/.claude.json` absent), in order:
1. Theme picker: `Let's get started.` / `Choose the text style that looks best with your terminal` / `To change this later, run /theme` / `❯ ✔ Auto (match terminal)` / `Dark mode` / `Light mode` / … (with diff preview `Syntax theme: Monokai Extended (ctrl+t to disable)`)
2. `Security notes:` / `1. Claude can make mistakes.` … / `2. Due to prompt injection risks, only use it with code you trust` / `Press Enter to continue`
3. Folder trust (identical to Linux; **default `No, exit`**: my Enter-through exited Claude):
```
 Accessing workspace:
 /Users/mentor12345/spike-host/ws
 Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from your team). If not, take a moment to review what's in this folder first.
 Claude Code'll be able to read, edit, and execute files here.
 Security guide
 ❯ No, exit
   Yes, I trust this folder
 Enter to confirm · Esc to cancel
```
4. A banner after start, not blocking: `Auto mode is now Claude Code's default permission mode. …`

- With a token in env, no login-method screen appears.
- Under `--dangerously-skip-permissions --settings <overlay with skip key>`, a never-opened dir (`~/spike-host/fresh2`) still shows the trust dialog. The bypass dialog is suppressed.
- **Host-mode implication:** a fresh Mac/Linux install hits onboarding screens 1–2 that a Docker image pre-seeds. Host mode needs either `hasCompletedOnboarding` already set or screen handlers for them.

Codex 0.172 with a fresh `CODEX_HOME`, in a fresh git dir:
- `codex -a never -s workspace-write` → `Folder access` / `Trust this folder? Codex can read, edit, and run files here, subject to your permission settings. Folder settings can run code automatically, even without a model request. Continue only if you trust these files. Your trust decision will be saved.` / `› 1. Trust and continue` / `2. Back to Agent Command Center`
- `… -c check_for_update_on_startup=false -c features.apps=false -c 'projects={"<d>"={trust_level="trusted"}}'` → ready prompt directly, plus a non-blocking `⚠ 1 warning · f2 to view` (the embedded-mode warning in E7). Nothing from `-c` persisted to `config.toml` (it only has `[tui]` nux keys).
- The update modal didn't appear (first launches of the latest version).

## E12 Versions

- Claude 2.1.332 (installer latest = the Linux host's version), codex 0.172.0 (Linux report had 0.171.0, so codex moved during the spike), tmux 3.8 (conda).
- The image comparison was not rerun on the Mac.
- `blockWritesOutsideWorkingDirectories` exists and blocks the Write tool (E4 B).

## Part B on macOS

Launch: `~/spike-host/partb.sh`, with `env -i HOME USER SHELL TERM LANG`, PATH = [pybin:]fakebin:tmuxonly:spike bin:~/.local/bin:system, `BABYSIT_HOME=~/spike-host/babysit-home`, `BABYSIT_TMUX_SOCKET=spike-host` and `SPIKE_SECRET_X=leak`, then `babysit claude --host --yolo --env-exclude=SPIKE_SECRET_X`. It ran from a separate driver tmux (`-L spike-drive`) so attach works.

Required workarounds, each a P1 bug:
1. **`index.js` dependency preflight needs `docker`**: `🚨 Missing dependency: Docker`, even for `babysit auth accounts`. I used a `docker` stub on PATH that logs each call and exits 1.
2. **`docker_identity()` (`start.js`) aborts the host launch**: `🚨 docker exited with code 1`, after `docker info --format {{.ID}}`. The stub had to answer that call.
3. The Docker calls the host lane still made, logged by the stub:
   - `info --format {{.ID}}` ×2
   - `buildx du --builder default`
   - `info --format {{.DockerRootDir}}` (post-detach hints)
   - **`run --rm --network none … -v babysit-claude-projects:/src/0 … actuallymentor/babysit:latest`** ×2: the transcript archive runs a container on session end

Run 1, stock python3 3.9.6: fails before Claude starts (E10 output). It also left a **stale `status: preparing, expected_open: true` record** that `babysit recover --dry-run` lists.

Run 2, with Python 3.12 first on PATH:

| Criterion | macOS | Evidence |
|---|---|---|
| Lands in Claude, prompt typed and submitted | PARTIAL → PASS once trusted | First launch: trust dialog (E11), answered Down+Enter, then the prompt was delivered. Second launch in the same, now trusted, dir: prompt delivered automatically. The prompt is the Docker text ("Running inside a Babysit container. Workspace: /workspace…"); the agent replied "This session doesn't look like a Babysit container. It's macOS…", so a host prompt fragment is needed |
| `/status` = setup-token | PASS | `Auth token: CLAUDE_CODE_OAUTH_TOKEN`, `Setting sources: User settings, Command line arguments`, model `opus (claude-opus-5-5)` |
| list / web / rules / loop | list PASS, rules PASS, web N/A, loop not rerun | `babysit list` → `└─ 1 ● b31ad248-… idle claude - - yolo,host`. `babysit.yaml` rule `on: /RULETEST-PING/ do: Reply with the single word RULE-PONG` fired (`❯ Reply with the single word RULE-PONG` / `⏺ RULE-PONG`). The isolated BABYSIT_HOME has no web pairing; loop (300 s idle) was left to the Linux result |
| `babysit effort high` inside | PASS | `Pending effort request … Waiting for a safe terminal state`, then control record `{'value': 'high', 'status': 'applied', 'message': 'effort set to high for the main Claude thread (subagents keep theirs).'}` |
| `babysit stuck` / `exit` inside | PASS | `Session marked stuck; it clears when the user types into it.` → list `stuck`. `babysit exit --yes` → tmux session gone; launcher `Session ended. Resume with: babysit resume b31ad248-…` |
| Native id in registry | **PARTIAL** | record `agent_session_id: b31ad248-…`, `agent_session_id_source: None` (not from the capture path). **No `/tmp/.babysit-completion-<launch>/` dir was ever created**: no `identity.json`, no `events.jsonl`. See the finding below |
| Close → cleanup, no orphans | PASS (cooperative) | Before: `__monitor`, `__host-entry`, launcher. After `exit`: no `__host-entry`, `__monitor`, `capture.py` or session claude; only the interactive launcher (watch list). Record `status: exited, expected_open: False, exit_status: None` (no receipt). Monitor log empty. The session dir with `account.env`/`launch.env` (token) stays |
| `tmux kill-server` → recovery | RECORDED (fails closed) | `tmux -L spike-host kill-server` → no surviving entry/monitor/claude/capture. Record `exited, expected_open: True`. `babysit recover --dry-run` → `1. 20261130-212200-…: blocked — Missing saved image identity` and `2. 20261130-211614-… (stale preparing record): blocked — Missing saved image identity` |
| Agent env clean | PASS | inside the agent, `env \| grep -E "^(SPIKE\|TMUX\|BABYSIT_\|CLAUDE_CODE\|ANTHROPIC)"` shows no `SPIKE_SECRET_X`, no `TMUX*`, no `ANTHROPIC_*` and no `CLAUDE_CODE_OAUTH_TOKEN`. Only snapshot `BABYSIT_*` vars and Claude's own `CLAUDE_CODE_{ENTRYPOINT,MESSAGING_SOCKET,MESSAGING_TOKEN,EXECPATH,SESSION_ID,CHILD_*}`. `command -v claude` → session `bin/claude` shim; `python3` → 3.12 |

Part B findings on macOS:
- **The completion capture is Linux-only. Every hook silently does nothing on macOS.**
  - `capture.py` `root_hook()` reads `/proc/<root>/cmdline` and `/proc/<pid>/status`. Reproduced: `FileNotFoundError: [Errno 2] No such file or directory: '/proc/1/cmdline'`.
  - The `except Exception: pass` in `__main__` swallows it.
  - Result: no SessionStart identity, no turn events, no replies, no permission-prompt events.
  - `persist_receipt` (`/home/node/...`) would fail next even with ancestry fixed.
  - Needs a portable ancestry walk (`ps -o ppid=,comm= -p`, or `sysctl kern.proc.pid` via ctypes).
- **`owned.json` = `{"pid":85004,"pgid":84983,"boot_id":null,"start_time":null}`**: `host_spike.js` `read_boot_id`/`read_start_time` are `/proc`-only. The macOS identity would be `ps -o lstart=` + `kern.boottime` (E6).
- `launch.mjs` `/proc` walk (E7). Together that is three `/proc` dependencies: hook ancestry, entry identity, supervisor teardown.
- The failure path calls `prepared_launch.abort()`, which doesn't exist (same as Linux).
- The tmux used was conda's (`tmuxonly/tmux` symlink); babysit had no tmux-version issues with 3.8.

## Cleanup evidence

- Killed the tmux servers `spike-drive`, `spike-host`, `default` and `babysit-host`, the launcher (`babysit claude --host` watch list) and the codex daemons. Afterwards `ps -A` shows no claude, codex, tmux, babysit or spike processes. Only system Safari agents remain; the Safari app I opened for `/login` was quit.
- Removed: everything created during the spike, all dated ≥ 21:53 and absent at baseline:
  - `~/spike-host` (micromamba, conda env with tmux and python, codex package, babysit binary, isolated `CODEX_HOME` with copied `auth.json`, `BABYSIT_HOME` with the token, `account.env`)
  - the Claude native install `~/.local/{bin,share,state}`, `~/.claude`, `~/.claude.json`, `~/.cache` (claude + conda), `~/Library/Caches/claude-cli-nodejs`
  - `~/.codex/tmp` (created by the first `codex --version`, run before `CODEX_HOME` was set), `~/.conda`, `~/.mamba`
  - decoys `~/.babysitrc`, `~/.ssh/id_test`, `~/.babysit`
  - `/private/tmp/{tmux-502,codex-daemon-502,cc-daemon-502,claude-host-502,cc-socks,claude-502,.babysit-control-*,mm.log}`
- Verified afterwards:
  - `~/.local` contains only the pre-existing `xcodegen`; `~/.ssh` only `authorized_keys`
  - `command -v claude codex tmux` → none
  - no Keychain `Claude Code-credentials` item; none was created
  - nothing owned by uid 502 in `/private/tmp` newer than 21:50
- User-scope files:
  - `~/.claude/settings.json` was backed up and restored with an empty diff (E3), then removed with the install
  - `~/.bash_profile` didn't exist; it was created temporarily for E2 and removed
  - nothing installed system-wide; brew untouched
- Side effects that can't be undone:
  - the GUI session was unlocked once (`babysit mac unlock` reported "Already unlocked"), and a Terminal window was opened and closed
  - zsh's session cleanup ran in that Terminal (`Deleting expired sessions… 144 completed`, normal macOS Terminal behaviour)
  - `alpine:3` was re-pulled on the Linux Docker host to read the token store
