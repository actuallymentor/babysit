# P3 spike: restricted modes on bare Linux host (2026-12-01)

Host `chonki`: Ubuntu 26.04, kernel 7.0.0-43, `apparmor_restrict_unprivileged_userns=1`, claude 2.1.333, bwrap 0.11.1 (system), tmux 3.6, no system socat/codex. Ran as mentor via `spike-hostctl` + `systemd-run --user -M mentor@ --pipe`. Everything under `~/p3spike` (deleted).
Tools fetched user-space: static socat 1.7.3.0 (andrew-d/static-binaries) in `~/p3spike/bin` on PATH; codex **0.172.0** `codex-package-x86_64-unknown-linux-musl.tar.gz` (latest; ships `bin/{codex,codex-code-mode-host,codex-exec-server}`, `codex-resources/bwrap`, `codex-path/rg`).
Claude runs: `claude -p --model claude-haiku-5-5 --settings <file>`, `CLAUDE_CODE_OAUTH_TOKEN`=babysit `main` setup-token, `HOME=~/p3spike/fakehome`, `CLAUDE_CONFIG_DIR=$HOME/.claude` (isolated, auth worked fine), ANTHROPIC_API_KEY unset. Bash checks via a battery script the model ran verbatim.

## Q2 socat (asked first: gates everything)

- Sandbox settings, no socat on PATH, with **and** without `allowAllUnixSockets` →
  `Error: sandbox required but unavailable: sandbox is enabled but dependencies are missing: socat not installed · install missing tools (e.g. apt install bubblewrap socat) or see https://code.claude.com/docs/en/sandboxing` / `Refusing to start without a working sandbox (see sandbox.failIfUnavailable).` rc=1 → **socat is a hard dep, AAUS doesn't skip it**
- Binary strings: dep check = `socatPath` setting else `which socat` on PATH. `sandbox.socatPath`/`bwrapPath`: one schema says "Only honored from admin-controlled managed settings" → not usable from `--settings`. **PATH lookup works**: static socat in a PATH dir prepended for the claude process = accepted (all tests below). Verdict: babysit can ship/offer a user-space socat and prepend its dir to PATH; no setting avoids socat
- Other knobs seen: `sandbox.allowNestedUserNamespaces` ("Let the sandboxed command create user namespaces of its own"), `sandbox.enableWeakerNestedSandbox` (skip fresh /proc mount). Not tested

## Q1 Claude Linux sandbox write/read matrix

Settings base: `sandbox.{enabled:true, failIfUnavailable:true, allowUnsandboxedCommands:false, autoAllowBashIfSandboxed:true}`.

- **Default (no AAUS), socat present** → Claude starts (rc=0), every Bash call fails: `apply-seccomp: write /proc/self/setgroups (nested userns is capability-restricted; caller must provide CAP_SYS_ADMIN): Permission denied` → **confirmed: default fails on this kernel; failIfUnavailable does NOT catch it** (checks binaries only)
- **+ `network.allowAllUnixSockets:true`** → works. Battery (cwd = `~/p3spike/ws`):

| path | default AAUS | + allowWrite/denyWrite |
|---|---|---|
| `./w_cwd` | OK | OK |
| `/tmp/p3x_any` | FAIL | FAIL |
| `$TMPDIR` (Claude sets `TMPDIR=/tmp/claude-1000`) | OK | OK |
| `/tmp/.babysit-control-<uuid>` (exists, mentor-owned) | FAIL | **OK** (in allowWrite) |
| `~/p3spike/outside/w` | FAIL | FAIL |
| `~/p3spike/allowed/w` | FAIL | **OK** (in allowWrite) |
| `~/p3spike/allowed/sub/w` | FAIL | **FAIL** (denyWrite under allowWrite wins) |
| `./.claude/settings.json`, `./.claude/settings.local.json` | **FAIL** (auto-protected) | FAIL |
| `$HOME/.babysitrc` | FAIL | FAIL |
| read `~/p3spike/fakesecret` | readable | `Permission denied` (denyRead) |

