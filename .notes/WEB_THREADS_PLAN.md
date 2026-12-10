# Web threads plan v2 (2026-11-30)

> **2.39.0:** the Brief is removed — `brief.json`, `/api/brief`, `brief_seen_at`, `last_active_at` below are historical.

Product decisions: `WEB_THREADS_DECISIONS.md` (source of truth). This file = architecture, contract, lanes.
v1 → v2: phoneafriend (Codex gpt-6.1-sol × DHH/Linus/Jobs/Primeagen/de Raadt), consensus findings adopted. Reviews: see TIMELINE 2026-11-30.

## Shape

```
container ──babysit ask──▶ control store ──▶ monitor (per launch, host)
                                              ├─ ingester: native transcript → journal (cursored, deduped)
                                              ├─ TL;DR + summary + plan (small model)
                                              ├─ readiness predicate → queue executor → idle rules
                                              ├─ asks intake + pending ask deliveries for its repo
                                              └─ publish state/<sid>.json, threads/<thread_id>.json
dispatcher (user service, host)
  ├─ claims host-- requests with durable receipts: launch, close, resume, recover, restart, rename, account, archive, prefs, ask, queue (dormant threads)
  └─ publishes fleet.json, prefs.json, asks.json, brief.json, closed thread docs; backfills journals from transcript archive
babysit-web (sealed): reads bridge, SSE, writes bounded requests + attachment spool
```

## Identities
- `thread_id`: stable across restart / resume / recover successors = first `babysit_id` of the chain (new session record field, inherited by successors; existing records: walk `resumed_from`). Fork = new thread; `--takeover` transfers queue explicitly
- `babysit_id` + `epoch` + pane: launch identity, used to fence commands (existing)
- Journal, queue, pins, labels, notify level, deep links: keyed by `thread_id`

## Host stores (lane 0 ships these APIs; everyone else calls them)
All under `~/.babysit/`, mutate via `with_lock(path, fn)` (short lock, revision bump, atomic write). Never written from the bridge.
- `threads/<thread_id>/journal.jsonl` + `cursor.json` (per source transcript: file id + byte offset/sqlite rowid) + `meta.json` (summary, plan, stats, notify level)
- `threads/<thread_id>/queue.json` `{rev, seeded, paused, items:[{id, text, trigger: idle|at|repeat, at?, busy: wait|interrupt, state: pending|sending|delivered|uncertain, source: web|cli|yaml|loop|ask}]}`
- `asks/<repo_key>.json` `{rev, asks:[{id, thread_id, babysit_id, agent, text, created_at, status: open|resolved|dismissed, response?, delivery?: {state: pending|queued|delivered, thread_id?}}]}`
- `web-host/receipts/<request_id>.json` `{state: claimed|done|failed, result, ref}` (kept 7 days)
- `web-prefs.json` `{rev, pins, labels, label_colors, view, notify:{thread_id: needs|turn|mute}, last_active_at, brief_seen_at}`

## Bridge files (host → web)
| Path | Writer | Content |
|---|---|---|
| `state/<sid>.json` | monitor | existing + `thread_id`, `forked_from`, `capabilities` (request kinds/actions this monitor accepts), `ready` (bool), `blocked` (dialog / auth / limit / continuation / background / unknown / null), `needs` (ask / stuck / auth / done / dry / null), `queue` (items, paused), `summary`, `plan`, `stats`, `versions` |
| `threads/<thread_id>.json` | monitor live, dispatcher closed | `{protocol, thread_id, launches:[babysit_id], entries:[newest ≤ 500 or ≤ 1 MB], tools:[≤50], updated_at}` |
| `fleet.json` | dispatcher | `{roots, repos:[{key, path, name, recent_at}], presets:[{id, repo_key, label}], history:[closed threads ≤200], recover:[{id, name, blockers}], version}` |
| `prefs.json`, `asks.json` | dispatcher | published copies of host stores (asks: open + last 50 closed) |
| `brief.json` | dispatcher | accumulated since `brief_seen_at` from full host journals (never truncated by transport caps; summarised per thread when large) |
| `host-results.json` | dispatcher | recent receipts (UI convenience; receipts are the truth) |

Journal entry `{id, at, kind: user|reply|tldr|event|ask, text, source_id?, turn_id?, meta?}`; `source_id` dedupes transcript records. Events: launch, close, recover, restart, account, queue, limit, freeze, unfreeze, rule, dialog.

## Requests (web → host)
Common: strict keys, O_NOFOLLOW, nlink 1, 24 KB, TTL 20 s, write role. `request_id` = client operation id, REUSED on retry; hosts dedupe via receipts.
- Monitor `requests/<sid>--<epoch>--<uuid>.json`, kinds:
  - `text` (existing): add optional `attachments: [id ≤4]`
  - `action` (existing): read, shelve, freeze, unfreeze, restart, force_restart
  - `keys`: up to 8 of esc, enter, up, down, tab, ctrl_c
  - `queue`: `op` = add, update, remove, move, pause, resume, clear or ack_uncertain
