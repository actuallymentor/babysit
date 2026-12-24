# Launch queue: "launch later" from the New thread sheet (plan, 2026-12-24)

Status: approved, building. Open decisions are marked ❓.
Decision page: babysit artifact `09d48612868fb5eff54d48acd7eb85a1` (`babysit artifact answers <id>`), source `artifacts/launch-queue-options/`. Keys: picker (★ sheet), where (★ section), loops (★ ignore), crash (★ wait).

## Owner's picks (2026-12-24, submitted) — these override anything below
- picker **panel** (not ★): a small panel at the arrow. Default = "All threads" of the PICKED REPO. Other repos are out of scope unless an extra switch in the panel ("Include other repos") is on. Queued threads are selectable too, visibly marked queued.
- where **section**: own Queued list in the sidebar, last in Idle on the board
- loops **ignore**; crash **wait** (until recovered or dismissed)

Consequences:
- `when` = `{ kind: 'all_closed', scope: 'repo'|'everywhere' }` | `{ kind: 'threads', thread_ids?, entry_ids? }` | pulls | at. Repo = same repo_key as the entry.
- "One at a time, oldest first" holds per overlapping scope: per repo, or against everything for `everywhere`.
- Waiting for a queued entry = until it launched AND its threads closed. When it launches, the same locked write swaps its entry id for the launched thread ids in every entry that waits for it (no tombstones).
- Edit keeps the entry id, so waiters stay attached. A loop of entries waiting for each other is refused when queued. An entry that waits for a failed one keeps waiting.
- Removing an entry others wait for: they stop with "the queued thread it waits for was removed", under Needs you. They never launch because of a removal.

## Ask (user's words, condensed)
Next to Launch in the start dialog: a dropdown arrow with launch options.
1. when no more threads are running (closed, not idle)
2. when specific threads exited (pick threads)
3. when no more pull requests are open, or specific pull requests are no longer open
4. at a date/time (snooze formatting)

