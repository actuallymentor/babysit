import { afterEach, describe, expect, it } from 'bun:test'
import { execFileSync } from 'child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { add_ask, claim_deliveries, read_asks, repo_key_for, respond_ask } from '../src/asks/store.js'
import { mutate_artifact_index, read_artifact_index } from '../src/artifacts/store.js'
import { read_account_registry, save_account } from '../src/cli/claude_accounts.js'
import { read_archived, archive_thread, schedule_wake } from '../src/threads/archive.js'
import { read_thread_meta } from '../src/threads/journal.js'
import { mutate_queue, read_queue } from '../src/threads/queue.js'
import { read_settings } from '../src/settings/store.js'
import { prefs_path_for, user_accounts_path } from '../src/users/files.js'
import { hash_web_token, initialize_web_bridge } from '../src/web_bridge/init.js'
import { web_bridge_paths } from '../src/web_bridge/paths.js'
import { HOST_KINDS, USER_KINDS } from '../src/web_bridge/protocol.js'
import { publish_host_file } from '../src/web_bridge/publish.js'
import { normalize_grants, read_users, write_users } from '../src/users/store.js'
import { create_dispatcher } from '../src/web_host/dispatcher.js'
import { assert_live_launch } from '../src/web_host/fence.js'
import { merge_branch_into_source, name_slug, user_namespace } from '../src/web_host/merge_branch.js'
import { create_publisher } from '../src/web_host/publisher.js'
import { read_prefs } from '../src/web_host/prefs.js'
import { read_receipt } from '../src/web_host/receipts.js'
import { grant_problem } from '../src/web_host/users.js'
import { BridgeStore } from '../web/server/bridge.js'

/**
 * Multi-user, host side (lane A1): the dispatcher's grant checks, per-user
 * prefs, ask ownership, the USER_KINDS handlers and merge-back.
 * Monitor-side refusal lives in web_bridge.test.js.
 */

const ADA = `u_00000000000a`
const BEN = `u_00000000000b`

const directories = []
const make_directory = () => {
    const directory = realpathSync( mkdtempSync( join( tmpdir(), `babysit-multi-user-` ) ) )
    directories.push( directory )
    return directory
}

afterEach( () => {
    while( directories.length ) rmSync( directories.pop(), { recursive: true, force: true } )
} )

const ID = n => `00000000-0000-4000-8000-${ String( n ).padStart( 12, `0` ) }`

const make_world = ( { records = [], users = null } = {} ) => {

    const base = make_directory()
    const bridge = join( base, `bridge` )
    initialize_web_bridge( { directory: bridge } )
    const paths = web_bridge_paths( bridge )
    const store = new BridgeStore( { heartbeat_ttl_ms: 15_000, request_dir: paths.requests, request_ttl_ms: 20_000, state_dir: paths.state } )
    clearInterval( store.cleanup_timer )

    const root = join( base, `code` )
    const repo = join( root, `app` )
    const other = join( root, `other` )
    for( const path of [ repo, other ] ) mkdirSync( join( path, `.git` ), { recursive: true } )

    const users_file = join( paths.access_dir, `users.json` )
    const users_lock_dir = join( base, `locks` )
    const users_root = join( base, `users` )
    write_users( () => users || [
        { id: ADA, name: `Ada Lovelace`, grants: { folders: [ repo ] } },
        { id: BEN, name: `Ben`, grants: { folders: [ other ] } },
    ], { path: users_file, lock_dir: users_lock_dir } )

    const sessions = [ ...records ]
    const ops = []
    const updates = []
    const live = new Set()
    const host_root = join( base, `web-host` )
    const threads_root = join( base, `threads` )
    const asks_root = join( base, `asks` )
    const artifacts_root = join( base, `artifacts` )
    const prefs_path = join( base, `web-prefs.json` )
    const accounts_path = join( base, `claude-accounts.json` )
    const settings_file = join( base, `settings.json` )
    const settings_env = {}
    const prompts_file = join( base, `prompts.json` )

    const dispatcher = create_dispatcher( {
        bridge_dir: bridge, host_root, threads_root, asks_root, artifacts_root, prefs_path,
        users_file, users_lock_dir, users_root, accounts_path, settings_file, settings_env, prompts_file,
        // Grant guards that ignore the real home (tests run anywhere)
        guarded: [ join( base, `guarded` ) ],
        roots: () => [ root ],
        sessions: () => sessions,
        load: id => sessions.find( session => session.babysit_id === id ) || null,
        update: ( id, fields ) => updates.push( { id, fields } ),
        live_tmux: async () => live,
        run_op: async ( op, { user } ) => {
            ops.push( { ...op, user } )
            writeFileSync( op.result, JSON.stringify( { status: `done`, message: `ran ${ op.kind }` } ) )
            return 0
        },
        generate_id: () => `20261220-120000-aaaaaaaaaaaa`,
        rename: async ( thread_id, name ) => ( { thread_id, babysit_id: thread_id, name } ),
        initialized: () => true,
        publish_results: body => world.results = body,
        start_update: async () => {
            world.updates_started = ( world.updates_started || 0 ) + 1
            if( world.update_problem ) throw new Error( world.update_problem )
            return `Updating…`
        },
        change_subscriptions: request => ( world.subscription_changes ||= [] ).push( request ) && `Order saved`,
        signins: {
            start: async () => ( { id: `0123456789abcdef`, url: `https://auth.openai.com/codex/device`, code: `AAAA-BBBBB`, needs_code: false } ),
            code: async () => ( { message: `Added work` } ),
            settled: async () => ( { state: `waiting`, message: `` } ),
            cancel: () => {},
        },
        change_logo: request => ( world.logo_changes ||= [] ).push( request ) && `Changed`,
        recount_usage: async () => world.recounts = ( world.recounts || 0 ) + 1,
        publish_fleet: async () => world.fleet_published = ( world.fleet_published || 0 ) + 1,
    } )

    const live_state = ( babysit_id, epoch ) => writeFileSync( join( paths.state, `${ babysit_id }.json` ), JSON.stringify( { protocol: 1, session_id: babysit_id, babysit_id, epoch } ) )
    const send = ( body, n ) => store.host_request( body, { request_id: ID( n ) } )
    const receipt = n => read_receipt( ID( n ), { root: host_root } )
    const settle = async () => {
        await dispatcher.tick()
        await Promise.all( dispatcher.running.values() )
    }

    const world = { base, bridge, paths, root, repo, other, users_file, users_lock_dir, users_root, sessions, ops, updates, live, host_root, threads_root, asks_root, artifacts_root, prefs_path, accounts_path, settings_file, settings_env, prompts_file, dispatcher, live_state, send, receipt, settle, results: null }
    return world

}

