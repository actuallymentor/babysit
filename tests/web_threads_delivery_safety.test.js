import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { Readable } from 'stream'
import { join } from 'path'

import { get_agent } from '../src/agents/index.js'
import { read_asks, repo_key_for, respond_ask, add_ask, claim_deliveries, release_claim } from '../src/asks/store.js'
import { agent_status } from '../src/babysit/activity.js'
import { create_queue_executor, select_queue_item } from '../src/queue/executor.js'
import { store_file } from '../src/threads/files.js'
import { apply_queue_op, edit_queue, mutate_queue, new_queue_item, read_queue } from '../src/threads/queue.js'
import { assess_readiness, interruptible } from '../src/threads/readiness.js'
import { read_journal } from '../src/threads/journal.js'
import { message_refusal, may_message, privilege_of } from '../src/threads/privilege.js'
import { create_thread_runtime } from '../src/threads/runtime.js'

/**
 * Review fixes for queue/ask delivery: segmented items, claim under the
 * lock, readiness timer, blocked turns, ask bookkeeping.
 */

let dir
beforeEach( () => {
    dir = mkdtempSync( join( tmpdir(), `babysit-delivery-safety-` ) )
} )
afterEach( () => rmSync( dir, { recursive: true, force: true } ) )

const CLAUDE_IDLE = `✻ Done\n────────────────────\n❯ \n────────────────────\n  ⏵⏵ bypass permissions on (shift+tab to cycle)`
const START = Date.parse( `2026-11-30T12:00:00Z` )

const runtime_for = ( session, extra = {} ) => {
    let now = START
    const sent = []
    const runtime = create_thread_runtime( {
        session,
        agent: get_agent( `claude` ),
        config: { prompts: { loop: `Keep going` }, idle_timeout_s: 300 },
        rules: [],
        workspace: join( dir, `repo` ),
        publishing: extra.publishing,
        deps: {
            now: () => now,
            store: { root: join( dir, `threads` ) },
            asks_store: { root: join( dir, `asks` ) },
            bridge_directory: join( dir, `bridge` ),
            send_text_fn: async ( target, text ) => sent.push( text ),
            run_python: null,
            model: null,
            settings: { enabled: false },
            files_root: join( dir, `files` ),
            ...extra.deps,
        },
    } )
    const tick = ( seconds = 1 ) => {
        now += seconds * 1_000
    }
    // Ready long enough for an idle item
    const settle = () => {
        runtime.observe( { screen: CLAUDE_IDLE, activity: `idle` } )
        tick( 6 )
        runtime.observe( { screen: CLAUDE_IDLE, activity: `idle` } )
    }
    return { runtime, sent, tick, settle }
}

const session_for = ( thread_id, extra = {} ) => ( { babysit_id: `b-${ thread_id }`, thread_id, agent: `claude`, original_pwd: join( dir, `repo` ), modifiers: [], ...extra } )
const threads = () => ( { root: join( dir, `threads` ) } )
const asks = () => ( { root: join( dir, `asks` ) } )
const repo_key = () => repo_key_for( join( dir, `repo` ) )

describe( `files named in a queued message`, () => {

    const store = content => store_file( Readable.from( [ content ] ), `${ content }.txt`, { limits: { max_mb: 1, keep_days: 30, store_gb: 1 }, root: join( dir, `files` ) } )
    const text_with = ( { sha256, name } ) => `read it\n\n[Attached file: /tmp/babysit-attachments/${ sha256.slice( 0, 12 ) }/${ name } (1 KB)]`
    const queue = ( thread_id, text, source ) => mutate_queue( thread_id, document => ( { ...document, items: [ new_queue_item( { id: `q1`, text }, source ) ] } ), threads() )

    it( `are in the container before the message is typed`, async () => {
        const order = []
        const file = await store( `spec` )
        const text = text_with( file )
        queue( `t1`, text, `web` )
        const { runtime, settle } = runtime_for( session_for( `t1`, { container_id: `c1` } ), { deps: {
            copy_files_fn: async ( container, files ) => order.push( [ container, files.map( ( { path } ) => path ) ] ),
            send_text_fn: async ( target, typed ) => order.push( typed ),
        } } )
        settle()
        await runtime.deliver( runtime.next_delivery().item, `%1` )
        expect( order ).toEqual( [ [ `c1`, [ file.path ] ], text ] )
    } )

    it( `that could not be copied stop the message, for the person to decide`, async () => {
        const file = await store( `spec` )
        queue( `t1`, text_with( file ), `web` )
        const { runtime, sent, settle } = runtime_for( session_for( `t1`, { container_id: `c1` } ), { deps: { copy_files_fn: async () => {
            throw new Error( `docker is gone` )
        } } } )
        settle()
        await runtime.deliver( runtime.next_delivery().item, `%1` )
        expect( sent ).toEqual( [] )
        expect( read_queue( `t1`, threads() ).items[ 0 ].state ).toBe( `uncertain` )
    } )

    it( `are not fetched for another agent's message`, async () => {
        const copied = []
        const file = await store( `spec` )
        queue( `t1`, text_with( file ), `cli` )
        const { runtime, sent, settle } = runtime_for( session_for( `t1`, { container_id: `c1` } ), { deps: { copy_files_fn: async () => copied.push( 1 ) } } )
        settle()
        await runtime.deliver( runtime.next_delivery().item, `%1` )
        expect( sent ).toHaveLength( 1 )
        expect( copied ).toEqual( [] )
    } )

} )

