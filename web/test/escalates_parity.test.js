import assert from 'node:assert/strict'
import test from 'node:test'
import { escalates as server_escalates } from '../server/views.js'
import { escalates as client_escalates } from '../src/modules/triage.js'

// The web image builds src/ alone, so the rule lives twice: this keeps the copies in step
test( `client and server agree on which needs escalate`, () => {
    const needs = [ `ask`, `stuck`, `auth`, `done`, `dry`, `turn` ]
    for( const modifiers of [ [], [ `loop` ] ] ) for( const loop of [ undefined, false, true ] ) for( const parked of [ false, true ] ) for( const paused of [ false, true ] ) {
        for( const include_loops of [ false, true ] ) for( const include_quiet of [ false, true ] ) {
            const session = { modifiers, ...loop !== undefined && { loop }, parked, queue: { paused }, session_id: `s1`, thread_id: `t1` }
            const view = { include_loops, include_quiet }
            for( const need of needs ) {
                assert.equal( client_escalates( session, need, view ), server_escalates( session, need, { view } ), `${ need } modifier=${ modifiers.length > 0 } loop=${ loop } parked=${ parked } paused=${ paused } ${ JSON.stringify( view ) }` )
            }
        }
    }
} )
