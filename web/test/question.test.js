import assert from 'node:assert/strict'
import test from 'node:test'
import { normalize_question } from '../server/protocol.js'
import { normalize_question as client_normalize } from '../src/modules/question.js'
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
