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
- Web stamps `user` from the cookie on every request it writes. Never from the body.
- New host kinds: `user_accept { invite_sha256, token_sha256 }` (no session needed), `user_save { user }` (admin), `user_disable { id, disabled }` (admin), `merge_branch { babysit_id }` (admin), `ready { babysit_id, ready }` (owner), `login_add { name, token }` (own login; admin may target host).
- Monitor state publishes `owner` (missing = admin). Fleet entries, receipts/results, asks, artifacts carry `owner` / `user`.

## Records
- Launch records get `owner` (user id). Set by the web op child from the request's `user`; CLI launches = admin. Inherited by fork, resume, restart, recover, wake. Missing = admin everywhere (no `undefined === undefined`).

## Enforcement (host)
- `src/users/grants.js`:
  - `owns( user, record )` → admin, or `user === ( record.owner || 'admin' )`.
  - `KIND_POLICY` row for every HOST_KIND and MONITOR_KIND: `owner` | `admin` | `self` | `shared`. Test fails if a kind is missing.
  - `launch_refusal( user, mode )` → null or a message. Checks after resolution in `start.js` right before Docker.
- Sub-user launch profile (applied in start.js / docker run when owner ≠ admin): no host runtime, no docker, no read-transcripts; devices/ports/env/mounts ⊆ grants (mount bound read-only unless grant writable); workspace realpath under `grants.folders ∩ web.roots` (repos only); regular mode forces clone with `pull: false`, no chmod fix, `/original:ro`; `env_exclude` = every rc name not granted + `GH_TOKEN`; `include_host_preferences: false`; `~/.agents:ro`; `GIT_AUTHOR_*`/`GIT_COMMITTER_*` from user record; credentials only granted/own logins; state volumes `state_volume( agent, owner )` (admin keeps legacy names); session cap counts live launches.
- Sub-user prompt lines: `~/.agents` read-only; "Babysit gives you no GitHub credentials. You can push only if the repo's own local .env files hold a GitHub token. Otherwise commit to your branch and mark it ready to merge."
