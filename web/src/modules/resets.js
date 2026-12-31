import { SUBSCRIPTION_AGENTS, OWN_LOGIN, launch_accounts, subscription_label } from './subscriptions.js'
import { AGENT_NAMES, usage_rings } from './usage.js'

/**
 * Subscriptions worth using up: their week resets within a day while much of it is
 * left. The 5-hour limit still applies, so the last hour alone would be too late.
 */

const SOON_MS = 24 * 60 * 60_000
// Its last minute is too late for a prompt, and has no words (time_left)
const MIN_MS = 60_000
const MIN_LEFT = 25
// Fuller than this, a limit stops a big prompt almost at once: launches skip it too (subscriptions.js)
const FULL = 95
// Older readings may hide what was used since
const FRESH_MS = 15 * 60_000
// Providers report one reset a little differently each time
const SAME_RESET_MS = 60 * 60_000

const by_reset = ( first, second ) => Date.parse( first.resets_at ) - Date.parse( second.resets_at )

/**
 * Whether a ring's week resets soon with much of it left.
 * @param {Object} ring - From usage_rings
 * @param {number} [now=Date.now()] - Epoch ms
 * @returns {boolean}
 */
export const resets_soon = ( { general, outer, resets_at }, now = Date.now() ) => {
    const ms = Date.parse( resets_at ) - now
    return general && ms >= MIN_MS && ms <= SOON_MS && 100 - outer >= MIN_LEFT
}

/**
 * The subscriptions to use up, earliest reset first: only those a launch may pick now.
 * @param {Object} context - `{ fleet, usage, now }`
 * @returns {Object[]} `{ key, agent, account, name, left, resets_at }`
 */
export const use_up_list = ( { fleet, usage, now = Date.now() } ) => {

    if( !usage || usage.stale || !( now - Date.parse( usage.fetched_at ) <= FRESH_MS ) ) return []

    return SUBSCRIPTION_AGENTS.flatMap( agent => {
        const accounts = launch_accounts( fleet, usage, agent )
        return accounts.flatMap( entry => {
            // Antigravity has two pools and a new thread may land in either: all that count down must
            // qualify. Untouched ones have no reset yet
            const pools = usage_rings( { agents: [ entry ] } ).rings.filter( ring => ring.general && ring.resets_at )
            if( !pools.length || !pools.every( pool => resets_soon( pool, now ) && pool.percent <= FULL ) ) return []
            const [ ring ] = pools.sort( by_reset )
            // One without a name is this computer's own login. Naming it keeps the launch on it
            const account = entry.account || OWN_LOGIN
            const alone = accounts.length === 1 && account === OWN_LOGIN
            return [ {
                key: `${ agent }:${ account }`,
                agent,
                account,
                name: alone ? AGENT_NAMES[ agent ] : account === OWN_LOGIN ? `${ AGENT_NAMES[ agent ] } (${ subscription_label( account ).toLowerCase() })` : `${ AGENT_NAMES[ agent ] } ${ account }`,
                left: Math.floor( 100 - ring.outer ),
                resets_at: ring.resets_at,
            } ]
        } )
    } ).sort( by_reset )

}

/**
 * The one the bar is about: the first to use up that was not closed on this device.
 * @param {Object} context - As use_up_list, plus `closed` = `{ key: resets_at }`
 * @returns {Object|null}
 */
export const reset_nudge = ( { closed = {}, ...context } ) => use_up_list( context )
    .find( ( { key, resets_at } ) => !( Math.abs( Date.parse( closed[ key ] ) - Date.parse( resets_at ) ) < SAME_RESET_MS ) ) || null
