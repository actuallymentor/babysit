import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { block_markdown } from '../src/modules/copy.js'

// Render as the app does and copy the first block of a kind
const copied = ( source, tag ) => {
    const found = []
    const block = ( { node } ) => {
        found.push( block_markdown( source, node ) )
        return null
    }
    renderToStaticMarkup( createElement( ReactMarkdown, { components: { [ tag ]: block }, remarkPlugins: [ remarkGfm ] }, source ) )
    return found[ 0 ]
}

test( `a table copies as the agent wrote it`, () => {
    const table = `| Screen | Now |\n|---|---|\n| Login | **Stays put** |`
    assert.equal( copied( `Before\n\n${ table }\n\nAfter`, `table` ), table )
} )

test( `a table in a list loses the list's indent`, () => {
    assert.equal( copied( `- Screens:\n\n  | a | b |\n  |---|---|\n  | 1 | 2 |`, `table` ), `| a | b |\n|---|---|\n| 1 | 2 |` )
} )

test( `a quote copies without its signs`, () => {
    assert.equal( copied( `Send this:\n\n> Hi **all**,\n>\n> - one\n>   - two\n\nBye`, `blockquote` ), `Hi **all**,\n\n- one\n  - two` )
} )

test( `a quote keeps lazy lines, inner quotes and code`, () => {
    assert.equal( copied( `> First\nlazy\n>\n> > Inner\n>\n> \`\`\`sh\n>   npm test\n> \`\`\``, `blockquote` ), `First\nlazy\n\n> Inner\n\n\`\`\`sh\n  npm test\n\`\`\`` )
} )

test( `a quote that starts with indented code keeps its indent`, () => {
    assert.equal( copied( `>     npm test\n>     npm run lint`, `blockquote` ), `    npm test\n    npm run lint` )
} )
