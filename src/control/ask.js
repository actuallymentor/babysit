import { add_ask } from '../asks/store.js'
import { ASK_ACKNOWLEDGEMENT } from '../docker/assets/effort/command.mjs'
import { session_original_workspace } from '../sessions/store.js'
import { append_journal } from '../threads/journal.js'
import { log } from '../utils/log.js'

/**
 * `babysit ask "…"` inside the container → control op `ask` → here. Files the
 * note in the repository's ask store (it outlives the session) and journals
 * it on the thread. Never blocks the agent: it hears back at once.
 * @param {Object} session - Stored session (babysit_id, agent, original workspace)
 * @param {Object} options
 * @param {string} options.thread_id - Thread the ask belongs to
 * @param {Function} [options.on_ask] - ( ask ) => void, after it was stored (publish)
 * @param {Object} [options.stores] - `{ asks: { root }, threads: { root } }` (tests)
 * @returns {Function} Control handler: ( request ) => acknowledgement
 */
export const create_ask_handler = ( session, { thread_id, on_ask = () => {}, stores = {} } ) => request => {

    const text = request?.text
    if( typeof text !== `string` || !text.trim() ) throw new Error( `babysit ask needs text` )

    const ask = add_ask( {
        repo: session_original_workspace( session ),
        thread_id,
        babysit_id: session.babysit_id,
        agent: session.agent,
        text,
        owner: session.owner,
    }, stores.asks )

    try {
        append_journal( thread_id, [ { kind: `ask`, text: ask.text, source_id: `ask:${ ask.id }`, at: ask.created_at, meta: { ask_id: ask.id } } ], stores.threads )
    } catch ( error ) {
        log.debug( `Could not journal ask ${ ask.id }: ${ error.message }` )
    }

    on_ask( ask )
    log.info( `Ask filed for ${ thread_id }: ${ ask.text.slice( 0, 80 ) }` )
    return ASK_ACKNOWLEDGEMENT

}
