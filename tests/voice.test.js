import { afterEach, describe, expect, it } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { randomUUID } from 'crypto'
import { hostname, tmpdir } from 'os'
import { join } from 'path'

import { repo_key_for } from '../src/asks/store.js'
import { send_voice } from '../src/docker/assets/effort/voice.mjs'
import { read_queue } from '../src/threads/queue.js'
import { VoiceError, create_engine, parse_speech, quiet_parts } from '../src/voice/engine.js'
import { send_heard } from '../src/voice/hear.js'
import { published_path, read_voice, with_transcript, without_mark } from '../src/voice/store.js'
import { create_dispatcher } from '../src/web_host/dispatcher.js'
import { read_launch_queue } from '../src/web_host/launch_queue.js'
import { read_receipt } from '../src/web_host/receipts.js'
import { initialize_web_bridge } from '../src/web_bridge/init.js'
import { web_bridge_paths } from '../src/web_bridge/paths.js'
import { validate_host_request } from '../src/web_bridge/protocol.js'
import { BridgeStore } from '../web/server/bridge.js'

const directories = []
afterEach( () => {
    while( directories.length ) rmSync( directories.pop(), { recursive: true, force: true } )
} )

const CLIP = `v0123456789abcdef`
const MARK = `[Voice message ${ CLIP } 0:07]`
const HEARD = `[Voice message ${ CLIP } 0:07, transcribed]\nfix the login page`
const THREAD = `20261224-110000-aaaaaaaaaaaa`

/** A speech engine that answers what the test says. */
const fake_engine = () => {
    const engine = {
        model: `large`, bytes: 3_000, supported: true, answer: `fix the login page`, calls: 0,
        setup: async on_progress => on_progress( 1_000 ),
        transcribe: async ( recording, playable, { on_playable } ) => {
            engine.calls++
            writeFileSync( playable, `m4a of ${ readFileSync( recording, `utf8` ) }` )
            on_playable()
            await engine.gate
            if( engine.answer instanceof Error ) throw engine.answer
            return { text: engine.answer }
        },
    }
    return engine
}

