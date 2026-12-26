# Agent colors on cards (2026-12-26): `badge` · `all` picked, built in 2.81.0 / web 0.106.0

- Ask: the card's left edge shows the agent instead of the status (the icon does that). Orange Claude, blue Codex, purple Antigravity, black OpenCode. Consider other ways too.
- Page: https://babysit.mylentor.life/?artifact=e0ef2f777f9b483d07751af511fb721f → `babysit artifact answers e0ef2f777f9b483d07751af511fb721f` (only from the thread that published it) → `{ picks: { mark, where }, comments, general }`
- Source: `artifacts/agent-colors/`. `look.js` holds every option as CSS + DOM on the frozen app; `artifacts/agent-colors-snapshot.mjs` refreezes it.

| Decision | ★ | Others |
| --- | --- | --- |
| `mark` | `edge` | `both` (edge + logo before the arrow), `logo`, `badge` (logo on the status icon), `word` (name after the time) |
| `where` | `all` (board + thread list) | `board` |

## Picked and built
- User picked `badge` · `all`, not the ★ `edge`; no comments. All state edges are gone; queued launches keep their dashed edge ("not started yet").
- `StatusGlyph agent=…` draws `AgentMark` on its corner. Rows set `--behind` (their own background), which the logo's gap is painted with: a new row background goes through `--behind`, or the logo gets a halo.
- Colors are theme tokens (`--agent-*` in index.jsx), shared with the open thread's top line and the group message circles.
- Recover rows have no logo: the host does not publish their agent. Search results and queued launches have none either (not asked).

## Findings from the options stage
- Trial colors, light / dark: Claude `#d9692f` / `#f08a55`, Codex `#2f73e0` / `#6ba4ff`, Antigravity `#9a4fd6` / `#c792f5`, OpenCode `#16161d` / `#f4f7f9` (black vanishes on dark).
- `AGENT_ACCENTS` (Monogram.jsx) has other colors today (OpenCode green, Codex gray-blue) and also paints the open thread's top line. The page proposes matching them.
- Group heading dots in the thread list stay status colors: they are the group's only status there.
- Thread list on touch: ⋯ is `display: none`, so a logo at the row's end needs room of its own. A loop's ring is styled as the glyph's last child: a badge goes before it.
- `badge` clashes with the `avatar` option of [REPO_PICTURES.md](REPO_PICTURES.md): both want the status icon's corner.
- Logos: `@lobehub/icons-static-svg` (MIT), one-color versions.
- Fixture server: also needs `npm ci` in the repo root, not only in `web/`.
- Council, 3 rounds: 6.4 → 7.5 (one reviewer cut off) → 8. It moved the ★ from `both` to `edge`. Reviewers would drop matching the other agent colors, which nobody asked for: the page says "I would", so check the answer before doing it.
- Council on the build, 2 rounds: 7.5 → 8.5. The logo covers part of the loop countdown ring: accepted, the picked preview showed it.
