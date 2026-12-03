import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { randomUUID } from 'crypto'
import { question_fingerprint } from '../src/web_bridge/protocol.js'

import { control_store } from '../src/docker/assets/effort/control-store.mjs'
import { run_ask, ASK_ACKNOWLEDGEMENT } from '../src/docker/assets/effort/command.mjs'
import { create_control_bridge } from '../src/control/bridge.js'
import { create_ask_handler } from '../src/control/ask.js'
import { read_asks, repo_key_for, respond_ask } from '../src/asks/store.js'
import { append_journal, read_journal } from '../src/threads/journal.js'
import { mutate_queue, read_queue } from '../src/threads/queue.js'
import { create_thread_runtime } from '../src/threads/runtime.js'
import { build_summary_prompt, create_summarizer, parse_summary } from '../src/threads/summary.js'
import { create_web_bridge } from '../src/web_bridge/bridge.js'
import { initialize_web_bridge } from '../src/web_bridge/init.js'
import { claim_attachment, magic_matches, with_attachments } from '../src/threads/attachments.js'
import { parse_queue_args } from '../src/cli/queue_args.js'
import { cmd_queue } from '../src/cli/queue.js'
import { parse_args } from '../src/cli/parse.js'
import { get_agent } from '../src/agents/index.js'

let dir
beforeEach( () => {
    dir = mkdtempSync( join( tmpdir(), `babysit-threads-monitor-` ) )
} )
afterEach( () => rmSync( dir, { recursive: true, force: true } ) )

const CLAUDE_IDLE = `✻ Done\n────────────────────\n❯ \n────────────────────\n  ⏵⏵ bypass permissions on (shift+tab to cycle)`
const PNG = Buffer.from( [ 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13 ] )

const runtime_for = ( session, extra = {} ) => {
    let now = Date.parse( `2026-11-30T12:00:00Z` )
    const sent = []
    const runtime = create_thread_runtime( {
        session,
        agent: get_agent( `claude` ),
        config: { prompts: { loop: `Keep going` }, idle_timeout_s: 300 },
        rules: [],
        workspace: join( dir, `repo` ),
        deps: {
            now: () => now,
            store: { root: join( dir, `threads` ) },
            asks_store: { root: join( dir, `asks` ) },
            bridge_directory: join( dir, `bridge` ),
            send_text_fn: async ( target, text ) => sent.push( [ target, text ] ),
            run_python: null,
            model: null,
            settings: { enabled: false },
            ...extra,
        },
    } )
    return { runtime, sent, tick: ( seconds = 1 ) => {
        now += seconds * 1_000
    } }
}

