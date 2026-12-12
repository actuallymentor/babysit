import assert from 'node:assert/strict'
import test from 'node:test'
import { card_weight, line_count, lines_label, plan_view, shows_length, turn_start, unseen_since, window_size } from '../src/modules/cards.js'


// ── line_count ──────────────────────────────────────────────────────

test( `line_count: non-empty lines, code lines in, fences and table rules out`, () => {

    assert.equal( line_count( `` ), 0 )
    assert.equal( line_count( undefined ), 0 )
    assert.equal( line_count( `Done.` ), 1 )
    assert.equal( line_count( `One.\n\n\nTwo.\n   \n` ), 2 )

    // Three code lines, two fence markers
    assert.equal( line_count( `Look:\n\n\`\`\`js\nconst a = 1\n\nconst b = 2\n\`\`\`` ), 3 )

    // Header, rule, two rows: the rule renders as no line
    assert.equal( line_count( `| a | b |\n|---|:--:|\n| 1 | 2 |\n| 3 | 4 |` ), 3 )

} )

test( `lines_label: singular and plural`, () => {
    assert.equal( lines_label( 1 ), `1 line` )
    assert.equal( lines_label( 84 ), `84 lines` )
} )

test( `shows_length: the chip starts at 3 lines`, () => {
    assert.equal( shows_length( 0 ), false )
    assert.equal( shows_length( 2 ), false )
    assert.equal( shows_length( 3 ), true )
    assert.equal( shows_length( 84 ), true )
} )


// ── card_weight ─────────────────────────────────────────────────────

test( `card_weight: a TL;DR always makes a report`, () => {
    assert.equal( card_weight( { tldr: true, reply: `Ok.` } ), `report` )
    assert.equal( card_weight( { tldr: true } ), `report` )
} )

test( `card_weight: short plain replies are updates`, () => {
    assert.equal( card_weight( { reply: `Pushed the fix; CI is running.` } ), `update` )
    assert.equal( card_weight( { reply: `Line one.\nLine two.\nLine three.` } ), `update` )
    assert.equal( card_weight( {} ), `update` )
} )

test( `card_weight: long or structured replies are reports`, () => {
    assert.equal( card_weight( { reply: `1\n2\n3\n4` } ), `report` )
    assert.equal( card_weight( { reply: `Done:\n- one` } ), `report` )
    assert.equal( card_weight( { reply: `Steps:\n1. one` } ), `report` )
    assert.equal( card_weight( { reply: `## Result` } ), `report` )
    assert.equal( card_weight( { reply: `| a | b |` } ), `report` )
    assert.equal( card_weight( { reply: `\`\`\`\nx\n\`\`\`` } ), `report` )
    assert.equal( card_weight( { reply: `> quoted` } ), `report` )
} )

test( `card_weight: inline markup alone stays an update`, () => {
    assert.equal( card_weight( { reply: `Renamed \`foo\` to **bar**.` } ), `update` )
} )


// ── turn_start ──────────────────────────────────────────────────────

test( `turn_start: earliest prompt or delivery since the last reply`, () => {

    const entries = [
        { kind: `user`, at: 100 },
        { kind: `reply`, at: 200 },
        { kind: `tldr`, at: 210 },
        { kind: `event`, at: 300, meta: { type: `queue` } },
        { kind: `user`, at: 305 },
        { kind: `event`, at: 310, meta: { type: `rule` } },
        { kind: `user`, at: 400 },
    ]
    assert.equal( turn_start( entries ), 300 )

} )

test( `turn_start: null when nothing started a turn after the last reply`, () => {
    assert.equal( turn_start( [] ), null )
    assert.equal( turn_start( [ { kind: `user`, at: 1 }, { kind: `reply`, at: 2 } ] ), null )
    assert.equal( turn_start( [ { kind: `reply`, at: 2 }, { kind: `event`, at: 3, meta: { type: `restart` } } ] ), null )
} )

test( `turn_start: a fresh thread starts at its first prompt`, () => {
    assert.equal( turn_start( [ { kind: `event`, at: 5, meta: { type: `launch` } }, { kind: `user`, at: 9 } ] ), 9 )
} )


// ── unseen_since ────────────────────────────────────────────────────

test( `unseen_since: counts turns and asks after the last read, skips events`, () => {

    const flow = [
        { kind: `turn`, id: `a`, at: 100 },
        { kind: `events`, id: `e`, at: 150 },
        { kind: `turn`, id: `b`, at: 200 },
        { kind: `ask`, id: `c`, at: 300 },
    ]

    assert.deepEqual( unseen_since( flow, 120 ), { key: `b`, count: 2, ids: [ `b`, `c` ] } )
    assert.deepEqual( unseen_since( flow, 300 ), { key: null, count: 0, ids: [] } )
    assert.deepEqual( unseen_since( flow, 140 ), { key: `b`, count: 2, ids: [ `b`, `c` ] } )

} )

