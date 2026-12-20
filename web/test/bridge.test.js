import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { BridgeStore, announce_origin } from '../server/bridge.js'
import { HOST_REQUEST_FILE } from '../server/protocol.js'

test( `queue cleanup tolerates the host claiming a request after directory enumeration`, () => {
    // The production server uses Node. Bun cannot replace named builtin exports
    // with syncBuiltinESMExports, so run this deterministic race under Node.
    if( process.versions.bun ) {
        execFileSync( `node`, [ `--test`, fileURLToPath( import.meta.url ) ], { stdio: `pipe` } )
        return
    }

    const directory = fs.mkdtempSync( join( tmpdir(), `babysit-claim-race-` ) )
    const filename = `session--epoch--123e4567-e89b-42d3-a456-426614174000.json`
    const request = join( directory, filename )
    fs.writeFileSync( request, `{}` )
    const store = new BridgeStore( {
        request_dir: directory, state_dir: directory,
        request_ttl_ms: 20_000, heartbeat_ttl_ms: 15_000,
    } )
    const read_directory = fs.readdirSync
    fs.readdirSync = ( ...args ) => {
        const entries = read_directory( ...args )
        // Reproduce the atomic host claim in the window before web-side stat.
        fs.renameSync( request, join( directory, `claimed` ) )
        return entries
    }
    syncBuiltinESMExports()

    try {
        assert.doesNotThrow( () => store.cleanup_pending() )
        assert.ok( fs.existsSync( join( directory, `claimed` ) ), `the monitor claim happened before stat` )
    } finally {
        fs.readdirSync = read_directory
        syncBuiltinESMExports()
        clearInterval( store.cleanup_timer )
        fs.rmSync( directory, { recursive: true, force: true } )
    }
} )

test( `orphan sweep leaves a tracked request whose file mtime predates its tracking`, () => {
    // On a slow disk the payload's mtime is written before fsync and rename,
    // while created_at is only set afterwards. Only the tracked-request TTL may
    // expire a request this process queued; the orphan sweep is for leftovers.
    const directory = fs.mkdtempSync( join( tmpdir(), `babysit-slow-fsync-` ) )
    const store = new BridgeStore( {
        request_dir: directory, state_dir: directory,
        request_ttl_ms: 500, heartbeat_ttl_ms: 15_000,
    } )
    clearInterval( store.cleanup_timer )

    try {
        const session = { session_id: `session-1`, epoch: `epoch-1` }
        const { request_id } = store.send( { session, text: `hello` } )
        const [ filename ] = fs.readdirSync( directory )
        const stale = new Date( Date.now() - 2_000 )
        fs.utimesSync( join( directory, filename ), stale, stale )

        store.cleanup_pending()

        assert.ok( fs.existsSync( join( directory, filename ) ), `tracked request file survives the orphan sweep` )
        assert.deepEqual( store.pending_for( { session_id: `session-1`, results: [] } ), [ { message: undefined, request_id, status: `pending` } ] )
    } finally {
        fs.rmSync( directory, { recursive: true, force: true } )
    }
} )

test( `sessions list latest opened first, never-opened last, like babysit watch`, () => {
    const directory = fs.mkdtempSync( join( tmpdir(), `babysit-recency-state-` ) )
    const store = new BridgeStore( {
        request_dir: directory, state_dir: directory,
        request_ttl_ms: 20_000, heartbeat_ttl_ms: 15_000,
    } )

    try {
        // Names and activity deliberately disagree with recency
        for( const [ name, activity, last_opened ] of [ [ `a`, `running`, null ], [ `b`, `idle`, 200 ], [ `c`, `waiting`, 100 ] ] ) {
            fs.writeFileSync( join( directory, `${ name }.json` ), JSON.stringify( {
                protocol: 1, session_id: name, epoch: `epoch`, name, activity, last_opened, unread: `yes`, parked: true, status: `deleted`,
            } ) )
        }

        const summaries = store.summaries()
        assert.deepEqual( summaries.map( session => session.name ), [ `b`, `c`, `a` ] )
        // Only exact values pass normalization
        assert.deepEqual( summaries.map( ( { unread, parked, status } ) => ( { unread, parked, status } ) )[ 0 ], { unread: false, parked: true, status: null } )
    } finally {
        clearInterval( store.cleanup_timer )
        fs.rmSync( directory, { recursive: true, force: true } )
    }
} )

test( `an uncertain monitor result survives normalization; unknown ones read as failed`, () => {
    const directory = fs.mkdtempSync( join( tmpdir(), `babysit-uncertain-` ) )
    const store = new BridgeStore( { request_dir: directory, state_dir: directory, request_ttl_ms: 20_000, heartbeat_ttl_ms: 15_000 } )
    try {
        fs.writeFileSync( join( directory, `s.json` ), JSON.stringify( {
            protocol: 1, session_id: `s`, epoch: `epoch`, name: `s`, activity: `idle`,
            results: [ { request_id: `r1`, status: `uncertain`, message: `check the thread` }, { request_id: `r2`, status: `weird` } ],
        } ) )
        assert.deepEqual( store.session( `s` ).results.map( result => result.status ), [ `uncertain`, `failed` ] )
    } finally {
        clearInterval( store.cleanup_timer )
        fs.rmSync( directory, { recursive: true, force: true } )
    }
} )