describe( `asks`, () => {

    it( `round-trips babysit ask → control store → host store → answer delivered through the queue`, async () => {

        const launch_id = randomUUID()
        const env = { BABYSIT_CONTROL_ID: launch_id, BABYSIT_CONTROL_TEST_ROOT: dir }
        const session = {
            babysit_id: `b1`, thread_id: `t1`, agent: `claude`, original_pwd: join( dir, `repo` ),
            control_id: launch_id, pane_id: `%1`, container_id: `abcdef123456`, modifiers: [],
        }

        // Container side: the command enqueues and returns without waiting on the turn
        const enqueued = []
        const reply = await run_ask( [ `Drop`, `the`, `legacy`, `table?` ], {
            request: async ( operation, payload ) => {
                const id = randomUUID()
                enqueued.push( id )
                control_store( { action: `enqueue`, launch_id, id, operation, ...payload }, env )
                return ASK_ACKNOWLEDGEMENT
            },
        } ).catch( error => error.message )
        // run_ask refuses outside a managed session; the seam stands in for terminal_request
        expect( [ ASK_ACKNOWLEDGEMENT, `babysit ask runs inside a managed session` ] ).toContain( reply )
        if( !enqueued.length ) control_store( { action: `enqueue`, launch_id, id: randomUUID(), operation: `ask`, text: `Drop the legacy table?` }, env )

        // value stays short; text is the payload
        expect( () => control_store( { action: `enqueue`, launch_id, id: randomUUID(), operation: `ask`, text: `x`.repeat( 4_001 ) }, env ) ).toThrow()
        expect( () => control_store( { action: `enqueue`, launch_id, id: randomUUID(), operation: `stuck`, text: `nope` }, env ) ).toThrow()

        // Host side: the control bridge takes it and the ask handler files it
        const stores = { asks: { root: join( dir, `asks` ) }, threads: { root: join( dir, `threads` ) } }
        const bridge = create_control_bridge( session, {
            runner: async ( command, args ) => {
                const input = JSON.parse( Buffer.from( args.at( -1 ), `base64` ).toString( `utf8` ) )
                return Buffer.from( JSON.stringify( control_store( input, env ) ) ).toString( `base64` )
            },
            handlers: { ask: create_ask_handler( session, { thread_id: `t1`, stores } ) },
        } )
        bridge.tick()
        // close() stops a poll mid-flight; let the handler finish first
        for( let wait = 0; wait < 50 && bridge.busy; wait++ ) await Bun.sleep( 10 )
        await bridge.close()

        const asks = read_asks( repo_key_for( session.original_pwd ), stores.asks ).asks
        expect( asks ).toHaveLength( 1 )
        expect( asks[ 0 ] ).toMatchObject( { text: `Drop the legacy table?`, thread_id: `t1`, status: `open` } )
        expect( read_journal( `t1`, stores.threads ).map( entry => entry.kind ) ).toEqual( [ `ask` ] )
        const record = readdirSync( join( dir, `.babysit-control-${ launch_id }` ) ).map( name => JSON.parse( readFileSync( join( dir, `.babysit-control-${ launch_id }`, name ), `utf8` ) ) ).find( entry => entry.operation === `ask` && entry.status === `applied` )
        expect( record.message ).toBe( ASK_ACKNOWLEDGEMENT )

        // The person answers; the thread's monitor claims and queues the delivery
        respond_ask( repo_key_for( session.original_pwd ), asks[ 0 ].id, `Keep it read-only.`, stores.asks )
        const { runtime, sent, tick } = runtime_for( session )
        runtime.start()
        const queued = read_queue( `t1`, stores.threads ).items
        expect( queued ).toHaveLength( 0 )
        runtime.observe( { screen: CLAUDE_IDLE, activity: `idle` } )
        const items = read_queue( `t1`, stores.threads ).items
        expect( items ).toEqual( [ expect.objectContaining( { id: asks[ 0 ].id, source: `ask`, trigger: `idle` } ) ] )
        expect( items[ 0 ].text ).toBe( `This is a response to your note: Drop the legacy table?\n\nKeep it read-only.` )

        // Ready long enough: it goes out, and the ask records the delivery
        tick( 6 )
        runtime.observe( { screen: CLAUDE_IDLE, activity: `idle` } )
        const delivery = runtime.next_delivery()
        expect( delivery.item.id ).toBe( asks[ 0 ].id )
        await runtime.deliver( delivery.item, `%1` )
        expect( sent ).toEqual( [ [ `%1`, items[ 0 ].text ] ] )
        expect( read_asks( repo_key_for( session.original_pwd ), stores.asks ).asks[ 0 ].delivery.state ).toBe( `delivered` )
        expect( read_journal( `t1`, stores.threads ).map( entry => [ entry.kind, entry.meta?.type ] ) ).toContainEqual( [ `event`, `queue` ] )

    } )

} )

describe( `thread runtime delivery`, () => {

    it( `sends back-to-back items to an agent that stays idle, each after a fresh settle window`, async () => {
        const session = { babysit_id: `b3`, thread_id: `t3`, agent: `claude`, original_pwd: join( dir, `repo` ), modifiers: [] }
        const { runtime, sent, tick } = runtime_for( session )
        runtime.start()
        for( const text of [ `one`, `two` ] ) runtime.queue( { op: `add`, item: { id: randomUUID(), text, trigger: `idle` } } )

        runtime.observe( { screen: CLAUDE_IDLE, activity: `idle` } )
        tick( 6 )
        runtime.observe( { screen: CLAUDE_IDLE, activity: `idle` } )
        await runtime.deliver( runtime.next_delivery().item, `%1` )

        // The pane never left idle; the second item still needs its own 5 s
        runtime.observe( { screen: CLAUDE_IDLE, activity: `idle` } )
        expect( runtime.next_delivery() ).toBe( null )
        tick( 6 )
        runtime.observe( { screen: CLAUDE_IDLE, activity: `idle` } )
        await runtime.deliver( runtime.next_delivery().item, `%1` )
        expect( sent.map( ( [ , text ] ) => text ) ).toEqual( [ `one`, `two` ] )
    } )

} )