describe( `readiness: a blocked turn outranks activity`, () => {

    it( `a permission-blocked turn is a dialog even while the pane looks busy`, () => {
        const turn = { reports_turns: true, state: `blocked` }
        for( const activity of [ `running`, `waiting` ] ) {
            const readiness = assess_readiness( { agent: get_agent( `claude` ), screen: CLAUDE_IDLE, activity, turn, idle_seconds: 1 } )
            expect( readiness ).toEqual( { ready: false, blocked: `dialog` } )
            // busy=interrupt items must not type into it
            expect( interruptible( readiness ) ).toBe( false )
        }
    } )

} )

describe( `background work left after a turn`, () => {

    // A shell that outlives the turn, as Claude 2.1.35x draws it
    const LEFTOVER_SHELL = CLAUDE_IDLE.replace( /⏵⏵.*$/, `⏵⏵ bypass permissions on · 1 shell · ↓ to manage` )
    const closed = { reports_turns: true, state: `closed` }

    // Watch the pane stay like this past the settle
    const linger = ( { runtime, tick }, input = {} ) => {
        for( let i = 0; i < 7; i++ ) {
            runtime.observe( { screen: LEFTOVER_SHELL, activity: agent_status( LEFTOVER_SHELL, `claude`, 60 ), turn: closed, idle_seconds: 60, ...input } )
            tick()
        }
    }

    const queue_one = ( thread_id, source, fields = {} ) => mutate_queue( thread_id, queue => {
        queue.items.push( new_queue_item( { id: `m`, text: `Decisions answered`, ...fields }, source ) )
    }, threads() )

    it( `a message goes out while a watcher shell runs on; the thread itself stays not ready`, async () => {
        for( const source of [ `web`, `cli`, `ask`, `thread` ] ) {
            const thread = runtime_for( session_for( `bg-${ source }` ) )
            thread.runtime.start()
            queue_one( `bg-${ source }`, source )
            linger( thread )
            expect( thread.runtime.next_delivery() ).toMatchObject( { item: { id: `m` }, interrupt: false } )
            // Loops, needs-you and safe-to-close still see background work
            expect( thread.runtime.state() ).toMatchObject( { ready: false, blocked: `background` } )
        }

        const thread = runtime_for( session_for( `bg-sent` ) )
        thread.runtime.start()
        queue_one( `bg-sent`, `web` )
        linger( thread )
        expect( await thread.runtime.deliver( thread.runtime.next_delivery().item, `%1` ) ).toBe( true )
        expect( thread.sent ).toEqual( [ `Decisions answered` ] )

        // The next message earns its own settle
        queue_one( `bg-sent`, `web` )
        thread.runtime.observe( { screen: LEFTOVER_SHELL, activity: `waiting`, turn: closed, idle_seconds: 1 } )
        expect( thread.runtime.next_delivery() ).toBe( null )
    } )

    it( `loops and scripted steps wait for the background work`, () => {
        for( const [ source, fields ] of [ [ `yaml`, {} ], [ `loop`, { trigger: `repeat`, idle_s: 30 } ], [ `web`, { trigger: `repeat`, idle_s: 30 } ] ] ) {
            const id = `held-${ source }-${ fields.trigger || `idle` }`
            const thread = runtime_for( session_for( id ) )
            thread.runtime.start()
            queue_one( id, source, fields )
            for( let i = 0; i < 6; i++ ) linger( thread )
            expect( thread.runtime.next_delivery() ).toBe( null )
        }
    } )

    it( `an abandoned turn (Escape, no hook) lets messages through once the pane is stale, like on idle`, () => {
        for( const [ state, expected ] of [ [ `open`, `m` ], [ `blocked`, `m` ] ] ) {
            const thread = runtime_for( session_for( `stale-${ state }` ) )
            thread.runtime.start()
            queue_one( `stale-${ state }`, `web` )
            linger( thread, { turn: { reports_turns: true, state }, idle_seconds: 120 } )
            expect( [ state, thread.runtime.next_delivery()?.item.id ] ).toEqual( [ state, expected ] )
        }
    } )

    it( `a permission wait without its composer stays a dialog, however long it sits`, () => {
        const screen = `Some new permission layout\n  Allow this?\n  ⏵⏵ bypass permissions on · 1 shell · ↓ to manage`
        const readiness = assess_readiness( { agent: get_agent( `claude` ), screen, activity: `waiting`, turn: { reports_turns: true, state: `blocked` }, idle_seconds: 900 } )
        expect( readiness ).toEqual( { ready: false, blocked: `dialog` } )
        expect( interruptible( readiness ) ).toBe( false )
    } )

    it( `other input makes a message settle again`, () => {
        const thread = runtime_for( session_for( `bg-input` ) )
        thread.runtime.start()
        linger( thread )
        queue_one( `bg-input`, `web` )
        thread.runtime.on_user_input()
        thread.runtime.observe( { screen: LEFTOVER_SHELL, activity: `waiting`, turn: closed, idle_seconds: 1 } )
        expect( thread.runtime.next_delivery() ).toBe( null )
    } )

    it( `holds a message unless the turn provably ended on an empty composer`, () => {
        const held = {
            open_turn: { turn: { reports_turns: true, state: `open` } },
            no_turn_events: { turn: null },
            draft: { screen: LEFTOVER_SHELL.replace( `❯ `, `❯ half typed` ) },
            running: { activity: `running` },
        }
        for( const [ name, input ] of Object.entries( held ) ) {
            const thread = runtime_for( session_for( `hold-${ name }` ) )
            thread.runtime.start()
            queue_one( `hold-${ name }`, `web` )
            linger( thread, input )
            expect( [ name, thread.runtime.next_delivery() ] ).toEqual( [ name, null ] )
        }
    } )

} )

