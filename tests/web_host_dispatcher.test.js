import { afterEach, describe, expect, it } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { authorize_workspace, AuthorizationError, NO_ROOTS_MESSAGE, read_web_roots } from '../src/web_host/authorize.js'
import { build_catalog, discover_repos, resolve_preset_path } from '../src/web_host/catalog.js'
import { create_dispatcher } from '../src/web_host/dispatcher.js'
import { REPLACED_MESSAGE } from '../src/web_host/fence.js'
import { agent_launch_args, fork_agent_args, fork_argv, launch_argv, restart_options_modes, run_web_op } from '../src/web_host/op.js'
import { get_agent } from '../src/agents/index.js'
import { merge_fork_passthrough } from '../src/cli/fork.js'
import { build_agent_command } from '../src/docker/run.js'
import { recovery_arguments } from '../src/sessions/recovery.js'
import { launch_flag } from '../src/web_bridge/bridge.js'
import { owned_argv } from '../src/web_host/spawn.js'
import { begin_receipt, finish_receipt, read_receipt } from '../src/web_host/receipts.js'
import { read_prefs, read_report_prompt } from '../src/web_host/prefs.js'
import { apply_queue_op, mutate_queue, read_queue } from '../src/threads/queue.js'
import { archive_thread, read_archived } from '../src/threads/archive.js'
import { read_thread_meta, update_thread_meta } from '../src/threads/journal.js'
import { add_ask, read_asks, repo_key_for } from '../src/asks/store.js'
import { initialize_web_bridge } from '../src/web_bridge/init.js'
import { web_bridge_paths } from '../src/web_bridge/paths.js'
import { prefs_path_for } from '../src/users/files.js'
import { BridgeStore } from '../web/server/bridge.js'

const directories = []
const make_directory = () => {
    const directory = realpathSync( mkdtempSync( join( tmpdir(), `babysit-dispatcher-` ) ) )
    directories.push( directory )
    return directory
}

afterEach( () => {
    while( directories.length ) rmSync( directories.pop(), { recursive: true, force: true } )
} )

const make_repo = ( root, ...parts ) => {
    const path = join( root, ...parts )
    mkdirSync( join( path, `.git` ), { recursive: true } )
    return path
}

// ── Authorization ───────────────────────────────────────────────────

describe( `authorize_workspace`, () => {

    it( `accepts existing folders under a root and refuses everything else`, () => {
        const base = make_directory()
        const root = join( base, `code` )
        const outside = join( base, `secret` )
        mkdirSync( join( root, `app` ), { recursive: true } )
        mkdirSync( outside )
        // A link inside the root that points outside it
        symlinkSync( outside, join( root, `escape` ) )
        // A sibling whose name only starts like the root
        mkdirSync( join( base, `code-evil` ) )

        expect( authorize_workspace( join( root, `app` ), { roots: [ root ] } ) ).toBe( join( root, `app` ) )
        expect( authorize_workspace( root, { roots: [ root ] } ) ).toBe( root )
        expect( () => authorize_workspace( join( root, `escape` ), { roots: [ root ] } ) ).toThrow( /outside the web roots/ )
        expect( () => authorize_workspace( join( base, `code-evil` ), { roots: [ root ] } ) ).toThrow( AuthorizationError )
        expect( () => authorize_workspace( join( root, `missing` ), { roots: [ root ] } ) ).toThrow( /no longer exists/ )
        expect( () => authorize_workspace( join( root, `app` ), { roots: [] } ) ).toThrow( NO_ROOTS_MESSAGE )
        expect( () => authorize_workspace( `app`, { roots: [ root ] } ) ).toThrow( AuthorizationError )
    } )

    it( `reads web.roots with ~ expansion and skips broken entries`, () => {
        const home = make_directory()
        mkdirSync( join( home, `code` ) )
        const config = { web: { roots: [ `~/code`, `~/missing`, `relative/path`, 42, `~/code` ] } }
        const { roots, problems } = read_web_roots( { read_config: () => config, home } )

        expect( roots ).toEqual( [ join( home, `code` ) ] )
        expect( problems ).toHaveLength( 3 )
        expect( read_web_roots( { read_config: () => ( {} ), home } ) ).toEqual( { roots: [], problems: [] } )
        expect( read_web_roots( { read_config: () => ( { web: { roots: `~/code` } } ), home } ).problems ).toHaveLength( 1 )
    } )

} )

// ── Catalog ─────────────────────────────────────────────────────────

describe( `catalog`, () => {

    it( `finds git repos to depth 3 without following links or dependency trees`, () => {
        const root = make_directory()
        const top = make_repo( root, `top` )
        const deep = make_repo( root, `a`, `b`, `deep` )
        make_repo( root, `a`, `b`, `c`, `too-deep` )
        make_repo( root, `node_modules`, `pkg` )
        make_repo( root, `.hidden`, `repo` )
        make_repo( top, `nested` )
        symlinkSync( deep, join( root, `linked` ) )

        expect( discover_repos( [ root ] ) ).toEqual( [ deep, top ] )
    } )

    it( `publishes presets by id and resolves them only inside authorized repos`, () => {
        const base = make_directory()
        const root = join( base, `code` )
        const repo = make_repo( root, `app` )
        mkdirSync( join( repo, `babysit` ) )
        writeFileSync( join( repo, `babysit.yaml` ), `launch: {}\n` )
        writeFileSync( join( repo, `babysit`, `review.yaml` ), `launch: {}\n` )
        // A preset that is really a link to a file outside the repo
        writeFileSync( join( base, `evil.yaml` ), `launch: {}\n` )
        symlinkSync( join( base, `evil.yaml` ), join( repo, `babysit`, `evil.yaml` ) )

        const sessions = [ { babysit_id: `b1`, original_pwd: repo, started_at: `2026-11-30T10:00:00.000Z` }, { babysit_id: `b2`, original_pwd: join( base, `elsewhere` ) } ]
        const catalog = build_catalog( { roots: [ root ], sessions } )

        // The root holds a repo, so it is a workspace entry beside it
        expect( catalog.repos ).toHaveLength( 2 )
        expect( catalog.repo( repo_key_for( repo ) ) ).toMatchObject( { key: repo_key_for( repo ), name: `app`, recent_at: `2026-11-30T10:00:00.000Z` } )
        expect( catalog.presets.map( preset => preset.label ).sort() ).toEqual( [ `babysit.yaml`, `babysit/review.yaml` ] )
        expect( catalog.presets.every( preset => /^[0-9a-f]{16}$/.test( preset.id ) ) ).toBe( true )

        const preset = catalog.presets.find( entry => entry.label === `babysit/review.yaml` )
        expect( resolve_preset_path( catalog.preset( preset.id ), catalog.repo( preset.repo_key ), [ root ] ) ).toBe( join( repo, `babysit`, `review.yaml` ) )

        // Swapped for a link after discovery: refused at use
        rmSync( preset.path )
        symlinkSync( join( base, `evil.yaml` ), preset.path )
        expect( () => resolve_preset_path( preset, catalog.repo( preset.repo_key ), [ root ] ) ).toThrow( /no longer available/ )

        // No roots, no repos
        expect( build_catalog( { roots: [], sessions } ).repos ).toEqual( [] )
    } )

    it( `lists a web root that holds repos as a workspace entry, merged with its recents`, () => {
        const base = make_directory()
        const root = join( base, `dev` )
        const app = make_repo( root, `app` )
        make_repo( root, `tools`, `cli` )

        const sessions = [ { babysit_id: `w1`, original_pwd: root, started_at: `2026-12-01T10:00:00.000Z` } ]
        const catalog = build_catalog( { roots: [ root ], sessions } )

        // Two repos plus the workspace itself, one entry per key
        expect( catalog.repos.map( repo => repo.kind ).sort() ).toEqual( [ `repo`, `repo`, `workspace` ] )
        expect( catalog.repo( repo_key_for( root ) ) ).toMatchObject( { kind: `workspace`, repo_count: 2, name: `dev`, recent_at: `2026-12-01T10:00:00.000Z` } )
        expect( catalog.repo( repo_key_for( app ) ).kind ).toBe( `repo` )

        // Without a session the root still shows up; a root that is a repo, or an empty folder, does not
        expect( build_catalog( { roots: [ root ] } ).repo( repo_key_for( root ) ).kind ).toBe( `workspace` )
        expect( build_catalog( { roots: [ app ] } ).repos.map( repo => repo.kind ) ).toEqual( [ `repo` ] )
        const empty = join( base, `empty` )
        mkdirSync( empty )
        expect( build_catalog( { roots: [ empty ] } ).repos ).toEqual( [] )
    } )

    it( `never lists a root holding Babysit's state (~) as a workspace`, () => {
        const home = make_directory()
        const app = make_repo( home, `dev`, `app` )
        const state = join( home, `.babysit` )
        mkdirSync( state )
        const catalog = build_catalog( { roots: [ home ], babysit_dir: state } )
        expect( catalog.repo( repo_key_for( home ) ) ).toBeNull()
        expect( catalog.repo( repo_key_for( app ) ).kind ).toBe( `repo` )
        // The same root without the state inside it is a workspace
        expect( build_catalog( { roots: [ home ], babysit_dir: join( make_directory(), `.babysit` ) } ).repo( repo_key_for( home ) ).kind ).toBe( `workspace` )
    } )

    it( `counts workspace repos from the one shared walk`, () => {
        const base = make_directory()
        const root = join( base, `dev` )
        make_repo( root, `app` )
        make_repo( root, `tools`, `cli` )
        // Three levels down: a repo for the picker, too deep to make a workspace on its own
        const other = join( base, `other` )
        make_repo( other, `a`, `b`, `deep` )

        const walks = []
        const discover = roots => {
            walks.push( roots )
            return discover_repos( roots )
        }
        const catalog = build_catalog( { roots: [ root, other ], discover } )

        expect( walks ).toEqual( [ [ root, other ] ] )
        expect( catalog.repo( repo_key_for( root ) ) ).toMatchObject( { kind: `workspace`, repo_count: 2 } )
        expect( catalog.repo( repo_key_for( other ) ) ).toBeNull()
        expect( catalog.repos.filter( repo => repo.kind === `repo` ) ).toHaveLength( 3 )
    } )

    it( `keeps every workspace root when repos under another root exhaust the cap`, () => {
        const base = make_directory()
        const crowded = join( base, `a-crowded` )
        for( let index = 0; index < 510; index++ ) mkdirSync( join( crowded, `r${ String( index ).padStart( 3, `0` ) }`, `.git` ), { recursive: true } )
        const quiet = join( base, `b-quiet` )
        make_repo( quiet, `lone` )

        const catalog = build_catalog( { roots: [ crowded, quiet ] } )

        // The shared walk spent its 500 on the crowded root and never reached the quiet one
        expect( catalog.repos ).toHaveLength( 500 )
        expect( catalog.repo( repo_key_for( quiet ) ) ).toMatchObject( { kind: `workspace`, repo_count: 1 } )
        expect( catalog.repo( repo_key_for( crowded ) ) ).toMatchObject( { kind: `workspace` } )
        expect( catalog.repos.filter( repo => repo.kind === `repo` ) ).toHaveLength( 498 )
    } )

    it( `has no import cycle between the catalog and workspace_kind`, () => {
        const imports = path => [ ...readFileSync( join( import.meta.dir, `..`, `src`, path ), `utf8` ).matchAll( /^import .* from '(.+)'$/gm ) ].map( match => match[1] )
        expect( imports( `utils/workspace_kind.js` ).some( path => path.includes( `catalog` ) ) ).toBe( false )
        expect( imports( `web_host/discover.js` ).every( path => !path.startsWith( `.` ) ) ).toBe( true )
    } )

} )

