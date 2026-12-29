# Filter the board by repository (2026-12-29): `icon` · `only` · `line` picked (all ★, no comments), built in 2.85.0 / web 0.110.0

- Ask (voice): a small filter icon next to All users and New thread, opening a list of repositories to check. "I don't yet know how I'd want to filter that": give options.
- Page: https://babysit.mylentor.life/?artifact=95b1daf734426e5dc1cba8b264791a3b, published with `babysit artifact --ask`; read with `babysit artifact answers` (newest) → `{ picks: { control, meaning, hidden }, comments, general }`
- Source: `artifacts/board-repo-filter/`. `look.js` is a working filter on the frozen board; `artifacts/board-repo-filter-snapshot.mjs` refreezes it.

| Decision | ★ | Others |
| --- | --- | --- |
| `control` | `icon` (funnel, number when on) | `words` ("babysit + 1"), `chips` (row, no list) |
| `meaning` | `only` (show what is ticked) | `hide` (hide what is unticked) |
| `hidden` (a hidden thread needs you) | `line` under Needs you | `always` (Needs you never filtered), `silent` |

Promised whatever is picked: board only (not the thread list), kept per device until changed, phones too, notifications unchanged.

Page council: 6.7, then 7.7 (wording fixed after). All preferred `icon` and `line`; `only` 5 of 6, one `hide` (new repositories would stay hidden).

## Build
- Logic: `web/src/modules/repo_filter.js` (pure). Matches on the repo's display name, as colors and the board's order do.
- Not on the page, decided in the build: no funnel with one repository on the board; loops count only with + Loops on; queued launches are filtered too; signing out clears it; a thread launched into an unticked repository stays hidden, as the page said (ticking it automatically was tried and taken out: unasked, and it left ticks behind after a failed launch).
- Accepted: repositories with the same folder name share one checkbox, as they share color and place on the board.
- Code council: 6.7 (4 to 8), then 6.7 (6 to 7.5). Round 2 was mostly about that automatic ticking, since removed; not scored again.
- Suggested by reviewers, kept since they were in the picked preview: counts per repository, "N shown", Show all in the line.