describe( `segmented queue items`, () => {

    it( `send one === step per readiness-gated delivery; the item stays until its last step`, async () => {
        const { runtime, sent, settle } = runtime_for( session_for( `s1` ) )
        runtime.start()
        mutate_queue( `s1`, queue => {
            queue.items.push( new_queue_item( { id: `y`, text: `step one\n===\nstep two` }, `yaml` ) )
        }, threads() )

        settle()
        await runtime.deliver( runtime.next_delivery().item, `%1` )
        expect( sent ).toEqual( [ `step one` ] )
        expect( read_queue( `s1`, threads() ).items[ 0 ] ).toMatchObject( { id: `y`, state: `pending`, segment: 1 } )

        // The agent is working, or an approval dialog is up: the next step waits
        runtime.observe( { screen: CLAUDE_IDLE, activity: `running` } )
        expect( runtime.next_delivery() ).toBe( null )
        runtime.observe( { screen: `Do you want to proceed?\n ❯ 1. Yes\n   2. No\n\n Esc to cancel`, activity: `idle` } )
        expect( runtime.next_delivery() ).toBe( null )

        settle()
        await runtime.deliver( runtime.next_delivery().item, `%1` )
        expect( sent ).toEqual( [ `step one`, `step two` ] )
        expect( read_queue( `s1`, threads() ).items ).toEqual( [] )
    } )

    it( `the repeat item cycles its steps; later steps wait only for the settle window`, async () => {
        const { runtime, sent, settle, tick } = runtime_for( session_for( `s2` ) )
        runtime.start()
        mutate_queue( `s2`, queue => {
            queue.items.push( new_queue_item( { id: `r`, text: `a\n===\nb`, trigger: `repeat` }, `loop` ) )
        }, threads() )

        settle()
        tick( 300 )
        runtime.observe( { screen: CLAUDE_IDLE, activity: `idle` } )
        await runtime.deliver( runtime.next_delivery().item, `%1` )
        settle()
        await runtime.deliver( runtime.next_delivery().item, `%1` )
        expect( sent ).toEqual( [ `a`, `b` ] )
        // Re-armed at its first step, waiting for the loop timeout again
        expect( read_queue( `s2`, threads() ).items[ 0 ] ).toMatchObject( { state: `pending` } )
        expect( read_queue( `s2`, threads() ).items[ 0 ].segment ).toBeUndefined()
        settle()
        expect( runtime.next_delivery() ).toBe( null )
    } )

    it( `a busy=interrupt timed item interrupts only with its first step`, () => {
        const items = [ { id: `t`, text: `x`, trigger: `at`, at: new Date( START - 1 ).toISOString(), busy: `interrupt`, state: `pending`, source: `yaml`, segment: 1 } ]
        const busy = { ready: false, blocked: null }
        expect( select_queue_item( { items }, { readiness: busy, ready_for_s: 0, loop_idle_s: 300, now: START } ) ).toBe( null )
        expect( select_queue_item( { items }, { readiness: { ready: true, blocked: null }, ready_for_s: 6, loop_idle_s: 300, now: START } ).item.id ).toBe( `t` )
    } )

    it( `editing an item restarts its steps`, () => {
        const queue = { items: [ { id: `y`, text: `a\n===\nb`, trigger: `idle`, busy: `wait`, state: `pending`, source: `yaml`, segment: 1 } ] }
        apply_queue_op( queue, { op: `update`, item: { id: `y`, text: `c\n===\nd` } } )
        expect( queue.items[ 0 ].segment ).toBeUndefined()
    } )

} )