// ── Policy ──────────────────────────────────────────────────────────

describe( `dispatcher grant checks`, () => {

    const records = [
        { babysit_id: `admin-1`, agent: `claude`, original_pwd: `/x`, tmux_session: `t-admin` },
        { babysit_id: `ada-1`, agent: `claude`, original_pwd: `/x`, tmux_session: `t-ada`, owner: ADA },
    ]

    it( `refuses a colleague on someone else's launch and thread; runs it on their own`, async () => {
        const world = make_world( { records } )
        world.live_state( `admin-1`, `e1` )
        world.live_state( `ada-1`, `e2` )

        world.send( { kind: `close`, babysit_id: `admin-1`, epoch: `e1`, user: ADA }, 1 )
        world.send( { kind: `rename`, thread_id: `admin-1`, name: `Mine now`, user: ADA }, 2 )
        world.send( { kind: `close`, babysit_id: `ada-1`, epoch: `e2`, user: BEN }, 3 )
        world.send( { kind: `close`, babysit_id: `ada-1`, epoch: `e2`, user: ADA }, 4 )
        await world.settle()

        for( const n of [ 1, 2, 3 ] ) expect( world.receipt( n ) ).toMatchObject( { state: `failed`, message: `That belongs to someone else` } )
        expect( world.receipt( 4 ) ).toMatchObject( { state: `done`, user: ADA } )
        // The child learns the requester (BABYSIT_WEB_USER in production)
        expect( world.ops ).toEqual( [ expect.objectContaining( { kind: `close`, babysit_id: `ada-1`, user: ADA } ) ] )
    } )

    it( `lets the admin act on anything; a missing user is the admin`, async () => {
        const world = make_world( { records } )
        world.live_state( `ada-1`, `e2` )
        world.live_state( `admin-1`, `e1` )
        world.send( { kind: `close`, babysit_id: `ada-1`, epoch: `e2`, user: `admin` }, 1 )
        world.send( { kind: `close`, babysit_id: `admin-1`, epoch: `e1` }, 2 )
        await world.settle()

        expect( world.receipt( 1 ).state ).toBe( `done` )
        expect( world.receipt( 2 ).state ).toBe( `done` )
        expect( world.ops.map( op => op.user ) ).toEqual( [ `admin`, `admin` ] )
        // Results name who asked, so the web can show each person their own
        expect( world.results.results.map( result => result.user ).sort() ).toEqual( [ `admin`, `admin` ] )
    } )

    it( `keeps admin kinds from colleagues and refuses unknown or disabled accounts`, async () => {
        const world = make_world( { records } )
        world.live_state( `ada-1`, `e2` )
        write_users( users => users.map( user => user.id === BEN ? { ...user, disabled: true } : user ), { path: world.users_file, lock_dir: world.users_lock_dir } )

        world.send( { kind: `account`, babysit_id: `ada-1`, epoch: `e2`, account: `work`, user: ADA }, 1 )
        world.send( { kind: `prefs`, patch: { pins: [ `x` ] }, user: `u_0000000000ff` }, 2 )
        world.send( { kind: `prefs`, patch: { pins: [ `x` ] }, user: BEN }, 3 )
        world.send( { kind: `user_disable`, id: BEN, disabled: false, user: ADA }, 4 )
        await world.settle()

        expect( world.receipt( 1 ).message ).toBe( `Only the admin can do that` )
        expect( world.receipt( 2 ).message ).toContain( `Unknown account` )
        expect( world.receipt( 3 ).message ).toContain( `disabled` )
        expect( world.receipt( 4 ).message ).toBe( `Only the admin can do that` )
        expect( world.ops ).toEqual( [] )
    } )

    it( `refuses a colleague's launch early outside their folders, for new projects and admin-only powers`, async () => {
        const world = make_world()
        const key = path => repo_key_for( path )

        world.send( { kind: `launch`, agent: `claude`, repo_key: key( world.other ), user: ADA }, 1 )
        world.send( { kind: `launch`, agent: `claude`, project: `fresh`, root: world.root, user: ADA }, 2 )
        world.send( { kind: `launch`, agent: `claude`, repo_key: key( world.repo ), docker: true, user: ADA }, 3 )
        world.send( { kind: `launch`, agent: `claude`, repo_key: key( world.repo ), message: `Hi`, user: ADA }, 4 )
        await world.settle()

        expect( world.receipt( 1 ).message ).toBe( `No grant for this folder` )
        expect( world.receipt( 2 ).message ).toBe( `Only the admin can create new projects` )
        expect( existsSync( join( world.root, `fresh` ) ) ).toBe( false )
        expect( world.receipt( 3 ).message ).toBe( `Docker access is admin only` )
        expect( world.receipt( 4 ).state ).toBe( `done` )
        expect( world.ops ).toEqual( [ expect.objectContaining( { kind: `launch`, workspace: world.repo, user: ADA } ) ] )
        // The new thread is hers before its first launch record exists
        expect( read_thread_meta( `20261220-120000-aaaaaaaaaaaa`, { root: world.threads_root } ).owner ).toBe( ADA )
    } )

    it( `applies the session cap with the shared counter: running launches only`, async () => {
        const world = make_world( { users: [ { id: ADA, name: `Ada`, grants: { folders: [], session_cap: 1 } } ] } )
        write_users( users => users.map( user => ( { ...user, grants: { ...user.grants, folders: [ world.repo ] } } ) ), { path: world.users_file, lock_dir: world.users_lock_dir } )
        // Open per its record, tmux gone: does not count (start.js would not count it either)
        world.sessions.push( { babysit_id: `ada-dead`, owner: ADA, expected_open: true, tmux_session: `t-dead` } )
        world.send( { kind: `launch`, agent: `claude`, repo_key: repo_key_for( world.repo ), user: ADA }, 1 )
        await world.settle()
        expect( world.receipt( 1 ).state ).toBe( `done` )

        world.live.add( `t-dead` )
        world.send( { kind: `launch`, agent: `claude`, repo_key: repo_key_for( world.repo ), user: ADA }, 2 )
        await world.settle()
        expect( world.receipt( 2 ).message ).toContain( `limit of 1` )
    } )

    it( `refuses a restart or fork onto a login she doesn't hold, before any close is spawned`, async () => {
        const world = make_world()
        // Ada had adb when she launched; the admin revoked it since. That grant check
        // runs in the op child (restart_session, tests/restart.test.js), not here
        world.sessions.push( { babysit_id: `ada-1`, agent: `claude`, original_pwd: world.repo, tmux_session: `t-ada`, owner: ADA, modifiers: [ `yolo`, `adb` ], agent_session_id: `conv` } )
        world.live_state( `ada-1`, `e1` )

        world.send( { kind: `restart`, babysit_id: `ada-1`, epoch: `e1`, account: `work`, adb: false, user: ADA }, 1 )
        world.send( { kind: `fork`, babysit_id: `ada-1`, epoch: `e1`, agent: `claude`, account: `work`, user: ADA }, 2 )
        await world.settle()

        expect( world.receipt( 1 ) ).toMatchObject( { state: `failed`, message: `No grant for the work login` } )
        expect( world.receipt( 2 ) ).toMatchObject( { state: `failed`, message: `No grant for the work login` } )
        expect( world.ops ).toEqual( [] )

        // A login she holds goes to the op child, sheet picks and all
        save_account( `mine`, `sk-ant-oat01-${ `a`.repeat( 80 ) }`, { path: user_accounts_path( ADA, world.users_root ) } )
        world.send( { kind: `restart`, babysit_id: `ada-1`, epoch: `e1`, adb: false, account: `mine`, user: ADA }, 3 )
        await world.settle()
        expect( world.receipt( 3 ).state ).toBe( `done` )
        expect( world.ops ).toEqual( [ expect.objectContaining( { kind: `restart`, babysit_id: `ada-1`, account: `mine`, options: { adb: false } } ) ] )
    } )

    it( `checks asks, artifacts and public links by their owner`, async () => {
        const world = make_world( { records } )
        const ask = add_ask( { repo: `/x`, thread_id: `ada-1`, babysit_id: `ada-1`, agent: `claude`, text: `Merge?`, owner: ADA }, { root: world.asks_root } )
        const legacy = add_ask( { repo: `/x`, thread_id: `admin-1`, babysit_id: `admin-1`, agent: `claude`, text: `Ship?` }, { root: world.asks_root } )
        mutate_artifact_index( document => {
            document.artifacts.push( { id: `a`.repeat( 32 ), thread_id: `admin-1`, created_at: `2026-12-20T00:00:00Z`, files: [], bytes: 0 } )
            document.public.push( { public_id: `b`.repeat( 32 ), artifact_id: `a`.repeat( 32 ), thread_id: `admin-1`, expires_at: `2099-01-01T00:00:00Z` } )
        }, { root: world.artifacts_root } )

        world.send( { kind: `ask`, ask_id: ask.id, op: `respond`, text: `Yes`, user: BEN }, 1 )
        world.send( { kind: `ask`, ask_id: legacy.id, op: `dismiss`, user: ADA }, 2 )
        world.send( { kind: `ask`, ask_id: ask.id, op: `respond`, text: `Yes`, user: ADA }, 3 )
        world.send( { kind: `artifact`, artifact_id: `a`.repeat( 32 ), op: `delete`, user: ADA }, 4 )
        world.send( { kind: `public_link`, public_id: `b`.repeat( 32 ), op: `revoke`, user: ADA }, 5 )
        world.send( { kind: `public_link`, public_id: `b`.repeat( 32 ), op: `protect`, lock: `scrypt1:${ `0`.repeat( 32 ) }:${ `0`.repeat( 64 ) }`, user: ADA }, 6 )
        await world.settle()

        expect( world.receipt( 1 ).message ).toBe( `That belongs to someone else` )
        expect( world.receipt( 2 ).message ).toBe( `That belongs to someone else` )
        expect( world.receipt( 3 ).state ).toBe( `done` )
        expect( world.receipt( 4 ).message ).toBe( `That belongs to someone else` )
        expect( world.receipt( 5 ).message ).toBe( `That belongs to someone else` )
        expect( world.receipt( 6 ).message ).toBe( `That belongs to someone else` )
        expect( read_artifact_index( { root: world.artifacts_root } ).public[0] ).not.toHaveProperty( `lock` )
        const stored = read_asks( repo_key_for( `/x` ), { root: world.asks_root } ).asks
        expect( stored.find( entry => entry.id === ask.id ).status ).toBe( `resolved` )
        expect( stored.find( entry => entry.id === legacy.id ).status ).toBe( `open` )
    } )

    it( `runs a colleague's scheduled wake as them, so a disabled colleague's wake is refused`, async () => {
        const world = make_world( { records: [ { babysit_id: `ada-1`, agent: `claude`, original_pwd: `/x`, owner: ADA } ] } )
        archive_thread( `ada-1`, { root: world.threads_root } )
        schedule_wake( `ada-1`, `2020-01-01T00:00:00Z`, { root: world.threads_root } )
        write_users( users => users.map( user => ( { ...user, disabled: true } ) ), { path: world.users_file, lock_dir: world.users_lock_dir } )
        await world.settle()

        expect( world.results.results ).toEqual( [ expect.objectContaining( { kind: `wake`, user: ADA, state: `failed`, message: `This account is disabled` } ) ] )
        expect( world.ops ).toEqual( [] )
    } )

} )