## What the person sees
- Launch becomes a split button: `Launch | ▾`. Main half and ⌘Enter still launch now. ▾ opens four items.
- A pick turns the sheet into queue mode: a "Launch when" strip above the footer holds the picker (❓ layout), the button reads `Queue`.
  - threads: searchable multi-select of open threads. Several = all must close.
  - PRs: "All open pull requests" or a multi-select, live from GitHub for the picked repo. Several = all must be merged or closed.
  - time: the existing `WhenField` (snooze's typed field + calendar).
- Already true ("no PRs open right now") → the strip says it will launch straight away.
- Queued threads show in sidebar + board (❓ where) with a chip: `After 2 threads`, `After #94`, `Fri 14:00`, `When all closed`.
- Row menu: Launch now, Edit (same sheet, filled in), Remove. Nothing else.

## Rules
- **Open or closed.** One pure `is_open( thread, facts )` in `launch_when.js`. The thread's latest record decides. Open = any of:
  - live tmux (idle, frozen, snoozed, waiting all have it; snooze is only a prefs entry)
  - `expected_open === true`: running, starting, or crashed. ❓ Whether crashed keeps the queue waiting. A missing field without tmux = a record from before the field = closed (differs from `running_launches_of` on purpose: here it would block forever).
  - an unfinished restart: `close_reason: 'restart'` and no `superseded_by`, or a relaunch with `status: failed` + `resumed_from`. Both follow the crash ❓. `close_reason: 'user'` always wins = closed. Needs, all missing today:
    - `close_session` takes a reason (hardcodes `user`, recover.js:369); `fenced_close` forwards it (op.js:222); `closed_anyway` accepts it (op.js:73)
    - a "Restart failed" row with Resume (existing op) and Dismiss. The publisher and Recover hide both cases now, and `recover_session` would answer "Intentionally closed". Without this row the queue could wait forever with nothing to dismiss
  - a pending launch, fork, resume, restart, wake or recover op of that thread. For "no more threads": any of the owner's, plus their `launching` entries. `running` must carry kind, owner and thread; after a dispatcher restart, unsettled `claimed` receipts count too, for 5 min at most, then the session record decides.
  - Only this host's records count.
  An archive mark means nothing by itself. A picked thread whose record is gone = closed.
  Unknown = no launch: own strict readers (`list_sessions( { strict: true } )`, `inspect_stored_sessions().invalid_files`), not the dispatcher's lenient ones. This holds back only the two thread conditions, and the chip gives the reason.
- Only the queue owner's own threads count.
- ❓ Whether loops count for "no more threads are running" (they never end by themselves).
- "No more threads" launches one entry at a time, oldest first: at most one such claim per owner per pass, decided after the other claims of that pass. A claimed entry counts as open at once. Other conditions launch as soon as each is true.
- A multi-agent launch is ONE entry. Its agents never block each other.
- Only threads that already started can be picked to wait for. A queued one cannot (no cycles, no reserved ids).
- PRs: the picked repo on GitHub. Open includes drafts; "no longer open" = merged or closed. "All" means none open at that moment, newer ones included. No PR option for new projects, folders of repos, or repos without a GitHub remote.
- GitHub unreachable, no login, or an incomplete answer = keep waiting, chip says "Can't check GitHub". The condition stores `owner/repo` when queued; if the remote changes, it stops and says so. It launches when a poll that started after the entry was queued or last edited comes back complete and says so. The outcome is used once, on arrival, never from the cache.
- One condition per entry. Picked lists are 1–50 items; empty is refused, `null` means all PRs.
- Queueing runs the launch checks once, pulled out of `handle()` as a function that writes nothing (today it makes projects and seeds messages) and ignores how full the cap is right now, so a bad repo, preset or a group over the cap fails in the sheet, not hours later.
- Late is fine: a time that passed while the host was off launches when the dispatcher is back.
- At launch everything is re-checked as the person who queued it (roots, repo, preset, grants, account). A colleague without room under their session cap for all agents of the entry keeps waiting (checked before the claim; agents claimed but not yet on record count). The clone is made then, so code is fresh.
- Failed launch → stays in the list, red, with the reason and Launch now / Edit / Remove, and shows under Needs you. Never retried automatically.
- The chip names what it waits for, so a stuck one explains itself.

## Architecture
The host dispatcher owns it: it runs all day, no browser needed.

- **Store** `src/web_host/launch_queue.js` → `launch_queue.json` in the web host dir, via `mutate_json_store`. Cap 50.
  `{ id, owner, when, launch, agents: [ { agent, model?, effort?, babysit_id?, request_id? } ], group, state: waiting|launching|failed, created_at, error? }`
  Add, claim and remove go through one locked function that checks owner + state. Edit = add with `replaces: id`: swapped in the same locked write, keeps `created_at`, `group` and place in line. Already launched = refused, nothing queued.
- **Conditions** `src/web_host/launch_when.js`, pure: `( when, facts ) => { ready, waiting_on }`.
  `when`: `{ kind: 'all_closed' }` | `{ kind: 'threads', thread_ids }` | `{ kind: 'pulls', numbers: [ … ] | null }` | `{ kind: 'at', at }`
- **PRs** `src/web_host/pulls.js`: origin remote → owner/repo, GitHub REST with the host's token (`GH_TOKEN`, else `gh auth token`), 10 s timeout. Always in the background, never awaited by a tick. Every 60 s, only for repos a waiting entry needs; also when the picker opens. "All" needs one open PR to keep waiting; picked numbers are read a few at a time. An error or a changed remote drops the cached answer.
- **Protocol** (both copies) two kinds: `queue_launch` `{ when, launch, agents, replaces? }` (policy `self`; `replaces` must be the requester's own entry), `queued_launch` `{ id, op: run|remove }` (policy `owner`, `target_of` learns queue ids), plus `pulls` `{ repo_key }` (`self`). `launch` itself is untouched. At most 6 agents, 50 thread ids, 50 PR numbers. The sheet measures the exact `queue_launch` body against the web server's cap. UI gate: host feature `launch_queue` and a server that knows the kind.
- **Dispatcher** `run_due_launches()`, only from the tick, every 10 s: facts → ready entries → claim under the lock with a new `babysit_id` + `request_id` per agent → `begin_receipt` → `run_request( launch )`. `handle()` takes the claimed id as an internal argument, never from the protocol. Claimed only when there are free child slots for all its agents. Launch now = the same claim, without the condition.
  An entry's fate is its receipts, read every tick. It stays `launching` until every agent's receipt settles:
  - done → that agent leaves the entry; none left → entry gone
  - failed → that agent stays; once all settled the entry is `failed`. Trying again: new ids, only the agents still in it, same group
  - no receipt (died between claim and receipt) → nothing ran; run it with the same ids
  - claimed, but no child of ours and no result file for 5 min → ask the session record, not its mere existence: `active` = started, agent leaves; `preparing` with a live launch owner, or the id's lock held = keep waiting; anything else = `failed: could not confirm it started`. Trying again keeps the `babysit_id`, new `request_id`. A result that arrives late still counts
  Receipts a queue entry refers to are never pruned.
  Two small changes make that last retry safe: `start.js` holds a lock (own namespace, not the record lock) on a preset `babysit_id` from its existence check (:1611) until the record is saved (:1807), and the first message is queued as item `launch-<babysit_id>`, skipped if there (as `queue_first` does).
- **Publishing** `launch_queue.json` + `pulls.json` as their own bridge documents (allowlists in `src/web_bridge/publish.js`, `web/server/bridge.js`, `web/server/app.js`, `web/src/modules/data.js`). `scope.js` lands in the same commit: queue by owner; PRs need the repo AND the host env grant (titles come through the host's GitHub login). The dispatcher checks the same two for `pulls` and PR conditions. `pulls.json` carries each repo's path for that check. `scope_host_document()` allows the names it serves today by name (`system` relies on the fall-through) and refuses documents it does not know.
- **Disabled colleague**: nothing extra; `requester()` refuses at launch and the entry shows failed.
- **Web** `LaunchButton.jsx` (split button), `LaunchWhen.jsx` (pickers), `modules/launch_when.js` (labels, pure), rows via `triage.js`, menu in `thread_menu.js`. `WhenField` gains an optional start value and autofocus switch (Edit needs both). ⌘Enter and ⌘S do what the button says: Launch or Queue.

## Lanes
1. Contract: protocol + copies + scope + fixture-server support (first, alone)
2. Host: store, conditions, dispatcher, restart reason + "Restart failed" row
3. Host: PRs
4. Web: split button and pickers
5. Web: queued rows, menu, edit
2–5 in parallel after 1.

## Checks
- Unit: every rule above, one test each. Reboot, slow and failed restart (web + CLI), tmux error, one-at-a-time, group as one unit, edit after it launched, crash between claim and launch, GitHub down, truncated PR list, PR reopened between polls, colleague scoping and ownership.
- Browser: fixture e2e for all four conditions, edit, remove, launch now, failed row; keyboard and phone.
- Live on chonki: queue one real thread per condition, watch each launch once.
- README, CHANGELOG, minor version, PR.
- Recovery: kill the real child at each stage (before the record, `preparing`, live) and restart the dispatcher; never a mocked outcome.

## Council (4 rounds, 6 reviewers each: Claude, OpenAI, Gemini)
Averages 5.8, 6.7, 6.8, 6.7. Target 8 not reached, cap reached. Round 4's findings are in the text above but not re-reviewed.
- Weak spot in every round: telling "closed" from "restarting", and "never started" from "starting slowly". Review that code first.
- Rejected: dropping Edit (part of managing a queue; one `replaces` field), two-pass timing guess instead of a restart reason, "snooze closes a thread" (it does not).
- Known limit: a 6-agent entry needs all 6 child slots free at once.