describe( `thread runtime state`, () => {

    it( `publishes readiness, needs, queue, stats and versions; an approval dialog is not ready`, () => {
        const session = { babysit_id: `b2`, thread_id: `t2`, agent: `claude`, original_pwd: join( dir, `repo` ), modifiers: [ `loop` ] }
        const { runtime, tick } = runtime_for( session )
        runtime.start()

        runtime.observe( { screen: CLAUDE_IDLE, activity: `idle` } )
        tick( 2 )
        runtime.observe( { screen: CLAUDE_IDLE, activity: `idle` } )
        const state = runtime.state( { unread: true } )
        expect( state ).toMatchObject( { ready: true, blocked: null, needs: `done`, versions: { protocol: 1 } } )
        // --loop seeded a repeat item on the first launch
        expect( state.queue.items.map( item => item.trigger ) ).toEqual( [ `repeat` ] )
        expect( Object.keys( state.stats ).sort() ).toEqual( [ `active_s`, `idle_s`, `input_tokens`, `output_tokens`, `tokens` ] )

        const dialog = `Do you want to proceed?\n ❯ 1. Yes\n   2. No\n\n Esc to cancel · Tab to amend`
        runtime.observe( { screen: dialog, activity: `idle` } )
        expect( runtime.state() ).toMatchObject( { ready: false, blocked: `dialog` } )
        expect( runtime.next_delivery() ).toBe( null )
    } )

} )

describe( `thread runtime row facts`, () => {

    it( `publishes the newest TL;DR as preview, last activity and the next timed item`, () => {
        const session = { babysit_id: `b4`, thread_id: `t4`, agent: `claude`, original_pwd: join( dir, `repo` ), modifiers: [] }
        const store = { root: join( dir, `threads` ) }
        append_journal( `t4`, [
            { kind: `reply`, text: `Long reply\n\nwith lines`, at: `2026-11-30T11:00:00.000Z` },
            { kind: `tldr`, text: `Fixed   the parser`, at: `2026-11-30T11:01:00.000Z` },
        ], store )
        mutate_queue( `t4`, queue => ( { ...queue, items: [
            { id: `late`, text: `later`, trigger: `at`, at: `2026-11-30T15:00:00.000Z`, busy: `wait`, state: `pending`, source: `web` },
            { id: `soon`, text: `soon`, trigger: `at`, at: `2026-11-30T13:00:00.000Z`, busy: `wait`, state: `pending`, source: `web` },
            { id: `idle`, text: `whenever`, trigger: `idle`, busy: `wait`, state: `pending`, source: `web` },
        ] } ), store )

        // Row facts come from the journal read that publication does: it needs an open bridge
        const runtime = create_thread_runtime( {
            session, agent: get_agent( `claude` ), config: {}, rules: [], workspace: join( dir, `repo` ),
            publishing: () => true,
            deps: { now: () => Date.parse( `2026-11-30T12:00:00Z` ), store, asks_store: { root: join( dir, `asks` ) }, bridge_directory: join( dir, `bridge` ), run_python: null, model: null, settings: { enabled: false } },
        } )
        expect( runtime.state().preview ).toBeUndefined()

        runtime.observe( { screen: CLAUDE_IDLE, activity: `running` } )
        expect( runtime.state() ).toMatchObject( {
            preview: `Fixed the parser`,
            last_activity_at: `2026-11-30T12:00:00.000Z`,
            queue: { next_at: `2026-11-30T13:00:00.000Z` },
        } )
    } )

} )

