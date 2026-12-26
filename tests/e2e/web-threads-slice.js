#!/usr/bin/env node

/**
 * Vertical slice gate for the web thread app: the REAL web writer
 * (BridgeStore) against the REAL host side — `babysit web serve` (dispatcher),
 * a CLI launch in Docker + tmux, and the session's own monitor.
 *
 *   launch (first message) → queue → ask round-trip → keys → duplicate launch
 *   id → dispatcher stop/start while the session runs → queued launches wait
 *   → stale close → close → they start in turn, once each, over a killed dispatcher
 *
 * No model calls: the session runs the fake agent image from run.js, overlaid
 * with this checkout's in-container helpers (`babysit ask`) and fake agent.
 *
 *   BABYSIT_E2E_FAKE_IMAGE      base fake image (default babysit:e2e-fake, built by test:e2e)
 *   BABYSIT_E2E_SKIP_BUILD=1    use BABYSIT_E2E_SLICE_IMAGE as is, no overlay build
 *   BABYSIT_E2E_KEEP=1          keep temp dirs for post-mortem
 *
 * Process ownership: real systemd is not assumed. The dispatcher runs as a
 * plain child here, so step 9 proves that sessions it launched are not tied to
 * its process (detached children); the systemd scope variant stays a manual
 * check (GOTCHAS, web dispatcher).
 */

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

const repo_root = resolve( fileURLToPath( new URL( `../../`, import.meta.url ) ) )
const run_id = `babysit-slice-${ Date.now() }-${ Math.random().toString( 16 ).slice( 2, 8 ) }`
const fake_image = process.env.BABYSIT_E2E_FAKE_IMAGE || `babysit:e2e-fake`
const slice_image = process.env.BABYSIT_E2E_SLICE_IMAGE || `babysit:e2e-slice`
const started_at = Date.now()

// Workspaces live under the repo (gitignored `.babysit-e2e-*`): nested Docker
// resolves bind sources on the host through BABYSIT_HOST_WORKSPACE (GOTCHA 127).
// State and HOME stay in the OS temp dir, never the real HOME (GOTCHA 170).
const work_root = mkdtempSync( join( repo_root, `.babysit-e2e-slice-` ) )
const state_root = mkdtempSync( join( tmpdir(), `${ run_id }-` ) )
const paths = {
    home: join( state_root, `home` ),
    babysit_home: join( state_root, `babysit` ),
    bridge: join( state_root, `bridge` ),
    bin: join( state_root, `bin` ),
    dispatcher_log: join( state_root, `dispatcher.log` ),
    roots: join( work_root, `repos` ),
    repo: join( work_root, `repos`, `slice-repo` ),
    tmp: join( work_root, `tmp` ),
}
const tmux_socket = run_id

// ── Environment ─────────────────────────────────────────────────────

for( const dir of [ paths.bin, paths.repo, paths.tmp, join( paths.home, `.claude` ), join( paths.home, `.codex` ), join( paths.home, `.local/share/opencode` ) ] ) {
    mkdirSync( dir, { recursive: true } )
}
writeFileSync( join( paths.home, `.claude/.credentials.json` ), JSON.stringify( { refresh_token: `e2e-claude-token` } ) )
writeFileSync( join( paths.home, `.codex/auth.json` ), JSON.stringify( { refresh_token: `e2e-original-token` } ) )
writeFileSync( join( paths.home, `.local/share/opencode/auth.json` ), JSON.stringify( { refresh_token: `e2e-opencode-token` } ) )
writeFileSync( join( paths.home, `.babysitrc.yaml` ), `web:\n  roots: [ ${ JSON.stringify( paths.roots ) } ]\n` )

// Host-side agent probes find the fake agent; service managers are stubbed so
// `babysit web init` can never install or restart a unit for the real user
for( const agent of [ `claude`, `codex`, `opencode` ] ) symlinkSync( join( repo_root, `tests/e2e/assets/fake-agent.mjs` ), join( paths.bin, agent ) )
for( const manager of [ `systemctl`, `launchctl`, `loginctl`, `systemd-run` ] ) {
    writeFileSync( join( paths.bin, manager ), `#!/bin/sh\necho "${ manager } is stubbed in the slice test" >&2\nexit 1\n` )
    chmodSync( join( paths.bin, manager ), 0o755 )
}

