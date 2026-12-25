import { describe, expect, it, beforeEach, afterEach } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

import { get_agent } from '../src/agents/index.js'
import { agent_status } from '../src/babysit/activity.js'
import { strip_ansi } from '../src/babysit/matcher.js'
import { assess_readiness, interruptible, needs_of } from '../src/threads/readiness.js'
import { IDLE_SETTLE_S, create_queue_executor, select_queue_item } from '../src/queue/executor.js'
import { next_clock_time, seed_thread_queue } from '../src/queue/seed.js'
import { apply_queue_op, mark_delivered, mutate_queue, new_queue_item, read_queue, settle_after_restart } from '../src/threads/queue.js'
import { archive_thread } from '../src/threads/archive.js'

const fixture = name => strip_ansi( readFileSync( new URL( `./fixtures/${ name }`, import.meta.url ), `utf8` ) )
const claude = get_agent( `claude` )
const codex = get_agent( `codex` )
const opencode = get_agent( `opencode` )

const CLAUDE_IDLE = fixture( `claude/resumed-long-conversation-2.1.322.txt` )

describe( `readiness`, () => {

    it( `an empty Claude composer while idle is ready`, () => {
        expect( assess_readiness( { agent: claude, screen: CLAUDE_IDLE, activity: `idle` } ) ).toEqual( { ready: true, blocked: null } )
    } )

    it( `an approval dialog is never ready, even though activity calls it idle`, () => {
        const screen = fixture( `claude/dangerous-rm-glob-2.1.322.txt` )
        expect( assess_readiness( { agent: claude, screen, activity: `idle` } ) ).toEqual( { ready: false, blocked: `dialog` } )
        expect( interruptible( { ready: false, blocked: `dialog` } ) ).toBe( false )
    } )

    it( `a person's draft or an unknown screen is not ready`, () => {
        const draft = CLAUDE_IDLE.replace( /❯\u00a0?[ ]*\n(─)/, `❯ half typed thought\n$1` )
        expect( draft ).not.toBe( CLAUDE_IDLE )
        // A pasted terminal transcript that ends on a bare prompt is still a draft
        const pasted = CLAUDE_IDLE.replace( /❯\u00a0?[ ]*\n(─)/, `❯ see this\n  ❯\n$1` )
        expect( assess_readiness( { agent: claude, screen: pasted, activity: `idle` } ).blocked ).toBe( `unknown` )
        expect( assess_readiness( { agent: claude, screen: draft, activity: `idle` } ).blocked ).toBe( `unknown` )
        expect( assess_readiness( { agent: claude, screen: `some output\nno composer`, activity: `idle` } ).blocked ).toBe( `unknown` )
    } )

    it( `background work, open turns, continuation, login and limit block`, () => {
        const base = { agent: claude, screen: CLAUDE_IDLE }
        expect( assess_readiness( { ...base, activity: `waiting` } ).blocked ).toBe( `background` )
        expect( assess_readiness( { ...base, activity: `running` } ) ).toEqual( { ready: false, blocked: null } )
        expect( assess_readiness( { ...base, activity: `idle`, input_allowed: false } ).blocked ).toBe( `continuation` )
        expect( assess_readiness( { ...base, activity: `idle`, logout: true } ).blocked ).toBe( `auth` )
        expect( assess_readiness( { ...base, activity: `idle`, limit: true } ).blocked ).toBe( `limit` )
        // Codex subagents leave the pane idle; only the open root turn says otherwise
        const turn = { reports_turns: true, state: `open` }
        expect( assess_readiness( { ...base, activity: `idle`, turn, idle_seconds: 30 } ).ready ).toBe( false )
        // A stale open turn is an Escape that fired no hook
        expect( assess_readiness( { ...base, activity: `idle`, turn, idle_seconds: 300 } ).ready ).toBe( true )
        expect( assess_readiness( { ...base, activity: `idle`, frozen: true } ) ).toEqual( { ready: false, blocked: null } )
    } )

    it( `knows Codex and OpenCode composers`, () => {
        const codex_idle = `• Done.\n\n› Ask Codex to do anything\n\n  ? for shortcuts            100% context left`
        expect( assess_readiness( { agent: codex, screen: codex_idle, activity: `idle` } ).ready ).toBe( true )
        const codex_dialog = `${ codex_idle }\nAllow command?\n  Press enter to confirm or esc to cancel`
        expect( assess_readiness( { agent: codex, screen: codex_dialog, activity: `idle` } ).blocked ).toBe( `dialog` )
        expect( assess_readiness( { agent: opencode, screen: fixture( `opencode/ready.txt` ), activity: `idle` } ).ready ).toBe( true )
    } )

    it( `a person's Codex draft is not an empty composer`, () => {
        const idle = fixture( `codex/idle-placeholder-0.171.txt` )
        const draft = fixture( `codex/draft-0.171.txt` )
        expect( assess_readiness( { agent: codex, screen: idle, activity: `idle` } ).ready ).toBe( true )
        expect( assess_readiness( { agent: codex, screen: draft, activity: `idle` } ) ).toEqual( { ready: false, blocked: `unknown` } )
        // Older builds' dim suggestions and a bare prompt are still empty
        expect( codex.screen.composer( `› Summarize recent commits\n\n  ? for shortcuts` ) ).toBe( true )
        expect( codex.screen.composer( `›\n\n  ? for shortcuts` ) ).toBe( true )
        // A past `› message` with no composer under it is not one either
        expect( codex.screen.composer( `› fix the flaky upload test\n\n• Working (12s • esc to interrupt)` ) ).toBe( false )
    } )

    it( `reads the bordered Codex composer (0.180): empty is ready, any draft is not`, () => {
        const idle = fixture( `codex/idle-bordered-0.180.txt` )
        const leftover = fixture( `codex/background-terminal-bordered-0.180.txt` )
        expect( assess_readiness( { agent: codex, screen: idle, activity: `idle` } ) ).toEqual( { ready: true, blocked: null } )

        // A terminal that outlives the turn: waiting, yet open to messages
        expect( agent_status( leftover, `codex`, 300 ) ).toBe( `waiting` )
        // Still seen past a draft and a footer wrapped on a narrow pane
        expect( agent_status( `${ leftover.trimEnd().replace( `› Ask Codex to do anything`, `› a\n  b\n  c` ) }\n  wrapped`, `codex`, 300 ) ).toBe( `waiting` )
        const turn = { reports_turns: true, state: `closed` }
        expect( assess_readiness( { agent: codex, screen: leftover, activity: `waiting`, turn } ) ).toEqual( { ready: false, blocked: `background`, turn_over: true } )

        for( const draft of [ `› half typed`, `›\n\n\n  text after blank rows`, `› Ask Codex to do anything\n  and more`, `› quoting a prompt:\n  ›`, `›\n──────────────\n  a pasted rule` ] ) {
            const screen = idle.replace( `› Ask Codex to do anything`, draft )
            expect( [ draft, assess_readiness( { agent: codex, screen, activity: `idle` } ).blocked ] ).toEqual( [ draft, `unknown` ] )
        }

        // A tall draft whose top border scrolled out of the rows we read
        const tall = idle.replace( `› Ask Codex to do anything`, `› one\n  two\n  three\n  four\n  five\n  ›` )
        expect( codex.screen.composer( tall ) ).toBe( false )
    } )

    it( `a multiline Codex draft is a draft whatever its first row shows`, () => {
        for( const name of [ `codex/draft-multiline-blank-first-0.171.txt`, `codex/draft-multiline-placeholder-first-0.171.txt` ] ) {
            const screen = fixture( name )
            expect( codex.screen.composer( screen ) ).toBe( false )
            expect( assess_readiness( { agent: codex, screen, activity: `idle` } ) ).toEqual( { ready: false, blocked: `unknown` } )
        }
    } )

    it( `a multiline OpenCode draft is never an empty composer`, () => {
        const ready = fixture( `opencode/ready.txt` )
        expect( opencode.screen.composer( ready ) ).toBe( true )
        const composer = ready.match( /┃\s{2}Ask anything[^\n]*\n/ )[ 0 ]
        for( const rows of [ `┃  \n┃  also check the retry path\n`, `${ composer }┃  and then rerun the suite\n` ] ) {
            expect( opencode.screen.composer( ready.replace( composer, rows ) ) ).toBe( false )
        }
    } )

    it( `an OpenCode draft that starts like the placeholder is a draft`, () => {
        const ready = fixture( `opencode/ready.txt` )
        const draft = ready.replace( /Ask anything(?:\.\.\.|…) "[^"]*"/, `Ask anything about the retry path` )
        expect( draft ).not.toBe( ready )
        expect( assess_readiness( { agent: opencode, screen: draft, activity: `idle` } ).blocked ).toBe( `unknown` )
    } )

    it( `ranks needs-you reasons`, () => {
        expect( needs_of( { ready: true, blocked: null, ask: true, unread: true } ) ).toBe( `ask` )
        expect( needs_of( { ready: false, blocked: `limit` } ) ).toBe( `auth` )
        expect( needs_of( { ready: true, blocked: null, unread: true } ) ).toBe( `done` )
        expect( needs_of( { ready: false, blocked: `background`, unread: true } ) ).toBe( null )
        expect( needs_of( { ready: true, blocked: null, dry: true } ) ).toBe( `dry` )
    } )

} )