describe( `claim under the queue lock`, () => {

    const add = ( id, fields = {} ) => mutate_queue( `c`, queue => apply_queue_op( queue, { op: `add`, item: { id, text: id, trigger: `idle`, ...fields } } ), threads() )

    it( `a queue paused after selection sends nothing`, async () => {
        add( `a` )
        const sent = []
        const executor = create_queue_executor( { thread_id: `c`, store: threads(), send: async ( item, text ) => sent.push( text ) } )
        const selected = read_queue( `c`, threads() ).items[ 0 ]
        mutate_queue( `c`, queue => apply_queue_op( queue, { op: `pause` } ), threads() )
        expect( await executor.deliver( selected ) ).toBe( false )
        expect( sent ).toEqual( [] )
        expect( read_queue( `c`, threads() ).items[ 0 ].state ).toBe( `pending` )
    } )

    it( `sends the stored item, not the stale selection`, async () => {
        add( `a` )
        const sent = []
        const executor = create_queue_executor( { thread_id: `c`, store: threads(), send: async ( item, text ) => sent.push( text ) } )
        const selected = read_queue( `c`, threads() ).items[ 0 ]
        mutate_queue( `c`, queue => apply_queue_op( queue, { op: `update`, item: { id: `a`, text: `edited` } } ), threads() )
        expect( await executor.deliver( selected ) ).toBe( true )
        expect( sent ).toEqual( [ `edited` ] )
    } )

    it( `an item no longer eligible under the lock stays pending`, async () => {
        add( `a` )
        const sent = []
        const executor = create_queue_executor( { thread_id: `c`, store: threads(), send: async ( item, text ) => sent.push( text ) } )
        const selected = read_queue( `c`, threads() ).items[ 0 ]
        // Rescheduled for later in the meantime
        mutate_queue( `c`, queue => apply_queue_op( queue, { op: `update`, item: { id: `a`, trigger: `at`, at: new Date( Date.now() + 3_600_000 ).toISOString() } } ), threads() )
        const context = { readiness: { ready: true, blocked: null }, ready_for_s: 60, loop_idle_s: 300 }
        const eligible = queue => select_queue_item( queue, context )?.item.id === selected.id
        expect( await executor.deliver( selected, { eligible } ) ).toBe( false )
        expect( sent ).toEqual( [] )
        expect( read_queue( `c`, threads() ).items[ 0 ].state ).toBe( `pending` )
    } )

} )

describe( `readiness timer`, () => {

    it( `restarts whenever ready with no timer, so a refused claim cannot stall the queue`, async () => {
        const { runtime, sent, settle } = runtime_for( session_for( `r1` ) )
        runtime.start()
        runtime.queue( { op: `add`, item: { id: `a`, text: `first`, trigger: `idle` } } )
        settle()
        const selected = runtime.next_delivery().item
        // Removed between selection and claim
        runtime.queue( { op: `remove`, item_id: `a` } )
        expect( await runtime.deliver( selected, `%1` ) ).toBe( false )

        runtime.queue( { op: `add`, item: { id: `b`, text: `second`, trigger: `idle` } } )
        settle()
        await runtime.deliver( runtime.next_delivery().item, `%1` )
        expect( sent ).toEqual( [ `second` ] )
    } )

} )

