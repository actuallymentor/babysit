import { randomUUID } from 'crypto'
import { join } from 'path'

import { mark_asks_dropped, read_asks } from '../asks/store.js'
import { ASKS_DIR, THREADS_DIR } from '../utils/paths.js'
import { CLOCK_SLACK_MS, MAX_LOOP_MOVE_MS, MAX_QUEUE_ITEMS, VOICE_MARK, validate_queue_item, validate_queue_op } from '../web_bridge/protocol.js'
import { mutate_json_store, read_json_store } from '../web_host/json_store.js'
import { read_thread_meta, thread_dir } from './journal.js'

/**
 * A thread's message queue. One document per thread, shared by the monitor
 * (delivery), the dispatcher (dormant threads), the CLI and asks.
 *
 *   { rev, seeded, paused, dropped?, items: [{ id, text, trigger, at?, busy, state, source, created_at, sent_at?, segment?, idle_s?, run_now?, next_at?, meta? }] }
 *
 * A repeat item may carry its own `idle_s` (else the launch's loop timeout);
 * `run_now` (the web's Run now, op `run_loop`) lets it go at the next settled
 * idle, once; a pause, new text or a new trigger cancels it. `next_at` (op
 * `move_loop`) moves its next run to a time: it goes then, or at the first
 * settled idle after, once; then the usual wait again. Run now, new text or a
 * new trigger cancels it; a pause only holds it.
 *
 * States: pending → sending (persisted before typing) → removed on delivery
 * (repeat items return to pending). A LOOP.md / yaml text with `===` steps
 * goes out one step per delivery: `segment` is the next step's index and the
 * item stays pending until its last step. `dropped` lists ask ids a person
 * removed: `edit_queue` marks those asks dropped in the ask store right away,
 * the tombstones only cover a crash in between. A `sending` item found after a restart
 * becomes `uncertain`: the person decides between resend and drop, because
 * replaying input that may already have landed is worse than asking.
 */

// `thread`: another thread's `babysit threads send` (meta.from_thread names it)
export const QUEUE_SOURCES = [ `web`, `cli`, `yaml`, `loop`, `ask`, `thread` ]

const empty_queue = () => ( { seeded: false, paused: false, items: [] } )

// Tombstones of answers already dropped in the ask store (newest kept);
// one whose ask is not terminal yet is never evicted
const MAX_DROPPED = 50

const remember_dropped = ( queue, items ) => {
    const ids = items.filter( item => item.source === `ask` ).map( item => item.id )
    if( ids.length ) queue.dropped = [ ...queue.dropped || [], ...ids ]
}
const queue_path = ( thread_id, root ) => join( thread_dir( thread_id, root ), `queue.json` )

/**
 * @param {string} thread_id - Thread
 * @param {Object} [options]
 * @param {string} [options.root=THREADS_DIR] - Store root
 * @param {boolean} [options.strict=false] - Throw on an unreadable store instead of reading it as empty
 * @returns {Object} Queue document
 */
export const read_queue = ( thread_id, { root = THREADS_DIR, strict = false } = {} ) => read_json_store( queue_path( thread_id, root ), empty_queue, { strict } )

/**
 * Mutate a queue under its lock.
 * @param {string} thread_id - Thread
 * @param {Function} mutate - (queue) => queue | undefined
 * @param {Object} [options]
 * @param {string} [options.root=THREADS_DIR] - Store root
 * @returns {Object} Written queue
 */
export const mutate_queue = ( thread_id, mutate, { root = THREADS_DIR } = {} ) =>
    mutate_json_store( queue_path( thread_id, root ), mutate, { fallback: empty_queue } )

const find_index = ( queue, item_id ) => {
    const index = queue.items.findIndex( item => item.id === item_id )
    if( index === -1 ) throw new Error( `Queue item not found` )
    return index
}

/**
 * Build a host-side item from a submitted one.
 * @param {Object} item - Validated `{ id?, text, trigger, at?, busy?, idle_s?, meta? }` (meta: host-side only)
 * @param {string} source - One of QUEUE_SOURCES
 * @param {Function} [now=Date.now] - Clock seam
 * @returns {Object} Stored item
 */
