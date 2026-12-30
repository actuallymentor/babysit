import { afterEach, describe, expect, it } from 'bun:test'
import {
    chmodSync,
    linkSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    opendirSync,
    readFileSync,
    readdirSync,
    realpathSync,
    rmSync,
    symlinkSync,
    utimesSync,
    writeFileSync,
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { create_web_bridge, launch_flag, open_web_bridge, web_bridge_initialized } from '../src/web_bridge/bridge.js'
import { add_api_key, list_api_keys, remove_api_key } from '../src/web_bridge/api_keys.js'
import { initialize_web_bridge } from '../src/web_bridge/init.js'
import { users_path, write_users } from '../src/users/store.js'
import { BridgeStore } from '../web/server/bridge.js'

const temporary_directories = []

const make_directory = () => {
    const directory = mkdtempSync( join( tmpdir(), `babysit-web-bridge-test-` ) )
    temporary_directories.push( directory )
    return directory
}

const make_session = () => ( {
    babysit_id: `20260904-120000-abcdef123456`,
    name: `Feature\u0000 one`,
    agent: `codex`,
    tmux_session: `babysit_feature_codex_1`,
    pwd: `/home/mentor/projects/babysit`,
    modifiers: [ `yolo`, `docker` ],
} )

const write_request = ( directory, request, { mtime = null } = {} ) => {
    const filename = `${ request.session_id }--${ request.epoch }--${ request.request_id }.json`
    const path = join( directory, `requests`, filename )
    writeFileSync( path, JSON.stringify( request ) )
    if( mtime ) utimesSync( path, mtime, mtime )
    return { filename, path }
}

const make_request = ( overrides = {} ) => ( {
    protocol: 1,
    session_id: `20260904-120000-abcdef123456`,
    epoch: `launch-epoch`,
    request_id: `123e4567-e89b-12d3-a456-426614174000`,
    kind: `text`,
    text: `Please continue\nwith the fix`,
    ...overrides,
} )

afterEach( () => {
    temporary_directories.splice( 0 ).forEach( directory => rmSync( directory, { recursive: true, force: true } ) )
} )

describe( `web bridge initialization`, () => {

    it( `creates private capabilities and persists only the token hash`, () => {
        const directory = make_directory()
        const first = initialize_web_bridge( {
            directory,
            random_bytes: () => Buffer.alloc( 32, 1 ),
        } )
        const access_text = readFileSync( first.paths.access, `utf8` )

        expect( first.token ).toHaveLength( 43 )
        expect( access_text ).not.toContain( first.token )
        expect( JSON.parse( access_text ) ).toMatchObject( {
            protocol: 1,
            role: `write`,
            token_sha256: `56d5fa7333f6d747db42c239407e5da4c32f4c79f35d092b134fd35a402d9c5c`,
        } )
        expect( [ first.paths.root, first.paths.access_dir, first.paths.state, first.paths.requests, first.paths.inflight ]
            .map( path => lstatSync( path ).mode & 0o777 ) ).toEqual( [ 0o700, 0o700, 0o700, 0o700, 0o700 ] )
        expect( lstatSync( first.paths.access ).mode & 0o777 ).toBe( 0o600 )
        expect( web_bridge_initialized( directory ) ).toBe( true )

        const rotated = initialize_web_bridge( {
            directory,
            random_bytes: () => Buffer.alloc( 32, 2 ),
        } )
        expect( rotated.token ).not.toBe( first.token )
        expect( readFileSync( rotated.paths.access, `utf8` ) ).not.toContain( first.access.token_sha256 )
    } )

    it( `refuses a bridge with group-readable capabilities`, () => {
        const directory = make_directory()
        const { paths } = initialize_web_bridge( { directory } )

        chmodSync( paths.access, 0o640 )

        expect( web_bridge_initialized( directory ) ).toBe( false )
    } )

    it( `does not follow a pre-existing directory symlink`, () => {
        const directory = make_directory()
        const outside = make_directory()
        symlinkSync( outside, join( directory, `state` ) )

        expect( () => initialize_web_bridge( { directory } ) ).toThrow( `not a real directory` )
        expect( lstatSync( outside ).mode & 0o777 ).toBe( 0o700 )
    } )

} )

describe( `web API keys`, () => {

    it( `stores only hashes, survives token rotation and revokes by name`, () => {
        const directory = make_directory()
        expect( () => add_api_key( `grafana`, { directory } ) ).toThrow( `babysit web init first` )

        const { paths } = initialize_web_bridge( { directory } )
        const key = add_api_key( `grafana`, { directory, random_bytes: () => Buffer.alloc( 32, 3 ) } )
        const stored = readFileSync( paths.api_keys, `utf8` )

        expect( key ).toStartWith( `bsk_` )
        expect( stored ).not.toContain( key )
        expect( lstatSync( paths.api_keys ).mode & 0o777 ).toBe( 0o600 )
        expect( list_api_keys( directory ).map( ( { name } ) => name ) ).toEqual( [ `grafana` ] )
        expect( () => add_api_key( `grafana`, { directory } ) ).toThrow( `already exists` )
        expect( () => add_api_key( `bad name`, { directory } ) ).toThrow( `API key name` )

        // Rotating the browser token keeps API keys
        initialize_web_bridge( { directory } )
        expect( list_api_keys( directory ) ).toHaveLength( 1 )
        expect( web_bridge_initialized( directory ) ).toBe( true )

        remove_api_key( `grafana`, { directory } )
        expect( list_api_keys( directory ) ).toEqual( [] )
        expect( () => remove_api_key( `grafana`, { directory } ) ).toThrow( `No API key named grafana` )
    } )

} )

describe( `per-session web bridge`, () => {

    const setup = ( options = {} ) => {
        const directory = make_directory()
        initialize_web_bridge( { directory } )
        const sent = []
        const read = []
        const bridge = create_web_bridge( {
            session: make_session(),
            tmux_target: `%42`,
            directory,
            epoch: `launch-epoch`,
            attachment_fn: async () => `detached`,
            send_text_fn: async ( ...args ) => sent.push( args ),
            mark_read_fn: async name => read.push( name ),
            // The saved workspace sits inside the configured web roots
            load_session_fn: () => ( { ...make_session(), pwd: directory } ),
            roots_fn: () => [ realpathSync( directory ) ],
            refresh_usage_fn: async () => false,
            list_sessions_fn: async () => [],
            ...options,
        } )
        return { bridge, directory, sent, read }
    }

    const read_state = ( directory, bridge ) => JSON.parse( readFileSync( join( directory, `state`, `${ bridge.session_id }.json` ), `utf8` ) )

    it( `publishes the watch listing: recency, unread, idle list, frozen and title`, async () => {
        const now = Date.parse( `2026-10-13T12:00:00Z` )
        const tmux = {
            name: make_session().tmux_session, agent_status: `idle`, unread: true,
            last_opened: now / 1_000 - 60, idle_since: now / 1_000 - 2 * 86_400, shelved_since: null, pane_title: `✳ Fix the parser`,
        }
        const { bridge, directory } = setup( {
            now_fn: () => now,
            list_sessions_fn: async () => [ { ...tmux, name: `babysit_other` }, tmux ],
            load_session_fn: () => ( { ...make_session(), frozen_at: null } ),
        } )

        await bridge.publish( { output: `ready`, activity: `idle` } )

        expect( read_state( directory, bridge ) ).toMatchObject( {
            last_opened: tmux.last_opened,
            unread: true,
            // Idle over a day: the condensed list, exactly as watch decides it
            parked: true,
            status: null,
            title: `Fix the parser`,
        } )
    } )

    it( `refuses input while the session is being closed, and takes it again if it is still there two minutes later`, async () => {
        const now = Date.now()
        const record = { ...make_session(), expected_open: false, close_reason: `user`, closed_at: new Date( now ).toISOString() }
        const { bridge, directory, sent } = setup( { now_fn: () => now, load_session_fn: () => record } )
        await bridge.publish( { output: `ready`, activity: `idle` } )

        write_request( directory, make_request() )
        await bridge.process_requests()
        expect( sent ).toEqual( [] )
        expect( read_state( directory, bridge ).results.at( -1 ) ).toMatchObject( { status: `rejected`, message: `This thread is closing; resume it to go on` } )

        // The close failed and left it running
        record.closed_at = new Date( now - 121_000 ).toISOString()
        write_request( directory, make_request( { request_id: `123e4567-e89b-12d3-a456-426614174009` } ) )
        await bridge.process_requests()
        expect( sent ).toHaveLength( 1 )
    } )

    it( `types quick messages in the order they were written, whatever order the folder lists them in`, async () => {
        const { bridge, directory, sent } = setup()
        await bridge.publish( { output: `ready`, activity: `idle` } )

        // Written 1 to 6, under ids that sort the other way in half of the cases
        const numbers = [ 1, 2, 3, 4, 5, 6 ]
        const start = Date.now() - 5_000
        for( const n of numbers ) write_request( directory, make_request( { request_id: `${ n * 5 % 7 }23e4567-e89b-12d3-a456-426614174000`, text: `Message ${ n }` } ), { mtime: new Date( start + n * 100 ) } )
        for( const _ of numbers ) await bridge.process_requests()

        expect( JSON.stringify( sent ).match( /Message \d/g ) ).toEqual( numbers.map( n => `Message ${ n }` ) )
    } )

    it( `refuses a colleague's request on a launch they do not own; the owner and admin pass`, async () => {
        const ada = `u_00000000000a`
        const ben = `u_00000000000b`
        const { bridge, directory, sent } = setup( { session: { ...make_session(), owner: ada } } )
        write_users( () => [ { id: ada, name: `Ada` }, { id: ben, name: `Ben` } ], { path: users_path( directory ), lock_dir: join( directory, `locks` ) } )
        await bridge.publish( { output: `ready`, activity: `idle` } )

        const request_id = n => `123e4567-e89b-12d3-a456-42661417400${ n }`
        write_request( directory, make_request( { user: ben, request_id: request_id( 1 ) } ) )
        await bridge.process_requests()
        expect( sent ).toEqual( [] )
        expect( read_state( directory, bridge ).results.at( -1 ) ).toMatchObject( { status: `rejected`, message: `That belongs to someone else` } )
        expect( read_state( directory, bridge ).owner ).toBe( ada )

        // The owner, the admin, and a web from before multi-user (no user = admin) all type
        for( const [ n, user ] of [ [ 2, ada ], [ 3, `admin` ], [ 4, undefined ] ] ) {
            write_request( directory, make_request( { request_id: request_id( n ), ...user && { user } } ) )
            await bridge.process_requests()
        }
        expect( sent ).toHaveLength( 3 )
    } )

    it( `refuses the owner's own request once she is disabled or removed`, async () => {
        const ada = `u_00000000000a`
        const { bridge, directory, sent } = setup( { session: { ...make_session(), owner: ada } } )
        const store = { path: users_path( directory ), lock_dir: join( directory, `locks` ) }
        await bridge.publish( { output: `ready`, activity: `idle` } )
        const request_id = n => `123e4567-e89b-12d3-a456-42661417400${ n }`

        write_users( () => [ { id: ada, name: `Ada`, disabled: true } ], store )
        write_request( directory, make_request( { user: ada, request_id: request_id( 1 ) } ) )
        await bridge.process_requests()
        expect( read_state( directory, bridge ).results.at( -1 ) ).toMatchObject( { status: `rejected`, message: `This account is disabled` } )

        write_users( () => [], store )
        write_request( directory, make_request( { user: ada, request_id: request_id( 2 ) } ) )
        await bridge.process_requests()
        expect( read_state( directory, bridge ).results.at( -1 ) ).toMatchObject( { status: `rejected`, message: `Unknown account; sign in again` } )
        expect( sent ).toEqual( [] )

        // The admin still types on her launch
        write_request( directory, make_request( { user: `admin`, request_id: request_id( 3 ) } ) )
        await bridge.process_requests()
        expect( sent ).toHaveLength( 1 )
    } )

    it( `refuses a colleague on an admin launch (missing owner never matches a colleague)`, async () => {
        const { bridge, directory, sent } = setup()
        await bridge.publish( { output: `ready`, activity: `idle` } )
        write_request( directory, make_request( { user: `u_00000000000a` } ) )
        await bridge.process_requests()
        expect( sent ).toEqual( [] )
        expect( read_state( directory, bridge ).results.at( -1 ) ).toMatchObject( { status: `rejected` } )
    } )

    it( `marks a frozen session and parks a shelved idle one`, async () => {
        const now = Date.parse( `2026-10-13T12:00:00Z` )
        let stored = { ...make_session(), frozen_at: null }
        let clock = now
        const tmux = { name: make_session().tmux_session, agent_status: `idle`, unread: false, last_opened: null, idle_since: now / 1_000 - 60, shelved_since: now / 1_000 }
        const { bridge, directory } = setup( {
            now_fn: () => clock,
            list_sessions_fn: async () => [ tmux ],
            load_session_fn: () => stored,
        } )

        await bridge.publish( { output: `ready`, activity: `idle` } )
        expect( read_state( directory, bridge ) ).toMatchObject( { parked: true, status: null } )

        stored = { ...stored, frozen_at: `2026-10-13T12:00:01Z` }
        clock += 5_000
        await bridge.heartbeat()
        expect( read_state( directory, bridge ) ).toMatchObject( { parked: false, status: `frozen` } )
    } )

    it( `runs watch shortcuts as action requests`, async () => {
        const shelved = []
        const runs = []
        let finish = null
        const { bridge, directory, read, sent } = setup( {
            shelve_fn: async name => shelved.push( name ),
            run_fn: args => {
                runs.push( args )
                return new Promise( resolve => finish = resolve )
            },
        } )
        await bridge.publish( { output: `working`, activity: `running` } )

        const action = ( name, index ) => make_request( { kind: `action`, action: name, text: undefined, request_id: `${ index }23e4567-e89b-12d3-a456-426614174000` } )
        const queue = request => {
            delete request.text
            write_request( directory, request )
            return bridge.process_requests()
        }

        expect( await queue( action( `read`, 1 ) ) ).toEqual( { sent: false, processed: 1 } )
        await queue( action( `shelve`, 2 ) )
        await queue( action( `restart`, 3 ) )
        await queue( action( `force_restart`, 4 ) )

        expect( read ).toEqual( [ make_session().tmux_session ] )
        expect( shelved ).toEqual( [ make_session().tmux_session ] )
        expect( sent ).toEqual( [] )
        // A plain restart keeps the CLI's busy guard even though the agent runs; only the
        // confirmed one (rr) forces, so work that started after the click is never cut off
        expect( runs ).toEqual( [
            [ `restart`, make_session().babysit_id, `--detach` ],
            [ `restart`, make_session().babysit_id, `--detach`, `--force` ],
        ] )
        expect( read_state( directory, bridge ).results.at( -1 ) ).toMatchObject( { status: `accepted`, message: `Restarting…` } )

        finish( { ok: false, out: `Session is locked` } )
        await new Promise( resolve => setTimeout( resolve, 0 ) )
        expect( read_state( directory, bridge ).results.at( -1 ) ).toMatchObject( { status: `failed`, message: `Session is locked` } )
    } )

    // Contract: whatever the web server writes, the host accepts. No hand-built
    // requests on either side, so a schema drift between the two fails here.
    it( `accepts every action the web server queues from its published state`, async () => {
        const shelved = []
        const { bridge, directory, read } = setup( {
            shelve_fn: async name => shelved.push( name ),
            run_fn: async () => ( { ok: true, out: `` } ),
        } )
        await bridge.publish( { output: `ready`, activity: `idle` } )

        const paths = { state_dir: join( directory, `state` ), request_dir: join( directory, `requests` ) }
        const store = new BridgeStore( { ...paths, request_ttl_ms: 20_000, heartbeat_ttl_ms: 15_000 } )

        try {
            const state = store.session( bridge.session_id )
            expect( state.actions ).toEqual( [ `read`, `shelve`, `freeze`, `unfreeze`, `restart`, `force_restart` ] )

            // Every request passes validation; unfreeze is then refused on merit
            const verdicts = {}
            for( const action of state.actions ) {
                const { request_id } = store.act( { session: state, action } )
                await bridge.process_requests()
                const { status, message } = read_state( directory, bridge ).results.find( entry => entry.request_id === request_id )
                verdicts[ action ] = status === `accepted` ? status : message
            }
            expect( verdicts ).toEqual( {
                read: `accepted`, shelve: `accepted`, freeze: `accepted`,
                unfreeze: `Session is not frozen`, restart: `accepted`, force_restart: `accepted`,
            } )
            expect( shelved ).toEqual( [ make_session().tmux_session ] )
            expect( read ).toEqual( [ make_session().tmux_session ] )

            // A monitor from before web actions publishes no list; the server refuses
            // up front instead of queueing a request that monitor rejects as a schema error
            const state_path = join( paths.state_dir, `${ bridge.session_id }.json` )
            const legacy = read_state( directory, bridge )
            delete legacy.actions
            writeFileSync( state_path, JSON.stringify( legacy ) )
            expect( () => store.act( { session: store.session( bridge.session_id ), action: `shelve` } ) ).toThrow( /older babysit/ )
        } finally {
            clearInterval( store.cleanup_timer )
        }
    } )

    it( `takes status report requests the web server queues, only with the report capability`, async () => {
        let report = null
        const asked = []
        const thread = {
            can_report: true,
            state: () => ( { ready: true, queue: { paused: false, items: [] }, plan: [], summary: `s`, where: { now: `Testing`, needs: ``, next: `Ship`, at: null }, ...report ? { report } : {} } ),
            queue: async () => `ok`,
            report: request => {
                asked.push( request )
                if( asked.length > 2 ) throw new Error( `A report is already being written; wait for it` )
                report = { request_id: request.request_id, status: `pending`, model: `claude-opus-5-5`, ms: 0, at: `2026-12-01T10:00:00.000Z` }
                return `Writing report…`
            },
        }
        const { bridge, directory, sent } = setup( { thread, stage_fn: null } )
        await bridge.publish( { output: `ready`, activity: `idle` } )

        const paths = { state_dir: join( directory, `state` ), request_dir: join( directory, `requests` ) }
        const store = new BridgeStore( { ...paths, request_ttl_ms: 20_000, heartbeat_ttl_ms: 15_000 } )

        try {
            const state = store.session( bridge.session_id )
            expect( state.capabilities ).toContain( `report` )
            expect( state.capabilities ).toContain( `report_prompt` )
            expect( state.where ).toEqual( { now: `Testing`, needs: ``, next: `Ship`, at: null } )
            const revision = read_state( directory, bridge ).revision

            // Real server shapes → real monitor validation → the runtime seam
            const first = store.report( { session: state } )
            await bridge.process_requests()
            const follow = store.report( { session: state, question: `What is left?`, context: [ { role: `user`, text: `Status?` }, { role: `assistant`, text: `Testing, then ship` } ] } )
            await bridge.process_requests()
            const busy = store.report( { session: state, question: `And now?` } )
            await bridge.process_requests()

            const results = read_state( directory, bridge ).results
            const verdict = id => results.find( entry => entry.request_id === id )
            expect( verdict( first.request_id ) ).toMatchObject( { status: `accepted`, message: `Writing report…` } )
            expect( verdict( follow.request_id ) ).toMatchObject( { status: `accepted` } )
            expect( verdict( busy.request_id ) ).toMatchObject( { status: `rejected`, message: `A report is already being written; wait for it` } )
            expect( asked[1] ).toMatchObject( { kind: `report`, question: `What is left?`, context: [ { role: `user`, text: `Status?` }, { role: `assistant`, text: `Testing, then ship` } ] } )
            expect( sent ).toEqual( [] )

            // The report moves the detail revision and reaches the server normalized
            expect( read_state( directory, bridge ).revision ).toBeGreaterThan( revision )
            expect( store.session( bridge.session_id ).report ).toEqual( { request_id: follow.request_id, status: `pending`, model: `claude-opus-5-5`, ms: 0, at: `2026-12-01T10:00:00.000Z` } )

            // Malformed shapes never reach the bridge
            expect( () => store.report( { session: state, question: `x`.repeat( 2_001 ) } ) ).toThrow( /too long/ )
            expect( () => store.report( { session: state, context: [ { role: `system`, text: `x` } ] } ) ).toThrow( /context/ )
            expect( () => store.report( { session: state, context: Array.from( { length: 9 }, () => ( { role: `user`, text: `x` } ) ) } ) ).toThrow( /context/ )

            // A monitor without a model (or from before reports) is refused up front
            const legacy = read_state( directory, bridge )
            legacy.capabilities = legacy.capabilities.filter( kind => kind !== `report` )
            writeFileSync( join( paths.state_dir, `${ bridge.session_id }.json` ), JSON.stringify( legacy ) )
            expect( () => store.report( { session: store.session( bridge.session_id ) } ) ).toThrow( /Restart this session to enable status reports/ )
        } finally {
            clearInterval( store.cleanup_timer )
        }

        // No model: the monitor never advertises reports
        const { bridge: no_model, directory: other } = setup( { thread: { ...thread, can_report: false }, stage_fn: null } )
        await no_model.publish( { output: `ready`, activity: `idle` } )
        expect( read_state( other, no_model ).capabilities ).not.toContain( `report` )
        expect( read_state( other, no_model ).capabilities ).not.toContain( `report_prompt` )
    } )

    it( `never resurrects its state when a detached action finishes after close`, async () => {
        let finish = null
        const { bridge, directory } = setup( { run_fn: () => new Promise( resolve => finish = resolve ) } )
        await bridge.publish( { output: `ready`, activity: `idle` } )
        const restart = make_request( { kind: `action`, action: `restart` } )
        delete restart.text
        write_request( directory, restart )
        await bridge.process_requests()

        bridge.close()
        finish( { ok: true, out: `` } )
        await new Promise( resolve => setTimeout( resolve, 0 ) )

        expect( readdirSync( join( directory, `state` ) ) ).toEqual( [] )
    } )

    it( `runs a retried request id once and re-publishes its stored outcome`, async () => {
        const keys = []
        let claimed_before_typing = null
        const { bridge, directory, sent } = setup( {
            send_keys_fn: async ( ...args ) => keys.push( args ),
            send_text_fn: async ( ...args ) => {
                // The receipt exists before the first keystroke
                const receipt = join( directory, `monitor-receipts`, make_session().babysit_id, `receipts`, `${ make_request().request_id }.json` )
                claimed_before_typing = JSON.parse( readFileSync( receipt, `utf8` ) ).state
                sent.push( args )
            },
        } )
        await bridge.publish( { output: `ready`, activity: `idle` } )

        // The web retries with the same request id (lost response, outbox replay)
        for( let attempt = 0; attempt < 3; attempt += 1 ) {
            write_request( directory, make_request() )
            await bridge.process_requests()
        }
        expect( sent ).toHaveLength( 1 )
        expect( claimed_before_typing ).toBe( `claimed` )
        const results = read_state( directory, bridge ).results.filter( entry => entry.request_id === make_request().request_id )
        expect( results.map( entry => [ entry.status, entry.message ] ) ).toEqual( [ [ `accepted`, `Message sent` ] ] )

        const press = make_request( { kind: `keys`, keys: [ `esc` ], request_id: `523e4567-e89b-12d3-a456-426614174000` } )
        delete press.text
        write_request( directory, press )
        await bridge.process_requests()
        write_request( directory, press )
        await bridge.process_requests()
        expect( keys ).toHaveLength( 1 )

        // The receipts die with the launch's epoch
        bridge.close()
        expect( readdirSync( join( directory, `monitor-receipts` ) ) ).toEqual( [] )
    } )

    it( `a retry that finds an unfinished claim publishes uncertain, never delivered, and runs nothing`, async () => {
        const { bridge, directory, sent } = setup()
        await bridge.publish( { output: `ready`, activity: `idle` } )
        // The first attempt claimed the id and died before any outcome
        const receipts = join( directory, `monitor-receipts`, make_session().babysit_id, `receipts` )
        mkdirSync( receipts, { recursive: true } )
        writeFileSync( join( receipts, `${ make_request().request_id }.json` ), JSON.stringify( { state: `claimed`, request: { kind: `text` } } ) )

        write_request( directory, make_request() )
        await bridge.process_requests()
        expect( sent ).toEqual( [] )
        const [ result ] = read_state( directory, bridge ).results.filter( entry => entry.request_id === make_request().request_id )
        expect( result.status ).toBe( `uncertain` )
        expect( result.message ).toMatch( /may or may not have reached the agent/ )

        // The web server keeps the status instead of calling it failed
        const store = new BridgeStore( { state_dir: join( directory, `state` ), request_dir: join( directory, `requests` ), request_ttl_ms: 20_000, heartbeat_ttl_ms: 15_000 } )
        expect( store.session( bridge.session_id ).results.find( entry => entry.request_id === make_request().request_id ).status ).toBe( `uncertain` )
    } )

    it( `prunes other launches' receipts one by one, never a live launch's`, () => {
        const directory = make_directory()
        initialize_web_bridge( { directory } )
        const root = join( directory, `monitor-receipts` )
        const week_ago = ( Date.now() - 8 * 86_400_000 ) / 1_000
        const receipt = ( launch, name, old ) => {
            mkdirSync( join( root, launch, `receipts` ), { recursive: true } )
            const path = join( root, launch, `receipts`, `${ name }.json` )
            writeFileSync( path, `{}` )
            if( old ) utimesSync( path, week_ago, week_ago )
            return path
        }
        // Dead launch: an old and a fresh receipt; the folder itself looks ancient
        receipt( `dead`, `old`, true )
        receipt( `dead`, `fresh`, false )
        utimesSync( join( root, `dead` ), week_ago, week_ago )
        // Dead launch with only old receipts: the whole folder goes
        receipt( `gone`, `old`, true )
        // Live launch (fresh state file): old receipts and all stay
        receipt( `live`, `old`, true )
        utimesSync( join( root, `live` ), week_ago, week_ago )
        writeFileSync( join( directory, `state`, `live.json` ), `{}` )

        create_web_bridge( { session: make_session(), tmux_target: `%42`, directory, epoch: `launch-epoch`, list_sessions_fn: async () => [], refresh_usage_fn: async () => false } ).close()

        expect( readdirSync( join( root, `dead`, `receipts` ) ) ).toEqual( [ `fresh.json` ] )
        expect( readdirSync( root ).sort() ).toEqual( [ `dead`, `live` ] )
        expect( readdirSync( join( root, `live`, `receipts` ) ) ).toEqual( [ `old.json` ] )
    } )

    it( `refuses web restarts outside web.roots, like the dispatcher`, async () => {
        const runs = []
        const outside = make_directory()
        const { bridge, directory } = setup( {
            run_fn: async args => ( runs.push( args ), { ok: true, out: `` } ),
            load_session_fn: () => ( { ...make_session(), original_pwd: outside } ),
        } )
        await bridge.publish( { output: `ready`, activity: `idle` } )

        const action = ( name, request_id ) => {
            const request = make_request( { kind: `action`, action: name, request_id } )
            delete request.text
            return request
        }
        write_request( directory, action( `restart`, `623e4567-e89b-12d3-a456-426614174000` ) )
        await bridge.process_requests()
        write_request( directory, action( `force_restart`, `723e4567-e89b-12d3-a456-426614174000` ) )
        await bridge.process_requests()

        expect( runs ).toEqual( [] )
        const results = read_state( directory, bridge ).results
        expect( results.map( entry => entry.status ) ).toEqual( [ `rejected`, `rejected` ] )
        expect( results[0].message ).toMatch( /outside the web roots/ )

        // No roots at all: the message says how to turn web restarts on
        const { bridge: unconfigured, directory: other } = setup( { run_fn: async args => ( runs.push( args ), { ok: true, out: `` } ), roots_fn: () => [] } )
        write_request( other, action( `restart`, `823e4567-e89b-12d3-a456-426614174000` ) )
        await unconfigured.process_requests()
        expect( runs ).toEqual( [] )
        expect( read_state( other, unconfigured ).results[0].message ).toMatch( /babysit web roots/ )
    } )

    it( `moves the detail revision when the queue changes, not when counters tick`, async () => {
        let queue = { paused: false, items: [] }
        let active_s = 0
        const thread = {
            state: () => ( { ready: true, queue, plan: [], summary: null, stats: { active_s: active_s += 1 } } ),
            queue: async () => `ok`,
        }
        const { bridge, directory } = setup( { thread } )

        await bridge.publish( { output: `ready`, activity: `idle` } )
        const first = read_state( directory, bridge ).revision
        await bridge.publish( { output: `ready`, activity: `idle` } )
        expect( read_state( directory, bridge ).revision ).toBe( first )

        queue = { paused: false, items: [ { id: `q1`, text: `next`, trigger: `idle`, state: `pending` } ] }
        await bridge.publish( { output: `ready`, activity: `idle` } )
        expect( read_state( directory, bridge ).revision ).toBe( first + 1 )
    } )

    it( `refuses messages but passes keys while a startup dialog blocks submissions`, async () => {
        const keys = []
        const { bridge, directory, sent } = setup( { send_keys_fn: async ( ...args ) => keys.push( args ) } )
        await bridge.publish( { output: `Quick safety check`, activity: `idle` } )

        // Its Enter would pick the trust dialog's default "No, exit"
        write_request( directory, make_request() )
        expect( await bridge.process_requests( { submit_blocked: true } ) ).toEqual( { sent: false, processed: 1 } )
        expect( sent ).toEqual( [] )
        expect( read_state( directory, bridge ).results[0] ).toMatchObject( { status: `rejected`, message: expect.stringMatching( /startup dialog/ ) } )

        // A person answering the dialog from the web still gets through
        const press = make_request( { kind: `keys`, keys: [ `down` ], request_id: `a23e4567-e89b-12d3-a456-426614174000` } )
        delete press.text
        write_request( directory, press )
        expect( await bridge.process_requests( { submit_blocked: true } ) ).toMatchObject( { sent: true } )
        expect( keys ).toHaveLength( 1 )

        // Once it clears, messages flow again
        write_request( directory, make_request( { request_id: `b23e4567-e89b-12d3-a456-426614174000` } ) )
        await bridge.process_requests()
        expect( sent ).toHaveLength( 1 )
    } )

    it( `accepts only actions while frozen`, async () => {
        const runs = []
        const { bridge, directory, sent } = setup( { run_fn: async args => ( runs.push( args ), { ok: true, out: `` } ) } )
        await bridge.heartbeat()

        write_request( directory, make_request() )
        await bridge.process_requests( { frozen: true } )
        const unfreeze = make_request( { kind: `action`, action: `unfreeze`, request_id: `923e4567-e89b-12d3-a456-426614174000` } )
        delete unfreeze.text
        write_request( directory, unfreeze )
        await bridge.process_requests( { frozen: true } )

        expect( sent ).toEqual( [] )
        expect( runs ).toEqual( [ [ `unfreeze`, make_session().babysit_id ] ] )
        expect( read_state( directory, bridge ).results.map( result => result.message ) ).toContain( `Session is frozen; unfreeze it first` )
    } )

    it( `rejects unknown actions and text on action requests`, async () => {
        const { bridge, directory } = setup()
        await bridge.publish( { output: `ready`, activity: `idle` } )
        write_request( directory, make_request( { kind: `action`, action: `delete` } ) )
        await bridge.process_requests()
        expect( read_state( directory, bridge ).results.at( -1 ) ).toMatchObject( { status: `rejected` } )
    } )

    it( `publishes only the allowlisted state without treating an idle screen as a message`, async () => {
        const { bridge, directory } = setup()

        await bridge.publish( { output: `# Result\u0000\n\nDone\u001b`, activity: `running` } )
        await bridge.publish( { output: `# Result\u0000\n\nDone\u001b`, activity: `idle` } )

        const state_path = join( directory, `state`, `${ bridge.session_id }.json` )
        const state = JSON.parse( readFileSync( state_path, `utf8` ) )

        expect( Object.keys( state ).sort() ).toEqual( [
            `actions`, `activity`, `agent`, `attaching`,
            `attachment`, `container`, `directory`, `epoch`, `last_message`, `workspace`, `workspace_kind`,
            `modifiers`, `name`, `protocol`, `raw_screen`, `results`, `revision`, `session_id`, `updated_at`,
            `last_opened`, `unread`, `parked`, `status`, `title`, `capabilities`, `thread_id`, `babysit_id`,
            `repo_key`, `model`, `effort`, `account`, `started_at`, `forked_from`, `preview`, `last_activity_at`, `launch`,
            `owner`, `ready_to_merge`, `close_when_safe`,
        ].sort() )
        // Multi-user: a record without an owner is the admin's
        expect( state ).toMatchObject( { owner: `admin`, ready_to_merge: false } )
        expect( state ).toMatchObject( {
            protocol: 1,
            session_id: make_session().babysit_id,
            epoch: `launch-epoch`,
            name: `Feature one`,
            agent: `codex`,
            activity: `idle`,
            attachment: `detached`,
            directory: `projects/babysit`,
            last_message: null,
            raw_screen: `# Result\n\nDone`,
            revision: 1,
        } )
        // Restart-sheet prefill: ports, DNS and env exclusions, never paths or values
        expect( state.launch ).toEqual( { clone: false, ports: [], dns: null, env_exclude: null, env_known: null, mounts: [] } )
        expect( state.tmux_session ).toBeUndefined()
        expect( state.pwd ).toBeUndefined()

        bridge.close()
        expect( lstatSync( join( directory, `state` ) ).isDirectory() ).toBe( true )
        expect( readdirSync( join( directory, `state` ) ) ).toEqual( [] )
    } )

    it( `publishes the row facts the web list sorts and labels by`, async () => {
        const parent = { babysit_id: `parent-2`, thread_id: `parent-1` }
        const session = {
            ...make_session(),
            started_at: `2026-11-30T09:00:00.000Z`,
            logins: { codex: `work` }, claude_account: `nested`,
            forked_from: `parent-2`,
            launch_spec: { args: [ `--model`, `gpt-6-astra`, `-c`, `model_reasoning_effort="high"` ] },
        }
        const { bridge, directory } = setup( { session, load_session_fn: id => id === `parent-2` ? parent : null } )
        await bridge.publish( { output: `ready`, activity: `idle` } )

        const state = read_state( directory, bridge )
        expect( state ).toMatchObject( {
            model: `gpt-6-astra`, effort: `high`, account: `work`, started_at: `2026-11-30T09:00:00.000Z`,
            // The parent's thread, not its launch
            forked_from: `parent-1`,
        } )
        expect( state.repo_key ).toBe( state.workspace )
        expect( state.repo_key ).toMatch( /^[0-9a-f]{16}$/ )
        bridge.close()
    } )

    it( `publishes a mid-session effort switch over the launch flag, dropping unsafe values`, async () => {
        const session = { ...make_session(), launch_spec: { args: [ `--model`, `opus`, `--effort`, `high` ] } }
        let applied = {}
        const { bridge, directory } = setup( { session, settings_fn: () => applied } )
        await bridge.publish( { output: `ready`, activity: `idle` } )
        expect( read_state( directory, bridge ) ).toMatchObject( { model: `opus`, effort: `high` } )

        // `babysit effort xhigh` applied by the control bridge: the next publish carries it
        applied = { effort: `xhigh`, model: `bad value!` }
        await bridge.publish( { output: `ready`, activity: `idle` } )
        expect( read_state( directory, bridge ) ).toMatchObject( { model: `opus`, effort: `xhigh` } )
        bridge.close()
    } )

    it( `names the model the agent's footer shows when the launch had no model flag`, async () => {
        const session = { ...make_session(), agent: `codex`, launch_spec: { args: [ `-c`, `model_reasoning_effort="medium"` ] } }
        let applied = {}
        const { bridge, directory } = setup( { session, settings_fn: () => applied } )
        await bridge.publish( { output: `› Ask Codex\n\n  GPT-6.3-Astra medium · /workspace`, activity: `idle` } )
        expect( read_state( directory, bridge ) ).toMatchObject( { model: `GPT-6.3-Astra`, effort: `medium` } )

        // A screen without the footer keeps the last reading; a `babysit model` switch wins
        await bridge.publish( { output: `working…`, activity: `running` } )
        expect( read_state( directory, bridge ).model ).toBe( `GPT-6.3-Astra` )
        applied = { model: `gpt-6.2-sol` }
        await bridge.publish( { output: `working…`, activity: `running` } )
        expect( read_state( directory, bridge ).model ).toBe( `gpt-6.2-sol` )
        bridge.close()
    } )

    it( `reads model and effort from replayable launch args`, () => {
        expect( launch_flag( [ `--model`, `opus`, `--effort`, `medium` ], `model` ) ).toBe( `opus` )
        expect( launch_flag( [ `--model=opus`, `--effort=max` ], `effort` ) ).toBe( `max` )
        expect( launch_flag( [ `-m`, `openai/gpt-6` ], `model` ) ).toBe( `openai/gpt-6` )
        expect( launch_flag( [ `--model`, `bad value!` ], `model` ) ).toBeNull()
        expect( launch_flag( undefined, `effort` ) ).toBeNull()
    } )

    it( `publishes cached container usage and offers one account refresh per minute`, async () => {
        let clock = Date.parse( `2026-10-13T12:00:00Z` )
        const refreshes = []
        const { bridge, directory } = setup( {
            now_fn: () => clock,
            load_session_fn: () => ( { usage: {
                cpu_percent: 200,
                memory_bytes: 512 * 1024 ** 2,
                host_cpus: 8,
                host_memory_bytes: 16 * 1024 ** 3,
                sampled_at: new Date( clock ).toISOString(),
            } } ),
            refresh_usage_fn: async options => refreshes.push( options ),
        } )
        const read_state = () => JSON.parse( readFileSync( join( directory, `state`, `${ bridge.session_id }.json` ), `utf8` ) )

        await bridge.publish( { output: `ready`, activity: `idle` } )
        await bridge.publish( { output: `ready`, activity: `idle` } )
        await Promise.resolve()

        expect( read_state().container ).toEqual( {
            cpu_percent: 25,
            memory_bytes: 512 * 1024 ** 2,
            host_cpus: 8,
            host_memory_bytes: 16 * 1024 ** 3,
            sampled_at: new Date( clock ).toISOString(),
        } )
        expect( refreshes ).toEqual( [ { directory } ] )

        clock += 61_000
        await bridge.publish( { output: `ready`, activity: `idle` } )
        await Promise.resolve()
        expect( refreshes ).toHaveLength( 2 )
        bridge.close()
    } )

    it( `publishes completed replies independently of screen activity and retains them during work`, async () => {
        let completion = null
        let closed = false
        const { bridge, directory } = setup( {
            completion_reader: {
                read: () => completion,
                close: () => {
                    closed = true
                },
            },
        } )
        const read_state = () => JSON.parse( readFileSync( join( directory, `state`, `${ bridge.session_id }.json` ), `utf8` ) )
        const output = `Old reply\nTool steps\nNew reply\nPrompt`

        await bridge.publish( { output, activity: `idle` } )
        expect( read_state().last_message ).toBeNull()

        completion = { text: `# New reply\n\nDone\u0000` }
        await bridge.publish( { output, activity: `running` } )
        expect( read_state().last_message ).toBe( `# New reply\n\nDone` )
        expect( read_state().raw_screen ).toBe( output )
        const { revision } = read_state()

        await bridge.publish( { output, activity: `waiting` } )
        expect( read_state().activity ).toBe( `waiting` )
        expect( read_state().last_message ).toBe( `# New reply\n\nDone` )

        await bridge.publish( { output, activity: `running` } )
        expect( read_state().last_message ).toBe( `# New reply\n\nDone` )
        expect( read_state().revision ).toBe( revision )
        bridge.close()
        expect( closed ).toBe( true )
    } )

    it( `claims one valid request and sends it only to the exact pane id`, async () => {
        const { bridge, directory, sent, read } = setup()
        await bridge.publish( { output: `ready`, activity: `idle` } )
        const request = make_request()
        write_request( directory, request, { mtime: new Date( Date.now() + 10_000 ) } )

        const result = await bridge.process_requests()
        const state = JSON.parse( readFileSync( join( directory, `state`, `${ bridge.session_id }.json` ), `utf8` ) )

        expect( result ).toEqual( { sent: true, processed: 1 } )
        expect( sent ).toEqual( [ [ `%42`, request.text, { redact: true } ] ] )
        // A web reply is human input that tmux never sees as a key: it clears unread
        expect( read ).toEqual( [ make_session().tmux_session ] )
        expect( readdirSync( join( directory, `requests` ) ) ).toEqual( [] )
        expect( readdirSync( join( directory, `inflight` ) ) ).toEqual( [] )
        expect( state.results.at( -1 ) ).toMatchObject( {
            request_id: request.request_id,
            status: `accepted`,
            message: `Message sent`,
        } )
    } )

    it( `leaves later messages queued after one successful send`, async () => {
        const { bridge, directory, sent } = setup()
        await bridge.publish( { output: `ready`, activity: `idle` } )
        write_request( directory, make_request() )
        write_request( directory, make_request( { request_id: `223e4567-e89b-12d3-a456-426614174000` } ) )

        await bridge.process_requests()

        expect( sent ).toHaveLength( 1 )
        expect( readdirSync( join( directory, `requests` ) ) ).toHaveLength( 1 )
    } )

    it( `does not lose a successful delivery when result publication fails`, async () => {
        const { bridge, directory, sent } = setup()
        await bridge.publish( { output: `ready`, activity: `idle` } )
        write_request( directory, make_request() )
        chmodSync( join( directory, `state` ), 0o500 )

        try {
            expect( await bridge.process_requests() ).toEqual( { sent: true, processed: 1 } )
            expect( sent ).toHaveLength( 1 )
        } finally {
            chmodSync( join( directory, `state` ), 0o700 )
        }
    } )

    it( `delivers a person's message while the agent runs`, async () => {
        const { bridge, directory, sent } = setup()
        await bridge.publish( { output: `working`, activity: `running` } )
        write_request( directory, make_request() )
        await bridge.process_requests()
        expect( sent ).toHaveLength( 1 )
        bridge.close()
    } )

    it( `rejects controls, stale files, extra schema, and retained hard links`, async () => {
        const cases = [
            { request: make_request( { text: `unsafe\u001binput` } ), expected: `unsafe control` },
            { request: make_request( { request_id: `expired`, text: `old` } ), mtime: new Date( Date.now() - 21_000 ), expected: `expired` },
            { request: make_request( { request_id: `future` } ), mtime: new Date( Date.now() + 31_000 ), expected: `expired` },
            { request: { ...make_request( { request_id: `extra` } ), tmux_session: `victim` }, expected: `schema` },
        ]

        for( const [ index, test_case ] of cases.entries() ) {
            const { bridge, directory, sent } = setup()
            await bridge.publish( { output: `ready`, activity: `idle` } )
            write_request( directory, test_case.request, { mtime: test_case.mtime } )

            await bridge.process_requests()

            const state = JSON.parse( readFileSync( join( directory, `state`, `${ bridge.session_id }.json` ), `utf8` ) )
            expect( sent, `case ${ index }` ).toEqual( [] )
            expect( state.results.at( -1 ).status ).toBe( `rejected` )
            expect( state.results.at( -1 ).message.toLowerCase() ).toContain( test_case.expected )
        }

        const linked = setup()
        await linked.bridge.publish( { output: `ready`, activity: `idle` } )
        const { path } = write_request( linked.directory, make_request() )
        linkSync( path, join( linked.directory, `requests`, `retained-link` ) )
        await linked.bridge.process_requests()
        expect( linked.sent ).toEqual( [] )

        const directory_request = setup()
        await directory_request.bridge.publish( { output: `ready`, activity: `idle` } )
        const request = make_request()
        const filename = `${ request.session_id }--${ request.epoch }--${ request.request_id }.json`
        mkdirSync( join( directory_request.directory, `requests`, filename ) )
        await directory_request.bridge.process_requests()
        expect( directory_request.sent ).toEqual( [] )
        expect( readdirSync( join( directory_request.directory, `inflight` ) ) ).toEqual( [] )
    } )

    it( `eventually delivers requests behind other sessions without exceeding the scan budget`, async () => {
        const directory = make_directory()
        initialize_web_bridge( { directory } )
        Array.from( { length: 64 }, ( _, index ) => write_request( directory,
            make_request( { session_id: `session-${ index }` } )
        ) )

        // Filesystem enumeration order is unspecified. Target its last entry,
        // ensuring this request is beyond the first bounded scan on any host.
        const entries = opendirSync( join( directory, `requests` ) )
        let last
        while( true ) {
            const entry = entries.readSync()
            if( !entry ) break
            last = entry.name
        }
        entries.closeSync()
        const [ session_id ] = last.split( `--` )
        const sent = []
        const bridge = create_web_bridge( {
            session: { ...make_session(), babysit_id: session_id },
            tmux_target: `%42`, directory, epoch: `launch-epoch`,
            send_text_fn: async ( ...args ) => sent.push( args ),
            mark_read_fn: async () => true,
        } )

        try {
            expect( await bridge.process_requests() ).toEqual( { sent: false, processed: 0 } )
            expect( await bridge.process_requests() ).toEqual( { sent: true, processed: 1 } )
            expect( sent ).toEqual( [ [ `%42`, make_request().text, { redact: true } ] ] )
            await bridge.process_requests()
            expect( sent ).toHaveLength( 1 )
        } finally {
            bridge.close()
        }
    } )

    it( `retains scanned messages after submitting the first in a batch`, async () => {
        const { bridge, directory, sent } = setup()
        Array.from( { length: 8 }, ( _, index ) => write_request( directory,
            make_request( { request_id: `00000000-0000-4000-8000-00000000000${ index }`, text: `message-${ index }` } )
        ) )
        // A full batch leaves its directory cursor open. Remaining candidates
        // must survive the early return after the first accepted message.
        try {
            for( let tick = 0; tick < 8; tick += 1 ) {
                expect( await bridge.process_requests() ).toEqual( { sent: true, processed: 1 } )
            }
            expect( new Set( sent.map( ( [ , text ] ) => text ) ).size ).toBe( 8 )
        } finally {
            bridge.close()
        }
    } )

    it( `ignores requests for an old launch epoch`, async () => {
        const { bridge, directory, sent } = setup()
        await bridge.publish( { output: `ready`, activity: `idle` } )
        write_request( directory, make_request( { epoch: `old-epoch` } ) )

        expect( await bridge.process_requests() ).toEqual( { sent: false, processed: 0 } )
        expect( sent ).toEqual( [] )
        expect( readdirSync( join( directory, `requests` ) ) ).toHaveLength( 1 )
    } )

    it( `keeps the launch pane when a different pane becomes active before web init`, async () => {
        const directory = make_directory()
        initialize_web_bridge( { directory } )
        const bridge = await open_web_bridge( {
            session: { ...make_session(), pane_id: `%19` }, directory,
            resolve_pane: async () => {
                throw new Error( `Must not resolve the active pane` )
            },
        } )

        try {
            expect( bridge.tmux_target ).toBe( `%19` )
        } finally {
            bridge.close()
        }
    } )

    it( `opens only initialized bridges and resolves an exact pane`, async () => {
        const empty_directory = make_directory()
        expect( await open_web_bridge( { session: make_session(), directory: empty_directory } ) ).toBeNull()

        initialize_web_bridge( { directory: empty_directory } )
        const targets = []
        const bridge = await open_web_bridge( {
            session: make_session(),
            directory: empty_directory,
            resolve_pane: async target => {
                targets.push( target )
                return { pane_id: `%7`, attachment: `detached` }
            },
            bridge_options: { attachment_fn: async () => `detached` },
        } )

        expect( targets ).toEqual( [ make_session().tmux_session ] )
        expect( bridge.tmux_target ).toBe( `%7` )
    } )

} )
