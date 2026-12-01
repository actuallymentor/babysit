import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'

import { log } from '../utils/log.js'
import { SESSIONS_DIR } from '../utils/paths.js'
import { send_text } from '../tmux/send.js'
import { update_session } from './store.js'

/**
 * Deferred initial prompt: a launch whose agent never reached its ready screen
 * (trust or API-key dialog, onboarding, slow start) parks the prompt here
 * instead of dropping it. The monitor tick types it once the pane is ready.
 *
 *   pending → sending (claimed by the monitor) → sent (file removed)
 *
 * Runtime-agnostic: delivery goes through tmux, Docker or host alike.
 */

// Input owners (rules, loop, watchdog, control, web messages) wait while the prompt is owed
const OWED = [ `pending`, `sending` ]

/**
 * Where a session's deferred prompt lives, next to its registry record.
 * @param {string} session_id - Babysit session id
 * @param {Object} [options]
 * @param {string} [options.directory] - Sessions directory override
 * @returns {string} Absolute path of initial_prompt.txt
 */
export const initial_prompt_path = ( session_id, { directory = SESSIONS_DIR } = {} ) => join( directory, session_id, `initial_prompt.txt` )

/**
 * True while the deferred prompt still has to reach the agent.
 * @param {string|null} [state] - The record's initial_prompt_state
 * @returns {boolean}
 */
export const owes_initial_prompt = state => OWED.includes( state )

/**
 * Park a launch prompt the agent was not ready to take. Call it when startup
 * readiness fails; never send a bare Enter instead.
 * @param {string} session_id - Babysit session id
 * @param {string} prompt - The full launch prompt
 * @param {Object} [options]
 * @param {string} [options.directory] - Sessions directory override
 * @param {Function} [options.update] - Session record updater
 */
export const defer_initial_prompt = ( session_id, prompt, { directory = SESSIONS_DIR, update = update_session } = {} ) => {

    const path = initial_prompt_path( session_id, { directory } )
    const dir = join( directory, session_id )

    // The prompt can carry private task text: owner-only, even over an older file
    mkdirSync( dir, { recursive: true, mode: 0o700 } )
    chmodSync( dir, 0o700 )
    writeFileSync( path, prompt, { mode: 0o600 } )
    chmodSync( path, 0o600 )

    update( session_id, { initial_prompt_state: `pending` }, { directory } )

}

/**
 * Hand an undelivered prompt to the launch that replaces this one (recovery),
 * before the old session dir goes. `sending` counts: the old monitor died
 * without confirming it, so the replacement owes it as `pending`.
 * @param {string} from_id - Superseded session id
 * @param {string} to_id - Replacement session id
 * @param {string|null} state - The superseded record's initial_prompt_state
 * @param {Object} [options]
 * @param {string} [options.directory] - Sessions directory override
 * @param {Function} [options.update] - Session record updater
 * @returns {boolean} True when a prompt was carried over
 */
export const carry_initial_prompt = ( from_id, to_id, state, { directory = SESSIONS_DIR, update = update_session } = {} ) => {

    if( !owes_initial_prompt( state ) ) return false

    let prompt
    try {
        prompt = readFileSync( initial_prompt_path( from_id, { directory } ), `utf8` )
    } catch {
        return false
    }

    defer_initial_prompt( to_id, prompt, { directory, update } )
    return true

}

/**
 * Release a claim a crashed monitor left behind: `sending` back to `pending`,
 * so the new monitor retries and input owners stop waiting on a dead claim.
 * Call once at monitor startup, before the first tick.
 * @param {string} session_id - Babysit session id
 * @param {Object} [options]
 * @param {string} [options.directory] - Sessions directory override
 * @param {Function} [options.update] - Session record updater
 * @returns {boolean} True when a stale claim was released
 */
export const release_initial_prompt_claim = ( session_id, { directory = SESSIONS_DIR, update = update_session } = {} ) => Boolean(
    update( session_id, latest => latest.initial_prompt_state === `sending` ? { initial_prompt_state: `pending` } : null, { directory } )
)

/**
 * Type and submit the deferred prompt once. The caller has checked that the
 * pane is ready and no startup dialog shows. The record is marked sent and the
 * file removed only after the paste-and-submit succeeded.
 * @param {string} session_id - Babysit session id
 * @param {string} target - tmux target (pane id or session name)
 * @param {Object} [options]
 * @param {string} [options.directory] - Sessions directory override
 * @param {Function} [options.update] - Session record updater
 * @param {Function} [options.send] - Paste-and-submit helper
 * @returns {Promise<boolean>} True when this call delivered it
 */
export const deliver_initial_prompt = async ( session_id, target, {
    directory = SESSIONS_DIR,
    update = update_session,
    send = send_text,
} = {} ) => {

    const claimed = update( session_id, latest => latest.initial_prompt_state === `pending`
        ? { initial_prompt_state: `sending` } : null, { directory } )
    if( !claimed ) return false

    const path = initial_prompt_path( session_id, { directory } )
    let prompt
    try {
        prompt = readFileSync( path, `utf8` )
    } catch ( error ) {
        // Nothing left to send: release the input gate rather than hold it forever
        log.warn( `Deferred initial prompt for ${ session_id } is unreadable; dropping it: ${ error.message }` )
        update( session_id, { initial_prompt_state: `lost` }, { directory } )
        return false
    }

    try {
        await send( target, prompt, { redact: true } )
    } catch ( error ) {
        // Back in line: the next ready tick tries again
        update( session_id, { initial_prompt_state: `pending` }, { directory } )
        throw error
    }

    update( session_id, { initial_prompt_state: `sent`, initial_prompt_sent_at: new Date().toISOString() }, { directory } )
    rmSync( path, { force: true } )
    log.info( `Sent the deferred initial prompt to session ${ session_id }` )

    return true

}
