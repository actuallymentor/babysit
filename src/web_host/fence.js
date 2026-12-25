import { readFileSync } from 'fs'
import { join } from 'path'

import { acquire_session_lock } from '../sessions/lock.js'
import { session_lock_key } from '../sessions/recovery.js'
import { load_session } from '../sessions/store.js'
import { WEB_BRIDGE_DIR, web_bridge_paths } from '../web_bridge/paths.js'

/**
 * Fencing for web lifecycle commands. A request names `{ babysit_id, epoch }`
 * as the web saw them; it may only act when that is still the CURRENT live
 * launch. `babysit_id` pins the launch (a restart or resume creates a new
 * one), `epoch` pins the monitor generation that published it.
 *
 * Checked twice: once in the dispatcher (fast refusal, no child spawned), and
 * again in the child under the session's lifecycle lock right before acting.
 */

export const REPLACED_MESSAGE = `This session was replaced or closed since the page loaded; refresh and try again`

/** A fenced command whose target is no longer the live launch. */
export class StaleTargetError extends Error {}

/**
 * The state the live monitor publishes for a launch, or null.
 * @param {string} babysit_id - Launch
 * @param {Object} [options]
 * @param {string} [options.bridge_dir=WEB_BRIDGE_DIR] - Bridge root
 * @returns {Object|null} Published state; an old monitor's may lack an `epoch`
 */
export const read_live_state = ( babysit_id, { bridge_dir = WEB_BRIDGE_DIR } = {} ) => {

    try {
        const state = JSON.parse( readFileSync( join( web_bridge_paths( bridge_dir ).state, `${ babysit_id }.json` ), `utf8` ) )
        return ( state?.babysit_id || state?.session_id ) === babysit_id ? state : null
    } catch {
        return null
    }

}

// Monitors rewrite their state every few seconds: an older one died, and its waiting messages with it
const ATTACHING_FRESH_MS = 60_000

/**
 * Whether a session's monitor holds messages waiting for a file copy.
 * @param {string} babysit_id - Launch
 * @param {Object} [options]
 * @param {string} [options.bridge_dir=WEB_BRIDGE_DIR] - Bridge root
 * @returns {boolean}
 */
export const is_attaching = ( babysit_id, { bridge_dir = WEB_BRIDGE_DIR } = {} ) => {
    try {
        const state = JSON.parse( readFileSync( join( web_bridge_paths( bridge_dir ).state, `${ babysit_id }.json` ), `utf8` ) )
        return state.attaching === true && Date.now() - Date.parse( state.updated_at ) < ATTACHING_FRESH_MS
    } catch {
        return false
    }
}

/**
 * The epoch the live monitor publishes for a launch, or null.
 * @param {string} babysit_id - Launch
 * @param {Object} [options] - `{ bridge_dir }`
 * @returns {string|null}
 */
export const read_live_epoch = ( babysit_id, options ) => {
    const epoch = read_live_state( babysit_id, options )?.epoch
    return typeof epoch === `string` ? epoch : null
}

/**
 * Load the exact launch record (never an alias or a successor).
 * @param {string} babysit_id - Launch
 * @param {Function} [load=load_session] - Record reader seam
 * @returns {Object|null}
 */
export const load_exact = ( babysit_id, load = load_session ) => {
    const session = load( babysit_id )
    return session?.babysit_id === babysit_id ? session : null
}

/**
 * Throw unless `{ babysit_id, epoch }` is the current live launch.
 * @param {{ babysit_id: string, epoch: string }} target - What the web saw
 * @param {Object} [options]
 * @param {Function} [options.load=load_session] - Record reader seam
 * @param {string} [options.bridge_dir=WEB_BRIDGE_DIR] - Bridge root
 * @returns {Object} The stored launch record
 */
export const assert_live_launch = ( { babysit_id, epoch }, { load = load_session, bridge_dir = WEB_BRIDGE_DIR } = {} ) => {

    const session = load_exact( babysit_id, load )
    if( !session || session.superseded_by || session.expected_open === false ) throw new StaleTargetError( REPLACED_MESSAGE )
    if( read_live_epoch( babysit_id, { bridge_dir } ) !== epoch ) throw new StaleTargetError( REPLACED_MESSAGE )

    return session

}

/**
 * Run `fn( session )` holding the session's lifecycle lock, after re-checking
 * the fence under it. Fails fast when another lifecycle command holds the lock.
 * @param {{ babysit_id: string, epoch: string }} target - What the web saw
 * @param {Function} fn - (session) => result | Promise
 * @param {Object} [options]
 * @param {Function} [options.load=load_session] - Record reader seam
 * @param {string} [options.bridge_dir=WEB_BRIDGE_DIR] - Bridge root
 * @param {Function} [options.lock] - (key) => release
 * @returns {Promise<*>} fn's result
 */
export const with_fenced_launch = async ( target, fn, {
    load = load_session,
    bridge_dir = WEB_BRIDGE_DIR,
    lock = key => acquire_session_lock( key ),
} = {} ) => {

    const first = assert_live_launch( target, { load, bridge_dir } )
    const release = lock( session_lock_key( first ) )

    try {
        return await fn( assert_live_launch( target, { load, bridge_dir } ) )
    } finally {
        release()
    }

}
