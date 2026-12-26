import { afterEach, describe, expect, it } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'fs'
import { createHash, randomUUID } from 'crypto'
import { hostname, tmpdir } from 'os'
import { join } from 'path'
import { Readable } from 'stream'

import { repo_key_for } from '../src/asks/store.js'
import { stage_files } from '../src/threads/attachments.js'
import { every_stored_file, give_file, prune_files, store_file } from '../src/threads/files.js'
import { held_files } from '../src/threads/held_files.js'
import { read_thread_meta } from '../src/threads/journal.js'
import { named_files, without_files } from '../src/threads/named_files.js'
import { read_queue } from '../src/threads/queue.js'
import { read_voice } from '../src/voice/store.js'
import { create_dispatcher } from '../src/web_host/dispatcher.js'
import { read_launch_queue } from '../src/web_host/launch_queue.js'
import { read_receipt } from '../src/web_host/receipts.js'
import { write_users } from '../src/users/store.js'
import { initialize_web_bridge } from '../src/web_bridge/init.js'
import { web_bridge_paths } from '../src/web_bridge/paths.js'
import { MAX_ATTACHMENTS, MAX_REQUEST_BYTES, MAX_TEXT_BYTES, validate_host_request } from '../src/web_bridge/protocol.js'
import { BridgeStore } from '../web/server/bridge.js'

// Files that come with a launch, fork, wake, queued message, answer or voice message:
// stored on arrival, named in the text, and copied in by whoever delivers it.

const directories = []
afterEach( () => {
    while( directories.length ) rmSync( directories.pop(), { recursive: true, force: true } )
} )

const PNG = Buffer.from( [ 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13 ] )
const ADA = `u_00000000000a`
const THREAD = `20261224-110000-aaaaaaaaaaaa`
const hash_of = bytes => createHash( `sha256` ).update( bytes ).digest( `hex` )
const line_of = ( name, bytes ) => `[Attached file: /tmp/babysit-attachments/${ hash_of( bytes ).slice( 0, 12 ) }/${ name } (1 KB)]`
const limits = { max_mb: 100, keep_days: 30, store_gb: 10 }

