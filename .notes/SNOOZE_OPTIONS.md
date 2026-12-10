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
