import assert from 'node:assert/strict'
import test from 'node:test'
import { has_due_items, hold_reason } from '../src/modules/queue_hold.js'

const session = fields => ( { live: true, agent: `claude`, activity: `idle`, ready: false, status: null, blocked: null, ...fields } )

test( `an idle thread that is not ready says why its queue waits`, () => {
    assert.match( hold_reason( session( { blocked: `dialog` } ) ).long, /^Claude is showing a question or dialog/ )
    assert.equal( hold_reason( session( { blocked: `dialog` } ) ).short, `dialog open` )
    assert.match( hold_reason( session( { blocked: `unknown` } ) ).long, /input box isn't empty/ )
    assert.match( hold_reason( session( { blocked: `continuation` } ) ).long, /starting up or recovering/ )
} )

test( `ready, busy, frozen or unexplained threads give no reason`, () => {
    assert.equal( hold_reason( session( { ready: true, blocked: `dialog` } ) ), null )
    assert.equal( hold_reason( session( { activity: `running`, blocked: `unknown` } ) ), null )
    assert.equal( hold_reason( session( { status: `frozen`, blocked: `unknown` } ) ), null )
    assert.equal( hold_reason( session( { blocked: null } ) ), null )
    assert.equal( hold_reason( { ...session( { blocked: `dialog` } ), live: false } ), null )
} )

test( `only items that would go out now count as held`, () => {
    const now = Date.parse( `2026-12-01T12:00:00Z` )
    assert.equal( has_due_items( [ { state: `pending`, trigger: `idle` } ], now ), true )
    assert.equal( has_due_items( [ { state: `pending`, trigger: `at`, at: `2026-12-01T13:00:00Z` } ], now ), false )
    // A loop moved to later waits; one that's due, or set to Run now, doesn't
    assert.equal( has_due_items( [ { state: `pending`, trigger: `repeat`, next_at: `2026-12-01T13:00:00Z` } ], now ), false )
    assert.equal( has_due_items( [ { state: `pending`, trigger: `repeat`, next_at: `2026-12-01T13:00:00Z`, run_now: true } ], now ), true )
    assert.equal( has_due_items( [ { state: `pending`, trigger: `repeat`, next_at: `2026-11-01T13:00:00Z` } ], now ), true )
    assert.equal( has_due_items( [ { state: `pending`, trigger: `at`, at: `2026-12-01T11:00:00Z` } ], now ), true )
    assert.equal( has_due_items( [ { state: `sending`, trigger: `idle` } ], now ), false )
} )
