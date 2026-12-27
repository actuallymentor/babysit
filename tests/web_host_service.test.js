import { afterEach, describe, expect, it } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import {
    install_dispatcher_service, read_dispatcher_status, remove_dispatcher_service,
    render_dispatcher_launch_agent, render_dispatcher_unit, resolve_dispatcher_service,
} from '../src/web_host/service.js'
import { detect_scope } from '../src/web_host/spawn.js'
import { build_asks, create_publisher, retire_brief, retire_pictures } from '../src/web_host/publisher.js'
import { append_journal, update_thread_meta } from '../src/threads/journal.js'
import { apply_queue_op, mutate_queue } from '../src/threads/queue.js'
import { archive_thread } from '../src/threads/archive.js'
import { publish_thread } from '../src/web_bridge/publish.js'
import { add_ask, dismiss_ask, repo_key_for } from '../src/asks/store.js'
import { patch_prefs } from '../src/web_host/prefs.js'
import { cmd_rename } from '../src/cli/rename.js'
import { checked_display_name, rename_thread } from '../src/web_host/rename.js'

const directories = []
const make_directory = () => {
    const directory = mkdtempSync( join( tmpdir(), `babysit-web-host-` ) )
    directories.push( directory )
    return directory
}

afterEach( () => {
    while( directories.length ) rmSync( directories.pop(), { recursive: true, force: true } )
} )

// ── Service ─────────────────────────────────────────────────────────

describe( `dispatcher service`, () => {

    const command = [ `/usr/bin/node`, `/opt/babysit/src/index.js` ]

    it( `renders a systemd unit that never takes web-launched sessions down`, () => {
        const unit = render_dispatcher_unit( { command, environment: { PATH: `/usr/bin:/bin`, BABYSIT_HOME: `/srv/b%y` } } )
        expect( unit ).toContain( `Type=simple` )
        expect( unit ).toContain( `Restart=always` )
        expect( unit ).toContain( `KillMode=process` )
        expect( unit ).toContain( `ExecStart="/usr/bin/node" "/opt/babysit/src/index.js" web serve` )
        expect( unit ).toContain( `Environment="BABYSIT_HOME=/srv/b%%y"` )
        expect( unit ).toContain( `WantedBy=default.target` )
        expect( () => render_dispatcher_unit( { command: [ `node` ] } ) ).toThrow( /absolute/ )
    } )

    it( `renders a launchd agent that keeps alive and abandons its process group`, () => {
        const plist = render_dispatcher_launch_agent( { command, environment: { PATH: `/usr/bin` }, log_path: `/Users/me/Library/Logs/babysit-web.log` } )
        expect( plist ).toContain( `<key>AbandonProcessGroup</key>\n    <true/>` )
        expect( plist ).toContain( `<key>KeepAlive</key>\n    <true/>` )
        expect( plist ).toContain( `<string>web</string>\n        <string>serve</string>` )
        expect( plist ).toContain( `<string>dev.babysit.web</string>` )
    } )

    it( `installs, restarts, reports and removes through seams only`, async () => {
        const home = make_directory()
        const service = resolve_dispatcher_service( { platform: `linux`, home, exists: path => path === `/run/systemd/system` } )
        expect( service ).toMatchObject( { kind: `systemd`, label: `babysit-web.service`, installed: false } )
        expect( resolve_dispatcher_service( { platform: `win32`, home } ) ).toBeNull()

        const calls = []
        const execute = async ( name, args ) => ( calls.push( [ name, ...args ].join( ` ` ) ), `active` )
        const lines = await install_dispatcher_service( { service, command, environment: {}, execute, uid: 1000, home } )
        expect( readFileSync( service.file, `utf8` ) ).toContain( `KillMode=process` )
        expect( calls ).toEqual( [
            `systemctl --user daemon-reload`,
            `systemctl --user enable babysit-web.service`,
            `systemctl --user restart babysit-web.service`,
            `loginctl enable-linger 1000`,
        ] )
        expect( lines[0] ).toContain( `enabled babysit-web.service` )

        expect( await read_dispatcher_status( { service: { ...service, installed: true }, execute } ) ).toBe( `installed, active (babysit-web.service)` )
        expect( await read_dispatcher_status( { service, execute } ) ).toContain( `not installed` )
        expect( await read_dispatcher_status( { service: null } ) ).toContain( `unsupported` )

        calls.length = 0
        const removed = []
        await remove_dispatcher_service( { service, execute, remove: path => removed.push( path ) } )
        expect( calls ).toEqual( [ `systemctl --user disable --now babysit-web.service`, `systemctl --user daemon-reload` ] )
        expect( removed ).toEqual( [ service.file ] )
    } )

    it( `detects systemd scopes only where systemd runs`, async () => {
        expect( await detect_scope( { platform: `darwin` } ) ).toBe( false )
        expect( await detect_scope( { platform: `linux`, exists: () => false } ) ).toBe( false )
        expect( await detect_scope( { platform: `linux`, exists: () => true, execute: async () => `` } ) ).toBe( true )
        expect( await detect_scope( { platform: `linux`, exists: () => true, execute: async () => {
            throw new Error( `no bus` )
        } } ) ).toBe( false )
    } )

} )