// ── Per-user prefs ──────────────────────────────────────────────────

describe( `per-user prefs`, () => {

    it( `writes each requester's own prefs file and publishes prefs-<id>`, async () => {
        const world = make_world( { records: [ { babysit_id: `ada-1`, agent: `claude`, original_pwd: `/x`, owner: ADA } ] } )
        world.send( { kind: `prefs`, patch: { pins: [ `admin-pin` ] } }, 1 )
        world.send( { kind: `prefs`, patch: { pins: [ `ada-pin` ] }, user: ADA }, 2 )
        world.send( { kind: `notify`, thread_id: `ada-1`, level: `turn`, user: ADA }, 3 )
        await world.settle()

        const ada_path = prefs_path_for( ADA, { root: world.users_root } )
        expect( read_prefs( { path: world.prefs_path } ).pins ).toEqual( [ `admin-pin` ] )
        expect( read_prefs( { path: ada_path } ) ).toMatchObject( { pins: [ `ada-pin` ], notify: { 'ada-1': `turn` } } )
        expect( read_prefs( { path: world.prefs_path } ).notify ).toEqual( {} )

        const files = {}
        const publisher = create_publisher( {
            bridge_dir: world.bridge, prefs_path: world.prefs_path, users_root: world.users_root,
            users: () => read_users( { path: world.users_file } ),
            asks_root: world.asks_root, threads_root: world.threads_root, artifacts_root: world.artifacts_root, files_root: join( world.base, `files` ),
            publish: ( name, body ) => files[ name ] = body,
            publish_thread_fn: () => {},
        } )
        await publisher.publish_all()
        expect( files.prefs.pins ).toEqual( [ `admin-pin` ] )
        expect( files[ `prefs-${ ADA }` ].pins ).toEqual( [ `ada-pin` ] )
        expect( files[ `prefs-${ BEN }` ].pins ).toEqual( [] )
    } )

    it( `file limits are the admin's: a colleague can't change them, and gets the admin's published`, async () => {
        const world = make_world()
        world.send( { kind: `prefs`, patch: { files: { max_mb: 20 } } }, 1 )
        world.send( { kind: `prefs`, patch: { files: { max_mb: 900 } }, user: ADA }, 2 )
        await world.settle()
        expect( world.receipt( 1 ).state ).toBe( `done` )
        expect( world.receipt( 2 ) ).toMatchObject( { state: `failed`, message: `Only the admin can change file limits` } )

        const files = {}
        await create_publisher( {
            bridge_dir: world.bridge, prefs_path: world.prefs_path, users_root: world.users_root,
            users: () => read_users( { path: world.users_file } ),
            asks_root: world.asks_root, threads_root: world.threads_root, artifacts_root: world.artifacts_root, files_root: join( world.base, `files` ),
            publish: ( name, body ) => files[ name ] = body,
            publish_thread_fn: () => {},
        } ).publish_all()
        expect( files[ `prefs-${ ADA }` ].files ).toEqual( files.prefs.files )
        expect( files.prefs.files.max_mb ).toBe( 20 )
    } )

    it( `publishes colleague prefs under kind prefs with the user id`, () => {
        const bridge = join( make_directory(), `bridge` )
        initialize_web_bridge( { directory: bridge } )
        const path = publish_host_file( `prefs-${ ADA }`, { pins: [] }, { directory: bridge } )
        expect( JSON.parse( readFileSync( path, `utf8` ) ) ).toMatchObject( { kind: `prefs`, user: ADA, pins: [] } )
        expect( () => publish_host_file( `prefs-nobody`, {}, { directory: bridge } ) ).toThrow( `Unknown host file` )
    } )

} )

