# Round 5 build contract (2026-12-01)

Shared wire shapes for the three implementation lanes. Decisions: WEB_THREADS_DECISIONS.md "Round 5". Visual target: the mockup HTML at
`/tmp/claude-1000/-workspace/6d1ae98f-c10a-4f34-bcfd-0fb702ff2910/scratchpad/screens/babysit-web-screens.html` (open in a browser or read the markup; screens: inbox, thread, waiting, report, loop, archive). The mockup is fixture data and illustrative; match its structure and hierarchy, built from the app's existing styled-components and tokens.

## 1. Structured "where we're at" (L3 writes, L1 reads)
- Summarizer JSON gains `now`, `needs`, `next` (one sentence each; `needs` empty string when nothing is needed). `summary` stays as the three sentences joined, for older clients.
- Thread meta and monitor state publish `where: { now, needs, next, at }` next to `summary` and `plan`. Absent on old monitors: the web falls back to `summary` text.

## 2. Status report (L3 backend, L1 UI)
- Monitor capability: `report` (in the state's `capabilities`). Web hides the button when absent or the thread is not live.
- Web POST `/api/sessions/:id/report` body `{ request_id, question?: string ≤ 2000, context?: [{ role: 'user'|'assistant', text ≤ 8000 }] ≤ 8 }`. Server validates and writes monitor request `{ kind: 'report', request_id, question?, context? }`.
- Monitor answers with the session's workhorse model (`session_model` in src/threads/summary.js: Claude Opus / Codex gpt-6.2-sol), off the 1 s tick (background, one in flight). Prompt input: recent journal/TL;DRs, plan, where, queue, open asks, plus question/context. Output JSON `{ done, now, needs, next }` for the first question, free text `{ answer }` for follow-ups.
- Monitor state publishes the latest `report: { request_id, status: 'pending'|'done'|'failed', sections?: { done, now, needs, next }, answer?: string, model: string, ms: number, at: ISO, error?: string }` and bumps `revision`. The web polls `/api/sessions/:id` until `report.request_id` matches and status ≠ pending (timeout 120 s → show failure).
- Never typed into the pane. Never automatic.

## 3. Archive (L3 backend, L2 UI)
- Host kind `archive` (existing, fenced by `{babysit_id, epoch}`): sets session `archived_at`, writes thread meta `archived: { at, wake_at: null }`, pauses the thread queue, then closes the session (container, tmux, monitor gone) keeping the clone, transcript, queue, pins and labels. Clone prune already protects families with `archived_at` (src/cli/prune.js) — keep it that way.
- fleet.json `history[]` entries for archived threads carry `archived: { at, wake_at }` plus `disk_bytes` (clone size, null when unknown). The web shows them in the Archive drawer, not History.
- Host kind `wake` `{ thread_id, text?: string, wake_at?: ISO|null }`:
  - only `wake_at` (no text) → schedule or clear the scheduled wake; nothing launches.
  - otherwise → un-archive, resume the thread (existing resume path), un-pause the queue; with `text`, add it as the first queue item (`trigger: idle`) before resuming.
- Host kind `unarchive` `{ thread_id }` → clear `archived` (the thread moves to History; nothing launches).
- Dispatcher wakes due threads (`wake_at <= now`) on its tick, once.
- Old dispatchers reject unknown kinds: web gates wake/unarchive on fleet `version` or a published capability list; at minimum show the error toast.

## 4. Loops (L2, plus server views)
- A loop = live session whose `modifiers` include `loop` (runtime keeps it in sync with the repeat queue item).
- Needs you for loops: only `ask`, `stuck`, `auth`. `done`, `dry`, `turn` never, unless prefs `view.include_loops` is true. Apply in `web/server/views.js` (server ranking) AND the client fallback `needs_of`.
- Prefs view gains `include_loops: false`, `include_quiet: false` (host-stored like other view prefs). Quiet threads join Needs you/board only when `include_quiet`.

## 5. Ownership (avoid conflicts)
- L1: web thread view files (Timeline, ThreadView, Composer, new Rail/Report components), fixture-server additions for `where`/`report` only.
- L2: ThreadList, ThreadRow, InboxPage/ListPages/board, triage.js, store prefs fields, server/views.js loops rule, fixture-server additions for loops/archived only.
- L3: src/** (threads, web_bridge, web_host, cli), web/server/{protocol,app,bridge}.js request plumbing, tests in tests/.
- Shared files (data.js, fixture-server.js): add, don't rewrite; keep edits in their own functions/blocks so merges stay trivial.