const host_env = { ...process.env }
delete host_env.BABYSIT_HOST_BABYSITRC
const env = {
    ...host_env,
    HOME: paths.home,
    BABYSIT_HOME: paths.babysit_home,
    BABYSIT_WEB_BRIDGE_DIR: paths.bridge,
    BABYSIT_TMUX_SOCKET: tmux_socket,
    BABYSIT_DOCKER_IMAGE: slice_image,
    BABYSIT_E2E_RUN_ID: run_id,
    BABYSIT_E2E_SIBLING_IMAGE: slice_image,
    CLAUDE_CODE_OAUTH_TOKEN: `sk-ant-oat01-e2e-fake-token`,
    CODEX_HOME: join( paths.home, `.codex` ),
    TMPDIR: paths.tmp,
    PATH: `${ paths.bin }:${ process.env.PATH }`,
    AGENT_AUTONOMY_MODE: `yolo`,
    LOG_LEVEL: process.env.LOG_LEVEL || `info`,
}

// ── Helpers ─────────────────────────────────────────────────────────

const run = ( command, args, { timeout_ms = 60_000, ...options } = {} ) => new Promise( ( resolve_run, reject_run ) => {
    const child = spawn( command, args, { cwd: repo_root, env, stdio: [ `ignore`, `pipe`, `pipe` ], ...options } )
    let stdout = ``
    let stderr = ``
    const timer = setTimeout( () => child.kill( `SIGKILL` ), timeout_ms )
    child.stdout.on( `data`, chunk => stdout += chunk )
    child.stderr.on( `data`, chunk => stderr += chunk )
    child.on( `error`, reject_run )
    child.on( `close`, code => {
        clearTimeout( timer )
        if( code === 0 ) return resolve_run( stdout )
        reject_run( new Error( `${ command } ${ args.join( ` ` ) } exited ${ code }\n${ stdout }\n${ stderr }` ) )
    } )
} )
const docker = args => run( `docker`, args, { timeout_ms: 600_000 } )
const tmux = args => run( `tmux`, [ `-L`, tmux_socket, ...args ] )
const cli = args => run( process.execPath, [ join( repo_root, `src/index.js` ), ...args ] )
const read_json = path => {
    try {
        return JSON.parse( readFileSync( path, `utf8` ) )
    } catch {
        return null
    }
}
const read_text = path => {
    try {
        return readFileSync( path, `utf8` )
    } catch {
        return ``
    }
}
const elapsed = () => `${ ( ( Date.now() - started_at ) / 1000 ).toFixed( 1 ) }s`
const step = message => console.log( `[${ elapsed() }] ${ message }` )

/**
 * Poll until `check` returns a truthy value; on timeout, throw with the
 * description plus whatever `diagnose` reports about the current state.
 */
const until = async ( description, check, { timeout_ms = 30_000, every_ms = 250, diagnose = () => `` } = {} ) => {
    const deadline = Date.now() + timeout_ms
    let last_error = null
    while( Date.now() < deadline ) {
        try {
            const value = await check()
            if( value ) return value
        } catch ( error ) {
            last_error = error
        }
        await delay( every_ms )
    }
    const details = await Promise.resolve( diagnose() ).catch( error => `diagnose failed: ${ error.message }` )
    throw new Error( `Timed out after ${ timeout_ms }ms: ${ description }${ last_error ? `\nLast error: ${ last_error.message }` : `` }${ details ? `\n${ details }` : `` }` )
}

const host_file = name => read_json( join( paths.bridge, `state/host/${ name }.json` ) )
const receipt = request_id => host_file( `results` )?.results?.find( result => result.request_id === request_id ) || null
const sessions_on_disk = () => {
    const dir = join( paths.babysit_home, `sessions` )
    return existsSync( dir ) ? readdirSync( dir ).filter( name => name.endsWith( `.json` ) ).map( name => read_json( join( dir, name ) ) ).filter( Boolean ) : []
}
const agent_inputs = () => read_text( join( paths.repo, `e2e-fake-agent.log` ) ).split( `\n` )
    .map( line => line.match( /^\S+ input (".*")$/ )?.[1] ).filter( Boolean ).map( value => JSON.parse( value ) )