// ── Asks ────────────────────────────────────────────────────────────

describe( `ask redelivery ownership`, () => {

    it( `never hands an answer to another owner's thread`, () => {
        const root = make_directory()
        const ask = add_ask( { repo: `/r`, thread_id: `gone`, babysit_id: `gone`, agent: `claude`, text: `Q`, owner: ADA }, { root } )
        respond_ask( repo_key_for( `/r` ), ask.id, `A`, { root } )
        const live_threads = new Set( [ `ben-1`, `ada-2` ] )

        // Ben's and the admin's live threads in the same repo may not take it
        expect( claim_deliveries( repo_key_for( `/r` ), `ben-1`, { live_threads, owner: BEN, root } ) ).toEqual( [] )
        expect( claim_deliveries( repo_key_for( `/r` ), `admin-1`, { live_threads, root } ) ).toEqual( [] )
        // Another of Ada's threads may
        expect( claim_deliveries( repo_key_for( `/r` ), `ada-2`, { live_threads, owner: ADA, root } ).map( entry => entry.id ) ).toEqual( [ ask.id ] )
    } )

    it( `keeps the admin's legacy asks redeliverable to admin threads`, () => {
        const root = make_directory()
        const ask = add_ask( { repo: `/r`, thread_id: `gone`, babysit_id: `gone`, agent: `claude`, text: `Q` }, { root } )
        expect( ask.owner ).toBeUndefined()
        respond_ask( repo_key_for( `/r` ), ask.id, `A`, { root } )
        expect( claim_deliveries( repo_key_for( `/r` ), `ada-1`, { live_threads: new Set(), owner: ADA, root } ) ).toEqual( [] )
        expect( claim_deliveries( repo_key_for( `/r` ), `admin-1`, { live_threads: new Set(), owner: `admin`, root } ) ).toHaveLength( 1 )
    } )

} )

// ── User kinds ──────────────────────────────────────────────────────