const make_world = ( { session = {}, capabilities = [ `many_files` ], live = true, now } = {} ) => {

    const base = mkdtempSync( join( tmpdir(), `babysit-message-files-` ) )
    directories.push( base )
    const bridge = join( base, `bridge` )
    initialize_web_bridge( { directory: bridge } )
    const paths = web_bridge_paths( bridge )
    mkdirSync( paths.uploads, { recursive: true, mode: 0o700 } )
    const store = new BridgeStore( { heartbeat_ttl_ms: 15_000, request_dir: paths.requests, request_ttl_ms: 20_000, state_dir: paths.state } )
    clearInterval( store.cleanup_timer )
    const root = join( base, `code` )
    const repo = join( root, `app` )
    mkdirSync( join( repo, `.git` ), { recursive: true } )

    const world = { base, paths, repo, repo_key: repo_key_for( repo ), ops: [], messages: [], files_root: join( base, `files` ), threads_root: join( base, `threads` ), host_root: join( base, `web-host` ), voice_root: join( base, `voice` ), asks_root: join( base, `asks` ) }
    const record = { babysit_id: THREAD, thread_id: THREAD, agent: `claude`, agent_session_id: `chat`, tmux_session: `tmux`, host: hostname(), original_pwd: repo, pwd: repo, container_id: `c1`, status: `active`, expected_open: true, started_at: new Date().toISOString(), ...session }
    mkdirSync( join( world.threads_root, THREAD ), { recursive: true } )
    if( live ) writeFileSync( join( paths.state, `${ THREAD }.json` ), JSON.stringify( { babysit_id: THREAD, epoch: `e1`, capabilities, updated_at: new Date().toISOString() } ) )

    const engine = { model: `large`, bytes: 1, supported: true, setup: async () => {}, transcribe: async ( recording, playable ) => {
        writeFileSync( playable, `m4a` )
        return { text: world.said }
    } }
    // A colleague who may work in this folder
    write_users( () => [ { id: ADA, name: `Ada`, grants: { folders: [ repo ] } } ], { path: join( base, `users.json` ), lock_dir: join( base, `locks` ) } )
    let launches = 0
    world.said = `look at these`
    world.dispatcher = create_dispatcher( {
        bridge_dir: bridge, host_root: world.host_root, threads_root: world.threads_root, voice_root: world.voice_root, asks_root: world.asks_root, files_root: world.files_root,
        voice_engine: engine, prefs_path: join( base, `prefs.json` ), users_root: join( base, `users` ), users_file: join( base, `users.json` ), users_lock_dir: join( base, `locks` ),
        roots: () => [ root ], sessions: () => [ record ], load: id => id === THREAD ? record : null,
        live_tmux: async () => new Set( live ? [ `tmux` ] : [] ), thread_facts: async () => ( { records: [ record ], live: new Set( [ `tmux` ] ), problem: null } ),
        run_op: async op => {
            world.ops.push( op )
            if( op.message_path ) world.messages.push( readFileSync( op.message_path, `utf8` ) )
            writeFileSync( op.result, JSON.stringify( { status: `done`, message: `ran` } ) )
            return 0
        },
        ...now && { now: () => now( world ) },
        generate_id: () => `20261224-120000-${ String( ++launches ).padStart( 12, `0` ) }`,
        lock: () => () => {}, initialized: () => true, colleague_accounts: () => [], slug_of: async () => null, list_pulls: async () => [], launch_locked: () => false,
    } )

    world.upload = bytes => {
        const id = randomUUID()
        writeFileSync( join( paths.uploads, `${ id }.bin` ), bytes, { mode: 0o600 } )
        return id
    }
    world.ask = async ( body, user ) => {
        const request_id = randomUUID()
        store.host_request( body, { request_id, user } )
        for( let index = 0; index < 3; index++ ) {
            await world.dispatcher.tick()
            await world.dispatcher.voice.working()
            await Promise.all( [ ...world.dispatcher.running.values() ] )
        }
        return read_receipt( request_id, { root: world.host_root } )
    }
    world.queued = ( thread_id = THREAD ) => ( read_queue( thread_id, { root: world.threads_root } ).items || [] ).map( ( { text } ) => text )
    world.images = () => existsSync( join( paths.images, `admin` ) ) ? readdirSync( join( paths.images, `admin` ) ) : []
    return world

}

const add = ( files, text = `read these` ) => ( { kind: `queue`, thread_id: THREAD, op: `add`, item: { id: randomUUID(), text, trigger: `idle` }, files } )

describe( `files on a request`, () => {

    const valid = body => () => validate_host_request( { protocol: 1, request_id: randomUUID(), ...body } )
    const file = () => ( { id: randomUUID(), name: `a.txt` } )
    const launch = fields => ( { kind: `launch`, repo_key: `r1`, agent: `claude`, message: `go`, files: [ file() ], ...fields } )

    it( `takes up to 20, always with words`, () => {
        expect( valid( launch() ) ).not.toThrow()
        expect( valid( launch( { files: Array.from( { length: MAX_ATTACHMENTS }, file ) } ) ) ).not.toThrow()
        expect( valid( launch( { files: Array.from( { length: MAX_ATTACHMENTS + 1 }, file ) } ) ) ).toThrow( `Invalid files` )
        expect( valid( launch( { files: [] } ) ) ).toThrow( `Invalid files` )
        expect( valid( launch( { files: [ randomUUID() ] } ) ) ).toThrow( `Invalid files` )
        expect( valid( launch( { message: undefined } ) ) ).toThrow()
        expect( valid( { kind: `wake`, thread_id: THREAD, wake_at: new Date().toISOString(), files: [ file() ] } ) ).toThrow( `need a message` )
        expect( valid( { kind: `queue`, thread_id: THREAD, op: `remove`, item_id: `i1`, files: [ file() ] } ) ).toThrow( `need a message` )
        expect( valid( { kind: `rename`, thread_id: THREAD, name: `x`, files: [ file() ] } ) ).toThrow()
    } )

    it( `refuses the host runtime, also in a queued launch`, () => {
        expect( valid( launch( { host: true } ) ) ).toThrow( `host runtime` )
        const later = { kind: `queue_launch`, when: { kind: `at`, at: new Date( Date.now() + 60_000 ).toISOString() }, launch: { repo_key: `r1`, message: `go`, host: true }, agents: [ { agent: `claude` } ], files: [ file() ] }
        expect( valid( later ) ).toThrow( `host runtime` )
    } )

    it( `leaves room for a full message with 20 long names`, () => {
        const files = Array.from( { length: MAX_ATTACHMENTS }, () => ( { sha256: `a`.repeat( 64 ), name: `n`.repeat( 255 ) } ) )
        expect( JSON.stringify( launch( { message: `x`.repeat( MAX_TEXT_BYTES ), files } ) ).length ).toBeLessThan( MAX_REQUEST_BYTES )
    } )

} )