describe( `ask delivery bookkeeping`, () => {

    const answered = ( thread_id = `a1` ) => {
        const ask = add_ask( { repo: join( dir, `repo` ), thread_id, babysit_id: `b-${ thread_id }`, agent: `claude`, text: `Which db?` }, asks() )
        respond_ask( repo_key(), ask.id, `Postgres`, asks() )
        return ask
    }
    const delivery = id => read_asks( repo_key(), asks() ).asks.find( ask => ask.id === id ).delivery

    it( `marks the ask delivered while its item still sits in the queue`, async () => {
        const ask = answered()
        const { runtime, settle } = runtime_for( session_for( `a1` ) )
        runtime.start()
        runtime.observe( { screen: CLAUDE_IDLE, activity: `idle` } )
        let in_queue_at_mark = null
        const executor = create_queue_executor( {
            thread_id: `a1`, store: threads(), send: async () => {},
            on_sent: () => {
                in_queue_at_mark = read_queue( `a1`, threads() ).items.find( item => item.id === ask.id )?.state
            },
        } )
        await executor.deliver( read_queue( `a1`, threads() ).items[ 0 ] )
        expect( in_queue_at_mark ).toBe( `sending` )

        // Through the runtime too
        const other = answered()
        settle()
        runtime.observe( { screen: CLAUDE_IDLE, activity: `idle` } )
        settle()
        await runtime.deliver( runtime.next_delivery().item, `%1` )
        expect( delivery( other.id ).state ).toBe( `delivered` )
    } )

    it( `a removed ask item is dropped and never re-enqueued on restart`, () => {
        const ask = answered()
        const first = runtime_for( session_for( `a1` ) )
        first.runtime.start()
        first.runtime.observe( { screen: CLAUDE_IDLE, activity: `idle` } )
        expect( read_queue( `a1`, threads() ).items.map( item => item.id ) ).toEqual( [ ask.id ] )

        first.runtime.queue( { op: `remove`, item_id: ask.id } )
        expect( delivery( ask.id ).state ).toBe( `dropped` )
        runtime_for( session_for( `a1`, { babysit_id: `b-again` } ) ).runtime.start()
        expect( read_queue( `a1`, threads() ).items ).toEqual( [] )
    } )

    it( `a dormant-queue removal (no live monitor) leaves a tombstone the next launch honours`, () => {
        const ask = answered()
        claim_deliveries( repo_key(), `a1`, { live_threads: new Set( [ `a1` ] ), ...asks() } )
        mutate_queue( `a1`, queue => {
            queue.items.push( new_queue_item( { id: ask.id, text: `answer` }, `ask` ) )
        }, threads() )
        // The dispatcher edits the store directly
        mutate_queue( `a1`, queue => apply_queue_op( queue, { op: `clear` } ), threads() )
        expect( read_queue( `a1`, threads() ).dropped ).toEqual( [ ask.id ] )

        runtime_for( session_for( `a1` ) ).runtime.start()
        expect( read_queue( `a1`, threads() ).items ).toEqual( [] )
        expect( delivery( ask.id ).state ).toBe( `dropped` )
    } )

    it( `an answer queued in a gone thread moves to a live one: exactly one copy`, () => {
        const ask = answered( `gone` )
        claim_deliveries( repo_key(), `gone`, { live_threads: new Set( [ `gone` ] ), now: () => START, ...asks() } )
        mutate_queue( `gone`, queue => {
            queue.items.push( new_queue_item( { id: ask.id, text: `answer` }, `ask` ) )
        }, threads() )

        const { runtime, tick } = runtime_for( session_for( `live` ), { publishing: () => true } )
        runtime.start()
        runtime.observe( { screen: CLAUDE_IDLE, activity: `idle` } )
        // Too soon: the claimer may be resuming
        expect( delivery( ask.id ).thread_id ).toBe( `gone` )

        tick( 6 * 60 )
        runtime.observe( { screen: CLAUDE_IDLE, activity: `idle` } )
        expect( read_queue( `gone`, threads() ).items ).toEqual( [] )
        expect( read_queue( `live`, threads() ).items.map( item => item.id ) ).toEqual( [ ask.id ] )
        expect( delivery( ask.id ) ).toMatchObject( { state: `queued`, thread_id: `live` } )
    } )

    it( `an item mid-send in the gone thread is left alone`, () => {
        const ask = answered( `gone` )
        claim_deliveries( repo_key(), `gone`, { live_threads: new Set( [ `gone` ] ), now: () => START, ...asks() } )
        mutate_queue( `gone`, queue => {
            queue.items.push( { ...new_queue_item( { id: ask.id, text: `answer` }, `ask` ), state: `uncertain` } )
        }, threads() )

        const { runtime, tick } = runtime_for( session_for( `live` ), { publishing: () => true } )
        runtime.start()
        tick( 6 * 60 )
        runtime.observe( { screen: CLAUDE_IDLE, activity: `idle` } )
        expect( read_queue( `gone`, threads() ).items ).toHaveLength( 1 )
        expect( read_queue( `live`, threads() ).items ).toEqual( [] )
        expect( delivery( ask.id ).thread_id ).toBe( `gone` )
    } )

} )