- Dispatcher `requests/host--<uuid>.json`, kinds:
  - `launch {repo_key, agent, mode, yolo, clone, loop, docker, name?, account?, message?, preset_id?}`: repo and preset are IDs that fleet.json publishes, never paths
  - `close {babysit_id, epoch}`: must equal the live launch, so a replaced launch is rejected; done under the lifecycle lock
  - `resume {thread_id}`, `recover {id}`
  - `restart`, `freeze`, `archive {babysit_id, epoch}`: these run for many sessions; `bulk` is several requests, one receipt each
  - `rename {thread_id, name}`, `account {babysit_id, epoch, account}`
  - `prefs {patch}`, `notify {thread_id, level}`
  - `ask {ask_id, op: respond|dismiss, text?, deliver: idle|now}`
  - `queue {thread_id, …}`: for dormant threads; edits the store directly
- Attachments: web writes `uploads/<uuid>.<png|jpg|webp|gif>` (≤5 MB each, ≤20 files or 50 MB in total, expire after 1 h). The monitor claims the file by rename into host staging, checks its magic bytes and size, and runs `docker cp` to `/tmp/babysit-attachments/<uuid>.<ext>`. The host generates the destination. Requests carry IDs only.
- Container → host: control op `ask` with a `text` payload of at most 4000 characters; `value` stays at 160.

## Authorization (dispatcher, one function)
`authorize_workspace(path)`: realpath must sit under a realpath of `web.roots` from `~/.babysitrc.yaml`, and must be an existing directory. It is applied to launch, resume, recover and restart; for the last three it checks the saved workspace.
- **Presets:** only `babysit.yaml`, and `*.yaml` in `babysit/` or `--config DIR/` sets found inside authorized repos. They are listed by ID and resolved on the host right before use, so the web can never name a config path.
- **Launch:** the CLI is run with an argv array, no shell.
- **No roots configured:** the web cannot launch, resume, recover or restart. Close, freeze, rename and prefs still work.

## Dispatcher process ownership
Launched sessions must not live in the dispatcher's cgroup (GOTCHA 133). On systemd, launch each one via `systemd-run --user --scope --collect` and give the unit `KillMode=process`. On launchd, set `AbandonProcessGroup`. Required test: restart and stop the dispatcher while a web-launched session runs, and confirm the session and its credential sync survive.

## Readiness and delivery
- `ready` = activity idle, a composer positively identified on screen, no approval/login/limit dialog, no waiting signals, continuation settled, not frozen, and the root turn is completed per launch-channel events.
  - Codex subagents show nothing in the pane (GOTCHA 169), so Codex also needs a completed root turn and no open subagent events.
  - Unknown screen means not ready.
- `finished` (Needs-you "done") = ready AND a turn completed since the last read.
- Queue selection, each tick while ready:
  1. Take the first eligible non-repeat item, keeping user order: `idle` once ready for 5 s; `at` once due (busy=wait items wait for ready; busy=interrupt items send even when not ready, but never into a dialog).
  2. Otherwise a `repeat` item, once ready for the loop idle timeout.
  3. Otherwise the existing idle rules.
- Delivery state machine: pending → sending (persisted before typing) → delivered (persisted after the paste is acknowledged). A `sending` item found at startup becomes `uncertain`; the UI shows it with Resend or Drop, and it is never replayed automatically.
- Seeding: only when `seeded` is false, i.e. on the first launch of a thread. Sources are `--loop` / `launch: loop` (a repeat item, text from LOOP.md resolution) and `launch: queue:` items. Successor launches inherit the store as-is, so deletes, edits and pauses survive. `apply_loop` stops inserting an idle rule, and the control `loop` toggle adds or removes the repeat item.
- CLI: `babysit queue <n|id> ["text"] [--at HH:MM] [--repeat] [--interrupt] | --list | --remove N | --clear | --pause | --resume`, via the store API.

