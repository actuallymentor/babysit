#!/usr/bin/env node

/*
 * Real Antigravity CLI against a local Gemini SSE fixture: no Google login,
 * no paid inference. Exercises Babysit's own pieces against the native TUI,
 * hooks and storage: launch seeds + settings merge, readiness, activity,
 * completion capture (identity, turn events, reply), native model/effort
 * controls with readback, /clear reset, exit hint, resume guard, transcript
 * check, handoff + thread readers (token usage) and the archive mirror.
 *
 *   AGY_E2E_BINARY=/path/to/agy node tests/e2e/antigravity.js   (default: agy on PATH)
 */

import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'

import { antigravity } from '../../src/agents/antigravity.js'
import { antigravity_extra_mounts } from '../../src/agents/setup.js'
import { COMPLETION_HELPER_PATH, COMPLETION_HELPER_SOURCE } from '../../src/agents/completion_capture.js'
import { agent_activity } from '../../src/babysit/activity.js'
import { model_from_screen } from '../../src/agents/model_screen.js'
import { terminal_control } from '../../src/control/terminal.js'
import { CHECK_TRANSCRIPT } from '../../src/sessions/transcript.js'
import { READ_TRANSCRIPT } from '../../src/sessions/handoff.js'
import { READ_INCREMENT } from '../../src/threads/ingest.js'
import { MIRROR_SCRIPT } from '../../src/sessions/transcript_archive.js'
import { extract_session_id } from '../../src/sessions/extract.js'
import { agy_catalog, resolve_agy_model } from '../../src/docker/assets/effort/agy-catalog.mjs'

const exec_file = promisify( execFile )
const binary = process.env.AGY_E2E_BINARY || `agy`
const root = mkdtempSync( join( tmpdir(), `babysit-agy-e2e-` ) )
const home = join( root, `home` )
const workspace = join( root, `workspace` )
const state = join( home, `.gemini`, `antigravity-cli` )
const helper = join( root, `capture.py` )
const completion = join( root, `completion` )
const socket = `babysit-agy-e2e-${ process.pid }`
const session = `agy`
const launch_id = `11111111-1111-1111-1111-111111111111`
const pass = name => console.log( `PASS ${ name }` )

const tmux = ( ...args ) => exec_file( `tmux`, [ `-L`, socket, ...args ] ).then( result => result.stdout )
const capture = () => tmux( `capture-pane`, `-p`, `-t`, session )
const send_text = async text => {
    await tmux( `send-keys`, `-t`, session, `-l`, text )
    await delay( 150 )
    await tmux( `send-keys`, `-t`, session, `Enter` )
}
const send_keys = ( ...keys ) => tmux( `send-keys`, `-t`, session, ...keys )
const until = async ( what, predicate, timeout_ms = 30_000 ) => {
    const deadline = Date.now() + timeout_ms
    while( Date.now() < deadline ) {
        const screen = await capture().catch( () => `` )
        if( await predicate( screen ) ) return screen
        await delay( 150 )
    }
    throw new Error( `Timed out waiting for ${ what }\n${ await capture().catch( () => `` ) }` )
}
const events = () => existsSync( join( completion, `events.jsonl` ) )
    ? readFileSync( join( completion, `events.jsonl` ), `utf8` ).trim().split( `\n` ).filter( Boolean ).map( line => JSON.parse( line ) )
    : []
const python = ( script, args ) => spawnSync( `python3`, [ `-I`, `-c`, script, ...args ], { encoding: `utf8` } )

// Gemini fixture: SLOW in the newest user turn delays the reply 6 s
const requests = []
const server = createServer( async ( request, response ) => {
    const chunks = []
    for await ( const chunk of request ) chunks.push( chunk )
    const body = JSON.parse( Buffer.concat( chunks ).toString() || `{}` )
    const last = ( body.contents?.at( -1 )?.parts || [] ).map( part => part.text || `` ).join( ` ` )
    requests.push( { url: request.url, last } )
    const reply = `Fixture reply ${ requests.length }.`
    response.writeHead( 200, { 'Content-Type': `text/event-stream` } )
    const send = () => response.end( `data: ${ JSON.stringify( {
        candidates: [ { content: { role: `model`, parts: [ { text: reply } ] }, finishReason: `STOP` } ],
        usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 8, totalTokenCount: 128 },
    } ) }\n\n` )
    if( /SLOW/.test( last ) ) setTimeout( send, 6_000 )
    else send()
} )

