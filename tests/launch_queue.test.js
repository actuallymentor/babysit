import { afterEach, describe, expect, it } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'fs'
import { hostname, tmpdir } from 'os'
import { join } from 'path'

import { repo_key_for } from '../src/asks/store.js'
import { create_dispatcher } from '../src/web_host/dispatcher.js'
import { read_launch_queue } from '../src/web_host/launch_queue.js'
import { is_unfinished_restart, thread_state } from '../src/web_host/launch_when.js'
import { closed_pulls, open_pulls, slug_of_remote } from '../src/web_host/pulls.js'
import { failed_restarts, group_threads } from '../src/web_host/publisher.js'
import { read_receipt } from '../src/web_host/receipts.js'
import { mutate_queue, read_queue } from '../src/threads/queue.js'
import { save_user_profile } from '../src/web_host/users.js'
import { initialize_web_bridge } from '../src/web_bridge/init.js'
import { web_bridge_paths } from '../src/web_bridge/paths.js'
import { validate_host_request } from '../src/web_bridge/protocol.js'
import { BridgeStore } from '../web/server/bridge.js'

const directories = []
afterEach( () => {
    while( directories.length ) rmSync( directories.pop(), { recursive: true, force: true } )
} )

const ID = n => `00000000-0000-4000-8000-${ String( n ).padStart( 12, `0` ) }`

/** A dispatcher over temp folders. Launches become live threads when `up` says so. */
const make_world = () => {

    const base = realpathSync( mkdtempSync( join( tmpdir(), `babysit-launch-queue-` ) ) )
    directories.push( base )
    const bridge = join( base, `bridge` )
    initialize_web_bridge( { directory: bridge } )
    const paths = web_bridge_paths( bridge )
    const store = new BridgeStore( { heartbeat_ttl_ms: 15_000, request_dir: paths.requests, request_ttl_ms: 20_000, state_dir: paths.state } )
    clearInterval( store.cleanup_timer )

    const root = join( base, `code` )
    const repos = Object.fromEntries( [ `app`, `site` ].map( name => {
        mkdirSync( join( root, name, `.git` ), { recursive: true } )
        return [ name, join( root, name ) ]
    } ) )

    const world = {
        base, bridge, store, root, repos,
        host_root: join( base, `web-host` ), threads_root: join( base, `threads` ), users_root: join( base, `users` ), users_file: join( base, `users.json` ),
        sessions: [], live: new Set(), ops: [], clock: Date.now(), problem: null, throws: null,
        published: null, pulls: [], asked: 0, slug: `octo/app`, open_unlisted: [], locked: new Set(),
        // What the launch child does: `up` (default), `fail`, `claude only`, or `hang`
        child: `up`,
        next_request: 1, next_id: 1,
    }

    const run_op = async ( op, { log_path } ) => {
        world.ops.push( op )
        writeFileSync( log_path, `log\n` )
        if( world.child === `hang` ) return new Promise( () => {} )
        if( world.child === `fail` || world.child === `claude only` && op.agent !== `claude` ) {
            writeFileSync( op.result, JSON.stringify( { status: `failed`, message: `No image` } ) )
            return 1
        }
        if( op.kind === `launch` ) world.thread( op.babysit_id, { original_pwd: op.workspace } )
        writeFileSync( op.result, JSON.stringify( { status: `done`, message: `Started`, ref: { babysit_id: op.babysit_id, thread_id: op.babysit_id } } ) )
        return 0
    }

    // A new one over the same folders is what a service restart is
    world.boot = () => {
        world.dispatcher = create_dispatcher( {
            bridge_dir: bridge, host_root: world.host_root, threads_root: world.threads_root, asks_root: join( base, `asks` ), prefs_path: join( base, `prefs.json` ),
            users_root: world.users_root, users_file: world.users_file, users_lock_dir: join( base, `locks` ),
            roots: () => [ root ],
            now: () => world.clock,
            sessions: () => world.sessions,
            load: id => world.sessions.find( session => session.babysit_id === id ) || null,
            live_tmux: async () => world.live,
            thread_facts: async () => {
                if( world.throws ) throw new Error( world.throws )
                world.on_look?.()
                return { records: world.sessions, live: world.live, problem: world.problem }
            },
            run_op,
            generate_id: () => `20261224-120000-${ String( world.next_id++ ).padStart( 12, `0` ) }`,
            initialized: () => true,
            colleague_accounts: () => [],
            slug_of: async () => world.slug,
            // GitHub's own word on one pull request, also for one the list left out
            confirm_closed: async ( slug, numbers ) => world.confirming?.() || { closed: new Set( numbers.filter( number => !world.open_unlisted.includes( number ) ) ), doubts: new Map() },
            launch_locked: id => world.locked.has( id ),
            list_pulls: async () => {
                world.asked++
                if( world.pulls instanceof Error ) throw world.pulls
                return world.pulls
            },
            sync_repo: async options => {
                world.syncs = [ ...world.syncs || [], options ]
                if( world.remote instanceof Error ) throw world.remote
                return world.remote
            },
            publish_launch_queue: body => world.published = body,
        } )
    }
    world.boot()

    // Newest first, like the real store
    world.thread = ( babysit_id, fields = {} ) => {
        const session = { babysit_id, thread_id: babysit_id, tmux_session: `tmux-${ babysit_id }`, host: hostname(), original_pwd: repos.app, status: `active`, expected_open: true, started_at: new Date( world.clock ).toISOString(), ...fields }
        world.sessions.unshift( session )
        world.live.add( session.tmux_session )
        return session
    }
    world.close = ( babysit_id, fields = { expected_open: false, close_reason: `user` } ) => {
        const session = world.sessions.find( entry => entry.babysit_id === babysit_id )
        world.live.delete( session.tmux_session )
        Object.assign( session, fields )
    }

    // Ticks until nothing more happens by itself, a scan interval apart
    world.settle = async ( ticks = 3 ) => {
        for( let index = 0; index < ticks; index++ ) {
            await world.dispatcher.tick()
            const watched = [ ...world.dispatcher.running.values() ]
            if( world.child !== `hang` ) await Promise.all( watched )
            await Promise.all( world.dispatcher.jobs )
            world.clock += 6_000
        }
    }

    world.ask = async ( body, user ) => {
        const request_id = ID( world.next_request++ )
        if( body.kind === `queued_launch` ) body = { rev: world.entries().find( entry => entry.id === body.id )?.rev || 0, ...body }
        store.host_request( body, { request_id, user } )
        // Requests age by the world's clock, not the real one
        for( const name of readdirSync( paths.requests ) ) utimesSync( join( paths.requests, name ), world.clock / 1_000, world.clock / 1_000 )
        await world.dispatcher.tick()
        await Promise.all( world.dispatcher.jobs )
        return read_receipt( request_id, { root: world.host_root } )
    }
    world.queue = async ( when, { repo = `app`, agents = [ { agent: `claude` } ], user, replaces, rev = world.entries().find( entry => entry.id === replaces )?.rev, ...launch } = {} ) => {
        const receipt = await world.ask( { kind: `queue_launch`, when, launch: { repo_key: repo_key_for( repos[ repo ] ), ...launch }, agents, ...replaces && { replaces, rev } }, user )
        return receipt
    }
    world.entries = () => read_launch_queue( { root: world.host_root } )
    world.launched = () => world.ops.filter( op => op.kind === `launch` )
    return world

}

