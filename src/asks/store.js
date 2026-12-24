import { createHash, randomUUID } from 'crypto'
import { join } from 'path'

import { ASKS_DIR } from '../utils/paths.js'
import { MAX_ASK_CHARACTERS } from '../web_bridge/protocol.js'
import { mutate_json_store, read_json_store } from '../web_host/json_store.js'
import { is_admin, owner_of } from '../users/store.js'

/**
 * Asks: notes an agent leaves for its person via `babysit ask`. Babysit's own
 * replacement for HUMAN.md, kept per repository so they outlive the session
 * that wrote them. Host-only; never mounted into containers.
 *
 *   asks/<repo_key>.json  { rev, repo, asks: [ask] }
 *   ask: { id, thread_id, babysit_id, agent, text, created_at, artifact_id?,
 *          status: open | resolved | dismissed, resolved_at?, response?,
 *          delivery?: { state: pending | queued | delivered | dropped, deliver: idle | now, gen?, thread_id?, claimed_at? } }
 *
 * `delivery.gen` fences claims: every claim bumps it and the queue item
 * carries the gen it was enqueued with (`ask_gen`). A thread types an answer
 * only while the ask still names it at that gen, so a copy left behind by a
 * reassignment racing claim repair is dropped instead of delivered twice.
 *
 * Responding records the answer and a pending delivery in one locked write.
 * A live monitor in the repo later claims the delivery into its thread queue,
 * so an answer given while no session runs waits for the next one. An
 * answer queued in a thread that went away returns to repo scope
 * (`release_claim`) after its item is pulled from that thread's queue; one a
 * person dropped from a queue is `dropped` and never redelivered.
 */

const MAX_CLOSED = 200

/**
 * Stable key for a repository path (the session's original workspace).
 * @param {string} workspace - Absolute path
 * @returns {string} 16-hex key
 */
export const repo_key_for = workspace => createHash( `sha256` ).update( String( workspace ) ).digest( `hex` ).slice( 0, 16 )

const asks_path = ( repo_key, root ) => join( root, `${ repo_key }.json` )
const empty = () => ( { asks: [] } )

/**
 * @param {string} repo_key - Repository key
 * @param {Object} [options]
 * @param {string} [options.root=ASKS_DIR] - Store root
 * @param {boolean} [options.strict=false] - Throw on an unreadable store instead of reading it as empty
 * @returns {Object} Ask document
 */
export const read_asks = ( repo_key, { root = ASKS_DIR, strict = false } = {} ) => read_json_store( asks_path( repo_key, root ), empty, { strict } )

const mutate_asks = ( repo_key, mutate, root ) => mutate_json_store( asks_path( repo_key, root ), document => {
    document.asks ||= []
    const next = mutate( document ) ?? document
    // Keep every open ask and undelivered answer; trim old closed ones
    const keep = next.asks.filter( ask => ask.status === `open` || [ `pending`, `queued` ].includes( ask.delivery?.state ) )
    const closed = next.asks.filter( ask => !keep.includes( ask ) ).slice( -MAX_CLOSED )
    // Same-millisecond asks keep the order they were added in (closed ones would jump ahead)
    const order = new Map( next.asks.map( ( ask, index ) => [ ask, index ] ) )
    next.asks = [ ...closed, ...keep ].sort( ( a, b ) => a.created_at.localeCompare( b.created_at ) || order.get( a ) - order.get( b ) )
    return next
}, { fallback: empty } )

/**
 * Record a new ask.
 * @param {Object} ask - `{ repo, thread_id, babysit_id, agent, text, artifact_id?, owner? }`
 *   `artifact_id`: the page published with `babysit artifact --ask` that answers it
 *   `owner`: the asking thread's owner (multi-user; missing = admin)
 * @param {Object} [options]
 * @param {string} [options.root=ASKS_DIR] - Store root
 * @param {Function} [options.now=Date.now] - Clock seam
 * @returns {Object} The stored ask
 */
export const add_ask = ( { repo, thread_id, babysit_id, agent, text, artifact_id, owner }, { root = ASKS_DIR, now = Date.now } = {} ) => {

    const clean = String( text ?? `` ).trim()
    if( !clean ) throw new Error( `Ask is empty` )
    if( clean.length > MAX_ASK_CHARACTERS ) throw new Error( `Ask is longer than ${ MAX_ASK_CHARACTERS } characters` )

    const ask = {
        id: randomUUID(), thread_id, babysit_id, agent, text: clean, created_at: new Date( now() ).toISOString(), status: `open`,
        ...artifact_id ? { artifact_id } : {},
        // The asking thread's owner; the admin's asks stay as before (missing = admin)
        ...!is_admin( owner ) ? { owner } : {},
    }
    mutate_asks( repo_key_for( repo ), document => {
        document.repo = repo
        document.asks.push( ask )
    }, root )

    return ask

}