export const new_queue_item = ( item, source, now = Date.now ) => ( {
    id: item.id || randomUUID(),
    text: item.text,
    trigger: item.trigger || `idle`,
    ...item.at ? { at: item.at } : {},
    ...item.trigger === `repeat` && item.idle_s ? { idle_s: item.idle_s } : {},
    busy: item.busy || `wait`,
    state: `pending`,
    source,
    created_at: new Date( now() ).toISOString(),
    ...item.meta ? { meta: item.meta } : {},
} )

/**
 * Apply one validated operation to a queue document (pure apart from the clock).
 * @param {Object} queue - Queue document (mutated)
 * @param {Object} body - Operation, see protocol.validate_queue_op
 * @param {Object} [options]
 * @param {string} [options.source=`web`] - Source recorded on added items
 * @param {Function} [options.now=Date.now] - Clock seam
 * @returns {Object} The queue
 */
export const apply_queue_op = ( queue, body, { source = `web`, now = Date.now } = {} ) => {

    validate_queue_op( body )
    queue.items ||= []

    switch ( body.op ) {

    case `add`: {
        if( body.item.idle_s && body.item.trigger !== `repeat` ) throw new Error( `Only the loop has its own wait` )
        if( queue.items.length >= MAX_QUEUE_ITEMS ) throw new Error( `Queue is full` )
        if( queue.items.some( item => item.id === body.item.id ) ) throw new Error( `Queue item already exists` )
        if( body.item.trigger === `repeat` && queue.items.some( item => item.trigger === `repeat` ) ) throw new Error( `A thread has one repeating item; edit it instead` )
        queue.items.push( new_queue_item( body.item, source, now ) )
        break
    }

    case `update`: {
        const index = find_index( queue, body.item.id )
        const current = queue.items[ index ]
        if( current.state === `sending` ) throw new Error( `That item is being sent` )
        const { id, ...fields } = body.item
        const next = { ...current, ...fields }
        if( next.trigger !== `at` ) delete next.at
        if( next.idle_s && next.trigger !== `repeat` ) throw new Error( `Only the loop has its own wait` )
        // null resets the loop's wait to the launch default
        if( !next.idle_s ) delete next.idle_s
        // New words or a new trigger is a new plan: a pending Run now or moved time is off,
        // and new steps start again from the first (a new wait keeps all three)
        if( fields.text !== undefined || fields.trigger !== undefined ) {
            delete next.run_now
            delete next.next_at
            delete next.segment
        }
        validate_queue_item( { id, text: next.text, trigger: next.trigger, ...next.at ? { at: next.at } : {}, busy: next.busy, ...next.idle_s ? { idle_s: next.idle_s } : {} } )
        if( next.trigger === `repeat` && queue.items.some( ( item, i ) => i !== index && item.trigger === `repeat` ) ) throw new Error( `A thread has one repeating item; edit it instead` )
        queue.items[ index ] = next
        break
    }

    case `remove`: {
        const index = find_index( queue, body.item_id )
        if( queue.items[ index ].state === `sending` ) throw new Error( `That item is being sent` )
        remember_dropped( queue, queue.items.splice( index, 1 ) )
        break
    }

    case `move`: {
        const index = find_index( queue, body.item_id )
        const [ item ] = queue.items.splice( index, 1 )
        queue.items.splice( Math.min( body.to, queue.items.length ), 0, item )
        break
    }

    // Run the loop at the next settled idle instead of after its wait
    case `run_loop`: {
        const item = queue.items[ find_index( queue, body.item_id ) ]
        if( item.trigger !== `repeat` ) throw new Error( `Only the loop can run now` )
        if( item.state !== `pending` ) throw new Error( `The loop is already being sent` )
        if( queue.paused ) throw new Error( `The queue is paused; resume it first` )
        item.run_now = true
        // Now beats a moved time
        delete item.next_at
        break
    }

    // The loop's next run at a chosen time, or (null) back to its usual wait
    case `move_loop`: {
        const item = queue.items.find( entry => entry.trigger === `repeat` )
        if( !item ) throw new Error( `This thread has no loop` )
        if( item.state === `uncertain` ) throw new Error( `Resend or drop the loop's last send first` )
        if( item.state !== `pending` ) throw new Error( `The loop is already being sent` )
        if( body.at === null ) {
            delete item.next_at
            break
        }
        const at = Date.parse( body.at )
        // A minute of slack either way for clock drift between browser and host
        if( at < now() - CLOCK_SLACK_MS ) throw new Error( `That time has passed` )
        if( at > now() + MAX_LOOP_MOVE_MS + CLOCK_SLACK_MS ) throw new Error( `Move it at most a week ahead` )
        item.next_at = new Date( at ).toISOString()
        delete item.run_now
        break
    }

    // A pause cancels a pending Run now: resuming must not type at once
    case `pause`:
        queue.paused = true
        queue.items.forEach( item => delete item.run_now )
        break
    case `resume`: queue.paused = false; break
    case `clear`:
        remember_dropped( queue, queue.items.filter( item => item.state !== `sending` ) )
        queue.items = queue.items.filter( item => item.state === `sending` )
        break

    case `ack_uncertain`: {
        const index = find_index( queue, body.item_id )
        if( queue.items[ index ].state !== `uncertain` ) throw new Error( `That item is not waiting for a decision` )
        if( body.resolution === `drop` ) remember_dropped( queue, queue.items.splice( index, 1 ) )
        else queue.items[ index ].state = `pending`
        break
    }

    }

    return queue

}