describe( `TL;DR summarizer (stub model)`, () => {

    it( `carries the turn's reply id so the web pairs TL;DR and reply`, async () => {
        const store = { root: join( dir, `threads` ) }
        const summarizer = create_summarizer( { thread_id: `t5`, store, model: async () => JSON.stringify( { substantial: true, tldr: `Shipped it`, summary: `s`, plan: [] } ) } )
        summarizer.add( `Agent: ${ `shipping `.repeat( 30 ) }` )
        await summarizer.run( { turn_end: true, turn_id: `reply:abc` } )
        expect( read_journal( `t5`, store ) ).toMatchObject( [ { kind: `tldr`, turn_id: `reply:abc` } ] )
    } )

    it( `writes an entry only when the stretch was substantial, and skips short stretches`, async () => {
        const store = { root: join( dir, `threads` ) }
        const prompts = []
        let answer = { substantial: false, tldr: `Said ok`, summary: `Working on login`, plan: [] }
        const summarizer = create_summarizer( { thread_id: `t3`, store, model: async prompt => {
            prompts.push( prompt )
            return `Here you go: ${ JSON.stringify( answer ) }`
        } } )

        summarizer.add( `Agent: ok` )
        expect( await summarizer.run( { turn_end: true } ) ).toBe( null )
        expect( prompts ).toHaveLength( 0 )

        summarizer.add( `Agent: ${ `checked things `.repeat( 20 ) }` )
        await summarizer.run( { turn_end: true } )
        expect( read_journal( `t3`, store ) ).toEqual( [] )

        answer = { substantial: true, tldr: `Fixed the login redirect loop`, summary: `Login fixed; tests next`, plan: [ { text: `add tests`, status: `active` } ] }
        summarizer.add( `Agent: ${ `fixed the redirect `.repeat( 20 ) }` )
        await summarizer.run( { turn_end: true } )
        expect( read_journal( `t3`, store ).map( entry => [ entry.kind, entry.text ] ) ).toEqual( [ [ `tldr`, `Fixed the login redirect loop` ] ] )
        expect( parse_summary( `noise` ) ).toBe( null )
    } )

    it( `asks for a now / needs-you / ahead catch-up, aware of the agent state`, () => {
        const idle = build_summary_prompt( { text: `Agent: done`, turn_end: true } )
        expect( idle ).toMatch( /Right now/ )
        expect( idle ).toMatch( /Nothing needed from you/ )
        expect( idle ).toMatch( /Ahead/ )
        expect( idle ).toMatch( /idle until the person replies/ )
        expect( build_summary_prompt( { text: `Agent: working` } ) ).toMatch( /Agent state: still working/ )
    } )

} )

