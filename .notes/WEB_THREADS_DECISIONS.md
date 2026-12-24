# Web threads: consolidated decisions (rounds 1–3, 2026-11-30)

Source of truth for the redesign. Raw picks: artifacts listed in WEB_THREADS_REDESIGN.md.

## Shell
- Desktop-first, phone at full parity, same release. Calm look (current tokens), density switch, per-agent accent
- One app: sidebar w/ triage built in ("Needs you" on top, open thread right, `e` = mark read + next). Views: threads (messenger), state board (no drag), ⌘K palette
- Sidebar: Sort Recent|State + separate "Group by repo" switch; preview line, status glyph, agent+mode badges, loop countdown, fork tree, pins, labels, quiet drawer, search, icon-rail collapse. History drawer (closed threads, search, Resume) under Quiet
- Phone: bottom tabs (Inbox · Threads · New · …), chat-app stack inside; full stacked Board as home, long-press = menu (swipe deck and all row swipes removed 2.68.0, user: "not actually helpful"; don't bring them back)
- Pins, labels, view toggles: ALL host-stored, identical on every device
- Keyboard (watch letters), ⌘K, deep links, offline-tolerant (stale marker, queued sends), drafts per thread, Enter sends on desktop only, image attach

## Needs you
- ask waiting · stuck · logged out / limit hit · finished+unread · queue ran dry & idle
- "Finished" = whole task done: activity idle, NO background shells/subagents (waiting ≠ finished)
- Done = mark read

## Thread view (layout A)
- Header (name, editable title, repo, agent·model·effort, account, badges, uptime) + actions behind ⋯ menu
- "Where we're at" summary, rebuilt each turn from TL;DR timeline + agent plan/todos
- Latest FINAL reply of a turn, markdown
- TL;DR timeline: entry at each turn end + every 10 min while running; generator judges "substantial?" and SKIPS non-events
- Lifecycle events inline: launch/close/recover, restart/account switch, queue delivered, limit hit, freeze, rule fired/dialog auto-answered
- Tool calls + terminal snapshot: debug drawer only. "Send keys…" key pad (rare escape hatch) in ⋯ menu
- TL;DR model: thread's own family smallest model, same login (Claude→Haiku, Codex→smallest, OpenCode→Codex smallest). OpenCode history best effort
- History source: native transcripts

## Composer & queue
- Send = send now. Queue = separate action
- Per-thread queue on host; items editable/reorderable until sent; triggers: on idle (after previous), at time (per-item busy policy, default wait for idle), repeat on idle (= loop)
- --loop / launch: loop / LOOP.md SEED a repeat item at launch; web edits session-only (survive restart/resume/recover), never written to YAML
- New `launch: queue: [{text, trigger}]` key
- Queue first; YAML idle rules fire only when nothing due
- Global outbox view; CLI twin `babysit queue`

## Asks (Babysit-owned HUMAN)
- `babysit ask "…"` inside container → control channel → host store, PER REPO (survives sessions), never in repo, never mounted
- One concept (asks = HUMAN entries), free text only, non-blocking
- You close: respond (auto-resolves; message prefixed "This is a response to your note: …") or dismiss. Answer default queued for next idle, "send now" option
- Babysit's typed prompt teaches agents `babysit ask`. Ignore .notes/HUMAN.md entirely

## Lifecycle
- Host dispatcher = new user service (systemd/launchd) installed by `babysit web init`; web container stays sealed
- Full power: launch, close (always confirm), resume, recover, restart, freeze, archive, rename, bulk, move account
- Allowed roots: list in ~/.babysitrc.yaml (no setting = no web launch). Existing folders only. Picker: recents + search git repos under roots
- New-thread sheet: agent, first message, mode, yolo/clone/loop, name, docker; usage meters show auto-picked account (most headroom), tap to override. Presets from babysit.yaml / --config DIR. "+" per repo

## Notifications & briefs

> **2.39.0: Brief removed entirely** (user decision). Brief lines below are historical.
- NO push of any kind. Notifications = in-app only (badges, tab title, Needs you)
- REMOVE built-in Pushover from Babysit (user decision; flagged in HUMAN.md)
- Brief = "since last SEEN brief" (unseen briefs roll up): finished, open asks, stuck. Triggers: button + auto after 2h away
- Default per-thread notify level = needs me (in-app emphasis)

## Fleet & misc
- Version info (About + badge for threads on old helpers). Cost per thread: tokens, window share, active/idle time
- SSE from babysit-web itself
- Ideas #6–#17 stay out

## Engineering
- Keep React + styled-components, new app shell; ambitious OK
- Parallel lanes → one long-lived branch → main at end
- Done = npm run test:all green + new e2e (launch/queue/asks) + real-browser click-through desktop+phone. Parallelize test suites; e2e no longer than needed

## Round 5 (2026-12-01)
- Summary/TL;DR/where-we're-at model = family WORKHORSE (Claude Opus, Codex/OpenCode gpt-6.2-sol), not the smallest. Supersedes "smallest model" above
- Where we're at = side rail (variant C) + on-demand "Status report" button: a side chat with a good model (done / happening / next), never automatic
- Turn cards (all collapsed by default, latest too); loops section (escalate ask/stuck/auth only); archive = close + keep clone/transcript/queue + wake triggers; repo order 30-min margin + hover freeze; rows with state edge

## Round 6 (2026-12-02)
- Picks artifact: https://claude.ai/artifact/N7z65FvQnXYtoTMZ8Cw5yx — db `picks/<id>` = `{choice, comment}` (ids: quiet archive note board system remove search inactive settings minimal)
- Quiet dropped: parked threads stay in place, rendered inactive (muted title + hollow glyph, no opacity). ~~Swipe left = Archive~~ (removed 2.68.0; Archive is in the thread menu)
- Note to self: host prefs `notes[thread_id] = {text, at}`; never reaches the agent. Archive dialog field, thread sticky, archive/history row line 2, board chip
- Inbox renamed Board; full-height columns; host/usage off the board → sidebar footer meter + Settings → System
- Outbox + Asks pages removed (UI only; backend/CLI kept). Phone tabs: Board · Threads · New
- Search = icon next to New, expands inline; `/` still works
- Settings = bottom-left gear → centered modal (Appearance, Lists, System, Shortcuts, Account). **Overrides ~/.agents/preferences "top-right hamburger" — do NOT edit that file (user rule); this note is the record**
- Sidebar: compact default, no line 2, need reason replaces time, no nav row, no Loops count pill
- Collapsed rail: section icons only (flyout per section), never auto-expands; section open/closed persisted
- Status report answers render as markdown
- Board: Running + Waiting merged into one "Working" column (cards keep their badges) → Needs you · Working · Idle
