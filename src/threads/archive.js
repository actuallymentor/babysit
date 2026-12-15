import { existsSync, readdirSync } from 'fs'

import { THREADS_DIR } from '../utils/paths.js'
import { IDENTIFIER } from '../web_bridge/protocol.js'
import { read_thread_meta, update_thread_meta } from './journal.js'
import { apply_queue_op, mutate_queue, read_queue } from './queue.js'

/**
 * Archive = close + keep. The thread meta carries `archived: { at, wake_at }`
 * while a thread is put away: its launch records keep `archived_at` (so clone
 * prune protects the family), its queue is paused, and the clone, transcript,
 * queue, pins and labels stay. A wake un-archives and resumes it; `wake_at`
 * schedules that for later and the dispatcher's tick runs it once.
 */

/**
 * The archive mark of a thread, or null.
 * @param {string} thread_id - Thread
 * @param {Object} [options] - `{ root }`
 * @returns {{ at: string, wake_at: string|null }|null}
 */
export const read_archived = ( thread_id, { root = THREADS_DIR } = {} ) => {
    const { archived } = read_thread_meta( thread_id, { root } )
    return archived?.at ? { at: archived.at, wake_at: archived.wake_at || null } : null
}

/**
 * Put a thread away: pause its queue (remembering whether this did it) and
 * mark the meta. Keeps an existing schedule if it was archived already.
 * @param {string} thread_id - Thread
 * @param {Object} [options] - `{ root, now }`
 * @returns {Object} Written meta
 */
export const archive_thread = ( thread_id, { root = THREADS_DIR, now = Date.now } = {} ) => {
    // Mark first, pause second: a crash in between leaves a mark that knows
    // it owns the pause, never a pause nobody will lift
    const paused_already = read_queue( thread_id, { root } ).paused === true
    const written = update_thread_meta( thread_id, meta => ( {
        ...meta,
        archived: {
            at: new Date( now() ).toISOString(),
            wake_at: meta.archived?.wake_at || null,
            // Un-archiving restores what the person had: only a pause archive made is lifted
            queue_paused: !paused_already || meta.archived?.queue_paused === true,
        },
    } ), { root } )
    // The same pause the queue op does: it also cancels a pending Run now.
    // A moved loop time is for now, not for whenever it wakes: back to the usual wait
    mutate_queue( thread_id, queue => {
        apply_queue_op( queue, { op: `pause` } )
        queue.items?.forEach( item => delete item.next_at )
        return queue
    }, { root } )
    return written
}

/**
 * Take a thread out of the archive (it shows in History again).
 * @param {string} thread_id - Thread
 * @param {Object} [options]
 * @param {string} [options.root=THREADS_DIR] - Store root
 * @param {boolean} [options.resume_queue=false] - Un-pause the queue whatever paused it (wake)
 * @returns {boolean} Whether it was archived
 */
export const unarchive_thread = ( thread_id, { root = THREADS_DIR, resume_queue = false } = {} ) => {
    let previous = null
    update_thread_meta( thread_id, meta => {
        previous = meta.archived || null
        const rest = { ...meta }
        delete rest.archived
        return rest
    }, { root } )
    if( resume_queue || previous?.queue_paused ) mutate_queue( thread_id, queue => ( { ...queue, paused: false } ), { root } )
    return Boolean( previous )
}

/**
 * Schedule (or clear, with null) an archived thread's wake.
 * @param {string} thread_id - Thread
 * @param {string|null} wake_at - ISO time or null
 * @param {Object} [options] - `{ root }`
 * @returns {boolean} False when the thread is not archived (nothing written)
 */
export const schedule_wake = ( thread_id, wake_at, { root = THREADS_DIR } = {} ) => {
    let archived = false
    update_thread_meta( thread_id, meta => {
        archived = Boolean( meta.archived?.at )
        if( !archived ) return meta
        return { ...meta, archived: { ...meta.archived, wake_at: wake_at ? new Date( Date.parse( wake_at ) ).toISOString() : null } }
    }, { root } )
    return archived
}

/**
 * Archived threads whose wake time has come. Each is claimed under the meta
 * lock: `wake_at` is cleared and `woke_at` stamped BEFORE anything launches,
 * so a crash mid-wake never wakes it twice (fail closed: it stays archived
 * and the person wakes it by hand).
 * @param {Object} [options] - `{ root, now, limit }`; limit = free dispatcher slots
 * @returns {string[]} Thread ids claimed for waking
 */
export const claim_due_wakes = ( { root = THREADS_DIR, now = Date.now, limit = Infinity } = {} ) => {

    if( !existsSync( root ) ) return []

    const due = readdirSync( root ).filter( id => IDENTIFIER.test( id ) ).filter( thread_id => {
        const wake_at = Date.parse( read_archived( thread_id, { root } )?.wake_at || `` )
        return Number.isFinite( wake_at ) && wake_at <= now()
    } )

    // Claim only what can launch now; the rest stay scheduled for the next scan
    let taken = 0
    return due.filter( thread_id => {
        if( taken >= limit ) return false
        let claimed = false
        update_thread_meta( thread_id, meta => {
            const wake_at = Date.parse( meta.archived?.wake_at || `` )
            if( !Number.isFinite( wake_at ) || wake_at > now() ) return meta
            claimed = true
            return { ...meta, archived: { ...meta.archived, wake_at: null, woke_at: new Date( now() ).toISOString() } }
        }, { root } )
        if( claimed ) taken += 1
        return claimed
    } )

}
