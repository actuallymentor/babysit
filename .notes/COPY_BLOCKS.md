# Copy buttons on agent replies (2026-12-27): built in 2.83.0

- Ask: "markdown blocks that are outputted by the agent to have a copy button on the block"
- Before: only fenced code has Copy (`MarkdownMessage.jsx`, since 2026-09). Tables, quotes and the whole reply have none
- Page: `babysit artifact answers 18d9ad0491de1dc528ce0e66559b5bfe`; source `artifacts/copy-blocks/`, pictures redrawn into the real app by `artifacts/copy-blocks-shots.mjs` (needs `npm ci` in root and web, and a web build)
- Payload `{ picks: { what, look, place, format } }`, each `{ pick, comment }`. `look` is absent when what=`reply`, `place` when what=`blocks`

## Picked (no comments): what=`blocks`, look=`corner`, format=`smart`

## How it is built
- `web/src/modules/copy.js`: Markdown is cut from the reply's source by the block's position (list indent and one level of `>` removed); HTML is the rendered block without attributes and `[data-copy-ui]`
- `MarkdownMessage` gives the source to its blocks through a context. Null = no buttons: blocks inside a quote, and the API docs page (`copy_blocks={ false }`)
- The icon has a grid column of its own: over the block it covers wide tables. Code blocks keep their look, also inside a quote
- Checked in Chrome and WebKit: both take `text/plain` + `text/html` in one ClipboardItem. Pasting into real Docs, Gmail or Sheets was not tried

## Accepted limits
- A quote inside a list: lines without their own `>` keep the list's indent. Reference links (`[text][1]`) copy without their address, HTML comments and images that the app hides are in the Markdown
- No clipboard on plain http: "Copy failed", as for code blocks

## Council on the page (3 rounds, last one 7, 6, 7; its valid points fixed, not re-scored)
- Kept against advice: no buttons on paragraphs and lists, picking an option is how you preview it
- Screenshots of the fixture app: it scrolls and remounts the timeline on its own. Draw on a copy, check it is still in place after the picture, and look at every picture
