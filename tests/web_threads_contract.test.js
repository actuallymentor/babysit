import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import * as host_protocol from '../src/web_bridge/protocol.js'
import * as web_protocol from '../web/server/protocol.js'
import { publish_host_file, publish_thread, queue_snapshot, trim_entries } from '../src/web_bridge/publish.js'
import { initialize_web_bridge } from '../src/web_bridge/init.js'
import { web_bridge_paths } from '../src/web_bridge/paths.js'
import { BridgeStore, HOST_FILES as WEB_HOST_FILES } from '../web/server/bridge.js'
import { thread_id_of } from '../src/threads/identity.js'

const directories = []
const make_directory = () => {
    const directory = mkdtempSync( join( tmpdir(), `babysit-web-threads-` ) )
    directories.push( directory )
    return directory
}

afterEach( () => {
    while( directories.length ) rmSync( directories.pop(), { recursive: true, force: true } )
} )

const make_store = () => {
    const root = make_directory()
    initialize_web_bridge( { directory: root } )
    const paths = web_bridge_paths( root )
    const store = new BridgeStore( { heartbeat_ttl_ms: 15_000, request_dir: paths.requests, request_ttl_ms: 20_000, state_dir: paths.state } )
    clearInterval( store.cleanup_timer )
    return { root, paths, store }
}

const read_requests = paths => readdirSync( paths.requests, { withFileTypes: true } )
    .filter( entry => entry.isFile() && entry.name.endsWith( `.json` ) )
    .map( entry => ( { name: entry.name, body: JSON.parse( readFileSync( join( paths.requests, entry.name ), `utf8` ) ) } ) )

const session = { session_id: `session-1`, epoch: `epoch-1` }
const request_id = `9b2f6a1e-3c4d-4e5f-8a6b-7c8d9e0f1a2b`