// ── Publisher ───────────────────────────────────────────────────────

describe( `publisher`, () => {

    const make_publisher = ( overrides = {} ) => {
        const base = make_directory()
        const threads_root = join( base, `threads` )
        const asks_root = join( base, `asks` )
        const prefs_path = join( base, `prefs.json` )
        const files = {}
        const threads = {}
        const sessions = [
            { babysit_id: `live-2`, thread_id: `live-1`, agent: `claude`, name: `Live one`, original_pwd: `/code/app`, tmux_session: `babysit-live`, started_at: `2026-11-30T09:00:00.000Z`, stuck_at: `2026-11-30T09:30:00.000Z` },
            { babysit_id: `live-1`, agent: `claude`, original_pwd: `/code/app`, tmux_session: `babysit-live-old`, superseded_by: `live-2`, started_at: `2026-11-30T08:00:00.000Z` },
            { babysit_id: `done-1`, agent: `codex`, name: `Finished`, original_pwd: `/code/lib`, tmux_session: `babysit-done`, started_at: `2026-11-29T08:00:00.000Z`, closed_at: `2026-11-29T12:00:00.000Z` },
        ]
        const ingested = []
        const publisher = create_publisher( {
            threads_root, asks_root, prefs_path, artifacts_root: join( base, `artifacts` ), files_root: join( base, `files` ),
            bridge_dir: join( base, `bridge` ),
            now: () => Date.parse( `2026-11-30T12:00:00.000Z` ),
            roots: () => [ `/code` ],
            sessions: () => sessions,
            live_tmux: async () => new Set( [ `babysit-live` ] ),
            catalog: () => ( { repos: [ { key: `k1`, path: `/code/app`, real: `/code/app`, name: `app`, recent_at: null } ], presets: [ { id: `p1`, repo_key: `k1`, label: `babysit.yaml`, path: `/code/app/babysit.yaml` } ] } ),
            recover_candidates: async () => [ { id: `done-1`, status: `blocked`, reason: `Intentionally closed` }, { id: `live-2`, status: `active` } ],
            archive_root: () => base,
            ingest: async options => ingested.push( options ),
            version: `9.9.9`,
            publish: ( name, body ) => files[ name ] = body,
            publish_thread_fn: thread => threads[ thread.thread_id ] = thread,
            ...overrides,
        } )
        return { base, threads_root, asks_root, prefs_path, files, threads, publisher, ingested }
    }

    it( `history says which threads are closed for good, not mid-restart or crashed`, async () => {
        const ended = { agent: `claude`, original_pwd: `/code/app`, started_at: `2026-11-30T08:00:00.000Z`, closed_at: `2026-11-30T11:59:59.000Z` }
        const world = make_publisher( { sessions: () => [
            { ...ended, babysit_id: `user`, tmux_session: `t-user`, expected_open: false, close_reason: `user` },
            { ...ended, babysit_id: `exited`, tmux_session: `t-exited`, expected_open: false, close_reason: `agent_exit` },
            { ...ended, babysit_id: `restart`, tmux_session: `t-restart`, expected_open: false, close_reason: `restart` },
            { ...ended, babysit_id: `crash`, tmux_session: `t-crash`, expected_open: true },
        ] } )
        await world.publisher.publish_all()
        await world.publisher.settled()
        expect( Object.fromEntries( world.files.fleet.history.map( ( { thread_id, closed } ) => [ thread_id, closed ] ) ) ).toEqual( { user: true, exited: true, restart: false, crash: false } )
    } )

    it( `fleet carries model suggestions; a failing source publishes none`, async () => {
        const world = make_publisher( { models: () => ( { codex: [ `gpt-6.3-astra` ] } ) } )
        await world.publisher.publish_all()
        expect( world.files.fleet.models ).toEqual( { codex: [ `gpt-6.3-astra` ] } )

        const broken = make_publisher( { models: () => {
            throw new Error( `unreadable` )
        } } )
        await broken.publisher.publish_all()
        expect( broken.files.fleet.models ).toEqual( {} )
    } )

    it( `fleet names each agent's defaults; unknown or unlaunchable values and a failing source publish none`, async () => {
        const world = make_publisher( { defaults: () => ( {
            claude: { model: `opus`, effort: `medium` },
            codex: { model: null, isolated_model: `--yolo`, effort: `medium` },
            opencode: { model: `` },
        } ) } )
        await world.publisher.publish_all()
        expect( world.files.fleet.defaults ).toEqual( { claude: { model: `opus`, effort: `medium` }, codex: { effort: `medium` } } )

        for( const defaults of [ () => {
            throw new Error( `unreadable` )
        }, () => [ `not`, `an`, `object` ] ] ) {
            const broken = make_publisher( { defaults } )
            await broken.publisher.publish_all()
            expect( broken.files.fleet.defaults ).toEqual( {} )
        }
    } )

    it( `closed thread docs carry the dormant queue and republish when it is edited`, async () => {
        const world = make_publisher()
        mutate_queue( `done-1`, queue => apply_queue_op( queue, { op: `add`, item: { id: `q1`, text: `pick it up tomorrow`, trigger: `idle` } }, { source: `web` } ), { root: world.threads_root } )

        await world.publisher.publish_all()
        await world.publisher.settled()
        expect( world.threads[ `done-1` ].queue.items ).toMatchObject( [ { id: `q1`, text: `pick it up tomorrow` } ] )
        expect( world.files.fleet.history[0].queue ).toMatchObject( { count: 1, paused: false, uncertain: 0 } )

        // The real writer: allowlisted fields plus the store revision
        const bridge = join( world.base, `bridge` )
        publish_thread( { ...world.threads[ `done-1` ] }, { directory: bridge } )
        const doc = JSON.parse( readFileSync( join( bridge, `state`, `threads`, `done-1.json` ), `utf8` ) )
        expect( doc.queue ).toEqual( { rev: expect.any( Number ), paused: false, items: [ { id: `q1`, text: `pick it up tomorrow`, trigger: `idle`, at: null, busy: `wait`, state: `pending`, source: `web` } ] } )

        // A dispatcher queue edit (journal unchanged) must republish the doc
        delete world.threads[ `done-1` ]
        mutate_queue( `done-1`, queue => apply_queue_op( queue, { op: `pause` } ), { root: world.threads_root } )
        await world.publisher.publish_all()
        expect( world.threads[ `done-1` ]?.queue.paused ).toBe( true )
        expect( world.files.fleet.history[0].queue.paused ).toBe( true )
    } )

    it( `drops the retired brief.json a host published before 2.39`, () => {
        const base = make_directory()
        const host = join( base, `state`, `host` )
        mkdirSync( host, { recursive: true } )
        writeFileSync( join( host, `brief.json` ), `{}` )
        writeFileSync( join( host, `fleet.json` ), `{}` )

        retire_brief( base )

        expect( existsSync( join( host, `brief.json` ) ) ).toBe( false )
        expect( existsSync( join( host, `fleet.json` ) ) ).toBe( true )

        // Gone already, or unremovable: never throws (startup must not depend on it)
        expect( () => retire_brief( base ) ).not.toThrow()
        mkdirSync( join( host, `brief.json`, `nested` ), { recursive: true } )
        expect( () => retire_brief( base ) ).not.toThrow()
    } )

    it( `drops the repository pictures 2.81 stored, and nothing beside them`, () => {
        const bridge_dir = make_directory()
        const babysit_dir = make_directory()
        const state = join( bridge_dir, `state` )
        mkdirSync( join( state, `pictures` ), { recursive: true } )
        mkdirSync( join( state, `images` ), { recursive: true } )
        writeFileSync( join( state, `pictures`, `abc.svg` ), `<svg/>` )
        writeFileSync( join( babysit_dir, `pictures.json` ), `{}` )
        writeFileSync( join( babysit_dir, `keep.json` ), `{}` )

        retire_pictures( { bridge_dir, babysit_dir } )
        expect( existsSync( join( state, `pictures` ) ) ).toBe( false )
        expect( existsSync( join( babysit_dir, `pictures.json` ) ) ).toBe( false )
        expect( existsSync( join( state, `images` ) ) ).toBe( true )
        expect( existsSync( join( babysit_dir, `keep.json` ) ) ).toBe( true )

        // Gone already, or unremovable: startup goes on
        mkdirSync( join( babysit_dir, `pictures.json`, `nested` ), { recursive: true } )
        expect( () => retire_pictures( { bridge_dir, babysit_dir } ) ).not.toThrow()
    } )

    it( `publishes fleet, prefs and asks shapes, only on change`, async () => {
        const world = make_publisher()
        update_thread_meta( `done-1`, { summary: `Shipped the parser` }, { root: world.threads_root } )
        append_journal( `done-1`, [ { kind: `reply`, text: `All done`, at: `2026-11-29T11:00:00.000Z` } ], { root: world.threads_root } )
        add_ask( { repo: `/code/app`, thread_id: `live-1`, babysit_id: `live-2`, agent: `claude`, text: `Merge it?` }, { root: world.asks_root } )
        patch_prefs( { pins: [ `live-1` ] }, { path: world.prefs_path } )

        expect( ( await world.publisher.publish_all() ).sort() ).toEqual( [ `artifacts`, `asks`, `files`, `fleet`, `prefs`, `recent_threads` ] )
        await world.publisher.settled()

        const { fleet, asks, prefs } = world.files
        // The brief is gone: no host file for it
        expect( world.files.brief ).toBeUndefined()
        expect( fleet ).toMatchObject( {
            roots: [ `/code` ],
            repos: [ { key: `k1`, path: `/code/app`, name: `app`, recent_at: null, kind: `repo` } ],
            presets: [ { id: `p1`, repo_key: `k1`, label: `babysit.yaml` } ],
            version: `9.9.9`,
        } )
        // Presets never carry paths
        expect( fleet.presets[0].path ).toBeUndefined()
        expect( fleet.history ).toEqual( [ {
            thread_id: `done-1`, owner: `admin`, ready_to_merge: false, name: `Finished`, agent: `codex`, repo_key: repo_key_for( `/code/lib` ), directory: `code/lib`, workspace_kind: `folder`,
            isolated: false, sandbox: false,
            closed_at: `2026-11-29T12:00:00.000Z`, closed: true, summary: `Shipped the parser`, group: null, launches: [ `done-1` ],
            queue: { count: 0, paused: false, uncertain: 0, rev: 0 },
            archived: null, disk_bytes: null,
        } ] )
        expect( fleet.host_kinds ).toEqual( expect.arrayContaining( [ `archive`, `wake`, `unarchive` ] ) )
        expect( fleet.host_features ).toContain( `prompts` )
        expect( fleet.host_features ).toContain( `sections` )
        expect( fleet.host_features ).toContain( `loop_countdown` )
        expect( fleet.host_features ).toContain( `launch_model` )
        expect( fleet.host_features ).toContain( `launch_prompt` )
        expect( fleet.host_features ).toContain( `long_notes` )
        expect( fleet.host_features ).toContain( `files` )
        // Thread groups: launch `group` + the `group` op; launch `model`/`effort`
        expect( fleet.host_features ).toEqual( expect.arrayContaining( [ `groups`, `launch_model` ] ) )
        expect( fleet.host_kinds ).toContain( `group` )
        expect( prefs.pins ).toEqual( [ `live-1` ] )
        expect( prefs ).not.toHaveProperty( `brief_seen_at` )
        expect( asks.asks ).toMatchObject( [ { text: `Merge it?`, repo_name: `app`, status: `open` } ] )

        // Closed thread docs come from the full journal
        expect( world.threads[ `done-1` ] ).toMatchObject( { launches: [ `done-1` ], name: `Finished`, summary: `Shipped the parser`, entries: [ { text: `All done` } ] } )
        expect( world.threads[ `live-1` ] ).toBeUndefined()

        // Nothing changed: nothing rewritten (recover candidates arrived in the background)
        await world.publisher.publish_all()
        expect( await world.publisher.publish_all() ).toEqual( [] )
        expect( world.files.fleet.recover ).toEqual( [ { id: `done-1`, name: `Finished`, owner: `admin`, status: `blocked`, blockers: [ `Intentionally closed` ] } ] )

        // Grouping a closed thread (meta only) republishes its history row
        update_thread_meta( `done-1`, { group: `g1` }, { root: world.threads_root } )
        expect( await world.publisher.publish_all() ).toContain( `fleet` )
        expect( world.files.fleet.history[0].group ).toBe( `g1` )
    } )

    it( `drops a dismissed (closed) launch from Recover at the next publish`, async () => {
        const records = [
            { babysit_id: `gone-1`, agent: `claude`, name: `Given up`, original_pwd: `/code/app`, tmux_session: `babysit-gone`, started_at: `2026-11-29T08:00:00.000Z` },
            { babysit_id: `lost-1`, agent: `claude`, name: `Crashed`, original_pwd: `/code/app`, tmux_session: `babysit-lost`, started_at: `2026-11-29T08:00:00.000Z` },
        ]
        const world = make_publisher( {
            sessions: () => records,
            recover_candidates: async () => [ { id: `gone-1`, status: `recoverable` }, { id: `lost-1`, status: `recoverable` } ],
        } )
        await world.publisher.publish_all()
        await world.publisher.settled()
        await world.publisher.publish_all()
        expect( world.files.fleet.recover.map( candidate => candidate.id ) ).toEqual( [ `gone-1`, `lost-1` ] )

        // No wait for the slow candidate refresh
        Object.assign( records[0], { expected_open: false, close_reason: `user` } )
        await world.publisher.publish_all()
        expect( world.files.fleet.recover.map( candidate => candidate.id ) ).toEqual( [ `lost-1` ] )
    } )

    it( `keeps archived threads out of Recover`, async () => {
        const world = make_publisher( {
            sessions: () => [
                { babysit_id: `kept-1`, agent: `claude`, name: `Put away`, original_pwd: `/code/app`, tmux_session: `babysit-kept`, started_at: `2026-11-29T08:00:00.000Z`, archived_at: `2026-11-29T09:00:00.000Z` },
                { babysit_id: `lost-1`, agent: `claude`, name: `Crashed`, original_pwd: `/code/app`, tmux_session: `babysit-lost`, started_at: `2026-11-29T08:00:00.000Z` },
            ],
            recover_candidates: async () => [ { id: `kept-1`, status: `recoverable` }, { id: `lost-1`, status: `recoverable` } ],
        } )
        await world.publisher.publish_all()
        await world.publisher.settled()
        await world.publisher.publish_all()
        expect( world.files.fleet.recover.map( candidate => candidate.id ) ).toEqual( [ `lost-1` ] )
    } )

    it( `flags archived history entries with their mark and a cached clone size`, async () => {
        const measured = []
        const world = make_publisher( {
            sessions: () => [
                { babysit_id: `done-1`, agent: `codex`, name: `Finished`, original_pwd: `/code/lib`, tmux_session: `babysit-done`, closed_at: `2026-11-29T12:00:00.000Z`, clone_path: `/clones/lib-1` },
                // `babysit archive`, then closed: the record's mark counts too
                { babysit_id: `cli-1`, agent: `claude`, original_pwd: `/code/app`, tmux_session: `babysit-cli`, closed_at: `2026-11-28T12:00:00.000Z`, archived_at: `2026-11-28T11:00:00.000Z` },
            ],
            measure: async path => ( measured.push( path ), 4_096 ),
        } )
        archive_thread( `done-1`, { root: world.threads_root, now: () => Date.parse( `2026-11-29T12:00:00.000Z` ) } )
        update_thread_meta( `done-1`, meta => ( { ...meta, where: { now: `Parked`, needs: ``, next: `Release notes`, at: `2026-11-29T11:00:00.000Z` }, archived: { ...meta.archived, wake_at: `2026-12-02T08:00:00.000Z` } } ), { root: world.threads_root } )

        await world.publisher.publish_all()
        // Unknown until the background measure lands (clone path missing here: null, not a guess)
        expect( world.files.fleet.history.map( entry => [ entry.thread_id, entry.archived, entry.disk_bytes ] ) ).toEqual( [
            [ `done-1`, { at: `2026-11-29T12:00:00.000Z`, wake_at: `2026-12-02T08:00:00.000Z` }, null ],
            [ `cli-1`, { at: `2026-11-28T11:00:00.000Z`, wake_at: null }, null ],
        ] )
        expect( world.threads[ `done-1` ] ).toMatchObject( { archived: { wake_at: `2026-12-02T08:00:00.000Z` }, where: { now: `Parked`, next: `Release notes` } } )

        // An existing clone gets measured once, then served from the cache
        const clone = join( world.base, `clone` )
        mkdirSync( clone )
        const with_clone = make_publisher( {
            sessions: () => [ { babysit_id: `done-1`, agent: `codex`, original_pwd: `/code/lib`, tmux_session: `babysit-done`, closed_at: `2026-11-29T12:00:00.000Z`, clone_path: clone, archived_at: `2026-11-29T12:00:00.000Z` } ],
            measure: async path => ( measured.push( path ), 4_096 ),
        } )
        await with_clone.publisher.publish_all()
        await with_clone.publisher.settled()
        await with_clone.publisher.publish_all()
        await with_clone.publisher.publish_all()
        expect( with_clone.files.fleet.history[0].disk_bytes ).toBe( 4_096 )
        expect( measured ).toEqual( [ clone ] )
    } )

    it( `backfills a closed thread without a journal through the ingester seam`, async () => {
        const world = make_publisher()
        await world.publisher.publish_all()
        await world.publisher.settled()
        expect( world.ingested ).toEqual( [ { thread_id: `done-1`, sessions: [ expect.objectContaining( { babysit_id: `done-1` } ) ], archive_root: world.base } ] )
        // Tried once per process
        await world.publisher.publish_all()
        await world.publisher.settled()
        expect( world.ingested ).toHaveLength( 1 )
    } )

    it( `keeps every open ask and the newest 50 closed`, () => {
        const root = make_directory()
        const asks = Array.from( { length: 55 }, ( _, i ) => add_ask( { repo: `/code/app`, thread_id: `t`, babysit_id: `b`, agent: `claude`, text: `ask ${ i }` }, { root, now: () => i * 1_000 } ) )
        asks.slice( 0, 53 ).forEach( ask => dismiss_ask( repo_key_for( `/code/app` ), ask.id, { root } ) )
        const published = build_asks( root )
        expect( published.filter( ask => ask.status === `open` ) ).toHaveLength( 2 )
        expect( published.filter( ask => ask.status === `dismissed` ) ).toHaveLength( 50 )
    }, 30_000 )

} )

