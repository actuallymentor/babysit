import { afterEach, describe, expect, it } from 'bun:test'
import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { add_ask, claim_deliveries, repo_key_for, respond_ask } from '../src/asks/store.js'
import { is_closing, update_session } from '../src/sessions/store.js'
import { session_probe } from '../src/threads/close_check.js'
import { read_journal } from '../src/threads/journal.js'
import { mutate_queue } from '../src/threads/queue.js'
import { initialize_web_bridge } from '../src/web_bridge/init.js'
import { web_bridge_paths } from '../src/web_bridge/paths.js'
import { create_dispatcher } from '../src/web_host/dispatcher.js'
import { REPLACED_MESSAGE } from '../src/web_host/fence.js'
import { run_web_op } from '../src/web_host/op.js'
import { read_receipt } from '../src/web_host/receipts.js'
import { BridgeStore } from '../web/server/bridge.js'

/**
 * Close when safe, on real files: session records, bridge state, thread
 * stores and a git clone. Only processes (tmux, containers) are stand-ins.
 */

const dirs = []
afterEach( () => dirs.splice( 0 ).forEach( dir => rmSync( dir, { recursive: true, force: true } ) ) )

const git = ( cwd, ...args ) => execFileSync( `git`, args, { cwd, encoding: `utf8`, env: { ...process.env, GIT_AUTHOR_NAME: `T`, GIT_AUTHOR_EMAIL: `t@x`, GIT_COMMITTER_NAME: `T`, GIT_COMMITTER_EMAIL: `t@x` } } ).trim()

const ID = `20261224-100000-aaaaaaaaaaaa`
const UUID = n => `00000000-0000-4000-8000-${ String( n ).padStart( 12, `0` ) }`

const make_world = ( { record = {}, run_op = null } = {} ) => {

    const base = realpathSync( mkdtempSync( join( tmpdir(), `babysit-close-safe-` ) ) )
    dirs.push( base )
    const directory = join( base, `sessions` )
    const bridge_dir = join( base, `bridge` )
    const threads_root = join( base, `threads` )
    const asks_root = join( base, `asks` )
    const host_root = join( base, `web-host` )
    mkdirSync( directory )
    initialize_web_bridge( { directory: bridge_dir } )
    const paths = web_bridge_paths( bridge_dir )

    // A clone with everything pushed: the source is its remote
    const source = join( base, `code` )
    const clone = join( base, `clone` )
    mkdirSync( source )
    git( source, `init`, `-q`, `-b`, `main` )
    writeFileSync( join( source, `a.txt` ), `one\n` )
    git( source, `add`, `.` )
    git( source, `commit`, `-qm`, `first` )
    git( base, `clone`, `-q`, source, clone )

    const file = join( directory, `${ ID }.json` )
    const load = id => id === ID ? JSON.parse( readFileSync( file, `utf8` ) ) : null
    const update = ( id, fields ) => update_session( id, fields, { directory } )
    writeFileSync( file, JSON.stringify( { babysit_id: ID, thread_id: `t1`, agent: `claude`, runtime: `host`, original_pwd: source, clone_path: clone, tmux_session: `babysit-x`, ...record } ) )

    // Real time: requests expire by their file's own mtime
    const clock = { now: Date.now() }
    const now = () => clock.now
    const publish = ( { verdict = `safe`, age_ms = 0, epoch = `e1`, attaching = false, capabilities = [ `close_when_safe` ] } = {} ) => writeFileSync( join( paths.state, `${ ID }.json` ), JSON.stringify( {
        protocol: 1, session_id: ID, babysit_id: ID, epoch, updated_at: new Date( now() - age_ms ).toISOString(),
        capabilities, attaching, close_check: verdict && { verdict, reasons: [], at: new Date( now() ).toISOString() },
    } ) )
    publish()

    const ops = []
    const dispatcher = create_dispatcher( {
        bridge_dir, host_root, threads_root, asks_root, now, load, update, prefs_path: join( base, `prefs.json` ),
        roots: () => [ source ], sessions: () => [ load( ID ) ], live_tmux: async () => new Set( [ `babysit-x` ] ),
        run_op: async op => {
            ops.push( op )
            return run_op ? run_op( op ) : 0
        },
        lock: () => () => {}, initialized: () => true,
    } )
    const tick = async ( ms = 6_000 ) => {
        clock.now += ms
        // The monitor's heartbeat goes on
        const state = JSON.parse( readFileSync( join( paths.state, `${ ID }.json` ), `utf8` ) )
        publish( { verdict: state.close_check?.verdict || null, epoch: state.epoch, attaching: state.attaching } )
        await dispatcher.tick()
        await Promise.all( dispatcher.running.values() )
    }

    // The op as its child runs it; only the session's processes are fake
    const closed = []
    const close = async session => closed.push( session.babysit_id )
    const op = ( seams = {} ) => run_web_op( { kind: `close_when_safe`, babysit_id: ID, epoch: `e1` }, {
        bridge_dir, threads_root, asks_root, now, update, close, fence: { load, lock: () => () => {} }, ...seams,
    } )

    return { base, source, clone, paths, host_root, threads_root, asks_root, clock, load, update, publish, ops, dispatcher, tick, op, closed }

}

