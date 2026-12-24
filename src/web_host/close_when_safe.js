import { readdirSync } from 'fs'

import { read_asks, repo_key_for } from '../asks/store.js'
import { session_original_workspace } from '../sessions/store.js'
import { fact_reasons, parse_probe, session_probe } from '../threads/close_check.js'
import { thread_id_of } from '../threads/identity.js'
import { read_queue } from '../threads/queue.js'
import { web_bridge_paths } from '../web_bridge/paths.js'
import { read_live_state } from './fence.js'

/**
 * "Close when safe": a launch record marked `close_when_safe` closes itself
 * once its monitor's safe-to-close check (src/threads/close_check.js) is green.
 *
 *   mark      host kind `close_when_safe`; gone with the launch (a restart or resume starts unmarked)
 *   trigger   the dispatcher's tick sees a marked launch with a fresh `safe` verdict
 *   op        re-reads the facts itself, claims the mark, then closes like a person's close
 *
 * Default stay open: a verdict is only a hint to look, and any doubt since waits.
 */

// The monitor rewrites its state every 2 s: older means it died, and its verdict with it
const STATE_FRESH_MS = 30_000

/**
 * The epoch of a launch whose monitor says, right now, that closing loses nothing.
 * @param {string} babysit_id - Launch
 * @param {Object} [options] - `{ bridge_dir, now }`
 * @returns {string|null}
 */
export const safe_epoch = ( babysit_id, { bridge_dir, now = Date.now } = {} ) => {
    const state = read_live_state( babysit_id, { bridge_dir } )
    const fresh = Math.abs( now() - Date.parse( state?.updated_at ) ) <= STATE_FRESH_MS
    // An older monitor has the verdict but keeps typing while the thread closes
    const able = state?.capabilities?.includes( `close_when_safe` )
    // Messages behind a file copy still have to be typed: a close now would refuse them
    if( !fresh || !able || state.attaching === true || state.close_check?.verdict !== `safe` ) return null
    return typeof state.epoch === `string` ? state.epoch : null
}

/**
 * What the launch's files say now, not when the monitor last looked (up to 5 minutes ago).
 * Slow (git, maybe in the container): run it before taking any lock.
 * @param {Object} session - Stored session
 * @param {Function} [probe_of=session_probe] - Probe picker seam
 * @returns {Promise<string|null>} Why it can't close yet, or null
 */
export const files_doubt = async ( session, probe_of = session_probe ) => {
    const { probe, skip } = probe_of( session )
    // A probe that fails reads as "could not check", like in the monitor
    const output = probe ? await probe().catch( () => null ) : null
    const { hard, soft } = fact_reasons( { probe: parse_probe( output ), skip } )
    return [ ...hard, ...soft ][ 0 ] || null
}

/**
 * Everything quick to read from disk, for right before the close: work that
 * arrived while the files were being checked has not reached the verdict yet.
 * Throws when a store can't be read: unknown is never empty here.
 * @param {Object} session - Stored session, freshly loaded
 * @param {Object} options - `{ epoch, bridge_dir, threads_root, asks_root, now }`
 * @returns {string|null} Why it can't close yet, or null
 */
export const arrival_doubt = ( session, { epoch, bridge_dir, threads_root, asks_root, now = Date.now } ) => {

    const { babysit_id } = session
    const thread_id = thread_id_of( session )
    const { requests, inflight } = web_bridge_paths( bridge_dir )

    // A web message this monitor has not typed yet (a dead one's leftovers have another epoch)
    const pending = [ requests, inflight ].some( directory => readdirSync( directory ).some( name => name.startsWith( `${ babysit_id }--${ epoch }--` ) ) )
    if( pending ) return `A message is on its way`

    if( session.frozen_at ) return `Frozen`
    if( session.stuck_at ) return `Marked stuck`

    const { items } = read_queue( thread_id, { root: threads_root, strict: true } )
    const { asks } = read_asks( repo_key_for( session_original_workspace( session ) ), { root: asks_root, strict: true } )
    if( !Array.isArray( items ) || !Array.isArray( asks ) ) throw new Error( `Could not read the queue or the notes of ${ thread_id }` )

    const queued = items.some( item => [ `pending`, `sending`, `uncertain` ].includes( item.state ) )
    if( queued ) return `A message is queued`

    if( asks.some( ask => ask.thread_id === thread_id && ask.status === `open` ) ) return `Waiting on your answer`

    // Not claimed yet, or claimed by this thread and not in its queue file yet
    const answered = asks.some( ( { delivery, ...ask } ) => delivery?.state === `pending` && ask.thread_id === thread_id
        || delivery?.state === `queued` && delivery.thread_id === thread_id )
    if( answered ) return `Your answer is on its way`

    return safe_epoch( babysit_id, { bridge_dir, now } ) === epoch ? null : `No longer reads as safe to close`

}