describe( `web threads protocol`, () => {

    it( `ships a byte-identical copy in the web image`, () => {
        const host_source = readFileSync( new URL( `../src/web_bridge/protocol.js`, import.meta.url ), `utf8` )
        const web_source = readFileSync( new URL( `../web/server/protocol.js`, import.meta.url ), `utf8` )
        expect( web_source ).toBe( host_source )
        expect( Object.keys( web_protocol ).sort() ).toEqual( Object.keys( host_protocol ).sort() )
    } )

    it( `a copy that fails after minutes still shows its error, and a retry never fails a taken message`, () => {
        const { store } = make_store()
        const state = results => ( { ...session, capabilities: [ `attachments`, `files` ], attaching: true, results } )
        const id = `11111111-2222-4333-8444-555555555555`
        store.upload = () => ( { name: `${ id }.bin`, size: 1 } )
        const send = () => store.send( { session: state( [] ), text: `x`, attachments: [ { id, name: `a` } ], request_id } )
        send()

        // Taken by the monitor, answer lost: the same id again is the same send
        store.upload = () => null
        expect( send().request_id ).toBe( request_id )

        const tracked = store.pending.get( request_id )
        rmSync( tracked.request_path )
        tracked.created_at -= 5 * 60_000
        const shown = results => store.pending_for( state( results ) )
        expect( shown( [ { request_id, status: `accepted`, message: `Attaching…` } ] )[ 0 ].message ).toBe( `Attaching…` )
        // Its result was pushed out by newer ones: still attaching, not delivered
        expect( shown( [] )[ 0 ].message ).toBe( `Attaching…` )
        expect( shown( [ { request_id, status: `failed`, message: `Could not attach files` } ] )[ 0 ] ).toMatchObject( { status: `failed`, message: `Could not attach files` } )

        // Restarted meanwhile and never heard of again: not delivered, not sending
        tracked.attaching = true
        tracked.status = `accepted`
        expect( store.pending_for( { ...state( [] ), epoch: `next` } )[ 0 ].status ).toBe( `uncertain` )

        // Copies all done, its answer pushed out by newer ones: unknown, not still attaching
        tracked.attaching = true
        tracked.status = `accepted`
        expect( store.pending_for( { ...state( [] ), attaching: false } )[ 0 ].status ).toBe( `uncertain` )

        // No monitor took it: says so at once, and the same id is really sent again
        store.pending.delete( request_id )
        store.send( { session: state( [] ), text: `y`, request_id } )
        store.pending.get( request_id ).created_at -= 5 * 60_000
        store.cleanup_pending()
        expect( store.pending.get( request_id ) ).toMatchObject( { status: `timed_out`, attaching: false } )
        store.send( { session: state( [] ), text: `y`, request_id } )
        expect( store.pending.get( request_id ).status ).toBe( `pending` )
        store.pending.set( request_id, tracked )

        // Gone two minutes after it settled
        tracked.settled_at -= 3 * 60_000
        expect( shown( [] ) ).toEqual( [] )
    } )

    it( `the web server reads every host file the publisher writes`, () => {
        const { root, store } = make_store()
        for( const name of WEB_HOST_FILES ) {
            publish_host_file( name, { marker: name }, { directory: root } )
            expect( store.host_file( name ) ).toMatchObject( { marker: name } )
        }
    } )

    it( `round-trips every monitor request kind from the web writer to the host validator`, () => {
        const { paths, store } = make_store()
        const bodies = [
            { kind: `text`, text: `hello` },
            { kind: `text`, text: `files`, attachments: [ { id: request_id, name: `a b.pdf` }, { sha256: `a`.repeat( 64 ), name: `c.csv` } ] },
            { kind: `action`, action: `read` },
            { kind: `keys`, keys: [ `esc`, `enter` ] },
            { kind: `queue`, op: `add`, item: { id: `item-1`, text: `run tests`, trigger: `idle` } },
            { kind: `queue`, op: `add`, item: { id: `item-2`, text: `rebase`, trigger: `at`, at: `2026-12-01T07:00:00.000Z`, busy: `wait` } },
            { kind: `queue`, op: `move`, item_id: `item-2`, to: 0 },
            { kind: `queue`, op: `ack_uncertain`, item_id: `item-1`, resolution: `drop` },
            { kind: `queue`, op: `pause` },
            { kind: `report` },
            { kind: `report`, question: `What is left?`, context: [ { role: `user`, text: `Status?` }, { role: `assistant`, text: `Tests next` } ] },
        ]

        bodies.forEach( body => store.queue( session, body ) )

        const written = read_requests( paths )
        expect( written ).toHaveLength( bodies.length )
        for( const { name, body } of written ) {
            const [ , session_id, epoch, id ] = name.match( host_protocol.MONITOR_REQUEST_FILE )
            expect( { session_id, epoch, id } ).toEqual( { session_id: body.session_id, epoch: body.epoch, id: body.request_id } )
            expect( () => host_protocol.validate_monitor_request( body ) ).not.toThrow()
        }
    } )

    it( `round-trips every host request kind`, () => {
        const { paths, store } = make_store()
        const bodies = [
            { kind: `launch`, repo_key: `abc123`, agent: `claude`, mode: `regular`, yolo: true, loop: false, name: `api`, message: `start with tests`, preset_id: `p1`, model: `sonnet`, effort: `high` },
            { kind: `close`, babysit_id: `b1`, epoch: `e1` },
            { kind: `resume`, thread_id: `t1` },
            { kind: `recover`, babysit_id: `b1` },
            { kind: `dismiss`, babysit_id: `b1` },
            { kind: `restart`, babysit_id: `b1`, epoch: `e1`, force: true },
            { kind: `launch`, repo_key: `abc123`, agent: `codex`, adb: true, ignore_host_agents_md: true, host: false, ports: [ `3000`, `8080:80` ], env_exclude: [ `GH_TOKEN` ], dns: `google` },
            { kind: `restart`, babysit_id: `b1`, epoch: `e1`, mode: `mudbox`, yolo: true, docker: true, adb: false, ios: false, mac: true, windows: false, ignore_host_agents_md: false, ports: [], env_exclude: [], dns: `cf-malware`, account: `work`, continue: true },
            { kind: `freeze`, babysit_id: `b1`, epoch: `e1`, unfreeze: true },
            { kind: `archive`, babysit_id: `b1`, epoch: `e1` },
            { kind: `wake`, thread_id: `t1` },
            { kind: `wake`, thread_id: `t1`, text: `pick it up` },
            { kind: `wake`, thread_id: `t1`, wake_at: `2026-12-02T08:00:00.000Z` },
            { kind: `wake`, thread_id: `t1`, wake_at: null },
            { kind: `unarchive`, thread_id: `t1` },
            { kind: `rename`, thread_id: `t1`, name: `New name` },
            // Thread groups: a multi-agent launch, join a group, leave it
            { kind: `launch`, repo_key: `abc123`, agent: `codex`, message: `Find bugs`, group: `g-1a2b`, model: `gpt-5.5`, effort: `high` },
            { kind: `launch`, repo_key: `abc123`, agent: `antigravity`, group: `g-1a2b`, effort: `max` },
            { kind: `group`, thread_id: `t1`, group: `g-1a2b` },
            { kind: `group`, thread_id: `t1` },
            { kind: `account`, babysit_id: `b1`, epoch: `e1`, account: `work` },
            { kind: `prefs`, patch: { pins: [ `t1` ], view: { sort: `state`, group_repo: true } } },
            { kind: `prefs`, patch: { prompts: [ { id: `p1`, name: `Keep going`, body: `Keep going` } ], last_prompt: `p1`, last_launch_prompt: `p1` } },
            { kind: `notify`, thread_id: `t1`, level: `mute` },
            { kind: `ask`, ask_id: `a1`, op: `respond`, text: `yes, ship it`, deliver: `now` },
            { kind: `ask`, ask_id: `a2`, op: `dismiss` },
            { kind: `queue`, thread_id: `t1`, op: `remove`, item_id: `i1` },
        ]

        bodies.forEach( body => store.host_request( body ) )

        const written = read_requests( paths )
        expect( written ).toHaveLength( bodies.length )
        for( const { name, body } of written ) {
            expect( name.match( host_protocol.HOST_REQUEST_FILE )[ 1 ] ).toBe( body.request_id )
            expect( () => host_protocol.validate_host_request( body ) ).not.toThrow()
        }
    } )

    it( `reuses a client operation id instead of double-submitting`, () => {
        const { paths, store } = make_store()
        store.host_request( { kind: `close`, babysit_id: `b1`, epoch: `e1` }, { request_id } )
        store.host_request( { kind: `close`, babysit_id: `b1`, epoch: `e1` }, { request_id } )
        expect( read_requests( paths ) ).toHaveLength( 1 )
    } )

    it( `refuses malformed requests before they reach the bridge`, () => {
        const { paths, store } = make_store()
        const bad = [
            () => store.queue( session, { kind: `keys`, keys: [ `rm -rf` ] } ),
            () => store.queue( session, { kind: `queue`, op: `add`, item: { id: `x`, text: `t`, trigger: `at` } } ),
            () => store.queue( session, { kind: `text`, text: `hi`, extra: true } ),
            () => store.host_request( { kind: `launch`, repo_key: `r`, agent: `claude`, config: `/tmp/evil.yaml` } ),
            () => store.host_request( { kind: `launch`, repo_key: `../etc`, agent: `claude` } ),
            () => store.host_request( { kind: `launch`, repo_key: `r`, agent: `claude`, clone: true, mode: `sandbox` } ),
            () => store.host_request( { kind: `prefs`, patch: { pins: [ `a/b` ] } } ),
            () => store.host_request( { kind: `ask`, ask_id: `a1`, op: `dismiss`, text: `no` } ),
            () => store.host_request( { kind: `wake`, thread_id: `t1`, wake_at: `soon` } ),
            () => store.host_request( { kind: `wake`, thread_id: `../t1` } ),
            () => store.host_request( { kind: `unarchive`, thread_id: `t1`, text: `x` } ),
            () => store.host_request( { kind: `group`, thread_id: `t1`, group: `../g` } ),
            () => store.host_request( { kind: `group`, group: `g1` } ),
            () => store.host_request( { kind: `group`, thread_id: `t1`, group: `g1`, name: `x` } ),
            () => store.host_request( { kind: `launch`, repo_key: `r`, agent: `claude`, group: `` } ),
            () => store.host_request( { kind: `launch`, repo_key: `r`, agent: `opencode`, effort: `high` } ),
            () => store.host_request( { kind: `launch`, repo_key: `r`, agent: `claude`, model: `--dangerous` } ),
            () => store.queue( session, { kind: `report`, question: `` } ),
            () => store.queue( session, { kind: `report`, context: [ { role: `user`, text: `x`, extra: 1 } ] } ),
        ]
        for( const attempt of bad ) expect( attempt ).toThrow()
        expect( read_requests( paths ) ).toHaveLength( 0 )
    } )

    it( `publishes thread and host documents the web reads back`, () => {
        const { root, store } = make_store()
        const entries = Array.from( { length: 600 }, ( _, i ) => ( { id: `e${ i }`, at: `2026-11-30T00:00:00.000Z`, kind: `reply`, text: `reply ${ i }` } ) )
        publish_thread( { thread_id: `t1`, launches: [ `b1` ], entries, plan: [ { text: `Ship`, status: `done` } ], plan_at: `2026-11-30T01:00:00.000Z` }, { directory: root } )
        publish_host_file( `prefs`, { pins: [ `t1` ] }, { directory: root } )

        const thread = store.thread( `t1` )
        expect( thread.entries ).toHaveLength( 500 )
        expect( thread.entries.at( -1 ).id ).toBe( `e599` )
        expect( thread.truncated ).toBe( true )
        // The plan's stamp survives publishing: closed threads still know when their plan finished
        expect( thread.plan_at ).toBe( `2026-11-30T01:00:00.000Z` )
        expect( store.host_file( `prefs` ).pins ).toEqual( [ `t1` ] )
        expect( store.thread( `../t1` ) ).toBeNull()
        expect( store.host_file( `secrets` ) ).toBeNull()
        // Published files never show up as sessions
        expect( store.sessions() ).toEqual( [] )
    } )

    it( `trims thread documents by bytes as well as count`, () => {
        const big = Array.from( { length: 40 }, ( _, i ) => ( { id: `e${ i }`, text: `x`.repeat( 60_000 ) } ) )
        const kept = trim_entries( big )
        expect( kept.length ).toBeLessThan( 40 )
        expect( kept.at( -1 ).id ).toBe( `e39` )
    } )

} )