/** A dispatcher over temp folders with one live thread, and voice set up. */
const make_world = async ( { ready = true } = {} ) => {

    const base = mkdtempSync( join( tmpdir(), `babysit-voice-` ) )
    directories.push( base )
    const bridge = join( base, `bridge` )
    initialize_web_bridge( { directory: bridge } )
    const paths = web_bridge_paths( bridge )
    const store = new BridgeStore( { heartbeat_ttl_ms: 15_000, request_dir: paths.requests, request_ttl_ms: 20_000, state_dir: paths.state } )
    clearInterval( store.cleanup_timer )
    const root = join( base, `code` )
    const repo = join( root, `app` )
    mkdirSync( join( repo, `.git` ), { recursive: true } )

    // The web server makes it on the first upload
    mkdirSync( paths.uploads, { recursive: true, mode: 0o700 } )

    const world = { base, bridge, paths, repo, engine: fake_engine(), ops: [], sessions: [], fail_launch: false, voice_root: join( base, `voice` ), threads_root: join( base, `threads` ), host_root: join( base, `web-host` ) }
    const session = { babysit_id: THREAD, thread_id: THREAD, tmux_session: `tmux`, host: hostname(), original_pwd: repo, status: `active`, expected_open: true, started_at: new Date().toISOString() }
    world.sessions.push( session )
    mkdirSync( join( world.threads_root, THREAD ), { recursive: true } )

    let next_id = 1
    world.boot = () => world.dispatcher = create_dispatcher( {
        bridge_dir: bridge, host_root: world.host_root, threads_root: world.threads_root, voice_root: world.voice_root, voice_engine: world.engine,
        asks_root: join( base, `asks` ), prefs_path: join( base, `prefs.json` ), users_root: join( base, `users` ), users_file: join( base, `users.json` ), users_lock_dir: join( base, `locks` ),
        roots: () => [ root ], sessions: () => world.sessions, load: id => world.sessions.find( entry => entry.babysit_id === id ) || null,
        live_tmux: async () => new Set( [ `tmux` ] ), thread_facts: async () => ( { records: world.sessions, live: new Set( [ `tmux` ] ), problem: null } ),
        run_op: async ( op, { log_path } ) => {
            world.ops.push( op )
            writeFileSync( log_path, `log` )
            await world.child_gate
            writeFileSync( op.result, JSON.stringify( { status: world.fail_launch ? `failed` : `done`, message: world.fail_launch ? `No image` : `Started`, ref: { babysit_id: op.babysit_id, thread_id: op.babysit_id } } ) )
            return world.fail_launch ? 1 : 0
        },
        generate_id: () => `20261224-120000-${ String( next_id++ ).padStart( 12, `0` ) }`,
        initialized: () => true, colleague_accounts: () => [], slug_of: async () => null, list_pulls: async () => [], launch_locked: () => false,
        publish_launch_queue: () => {}, publish_voice: body => world.published = body,
    } )
    world.boot()

    world.settle = async ( ticks = 3 ) => {
        for( let index = 0; index < ticks; index++ ) {
            await world.dispatcher.tick()
            await Promise.all( world.dispatcher.jobs )
            await world.dispatcher.voice.working()
            await Promise.all( [ ...world.dispatcher.running.values() ] )
        }
        await world.dispatcher.tick()
    }
    world.ask = async ( body, user, settle = true ) => {
        const request_id = randomUUID()
        store.host_request( body, { request_id, user } )
        if( settle ) await world.settle()
        else {
            await world.dispatcher.tick()
            await Promise.all( world.dispatcher.jobs )
        }
        return read_receipt( request_id, { root: world.host_root } )
    }

    // What the browser sends: an upload, then the request that names it
    world.speak = async ( sends, { clip = CLIP, user, settle } = {} ) => {
        const upload = randomUUID()
        writeFileSync( join( paths.uploads, `${ upload }.bin` ), `sound`, { mode: 0o600 } )
        return world.ask( { kind: `voice`, clip: { id: clip, upload, seconds: 7 }, sends: sends.map( send => ( { protocol: 1, request_id: randomUUID(), ...send } ) ) }, user, settle )
    }
    world.queued = () => read_queue( THREAD, { root: world.threads_root } ).items
    world.clip = () => read_voice( { root: world.voice_root } ).clips[ CLIP ]
    world.playable = ( owner = `admin` ) => existsSync( published_path( CLIP, owner, { bridge_dir: bridge } ) )
    if( ready ) {
        world.dispatcher.voice.setup()
        await new Promise( done => setTimeout( done, 5 ) )
    }
    return world

}

const queue_send = ( text = MARK, item = {} ) => ( { kind: `queue`, thread_id: THREAD, op: `add`, item: { id: `item-1`, text, trigger: `idle`, ...item } } )

describe( `voice request`, () => {

    const request = fields => ( { protocol: 1, request_id: randomUUID(), kind: `voice`, clip: { id: CLIP, upload: randomUUID(), seconds: 7 }, sends: [ { protocol: 1, request_id: randomUUID(), ...queue_send() } ], ...fields } )
    const send = request().sends[ 0 ]

    it( `takes a recording with the request that names it`, () => expect( validate_host_request( request() ).kind ).toBe( `voice` ) )

    it.each( [
        [ `no requests`, { sends: [] } ],
        [ `a request without the mark`, { sends: [ { ...send, item: { ...send.item, text: `hello` } } ] } ],
        [ `another recording's mark`, { sends: [ { ...send, item: { ...send.item, text: MARK.replace( `v0`, `v1` ) } } ] } ],
        [ `a request that names a person`, { sends: [ { ...send, user: `u_0123456789ab` } ] } ],
        [ `a kind without text`, { sends: [ { protocol: 1, request_id: randomUUID(), kind: `close`, babysit_id: `x`, epoch: 1 } ] } ],
        [ `a path as id`, { clip: { id: `../../etc/passwd`, upload: randomUUID(), seconds: 7 } } ],
        [ `eleven minutes`, { clip: { id: CLIP, upload: randomUUID(), seconds: 660 } } ],
    ] )( `refuses %s`, ( _, fields ) => expect( () => validate_host_request( request( fields ) ) ).toThrow() )

} )

