# Working-card timeline (2026-12-09) — options stage

- Options artifact: https://claude.ai/artifact/52wFVup9Sg2hkN9LFCUJjE (slug 20a9bb2c-4027-4126-94df-0e755483df5d)
  - Picks live in its db doc `picks/main` (`{ picks, comments, at }`); read with db_get before implementing
  - Source: `working-timeline-options.html` (this folder)
- Decisions: shape (full / windowed / bar / stepper), active detail (label / +now / +needs+timings), placement (card bottom / top / dock), finish (chip / keep / drop)
- Recs: windowed, label+now, card bottom, chip
- Data today: `plan[] {text,status}` + `where.now/needs/next`; per-step timings NOT available (monitor would need step-transition stamps)
- Code: WorkingLine in web/src/components/molecules/Timeline.jsx; `live` built in organisms/ThreadView.jsx (~l.666); rail styles to reuse in molecules/WhereSteps.jsx
