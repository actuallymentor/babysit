# Loop reschedule (move next run) — options round, 2026-12-15

- Ask: in web, move a loop's next run to a chosen time. User asked for UI suggestions first.
- Decision page: https://claude.ai/artifact/QSvPLFCkjDMhJUEGc3hvJc (slug bde0aee1-3989-4c0e-82a3-9040eddd7cf1); picks in db doc `picks/main`, keys where/meaning/presets/shows → {pick, comment}
- Source: `.notes/artifacts/loop-reschedule/` (index.html + before.jpg = real fixture shot; fixture temporarily patched so bs-wait counts, reverted)
- ★ recs: menu on the "next in" badge · "then, or next idle" (one-off, never interrupts, then usual wait) · loop-sized presets (30m/1h/3h/tomorrow + Snooze parser field) · display as today
- Plumbing sketch: repeat item `next_at`; executor uses it in place of repeat_wait_s; runtime publishes it as loop_at; Run now / "Usual wait" clears it; new capability gate (like `loop_timer`). Reuse web/src/modules/snooze.js presets/read_until.