describe( `transcript`, () => {

    it( `goes behind the mark, after what was typed`, () => expect( with_transcript( `Look:\n\n${ MARK }`, `fix it` ) ).toBe( `Look:\n\n[Voice message ${ CLIP } 0:07, transcribed]\nfix it` ) )
    it( `says so when nobody spoke`, () => expect( with_transcript( MARK, ` ` ) ).toBe( `[Voice message ${ CLIP } 0:07, no speech heard]` ) )
    it( `never reads "$&" as a pattern`, () => expect( with_transcript( MARK, `costs $& or $1` ) ).toEndWith( `costs $& or $1` ) )
    it( `stays within the limit after a long typed text`, () => {
        for( const typed of [ 16_250, 16_300, 16_330 ] ) expect( Buffer.byteLength( with_transcript( `${ `x`.repeat( typed ) }${ MARK }`, `hello there, this is long enough to be cut` ) ) ).toBeLessThanOrEqual( 16_384 )
    } )
    it( `drops control characters`, () => expect( with_transcript( MARK, `a\u001bb` ) ).toEndWith( `a b` ) )
    it( `fits the message limit, on a whole character`, () => {
        const text = with_transcript( MARK, `é`.repeat( 20_000 ) )
        expect( Buffer.byteLength( text ) ).toBeLessThanOrEqual( 16_384 )
        expect( text ).toEndWith( `é…` )
    } )
    it( `titles come from the words`, () => expect( without_mark( HEARD ) ).toBe( `fix the login page` ) )

} )

describe( `engine cuts`, () => {

    const RATE = 16_000
    it( `cuts long audio in the quiet, and loses no sample`, () => {
        const samples = new Int16Array( RATE * 60 ).fill( 8_000 )
        samples.fill( 0, RATE * 20, RATE * 21 )
        const parts = quiet_parts( samples )
        expect( parts[ 0 ].from ).toBe( 0 )
        expect( parts.at( -1 ).to ).toBe( 60 )
        parts.slice( 1 ).forEach( ( { from }, index ) => expect( from ).toBe( parts[ index ].to ) )
        expect( parts[ 0 ].to ).toBeWithin( 20, 21.01 )
    } )
    it( `keeps short audio whole`, () => expect( quiet_parts( new Int16Array( RATE * 5 ) ) ).toHaveLength( 1 ) )
    it( `hands the recording over stdin: the container can't read the owner's private file`, async () => {
        const base = mkdtempSync( join( tmpdir(), `babysit-voice-` ) )
        directories.push( base )
        writeFileSync( join( base, `clip` ), `sound`, { mode: 0o600 } )
        const calls = []
        const engine = create_engine( { gpu: null, arch: `x64`, run_command: async ( command, args, options ) => {
            calls.push( { line: args.join( ` ` ), input: options.input } )
            if( args.some( arg => arg.includes( `ffmpeg` ) ) ) throw new Error( `stop here` )
            return ``
        } } )
        await expect( engine.transcribe( join( base, `clip` ), join( base, `out.m4a` ) ) ).rejects.toThrow( `can't be read` )
        expect( calls.find( call => call.input )?.input.toString() ).toBe( `sound` )
        expect( calls.some( call => / cp .*clip/.test( call.line ) ) ).toBe( false )
    } )
    it( `reads speech segments`, () => {
        expect( parse_speech( `Speech segment 0: start = 0.30, end = 2.10` ) ).toHaveLength( 1 )
        expect( parse_speech( `Detected 0 speech segments` ) ).toHaveLength( 0 )
    } )

} )

