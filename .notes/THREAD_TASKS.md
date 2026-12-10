# Per-thread tasks & reminders (2026-12-10)

Ask: rudimentary per-thread task/reminder list in Babysit Web; visible, not cluttering.

- Options artifact: https://claude.ai/artifact/9vzR71EQrCiDh5mQUECan9 (slug 4852e9a6-824b-467e-8c92-74fd2c74e706)
- Picks: `db_get path=picks/current` → `{choices:{place,note,remind,agent,outside,done}, notes:{<id>:text}, general, updated_at}`. Absent doc = nothing picked (no preselection)
- Recs: place=sticky (grow Note to self post-it into checklist) · note=merge · remind=both (time + idle/finished triggers → Needs you "Reminder") · agent=handoff (private + Send/Queue per task) · outside=clean (due → Needs you; count on board/archive only) · done=fold
- Source: scratchpad tasks/index.html (may be gone; read back via read_artifact)