const find_open = ( document, ask_id ) => {
    const ask = document.asks.find( entry => entry.id === ask_id )
    if( !ask ) throw new Error( `Ask not found` )
    if( ask.status !== `open` ) throw new Error( `Ask is already ${ ask.status }` )
    return ask
}

/**
 * Answer an ask: resolves it and records a pending delivery atomically.
 * @param {string} repo_key - Repository key
 * @param {string} ask_id - Ask
 * @param {string} text - The person's answer
 * @param {Object} [options]
 * @param {string} [options.deliver=`idle`] - `idle` (queued for next idle) or `now`
 * @param {string} [options.root=ASKS_DIR] - Store root
 * @param {Function} [options.now=Date.now] - Clock seam
 * @returns {Object} The updated ask
 */
export const respond_ask = ( repo_key, ask_id, text, { deliver = `idle`, root = ASKS_DIR, now = Date.now } = {} ) => {

    let updated = null
    mutate_asks( repo_key, document => {
        const ask = find_open( document, ask_id )
        ask.status = `resolved`
        ask.resolved_at = new Date( now() ).toISOString()
        ask.response = text
        ask.delivery = { state: `pending`, deliver }
        updated = ask
    }, root )

    return updated

}

/**
 * Dismiss an ask without answering.
 * @returns {Object} The updated ask
 */
export const dismiss_ask = ( repo_key, ask_id, { root = ASKS_DIR, now = Date.now } = {} ) => {

    let updated = null
    mutate_asks( repo_key, document => {
        const ask = find_open( document, ask_id )
        ask.status = `dismissed`
        ask.resolved_at = new Date( now() ).toISOString()
        updated = ask
    }, root )

    return updated

}

/**
 * Answer an ask again (an artifact page resubmitted): resolves it if it is
 * still open or was dismissed, and queues a fresh delivery unless one is
 * already on its way. The gen survives, so the next claim fences old copies.
 * @param {string} repo_key - Repository key
 * @param {string} ask_id - Ask
 * @param {string} text - The response
 * @param {Object} [options] - `{ deliver, root, now }`
 * @returns {Object|null} The updated ask, or null when it is gone
 */
export const redeliver_ask = ( repo_key, ask_id, text, { deliver = `idle`, root = ASKS_DIR, now = Date.now } = {} ) => {

    let updated = null
    mutate_asks( repo_key, document => {
        const ask = document.asks.find( entry => entry.id === ask_id )
        if( !ask ) return
        if( ask.status !== `resolved` ) ask.resolved_at = new Date( now() ).toISOString()
        ask.status = `resolved`
        ask.response = text
        if( ![ `pending`, `queued` ].includes( ask.delivery?.state ) ) ask.delivery = { state: `pending`, deliver, gen: ask.delivery?.gen || 0 }
        updated = ask
    }, root )

    return updated

}

/**
 * The text a delivered answer is typed as, so the agent knows what it answers.
 * @param {Object} ask - Resolved ask with a response
 * @returns {string} Message text
 */
export const delivery_text = ask => `This is a response to your note: ${ ask.text }\n\n${ ask.response }`

/**
 * Claim pending deliveries for one live thread. A thread takes its own
 * answers; answers whose asking thread is not live go to the first live
 * thread of the repo that asks (except page answers, which wait for theirs). The claim and the caller's enqueue are two
 * writes: the caller enqueues with the ask id as queue item id, so a crash
 * between them is repaired by `orphaned_claims` on the next start.
 * @param {string} repo_key - Repository key
 * @param {string} thread_id - Claiming thread
 * @param {Object} options
 * @param {Set<string>} options.live_threads - Threads with a live monitor in this repo
 * @param {string} [options.owner] - The claiming thread's owner (missing = admin)
 * @param {string} [options.root=ASKS_DIR] - Store root
 * @returns {Object[]} Claimed asks, to enqueue as `delivery_text( ask )`
 */