const ALL = { kind: `all_closed`, scope: `repo` }

// ── The contract ────────────────────────────────────────────────────

describe( `queue_launch request`, () => {

    const request = fields => ( { protocol: 1, request_id: ID( 1 ), kind: `queue_launch`, when: ALL, launch: { repo_key: `abc` }, agents: [ { agent: `claude` } ], ...fields } )
    const refused = fields => expect( () => validate_host_request( request( fields ) ) ).toThrow()

    it( `takes each condition in exactly its own shape`, () => {
        for( const when of [ ALL, { kind: `all_closed`, scope: `everywhere` }, { kind: `threads`, thread_ids: [ `t1` ], entry_ids: [ ID( 2 ) ] }, { kind: `pulls`, numbers: null }, { kind: `pulls`, numbers: [ 94 ] }, { kind: `at`, at: `2026-12-25T09:00:00Z` } ] ) {
            expect( validate_host_request( request( { when } ) ).when ).toEqual( when )
        }
    } )

    it( `never reads an empty or odd list as "all"`, () => {
        for( const when of [ { kind: `threads` }, { kind: `threads`, thread_ids: [] }, { kind: `pulls`, numbers: [] }, { kind: `pulls` }, { kind: `pulls`, numbers: [ 0 ] }, { kind: `pulls`, numbers: [ 1, 1 ] }, { kind: `at`, at: `soon` }, { kind: `all_closed` }, { ...ALL, at: `2026-12-25T09:00:00Z` }, { kind: `threads`, thread_ids: Array.from( { length: 51 }, ( _, index ) => `t${ index }` ) } ] ) refused( { when } )
    } )

    it( `checks every agent as a launch of its own`, () => {
        refused( { agents: [] } )
        refused( { agents: [ { agent: `nobody` } ] } )
        refused( { agents: [ { agent: `claude`, name: `x` } ] } )
        refused( { launch: { repo_key: `abc`, agent: `claude` } } )
        refused( { launch: { repo_key: `abc`, user: `u_000000000000` } } )
        refused( { launch: { repo_key: `abc`, mode: `root` } } )
        // Several agents are one group, and cannot share a port
        const two = [ { agent: `claude` }, { agent: `codex` } ]
        refused( { agents: two } )
        refused( { agents: two, launch: { repo_key: `abc`, group: `g1`, ports: [ `3000` ] } } )
        expect( validate_host_request( request( { agents: two, launch: { repo_key: `abc`, group: `g1` } } ) ).agents ).toHaveLength( 2 )
    } )

} )

// ── Closed, or only looking closed ──────────────────────────────────

describe( `thread_state`, () => {

    const state = ( launches, { live = [], starting = false } = {} ) => thread_state( launches, { live: new Set( live ), starting, load: id => launches.find( session => session.babysit_id === id ) || null, host: `here` } )
    const launch = fields => ( { babysit_id: `b1`, host: `here`, status: `active`, expected_open: false, ...fields } )

    it( `says closed only when a thread ended on purpose`, () => {
        expect( state( [ launch( { close_reason: `user` } ) ] ) ).toBeNull()
        expect( state( [ launch( { close_reason: `agent_exit` } ) ] ) ).toBeNull()
        expect( state( [ launch( { expected_open: undefined } ) ] ) ).toBeNull()
        expect( state( [ launch( { expected_open: true, host: `elsewhere` } ) ] ) ).toBeNull()
        expect( state( [ launch( { close_reason: `restart`, archived_at: `2026-12-24T10:00:00Z` } ) ] ) ).toBeNull()
    } )

    it( `keeps idle, crashed, starting and restarting threads open`, () => {
        expect( state( [ launch( { tmux_session: `x`, expected_open: true } ) ], { live: [ `x` ] } ) ).toBe( `running` )
        expect( state( [ launch( { expected_open: true } ) ] ) ).toBe( `crashed` )
        // Marked first, closed second: an archive that died in between is no closed thread
        expect( state( [ launch( { expected_open: true, archived_at: `2026-12-24T10:00:00Z` } ) ] ) ).toBe( `crashed` )
        expect( state( [ launch( { status: `failed`, resumed_from: `lost` } ) ] ) ).toBe( `restarting` )
        expect( state( [], { starting: true } ) ).toBe( `starting` )
        expect( state( [ launch( { close_reason: `restart` } ) ] ) ).toBe( `restarting` )
    } )

    it( `follows a failed restart back to its cause, until a person closes it`, () => {
        const old = launch( { babysit_id: `b1`, close_reason: `restart`, superseded_by: `b2` } )
        const failed = launch( { babysit_id: `b2`, status: `failed`, resumed_from: `b1`, superseded_by: `b3` } )
        const again = launch( { babysit_id: `b3`, status: `failed`, resumed_from: `b2` } )
        expect( state( [ again, failed, old ] ) ).toBe( `restarting` )
        expect( state( [ { ...again, close_reason: `user` }, failed, old ] ) ).toBeNull()
        // A closed thread whose Resume failed is simply closed
        expect( is_unfinished_restart( launch( { status: `failed`, resumed_from: `b0` } ), () => launch( { babysit_id: `b0`, close_reason: `user` } ) ) ).toBe( false )
    } )

    it( `shows a restart that never came back, not one that just closed`, () => {
        const now = Date.parse( `2026-12-24T12:00:00Z` )
        const rows = fields => failed_restarts( group_threads( [ { babysit_id: `b1`, thread_id: `t1`, host: hostname(), expected_open: false, close_reason: `restart`, closed_at: `2026-12-24T11:50:00Z`, ...fields } ] ), new Set(), now )
        expect( rows() ).toMatchObject( [ { id: `b1`, thread_id: `t1`, status: `restart_failed` } ] )
        expect( rows( { closed_at: `2026-12-24T11:59:30Z` } ) ).toEqual( [] )
        expect( rows( { close_reason: `user` } ) ).toEqual( [] )
    } )

} )