describe( `user kinds`, () => {

    it( `publishes every user kind in host_kinds`, () => {
        for( const kind of USER_KINDS ) expect( HOST_KINDS ).toContain( kind )
    } )

    it( `user_save creates a colleague with an invite that user_accept redeems`, async () => {
        const world = make_world( { users: [] } )
        world.send( { kind: `user_save`, profile: { name: `Cy`, git_email: `cy@x`, grants: { folders: [ world.repo ], devices: [ `adb` ] } } }, 1 )
        await world.settle()

        const created = world.receipt( 1 )
        expect( created ).toMatchObject( { state: `done`, message: `Invited Cy` } )
        expect( created.ref.invite_url_path ).toMatch( /^\/invite#[\w-]{32}$/ )
        const [ user ] = read_users( { path: world.users_file } )
        expect( user ).toMatchObject( { id: created.ref.id, name: `Cy`, git_email: `cy@x`, token_sha256: null } )
        expect( user.grants ).toEqual( normalize_grants( { folders: [ world.repo ], devices: [ `adb` ] } ) )

        const invite = created.ref.invite_url_path.slice( `/invite#`.length )
        world.send( { kind: `user_accept`, invite_sha256: hash_web_token( invite ), token_sha256: hash_web_token( `tok` ) }, 2 )
        await world.settle()
        expect( world.receipt( 2 ) ).toMatchObject( { state: `done`, message: `Welcome, Cy` } )
        expect( read_users( { path: world.users_file } )[0].token_sha256 ).toBe( hash_web_token( `tok` ) )
    } )

    it( `user_save with a new invite revokes the colleague's current key`, async () => {
        const world = make_world()
        write_users( users => users.map( user => user.id === ADA ? { ...user, token_sha256: hash_web_token( `leaked` ) } : user ), { path: world.users_file, lock_dir: world.users_lock_dir } )
        world.send( { kind: `user_save`, profile: { id: ADA, name: `Ada Lovelace`, grants: { folders: [ world.repo ] } } }, 1 )
        await world.settle()
        // A plain edit keeps the key
        expect( read_users( { path: world.users_file } ).find( user => user.id === ADA ).token_sha256 ).toBe( hash_web_token( `leaked` ) )

        world.send( { kind: `user_save`, profile: { id: ADA, name: `Ada Lovelace`, grants: { folders: [ world.repo ] } }, invite: true }, 2 )
        await world.settle()
        expect( world.receipt( 2 ).ref.invite_url_path ).toMatch( /^\/invite#/ )
        const ada = read_users( { path: world.users_file } ).find( user => user.id === ADA )
        expect( ada.token_sha256 ).toBeNull()
        expect( ada.invite_sha256 ).toMatch( /^[a-f0-9]{64}$/ )
    } )

    it( `user_save edits grants and refuses folders outside the roots, links and guarded paths`, async () => {
        const world = make_world()
        mkdirSync( join( world.base, `elsewhere` ) )
        world.send( { kind: `user_save`, profile: { id: ADA, name: `Ada`, grants: { folders: [ world.other ] } } }, 1 )
        world.send( { kind: `user_save`, profile: { id: ADA, name: `Ada`, grants: { folders: [ join( world.base, `elsewhere` ) ] } } }, 2 )
        world.send( { kind: `user_save`, profile: { id: `u_0000000000ff`, name: `Nobody` } }, 3 )
        await world.settle()

        expect( world.receipt( 1 ) ).toMatchObject( { state: `done`, message: `Saved Ada` } )
        expect( world.receipt( 1 ).ref.invite_url_path ).toBeUndefined()
        expect( read_users( { path: world.users_file } ).find( user => user.id === ADA ).grants.folders ).toEqual( [ world.other ] )
        expect( world.receipt( 2 ).message ).toContain( `outside the web roots` )
        expect( world.receipt( 3 ).message ).toBe( `Unknown colleague` )

        const roots = [ world.root ]
        const { symlinkSync } = await import( 'fs' )
        symlinkSync( world.repo, join( world.root, `link` ) )
        expect( grant_problem( normalize_grants( { folders: [ join( world.root, `link` ) ] } ), { roots, guarded: [] } ) ).toContain( `real path` )
        expect( grant_problem( normalize_grants( { folders: [ world.root ] } ), { roots, guarded: [ join( world.repo, `.agents` ) ] } ) ).toContain( `overlaps` )
        expect( grant_problem( normalize_grants( { folders: [ world.repo ] } ), { roots, guarded: [ world.root ] } ) ).toContain( `overlaps` )
        expect( grant_problem( normalize_grants( { folders: [ world.repo ], devices: [ `toaster` ] } ), { roots, guarded: [] } ) ).toContain( `toaster` )
        expect( grant_problem( normalize_grants( { folders: [ world.repo ] } ), { roots, guarded: [] } ) ).toBeNull()
    } )

    it( `user_save edit without grants keeps the current ones`, async () => {
        const world = make_world()
        write_users( users => users.map( user => user.id === ADA ? { ...user, grants: { folders: [ world.repo ], devices: [ `adb` ], session_cap: 2 } } : user ), { path: world.users_file, lock_dir: world.users_lock_dir } )
        world.send( { kind: `user_save`, profile: { id: ADA, name: `Ada L`, git_email: `ada@x` } }, 1 )
        await world.settle()
        expect( world.receipt( 1 ) ).toMatchObject( { state: `done`, message: `Saved Ada L` } )
        const ada = read_users( { path: world.users_file } ).find( user => user.id === ADA )
        expect( ada ).toMatchObject( { name: `Ada L`, git_email: `ada@x` } )
        expect( ada.grants ).toEqual( normalize_grants( { folders: [ world.repo ], devices: [ `adb` ], session_cap: 2 } ) )
    } )

    it( `user_save applies the CLI's checks too: name clash, email, unknown mount or login, claude`, async () => {
        const world = make_world()
        world.send( { kind: `user_save`, profile: { name: `ben` } }, 1 )
        world.send( { kind: `user_save`, profile: { id: ADA, name: `Ada`, git_email: `nope` } }, 2 )
        world.send( { kind: `user_save`, profile: { id: ADA, name: `Ada`, grants: { folders: [ world.repo ], logins: [ `claude` ] } } }, 3 )
        await world.settle()
        expect( world.receipt( 1 ).message ).toBe( `${ BEN } is already named Ben; pick another name` )
        expect( world.receipt( 2 ).message ).toContain( `does not look like an email` )
        expect( world.receipt( 3 ).message ).toContain( `claude is not a login` )

        const roots = [ world.root ]
        expect( grant_problem( normalize_grants( { mounts: [ { name: `share` } ] } ), { roots, guarded: [], mounts: [] } ) ).toContain( `Unknown mount share` )
        expect( grant_problem( normalize_grants( { logins: [ `home` ] } ), { roots, guarded: [], logins: [ `default` ] } ) ).toContain( `Unknown login home` )
        expect( grant_problem( normalize_grants( { mounts: [ { name: `share` } ], logins: [ `default` ] } ), { roots, guarded: [], mounts: [ `share` ], logins: [ `default` ] } ) ).toBeNull()
    } )

    it( `user_disable flags the colleague, freezes their live sessions, pauses queues and clears wakes`, async () => {
        const world = make_world( { records: [
            { babysit_id: `ada-1`, agent: `claude`, original_pwd: `/x`, tmux_session: `t-ada`, owner: ADA },
            { babysit_id: `ada-old`, agent: `claude`, original_pwd: `/x`, tmux_session: `t-old`, owner: ADA },
            { babysit_id: `ben-1`, agent: `claude`, original_pwd: `/x`, tmux_session: `t-ben`, owner: BEN },
        ] } )
        world.live.add( `t-ada` )
        world.live.add( `t-ben` )
        world.live_state( `ada-1`, `e1` )
        world.live_state( `ben-1`, `e3` )
        mutate_queue( `ada-1`, queue => queue, { root: world.threads_root } )
        archive_thread( `ada-old`, { root: world.threads_root } )
        schedule_wake( `ada-old`, `2099-01-01T00:00:00Z`, { root: world.threads_root } )

        world.send( { kind: `user_disable`, id: ADA, disabled: true }, 1 )
        await world.settle()

        expect( world.receipt( 1 ) ).toMatchObject( { state: `done`, message: `Disabled Ada Lovelace; freezing 1 running session` } )
        expect( read_users( { path: world.users_file } ).find( user => user.id === ADA ).disabled ).toBe( true )
        expect( world.ops ).toEqual( [ expect.objectContaining( { kind: `freeze`, babysit_id: `ada-1`, epoch: `e1`, unfreeze: false } ) ] )
        expect( read_queue( `ada-1`, { root: world.threads_root } ).paused ).toBe( true )
        expect( read_archived( `ada-old`, { root: world.threads_root } ).wake_at ).toBeNull()

        world.send( { kind: `user_disable`, id: ADA, disabled: false }, 2 )
        await world.settle()
        expect( world.receipt( 2 ).message ).toBe( `Enabled Ada Lovelace` )
        expect( world.ops ).toHaveLength( 1 )
    } )

    it( `freezes a colleague's running launch that has no monitor epoch yet`, async () => {
        const world = make_world( { records: [ { babysit_id: `ada-new`, agent: `claude`, original_pwd: `/x`, tmux_session: `t-new`, owner: ADA, expected_open: true } ] } )
        world.live.add( `t-new` )
        world.send( { kind: `user_disable`, id: ADA, disabled: true }, 1 )
        await world.settle()
        expect( world.receipt( 1 ).message ).toBe( `Disabled Ada Lovelace; freezing 1 running session` )
        // Fenced on the null epoch: the freeze still applies while none is published
        expect( world.ops ).toEqual( [ expect.objectContaining( { kind: `freeze`, babysit_id: `ada-new`, epoch: null } ) ] )
        // ...which the op's fence accepts while no epoch is published
        const load = id => world.sessions.find( session => session.babysit_id === id )
        expect( assert_live_launch( { babysit_id: `ada-new`, epoch: null }, { load, bridge_dir: world.bridge } ).babysit_id ).toBe( `ada-new` )
    } )

    it( `ready flags the owner's clone; others are refused`, async () => {
        const world = make_world( { records: [
            { babysit_id: `ada-1`, agent: `claude`, original_pwd: `/x`, owner: ADA, clone_path: `/clones/ada-1` },
            { babysit_id: `ada-2`, agent: `claude`, original_pwd: `/x`, owner: ADA },
        ] } )
        world.send( { kind: `ready`, babysit_id: `ada-1`, ready: true, user: BEN }, 1 )
        world.send( { kind: `ready`, babysit_id: `ada-1`, ready: true, user: ADA }, 2 )
        world.send( { kind: `ready`, babysit_id: `ada-2`, ready: true, user: ADA }, 3 )
        await world.settle()

        expect( world.receipt( 1 ).message ).toBe( `That belongs to someone else` )
        expect( world.receipt( 2 ) ).toMatchObject( { state: `done`, message: `Marked ready to merge` } )
        expect( world.receipt( 3 ).message ).toContain( `clone` )
        expect( world.updates ).toEqual( [ { id: `ada-1`, fields: { ready_to_merge: true } } ] )
    } )

    it( `login_add saves the admin's to the host registry and a colleague's to their own, never echoing the token`, async () => {
        const world = make_world()
        const token = `sk-ant-oat01-${ `s`.repeat( 40 ) }`
        world.send( { kind: `login_add`, name: `work`, token, host: true }, 1 )
        world.send( { kind: `login_add`, name: `mine`, token, user: ADA }, 2 )
        world.send( { kind: `login_add`, name: `sneaky`, token, host: true, user: ADA }, 3 )
        await world.settle()

        expect( world.receipt( 1 ).message ).toBe( `Added host login work` )
        expect( world.receipt( 2 ).message ).toBe( `Added your login mine` )
        expect( world.receipt( 3 ).message ).toBe( `Only the admin can add host logins` )
        expect( read_account_registry( { path: world.accounts_path } ).accounts.work.token ).toBe( token )
        expect( read_account_registry( { path: user_accounts_path( ADA, world.users_root ) } ).accounts.mine.token ).toBe( token )
        expect( read_account_registry( { path: world.accounts_path } ).accounts.mine ).toBeUndefined()

        // Nowhere the web reads, nor in the dispatcher's own files, does the token appear
        const everything = [ JSON.stringify( world.results ), ...readdirSync( join( world.host_root, `receipts` ) ).filter( name => name.endsWith( `.json` ) ).map( name => readFileSync( join( world.host_root, `receipts`, name ), `utf8` ) ) ]
        for( const text of everything ) expect( text ).not.toContain( token )
    } )

    it( `subscriptions and sign-ins are the admin's; the link comes back in the receipt, the code never does`, async () => {
        const world = make_world()
        world.send( { kind: `subscription`, op: `order`, agent: `codex`, names: [ `work`, `default` ] }, 1 )
        world.send( { kind: `subscription`, op: `pause`, agent: `codex`, name: `work`, user: ADA }, 2 )
        world.send( { kind: `signin`, op: `start`, agent: `codex`, name: `work` }, 3 )
        world.send( { kind: `signin`, op: `start`, agent: `codex`, name: `mine`, user: ADA }, 4 )
        world.send( { kind: `signin`, op: `check`, id: `0123456789abcdef` }, 5 )
        world.send( { kind: `signin`, op: `code`, id: `0123456789abcdef`, code: `one-time-secret` }, 6 )
        await world.settle()

        expect( world.receipt( 1 ) ).toMatchObject( { state: `done`, message: `Order saved` } )
        expect( world.subscription_changes ).toHaveLength( 1 )
        for( const refused of [ 2, 4 ] ) expect( world.receipt( refused ).message ).toBe( `Only the admin can do that` )
        expect( world.receipt( 3 ).ref ).toEqual( { id: `0123456789abcdef`, url: `https://auth.openai.com/codex/device`, code: `AAAA-BBBBB`, needs_code: false } )
        expect( world.receipt( 5 ).ref ).toEqual( { state: `waiting`, message: `` } )
        expect( world.receipt( 6 ) ).toMatchObject( { state: `done`, message: `Added work` } )
        const receipts = readdirSync( join( world.host_root, `receipts` ) ).filter( name => name.endsWith( `.json` ) ).map( name => readFileSync( join( world.host_root, `receipts`, name ), `utf8` ) )
        for( const text of receipts ) expect( text ).not.toContain( `one-time-secret` )
    } )

    it( `removing a Claude subscription takes it from the colleagues who had it`, async () => {
        const world = make_world( { users: [ { id: ADA, name: `Ada Lovelace`, grants: { folders: [], logins: [ `work`, `codex` ] } } ] } )
        world.send( { kind: `subscription`, op: `remove`, agent: `claude`, name: `work` }, 1 )
        await world.settle()
        expect( world.receipt( 1 ).state ).toBe( `done` )
        expect( read_users( { path: world.users_file } )[ 0 ].grants.logins ).toEqual( [ `codex` ] )
    } )

    it( `a Codex subscription a running thread uses can't be removed; Claude's can`, async () => {
        const world = make_world( { records: [ { babysit_id: `a`, agent: `codex`, tmux_session: `a`, logins: { codex: `work` } }, { babysit_id: `b`, agent: `claude`, tmux_session: `b`, logins: { codex: `spare` } } ] } )
        world.live.add( `a` ).add( `b` )
        world.send( { kind: `subscription`, op: `remove`, agent: `codex`, name: `work` }, 1 )
        world.send( { kind: `subscription`, op: `remove`, agent: `codex`, name: `spare` }, 2 )
        world.send( { kind: `subscription`, op: `remove`, agent: `claude`, name: `work` }, 3 )
        await world.settle()
        expect( world.receipt( 1 ).message ).toBe( `1 running thread uses work. Close it first, or pause work` )
        expect( world.subscription_changes.map( ( { agent, name } ) => `${ agent } ${ name }` ).sort() ).toEqual( [ `claude work`, `codex spare` ] )
    } )

    it( `update: only the admin updates the host, and hears when it did not start`, async () => {
        const world = make_world()
        world.send( { kind: `update` }, 1 )
        world.send( { kind: `update`, user: ADA }, 2 )
        await world.settle()
        expect( world.receipt( 1 ) ).toMatchObject( { state: `done`, message: `Updating…` } )
        expect( world.receipt( 2 ) ).toMatchObject( { state: `failed`, message: `Only the admin can do that` } )
        expect( world.updates_started ).toBe( 1 )

        world.update_problem = `The update did not start`
        world.send( { kind: `update` }, 3 )
        await world.settle()
        expect( world.receipt( 3 ) ).toMatchObject( { state: `failed`, message: `The update did not start` } )
    } )

    it( `count_usage: anyone may have usage counted again`, async () => {
        const world = make_world()
        world.send( { kind: `count_usage` }, 1 )
        world.send( { kind: `count_usage`, user: ADA }, 2 )
        await world.settle()
        for( const n of [ 1, 2 ] ) expect( world.receipt( n ) ).toMatchObject( { state: `done`, message: `Counted` } )
        expect( world.recounts ).toBe( 2 )
    } )

    it( `logo: only the admin changes a project's logo`, async () => {
        const world = make_world()
        world.send( { kind: `logo`, op: `letter`, repo_key: `app` }, 1 )
        world.send( { kind: `logo`, op: `off`, user: ADA }, 2 )
        await world.settle()
        expect( world.receipt( 1 ) ).toMatchObject( { state: `done`, message: `Changed` } )
        expect( world.receipt( 2 ).message ).toBe( `Only the admin can do that` )
        expect( world.logo_changes ).toMatchObject( [ { op: `letter`, repo_key: `app` } ] )
        expect( world.fleet_published ).toBe( 1 )
    } )

    it( `prompt: only the admin replaces or resets a bundled prompt, published with the receipt`, async () => {
        const world = make_world()
        world.send( { kind: `prompt`, key: `loop`, value: `Go on` }, 1 )
        world.send( { kind: `prompt`, key: `loop`, value: `Mine`, user: ADA }, 2 )
        await world.settle()
        expect( world.receipt( 1 ) ).toMatchObject( { state: `done`, message: `Saved Loop` } )
        expect( world.receipt( 2 ).message ).toBe( `Only the admin can do that` )
        expect( JSON.parse( readFileSync( world.prompts_file, `utf8` ) ).values ).toEqual( { loop: `Go on` } )
        expect( world.fleet_published ).toBe( 1 )
        world.send( { kind: `prompt`, key: `all` }, 3 )
        await world.settle()
        expect( JSON.parse( readFileSync( world.prompts_file, `utf8` ) ).values ).toEqual( {} )
    } )

    it( `setting: only the admin saves or clears a Babysit setting, never echoing the value`, async () => {
        const world = make_world()
        const key = `aa-secret-${ `k`.repeat( 24 ) }`
        world.send( { kind: `setting`, name: `ARTIFICIAL_ANALYSIS_API_KEY`, value: key }, 1 )
        world.send( { kind: `setting`, name: `ARTIFICIAL_ANALYSIS_API_KEY`, value: `colleague-key`, user: ADA }, 2 )
        await world.settle()

        expect( world.receipt( 1 ).message ).toBe( `Saved Artificial Analysis API key; new sessions get it` )
        expect( world.receipt( 2 ).message ).toBe( `Only the admin can do that` )
        expect( read_settings( { path: world.settings_file } ) ).toEqual( { ARTIFICIAL_ANALYSIS_API_KEY: key } )
        // The dispatcher's own environment follows, so the children it spawns get it
        expect( world.settings_env.ARTIFICIAL_ANALYSIS_API_KEY ).toBe( key )

        const everything = [ JSON.stringify( world.results ), ...readdirSync( join( world.host_root, `receipts` ) ).filter( name => name.endsWith( `.json` ) ).map( name => readFileSync( join( world.host_root, `receipts`, name ), `utf8` ) ) ]
        for( const text of everything ) expect( text ).not.toContain( key )

        world.send( { kind: `setting`, name: `ARTIFICIAL_ANALYSIS_API_KEY` }, 3 )
        await world.settle()
        expect( world.receipt( 3 ).message ).toBe( `Cleared Artificial Analysis API key; new sessions fall back to ~/.babysitrc` )
        // The pane sees each change with its receipt, not a publish pass later
        expect( world.fleet_published ).toBe( 2 )
        expect( read_settings( { path: world.settings_file } ) ).toEqual( {} )
        expect( world.settings_env.ARTIFICIAL_ANALYSIS_API_KEY ).toBeUndefined()
    } )

} )

// ── Merge-back ──────────────────────────────────────────────────────

describe( `merge_branch`, () => {

    const git = ( cwd, ...args ) => execFileSync( `git`, args, { cwd, encoding: `utf8`, env: { ...process.env, GIT_AUTHOR_NAME: `T`, GIT_AUTHOR_EMAIL: `t@x`, GIT_COMMITTER_NAME: `T`, GIT_COMMITTER_EMAIL: `t@x` } } ).trim()

    const make_repos = base => {
        const source = join( base, `code`, `app` )
        mkdirSync( source, { recursive: true } )
        git( source, `init`, `-q`, `-b`, `main` )
        writeFileSync( join( source, `README.md` ), `hello\n` )
        git( source, `add`, `.` )
        git( source, `commit`, `-qm`, `first` )
        // Uncommitted admin work in the source must survive untouched
        writeFileSync( join( source, `README.md` ), `hello, admin edits\n` )

        const clone = join( base, `clones`, `ada-1` )
        execFileSync( `git`, [ `clone`, `-q`, source, clone ] )
        git( clone, `checkout`, `-qb`, `feature/parser` )
        writeFileSync( join( clone, `parser.js` ), `export {}\n` )
        git( clone, `add`, `.` )
        git( clone, `commit`, `-qm`, `parser` )

        // A planted trap in the agent-writable clone config
        const marker = join( base, `trap-ran` )
        const trap = join( base, `trap.sh` )
        writeFileSync( trap, `#!/bin/sh\ntouch ${ marker }\n` )
        chmodSync( trap, 0o755 )
        git( clone, `config`, `core.fsmonitor`, trap )
        return { source, clone, marker }
    }

    it( `fetches the clone's branch into users/<name>-<id tail>/<branch> without touching the source tree`, async () => {
        const base = make_directory()
        const { source, clone, marker } = make_repos( base )
        const head_before = git( source, `rev-parse`, `HEAD` )
        const status_before = git( source, `status`, `--porcelain` )

        const result = await merge_branch_into_source( { clone, source, namespace: user_namespace( ADA, { name: `Ada Lovelace` } ) } )

        expect( result.ref ).toBe( `refs/heads/users/ada-lovelace-00000a/feature/parser` )
        expect( git( source, `rev-parse`, result.ref ) ).toBe( git( clone, `rev-parse`, `HEAD` ) )
        expect( git( source, `rev-parse`, `HEAD` ) ).toBe( head_before )
        expect( git( source, `branch`, `--show-current` ) ).toBe( `main` )
        expect( git( source, `status`, `--porcelain` ) ).toBe( status_before )
        expect( readFileSync( join( source, `README.md` ), `utf8` ) ).toBe( `hello, admin edits\n` )
        expect( existsSync( join( source, `parser.js` ) ) ).toBe( false )
        expect( existsSync( marker ) ).toBe( false )
        // The admin's FETCH_HEAD is left alone
        expect( existsSync( join( source, `.git`, `FETCH_HEAD` ) ) ).toBe( false )
    } )

    it( `runs as an admin-only kind and names the ref in the result`, async () => {
        const world = make_world()
        const { source, clone, marker } = make_repos( world.base )
        world.sessions.push( { babysit_id: `ada-1`, agent: `claude`, original_pwd: source, clone_path: clone, owner: ADA } )

        world.send( { kind: `merge_branch`, babysit_id: `ada-1`, user: ADA }, 1 )
        world.send( { kind: `merge_branch`, babysit_id: `ada-1` }, 2 )
        await world.settle()

        expect( world.receipt( 1 ).message ).toBe( `Only the admin can do that` )
        expect( world.receipt( 2 ) ).toMatchObject( { state: `done`, ref: { babysit_id: `ada-1`, ref: `refs/heads/users/ada-lovelace-00000a/feature/parser`, branch: `users/ada-lovelace-00000a/feature/parser` } } )
        expect( world.receipt( 2 ).message ).toContain( `refs/heads/users/ada-lovelace-00000a/feature/parser` )
        expect( existsSync( marker ) ).toBe( false )
    } )

    it( `keeps same-named colleagues apart; the admin keeps users/admin`, () => {
        expect( user_namespace( ADA, { name: `Ada Lovelace` } ) ).toBe( `ada-lovelace-00000a` )
        expect( user_namespace( `u_00000000ffff`, { name: `Ada Lovelace` } ) ).toBe( `ada-lovelace-00ffff` )
        // A deleted colleague still gets a unique folder
        expect( user_namespace( ADA, null ) ).toBe( `user-00000a` )
        expect( user_namespace( `admin`, null ) ).toBe( `admin` )
        expect( user_namespace( undefined, null ) ).toBe( `admin` )
    } )

    it( `fast-forwards only: an admin fix-up on the users/ branch is never discarded`, async () => {
        const base = make_directory()
        const { source, clone } = make_repos( base )
        const first = await merge_branch_into_source( { clone, source, namespace: `ada-00000a` } )

        // The colleague goes on: a plain fast-forward
        writeFileSync( join( clone, `more.js` ), `export {}\n` )
        git( clone, `add`, `.` )
        git( clone, `commit`, `-qm`, `more` )
        expect( ( await merge_branch_into_source( { clone, source, namespace: `ada-00000a` } ) ).commit ).toBe( git( clone, `rev-parse`, `--short`, `HEAD` ) )

        // The admin fixes something up on the users/ branch (in a worktree), then she fetches again
        const fixup = join( base, `fixup` )
        git( source, `worktree`, `add`, `-q`, fixup, first.ref.replace( /^refs\/heads\//, `` ) )
        writeFileSync( join( fixup, `fix.js` ), `export {}\n` )
        git( fixup, `add`, `.` )
        git( fixup, `commit`, `-qm`, `admin fix` )
        const fixed = git( source, `rev-parse`, first.ref )
        git( source, `worktree`, `remove`, `--force`, fixup )
        writeFileSync( join( clone, `later.js` ), `export {}\n` )
        git( clone, `add`, `.` )
        git( clone, `commit`, `-qm`, `later` )

        await expect( merge_branch_into_source( { clone, source, namespace: `ada-00000a` } ) ).rejects.toThrow( `merge or delete that branch first` )
        expect( git( source, `rev-parse`, first.ref ) ).toBe( fixed )
    } )

    it( `refuses a detached clone, or a HEAD that points outside refs/heads`, async () => {
        const base = make_directory()
        const { source, clone } = make_repos( base )
        git( clone, `checkout`, `-q`, `--detach` )
        await expect( merge_branch_into_source( { clone, source, namespace: `ada` } ) ).rejects.toThrow( `not on a branch` )
        // HEAD aimed at a remote-tracking ref: never fetched as if it were her branch
        git( clone, `symbolic-ref`, `HEAD`, `refs/remotes/origin/main` )
        await expect( merge_branch_into_source( { clone, source, namespace: `ada` } ) ).rejects.toThrow( `not on a branch` )
        expect( name_slug( `Élodie O'Brien` ) ).toBe( `elodie-o-brien` )
        expect( name_slug( `!!!`, `u_x` ) ).toBe( `u_x` )
    } )

} )