export const claim_deliveries = ( repo_key, thread_id, { live_threads, owner, root = ASKS_DIR, now = Date.now } ) => {

    let claimed = []
    mutate_asks( repo_key, document => {
        // A page's answers stay with the thread that published it: only it can
        // read them (`babysit artifact answers` is thread-scoped). It gets them
        // when it is resumed or woken.
        // Another thread takes an answer only for the same owner: one person's answer never
        // reaches another person's thread
        claimed = document.asks.filter( ask => ask.delivery?.state === `pending`
            && ( ask.thread_id === thread_id || !ask.artifact_id && !live_threads.has( ask.thread_id ) && owner_of( ask ) === owner_of( { owner } ) ) )
        for( const ask of claimed ) ask.delivery = { ...ask.delivery, state: `queued`, thread_id, gen: ( ask.delivery.gen || 0 ) + 1, claimed_at: new Date( now() ).toISOString() }
    }, root )

    return claimed

}

/**
 * Record that a claimed answer reached the agent (its queue item was delivered).
 * @returns {void}
 */
export const mark_ask_delivered = ( repo_key, ask_id, { root = ASKS_DIR } = {} ) => {
    mutate_asks( repo_key, document => {
        const ask = document.asks.find( entry => entry.id === ask_id )
        if( ask?.delivery ) ask.delivery.state = `delivered`
    }, root )
}

/**
 * Whether this thread may type an ask item now: the ask must still be queued
 * here at the gen the item was enqueued with. Anything else means another
 * claim superseded the item.
 * @param {Object} ask - Current ask document (or undefined)
 * @param {Object} item - Queue item `{ ask_gen }`
 * @param {string} thread_id - Delivering thread
 * @returns {boolean}
 */
export const claim_current = ( ask, item, thread_id ) => ask?.delivery?.state === `queued`
    && ask.delivery.thread_id === thread_id
    && ask.delivery.gen === item.ask_gen

/**
 * Record answers a person dropped from a thread's queue (the queue's
 * `dropped` tombstones), so no claim repair brings them back.
 * @param {string} repo_key - Repository key
 * @param {string} thread_id - Thread whose queue held them
 * @param {string[]} ask_ids - Dropped ask ids
 * @param {Object} [options] - `{ root }`
 * @returns {void}
 */
export const mark_asks_dropped = ( repo_key, thread_id, ask_ids = [], { root = ASKS_DIR } = {} ) => {
    const ids = new Set( ask_ids )
    if( !ids.size ) return
    const read = read_asks( repo_key, { root } ).asks
    if( !read.some( ask => ids.has( ask.id ) && ask.delivery?.state === `queued` && ask.delivery.thread_id === thread_id ) ) return
    mutate_asks( repo_key, document => {
        for( const ask of document.asks ) {
            if( ids.has( ask.id ) && ask.delivery?.state === `queued` && ask.delivery.thread_id === thread_id ) ask.delivery.state = `dropped`
        }
    }, root )
}

/**
 * Return a claimed answer to repo scope. Only after the caller pulled the
 * still-pending item out of the old thread's queue under that queue's lock,
 * so exactly one copy can exist at any moment.
 * @param {string} repo_key - Repository key
 * @param {string} ask_id - Ask
 * @param {string} from_thread - Thread the claim must still name
 * @param {Object} [options] - `{ root }`
 * @returns {boolean} Whether it went back to pending
 */
export const release_claim = ( repo_key, ask_id, from_thread, { root = ASKS_DIR } = {} ) => {
    let released = false
    mutate_asks( repo_key, document => {
        const ask = document.asks.find( entry => entry.id === ask_id )
        if( ask?.delivery?.state !== `queued` || ask.delivery.thread_id !== from_thread ) return
        // The gen survives the release: the next claim fences this one out
        ask.delivery = { state: `pending`, deliver: ask.delivery.deliver, gen: ask.delivery.gen || 0 }
        released = true
    }, root )
    return released
}

/**
 * Claims this thread holds whose queue item is gone without delivery (a crash
 * between claim and enqueue). The caller re-enqueues them.
 * @param {string} repo_key - Repository key
 * @param {string} thread_id - Thread
 * @param {Set<string>} queued_ids - Item ids currently in the thread's queue
 * @param {Object} [options]
 * @param {string} [options.root=ASKS_DIR] - Store root
 * @param {string[]} [options.dropped_ids=[]] - The queue's `dropped` tombstones: a person removed them
 * @returns {Object[]} Asks to re-enqueue
 */
export const orphaned_claims = ( repo_key, thread_id, queued_ids, { root = ASKS_DIR, dropped_ids = [] } = {} ) =>
    read_asks( repo_key, { root } ).asks.filter( ask => ask.delivery?.state === `queued`
        && ask.delivery.thread_id === thread_id
        && !queued_ids.has( ask.id )
        && !dropped_ids.includes( ask.id ) )
