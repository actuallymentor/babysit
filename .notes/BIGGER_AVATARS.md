# Bigger pictures on board cards (2026-12-26): `side` · `status` picked, built in 2.81.1 / web 0.106.1

- Ask: the repo pictures on board cards are too small; options to make them more prominent, on a page.
- Page: https://babysit.mylentor.life/?artifact=40839f4950e30adfbb1ed9ff427232d9 → `babysit artifact answers 40839f4950e30adfbb1ed9ff427232d9` (only from the thread that published it) → `{ picks: { size, badges }, comments, general }`
- Source: `artifacts/bigger-avatars/`. `look.js` holds every option as CSS + DOM on the frozen app; `artifacts/bigger-avatars-snapshot.mjs` refreezes it.

| Decision | ★ | Others |
| --- | --- | --- |
| `size` | `side` (64px wide, fills the card's left side) | `slim` (52px wide, card stays 51px), `medium` (48px square), `large` (64px square) |
| `badges` | `status` (agent logo moves to the line under the title) | `both` (as today), `none` (both on that line) |

## Measured (one-line title, phone 390px)
| | today | side | slim | medium | large |
| --- | --- | --- | --- | --- | --- |
| card height | 51 | 66 | 51 | 60 | 76 |

## Findings
- At 36px the two badges cover much of the drawing: size is only half of "prominent".
- `cover` (picture on top) is left out: it was offered in [REPO_PICTURES.md](REPO_PICTURES.md) and not picked.
- The app drops an `<img>` that fails to load: a snapshot rewrites picture addresses in a clone, never in the live page.
- Build: the unfolded details' left padding (`$pictured` in ThreadCard) and the picture's lower-left corner radius depend on the pick.
- A full-side picture is as tall as its card: a three-line title cuts off about a third of its width. `slim` crops more.
- Dropped: `fade` (picture dissolving into the card). It cropped the drawings badly and left the badges mid-picture.
- Options page: resizing reloaded every preview (blank for a moment). Frames now load only when their content changes; a resize only rescales. Reuse this `page.js`, not the older pages'.
- Council, 3 rounds: 7.3 → 7.7 → 7.3. The last round's 6 was mostly for blank previews (that reload, fixed) and matching options to pictures (each option now sits under its own); not scored again. In rounds 2 and 3, four of six picked `side`, one `slim`, one `medium`; everyone picked `status`.

## Build
- `beside_picture` (RepoPicture.jsx) makes the room; the picture is absolute and as tall as the element that carries it. It must be an element with nothing under it, or add `square_foot`.
- Not on the page, decided in the build: queued cards get the same picture along both lines; a snoozed card's wake time gets its own line up to 26rem (sharing the repo's line left "cou…"); unfolded details run across the whole card (aligned with the title they left a blank strip under the picture).
- README screenshots (`docs/screenshots/`) predate even the compact cards; not redone here.
- The room beside the picture belongs on the link or button itself. On the head around it, the gap beside the picture and the strips above and below it opened nothing. An absolute holder with both `left` and `right` swallows clicks the same way: `width: fit-content`.
- Returning an element from puppeteer's `$eval` does not give a truthy value: return a Boolean.
- Council on the build, 3 rounds: 7 → 7.7 → 7.7 (8/8/7 last, no broken behaviour). Accepted: on a one-line card ⋯ sits about 5px below the repo's line; the wake chip's tap height on phones is about 25px (holding the card has Snooze too); the logo under the title has no tooltip (the status icon's says the agent).
