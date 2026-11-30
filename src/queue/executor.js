import { log } from '../utils/log.js'
import { mark_delivered, mark_sending, mutate_queue, read_queue } from '../threads/queue.js'
import { interruptible } from '../threads/readiness.js'

/**
 * Queue executor: picks the item a ready (or interruptible) thread should get
 * next and walks it through pending → sending → delivered.
 *
 *   1. first eligible one-off, in the person's order:
 *        idle  once ready for IDLE_SETTLE_S
 *        at    once due; busy=wait waits for ready, busy=interrupt types into
 *              work in progress but never into a dialog
 *   2. else the repeat item, once ready for the loop idle timeout
 *   3. else nothing: the monitor's idle rules get their turn
 */

// Ready this long before an idle item goes out: redraws settle, a person can grab the pane
export const IDLE_SETTLE_S = 5

/**
 * @param {Object} queue - Queue document
 * @param {Object} context
 * @param {Object} context.readiness - `{ ready, blocked }`
 * @param {number} context.ready_for_s - Seconds the thread has been ready
 * @param {number} context.loop_idle_s - Repeat item's idle timeout
 * @param {number} [context.now=Date.now()] - Epoch ms
 * @param {boolean} [context.frozen=false] - Frozen panes never take input
 * @returns {{ item: Object, interrupt: boolean }|null}
 */
export const select_queue_item = ( queue, { readiness, ready_for_s, loop_idle_s, now = Date.now(), frozen = false } ) => {

    if( !queue || queue.paused || frozen ) return null

    const settled = readiness.ready && ready_for_s >= IDLE_SETTLE_S
    const pending = ( queue.items || [] ).filter( item => item.state === `pending` )

    for( const item of pending ) {

        if( item.trigger === `idle` && settled ) return { item, interrupt: false }
        if( item.trigger !== `at` ) continue

        // A timed item that is not due yet blocks nothing behind it
        const due = Date.parse( item.at ) <= now
        if( !due ) continue
        if( item.busy === `interrupt` && !readiness.ready && interruptible( readiness ) ) return { item, interrupt: true }
        if( settled ) return { item, interrupt: false }

    }

    const repeat = pending.find( item => item.trigger === `repeat` )
    if( repeat && readiness.ready && ready_for_s >= loop_idle_s ) return { item: repeat, interrupt: false }

    return null

}

/**
 * Bind delivery to one thread.
 * @param {Object} options
 * @param {string} options.thread_id - Thread
 * @param {Function} options.send - async ( item ) => void; types the item into the pane
 * @param {Function} [options.on_delivered] - ( item ) => void; journal, asks
 * @param {Object} [options.store] - `{ root }` for the thread store (tests)
 * @param {Function} [options.now=Date.now] - Clock seam
 * @returns {{ read: Function, deliver: Function }}
 */
export const create_queue_executor = ( { thread_id, send, on_delivered = () => {}, store = {}, now = Date.now } ) => ( {

    read: () => read_queue( thread_id, store ),

    /**
     * Persist `sending` before any input, type, then persist delivery. A
     * failed send may have landed partly, so it becomes `uncertain`.
     * @param {Object} item - Selected pending item
     * @returns {Promise<boolean>} Whether the item went out
     */
    async deliver( item ) {

        try {
            mark_sending( thread_id, item.id, { ...store, now } )
        } catch ( error ) {
            // Edited, removed or taken by another writer since selection
            log.debug( `Queue item ${ item.id } not sent: ${ error.message }` )
            return false
        }

        try {
            await send( item )
        } catch ( error ) {
            log.warn( `Queue delivery failed for ${ thread_id }: ${ error.message }` )
            mutate_queue( thread_id, queue => {
                const found = queue.items.find( entry => entry.id === item.id )
                if( found?.state === `sending` ) found.state = `uncertain`
                return queue
            }, store )
            return false
        }

        mark_delivered( thread_id, item.id, store )
        try {
            await on_delivered( item )
        } catch ( error ) {
            log.debug( `Queue delivery bookkeeping failed: ${ error.message }` )
        }
        return true

    },

} )