// ── Dispatcher ──────────────────────────────────────────────────────

const make_world = ( { roots_list = null, records = [] } = {} ) => {

    const base = make_directory()
    const bridge = join( base, `bridge` )
    initialize_web_bridge( { directory: bridge } )
    const paths = web_bridge_paths( bridge )
    const store = new BridgeStore( { heartbeat_ttl_ms: 15_000, request_dir: paths.requests, request_ttl_ms: 20_000, state_dir: paths.state } )
    clearInterval( store.cleanup_timer )

    const root = join( base, `code` )
    const repo = make_repo( root, `app` )
    const host_root = join( base, `web-host` )
    const threads_root = join( base, `threads` )
    const asks_root = join( base, `asks` )
    const prefs_path = join( base, `web-prefs.json` )

    const sessions = [ ...records ]
    const ops = []
    const messages = new Map()
    const updates = []
    const live = new Set()

    const dispatcher = create_dispatcher( {
        bridge_dir: bridge, host_root, threads_root, asks_root, prefs_path,
        roots: () => roots_list ?? [ root ],
        sessions: () => sessions,
        load: id => sessions.find( session => session.babysit_id === id || session.agent_session_id === id ) || null,
        update: ( id, fields ) => updates.push( { id, fields } ),
        live_tmux: async () => live,
        run_op: async ( op, { log_path } ) => {
            ops.push( op )
            // What a real child would read before the dispatcher sweeps the file
            if( op.message_path ) messages.set( op.message_path, readFileSync( op.message_path, `utf8` ) )
            writeFileSync( op.result, JSON.stringify( { status: `done`, message: `ran ${ op.kind }` } ) )
            return 0
        },
        generate_id: () => `20261130-120000-aaaaaaaaaaaa`,
        rename: async ( thread_id, name ) => ( { thread_id, babysit_id: `b1`, name } ),
        lock: () => () => {},
        initialized: () => true,
    } )

    const live_state = ( babysit_id, epoch ) => writeFileSync( join( paths.state, `${ babysit_id }.json` ), JSON.stringify( { protocol: 1, session_id: babysit_id, babysit_id, epoch } ) )
    const settle = async () => {
        await dispatcher.tick()
        await Promise.all( dispatcher.running.values() )
    }

    return { base, bridge, paths, store, root, repo, host_root, threads_root, asks_root, prefs_path, sessions, ops, messages, updates, live, dispatcher, live_state, settle }

}

const ID = n => `00000000-0000-4000-8000-${ String( n ).padStart( 12, `0` ) }`