describe( `voice messages through the dispatcher`, () => {

    it( `queues the transcript and keeps the recording`, async () => {
        const world = await make_world()
        expect( ( await world.speak( [ queue_send() ] ) ).state ).toBe( `done` )
        expect( world.queued().map( item => item.text ) ).toEqual( [ HEARD ] )
        expect( world.playable() ).toBe( true )
        expect( world.clip() ).toMatchObject( { state: `sent`, thread_ids: [ THREAD ] } )
        expect( existsSync( join( world.voice_root, `recordings`, CLIP ) ) ).toBe( false )
        expect( world.published ).toMatchObject( { ready: true, clips: [] } )
    } )

    it( `shows it as waiting while it is transcribed`, async () => {
        const world = await make_world()
        let open
        world.engine.gate = new Promise( done => open = done )
        await world.speak( [ queue_send() ], { settle: false } )
        await world.dispatcher.tick()
        expect( world.published.clips ).toMatchObject( [ { id: CLIP, state: `waiting`, thread_ids: [ THREAD ], text: MARK, kind: `queue` } ] )
        expect( world.queued() ).toEqual( [] )
        open()
        await world.settle()
        expect( world.queued() ).toHaveLength( 1 )
    } )

    it( `sends once when the browser asks twice`, async () => {
        const world = await make_world()
        const send = { request_id: randomUUID(), ...queue_send() }
        await world.speak( [ send ] )
        expect( ( await world.speak( [ send ] ) ).state ).toBe( `done` )
        expect( world.queued() ).toHaveLength( 1 )
        expect( world.engine.calls ).toBe( 1 )
    } )

    it( `launches a group, and every thread owns the recording`, async () => {
        const world = await make_world()
        const launch = agent => ( { kind: `launch`, repo_key: repo_key_for( world.repo ), agent, message: MARK, group: `group-1` } )
        await world.speak( [ launch( `claude` ), launch( `codex` ) ] )
        const launched = world.ops.filter( op => op.kind === `launch` )
        expect( launched.map( op => op.agent ).sort() ).toEqual( [ `claude`, `codex` ] )
        expect( world.clip().thread_ids.sort() ).toEqual( launched.map( op => op.babysit_id ).sort() )
    } )

    it( `launches later with the transcript`, async () => {
        const world = await make_world()
        await world.speak( [ { kind: `queue_launch`, when: { kind: `all_closed`, scope: `repo` }, launch: { repo_key: repo_key_for( world.repo ), message: MARK }, agents: [ { agent: `claude` } ] } ] )
        expect( JSON.stringify( read_launch_queue( { root: world.host_root } ) ) ).toContain( `fix the login page` )
    } )

    it( `keeps a failed one, and Retry sends it`, async () => {
        const world = await make_world()
        world.engine.answer = new VoiceError( `The recording can't be read` )
        await world.speak( [ queue_send() ] )
        expect( world.published.clips ).toMatchObject( [ { state: `failed`, error: `The recording can't be read` } ] )
        world.engine.answer = `fix the login page`
        expect( ( await world.ask( { kind: `voice_clip`, id: CLIP, op: `retry` } ) ).state ).toBe( `done` )
        expect( world.queued().map( item => item.text ) ).toEqual( [ HEARD ] )
    } )

    it( `starts nobody on silence alone, but sends what was typed with it`, async () => {
        const world = await make_world()
        world.engine.answer = ``
        await world.speak( [ queue_send() ] )
        expect( world.queued() ).toEqual( [] )
        expect( world.published.clips ).toMatchObject( [ { state: `failed`, error: `No speech heard` } ] )
        await world.speak( [ queue_send( `Look:\n\n${ MARK.replace( CLIP, `v${ `c`.repeat( 16 ) }` ) }` ) ], { clip: `v${ `c`.repeat( 16 ) }` } )
        expect( world.queued() ).toHaveLength( 1 )
    } )

    it( `retries only the launch that failed`, async () => {
        const world = await make_world()
        // The queue item goes out; the wake has no archived thread to wake
        await world.speak( [ queue_send(), { kind: `wake`, thread_id: `20261224-110000-bbbbbbbbbbbb`, text: MARK } ] )
        expect( world.clip().sends.map( send => send.kind ) ).toEqual( [ `wake` ] )
        await world.ask( { kind: `voice_clip`, id: CLIP, op: `retry` } )
        expect( world.queued() ).toHaveLength( 1 )
    } )

    it( `takes the message back when it is deleted while transcribing`, async () => {
        const world = await make_world()
        let open
        world.engine.gate = new Promise( done => open = done )
        await world.speak( [ queue_send() ], { settle: false } )
        await world.dispatcher.tick()
        await world.ask( { kind: `voice_clip`, id: CLIP, op: `delete` }, undefined, false )
        open()
        await world.settle()
        expect( world.queued() ).toEqual( [] )
        expect( world.playable() ).toBe( false )
    } )

    it( `offers Retry when the thread did not start, without transcribing again`, async () => {
        const world = await make_world()
        world.fail_launch = true
        await world.speak( [ { kind: `launch`, repo_key: repo_key_for( world.repo ), agent: `claude`, message: MARK } ] )
        expect( world.published.clips ).toMatchObject( [ { state: `failed`, error: `No image`, text: HEARD, playable: true } ] )
        world.fail_launch = false
        await world.ask( { kind: `voice_clip`, id: CLIP, op: `retry` } )
        expect( world.ops ).toHaveLength( 2 )
        expect( world.engine.calls ).toBe( 1 )
        expect( world.clip().state ).toBe( `sent` )
    } )

    it( `does not start a second thread when the service restarts during a launch`, async () => {
        const world = await make_world()
        let open
        world.child_gate = new Promise( done => open = done )
        await world.speak( [ { kind: `launch`, repo_key: repo_key_for( world.repo ), agent: `claude`, message: MARK } ], { settle: false } )
        while( !world.ops.length ) await world.dispatcher.tick()
        expect( world.clip().state ).toBe( `sending` )
        expect( ( await world.ask( { kind: `voice_clip`, id: CLIP, op: `delete` }, undefined, false ) ).message ).toBe( `It is being sent right now` )
        world.boot()
        await world.dispatcher.tick()
        await new Promise( done => setTimeout( done, 20 ) )
        expect( world.clip().state ).toBe( `sending` )
        open()
        await world.settle()
        expect( world.clip().state ).toBe( `sent` )
        expect( world.ops ).toHaveLength( 1 )
    } )

    it( `does not queue a wake's message twice when the resume fails`, async () => {
        const world = await make_world()
        const thread_id = `20261224-110000-eeeeeeeeeeee`
        world.sessions.push( { babysit_id: thread_id, thread_id, tmux_session: `gone`, host: hostname(), original_pwd: world.repo, status: `completed`, archived_at: new Date().toISOString(), started_at: new Date().toISOString() } )
        world.fail_launch = true
        await world.speak( [ { kind: `wake`, thread_id, text: MARK } ] )
        expect( world.clip().state ).toBe( `sent` )
        expect( read_queue( thread_id, { root: world.threads_root } ).items ).toHaveLength( 1 )
    } )

    it( `stays cancelled when a browser that was offline offers it again`, async () => {
        const world = await make_world()
        world.engine.answer = new VoiceError( `x` )
        await world.speak( [ queue_send() ] )
        await world.ask( { kind: `voice_clip`, id: CLIP, op: `delete` } )
        world.engine.answer = `fix the login page`
        expect( ( await world.speak( [ queue_send() ] ) ).state ).toBe( `done` )
        expect( world.queued() ).toEqual( [] )
        expect( readdirSync( world.paths.uploads ) ).toEqual( [] )
    } )

    it( `queues a second message to an archived thread that the first one woke`, async () => {
        const world = await make_world()
        await world.speak( [ { kind: `wake`, thread_id: THREAD, text: MARK } ] )
        expect( world.clip().state ).toBe( `sent` )
        expect( world.queued().map( item => item.text ) ).toEqual( [ HEARD ] )
    } )

    it( `keeps the order of two messages that wake the same thread`, async () => {
        const world = await make_world()
        const thread_id = `20261224-110000-eeeeeeeeeeee`
        world.sessions.push( { babysit_id: thread_id, thread_id, tmux_session: `gone`, host: hostname(), original_pwd: world.repo, status: `completed`, archived_at: new Date().toISOString(), started_at: new Date().toISOString() } )
        const other = CLIP.replace( /.$/, digit => digit === `0` ? `1` : `0` )
        await world.speak( [ { kind: `wake`, thread_id, text: MARK } ] )
        await world.speak( [ { kind: `wake`, thread_id, text: MARK.replace( CLIP, other ) } ], { clip: other } )
        expect( read_queue( thread_id, { root: world.threads_root } ).items.map( item => item.text.match( /v[0-9a-f]{16}/ )[ 0 ] ) ).toEqual( [ CLIP, other ] )
    } )

    it( `refuses more once twenty of one person's are stuck`, async () => {
        const world = await make_world()
        world.engine.answer = new VoiceError( `x` )
        const speak = number => {
            const clip = `v${ String( number ).padStart( 16, `0` ) }`
            return world.speak( [ queue_send( MARK.replace( CLIP, clip ) ) ], { clip } )
        }
        for( let number = 0; number < 20; number++ ) expect( ( await speak( number ) ).state ).toBe( `done` )
        expect( ( await speak( 20 ) ).message ).toContain( `Send or delete some first` )
    } )

    it( `goes on with the model download after a restart`, async () => {
        const world = await make_world( { ready: false } )
        const { setup } = world.engine
        world.engine.setup = () => new Promise( () => {} )
        world.dispatcher.voice.setup()
        world.engine.setup = setup
        world.boot()
        await world.dispatcher.tick()
        await new Promise( done => setTimeout( done, 5 ) )
        expect( world.dispatcher.voice.document().ready ).toBe( true )
    } )

    it( `links a launch only to that person's own recording`, async () => {
        const world = await make_world()
        await world.speak( [ queue_send() ] )
        world.dispatcher.voice.link( HEARD, `20261224-110000-dddddddddddd`, `u_0123456789ab` )
        expect( world.clip().thread_ids ).toEqual( [ THREAD ] )
        world.dispatcher.voice.link( HEARD, `20261224-110000-dddddddddddd` )
        expect( world.clip().thread_ids ).toHaveLength( 2 )
    } )

    it( `goes on after a service restart`, async () => {
        const world = await make_world()
        world.engine.gate = new Promise( () => {} )
        await world.speak( [ queue_send() ], { settle: false } )
        await world.dispatcher.tick()
        world.engine = fake_engine()
        world.boot()
        await world.settle()
        expect( world.queued().map( item => item.text ) ).toEqual( [ HEARD ] )
    } )

    it( `refuses one when voice is not set up, and leaves nothing behind`, async () => {
        const world = await make_world( { ready: false } )
        expect( await world.speak( [ queue_send() ] ) ).toMatchObject( { state: `failed`, message: `Voice messages are not set up on this server` } )
        expect( world.clip() ).toBeUndefined()
    } )

    it( `sweeps recordings once their threads are gone, a day later`, async () => {
        const world = await make_world()
        await world.speak( [ queue_send() ] )
        world.dispatcher.voice.sweep()
        rmSync( join( world.threads_root, THREAD ), { recursive: true } )
        world.dispatcher.voice.sweep()
        expect( world.playable() ).toBe( true )
        const { index, day } = { index: join( world.voice_root, `index.json` ), day: 25 * 60 * 60_000 }
        writeFileSync( index, readFileSync( index, `utf8` ).replace( world.clip().created_at, new Date( Date.now() - day ).toISOString() ) )
        world.dispatcher.voice.sweep()
        expect( world.playable() ).toBe( false )
        // Its id stays known for a month
        expect( world.clip().state ).toBe( `deleted` )
        world.dispatcher.voice.sweep()
        expect( world.clip().state ).toBe( `deleted` )
        writeFileSync( index, readFileSync( index, `utf8` ).replace( world.clip().deleted_at, new Date( Date.now() - 31 * day ).toISOString() ) )
        world.dispatcher.voice.sweep()
        expect( world.clip() ).toBeUndefined()
    } )

    it( `never lets a colleague speak into, retry or delete someone else's`, async () => {
        const world = await make_world()
        const user = `u_0123456789ab`
        expect( ( await world.speak( [ queue_send() ], { user } ) ).state ).toBe( `failed` )
        expect( world.queued() ).toEqual( [] )
        await world.speak( [ queue_send() ] )
        expect( ( await world.ask( { kind: `voice_clip`, id: CLIP, op: `delete` }, user ) ).state ).toBe( `failed` )
        expect( ( await world.ask( { kind: `voice_setup` }, user ) ).state ).toBe( `failed` )
        expect( world.playable() ).toBe( true )
    } )

} )

