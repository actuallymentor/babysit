import assert from 'node:assert/strict'
import test from 'node:test'
import { normalize_question } from '../server/protocol.js'
import { normalize_question as client_normalize, key_label, next_keys, next_label, option_hint } from '../src/modules/question.js'
import { needs_you } from '../server/views.js'
import { accepts_keys, key_of, text_batches } from '../src/modules/terminal_keys.js'

const QUESTION = {
    text: `Which database?`,
    multi: false,
    review: false,
    tabs: [ { label: `Database`, done: false, submit: false } ],
    options: [ { label: `Postgres`, description: `Relational`, cursor: true, checked: null, free_text: false }, { label: `Type something`, free_text: true } ],
}

test( `normalize_question: keeps the shape, drops junk, needs two options`, () => {
    const question = normalize_question( { ...QUESTION, extra: `x` } )
    assert.deepEqual( question.options.map( option => option.key ), [ `1`, `2` ] )
    assert.equal( question.options[ 1 ].free_text, true )
    assert.equal( question.options[ 1 ].description, `` )
    assert.equal( question.extra, undefined )
    assert.equal( normalize_question( { options: [ { label: `one` } ] } ), null )
    assert.equal( normalize_question( `nope` ), null )
    assert.equal( normalize_question( { ...QUESTION, options: Array.from( { length: 20 }, ( _, index ) => ( { label: `o${ index }` } ) ) } ).options.length, 9 )
} )

test( `client and server normalize questions the same way`, () => {
    for( const raw of [ QUESTION, { ...QUESTION, fingerprint: `0a1b2c3d`, context: [ `x`.repeat( 300 ) ], truncated: true }, { options: [] }, null ] ) {
        assert.deepEqual( client_normalize( raw ), normalize_question( raw ) )
    }
} )

test( `normalize_question: answer keys, editing, next; junk keys fall back to the digit`, () => {
    const raw = {
        ...QUESTION,
        editing: true,
        preview: true,
        next: [ `tab` ],
        options: [
            { label: `Grid`, keys: [ `1`, `enter` ], recommended: true },
            { label: `List`, keys: [ `rm -rf`, `enter` ] },
            { label: `Cards`, keys: [ `ctrl_c` ] },
        ],
    }
    for( const normalize of [ normalize_question, client_normalize ] ) {
        const question = normalize( raw )
        assert.deepEqual( question.options.map( option => option.keys ), [ [ `1`, `enter` ], [ `2` ], [ `3` ] ] )
        assert.equal( question.options[ 0 ].recommended, true )
        assert.equal( question.options[ 1 ].recommended, false )
        assert.equal( question.editing, true )
        assert.equal( question.preview, true )
        assert.deepEqual( question.next, [ `tab` ] )
        // Present: the monitor knows; junk or empty means no key. Absent: an older monitor
        assert.deepEqual( normalize( { ...raw, next: [ `space` ] } ).next, [] )
        assert.deepEqual( normalize( { ...raw, next: [] } ).next, [] )
        assert.equal( normalize( { ...raw, next: undefined } ).next, null )
        assert.equal( normalize( { ...raw, next: null } ).next, null )
        // Server output feeds the client: [] and null survive the round trip
        for( const next of [ [], undefined ] ) assert.deepEqual( client_normalize( JSON.parse( JSON.stringify( normalize_question( { ...raw, next } ) ) ) ).next, normalize_question( { ...raw, next } ).next )
    }
    // Older monitors: no keys published, every option was its digit
    assert.deepEqual( normalize_question( QUESTION ).options.map( option => option.keys ), [ [ `1` ], [ `2` ] ] )
    assert.equal( normalize_question( QUESTION ).editing, false )
    assert.deepEqual( client_normalize( raw ), normalize_question( raw ) )
} )