/**
 * Record a person's queue removals in the ask store, then trim tombstones
 * whose asks are settled. Every edit path (monitor, dispatcher, CLI) calls
 * this right after its queue write; the next monitor start repeats it, so a
 * crash in between loses nothing.
 * @param {string} thread_id - Thread
 * @param {Object} [options]
 * @param {string} [options.repo_key] - Repository key (default: the thread meta's)
 * @param {string} [options.root=THREADS_DIR] - Thread store root
 * @param {string} [options.asks_root=ASKS_DIR] - Ask store root
 * @returns {void}
 */
export const settle_dropped_asks = ( thread_id, { repo_key, root = THREADS_DIR, asks_root = ASKS_DIR } = {} ) => {

    const dropped = read_queue( thread_id, { root } ).dropped || []
    if( !dropped.length ) return
    repo_key ||= read_thread_meta( thread_id, { root } ).repo_key
    if( !repo_key ) return

    mark_asks_dropped( repo_key, thread_id, dropped, { root: asks_root } )
    if( dropped.length <= MAX_DROPPED ) return

    // Only a tombstone whose ask still waits on this thread holds its place
    const waiting = new Set( read_asks( repo_key, { root: asks_root } ).asks
        .filter( ask => [ `pending`, `queued` ].includes( ask.delivery?.state ) )
        .map( ask => ask.id ) )
    mutate_queue( thread_id, queue => {
        const ids = queue.dropped || []
        const settled = ids.filter( id => !waiting.has( id ) )
        const keep = new Set( [ ...ids.filter( id => waiting.has( id ) ), ...settled.slice( -MAX_DROPPED ) ] )
        queue.dropped = ids.filter( id => keep.has( id ) )
        return queue
    }, { root } )

}

/**
 * Apply one person's queue operation and settle any answers it dropped:
 * the one mutation path for monitor, dispatcher and CLI edits.
 * @param {string} thread_id - Thread
 * @param {Object} body - Operation, see protocol.validate_queue_op
 * @param {Object} [options]
 * @param {string} [options.source=`web`] - Source recorded on added items
 * @param {Function} [options.now=Date.now] - Clock seam
 * @param {string} [options.repo_key] - Repository key (default: the thread meta's)
 * @param {string} [options.root=THREADS_DIR] - Thread store root
 * @param {string} [options.asks_root=ASKS_DIR] - Ask store root
 * @returns {Object} Written queue
 */
export const edit_queue = ( thread_id, body, { source = `web`, now = Date.now, repo_key, root = THREADS_DIR, asks_root = ASKS_DIR } = {} ) => {
    const written = mutate_queue( thread_id, queue => apply_queue_op( queue, body, { source, now } ), { root } )
    if( [ `remove`, `clear`, `ack_uncertain` ].includes( body.op ) ) settle_dropped_asks( thread_id, { repo_key, root, asks_root } )
    return written
}

