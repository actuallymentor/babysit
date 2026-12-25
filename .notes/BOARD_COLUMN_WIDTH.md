# Board column minimum width (2026-12-25): waiting for picks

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

Build notes
- **Raise ThreadCard/GroupCard's `17rem` container limit to `18.5rem` with 320px**, or titles get worse than today.
- Phones stay stacked, sideways ones (844×390, sidebar visible) included: the preview CSS does not cover that, add a height rule.
- Test dragging a card to Idle while Idle is off screen.
- Scroll snapping was cut: not asked for, and it cannot line up columns when the overflow is shorter than one column.

Council, 2 rounds: 6.9, then 7.8; wording fixed after.