const host_request = ( world, body, n = 1 ) => {
    const path = join( world.paths.requests, `host--${ UUID( n ) }.json` )
    writeFileSync( path, JSON.stringify( { protocol: 1, request_id: UUID( n ), created_at: new Date( world.clock.now ).toISOString(), ...body } ), { mode: 0o600 } )
    utimesSync( path, world.clock.now / 1_000, world.clock.now / 1_000 )
}

describe( `close when safe: the mark`, () => {

    it( `goes from the web's own store to the record and back, without closing anything`, async () => {
        const world = make_world()
        world.publish( { verdict: `unsafe` } )
        const store = new BridgeStore( { heartbeat_ttl_ms: 15_000, request_dir: world.paths.requests, request_ttl_ms: 20_000, state_dir: world.paths.state } )
        clearInterval( store.cleanup_timer )

        store.host_request( { kind: `close_when_safe`, babysit_id: ID, on: true }, { request_id: UUID( 1 ) } )
        await world.dispatcher.tick()
        expect( world.load( ID ).close_when_safe ).toBe( true )
        expect( read_receipt( UUID( 1 ), { root: world.host_root } ) ).toMatchObject( { state: `done`, message: `Closes when safe` } )

        store.host_request( { kind: `close_when_safe`, babysit_id: ID, on: false }, { request_id: UUID( 2 ) } )
        await world.dispatcher.tick()
        expect( world.load( ID ).close_when_safe ).toBe( false )
        expect( world.ops ).toEqual( [] )
    } )

    it( `is refused on a closed launch and without a plain on/off`, async () => {
        const world = make_world( { record: { expected_open: false } } )
        host_request( world, { kind: `close_when_safe`, babysit_id: ID, on: true }, 1 )
        host_request( world, { kind: `close_when_safe`, babysit_id: ID, on: `yes` }, 2 )
        host_request( world, { kind: `close_when_safe`, babysit_id: ID }, 3 )
        await world.dispatcher.tick()
        expect( read_receipt( UUID( 1 ), { root: world.host_root } ) ).toMatchObject( { state: `failed`, message: REPLACED_MESSAGE } )
        expect( read_receipt( UUID( 2 ), { root: world.host_root } ).state ).toBe( `failed` )
        expect( read_receipt( UUID( 3 ), { root: world.host_root } ).state ).toBe( `failed` )
        expect( world.load( ID ).close_when_safe ).toBeUndefined()
    } )

    it( `can be taken back while every child slot is busy`, async () => {
        const world = make_world( { record: { close_when_safe: true } } )
        world.publish( { verdict: null } )
        for( let n = 0; n < 6; n++ ) world.dispatcher.running.set( `busy-${ n }`, Promise.resolve() )
        host_request( world, { kind: `close_when_safe`, babysit_id: ID, on: false } )
        await world.dispatcher.tick()
        expect( world.load( ID ).close_when_safe ).toBe( false )
    } )

} )

describe( `close when safe: the trigger`, () => {

    it( `starts one close once the check is green, without a receipt, and rests after a try`, async () => {
        const world = make_world( { record: { close_when_safe: true } } )
        world.publish( { verdict: null } )
        await world.tick()
        world.publish( { verdict: `unsafe` } )
        await world.tick()
        // Messages behind a file copy wait to be typed, whatever the verdict says
        world.publish( { attaching: true } )
        await world.tick()
        expect( world.ops ).toHaveLength( 0 )

        world.publish()
        await world.tick()
        expect( world.ops ).toMatchObject( [ { kind: `close_when_safe`, babysit_id: ID, epoch: `e1` } ] )
        expect( existsSync( join( world.host_root, `receipts` ) ) ).toBe( false )

        // Left open by its own re-check: not hammered, tried again after five minutes
        await world.tick()
        expect( world.ops ).toHaveLength( 1 )
        await world.tick( 5 * 60_000 )
        expect( world.ops ).toHaveLength( 2 )

        // Marking it again asks for a fresh look right away
        host_request( world, { kind: `close_when_safe`, babysit_id: ID, on: true } )
        await world.tick()
        expect( world.ops ).toHaveLength( 3 )
    } )

    it( `tries one at a time`, async () => {
        let finish = null
        const world = make_world( { record: { close_when_safe: true }, run_op: () => new Promise( done => {
            finish = done
        } ) } )
        world.clock.now += 6_000
        world.publish()
        await world.dispatcher.tick()
        await Promise.resolve()
        world.clock.now += 6 * 60_000
        world.publish()
        await world.dispatcher.tick()
        expect( world.ops ).toHaveLength( 1 )
        finish( 0 )
        await Promise.all( world.dispatcher.running.values() )
    } )

    it( `ignores launches that are unmarked, closed or replaced`, async () => {
        for( const record of [ {}, { close_when_safe: true, expected_open: false }, { close_when_safe: true, superseded_by: `next` } ] ) {
            const world = make_world( { record } )
            await world.tick()
            expect( world.ops ).toEqual( [] )
        }
    } )

    it( `never trusts a verdict whose monitor went silent, or one from the future`, async () => {
        for( const age_ms of [ 60_000, -60_000 ] ) {
            const world = make_world( { record: { close_when_safe: true } } )
            world.publish( { age_ms } )
            await world.dispatcher.tick()
            expect( world.ops ).toEqual( [] )
        }
    } )

    it( `runs as the owner: an unknown or disabled colleague's thread stays open`, async () => {
        const world = make_world( { record: { close_when_safe: true, owner: `u_000000000001` } } )
        await world.tick()
        expect( world.ops ).toEqual( [] )
    } )

} )

