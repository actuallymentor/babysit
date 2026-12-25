import assert from 'node:assert/strict'
import test from 'node:test'
import { draft_of, draft_when, moved_on, queued_title, waiting_line, when_label, when_of } from '../src/modules/launch_when.js'
import { launch_defaults, options_of_fields, request_fields } from '../src/modules/launch_options.js'
import { normalize_launch_queue } from '../src/modules/data.js'
import { validate_launch_when } from '../server/protocol.js'
import { scope_host_document } from '../server/scope.js'

const NOW = Date.parse( `2026-12-24T12:00:00Z` )

test( `every finished draft is a condition the host takes, and comes back the same for Edit`, () => {
    const drafts = [
        draft_when( `threads` ), { ...draft_when( `threads` ), everywhere: true },
        { ...draft_when( `threads` ), all: false, thread_ids: [ `t1` ], entry_ids: [ `q1` ] },
        draft_when( `pulls` ), { ...draft_when( `pulls` ), all: false, numbers: [ 94 ] },
        { kind: `at`, read: () => NOW + 60_000 },
    ]
    for( const draft of drafts ) {
        const when = when_of( draft, NOW )
        validate_launch_when( when )
        assert.deepEqual( when_of( draft_of( when ), NOW ), when )
    }
} )

test( `an unfinished draft is nothing, never "all"`, () => {
    assert.equal( when_of( { ...draft_when( `threads` ), all: false } ), null )
    assert.equal( when_of( { ...draft_when( `pulls` ), all: false } ), null )
    assert.equal( when_of( draft_when( `at` ) ), null )
    // A time that passed while the sheet was open
    assert.equal( when_of( draft_of( { kind: `at`, at: new Date( NOW - 1 ).toISOString() } ), NOW ), null )
} )

test( `chips name one thing and count more`, () => {
    const name_of = ( kind, id ) => ( { t1: `Billing` } )[ id ] || null
    assert.equal( when_label( { kind: `all_closed`, scope: `repo` } ), `When all closed` )
    assert.equal( when_label( { kind: `all_closed`, scope: `everywhere` } ), `When all closed in every repo` )
    assert.equal( when_label( { kind: `threads`, thread_ids: [ `t1` ] }, { name_of } ), `After Billing` )
    assert.equal( when_label( { kind: `threads`, thread_ids: [ `t1` ], entry_ids: [ `q1` ] }, { name_of } ), `After 2 threads` )
    assert.equal( when_label( { kind: `threads`, thread_ids: [ `gone` ] }, { name_of } ), `After 1 thread` )
    assert.equal( when_label( { kind: `pulls`, numbers: [ 94, 95 ] } ), `After #94, #95` )
    assert.equal( when_label( { kind: `pulls`, numbers: null } ), `When no PRs are open` )
} )

test( `the line under it names what holds it, a thread that needs a hand first`, () => {
    const [ entry ] = normalize_launch_queue( { entries: [ { id: `q`, state: `waiting`, when: { kind: `all_closed`, scope: `repo` }, launch: {}, agents: [ { agent: `claude` } ], waiting_on: [ { kind: `thread`, thread_id: `t1`, name: `one`, state: `running` }, { kind: `thread`, thread_id: `t2`, name: `two`, state: `crashed` } ], waiting_count: 2 } ] } )
    assert.equal( waiting_line( entry ), `two crashed; recover or dismiss it` )
    assert.equal( waiting_line( { ...entry, waiting_on: entry.waiting_on.slice( 0, 1 ) } ), `Waiting for one and 1 more` )
    assert.equal( waiting_line( { ...entry, note: `GitHub is unreachable` } ), `GitHub is unreachable` )
    assert.equal( waiting_line( { ...entry, state: `failed`, error: `No image` } ), `No image` )
    assert.equal( queued_title( entry ), `New Claude thread` )
} )

test( `a sheet left open follows the queue, never somebody's edit`, () => {
    const opened = { id: `b`, rev: 1, state: `waiting`, launch: { message: `x` }, agents: [ { agent: `claude` } ], when: { kind: `threads`, entry_ids: [ `a` ] } }
    const after = { ...opened, rev: 2, when: { kind: `threads`, thread_ids: [ `t-a` ] } }
    assert.equal( moved_on( opened, after ), after )
    assert.equal( moved_on( opened, opened ), opened )
    assert.equal( moved_on( opened, { ...after, launch: { message: `y` } } ), null )
    assert.equal( moved_on( opened, { ...after, state: `failed` } ), null )
    assert.equal( moved_on( opened, { ...opened, when: { kind: `at`, at: `2027-01-01T00:00:00Z` } } ), null )
    assert.equal( moved_on( opened, undefined ), null )
    // Unticked in another tab: no thread came in its place
    const two = { ...opened, when: { kind: `threads`, entry_ids: [ `a`, `c` ] } }
    assert.equal( moved_on( two, { ...two, rev: 2, when: { kind: `threads`, entry_ids: [ `c` ] } } ), null )
} )

test( `editing a queued launch sends back the options it was queued with`, () => {
    const options = { ...launch_defaults(), mode: `mudbox`, yolo: false, clone: false, adb: true, ports: [ `3000` ], env_exclude: [ `A` ], mounts: [ `nas` ], dns: `host`, account: `work` }
    const fields = request_fields( options )
    assert.deepEqual( request_fields( options_of_fields( fields ) ), fields )
    const plain = request_fields( launch_defaults() )
    assert.deepEqual( request_fields( options_of_fields( plain ) ), plain )
} )

test( `a colleague sees only their own queue, and no document without a rule`, () => {
    const ada = { user: `u_aaaaaaaaaaaa`, grants: {} }
    const document = { entries: [ { id: `q1`, owner: `admin` }, { id: `q2`, owner: ada.user }, { id: `q3` } ] }
    assert.deepEqual( scope_host_document( `launch_queue`, document, ada ).entries.map( ( { id } ) => id ), [ `q2` ] )
    assert.equal( scope_host_document( `something_new`, { secret: true }, ada ), null )
} )