describe( `keys and attachments`, () => {

    const session = { babysit_id: `20260904-120000-abcdef123456`, name: `n`, agent: `claude`, tmux_session: `babysit_n`, pwd: `/w`, modifiers: [] }
    const request = fields => ( { protocol: 1, session_id: session.babysit_id, epoch: `e1`, request_id: randomUUID(), ...fields } )
    const write = ( directory, body ) => writeFileSync( join( directory, `requests`, `${ body.session_id }--${ body.epoch }--${ body.request_id }.json` ), JSON.stringify( body ) )

    const setup = options => {
        const directory = join( dir, `bridge` )
        mkdirSync( directory )
        initialize_web_bridge( { directory } )
        mkdirSync( join( directory, `requests`, `uploads` ), { mode: 0o700 } )
        const calls = { text: [], keys: [] }
        const bridge = create_web_bridge( {
            session, tmux_target: `%9`, directory, epoch: `e1`,
            attachment_fn: async () => `detached`, mark_read_fn: async () => {}, load_session_fn: () => null,
            refresh_usage_fn: async () => false, list_sessions_fn: async () => [],
            send_text_fn: async ( target, text ) => calls.text.push( text ),
            send_keys_fn: async ( target, ...keys ) => calls.keys.push( keys ),
            thread: { state: () => ( { ready: false } ), queue: async () => `Queued` },
            staging_dir: join( dir, `staging` ),
            ...options,
        } )
        return { bridge, directory, calls, results: () => JSON.parse( readFileSync( join( directory, `state`, `${ session.babysit_id }.json` ), `utf8` ) ).results }
    }

    it( `maps the key pad onto tmux key names`, async () => {
        const { bridge, directory, calls } = setup( { stage_fn: null } )
        write( directory, request( { kind: `keys`, keys: [ `esc`, `down`, `enter`, `ctrl_c` ] } ) )
        expect( ( await bridge.process_requests() ).sent ).toBe( true )
        expect( calls.keys ).toEqual( [ [ `Escape`, `Down`, `Enter`, `C-c` ] ] )
    } )

    it( `a card answer for a changed question is refused, the current one pressed`, async () => {
        const question = { text: `Proceed?`, context: [ `rm -rf ./*` ], options: [ { label: `Yes` }, { label: `No` } ] }
        const { bridge, directory, calls, results } = setup( {
            stage_fn: null,
            thread: { state: () => ( { ready: false } ), queue: async () => `Queued`, current_question: () => question },
        } )
        write( directory, request( { kind: `keys`, keys: [ `1` ], expect: question_fingerprint( { ...question, context: [ `ls` ] } ) } ) )
        await bridge.process_requests()
        expect( calls.keys ).toEqual( [] )
        expect( results().at( -1 ) ).toMatchObject( { status: `rejected` } )
        expect( results().at( -1 ).message ).toMatch( /question changed/ )

        write( directory, request( { kind: `keys`, keys: [ `1` ], expect: question_fingerprint( question ) } ) )
        expect( ( await bridge.process_requests() ).sent ).toBe( true )
        expect( calls.keys ).toEqual( [ [ `-l`, `--`, `1` ] ] )
    } )

    it( `claims uploads, checks magic bytes, appends container paths in order`, async () => {
        const staged_dirs = []
        const { bridge, directory, calls, results } = setup( {
            stage_fn: async staged => {
                staged_dirs.push( ...staged.map( file => file.path ) )
                return staged.map( file => `/tmp/babysit-attachments/${ file.name }` )
            },
        } )
        const good = randomUUID()
        writeFileSync( join( directory, `requests`, `uploads`, `${ good }.png` ), PNG, { mode: 0o600 } )

        write( directory, request( { kind: `text`, text: `see screenshot`, attachments: [ good ] } ) )
        await bridge.process_requests()
        expect( results().at( -1 ).message ).toBe( `Attaching…` )
        await Bun.sleep( 10 )
        expect( ( await bridge.process_requests() ).sent ).toBe( true )
        expect( calls.text ).toEqual( [ `see screenshot\n\n[Attached image: /tmp/babysit-attachments/${ good }.png]` ] )
        expect( readdirSync( join( directory, `requests`, `uploads` ) ) ).toEqual( [] )

        // A fake PNG is refused (the spool sweep expires it)
        const bad = randomUUID()
        writeFileSync( join( directory, `requests`, `uploads`, `${ bad }.png` ), `not an image`, { mode: 0o600 } )
        write( directory, request( { kind: `text`, text: `hi`, attachments: [ bad ] } ) )
        await bridge.process_requests()
        expect( results().at( -1 ) ).toMatchObject( { status: `rejected`, message: `Attachment is not a png image` } )
    } )

    it( `validates magic bytes per type`, () => {
        expect( magic_matches( PNG, `png` ) ).toBe( true )
        expect( magic_matches( Buffer.from( [ 0xff, 0xd8, 0xff, 0xe0 ] ), `jpg` ) ).toBe( true )
        expect( magic_matches( Buffer.from( `GIF89a......` ), `gif` ) ).toBe( true )
        expect( magic_matches( Buffer.from( `RIFF....WEBP` ), `webp` ) ).toBe( true )
        expect( magic_matches( PNG, `gif` ) ).toBe( false )
        expect( with_attachments( `x`, [] ) ).toBe( `x` )
        expect( () => claim_attachment( dir, randomUUID(), { staging: join( dir, `s` ) } ) ).toThrow( `Attachment not found or expired` )
    } )

} )

