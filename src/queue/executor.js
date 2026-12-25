import { log } from '../utils/log.js'
import { held_by_pause, mark_delivered, mark_sending, mutate_queue, read_queue } from '../threads/queue.js'
import { forceable, interruptible } from '../threads/readiness.js'
import { CLOCK_SLACK_MS, MAX_LOOP_MOVE_MS } from '../web_bridge/protocol.js'

/**
 * Queue executor: picks the item a ready (or interruptible) thread should get
 * next and walks it through pending → sending → delivered.
 *
 *   1. first eligible one-off, in the person's order:
 *        idle  once ready for IDLE_SETTLE_S; a message (MESSAGE_SOURCES) also
 *              while background work outlives the turn (readiness.turn_over)
 *        at    once due; busy=wait waits like idle, busy=interrupt types into
 *              work in progress but never into a dialog; busy=now (a
 *              person's Send now) also skips the settle and unreadable
 *              screens, still never a dialog, login or limit
 *      a message may pass a scripted step still waiting on background work
 *   2. else the repeat item, once ready for repeat_wait_s: the settle for a
 *        later === step or after a Run now, else its own idle_s or the loop
 *        idle timeout. A moved loop (next_at) goes once that time has come
 *        and it is settled, whatever its wait
 *   3. else nothing: the monitor's idle rules get their turn
 */

// Ready this long before an idle item goes out: redraws settle, a person can grab the pane
export const IDLE_SETTLE_S = 5

// Someone is waiting for the agent to read these, so a background shell or subagent
// doesn't hold them: a watcher can run for days, or wait on this very message.
// yaml and loop items are scripted steps: they follow finished work
const MESSAGE_SOURCES = new Set( [ `web`, `cli`, `ask`, `thread` ] )

/**
 * Seconds of readiness before the repeat item goes: the settle for a later
 * === step or after a Run now, else its own idle_s, else the launch's loop
 * timeout. The one rule both delivery and the web countdown follow.
 * @param {Object} repeat - The repeat item
 * @param {number} loop_idle_s - Launch default
 * @returns {number}
 */
export const repeat_wait_s = ( repeat, loop_idle_s ) => repeat.run_now || repeat.segment ? IDLE_SETTLE_S
    // A hand-edited store may hold junk: only a whole number of seconds counts
    : Number.isInteger( repeat.idle_s ) && repeat.idle_s > 0 ? repeat.idle_s : loop_idle_s

/**
 * When a moved loop runs next (`move_loop`), or null when it keeps its wait.
 * A later === step keeps its settle (the move applies from the first step);
 * a hand-edited time far past the op's reach counts as junk (twice the reach,
 * so a host clock stepping back never voids a move the op accepted).
 * @param {Object} repeat - The repeat item
 * @param {number} [now=Date.now()] - Epoch ms
 * @returns {number|null} Epoch ms
 */
export const moved_to = ( repeat, now = Date.now() ) => {
    const at = Date.parse( repeat?.next_at )
    if( !Number.isFinite( at ) || repeat.segment || at > now + 2 * MAX_LOOP_MOVE_MS + CLOCK_SLACK_MS ) return null
    return at
}

/**
 * @param {Object} queue - Queue document
 * @param {Object} context
 * @param {Object} context.readiness - `{ ready, blocked, turn_over? }`
 * @param {number} context.ready_for_s - Seconds the thread has been ready
 * @param {number} [context.open_for_s=ready_for_s] - Seconds it has been ready or turn_over
 * @param {number} context.loop_idle_s - Repeat item's idle timeout (its own idle_s wins)
 * @param {number} [context.now=Date.now()] - Epoch ms
 * @param {boolean} [context.frozen=false] - Frozen panes never take input
 * @returns {{ item: Object, interrupt: boolean }|null}
 */
export const select_queue_item = ( queue, { readiness, ready_for_s, open_for_s = ready_for_s, loop_idle_s, now = Date.now(), frozen = false } ) => {

    if( !queue || frozen ) return null

    const settled = readiness.ready && ready_for_s >= IDLE_SETTLE_S
    const open_to_messages = ( readiness.ready || readiness.turn_over ) && open_for_s >= IDLE_SETTLE_S
    const may_go = item => settled || open_to_messages && MESSAGE_SOURCES.has( item.source )
    const pending = ( queue.items || [] ).filter( item => item.state === `pending` && !held_by_pause( queue, item ) )

    for( const item of pending ) {

        // A later === step waits for the agent like any idle item, whatever its trigger
        if( item.segment && item.trigger !== `repeat` ) {
            if( settled ) return { item, interrupt: false }
            continue
        }

        if( item.trigger === `idle` && may_go( item ) ) return { item, interrupt: false }
        if( item.trigger !== `at` ) continue

        // A timed item that is not due yet blocks nothing behind it
        const due = Date.parse( item.at ) <= now
        if( !due ) continue
        if( item.busy === `now` && forceable( readiness ) ) return { item, interrupt: !readiness.ready }
        if( item.busy === `interrupt` && !readiness.ready && interruptible( readiness ) ) return { item, interrupt: true }
        if( may_go( item ) ) return { item, interrupt: false }

    }

    const repeat = pending.find( item => item.trigger === `repeat` )
    if( !repeat || !readiness.ready ) return null

    // Moved: at that time, or the first settled idle after it (Run now still wins)
    const moved = moved_to( repeat, now )
    if( moved !== null && !repeat.run_now ) return moved <= now && settled ? { item: repeat, interrupt: false } : null

    if( ready_for_s >= repeat_wait_s( repeat, loop_idle_s ) ) return { item: repeat, interrupt: false }

    return null

}

