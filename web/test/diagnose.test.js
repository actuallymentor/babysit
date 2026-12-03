import assert from 'node:assert/strict'
import test from 'node:test'
import { needs_facts, needs_verdict } from '../src/modules/diagnose.js'

const session = fields => ( { live: true, activity: `idle`, unread: true, ready: true, blocked: null, needs: null, status: null, versions: { babysit: `2.18.0` }, ...fields } )

test( `names the first condition that keeps a finished thread out of Needs you`, () => {
    assert.match( needs_verdict( session( {} ), `done` ), /^In Needs you: done/ )
    assert.match( needs_verdict( session( { activity: `waiting` } ), null ), /waiting, not idle/ )
    assert.match( needs_verdict( session( { unread: false } ), null ), /no unread turn/ )
    assert.match( needs_verdict( session( { ready: false, blocked: `unknown` } ), null ), /doesn't call it ready \(unknown\)/ )
    assert.match( needs_verdict( session( { live: false } ), null ), /^Closed/ )
} )

test( `lists the raw facts with the monitor version`, () => {
    assert.deepEqual( needs_facts( session( { ready: false } ) ).find( ( [ label ] ) => label === `ready` ), [ `ready`, `false` ] )
    assert.deepEqual( needs_facts( session( {} ) ).at( -1 ), [ `monitor`, `2.18.0` ] )
} )
