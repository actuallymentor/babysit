import { lstatSync, readdirSync, readFileSync } from 'fs'
import { join } from 'path'

import { log } from '../utils/log.js'
import { send_text } from '../tmux/send.js'
import { expand_segments, split_segments } from '../babysit/segments.js'
import { claim_current, claim_deliveries, delivery_text, mark_ask_delivered, mark_asks_dropped, orphaned_claims, read_asks, release_claim, repo_key_for } from '../asks/store.js'
import { is_host_session, session_original_workspace } from '../sessions/store.js'
import { WEB_BRIDGE_DIR, web_bridge_paths } from '../web_bridge/paths.js'
import { IDENTIFIER, PROTOCOL, muted_reply } from '../web_bridge/protocol.js'
import { publish_thread } from '../web_bridge/publish.js'
import { IDLE_SETTLE_S, create_queue_executor, moved_to, repeat_wait_s, select_queue_item } from '../queue/executor.js'
import { seed_thread_queue } from '../queue/seed.js'
import { loop_idle_timeout } from '../modes/loop.js'
import { container_python, host_python, ingest_source, live_roots } from './ingest.js'
import { session_host_roots } from '../runtime/host/layout.js'
import { copy_attachments } from './attachments.js'
import { named_files } from './named_files.js'
import { append_journal, read_journal, read_thread_meta, update_thread_meta } from './journal.js'
import { unarchive_thread } from './archive.js'
import { edit_queue, mutate_queue, new_queue_item, settle_after_restart, settle_dropped_asks } from './queue.js'
import { may_message } from './privilege.js'
import { assess_readiness, needs_of, question_of } from './readiness.js'
import { create_summarizer, session_model, summary_settings } from './summary.js'
import { REPORT_JOURNAL_ENTRIES, REPORT_MAX_TOKENS, REPORT_TIMEOUT_MS, create_reporter } from './report.js'
import { CLOSE_CHECK_IDLE_MS, CLOSE_CHECK_MAX_TOKENS, CLOSE_CHECK_TIMEOUT_MS, create_close_checker, session_probe } from './close_check.js'
import { create_titler } from './title.js'
import { read_prefs, read_report_prompt } from '../web_host/prefs.js'
import { prefs_path_for } from '../users/files.js'
import { owner_of } from '../users/store.js'
import { mark_unread } from '../tmux/session.js'
import { send_heard } from '../voice/hear.js'
import pkg from '../../package.json' with { type: 'json' }

/**
 * The monitor's thread side, one per live launch: readiness, the message
 * queue, the journal ingester, TL;DRs, asks deliveries, stats and the
 * thread document the web reads. The monitor calls `observe` every tick and
 * `next_delivery` when it may type; everything slow (docker exec, model
 * calls) runs in the background behind in-flight guards, so the 1 s tick
 * never waits on it.
 */

const INGEST_RUNNING_MS = 60_000
const ASKS_POLL_MS = 5_000
const PUBLISH_DEBOUNCE_MS = 3_000
const STATS_FLUSH_MS = 60_000
const LIVE_STATE_MS = 30_000
const MAX_TICK_S = 10
const MAX_JOURNAL_PUBLISH = 500
// A claimed answer whose thread has published nothing this long (no live
// monitor, no resume under way) goes back to the repo for another thread
const RECLAIM_AFTER_MS = 5 * 60_000

// Embedded at build time: a runtime read of ../../package.json is /package.json in compiled binaries
const pkg_version = pkg.version ?? null

// Stat-keyed cache for bridge state metadata read by threads_seen_in_repo().
// Uses the same 50ms racy-mtime guard so rapid in-place test overwrites never collide.
const SEEN_STATE_CACHE = new Map()
const SEEN_RACY_WINDOW_MS = 50

/**
 * When each thread of a repository last published monitor state on the bridge.
 * @param {string} repo_key - Repository key (= state `workspace`)
 * @param {Object} [options] - `{ directory }`
 * @returns {Map<string, number>} thread_id → newest updated_at (epoch ms)
 */
export const threads_seen_in_repo = ( repo_key, { directory = WEB_BRIDGE_DIR } = {} ) => {
    const seen = new Map()
    const { state } = web_bridge_paths( directory )
    let names = []
    try {
        names = readdirSync( state ).filter( name => name.endsWith( `.json` ) ).slice( 0, 500 )
    } catch {
        return seen
    }
    const now_ms = Date.now()
    let dir_cache = SEEN_STATE_CACHE.get( state )
    if( !dir_cache ) {
        dir_cache = new Map()
        SEEN_STATE_CACHE.set( state, dir_cache )
    }
    const active_paths = new Set()
    for( const name of names ) {
        const file_path = join( state, name )
        active_paths.add( file_path )
        try {
            const st = lstatSync( file_path, { bigint: true } )
            const key = `${ st.ino }:${ st.size }:${ st.mtimeNs }`
            const mtime_ms = Number( st.mtimeNs / 1_000_000n )
            let meta = dir_cache.get( file_path )
            if( !meta || meta.key !== key ) {
                const value = JSON.parse( readFileSync( file_path, `utf8` ) )
                const at = Date.parse( value?.updated_at )
                meta = {
                    key,
                    workspace: value?.workspace ?? null,
                    thread_id: value?.thread_id ?? null,
                    at: Number.isNaN( at ) ? NaN : at,
                }
                // Gate cache insertion on the racy-mtime window so same-tick in-place writes never poison it
                if( now_ms - mtime_ms > SEEN_RACY_WINDOW_MS ) dir_cache.set( file_path, meta )
                else dir_cache.delete( file_path )
            }
            if( meta.workspace !== repo_key || !meta.thread_id || Number.isNaN( meta.at ) ) continue
            seen.set( meta.thread_id, Math.max( meta.at, seen.get( meta.thread_id ) ?? -Infinity ) )
        } catch {
            dir_cache.delete( file_path )
        }
    }
    for( const path of dir_cache.keys() ) {
        if( !active_paths.has( path ) ) dir_cache.delete( path )
    }
    if( !dir_cache.size ) SEEN_STATE_CACHE.delete( state )
    return seen
}