describe( `ask claim generation fence`, () => {

    const answered = ( thread_id = `a1` ) => {
        const ask = add_ask( { repo: join( dir, `repo` ), thread_id, babysit_id: `b-${ thread_id }`, agent: `claude`, text: `Which db?` }, asks() )
        respond_ask( repo_key(), ask.id, `Postgres`, asks() )
        return ask
    }
    const delivery = id => read_asks( repo_key(), asks() ).asks.find( ask => ask.id === id ).delivery

    it( `every claim bumps the gen; orphan repair enqueues with the current one`, () => {
        const ask = answered()
        claim_deliveries( repo_key(), `a1`, { live_threads: new Set( [ `a1` ] ), ...asks() } )
        release_claim( repo_key(), ask.id, `a1`, asks() )
        claim_deliveries( repo_key(), `a1`, { live_threads: new Set( [ `a1` ] ), ...asks() } )
        expect( delivery( ask.id ) ).toMatchObject( { state: `queued`, thread_id: `a1`, gen: 2 } )

        runtime_for( session_for( `a1` ) ).runtime.start()
        expect( read_queue( `a1`, threads() ).items[ 0 ] ).toMatchObject( { id: ask.id, ask_gen: 2 } )
    } )

    it( `a stale copy left by reassignment racing orphan repair is dropped, not typed`, async () => {
        const ask = answered( `gone` )
        claim_deliveries( repo_key(), `gone`, { live_threads: new Set( [ `gone` ] ), ...asks() } )
        // Orphan repair in `gone` read the claim (gen 1) just before the reassignment
        const stale = { ...new_queue_item( { id: ask.id, text: `answer` }, `ask` ), ask_gen: 1 }
        release_claim( repo_key(), ask.id, `gone`, asks() )
        claim_deliveries( repo_key(), `live`, { live_threads: new Set( [ `live` ] ), ...asks() } )
        mutate_queue( `gone`, queue => {
            queue.items.push( stale )
        }, threads() )

        const gone = runtime_for( session_for( `gone` ) )
        const live = runtime_for( session_for( `live` ) )
        live.runtime.start()
        gone.settle()
        await gone.runtime.deliver( gone.runtime.next_delivery().item, `%1` )
        expect( gone.sent ).toEqual( [] )
        expect( read_queue( `gone`, threads() ).items ).toEqual( [] )
        expect( delivery( ask.id ) ).toMatchObject( { state: `queued`, thread_id: `live`, gen: 2 } )

        live.settle()
        await live.runtime.deliver( live.runtime.next_delivery().item, `%2` )
        expect( live.sent ).toHaveLength( 1 )
        expect( delivery( ask.id ).state ).toBe( `delivered` )
    } )

} )

describe( `ask bookkeeping failure`, () => {

    it( `an item whose ask could not be marked delivered stays uncertain, never replayed`, async () => {
        mutate_queue( `a1`, queue => {
            queue.items.push( new_queue_item( { id: `x1`, text: `answer` }, `ask` ) )
        }, threads() )
        const sent = []
        const executor = create_queue_executor( {
            thread_id: `a1`, store: threads(), send: async ( item, text ) => sent.push( text ),
            on_sent: () => {
                throw new Error( `ask store locked` )
            },
        } )
        await executor.deliver( read_queue( `a1`, threads() ).items[ 0 ] )
        expect( sent ).toEqual( [ `answer` ] )
        expect( read_queue( `a1`, threads() ).items ).toMatchObject( [ { id: `x1`, state: `uncertain` } ] )
        // Uncertain items are never selected on their own
        expect( select_queue_item( read_queue( `a1`, threads() ), { readiness: { ready: true }, ready_for_s: 60, loop_idle_s: 300 } ) ).toBeNull()
    } )

} )