test( `card helpers: key badges, the way on for every multi-select, the hint line`, () => {
    const single = normalize_question( QUESTION )
    assert.equal( key_label( single.options[ 0 ] ), `1` )
    assert.equal( key_label( { key: `1`, keys: [ `enter` ] } ), `⏎` )
    assert.equal( key_label( { key: `2`, keys: [ `esc` ] } ), `esc` )
    // Preview picks still show their digit
    assert.equal( key_label( { key: `2`, keys: [ `2`, `enter` ] } ), `2` )

    assert.equal( next_keys( single ), null )
    // One tab (OpenCode's `Toppings   Confirm`, Claude's `Toppings  Submit`): still offered
    const multi = normalize_question( { ...QUESTION, multi: true, next: [ `tab` ], tabs: [ { label: `Toppings` }, { label: `Confirm`, submit: true } ] } )
    assert.deepEqual( next_keys( multi ), [ `tab` ] )
    assert.equal( next_label( multi ), `Review and submit` )
    // No tabs and no `next` from an older monitor: Claude's →
    assert.deepEqual( next_keys( { ...multi, tabs: [], next: null } ), [ `right` ] )
    // `next: []` from a monitor that knows no key (Codex): no move-on button, never a guessed →
    assert.equal( next_keys( normalize_question( { ...QUESTION, multi: true, next: [] } ) ), null )
    assert.equal( next_label( { ...multi, tabs: [ { label: `A` }, { label: `B` }, { label: `Submit`, submit: true } ] } ), `Next question` )
    // Claude 2.1.346's lone `Ask · X`: no Submit tab, → + Enter submits directly
    assert.equal( next_label( { ...multi, tabs: [ { label: `Toppings` } ] } ), `Submit` )

    assert.equal( option_hint( { recommended: true, description: `Warm.` } ), `Recommended · Warm.` )
    assert.equal( option_hint( { recommended: false, description: `Warm.` } ), `Warm.` )
} )

test( `normalize_question keeps a valid host fingerprint only`, () => {
    assert.equal( normalize_question( { ...QUESTION, fingerprint: `0a1b2c3d` } ).fingerprint, `0a1b2c3d` )
    assert.equal( normalize_question( { ...QUESTION, fingerprint: `nope` } ).fingerprint, null )
} )

test( `a question outranks an ask in Needs you`, () => {
    const at = new Date().toISOString()
    const needs = needs_you( [
        { session_id: `a`, thread_id: `a`, needs: `ask`, updated_at: at },
        { session_id: `q`, thread_id: `q`, needs: `question`, updated_at: at },
    ] )
    assert.deepEqual( needs.map( entry => entry.need ), [ `question`, `ask` ] )
} )

test( `key_of: named keys, characters, browser shortcuts left alone`, () => {
    assert.equal( key_of( { key: `Enter` } ), `enter` )
    assert.equal( key_of( { key: `Escape` } ), `esc` )
    assert.equal( key_of( { key: `Tab`, shiftKey: true } ), `shift_tab` )
    assert.equal( key_of( { key: ` ` } ), `space` )
    assert.equal( key_of( { key: `A`, shiftKey: true } ), `A` )
    assert.equal( key_of( { key: `c`, ctrlKey: true } ), `ctrl_c` )
    assert.equal( key_of( { key: `v`, metaKey: true } ), null )
    assert.equal( key_of( { key: `r`, ctrlKey: true } ), null )
    assert.equal( key_of( { key: `Shift` } ), null )
    assert.equal( key_of( { key: `F5` } ), null )
} )

test( `text_batches: never Enter or Tab, unsafe chars dropped, capped per request`, () => {
    assert.deepEqual( text_batches( `hi\r\ny\to` ), [ [ `h`, `i`, ` `, `y`, ` `, `o` ] ] )
    assert.deepEqual( text_batches( `a\u202eb\u0007` ), [ [ `a`, `b` ] ] )
    assert.deepEqual( text_batches( `x`.repeat( 70 ) ).map( batch => batch.length ), [ 32, 32, 6 ] )
    assert.deepEqual( text_batches( `` ), [] )
} )

test( `accepts_keys: the first six keys work on old monitors, the rest need typing`, () => {
    assert.equal( accepts_keys( [ `keys` ], [ `enter`, `up` ] ), true )
    assert.equal( accepts_keys( [ `keys` ], [ `1` ] ), false )
    assert.equal( accepts_keys( [ `keys`, `typing` ], [ `1`, `left` ] ), true )
    assert.equal( accepts_keys( [], [ `enter` ] ), false )
} )
