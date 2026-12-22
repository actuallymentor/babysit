# Multi-user contract (lanes build against this)

Threat model: trusted colleagues. Guards stop accidents and keep powerful tools from inexperienced users. No request crypto, no hostile-tenant isolation.

## Identities
- Admin id: `admin`. Comes from today's `access/access.json` (unchanged file). `write` role → admin, `read` → admin with view-only role.
- Sub users: `access/users.json` (0600, host-written only, atomic rename, web mounts `access/` read-only):
  ```json
  { "protocol": 1, "users": [ {
      "id": "u_<12 hex>", "name": "Ada", "disabled": false, "created_at": "ISO",
      "token_sha256": "<64 hex>|null", "invite_sha256": "<64 hex>|null", "invite_expires_at": "ISO|null",
      "git_name": "Ada L", "git_email": "ada@x",
      "grants": {
        "folders": [ "/realpath" ], "devices": [ "adb" ], "ports": false, "env": false,
        "rc_names": [ "NPM_TOKEN" ], "mounts": [ { "name": "share", "writable": false } ],
        "logins": [ "default" ], "session_cap": 4
      } } ] }
  ```
- Module `src/users/store.js` (shared, host + CLI): `read_users()`, `find_user( id )`, `ADMIN_ID`, `is_admin( id )` (missing/undefined/`admin` → true), `write_users( mutate )` under lock.

## Wire
- Both protocol copies (`src/web_bridge/protocol.js` == `web/server/protocol.js`, byte-identical) accept optional `user` (`/^(admin|u_[a-f0-9]{12})$/`) on every host and monitor request. Absent = admin (old web).
- Web stamps `user` from the cookie on every colleague request it writes (admin: none). Never from the body.
- New host kinds: `user_accept { invite_sha256, token_sha256 }` (no session needed), `user_save { profile, invite? }` (admin; NOT `user`: that key is the requester stamp, lane A1 renamed it in both protocol copies), `user_disable { id, disabled }` (admin), `merge_branch { babysit_id }` (admin), `ready { babysit_id, ready }` (owner), `login_add { name, token }` (own login; admin may target host).
- Monitor state publishes `owner` (missing = admin). Fleet entries, receipts/results, asks, artifacts carry `owner` / `user`.

## Records
- Launch records get `owner` (user id). Set by the web op child from the request's `user`; CLI launches = admin. Inherited by fork, resume, restart, recover, wake. Missing = admin everywhere (no `undefined === undefined`).

## Enforcement (host)
- `src/users/grants.js`:
  - `owns( user, record )` → admin, or `user === ( record.owner || 'admin' )`.
  - `KIND_POLICY` row for every HOST_KIND and MONITOR_KIND: `owner` | `admin` | `self` | `shared`. Test fails if a kind is missing.
  - `launch_refusal( user, mode )` → null or a message. Checks after resolution in `start.js` right before Docker.
- Sub-user launch profile (applied in start.js / docker run when owner ≠ admin): no host runtime, no docker, no read-transcripts; devices/ports/mounts ⊆ grants (mount bound read-only unless grant writable); workspace realpath under `grants.folders ∩ web.roots` (repos only); regular mode forces clone with `pull: false`, no chmod fix, `/original:ro`; `env_exclude` = every rc name not granted + GitHub token names unless `grants.env` ("host env": the only thing it controls is the host GitHub login, gh profile too; `--host-env` in the CLI); `include_host_preferences: false`; `~/.agents:ro`; `GIT_AUTHOR_*`/`GIT_COMMITTER_*` from user record, except a variable granted by name in `rc_names`, not excluded by the launch and not isolated, whose host value is set wins; committer follows the resolved author (2.63, `colleague_git_identity`). Since 2.63 colleague `env_exclude` KEEPS git names (record persists picks); only `BABYSIT_RC_EXCLUDE` drops them for colleagues (src/docker/run.js); credentials only granted/own logins; state volumes `state_volume( agent, owner )` (admin keeps legacy names); session cap counts live launches.
- Sub-user prompt lines: `~/.agents` read-only; "Babysit gives you no GitHub credentials. You can push only if the repo's own local .env files hold a GitHub token. Otherwise commit to your branch and mark it ready to merge."

