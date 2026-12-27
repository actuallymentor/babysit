# Copy buttons on agent replies (2026-12-27): options page, not built yet

- Ask: "markdown blocks that are outputted by the agent to have a copy button on the block"
- Today: only fenced code has Copy (`MarkdownMessage.jsx`, since 2026-09). Tables, quotes and the whole reply have none
- Page: `babysit artifact answers 18d9ad0491de1dc528ce0e66559b5bfe`; source `artifacts/copy-blocks/`, pictures redrawn into the real app by `artifacts/copy-blocks-shots.mjs` (needs `npm ci` in root and web, and a web build)
- Payload `{ picks: { what, look, place, format } }`, each `{ pick, comment }`. `look` is absent when what=`reply`, `place` when what=`blocks`

## Recommended
- what=`blocks` (button on the thing itself, least clutter), look=`corner` (icon in its own column), format=`smart` (text/html + Markdown as text/plain; also offered: `markdown`, `plain`). place=`end` if whole replies are wanted

## Watch out when building
- The icon needs its own column: over the block it covers wide tables. Code blocks stay exactly as they are (promised on the page), also inside a quote
- `Copied` never resets today; the page promises a check mark "for a moment"
- The title row is one `<button>`: a copy button goes beside it (`Row`), where the running card has its terminal button. Slim rows and `Fallback` bubbles have no such spot
- Component overrides only get rendered children: slice the source with `node.position` for a table's Markdown
- `MarkdownMessage` also renders the side chat (gets the buttons) and the API docs page (promised to stay as it is)

## Council on the page (3 rounds, last one 7, 6, 7; its valid points fixed, not re-scored)
- Kept against advice: no buttons on paragraphs and lists, picking an option is how you preview it
- Screenshots of the fixture app: it scrolls and remounts the timeline on its own. Draw on a copy, check it is still in place after the picture, and look at every picture