/**
 * Threads in a repository with a fresh monitor state file on the bridge.
 * @param {string} repo_key - Repository key (= state `workspace`)
 * @param {Object} [options] - `{ directory, now }`
 * @returns {Set<string>}
 */
export const live_threads_in_repo = ( repo_key, { directory = WEB_BRIDGE_DIR, now = Date.now() } = {} ) => new Set(
    [ ...threads_seen_in_repo( repo_key, { directory } ) ].filter( ( [ , at ] ) => now - at < LIVE_STATE_MS ).map( ( [ thread_id ] ) => thread_id )
)

// Person / Agent lines from the journal tail, the shape of an ingest digest
const journal_digest = ( thread_id, store ) => read_journal( thread_id, { ...store, limit: 60 } )
    .flatMap( entry => entry.kind === `user` ? [ `Person: ${ entry.text }` ] : entry.kind === `reply` ? [ `Agent: ${ entry.text }` ] : [] )
    .join( `\n` )

/**
 * @param {Object} options
 * @param {Object} options.session - Stored session
 * @param {Object} options.agent - Adapter
 * @param {Object} options.config - Parsed config
 * @param {Array} options.rules - Live rules (loop timeout)
 * @param {string} options.workspace - Session workspace
 * @param {Function} [options.publishing] - () => whether the web bridge is open
 * @param {Function} [options.identity] - () => current native session id
 * @param {Function} [options.update_session_fn] - Session record writer (loop modifier sync)
 * @param {Object} [options.deps] - Seams: run_python, model, report_model, close_model, close_files, report_prompt, muted, mark_unread_fn, rename, send_text_fn, copy_files_fn, files_root, now, store, asks_store, bridge_directory, settings
 * @returns {Object} Thread runtime
 */