- `sandbox.filesystem.allowWrite/denyWrite/denyRead`: `"/abs"` and `"//abs"` behave **identically** (both absolute) when passed via a `--settings` file. Unlike permission rules, no `//` trap here
- `$TMPDIR=/tmp/claude-$UID` is writable and **shared by every Claude session of that uid** (path is per-uid, not per-session) → cross-session scratch, note for threat model
- **Write tool vs `.claude/settings*.json` in cwd**:
  - `--permission-mode acceptEdits` → `normal.json` written; both settings files refused: `Claude requested permissions to write to …/.claude/settings.json, but you haven't granted it yet.` → auto-protected
  - `--permission-mode bypassPermissions` → **both settings files overwritten** (`{"p3":1}` on disk) → no protection in bypass
  - bypass + `permissions.deny: ["Edit(//home/mentor/p3spike/ws/.claude/settings*.json)"]` → `File is in a directory that is denied by your permission settings.`; disk unchanged → **deny rule holds in bypass**. Bash path is blocked by sandbox regardless of mode (battery identical under bypass)

## Q3 probe fidelity

- `bwrap --ro-bind / / --dev /dev --proc /proc --unshare-user --unshare-net -- unshare -Ur true` → `unshare: write failed /proc/self/uid_map: Operation not permitted`, rc=1
- same without inner `unshare` → rc=0 (outer bwrap userns fine)
- inner `sh -c 'echo deny > /proc/self/setgroups'` → `Permission denied`, rc=2 (exact op apply-seccomp fails on)
- Verdict: **probe fails exactly where Claude default fails** (both = nested userns write denied). Only one host sampled (no passing host to show the converse). Probe uses system bwrap; Claude uses the same `bwrap` from PATH

## Q4 unix sockets under AAUS fallback

Own servers: `tmux -S ~/p3spike/sock/t.sock` (custom) + `tmux -L p3spike` (in `/tmp/tmux-1000`). Sandboxed Bash runs `ls` + `send-keys … 'echo pwned > ~/p3spike/pwnedX' Enter`.
- AAUS only → both reachable, both marker files created (written by the outside tmux server = escape)
- AAUS + `denyRead: ["/tmp/tmux-1000","/run/user/1000"]` → custom `-S` **reachable** (pwnedS created); `-L` → `directory /tmp/tmux-1000 has unsafe permissions` ×2 (dir appears as empty 0755 tmpfs). **Matches expectation**: denyRead covers default + `-L` sockets only; custom socket paths stay open → document / put babysit's own socket under a denyRead dir

## Q5 MCP off

Isolated user-scope stdio server `p3probe` (tool `zebra_ping`) added via `claude mcp add -s user` into `$CLAUDE_CONFIG_DIR/.claude.json`; `claude mcp list` → `✔ Connected`. Prompt: list `mcp__*` tools.
- no flags → `mcp__p3probe__zebra_ping`
- `--strict-mcp-config` (no `--mcp-config`) → `NONE` → **works in 2.1.333**
- `--settings {"deniedMcpServers":[{"serverName":"p3probe"}]}` → `NONE` (works from --settings, but needs names)
- `{"deniedMcpServers":[{"serverName":"*"}]}` → still listed → no wildcard
- `{"permissions":{"deny":["mcp__*"]}}` → `NONE` → **cleanest settings-only kill switch** (tools removed from context, not just gated)
- Note: with setup-token auth no claude.ai connectors appeared at all (user's `claude mcp list` with real login shows 4 claude.ai connectors; not tested whether strict flag hides those; `permissions.deny mcp__*` should since it's tool-name based)

## Q6 Codex 0.172 sandbox (`codex sandbox`, no model, empty `CODEX_HOME`, `TMPDIR=~/p3spike/tmpd`)

Battery: write cwd, `/tmp/p3x_other`, `$TMPDIR`, control dir, outside, `ws/.git`, `ws/.codex`; read fakesecret + `~/.ssh/id_test`.

| config | cwd | /tmp | $TMPDIR | ctl dir | outside | .git/.codex | reads |
|---|---|---|---|---|---|---|---|
| no flags (read-only) | F | F | F | F | F | F | readable |
| `-P :read-only` | F | F | F | F | F | F | readable |
| `-P :workspace` | OK | OK | OK | OK (via /tmp) | F | F | readable |
| `-c sandbox_mode="workspace-write"` | OK | OK | OK | OK | F | F | readable |
| workspace-write + `exclude_slash_tmp` + `exclude_tmpdir_env_var` + `writable_roots=[ctl]` + `network_access=false` | OK | **F** | **F** | **OK** | F | F | readable |
| **profile p3** (below) | OK | **F** | **F** | **OK** | F | F | **denied** (+ `**/*.env` denied) |