## Published state (host → web)
- Monitor state file adds `owner` (missing = admin). Fleet session entries add `owner`. Thread docs add `owner`.
- `results.json` entries add `user` (requester). Asks add `owner` (asking thread's owner). Artifact index entries add `owner`.
- Prefs: admin keeps `state/host/prefs.json`; colleague prefs publish to `state/host/prefs-<user_id>.json`. Notify levels live inside each user's prefs.
- `state/host/users.json` is NOT published: the web reads `access/users.json` directly (read-only mount) and strips hashes before sending anything to a browser.

## Web API (server → app)
- `GET /api/me` → `{ role, user: { id, name, admin, grants } }` (admin: `grants: null`).
- `GET /api/users` (admin only) → `{ users: [ { id, name, disabled, invited, invite_expires_at, git_name, git_email, grants } ] }` (no hashes).
- `POST /api/invite` `{ invite, token }` (no cookie): web hashes both, writes host `user_accept`, waits ≤10 s for users.json to show the token hash, then sets the login cookie. The browser generated `token` and shows it once.
- Everything else unchanged; host kinds keep going through `POST /api/host`. The server stamps `user` on every COLLEAGUE request it writes (admin requests carry none, so pre-multi-user monitors keep working) and filters every read by `visible( user, owner )`.
- `user_save` result (`results.json`, only visible to admin) carries `{ id, invite_url_path }` when an invite was made: `/invite#<invite>` (the plaintext invite rides only in this admin-only result).

## Host notes (lane A1, as built)
- Lifecycle children get `BABYSIT_WEB_USER=<admin|u_…>` (`WEB_USER_ENV` in src/web_host/spawn.js); the op JSON carries no user. `cmd_web_op` takes it once (`take_web_user`, deletes it from env) and passes `cmd.web_user` to start.js; a plain CLI launch never reads the env (no leak into tmux/monitor).
- Colleague files: `~/.babysit/users/<id>/web-prefs.json`, `~/.babysit/users/<id>/claude-accounts.json` (src/users/files.js). Published colleague prefs: `state/host/prefs-<id>.json` with `kind: "prefs", user: <id>`.
- Published `owner` everywhere is normalised (`admin` when the record has none). Fleet history and monitor state also carry `ready_to_merge`. Public links carry their artifact's `owner`.
- Results entries: `user` (requester, `admin` when absent). `merge_branch` result ref: `{ babysit_id, ref, branch }`, ref = `refs/heads/users/<slug>-<last 6 of id>/<branch>` (admin `users/admin/`), fast-forward only (non-ff refused); `user_save`: `{ id, invite_url_path? }`; `user_accept`: `{ id }`.
- fleet `host_features` gains `users`.

- Council fixes (2026-12-20): one running-launch counter + disable effects in `src/users/sessions.js` (dispatcher, start.js, `babysit web user disable`); re-invite nulls `token_sha256`; monitor refuses disabled/missing colleagues; restart/fork/launch refused on effective launch (`stored_launch_options`) + permitted `account` before any op; colleague container rc built from scratch (`colleague_babysitrc`), git identity names never in a colleague's env_exclude.
- Council round 2 fixes (2026-12-20): ONE restart grant pre-check in `restart_session` (`restart_grant_refusal`, src/cli/launch_owner.js) for every route; the dispatcher no longer pre-checks restarts. `disabled` refuses only when the colleague acts (`actor` = web op user); the admin may resume/fork/restart their threads (their accounts stay listed). `ready_to_merge` inherited on resume. Archive drops snooze from the owner's prefs. Colleague credentials: `colleague_credential_options` (granted logins only, OpenCode's lent Codex login needs `codex`, `write_back: false`), applied in start.js and the monitor. Session cap counts records started < 5 min ago even without tmux. merge_branch: full `refs/heads/` symbolic ref, `--no-write-fetch-head`, async git. `user_save` edit without grants keeps them. `babysit web user` saves through `save_user_profile` / `set_user_disabled`; shared `profile_problem` adds name clash, email, known mounts/logins, refuses login `claude`.

- 2.63: admin-only host kind `setting { name, value? }` (no value = clear) for Babysit settings (`SETTING_NAMES` in both protocol copies == `SETTINGS` keys in src/settings/store.js). Fleet `settings: [ { name, label, hint, set, on_host } ]`, never a value; colleagues get `settings: []` (web/server/scope.js).
