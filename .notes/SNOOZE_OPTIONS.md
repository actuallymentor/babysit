# Snooze (2026-12-10) — options stage

- Options artifact: https://claude.ai/artifact/PFs5jQwcDYAsVbnTL4N6Mt (slug b43c53c1-25ee-44cc-8544-a47101dc02c7)
- Picks in artifact db: collection `picks`, one doc per decision id (menu, input, presets, ends, wake, board, sidebar, extras) → `{ choice: [k…], comment, at }`. Read with db_list before building.
- Recs: menu A (submenu presets), input A (smart field), presets A (1h/3h/Tomorrow 9/Mon 9), ends B (time or you engage), wake B (unread + push if needs), board B (Snoozed subgroup in Idle), sidebar A (🌙 time in time slot), extras A,B,C
- Fixed plan: entry in web/src/components/molecules/thread_menu.js; host prefs `snooze` beside `notify` (src/web_host/prefs.js); board_column() → idle like notify mute; host timer wakes; gate via host_features `snooze`