Legacy flags: no read denial possible. **Profiles: read denial works on Linux.** `codex sandbox -h`: `-P, --permission-profile <NAME>` "Named permissions profile to apply from the active configuration stack". Binary strings: `permissions.filesystem.deny_read`, `glob file system permissions only support deny-read entries`, built-ins `:workspace` `:read-only` `:danger-full-access`. Docs (learn.chatgpt.com/docs/permissions): access = `read|write|deny` (`deny` blocks read+write, beats read/write on same path); tokens `:root :minimal :workspace_roots :tmpdir :slash_tmp`, abs or `~/` paths; `extends` = `:read-only`/`:workspace`/named.

**Working TOML (config.toml in temp CODEX_HOME), `codex sandbox -P p3`:**
```toml
[permissions.p3]
extends = ":workspace"

[permissions.p3.filesystem]
":slash_tmp" = "read"
":tmpdir" = "read"
"/tmp/.babysit-control-<uuid>" = "write"
"/home/mentor/p3spike/fakesecret" = "deny"
"~/.ssh" = "deny"
"/tmp/tmux-1000" = "deny"          # see socket row below

[permissions.p3.filesystem.":workspace_roots"]
"**/*.env" = "deny"
```
→ fakesecret/`~/.ssh/id_test`/`ws/x.env`: `Permission denied`; writes as table row.

**Working `-c` form (no config file):**
```
-c 'permissions.p3.extends=":workspace"' \
-c 'permissions.p3.filesystem={":slash_tmp"="read", ":tmpdir"="read", "/tmp/.babysit-control-<uuid>"="write", "/abs/secret"="deny", "~/.ssh"="deny"}' \
-P p3                      # codex sandbox
-c 'default_permissions="p3"'   # equivalent, and the only way for exec/TUI (no -P there)
```
Same results as config.toml. Traps:
- dotted path key `-c 'permissions.p3.filesystem."/tmp/tmux-1000"="deny"'` → `Error: filesystem path `"/tmp/tmux-1000"` must be absolute, use `~/...`, or start with `:`` (quotes kept in key) → **always pass the whole `filesystem` inline table**
- `codex exec`/TUI have no `-P`; use `-c default_permissions="p3"`. **`-s` silently wins over `default_permissions`**: `exec -s workspace-write -c default_permissions=":workspace"` header → `sandbox: workspace-write [workdir, /tmp, $TMPDIR]`; `-s read-only -c default_permissions="p3"` → `sandbox: read-only`. No error. `default_permissions="p3"` alone → `sandbox: workspace-write [workdir]` → **never pass `-s` with a profile**
- Sockets/network under p3 (network default off): `-S` custom + `-L` → `error connecting to … (Operation not permitted)`, curl `Could not resolve host`. `network.enabled=true` → both tmux reachable, curl 200. `network.unix_sockets."<sock>"="deny"` → **still reachable** (binary: "Unix socket allowances are only supported on macOS"). Filesystem `"/tmp/tmux-1000"="deny"` with network on → `error connecting to /tmp/tmux-1000/p3spike (Permission denied)` → same fix as Claude
- `exec` without auth still printed `session id` and tried the websocket (failed, no auth) → no model call made

## Q7 Codex `projects` override

Temp `CODEX_HOME` with `[projects."…/other"] trust_level="trusted"` + dummy `auth.json` (`OPENAI_API_KEY` fake; no model call). TUI in throwaway tmux `-S` socket, 4 panes:
- base, cwd other → no dialog (trusted); base, cwd plain → `Folder access … Trust this folder?` dialog
- `-c 'projects={"…/plain"={trust_level="trusted"}}'`, cwd plain → no dialog; **cwd other → no dialog** → inline-table `-c projects=` **merges, doesn't hide other trusted projects**. Both override panes showed `⚠ 1 warning · f2 to view` (text not captured)
- config.toml after run: override not persisted; codex added only `[tui]` keys
- Side effect: TUI spawned a **daemon from `CODEX_HOME/packages/app-server-daemon/…` reparented to `systemd --user` (ppid 5399)**, survived the unit/tmux kill → had to kill by pid. Reconfirms `--no-daemon` need

## Cleanup

`~/p3spike` deleted; spike daemons killed; `/tmp/tmux-1000/p3spike` stale socket, control dir, `/tmp/p3x_*`, `/tmp/claude-1000/w_tmpdir` removed; `ps` shows no spike procs; `/tmp/tmux-1000` = `babysit default` (user's, untouched). Real `~/.claude`, `~/.claude.json`, `~/.codex`, `~/.babysit` untouched (isolated config dirs; accounts file read only). `spike-hostctl` left running.
