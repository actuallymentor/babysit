import assert from 'node:assert/strict'
import test from 'node:test'
import { unified } from 'unified'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { block_markdown } from '../src/modules/copy.js'

// The first block of a kind, found by the parser the app renders with
const copied = ( source, type ) => {
    const find = node => node.type === type ? node : node.children?.map( find ).find( Boolean )
    const { position } = find( unified().use( remarkParse ).use( remarkGfm ).parse( source ) )
    return block_markdown( source, { position, tagName: type } )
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