// ── Conditions, end to end through the dispatcher ───────────────────

describe( `launch queue`, () => {

    it( `starts when the last thread of the repo closes; idle is not closed`, async () => {
        const world = make_world()
        world.thread( `t1`, { name: `Billing` } )
        world.thread( `other`, { original_pwd: world.repos.site } )

        expect( await world.queue( ALL, { message: `Go`, name: `Next` } ) ).toMatchObject( { state: `done`, message: `Queued` } )
        await world.settle()
        expect( world.launched() ).toHaveLength( 0 )
        expect( world.published.entries ).toMatchObject( [ { state: `waiting`, waiting_count: 1, waiting_on: [ { kind: `thread`, thread_id: `t1`, name: `Billing`, state: `running` } ] } ] )

        world.close( `t1` )
        await world.settle()
        const [ op ] = world.launched()
        expect( op ).toMatchObject( { kind: `launch`, agent: `claude`, name: `Next`, workspace: world.repos.app } )
        expect( read_queue( op.babysit_id, { root: world.threads_root } ).items ).toMatchObject( [ { text: `Go` } ] )
        expect( world.entries() ).toEqual( [] )
        expect( world.published.entries ).toEqual( [] )
    } )

    it( `counts other repos only when asked to`, async () => {
        const world = make_world()
        world.thread( `other`, { original_pwd: world.repos.site } )
        await world.queue( { kind: `all_closed`, scope: `everywhere` } )
        await world.settle()
        expect( world.launched() ).toHaveLength( 0 )
        world.close( `other` )
        await world.settle()
        expect( world.launched() ).toHaveLength( 1 )
    } )

    it( `runs a line of "no more threads" one at a time, oldest first`, async () => {
        const world = make_world()
        for( const name of [ `one`, `two` ] ) await world.queue( ALL, { name } )
        await world.settle()
        expect( world.launched().map( op => op.name ) ).toEqual( [ `one` ] )
        world.close( world.launched()[ 0 ].babysit_id )
        await world.settle()
        expect( world.launched().map( op => op.name ) ).toEqual( [ `one`, `two` ] )
    } )

    it( `does not wait for loops, unless one is picked by name`, async () => {
        const world = make_world()
        world.thread( `loop1`, { modifiers: [ `loop` ] } )
        world.thread( `loop2` )
        mutate_queue( `loop2`, queue => {
            queue.items = [ { id: `r`, text: `again`, trigger: `repeat`, state: `pending` } ]
            return queue
        }, { root: world.threads_root } )
        await world.queue( { kind: `threads`, thread_ids: [ `loop1` ] }, { name: `picked` } )
        await world.queue( ALL, { name: `all` } )
        await world.settle()
        expect( world.launched().map( op => op.name ) ).toEqual( [ `all` ] )
    } )

    it( `keeps waiting for a crash and a restart, then goes once dismissed`, async () => {
        const world = make_world()
        world.thread( `t1` )
        await world.queue( ALL )
        for( const fields of [ {}, { expected_open: false, close_reason: `restart`, closed_at: `2026-12-24T10:00:00Z` } ] ) {
            world.close( `t1`, fields )
            await world.settle()
            expect( world.launched() ).toHaveLength( 0 )
        }
        world.close( `t1` )
        await world.settle()
        expect( world.launched() ).toHaveLength( 1 )
    } )

    it( `waits when threads cannot be read, and says why`, async () => {
        const world = make_world()
        world.throws = `tmux is unwell`
        await world.queue( ALL )
        await world.settle()
        world.throws = null
        world.problem = `A session record cannot be read: x.json`
        await world.settle()
        expect( world.launched() ).toHaveLength( 0 )
        expect( world.published.entries[ 0 ].note ).toContain( `x.json` )
        world.problem = null
        await world.settle()
        expect( world.launched() ).toHaveLength( 1 )
    } )

    it( `waits for picked threads and queued ones, through to the thread a queued one becomes`, async () => {
        const world = make_world()
        world.thread( `t1` )
        const first = ( await world.queue( { kind: `threads`, thread_ids: [ `t1` ] }, { name: `first` } ) ).ref.queued_id
        await world.queue( { kind: `threads`, entry_ids: [ first ] }, { name: `second` } )
        await world.settle()
        expect( world.published.entries[ 1 ].waiting_on ).toEqual( [ { kind: `entry`, id: first } ] )

        world.close( `t1` )
        await world.settle()
        const [ op ] = world.launched()
        expect( world.launched() ).toHaveLength( 1 )
        expect( world.entries()[ 0 ].when ).toEqual( { kind: `threads`, thread_ids: [ op.babysit_id ] } )

        world.close( op.babysit_id )
        await world.settle()
        expect( world.launched().map( ( { name } ) => name ) ).toEqual( [ `first`, `second` ] )
    } )

    it( `refuses a circle, and never starts because something was removed`, async () => {
        const world = make_world()
        world.thread( `t1` )
        const first = ( await world.queue( { kind: `threads`, thread_ids: [ `t1` ] } ) ).ref.queued_id
        const second = ( await world.queue( { kind: `threads`, entry_ids: [ first ] } ) ).ref.queued_id
        expect( await world.queue( { kind: `threads`, entry_ids: [ second ] }, { replaces: first } ) ).toMatchObject( { state: `failed`, message: expect.stringContaining( `each other` ) } )

        expect( await world.ask( { kind: `queued_launch`, id: first, op: `remove` } ) ).toMatchObject( { state: `done` } )
        await world.settle()
        expect( world.launched() ).toHaveLength( 0 )
        expect( world.published.entries ).toMatchObject( [ { id: second, state: `failed`, error: expect.stringContaining( `removed` ) } ] )

        await world.ask( { kind: `queued_launch`, id: second, op: `run` } )
        await world.settle()
        expect( world.launched() ).toHaveLength( 1 )
    } )

    it( `starts at its time, not before`, async () => {
        const world = make_world()
        await world.queue( { kind: `at`, at: new Date( world.clock + 60_000 ).toISOString() } )
        await world.settle()
        expect( world.launched() ).toHaveLength( 0 )
        world.clock += 60_000
        await world.settle()
        expect( world.launched() ).toHaveLength( 1 )
    } )

    it( `edits in place: same id, same place in line`, async () => {
        const world = make_world()
        world.thread( `t1` )
        const { queued_id } = ( await world.queue( ALL, { name: `one` } ) ).ref
        await world.queue( ALL, { name: `two` } )
        expect( await world.queue( ALL, { name: `one, better`, replaces: queued_id } ) ).toMatchObject( { message: `Queue updated`, ref: { queued_id } } )
        expect( world.entries().map( entry => entry.launch.name ) ).toEqual( [ `one, better`, `two` ] )
    } )

    it( `refuses an edit made from an older version: half of it may run by now`, async () => {
        const world = make_world()
        world.child = `claude only`
        const agents = [ { agent: `claude` }, { agent: `codex` } ]
        world.thread( `t1` )
        const { queued_id } = ( await world.queue( ALL, { agents, group: ID( 800 ) } ) ).ref
        const { rev } = world.entries()[ 0 ]
        world.close( `t1` )
        await world.settle()
        expect( world.entries() ).toMatchObject( [ { state: `failed`, agents: [ { agent: `codex` } ] } ] )
        expect( await world.queue( ALL, { agents, group: ID( 800 ), replaces: queued_id, rev } ) ).toMatchObject( { state: `failed`, message: expect.stringContaining( `changed while` ) } )
        await world.settle()
        expect( world.launched().filter( op => op.agent === `claude` ) ).toHaveLength( 1 )
    } )

    it( `leaves a launch that is starting alone when what it waited for is removed`, async () => {
        const world = make_world()
        world.thread( `t1` )
        const first = ( await world.queue( ALL ) ).ref.queued_id
        const second = ( await world.queue( { kind: `threads`, entry_ids: [ first ] } ) ).ref.queued_id
        world.child = `hang`
        await world.ask( { kind: `queued_launch`, id: second, op: `run` } )
        await world.ask( { kind: `queued_launch`, id: first, op: `remove` } )
        expect( world.entries() ).toMatchObject( [ { id: second, state: `launching` } ] )
        world.thread( world.launched()[ 0 ].babysit_id )
        world.boot()
        await world.settle( 2 )
        expect( world.entries() ).toEqual( [] )
        expect( world.launched() ).toHaveLength( 1 )
    } )

    it( `retries a new project in the folder its first try made`, async () => {
        const world = make_world()
        world.child = `fail`
        const { queued_id } = ( await world.ask( { kind: `queue_launch`, when: { kind: `at`, at: new Date( world.clock ).toISOString() }, launch: { project: `fresh`, root: world.root }, agents: [ { agent: `claude` } ] } ) ).ref
        await world.settle()
        expect( world.entries() ).toMatchObject( [ { state: `failed`, error: `No image` } ] )
        world.child = `up`
        await world.ask( { kind: `queued_launch`, id: queued_id, op: `run` } )
        await world.settle()
        expect( world.entries() ).toEqual( [] )
    } )

    it( `refuses at once what could not start later`, async () => {
        const world = make_world()
        expect( await world.ask( { kind: `queue_launch`, when: ALL, launch: { repo_key: `nope` }, agents: [ { agent: `claude` } ] } ) ).toMatchObject( { state: `failed`, message: expect.stringContaining( `Unknown repository` ) } )
        expect( await world.queue( { kind: `threads`, thread_ids: [ `ghost` ] } ) ).toMatchObject( { state: `failed`, message: `Unknown thread` } )
        expect( await world.queue( ALL, { preset_id: `ghost` } ) ).toMatchObject( { state: `failed` } )
        expect( world.entries() ).toEqual( [] )
    } )

    it( `makes a new project only when it starts`, async () => {
        const world = make_world()
        const launch = { project: `fresh`, root: world.root }
        const agents = [ { agent: `claude` } ]
        expect( await world.ask( { kind: `queue_launch`, when: ALL, launch, agents } ) ).toMatchObject( { state: `failed` } )
        await world.ask( { kind: `queue_launch`, when: { kind: `at`, at: new Date( world.clock + 30_000 ).toISOString() }, launch, agents } )
        expect( existsSync( join( world.root, `fresh` ) ) ).toBe( false )
        await world.settle( 8 )
        expect( world.launched() ).toMatchObject( [ { workspace: join( world.root, `fresh` ) } ] )
    } )

} )