const op_log = request_id => read_text( join( paths.babysit_home, `web-host/ops/${ request_id }.log` ) ).slice( -4_000 )
const pane = async session => session?.tmux_session ? tmux( [ `capture-pane`, `-p`, `-t`, session.tmux_session, `-S`, `-60` ] ).catch( error => error.message ) : `(no tmux session)`

// ── Dispatcher child ────────────────────────────────────────────────

let dispatcher = null
const announcements = () => read_text( paths.dispatcher_log ).split( `Babysit web dispatcher running` ).length - 1
const start_dispatcher = async () => {
    const before = announcements()
    const output = openSync( paths.dispatcher_log, `a` )
    dispatcher = spawn( process.execPath, [ join( repo_root, `src/index.js` ), `web`, `serve` ], { cwd: repo_root, env, stdio: [ `ignore`, output, output ] } )
    const child = dispatcher
    child.exited = new Promise( resolve_exit => child.on( `exit`, code => resolve_exit( code ) ) )
    await until( `dispatcher announces its loop`, () => announcements() > before, { timeout_ms: 20_000, diagnose: () => read_text( paths.dispatcher_log ) } )
}
const stop_dispatcher = async () => {
    if( !dispatcher ) return null
    const child = dispatcher
    dispatcher = null
    child.kill( `SIGTERM` )
    const code = await Promise.race( [ child.exited, delay( 15_000 ).then( () => `timeout` ) ] )
    if( code === `timeout` ) child.kill( `SIGKILL` )
    return code
}

const diagnostics = async ( { request_id, session } = {} ) => [
    `── dispatcher log (tail)`, read_text( paths.dispatcher_log ).slice( -3_000 ),
    ...request_id ? [ `── receipt`, JSON.stringify( receipt( request_id ) ), `── op log`, op_log( request_id ) ] : [],
    ...session ? [ `── pane`, await pane( session ), `── state`, JSON.stringify( store?.session( session.babysit_id ) )?.slice( 0, 3_000 ) ] : [],
    `── agent inputs`, JSON.stringify( agent_inputs() ),
].join( `\n` )

// ── Slice image: the fake image plus this checkout's helpers ────────

const build_slice_image = async () => {
    if( process.env.BABYSIT_E2E_SKIP_BUILD === `1` ) return step( `Using ${ slice_image } as is` )
    const context = join( state_root, `image` )
    mkdirSync( context )
    cpSync( join( repo_root, `src/docker/assets/effort` ), join( context, `effort` ), { recursive: true } )
    cpSync( join( repo_root, `tests/e2e/assets/fake-agent.mjs` ), join( context, `fake-agent.mjs` ) )
    writeFileSync( join( context, `Dockerfile` ), [
        `ARG BASE_IMAGE`,
        `FROM \${BASE_IMAGE}`,
        `COPY effort/ /opt/babysit-effort/`,
        `COPY fake-agent.mjs /usr/local/e2e-bin/fake-agent.mjs`,
        `RUN chmod +x /opt/babysit-effort/bin.mjs /usr/local/e2e-bin/fake-agent.mjs`,
        ``,
    ].join( `\n` ) )
    step( `Building ${ slice_image } from ${ fake_image }` )
    await docker( [ `build`, `-q`, `-t`, slice_image, `--build-arg`, `BASE_IMAGE=${ fake_image }`, context ] )
}

// ── The slice ───────────────────────────────────────────────────────

let store = null
let session = null

