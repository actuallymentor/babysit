# Loop reschedule (move next run) — options round, 2026-12-15

- Ask: in web, move a loop's next run to a chosen time. User asked for UI suggestions first.
- Decision page = Babysit artifact (--ask) id 280d25de6a0f39da68bc742c71f19e34; read picks with `babysit artifact answers 280d25de6a0f39da68bc742c71f19e34` → payload keys where/meaning/presets/shows → {pick, comment}. (A claude.ai copy was made by mistake first: slug bde0aee1-…; user wants Babysit artifacts.)
- Source: `.notes/artifacts/loop-reschedule/` (index.html + before.jpg = real fixture shot; fixture temporarily patched so bs-wait counts, reverted)
- ★ recs: menu on the "next in" badge · "then, or next idle" (one-off, never interrupts, then usual wait) · loop-sized presets (30m/1h/3h/tomorrow + Snooze parser field) · display as today
- Plumbing sketch: repeat item `next_at`; executor uses it in place of repeat_wait_s; runtime publishes it as loop_at; Run now / "Usual wait" clears it; new capability gate (like `loop_timer`). Reuse web/src/modules/snooze.js presets/read_until.

## Picks (submitted 2026-12-15 12:58Z)
- where **both** (badge menu + row ⋯ menu), meaning **soon** (★), presets **typed** (field only, no presets; not ★), shows **same** (★). No comments.

## Built 2.52.0 / web 0.78.0 (2026-12-15; first numbered 2.45.0 on a stale base)
- Host: queue op `move_loop` {at|null} (store `next_at` on the repeat item, ≤ MAX_LOOP_MOVE_MS 7d, 60s past slack); executor: moved → due && settled, Run now wins; runtime loop_timer publishes max(next_at, ready_since+settle) with the span as loop_idle_s; busy → usual loop_idle_s. Cleared by run_loop, text/trigger update, delivery; pause keeps it. Capability `loop_move`.
- Web: WhenField (shared typed field, no presets) used by SnoozeSheet + LoopMoveForm; badge = PanelPopover (now takes trigger/button/children(close)); thread menu Organise › Move next loop run… (needs summary `queue.repeat`). User also asked Snooze to go field-only: done (Snooze… item, snoozed → Unsnooze/Change time…).
- CPU popup = main's ServerLoadFooter hover card (only on main; my stale base lacked it, so first search found nothing).
- Server load popover x/y scroll: cause = Card had overflow-y:auto and an absolutely placed ::before hover bridge outside its box (adds scroll room). Fixed with an inner CardBody scroller; e2e asserts no overflow.
- Council round 1 (avg 7.2): fixed clock slack on both ends, `segment` ignores next_at, junk far next_at ignored, archive clears next_at, uncertain error text, pending-only gating (badge + summary.repeat), await_request toast, data-autofocus + PanelPopover focus after placement, place() left clamp, calendar past/far preview, UI_KEYS loop_move, fixture parity. Skipped on purpose: carrying the repeat item id in move_loop (rare race), PanelPopover ResizeObserver/scroll-close (it's placed above the badge with fixed-height preview).
- Council round 2 (avg 6.8, max rounds reached): next_at is spent only by the first step once due (mid-=== moves and mid-send moves survive), detail `queue.repeat` pending-only, WhenField make_reader keeps clock times fixed (duration detection = re-read a minute later), paused badge text, has_due_items respects a future move, PanelPopover ResizeObserver + scroll-close, desktop badge hit area no longer covers row tools, CLOCK_SLACK_MS in protocol. Still skipped: repeat item id on move_loop; offline replay doesn't follow monitor verdict (outbox has no result follow for session ops).
