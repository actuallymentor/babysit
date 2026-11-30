import { loop_queue_item } from '../modes/loop.js'
import { format_session_status_label } from '../cli/list.js'
import { set_status_label } from '../tmux/session.js'
import { mutate_queue, new_queue_item } from '../threads/queue.js'
import { log } from '../utils/log.js'

/**
 * Add or remove a thread's repeat item (the loop) under the queue lock.
 * @param {string} thread_id - Thread
 * @param {Object|null} item - `{ text }` to add, null to remove
 * @param {Object} [store] - `{ root }` (tests)
 * @returns {Object} Written queue
 */
export const set_repeat_item = ( thread_id, item, store = {} ) => mutate_queue( thread_id, queue => {
    queue.items = queue.items.filter( entry => entry.trigger !== `repeat` || entry.state === `sending` )
    if( item && !queue.items.some( entry => entry.trigger === `repeat` ) ) queue.items.push( new_queue_item( { text: item.text, trigger: `repeat` }, `loop` ) )
    return queue
}, store )

/**
 * `babysit loop`: toggle --loop on a running session. Since 2.13 the loop is
 * the thread's repeat queue item; the session modifier only drives
 * `babysit list` flags, the tmux label and resume.
 * @param {Object} session - Session record (mutated: modifiers)
 * @param {Object} options
 * @param {string} options.thread_id - Thread whose queue holds the loop
 * @param {string} options.workspace - Where LOOP.md is looked up
 * @param {Function} options.load_rules - Fresh rules (an explicit --config idle rule is the loop)
 * @param {Function} options.update - Session record writer
 * @param {Function} [options.set_label] - Tmux label writer seam
 * @param {Function} [options.set_repeat] - ( thread_id, item|null ) queue seam
 * @param {Function} [options.loop_text] - Getter for the fallback loop text; read per toggle so yaml edits apply
 * @returns {{ toggle: Function, enabled: boolean }}
 */
export const create_loop_controller = ( session, {
    thread_id,
    workspace,
    load_rules,
    update,
    set_label = set_status_label,
    set_repeat = set_repeat_item,
    loop_text = () => undefined,
} ) => {

    const modifiers = () => session.modifiers || []
    const enabled = () => modifiers().includes( `loop` )

    return {

        get enabled() {
            return enabled()
        },

        toggle: async () => {
            const enable = !enabled()
            const item = enable ? loop_queue_item( load_rules(), workspace, {
                include_global_loop: !modifiers().includes( `ignore-host-agents-md` ),
                config_path: session.config_path || null,
                loop_text: loop_text(),
            } ) : null
            set_repeat( thread_id, item )

            session.modifiers = enable ? [ ...modifiers(), `loop` ] : modifiers().filter( modifier => modifier !== `loop` )
            update( session.babysit_id, { modifiers: session.modifiers } )
            try {
                await set_label( session.tmux_session, format_session_status_label( {
                    name: session.name, pwd: session.original_pwd || session.pwd, modifiers: session.modifiers,
                } ) )
            } catch ( error ) {
                log.debug( `Could not refresh the tmux label: ${ error.message }` )
            }
            return `Looping is now ${ enable ? `enabled` : `disabled` }.`
        },

    }

}
