# Snooze (2026-12-10)

- Options artifact: https://claude.ai/artifact/PFs5jQwcDYAsVbnTL4N6Mt (slug b43c53c1-25ee-44cc-8544-a47101dc02c7); picks in its db collection `picks`
- Picks: menu A (Snooze ▸ submenu; user: no emoji icon → lucide AlarmClock like siblings), input A (smart field), presets A (1h/3h/Tomorrow 9/Mon 9), ends B (time or you message/answer), wake C (top of Needs, "Snooze ended" until opened, even muted/idle), board A (mixed into Idle, chip replaces age), sidebar A (chip at row end), extras B+C (palette, chip click)
- Built as an inline-expanding submenu (same pattern as collapsible groups), not a hover flyout: works for touch sheet + keyboard

## Shape
- Host prefs `snooze: { thread_id: { until, at } }`, merged per id (`merge_snooze`), cap MAX_SNOOZES; gated by fleet `host_features: snooze`
- No host timer: `woke` = entry with until ≤ now, derived at read time (web/server/views.js need_for + client triage build_rows). Client re-derives on time via `wake_tick` (use_snooze_wake)
- Woke entry cleared by: opening thread (ThreadView), mark read, Composer send, question-card answer

## Council round (2026-12-10, after 81e22c1)
- Fixed: parser past/huge, wake timer re-arm (keyed on next_wake + wake_tick; e2e proves it offline), store sanitize/clamp/evict, archive clears (close keeps on purpose), mark_read before live guard, fresh preset time at click, held need shown muted, server-woke fallback, sheet chips dropped (picked mock had none)
- Skipped on purpose: agent events breaking a snooze (user picked "time or you engage"), toast Undo, validator time window (one guard: host clamp), server base-need

## Council of models (2026-12-10)
- Fixed: right-click on snoozed card hit the chip (menus now query `[data-thread-menu]`); snooze live-only; archive clear moved host-side (op.js success path + `babysit archive`, `drop_snooze`); unsnooze only after sends/answers land, incl. quick-send, resend, queue Send now, not `at`-scheduled; woke cleared only while visible; wake timer armed from model rows, monotonic tick, re-derive on visibilitychange; unranked local needs sort after server order; Recent keeps woke first; `tonight 8` → 20:00
- Skipped: server republish at wake (badge/API lag till next event), cross-device stale-ack, per-entry optimistic confirm, unsnooze → brief need gap until host republishes

## Kept in Idle (2026-12-29, 2.85.0 / web 0.110.0)
- Ask (voice): a card dragged to Idle "stays in idle forever, no popping it back", not a 24h snooze. Built as a snooze with `until: null`, host feature `snooze_open`.
- My choices, not asked: messaging or answering still ends it (as with any snooze); no chip, the card keeps its age; "Take out of Idle" in ⋯.
- Client row: `snoozed: 'kept'`, never `Infinity`: `row_signature` is JSON, where Infinity is null, so the card did not move.
- Resuming a closed one, and Message all agents, end it too.
- Accepted limits: kept cards share the 200 snoozes, so after 200 newer ones the oldest comes back; typing in Terminal… or messaging outside the web app does not end it; resuming from the CLI neither.
- Code council: 6.3, then 7. Left: no label on the card itself, only the hollow icon and the list's tooltip.
