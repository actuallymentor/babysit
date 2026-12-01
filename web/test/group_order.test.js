import assert from 'node:assert/strict'
import test from 'node:test'
import { GROUP_MARGIN_MS, hold_order, settle_groups } from '../src/modules/group_order.js'

const MINUTE = 60_000
const NOW = Date.parse( `2026-12-01T12:00:00Z` )

// Groups from `[ key, minutes ago ]` pairs
const groups = ( ...pairs ) => pairs.map( ( [ key, minutes ] ) => ( { key, recent_at: NOW - minutes * MINUTE } ) )

test( `first render orders repo groups by recency`, () => {
    assert.deepEqual( settle_groups( [], groups( [ `b`, 50 ], [ `a`, 5 ], [ `c`, 200 ] ) ), [ `a`, `b`, `c` ] )
} )

test( `a repo passes the group above only when more than 30 minutes fresher`, () => {
    const remembered = [ `a`, `b` ]

    // b is 20 minutes fresher than a: not enough, a stays on top
    assert.deepEqual( settle_groups( remembered, groups( [ `a`, 40 ], [ `b`, 20 ] ) ), [ `a`, `b` ] )

    // Exactly the margin is still not enough
    assert.deepEqual( settle_groups( remembered, [ { key: `a`, recent_at: NOW - GROUP_MARGIN_MS }, { key: `b`, recent_at: NOW } ] ), [ `a`, `b` ] )

    // 31 minutes fresher: b moves up
    assert.deepEqual( settle_groups( remembered, groups( [ `a`, 41 ], [ `b`, 10 ] ) ), [ `b`, `a` ] )
} )

test( `bubble passes repeat until stable`, () => {
    // d is far fresher than everything above it: it climbs all the way up
    assert.deepEqual( settle_groups( [ `a`, `b`, `c`, `d` ], groups( [ `a`, 300 ], [ `b`, 290 ], [ `c`, 280 ], [ `d`, 1 ] ) ), [ `d`, `a`, `b`, `c` ] )

    // c is only 10 minutes fresher than b, so it stops below b, though far fresher than a
    assert.deepEqual( settle_groups( [ `a`, `b`, `c` ], groups( [ `a`, 120 ], [ `b`, 15 ], [ `c`, 5 ] ) ), [ `b`, `c`, `a` ] )

    // Stable input stays put
    const settled = settle_groups( [ `x`, `y`, `z` ], groups( [ `x`, 10 ], [ `y`, 30 ], [ `z`, 25 ] ) )
    assert.deepEqual( settled, [ `x`, `y`, `z` ] )
} )

test( `new repos insert by recency, vanished ones drop out`, () => {
    // n (2m ago) is fresher than both: it lands on top; m (90m) lands between
    assert.deepEqual( settle_groups( [ `a`, `b` ], groups( [ `a`, 20 ], [ `b`, 60 ], [ `n`, 2 ], [ `m`, 90 ] ) ), [ `n`, `a`, `b`, `m` ] )
    assert.deepEqual( settle_groups( [ `gone`, `a` ], groups( [ `a`, 5 ] ) ), [ `a` ] )
} )

test( `hold_order keeps the shown order and appends unseen items`, () => {
    const rows = [ { thread_id: `c` }, { thread_id: `new` }, { thread_id: `a` }, { thread_id: `b` } ]
    assert.deepEqual( hold_order( [ `a`, `b`, `c` ], rows, row => row.thread_id ).map( row => row.thread_id ), [ `a`, `b`, `c`, `new` ] )
    assert.deepEqual( hold_order( [], [ `y`, `x` ] ), [ `y`, `x` ] )
} )
