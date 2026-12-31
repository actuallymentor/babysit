# babysit

Durable Docker + tmux sessions for coding agents. Detach, resume, recover; automate terminal responses with YAML rules.

Supports [Claude](https://docs.anthropic.com/en/docs/claude-code), [Codex](https://github.com/openai/codex), [OpenCode](https://github.com/anomalyco/opencode), [Antigravity](https://antigravity.google) (`agy`).

## Quick start

<p align="center"><img src="docs/screenshots/web-inbox.png" alt="Babysit web app: compact sidebar with Needs you, threads and loops; the Board on the right" width="900"></p>

**1 · Install.** Needs macOS/Linux, Docker, tmux, Git (+ rsync on Linux). Goes to `~/.local/bin`, no sudo.

```bash
curl -fsSL https://raw.githubusercontent.com/actuallymentor/babysit/main/scripts/install.sh | bash
```

**2 · Launch.** Run `babysit` in a repo and pick agent, mode and switches, or skip the menu with flags.

<p align="center"><img src="docs/screenshots/launcher.png" alt="babysit launcher: agent, name, Docker, Devices, YOLO, Clone, Loop, mode" width="640"></p>

```bash
babysit                                  # Interactive launcher
babysit claude --yolo                    # Straight in, no permission prompts
babysit codex --clone --name "feature 1" # Work on a copy, original stays untouched
babysit codex --sandbox --loop           # Throwaway container, keeps going on idle
babysit agy --yolo                       # Antigravity (`antigravity` works too)
```

**3 · Walk away.** `Ctrl+B d` detaches; the agent keeps working and babysit answers its dialogs, nudges stalls and, with `babysit recover init`, brings sessions back after a reboot (Ubuntu).

```bash
babysit watch        # Live list of every session
babysit open         # Reattach
babysit --help       # Everything else; babysit help <command> per command
```

**4 · Optional: the web app.** Every session becomes a thread you can triage from desktop or phone. Loops get their own section and only reach **Needs you** when they're blocked.

```bash
babysit web init                 # Bridge + dispatcher, prints the login token
babysit web roots add ~/dev      # Let the web launch sessions here
BABYSIT_WEB_UID="$(id -u)" BABYSIT_WEB_GID="$(id -g)" \
docker compose -f examples/compose.web.local.yml up --build -d   # → http://127.0.0.1:3000
```

<p align="center">
  <img src="docs/screenshots/web-thread.png" alt="Thread view: turn cards, plan progress, queued follow-ups" width="640">
  <img src="docs/screenshots/web-phone.png" alt="Phone: Board and thread view" width="250">
</p>

More: [Web app](#web-app) · [Flags](#flags) · [Supervision](#supervision) · [Configuration](#configuration--storage)

Defaults: Codex picks its own newest model, or `model` from `~/.codex/config.toml` (no pin) / `medium`; Claude `default` / `medium` (`--model best` = Fable, smaller weekly cap). Unknown flags pass through to the agent (`babysit claude --model sonnet --effort high`); explicit flags win.

### Launcher

| Input | Action |
|---|---|
| ↑/↓ | Navigate rows |
| ←/→ | Agent, Mode, DNS, Claude account |
| Type | Name, ports (`5173, 3000:80`), log, agent args |
| Space | Toggle Docker, Devices, YOLO, Clone, Loop; open Advanced |
| Enter / Esc | Launch / cancel |

Mode: Regular → Sandbox → Mudbox (Clone forces Regular). Agent, mode and switches persist per workspace; names and Advanced values don't. Needs a TTY; use explicit commands in scripts.

## Flags

| Flag | Effect |
|---|---|
| _(none)_ | Read-write workspace mount |
| `--yolo` | Maximum autonomy: skip agent permission prompts, `AGENT_AUTONOMY_MODE=yolo` |
| `--docker` | Mount the host Docker socket (controls the host daemon, even in sandbox) |
| `--adb` | Android adb with a key shared by every session (network devices only) |
| `--ios` | iOS 16 devices via WebDriverAgent, pairing shared by every session (network only) |
| `--mac` | Remote Macs (SSH + Screen Sharing); credentials from babysit mac add reach only these sessions |
| `--windows` | Remote Windows PCs (SSH + Remote Desktop); credentials from babysit windows add reach only these sessions |
| `--devices` | Every device kind: --adb, --ios, --mac and --windows |
| `--clone` | Work in a durable copy; the original stays reachable at `/original` (read-only for Babysit Web colleagues) |
| `--loop` | When idle, type `./LOOP.md`, `~/.agents/LOOP.md`, or "Keep going" |
| `--sandbox` | No workspace mount; the container and its files are thrown away |
| `--mudbox` | Read-only workspace mount |
| `--ignore-host-agents-md` | Leave out host instructions, skills, preferences, and `~/.babysitrc` setup; keep credentials |
| `--read-transcripts` | Mount every Babysit transcript, local archive and remote share, read-only at /transcripts |
| `--host` | Experimental, Linux; Claude, Codex: run the agent on this machine, no container (no docker, devices or ports; sandbox/mudbox: guard rails, not isolation) |
| `--yes` | Skip clone safety and `--config DIR/` confirmation prompts; with "audit", apply required fixes |
| `--name NAME` | Human-readable session name (shown in babysit list, usable with open) |
| `--config FILE` | Use FILE instead of `./babysit.yaml`; kept on resume and in clones |
| `--port PORT` | Publish host PORT to the same container port; repeatable |
| `--port H:C` | Publish host port H to container port C |
| `--log[=PATH]` | Append raw tmux output to PATH (default `.YYYY_MM_DD_HH_MM.babysit.log`) |
| `--account NAME` | Claude, Codex, Antigravity: start on this subscription; default is the first in your order with room |
| `--dns PRESET` | Container DNS: cf-malware (default; Cloudflare 1.1.1.2, malware blocked), cf-general, google, or host |
| `--env-exclude KEYS` | Keep these `~/.babysitrc` variables out of the session (comma list, empty passes all); default: groups marked `default: false` |
| `--mounts NAMES` | Bind these named host mounts (babysit mounts; comma list, empty for none); resume and fork keep the session's |

DNS presets: `cf-malware` 1.1.1.2/1.0.0.2 (default), `cf-general` 1.1.1.1/1.0.0.1, `google` 8.8.8.8/8.8.4.4, `host` = Docker's default (the host's resolvers). Kept on resume/restart/recover and in forks; also under Advanced in the web's new-thread and restart sheets. Not for `--host`.

Flags combine. `--clone` excludes `--sandbox`/`--mudbox`. `--docker` weakens isolation (host daemon control, even in sandbox).

- `--yolo` on Claude also accepts blocking prompts whose default is yes (e.g. rm checks); never model swaps or billing
  - Answered by Claude's own permission hook; read off the screen (after 4 s) with your own permission rules or guard hooks, or on `--host --sandbox`
- `--adb` / `--ios` / `--mac` / `--windows`: see [Android devices](#android-devices---adb), [iOS devices](#ios-devices---ios), [Remote Macs](#remote-macs---mac), [Remote Windows PCs](#remote-windows-pcs---windows)
- `--config FILE`: opens the launch menu prefilled from its `launch:`; relative `do: ./X.md` paths resolve beside FILE

### Clone

- Git repo root: first fast-forwards the checked-out branch from its upstream (a GitHub remote the host can't reach over ssh is asked over https with the host's `GH_TOKEN` / `gh` login; best effort: if that can't be done cleanly it warns, leaves the source untouched and clones local history), then `git clone` of committed state (all refs), plus untracked/ignored paths matching `carry`. Dependencies and build output not copied
- Plain folders, subdirectories, LFS/git-crypt repos, `mode: copy`: working-tree copy minus `exclude`
- Unreadable paths you own: listed with the `chmod` fix; `y` or `--yes` applies it

```yaml
config:
    clone:
        mode: git            # git | copy
        carry: ['.env', '.env.*', '.notes', 'babysit.yaml']
        changes: false       # true: carry uncommitted edits
        depth: null          # N: shallow
        exclude: ['node_modules']   # copy mode
```

### Named mounts

Host folders (e.g. a Samba/NFS share already mounted on the host) offered to sessions by name.

```bash
babysit mounts add nas /mnt/nas                  # → /mnt/nas in the container
babysit mounts add media /srv/media /data --read-only
babysit mounts                                   # list, with why any can't bind right now
babysit mounts remove nas
babysit claude --mounts nas,media                # or the chips in the web's New thread / Restart sheets
```

- Defined **on the host only**: stored as `mounts:` in `~/.babysitrc.yaml` (hand-editable), which no container sees. `babysit mounts add|remove` refuses inside a session; a project `babysit.yaml` `mounts:` is ignored. Launches and the web only pick names
- Source: an existing folder, stored as its realpath; never `/`, nor anything holding (or inside) `~/.babysit`, `~/.babysitrc(.yaml)`, the web bridge, Babysit's own code or a Docker socket, nor a folder inside a writable session workspace, a writable named mount a session still holds, or `~/.agents` (an agent there could swap it for a symlink). Sources and targets may not overlap. Target: default `/mnt/NAME`; not under `/workspace`, `/home`, `/etc`, `/usr` or other system paths
- Every start re-checks: the source still resolves to itself (a symlink swapped in is refused), and a source on a share (`mountpoint`, recorded by `add`) is still mounted, so an unmounted share never binds the empty local folder. Checked again right before `docker create`
- Resume, restart, recovery and forks ask for the same names again; one that can't bind now is skipped with a warning and comes back once it can; a removed one is forgotten. An explicit pick that can't bind refuses the start (a web restart refuses before closing)
- `--mudbox` binds them read-only; moving into `--sandbox` (fork or restart) leaves them behind unless `--mounts` asks. Never from a nested launch, `--host`, a remote Docker daemon (`DOCKER_HOST` or context), or a workspace that holds Babysit's config or state (e.g. launched from `~`)
- Thread messages: a session may only message one whose folders it also binds (same folder identity: path + device/inode), writable where the target's are. A share remounted since may need both restarted
- Scope: this keeps agents from defining mounts. A `--docker` session has the host Docker socket and can bind anything regardless
- Change them on a running session with the web's Restart sheet, or exit and `babysit resume ID --mounts …`

```yaml
mounts:
    nas: /mnt/nas                       # shorthand
    media: { source: /srv/media, target: /data, readonly: true, mountpoint: /srv/media }
```

A share remounted while a session runs is not visible inside it until a restart.

### Host mode (experimental)

`babysit claude --host` / `babysit codex --host` runs the agent directly on this machine (Linux only) inside babysit's tmux: no container, no isolation, your real home and tools. Monitor, rules, loop, list/web, `babysit effort|stuck|exit`, resume and recovery work as in Docker.

- Claude credentials: babysit's setup-token (or a babysit-configured API/Bedrock/Vertex route), never Claude's own `/login`. A competing route in Claude `settings.json` (user or project) refuses the launch (Codex sessions: warns, it only reaches nested claude). Nested `claude` in any shell keeps the session's account
- Codex credentials: your own `${CODEX_HOME:-~/.codex}/auth.json`, used in place (or `CODEX_API_KEY`/`OPENAI_API_KEY`); none → launch asks, recovery skips
- Needs `tmux`, `git`, `python3` (≥3.9 Claude, ≥3.11 Codex) and the agent CLI on PATH (Codex: ≥0.171, `--no-daemon` + `--ws-token-sha256`; `claude` optional, for nested claude and the watchdog judge). No Docker needed: on a Docker-less box `list`/`watch`/`open` and resuming host sessions (numbered, YAML `host: true`) work; a Docker session there fails with "Docker not found … or run with --host"
- Resume needs a native id (`babysit codex resume <uuid>`): `--continue`, `resume --last`, bare `resume`/`fork` (picker) are refused, since `~/.claude`/`~/.codex` are shared
- Per-session files: `~/.babysit/sessions/<id>/` (0700; token and env snapshot removed at session end), `${XDG_STATE_HOME:-~/.local/state}/babysit/run/<id>/` (shims, hooks)
- Teardown stops the pane's systemd scope (tmux ≥3.5 with systemd), so detached children end too. Boot-recovered sessions have none: they get their own `systemd-run --user --scope` when the user manager runs (`loginctl enable-linger`), else only the process group (the pane warns)
- `--mudbox` / `--sandbox` (Claude, Codex; not OpenCode): the agent works in `${XDG_STATE_HOME:-~/.local/state}/babysit/sandboxes/<thread>` (emptied at every launch, removed at close) under its own OS sandbox (bubblewrap; Claude also needs `socat`). **Guard rails, not isolation**: writes outside the scratch fail and known secrets are hidden, but it runs as you and reads most of your machine. Mudbox reads the project read-only by absolute path (its CLAUDE.md/AGENTS.md aren't auto-loaded; the prompt says to read them). Readiness (deps, settings, probe) is checked at every launch; agent args are allowlisted. Nested `claude` is unavailable. Claude's trust dialog for that scratch dir (only that path) is answered for you. Sandbox can't be resumed, restarted or recovered; mudbox can. Codex runs its native TUI here (a `--remote` TUI drops permission profiles), so live `babysit effort` is unavailable
- Codex host sessions run with `--no-daemon` (no shared app-server daemon) and an authenticated effort server; restricted Codex uses a babysit permission profile (network off, secrets denied) and refuses enabled MCP servers. Codex itself updates its notice counters in your `config.toml`
- Fork: same agent, same workspace (`babysit fork <n>`, native `--fork-session` / `codex fork`). Clone, mudbox/sandbox and cross-agent forks are refused on host
- Archive mirrors only the session's own transcripts (Claude jsonl + subagents, Codex rollout + descendants); the native stores keep everything, sandbox conversations included
- `babysit recover init` needs Docker only when Docker sessions are recoverable
- Not yet: OpenCode, devices, ports, `--docker`; the web can't launch host sessions; the watchdog judge on host is the real `claude` only (no Codex judge)

## Sessions

Status: `running` (foreground work), `waiting` (background shells/subagents), `idle`. Idle rules, loops and yaml `idle` queue steps don't fire while waiting; queued messages and answers do, once the agent reports its turn ended (or an unfinished turn's screen sits still for 2 minutes). Agents that report no turns: they wait too.

| Command | Effect |
|---|---|
| `babysit init [file.yaml]` | Write a default config, then open the launch menu to fill `launch:` |
| `babysit init --global` | Write `~/.babysitrc.yaml`, the global layer; asks Y/n before overwriting |
| `babysit --config DIR/ [--yes]` | Start every `DIR/*.yaml` detached; see [Directory launch](#directory-launch) |
| `babysit audit --config FILE\|DIR/` | Fix yaml for `--config DIR/`; see [Audit](#audit) |
| `babysit clean --config FILE\|DIR/ [--dry-run]` | Strip comment lines and blanks; see [Clean](#clean) |
| `babysit list [--all]` | Sessions as a tree: status, CPU/MEM, flags. Blue ● = turn finished, grey ● = idle >24h. `--all` adds IDs, tmux names |
| `babysit watch [--usage\|--all] [--interactive]` | Live `list` + usage, newest-opened first; idle >24h in a condensed list. In a terminal (or with `--interactive`): ↑/↓ + enter or a number opens, space marks read, `e` idle, `f` freeze, `r`/`rr` restart, `i` titles, `?` help |
| `babysit fork <n\|id> [agent] [flags]` | Continue a session in a new one; see [Fork](#fork) |
| `babysit open [id\|name\|number]` | Attach; shell `cd`s to the session's base dir (needs `eval "$(babysit shell-init)"` in your rc) |
| `babysit shell-init [bash\|zsh\|fish]` | Print the shell function behind `open`, the `sit` short name and tab completion. Fish: `babysit shell-init fish \| source` |
| `babysit resume [--all] [-n N]` | Workspace history, newest 10 (`-n N` rows, `--all` workspaces) |
| `babysit resume <id\|number> [flags]` | Restore a saved session (`babysit <agent> resume …` must match its agent) |
| `babysit close <n\|id>...` | Close and retire from recovery; numbers resolve before the first close |
| `babysit restart <n\|id\|all>... [--force] [--detach] [--continue] [--account NAME]` | Close gracefully, resume on the current image. Needs an idle/waiting agent and captured session id (`--force` overrides). Claude moves to the account with most headroom. A single restart in a terminal opens the launch menu prefilled with the session's switches, to add or drop e.g. `--docker`/`--devices` |
| `babysit freeze <n\|id\|all>...` / `unfreeze` | `docker pause` in place; host only. Ends at reboot; `close` unpauses |
| `babysit archive [<n\|id>...] [--yes]` | Sink sessions to the bottom of the list (they keep running). No selectors: offers every grey-dot session. `open` un-archives |
| `babysit prune [--list]` | Show reclaimable space; interactively prune Babysit's unused Docker images/containers, build cache unused for 72 hours ([configurable](#docker-build-cache)) and managed clones |
| `babysit doctor --auth [agent] [--refresh]` | Real auth check (one prompt per agent); `--refresh` bypasses the 12h cache |
| `babysit auth [status]` | Cached auth ages, checker state |
| `babysit auth check [agent] [--force]` | Run the checker now |
| `babysit auth accounts [remove NAME]` | Claude subscriptions; see [Claude accounts](#claude-accounts) |
| `babysit auth init [--remove] [--no-linger]` | Install/remove the 10-min checker (systemd user timer / launchd) |
| `babysit config` | Effective paths, image, defaults, web/recovery status |
| `babysit mode` | `container` inside a container session, `host` otherwise (`--host` sessions too) |
| `babysit update [--auto]` | Update Babysit, agent tools, image, web container; restarts the web dispatcher on a new binary. `~/.agents` on GitHub falls back to https with `GH_TOKEN`/`gh` when its remote refuses. Runs hourly in the background by default; `--auto` turns that on or off. Also in Babysit Web: Settings › System › **Update Babysit** (admin) |

Numbers refer to the listing of the command they're used with: `open`/`close`/`archive` → `babysit list`; `resume N` → `babysit resume` (`resume N --all` for `resume --all` rows); `recover N` → `babysit recover --dry-run`. Re-list after changes, or use IDs.

### Login

- Launch makes no model call: it checks the agent's staged login locally and asks only when there's nothing to log in with. Every installed agent still gets credentials, so nested `claude`/`codex` work
- `babysit auth init` once → 10-min checker (`babysit config` shows state). `doctor --auth` does a real probe
- GitHub (containers): host `gh` login or `GH_TOKEN` staged in; `git@github.com:` remotes go over HTTPS via `gh` (system git config). Keep SSH with a remote like `ssh://git@github.com:22/OWNER/REPO.git`
- Antigravity (Docker only, no `--host`): run `agy` once on the host to sign in. Host Google login (Keychain/Secret Service `gemini`/`antigravity`, else `~/.gemini/antigravity-cli/antigravity-oauth-token`) is staged as its file-backed token; `GEMINI_API_KEY` without a Google login switches it to the Gemini API route (a token the session volume still holds counts as a login). The token is never archived
- OpenCode borrows the Codex ChatGPT login (access token only, never written to host OpenCode `auth.json`) and then prefers it over OpenRouter; its own `openai` login wins

**Claude** in containers runs only on a one-year setup-token (host `/login` is never copied, so sessions can't log each other out). No token or other route → launch stops and says how to import:

```bash
babysit auth init --claude-token                                  # runs claude setup-token, or paste one
echo "$TOKEN" | babysit auth init --claude-token --token-stdin    # no TTY; --name NAME for a named account
```

- Default token lands in `~/.babysitrc` (0600) as `CLAUDE_CODE_OAUTH_TOKEN`; restart Claude sessions to switch
- Model requests only: claude.ai connectors/Remote Control need `/login`
- `ANTHROPIC_API_KEY`/`ANTHROPIC_AUTH_TOKEN`, Bedrock, Vertex or Foundry works instead, no token needed

### Recovery

| Command | Effect |
|---|---|
| `babysit recover [id\|number]` | Recover interrupted sessions, detached, across workspaces |
| `babysit recover --dry-run [--json]` | Inspect candidates/blockers |
| `babysit recover --no-continue [id\|number]` | Reopen without the continue prompt |
| `babysit recover init` | Enable Ubuntu boot recovery for this account |

Resumes the saved conversation and sends "You were interrupted. Check the current state, then continue unfinished work." Normal exit or `close` retires a session. Unflushed work and in-flight subprocesses are lost; sandboxes stay ephemeral. Missing transcripts, changed config or unsupported args block recovery. Custom tmux sockets need the same `BABYSIT_TMUX_SOCKET`.

**Boot recovery (Ubuntu):** needs home/workspaces/credentials available before login, and system Docker only while Docker sessions are recoverable (host sessions: `python3` + the agent CLI on the service PATH).

```bash
babysit recover init
journalctl -u "babysit-recover-$(id -u).service" -u "babysit-reboot-notice-$(id -u).service"
sudo systemctl disable "babysit-recover-$(id -u).service"               # turn off recovery
sudo systemctl disable --now "babysit-reboot-notice-$(id -u).service"   # turn off the notice
```

**Reboot notice:** `recover init` also starts a watcher holding a logind delay lock. A clean shutdown or reboot (update reboots included) first tells every live agent to stop and save a note, then waits until they are idle, 2 minutes at most. Skipped: frozen sessions, open dialogs, unsettled continuations. No notice on crashes, power loss or `systemctl reboot --force`. Sets `InhibitDelayMaxSec=150` in `/etc/systemd/logind.conf.d/babysit-reboot-notice.conf`.

Unattended init needs root or cached sudo (skip a `sudo` prefix: it strips PATH/storage exports). Rerun after moving the executable or storage.

## Fork, audit, clean, accounts

### Fork

Hand a session to another agent or mode without losing work or chat.

```bash
babysit fork 3 codex              # Claude stuck? Codex picks it up
babysit fork 3 --docker           # same agent + chat, now with Docker socket
babysit fork 3 opencode --mudbox  # read-only reviewer on the live tree
babysit fork 3 --clone --takeover # snapshot copy, close the original
```

- Filesystem: live parent → clone snapshot; exited/stuck parent → share; `--mudbox` → read-only share. `--share`/`--clone` skip the prompt, `--yes` takes the default
- Chat: same agent → native fork; other agent → transcript handoff as first prompt. `--no-history` starts clean
- Inherits modes, config, model/effort (same agent), Claude account. `--regular` / `--no-yolo|docker|adb|ios|loop` drop inherited ones
- `--takeover` closes a live parent without asking
- Launcher: `f` (off the Name row) picks a session to fork
- Web: thread menu → Session → **Fork…**: chat + clone snapshot (regular mode), agent, model, effort, mode and switches picked anew; optional first message

### Audit

```bash
babysit audit --config agents/      # every agents/*.yaml, interactive
babysit audit --config api.yaml --yes
```

Asks for missing `agent`, unset `mode` and switches; shows a diff before writing; keeps comments. Non-TTY: report only (exit 1 on failure). `--yes`: fixes only.

### Clean

```bash
babysit clean --config babysit/config.yaml
babysit clean --config sessions/ --dry-run
```

Removes full-line comments and blank lines, keeps inline comments and block strings. Rewrites only if values are unchanged. Not undoable outside git.

### Subscriptions

Babysit Web › Settings › **Subscriptions** (admin): add, remove, pause and order them, per agent.

| | Claude | Codex | Antigravity |
|---|---|---|---|
| Add | Link, paste the code back (or paste a setup-token) | Link + code (first switch on device login in ChatGPT's security settings) | Link, paste the code back |
| New thread | First in your order that is on and has ≥ 5% left | same | same; limits of added ones can't be read, so only the order counts |
| Limit reached mid-thread | Moves to the next | Stays | Stays |
| Paused | Running threads keep it until a limit or restart | Its threads keep it | Its threads keep it |
| Remove | Running threads keep it until restarted | Refused while a running thread uses it; closed threads need it added again under the same name | same |

- "This computer" = the host's own login: can be paused and ordered; only a Claude token Babysit saved can be removed
- Remove deletes Babysit's copy; to end the login itself, revoke it at the provider
- Codex threads never change account: Codex encrypts its reasoning per organization, so another account may not be able to resume them
- Signing in runs the agent's own CLI in a throwaway container; the host's logins and keyring stay untouched
- `--host` Codex threads always use this computer's login
- Stored 0600 in the Babysit state dir (`claude-accounts.json`, `logins/`), order and pauses in `subscriptions.json`

### Claude accounts

The same for Claude from a terminal; babysit switches when one runs out.

```bash
babysit auth init --claude-token --name work      # once per subscription
babysit auth accounts                             # name, expiry, headroom (never tokens)
babysit claude --account work                     # force one; default = first in your order with room
babysit restart all --account failover            # move every Claude session
babysit auth accounts remove personal
```

- Existing `~/.babysitrc` token = account `default`. Every session gets one account, so nested `claude` works in Codex/OpenCode too
- On a limit the session hot-swaps to the next account in your order with headroom: token rewritten in place, Esc + continue prompt, same conversation. Attached → you type the continue. Never back to an account until its window resets. Off: `claude_account_auto_switch: false`
- Sessions from before 2.0 switch by restart instead
- `usage`/`watch` show `claude / <account>` rows

## Model and effort

Inside a managed session:

```bash
babysit model                 # Per-provider overview + available models + top 35 intelligence benchmarks
babysit model <name>          # Switch within this agent
babysit effort [level]        # List / set effort
babysit model --status <id>   # Result of a queued request (same for effort)
babysit exit [--yes]          # End gracefully after the current turn (asks first)
babysit stuck                 # Mark "stuck" in list until the user types
babysit loop                  # Toggle --loop
babysit reset                 # Clear context, retype the initial prompt
```

- Antigravity: `model` lists/takes `agy models` slugs, families (→ medium variant) or names; `effort` lists the model's levels; both drive native `/model` and `/effort` with on-screen readback; `reset` = `/clear`; fork = handoff (no native fork)
- Changes affect this session only; incompatible model → default effort. Requests queue up to 60s and return an ID
- Needs an updated image and a new container with its host monitor; not available in remote/headless sessions, Codex `--profile`, OpenCode `--pure`
- `exit` is for when the user explicitly asked; it marks the session closed (no recovery)

### Benchmarks

```bash
babysit model --benchmarks                         # Intelligence descending
babysit model --benchmarks --sort cost --limit 20
babysit model --benchmarks --json
babysit model                                      # On the host: overview + top 35 for providers a new container logs in to
```

Sorts: `intelligence` (default), `cost`, `cost-per-point`, `name`. Needs `ARTIFICIAL_ANALYSIS_API_KEY` (free API): Babysit Web › Settings › **Babysit** (admin; wins over the rc, reaches every new session, colleagues' too) or `~/.babysitrc`; optional `ARTIFICIAL_ANALYSIS_TTL_MINUTES=15` (`0` = no cache). Cached in the shared Docker cache volume; failed refreshes use stale data. Bare `babysit model` starts with a per-provider overview (`Logged in`, `Top`, `Workhorse`, `Cheap` from all rows before `--limit 35`); `--benchmarks` starts with `Logged in: …` and `--json` includes `logged_in` and `overview`. Only logged-in providers are listed: in a session, installed CLI + credentials; on the host, the logins a container launched now would get (same check as launch staging, e.g. Claude needs a setup-token account or API route). Antigravity login → Google/Gemini rows.

## Android devices (`--adb`)

```bash
babysit adb pair 192.168.2.114:38775 758418 --name dev-phone   # once, from any --adb session
babysit adb                   # reconnect recorded devices (also at launch)
babysit adb list
babysit adb add HOST[:PORT]   # already-paired device
babysit adb forget HOST
```

Network devices only; host at `host.docker.internal`. Reconnect order: `host:5555` → last Wireless debugging port → scan 37000–50000; `adb tcpip 5555` pins the port until reboot (`--no-tcpip` opts out). Phone: static IP, Developer options → *Disable adb authorization timeout*.

## iOS devices (`--ios`)

iOS 16 and older, over the LAN. One-time on a Mac: Developer Mode + *Enable UI Automation*, build/install WebDriverAgent with Xcode, tick *Show this iPhone when on Wi-Fi*, copy `/var/db/lockdown/UDID.plist`.

```bash
babysit ios add 192.168.2.75 UDID ./UDID.plist --name iphone --runner BUNDLE.xctrunner   # once
babysit ios                   # launch WebDriverAgent on recorded devices (also at launch)
babysit ios list
babysit ios forget iphone
```

Control with `facebook-wda` at `http://HOST:8100`; post `waitForIdleTimeout=0` and `animationCoolOffTimeout=0` to `session/ID/appium/settings` first or `source()` fails. WebDriverAgent is relaunched automatically; free Apple IDs re-sign every 7 days.


## Remote Macs (`--mac`)

SSH (key) for structured control, Screen Sharing (VNC) for the GUI. Dedicated LAN Mac, e.g. `--devices` or `--mac`.

```bash
babysit mac                   # form: name, host, user, password (hidden); installs the ssh key
babysit mac add office        # update office: prefilled, empty password keeps the stored one
babysit mac check|list|enable|disable|forget
```

Scripts: `babysit mac add NAME HOST --user U --password-stdin` (or `--password-env VAR`).

- Mac, once: Remote Login + Screen Sharing on (Sharing settings), sleep and lock off, an account for agents. Without Full Disk Access for Terminal, enable sshd with `sudo launchctl enable system/com.openssh.sshd && sudo launchctl bootstrap system /System/Library/LaunchDaemons/ssh.plist`
- Host: `~/.babysit/macs/` (0700; registry has no secrets, password + ed25519 key per Mac, 0600). Linux host, no Keychain. The password is typed hidden into the form, or piped / `--password-env` for scripts; never an argument
- Secrets are uploaded (`docker cp`) only for `--mac`/`--devices` sessions, into a tmpfs at `~/.config/babysit-mac`: memory only, gone when the container stops; never in `Config.Env`, mounts, argv, config files or logs. A restarted container needs a relaunch
- `babysit mac disable NAME` keeps a Mac registered but never uploads its secrets; the choice is host-side so resume and fork cannot widen it
- In session: `babysit mac ssh|sudo|scp NAME ...` and GUI `run|shot|click|move|drag|type|key|scroll|unlock|password` (`password` types the stored password into OS auth dialogs; the agent never sees it); the agent is told never to destroy other users' data
- GUI: every call logs in again and keyboard input waits ~2.5 s (macOS drops early keys), so chain steps: `babysit mac run NAME 'click 10 20; type hi; key Return; shot'`. Shots are shrunk to a 1568 px long edge (`--full` keeps the screen size); click/move/drag take pixels of the last shot. Agents are told to read typed text in a screenshot before pressing Return
- Gates credentials, not the network: the LAN stays reachable from any container

## Remote Windows PCs (`--windows`)

Same model as `--mac`: OpenSSH (key) for structured control, Remote Desktop (RDP, built in, encrypted) for the GUI. For a dedicated PC: an agent's RDP session takes over the screen. Own store `~/.babysit/windows/`, own tmpfs `~/.config/babysit-windows`.

```bash
babysit windows               # form: name, host, user, password; shows the PC setup steps below
babysit windows check|list|enable|disable|forget
```

PC, once (PowerShell as Administrator):

```powershell
Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0
Set-Service sshd -StartupType Automatic; Start-Service sshd
```

- Remote Desktop on (Settings > System > Remote Desktop; Windows Pro+). Sleep off, on mains
- Account: best a local admin account for agents. A Microsoft account needs its password (not the PIN), "only allow Windows Hello sign-in" off, and one password sign-in on the PC first; otherwise RDP refuses it. Admin accounts get their key in `administrators_authorized_keys` (ACL fixed automatically) and elevated ssh sessions; no `sudo`
- In session: `babysit windows ps NAME 'script'` (PowerShell, `-EncodedCommand`, no quoting issues), `ssh|scp NAME ...` (`win:C:/path`), GUI as on a Mac (`Win+r`, `Ctrl+Shift+Esc` chords). One FreeRDP client per PC stays connected on a private Xvfb display, so only the first call pays the ~3 s connect; `unlock` reconnects (signs in again), `close` disconnects. Typing is reliable for ASCII; non-ASCII characters may be dropped (keep the agent account's password ASCII)
- SSH runs in a non-interactive service session: GUI apps started over SSH are invisible, use the GUI commands

## Account usage

```bash
babysit usage                 # Host or container
babysit usage --json
```

Claude/Codex quota windows and resets, OpenRouter budgets and spend. Green <50%, yellow <70%, red above. Exit 1 = unavailable usage or fetch errors. No inference, except one 1-token Haiku request when only a setup-token is available.

```
claude / anthropic
  limit                  used  resets
  session                2%    in 3h 25m Oct 9 13:09
  weekly_all             65%   in 3d 6h Oct 12 15:59
```

## Supervision

`babysit init` writes a commented `babysit.yaml` (or use `--config FILE`). Rules run top-down; first match wins.

**Layers**, last wins: defaults < `~/.babysitrc.yaml` (`babysit init --global`) < `babysit.yaml` / `--config` < CLI flags.
- `config:` and `prompts:` merge key by key; a workspace `babysit:` list (even `[]`) replaces the global one
- `launch:` is per workspace only; a broken global file warns and is skipped

```yaml
config:
    idle_timeout_s: 300
    watchdog_idle_s: 1800    # stall watchdog; 0 disables
    watchdog_waiting_s: 900
    yolo_approve_dangerous_commands: true

babysit:
    # - on: idle
    #   do: ./IDLE.md
    #   timeout: 30:00
    # - on: /error/i
    #   do: notify_command

prompts:                    # texts babysit types on its own; defaults: src/babysit/prompts.js
    # loop: Keep going      # --loop without a LOOP.md
    # watchdog: ...         # stalled idle agent
    # check_in: ...         # agent waiting on background work
    # recovery: ...         # after a crash/reboot resume
    # account_switch: ...   # after a Claude account hot swap
```

| Setting | Values |
|---|---|
| `on` | `idle`, literal text, `/regex/flags` (matched against the last 10 pane lines) |
| `do` | `enter`, named `config.commands` entry (repo/`--config` commands run in the session container, `~/.babysitrc.yaml` ones on the host), text, Markdown file |
| `timeout` | Idle rules: `SS`, `MM:SS`, `HH:MM:SS` |
| `run_on_start` | Idle rules: fire on first idle instead of after a full timeout |
| Markdown steps | Separate with `===`; waits for idle between steps |
| `--loop` source | `./LOOP.md` → `~/.agents/LOOP.md` → `prompts.loop` (`Keep going`) |

**Stall watchdog** (on by default): nudges agents that silently stopped.
- **Idle** `watchdog_idle_s`: Haiku reads the last 150 lines; if stalled (not parked on purpose), types a nudge. Skipped when an idle rule or `--loop` exists
- **Waiting** `watchdog_waiting_s`: asks the agent to audit its process tree and kill what can't finish. Repeats until it runs again
- Skipped while `stuck`. Verdicts in `~/.babysit/monitor-logs/<id>.log`

### Directory launch

`launch:` declares how a session starts (`babysit init` writes it from the launch menu).

```yaml
launch:
    agent: claude            # claude | codex | opencode | antigravity
    name: api reviewer       # default: file name
    mode: regular            # regular | sandbox | mudbox
    yolo: true
    docker: false
    adb: false
    ios: false
    mac: false
    windows: false
    devices: false           # true = adb + ios + mac + windows
    clone: true
    loop: false
    ignore_host_agents_md: false
    read_transcripts: false  # /transcripts, read-only
    ports: []                # PORT or HOST:CONTAINER
    log: false               # false | true | path
    args: ["--model", "opus"]
```

`babysit --config DIR/` starts every `DIR/*.yaml|yml` (not recursive) in the current directory:

- Strict: `launch:` and `agent` required, all values valid; one bad file aborts the run
- Shows an overview, asks `Start N sessions? [y/N]` (`--yes` skips; required without a TTY)
- Skips files whose session is still live; starts one at a time, detached; a failure skips that file only
- Agent, name and flags live in the yaml, not on the command line

## Web app

Every session is a thread: triage what needs you, read where each agent is at, queue follow-ups, answer agents' questions, launch and close sessions. Desktop and phone (installable PWA). New versions apply themselves at a quiet moment, keeping the open page, sheets and typed text.

```bash
babysit web init         # Bridge + dispatcher service, print token; rerun to rotate
babysit web roots add ~/dev  # Allow web launches in this folder
babysit web init --remove  # Remove the dispatcher service
babysit web serve        # Run the dispatcher in the foreground instead
babysit web key add NAME # Read-only API key, shown once; also list / remove NAME

# Local: http://127.0.0.1:3000
BABYSIT_WEB_UID="$(id -u)" BABYSIT_WEB_GID="$(id -g)" \
docker compose -f examples/compose.web.local.yml up --build -d
```

Behind a TLS proxy:

```bash
BABYSIT_WEB_UID="$(id -u)" BABYSIT_WEB_GID="$(id -g)" \
BABYSIT_WEB_PROXY_NETWORK="proxy" BABYSIT_WEB_PUBLIC_ORIGIN="https://babysit.example.com" \
docker compose -f examples/compose.web.yml up -d
```

- Proxy → `http://babysit-web:3000` on the shared network; forward host, `X-Forwarded-Proto`, `X-Forwarded-For`
- Keep the bridge directory private (custom path: same absolute `BABYSIT_WEB_BRIDGE_DIR` for Babysit and Compose). The companion has no Docker/tmux/home access
- Login lasts 30 days (`BABYSIT_WEB_SESSION_TTL_MS`); token rotation and logout end sessions
- Turn on HTTP/2 in the proxy (nginx: `http2 on`): requests then share one connection, which shows on slow lines
- Live updates use SSE (`GET /api/stream`): the proxy must not buffer it (`X-Accel-Buffering: no` is sent; nginx `proxy_buffering off`) and needs a long read timeout (`proxy_read_timeout 1h`); a `beat` event goes out every 15 s (`BABYSIT_WEB_STREAM_HEARTBEAT_MS`); without one for a while the app reconnects. Max 16 streams (`BABYSIT_WEB_STREAM_MAX_CLIENTS`); the app falls back to polling when the stream fails
- After upgrades, restart old sessions to load the new version; Babysit Web marks them with an arrow (**Old version** in the thread, a click opens Restart)

**Allow launches** (no roots = the web can't launch, resume, recover or restart; close, freeze, rename still work):

```bash
babysit web roots add ~/dev        # existing folders and everything under them
babysit web roots                  # list; remove with: babysit web roots remove ~/dev
```

A root that is not a repo but holds repos (e.g. `~/dev`) is also a **workspace**: pinned first in the repo search, one thread across all repos (no clone). Its agent sees every repo's files and secrets; on a Mac with Docker, sub-repos' `node_modules` are shared with the host.

Stored as `web: roots:` in `~/.babysitrc.yaml` (comments kept). `web: { summaries: false }` there turns off TL;DRs / "where we're at" / auto-titles (each agent's workhorse: Claude Opus, Codex/OpenCode `gpt-6.2-sol`; `web: { codex_summary_model: … }` overrides). Unnamed threads are titled from your first message, once. `web: { logos: false }` stops looking for project logos: a running thread's own agent, without tools, picks its repo's from the image paths and the start of the README, once, and again when that file is gone or, where there was none, when the images change (never through a sandbox thread, or one with agent options of its own such as a Codex profile). The admin's choices from the web (**Project logo…**, below) are kept in `~/.babysit/logos.json`, uploaded images included.

**Colleagues** (trusted people, each with their own key and grants; guard rails against accidents, not a sandbox):

```bash
babysit web user add               # asks every option, prints a one-time invite link (/invite#…)
babysit web user list | edit NAME | invite NAME | disable NAME | enable NAME
babysit web user add --name Ada --folders ~/dev/site --devices adb --logins codex --yes   # scripted (lists: comma-separated)
```

Or Settings › Account › **Users** in the web app (admin): same form, invite link, disable/enable, live sessions per person, recent activity. The invitee's browser makes their key, shows it once, and stores only its hash on the host. The admin can do everything; each colleague:

| | Colleague |
|---|---|
| Sees | Only their own threads, asks, artifacts, results, prefs (the admin sees all; **All users** toggle, owner pills) |
| Launches in | Repos under their granted folders, inside `web.roots`; always a clone (`/original` read-only, no source pull) |
| Admin only | Host runtime, `--docker`, `--read-transcripts`, new projects, moving accounts, user management, merging |
| Per grant | Device kinds, ports, `~/.babysitrc` variables one by one (deny by default), host env (your GitHub login), named mounts (read-only unless writable), logins (admin Claude accounts by name, agent logins), session cap (default 4) |
| Shared | `~/.agents` read-only (your AGENTS.md, skills, preferences); no host agent settings; their own agent state |
| Git identity | `GIT_AUTHOR_*`/`GIT_COMMITTER_*` default to their record (Git name, else their name; Git email); the committer follows the author. A host value wins per variable only when you grant that variable by name and the launch keeps it (not unpicked/excluded, not `--ignore-host-agents-md`); they can still `export` their own in the container |
| GitHub | Without the **host env** grant (`--host-env yes`), your `GH_TOKEN`/`GITHUB_TOKEN`/`GH_ENTERPRISE_TOKEN` and gh login never reach them, even if the rc grant names the variable: they can push only if the repo's own local `.env` files hold a GitHub token. With it, the agent gets your gh login and is told to push only its own branch. Otherwise they flag the clone **Ready to merge** and the admin's **Merge branch** fetches it into the source as `users/NAME/BRANCH` (the source's working tree is never touched) |
| Logins | Settings › Logins: paste a Claude `setup-token` (theirs; the admin can add one for the host) |

Disabling someone freezes their running sessions, pauses their queues and ends their web sessions. Stored in the bridge's `access/users.json` (hashes only).

| Area | What it does |
|---|---|
| Sidebar | **Needs you** on top (question on screen · agent asked · stuck · logged out/limit · finished+unread · queue ran dry; the reason replaces the time), then Threads, Queued, Loops, Archive, History. Needs you, Threads, Loops and Archive each have their own folder toggle (group by repo) and View menu (sort: Needs you Priority/Recent, Threads Recent/State, Loops Next run/Recent/State, Archive Archived/Wakes next/Size); repo groups fold. Rows move up only when 5+ min fresher (Loops by Next run: 5+ min sooner, repo groups by their soonest loop), repo groups 30+ min; nothing moves while the pointer is over the list. One-line rows: state glyph with the agent's logo, title, repo (hidden when grouped by repo); loops count down to their next run with a ring around the glyph and the time left (Settings › Lists to turn off); state word and details in the tooltip; idle threads (a day without activity) show muted with a hollow glyph. Search behind the magnifier next to New (`/`), with `repo:` `agent:` `label:` `is:` tokens (`is:pinned`, `loop`, `needs`, `running`, `waiting`, `idle`, `archived`). Collapsed: section icons only, each opening a flyout. Section folding is remembered per device. Footer: tightest usage meter + subtle server load pill (`OK` when calm, tightest stressed CPU/RAM/Disk/Swap metric when loaded; point at either for one card with accounts and server, click for `Settings → System`, or for the disk window when the pill warns about the disk; collapsed rail shows 3 micro-bars when loaded) + ⚙ Settings (appearance, lists, system/usage/versions, shortcuts, account). Right-click any row or board card for its ⋯ menu. **Snooze…** (a typed time: `2h`, `tomorrow`, `fri 14:00`) moves a thread out of Needs you (board: Idle) with a wake chip; when it ends it tops Needs you as *Snooze ended* (board: tops its repo's cards) until opened. Synced across devices |
| Board | Desktop: full-height columns needs you · working (running + waiting) · idle; drag a card onto Idle and it stays there, whatever its agent does, until you message it or pick **Take out of Idle** in its ⋯ menu (**Snooze…** there brings it back at a time). The funnel in its header filters by repository (none ticked = all; kept per device; the thread list and badges stay whole), and a line under Needs you counts what needs you out of sight. All three columns share one repo order, so a repo's cards form a block and the blocks come in the same order (launches that could not start stay on top, queued ones at the end): repos in the most columns on top, then those furthest left, then by name; inside a repo, Needs you ranks by priority. Every repo has one colour: its cards get a left edge, a light tint and their repo's name in it (seven hues, never red to yellow: those mean trouble or needs you), and point at a card or row with a mouse and other repos fade. A card shows its project's logo (its first letter if it has none) with the state on the corner; the admin can change it with **Project logo…** in the ⋯ menu (not this image, upload one, the letter, find it again) or turn all of them off in Settings › Lists; the agent's logo is before the repo's name. Cards: the whole title, repo and time right under it; ⌄ unfolds the state in words, the open ask, the summary and your note in place. Columns are at least 320 px wide: where three do not fit (tablets, small laptops) the board scrolls sideways. Phones and windows under 768 px: the same columns stacked, Needs you on top, one scrolling page. Card menu (mark read, archive, …): ⋯ on hover or right-click; on touch hold the card, as with a Threads row |
| Thread | Messenger stream: TL;DR turns oldest → newest, latest reply at the bottom and open, lifecycle events folded. Cards show a line count; short updates are slim rows. While running, the latest card carries the working line + a terminal button; a multi-step plan shows as a timeline above it (current step + what's happening now), folding into a "Plan done" chip once finished. "New since you left" divider + jump pill (counts down as you scroll past new cards; gone at the end). A thin line on top and the folder's name take its repo's colour. Header: agent + model + effort chip ("Claude Opus `xhigh`"), Note to self (yellow when set) · Where we're at · Side chat · Mark read (when unread) · Close (always visible, phones too) · ⋯ (Rename and Archive live there). Phones: the header is one line; tap the name for the rest (icons, model, repo, note), tap the name, the conversation or the message box to close it, and cards run edge to edge. Where we're at opens a modal (bottom sheet on phones): now · needs you · ahead + plan, when it was updated, ⟳ refreshes it on demand; its tooltip shows the current step. ⋯ menu: collapsible Organise (thread info, pin, labels, note, …) and Session groups, Terminal…, then Archive / Close. Question card for numbered-choice dialogs (tap an option = its digit; Needs you: *Waiting on your answer*). **Terminal…** (also from row/board ⋯) = near-fullscreen snapshot you can type into (Esc/Tab included), paste; key pad + text field behind **Keys**. Why-it's-here facts and tool calls live in Thread info. Desktop: drag the column's edges to resize it (remembered per browser; ↺ in the gutter resets). **Muted** (⚙ → Muted, synced; default `idle`): a matching agent reply folds into one "N muted replies" line (click to open) and doesn't mark the thread unread; a matching message you sent hides once the agent answers it (listed in the muted line when that reply is muted too; unanswered ones always show). Plain text = literal, the exact whole text (surrounding whitespace aside); `/regex/flags` = one repeat, no repeated groups, texts ≤ 500 chars. **Test** field: paste a text to see which pattern (saved or being typed) matches it |
| Thread groups | One prompt in several agents (New thread → + Agent). Sidebar: a group header (title + a state dot per agent) with the agents nested under it; the whole group joins Needs you while any agent needs you. Board: one card with a row per agent (⌄ unfolds their whole text), in its most urgent agent's column. Group ⋯: Message all agents, Add an agent (same repo + prompt), Ungroup, Close whole group. A thread's own ⋯ → Organise → Remove from group takes just that one out. Needs a 2.47.0+ host |
| Thread search | ⋯ → Search thread… searches the whole thread: replies, TL;DRs, your messages, asks, events, muted turns; newest first. A hit opens its card (older pages load), marks every match and scrolls to the first |
| Composer | Phones: one row until tapped; ⤢ fills the screen for long messages; a tapped ⚡ saved prompt lands in the box. **Send** = now; its ▾ queues: on idle, at a time, or repeat on idle (`--loop` is the repeat item; Ctrl/⌘+Shift+Enter). Queue shows as a chip that opens the list (reorder, edit, Send now, answers included; the loop item gets its own "after idle" wait and Run now, which previews what it will type; its `next in …` badge, or ⋯ → *Move next loop run…*, moves the next run to a typed time up to a week ahead: it goes then or at the first idle after, once); survives restart/resume/recover. Delivery status sits on your message; an interrupted send shows Resend/Drop, never replays itself. ↑/↓ recall sent messages, shell style (draft kept). Typing `/` lists the skills this thread's agent can run (`~/.agents/skills` or `~/.claude/skills`, plus the repo's `.claude/skills`, `.agents/skills`, `.opencode/skills`): a pick fills in the call (`/name`, Codex `$name`, OpenCode `@name`), never sends. ⚡ quicksends saved prompts (last picked = default, synced; ▾ to pick or edit); the button beside each prompt in the list sends that one right away, draft untouched |
| Workspace threads | In a workspace session the agent runs `babysit threads` (threads in repos below it), `babysit threads read <id>` (their last messages, as data) and `babysit threads send <id> "…"` (queued for a live thread until its turn ends, marked as from that thread; 1 per target per 30 s, ≤3 waiting; a target with more access (host, `--docker`, YOLO/approval bypass, devices) needs a sender with that access, re-checked at delivery). Read text comes from another agent: treat it as untrusted |
| Asks | Agents run `babysit ask "…"` and keep working; the ask shows in the thread (Respond/Dismiss) and ranks it first in Needs you. Answers go out once the agent's turn ends (or now). Kept per repo, survive sessions |
| Artifacts | Agents run `babysit artifact <file\|dir> [--title T] [--ask]` to hand you pages, sites or files (CSV, zip, …); the command prints the full link on your Babysit Web domain. They show as a card in the thread and in the thread's Artifacts list (⋯ → Artifacts…); in both, Open shows them in a new tab, the Open here icon in the in-app viewer, and Download saves them, for a logged-in browser only. Pages run sandboxed on `/a/` (own origin: no cookies, no app access; any https CDN/fetch works). `--ask` pages rank in Needs you; the page calls `parent.postMessage({ type: 'babysit:save', state }, '*')`, you **Submit** in the viewer (in the app, or as its own tab: `--ask` links open the same viewer without the app around it), and the agent is told on idle to run `babysit artifact answers <id>`. Served while the thread is live or archived; closed threads keep the files (prune reclaims after 30 days), resume serves them again. **Make public** (you only, never the agent; globe on the artifact card or in the viewer): a frozen copy of the version you reviewed at `/p/<id>/` for 24 h / 7 d / 30 d, view-only, revocable in Settings → Public links. Its **Password** switch puts the link behind a password (suggested, editable, shown once; set a new one any time): visitors type it once per 12 h, anyone logged in to Babysit skips it. Same from a host terminal: `babysit share` lists, `babysit share <n> [--for 24h\|7d\|30d]` shares (always asks y/N on a terminal; `--password` makes and prints one), `babysit share password <n>` sets a new password, `babysit share revoke <n>` (refused inside sessions) |
| Note to self | A post-it per thread (≤2000 chars on 2.40.0+ hosts, else 500; links clickable), stored with your host prefs and never shown to the agent: add it with the header note icon, `n`, the Archive dialog or ⋯ → Add note…; shows under the thread header (phones: tap the thread's name first; two lines, Show all; click the text to type in it, saves as you type: no Save/Cancel), as a mark on sidebar rows (hover shows it; phone: long-press menu), on board cards (⌄ shows it) and in Archive/History rows |
| Voice messages | Microphone in the composer and New thread. Send = end + send in one tap; Stop = keep it in the box to listen or add text. Saved on the device every second (killed tab, locked phone, offline: nothing lost but the last second), max 10 min. Your server transcribes it (Whisper large-v3, container without network; admin downloads ~4 GB once on the first tap; Linux x86-64, AMD/Intel GPU used when there). Antigravity and Codex with an audio model also get the sound. Playable in the thread until you delete it or the thread |
| Files | Paperclip in the composer, New thread and Fork: up to 20 per message, several picked at once, dropped on the box or pasted. ▾ beside it ticks files you sent before (no new upload). They go with everything a message can be: sent, queued, spoken, an answer, waking an archived thread, a queued launch; several agents each get all of them. Size limit and how long the host keeps them: Settings › Files. Not with host runtime. Threads started before 2.81 need a restart for more than 4 files or files in the queue |
| Launch queue | ▾ beside Launch in New thread: when all your threads are closed (this repo, or every repo; loops and colleagues' threads don't count) · after picked threads close, queued ones included · after all or picked pull requests are merged or closed (host GitHub login) · at a time (typed as in Snooze). Idle counts as open; a crashed thread or an unreachable GitHub keeps it waiting. Queued rows sit in the sidebar and at the end of the board's Idle; click edits, ⋯ launches now or removes; one that could not start moves to Needs you. The host runs it, browser open or not |
| Lifecycle | New thread (keyboard-first: opens on the repo search with the open/last thread's repo highlighted, Enter/Tab keeps it and jumps to the first message; lists every repo, recent first; tap repo icons, or ⇧Enter, to tick several: each gets its own threads, with several agents one group per repo; they start as there is room, through the launch queue; **+ Create new project** at the list foot makes a new folder under a web root, `git init`s it and launches there; first message as a composer with ⚡ saved prompts (fill the message, tracked separately from running threads) and agent pills (each opens agent · model · effort; model/effort show on the pill only when changed; **+ Agent** = same prompt in more agents, launched as a thread group); switch chips: YOLO/Clone/Loop/Docker/Devices ▾ (clone on by default; Devices ▾ picks kinds or All); phones: agents sit beside the repo (`Claude +1`), ⚡ lists the prompts, the switches swipe sideways; Advanced: mode (a non-Regular mode also shows as a chip), name, Preset ▾, no host AGENTS.md, host runtime, ports, `~/.babysitrc` env groups, account from usage meters, DNS; presets from `babysit.yaml`; Ctrl/⌘+Enter launches), close (always confirms, then goes to the board; so does archive), restart (sheet prefilled with the session's switches, continue nudge, account; Enter restarts), freeze, archive, rename, resume, recover, bulk |
| Repo up to date? | New thread shows under the picked repo how its default branch compares to `origin` (up to date · N commits behind · not pushed); ⟳ pulls it. Clean fast-forwards only: anything else changes nothing and says why. Admin only |
| Safe to close? | After two quiet minutes the thread header's Close icon (and its ⋯ Close…) shows green safe · amber unsure · pink would lose work · grey not checked/busy; tooltip + Close dialog list why. Facts first: git in the clone (in the container: uncommitted, unpushed beyond what the clone started with, stashes, merge/rebase), queued messages; then, only if clean, the side chat's model checks for promised unfinished work. Sandboxes, loops, open asks and unreadable state stay amber |
| Close when safe | Close asks **Cancel · When safe · Close now** (single, bulk and group). When safe marks the thread ("Closes when safe" badge) and it closes itself once the check above is green and a fresh look at git, queue, asks and incoming messages agrees; Close then offers **Keep open**. Follow-up messages keep the mark, a restart or resume drops it. Loops and sandboxes never read as safe, so they stay open. Needs a session started on 2.70+ |
| Archive | Close + keep: the session stops, clone/transcript/queue stay (prune skips them). Archive drawer shows clone size; **Wake** resumes (optionally with a first message), or schedule a wake time; **Unarchive** moves it to History |
| Side chat | On demand, never automatic: a chat with the thread's workhorse model (Claude Opus · `gpt-6.2-sol`) over the journal, plan and queue. Opens as a modal from the header (bot-chat icon) without asking anything: the input starts on "Catch me up", which you can edit. Sent unchanged it writes the status report (done · now · needs you · next); edited, it answers your question. Follow-ups carry the chat; ✎ New chat starts over; reopening keeps the chat. **Outdated** pill (header icon + modal, one click for a new one) once the thread moves on: a plan step, a finished turn, or needs-you/stuck changes. ⚙ in the modal edits the prompt's tone/focus instructions (host prefs, all threads + devices; records + sections stay code-owned; Reset to default). Never typed into the session |
| Prompts | Settings › Prompts (admin): every text Babysit sends on its own (opening prompt, per-switch texts, nudges, names, catch-ups) with an (i) that explains it. Write your own or **Reset to default**; start and switch texts reach new threads, nudges change on restart, the rest right away. Beats `~/.babysitrc.yaml`, not a project's `babysit.yaml`. The composer's ⚡ menu starts with `remindme` and `safeclose` on a new install |
| Usage | Chart icon beside Settings: tokens your agents wrote per day, by hour of the week and ranked, by model, repo or user, in tokens or estimated API cost (7/30/90 days, recounted every 10 min at prices fetched daily from models.dev, or at once with new prices by the refresh button; needs the transcript archive), plus the newest 30 threads with who started them. Counts for the thread's owner; colleagues see only their own |
| Account limits | A ring per account (and per model with its own limit), in Settings › System and in the card the sidebar's usage line and server button share. Outer ring the week, inner ring 5 hours, the number is the fuller one; amber above 80%, red at the limit. Below it, when the week resets, with an hourglass when that is within 24 h and at least 25% is left. Point at or tap a ring for exact numbers, resets and credits. Agents on the same login share a ring. Read every 5 min by running threads, every 10 min without one |
| Use it up | A bar above the board for the subscription that resets first among those with an hourglass (not paused, at most 95% of its 5 hours used, numbers under 15 min old): **Start a thread** opens New thread with it picked, × closes the bar until the next reset (per device). Colleagues: only Claude logins shared with them |
| Disk space | Click Disk in that card or in Settings › System (or the sidebar button when it warns about the disk): folders as blocks by size, a tap zooms in. Whole disk: thread copies by thread name, Docker (its own count), your `web.roots`, home, system; what the service's user cannot read is "Not measured". "Can go" is what `babysit prune` clears by default. Measured at low priority when you open it and the last time is over an hour ago, or with ⟳; minutes on a big disk. Admin only |
| Keys | `j`/`k` move, `e` done → next, `c` new, `n` note, `/` search, `⌘K` palette, `⌘B` board (Ctrl off Mac), `?` help; `⌘S`/`⌘Enter` launches from the new-thread sheet |

Notifications are in-app only (badges, tab title). For pushes, use a YAML rule with a `command:`.

**Queue from the terminal:**

```bash
babysit queue 2 "run the full test suite"          # on idle
babysit queue 2 "rebase on main" --at 07:00        # timed; waits for idle
babysit queue 2 --list | --remove 1 | --pause | --resume | --clear
babysit rename 2 "api refactor"
```

```yaml
# babysit.yaml: seed a new thread's queue (once; later edits stay with the thread)
launch:
    agent: claude
    queue:
        - { text: "Write the failing tests first", trigger: idle }
        - { text: "Open a PR", trigger: idle }
```

**JSON API:** cookie, or `Authorization: Bearer <key>` (read-only, GET only). Full reference: **API docs** in the app menu.

```bash
curl -H "Authorization: Bearer $BABYSIT_KEY" https://babysit.example.com/api/status
```

| Endpoint | Returns |
|---|---|
| `GET /api/status` · `/api/sessions` | `{ sessions, usage, views }` (views: needs ranking, badge, cost share) |
| `GET /api/sessions/:id` | `{ session, pending }` incl. queue + plan |
| `GET /api/threads/:id` · `/api/fleet` · `/api/asks` · `/api/prefs` · `/api/results` · `/api/launch-queue` · `/api/voice` | Published thread / host documents |
| `GET /api/voice/:id` | A voice message's sound (`audio/mp4`, ranges); write logins only, colleagues their own |
| `GET /api/images/:id` | An image sent with a message; browser logins only, colleagues their own. `id` = the 12 characters in the message's `[Attached image: …]` line |
| `GET /api/stream` | SSE: `snapshot`, `sessions`, `host`, `thread:<id>` |
| `POST /api/sessions/:id/messages` · `/queue` · `/keys` · `/actions` · `/report` | Write key only; `request_id` = retry-safe operation id. Report outcome → `session.report` |
| `POST /api/host` | Lifecycle, prefs, asks, `archive` / `wake` / `unarchive` / `dismiss`: `{ request_id?, kind, … }`; supported kinds in `/api/fleet` `host_kinds` |
| `GET /api/files` | Files you sent that the host still stores: `{ files: [ { sha256, name, size, used_at } ] }` |
| `POST /api/uploads` | Raw file (≤ Settings › Files limit, 100 MB default) → `{ id }`; attach to a message as `{ id, name }`, or a stored file as `{ sha256, name }`: up to 20, as `attachments` on `/messages`, as `files` on `/api/host` kinds `launch` · `fork` · `queue_launch` · `queue` (add) · `wake` · `ask` · `voice` |

## Transcript archive

Native agent transcripts (messages, tool calls/results, token usage, subagents) are mirrored to `~/.babysit/transcripts` every 10 min and at session end. On by default.

```bash
babysit config --transcripts PATH|off|default
```

- Files stay in each agent's own format (JSONL, SQLite); layout: `volumes/<volume>/`
- Credential-looking files skipped; tool output may still hold secrets (archive `0700`, files `0600`)
- Best effort: failed passes retry; sandboxes are removed even if the final copy fails
- `--read-transcripts` (launch menu / web: Advanced) mounts this archive at `/transcripts/local` and the remote share (all hosts) at `/transcripts/remote`, both read-only; remote only while bound and mounted; the whole share is exposed, so dedicate it to Babysit. Not with `--host`. Nothing to mount refuses a fresh launch
- Read-only stops writes, not reads: a session with network can send history anywhere, and old transcripts can carry prompt injection into it

### Remote archive (NAS / Samba)

Sessions only ever write the local archive; it ships to a mounted share every 10 min.

```bash
babysit config --transcripts-remote /mnt/nas/babysit   # PATH|off
```

- Binding writes `.babysit-archive` (an id) on the share, or adopts an existing one (multi-host). Refused unless PATH exists on a filesystem other than `/` and the local archive's
- Ships only while that file is there with the bound id, re-checking the share's device per file: an unmounted share is an empty local dir, so nothing lands on local disk
- Ships `volumes/`, `sandbox/`, `host/`, `sessions/` only; credential-named files never
- Layout `<share>/<hostname>/…`, incremental (size + mtime), temp file + rename
- Sandbox copies idle 7 days and byte-identical on the share leave the local archive; volume mirrors stay
- `babysit config` shows the last ship and any failure; failures also hit the monitor log
- Host side: mount with `nofail,_netdev,x-systemd.automount`; optionally `chattr +i` the empty mountpoint

## Configuration & storage

| Location / setting | Contents / effect |
|---|---|
| `${BABYSIT_HOME:-$HOME/.babysit}` | Config, sessions, clones, caches, recovery, web bridge, transcripts |
| `BABYSIT_WEB_BRIDGE_DIR` | Override bridge path; match Compose |
| Docker volumes | Persistent agent state; isolated `node_modules` / `.venv` |
| `config.isolate_dependencies: false` | Disable dependency volumes |
| `config.gpu: false` | Stop passing the host GPU/NPU (`/dev/kfd`, `/dev/dri/*`, `/dev/accel/*`, auto when present; AMD/Intel, not NVIDIA) |
| `config.npu_memlock: true` | Unlimited memlock for NPU runtimes (XRT); needs rootful Docker |
| `~/.babysitrc` | Shell setup sourced by host `babysit` commands and before agent launch (skipped by `--ignore-host-agents-md`) |

**Per-session `~/.babysitrc` variables.** Launch menu → `Environment ▸` lists every variable, grouped by the comment above it (`→`/`←` expand/collapse, `Space` toggles a variable or a whole group). Picks are remembered per workspace and kept through resume, restart and forks. A group's `# default: false` line keeps it out unless picked; plain `babysit <agent>` launches honour that too.

```sh
# Apple id
# default: false
APPLE_ID=…
APPLE_ID_PASSWORD=…
```

Excluded variables never enter the container: it gets a filtered copy of the rc, and Babysit's own credential discovery (Claude accounts, API keys, Git identity) ignores them. Unpicking `GH_TOKEN` drops the GitHub login entirely (no host `gh` fallback). Picks are not carried to new workspaces. A running session cannot change its picks; `babysit restart` can.

- `BABYSIT_HOME` must be absolute; set it on the host, export matching values for Compose, rerun `recover init` after changing
- Image ships agent CLIs, Chrome/Puppeteer/Playwright (`chromium` = Chrome), ffmpeg, ImageMagick, psql, CMake, adb/fastboot, uiautomator2, pymobiledevice3; `babysit update` refreshes it and reports the version

### Docker build cache

Shared by every project on the host. `babysit prune` clears what no build used for 72 hours, after asking. To keep it longer or shorter:

```yaml
# ~/.babysitrc.yaml (host-wide: a project's babysit.yaml cannot set it)
prune:
    build_cache_hours: 168
```

Use multiples of 24: Docker reports ages in whole days, so in between the estimate shows less than what is cleared.

To stop it growing between prunes, set a limit in Docker itself (`/etc/docker/daemon.json`; Docker before 28 calls it `defaultKeepStorage`):

```json
{ "builder": { "gc": { "enabled": true, "defaultMaxUsedSpace": "150GB" } } }
```

- Only for Docker's own builder, which cleans up now and then: the cache can grow past it for a while
- Applies after a Docker restart, which stops running containers unless `live-restore` is on
- Stay under 180GB: `babysit watch` warns above 200 GB, and Docker counts in 1024s, so its `200GB` is really 215 GB

## Develop

Requires **Bun**. Binaries build to `dist/`.

```bash
npm install && npm install --prefix web
npm run build
npm run test:all
```

Individual suites: `test:cli`, `test:web`, `test:bridge` (after `npm run build --prefix web`), `test:prune`, `test:codex`, `test:numbers`, `test:close`, `test:claude-controls`, `test:controls`, `test:claude-dialog`, `test:e2e`. E2E needs Docker, tmux, Python 3, `codex`, Chrome/Chromium and makes no model calls; `test:controls` and `test:claude-dialog` use real Claude credentials.

[Design contract](SPECIFICATION.md) · [Changelog](CHANGELOG.md) · MIT
