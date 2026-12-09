import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loop_run_prompts } from '../src/modules/loop_run.js'
import { time_left } from '../src/modules/format.js'
import { normalize_session } from '../src/modules/data.js'

const NOW = Date.parse( `2026-12-09T12:00:00Z` )
const item = ( id, fields ) => ( { id, text: id, trigger: `idle`, state: `pending`, source: `web`, segment: 0, ...fields } )

test( `time_left rounds up: seconds in the last minute, then minutes and hours`, () => {
    assert.equal( time_left( 41_200 ), `42s` )
    assert.equal( time_left( 60_000 ), `1m` )
    assert.equal( time_left( 3 * 60_000 + 1 ), `4m` )
    assert.equal( time_left( 65 * 60_000 ), `1h 5m` )
    assert.equal( time_left( 2 * 3_600_000 ), `2h` )
    // Rounded once, then split: never `1h 60m`
    assert.equal( time_left( 3_600_000 + 59.5 * 60_000 ), `2h` )
    assert.equal( time_left( 59.5 * 60_000 ), `1h` )
    assert.equal( time_left( -5 ), `0s` )
} )

test( `Run now previews queued one-offs first, then the loop's next step`, () => {
    const loop = item( `loop`, { trigger: `repeat`, source: `loop`, text: `Check CI\n===\nFix what failed\n===\nReport`, segment: 1 } )
    const items = [
        item( `first`, { text: `Rebase on main` } ),
        item( `later`, { trigger: `at`, at: `2026-12-09T15:00:00Z` } ),
        item( `due`, { trigger: `at`, at: `2026-12-09T11:00:00Z`, text: `Due already` } ),
        loop,
    ]
    assert.deepEqual( loop_run_prompts( items, loop, NOW ), [
        { label: `Queued first`, text: `Rebase on main` },
        { label: `Queued first`, text: `Due already` },
        { label: `Loop, step 2 of 3`, text: `Fix what failed` },
    ] )
} )

test( `a multi-step one-off ahead previews only its remaining steps`, () => {
    const loop = item( `loop`, { trigger: `repeat`, source: `loop` } )
    const yaml = item( `yaml`, { source: `yaml`, text: `Done already\n===\nStill to do`, segment: 1 } )
    assert.deepEqual( loop_run_prompts( [ yaml, loop ], loop, NOW ).map( prompt => prompt.text ), [ `Still to do`, `loop` ] )
} )

test( `a web-typed loop is one message, === and all`, () => {
    const loop = item( `loop`, { trigger: `repeat`, text: `a\n===\nb` } )
    assert.deepEqual( loop_run_prompts( [ loop ], loop, NOW ), [ { label: `Loop`, text: `a\n===\nb` } ] )
} )

test( `sessions carry the loop countdown; junk drops to null`, () => {
    const session = normalize_session( { session_id: `s1`, queue: { count: 1, loop_at: `2026-12-09T12:05:00.000Z`, loop_idle_s: 300 } } )
    assert.equal( session.queue.loop_at, `2026-12-09T12:05:00.000Z` )
    assert.equal( session.queue.loop_idle_s, 300 )
    const junk = normalize_session( { session_id: `s2`, queue: { loop_at: `soon`, loop_idle_s: -1 } } )
    assert.deepEqual( [ junk.queue.loop_at, junk.queue.loop_idle_s ], [ null, null ] )
} )
