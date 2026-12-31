import { SUBSCRIPTION_AGENTS, OWN_LOGIN, launch_accounts } from './subscriptions.js'
import { AGENT_NAMES, usage_rings } from './usage.js'

/**
 * Subscriptions worth using up: their week resets within a day while much of it is
 * left. The 5-hour limit still applies, so the last hour alone would be too late.
 */

const SOON_MS = 24 * 60 * 60_000
const MIN_LEFT = 25
// Fuller than this, the 5-hour limit would refuse the prompt now: launches skip it too (subscriptions.js)
const MAX_INNER = 95
// Older readings may hide what was used since
const FRESH_MS = 15 * 60_000
// Providers report one reset a little differently each time
const SAME_RESET_MS = 60 * 60_000

/** Whether the limits were read recently enough to act on. */
export const is_fresh = ( usage, now = Date.now() ) => now - Date.parse( usage?.fetched_at ) <= FRESH_MS

/**
 * Whether a ring's week resets soon with much of it left.
 * @param {Object} ring - From usage_rings
 * @param {number} [now=Date.now()] - Epoch ms
 * @returns {boolean}
 */
export const resets_soon = ( { general, outer, inner, resets_at }, now = Date.now() ) => {
    const ms = Date.parse( resets_at ) - now
    return general && ms > 0 && ms <= SOON_MS && 100 - outer >= MIN_LEFT && ( inner ?? 0 ) <= MAX_INNER
}

/**
 * The subscription to use up first: the earliest reset among those a launch may
 * pick, without the ones closed on this device.
 * @param {Object} context - `{ fleet, usage, closed, now }`, `closed` = `{ key: resets_at }`
 * @returns {{ key: string, agent: string, account: string|null, name: string, left: number, resets_at: string }|null}
 */
export const reset_nudge = ( { fleet, usage, closed = {}, now = Date.now() } ) => {

    if( !is_fresh( usage, now ) ) return null

    const found = SUBSCRIPTION_AGENTS.flatMap( agent => {
        const accounts = launch_accounts( fleet, usage, agent )
        return accounts.flatMap( entry => {
            const ring = usage_rings( { agents: [ entry ] } ).rings.find( candidate => resets_soon( candidate, now ) )
            if( !ring ) return []
            // A lone login of this computer needs no name
            const alone = accounts.length === 1 && ( entry.account || OWN_LOGIN ) === OWN_LOGIN
            return [ {
                key: `${ agent }:${ entry.account || OWN_LOGIN }`,
                agent,
                account: entry.account || null,
                name: alone ? AGENT_NAMES[ agent ] : `${ AGENT_NAMES[ agent ] } ${ entry.account || OWN_LOGIN }`,
                left: Math.floor( 100 - ring.outer ),
                resets_at: ring.resets_at,
            } ]
        } )
    } )

    return found
        .filter( ( { key, resets_at } ) => !( Math.abs( Date.parse( closed[ key ] ) - Date.parse( resets_at ) ) < SAME_RESET_MS ) )
        .sort( ( first, second ) => Date.parse( first.resets_at ) - Date.parse( second.resets_at ) )[ 0 ] || null

}