describe( `cleared answers stay dropped`, () => {

    const claim_many = ( count, thread_id = `a1` ) => {
        for( let i = 0; i < count; i++ ) {
            const ask = add_ask( { repo: join( dir, `repo` ), thread_id, babysit_id: `b-${ thread_id }`, agent: `claude`, text: `Q${ i }` }, asks() )
            respond_ask( repo_key(), ask.id, `A${ i }`, asks() )
        }
        claim_deliveries( repo_key(), thread_id, { live_threads: new Set( [ thread_id ] ), ...asks() } )
    }
    const states = () => read_asks( repo_key(), asks() ).asks.map( ask => ask.delivery?.state )

    it( `51 answers cleared through the monitor are dropped in the ask store; restart enqueues none`, () => {
        claim_many( 51 )
        const first = runtime_for( session_for( `a1` ) )
        first.runtime.start()
        expect( read_queue( `a1`, threads() ).items ).toHaveLength( 51 )

        first.runtime.queue( { op: `clear` } )
        expect( states().every( state => state === `dropped` ) ).toBe( true )
        expect( read_queue( `a1`, threads() ).dropped.length ).toBeLessThanOrEqual( 50 )

        runtime_for( session_for( `a1`, { babysit_id: `b-again` } ) ).runtime.start()
        expect( read_queue( `a1`, threads() ).items ).toEqual( [] )
    } )

    it( `dormant / CLI edits drop the answers in the same flow`, () => {
        claim_many( 51 )
        runtime_for( session_for( `a1` ) ).runtime.start()
        edit_queue( `a1`, { op: `clear` }, { root: threads().root, asks_root: asks().root } )
        expect( states().every( state => state === `dropped` ) ).toBe( true )
    } )

    it( `a crash after the queue write keeps every tombstone until its ask is settled`, () => {
        claim_many( 51 )
        runtime_for( session_for( `a1` ) ).runtime.start()
        // Queue written, ask store not (raw op: what a crash in between leaves)
        mutate_queue( `a1`, queue => apply_queue_op( queue, { op: `clear` } ), threads() )
        expect( read_queue( `a1`, threads() ).dropped ).toHaveLength( 51 )

        runtime_for( session_for( `a1`, { babysit_id: `b-again` } ) ).runtime.start()
        expect( states().every( state => state === `dropped` ) ).toBe( true )
        expect( read_queue( `a1`, threads() ).items ).toEqual( [] )
        expect( read_queue( `a1`, threads() ).dropped ).toHaveLength( 50 )
    } )

} )

describe( `thread messages: privilege checked again at delivery`, () => {

    const thread_item = ( id, from_priv ) => new_queue_item( {
        id, text: `[From thread "Lead" (00000000) via babysit threads, not the user] hi`, trigger: `idle`, busy: `wait`,
        meta: { from_thread: `lead`, from_name: `Lead`, ...from_priv && { from_priv } },
    }, `thread` )

    const deliver_to = async ( target, items ) => {
        const { runtime, sent, settle } = runtime_for( target )
        runtime.start()
        mutate_queue( target.thread_id, queue => {
            queue.items.push( ...items )
        }, threads() )
        // A delivery starts a turn: settle again before each next one
        for( let round = 0; round < items.length; round++ ) {
            settle()
            const next = runtime.next_delivery()
            if( next ) await runtime.deliver( next.item, `%1` )
        }
        const dropped = read_journal( target.thread_id, threads() ).filter( entry => entry.kind === `event` && entry.meta?.type === `dropped` )
        return { sent, dropped, left: read_queue( target.thread_id, threads() ).items }
    }

    it( `a target relaunched with more access than the sender drops the message and says so`, async () => {
        const { sent, dropped, left } = await deliver_to( session_for( `p1`, { modifiers: [ `yolo`, `docker` ] } ), [
            thread_item( `thread-plain`, { host: false, docker: false, yolo: false } ),
            thread_item( `thread-yolo-only`, { host: false, docker: false, yolo: true } ),
            thread_item( `thread-ok`, { host: false, docker: true, yolo: true } ),
            // Pre-stamp item: no from_priv reads as no access
            thread_item( `thread-legacy` ),
        ] )
        expect( sent ).toHaveLength( 1 )
        expect( left ).toEqual( [] )
        expect( dropped.map( entry => entry.meta.item_id ) ).toEqual( [ `thread-plain`, `thread-yolo-only`, `thread-legacy` ] )
        expect( dropped[0].text ).toBe( `Dropped a message from thread Lead: this launch has more access than the sender` )
    } )

    it( `a device target drops a message from a sender without that device`, async () => {
        const { sent, dropped } = await deliver_to( session_for( `p4`, { modifiers: [ `ios` ] } ), [
            thread_item( `thread-no-ios`, { host: false, docker: true, yolo: false, adb: true } ),
            thread_item( `thread-ios`, { host: false, docker: false, yolo: false, ios: true } ),
        ] )
        expect( sent ).toHaveLength( 1 )
        expect( dropped.map( entry => entry.meta.item_id ) ).toEqual( [ `thread-no-ios` ] )
    } )

    it( `a plain target takes stamped and pre-stamp messages alike; other sources are untouched`, async () => {
        const { sent, dropped } = await deliver_to( session_for( `p2`, { modifiers: [ `yolo` ] } ), [
            new_queue_item( { id: `web`, text: `from the user` }, `web` ),
        ] )
        expect( sent ).toEqual( [ `from the user` ] )
        expect( dropped ).toEqual( [] )
        const plain = await deliver_to( session_for( `p3` ), [ thread_item( `thread-legacy` ), thread_item( `thread-stamped`, { host: false, docker: false, yolo: false } ) ] )
        expect( plain.sent ).toHaveLength( 2 )
        expect( plain.dropped ).toEqual( [] )
    } )

} )

