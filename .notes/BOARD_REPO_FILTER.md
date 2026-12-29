# Filter the board by repository (2026-12-29): options page out, nothing built

- Ask (voice): a small filter icon next to All users and New thread, opening a list of repositories to check. "I don't yet know how I'd want to filter that": give options.
- Page: published with `babysit artifact --ask`; read with `babysit artifact answers` (newest) → `{ picks: { control, meaning, hidden }, comments, general }`
- Source: `artifacts/board-repo-filter/`. `look.js` is a working filter on the frozen board; `artifacts/board-repo-filter-snapshot.mjs` refreezes it.

| Decision | ★ | Others |
| --- | --- | --- |
| `control` | `icon` (funnel, number when on) | `words` ("babysit + 1"), `chips` (row, no list) |
| `meaning` | `only` (show what is ticked) | `hide` (hide what is unticked) |
| `hidden` (a hidden thread needs you) | `line` under Needs you | `always` (Needs you never filtered), `silent` |

Promised whatever is picked: board only (not the thread list), kept per device until changed, phones too, notifications unchanged.