describe( `queue selection (fake clock)`, () => {

    const NOW = Date.parse( `2026-11-30T12:00:00Z` )
    const ready = { ready: true, blocked: null }
    const busy = { ready: false, blocked: null }
    const item = ( id, fields ) => ( { id, text: id, busy: `wait`, state: `pending`, source: `web`, ...fields } )
    const pick = ( items, context ) => select_queue_item( { paused: false, items }, { readiness: ready, ready_for_s: 60, loop_idle_s: 300, now: NOW, ...context } )

    it( `a timed item first does not block an idle item behind it`, () => {
        const items = [ item( `later`, { trigger: `at`, at: `2026-11-30T15:00:00Z` } ), item( `now`, { trigger: `idle` } ) ]
        expect( pick( items ).item.id ).toBe( `now` )
    } )

    it( `idle items wait for readiness to settle`, () => {
        const items = [ item( `a`, { trigger: `idle` } ) ]
        expect( pick( items, { ready_for_s: IDLE_SETTLE_S - 1 } ) ).toBe( null )
        expect( pick( items, { readiness: busy } ) ).toBe( null )
    } )

    it( `a due busy=interrupt item types into work, never into a dialog`, () => {
        const items = [ item( `x`, { trigger: `at`, at: `2026-11-30T11:59:00Z`, busy: `interrupt` } ) ]
        expect( pick( items, { readiness: busy, ready_for_s: 0 } ) ).toEqual( { item: items[ 0 ], interrupt: true } )
        expect( pick( items, { readiness: { ready: false, blocked: `dialog` } } ) ).toBe( null )
        // busy=wait waits for ready
        expect( pick( [ { ...items[ 0 ], busy: `wait` } ], { readiness: busy } ) ).toBe( null )
    } )

    it( `a busy=now item (Send now) skips the settle and unreadable screens, never a dialog, login or limit`, () => {

        const items = [ item( `x`, { trigger: `at`, at: `2026-11-30T12:00:00Z`, busy: `now`, source: `ask` } ) ]

        // Ready but unsettled: goes at once, no interrupt needed
        expect( pick( items, { ready_for_s: 0 } ) ).toEqual( { item: items[ 0 ], interrupt: false } )

        // Mid-turn, background work, or a screen Babysit cannot read: the person's call
        for( const blocked of [ null, `background`, `unknown` ] ) {
            expect( pick( items, { readiness: { ready: false, blocked }, ready_for_s: 0 } ) ).toEqual( { item: items[ 0 ], interrupt: true } )
        }

        for( const blocked of [ `dialog`, `auth`, `limit`, `continuation` ] ) {
            expect( pick( items, { readiness: { ready: false, blocked } } ) ).toBe( null )
        }

        // Frozen and paused still win
        expect( pick( items, { frozen: true } ) ).toBe( null )

        // A Send now item jumps an idle item that is waiting to settle ahead of it
        expect( pick( [ item( `a`, { trigger: `idle` } ), ...items ], { readiness: { ready: false, blocked: `unknown` } } ).item.id ).toBe( `x` )

    } )

    it( `Send now is a valid update: an idle ask item becomes due now`, () => {
        const queue = { items: [ item( `ask`, { trigger: `idle`, source: `ask`, ask_gen: 3 } ) ] }
        apply_queue_op( queue, { op: `update`, item: { id: `ask`, trigger: `at`, at: `2026-11-30T12:00:00Z`, busy: `now` } } )
        expect( queue.items[ 0 ] ).toMatchObject( { trigger: `at`, busy: `now`, source: `ask`, ask_gen: 3, state: `pending` } )
    } )

    it( `the repeat item goes only when no one-off is eligible, after the loop timeout, even behind a future item`, () => {
        const items = [ item( `loop`, { trigger: `repeat`, source: `loop` } ), item( `future`, { trigger: `at`, at: `2026-11-30T18:00:00Z` } ) ]
        expect( pick( items, { ready_for_s: 299 } ) ).toBe( null )
        expect( pick( items, { ready_for_s: 300 } ).item.id ).toBe( `loop` )
        expect( pick( [ ...items, item( `one`, { trigger: `idle` } ) ], { ready_for_s: 300 } ).item.id ).toBe( `one` )
    } )

    it( `the loop waits its own idle_s when set, and only the settle after Run now`, () => {
        const loop = fields => [ item( `loop`, { trigger: `repeat`, source: `loop`, ...fields } ) ]
        expect( pick( loop( { idle_s: 60 } ), { ready_for_s: 59 } ) ).toBe( null )
        expect( pick( loop( { idle_s: 60 } ), { ready_for_s: 60 } ).item.id ).toBe( `loop` )
        expect( pick( loop( { run_now: true } ), { ready_for_s: IDLE_SETTLE_S - 1 } ) ).toBe( null )
        expect( pick( loop( { run_now: true } ), { ready_for_s: IDLE_SETTLE_S } ).item.id ).toBe( `loop` )
        // Run now still waits for the agent
        expect( pick( loop( { run_now: true } ), { readiness: busy, ready_for_s: 0 } ) ).toBe( null )
    } )

    it( `trigger marks only the loop; a wait update keeps its step, null resets it`, () => {
        const queue = { items: [ item( `loop`, { trigger: `repeat`, source: `loop`, segment: 1 } ), item( `one`, { trigger: `idle` } ) ] }
        apply_queue_op( queue, { op: `run_loop`, item_id: `loop` } )
        expect( queue.items[ 0 ].run_now ).toBe( true )
        expect( () => apply_queue_op( queue, { op: `run_loop`, item_id: `one` } ) ).toThrow( `Only the loop can run now` )

        apply_queue_op( queue, { op: `update`, item: { id: `loop`, idle_s: 120 } } )
        expect( queue.items[ 0 ] ).toMatchObject( { idle_s: 120, segment: 1, run_now: true } )
        apply_queue_op( queue, { op: `update`, item: { id: `loop`, idle_s: null } } )
        expect( queue.items[ 0 ].idle_s ).toBeUndefined()

        // Out of range, and never on a one-off
        expect( () => apply_queue_op( queue, { op: `update`, item: { id: `loop`, idle_s: 10 } } ) ).toThrow( `Loop wait` )
        expect( () => apply_queue_op( queue, { op: `update`, item: { id: `one`, idle_s: 120 } } ) ).toThrow( `Only the loop has its own wait` )
        expect( () => apply_queue_op( queue, { op: `add`, item: { id: `two`, text: `x`, trigger: `idle`, idle_s: 120 } } ) ).toThrow( `Only the loop has its own wait` )
    } )

    it( `Run now: refused while paused, cancelled by a pause or new text, kept by a new wait`, () => {
        const queue = { paused: true, items: [ item( `loop`, { trigger: `repeat`, source: `loop` } ) ] }
        expect( () => apply_queue_op( queue, { op: `run_loop`, item_id: `loop` } ) ).toThrow( `paused` )
        apply_queue_op( queue, { op: `resume` } )
        apply_queue_op( queue, { op: `run_loop`, item_id: `loop` } )
        apply_queue_op( queue, { op: `pause` } )
        expect( queue.items[ 0 ].run_now ).toBeUndefined()

        apply_queue_op( queue, { op: `resume` } )
        apply_queue_op( queue, { op: `run_loop`, item_id: `loop` } )
        apply_queue_op( queue, { op: `update`, item: { id: `loop`, idle_s: 90 } } )
        expect( queue.items[ 0 ].run_now ).toBe( true )
        apply_queue_op( queue, { op: `update`, item: { id: `loop`, text: `Something else` } } )
        expect( queue.items[ 0 ].run_now ).toBeUndefined()
    } )

    it( `a moved loop goes at its time (or the first settled idle after), whatever its wait`, () => {
        const loop = fields => [ item( `loop`, { trigger: `repeat`, source: `loop`, idle_s: 60, ...fields } ) ]
        const later = new Date( NOW + 60_000 ).toISOString()
        const earlier = new Date( NOW - 1_000 ).toISOString()
        // Not yet: its own wait no longer counts
        expect( pick( loop( { next_at: later } ), { ready_for_s: 600 } ) ).toBe( null )
        // Due: only the settle, never into a turn
        expect( pick( loop( { next_at: earlier } ), { ready_for_s: IDLE_SETTLE_S - 1 } ) ).toBe( null )
        expect( pick( loop( { next_at: earlier } ), { ready_for_s: IDLE_SETTLE_S } ).item.id ).toBe( `loop` )
        expect( pick( loop( { next_at: earlier } ), { readiness: busy, ready_for_s: 0 } ) ).toBe( null )
        // Run now wins over a moved time
        expect( pick( loop( { next_at: later, run_now: true } ), { ready_for_s: IDLE_SETTLE_S } ).item.id ).toBe( `loop` )
        // A later === step keeps its settle; a hand-edited time past the op's reach is junk
        expect( pick( loop( { next_at: later, segment: 1 } ), { ready_for_s: IDLE_SETTLE_S } ).item.id ).toBe( `loop` )
        expect( pick( loop( { next_at: new Date( NOW + 30 * 86_400_000 ).toISOString() } ), { ready_for_s: 60 } ).item.id ).toBe( `loop` )
    } )

    it( `move_loop sets or clears the time; Run now, new text and delivery clear it`, () => {
        const now = () => NOW
        const queue = { items: [ item( `loop`, { trigger: `repeat`, source: `loop` } ), item( `one`, { trigger: `idle` } ) ] }
        const at = new Date( NOW + 3_600_000 ).toISOString()
        apply_queue_op( queue, { op: `move_loop`, at }, { now } )
        expect( queue.items[ 0 ].next_at ).toBe( at )
        apply_queue_op( queue, { op: `move_loop`, at: null }, { now } )
        expect( queue.items[ 0 ].next_at ).toBeUndefined()

        // Past, too far, or junk
        expect( () => apply_queue_op( queue, { op: `move_loop`, at: new Date( NOW - 120_000 ).toISOString() }, { now } ) ).toThrow( `passed` )
        expect( () => apply_queue_op( queue, { op: `move_loop`, at: new Date( NOW + 8 * 86_400_000 ).toISOString() }, { now } ) ).toThrow( `week` )
        expect( () => apply_queue_op( queue, { op: `move_loop`, at: `soon` }, { now } ) ).toThrow( `Invalid time` )
        // The same minute of clock slack at both ends: a `7d` from a browser running ahead lands
        apply_queue_op( queue, { op: `move_loop`, at: new Date( NOW + 7 * 86_400_000 + 30_000 ).toISOString() }, { now } )
        // An unsure send is named as such
        queue.items[ 0 ].state = `uncertain`
        expect( () => apply_queue_op( queue, { op: `move_loop`, at }, { now } ) ).toThrow( `last send` )
        queue.items[ 0 ].state = `pending`

        apply_queue_op( queue, { op: `move_loop`, at }, { now } )
        apply_queue_op( queue, { op: `pause` }, { now } )
        // A pause only holds it
        expect( queue.items[ 0 ].next_at ).toBe( at )
        apply_queue_op( queue, { op: `resume` }, { now } )
        apply_queue_op( queue, { op: `run_loop`, item_id: `loop` }, { now } )
        expect( queue.items[ 0 ] ).toMatchObject( { run_now: true } )
        expect( queue.items[ 0 ].next_at ).toBeUndefined()

        apply_queue_op( queue, { op: `move_loop`, at }, { now } )
        expect( queue.items[ 0 ].run_now ).toBeUndefined()
        apply_queue_op( queue, { op: `update`, item: { id: `loop`, text: `Something else` } }, { now } )
        expect( queue.items[ 0 ].next_at ).toBeUndefined()

        // No loop, nothing to move
        expect( () => apply_queue_op( { items: [] }, { op: `move_loop`, at }, { now } ) ).toThrow( `no loop` )
    } )

    it( `a later === step of the loop waits only the settle`, () => {
        const loop = [ item( `loop`, { trigger: `repeat`, source: `loop`, segment: 1, idle_s: 600 } ) ]
        expect( pick( loop, { ready_for_s: IDLE_SETTLE_S - 1 } ) ).toBe( null )
        expect( pick( loop, { ready_for_s: IDLE_SETTLE_S } ).item.id ).toBe( `loop` )
        // A hand-edited junk wait falls back to the launch default
        expect( pick( [ item( `loop`, { trigger: `repeat`, idle_s: `soon` } ) ], { ready_for_s: 299 } ) ).toBe( null )
        expect( pick( [ item( `loop`, { trigger: `repeat`, idle_s: `soon` } ) ], { ready_for_s: 300 } ).item.id ).toBe( `loop` )
    } )

    it( `paused queues and uncertain items send nothing`, () => {
        expect( select_queue_item( { paused: true, items: [ item( `a`, { trigger: `idle` } ) ] }, { readiness: ready, ready_for_s: 60, loop_idle_s: 1, now: NOW } ) ).toBe( null )
        expect( pick( [ item( `a`, { trigger: `idle`, state: `uncertain` } ) ] ) ).toBe( null )
    } )

} )