describe( `intake`, () => {

    it( `a queued message names its files in the order they were picked, and shows its images`, async () => {
        const world = make_world()
        const old = await store_file( Readable.from( [ `stored before` ] ), `old.txt`, { limits, root: world.files_root } )
        const receipt = await world.ask( add( [ { id: world.upload( PNG ), name: `my shot.png` }, { sha256: old.sha256, name: `old.txt` }, { id: world.upload( `a,b` ), name: `data.csv` } ] ) )
        expect( receipt.state ).toBe( `done` )
        expect( world.queued() ).toEqual( [ [ `read these`, ``, `[Attached image: /tmp/babysit-attachments/${ hash_of( PNG ).slice( 0, 12 ) }/my_shot.png]`, line_of( `old.txt`, `stored before` ), line_of( `data.csv`, `a,b` ) ].join( `\n` ) ] )
        expect( world.images() ).toEqual( [ hash_of( PNG ).slice( 0, 12 ) ] )
        expect( readdirSync( world.paths.uploads ) ).toEqual( [] )
    } )

    it( `every agent of one submit gets the same uploads, and the group's prompt keeps naming them`, async () => {
        const world = make_world()
        const files = [ { id: world.upload( `spec` ), name: `spec.md` } ]
        const launch = agent => ( { kind: `launch`, repo_key: world.repo_key, agent, group: `g1`, message: `build it`, files } )
        expect( ( await world.ask( launch( `claude` ) ) ).state ).toBe( `done` )
        expect( ( await world.ask( launch( `codex` ) ) ).state ).toBe( `done` )
        for( const { babysit_id } of world.ops ) {
            expect( world.queued( babysit_id ) ).toEqual( [ `build it\n\n${ line_of( `spec.md`, `spec` ) }` ] )
            expect( read_thread_meta( babysit_id, { root: world.threads_root } ).first_message ).toBe( `build it\n\n${ line_of( `spec.md`, `spec` ) }` )
        }
        expect( world.ops ).toHaveLength( 2 )
    } )

    it( `a fork, a wake and a queued launch carry theirs too`, async () => {
        const world = make_world()
        const files = [ { id: world.upload( `spec` ), name: `spec.md` } ]
        const text = `go on\n\n${ line_of( `spec.md`, `spec` ) }`
        expect( ( await world.ask( { kind: `fork`, babysit_id: THREAD, epoch: `e1`, agent: `claude`, mode: `mudbox`, message: `go on`, files } ) ).state ).toBe( `done` )
        expect( world.messages ).toEqual( [ text ] )

        const later = { kind: `queue_launch`, when: { kind: `at`, at: new Date( Date.now() + 3_600_000 ).toISOString() }, launch: { repo_key: world.repo_key, message: `go on` }, agents: [ { agent: `claude` } ], files }
        expect( ( await world.ask( later ) ).state ).toBe( `done` )
        expect( read_launch_queue( { root: world.host_root } )[ 0 ].launch.message ).toBe( text )

        const asleep = make_world( { live: false, session: { archived_at: new Date().toISOString() } } )
        expect( ( await asleep.ask( { kind: `wake`, thread_id: THREAD, text: `go on`, files: [ { id: asleep.upload( `spec` ), name: `spec.md` } ] } ) ).state ).toBe( `done` )
        expect( asleep.queued() ).toEqual( [ text ] )
    } )

    it( `a launch in several repos arrives as requests at once: each gets the one upload`, async () => {
        const world = make_world()
        const files = [ { id: world.upload( `spec` ), name: `spec.md` } ]
        const later = () => ( { kind: `queue_launch`, when: { kind: `at`, at: new Date( Date.now() + 3_600_000 ).toISOString() }, launch: { repo_key: world.repo_key, message: `go on` }, agents: [ { agent: `claude` } ], files } )
        await Promise.all( [ world.ask( later() ), world.ask( later() ), world.ask( later() ) ] )
        expect( read_launch_queue( { root: world.host_root } ).map( entry => entry.launch.message ) ).toEqual( Array( 3 ).fill( `go on\n\n${ line_of( `spec.md`, `spec` ) }` ) )
    } )

    it( `big files of the first request never let the ones that came with it expire`, async () => {
        // Storing the upload takes half a minute: the clock jumps once it has left the spool
        const started = { uploads: false }
        const world = make_world( { now: ( { paths } ) => Date.now() + ( started.uploads && !readdirSync( paths.uploads ).length ? 30_000 : 0 ) } )
        const files = [ { id: world.upload( `spec` ), name: `spec.md` } ]
        started.uploads = true
        const later = () => ( { kind: `queue_launch`, when: { kind: `at`, at: new Date( Date.now() + 3_600_000 ).toISOString() }, launch: { repo_key: world.repo_key, message: `go on` }, agents: [ { agent: `claude` } ], files } )
        await Promise.all( Array.from( { length: 12 }, () => world.ask( later() ) ) )
        expect( read_launch_queue( { root: world.host_root } ) ).toHaveLength( 12 )
    } )

    it( `a voice message takes its files with it, behind what was said`, async () => {
        const world = make_world()
        world.dispatcher.voice.setup()
        await new Promise( done => setTimeout( done, 5 ) )
        const clip = { id: `v0123456789abcdef`, upload: world.upload( `sound` ), seconds: 7 }
        const { files: _, ...send } = add( [], `[Voice message ${ clip.id } 0:07]` )
        const receipt = await world.ask( { kind: `voice`, clip, sends: [ { protocol: 1, request_id: randomUUID(), ...send } ], files: [ { id: world.upload( `spec` ), name: `spec.md` } ] } )
        expect( receipt.state ).toBe( `done` )
        expect( world.queued() ).toEqual( [ `[Voice message ${ clip.id } 0:07, transcribed]\nlook at these\n\n${ line_of( `spec.md`, `spec` ) }` ] )

        // Files alone are no message, as when nothing was typed
        world.said = ``
        const silent = { id: `v0123456789abcde0`, upload: world.upload( `sound` ), seconds: 1 }
        await world.ask( { kind: `voice`, clip: silent, sends: [ { protocol: 1, request_id: randomUUID(), ...send, item: { ...send.item, id: `i2`, text: `[Voice message ${ silent.id } 0:01]` } } ], files: [ { id: world.upload( `more` ), name: `more.md` } ] } )
        expect( read_voice( { root: world.voice_root } ).clips[ silent.id ] ).toMatchObject( { state: `failed`, error: `No speech heard` } )
    } )

    it( `says which file is missing, and sends nothing`, async () => {
        const world = make_world()
        const kept = { id: world.upload( `here` ), name: `here.txt` }
        const receipt = await world.ask( add( [ kept, { id: randomUUID(), name: `gone.txt` } ] ) )
        expect( receipt ).toMatchObject( { state: `failed`, message: `gone.txt is no longer on the server. Attach it again` } )
        expect( world.queued() ).toEqual( [] )
        // The one that did arrive need not be uploaded again
        expect( ( await world.ask( add( [ kept ] ) ) ).state ).toBe( `done` )
    } )

    it( `a colleague's voice message brings their own files, never the admin's`, async () => {
        const world = make_world( { session: { user: ADA } } )
        world.dispatcher.voice.setup()
        await new Promise( done => setTimeout( done, 5 ) )
        const speak = ( id, files ) => world.ask( {
            kind: `voice`, clip: { id, upload: world.upload( `sound` ), seconds: 7 }, files,
            sends: [ { protocol: 1, request_id: randomUUID(), kind: `launch`, repo_key: world.repo_key, agent: `claude`, message: `[Voice message ${ id } 0:07]` } ],
        }, ADA )
        const secret = await store_file( Readable.from( [ `secret` ] ), `secret.txt`, { limits, root: world.files_root } )
        expect( await speak( `v0123456789abcdef`, [ { sha256: secret.sha256, name: `secret.txt` } ] ) ).toMatchObject( { state: `failed`, message: `secret.txt is no longer on the server. Attach it again` } )
        expect( ( await speak( `v0123456789abcde0`, [ { id: world.upload( `spec` ), name: `spec.md` } ] ) ).state ).toBe( `done` )
        expect( every_stored_file( { root: world.files_root } ).map( ( { name, owner } ) => [ name, owner ] ).sort() ).toEqual( [ [ `secret.txt`, `admin` ], [ `spec.md`, ADA ] ] )
    } )

    it( `nobody gets files from a message that was refused, or from a stranger's edit`, async () => {
        const world = make_world()
        const later = fields => ( { kind: `queue_launch`, when: { kind: `at`, at: new Date( Date.now() + 3_600_000 ).toISOString() }, launch: { repo_key: world.repo_key, message: `go on` }, agents: [ { agent: `claude` } ], ...fields } )
        const owners = () => [ ...new Set( every_stored_file( { root: world.files_root } ).map( ( { owner } ) => owner ) ) ].sort()

        // Ada can't put a file into the admin's store through a launch that is not hers
        const { ref } = await world.ask( later() )
        expect( ( await world.ask( later( { replaces: ref.queued_id, rev: 1, files: [ { id: world.upload( `x` ), name: `x.txt` } ] } ), ADA ) ).state ).toBe( `failed` )
        expect( owners() ).toEqual( [ ADA ] )

        // The admin's edit of hers hands files over once all of them are there
        const hers = await world.ask( later(), ADA )
        const edit = files => world.ask( later( { replaces: hers.ref.queued_id, rev: 1, files } ) )
        const kept = { id: world.upload( `y` ), name: `y.txt` }
        const hers_now = () => every_stored_file( { root: world.files_root } ).filter( ( { owner } ) => owner === ADA ).map( ( { name } ) => name ).sort()
        expect( ( await edit( [ kept, { id: randomUUID(), name: `gone.txt` } ] ) ).state ).toBe( `failed` )
        expect( ( await world.ask( later( { replaces: hers.ref.queued_id, rev: 9, files: [ kept ] } ) ) ).state ).toBe( `failed` )
        expect( hers_now() ).toEqual( [ `x.txt` ] )
        expect( ( await edit( [ kept ] ) ).state ).toBe( `done` )
        expect( hers_now() ).toEqual( [ `x.txt`, `y.txt` ] )
    } )

    it( `refuses threads that could not open them`, async () => {
        const host = make_world( { session: { container_id: null, runtime: `host`, modifiers: [ `host` ] } } )
        const old = make_world( { capabilities: [ `files` ] } )
        for( const [ world, reason ] of [ [ host, /host runtime/ ], [ old, /Restart this thread/ ] ] ) {
            const receipt = await world.ask( add( [ { id: world.upload( `x` ), name: `x.txt` } ] ) )
            expect( receipt.state ).toBe( `failed` )
            expect( receipt.message ).toMatch( reason )
            expect( world.queued() ).toEqual( [] )
        }
    } )

    it( `refuses words that leave no room for the names`, async () => {
        const world = make_world()
        const receipt = await world.ask( add( [ { id: world.upload( `x` ), name: `x.txt` } ], `y`.repeat( MAX_TEXT_BYTES - 10 ) ) )
        expect( receipt ).toMatchObject( { state: `failed`, message: `The message is too long to go with its files. Shorten it` } )
    } )

} )

