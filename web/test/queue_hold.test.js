import assert from 'node:assert/strict'
import test from 'node:test'
import { hold_reason } from '../src/modules/queue_hold.js'

const session = fields => ( { live: true, agent: `claude`, activity: `idle`, ready: false, status: null, blocked: null, ...fields } )

test( `an idle thread that is not ready says why its queue waits`, () => {
    assert.match( hold_reason( session( { blocked: `dialog` } ) ), /^Claude is showing a dialog/ )
    assert.match( hold_reason( session( { blocked: `unknown` } ) ), /composer doesn't look empty/ )
    assert.match( hold_reason( session( { blocked: `continuation` } ) ), /startup or recovery/ )
} )

test( `ready, busy, frozen or unexplained threads give no reason`, () => {
    assert.equal( hold_reason( session( { ready: true, blocked: `dialog` } ) ), null )
    assert.equal( hold_reason( session( { activity: `running`, blocked: `unknown` } ) ), null )
    assert.equal( hold_reason( session( { status: `frozen`, blocked: `unknown` } ) ), null )
    assert.equal( hold_reason( session( { blocked: null } ) ), null )
    assert.equal( hold_reason( { ...session( { blocked: `dialog` } ), live: false } ), null )
} )