describe( `agents that hear`, () => {

    const heard = async ( agent, { answer = `sent`, thread_id = THREAD, helper = true } = {} ) => {
        const world = await make_world()
        await world.speak( [ queue_send() ] )
        const typed = []
        const commands = []
        const run_command = async ( command, args, options ) => {
            commands.push( { line: args.join( ` ` ), input: options?.input } )
            if( args.includes( `test` ) && !helper ) throw new Error( `no helper` )
            return args.some( arg => arg.endsWith( `voice.mjs` ) ) && !args.includes( `test` ) ? answer : ``
        }
        await send_heard( { agent, container_id: `c1` }, thread_id, HEARD, async text => typed.push( text ), { store: { root: world.voice_root, bridge_dir: world.bridge }, run_command } )
        return { typed, commands }
    }

    it( `points Antigravity at the file`, async () => expect( ( await heard( `antigravity` ) ).typed[ 0 ] ).toMatch( /fix the login page\n\n\[Recording of the voice message: .+m4a\]$/ ) )
    it( `gives Codex the sound itself`, async () => {
        const { typed, commands } = await heard( `codex` )
        expect( typed ).toEqual( [] )
        expect( commands.at( -1 ).input ).toBe( HEARD )
    } )
    it( `types the text when Codex's model can't hear`, async () => expect( ( await heard( `codex`, { answer: `text` } ) ).typed ).toEqual( [ HEARD ] ) )
    it( `types the text in sessions without the helper`, async () => expect( ( await heard( `codex`, { helper: false } ) ).typed ).toEqual( [ HEARD ] ) )
    it( `never types after an unclear answer`, async () => expect( heard( `codex`, { answer: `` } ) ).rejects.toThrow( `did not confirm` ) )
    it( `gives Claude the text`, async () => expect( await heard( `claude` ) ).toEqual( { typed: [ HEARD ], commands: [] } ) )
    it( `gives another thread no recording`, async () => expect( ( await heard( `antigravity`, { thread_id: `20261224-110000-cccccccccccc` } ) ).typed ).toEqual( [ HEARD ] ) )

    const codex = ( { modalities = [ `text`, `audio` ], turn = null } = {} ) => {
        const sent = []
        const answers = {
            'thread/loaded/list': { data: [ `old`, `now`, `child`, `title` ] },
            'model/list': { data: [ { model: `gpt`, inputModalities: modalities } ] },
            'thread/turns/list': { data: turn ? [ turn ] : [] },
        }
        return { sent, request: async ( method, params ) => {
            if( method === `thread/read` ) return { thread: { id: params.threadId, source: `cli`, model: `gpt`, status: { type: turn ? `active` : `idle` }, ephemeral: params.threadId === `title`, parentThreadId: params.threadId === `child` ? `now` : null, updatedAt: { old: 1, now: 2, child: 3, title: 4 }[ params.threadId ] } }
            if( answers[ method ] ) return answers[ method ]
            sent.push( [ method, params ] )
        } }
    }
    it( `starts a turn in the thread on screen`, async () => {
        const rpc = codex()
        expect( await send_voice( rpc, `hi`, `/a.m4a` ) ).toBe( `sent` )
        expect( rpc.sent ).toEqual( [ [ `turn/start`, { threadId: `now`, input: [ { type: `text`, text: `hi` }, { type: `localAudio`, path: `/a.m4a` } ] } ] ] )
    } )
    it( `steers a running turn`, async () => {
        const rpc = codex( { turn: { id: `t1`, status: `inProgress` } } )
        await send_voice( rpc, `hi`, `/a.m4a` )
        expect( rpc.sent[ 0 ] ).toMatchObject( [ `turn/steer`, { expectedTurnId: `t1` } ] )
    } )
    it( `sends nothing to a model that can't hear`, async () => {
        const rpc = codex( { modalities: [ `text` ] } )
        expect( await send_voice( rpc, `hi`, `/a.m4a` ) ).toBe( `text` )
        expect( rpc.sent ).toEqual( [] )
    } )

} )
