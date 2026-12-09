# Working-card timeline (2026-12-09) — options stage

- Options artifact: https://claude.ai/artifact/52wFVup9Sg2hkN9LFCUJjE (slug 20a9bb2c-4027-4126-94df-0e755483df5d)
  - Picks live in its db doc `picks/main` (`{ picks, comments, at }`); read with db_get before implementing
  - Source: `working-timeline-options.html` (this folder)
- Decisions: shape (full / windowed / bar / stepper), active detail (label / +now / +needs+timings), placement (card bottom / top / dock), finish (chip / keep / drop)
- Recs: windowed, label+now, card bottom, chip
- Data today: `plan[] {text,status}` + `where.now/needs/next`; per-step timings NOT available (monitor would need step-transition stamps)
- Code: WorkingLine in web/src/components/molecules/Timeline.jsx; `live` built in organisms/ThreadView.jsx (~l.666); rail styles to reuse in molecules/WhereSteps.jsx

## Picks (db v4) → built 2.35.0 (branch feat/working-timeline)
- shape full rail, detail label+now, placement card bottom, finish chip
- `PlanRail` + `$compact` Steps live in WhereSteps.jsx; Timeline gets `plan` + `now` props from ThreadView
- Chip shows on the latest full card only (slim update rows don't get it); shows whenever plan is all-done and nothing runs

## Council round (2.35.0, same PR #27)
- Fixed: stale finished plan rail on new turns, chip stuck on later turns (→ `plan_at` stamp, src/threads/plan.js), chip missing on slim latest, duplicated rail markup, a11y
- Chip rule: `plan_at > previous turn card's at` (or first turn); no stamp (old monitor) → no chip
- app.e2e sidebar rail step (`aside [data-thread]` null after collapse) is flaky on main too

## Model council (2.35.0, same PR)
- Fixed: publish.js dropped plan_at; small live card order; ingest stamps per todo write with transcript time, persisted per round before cursor; summary stamps at ask time; freshness boundary = turn start (live_from / latest card's first prompt); OpenCode numeric times in web
- Deferred: stable turn start when a late TL;DR absorbs the next prompt (Timeline grouping by display time); bridge caps live plan at 50 steps → "Plan done · 50" possible on 51+ step plans