// ── Groups, failures and restarts of the dispatcher ─────────────────

describe( `starting a queued launch`, () => {

    const PAIR = { agents: [ { agent: `claude`, effort: `high` }, { agent: `codex` } ], group: `g1`, message: `Both` }

    it( `starts a group together and holds the next in line for all of it`, async () => {
        const world = make_world()
        await world.queue( ALL, PAIR )
        await world.queue( ALL, { name: `after` } )
        await world.settle()
        const [ one, two ] = world.launched()
        expect( world.launched() ).toMatchObject( [ { agent: `claude`, effort: `high` }, { agent: `codex` } ] )
        world.close( one.babysit_id )
        await world.settle()
        expect( world.launched() ).toHaveLength( 2 )
        world.close( two.babysit_id )
        await world.settle()
        expect( world.launched() ).toHaveLength( 3 )
    } )

    it( `starts more threads than fit at once as there is room, and refuses none (New thread in several repos)`, async () => {
        const world = make_world()
        const agents = [ { agent: `claude` }, { agent: `codex` } ]
        // The first ones never finish starting: six are up, the last pair has to wait
        world.child = `hang`
        for( const index of [ 1, 2, 3, 4 ] ) {
            const asked = await world.queue( { kind: `at`, at: new Date( 0 ).toISOString() }, { repo: index % 2 ? `app` : `site`, agents, group: ID( 900 + index ) } )
            expect( asked.state ).toBe( `done` )
        }
        await world.settle( 5 )
        expect( world.launched() ).toHaveLength( 6 )
        expect( world.entries().map( entry => entry.state ) ).toEqual( [ `launching`, `launching`, `launching`, `waiting` ] )

        // Room again
        world.child = `up`
        world.dispatcher.running.clear()
        await world.settle()
        expect( world.launched() ).toHaveLength( 8 )
    } )

    it( `keeps a failed launch with its reason; Launch now retries it`, async () => {
        const world = make_world()
        world.child = `fail`
        const { queued_id } = ( await world.queue( ALL ) ).ref
        await world.settle()
        expect( world.published.entries ).toMatchObject( [ { state: `failed`, error: `No image` } ] )
        expect( world.launched() ).toHaveLength( 1 )

        world.child = `up`
        await world.ask( { kind: `queued_launch`, id: queued_id, op: `run` } )
        await world.settle()
        expect( world.entries() ).toEqual( [] )
        // Nothing was recorded under the first try, so the thread keeps its id and its one message
        expect( new Set( world.launched().map( op => op.babysit_id ) ).size ).toBe( 1 )
    } )

    it( `retries only the agent that failed`, async () => {
        const world = make_world()
        world.child = `claude only`
        const { queued_id } = ( await world.queue( ALL, PAIR ) ).ref
        await world.queue( { kind: `threads`, entry_ids: [ queued_id ] }, { name: `after` } )
        await world.settle()
        const [ claude ] = world.launched()
        expect( world.entries()[ 0 ] ).toMatchObject( { state: `failed`, error: `No image`, agents: [ { agent: `codex` } ], launched: [ claude.babysit_id ] } )

        world.child = `up`
        await world.ask( { kind: `queued_launch`, id: queued_id, op: `run` } )
        await world.settle()
        expect( world.launched().map( op => op.agent ) ).toEqual( [ `claude`, `codex`, `codex` ] )
        // Whoever waited for it waits for both of its threads now
        expect( world.entries() ).toMatchObject( [ { state: `waiting`, when: { thread_ids: [ claude.babysit_id, world.launched()[ 2 ].babysit_id ] } } ] )
    } )

    it( `carries on after a restart, at every stage, without a second launch`, async () => {

        // Claimed, nothing started: the ids are stored, so it starts now
        const claimed = make_world()
        await claimed.queue( { kind: `at`, at: new Date( claimed.clock + 3_600_000 ).toISOString() }, { message: `Once` } )
        const path = join( claimed.host_root, `launch_queue.json` )
        const document = JSON.parse( await globalThis.Bun.file( path ).text() )
        Object.assign( document.entries[ 0 ], { state: `launching`, agents: [ { agent: `claude`, babysit_id: `20261224-120000-abcabcabcabc`, request_id: ID( 900 ) } ] } )
        writeFileSync( path, JSON.stringify( document ) )
        claimed.boot()
        await claimed.settle()
        expect( claimed.launched().map( op => op.babysit_id ) ).toEqual( [ `20261224-120000-abcabcabcabc` ] )
        expect( read_queue( `20261224-120000-abcabcabcabc`, { root: claimed.threads_root } ).items ).toHaveLength( 1 )
        expect( claimed.entries() ).toEqual( [] )

        // The child was running when the dispatcher died, and the thread came up
        const adopted = make_world()
        adopted.child = `hang`
        await adopted.queue( ALL )
        await adopted.settle( 1 )
        adopted.boot()
        await adopted.settle( 1 )
        expect( adopted.entries() ).toMatchObject( [ { state: `launching` } ] )
        adopted.thread( adopted.launched()[ 0 ].babysit_id )
        await adopted.settle( 2 )
        expect( adopted.entries() ).toEqual( [] )
        expect( adopted.launched() ).toHaveLength( 1 )

        // The child was lost with it: it says so after a while, and starts nothing by itself
        const lost = make_world()
        lost.child = `hang`
        await lost.queue( ALL )
        await lost.settle( 1 )
        lost.boot()
        lost.clock += 6 * 60_000
        await lost.settle()
        expect( lost.entries() ).toMatchObject( [ { state: `failed`, error: expect.stringContaining( `Could not confirm` ) } ] )
        expect( lost.launched() ).toHaveLength( 1 )
        // It came up late after all: Launch now finds it instead of starting another
        lost.thread( lost.launched()[ 0 ].babysit_id )
        await lost.ask( { kind: `queued_launch`, id: lost.entries()[ 0 ].id, op: `run` } )
        await lost.settle( 1 )
        expect( lost.entries() ).toEqual( [] )
        expect( lost.launched() ).toHaveLength( 1 )
    } )

    it( `looks again right before each start: what an earlier one started counts`, async () => {
        const world = make_world()
        world.child = `claude only`
        const soon = { kind: `at`, at: new Date( world.clock + 1_000 ).toISOString() }
        await world.queue( soon, { agents: [ { agent: `claude` }, { agent: `codex` } ], group: ID( 801 ) } )
        world.thread( `t1` )
        await world.queue( ALL, { name: `after` } )
        // A thread started from a terminal while the queue was busy with something else
        world.close( `t1` )
        const late = { looks: 0 }
        world.on_look = () => ++late.looks === 2 && world.thread( `from-cli` )
        world.clock += 6_000
        await world.settle()
        expect( world.launched().some( op => op.name === `after` ) ).toBe( false )
    } )

    it( `retries the rest of a group beside its own running agent, after an edit too`, async () => {
        const world = make_world()
        world.child = `claude only`
        const agents = [ { agent: `claude` }, { agent: `codex` } ]
        await world.queue( ALL, { agents, group: ID( 802 ) } )
        await world.settle()
        world.child = `up`
        await world.queue( ALL, { agents: [ { agent: `codex` } ], group: ID( 802 ), replaces: world.entries()[ 0 ].id } )
        await world.settle()
        expect( world.entries() ).toEqual( [] )
    } )

    it( `starts nothing behind a half-started group that was removed`, async () => {
        const world = make_world()
        world.child = `claude only`
        const { queued_id } = ( await world.queue( ALL, { agents: [ { agent: `claude` }, { agent: `codex` } ], group: ID( 803 ) } ) ).ref
        await world.queue( { kind: `threads`, entry_ids: [ queued_id ] }, { name: `after` } )
        await world.settle()
        const [ claude ] = world.launched()
        await world.ask( { kind: `queued_launch`, id: queued_id, op: `remove` } )
        world.close( claude.babysit_id )
        await world.settle()
        expect( world.entries() ).toMatchObject( [ { state: `failed`, launch: { name: `after` } } ] )
    } )

    it( `sends an edited message, also to a launch that could not be confirmed`, async () => {
        const world = make_world()
        world.child = `hang`
        await world.queue( ALL, { message: `Old words` } )
        await world.settle( 1 )
        world.boot()
        world.clock += 6 * 60_000
        await world.settle()
        // Up after all: an edit would make a second one
        const again = { message: `New words`, replaces: world.entries()[ 0 ].id }
        world.locked.add( world.launched()[ 0 ].babysit_id )
        expect( await world.queue( ALL, again ) ).toMatchObject( { state: `failed`, message: expect.stringContaining( `after all` ) } )
        world.locked.clear()
        // It ran and finished meanwhile: the work was done, so still not again
        const { babysit_id } = world.launched()[ 0 ]
        world.thread( babysit_id, { status: `exited` } )
        expect( await world.queue( ALL, again ) ).toMatchObject( { state: `failed`, message: expect.stringContaining( `after all` ) } )
        world.close( babysit_id )
        world.sessions.shift()
        world.child = `up`
        await world.queue( { kind: `at`, at: new Date( world.clock ).toISOString() }, { message: `New words`, replaces: world.entries()[ 0 ].id } )
        await world.settle()
        const { items } = read_queue( world.launched()[ 1 ].babysit_id, { root: world.threads_root } )
        expect( items.map( item => item.text ) ).toEqual( [ `New words` ] )
    } )

    it( `keeps waiting past the grace period while the launch lock is held, also for a direct launch`, async () => {
        const world = make_world()
        world.child = `hang`
        const { ref } = await world.ask( { kind: `launch`, repo_key: repo_key_for( world.repos.app ), agent: `claude` } )
        world.locked.add( ref.babysit_id )
        world.boot()
        world.clock += 60 * 60_000
        await world.queue( ALL )
        await world.settle()
        expect( world.launched() ).toHaveLength( 1 )
        expect( world.published.entries[ 0 ].waiting_on ).toMatchObject( [ { state: `starting` } ] )

        // The queue's own: a big clone still copying is not "could not confirm"
        world.locked.clear()
        await world.settle( 1 )
        const id = world.launched()[ 1 ].babysit_id
        world.locked.add( id )
        world.boot()
        world.clock += 60 * 60_000
        await world.settle()
        expect( world.entries() ).toMatchObject( [ { state: `launching` } ] )
        world.thread( id )
        await world.settle()
        expect( world.entries() ).toEqual( [] )
    } )

    it( `queues once when only the answer was lost`, async () => {
        const world = make_world()
        world.thread( `t1` )
        const { request_id } = await world.queue( ALL )
        const path = join( world.host_root, `receipts`, `${ request_id }.json` )
        const receipt = JSON.parse( await globalThis.Bun.file( path ).text() )
        writeFileSync( path, JSON.stringify( { ...receipt, state: `claimed`, ref: null, finished_at: null } ) )
        // The claim file a dispatcher that died here leaves behind
        const { inflight } = web_bridge_paths( world.bridge )
        mkdirSync( inflight, { recursive: true } )
        writeFileSync( join( inflight, `host--${ request_id }.json` ), `{}` )
        world.boot()
        await world.settle()
        // Told so, the sheet does not queue it again
        expect( read_receipt( request_id, { root: world.host_root } ) ).toMatchObject( { state: `done`, ref: { queued_id: world.entries()[ 0 ].id } } )
        expect( world.entries() ).toHaveLength( 1 )
    } )

    it( `refuses Launch now and Remove sent before an edit`, async () => {
        const world = make_world()
        world.thread( `t1` )
        const { queued_id } = ( await world.queue( ALL ) ).ref
        const { rev } = world.entries()[ 0 ]
        await world.queue( ALL, { name: `edited`, replaces: queued_id } )
        for( const op of [ `run`, `remove` ] ) expect( await world.ask( { kind: `queued_launch`, id: queued_id, op, rev } ) ).toMatchObject( { state: `failed`, message: expect.stringContaining( `changed` ) } )
        expect( world.entries() ).toMatchObject( [ { state: `waiting`, launch: { name: `edited` } } ] )
    } )

    it( `counts a loop that was switched off`, async () => {
        const world = make_world()
        world.thread( `was-a-loop`, { modifiers: [ `loop` ] } )
        writeFileSync( join( web_bridge_paths( world.bridge ).state, `was-a-loop.json` ), JSON.stringify( { babysit_id: `was-a-loop`, loop: false } ) )
        await world.queue( ALL )
        await world.settle()
        expect( world.launched() ).toHaveLength( 0 )
    } )

    it( `holds when a picked thread has no record left`, async () => {
        const world = make_world()
        world.thread( `t1` )
        await world.queue( { kind: `threads`, thread_ids: [ `t1` ] } )
        world.sessions = []
        world.live.clear()
        await world.settle()
        expect( world.launched() ).toHaveLength( 0 )
        expect( world.published.entries[ 0 ].note ).toContain( `no record` )
    } )

    it( `still counts a start left behind by a restart under many newer requests`, async () => {
        const world = make_world()
        world.child = `hang`
        await world.ask( { kind: `launch`, repo_key: repo_key_for( world.repos.app ), agent: `claude` } )
        world.boot()
        for( let index = 0; index < 55; index++ ) await world.ask( { kind: `queued_launch`, id: `ghost`, op: `remove` } )
        await world.queue( ALL )
        await world.settle()
        expect( world.launched() ).toHaveLength( 1 )
    } )

    it( `counts a launch from the web as open before it has a record`, async () => {
        const world = make_world()
        world.child = `hang`
        await world.ask( { kind: `launch`, repo_key: repo_key_for( world.repos.app ), agent: `claude` } )
        await world.queue( ALL, { name: `later` } )
        await world.settle()
        expect( world.launched() ).toHaveLength( 1 )
        expect( world.published.entries[ 0 ].waiting_on ).toMatchObject( [ { state: `starting` } ] )
    } )

} )