describe( `dispatcher`, () => {

    it( `runs a request once: a retried request id gets the stored outcome`, async () => {
        const world = make_world()
        world.store.host_request( { kind: `prefs`, patch: { pins: [ `t1` ] } }, { request_id: ID( 1 ) } )
        await world.settle()

        expect( read_receipt( ID( 1 ), { root: world.host_root } ) ).toMatchObject( { state: `done`, message: `Saved` } )
        const rev = read_prefs( { path: world.prefs_path } ).rev

        // Same operation id again (lost acknowledgement): nothing re-runs
        world.store.host_request( { kind: `prefs`, patch: { pins: [ `t2` ] } }, { request_id: ID( 1 ) } )
        await world.settle()
        expect( read_prefs( { path: world.prefs_path } ) ).toMatchObject( { rev, pins: [ `t1` ] } )
        expect( existsSync( join( world.paths.requests, `host--${ ID( 1 ) }.json` ) ) ).toBe( false )
    } )

    it( `stores the report prompt from a web prefs request; null restores the default`, async () => {
        const world = make_world()
        world.store.host_request( { kind: `prefs`, patch: { report_prompt: `Answer in Dutch.` } }, { request_id: ID( 140 ) } )
        await world.settle()
        expect( read_report_prompt( { path: world.prefs_path } ) ).toBe( `Answer in Dutch.` )

        world.store.host_request( { kind: `prefs`, patch: { report_prompt: null } }, { request_id: ID( 141 ) } )
        await world.settle()
        expect( read_report_prompt( { path: world.prefs_path } ) ).toBe( null )

        // A hand-edited store never puts a non-string into a prompt
        writeFileSync( world.prefs_path, JSON.stringify( { report_prompt: { evil: true } } ) )
        expect( read_report_prompt( { path: world.prefs_path } ) ).toBe( null )
    } )

    it( `never re-runs a claimed receipt whose outcome is unknown`, async () => {
        const world = make_world( { records: [ { babysit_id: `b1`, agent: `claude`, original_pwd: `/x` } ] } )
        world.live_state( `b1`, `e1` )
        begin_receipt( ID( 2 ), { kind: `close` }, { root: world.host_root } )

        world.store.host_request( { kind: `close`, babysit_id: `b1`, epoch: `e1` }, { request_id: ID( 2 ) } )
        await world.settle()

        expect( world.ops ).toEqual( [] )
        expect( read_receipt( ID( 2 ), { root: world.host_root } ).state ).toBe( `claimed` )
    } )

    it( `rejects a close whose launch was replaced (epoch or successor)`, async () => {
        const world = make_world( { records: [
            { babysit_id: `b1`, agent: `claude`, original_pwd: `/x` },
            { babysit_id: `b0`, agent: `claude`, original_pwd: `/x`, superseded_by: `b1` },
        ] } )
        world.live_state( `b1`, `e2` )
        world.live_state( `b0`, `e0` )

        world.store.host_request( { kind: `close`, babysit_id: `b1`, epoch: `e1` }, { request_id: ID( 3 ) } )
        world.store.host_request( { kind: `close`, babysit_id: `b0`, epoch: `e0` }, { request_id: ID( 4 ) } )
        world.store.host_request( { kind: `archive`, babysit_id: `b1`, epoch: `stale` }, { request_id: ID( 5 ) } )
        await world.settle()

        expect( world.ops ).toEqual( [] )
        expect( world.updates ).toEqual( [] )
        for( const id of [ ID( 3 ), ID( 4 ), ID( 5 ) ] ) expect( read_receipt( id, { root: world.host_root } ) ).toMatchObject( { state: `failed`, message: REPLACED_MESSAGE } )
    } )

    it( `forwards restart-sheet options and continue to the restart op`, async () => {
        const world = make_world()
        world.sessions.push( { babysit_id: `b1`, agent: `claude`, original_pwd: world.repo, tmux_session: `babysit-b1` } )
        world.live_state( `b1`, `e1` )
        world.store.host_request( { kind: `restart`, babysit_id: `b1`, epoch: `e1`, mode: `regular`, docker: true, mac: true, ports: [ `3000` ], continue: true }, { request_id: ID( 40 ) } )
        await world.settle()
        const { result, ...op } = world.ops[0]
        expect( op ).toEqual( { kind: `restart`, babysit_id: `b1`, epoch: `e1`, continue: true, options: { mode: `regular`, docker: true, mac: true, ports: [ `3000` ] } } )
    } )

    it( `refuses a restart or account move while files are being attached, unless forced`, async () => {
        const world = make_world()
        world.sessions.push( { babysit_id: `b1`, agent: `claude`, original_pwd: world.repo, tmux_session: `babysit-b1` } )
        world.live_state( `b1`, `e1` )
        const path = join( world.paths.state, `b1.json` )
        const publish = updated_at => writeFileSync( path, JSON.stringify( { ...JSON.parse( readFileSync( path, `utf8` ) ), attaching: true, updated_at: new Date( updated_at ).toISOString() } ) )
        publish( Date.now() )
        const restart = async ( id, fields ) => {
            world.store.host_request( { kind: `restart`, babysit_id: `b1`, epoch: `e1`, ...fields }, { request_id: ID( id ) } )
            await world.settle()
        }
        await restart( 60, {} )
        await restart( 61, { kind: `account`, account: `work` } )
        expect( world.ops ).toEqual( [] )
        expect( read_receipt( ID( 60 ), { root: world.host_root } ).message ).toContain( `still being attached` )
        await restart( 62, { force: true } )
        expect( world.ops.length ).toBe( 1 )
        // The monitor died mid-copy: nothing is waiting any more
        publish( Date.now() - 5 * 60_000 )
        await restart( 63, {} )
        expect( world.ops.length ).toBe( 2 )
    } )

    it( `turns each lifecycle kind into its operation`, async () => {
        const base_records = workspace => [
            { babysit_id: `b1`, agent: `claude`, original_pwd: workspace, tmux_session: `babysit-b1` },
            { babysit_id: `d1`, agent: `codex`, original_pwd: workspace, tmux_session: `babysit-d1`, thread_id: `t-dormant`, started_at: `2026-11-29T00:00:00.000Z` },
        ]
        const world = make_world()
        world.sessions.push( ...base_records( world.repo ) )
        world.live_state( `b1`, `e1` )
        mkdirSync( join( world.repo, `babysit` ) )
        writeFileSync( join( world.repo, `babysit`, `review.yaml` ), `launch: {}\n` )
        const catalog = build_catalog( { roots: [ world.root ], sessions: [] } )
        const preset = catalog.presets[0]

        const bodies = [
            { kind: `launch`, repo_key: repo_key_for( world.repo ), agent: `claude`, mode: `regular`, yolo: true, name: `api`, message: `start with the tests`, preset_id: preset.id },
            { kind: `close`, babysit_id: `b1`, epoch: `e1` },
            { kind: `restart`, babysit_id: `b1`, epoch: `e1`, force: true },
            { kind: `account`, babysit_id: `b1`, epoch: `e1`, account: `work` },
            { kind: `freeze`, babysit_id: `b1`, epoch: `e1`, unfreeze: true },
            { kind: `resume`, thread_id: `t-dormant` },
            { kind: `recover`, babysit_id: `d1` },
            { kind: `dismiss`, babysit_id: `d1` },
        ]
        bodies.forEach( ( body, index ) => world.store.host_request( body, { request_id: ID( 10 + index ) } ) )
        await world.settle()

        const strip = ( { result, ...op } ) => op
        const order = op => [ `launch`, `close`, `restart`, `freeze`, `resume`, `recover`, `dismiss` ].indexOf( op.kind ) * 10 + ( op.account ? 1 : 0 )
        expect( world.ops.map( strip ).sort( ( a, b ) => order( a ) - order( b ) ) ).toEqual( [
            { kind: `launch`, workspace: world.repo, babysit_id: `20261130-120000-aaaaaaaaaaaa`, agent: `claude`, mode: `regular`, yolo: true, name: `api`, config_path: join( world.repo, `babysit`, `review.yaml` ) },
            { kind: `close`, babysit_id: `b1`, epoch: `e1` },
            { kind: `restart`, babysit_id: `b1`, epoch: `e1`, force: true },
            { kind: `restart`, babysit_id: `b1`, epoch: `e1`, account: `work` },
            { kind: `freeze`, babysit_id: `b1`, epoch: `e1`, unfreeze: true },
            { kind: `resume`, babysit_id: `d1` },
            { kind: `recover`, babysit_id: `d1` },
            { kind: `dismiss`, babysit_id: `d1` },
        ] )
        expect( world.ops.every( op => op.result.startsWith( join( world.host_root, `ops` ) ) ) ).toBe( true )

        // The first message waits in the new thread's queue
        const queue = read_queue( `20261130-120000-aaaaaaaaaaaa`, { root: world.threads_root } )
        expect( queue.items ).toMatchObject( [ { text: `start with the tests`, trigger: `idle`, source: `web`, state: `pending` } ] )
        expect( queue.seeded ).toBe( false )
        // Named launch: nothing to title from
        expect( read_thread_meta( `20261130-120000-aaaaaaaaaaaa`, { root: world.threads_root } ).first_message ).toBeUndefined()

        const launch = read_receipt( ID( 10 ), { root: world.host_root } )
        expect( launch ).toMatchObject( { state: `done`, message: `ran launch` } )

        // Argv the child builds for the launch, and the scope wrapper
        expect( launch_argv( world.ops.find( op => op.kind === `launch` ) ) ).toEqual( [ `claude`, `--yolo`, `--name=api`, `--config=${ join( world.repo, `babysit`, `review.yaml` ) }` ] )
        expect( launch_argv( { agent: `codex`, mode: `mudbox`, loop: true, docker: true, account: `work` } ) ).toEqual( [ `codex`, `--mudbox`, `--loop`, `--docker`, `--account=work` ] )
        expect( owned_argv( [ `/bin/babysit`, `__web-op`, `{}` ], true ) ).toEqual( [ `systemd-run`, `--user`, `--scope`, `--collect`, `--quiet`, `--`, `/bin/babysit`, `__web-op`, `{}` ] )
        expect( owned_argv( [ `/bin/babysit` ], false ) ).toEqual( [ `/bin/babysit` ] )
    }, 20_000 )

    it( `forks a live thread: fenced, authorized, copy only for regular Docker launches`, async () => {
        const world = make_world()
        world.sessions.push(
            { babysit_id: `b1`, name: `api`, agent: `claude`, agent_session_id: `c-1`, original_pwd: world.repo, tmux_session: `babysit-b1`, modifiers: [ `yolo`, `mudbox` ] },
            { babysit_id: `h1`, name: `native`, agent: `codex`, agent_session_id: `n-1`, original_pwd: world.repo, tmux_session: `babysit-h1`, runtime: `host`, modifiers: [ `host` ] },
            { babysit_id: `h2`, name: `fresh`, agent: `codex`, original_pwd: world.repo, tmux_session: `babysit-h2`, runtime: `host`, modifiers: [ `host` ] },
            { babysit_id: `h3`, name: `boxed`, agent: `codex`, agent_session_id: `n-3`, original_pwd: world.repo, tmux_session: `babysit-h3`, runtime: `host`, modifiers: [ `host`, `mudbox` ] },
            // A folder of repos (the web root itself) and a host agent with no native fork
            { babysit_id: `w1`, name: `all`, agent: `claude`, agent_session_id: `c-w`, original_pwd: world.root, tmux_session: `babysit-w1`, modifiers: [ `yolo` ] },
            { babysit_id: `g1`, name: `gem`, agent: `antigravity`, agent_session_id: `g-1`, original_pwd: world.repo, tmux_session: `babysit-g1`, runtime: `host`, modifiers: [ `host` ] },
            { babysit_id: `c1`, name: `copy`, agent: `claude`, agent_session_id: `c-c`, original_pwd: world.repo, clone_id: `clone-1`, tmux_session: `babysit-c1`, modifiers: [ `clone` ] },
        )
        world.live_state( `h3`, `e4` )
        world.live_state( `w1`, `e5` )
        world.live_state( `g1`, `e6` )
        world.live_state( `c1`, `e7` )
        world.live_state( `b1`, `e1` )
        world.live_state( `h1`, `e2` )
        world.live_state( `h2`, `e3` )

        world.store.host_request( { kind: `fork`, babysit_id: `b1`, epoch: `e1`, agent: `codex`, mode: `regular`, yolo: false, model: `gpt-5.5`, effort: `high`, message: `try codex` }, { request_id: ID( 300 ) } )
        world.store.host_request( { kind: `fork`, babysit_id: `b1`, epoch: `e1`, agent: `claude` }, { request_id: ID( 301 ) } )
        world.store.host_request( { kind: `fork`, babysit_id: `h1`, epoch: `e2`, agent: `codex`, mode: `regular` }, { request_id: ID( 302 ) } )
        world.store.host_request( { kind: `fork`, babysit_id: `b1`, epoch: `stale`, agent: `claude` }, { request_id: ID( 303 ) } )
        // Host refusals land before anything is written
        world.store.host_request( { kind: `fork`, babysit_id: `h1`, epoch: `e2`, agent: `claude`, message: `never queued` }, { request_id: ID( 305 ) } )
        world.store.host_request( { kind: `fork`, babysit_id: `h1`, epoch: `e2`, agent: `codex`, docker: true }, { request_id: ID( 306 ) } )
        world.store.host_request( { kind: `fork`, babysit_id: `h1`, epoch: `e2`, agent: `codex`, mode: `mudbox` }, { request_id: ID( 307 ) } )
        world.store.host_request( { kind: `fork`, babysit_id: `h2`, epoch: `e3`, agent: `codex` }, { request_id: ID( 308 ) } )
        // A restricted host parent stays refused even when the request asks for regular
        world.store.host_request( { kind: `fork`, babysit_id: `h3`, epoch: `e4`, agent: `codex`, mode: `regular` }, { request_id: ID( 309 ) } )
        world.store.host_request( { kind: `fork`, babysit_id: `b1`, epoch: `e1`, agent: `codex`, account: `work` }, { request_id: ID( 311 ) } )
        world.store.host_request( { kind: `fork`, babysit_id: `b1`, epoch: `e1`, agent: `claude`, name: `123` }, { request_id: ID( 312 ) } )
        world.store.host_request( { kind: `fork`, babysit_id: `w1`, epoch: `e5`, agent: `claude`, mode: `regular`, message: `never written` }, { request_id: ID( 313 ) } )
        world.store.host_request( { kind: `fork`, babysit_id: `g1`, epoch: `e6`, agent: `antigravity` }, { request_id: ID( 314 ) } )
        world.store.host_request( { kind: `fork`, babysit_id: `c1`, epoch: `e7`, agent: `claude`, mode: `mudbox` }, { request_id: ID( 315 ) } )
        // A tick claims at most 8 requests
        await world.settle()
        await world.settle()

        const strip = ( { result, ...op } ) => op
        const id = `20261130-120000-aaaaaaaaaaaa`
        // Children finish in any order: sort by parent, then mode
        const order = op => `${ op.parent_id }:${ op.mode }:${ op.agent }`
        expect( world.ops.map( strip ).sort( ( a, b ) => order( a ).localeCompare( order( b ) ) ) ).toEqual( [
            // No mode: the parent's (mudbox) stands, which shares instead of copying
            { kind: `fork`, parent_id: `b1`, parent_epoch: `e1`, babysit_id: id, mode: `mudbox`, clone: false, agent: `claude` },
            { kind: `fork`, parent_id: `b1`, parent_epoch: `e1`, babysit_id: id, mode: `regular`, clone: true, agent: `codex`, yolo: false, model: `gpt-5.5`, effort: `high`, message_path: join( world.host_root, `ops`, `${ ID( 300 ) }.message.txt` ) },
            // Host conversations fork in place
            { kind: `fork`, parent_id: `h1`, parent_epoch: `e2`, babysit_id: id, mode: `regular`, clone: false, agent: `codex` },
        ] )
        expect( read_receipt( ID( 303 ), { root: world.host_root } ) ).toMatchObject( { state: `failed`, message: REPLACED_MESSAGE } )
        const refused = id => read_receipt( id, { root: world.host_root } )
        expect( refused( ID( 305 ) ) ).toMatchObject( { state: `failed`, message: `A host thread forks with its own agent (codex)` } )
        expect( refused( ID( 306 ) ) ).toMatchObject( { state: `failed`, message: `Docker, DNS and account settings do not apply to host threads` } )
        expect( refused( ID( 309 ) ) ).toMatchObject( { state: `failed`, message: `Host sandbox and mudbox threads cannot be forked` } )
        expect( refused( ID( 311 ) ) ).toMatchObject( { state: `failed`, message: `codex sessions have no subscription accounts` } )
        expect( refused( ID( 312 ) ) ).toMatchObject( { state: `failed`, message: `A name cannot be only digits` } )
        expect( refused( ID( 307 ) ) ).toMatchObject( { state: `failed`, message: `Host sandbox and mudbox threads cannot be forked` } )
        expect( refused( ID( 308 ) ).message ).toMatch( /no conversation id yet/ )
        // Refused before anything is written: no clone of a folder of repos, no host handoff
        expect( refused( ID( 313 ) ) ).toMatchObject( { state: `failed`, message: `A folder of repos cannot be copied; fork it as Mudbox` } )
        expect( existsSync( join( world.host_root, `ops`, `${ ID( 313 ) }.message.txt` ) ) ).toBe( false )
        expect( refused( ID( 314 ) ) ).toMatchObject( { state: `failed`, message: `antigravity host threads cannot be forked` } )
        // A read-only fork of a clone would run outside every web root
        expect( refused( ID( 315 ) ) ).toMatchObject( { state: `failed`, message: `A clone thread forks as Regular (a fresh copy) or Sandbox` } )
        // The first message waits in a host-only file for the fork's launch prompt, not in the queue
        const message_path = join( world.host_root, `ops`, `${ ID( 300 ) }.message.txt` )
        expect( world.messages.get( message_path ) ).toBe( `try codex` )
        // Swept once the child is done, whatever it did
        expect( existsSync( message_path ) ).toBe( false )
        expect( existsSync( join( world.host_root, `ops`, `${ ID( 305 ) }.message.txt` ) ) ).toBe( false )
        expect( read_queue( id, { root: world.threads_root } ).items || [] ).toEqual( [] )
        // Forks are always named: no first_message meta, so a refused fork leaves no thread record
        expect( read_thread_meta( id, { root: world.threads_root } ).first_message ).toBeUndefined()
        expect( world.ops.map( strip ) ).toHaveLength( 3 )

        // The child's argv: switches explicit both ways; model/effort through the agent's own flags
        const op = world.ops.find( candidate => candidate.model )
        expect( fork_argv( op ) ).toEqual( [ `fork`, `b1`, `codex`, `--regular`, `--no-yolo`, `--clone`, `--yes` ] )
        expect( fork_agent_args( op ) ).toEqual( [ `--model`, `gpt-5.5`, `-c`, `model_reasoning_effort="high"` ] )
        expect( fork_agent_args( { agent: `claude`, model: `sonnet`, effort: `max` } ) ).toEqual( [ `--model`, `sonnet`, `--effort`, `max` ] )
    } )

    it( `refuses launch and fork settings that could be read as options, and efforts the agent does not take`, () => {
        const world = make_world()
        const fork = fields => world.store.host_request( { kind: `fork`, babysit_id: `b1`, epoch: `e1`, agent: `claude`, ...fields }, { request_id: ID( 310 ) } )
        const launch = fields => world.store.host_request( { kind: `launch`, repo_key: repo_key_for( world.repo ), agent: `claude`, ...fields }, { request_id: ID( 311 ) } )
        for( const model of [ `--dangerously-skip-permissions`, `two words`, ``, `..`, `@file`, `[1m]` ] ) {
            expect( () => fork( { model } ) ).toThrow( `Invalid model` )
            expect( () => launch( { model } ) ).toThrow( `Invalid model` )
        }
        expect( () => fork( { effort: `banana` } ) ).toThrow( `Unsupported effort for claude` )
        expect( () => fork( { agent: `codex`, effort: `max` } ) ).toThrow( `Unsupported effort for codex` )
        expect( () => fork( { agent: `opencode`, effort: `high` } ) ).toThrow( `Unsupported effort for opencode` )
        expect( () => launch( { effort: `banana` } ) ).toThrow( `Unsupported effort for claude` )
        expect( () => launch( { agent: `codex`, effort: `max` } ) ).toThrow( `Unsupported effort for codex` )
        expect( () => launch( { agent: `opencode`, effort: `high` } ) ).toThrow( `Unsupported effort for opencode` )
    } )

    it( `launches into a new project: mkdir + git init under a root, refused outside one or on a taken name`, async () => {
        const world = make_world()
        const result = id => read_receipt( id, { root: world.host_root } )

        world.store.host_request( { kind: `launch`, project: `fresh-app`, root: world.root, agent: `claude`, message: `scaffold it`, group: `g-new` }, { request_id: ID( 900 ) } )
        await world.settle()
        const made = join( world.root, `fresh-app` )
        expect( existsSync( join( made, `.git` ) ) ).toBe( true )
        expect( world.ops.find( op => op.kind === `launch` ) ).toMatchObject( { workspace: made, agent: `claude` } )

        // The group's next agent lands in the project its first agent made (a marker in .git: survives restarts)
        world.store.host_request( { kind: `launch`, project: `fresh-app`, root: world.root, agent: `codex`, group: `g-new` }, { request_id: ID( 901 ) } )
        await world.settle()
        expect( world.ops.filter( op => op.kind === `launch` ).map( op => op.workspace ) ).toEqual( [ made, made ] )

        // Another group, or no group, never joins it
        world.store.host_request( { kind: `launch`, project: `fresh-app`, root: world.root, agent: `claude`, group: `g-other` }, { request_id: ID( 904 ) } )
        world.store.host_request( { kind: `launch`, project: `fresh-app`, root: world.root, agent: `claude` }, { request_id: ID( 905 ) } )
        await world.settle()
        expect( result( ID( 904 ) ).message ).toMatch( /already exists/ )
        expect( result( ID( 905 ) ).message ).toMatch( /already exists/ )

        // An existing folder it did not make is never taken over
        world.store.host_request( { kind: `launch`, project: `app`, root: world.root, agent: `claude` }, { request_id: ID( 902 ) } )
        await world.settle()
        expect( result( ID( 902 ) ) ).toMatchObject( { state: `failed` } )
        expect( result( ID( 902 ) ).message ).toMatch( /already exists/ )

        // A root the dispatcher does not have
        world.store.host_request( { kind: `launch`, project: `other`, root: world.base, agent: `claude` }, { request_id: ID( 903 ) } )
        await world.settle()
        expect( result( ID( 903 ) ).message ).toMatch( /not a launch root/ )
        expect( existsSync( join( world.base, `other` ) ) ).toBe( false )
        expect( world.ops.filter( op => op.kind === `launch` ) ).toHaveLength( 2 )
    } )

    it( `refuses malformed new-project launches before they reach the host`, () => {
        const world = make_world()
        const launch = fields => world.store.host_request( { kind: `launch`, agent: `claude`, ...fields }, { request_id: ID( 910 ) } )
        expect( () => launch( {} ) ).toThrow( `Launch needs a repository or a new project` )
        expect( () => launch( { repo_key: repo_key_for( world.repo ), project: `x`, root: world.root } ) ).toThrow( `Launch needs a repository or a new project` )
        for( const project of [ `..`, `.hidden`, `a/b`, `has space`, ``, `x`.repeat( 101 ) ] ) {
            expect( () => launch( { project, root: world.root } ) ).toThrow( /Project names/ )
        }
        expect( () => launch( { project: `ok`, root: `relative` } ) ).toThrow( `Invalid launch root` )
        expect( () => launch( { project: `ok` } ) ).toThrow( `Invalid launch root` )
        expect( () => launch( { project: `ok`, root: world.root, clone: true } ) ).toThrow( `A new project cannot be cloned` )
    } )

    it( `forwards model and effort on a web launch to the child op`, async () => {
        const world = make_world()
        world.store.host_request( { kind: `launch`, repo_key: repo_key_for( world.repo ), agent: `codex`, model: `gpt-6.2-astra`, effort: `high` }, { request_id: ID( 316 ) } )
        await world.settle()
        const op = world.ops.find( candidate => candidate.kind === `launch` )
        expect( op ).toMatchObject( { kind: `launch`, agent: `codex`, model: `gpt-6.2-astra`, effort: `high` } )
    } )

    it( `an unnamed web launch keeps its first message as the title source`, async () => {
        const world = make_world()
        world.store.host_request( { kind: `launch`, repo_key: repo_key_for( world.repo ), agent: `claude`, message: `the login page loops forever` }, { request_id: ID( 30 ) } )
        await world.settle()
        const { babysit_id } = world.ops.find( op => op.kind === `launch` )
        expect( read_thread_meta( babysit_id, { root: world.threads_root } ).first_message ).toBe( `the login page loops forever` )
    }, 20_000 )

    it( `a grouped launch writes the group to thread meta and carries model and effort to the op`, async () => {
        const world = make_world()
        world.store.host_request( { kind: `launch`, repo_key: repo_key_for( world.repo ), agent: `codex`, message: `find bugs`, group: `g-find`, model: `gpt-5.5`, effort: `high` }, { request_id: ID( 40 ) } )
        await world.settle()
        const { result, ...op } = world.ops.find( entry => entry.kind === `launch` )
        expect( op ).toEqual( { kind: `launch`, workspace: world.repo, babysit_id: op.babysit_id, agent: `codex`, model: `gpt-5.5`, effort: `high` } )
        expect( read_thread_meta( op.babysit_id, { root: world.threads_root } ) ).toMatchObject( { first_message: `find bugs`, group: `g-find` } )

        // Named and grouped: the prompt is still kept for "Add an agent"
        world.store.host_request( { kind: `launch`, repo_key: repo_key_for( world.repo ), agent: `claude`, name: `hunter`, message: `named prompt`, group: `g-find` }, { request_id: ID( 45 ) } )
        await world.settle()
        const named = world.ops.find( entry => entry.kind === `launch` && entry.name === `hunter` )
        // (the world's id seam is fixed, so a distinct prompt proves this launch wrote it)
        expect( read_thread_meta( named.babysit_id, { root: world.threads_root } ) ).toMatchObject( { first_message: `named prompt`, group: `g-find` } )

        // The child hands model and effort to the agent's own flags (launch_spec.args)
        const started = []
        await run_web_op( op, { roots: () => [ world.root ], chdir: () => {}, start: async cmd => started.push( cmd ) && { babysit_id: op.babysit_id } } )
        expect( started[0].passthrough ).toEqual( [ `--model`, `gpt-5.5`, `-c`, `model_reasoning_effort="high"` ] )
        expect( started[0].agent ).toBe( `codex` )
    }, 20_000 )

    it( `groups and ungroups one thread through its meta, metadata only`, async () => {
        const world = make_world( { records: [ { babysit_id: `b1`, agent: `claude`, original_pwd: `/x`, thread_id: `t1` }, { babysit_id: `b2`, agent: `codex`, original_pwd: `/x`, thread_id: `t2` } ] } )
        update_thread_meta( `t1`, { name: `kept` }, { root: world.threads_root } )
        world.store.host_request( { kind: `group`, thread_id: `t1`, group: `g1` }, { request_id: ID( 41 ) } )
        world.store.host_request( { kind: `group`, thread_id: `t2`, group: `g1` }, { request_id: ID( 42 ) } )
        world.store.host_request( { kind: `group`, thread_id: `nobody`, group: `g1` }, { request_id: ID( 43 ) } )
        await world.settle()
        expect( read_receipt( ID( 41 ), { root: world.host_root } ) ).toMatchObject( { state: `done`, message: `Grouped` } )
        expect( read_receipt( ID( 43 ), { root: world.host_root } ) ).toMatchObject( { state: `failed`, message: `Unknown thread` } )
        expect( read_thread_meta( `t1`, { root: world.threads_root } ) ).toMatchObject( { name: `kept`, group: `g1` } )

        // Ungroup pulls one thread out; the other stays grouped
        world.store.host_request( { kind: `group`, thread_id: `t1` }, { request_id: ID( 44 ) } )
        await world.settle()
        expect( read_receipt( ID( 44 ), { root: world.host_root } ) ).toMatchObject( { state: `done`, message: `Ungrouped` } )
        expect( `group` in read_thread_meta( `t1`, { root: world.threads_root } ) ).toBe( false )
        expect( read_thread_meta( `t1`, { root: world.threads_root } ).name ).toBe( `kept` )
        expect( read_thread_meta( `t2`, { root: world.threads_root } ).group ).toBe( `g1` )
        expect( world.ops ).toEqual( [] )
    } )

    it( `refuses a clone launch in a workspace (live kind), but not without clone or in a repo`, async () => {
        // The web root itself holds the repos: a workspace
        const dev = make_directory()
        make_repo( dev, `one` )
        const world2 = make_world( { roots_list: [ dev ] } )
        world2.sessions.push( { babysit_id: `w1`, original_pwd: dev, started_at: `2026-12-01T10:00:00.000Z` } )
        const key = repo_key_for( dev )
        world2.store.host_request( { kind: `launch`, repo_key: key, agent: `claude`, clone: true }, { request_id: ID( 60 ) } )
        world2.store.host_request( { kind: `launch`, repo_key: key, agent: `claude`, clone: false }, { request_id: ID( 61 ) } )
        world2.store.host_request( { kind: `launch`, repo_key: repo_key_for( join( dev, `one` ) ), agent: `claude`, clone: true }, { request_id: ID( 62 ) } )
        await world2.settle()

        expect( read_receipt( ID( 60 ), { root: world2.host_root } ) ).toMatchObject( { state: `failed`, message: expect.stringMatching( /Workspaces can't be cloned/ ) } )
        expect( read_receipt( ID( 61 ), { root: world2.host_root } ).state ).toBe( `done` )
        expect( read_receipt( ID( 62 ), { root: world2.host_root } ).state ).toBe( `done` )

        // Requests are processed concurrently, so the launch order is not fixed: compare as a set
        const clones = world2.ops.filter( op => op.kind === `launch` ).map( op => op.clone ).sort()
        expect( clones ).toEqual( [ false, true ] )
    }, 20_000 )

    it( `refuses web launches and resumes without roots, and outside them`, async () => {
        const world = make_world( { roots_list: [] } )
        world.sessions.push( { babysit_id: `d1`, agent: `codex`, original_pwd: world.repo } )
        world.store.host_request( { kind: `launch`, repo_key: repo_key_for( world.repo ), agent: `claude` }, { request_id: ID( 20 ) } )
        world.store.host_request( { kind: `resume`, thread_id: `d1` }, { request_id: ID( 21 ) } )
        world.store.host_request( { kind: `rename`, thread_id: `d1`, name: `Still works` }, { request_id: ID( 22 ) } )
        await world.settle()

        expect( world.ops ).toEqual( [] )
        expect( read_receipt( ID( 20 ), { root: world.host_root } ) ).toMatchObject( { state: `failed`, message: NO_ROOTS_MESSAGE } )
        expect( read_receipt( ID( 21 ), { root: world.host_root } ) ).toMatchObject( { state: `failed`, message: NO_ROOTS_MESSAGE } )
        expect( read_receipt( ID( 22 ), { root: world.host_root } ) ).toMatchObject( { state: `done`, message: `Renamed to Still works` } )

        // Dismiss is for interrupted launches only; a running one is closed instead
        world.sessions.push( { babysit_id: `l1`, agent: `claude`, original_pwd: world.repo, tmux_session: `babysit-l1` } )
        world.live.add( `babysit-l1` )
        world.store.host_request( { kind: `dismiss`, babysit_id: `l1` }, { request_id: ID( 25 ) } )
        await world.settle()
        expect( read_receipt( ID( 25 ), { root: world.host_root } ).message ).toMatch( /still running/ )

        const outside = make_world()
        outside.sessions.push( { babysit_id: `d2`, agent: `codex`, original_pwd: outside.base } )
        outside.store.host_request( { kind: `recover`, babysit_id: `d2` }, { request_id: ID( 23 ) } )
        outside.store.host_request( { kind: `launch`, repo_key: `0000000000000000`, agent: `claude` }, { request_id: ID( 24 ) } )
        await outside.settle()
        expect( read_receipt( ID( 23 ), { root: outside.host_root } ).message ).toMatch( /outside the web roots/ )
        expect( read_receipt( ID( 24 ), { root: outside.host_root } ).message ).toMatch( /Unknown repository/ )
    } )

    it( `records ask answers, archives fenced, edits dormant queues`, async () => {
        const world = make_world( { records: [ { babysit_id: `b1`, agent: `claude`, original_pwd: `/x`, thread_id: `t1` } ] } )
        world.live_state( `b1`, `e1` )
        const ask = add_ask( { repo: `/x`, thread_id: `t1`, babysit_id: `b1`, agent: `claude`, text: `Deploy now?` }, { root: world.asks_root } )

        world.store.host_request( { kind: `ask`, ask_id: ask.id, op: `respond`, text: `Yes`, deliver: `now` }, { request_id: ID( 30 ) } )
        world.store.host_request( { kind: `archive`, babysit_id: `b1`, epoch: `e1` }, { request_id: ID( 31 ) } )
        world.store.host_request( { kind: `queue`, thread_id: `t1`, op: `add`, item: { id: `q1`, text: `later`, trigger: `idle` } }, { request_id: ID( 32 ) } )
        world.store.host_request( { kind: `queue`, thread_id: `nobody`, op: `pause` }, { request_id: ID( 33 ) } )
        world.store.host_request( { kind: `notify`, thread_id: `t1`, level: `mute` }, { request_id: ID( 34 ) } )
        await world.settle()

        expect( read_asks( repo_key_for( `/x` ), { root: world.asks_root } ).asks[0] ).toMatchObject( { status: `resolved`, response: `Yes`, delivery: { state: `pending`, deliver: `now` } } )
        // Archive = close + keep: a fenced child op, not an in-process flag
        expect( world.ops.map( ( { result, ...op } ) => op ) ).toEqual( [ { kind: `archive`, babysit_id: `b1`, epoch: `e1`, thread_id: `t1` } ] )
        expect( read_receipt( ID( 31 ), { root: world.host_root } ) ).toMatchObject( { state: `done`, kind: `archive` } )
        expect( read_queue( `t1`, { root: world.threads_root } ).items ).toMatchObject( [ { id: `q1`, source: `web` } ] )
        expect( read_receipt( ID( 33 ), { root: world.host_root } ) ).toMatchObject( { state: `failed`, message: `Unknown thread` } )
        expect( read_prefs( { path: world.prefs_path } ).notify ).toEqual( { t1: `mute` } )
    } )

    it( `wakes an archived thread: queue resumed, first message first, resume; marks stay until the runtime starts`, async () => {
        const world = make_world()
        world.sessions.push(
            { babysit_id: `b2`, agent: `claude`, original_pwd: world.repo, tmux_session: `babysit-b2`, thread_id: `t1`, resumed_from: `b1`, archived_at: `2026-12-01T09:00:00.000Z` },
            { babysit_id: `b1`, agent: `claude`, original_pwd: world.repo, tmux_session: `babysit-b1`, thread_id: `t1`, superseded_by: `b2` },
        )
        mutate_queue( `t1`, queue => apply_queue_op( queue, { op: `add`, item: { id: `old`, text: `queued before`, trigger: `idle` } } ), { root: world.threads_root } )
        archive_thread( `t1`, { root: world.threads_root } )
        expect( read_queue( `t1`, { root: world.threads_root } ).paused ).toBe( true )

        world.store.host_request( { kind: `wake`, thread_id: `t1`, text: `pick up where you left off` }, { request_id: ID( 80 ) } )
        await world.settle()

        expect( world.ops.map( ( { result, ...op } ) => op ) ).toEqual( [ { kind: `resume`, babysit_id: `b2` } ] )
        // A resume that fails must leave the thread archived and its clone protected
        expect( read_archived( `t1`, { root: world.threads_root } ) ).not.toBe( null )
        expect( world.updates ).toEqual( [] )
        const queue = read_queue( `t1`, { root: world.threads_root } )
        expect( queue.paused ).toBe( false )
        expect( queue.items.map( item => item.text ) ).toEqual( [ `pick up where you left off`, `queued before` ] )
        expect( read_receipt( ID( 80 ), { root: world.host_root } ) ).toMatchObject( { state: `done`, ref: { thread_id: `t1`, babysit_id: `b2` } } )
    } )

    it( `schedules a wake for a thread archived by the CLI (launch mark only)`, async () => {
        const world = make_world()
        world.sessions.push( { babysit_id: `b1`, agent: `claude`, original_pwd: world.repo, tmux_session: `babysit-b1`, thread_id: `t1`, archived_at: `2026-11-20T10:00:00.000Z` } )
        world.store.host_request( { kind: `wake`, thread_id: `t1`, wake_at: `2099-12-02T08:00:00Z` }, { request_id: ID( 90 ) } )
        await world.settle()
        expect( world.ops ).toEqual( [] )
        expect( read_archived( `t1`, { root: world.threads_root } ) ).toEqual( { at: `2026-11-20T10:00:00.000Z`, wake_at: `2099-12-02T08:00:00.000Z` } )
    } )

    it( `schedules, clears and refuses wakes; unarchive only clears the marks`, async () => {
        const world = make_world()
        world.sessions.push( { babysit_id: `b1`, agent: `claude`, original_pwd: world.repo, tmux_session: `babysit-b1`, thread_id: `t1` } )
        archive_thread( `t1`, { root: world.threads_root } )

        world.store.host_request( { kind: `wake`, thread_id: `t1`, wake_at: `2099-12-02T08:00:00Z` }, { request_id: ID( 81 ) } )
        world.store.host_request( { kind: `wake`, thread_id: `nobody`, wake_at: null }, { request_id: ID( 82 ) } )
        await world.settle()
        expect( world.ops ).toEqual( [] )
        expect( read_archived( `t1`, { root: world.threads_root } ) ).toEqual( { at: expect.any( String ), wake_at: `2099-12-02T08:00:00.000Z` } )
        expect( read_queue( `t1`, { root: world.threads_root } ) ).toMatchObject( { paused: true } )
        expect( read_receipt( ID( 81 ), { root: world.host_root } ).message ).toMatch( /^Wakes at 2099-12-02T08:00:00.000Z/ )
        expect( read_receipt( ID( 82 ), { root: world.host_root } ) ).toMatchObject( { state: `failed`, message: `Unknown thread` } )

        world.store.host_request( { kind: `wake`, thread_id: `t1`, wake_at: null }, { request_id: ID( 83 ) } )
        await world.settle()
        expect( read_archived( `t1`, { root: world.threads_root } ).wake_at ).toBe( null )

        world.store.host_request( { kind: `unarchive`, thread_id: `t1` }, { request_id: ID( 84 ) } )
        await world.settle()
        expect( world.ops ).toEqual( [] )
        expect( read_archived( `t1`, { root: world.threads_root } ) ).toBe( null )
        // Archive paused the queue, so un-archiving lifts that pause
        expect( read_queue( `t1`, { root: world.threads_root } ).paused ).toBe( false )

        world.store.host_request( { kind: `unarchive`, thread_id: `t1` }, { request_id: ID( 85 ) } )
        world.store.host_request( { kind: `wake`, thread_id: `t1`, wake_at: `2099-12-02T08:00:00Z` }, { request_id: ID( 86 ) } )
        await world.settle()
        expect( read_receipt( ID( 85 ), { root: world.host_root } ) ).toMatchObject( { state: `failed`, message: `That thread is not archived` } )
        expect( read_receipt( ID( 86 ), { root: world.host_root } ) ).toMatchObject( { state: `failed`, message: `That thread is not archived` } )
    } )

    it( `a refused wake (outside web.roots) leaves the thread archived`, async () => {
        const world = make_world()
        world.sessions.push( { babysit_id: `b1`, agent: `claude`, original_pwd: world.base, tmux_session: `babysit-b1`, thread_id: `t1` } )
        archive_thread( `t1`, { root: world.threads_root } )
        world.store.host_request( { kind: `wake`, thread_id: `t1`, text: `go` }, { request_id: ID( 87 ) } )
        await world.settle()
        expect( world.ops ).toEqual( [] )
        expect( read_receipt( ID( 87 ), { root: world.host_root } ).message ).toMatch( /outside the web roots/ )
        expect( read_archived( `t1`, { root: world.threads_root } ) ).not.toBe( null )
        expect( read_queue( `t1`, { root: world.threads_root } ).items ).toEqual( [] )
    } )

    it( `wakes a due thread from the tick exactly once, claiming it before the launch`, async () => {
        let clock = Date.parse( `2026-12-02T07:59:00Z` )
        const world = make_world()
        world.sessions.push( { babysit_id: `b1`, agent: `claude`, original_pwd: world.repo, tmux_session: `babysit-b1`, thread_id: `t1`, archived_at: `2026-12-01T09:00:00Z` } )
        archive_thread( `t1`, { root: world.threads_root } )
        update_thread_meta( `t1`, meta => ( { ...meta, archived: { ...meta.archived, wake_at: `2026-12-02T08:00:00.000Z` } } ), { root: world.threads_root } )
        // A dispatcher over the same stores with a movable clock
        const dispatcher = create_dispatcher( {
            bridge_dir: world.bridge, host_root: world.host_root, threads_root: world.threads_root, asks_root: world.asks_root, prefs_path: world.prefs_path,
            now: () => clock,
            roots: () => [ world.root ],
            sessions: () => world.sessions,
            load: id => world.sessions.find( session => session.babysit_id === id ) || null,
            update: ( id, fields ) => world.updates.push( { id, fields } ),
            live_tmux: async () => new Set(),
            run_op: async op => {
                world.ops.push( op )
                writeFileSync( op.result, JSON.stringify( { status: `done`, message: `ran ${ op.kind }` } ) )
                return 0
            },
            lock: () => () => {},
            initialized: () => true,
        } )
        const tick = async () => {
            await dispatcher.tick()
            await Promise.all( dispatcher.running.values() )
        }

        await tick()
        expect( world.ops ).toEqual( [] )

        clock += 120_000
        await tick()
        expect( world.ops.map( op => op.kind ) ).toEqual( [ `resume` ] )
        // Claimed (no wake date left); the marks clear when the resumed runtime starts
        expect( read_thread_meta( `t1`, { root: world.threads_root } ).archived ).toMatchObject( { wake_at: null } )
        expect( world.updates ).toEqual( [] )

        // Later ticks never wake it again
        clock += 120_000
        await tick()
        expect( world.ops ).toHaveLength( 1 )

        // Crash after the claim, before the launch: the thread stays archived, never woken twice
        archive_thread( `t1`, { root: world.threads_root } )
        update_thread_meta( `t1`, meta => ( { ...meta, archived: { ...meta.archived, wake_at: null, woke_at: new Date( clock ).toISOString() } } ), { root: world.threads_root } )
        clock += 120_000
        await tick()
        expect( world.ops ).toHaveLength( 1 )
        expect( read_archived( `t1`, { root: world.threads_root } ) ).toMatchObject( { wake_at: null } )
    } )

    it( `answers malformed and expired requests with a failed receipt`, async () => {
        const world = make_world()
        const name = join( world.paths.requests, `host--${ ID( 40 ) }.json` )
        writeFileSync( name, JSON.stringify( { protocol: 1, request_id: ID( 40 ), kind: `launch`, repo_key: `r`, agent: `claude`, config: `/etc/passwd` } ), { mode: 0o600 } )
        await world.settle()
        expect( read_receipt( ID( 40 ), { root: world.host_root } ) ).toMatchObject( { state: `failed`, message: `Invalid request schema` } )
        expect( existsSync( join( world.paths.inflight, `host--${ ID( 40 ) }.json` ) ) ).toBe( false )
    } )

    it( `reconciles claims a dead dispatcher left in inflight/ by receipt, never re-running one`, async () => {
        const world = make_world( { records: [ { babysit_id: `b1`, agent: `claude`, original_pwd: `/x`, thread_id: `t1` } ] } )
        world.live_state( `b1`, `e1` )
        const strand = ( request_id, body, age_ms = 0 ) => {
            const path = join( world.paths.inflight, `host--${ request_id }.json` )
            writeFileSync( path, JSON.stringify( { protocol: 1, request_id, ...body } ), { mode: 0o600 } )
            const at = new Date( Date.now() - age_ms )
            utimesSync( path, at, at )
        }

        // No receipt: never started, so it runs now
        strand( ID( 60 ), { kind: `notify`, thread_id: `t1`, level: `mute` } )
        // No receipt but too old: expired, not run
        strand( ID( 61 ), { kind: `notify`, thread_id: `t1`, level: `turn` }, 60_000 )
        // Quick kind claimed: died mid-run, uncertain, not re-run
        begin_receipt( ID( 62 ), { kind: `prefs` }, { root: world.host_root } )
        strand( ID( 62 ), { kind: `prefs`, patch: { pins: [ `x` ] } } )
        // Lifecycle claimed, child never started (no log, no result)
        begin_receipt( ID( 63 ), { kind: `close` }, { root: world.host_root } )
        strand( ID( 63 ), { kind: `close`, babysit_id: `b1`, epoch: `e1` } )
        // Lifecycle claimed, child started (log exists): left for its result
        begin_receipt( ID( 64 ), { kind: `close` }, { root: world.host_root } )
        mkdirSync( join( world.host_root, `ops` ), { recursive: true } )
        writeFileSync( join( world.host_root, `ops`, `${ ID( 64 ) }.log` ), `closing\n` )
        strand( ID( 64 ), { kind: `close`, babysit_id: `b1`, epoch: `e1` } )
        // Already settled: stays as it was
        begin_receipt( ID( 65 ), { kind: `notify` }, { root: world.host_root } )
        finish_receipt( ID( 65 ), { status: `done`, message: `Saved` }, { root: world.host_root } )
        strand( ID( 65 ), { kind: `notify`, thread_id: `t1`, level: `needs` } )

        await world.settle()

        expect( world.ops ).toEqual( [] )
        expect( read_prefs( { path: world.prefs_path } ) ).toMatchObject( { notify: { t1: `mute` }, pins: [] } )
        expect( read_receipt( ID( 60 ), { root: world.host_root } ) ).toMatchObject( { state: `done` } )
        expect( read_receipt( ID( 61 ), { root: world.host_root } ) ).toMatchObject( { state: `failed`, message: `Request expired` } )
        expect( read_receipt( ID( 62 ), { root: world.host_root } ) ).toMatchObject( { state: `failed`, message: expect.stringMatching( /Interrupted/ ) } )
        expect( read_receipt( ID( 63 ), { root: world.host_root } ) ).toMatchObject( { state: `failed`, message: expect.stringMatching( /before it started/ ) } )
        expect( read_receipt( ID( 64 ), { root: world.host_root } ).state ).toBe( `claimed` )
        expect( read_receipt( ID( 65 ), { root: world.host_root } ) ).toMatchObject( { state: `done`, message: `Saved` } )
        expect( readdirSync( world.paths.inflight ) ).toEqual( [] )
    } )

    it( `finishes receipts from results a previous dispatcher's child wrote`, async () => {
        const world = make_world()
        begin_receipt( ID( 50 ), { kind: `launch` }, { root: world.host_root } )
        mkdirSync( join( world.host_root, `ops` ), { recursive: true } )
        writeFileSync( join( world.host_root, `ops`, `${ ID( 50 ) }.result.json` ), JSON.stringify( { status: `done`, message: `Started api`, ref: { babysit_id: `b9` } } ) )
        await world.settle()
        expect( read_receipt( ID( 50 ), { root: world.host_root } ) ).toMatchObject( { state: `done`, message: `Started api`, ref: { babysit_id: `b9` } } )
    } )

} )

// ── Child operations ────────────────────────────────────────────────

describe( `__web-op`, () => {

    const make_child = () => {
        const bridge = make_directory()
        mkdirSync( join( bridge, `state` ) )
        const sessions = [ { babysit_id: `b1`, agent: `claude`, original_pwd: `/x`, tmux_session: `babysit-b1` } ]
        writeFileSync( join( bridge, `state`, `b1.json` ), JSON.stringify( { babysit_id: `b1`, epoch: `e1` } ) )
        const locks = []
        const fence = { load: id => sessions.find( session => session.babysit_id === id ) || null, lock: key => ( locks.push( key ), () => locks.push( `released` ) ) }
        return { bridge, sessions, locks, fence }
    }

    it( `closes under the lifecycle lock after re-checking the fence`, async () => {
        const { bridge, locks, fence } = make_child()
        const closed = []
        await run_web_op( { kind: `close`, babysit_id: `b1`, epoch: `e1` }, {
            bridge_dir: bridge, fence,
            close: async ( session, flags, seams ) => closed.push( { id: session.babysit_id, lock_free: seams.lock()() === undefined } ),
        } )
        expect( closed ).toEqual( [ { id: `b1`, lock_free: true } ] )
        expect( locks ).toEqual( [ `claude:/x`, `released` ] )

        await expect( run_web_op( { kind: `close`, babysit_id: `b1`, epoch: `old` }, { bridge_dir: bridge, fence, close: async () => closed.push( `again` ) } ) ).rejects.toThrow( REPLACED_MESSAGE )
        expect( closed ).toHaveLength( 1 )
    } )

    it( `archives: marks the launch and thread, pauses the queue, then closes under the fence`, async () => {
        const { bridge, locks, fence } = make_child()
        const threads_root = make_directory()
        const steps = []
        const result = await run_web_op( { kind: `archive`, babysit_id: `b1`, epoch: `e1`, thread_id: `t1` }, {
            bridge_dir: bridge, fence, threads_root,
            forget_snooze: id => steps.push( [ `unsnooze`, id ] ),
            update: ( id, fields ) => steps.push( [ `mark`, id, Object.keys( fields ) ] ),
            close: async session => steps.push( [ `close`, session.babysit_id, read_queue( `t1`, { root: threads_root } ).paused, Boolean( read_archived( `t1`, { root: threads_root } ) ) ] ),
        } )
        // The snooze goes only once the archive really happened
        expect( steps ).toEqual( [ [ `mark`, `b1`, [ `archived_at` ] ], [ `close`, `b1`, true, true ], [ `unsnooze`, `t1` ] ] )
        expect( locks ).toEqual( [ `claude:/x`, `released` ] )
        expect( result ).toMatchObject( { ref: { babysit_id: `b1`, thread_id: `t1` } } )

        // A stale epoch touches nothing
        await expect( run_web_op( { kind: `archive`, babysit_id: `b1`, epoch: `old`, thread_id: `t2` }, { bridge_dir: bridge, fence, threads_root, update: () => steps.push( `again` ), close: async () => steps.push( `again` ) } ) ).rejects.toThrow( REPLACED_MESSAGE )
        expect( steps ).toHaveLength( 3 )
        expect( read_archived( `t2`, { root: threads_root } ) ).toBe( null )
    } )

    it( `archive drops the snooze from the thread owner's prefs`, async () => {
        const { bridge, sessions, fence } = make_child()
        const paths = []
        const archive = () => run_web_op( { kind: `archive`, babysit_id: `b1`, epoch: `e1`, thread_id: `t1` }, {
            bridge_dir: bridge, fence, threads_root: make_directory(),
            forget_snooze: ( id, { path } ) => paths.push( path ),
            update: () => {}, close: async () => {},
        } )
        await archive()
        sessions[0].owner = `u_0000000000aa`
        await archive()
        expect( paths ).toEqual( [ prefs_path_for( `admin` ), prefs_path_for( `u_0000000000aa` ) ] )
        expect( paths[1] ).toContain( `/users/u_0000000000aa/web-prefs.json` )
    } )

    it( `archive rolls its marks back when the close fails: a running thread is never hidden`, async () => {
        const { bridge, fence } = make_child()
        const threads_root = make_directory()
        const updates = []
        await expect( run_web_op( { kind: `archive`, babysit_id: `b1`, epoch: `e1`, thread_id: `t3` }, {
            bridge_dir: bridge, fence, threads_root,
            forget_snooze: id => updates.push( [ id, `unsnoozed` ] ),
            update: ( id, fields ) => updates.push( [ id, fields.archived_at === null ? `cleared` : `set` ] ),
            close: async () => {
                throw new Error( `docker stop timed out` )
            },
        } ) ).rejects.toThrow( /docker stop timed out/ )
        expect( updates ).toEqual( [ [ `b1`, `set` ], [ `b1`, `cleared` ] ] )
        expect( read_archived( `t3`, { root: threads_root } ) ).toBe( null )
        expect( read_queue( `t3`, { root: threads_root } ).paused ).toBe( false )
    } )

    it( `restarts the exact launch, non-interactively, with a fenced close`, async () => {
        const { bridge, fence } = make_child()
        const seen = {}
        await run_web_op( { kind: `restart`, babysit_id: `b1`, epoch: `e1`, account: `work` }, {
            bridge_dir: bridge, fence,
            close: async ( session, options ) => Object.assign( seen, { closed: session.babysit_id, reason: options?.reason } ),
            restart: async ( cmd, seams ) => {
                seen.flags = cmd.flags
                seen.selected = ( await seams.select( `b1` ) ).babysit_id
                seen.asked = await seams.ask()
                seen.menu = seams.choose()
                // As restart_session does: the reason is what tells a restart from a person's close
                await seams.close( { babysit_id: `b1` }, { reason: `restart` } )
                seams.print( `Restarted b1.` )
            },
        } )
        expect( seen ).toEqual( {
            flags: { force: false, detach: true, batch: true, account: `work`, continue_prompt: false, no_continue: true, web_user: `admin` },
            selected: `b1`, asked: false, menu: undefined, closed: `b1`, reason: `restart`,
        } )
    } )

    it( `restarts with the sheet's options: modes replace the stored switches, continue nudges`, async () => {
        const { bridge, sessions, fence } = make_child()
        Object.assign( sessions[0], { modifiers: [ `yolo`, `clone` ], ports: [ `3000:3000` ], dns: `google`, launch_spec: { args: [ `--model`, `opus` ] } } )
        const seen = {}
        await run_web_op( { kind: `restart`, babysit_id: `b1`, epoch: `e1`, continue: true, options: { mode: `regular`, yolo: false, docker: true, adb: true, ios: false, mac: true, windows: false, ports: [ `8080:80` ] } }, {
            bridge_dir: bridge, fence,
            close: async () => {},
            restart: async ( cmd, seams ) => {
                seen.flags = cmd.flags
                seen.chosen = seams.choose()
            },
        } )
        expect( seen.flags ).toMatchObject( { continue_prompt: true, no_continue: false } )
        expect( seen.chosen.modes ).toMatchObject( {
            yolo: false, docker: true, adb: true, ios: false, mac: true, windows: false,
            // Fixed or untouched facts stay the session's
            clone: true, host: false, sandbox: false, mudbox: false, ports: [ `8080:80` ], dns: `google`,
        } )
    } )

    it( `builds restart modes from the session plus picks; an untouched sheet changes nothing`, () => {
        const session = { agent: `codex`, modifiers: [ `yolo`, `docker`, `adb` ], ports: [ `3000:3000` ], env_exclude: [ `A` ], env_known: [ `A`, `B` ], name: `api`, launch_spec: { log: `` } }
        // Untouched: the session as it runs; env left to resume (stored list + groups added since)
        const untouched = restart_options_modes( session, {} )
        expect( untouched ).toMatchObject( { yolo: true, docker: true, adb: true, mac: false, ports: [ `3000:3000` ], name: `api`, log: `` } )
        expect( untouched.env_exclude ).toBeFalsy()
        // Kinds one by one; mudbox, an explicit empty exclusion list (pass everything), new DNS
        expect( restart_options_modes( session, { adb: false, mac: true } ) ).toMatchObject( { adb: false, mac: true } )
        expect( restart_options_modes( session, { mode: `mudbox`, env_exclude: [], dns: `cf-general` } ) ).toMatchObject( { mudbox: true, sandbox: false, env_exclude: [], dns: `cf-general` } )
    } )

    it( `refuses impossible restarts before the close: clone to mudbox (legacy clones too), container picks on host runtime`, () => {
        expect( () => restart_options_modes( { agent: `claude`, modifiers: [ `clone` ] }, { mode: `mudbox` } ) ).toThrow( /regular mode/ )
        expect( () => restart_options_modes( { agent: `claude`, modifiers: [], clone_path: `/clones/x` }, { mode: `mudbox` } ) ).toThrow( /regular mode/ )
        expect( () => restart_options_modes( { agent: `claude`, modifiers: [ `host` ] }, { ports: [ `3000` ] } ) ).toThrow( /host-runtime/ )
        expect( () => restart_options_modes( { agent: `claude`, modifiers: [ `host` ] }, { docker: true } ) ).toThrow( /host-runtime/ )
        expect( () => restart_options_modes( { agent: `claude`, modifiers: [ `host` ] }, { dns: `cf-general` } ) ).toThrow( /host-runtime/ )
        expect( () => restart_options_modes( { agent: `claude`, modifiers: [ `host` ] }, { ignore_host_agents_md: true } ) ).toThrow( /AGENTS\.md/ )
        // A stored default DNS on a host record never becomes --dns
        expect( restart_options_modes( { agent: `claude`, modifiers: [ `host` ], dns: `cf-malware` }, {} ).dns ).toBeFalsy()
        expect( restart_options_modes( { agent: `claude`, modifiers: [ `host`, `yolo` ] }, { yolo: false } ) ).toMatchObject( { yolo: false, host: true } )
    } )

    it( `renders device, host-context, port and env flags for a web launch`, () => {
        expect( launch_argv( { agent: `claude`, adb: true, mac: true, ignore_host_agents_md: true, ports: [ `3000`, `8080:80` ], env_exclude: [ `GH_TOKEN`, `CF_API_TOKEN` ] } ) )
            .toEqual( [ `claude`, `--adb`, `--mac`, `--ignore-host-agents-md`, `--port=3000`, `--port=8080:80`, `--env-exclude=GH_TOKEN,CF_API_TOKEN` ] )
        expect( launch_argv( { agent: `codex`, host: true, env_exclude: [] } ) ).toEqual( [ `codex`, `--host`, `--env-exclude=` ] )
    } )

    it( `forks non-interactively with the pre-generated id, after re-checking the parent's fence`, async () => {
        const { bridge, sessions, fence } = make_child()
        const root = make_directory()
        sessions[0].original_pwd = make_repo( root, `app` )
        const forked = []
        const seams = {
            bridge_dir: bridge, fence, roots: () => [ root ],
            fork: async ( cmd, deps ) => {
                forked.push( { cmd, tty: deps.input.isTTY } )
                return { babysit_id: cmd.babysit_id, name: `api-fork` }
            },
        }
        const ops = make_directory()
        const message_path = join( ops, `m.message.txt` )
        writeFileSync( message_path, `only review` )
        const op = { kind: `fork`, parent_id: `b1`, parent_epoch: `e1`, babysit_id: `20261130-120000-aaaaaaaaaaaa`, agent: `claude`, mode: `regular`, clone: true, yolo: true, model: `sonnet`, message_path, result: join( ops, `m.result.json` ) }
        const result = await run_web_op( op, seams )
        // The message is read once, into the fork's prompt
        expect( forked[0].cmd.message ).toBe( `only review` )
        expect( existsSync( message_path ) ).toBe( false )
        expect( forked[0].cmd ).toMatchObject( { verb: `fork`, session_id: `b1`, agent: `claude`, batch: true, exact_parent: true, babysit_id: op.babysit_id, passthrough: [ `--model`, `sonnet` ], flags: { regular: true, clone: true, yolo: true, yes: true } } )
        expect( forked[0].tty ).toBe( false )
        expect( result ).toEqual( { message: `Forked into api-fork`, ref: { babysit_id: op.babysit_id, thread_id: op.babysit_id } } )

        // A refused fork still removes the person's message
        writeFileSync( message_path, `again` )
        await expect( run_web_op( { ...op, parent_epoch: `old` }, seams ) ).rejects.toThrow( REPLACED_MESSAGE )
        expect( existsSync( message_path ) ).toBe( false )
        // Only this op's own message file is ever read or removed: not one elsewhere, nor a sibling op's
        for( const other of [ join( make_directory(), `m.message.txt` ), join( ops, `n.message.txt` ) ] ) {
            writeFileSync( other, `keep` )
            await expect( run_web_op( { ...op, message_path: other }, seams ) ).rejects.toThrow( `Invalid message path` )
            expect( existsSync( other ) ).toBe( true )
        }
        // Roots are checked again in the child; a fork that never started is a failure
        await expect( run_web_op( { ...op, message_path: undefined }, { ...seams, roots: () => [] } ) ).rejects.toThrow( NO_ROOTS_MESSAGE )
        await expect( run_web_op( { ...op, message_path: undefined }, { ...seams, fork: async () => undefined } ) ).rejects.toThrow( `The fork did not start` )
        // An unnamed fork (unnamed parent) titles from the person's words, once it started
        const threads_root = make_directory()
        writeFileSync( message_path, `name me` )
        await run_web_op( op, { ...seams, threads_root, fork: async cmd => ( { babysit_id: cmd.babysit_id, name: null } ) } )
        expect( read_thread_meta( op.babysit_id, { root: threads_root } ).first_message ).toBe( `name me` )
        expect( forked ).toHaveLength( 1 )
    } )

    it( `launches detached with the pre-generated id, after re-authorizing`, async () => {
        const root = make_directory()
        const repo = make_repo( root, `app` )
        const started = []
        const result = await run_web_op( { kind: `launch`, workspace: repo, agent: `claude`, yolo: true, name: `api`, model: `sonnet`, effort: `high`, babysit_id: `20261130-120000-aaaaaaaaaaaa` }, {
            roots: () => [ root ],
            chdir: () => {},
            start: async cmd => ( started.push( cmd ), { babysit_id: cmd.babysit_id, thread_id: cmd.babysit_id } ),
        } )
        expect( started[0] ).toMatchObject( { verb: `start`, agent: `claude`, detached: true, batch: true, babysit_id: `20261130-120000-aaaaaaaaaaaa`, passthrough: [ `--model`, `sonnet`, `--effort`, `high` ], flags: { yolo: true, yes: true, name: `api` } } )
        expect( result.ref ).toEqual( { babysit_id: `20261130-120000-aaaaaaaaaaaa`, thread_id: `20261130-120000-aaaaaaaaaaaa` } )

        await run_web_op( { kind: `launch`, workspace: repo, agent: `codex`, model: `gpt-6.2-astra`, effort: `xhigh`, babysit_id: `20261130-120000-bbbbbbbbbbbb` }, {
            roots: () => [ root ],
            chdir: () => {},
            start: async cmd => ( started.push( cmd ), { babysit_id: cmd.babysit_id, thread_id: cmd.babysit_id } ),
        } )
        expect( started[1].passthrough ).toEqual( [ `--model`, `gpt-6.2-astra`, `-c`, `model_reasoning_effort="xhigh"` ] )

        await expect( run_web_op( { kind: `launch`, workspace: repo, agent: `claude`, babysit_id: `x` }, { roots: () => [], start: async () => started.push( `no` ) } ) ).rejects.toThrow( NO_ROOTS_MESSAGE )
        expect( started ).toHaveLength( 2 )
    } )

    it( `validates agent_launch_args in depth, keeps Codex effort recoverable/forkable, avoids duplicate effort flags, and reports bracketed models`, () => {
        // Defense in depth on malformed op payloads
        expect( () => agent_launch_args( { agent: `bogus` } ) ).toThrow( /Unsupported agent/ )
        expect( () => agent_launch_args( { agent: `claude`, model: `../etc` } ) ).toThrow( /Invalid model/ )
        expect( () => agent_launch_args( { agent: `codex`, effort: `high" -c evil=1` } ) ).toThrow( /Unsupported effort/ )

        // Codex launch with effort survives recovery_arguments without marking unsupported
        const codex = get_agent( `codex` )
        const codex_args = agent_launch_args( { agent: `codex`, model: `gpt-6.2-astra`, effort: `xhigh` } )
        const replay = recovery_arguments( codex, codex_args )
        expect( replay.unsupported ).toBe( false )
        expect( replay.args ).toEqual( [ `--model`, `gpt-6.2-astra`, `-c`, `model_reasoning_effort="xhigh"` ] )
        expect( launch_flag( replay.args, `effort` ) ).toBe( `xhigh` )
        // Arbitrary -c keys still mark unsupported
        expect( recovery_arguments( codex, [ `-c`, `sandbox_mode=danger-full-access` ] ).unsupported ).toBe( true )

        // Fork overrides Codex saved effort instead of duplicating it
        const merged = merge_fork_passthrough( { agent: `codex`, launch_spec: { args: replay.args } }, `codex`, [ `-c`, `model_reasoning_effort="low"` ] )
        expect( merged ).toEqual( [ `--model`, `gpt-6.2-astra`, `-c`, `model_reasoning_effort="low"` ] )

        // build_agent_command skips default effort when passthrough sets it
        const codex_cmd = build_agent_command( codex, { yolo: true }, codex_args )
        expect( codex_cmd.filter( arg => arg === `-c` ) ).toHaveLength( 1 )
        const claude_cmd = build_agent_command( get_agent( `claude` ), { yolo: true }, agent_launch_args( { agent: `claude`, model: `opus[1m]`, effort: `high` } ) )
        expect( claude_cmd.filter( arg => arg === `--effort` ) ).toHaveLength( 1 )
        expect( claude_cmd.filter( arg => arg === `--model` ) ).toHaveLength( 1 )

        // Bracketed Claude models round-trip through launch_flag
        expect( launch_flag( [ `--model`, `opus[1m]` ], `model` ) ).toBe( `opus[1m]` )
        expect( launch_flag( [ `--model`, `sonnet[1m]` ], `model` ) ).toBe( `sonnet[1m]` )
    } )

} )
