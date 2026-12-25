# Board column minimum width (2026-12-25): built in 2.77.0 / web 0.102.0

- Ask: "board width to have a minimum", and when the three columns are too wide on tablets, scroll sideways.
- Page: https://babysit.mylentor.life/?artifact=7a136f60d0dc0476af8dea6654d28a26
- Read answers: `babysit artifact answers 7a136f60d0dc0476af8dea6654d28a26` → `{ picks: { width, upright }, comments, general }`
- Source: `artifacts/board-column-width/`. Previews are frozen DOM + CSS of the real board: `artifacts/board-column-width-snapshot.mjs` regenerates `snapshots.js`. `board_css` and `card_css` in `page.js` hold the CSS to build.

| Decision | ★ | Others |
| --- | --- | --- |
| `width` | `320` | `280`, `360` |
| `upright` (tablet upright, sidebar open) | `scroll` | `stack` = today |

Measured, 1180px tablet with the sidebar open (841px room):

| Column | Titles cut off | Sideways scroll |
| --- | --- | --- |
| 270 (today) | 3 of 10 | 0 |
| 280 | 1 | 31px |
| 320, card limit 18.5rem | 0 | 151px |
| 320, card limit 17rem | 7 | 151px |
| 360 | 4 | 271px, and 72px on a 1440px desktop |

## Picked and built (2026-12-25)
- Picked both ★: `320` · `scroll`, no comments.
- Phones stack by `(max-width: 47.99rem), (pointer: coarse) and (max-height: 30rem)` (the second part is a phone held sideways). The board's container query is gone.
- **ThreadCard/GroupCard's two-line limit is `18.5rem` because a 320px column holds a 294px card.** Change one, change both, or titles get cut.
- Scroll snapping was cut: not asked for, and it cannot line up columns when the overflow is shorter than one column.
- Not tested: dragging a card to an off-screen Idle (headless Chrome cannot drive a native drag; browsers scroll near an edge by themselves), a real iPad.

Page council, 2 rounds: 6.9, then 7.8; wording fixed after.
Code council, 2 rounds: 7.6, then 8.25. Left: just above 320px (a 1360px laptop) cards go back to one line, where long titles are cut as on desktop.
