import assert from 'node:assert/strict'
import test from 'node:test'
import { chunks_of, decode, encode, have_of } from '../server/delta.js'

const wire = value => JSON.parse( JSON.stringify( value ) )
const entry = number => ( { id: `entry-${ number }`, kind: `reply`, text: `Reply number ${ number }, long enough to be worth a reference` } )
const thread = ( from, to, more = {} ) => ( { thread_id: `t`, name: `A thread`, plan: [], entries: Array.from( { length: to - from }, ( _, index ) => entry( from + index ) ), where: { now: `Writing the first of the tests`, needs: `` }, ...more } )

/** Send `now` to someone who holds `before`. */
const trip = ( before, now ) => {
    const held = chunks_of( before )
    const sent = encode( now, have_of( held ) )
    const got = decode( wire( sent.body ), sent.check, held )
    return { bytes: JSON.stringify( sent.body ).length, document: got?.document }
}

test( `delta: one more entry costs one entry`, () => {
    const { bytes, document } = trip( thread( 0, 500 ), thread( 0, 501 ) )
    assert.deepEqual( document, thread( 0, 501 ) )
    assert.ok( bytes < 400, `${ bytes } bytes` )
} )

test( `delta: a list trimmed at the front, an edited entry, older entries put before`, () => {
    for( const [ before, now ] of [
        [ thread( 0, 500 ), thread( 1, 501 ) ],
        [ thread( 0, 5 ), { ...thread( 0, 5 ), entries: thread( 0, 5 ).entries.with( 2, { ...entry( 2 ), text: `Changed afterwards, and still a long text` } ) } ],
        [ thread( 480, 500 ), thread( 0, 500 ) ],
        [ {}, thread( 0, 3 ) ],
        [ thread( 0, 3 ), {} ],
    ] ) assert.deepEqual( trip( before, now ).document, now )
} )

test( `delta: every JSON shape survives, key order included`, () => {
    const odd = { list: [ null, 1, `short`, [ 1, 2 ], {}, `a string that is long enough to be a chunk` ], nothing: null, yes: true, deep: { deeper: { deepest: [ `far down, and long enough for a reference too` ] } }, text: `é`.repeat( 40 ) }
    assert.equal( JSON.stringify( trip( odd, odd ).document ), JSON.stringify( odd ) )
    for( const plain of [ [ 1, 2, 3 ], `text`, null ] ) assert.deepEqual( trip( plain, plain ).document, plain )
} )

test( `delta: text that looks like a reference is sent whole`, () => {
    assert.equal( encode( { note: { $have: [ 0, 1 ] } }, `` ), null )
} )

test( `delta: a wrong or missing chunk is noticed, never shown`, () => {
    const held = chunks_of( thread( 0, 10 ) )
    const { body, check } = encode( thread( 0, 11 ), have_of( held ) )
    assert.equal( decode( wire( body ), check, held.slice( 0, 3 ) ), null )
    assert.equal( decode( wire( body ), check, held.with( 4, held[ 5 ] ) ), null )
} )

test( `delta: short hashes that clash inside one document don't cost the whole document each time`, () => {
    // Enough entries that some of them share a short hash
    const many = Array.from( { length: 40_000 }, ( _, number ) => entry( number ) )
    const shorts = new Map()
    const twins = chunks_of( { many } ).flatMap( ( { hash, value } ) => {
        const twin = shorts.get( hash.slice( -5 ) )
        shorts.set( hash.slice( -5 ), value )
        return twin ? [ [ twin, value ] ] : []
    } )
    assert.ok( twins.length, `no twins to test with` )
    const before = { ...thread( 0, 100 ), entries: [ ...thread( 0, 100 ).entries, ...twins[ 0 ] ] }
    const now = { ...before, entries: [ ...before.entries, entry( `new` ) ] }
    assert.deepEqual( trip( before, now ).document, now )
} )
