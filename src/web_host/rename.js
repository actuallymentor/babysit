import { list_stored_sessions, update_session } from '../sessions/store.js'
import { thread_id_of } from '../threads/identity.js'
import { update_thread_meta } from '../threads/journal.js'
import { set_status_label } from '../tmux/session.js'
import { MAX_NAME_CHARACTERS, UNSAFE_NAME } from '../web_bridge/protocol.js'
import { frozen_status_label } from '../cli/freeze.js'
import { log } from '../utils/log.js'

/**
 * Rename a thread: the display name of its latest launch (what list, watch,
 * resume and the tmux bar show) and the thread's own meta name (what the web
 * shows, also for closed threads). Shared by `babysit rename` and the web.
 */

/**
 * Validate a display name with the same rules as `--name`.
 * @param {*} name - Candidate
 * @returns {string} Trimmed name
 */
export const checked_display_name = name => {

    const clean = typeof name === `string` ? name.trim() : ``
    if( !clean ) throw new Error( `Name is empty` )
    if( clean.length > MAX_NAME_CHARACTERS ) throw new Error( `Name is longer than ${ MAX_NAME_CHARACTERS } characters` )
    if( /^\d+$/.test( clean ) ) throw new Error( `A name cannot be only digits; numbers are reserved for babysit open N` )
    if( UNSAFE_NAME.test( clean ) ) throw new Error( `Name cannot contain control or direction characters` )

    return clean

}

/**
 * Every launch of a thread, newest first.
 * @param {string} thread_id - Thread
 * @param {Object[]} sessions - Stored records, newest first
 * @returns {Object[]}
 */
export const thread_launches = ( thread_id, sessions ) => {
    const by_id = new Map( sessions.map( session => [ session.babysit_id, session ] ) )
    return sessions.filter( session => thread_id_of( session, id => by_id.get( id ) || null ) === thread_id )
}

/**
 * Rename a thread.
 * @param {string} thread_id - Thread
 * @param {string} name - New display name
 * @param {Object} [seams]
 * @param {Function} [seams.list=list_stored_sessions] - Records, newest first
 * @param {Function} [seams.update=update_session] - Record writer
 * @param {Function} [seams.update_meta=update_thread_meta] - Thread meta writer
 * @param {Function} [seams.label=set_status_label] - Tmux bar refresh
 * @param {boolean} [seams.if_unnamed=false] - Only when the thread has no name yet,
 *   decided under the meta lock (auto-titles never overwrite a person's rename)
 * @returns {Promise<Object|null>} `{ thread_id, babysit_id, name }`, or null when `if_unnamed` lost
 */
export const rename_thread = async ( thread_id, name, {
    list = list_stored_sessions,
    update = update_session,
    update_meta = update_thread_meta,
    label = set_status_label,
    if_unnamed = false,
} = {} ) => {

    const clean = checked_display_name( name )
    const [ latest ] = thread_launches( thread_id, list() )
    if( !latest ) throw new Error( `No session belongs to thread ${ thread_id }` )

    // Meta first, then the record, on both paths: a racing manual rename
    // always lands last on both, so list, watch and the web agree
    if( if_unnamed ) {

        // Decided and written under the meta lock: a name that landed meanwhile wins
        let won = false
        update_meta( thread_id, meta => {
            if( meta.name ) return meta
            won = true
            update( latest.babysit_id, { name: clean } )
            return { ...meta, name: clean }
        } )
        if( !won ) return null

    } else {
        update_meta( thread_id, { name: clean } )
        update( latest.babysit_id, { name: clean } )
    }

    // A live launch shows its name in the tmux bar; a dead one just has no session
    if( latest.tmux_session ) {
        await label( latest.tmux_session, frozen_status_label( { ...latest, name: clean }, Boolean( latest.frozen_at ) ) )
            .catch( error => log.debug( `Could not refresh the tmux label: ${ error.message }` ) )
    }

    return { thread_id, babysit_id: latest.babysit_id, name: clean }

}