export const create_thread_runtime = ( {
    session,
    agent,
    config,
    rules,
    workspace,
    publishing = () => false,
    identity = () => session.agent_session_id,
    update_session_fn = () => {},
    deps = {},
} ) => {

    const {
        now = Date.now,
        store = {},
        asks_store = {},
        bridge_directory = WEB_BRIDGE_DIR,
        send_text_fn = send_text,
        copy_files_fn = copy_attachments,
        files_root = undefined,
        settings = summary_settings(),
        // Custom status report instructions, edited in the web (the thread owner's prefs)
        report_prompt = () => read_report_prompt( { path: prefs_path_for( session.owner ) } ),
        // Muted replies (the thread owner's prefs): a turn whose replies all match stays read
        muted = () => read_prefs( { path: prefs_path_for( session.owner ) } ).muted,
        mark_unread_fn = mark_unread,
        // Host launches read the user's own store with the launch's python
        run_python = is_host_session( session ) ? host_python( { python: session.host_launch?.python } )
            : session.container_id ? container_python( session.container_id ) : null,
        roots = is_host_session( session ) ? session_host_roots( session ) : live_roots( session ),
    } = deps

    const thread_id = session.thread_id || session.babysit_id
    const repo = session_original_workspace( session )
    const repo_key = repo ? repo_key_for( repo ) : null

    let readiness = { ready: false, blocked: `unknown` }
    // The numbered-choice dialog on screen, published so the web can answer it
    let question = null
    let ready_since = null
    // Ready, or only background work left after the turn (readiness.turn_over): messages may go
    let open_since = null
    // When the thread last went quiet, for the safe-to-close check (reset by input, turns, deliveries, freezes)
    let close_quiet_since = null
    // A yaml `on: idle` loop's deadline from the monitor: `{ at_s, wait_s }` or null
    let rule_timer = null
    let frozen = false
    let queue = { paused: false, items: [] }
    let queue_rev = null
    let dry = false
    let open_ask = false
    let stuck = false
    let last_activity = null
    let last_turn_seq = null
    let last_tick_at = now()
    let active_ms = 0
    let idle_ms = 0
    let stats_flushed_at = now()
    let asks_polled_at = -Infinity
    let ingest_task = null
    let ingest_again = null
    let ingested_at = -Infinity
    let dirty = true
    let published_at = -Infinity
    let closed = false
    // Row facts for the web list: newest TL;DR or reply, and when anything last happened
    let preview = null
    let last_entry_at = null
    let active_at = null

    const mark_dirty = () => {
        dirty = true
    }

    const model = deps.model !== undefined ? deps.model : settings.enabled ? session_model( session, { settings } ) : null

    const summarizer = create_summarizer( {
        thread_id,
        model,
        enabled: settings.enabled,
        on_change: mark_dirty,
        store,
        now,
    } )

    // Unnamed threads take a title from the person's first message
    const titler = create_titler( {
        thread_id,
        session,
        model,
        enabled: settings.enabled,
        on_change: mark_dirty,
        store,
        launch_prompt: config?.initial_prompt,
        automated: [ ...Object.values( config?.prompts || {} ), ...( rules || [] ).map( rule => rule.do ) ],
        ...deps.rename && { rename: deps.rename },
    } )

    // A web first message titles the thread now, not after the first transcript read
    titler.offer()

    // ── Journal events ──────────────────────────────────────────────

    const event = ( type, text, meta = {} ) => {
        try {
            append_journal( thread_id, [ { kind: `event`, text, meta: { type, babysit_id: session.babysit_id, ...meta } } ], store )
            mark_dirty()
        } catch ( error ) {
            log.debug( `Could not journal ${ type } for ${ thread_id }: ${ error.message }` )
        }
    }

    // ── Ingest ──────────────────────────────────────────────────────

    // Unread verdicts (muted replies). The monitor defers the unread stamp to
    // the thread when it can read transcripts: `turn_finished` (its old stamp
    // point) asks for a flush that settles it. Counters tie a verdict to its turn
    let turns_finished = 0
    // The newest launch-event turn the monitor observed (open = an approval dialog's idle)
    let last_turn = null
    let turns_started = 0
    let turn_replies = []

    /**
     * Stamp unread for a finished turn unless every reply read since it
     * started is muted. Stale verdicts stand down and leave the replies to the
     * current turn: a newer finish settles itself, a new turn supersedes this
     * one (as a new turn clears unread at the monitor). No reply read or a
     * failed read stamps unread: never hide what wasn't seen.
     * @param {{ finished: number, started: number }} snapshot - Counters at the finish
     * @param {Object} [options]
     * @param {boolean} [options.failed=false] - The read threw
     * @returns {Promise<void>}
     */
    const settle_unread = async ( snapshot, { failed = false } = {} ) => {
        if( snapshot.finished !== turns_finished || snapshot.started !== turns_started ) return
        const replies = turn_replies
        turn_replies = []
        if( !session.tmux_session ) return
        const patterns = muted()
        if( !failed && replies.length && replies.every( reply => muted_reply( patterns, reply.text ) ) ) return
        await mark_unread_fn( session.tmux_session )
    }

    /**
     * Read the transcript in the background. A wakeup during a read runs
     * once more after it; `flush` sticks if any caller asked for it.
     * @param {Object} [options]
     * @param {boolean} [options.flush=false] - The turn is over
     * @param {Object|null} [options.settle=null] - Then decide unread for the finish with these counters (settle_unread)
     * @returns {Promise<void>}
     */
    const wake = ( { flush = false, settle = null } = {} ) => {
        if( !run_python || closed && !flush ) return Promise.resolve()
        if( ingest_task ) {
            // The newest finish's snapshot wins: older ones would stand down anyway
            ingest_again = { flush: flush || ingest_again?.flush, settle: settle || ingest_again?.settle || null }
            return ingest_task
        }
        ingested_at = now()
        const snapshot = settle
        const started = turns_started
        let failed = false
        ingest_task = ingest_source( { thread_id, agent: session.agent, ident: identity() || ``, roots, run_python, flush, store } )
            .then( result => {
                if( result.error ) failed = true
                // A read that straddled a turn start can't tell whose replies these are:
                // none count (a turn with none to judge goes unread)
                if( started === turns_started ) turn_replies.push( ...result.entries.filter( entry => entry.kind === `reply` ) )
                if( result.entries.length || result.tools.length || result.plan ) mark_dirty()
                summarizer.add( result.digest )
                titler.offer( result.entries )
                // The TL;DR carries the reply's turn_id so the web pairs them exactly
                if( flush ) summarizer.run( { turn_end: true, turn_id: result.entries.findLast( entry => entry.kind === `reply` )?.turn_id } )
                else if( summarizer.due() ) summarizer.run()
            } )
            .catch( error => {
                failed = true
                log.debug( `Journal ingest failed for ${ thread_id }: ${ error.message }` )
            } )
            // After the read, failed or not (failed = unread)
            .then( () => snapshot && settle_unread( snapshot, { failed } ) )
            .catch( error => log.debug( `Unread verdict failed for ${ thread_id }: ${ error.message }` ) )
            .finally( () => {
                ingest_task = null
                const again = ingest_again
                ingest_again = null
                if( again ) wake( again )
            } )
        return ingest_task
    }

    // A completed root turn (launch events), or running → idle without them
    const turn_ended = ( activity, turn ) => {
        if( turn?.reports_turns ) {
            const ended = turn.state === `closed` && turn.seq !== last_turn_seq && last_turn_seq !== null
            if( turn.state === `closed` || last_turn_seq === null ) last_turn_seq = turn.seq ?? null
            return ended
        }
        return activity === `idle` && [ `running`, `waiting` ].includes( last_activity )
    }

    // ── Asks ────────────────────────────────────────────────────────

    const enqueue_asks = asks => {
        if( !asks.length ) return
        mutate_queue( thread_id, document => {
            for( const ask of asks ) {
                if( document.items.some( item => item.id === ask.id ) ) continue
                // Re-delivered (a page's updated answers): an old "dropped" mark must not eat it
                if( document.dropped?.includes( ask.id ) ) document.dropped = document.dropped.filter( id => id !== ask.id )
                const now_ms = now()
                const urgent = ask.delivery?.deliver === `now`
                document.items.push( {
                    ...new_queue_item( {
                        id: ask.id,
                        text: delivery_text( ask ),
                        trigger: urgent ? `at` : `idle`,
                        // A person's "Send now" answer: like the queue's Send now
                        ...urgent ? { at: new Date( now_ms ).toISOString(), busy: `now` } : {},
                    }, `ask`, () => now_ms ),
                    // The claim this copy belongs to; a later claim supersedes it
                    ask_gen: ask.delivery?.gen,
                } )
            }
            return document
        }, store )
        mark_dirty()
    }

    /**
     * Answers queued in a thread that has gone quiet (closed, not resuming)
     * return to the repo: pull the still-pending item from that thread's
     * queue under its lock first, then release the claim. A dropped item
     * (tombstone) marks the answer dropped instead; one being sent stays put.
     * @param {Object[]} asks - Ask documents
     * @param {Map<string, number>} seen - threads_seen_in_repo
     * @returns {number} Answers returned to repo scope
     */
    const return_stale_claims = ( asks, seen ) => {
        let returned = 0
        const now_ms = now()
        for( const ask of asks ) {
            const { state, thread_id: holder, claimed_at } = ask.delivery || {}
            if( state !== `queued` || !holder || holder === thread_id ) continue
            if( now_ms - ( seen.get( holder ) ?? -Infinity ) < RECLAIM_AFTER_MS ) continue
            if( claimed_at && now_ms - Date.parse( claimed_at ) < RECLAIM_AFTER_MS ) continue
            let outcome = `absent`
            mutate_queue( holder, document => {
                if( ( document.dropped || [] ).includes( ask.id ) ) outcome = `dropped`
                const index = document.items.findIndex( item => item.id === ask.id )
                if( outcome === `dropped` || index === -1 ) return document
                if( document.items[ index ].state !== `pending` ) outcome = `busy`
                else {
                    document.items.splice( index, 1 )
                    outcome = `pulled`
                }
                return document
            }, store )
            if( outcome === `dropped` ) mark_asks_dropped( repo_key, holder, [ ask.id ], asks_store )
            else if( outcome !== `busy` && release_claim( repo_key, ask.id, holder, asks_store ) ) returned++
        }
        return returned
    }

    const poll_asks = () => {
        if( !repo_key ) return
        asks_polled_at = now()
        try {
            const asks = read_asks( repo_key, asks_store ).asks || []
            open_ask = asks.some( ask => ask.thread_id === thread_id && ask.status === `open` )

            // Short-circuit before scanning bridge state files when no asks need
            // reclaim or delivery — avoids reading up to 500 state JSONs every 5s.
            const has_other_queued = asks.some( ask => ask.delivery?.state === `queued` && ask.delivery?.thread_id && ask.delivery.thread_id !== thread_id )
            const has_pending = asks.some( ask => ask.delivery?.state === `pending` )
            if( !has_other_queued && !has_pending ) return

            // Liveness comes from bridge state files: without a bridge every thread looks gone.
            // Scan once and derive both stale-claim checks and live threads from `seen`.
            const seen = publishing() ? threads_seen_in_repo( repo_key, { directory: bridge_directory } ) : null
            const returned = seen && has_other_queued ? return_stale_claims( asks, seen ) : 0
            if( !returned && !has_pending ) return
            const now_ms = now()
            const live = seen
                ? new Set( [ ...seen ].filter( ( [ , at ] ) => now_ms - at < LIVE_STATE_MS ).map( ( [ id ] ) => id ) )
                : live_threads_in_repo( repo_key, { directory: bridge_directory, now: now_ms } )
            live.add( thread_id )
            // Another thread's answers only when it has the same owner: never hand one person's answer to another
            enqueue_asks( claim_deliveries( repo_key, thread_id, { live_threads: live, owner: session.owner, now, ...asks_store } ) )
        } catch ( error ) {
            log.debug( `Ask deliveries failed for ${ thread_id }: ${ error.message }` )
        }
    }

    // ── Queue delivery ──────────────────────────────────────────────

    // LOOP.md / yaml texts keep their === steps: one per readiness-gated delivery
    const segments_of = item => {
        const segments = [ `loop`, `yaml` ].includes( item.source ) ? expand_segments( split_segments( item.text ), config ) : []
        return segments.length > 1 ? segments : [ item.text ]
    }

    const executor = create_queue_executor( {
        thread_id,
        store,
        now,
        segments_of,
        send: async ( item, text ) => {
            // Files a person sent along wait in the host store: in the container before the agent
            // reads their paths. Only a person's own words can bring any
            const files = session.container_id && [ `web`, `ask` ].includes( item.source ) ? named_files( text, { owner: owner_of( session ), root: files_root } ) : []
            if( files.length ) await copy_files_fn( session.container_id, files )
            await send_heard( session, thread_id, text, typed => send_text_fn( executor.target, typed ) )
        },
        admit: item => {
            // A thread message is checked again against the launch that would type
            // it: relaunched with more access than its sender, it never arrives
            if( item.source === `thread` && !may_message( item.meta?.from_priv, session ) ) {
                const from = typeof item.meta?.from_name === `string` && item.meta.from_name ? item.meta.from_name : `unnamed`
                event( `dropped`, `Dropped a message from thread ${ from }: this launch has more access than the sender`, { item_id: item.id, source: item.source } )
                return false
            }
            // An answer reassigned since it was queued here belongs to another thread now
            return item.source !== `ask` || !repo_key
                || claim_current( read_asks( repo_key, asks_store ).asks.find( ask => ask.id === item.id ), item, thread_id )
        },
        on_sent: item => {
            if( item.source === `ask` && repo_key ) mark_ask_delivered( repo_key, item.id, asks_store )
        },
        on_delivered: item => {
            // A thread message names its sender, so the web labels the prompt with it
            const sender = item.source === `thread` ? { from_thread: item.meta?.from_thread, from_name: item.meta?.from_name } : {}
            event( `queue`, item.text.slice( 0, 200 ), { item_id: item.id, trigger: item.trigger, source: item.source, ...sender } )
            const left = executor.read().items.filter( entry => entry.state === `pending` )
            dry = item.trigger !== `repeat` && !left.length
        },
    } )

    // The thread's own records, read in a background task: what the side chat and the close check read
    const open_asks = () => repo_key ? ( read_asks( repo_key, asks_store ).asks || [] ).filter( ask => ask.thread_id === thread_id && ask.status === `open` ) : []
    const thread_records = () => {
        const meta = read_thread_meta( thread_id, store )
        return {
            name: meta.name || session.name || null,
            entries: read_journal( thread_id, { limit: REPORT_JOURNAL_ENTRIES, ...store } ),
            plan: meta.plan || [],
            where: meta.where || null,
            summary: meta.summary || null,
            queue: ( executor.read().items || [] ).filter( item => item.state === `pending` ),
            asks: open_asks(),
        }
    }

    // Status reports: the same workhorse with room for a longer answer. An
    // injected `model` (tests) stands in unless `report_model` is given too
    const report_model = deps.report_model !== undefined ? deps.report_model
        : deps.model !== undefined ? deps.model
            : session_model( session, { settings, max_tokens: REPORT_MAX_TOKENS, timeout_ms: REPORT_TIMEOUT_MS } )

    const reporter = create_reporter( {
        thread_id,
        model: report_model,
        now,
        on_change: mark_dirty,
        // Read when a report starts, in its background task
        inputs: () => ( { instructions: report_prompt(), ...thread_records() } ),
    } )

    // Safe to close?: git facts, then the side chat's model for intent. Same seams as reports
    const close_model = deps.close_model !== undefined ? deps.close_model
        : deps.model !== undefined ? deps.model
            : session_model( session, { settings, max_tokens: CLOSE_CHECK_MAX_TOKENS, timeout_ms: CLOSE_CHECK_TIMEOUT_MS } )

    const close_checker = create_close_checker( {
        thread_id,
        model: close_model,
        now,
        on_change: mark_dirty,
        files: deps.close_files || ( () => session_probe( session ) ),
        inputs: () => {
            const records = thread_records()
            const items = executor.read().items || []
            return {
                records,
                // Anything not delivered yet: pending, being sent, or unsure whether it arrived. The loop is its own (soft) reason
                queued: items.filter( item => item.trigger !== `repeat` && [ `pending`, `sending`, `uncertain` ].includes( item.state ) ).length,
                asks: records.asks.length,
                loop: rules.some( rule => rule.on?.type === `idle` ) || items.some( item => item.trigger === `repeat` ),
                stuck,
            }
        },
    } )

    // The verdict no longer holds, and quiet starts over
    const close_moved = () => {
        close_quiet_since = null
        close_checker.clear()
        // A message settles again after any input: the new turn may not show yet
        open_since = null
    }

    const read_queue_cached = () => {
        queue = executor.read()
        if( queue.rev !== queue_rev ) {
            queue_rev = queue.rev
            mark_dirty()
            // Never publish a changed queue next to the verdict it may have voided
            close_checker.clear()
            if( queue.items.some( item => item.state === `pending` && item.trigger !== `repeat` ) ) dry = false
            // The loop modifier follows the repeat item (a web delete stops --loop)
            const has_repeat = queue.items.some( item => item.trigger === `repeat` )
            const modifiers = session.modifiers || []
            // (an explicit --config idle rule is the loop itself: no item, keep the flag)
            const config_loop = session.config_path && rules.some( rule => rule.on.type === `idle` )
            if( !has_repeat && modifiers.includes( `loop` ) && !config_loop ) {
                session.modifiers = modifiers.filter( modifier => modifier !== `loop` )
                update_session_fn( session.babysit_id, { modifiers: session.modifiers } )
            } else if( has_repeat && !modifiers.includes( `loop` ) ) {
                session.modifiers = [ ...modifiers, `loop` ]
                update_session_fn( session.babysit_id, { modifiers: session.modifiers } )
            }
        }
        return queue
    }

    const selection_context = () => ( {
        readiness,
        ready_for_s: ready_since === null ? 0 : ( now() - ready_since ) / 1_000,
        open_for_s: open_since === null ? 0 : ( now() - open_since ) / 1_000,
        loop_idle_s: loop_idle_timeout( rules, config ),
        now: now(),
        frozen,
    } )

    // ── Stats and publication ───────────────────────────────────────

    const flush_stats = () => {
        if( !active_ms && !idle_ms ) return
        const [ active, idle ] = [ active_ms, idle_ms ]
        active_ms = idle_ms = 0
        stats_flushed_at = now()
        update_thread_meta( thread_id, meta => {
            const stats = meta.stats || {}
            meta.stats = { ...stats, active_s: Math.round( ( stats.active_s || 0 ) + active / 1_000 ), idle_s: Math.round( ( stats.idle_s || 0 ) + idle / 1_000 ) }
            return meta
        }, store )
        mark_dirty()
    }

    const remember_row_facts = entries => {
        const latest = entries.findLast( entry => [ `tldr`, `reply` ].includes( entry.kind ) && entry.text )
        preview = latest ? latest.text.replace( /\s+/g, ` ` ).trim().slice( 0, 200 ) : null
        last_entry_at = entries.at( -1 )?.at || null
    }

    // The next timed item, for the web's countdown (repeat items wait on idle, not a clock)
    const next_due_at = () => ( queue.items || [] )
        .filter( item => item.trigger === `at` && item.state === `pending` && item.at )
        .map( item => item.at )
        .sort()[0] || null

    /**
     * When the loop types next, for the web's countdown: ready since + its wait.
     * Only while it can happen: a pending repeat item, queue running, agent
     * ready and not frozen, nothing queued ahead of it. A turn in progress, a
     * dialog, a pause or a queued message has none.
     * Without a repeat item, a yaml idle rule's deadline (monitor's rule_timer).
     * The executor's own repeat_wait_s, so the two never disagree.
     * @returns {{ loop_at: string|null, loop_idle_s: number|null }}
     */
    const loop_timer = () => {
        const repeat = ( queue.items || [] ).find( item => item.trigger === `repeat` && item.state === `pending` )
        // A one-off that would go first, asked as if ready forever (the loop's own wait
        // infinite), so only queue order decides; null or the loop itself means nothing's ahead
        const next_up = select_queue_item( queue, { readiness: { ready: true, blocked: null }, ready_for_s: Infinity, loop_idle_s: Infinity, now: now(), frozen: false } )

        // No repeat item: a yaml idle rule's own deadline, as `babysit watch` shows it,
        // while it can fire: ready (no dialog, draft or hold) and no queued message first
        if( !repeat ) return rule_timer && !frozen && readiness.ready && !next_up
            ? { loop_at: new Date( rule_timer.at_s * 1_000 ).toISOString(), loop_idle_s: Math.round( rule_timer.wait_s ) }
            : { loop_at: null, loop_idle_s: null }
        // Something queued goes first: the loop's turn comes after it, at no known time
        const counting = !queue.paused && !frozen && readiness.ready && ready_since !== null && ( !next_up || next_up.item.id === repeat.id )

        // Moved: its time (never before the settle), the wait = all of this idle stretch up to it
        const moved = repeat.run_now ? null : moved_to( repeat, now() )
        if( moved !== null && counting ) {
            const at = Math.max( moved, ready_since + IDLE_SETTLE_S * 1_000 )
            return { loop_at: new Date( at ).toISOString(), loop_idle_s: Math.max( IDLE_SETTLE_S, Math.round( ( at - ready_since ) / 1_000 ) ) }
        }

        const loop_idle_s = Math.round( repeat_wait_s( repeat, loop_idle_timeout( rules, config ) ) )
        return { loop_at: counting ? new Date( ready_since + loop_idle_s * 1_000 ).toISOString() : null, loop_idle_s }
    }

    const publish = ( force = false ) => {
        if( !publishing() || !dirty && !force ) return
        if( !force && now() - published_at < PUBLISH_DEBOUNCE_MS ) return
        dirty = false
        published_at = now()
        try {
            const meta = read_thread_meta( thread_id, store )
            const entries = read_journal( thread_id, { limit: MAX_JOURNAL_PUBLISH, ...store } )
            remember_row_facts( entries )
            publish_thread( {
                thread_id,
                launches: meta.launches || [ session.babysit_id ],
                owner: session.owner,
                name: meta.name || session.name || null,
                summary: meta.summary || null,
                where: meta.where || null,
                plan: meta.plan || [],
                plan_at: meta.plan_at || null,
                stats: meta.stats || null,
                entries,
                // An archive closes the launch: its last publication says so too
                archived: meta.archived?.at ? { at: meta.archived.at, wake_at: meta.archived.wake_at || null } : null,
                tools: meta.tools || [],
            }, { directory: bridge_directory, now } )
        } catch ( error ) {
            log.debug( `Could not publish thread ${ thread_id }: ${ error.message }` )
        }
    }

    return {

        thread_id,
        summarizer,
        reporter,
        close_checker,

        /** Whether a model can answer status reports (the `report` capability) */
        can_report: reporter.available,

        /**
         * First tick of a launch: settle interrupted deliveries, seed once,
         * repair ask claims, journal the launch, read the transcript.
         * @param {Object} [options]
         * @param {boolean} [options.recovered=false] - Recovery launch
         */
        start( { recovered = false } = {} ) {
            try {
                // Any launch of an archived thread wakes it (`babysit resume` from the
                // terminal, not only the web's wake): drop the mark, lift archive's pause
                const archived_meta = read_thread_meta( thread_id, store )
                if( archived_meta.archived ) unarchive_thread( thread_id, store )
                // Older launches keep archived_at (web archive or `babysit archive`, which
                // writes no meta mark), and prune would protect the clone forever
                ;( archived_meta.launches || [] ).filter( id => id !== session.babysit_id ).forEach( id => update_session_fn( id, { archived_at: null } ) )
                settle_after_restart( thread_id, store )
                seed_thread_queue( { thread_id, session, config, rules, workspace, store } )
                update_thread_meta( thread_id, meta => ( {
                    ...meta,
                    launches: [ ...new Set( [ ...meta.launches || [], session.babysit_id ] ) ],
                    name: session.name || meta.name || null,
                    repo_key,
                } ), store )
                if( repo_key ) {
                    const document = executor.read()
                    const queued = new Set( document.items.map( item => item.id ) )
                    settle_dropped_asks( thread_id, { repo_key, root: store.root, asks_root: asks_store.root } )
                    enqueue_asks( orphaned_claims( repo_key, thread_id, queued, { ...asks_store, dropped_ids: document.dropped || [] } ) )
                }
            } catch ( error ) {
                log.warn( `Thread setup failed for ${ thread_id }: ${ error.message }` )
            }
            event( recovered ? `recover` : `launch`, recovered ? `Recovered` : session.resumed_from ? `Resumed` : `Launched`, {
                agent: session.agent, resumed_from: session.resumed_from || null,
            } )
            wake()
        },

        /**
         * One monitor tick: readiness, stats, wakeups, asks, publication.
         * @param {Object} input - assess_readiness input plus `turn`, `stuck` and the yaml idle loop's `rule_timer`
         * @returns {{ ready: boolean, blocked: string|null, turn_over?: boolean }}
         */
        observe( { screen, activity, turn = null, idle_seconds = 0, input_allowed = true, logout = false, limit = false, stuck: is_stuck = false, rule_timer: rule_deadline = null } ) {

            if( rule_deadline?.at_s !== rule_timer?.at_s ) mark_dirty()
            rule_timer = rule_deadline

            const tick_at = now()
            const elapsed = Math.min( tick_at - last_tick_at, MAX_TICK_S * 1_000 )
            last_turn = turn
            last_tick_at = tick_at
            if( activity === `idle` ) idle_ms += elapsed
            else {
                active_ms += elapsed
                active_at = tick_at
            }
            stuck = is_stuck

            const next = assess_readiness( { agent, screen, activity, turn, idle_seconds, frozen, input_allowed, logout, limit } )
            // Start the timer whenever ready and unset, not only on a false → true edge
            if( next.ready && ready_since === null ) ready_since = tick_at
            if( !next.ready ) ready_since = null
            const open = next.ready || Boolean( next.turn_over )
            if( open && open_since === null ) open_since = tick_at
            if( !open ) open_since = null
            if( next.ready !== readiness.ready || next.blocked !== readiness.blocked ) mark_dirty()
            readiness = next

            const asked = question_of( agent, screen, frozen )
            if( JSON.stringify( asked ) !== JSON.stringify( question ) ) mark_dirty()
            question = asked

            if( turn_ended( activity, turn ) ) wake( { flush: true } )
            else if( activity !== `idle` && tick_at - ingested_at >= INGEST_RUNNING_MS ) wake()
            last_activity = activity

            read_queue_cached()
            if( tick_at - asks_polled_at >= ASKS_POLL_MS ) poll_asks()
            if( tick_at - stats_flushed_at >= STATS_FLUSH_MS ) flush_stats()

            // Safe to close?: judged once quiet long enough (ready: no dialog, draft or hold; not frozen).
            // Its own clock: input, a turn, a delivery or a freeze restart it without touching the loop's
            if( !readiness.ready || frozen ) close_quiet_since = null
            else if( close_quiet_since === null ) close_quiet_since = tick_at
            close_checker.observe( {
                quiet: publishing() && close_quiet_since !== null && tick_at - close_quiet_since >= CLOSE_CHECK_IDLE_MS,
                // A queued message, an ask or a stall clears a verdict at once, not at the next refresh
                facts: `${ queue_rev }|${ open_ask }|${ stuck }`,
            } )

            publish()

            return readiness

        },

        /**
         * The item to type now, if any (the monitor checks its own input owners first).
         * @returns {{ item: Object, interrupt: boolean }|null}
         */
        next_delivery() {
            return select_queue_item( queue, selection_context() )
        },

        /**
         * Type one selected item into the pane.
         * @param {Object} item - Selected item
         * @param {string} target - Exact tmux pane
         * @returns {Promise<boolean>}
         */
        deliver( item, target ) {
            executor.target = target
            // Judged again under the queue lock: still unpaused, still this item
            const context = selection_context()
            const eligible = document => select_queue_item( document, context )?.item.id === item.id
            // Readiness must be re-earned: an agent that stays (or looks) idle
            // after the paste never flips ready → not ready, so without this
            // reset ready_since stays null and the next item waits forever
            readiness = { ready: false, blocked: null }
            ready_since = null
            close_moved()
            return executor.deliver( item, { eligible } )
        },

        /**
         * A web queue request.
         * @param {Object} request - Validated monitor request
         * @returns {string} Result message
         */
        queue( request ) {
            const { op, item, item_id, to, resolution, at } = request
            // A removed answer is dropped for good, not re-claimed later
            edit_queue( thread_id, {
                op, ...item ? { item } : {}, ...item_id ? { item_id } : {}, ...to !== undefined ? { to } : {}, ...resolution ? { resolution } : {}, ...at !== undefined ? { at } : {},
            }, { source: `web`, now, repo_key, root: store.root, asks_root: asks_store.root } )
            read_queue_cached()
            return { add: `Queued`, update: `Updated`, remove: `Removed`, move: `Moved`, pause: `Queue paused`, resume: `Queue resumed`, clear: `Queue cleared`, ack_uncertain: resolution === `drop` ? `Dropped` : `Will resend`, run_loop: `Loop runs at the next idle`, move_loop: at === null ? `Loop back to its usual wait` : `Loop moved` }[ op ]
        },

        /** The question this tick's pane shows (what the web card fingerprinted), or null */
        current_question: () => frozen ? null : question,
        /** Something outside the ingester journaled (an artifact): republish soon */
        touch: () => mark_dirty(),
        /**
         * A web status report request: starts in the background, answers at once.
         * @param {Object} request - Validated monitor request `{ request_id, question?, context? }`
         * @returns {string} Result message
         */
        report( request ) {
            return reporter.request( request )
        },

        /** Whether a manual "where we're at" refresh can run (a model and summaries on) */
        can_summarize: () => summarizer.available(),

        /**
         * Web Refresh on "where we're at": read the transcript, then rewrite the
         * summary and plan now instead of waiting for the turn end.
         * @returns {Promise<'refreshed'|'cached'|'empty'|'frozen'|'failed'>} Outcome
         */
        async summarize() {
            await wake()
            // wake() hands back a read already running; a re-read it queued lands too
            while( ingest_task ) await ingest_task
            // A freeze that landed while reading: stand down before the paid call
            if( frozen ) return `frozen`
            // A restarted monitor has read nothing new: the journal tail is the context
            if( !summarizer.has_context() ) summarizer.seed( journal_digest( thread_id, store ) )
            if( !summarizer.has_context() ) return `empty`
            // Idle and ready tells the model who waits on whom
            const verdict = await summarizer.run( { force: true, idle: readiness.ready } )
            mark_dirty()
            return verdict?.cached ? `cached` : verdict ? `refreshed` : `failed`
        },

        /** Whether this thread stamps unread itself (it can read the transcript) */
        judges_unread: () => Boolean( run_python ),

        /** The monitor saw a turn finish (its unread stamp point): read the replies, then decide */
        turn_finished() {
            turns_finished++
            // An approval dialog reads idle while its launch turn is still open:
            // no flush (it would promote commentary to the final reply); nothing
            // read means unread, right for a dialog waiting on you
            const open = Boolean( last_turn?.reports_turns ) && [ `open`, `blocked` ].includes( last_turn.state )
            wake( { flush: !open, settle: { finished: turns_finished, started: turns_started } } )
        },

        /** The monitor saw a new turn start: an unsettled verdict is moot, replies start over */
        turn_started() {
            turns_started++
            close_moved()
            turn_replies = []
        },

        /** Whether a pending repeat item (the loop) will nudge an idle agent */
        has_repeat: () => !queue.paused && ( queue.items || [] ).some( item => item.trigger === `repeat` && item.state === `pending` ),

        /** A person typed or the web sent input: the queue is no longer "dry" */
        on_user_input() {
            dry = false
            close_moved()
            mark_dirty()
        },

        /** Babysit itself types a rule or a nudge: the safe-to-close verdict is out of date */
        on_rule_input() {
            close_moved()
            mark_dirty()
        },

        /** `babysit freeze` mark changed */
        on_frozen( mark ) {
            const was = frozen
            frozen = Boolean( mark )
            if( frozen !== was ) {
                close_moved()
                event( frozen ? `freeze` : `unfreeze`, frozen ? `Frozen` : `Unfrozen` )
                readiness = { ready: false, blocked: null }
                ready_since = null
                open_since = null
            }
        },

        event,

        /**
         * Fields the monitor publishes in state/<sid>.json.
         * @param {Object} [listing] - `{ unread }` from the bridge's tmux listing
         * @returns {Object}
         */
        state( { unread = false } = {} ) {
            const meta = read_thread_meta( thread_id, store )
            const ready = readiness.ready && !frozen
            return {
                // `babysit rename` writes the thread meta; follow it without a restart
                ...meta.name ? { name: String( meta.name ).replace( /[\u0000-\u001f\u007f-\u009f]/gu, `` ).slice( 0, 80 ) } : {},
                // Thread group (web multi-agent launch, `group` op): meta, so it survives restarts
                ...typeof meta.group === `string` && IDENTIFIER.test( meta.group ) ? { group: meta.group } : {},
                // The person's launch prompt: a group's "Add an agent" launches it again
                ...typeof meta.first_message === `string` && meta.first_message ? { first_message: meta.first_message } : {},
                ready,
                blocked: frozen ? null : readiness.blocked,
                needs: needs_of( { ready, blocked: readiness.blocked, question: Boolean( question ) && !frozen, ask: open_ask, stuck, unread, dry } ),
                question: frozen ? null : question,
                // Looping = anything that types on idle: a repeat item (--loop, web) or an
                // `on: idle` rule from any yaml layer. The `loop` modifier misses the latter
                loop: rules.some( rule => rule.on?.type === `idle` ) || ( queue.items || [] ).some( item => item.trigger === `repeat` ),
                queue: { paused: Boolean( queue.paused ), next_at: queue.paused ? null : next_due_at(), ...loop_timer(), items: queue.items || [] },
                summary: meta.summary || null,
                // The structured catch-up; old metas only have `summary`
                ...meta.where ? { where: meta.where } : {},
                // When the summary last changed; the stamp's fallback for paragraph-only summaries
                summary_at: meta.summary_at || null,
                ...reporter.latest ? { report: reporter.latest } : {},
                // Safe to close? null while busy or not checked yet
                close_check: close_checker.latest,
                ...preview ? { preview } : {},
                last_activity_at: [ last_entry_at, active_at && new Date( active_at ).toISOString() ].filter( Boolean ).sort().at( -1 ) || null,
                plan: meta.plan || [],
                plan_at: meta.plan_at || null,
                stats: {
                    tokens: meta.stats?.tokens || 0,
                    input_tokens: meta.stats?.input_tokens || 0,
                    output_tokens: meta.stats?.output_tokens || 0,
                    active_s: Math.round( ( meta.stats?.active_s || 0 ) + active_ms / 1_000 ),
                    idle_s: Math.round( ( meta.stats?.idle_s || 0 ) + idle_ms / 1_000 ),
                },
                versions: { babysit: pkg_version, protocol: PROTOCOL },
            }
        },

        /**
         * Session ending: last transcript read (flushing the final reply),
         * stats, the close event and one last publication.
         * @param {Object} [options] - `{ reason }`
         * @returns {Promise<void>}
         */
        async close( { reason = null } = {} ) {
            if( closed ) return
            await wake( { flush: true } )
            closed = true
            flush_stats()
            event( `close`, `Closed`, { reason } )
            publish( true )
        },

    }

}
