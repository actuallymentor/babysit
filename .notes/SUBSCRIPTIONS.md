# Subscriptions in the web UI (2026-12-30)

Ask: add, remove, pause subscriptions per coding agent in the web app, and rank them (top = default).

## Rules
- One ordered list per agent (Claude, Codex, Antigravity). A new thread takes the first that is not paused and has ≥ 5% left; if all are low, the one with most left.
- Paused = never picked: not by launches, not by Claude's limit switch, not by `--account`. Running threads keep theirs until a Claude restart.
- Claude threads move between subscriptions (limit, restart). **Codex and Antigravity threads stay on the one they started with**, paused or not: Codex reasoning is encrypted per organization, resuming under another account can fail with `invalid_encrypted_content` (openai/codex #3942, #13724, #54542).
- `default` = this computer's own login (rc token, `~/.codex/auth.json`, agy keyring/file). It can be paused and ranked. Only Claude's managed rc block can be removed from the web.
- Host-runtime Codex threads always use the computer's own login.
- Admin only. Colleagues keep the paste form for their own Claude tokens; their `codex`/`antigravity` grant covers whichever login the ranking picks.

## Sign-in
Runs in a throwaway container of the agent image: works without host CLIs, never touches the host keyring.
| Agent | Command | Web shows | Needs a code back |
| --- | --- | --- | --- |
| Codex | `codex app-server`, `account/login/start {type:chatgptDeviceCode}` | link + code | no; device login must be on in ChatGPT security settings |
| Antigravity | `agy login --no-browser` | link | yes, stdin |
| Claude | `claude setup-token` in tmux (1000 columns) | link | yes, typed in the pane; prints `sk-ant-oat…` |

## Storage
- `~/.babysit/subscriptions.json`: `{ version, order: { agent: [names] }, paused: { agent: [names] } }`, no secrets
- Claude tokens stay in `claude-accounts.json`; Codex/Antigravity: `~/.babysit/logins/<agent>/<name>/<file>` (0600)
- Session record: `logins: { codex, antigravity }` = chosen names; `claude_account` as before

## Wire
- fleet (admin) `subscriptions: [ { agent, name, default, paused, added_at, expires_at, removable } ]`, in rank order per agent
- `subscription { op: order, agent, names } | { op: pause|unpause|remove, agent, name }`
- `signin { op: start, agent, name }` → `ref { id, url, code, needs_code }` · `{ op: code, id, code }` · `{ op: check, id }` → `ref { state: waiting|done|failed, message }` · `{ op: cancel, id }`

## Terms (check before a public launch)
Anthropic: developers may not "collect, store, or intermediate" Claude logins; own use of the unmodified CLI is fine. Codex docs: one `auth.json` per serialized stream; Babysit already shares it through its sync.

## Decided in review (2026-12-30)
- A Codex/Antigravity thread whose login was removed is refused, never re-picked. Removing one in use is refused.
- `session.logins[ agent ] = false` means none (all paused): the monitor must not lend this computer's own.
- Every reader of a state volume passes `session.logins?.[ agent ]`: added Antigravity logins have their own volume.
- Accepted: two OpenCode threads in one folder share `auth.json`, so the later one's lent Codex access token serves both (it is stripped before any write back). After a removal, another account added under the old name is not noticed.
- Claude subscriptions can't be named after an agent: colleague grants list both, so `codex` would hand a Claude token to everyone with the Codex grant.
- Removing Claude's own token also pauses `default`: running monitors keep the token in their env. `auth init` unpauses it.
- Accepted: removing a login in the seconds a thread on it starts is not noticed; that thread must have it added again to resume.
- Accepted: a thread whose removed Claude subscription hits its limit does not switch when only one other is left; a restart moves it.
- Council, 4 rounds: averages 6 / 6.3 / 7.2 / 6.7. Accepted: an rc `OPENAI_API_KEY` stays in containers when Codex is paused (projects need it); a locked OS keyring reads as signed out; removing deletes Babysit's copy and revokes nothing at the provider; an unreadable `subscriptions.json` reads as nothing paused.
