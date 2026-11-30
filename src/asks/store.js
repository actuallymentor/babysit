import { createHash, randomUUID } from 'crypto'
import { join } from 'path'

import { ASKS_DIR } from '../utils/paths.js'
import { MAX_ASK_CHARACTERS } from '../web_bridge/protocol.js'
import { mutate_json_store, read_json_store } from '../web_host/json_store.js'

/**
 * Asks: notes an agent leaves for its person via `babysit ask`. Babysit's own
 * replacement for HUMAN.md, kept per repository so they outlive the session
 * that wrote them. Host-only; never mounted into containers.
 *
 *   asks/<repo_key>.json  { rev, repo, asks: [ask] }
 *   ask: { id, thread_id, babysit_id, agent, text, created_at,
 *          status: open | resolved | dismissed, resolved_at?, response?,
 *          delivery?: { state: pending | queued | delivered, deliver: idle | now, thread_id? } }
 *
 * Responding records the answer and a pending delivery in one locked write.
 * A live monitor in the repo later claims the delivery into its thread queue,
 * so an answer given while no session runs waits for the next one.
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
 * @returns {Object} Ask document
 */
export const read_asks = ( repo_key, { root = ASKS_DIR } = {} ) => read_json_store( asks_path( repo_key, root ), empty )

const mutate_asks = ( repo_key, mutate, root ) => mutate_json_store( asks_path( repo_key, root ), document => {
    document.asks ||= []
    const next = mutate( document ) ?? document
    // Keep every open ask and undelivered answer; trim old closed ones
    const keep = next.asks.filter( ask => ask.status === `open` || [ `pending`, `queued` ].includes( ask.delivery?.state ) )
    const closed = next.asks.filter( ask => !keep.includes( ask ) ).slice( -MAX_CLOSED )
    next.asks = [ ...closed, ...keep ].sort( ( a, b ) => a.created_at.localeCompare( b.created_at ) )
    return next
}, { fallback: empty } )

/**
 * Record a new ask.
 * @param {Object} ask - `{ repo, thread_id, babysit_id, agent, text }`
 * @param {Object} [options]
 * @param {string} [options.root=ASKS_DIR] - Store root
 * @param {Function} [options.now=Date.now] - Clock seam
 * @returns {Object} The stored ask
 */
export const add_ask = ( { repo, thread_id, babysit_id, agent, text }, { root = ASKS_DIR, now = Date.now } = {} ) => {

    const clean = String( text ?? `` ).trim()
    if( !clean ) throw new Error( `Ask is empty` )
    if( clean.length > MAX_ASK_CHARACTERS ) throw new Error( `Ask is longer than ${ MAX_ASK_CHARACTERS } characters` )

    const ask = { id: randomUUID(), thread_id, babysit_id, agent, text: clean, created_at: new Date( now() ).toISOString(), status: `open` }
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
 * The text a delivered answer is typed as, so the agent knows what it answers.
 * @param {Object} ask - Resolved ask with a response
 * @returns {string} Message text
 */
export const delivery_text = ask => `This is a response to your note: ${ ask.text }\n\n${ ask.response }`

/**
 * Claim pending deliveries for one live thread. A thread takes its own
 * answers; answers whose asking thread is not live go to the first live
 * thread of the repo that asks. The claim and the caller's enqueue are two
 * writes: the caller enqueues with the ask id as queue item id, so a crash
 * between them is repaired by `orphaned_claims` on the next start.
 * @param {string} repo_key - Repository key
 * @param {string} thread_id - Claiming thread
 * @param {Object} options
 * @param {Set<string>} options.live_threads - Threads with a live monitor in this repo
 * @param {string} [options.root=ASKS_DIR] - Store root
 * @returns {Object[]} Claimed asks, to enqueue as `delivery_text( ask )`
 */
export const claim_deliveries = ( repo_key, thread_id, { live_threads, root = ASKS_DIR } ) => {

    let claimed = []
    mutate_asks( repo_key, document => {
        claimed = document.asks.filter( ask => ask.delivery?.state === `pending`
            && ( ask.thread_id === thread_id || !live_threads.has( ask.thread_id ) ) )
        for( const ask of claimed ) ask.delivery = { ...ask.delivery, state: `queued`, thread_id }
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
 * Claims this thread holds whose queue item is gone without delivery (a crash
 * between claim and enqueue). The caller re-enqueues them.
 * @param {string} repo_key - Repository key
 * @param {string} thread_id - Thread
 * @param {Set<string>} queued_ids - Item ids currently in the thread's queue
 * @param {Object} [options]
 * @param {string} [options.root=ASKS_DIR] - Store root
 * @returns {Object[]} Asks to re-enqueue
 */
export const orphaned_claims = ( repo_key, thread_id, queued_ids, { root = ASKS_DIR } = {} ) =>
    read_asks( repo_key, { root } ).asks.filter( ask => ask.delivery?.state === `queued`
        && ask.delivery.thread_id === thread_id
        && !queued_ids.has( ask.id ) )