// ── Rename ──────────────────────────────────────────────────────────

describe( `rename`, () => {

    it( `renames the thread's latest launch, its meta and the tmux bar`, async () => {
        const sessions = [
            { babysit_id: `b2`, resumed_from: `b1`, name: `old`, tmux_session: `babysit-b2`, original_pwd: `/code/app`, modifiers: [ `yolo` ] },
            { babysit_id: `b1`, name: `old`, original_pwd: `/code/app` },
        ]
        const updates = []
        const metas = []
        const labels = []
        const result = await rename_thread( `b1`, `  Billing refactor `, {
            list: () => sessions,
            update: ( id, fields ) => updates.push( [ id, fields ] ),
            update_meta: ( id, fields ) => metas.push( [ id, fields ] ),
            label: async ( target, text ) => labels.push( [ target, text ] ),
        } )
        expect( result ).toEqual( { thread_id: `b1`, babysit_id: `b2`, name: `Billing refactor` } )
        expect( updates ).toEqual( [ [ `b2`, { name: `Billing refactor` } ] ] )
        expect( metas ).toEqual( [ [ `b1`, { name: `Billing refactor` } ] ] )
        expect( labels[0][0] ).toBe( `babysit-b2` )
        expect( labels[0][1] ).toContain( `Billing refactor` )

        await expect( rename_thread( `nobody`, `x`, { list: () => sessions } ) ).rejects.toThrow( /No session/ )
        expect( () => checked_display_name( `123` ) ).toThrow( /digits/ )
        expect( () => checked_display_name( `a\u0007b` ) ).toThrow( /control/ )
        expect( () => checked_display_name( `x`.repeat( 81 ) ) ).toThrow( /longer/ )
    } )

    it( `babysit rename resolves any launch id to its thread`, async () => {
        const lines = []
        const renamed = []
        await cmd_rename( { session_id: `b2`, name: `New name` }, {
            select: async () => ( { babysit_id: `b2`, thread_id: `t1` } ),
            rename: async ( thread_id, name ) => ( renamed.push( [ thread_id, name ] ), { name } ),
            print: line => lines.push( line ),
        } )
        expect( renamed ).toEqual( [ [ `t1`, `New name` ] ] )
        expect( lines ).toEqual( [ `Renamed b2 to "New name".` ] )
    } )

} )