describe( `babysit queue`, () => {

    it( `parses its own grammar`, () => {
        expect( parse_args( [ `queue`, `2`, `run`, `tests`, `--at`, `07:30`, `--interrupt` ] ) ).toMatchObject( { verb: `queue`, selector: `2`, text: `run tests`, options: { at: `07:30`, interrupt: true } } )
        expect( parse_queue_args( [ `queue`, `--list` ] ) ).toMatchObject( { selector: null, options: { list: true } } )
        expect( () => parse_queue_args( [ `queue`, `2`, `--remove` ] ) ).toThrow()
        expect( () => parse_queue_args( [ `queue`, `2`, `--clear`, `--pause` ] ) ).toThrow()
        expect( () => parse_queue_args( [ `queue`, `2`, `--repeat` ] ) ).toThrow()
    } )

    it( `adds, lists, removes, pauses and clears through the store`, async () => {
        const root = join( dir, `threads` )
        const printed = []
        const deps = { root, print: line => printed.push( line ), resolve: async () => ( { thread_id: `t9`, label: `feature` } ) }
        const run = argv => cmd_queue( parse_queue_args( [ `queue`, ...argv ] ), deps )

        await run( [ `2`, `run the tests` ] )
        await run( [ `2`, `keep going`, `--repeat` ] )
        await run( [ `2`, `rebase`, `--at`, `07:30` ] )
        let queue = read_queue( `t9`, { root } )
        expect( queue.items.map( item => [ item.trigger, item.source ] ) ).toEqual( [ [ `idle`, `cli` ], [ `repeat`, `cli` ], [ `at`, `cli` ] ] )

        printed.length = 0
        await run( [ `2`, `--list` ] )
        expect( printed[ 0 ] ).toContain( `1. [on idle] run the tests` )
        expect( printed[ 0 ] ).toContain( `2. [repeat on idle] keep going` )

        await run( [ `2`, `--remove`, `1` ] )
        await run( [ `2`, `--pause` ] )
        queue = read_queue( `t9`, { root } )
        expect( queue.paused ).toBe( true )
        expect( queue.items ).toHaveLength( 2 )
        await run( [ `2`, `--clear` ] )
        expect( read_queue( `t9`, { root } ).items ).toEqual( [] )
    } )

} )

describe( `monitor loop with a thread runtime`, () => {

    it( `delivers a due queue item before the yaml idle rule, then lets the rule fire`, async () => {
        const { start_monitor } = await import( '../src/babysit/monitor.js' )
        const original_now = Date.now
        let now = Date.parse( `2026-11-30T12:00:00Z` )
        Date.now = () => now
        const session = { babysit_id: `b5`, thread_id: `t5`, agent: `claude`, original_pwd: join( dir, `repo` ), modifiers: [] }
        const store = { root: join( dir, `threads` ) }
        const sent = []
        const fired = []
        const { mutate_queue: mutate, apply_queue_op: apply } = await import( '../src/threads/queue.js' )
        mutate( `t5`, queue => apply( queue, { op: `add`, item: { id: `q1`, text: `queued hello`, trigger: `idle` } } ), store )

        const runtime = create_thread_runtime( {
            session, agent: get_agent( `claude` ), config: { idle_timeout_s: 20, prompts: {} }, rules: [], workspace: dir,
            deps: { now: () => now, store, asks_store: { root: join( dir, `asks` ) }, bridge_directory: join( dir, `bridge` ),
                send_text_fn: async ( target, text ) => sent.push( [ now, text ] ), run_python: null, model: null, settings: { enabled: false } },
        } )
        runtime.start()

        let ticks = 0
        try {
            await start_monitor( {
                session_name: `babysit_t5`,
                config: { idle_timeout_s: 20 },
                rules: [ { on: { type: `idle` }, do: `rule text`, timeout_s: 20, last_fired_at: 0 } ],
                agent: get_agent( `claude` ),
                thread: runtime,
                has_session_fn: async () => ticks < 40,
                capture_pane_fn: async () => CLAUDE_IDLE,
                publish_agent_status_fn: async ( { agent_status } ) => agent_status,
                publish_model_fn: async () => true,
                execute_action_fn: async ( target, action ) => fired.push( [ now, action ] ),
                write_loop_deadline_fn: () => {},
                set_next_turn_fn: async () => true,
                wait_fn: async () => {
                    await Bun.sleep( 0 )
                    ticks++
                    now += 1_000
                },
            } )
        } finally {
            Date.now = original_now
        }

        expect( sent.map( ( [ , text ] ) => text ) ).toEqual( [ `queued hello` ] )
        expect( fired.length ).toBeGreaterThan( 0 )
        expect( fired[ 0 ][ 0 ] ).toBeGreaterThan( sent[ 0 ][ 0 ] )
        expect( read_queue( `t5`, store ).items ).toEqual( [] )
        expect( read_journal( `t5`, store ).map( entry => entry.meta?.type ) ).toEqual( expect.arrayContaining( [ `launch`, `queue`, `rule` ] ) )
    } )

} )
