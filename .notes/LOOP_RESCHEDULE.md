# Loop reschedule (move next run) — options round, 2026-12-15

- Ask: in web, move a loop's next run to a chosen time. User asked for UI suggestions first.
- Decision page = Babysit artifact (--ask) id 280d25de6a0f39da68bc742c71f19e34; read picks with `babysit artifact answers 280d25de6a0f39da68bc742c71f19e34` → payload keys where/meaning/presets/shows → {pick, comment}. (A claude.ai copy was made by mistake first: slug bde0aee1-…; user wants Babysit artifacts.)
- Source: `.notes/artifacts/loop-reschedule/` (index.html + before.jpg = real fixture shot; fixture temporarily patched so bs-wait counts, reverted)
- ★ recs: menu on the "next in" badge · "then, or next idle" (one-off, never interrupts, then usual wait) · loop-sized presets (30m/1h/3h/tomorrow + Snooze parser field) · display as today
- Plumbing sketch: repeat item `next_at`; executor uses it in place of repeat_wait_s; runtime publishes it as loop_at; Run now / "Usual wait" clears it; new capability gate (like `loop_timer`). Reuse web/src/modules/snooze.js presets/read_until.