## Journal (projection, rebuildable)
- **Ingester:** reads native transcripts incrementally from cursors.
  - Live launches are read through `docker exec` into the container; existing state_readers/handoff Python is reused and extended.
  - Closed or older threads are read from `~/.babysit/transcripts`.
  - It emits `user` (terminal input included; Babysit's own launch prompt skipped), `reply` (root final replies only), tool records (for the debug drawer), todos/plan and usage.
- **Wakeups:** a completion event, at most every 60 s while running, and at startup/recovery/close (to reconcile).
- **Backfill:** the dispatcher ingests existing threads from the archive on first run and on demand.
- **OpenCode:** best effort (sqlite via `isolated_sqlite`).
- **Monitor-written entries:** events, TL;DRs and ask entries.

## TL;DR + summary
- **When:** at turn end, and every 10 min while running. Skipped when the new transcript text is under 200 chars.
- **Model output:** JSON `{substantial, tldr ≤160, summary ≤600, plan[]}`. An entry is written only if `substantial` is true. Summary and plan refresh at every turn end.
- **Claude:** host fetch with the session account's setup-token and haiku (a body-reading variant of `claude_header_request`). Other routes use a judge-style `docker exec claude -p --model haiku`.
- **Codex / OpenCode:** judge-style `docker exec codex exec` with `codex_small_model` (a config default; verify the model name during the build).
- **Limits:** one call in flight per session; failures are logged and skipped. Kill switch: `web.summaries: false`.

## Asks
- `babysit ask "…"` is non-blocking: the monitor appends to the repo's ask store and writes a journal `ask` entry. The system prompt gets one line about it (all modes). `.notes/HUMAN.md` is ignored.
- **Respond:** one locked write records the response and `delivery.pending`, and sets the ask to `resolved`.
  - The monitor of the asking thread (if live), or else any ready monitor in that repo, claims pending deliveries under the lock and enqueues `"This is a response to your note: <ask>\n\n<text>"`. It uses `deliver=idle` unless the user chose now.
  - With no live thread, the delivery stays pending at repo scope and the UI shows "waiting for a session". The next launch or resume in that repo claims it.

## Web server
- `GET /api/stream` (SSE): sends a snapshot, then diffs every 1 s from timer reads (not inotify), with 25 s heartbeat comments. Uses cookie auth; polling fallback stays. Docs: proxy buffering off.
- Endpoints:
  - `GET /api/threads/:thread_id`, `/api/fleet`, `/api/asks`, `/api/brief`
  - `POST /api/host` (dispatcher kinds), `POST /api/sessions/:id/queue|keys`, `POST /api/uploads` (writes to the spool, enforces quotas)
- Computes the Needs-you ranking and cost share (thread tokens ÷ all tokens in the window × window used %).
- Capability check: rejects kinds a monitor doesn't advertise (409 "restart session to enable").

## Web app (new shell, same stack)
All products features per decisions file. Every control maps to a request kind above; close (menu, `x`, bulk) always opens a confirm. Old monitors: panels hidden and capability notice shown.

## Removal
Pushover: lane G (in progress).

## Tests
- Parallel `test:all` and an e2e pool (lane G).
- Contract tests: the real web server writer against the real host consumers (monitor + dispatcher), in one test with a temp bridge. Required at every lane merge.
- Store tests: concurrent append/respond and edit/dequeue under the locks.
- Readiness: fixture screens (approval dialog = not ready).
- Queue: fake-clock selection, uncertain-on-restart, seeding once (delete repeat → restart → stays deleted).
- Dispatcher:
  - authorize_workspace (symlink escape, presets)
  - receipts and duplicate request_id
  - stale close rejected
  - service-restart survival (real systemd if available, else documented manual check)
- Journal: ingester fixtures for Claude/Codex/OpenCode transcripts (terminal input, multiple completions between wakeups, backfill); TL;DR with a stub model.
- Browser e2e at 1280 and 390 widths: triage, thread, queue, asks, new thread, close confirm.
- Real bridge e2e: launch from web → session appears → queue delivers → ask round-trip → close.

## Lanes (worktrees; integration branch = current `babysit/Web-refactor-…`)
| Lane | Owner scope | Depends |
|---|---|---|
| G Hygiene | Pushover removal, parallel tests/CI | — (running) |
| 0 Contract | thread_id field + migration, store APIs (journal/queue/asks/receipts/prefs) with locks, bridge file writers + server readers + schemas, request validators both sides, attachment spool spec, readiness interface, fixtures, contract test harness | — (me) |
| H Host monitor (single owner of `src/cli/monitor.js` + `src/babysit/monitor.js`) | readiness, ingester + journal, TL;DR, queue executor + loop/YAML seeding + `babysit queue`, asks control op + intake + deliveries, keys + attachments handling, publish fields | 0 |
| D Dispatcher | `web serve` + installer + process ownership, receipts, authorize_workspace, all host-- kinds, fleet/prefs/asks/brief publishing, backfill, `babysit rename`, closed thread docs | 0 (calls H's ingester module once merged; stub before) |
| E Server | endpoints, SSE, uploads, capabilities, needs/cost | 0 |
| F App | new UI against fixtures, then live | 0, E |

Gates: G + 0 merge → H, D, E in parallel → **vertical slice gate** (launch → queue → ask → close via real web server writer, no new UI) → F merges → full e2e + real-browser click-through desktop/phone → changelog/README/version → main.

## Risks
- **H is the long pole:** split internally by commit (readiness → queue → asks → ingester → TL;DR), one owner.
- **TL;DR cost:** bounded by cadence and skip rules; per-session call log; kill switch.
- **Ingester docker exec cost:** at most one per 60 s per running session, plus wakeups.
- **SSE through the proxy:** polling fallback.
- **Dispatcher power:** the authorization above plus receipts; the web key stays the only gate, so rotate it via `babysit web init`.