/**
 * Seed a thread's queue once, on its first launch. Successor launches inherit
 * the stored queue untouched, so a removed loop item stays removed.
 * @param {string} thread_id - Thread
 * @param {Object[]} items - `{ text, trigger, at?, busy? }` from YAML / --loop
 * @param {Object} [options]
 * @param {string} [options.root=THREADS_DIR] - Store root
 * @param {Function} [options.now=Date.now] - Clock seam
 * @returns {Object} Written queue
 */
export const seed_queue = ( thread_id, items, { root = THREADS_DIR, now = Date.now } = {} ) => mutate_queue( thread_id, queue => {
    if( queue.seeded ) return queue
    for( const item of items ) {
        const source = item.source || ( item.trigger === `repeat` ? `loop` : `yaml` )
        queue.items.push( new_queue_item( item, source, now ) )
    }
    queue.seeded = true
    return queue
}, { root } )

/**
 * Whether a paused queue holds this item. All but a voice message sent with Send: it
 * passes through the queue to get here, but a typed Send never waits for a paused queue.
 */
export const held_by_pause = ( queue, item ) => Boolean( queue.paused ) && !( item.busy === `now` && VOICE_MARK.test( item.text ) )

/**
 * Claim an item for typing, before any input reaches the pane. Under the
 * lock the queue is judged again (pause, edits, eligibility), and the item
 * returned is the stored one: the caller types exactly this snapshot.
 * @param {string} thread_id - Thread
 * @param {string} item_id - Selected item
 * @param {Object} [options]
 * @param {Function} [options.eligible] - ( queue, item ) => whether it may still go out
 * @param {string} [options.root=THREADS_DIR] - Store root
 * @param {Function} [options.now=Date.now] - Clock seam
 * @returns {Object} The claimed item (a copy)
 */
export const mark_sending = ( thread_id, item_id, { eligible = () => true, root = THREADS_DIR, now = Date.now } = {} ) => {

    let claimed = null
    mutate_queue( thread_id, queue => {
        const item = queue.items[ find_index( queue, item_id ) ]
        if( item.state !== `pending` ) throw new Error( `Queue item is not pending` )
        if( held_by_pause( queue, item ) ) throw new Error( `Queue is paused` )
        if( !eligible( queue, item ) ) throw new Error( `Queue item is no longer due` )
        item.state = `sending`
        item.sent_at = new Date( now() ).toISOString()
        claimed = { ...item }
        return queue
    }, { root } )

    return claimed

}

/**
 * Record a delivered step. The last step finishes the item: one-shot items
 * leave, the repeat item re-arms at its first step. Earlier steps return the
 * item to pending at its next step, so each one waits for readiness again.
 * @param {string} thread_id - Thread
 * @param {string} item_id - Item
 * @param {Object} [options]
 * @param {number} [options.segments=1] - Steps the item's text has
 * @param {string} [options.root=THREADS_DIR] - Store root
 * @returns {boolean} Whether the item is finished
 */
export const mark_delivered = ( thread_id, item_id, { segments = 1, root = THREADS_DIR } = {} ) => {

    let finished = true
    mutate_queue( thread_id, queue => {
        const index = queue.items.findIndex( item => item.id === item_id )
        if( index === -1 ) return queue
        const item = queue.items[ index ]
        // Run now is spent on the step it sends. A moved time only on the first
        // step it held back, once due: a move between === steps (or one that lands
        // while a send is under way) waits for the next cycle's first step
        delete item.run_now
        if( !item.segment && Date.parse( item.next_at ) <= Date.now() ) delete item.next_at
        const next = ( item.segment || 0 ) + 1
        finished = next >= segments
        if( !finished ) Object.assign( item, { state: `pending`, segment: next } )
        else if( item.trigger === `repeat` ) {
            item.state = `pending`
            delete item.segment
        } else queue.items.splice( index, 1 )
        return queue
    }, { root } )

    return finished

}

/**
 * After a monitor (re)start: anything left `sending` may or may not have landed.
 * @returns {Object} Written queue
 */
export const settle_after_restart = ( thread_id, { root = THREADS_DIR } = {} ) => mutate_queue( thread_id, queue => {
    for( const item of queue.items ) if( item.state === `sending` ) item.state = `uncertain`
    return queue
}, { root } )
