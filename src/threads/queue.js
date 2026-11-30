import { randomUUID } from 'crypto'
import { join } from 'path'

import { THREADS_DIR } from '../utils/paths.js'
import { MAX_QUEUE_ITEMS, validate_queue_item, validate_queue_op } from '../web_bridge/protocol.js'
import { mutate_json_store, read_json_store } from '../web_host/json_store.js'
import { thread_dir } from './journal.js'

/**
 * A thread's message queue. One document per thread, shared by the monitor
 * (delivery), the dispatcher (dormant threads), the CLI and asks.
 *
 *   { rev, seeded, paused, items: [{ id, text, trigger, at?, busy, state, source, created_at, sent_at? }] }
 *
 * States: pending → sending (persisted before typing) → removed on delivery
 * (repeat items return to pending). A `sending` item found after a restart
 * becomes `uncertain`: the person decides between resend and drop, because
 * replaying input that may already have landed is worse than asking.
 */

export const QUEUE_SOURCES = [ `web`, `cli`, `yaml`, `loop`, `ask` ]

const empty_queue = () => ( { seeded: false, paused: false, items: [] } )
const queue_path = ( thread_id, root ) => join( thread_dir( thread_id, root ), `queue.json` )

/**
 * @param {string} thread_id - Thread
 * @param {Object} [options]
 * @param {string} [options.root=THREADS_DIR] - Store root
 * @returns {Object} Queue document
 */
export const read_queue = ( thread_id, { root = THREADS_DIR } = {} ) => read_json_store( queue_path( thread_id, root ), empty_queue )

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
 * @param {Object} item - Validated `{ id?, text, trigger, at?, busy? }`
 * @param {string} source - One of QUEUE_SOURCES
 * @param {Function} [now=Date.now] - Clock seam
 * @returns {Object} Stored item
 */
export const new_queue_item = ( item, source, now = Date.now ) => ( {
    id: item.id || randomUUID(),
    text: item.text,
    trigger: item.trigger || `idle`,
    ...item.at ? { at: item.at } : {},
    busy: item.busy || `wait`,
    state: `pending`,
    source,
    created_at: new Date( now() ).toISOString(),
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
        validate_queue_item( { id, text: next.text, trigger: next.trigger, ...next.at ? { at: next.at } : {}, busy: next.busy } )
        if( next.trigger === `repeat` && queue.items.some( ( item, i ) => i !== index && item.trigger === `repeat` ) ) throw new Error( `A thread has one repeating item; edit it instead` )
        queue.items[ index ] = next
        break
    }

    case `remove`: {
        const index = find_index( queue, body.item_id )
        if( queue.items[ index ].state === `sending` ) throw new Error( `That item is being sent` )
        queue.items.splice( index, 1 )
        break
    }

    case `move`: {
        const index = find_index( queue, body.item_id )
        const [ item ] = queue.items.splice( index, 1 )
        queue.items.splice( Math.min( body.to, queue.items.length ), 0, item )
        break
    }

    case `pause`: queue.paused = true; break
    case `resume`: queue.paused = false; break
    case `clear`: queue.items = queue.items.filter( item => item.state === `sending` ); break

    case `ack_uncertain`: {
        const index = find_index( queue, body.item_id )
        if( queue.items[ index ].state !== `uncertain` ) throw new Error( `That item is not waiting for a decision` )
        if( body.resolution === `drop` ) queue.items.splice( index, 1 )
        else queue.items[ index ].state = `pending`
        break
    }

    }

    return queue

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
 * Mark an item as being typed, before any input reaches the pane.
 * @returns {Object} Written queue
 */
export const mark_sending = ( thread_id, item_id, { root = THREADS_DIR, now = Date.now } = {} ) => mutate_queue( thread_id, queue => {
    const item = queue.items[ find_index( queue, item_id ) ]
    if( item.state !== `pending` ) throw new Error( `Queue item is not pending` )
    item.state = `sending`
    item.sent_at = new Date( now() ).toISOString()
    return queue
}, { root } )

/**
 * Record a delivered item: one-shot items leave, the repeat item re-arms.
 * @returns {Object} Written queue
 */
export const mark_delivered = ( thread_id, item_id, { root = THREADS_DIR } = {} ) => mutate_queue( thread_id, queue => {
    const index = queue.items.findIndex( item => item.id === item_id )
    if( index === -1 ) return queue
    if( queue.items[ index ].trigger === `repeat` ) queue.items[ index ].state = `pending`
    else queue.items.splice( index, 1 )
    return queue
}, { root } )

/**
 * After a monitor (re)start: anything left `sending` may or may not have landed.
 * @returns {Object} Written queue
 */
export const settle_after_restart = ( thread_id, { root = THREADS_DIR } = {} ) => mutate_queue( thread_id, queue => {
    for( const item of queue.items ) if( item.state === `sending` ) item.state = `uncertain`
    return queue
}, { root } )