test( `unseen_since: a first visit marks nothing`, () => {
    assert.deepEqual( unseen_since( [ { kind: `turn`, id: `a`, at: 1 } ], null ), { key: null, count: 0, ids: [] } )
} )

test( `unseen_since: arrivals after the horizon are live, not unseen`, () => {
    const flow = [
        { kind: `turn`, id: `a`, at: 100 },
        { kind: `turn`, id: `b`, at: 200 },
        { kind: `ask`, id: `c`, at: 300 },
        { kind: `turn`, id: `d`, at: 400 },
    ]
    assert.deepEqual( unseen_since( flow, 150, 300 ), { key: `b`, count: 2, ids: [ `b`, `c` ] } )
    // Nothing unseen when the visit began: a live arrival never draws a divider
    assert.deepEqual( unseen_since( flow, 300, 300 ), { key: null, count: 0, ids: [] } )
} )

test( `unseen_since: a TL;DR landing after its reply keeps the reply's time`, () => {
    const flow = [
        { kind: `turn`, id: `a`, at: 200, reply: { at: 200 } },
        { kind: `turn`, id: `t`, at: 400, reply: { at: 250 } },
        { kind: `turn`, id: `live`, at: 500, reply: { at: 450 } },
    ]
    // Visit began at 300, before the TL;DR (400) of the reply at 250 landed; 450 is live
    assert.deepEqual( unseen_since( flow, 100, 300 ), { key: `a`, count: 2, ids: [ `a`, `t` ] } )
} )

// ── window_size ─────────────────────────────────────────────────────

test( `window_size: the page size when the first unseen node is already in it`, () => {
    const flow = Array.from( { length: 50 }, ( _, index ) => ( { id: `n${ index }` } ) )
    assert.equal( window_size( flow, `n45`, 30 ), 30 )
    assert.equal( window_size( flow, null, 30 ), 30 )
    assert.equal( window_size( flow, `gone`, 30 ), 30 )
} )

test( `window_size: stretches back to reach an older first unseen node`, () => {
    const flow = Array.from( { length: 50 }, ( _, index ) => ( { id: `n${ index }` } ) )
    assert.equal( window_size( flow, `n5`, 30 ), 45 )
    assert.equal( window_size( flow, `n0`, 30 ), 50 )
} )

test( `window_size: the stretch stops at the cap; asking for more still works`, () => {
    const flow = Array.from( { length: 500 }, ( _, index ) => ( { id: `n${ index }` } ) )
    assert.equal( window_size( flow, `n10`, 30 ), 200 )
    assert.equal( window_size( flow, `n10`, 30, 100 ), 100 )
    assert.equal( window_size( flow, `n10`, 260 ), 260 )
} )


// ── plan_view ───────────────────────────────────────────────────────

const steps = ( ...statuses ) => statuses.map( ( status, index ) => ( { text: `Step ${ index + 1 }`, status } ) )

test( `plan_view: rail while running with steps left, never for a short or old finished plan`, () => {

    assert.equal( plan_view( { plan: steps( `done`, `active`, `pending` ), plan_at: 5, live: true, since: 10 } ).rail, true )
    assert.equal( plan_view( { plan: steps( `active` ), plan_at: 5, live: true } ).rail, false )
    // A new turn on a thread whose old plan is all done: no rail of stale checks
    assert.equal( plan_view( { plan: steps( `done`, `done` ), plan_at: 5, live: true, since: 10 } ).rail, false )
    // This turn finished the last step: the rail stays until the turn ends and the chip takes over
    assert.equal( plan_view( { plan: steps( `done`, `done` ), plan_at: 15, live: true, since: 10 } ).rail, true )
    assert.equal( plan_view( { plan: steps( `done`, `active` ), plan_at: 5, live: false } ).rail, false )

} )

test( `plan_view: chip only when the plan finished during the latest turn`, () => {

    const done = steps( `done`, `done`, `done` )
    assert.equal( plan_view( { plan: done, plan_at: 200, live: false, since: 100 } ).chip, true )
    // Finished before this turn started (a summary stamped at the end of the turn before): no chip
    assert.equal( plan_view( { plan: done, plan_at: 50, live: false, since: 100 } ).chip, false )
    // Turn start unknown: trust the stamp
    assert.equal( plan_view( { plan: done, plan_at: 50, live: false } ).chip, true )
    // Older monitors send no stamp: stay quiet rather than stick forever
    assert.equal( plan_view( { plan: done, plan_at: null, live: false } ).chip, false )
    assert.equal( plan_view( { plan: done, plan_at: 200, live: true, since: 100 } ).chip, false )

} )

test( `plan_view: "now" sits under the first active step, else the next pending, else the last`, () => {

    assert.equal( plan_view( { plan: steps( `done`, `active`, `active` ), plan_at: 1, live: true } ).host, 1 )
    assert.equal( plan_view( { plan: steps( `done`, `pending`, `pending` ), plan_at: 1, live: true } ).host, 1 )
    assert.equal( plan_view( { plan: steps( `done`, `done` ), plan_at: 1, live: false } ).host, 1 )

} )
