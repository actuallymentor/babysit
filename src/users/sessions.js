import { existsSync } from 'fs'

import { list_stored_sessions, load_session } from '../sessions/store.js'
import { read_archived, schedule_wake } from '../threads/archive.js'
import { thread_id_of } from '../threads/identity.js'
import { thread_dir } from '../threads/journal.js'
import { mutate_queue } from '../threads/queue.js'
import { list_sessions } from '../tmux/session.js'
import { THREADS_DIR } from '../utils/paths.js'
import { owner_of } from './store.js'

/*
 * A colleague's running work, counted and stopped the same way everywhere:
 * the session cap (dispatcher early check + start.js launch check) and the
 * effects of disabling someone (web console and `babysit web user disable`).
 */

/**
 * Tmux session names alive right now.
 * @returns {Promise<Set<string>>}
 */
export const live_tmux_names = async () => new Set( ( await list_sessions() ).map( session => session.name ) )

// A launch's record is saved before its tmux session exists (clone, image, credentials
// come first): this long after its start it still counts without one
const IN_FLIGHT_MS = 5 * 60_000

/**
 * A person's running launches: records they own that expect to be open,
 * were not replaced, and whose tmux session is alive or that started in the
 * last five minutes (still starting up, so two quick launches can't both slip
 * under the cap). The one definition of "running" for the session cap and
 * for disabling someone.
 * @param {string} id - Owner id
 * @param {Object} options
 * @param {Object[]} options.sessions - Stored records
 * @param {Set<string>} options.live - Live tmux names (live_tmux_names)
 * @param {string|null} [options.except] - babysit_id a resume or restart replaces
 * @param {number} [options.now=Date.now()] - Clock (tests)
 * @returns {Object[]} Records
 */
export const running_launches_of = ( id, { sessions, live, except = null, now = Date.now() } ) => sessions.filter( session =>
    owner_of( session ) === id
    // Missing reads as open, like the fence (src/web_host/fence.js); a close writes false
    && session.expected_open !== false
    && !session.superseded_by
    && ( live.has( session.tmux_session ) || now - Date.parse( session.started_at ) < IN_FLIGHT_MS )
    && session.babysit_id !== except
)

/**
 * How many launches count against a colleague's session cap.
 * @param {string} id - Colleague id
 * @param {Object} [options]
 * @param {string|null} [options.except] - babysit_id being resumed or restarted
 * @param {Function} [options.sessions=list_stored_sessions] - () => stored records
 * @param {Function} [options.live_tmux=live_tmux_names] - async () => live tmux names
 * @returns {Promise<number>}
 */
export const count_running_launches = async ( id, { except = null, sessions = list_stored_sessions, live_tmux = live_tmux_names } = {} ) =>
    running_launches_of( id, { sessions: sessions(), live: await live_tmux(), except } ).length

/**
 * What disabling a colleague stops, besides sign-in: every thread's queue is
 * paused, scheduled wakes are cleared, and their running launches are
 * returned for the caller to freeze (the dispatcher through freeze ops, the
 * CLI directly). A launch with no monitor epoch yet is still returned: its
 * freeze is fenced on a null epoch, and one that can't freeze just fails.
 * @param {string} id - Colleague id
 * @param {Object} [options]
 * @param {Function} [options.sessions=list_stored_sessions] - () => stored records
 * @param {Function} [options.load=load_session] - ( babysit_id ) => record, for thread ids
 * @param {Function} [options.live_tmux=live_tmux_names] - async () => live tmux names
 * @param {string} [options.threads_root=THREADS_DIR] - Thread store
 * @returns {Promise<Object[]>} Running records to freeze
 */
export const disable_effects = async ( id, {
    sessions = list_stored_sessions,
    load = load_session,
    live_tmux = live_tmux_names,
    threads_root = THREADS_DIR,
} = {} ) => {

    const records = sessions()
    const owned = records.filter( session => owner_of( session ) === id )
    const threads = new Set( owned.map( session => thread_id_of( session, load ) ) )

    for( const thread_id of threads ) {
        if( !existsSync( thread_dir( thread_id, threads_root ) ) ) continue
        // A voice message sent with Send passes a pause: here it must wait like the rest
        mutate_queue( thread_id, queue => ( { ...queue, paused: true, items: ( queue.items || [] ).map( ( { busy, ...item } ) => busy && busy !== `now` ? { ...item, busy } : item ) } ), { root: threads_root } )
        if( read_archived( thread_id, { root: threads_root } ) ) schedule_wake( thread_id, null, { root: threads_root } )
    }

    return running_launches_of( id, { sessions: records, live: await live_tmux() } )

}
