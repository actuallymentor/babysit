# Web restart-with-options (2026-12-10)

Decision artifact: https://claude.ai/artifact/RBzcCoEuQiLJsic3ZvS2s7 (slug c3e4445f-d4ba-45d9-b0dd-ddb3c7ee93b6)
Picks live in its db: collection `decisions`, doc per id (trigger, layout, devices, extras, restart_extras, bulk) → { choice, comment }. Read with db_list.

Backend facts found:
- CLI restart already changes switches via `restart_from_menu` (src/cli/launcher.js) → `{ modes, passthrough, account }`; `restart_session` forwards `modes` into resume.
- Web op `restart` (src/web_host/op.js) passes `choose: () => undefined` → switches never change. Plumb `op.modes` through `choose`.
- Web launch fields allowlist: dispatcher.js:225 + `launch_argv` (op.js) — only agent/mode/yolo/clone/loop/docker/name/account/dns. Devices etc. need adding there.
- Restart: agent, clone, host fixed; sandbox refused (no conversation storage).

## Round 1 picks (confirmed)
trigger=always open sheet · devices=master switch + kind chips · extras=ports, ignore AGENTS.md, host (new only), env-exclude · restart_extras=continue switch + account · bulk=plain confirm · layout=chips mixed with common/advanced (user comment).
Round 2 open (db ids hybrid, visible, ports, env): chip/advanced mix, chips outside Options, ports input, env-exclude input.

## Round 2 picks (confirmed)
visible=common chips always visible (only Advanced collapses; Account+DNS move into Advanced) · ports=chip input · env=chips of host ~/.babysitrc group names (new host field).
Devices behaviour (user comment): Devices chip on = all kinds and hides kind chips; tagging all 4 kinds collapses into Devices on; kinds show whenever Devices isn't fully on.
Round 3 open (db ids placement, partial): kind-chip placement, partial Devices chip look.

## Round 3 picks (confirmed)
placement=inline (kind chips after Devices in same row, thin divider) · partial=badge (Devices outlined + "n/4" count). Shipped in 2.38.0 (branch feat/restart-options).