describe( `queue delivery and seeding`, () => {

    let root
    let store
    beforeEach( () => {
        root = mkdtempSync( join( tmpdir(), `babysit-queue-` ) )
        store = { root }
    } )
    afterEach( () => rmSync( root, { recursive: true, force: true } ) )

    it( `walks pending → sending → delivered; a crash mid-send becomes uncertain after restart`, async () => {
        mutate_queue( `t`, queue => apply_queue_op( queue, { op: `add`, item: { id: `a`, text: `hello`, trigger: `idle` } } ), store )
        mutate_queue( `t`, queue => apply_queue_op( queue, { op: `add`, item: { id: `b`, text: `world`, trigger: `idle` } } ), store )

        const sent = []
        const executor = create_queue_executor( { thread_id: `t`, store, send: async item => {
            // Persisted before typing
            expect( read_queue( `t`, store ).items.find( entry => entry.id === item.id ).state ).toBe( `sending` )
            sent.push( item.text )
        } } )
        expect( await executor.deliver( read_queue( `t`, store ).items[ 0 ] ) ).toBe( true )
        expect( sent ).toEqual( [ `hello` ] )
        expect( read_queue( `t`, store ).items.map( entry => entry.id ) ).toEqual( [ `b` ] )

        // Simulate a monitor dying while typing `b`
        const crashing = create_queue_executor( { thread_id: `t`, store, send: () => new Promise( () => {} ) } )
        crashing.deliver( read_queue( `t`, store ).items[ 0 ] )
        await Bun.sleep( 20 )
        settle_after_restart( `t`, store )
        expect( read_queue( `t`, store ).items[ 0 ].state ).toBe( `uncertain` )
        // Never replayed automatically
        expect( select_queue_item( read_queue( `t`, store ), { readiness: { ready: true, blocked: null }, ready_for_s: 60, loop_idle_s: 1 } ) ).toBe( null )
    } )

    it( `the repeat item re-arms after delivery`, async () => {
        mutate_queue( `t`, queue => {
            queue.items.push( new_queue_item( { text: `Keep going`, trigger: `repeat` }, `loop` ) )
        }, store )
        const executor = create_queue_executor( { thread_id: `t`, store, send: async () => {} } )
        await executor.deliver( read_queue( `t`, store ).items[ 0 ] )
        expect( read_queue( `t`, store ).items[ 0 ] ).toMatchObject( { trigger: `repeat`, state: `pending` } )
    } )

    it( `Run now is spent on delivery; the loop goes back to its wait`, async () => {
        mutate_queue( `t`, queue => {
            queue.items.push( new_queue_item( { id: `loop`, text: `Keep going`, trigger: `repeat`, idle_s: 600 }, `loop` ) )
            apply_queue_op( queue, { op: `run_loop`, item_id: `loop` } )
        }, store )
        expect( read_queue( `t`, store ).items[ 0 ] ).toMatchObject( { idle_s: 600, run_now: true } )
        const executor = create_queue_executor( { thread_id: `t`, store, send: async () => {} } )
        await executor.deliver( read_queue( `t`, store ).items[ 0 ] )
        const [ loop ] = read_queue( `t`, store ).items
        expect( loop ).toMatchObject( { state: `pending`, idle_s: 600 } )
        expect( loop.run_now ).toBeUndefined()
    } )

    it( `a moved time is spent on delivery; the loop goes back to its wait`, async () => {
        mutate_queue( `t`, queue => {
            queue.items.push( new_queue_item( { id: `loop`, text: `Keep going`, trigger: `repeat`, idle_s: 600 }, `loop` ) )
            apply_queue_op( queue, { op: `move_loop`, at: new Date( Date.now() + 30_000 ).toISOString() } )
            // As if it had come due
            queue.items[ 0 ].next_at = new Date( Date.now() - 1_000 ).toISOString()
        }, store )
        const executor = create_queue_executor( { thread_id: `t`, store, send: async () => {} } )
        await executor.deliver( read_queue( `t`, store ).items[ 0 ] )
        const [ loop ] = read_queue( `t`, store ).items
        expect( loop ).toMatchObject( { state: `pending`, idle_s: 600 } )
        expect( loop.next_at ).toBeUndefined()
    } )

    it( `a move between === steps (or mid-send) waits for the next cycle's first step`, () => {
        const later = new Date( Date.now() + 3_600_000 ).toISOString()
        mutate_queue( `t`, queue => {
            queue.items.push( { ...new_queue_item( { id: `loop`, text: `One\n===\nTwo`, trigger: `repeat` }, `loop` ), segment: 1 } )
            apply_queue_op( queue, { op: `move_loop`, at: later } )
        }, store )
        // Step two goes out; the cycle ends and the move survives it
        expect( mark_delivered( `t`, `loop`, { segments: 2, root: store.root } ) ).toBe( true )
        expect( read_queue( `t`, store ).items[ 0 ] ).toMatchObject( { state: `pending`, next_at: later } )
        expect( read_queue( `t`, store ).items[ 0 ].segment ).toBeUndefined()
        // A first step sent before it came due (a move landing mid-send) keeps it too
        mark_delivered( `t`, `loop`, { segments: 2, root: store.root } )
        expect( read_queue( `t`, store ).items[ 0 ].next_at ).toBe( later )
    } )

    it( `archiving cancels a pending Run now, as a pause does`, () => {
        mutate_queue( `t`, queue => {
            queue.items.push( new_queue_item( { id: `loop`, text: `Keep going`, trigger: `repeat` }, `loop` ) )
            apply_queue_op( queue, { op: `run_loop`, item_id: `loop` } )
        }, store )
        archive_thread( `t`, store )
        const queue = read_queue( `t`, store )
        expect( queue.paused ).toBe( true )
        expect( queue.items[ 0 ].run_now ).toBeUndefined()
    } )

    it( `seeds once: delete the loop item, restart, it stays deleted`, () => {
        const workspace = join( root, `repo` )
        const session = { babysit_id: `b1`, modifiers: [ `loop`, `ignore-host-agents-md` ], config_path: null }
        const config = { prompts: { loop: `Keep going` } }
        writeFileSync( join( root, `babysit.yaml` ), [
            `launch:`,
            `    agent: claude`,
            `    queue:`,
            `        - text: run the tests`,
            `          trigger: idle`,
            `        - text: morning rebase`,
            `          trigger: at`,
            `          at: "07:30"`,
        ].join( `\n` ) )

        const seed = () => seed_thread_queue( { thread_id: `t`, session: { ...session, config_path: join( root, `babysit.yaml` ) }, config, rules: [], workspace, store } )
        seed()
        const first = read_queue( `t`, store )
        expect( first.seeded ).toBe( true )
        expect( first.items.map( item => [ item.trigger, item.text, item.source ] ) ).toEqual( [
            [ `repeat`, `Keep going`, `loop` ],
            [ `idle`, `run the tests`, `yaml` ],
            [ `at`, `morning rebase`, `yaml` ],
        ] )

        const loop_id = first.items[ 0 ].id
        mutate_queue( `t`, queue => apply_queue_op( queue, { op: `remove`, item_id: loop_id } ), store )
        seed()
        expect( read_queue( `t`, store ).items.some( item => item.trigger === `repeat` ) ).toBe( false )
    } )

    it( `HH:MM means the next occurrence`, () => {
        const now = new Date( 2026, 10, 30, 12, 0 ).getTime()
        expect( new Date( next_clock_time( `13:15`, now ) ).getHours() ).toBe( 13 )
        expect( new Date( next_clock_time( `11:00`, now ) ).getDate() ).toBe( 1 )
        expect( () => next_clock_time( `25:00`, now ) ).toThrow()
    } )

} )