test( `a safe-to-close verdict survives normalization; anything else reads as not checked`, () => {
    const directory = fs.mkdtempSync( join( tmpdir(), `babysit-close-check-` ) )
    const store = new BridgeStore( { request_dir: directory, state_dir: directory, request_ttl_ms: 20_000, heartbeat_ttl_ms: 15_000 } )
    const write = ( id, close_check ) => fs.writeFileSync( join( directory, `${ id }.json` ), JSON.stringify( { protocol: 1, session_id: id, epoch: `epoch`, name: id, activity: `idle`, close_check } ) )
    try {
        write( `good`, { verdict: `unsafe`, reasons: [ `2 files not committed`, 7, `x`.repeat( 500 ), `bidi \u202e here`, `\u202e`, `2 files not committed`, `a`, `b`, `c`, `d` ], at: `2026-12-18T12:00:00.000Z` } )
        write( `odd`, { verdict: `maybe`, reasons: [] } )
        write( `old`, undefined )
        const good = store.session( `good` ).close_check
        assert.equal( good.verdict, `unsafe` )
        assert.equal( good.reasons.length, 6 )
        assert.equal( good.reasons[ 0 ], `2 files not committed` )
        assert.equal( good.reasons[ 1 ].length, 120 )
        assert.equal( good.reasons[ 2 ], `bidi here` )
        // Nothing left after cleaning, or a repeat: no bullet
        assert.deepEqual( good.reasons.slice( 3 ), [ `a`, `b`, `c` ] )
        assert.equal( store.session( `odd` ).close_check, null )
        assert.equal( store.session( `old` ).close_check, null )
        // List rows carry it: the header reads the row, never an older detail copy
        assert.equal( store.summaries().find( session => session.session_id === `good` ).close_check.verdict, `unsafe` )
    } finally {
        clearInterval( store.cleanup_timer )
        fs.rmSync( directory, { recursive: true, force: true } )
    }
} )

test( `session detail carries full queue text up to the 16 KiB protocol cap`, () => {
    const directory = fs.mkdtempSync( join( tmpdir(), `babysit-queue-text-` ) )
    const store = new BridgeStore( {
        request_dir: directory, state_dir: directory,
        request_ttl_ms: 20_000, heartbeat_ttl_ms: 15_000,
    } )

    try {
        const long = `step `.repeat( 1_000 )
        const huge = `é`.repeat( 10_000 )
        fs.writeFileSync( join( directory, `s.json` ), JSON.stringify( {
            protocol: 1, session_id: `s`, epoch: `epoch`, activity: `idle`,
            queue: { paused: false, items: [ { id: `q1`, text: long, trigger: `idle` }, { id: `q2`, text: huge, trigger: `idle` } ] },
        } ) )

        const [ first, second ] = store.session( `s` ).queue.items
        // An edit saves what the panel shows: a 5 KB item must arrive whole
        assert.equal( first.text, long )
        // Oversized text stops at the cap on a character boundary
        assert.equal( Buffer.byteLength( second.text ), 16_384 )
        assert.ok( /^é+$/u.test( second.text ) )
    } finally {
        clearInterval( store.cleanup_timer )
        fs.rmSync( directory, { recursive: true, force: true } )
    }
} )

test( `actions queue an allowlisted watch shortcut for the host`, () => {
    const directory = fs.mkdtempSync( join( tmpdir(), `babysit-action-request-` ) )
    const store = new BridgeStore( { request_dir: directory, state_dir: directory, request_ttl_ms: 20_000, heartbeat_ttl_ms: 15_000 } )
    const session = { session_id: `session-1`, epoch: `epoch-1`, actions: [ `freeze` ] }

    try {
        assert.throws( () => store.act( { session, action: `rm -rf` } ), /Unknown action/ )
        assert.throws( () => store.act( { session, action: `shelve` } ), error => error.status_code === 409 )
        assert.equal( fs.readdirSync( directory ).length, 0 )

        const { request_id } = store.act( { session, action: `freeze` } )
        const [ filename ] = fs.readdirSync( directory )
        assert.deepEqual( JSON.parse( fs.readFileSync( join( directory, filename ), `utf8` ) ), {
            action: `freeze`, epoch: `epoch-1`, kind: `action`, protocol: 1, request_id, session_id: `session-1`,
        } )
    } finally {
        clearInterval( store.cleanup_timer )
        fs.rmSync( directory, { recursive: true, force: true } )
    }
} )