// ── Pull requests ───────────────────────────────────────────────────

describe( `pull requests`, () => {

    it( `starts when the picked ones are no longer open, whatever else is`, async () => {
        const world = make_world()
        world.pulls = [ { number: 94, title: `Attach files` }, { number: 95, title: `Fit tablets` } ]
        await world.queue( { kind: `pulls`, numbers: [ 94 ] } )
        await world.settle()
        expect( world.launched() ).toHaveLength( 0 )
        expect( world.published.entries[ 0 ].waiting_on ).toEqual( [ { kind: `pull`, number: 94, title: `Attach files` } ] )
        world.pulls = [ { number: 95, title: `Fit tablets` } ]
        world.clock += 60_000
        await world.settle()
        expect( world.launched() ).toHaveLength( 1 )
    } )

    it( `takes a picked one for closed only on GitHub's word, never for missing from the list`, async () => {
        const world = make_world()
        world.open_unlisted = [ 94 ]
        await world.queue( { kind: `pulls`, numbers: [ 94 ] } )
        await world.settle( 15 )
        expect( world.launched() ).toHaveLength( 0 )
        world.open_unlisted = []
        await world.settle( 15 )
        expect( world.launched() ).toHaveLength( 1 )

        const answers = { 1: [ 200, { state: `closed` } ], 2: [ 200, { state: `open` } ], 3: [ 200, null ], 7: [ 404 ] }
        const fetch = async url => {
            const [ status, body ] = answers[ url.split( `/` ).at( -1 ) ]
            return { ok: status === 200, status, json: async () => body }
        }
        const { closed, doubts } = await closed_pulls( `o/r`, [ 1, 2, 3, 7 ], { token: async () => `t`, fetch } )
        expect( [ ...closed ] ).toEqual( [ 1 ] )
        expect( [ ...doubts ] ).toEqual( [ [ 7, expect.stringContaining( `#7 is not a pull request` ) ] ] )
    } )

    it( `holds when the repo points at another GitHub repo since`, async () => {
        const world = make_world()
        world.pulls = [ { number: 1, title: `x` } ]
        await world.queue( { kind: `pulls`, numbers: null } )
        world.pulls = []
        world.slug = `octo/other`
        world.clock += 60_000
        await world.settle()
        expect( world.launched() ).toHaveLength( 0 )
        expect( world.published.entries[ 0 ].note ).toContain( `no longer octo/app` )
    } )

    it( `answers how a repo compares to its remote, and pulls only when asked`, async () => {
        const world = make_world()
        const repo_key = repo_key_for( world.repos.app )
        world.remote = { remote: true, branch: `main`, on: `main`, ahead: 0, behind: 3 }
        expect( await world.ask( { kind: `repo_sync`, repo_key } ) ).toMatchObject( { state: `done`, ref: world.remote } )
        await world.ask( { kind: `repo_sync`, repo_key, pull: true } )
        expect( world.syncs ).toEqual( [ { path: world.repos.app, pull: false }, { path: world.repos.app, pull: true } ] )
        world.remote = new Error( `Permission denied (publickey)` )
        expect( await world.ask( { kind: `repo_sync`, repo_key } ) ).toMatchObject( { state: `failed`, message: `Permission denied (publickey)` } )
        expect( await world.ask( { kind: `repo_sync`, repo_key: `nope` } ) ).toMatchObject( { state: `failed` } )
    } )

    it( `never takes an error or an old answer for "none open"`, async () => {
        const world = make_world()
        world.pulls = []
        // Asked for by the sheet, before anything was queued
        expect( await world.ask( { kind: `pulls`, repo_key: repo_key_for( world.repos.app ) } ) ).toMatchObject( { state: `done`, ref: { slug: `octo/app`, pulls: [] } } )
        world.clock += 1_000
        world.pulls = new Error( `GitHub is unreachable` )
        await world.queue( { kind: `pulls`, numbers: null } )
        await world.settle()
        expect( world.launched() ).toHaveLength( 0 )
        expect( world.published.entries[ 0 ].note ).toBe( `GitHub is unreachable` )
        world.pulls = []
        world.clock += 60_000
        await world.settle()
        expect( world.launched() ).toHaveLength( 1 )
    } )

    it( `starts although confirming many of them took long, and asks again after a failed look`, async () => {
        const world = make_world()
        world.confirming = () => {
            world.confirming = null
            throw new Error( `disk` )
        }
        await world.queue( { kind: `pulls`, numbers: [ 1 ] } )
        expect( world.published.entries[ 0 ].note ).toMatch( /disk|Checking/ )
        world.confirming = () => void ( world.clock += 20_000 )
        world.clock += 60_000
        await world.settle()
        expect( world.launched() ).toHaveLength( 1 )
    } )

    it( `asks GitHub about once a minute`, async () => {
        const world = make_world()
        world.pulls = [ { number: 1, title: `x` } ]
        await world.queue( { kind: `pulls`, numbers: null } )
        await world.settle( 20 )
        expect( world.asked ).toBeLessThanOrEqual( 4 )
    } )

    it( `reads every page, or fails`, async () => {
        const page = count => ( { ok: true, status: 200, json: async () => Array.from( { length: count }, ( _, index ) => ( { number: index + 1, title: `t` } ) ) } )
        const answers = [ page( 100 ), page( 3 ) ]
        expect( await open_pulls( `o/r`, { token: async () => null, fetch: async () => answers.shift() } ) ).toHaveLength( 103 )
        const broken = [ page( 100 ), { ok: false, status: 502 } ]
        await expect( open_pulls( `o/r`, { token: async () => `t`, fetch: async () => broken.shift() } ) ).rejects.toThrow( `502` )
        await expect( open_pulls( `o/r`, { token: async () => null, fetch: async () => ( { ok: false, status: 404 } ) } ) ).rejects.toThrow( `gh auth login` )
    } )

    it( `finds the GitHub repo in every form of remote`, () => {
        for( const url of [ `git@github.com:o/r.git`, `https://github.com/o/r`, `https://x@github.com/o/r.git`, `ssh://git@github.com/o/r.git`, `ssh://git@github.com:22/o/r`, `git@github.com-work:o/r.git` ] ) expect( slug_of_remote( url ) ).toBe( `o/r` )
        for( const url of [ ``, `/srv/git/r.git`, `git@gitlab.com:o/r.git`, `https://github.com.evil.example/o/r`, `https://notgithub.com/o/r`, `https://github.com/../r` ] ) expect( slug_of_remote( url ) ).toBeNull()
    } )

} )