describe( `close when safe: the last look`, () => {

    const marked = { close_when_safe: true }

    it( `closes a clean, pushed clone and says why in the thread`, async () => {
        const world = make_world( { record: marked } )
        expect( ( await world.op() ).message ).toMatch( /^Closed/ )
        expect( world.closed ).toEqual( [ ID ] )
        expect( world.load( ID ) ).toMatchObject( { close_when_safe: false, expected_open: false } )
        expect( read_journal( `t1`, { root: world.threads_root } ).map( entry => entry.text ) ).toEqual( [ `Safe to close: closing as you asked` ] )
    } )

    it( `closes a thread that works in the person's own folder: its files stay`, async () => {
        const world = make_world( { record: { ...marked, clone_path: null } } )
        await world.op()
        expect( world.closed ).toEqual( [ ID ] )
    } )

    it( `stays open and marked for work the verdict has not seen`, async () => {
        const cases = {
            'uncommitted file': world => writeFileSync( join( world.clone, `new.txt` ), `x` ),
            'unpushed commit': world => git( world.clone, `commit`, `-q`, `--allow-empty`, `-m`, `local` ),
            'queued message': world => mutate_queue( `t1`, queue => {
                queue.items.push( { id: `q1`, text: `More`, trigger: `idle`, state: `pending` } )
            }, { root: world.threads_root } ),
            'open question': world => add_ask( { repo: world.source, text: `Which one?`, thread_id: `t1`, babysit_id: ID, agent: `claude` }, { root: world.asks_root } ),
            'web message on its way': world => writeFileSync( join( world.paths.requests, `${ ID }--e1--${ UUID( 9 ) }.json` ), `{}` ),
            'web message being typed': world => writeFileSync( join( world.paths.inflight, `${ ID }--e1--${ UUID( 9 ) }.json` ), `{}` ),
            'answer on its way': world => {
                const ask = add_ask( { repo: world.source, text: `Which one?`, thread_id: `t1`, babysit_id: ID, agent: `claude` }, { root: world.asks_root } )
                respond_ask( repo_key_for( world.source ), ask.id, `This one`, { deliver: `idle`, root: world.asks_root } )
            },
            'answer claimed, not in the queue file yet': world => {
                const ask = add_ask( { repo: world.source, text: `Which one?`, thread_id: `t1`, babysit_id: ID, agent: `claude` }, { root: world.asks_root } )
                respond_ask( repo_key_for( world.source ), ask.id, `This one`, { deliver: `idle`, root: world.asks_root } )
                claim_deliveries( repo_key_for( world.source ), `t1`, { live_threads: new Set( [ `t1` ] ), root: world.asks_root } )
            },
            'marked stuck': world => world.update( ID, { stuck_at: new Date().toISOString() } ),
            'verdict gone': world => world.publish( { verdict: null } ),
            'frozen': world => world.update( ID, { frozen_at: `2026-12-24T10:00:00Z` } ),
        }
        for( const [ name, arrive ] of Object.entries( cases ) ) {
            const world = make_world( { record: marked } )
            arrive( world )
            expect( ( await world.op() ).message, name ).toMatch( /^Still open/ )
            expect( world.closed, name ).toEqual( [] )
            expect( world.load( ID ).close_when_safe, name ).toBe( true )
        }
    } )

    it( `never closes a sandbox, a missing container or a clone it could not read`, async () => {
        for( const record of [ { modifiers: [ `sandbox` ] }, { runtime: `docker`, container_id: null }, { clone_path: `/nowhere` } ] ) {
            const world = make_world( { record: { ...marked, ...record } } )
            expect( ( await world.op() ).message ).toMatch( /^Still open/ )
            expect( world.closed ).toEqual( [] )
            expect( world.load( ID ).expected_open ).not.toBe( false )
        }
    } )

    it( `never reads an unreadable queue as an empty one`, async () => {
        const world = make_world( { record: marked } )
        mkdirSync( join( world.threads_root, `t1` ), { recursive: true } )
        for( const broken of [ `{ broken`, `[]`, `null`, `{}` ] ) {
            writeFileSync( join( world.threads_root, `t1`, `queue.json` ), broken )
            await expect( world.op() ).rejects.toThrow()
            expect( world.closed ).toEqual( [] )
            expect( world.load( ID ) ).toMatchObject( { close_when_safe: true, expected_open: true, closed_at: null } )
        }
    } )

    it( `an older monitor, which would keep typing, is never closed`, async () => {
        const world = make_world( { record: marked } )
        world.publish( { capabilities: [ `text`, `close_check` ] } )
        expect( ( await world.op() ).message ).toMatch( /^Still open/ )
        expect( world.closed ).toEqual( [] )
    } )

    it( `a rollback leaves an agent that exited meanwhile exited`, async () => {
        const world = make_world( { record: marked } )
        const close = async () => {
            world.update( ID, { close_reason: `agent` } )
            throw new Error( `Docker is away` )
        }
        await expect( world.op( { close } ) ).rejects.toThrow()
        expect( world.load( ID ) ).toMatchObject( { expected_open: false, close_reason: `agent` } )
    } )

    it( `a close counts as under way for two minutes; one that failed gives the session back`, () => {
        const closing = { expected_open: false, close_reason: `user`, closed_at: new Date().toISOString() }
        expect( is_closing( {} ) ).toBe( false )
        expect( is_closing( closing ) ).toBe( true )
        expect( is_closing( { ...closing, close_reason: `agent_exit` } ) ).toBe( false )
        expect( is_closing( { ...closing, closed_at: new Date( Date.now() - 121_000 ).toISOString() } ) ).toBe( false )
    } )

    it( `a message that lands with the claim still holds it open: claimed first, looked second`, async () => {
        const world = make_world( { record: marked } )
        let claim = null
        const update = ( id, fields ) => {
            const written = world.update( id, fields )
            claim ||= world.load( ID )
            writeFileSync( join( world.paths.inflight, `${ ID }--e1--${ UUID( 9 ) }.json` ), `{}` )
            return written
        }
        expect( ( await world.op( { update } ) ).message ).toBe( `Still open: A message is on its way` )
        // What the monitor reads to refuse input from here on
        expect( claim ).toMatchObject( { expected_open: false, close_reason: `user`, closed_at: expect.any( String ) } )
        expect( world.closed ).toEqual( [] )
        expect( world.load( ID ) ).toMatchObject( { close_when_safe: true, expected_open: true, close_reason: null, closed_at: null } )
    } )

    it( `a request a dead monitor left behind does not hold it open`, async () => {
        const world = make_world( { record: marked } )
        writeFileSync( join( world.paths.inflight, `${ ID }--e0--${ UUID( 9 ) }.json` ), `{}` )
        await world.op()
        expect( world.closed ).toEqual( [ ID ] )
    } )

    it( `Keep open wins while the files are still being checked`, async () => {
        const world = make_world( { record: marked } )
        const probe_of = session => {
            const { probe, skip } = session_probe( session )
            return { skip, probe: async () => {
                const output = await probe()
                world.update( ID, { close_when_safe: false } )
                return output
            } }
        }
        expect( ( await world.op( { probe_of } ) ).message ).toBe( `Still open: no longer asked to close` )
        expect( world.closed ).toEqual( [] )
        expect( world.load( ID ).expected_open ).not.toBe( false )
    } )

    it( `a close that fails is told in the thread, which stays open and in reach`, async () => {
        const world = make_world( { record: marked } )
        const close = async () => {
            throw new Error( `Docker is away` )
        }
        await expect( world.op( { close } ) ).rejects.toThrow( `Docker is away` )
        expect( read_journal( `t1`, { root: world.threads_root } ).at( -1 ).text ).toBe( `Closing when safe failed: Docker is away` )
        // Not retried forever, and not closed on paper only
        expect( world.load( ID ) ).toMatchObject( { close_when_safe: false, expected_open: true } )
    } )

    it( `stays closed when it stopped and only the cleanup failed`, async () => {
        const world = make_world( { record: marked } )
        const close = async ( session, options, { stop } ) => {
            await stop( `box` )
            throw new Error( `No credential state` )
        }
        await expect( world.op( { close, stop_container: async () => {} } ) ).rejects.toThrow( `No credential state` )
        expect( world.load( ID ) ).toMatchObject( { close_when_safe: false, expected_open: false } )
    } )

} )