describe( `thread identity`, () => {

    it( `uses the stored thread id, or walks resumed_from to the root`, () => {
        const records = {
            a: { babysit_id: `a` },
            b: { babysit_id: `b`, resumed_from: `a` },
            c: { babysit_id: `c`, resumed_from: `b` },
            d: { babysit_id: `d`, resumed_from: `c`, thread_id: `a` },
        }
        const load = id => records[ id ] || null
        expect( thread_id_of( records.c, load ) ).toBe( `a` )
        expect( thread_id_of( records.d, load ) ).toBe( `a` )
        expect( thread_id_of( { babysit_id: `x`, resumed_from: `gone` }, load ) ).toBe( `x` )
    } )

} )

describe( `thread sender name: handler → publish → web normalize → label`, () => {

    const OWN = `20261210-114438-626f0ae3206c`
    const PREFIX = `[From thread "Lead" (626f0ae3) via babysit threads, not the user] `

    // The web normalizes what the monitor publishes, through the real store
    const normalized = queue => {
        const directory = make_directory()
        const store = new BridgeStore( { request_dir: directory, state_dir: directory, request_ttl_ms: 20_000, heartbeat_ttl_ms: 15_000 } )
        clearInterval( store.cleanup_timer )
        writeFileSync( join( directory, `s.json` ), JSON.stringify( { protocol: 1, session_id: `s`, epoch: `epoch`, activity: `idle`, queue } ) )
        return store.session( `s` ).queue.items
    }

    it( `carries from_name for thread items only and labels with it`, async () => {
        const { thread_sender, thread_message_text } = await import( '../web/src/modules/format.js' )
        const snapshot = queue_snapshot( { items: [
            { id: `thread-1`, text: `${ PREFIX }rebase please`, trigger: `idle`, busy: `wait`, state: `pending`, source: `thread`, meta: { from_thread: OWN, from_name: `Lead`, secret: `x` } },
            // Old item: only the id
            { id: `thread-2`, text: `${ PREFIX }old`, trigger: `idle`, busy: `wait`, state: `pending`, source: `thread`, meta: { from_thread: OWN } },
            // Not a thread item: meta never published
            { id: `web-1`, text: `hi`, trigger: `idle`, busy: `wait`, state: `pending`, source: `web`, meta: { from_thread: OWN, from_name: `Spoof` } },
        ] } )
        expect( snapshot.items.map( item => item.meta ) ).toEqual( [ { from_thread: OWN, from_name: `Lead` }, { from_thread: OWN }, undefined ] )

        const items = normalized( snapshot )
        expect( items.map( item => item.meta ) ).toEqual( [ { from_thread: OWN, from_name: `Lead` }, { from_thread: OWN }, undefined ] )
        expect( thread_sender( items[0].meta ) ).toBe( `Lead` )
        // The handle is the id's random tail, not its date
        expect( thread_sender( items[1].meta ) ).toBe( `626f0ae3` )
        expect( thread_sender( {} ) ).toBe( `thread` )
        // The web shows the message without the prefix; the agent got it whole
        expect( items[0].text ).toBe( `${ PREFIX }rebase please` )
        expect( thread_message_text( items[0].text, `thread` ) ).toBe( `rebase please` )
        expect( thread_message_text( items[0].text, `web` ) ).toBe( items[0].text )
    } )

    it( `the web bounds and cleans from_name, and never takes it from a non-thread item`, () => {
        const hidden = `${ String.fromCodePoint( 0x202e ) }${ String.fromCodePoint( 0x200b ) }${ String.fromCodePoint( 0xe0041 ) }`
        const items = normalized( { items: [
            { id: `a`, text: `x`, source: `thread`, meta: { from_thread: OWN, from_name: `Le${ hidden }ad${ `n`.repeat( 100 ) }` } },
            { id: `b`, text: `x`, source: `web`, meta: { from_thread: OWN, from_name: `Spoof` } },
            { id: `c`, text: `x`, source: `thread`, meta: { from_thread: `../../bad id`, from_name: hidden } },
        ] } )
        expect( items[0].meta.from_name ).toBe( `Lead${ `n`.repeat( 56 ) }` )
        expect( items[1].meta ).toBeUndefined()
        expect( items[2].meta ).toBeUndefined()
    } )

} )