// ── Colleagues ──────────────────────────────────────────────────────

describe( `colleagues`, () => {

    const with_colleague = grants => {
        const world = make_world()
        const { user } = save_user_profile( { name: `Ada`, grants: { folders: [ world.repos.app ], session_cap: 1, ...grants } }, {
            invite: false, roots: [ world.root ], guarded: [], store: { path: world.users_file, lock_dir: join( world.base, `locks` ) }, now: Date.now,
        } )
        return { world, ada: user.id }
    }

    it( `waits for their own threads only, and touches only their own queue`, async () => {
        const { world, ada } = with_colleague()
        world.thread( `mine` )
        expect( await world.queue( { kind: `threads`, thread_ids: [ `mine` ] }, { user: ada } ) ).toMatchObject( { state: `failed`, message: `Unknown thread` } )
        const { queued_id } = ( await world.queue( ALL, { name: `admin's` } ) ).ref
        expect( await world.ask( { kind: `queued_launch`, id: queued_id, op: `remove` }, ada ) ).toMatchObject( { state: `failed` } )
        expect( await world.queue( ALL, { user: ada, replaces: queued_id } ) ).toMatchObject( { state: `failed` } )

        await world.queue( ALL, { user: ada, name: `ada's` } )
        await world.settle()
        expect( world.launched().map( op => op.name ) ).toEqual( [ `ada's` ] )
    } )

    it( `needs the grants a launch needs, and the env grant for pull requests`, async () => {
        const { world, ada } = with_colleague()
        expect( await world.queue( ALL, { user: ada, repo: `site` } ) ).toMatchObject( { state: `failed`, message: `No grant for this folder` } )
        expect( await world.queue( ALL, { user: ada, docker: true } ) ).toMatchObject( { state: `failed` } )
        expect( await world.queue( { kind: `pulls`, numbers: null }, { user: ada } ) ).toMatchObject( { state: `failed`, message: expect.stringContaining( `environment grant` ) } )
        expect( await world.ask( { kind: `pulls`, repo_key: repo_key_for( world.repos.app ) }, ada ) ).toMatchObject( { state: `failed` } )
    } )

    it( `never waits on, or shows, someone else's thread after an admin's edit`, async () => {
        const { world, ada } = with_colleague()
        world.thread( `admins`, { name: `Secret` } )
        world.thread( `adas`, { owner: ada } )
        const { queued_id } = ( await world.queue( ALL, { user: ada } ) ).ref
        expect( await world.queue( { kind: `threads`, thread_ids: [ `admins` ] }, { replaces: queued_id } ) ).toMatchObject( { state: `failed`, message: `Unknown thread` } )
        expect( await world.queue( { kind: `threads`, thread_ids: [ `adas` ] }, { replaces: queued_id } ) ).toMatchObject( { state: `done` } )
        expect( world.entries() ).toMatchObject( [ { owner: ada } ] )
    } )

    it( `asks and shows no pull requests once the grant is taken back`, async () => {
        const { world, ada } = with_colleague( { env: true } )
        world.pulls = [ { number: 9, title: `Private` } ]
        await world.queue( { kind: `pulls`, numbers: null }, { user: ada } )
        await world.settle()
        expect( world.published.entries[ 0 ].waiting_on ).toHaveLength( 1 )
        const document = JSON.parse( await globalThis.Bun.file( world.users_file ).text() )
        for( const user of document.users ) if( user.id === ada ) user.grants.env = false
        writeFileSync( world.users_file, JSON.stringify( document ) )
        const { asked } = world
        await world.settle( 15 )
        expect( world.asked ).toBe( asked )
        expect( world.published.entries[ 0 ] ).toMatchObject( { waiting_on: [], note: expect.stringContaining( `environment grant` ) } )
    } )

    it( `starts one of two due at once under a cap of one`, async () => {
        const { world, ada } = with_colleague()
        world.child = `hang`
        for( const name of [ `one`, `two` ] ) await world.queue( { kind: `at`, at: new Date( world.clock + 1_000 ).toISOString() }, { user: ada, name } )
        world.clock += 6_000
        await world.settle()
        expect( world.launched().map( op => op.name ) ).toEqual( [ `one` ] )
        expect( world.entries()[ 1 ] ).toMatchObject( { state: `waiting` } )
    } )

    it( `waits at the session cap instead of failing`, async () => {
        const { world, ada } = with_colleague()
        world.thread( `theirs`, { owner: ada, original_pwd: world.repos.app } )
        await world.queue( { kind: `at`, at: new Date( world.clock ).toISOString() }, { user: ada } )
        await world.settle()
        expect( world.launched() ).toHaveLength( 0 )
        expect( world.published.entries[ 0 ] ).toMatchObject( { state: `waiting`, note: expect.stringContaining( `running sessions` ) } )
        world.close( `theirs` )
        await world.settle()
        expect( world.launched() ).toHaveLength( 1 )
    } )

} )
