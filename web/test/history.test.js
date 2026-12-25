import assert from 'node:assert/strict'
import test from 'node:test'
import { fresh_history, history_draft, history_step, message_history, with_older } from '../src/modules/history.js'

const HISTORY = [ `first`, `second\nline two`, `third` ]

// Press keys from a starting box; caret lands at the end after each recall, like the composer
const press = ( keys, { text = ``, caret = text.length, history = HISTORY } = {} ) => {
    let state = fresh_history()
    for( const key of keys ) {
        const step = history_step( state, history, { key, text, start: caret, end: caret } )
        if( !step ) return { text, moved: false }
        ;( { state, text } = step )
        caret = text.length
    }
    return { text, moved: true, state }
}

const at = ( ...texts ) => texts.map( ( text, index ) => ( { text, at: index } ) )

test( `message_history keeps each text once at its latest send`, () => {
    assert.deepEqual( message_history( at( `a`, `b`, `a`, ``, `  `, `c` ) ), [ `b`, `a`, `c` ] )
} )

test( `message_history orders mixed sources by time, not position`, () => {
    // Journal A, B, C (C from another device) and local echoes of A, B sent earlier
    const journal = [ { text: `A`, at: 1 }, { text: `B`, at: 2 }, { text: `C`, at: 3 } ]
    const sends = [ { text: `A`, at: `1970-01-01T00:00:00.001Z` }, { text: `B`, at: 2 } ]
    assert.deepEqual( message_history( [ ...journal, ...sends ] ), [ `A`, `B`, `C` ] )
    // A resend of an old text moves it to the end at once
    assert.deepEqual( message_history( [ ...journal, { text: `A`, at: 4 } ] ), [ `B`, `C`, `A` ] )
} )

test( `↑ in an empty box recalls newest, then older`, () => {
    assert.equal( press( [ `ArrowUp` ] ).text, `third` )
    assert.equal( press( [ `ArrowUp`, `ArrowUp` ] ).text, `second\nline two` )
} )

test( `↑ stops at the oldest entry`, () => {
    const history = [ `a`, `b`, `c` ]
    assert.equal( press( [ `ArrowUp`, `ArrowUp`, `ArrowUp` ], { history } ).text, `a` )
    assert.equal( press( [ `ArrowUp`, `ArrowUp`, `ArrowUp`, `ArrowUp` ], { history } ).moved, false )
} )

test( `↑ at caret 0 stashes the draft; ↓ at the end restores it`, () => {
    let state = fresh_history()
    let step = history_step( state, HISTORY, { key: `ArrowUp`, text: `draft`, start: 0, end: 0 } )
    assert.equal( step.text, `third` )
    ;( { state } = step )
    step = history_step( state, HISTORY, { key: `ArrowDown`, text: `third`, start: 5, end: 5 } )
    assert.equal( step.text, `draft` )
    assert.equal( step.state.index, null )
} )

test( `typed text with the caret mid-way keeps native arrows`, () => {
    assert.equal( press( [ `ArrowUp` ], { text: `draft`, caret: 2 } ).moved, false )
    assert.equal( press( [ `ArrowDown` ], { text: `draft` } ).moved, false )
} )

test( `multi-line recalled entry: ↑ from its last line is native, ↓ from it walks`, () => {
    const { state } = press( [ `ArrowUp`, `ArrowUp` ] )
    const text = `second\nline two`
    assert.equal( history_step( state, HISTORY, { key: `ArrowUp`, text, start: text.length, end: text.length } ), null )
    assert.equal( history_step( state, HISTORY, { key: `ArrowUp`, text, start: 3, end: 3 } ).text, `first` )
    assert.equal( history_step( state, HISTORY, { key: `ArrowDown`, text, start: 9, end: 9 } ).text, `third` )
} )

test( `edits to a recalled entry survive walking away and back`, () => {
    let { state } = press( [ `ArrowUp` ] )
    let step = history_step( state, HISTORY, { key: `ArrowUp`, text: `third!`, start: 0, end: 0 } )
    assert.equal( step.text, `second\nline two` )
    step = history_step( step.state, HISTORY, { key: `ArrowDown`, text: step.text, start: step.text.length, end: step.text.length } )
    assert.equal( step.text, `third!` )
} )

test( `a selection or empty history never hijacks the keys`, () => {
    assert.equal( history_step( fresh_history(), HISTORY, { key: `ArrowUp`, text: `abc`, start: 0, end: 2 } ), null )
    assert.equal( history_step( fresh_history(), [], { key: `ArrowUp`, text: ``, start: 0, end: 0 } ), null )
} )

test( `history landing mid-browse never shifts entries or eats the draft`, () => {
    let step = history_step( fresh_history(), HISTORY, { key: `ArrowUp`, text: `draft`, start: 0, end: 0 } )
    assert.equal( step.text, `third` )
    assert.equal( history_draft( step.state, step.text ), `draft` )
    // A new message arrives: the walk keeps its snapshot
    const grown = [ ...HISTORY, `fourth` ]
    step = history_step( step.state, grown, { key: `ArrowDown`, text: `third`, start: 5, end: 5 } )
    assert.equal( step.text, `draft` )
    // Back at the draft, the next ↑ sees the new message
    step = history_step( step.state, grown, { key: `ArrowUp`, text: `draft`, start: 0, end: 0 } )
    assert.equal( step.text, `fourth` )
} )

test( `older messages that arrive mid-browse are one ↑ further, edits stay with their entry`, () => {
    let step = history_step( fresh_history(), [ `third`, `fourth` ], { key: `ArrowUp`, text: ``, start: 0, end: 0 } )
    step = history_step( step.state, [], { key: `ArrowUp`, text: `fourth, edited`, start: 0, end: 0 } )
    assert.equal( step.text, `third` )

    const all = [ `first`, `second`, `third`, `fourth` ]
    const longer = with_older( step.state, all )
    assert.equal( history_step( longer, all, { key: `ArrowUp`, text: `third`, start: 0, end: 0 } ).text, `second` )
    assert.equal( history_step( longer, all, { key: `ArrowDown`, text: `third`, start: 5, end: 5 } ).text, `fourth, edited` )

    // A message sent meanwhile shifts nothing
    assert.equal( with_older( step.state, [ `third`, `fourth`, `fifth` ] ), step.state )
} )