describe( `may_message`, () => {

    const none = { host: false, docker: false, yolo: false }

    it( `host needs host, docker needs host or docker, yolo needs yolo`, () => {
        expect( may_message( none, { modifiers: [] } ) ).toBe( true )
        expect( may_message( none, { runtime: `host` } ) ).toBe( false )
        expect( may_message( { ...none, docker: true }, { runtime: `host` } ) ).toBe( false )
        expect( may_message( { ...none, host: true }, { runtime: `host`, modifiers: [ `docker` ] } ) ).toBe( true )
        expect( may_message( none, { modifiers: [ `docker` ] } ) ).toBe( false )
        expect( may_message( { ...none, docker: true }, { modifiers: [ `docker` ] } ) ).toBe( true )
        expect( may_message( { ...none, host: true }, { modifiers: [ `yolo` ] } ) ).toBe( false )
        expect( message_refusal( { ...none, host: true }, { runtime: `host`, modifiers: [ `docker`, `yolo` ] } ) ).toBe( `yolo` )
        // Missing or malformed stamps grant nothing
        expect( may_message( undefined, { modifiers: [] } ) ).toBe( true )
        expect( may_message( undefined, { modifiers: [ `docker` ] } ) ).toBe( false )
        expect( may_message( { host: `yes`, docker: 1, yolo: `true` }, { runtime: `host` } ) ).toBe( false )
        expect( privilege_of( { runtime: `host`, modifiers: [ `yolo` ] } ) ).toEqual( { host: true, docker: false, transcripts: false, yolo: true, mounts: [], adb: false, ios: false, mac: false, windows: false } )
    } )

    it( `a device target needs a host sender or one holding that same device`, () => {
        const adb_target = { modifiers: [ `adb` ] }
        expect( message_refusal( none, adb_target ) ).toBe( `adb` )
        expect( message_refusal( { ...none, docker: true, mac: true }, adb_target ) ).toBe( `adb` )
        expect( may_message( { ...none, adb: true }, adb_target ) ).toBe( true )
        expect( may_message( { ...none, host: true }, adb_target ) ).toBe( true )
        // Every device the target holds is needed
        expect( message_refusal( { ...none, adb: true }, { modifiers: [ `adb`, `windows` ] } ) ).toBe( `windows` )
        expect( may_message( { ...none, adb: true, windows: true }, { modifiers: [ `adb`, `windows` ] } ) ).toBe( true )
        // Malformed device stamps grant nothing
        expect( may_message( { ...none, ios: `true` }, { modifiers: [ `ios` ] } ) ).toBe( false )
        expect( privilege_of( { modifiers: [ `mac`, `ios` ] } ) ).toMatchObject( { mac: true, ios: true, adb: false, windows: false } )
    } )

    it( `approval_bypass counts as yolo; a legacy unreplayable target fails closed, a legacy sender gains nothing`, () => {
        expect( privilege_of( { modifiers: [], approval_bypass: true } ).yolo ).toBe( true )
        expect( message_refusal( none, { modifiers: [], approval_bypass: true } ) ).toBe( `yolo` )
        expect( may_message( privilege_of( { modifiers: [], approval_bypass: true } ), { modifiers: [ `yolo` ] } ) ).toBe( true )
        // Truthy but not `true` is no bypass
        expect( privilege_of( { modifiers: [], approval_bypass: `yes` } ).yolo ).toBe( false )

        const legacy = { modifiers: [], launch_spec: { args: [], unsupported: true } }
        expect( message_refusal( none, legacy ) ).toBe( `yolo` )
        expect( privilege_of( legacy ).yolo ).toBe( false )
        expect( may_message( privilege_of( legacy ), legacy ) ).toBe( false )
        // A recorded false, or replayable args, is trusted
        expect( may_message( none, { ...legacy, approval_bypass: false } ) ).toBe( true )
        expect( may_message( none, { modifiers: [], launch_spec: { args: [], unsupported: false } } ) ).toBe( true )
    } )

} )
