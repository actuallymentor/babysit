import assert from 'node:assert/strict'
import test from 'node:test'
import { GROUP_MARGIN_MS, ROW_MARGIN_MS, hold_order, settle_groups, settle_rows } from '../src/modules/group_order.js'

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

// ── settle_rows ─────────────────────────────────────────────────────

const MIN = 60_000
const row = ( thread_id, recent_at, extra = {} ) => ( { thread_id, recent_at, ...extra } )
const flat = () => 0
const ids = rows => rows.map( entry => entry.thread_id )

test( `rows keep their place until clearly fresher than the row above`, () => {
    const shown = [ `a`, `b`, `c` ]
    // b ticked 3 min past a: stays put
    assert.deepEqual( ids( settle_rows( shown, [ row( `a`, 10 * MIN ), row( `b`, 13 * MIN ), row( `c`, 0 ) ], flat ) ), [ `a`, `b`, `c` ] )
    // c is now well past both: climbs to the top
    assert.deepEqual( ids( settle_rows( shown, [ row( `a`, 10 * MIN ), row( `b`, 13 * MIN ), row( `c`, 13 * MIN + ROW_MARGIN_MS + 1 ) ], flat ) ), [ `c`, `a`, `b` ] )
} )

test( `tiers win at once; new rows slot in by tier and recency`, () => {
    const tier = entry => entry.pinned ? 0 : 10
    // A freshly pinned row jumps above unpinned ones even when older
    assert.deepEqual( ids( settle_rows( [ `a`, `b` ], [ row( `a`, 10 * MIN ), row( `b`, 0, { pinned: true } ) ], tier ) ), [ `b`, `a` ] )
    // An unseen row goes where its recency puts it
    assert.deepEqual( ids( settle_rows( [ `a`, `b` ], [ row( `a`, 10 * MIN ), row( `b`, 5 * MIN ), row( `n`, 7 * MIN ) ], flat ) ), [ `a`, `n`, `b` ] )
} )

test( `a custom score settles too; unknown scores hold their place`, () => {
    // Loops by next run: sooner scores higher, null = running now / no time
    const next = entry => entry.next ?? null
    const loop = ( thread_id, next_min ) => ( { thread_id, next: next_min === null ? null : -next_min * MIN } )
    // b runs now (no time): it stays where it was instead of sinking
    assert.deepEqual( ids( settle_rows( [ `a`, `b`, `c` ], [ loop( `a`, 2 ), loop( `b`, null ), loop( `c`, 3 ) ], flat, ROW_MARGIN_MS, next ) ), [ `a`, `b`, `c` ] )
    // a's run rescheduled it a minute later: within the margin, no swap
    assert.deepEqual( ids( settle_rows( [ `a`, `c` ], [ loop( `a`, 4 ), loop( `c`, 3 ) ], flat, ROW_MARGIN_MS, next ) ), [ `a`, `c` ] )
    // An hour later: c is clearly sooner and passes
    assert.deepEqual( ids( settle_rows( [ `a`, `c` ], [ loop( `a`, 60 ), loop( `c`, 3 ) ], flat, ROW_MARGIN_MS, next ) ), [ `c`, `a` ] )
    // New rows: known times before unknown ones
    assert.deepEqual( ids( settle_rows( [], [ loop( `x`, null ), loop( `y`, 9 ), loop( `z`, 1 ) ], flat, ROW_MARGIN_MS, next ) ), [ `z`, `y`, `x` ] )
} )

test( `an unknown score is no wall: known rows settle around it`, () => {
    const next = entry => entry.next ?? null
    const loop = ( thread_id, next_min, extra = {} ) => ( { thread_id, next: next_min === null ? null : -next_min * MIN, ...extra } )
    // b runs (unknown) between a and c; c is now an hour sooner than a: they swap, b keeps slot 2
    assert.deepEqual( ids( settle_rows( [ `a`, `b`, `c` ], [ loop( `a`, 60 ), loop( `b`, null ), loop( `c`, 1 ) ], flat, ROW_MARGIN_MS, next ) ), [ `c`, `b`, `a` ] )
    // A freshly pinned unknown row still jumps its tier at once
    const tier = entry => entry.pinned ? 0 : 10
    assert.deepEqual( ids( settle_rows( [ `a`, `b` ], [ loop( `a`, 1 ), loop( `b`, null, { pinned: true } ) ], tier, ROW_MARGIN_MS, next ) ), [ `b`, `a` ] )
} )

test( `a new loop slots in among the known ones; a running loop keeps its slot`, () => {
    const next = entry => entry.next ?? null
    const loop = ( thread_id, next_min ) => ( { thread_id, next: next_min === null ? null : -next_min * MIN } )
    // [running, 1m] on screen, a loop due in an hour appears: it goes last, running stays first
    assert.deepEqual( ids( settle_rows( [ `r`, `a` ], [ loop( `r`, null ), loop( `a`, 1 ), loop( `n`, 60 ) ], flat, ROW_MARGIN_MS, next ) ), [ `r`, `a`, `n` ] )
} )