try {

    await run( `docker`, [ `info` ], { timeout_ms: 20_000 } ).catch( error => {
        throw new Error( `Docker is required for the slice gate: ${ error.message.split( `\n` )[0] }` )
    } )
    await run( `docker`, [ `image`, `inspect`, fake_image ], { timeout_ms: 20_000 } ).catch( () => {
        throw new Error( `Missing ${ fake_image }; build it with npm run test:e2e (or BABYSIT_E2E_ONLY=<case> npm run test:e2e)` )
    } )
    await build_slice_image()

    await run( `git`, [ `init`, `-q`, paths.repo ] )
    writeFileSync( join( paths.repo, `README.md` ), `slice repo\n` )

    // 1. Bridge + dispatcher
    const initialized = await cli( [ `web`, `init` ] )
    assert.match( initialized, /Access token \(shown once\)/, `web init prints the token` )
    await start_dispatcher()
    step( `PASS 1: web init, dispatcher running` )

    const { BridgeStore } = await import( `../../web/server/bridge.js` )
    store = new BridgeStore( {
        heartbeat_ttl_ms: 30_000,
        request_dir: join( paths.bridge, `requests` ),
        request_ttl_ms: 20_000,
        state_dir: join( paths.bridge, `state` ),
    } )

    // 2. Launch with a first message, by the repo id fleet.json publishes
    const repo = await until( `fleet.json lists the temp repo`, () => host_file( `fleet` )?.repos?.find( entry => entry.name === `slice-repo` ), { diagnose: () => `fleet: ${ JSON.stringify( host_file( `fleet` ) ) }\n${ read_text( paths.dispatcher_log ) }` } )
    const launch_id = crypto.randomUUID()
    const launch_body = { kind: `launch`, repo_key: repo.key, agent: `codex`, yolo: true, name: `slice`, message: `first message` }
    store.host_request( launch_body, { request_id: launch_id } )

    // 3. Receipt done → session record + monitor state with thread fields
    const launched = await until( `launch receipt settles`, () => [ `done`, `failed` ].includes( receipt( launch_id )?.state ) && receipt( launch_id ), {
        timeout_ms: 360_000, every_ms: 500, diagnose: () => diagnostics( { request_id: launch_id } ),
    } )
    assert.equal( launched.state, `done`, `launch failed: ${ launched.message }\n${ op_log( launch_id ) }` )
    const babysit_id = launched.ref?.babysit_id
    assert.ok( babysit_id, `launch receipt names the new session` )
    session = sessions_on_disk().find( entry => entry.babysit_id === babysit_id )
    assert.ok( session, `session record exists for ${ babysit_id }` )
    step( `PASS 3a: launch receipt done (${ babysit_id })` )

    const live_state = async ( description = `monitor state` ) => until( description, () => store.session( babysit_id ), { timeout_ms: 30_000, diagnose: () => diagnostics( { session } ) } )
    const state = await until( `monitor publishes thread fields`, () => {
        const value = store.session( babysit_id )
        return value?.thread_id && value.capabilities.includes( `queue` ) && value.capabilities.includes( `keys` ) && value
    }, { timeout_ms: 60_000, diagnose: () => diagnostics( { session } ) } )
    assert.equal( state.thread_id, babysit_id, `a new thread's id is its first launch id` )
    const thread_id = state.thread_id

    await until( `first message reaches the agent`, () => agent_inputs().includes( `first message` ), { timeout_ms: 90_000, diagnose: () => diagnostics( { session } ) } )
    // Delivered by the queue (not typed some other way): the thread journal says so
    const journal_has = ( kind, predicate ) => ( store.thread( thread_id )?.entries || [] ).some( entry => entry.kind === kind && predicate( entry ) )
    await until( `first message journaled as a queue delivery`, () => journal_has( `event`, entry => entry.meta?.type === `queue` && entry.text === `first message` ), {
        diagnose: async () => `thread: ${ JSON.stringify( store.thread( thread_id ) )?.slice( 0, 3_000 ) }\n${ await diagnostics( { session } ) }`,
    } )
    // The journal can land before the next published snapshot drops the item: wait, don't sample
    const settled = () => {
        const value = store.session( babysit_id )
        return value && !value.queue.items.some( item => item.text === `first message` && item.state === `pending` )
    }
    await until( `first message is no longer pending`, settled, { timeout_ms: 15_000, diagnose: () => diagnostics( { session } ) } )
    assert.equal( agent_inputs().filter( text => text === `first message` ).length, 1, `first message typed exactly once` )
    step( `PASS 3b: state has thread_id + queue/keys capabilities; first message delivered once ready` )

    // Monitor requests: wait for the monitor's own verdict in its state file
    const monitor_result = async ( request_id, description ) => until( description, async () => {
        const value = await live_state()
        return value.results?.find( result => result.request_id === request_id && result.status !== `pending` )
    }, { diagnose: () => diagnostics( { session } ) } )

    // 4. Queue: a future timed item must not block a later idle item
    const timed_id = crypto.randomUUID()
    const later_id = crypto.randomUUID()
    const in_an_hour = new Date( Date.now() + 3_600_000 ).toISOString()
    for( const item of [ { id: timed_id, text: `timed later`, trigger: `at`, at: in_an_hour }, { id: later_id, text: `queued idle message`, trigger: `idle` } ] ) {
        const { request_id } = store.queue( await live_state(), { kind: `queue`, op: `add`, item } )
        const verdict = await monitor_result( request_id, `queue add ${ item.text } answered` )
        assert.equal( verdict.status, `accepted`, `queue add rejected: ${ verdict.message }` )
    }
    await until( `idle item delivered behind a future timed item`, () => agent_inputs().includes( `queued idle message` ), { timeout_ms: 60_000, diagnose: () => diagnostics( { session } ) } )
    const queued = ( await live_state() ).queue.items
    assert.equal( queued.find( item => item.id === timed_id )?.state, `pending`, `the timed item waits for its time` )
    assert.ok( !agent_inputs().includes( `timed later` ), `the timed item was not typed early` )
    assert.equal( agent_inputs().filter( text => text === `queued idle message` ).length, 1, `idle item typed exactly once` )
    step( `PASS 4: queue add → idle delivery; future timed item does not block` )

    // 4b. An image: upload → the agent's message → a picture the web can serve, under the name the message gives it
    const png = Buffer.from( `iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==`, `base64` )
    const upload = await store.receive_upload( Object.assign( Readable.from( [ png ] ), { headers: { 'content-length': String( png.length ) } } ) )
    store.send( { session: await live_state(), text: `look at this`, attachments: [ { id: upload.id, name: `shot.png` } ], request_id: crypto.randomUUID() } )
    const typed = await until( `the image reaches the agent`, () => agent_inputs().join( `\n` ).match( /\[Attached image: (\/tmp\/babysit-attachments\/([0-9a-f]{12})\/shot\.png)\]/ ), { timeout_ms: 60_000, diagnose: () => diagnostics( { session } ) } )
    assert.deepEqual( readFileSync( join( paths.bridge, `state/images/admin`, typed[ 2 ] ) ), png, `the web has the picture the message names` )
    await docker( [ `exec`, session.container_id, `test`, `-s`, typed[ 1 ] ] )
    step( `PASS 4b: an image reaches the agent, and the web can show it` )

    // 4c. A queued message with more files than an older session takes: each one is there to read
    const upload_text = async text => ( await store.receive_upload( Object.assign( Readable.from( [ Buffer.from( text ) ] ), { headers: { 'content-length': String( text.length ) } } ) ) ).id
    const some_files = await Promise.all( [ 1, 2, 3, 4, 5, 6 ].map( async number => ( { id: await upload_text( `content ${ number }` ), name: `file ${ number }.txt` } ) ) )
    const with_files_id = crypto.randomUUID()
    store.host_request( { kind: `queue`, thread_id: babysit_id, op: `add`, item: { id: crypto.randomUUID(), text: `read all six`, trigger: `idle` }, files: some_files }, { request_id: with_files_id } )
    const read_attached = async ( container_id, pattern, count ) => {
        const paths_in = await until( `${ pattern } reaches the agent`, () => {
            const found = [ ...agent_inputs().join( `\n` ).matchAll( new RegExp( `\\[Attached file: (/tmp/babysit-attachments/[0-9a-f]{12}/${ pattern }\\.txt)`, `g` ) ) ].map( ( [ , path ] ) => path )
            // The agent logs a message line by line: wait for the last one
            return found.length >= count && found
        }, { timeout_ms: 60_000, diagnose: () => diagnostics( { request_id: with_files_id } ) } )
        return Promise.all( paths_in.map( path => docker( [ `exec`, `-u`, `node`, container_id, `cat`, path ] ) ) )
    }
    assert.deepEqual( await read_attached( session.container_id, `file_\\d`, 6 ), [ 1, 2, 3, 4, 5, 6 ].map( number => `content ${ number }` ) )
    step( `PASS 4c: a queued message brings six files, readable in the container` )

    // 5. Ask round-trip: in-container `babysit ask` → asks.json → respond → pane
    session = sessions_on_disk().find( entry => entry.babysit_id === babysit_id )
    assert.ok( session.container_id, `session runs in a container` )
    const asked = await docker( [ `exec`, `-u`, `node`, session.container_id, `babysit`, `ask`, `Need a decision` ] ).catch( async error => {
        throw new Error( `babysit ask failed in the container: ${ error.message }\n${ await diagnostics( { session } ) }` )
    } )
    step( `babysit ask said: ${ asked.trim() }` )
    const ask = await until( `ask published in asks.json`, () => host_file( `asks` )?.asks?.find( entry => entry.text === `Need a decision` && entry.status === `open` ), {
        diagnose: async () => `asks: ${ JSON.stringify( host_file( `asks` ) ) }\n${ await diagnostics( { session } ) }`,
    } )
    assert.equal( ask.thread_id, thread_id, `the ask belongs to the asking thread` )
    const answer_id = crypto.randomUUID()
    store.host_request( { kind: `ask`, ask_id: ask.id, op: `respond`, text: `Ship it` }, { request_id: answer_id } )
    const answered = await until( `ask respond receipt`, () => [ `done`, `failed` ].includes( receipt( answer_id )?.state ) && receipt( answer_id ), { diagnose: () => diagnostics( { request_id: answer_id } ) } )
    assert.equal( answered.state, `done`, `ask respond failed: ${ answered.message }` )
    await until( `answer typed into the asking thread`, () => agent_inputs().includes( `This is a response to your note: Need a decision` ) && agent_inputs().includes( `Ship it` ), {
        timeout_ms: 60_000, diagnose: () => diagnostics( { session } ),
    } )
    assert.ok( journal_has( `ask`, entry => entry.text === `Need a decision` ), `the ask is journaled on its thread` )
    // Duplicate guard: a second typing would follow within the same delivery pass
    await delay( 1_000 )
    assert.equal( agent_inputs().filter( text => text === `This is a response to your note: Need a decision` ).length, 1, `the answer is typed exactly once` )
    await until( `ask shows resolved`, () => host_file( `asks` )?.asks?.find( entry => entry.id === ask.id )?.status === `resolved`, { diagnose: () => JSON.stringify( host_file( `asks` ) ) } )
    step( `PASS 5: babysit ask → asks.json → respond → "This is a response to your note: …" in the pane` )

    // 6. Keys
    const keys = store.send_keys( { session: await live_state(), keys: [ `esc` ] } )
    const pressed = await monitor_result( keys.request_id, `keys request answered` )
    assert.equal( pressed.status, `accepted`, `keys rejected: ${ pressed.message }` )
    step( `PASS 6: keys [esc] accepted by the monitor` )

    // 7. A retried launch (same request id) never launches twice
    store.host_request( launch_body, { request_id: launch_id } )
    await until( `retried launch request claimed`, () => !existsSync( join( paths.bridge, `requests/host--${ launch_id }.json` ) ), { diagnose: () => diagnostics() } )
    await delay( 1_500 )
    assert.equal( sessions_on_disk().length, 1, `a retried launch id started another session` )
    assert.equal( receipt( launch_id )?.ref?.babysit_id, babysit_id, `the retried launch keeps the original outcome` )
    step( `PASS 7: duplicate launch request id is deduped by its receipt` )

    // 9. Dispatcher stop + start while the session runs (plain process; see header)
    const stopped = await stop_dispatcher()
    assert.equal( stopped, 0, `dispatcher exits cleanly on SIGTERM` )
    await delay( 1_000 )
    await tmux( [ `has-session`, `-t`, session.tmux_session ] )
    await live_state( `monitor keeps publishing without the dispatcher` )
    await start_dispatcher()
    const after_restart = crypto.randomUUID()
    store.queue( await live_state(), { kind: `queue`, op: `add`, item: { id: after_restart, text: `after dispatcher restart`, trigger: `idle` } } )
    await until( `session still takes queued input after the dispatcher restart`, () => agent_inputs().includes( `after dispatcher restart` ), { timeout_ms: 60_000, diagnose: () => diagnostics( { session } ) } )
    step( `PASS 9: dispatcher stop/start leaves the session and its monitor running` )

    // 10a. Queue two launches: one for when the repo is empty, one after the first
    const queue_launch = async ( name, when, files ) => {
        const id = crypto.randomUUID()
        store.host_request( { kind: `queue_launch`, when, launch: { repo_key: repo.key, yolo: true, name, message: `${ name } message` }, agents: [ { agent: `codex` } ], ...files && { files } }, { request_id: id } )
        const answer = await until( `${ name } queued`, () => [ `done`, `failed` ].includes( receipt( id )?.state ) && receipt( id ), { diagnose: () => diagnostics( { request_id: id } ) } )
        assert.equal( answer.state, `done`, `queueing failed: ${ answer.message }` )
        return answer.ref.queued_id
    }
    const queue_entry = id => host_file( `launch_queue` )?.entries?.find( entry => entry.id === id ) || null
    const sessions_named = name => sessions_on_disk().filter( entry => entry.name === name )
    const first_queued = await queue_launch( `queued-one`, { kind: `all_closed`, scope: `repo` }, [ { id: await upload_text( `kept until it starts` ), name: `scheduled.txt` } ] )
    const next_queued = await queue_launch( `queued-two`, { kind: `threads`, entry_ids: [ first_queued ] } )
    await until( `the queue says what it waits for`, () => queue_entry( first_queued )?.waiting_on?.some( blocker => blocker.thread_id === thread_id ), { diagnose: () => JSON.stringify( host_file( `launch_queue` ) ) } )
    assert.equal( await stop_dispatcher(), 0 )
    await start_dispatcher()
    // Longer than one look at the queue: an idle thread is still open
    await delay( 7_000 )
    assert.equal( queue_entry( first_queued )?.state, `waiting`, `an open thread holds the queue, over a restart too` )
    assert.equal( sessions_on_disk().length, 1, `nothing started early` )
    step( `PASS 10a: queued launches wait for an open thread, over a dispatcher restart` )

    // 8. Close: a stale epoch is refused, the live one closes
    const { epoch } = await live_state()
    const stale_id = crypto.randomUUID()
    store.host_request( { kind: `close`, babysit_id, epoch: `stale-${ epoch }`.slice( 0, 128 ) }, { request_id: stale_id } )
    const stale = await until( `stale close answered`, () => [ `done`, `failed` ].includes( receipt( stale_id )?.state ) && receipt( stale_id ), { diagnose: () => diagnostics( { request_id: stale_id } ) } )
    assert.equal( stale.state, `failed`, `a close with a stale epoch must be refused` )
    step( `stale close refused with: ${ stale.message }` )
    await tmux( [ `has-session`, `-t`, session.tmux_session ] )

    const close_id = crypto.randomUUID()
    const close_started = Date.now()
    store.host_request( { kind: `close`, babysit_id, epoch }, { request_id: close_id } )
    const closed = await until( `close receipt settles`, () => [ `done`, `failed` ].includes( receipt( close_id )?.state ) && receipt( close_id ), { timeout_ms: 120_000, diagnose: () => diagnostics( { request_id: close_id, session } ) } )
    assert.equal( closed.state, `done`, `close failed: ${ closed.message }\n${ op_log( close_id ) }` )
    step( `close receipt done in ${ ( ( Date.now() - close_started ) / 1000 ).toFixed( 1 ) }s` )
    await until( `tmux session gone`, () => tmux( [ `has-session`, `-t`, session.tmux_session ] ).then( () => false, () => true ), { timeout_ms: 30_000 } )
    // Its own container: the queue may be starting the next one already
    const container_gone = id => until( `container gone`, async () => !( await docker( [ `ps`, `-q`, `--no-trunc`, `--filter`, `id=${ id }` ] ) ).trim(), { timeout_ms: 120_000, every_ms: 1_000 } )
    await container_gone( session.container_id )
    assert.equal( read_json( join( paths.babysit_home, `sessions/${ babysit_id }.json` ) )?.expected_open, false, `a web close is not recovered` )
    step( `PASS 8: stale-epoch close refused; live close ends tmux + container` )

    // 10b. The close was the queue's turn. Kill the dispatcher mid-launch: still exactly one
    await until( `the first queued launch is claimed`, () => queue_entry( first_queued )?.state === `launching` || sessions_named( `queued-one` ).length, { timeout_ms: 60_000, every_ms: 50, diagnose: () => diagnostics() } )
    dispatcher.kill( `SIGKILL` )
    await dispatcher.exited
    dispatcher = null
    await start_dispatcher()

    const queued_session = async name => {
        await until( `${ name } takes its message`, () => agent_inputs().includes( `${ name } message` ), { timeout_ms: 180_000, diagnose: async () => `${ JSON.stringify( host_file( `launch_queue` ) ) }\n${ await diagnostics( { session: sessions_named( name )[ 0 ] } ) }` } )
        // Room for a second start to show itself
        await delay( 7_000 )
        assert.equal( sessions_named( name ).length, 1, `${ name } started exactly once` )
        assert.equal( agent_inputs().filter( text => text === `${ name } message` ).length, 1, `${ name } got its message exactly once` )
        return sessions_named( name )[ 0 ]
    }
    const close_queued = async started => {
        const live = await until( `${ started.name } is live`, () => store.session( started.babysit_id ), { timeout_ms: 30_000 } )
        const id = crypto.randomUUID()
        store.host_request( { kind: `close`, babysit_id: started.babysit_id, epoch: live.epoch }, { request_id: id } )
        const answer = await until( `${ started.name } closes`, () => [ `done`, `failed` ].includes( receipt( id )?.state ) && receipt( id ), { timeout_ms: 120_000, diagnose: () => diagnostics( { request_id: id } ) } )
        assert.equal( answer.state, `done`, answer.message )
        await container_gone( started.container_id )
    }
    const one = await queued_session( `queued-one` )
    assert.equal( queue_entry( first_queued ), null, `a started launch leaves the queue` )
    assert.equal( queue_entry( next_queued )?.waiting_on?.[ 0 ]?.thread_id, one.thread_id || one.babysit_id, `the next one waits for the thread it became` )
    assert.equal( sessions_named( `queued-two` ).length, 0 )
    assert.deepEqual( await read_attached( one.container_id, `scheduled`, 1 ), [ `kept until it starts` ] )
    step( `PASS 10c: a scheduled thread finds its file when it starts` )
    await close_queued( one )
    await close_queued( await queued_session( `queued-two` ) )
    await until( `the queue is empty`, () => host_file( `launch_queue` )?.entries?.length === 0 )
    step( `PASS 10b: each close starts the next queued launch, once, over a killed dispatcher` )

    console.log( `PASS web threads slice in ${ elapsed() }` )

} catch ( error ) {
    console.error( `FAIL web threads slice after ${ elapsed() }: ${ error.stack || error.message }` )
    process.exitCode = 1
} finally {
    await stop_dispatcher().catch( () => null )
    await tmux( [ `kill-server` ] ).catch( () => null )
    const leftovers = ( await docker( [ `ps`, `-aq`, `--filter`, `label=babysit.e2e_run=${ run_id }` ] ).catch( () => `` ) ).trim().split( `\n` ).filter( Boolean )
    if( leftovers.length ) await docker( [ `rm`, `-f`, ...leftovers ] ).catch( () => null )
    // Monitors are detached processes that exit with their tmux session; give them a moment
    await delay( 500 )
    if( process.env.BABYSIT_E2E_KEEP === `1` ) console.log( `Kept ${ work_root } and ${ state_root }` )
    else {
        // Containers may leave root-owned files in the workspace; best effort
        rmSync( work_root, { recursive: true, force: true, maxRetries: 3 } )
        rmSync( state_root, { recursive: true, force: true, maxRetries: 3 } )
    }
    process.exit()
}
