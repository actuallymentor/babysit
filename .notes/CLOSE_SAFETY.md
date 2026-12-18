# Safe-to-close check — options round, 2026-12-18

- Ask: on idle, ask a side chat "is this thread safe to close without losing work?" and show it visually (e.g. green Close icon).
- Decision page = Babysit artifact (--ask) id 02fc7a60e10f63a3c8a93082c898f02f; read picks with `babysit artifact answers 02fc7a60e10f63a3c8a93082c898f02f` → payload keys engine/when/look/dialog/reach → {pick, comment}
- Source: `.notes/artifacts/close-safety/` (index.html + before.jpg / dialog.jpg = real fixture shots of th-done, dark, 1280×800)
- ★ recs: engine **hybrid** (git/Babysit facts decide "would lose work", side chat model only lowers safe→unsure) · when **ride** (extra field on turn-end summarizer, facts re-read on hover/dialog open) · look **green** (green when safe, today's pink otherwise, reason in tooltip) · dialog **reason** box · reach **header** (+ its ⋯ menu)
- Key facts: Close removes the container, the clone stays but becomes prunable (Archive keeps it). Side chat = src/threads/report.js (thread records only, never the disk). Container exec pattern for git probe: src/babysit/judge.js AGENT_ENV. Summarizer: src/threads/summary.js. Close pill: ThreadView.jsx `aria-label="Close"`, confirm in web/src/modules/actions.js `close`.
- Plumbing sketch: session.close_check = { verdict: safe|unsure|unsafe, reasons[], at }, capability `close_check`.