const env = () => ( {
    PATH: process.env.PATH, TERM: `xterm-256color`, HOME: home,
    GEMINI_API_KEY: `synthetic-e2e-key`,
    GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${ server.address().port }`,
    ...antigravity.extra_env(),
    BABYSIT_COMPLETION_FILE: join( completion, `message.json` ),
    BABYSIT_COMPLETION_LAUNCH_ID: launch_id,
} )

const launch = async ( ...args ) => {
    const variables = Object.entries( env() ).map( ( [ key, value ] ) => `${ key }=${ value }` )
    await tmux( `new-session`, `-d`, `-s`, session, `-x`, `120`, `-y`, `40`, `-c`, workspace,
        `env`, ...variables, `python3`, helper, `launch`, `antigravity`, binary, antigravity.flags.skip_permissions(), ...args )
    await tmux( `set-option`, `-t`, session, `remain-on-exit`, `on` )
}

try {

    await exec_file( binary, [ `--version` ] ).catch( () => {
        throw new Error( `Real Antigravity CLI required: install agy or set AGY_E2E_BINARY` )
    } )
    await new Promise( listen => server.listen( 0, `127.0.0.1`, listen ) )
    mkdirSync( workspace, { recursive: true } )
    mkdirSync( completion, { mode: 0o700 } )
    writeFileSync( helper, COMPLETION_HELPER_SOURCE )

    // ── Launch seeds, exactly as a host with a finished agy setup stages them
    const host = join( root, `host` )
    mkdirSync( join( host, `antigravity-cli`, `cache` ), { recursive: true } )
    mkdirSync( join( host, `config` ) )
    writeFileSync( join( host, `antigravity-cli`, `settings.json` ), JSON.stringify( {
        trustedWorkspaces: [ workspace ], statusLine: { type: `command`, command: `/host/only/status` },
    } ) )
    writeFileSync( join( host, `antigravity-cli`, `cache`, `onboarding.json` ), JSON.stringify( {
        consumerOnboardingComplete: true, enterpriseOnboardingComplete: false, onboardingComplete: true,
    } ) )
    const seeds = antigravity_extra_mounts( { state_dir: join( host, `antigravity-cli` ), config_dir: join( host, `config` ), completion_capture: {} } )
    for( const seed of seeds ) {
        const target = seed.target.replace( /^\/home\/node/, home )
        mkdirSync( dirname( target ), { recursive: true } )
        writeFileSync( target, readFileSync( seed.source, `utf8` ).replaceAll( COMPLETION_HELPER_PATH, helper ) )
        rmSync( seed.cleanup, { recursive: true, force: true } )
    }
    const merged = spawnSync( `python3`, [ `-I`, `src/docker/assets/antigravity-settings.py`, binary ], { env: env(), encoding: `utf8` } )
    assert.equal( merged.status, 0, merged.stderr )
    const settings = JSON.parse( readFileSync( join( state, `settings.json` ), `utf8` ) )
    assert.deepEqual( settings.trustedWorkspaces, [ workspace, `/workspace` ] )
    assert.equal( settings.modelProvider, `gemini` )
    assert.equal( settings.statusLine, undefined )
    pass( `seeds + settings merge: trust kept, API route chosen, host statusLine dropped` )

    // ── Headless auth probe shape
    const probe = await exec_file( binary, antigravity.auth_check.args( `AUTH_PROBE` ), { env: env(), cwd: workspace, timeout: 60_000 } )
    assert.match( probe.stdout, /Fixture reply/ )
    pass( `auth probe args answer headlessly` )

    // ── Launch: seeded onboarding + trust leave no startup screen
    await launch()
    const ready = await until( `composer`, screen => antigravity.initial_prompt_ready( screen ) )
    assert.equal( antigravity.startup_dialog( ready ), null )
    assert.equal( agent_activity( ready, `antigravity` ), `idle` )
    pass( `launch reaches an empty composer with no startup dialog` )

    // ── A turn: running while the reply streams, idle after; capture events + reply
    await send_text( `first turn SLOW` )
    await until( `running`, screen => agent_activity( screen, `antigravity` ) === `running` )
    const idle = await until( `reply`, screen => /Fixture reply/.test( screen ) && agent_activity( screen, `antigravity` ) === `idle` )
    await until( `turn_completed`, () => events().some( event => event.type === `turn_completed` ), 10_000 )
    const kinds = events().map( event => event.type )
    assert.deepEqual( kinds.slice( 0, 3 ), [ `session_id`, `turn_started`, `turn_completed` ] )
    const first_id = events()[ 0 ].session_id
    const message = JSON.parse( readFileSync( join( completion, `message.json` ), `utf8` ) )
    assert.equal( message.session_id, first_id )
    assert.match( message.text, /^Fixture reply \d+\.$/ )
    assert.match( model_from_screen( `antigravity`, idle ) || ``, /^Gemini / )
    pass( `turn: running → idle, session_id/turn_started/turn_completed events, reply captured, model in footer` )

    // ── Native controls through the real pane (catalog from `agy models`)
    const { models } = await agy_catalog( { run: ( command, args, options ) => exec_file( binary, args, { ...options, env: env() } ) } )
    const target = await resolve_agy_model( models.find( model => model.effort === `low` ).family, {
        catalog: async () => ( { models } ),
    } )
    const control = ( operation, value, extra = {} ) => terminal_control( {
        agent: `antigravity`, operation, value, capture, send_text, send_keys, timeout_ms: 8_000, ...extra,
    } )
    const switched = await control( `model`, target.id, { target } )
    assert.equal( switched.applied, target.id )
    await until( `footer model`, screen => model_from_screen( `antigravity`, screen ) === target.family_name )
    const listed = await control( `effort` )
    assert.deepEqual( [ ...listed.supported ].sort(), [ ...target.efforts ].sort() )
    assert.equal( antigravity.screen.owned_dialog( await capture() ), false )
    const level = target.efforts.find( effort => effort !== target.effort )
    assert.equal( ( await control( `effort`, level ) ).applied, level )
    await until( `footer effort`, screen => screen.trimEnd().split( `\n` ).at( -1 ).endsWith( `· ${ level }` ) )
    const missing = [ `max`, `xhigh` ].find( effort => !target.efforts.includes( effort ) )
    if( missing ) {
        await assert.rejects( control( `effort`, missing ), error => error.code === `CONTROL_UNSUPPORTED` && /Supported:/.test( error.message ) )
    }
    pass( `native /model ${ target.id }, /effort list + ${ level }${ missing ? ` + refused ${ missing }` : `` } with readback` )

    // ── babysit reset: /clear starts a new conversation in the same process
    await send_text( antigravity.reset_command )
    await until( `cleared`, screen => antigravity.initial_prompt_ready( screen ) && !/first turn SLOW/.test( screen ) )
    await send_text( `after reset` )
    await until( `new session`, () => events().filter( event => event.type === `session_id` ).length === 2, 20_000 )
    const second_id = events().filter( event => event.type === `session_id` )[ 1 ].session_id
    assert.notEqual( second_id, first_id )
    await until( `second reply`, () => events().filter( event => event.type === `turn_completed` ).length === 2, 20_000 )
    pass( `reset (${ antigravity.reset_command }) binds the new conversation` )

    // ── Exit hint carries the resume id
    await until( `idle`, screen => antigravity.initial_prompt_ready( screen ) )
    await send_text( `/exit` )
    const exited = await until( `exit hint`, screen => /agy --conversation=/.test( screen ) )
    assert.equal( extract_session_id( exited, antigravity.session_id_pattern ), second_id )
    await tmux( `kill-session`, `-t`, session )
    pass( `exit hint → native id` )

    // ── Transcript check (resume gate), resume, guard
    assert.equal( python( CHECK_TRANSCRIPT, [ `antigravity`, first_id, state ] ).status, 0 )
    assert.equal( python( CHECK_TRANSCRIPT, [ `antigravity`, `00000000-0000-0000-0000-000000000000`, state ] ).status, 1 )
    await launch( ...antigravity.flags.resume( first_id ) )
    await until( `resumed history`, screen => /first turn SLOW/.test( screen ) && antigravity.initial_prompt_ready( screen ) )
    await tmux( `kill-session`, `-t`, session )
    const guard = spawnSync( `python3`, [ helper, `launch`, `antigravity`, binary, `--conversation`, `00000000-0000-0000-0000-000000000000` ], { env: env(), cwd: workspace, encoding: `utf8` } )
    assert.equal( guard.status, 1 )
    assert.match( guard.stderr, /Cannot resume Antigravity/ )
    pass( `transcript check, --conversation resume shows history, unknown id refused before launch` )

    // ── Readers: fork handoff + web thread journal (with token usage)
    const handoff = JSON.parse( python( READ_TRANSCRIPT, [ `antigravity`, first_id, state ] ).stdout )
    assert.deepEqual( handoff.user, [ `first turn SLOW` ] )
    assert.match( handoff.assistant[ 0 ], /Fixture reply/ )
    const increment = JSON.parse( python( READ_INCREMENT, [ `antigravity`, first_id, ``, state ] ).stdout )
    assert.equal( increment.source, `antigravity:${ first_id }` )
    assert.ok( increment.records.some( record => record.type === `usage` && record.input === 120 && record.output === 8 ) )
    assert.ok( increment.records.some( record => record.type === `assistant` && record.final ) )
    pass( `handoff + thread readers (usage ${ increment.records.find( record => record.type === `usage` ).input } in / 8 out)` )

    // ── Archive mirror: transcripts + SQLite in, file-backed login out
    writeFileSync( join( state, `antigravity-oauth-token` ), `{"refresh_token":"secret"}` )
    const archive = join( root, `archive` )
    const mirrored = python( MIRROR_SCRIPT, [ archive, state, `volume` ] )
    assert.equal( mirrored.status, 0, mirrored.stderr )
    assert.ok( !existsSync( join( archive, `volume`, `antigravity-oauth-token` ) ) )
    assert.ok( existsSync( join( archive, `volume`, `conversations`, `${ first_id }.db` ) ) )
    const archived = join( archive, `volume`, `brain`, first_id, `.system_generated`, `logs`, `transcript_full.jsonl` )
    assert.match( readFileSync( archived, `utf8` ), /"input_tokens":120/ )
    pass( `archive mirror keeps conversations + per-step tokens, drops the login file` )

    console.log( `\nAll Antigravity checks passed against ${ ( await exec_file( binary, [ `--version` ] ) ).stdout.trim() }` )

} catch ( error ) {
    console.error( `\nPane at failure:\n${ await capture().catch( () => `(none)` ) }` )
    throw error
} finally {
    await tmux( `kill-server` ).catch( () => {} )
    server.close()
    rmSync( root, { recursive: true, force: true } )
}
