# Loop countdown (sidebar) — options round, 2026-12-09

- Decision page: https://claude.ai/artifact/PrgjopWpXiBfh6uxEN7yX6 (slug b918fc15-14ce-48d4-afb7-2b5a7a8f35d1). User picks come back as pasted "Loop countdown decisions" text.
- Recs: ring + time chip (chip drops via container query) · no timer while running/paused/blocked · one `view.loop_countdown` switch, default on, Settings › Lists · per-loop `idle_s` on the repeat item (session-only).
- Prereq regardless of picks: `queue.next_at` ignores repeat items, so the existing "Next loop" tooltip never shows for real loops. Runtime must publish `loop_at` (ready_since + loop_idle_s) and `loop_idle_s`.

## Decided + built (2026-12-09, PR on branch babysit/20261209-125558-5394975049ba)
- User picked all recs; comment added "Run now" with a preview of the prompt(s) to be sent.
- Host publishes `queue.loop_at`/`loop_idle_s`: repeat item = ready_since + `repeat_wait_s` (executor's own fn, so they can't drift); yaml idle-rule loops = monitor's `rule_timer` deadline.
- Capability `loop_timer` gates the wait field + Run now (`run_loop` op sets `run_now`, spent on first delivered step).

## Councils (2026-12-09)
- Perspectives (5) + models (sol 6.2/6.1, terra, sonnet, haiku, gemini; elite astra 7.5) → fixes in PR #29.
- Deliberate skips: Run-now stale-confirmation revision check (astra called it a mistake; needs protocol revision field), clock skew, tab-visibility clock pause, idle_s floor at operator timeout, host-rendered preview (%initial_prompt% raw), earliest-of(repeat, yaml rule) deadline.
