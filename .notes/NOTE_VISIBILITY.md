# Note to self visibility (2026-12-10)

Ask: per-thread notes so thoughts aren't forgotten. v1 explored tasks/reminders; user rejected: existing Note to self is enough, no done/undone, no CLI. Real problem = notes are hard to see/create in web.

- Findings: Add note = ⋯ → Organise → Add note… (3 clicks, no on-screen hint); sidebar/phone rows show no note marker; board chip 1 line truncated; post-it in thread is fine
- Options artifact (same link, v2): https://claude.ai/artifact/9vzR71EQrCiDh5mQUECan9 (slug 4852e9a6-824b-467e-8c92-74fd2c74e706)
- Picks: `db_get path=picks/v2` → `{choices:{entry[],sidebar,show,other[],size}, notes:{<id>}, general, updated_at}`; entry/other are arrays (multi). `picks/current` = stale v1 (ignore)
- Recs: entry=icon (header sticky-note icon, yellow when note exists, `n` key) · sidebar=glyph + hover preview · show=clamp 2 lines · other=palette (⌘K matches note text) · size=2000
- User feedback on decision pages: wants DESKTOP-scale previews; tiny thumbnail mockups read as cramped
- Source: scratchpad notes/src2.html (may be gone; read back via read_artifact)

## Picks (2026-12-10) → built in 2.39.0 (PR #34, merged)
- entry=icon (+ user: move Archive out of header into ⋯ to make room) · sidebar=glyph+hover · show=clamp · other=board only (2-line chip; NOT ⌘K note search) · size=2000
- Sidebar peek = `use_note_peek` (NotePeek.jsx): pointer events, skips pointerType touch; `(hover: hover)` media check was false in headless Chrome, so don't gate on it
- Rows with a note drop the native `title` tooltip (the peek replaces it; aria-label keeps all facts)
- Council round (5 personas, plan 8.5–9): host `long_notes` feature gates the 2000 cap (`note_cap`, 500 fallback while loading); `set_note` never slices; peek carries title+facts (it replaces the row tooltip), skips the open row, hides on scroll/resize/Esc, focus only from `[data-row-link]`; shared `NoteText` for links; phone header hides the note icon once a note exists; `n` refocuses an open editor
- Council of models (6 non-elite 7–9, elites Astra 8 / Neon 8.5): editor keeps a baseline (`started_with`) + adopts only the first fresh prefs after a cold open (`received_at > 0` = live); `note_cap(fleet, live)` trusts only a fleet fetched this session; save awaits `set_note`, closes only the same editor with an unchanged draft; peek hoverable (200 ms grace), listeners only while armed, scroll hides only if it moves the row, max-height to screen edge; `expanded_threads` Map thread→text
