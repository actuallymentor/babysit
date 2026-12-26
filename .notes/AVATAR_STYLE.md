# One style for repo pictures + refresh with history (2026-12-27): options page out, nothing built

- Ask: a more cohesive style for the thread avatars, in our usual palette, plus a refresh button with history (make new ones, go back to old ones). "People" should be able to.
- Page: https://babysit.mylentor.life/?artifact=ce8be58438eaba6505de85a37b8cd0bb → `babysit artifact answers ce8be58438eaba6505de85a37b8cd0bb` → `{ picks: { style, scheme, where, after, who }, comments, general }`
- Source: `artifacts/avatar-style/` (`paint.js` = color schemes, `look.js` = panel and buttons on the frozen app). `artifacts/avatar-style-draw.mjs` holds the tried prompts per style, `avatar-style-snapshot.mjs` refreezes the app.

| Decision | ★ | Others |
| --- | --- | --- |
| `style` | `paper` (cut paper) | `line`, `blocks`, `buddy` (one mascot) |
| `scheme` | `blues` (blue backgrounds, colorful subjects) | `one` (deep blue only), `all` (coral and gold backgrounds too) |
| `where` | `button` (↻ on the picture opens a panel) | `quick` (↻ draws at once), `menu` (⋯ only) |
| `after` | `use` (new one used at once) | `choose` (side by side), `three` (draw three) |
| `who` | `everyone` (with the repository, on their own thread's login) | `admin` (as today) |

Promised on the page whatever is picked: pictures stay per repository; every repo redrawn once, today's picture stays in its history; last 12 kept; thread pages lose the picture's tint and use the app's blue; pictures move only while working.

## Findings for the build
- **Color slots**: the model paints with eight fixed hex values (back, back2, main, side, light, pop, gold, ink); any other color snaps to the nearest; a scheme swaps them. So the palette is exact on any model, and recoloring needs no new drawing.
- Tried for real: 40 drawings by Claude Sonnet, 5–20 s each; Codex (24–30 s) and Gemini (32–35 s) kept the cut-paper style with the same prompt. All passed `read_drawing`.
- Dark mode: a `#073642` background equals the card's surface and the picture loses its edge: use `#002b36`. On a pale background `back2` must be darker than `light`, or white parts vanish.
- Gold and coral are status colors (needs you, hit a limit): kept out of ★'s backgrounds.
- Phone header: a 28px picture has no room for ↻; tapping the picture opens the panel.
- Today `repo_picture` is admin-only (`src/users/grants.js`) and `pictures.json` keeps one drawing per repo: both change.
- Council, 1 round: 8 / 8 / 8 (Astra, Gemini Hydrogen, Sonnet). All picked paper, blues, button, everyone; Astra preferred `choose` over `use`. Their findings were fixed or answered in the text; not scored again.