test( `a published summarize action survives normalization and queues for the monitor`, () => {
    const directory = fs.mkdtempSync( join( tmpdir(), `babysit-summarize-` ) )
    const store = new BridgeStore( { request_dir: directory, state_dir: directory, request_ttl_ms: 20_000, heartbeat_ttl_ms: 15_000 } )
    try {
        // The server once kept its own action list and silently dropped `summarize`
        fs.writeFileSync( join( directory, `s.json` ), JSON.stringify( {
            protocol: 1, session_id: `s`, epoch: `epoch`, name: `s`, activity: `idle`, actions: [ `read`, `summarize` ],
        } ) )
        const session = store.session( `s` )
        assert.deepEqual( session.actions, [ `read`, `summarize` ] )
        const { request_id } = store.act( { session, action: `summarize` } )
        assert.ok( fs.readdirSync( directory ).some( name => name.includes( request_id ) ) )
    } finally {
        clearInterval( store.cleanup_timer )
        fs.rmSync( directory, { recursive: true, force: true } )
    }
} )

test( `announce_origin writes the public origin for the host and clears it when unset`, () => {
    const directory = fs.mkdtempSync( join( tmpdir(), `babysit-origin-` ) )
    const path = join( directory, `origin.json` )

    announce_origin( directory, `https://babysit.example.com` )
    assert.deepEqual( JSON.parse( fs.readFileSync( path, `utf8` ) ), { origin: `https://babysit.example.com` } )
    // Written via temp + rename: nothing else left behind
    assert.deepEqual( fs.readdirSync( directory ), [ `origin.json` ] )

    // Rewrites replace it, never append
    announce_origin( directory, `https://other.example.com` )
    assert.deepEqual( JSON.parse( fs.readFileSync( path, `utf8` ) ), { origin: `https://other.example.com` } )

    announce_origin( directory, null )
    assert.equal( fs.existsSync( path ), false )

    // Nothing to clear is fine
    announce_origin( directory, undefined )
    fs.rmSync( directory, { recursive: true } )
} )

test( `origin.json is never a request and never takes a queue slot`, () => {
    assert.equal( HOST_REQUEST_FILE.test( `origin.json` ), false )
    const directory = fs.mkdtempSync( join( tmpdir(), `babysit-origin-queue-` ) )
    const store = new BridgeStore( { heartbeat_ttl_ms: 15_000, request_dir: directory, request_ttl_ms: 20_000, state_dir: directory } )
    announce_origin( directory, `https://babysit.example.com` )
    // Fill to one below the cap; origin.json must not tip it over
    for( let i = 0; i < 63; i++ ) fs.writeFileSync( join( directory, `filler-${ i }` ), `` )
    assert.doesNotThrow( () => store.ensure_capacity() )
    fs.rmSync( directory, { recursive: true } )
} )

test( `announce_origin never throws and reports whether the note was written`, () => {
    const missing = join( tmpdir(), `babysit-origin-missing-${ process.pid }`, `requests` )
    assert.equal( announce_origin( missing, `https://babysit.example.com` ), false )
    assert.equal( announce_origin( missing, null ), true )

    if( process.getuid?.() !== 0 ) {
        const locked = fs.mkdtempSync( join( tmpdir(), `babysit-origin-locked-` ) )
        fs.chmodSync( locked, 0o500 )
        assert.equal( announce_origin( locked, `https://babysit.example.com` ), false )
        assert.deepEqual( fs.readdirSync( locked ), [] )
        fs.chmodSync( locked, 0o700 )
        fs.rmSync( locked, { recursive: true } )
    }
} )

test( `thread group and launch prompt survive normalization; list rows carry the prompt only when grouped`, () => {
    const directory = fs.mkdtempSync( join( tmpdir(), `babysit-group-` ) )
    const store = new BridgeStore( { request_dir: directory, state_dir: directory, request_ttl_ms: 20_000, heartbeat_ttl_ms: 15_000 } )
    try {
        const write = ( id, fields ) => fs.writeFileSync( join( directory, `${ id }.json` ), JSON.stringify( { protocol: 1, session_id: id, epoch: `epoch`, activity: `idle`, ...fields } ) )
        write( `a`, { group: `g-1`, first_message: `Find bugs` } )
        write( `b`, { first_message: `Solo prompt` } )
        write( `c`, { group: `../g`, first_message: 42 } )

        assert.deepEqual( [ `a`, `b`, `c` ].map( id => [ store.session( id ).group, store.session( id ).first_message ] ), [ [ `g-1`, `Find bugs` ], [ null, `Solo prompt` ], [ null, null ] ] )
        const rows = Object.fromEntries( store.summaries().map( row => [ row.session_id, row ] ) )
        assert.deepEqual( [ rows.a.group, rows.a.first_message ], [ `g-1`, `Find bugs` ] )
        assert.equal( rows.b.first_message, null )
    } finally {
        clearInterval( store.cleanup_timer )
        fs.rmSync( directory, { recursive: true, force: true } )
    }
} )