describe( `named files`, () => {

    const make_store = () => {
        const root = mkdtempSync( join( tmpdir(), `babysit-named-` ) )
        directories.push( root )
        return root
    }

    it( `finds this person's files only, by the names in the text`, async () => {
        const root = make_store()
        const mine = await store_file( Readable.from( [ `mine` ] ), `mine.txt`, { limits, root } )
        await store_file( Readable.from( [ `theirs` ] ), `theirs.txt`, { limits, root, user: `u_0123456789ab` } )
        const text = `look\n\n${ line_of( `renamed.txt`, `mine` ) }\n${ line_of( `theirs.txt`, `theirs` ) }\n${ line_of( `never.txt`, `never` ) }`
        expect( named_files( text, { owner: `admin`, root } ) ).toEqual( [ { sha256: mine.sha256, name: `renamed.txt`, size: 4, path: mine.path, image: false } ] )
        expect( without_files( text ) ).toBe( `look` )
        // An agent's question comes before the answer: a line in there brings nothing
        expect( named_files( `${ text }\n\nyes, go on`, { owner: `admin`, root } ) ).toEqual( [] )

        // Handed over with a message, it is theirs as well
        give_file( mine.sha256, `mine.txt`, `u_0123456789ab`, { root } )
        expect( every_stored_file( { root } ).filter( file => file.sha256 === mine.sha256 ).map( ( { owner } ) => owner ).sort() ).toEqual( [ `admin`, `u_0123456789ab` ] )
    } )

    it( `never follows a path that leaves the folder`, async () => {
        const root = make_store()
        await store_file( Readable.from( [ `mine` ] ), `mine.txt`, { limits, root } )
        expect( named_files( `x\n\n[Attached file: /tmp/babysit-attachments/${ hash_of( `mine` ).slice( 0, 12 ) }/..]`, { owner: `admin`, root } ) ).toEqual( [] )
    } )

    it( `lays them out for one copy the agent can add to`, async () => {
        const root = make_store()
        const file = await store_file( Readable.from( [ `mine` ] ), `mine.txt`, { limits, root } )
        const staged = stage_files( [ file, file ], join( root, `staged` ) )
        expect( readFileSync( join( staged, file.sha256.slice( 0, 12 ), `mine.txt` ), `utf8` ) ).toBe( `mine` )
        expect( statSync( staged ).mode & 0o777 ).toBe( 0o777 )
    } )

    it( `what must stay takes its room first, and the rest makes way for something new`, async () => {
        const root = make_store()
        const ago = days => Date.now() - days * 86_400_000
        const waiting = await store_file( Readable.from( [ `w`.repeat( 600 ) ] ), `waiting.txt`, { limits, root, now: ago( 9 ) } )
        await store_file( Readable.from( [ `o`.repeat( 400 ) ] ), `other.txt`, { limits, root, now: ago( 3 ) } )
        prune_files( { ...limits, store_gb: 900 / 1_024 ** 3 }, { root, held: () => new Set( [ waiting.sha256.slice( 0, 12 ) ] ) } )
        expect( every_stored_file( { root } ).map( ( { name } ) => name ) ).toEqual( [ `waiting.txt` ] )
    } )

    it( `the store's limits spare what a waiting message needs`, async () => {
        const root = make_store()
        const long_ago = Date.now() - 90 * 86_400_000
        for( const content of [ `queued`, `launch`, `spoken`, `answer`, `answered`, `nobody` ] ) await store_file( Readable.from( [ content ] ), `${ content }.txt`, { limits, root, now: long_ago } )

        const roots = { threads_root: join( root, `threads` ), host_root: join( root, `host` ), voice_root: join( root, `voice` ), asks_root: join( root, `asks` ) }
        const save = ( path, body ) => {
            mkdirSync( join( path, `..` ), { recursive: true } )
            writeFileSync( path, JSON.stringify( body ) )
        }
        save( join( roots.threads_root, `t1`, `queue.json` ), { items: [ { text: line_of( `a`, `queued` ) } ] } )
        save( join( roots.host_root, `launch_queue.json` ), { entries: [ { launch: { message: line_of( `a`, `launch` ) } } ] } )
        save( join( roots.voice_root, `index.json` ), { clips: { v1: { sends: [ { text: line_of( `a`, `spoken` ) } ] } } } )
        save( join( roots.asks_root, `r1.json` ), { asks: [ { response: line_of( `a`, `answer` ), delivery: { state: `pending` } }, { response: line_of( `a`, `answered` ), delivery: { state: `delivered` } } ] } )

        expect( prune_files( limits, { root, held: () => held_files( roots ) } ) ).toBe( 2 )
        expect( every_stored_file( { root } ).map( ( { name } ) => name ).sort() ).toEqual( [ `answer.txt`, `launch.txt`, `queued.txt`, `spoken.txt` ] )
    } )

} )
