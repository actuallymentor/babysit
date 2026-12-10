# Note to self visibility (2026-12-10)

Ask: per-thread notes so thoughts aren't forgotten. v1 explored tasks/reminders; user rejected: existing Note to self is enough, no done/undone, no CLI. Real problem = notes are hard to see/create in web.

- Findings: Add note = ⋯ → Organise → Add note… (3 clicks, no on-screen hint); sidebar/phone rows show no note marker; board chip 1 line truncated; post-it in thread is fine
- Options artifact (same link, v2): https://claude.ai/artifact/9vzR71EQrCiDh5mQUECan9 (slug 4852e9a6-824b-467e-8c92-74fd2c74e706)
- Picks: `db_get path=picks/v2` → `{choices:{entry[],sidebar,show,other[],size}, notes:{<id>}, general, updated_at}`; entry/other are arrays (multi). `picks/current` = stale v1 (ignore)
- Recs: entry=icon (header sticky-note icon, yellow when note exists, `n` key) · sidebar=glyph + hover preview · show=clamp 2 lines · other=palette (⌘K matches note text) · size=2000
- User feedback on decision pages: wants DESKTOP-scale previews; tiny thumbnail mockups read as cramped
- Source: scratchpad notes/src2.html (may be gone; read back via read_artifact)