/**
 * Bind delivery to one thread.
 * @param {Object} options
 * @param {string} options.thread_id - Thread
 * @param {Function} options.send - async ( item, text ) => void; types one step into the pane
 * @param {Function} [options.segments_of] - ( item ) => string[]; the item's === steps
 * @param {Function} [options.admit] - ( item ) => whether the claimed item is still this
 *   thread's to type (asks: claim gen fence); false drops it silently as superseded
 * @param {Function} [options.on_sent] - ( item ) => void; durable bookkeeping that must land
 *   before the item leaves the queue (asks), so a crash in between cannot replay it;
 *   if it throws the item stays `uncertain` for the person, never auto-replayed
 * @param {Function} [options.on_delivered] - ( item ) => void; journal, dry flag
 * @param {Object} [options.store] - `{ root }` for the thread store (tests)
 * @param {Function} [options.now=Date.now] - Clock seam
 * @returns {{ read: Function, deliver: Function }}
 */
export const create_queue_executor = ( {
    thread_id,
    send,
    segments_of = item => [ item.text ],
    admit = () => true,
    on_sent = () => {},
    on_delivered = () => {},
    store = {},
    now = Date.now,
} ) => {

    // The person decides between resend and drop
    const mark_uncertain = item => mutate_queue( thread_id, queue => {
        const found = queue.items.find( entry => entry.id === item.id )
        if( found?.state === `sending` ) found.state = `uncertain`
        return queue
    }, store )

    return {

        read: () => read_queue( thread_id, store ),

        /**
         * Claim under the lock, type the claimed snapshot's next step, then
         * persist delivery. A failed send may have landed partly: `uncertain`.
         * @param {Object} selected - Item chosen by select_queue_item
         * @param {Object} [options]
         * @param {Function} [options.eligible] - ( queue, item ) => still due; re-run under the lock
         * @returns {Promise<boolean>} Whether a step went out
         */
        async deliver( selected, { eligible } = {} ) {

            let item = null
            try {
                item = mark_sending( thread_id, selected.id, { ...store, now, eligible } )
            } catch ( error ) {
                // Edited, removed, paused or taken by another writer since selection
                log.debug( `Queue item ${ selected.id } not sent: ${ error.message }` )
                return false
            }

            // Checked while the item sits `sending`, so no reassignment can slip in after
            let verdict = `admitted`
            try {
                if( !await admit( item ) ) verdict = `superseded`
            } catch ( error ) {
                log.debug( `Queue item ${ item.id } admission check failed: ${ error.message }` )
                verdict = `unknown`
            }
            if( verdict !== `admitted` ) {
                // A superseded copy just leaves; an unanswered check tries again later
                const superseded = verdict === `superseded`
                mutate_queue( thread_id, queue => {
                    const index = queue.items.findIndex( entry => entry.id === item.id && entry.state === `sending` )
                    if( index === -1 ) return queue
                    if( superseded ) queue.items.splice( index, 1 )
                    else queue.items[ index ].state = `pending`
                    return queue
                }, store )
                return false
            }

            const segments = segments_of( item )
            const text = segments[ Math.min( item.segment || 0, segments.length - 1 ) ] ?? item.text

            try {
                await send( item, text )
            } catch ( error ) {
                log.warn( `Queue delivery failed for ${ thread_id }: ${ error.message }` )
                mark_uncertain( item )
                return false
            }

            // Asks are marked delivered while the item still sits `sending`: a crash
            // here leaves an uncertain item, never a claim that looks orphaned
            // If that fails, the item stays uncertain: delivered without the ask
            // knowing would let claim repair replay it
            const last = ( item.segment || 0 ) + 1 >= segments.length
            try {
                if( last ) await on_sent( item )
            } catch ( error ) {
                log.warn( `Queue delivery bookkeeping failed for ${ thread_id }: ${ error.message }` )
                mark_uncertain( item )
                return true
            }

            const finished = mark_delivered( thread_id, item.id, { ...store, segments: segments.length } )
            if( !finished ) return true
            try {
                await on_delivered( item )
            } catch ( error ) {
                log.debug( `Queue delivery bookkeeping failed: ${ error.message }` )
            }
            return true

        },

    }

}
