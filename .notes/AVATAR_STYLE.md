# Repository colors (2.82.0 / web 0.107.0, 2026-12-27)

- **Picked:** `wash` (edge + tinted card), `all`, `yes` (pointing fades the others), `remove`. Not ★ on mark and spot: he likes more color on cards than I guessed, as long as nothing is drawn on them.
- Built in `web/src/components/atoms/RepoColor.jsx`. Hues: `REPO_HUES` in `modules/repos.js`, handed out in the model (`model.hues`), neighbors avoided. The seven are already evenly spaced as seen on screen; don't respace them, give fewer out.
- Nested `data-repo-name` multiplies the fade: a group carries it, its members never do. `data-repo` is the New thread picker's.
- `app.e2e.js` in parallel: `ONLY` regex per block of ~20 *neighboring* steps, one process each (~1 min instead of 10). Round-robin parts fail: a few steps lean on the one before.
- Pictures are gone from the code; the host deletes the stored drawings at start (`retire_pictures`).

# How it got here: the owner wanted no repository pictures

- Voice note: pictures are "too visually complicated", add texture, harder to skim. Back to the state before them, the card's left edge in one shared color per repository, plus other ideas and a review of that judgement. He also called the colored thread header cartoonish.
- **Page:** https://babysit.mylentor.life/?artifact=b46bd5a9ef2aa490f3fc3d20bbe578de → `{ picks: { mark, reach, spot, pictures }, comments, general }` (a republish gives a new id: `babysit artifact answers` alone reads the newest)

| Decision | ★ | Others |
| --- | --- | --- |
| `mark` | `edge` (4px left edge + name in the color) | `sections`, `label`, `wash`, `dots` |
| `reach` | `all` (list rows, thin line on top of a thread, folder name) | `board` |
| `spot` | `tap` (repository's name filters the board) | `yes` (hover fades others), `no` |
| `pictures` | `remove` (all of it) | `off` (switch in Settings, one-style pictures) |

- Source: `artifacts/avatar-style/` (`look.js` holds every option on the frozen app), `artifacts/avatar-style-snapshot.mjs` refreezes it.
- For the build: before 2.81 the edge was the *state* color (`995e1bd3` removed it: it repeated the icon). Draw it as `::after` over the card, not an inset shadow: rows and links inside have backgrounds that cover it. `REPO_HUES` has orange (40) and yellow (86), which read as trouble or "needs you" at edge strength: replace them. On the page: 245, 340, 135, 295, 180. Names always beside the color: hues repeat after seven.
- Measured on the sample board (pixels with strong color): pictures 3.9% → edges 0.5% on desktop, 8.2% → 1.5% on a phone.
- Reviewed once, before `tap` was added: Codex 8.5, Gemini 8.5, Sonnet 8. All agreed on too busy and picked edge, everywhere, no hover, remove; all three asked for the tap filter.
- **The one-style pictures and the ↻ panel were built and tested, never released:** commit `1585cd50` on branch `babysit/20261226-225152-e0cf00785806`, taken out again after it. Only needed for `off`. The rest of this file is about that.

# One style for repo pictures + refresh with history: built, not released (see top)

- **Round 1 answers (2026-12-27):** `blocks`, `one`, `button`, `use`, `everyone`. Comment: combine abstract with the mascot, give options. General: the colored thread header looks cartoonish.
- **Round 2 page** (replaced, never answered) → `{ picks: { style, header }, comments, general }`. `style`: ★ `heads`, `alive`, `peeker`, `holder`, `tiles`. `header`: ★ `square`, `edge`, `none`. A republish gives a new id: `babysit artifact answers` without one reads the newest.
- **If another style is picked:** the words are in `MIXES` (`artifacts/avatar-style-draw.mjs`). Swap the Style paragraph in `build_picture_prompt`, rename `STYLE`, redraw `web/dev/pictures/`. If another header: `[data-portrait]` in `ThreadView.jsx`, CSS in `artifacts/avatar-style/look.js`.
- **Never trust samples with a given subject:** let to choose, all three AIs drew owls for nearly every project ("a creature's head" + big eyes = owl). "The object is the head, its outline is the object's outline, no owl, bird, cat or robot" fixed it: 11 real drawings, no two alike. Try `build_picture_prompt` on several READMEs and CLIs after any edit.
- Babysit's own colors are enforced (`in_palette`), no slots to swap: one background for all, so nothing to recolor.
- `hue` still goes out in the fleet: webs before 0.107 drop a picture without one.

# Round 1

## One style for repo pictures + refresh with history (2026-12-27): options page out, nothing built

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
