import assert from 'node:assert/strict'
import test from 'node:test'
import { newest } from '../server/newest.js'

const start = Date.parse( `2026-01-01T00:00:00Z` )
const thread = ( length, { kind = () => `reply`, chars = 1_000 } = {} ) => ( {
    thread_id: `t`, name: `A thread`, tools: [ { name: `Bash` } ],
    entries: Array.from( { length }, ( _, index ) => ( { id: `entry-${ index }`, kind: kind( index ), at: new Date( start + index * 1_000 ).toISOString(), text: `x`.repeat( chars ) } ) ),
} )
const first_id = document => document.entries[ 0 ].id

test( `newest: a short thread comes whole, tools included`, () => {
    const short = thread( 5 )
    assert.equal( newest( short ), short )
} )

test( `newest: a long one is cut to a first look that says so`, () => {
    const look = newest( thread( 500 ) )
    assert.equal( look.partial, true )
    assert.deepEqual( look.tools, [] )
    assert.equal( look.entries.at( -1 ).id, `entry-499` )
    assert.ok( JSON.stringify( look ).length < 30_000 )
    // Big entries: still a handful
    assert.ok( newest( thread( 50, { chars: 20_000 } ) ).entries.length >= 6 )
} )

test( `newest: starts at a prompt when one is near`, () => {
    const look = newest( thread( 500, { kind: index => index % 10 ? `reply` : `user` } ) )
    assert.equal( look.entries[ 0 ].kind, `user` )
} )

test( `newest: everything since the last visit comes along, up to a limit`, () => {
    const since = start + 440 * 1_000
    const look = newest( thread( 500 ), { since } )
    assert.ok( Date.parse( look.entries[ 0 ].at ) <= since + 1_000, first_id( look ) )
    assert.ok( JSON.stringify( newest( thread( 5_000 ), { since: start } ) ).length < 150_000 )
} )

test( `newest: never loses an entry the app already shows`, () => {
    assert.equal( first_id( newest( thread( 500 ), { from: `entry-300` } ) ), `entry-300` )
    // Gone from the thread (trimmed): as if nothing was held
    assert.equal( first_id( newest( thread( 500 ), { from: `entry-x` } ) ), first_id( newest( thread( 500 ) ) ) )
} )

test( `newest: back after a long run, what was on screen no longer pulls in everything since`, () => {
    const look = newest( thread( 500 ), { from: `entry-10`, since: start + 10_000 } )
    assert.ok( JSON.stringify( look ).length < 150_000 )
    // Reading along, nothing on screen goes away
    assert.equal( first_id( newest( thread( 500 ), { from: `entry-10`, since: start + 495_000 } ) ), `entry-10` )
} )

test( `newest: numeric times (OpenCode) count as unread too`, () => {
    const numeric = thread( 500 )
    numeric.entries.forEach( entry => entry.at = Date.parse( entry.at ) )
    assert.deepEqual( newest( numeric, { since: start + 440_000 } ).entries.length, newest( thread( 500 ), { since: start + 440_000 } ).entries.length )
} )
