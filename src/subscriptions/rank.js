import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { BABYSIT_DIR } from '../utils/paths.js'
import { write_atomic_json } from '../web_bridge/files.js'

/*
 * Which subscription goes first, and which are paused. One ordered list per
 * agent, set in Babysit Web › Settings › Subscriptions. Names only: the logins
 * themselves live in claude-accounts.json (Claude) and logins/ (the rest).
 */

export const RANKING_PATH = join( BABYSIT_DIR, `subscriptions.json` )

// This computer's own login: the ~/.babysitrc token, `codex login`, agy's keyring
export const DEFAULT_ACCOUNT = `default`

// Below this share a subscription is passed over, so a new thread doesn't stall on its first turn
export const MIN_HEADROOM = 5

const names_of = value => Array.isArray( value ) ? value.filter( name => typeof name === `string` ) : []

/**
 * Read the ranking. A missing or broken file means: nothing ranked, nothing paused.
 * @param {Object} [options] - `{ path }`
 * @returns {{ version: number, order: Object, paused: Object }}
 */
export const read_ranking = ( { path = RANKING_PATH } = {} ) => {
    try {
        const { order, paused } = JSON.parse( readFileSync( path, `utf8` ) )
        return { version: 1, order: order || {}, paused: paused || {} }
    } catch {
        return { version: 1, order: {}, paused: {} }
    }
}

const change_ranking = ( change, { path = RANKING_PATH } = {} ) => {
    // An unreadable file is somebody's pauses: never replace it with an empty one
    try {
        if( existsSync( path ) ) JSON.parse( readFileSync( path, `utf8` ) )
    } catch {
        throw new Error( `${ path } can't be read; fix or delete it` )
    }
    const next = change( read_ranking( { path } ) )
    mkdirSync( dirname( path ), { recursive: true } )
    write_atomic_json( path, next )
    return next
}

/**
 * Put one agent's subscriptions in a new order.
 * @param {string} agent - Agent name
 * @param {string[]} names - Every name, first = used first
 * @param {Object} [options] - `{ path }`
 */
export const save_order = ( agent, names, options ) => change_ranking(
    ranking => ( { ...ranking, order: { ...ranking.order, [ agent ]: [ ...new Set( names ) ] } } ), options
)

/**
 * Pause or unpause one subscription.
 * @param {string} agent - Agent name
 * @param {string} name - Subscription name
 * @param {boolean} paused - New state
 * @param {Object} [options] - `{ path }`
 */
export const save_paused = ( agent, name, paused, options ) => change_ranking( ranking => {
    const others = names_of( ranking.paused[ agent ] ).filter( other => other !== name )
    return { ...ranking, paused: { ...ranking.paused, [ agent ]: paused ? [ ...others, name ] : others } }
}, options )

/**
 * Forget a removed subscription, so a new one with its name starts fresh.
 * @param {string} agent - Agent name
 * @param {string} name - Subscription name
 * @param {Object} [options] - `{ path }`
 */
export const forget_ranked = ( agent, name, options ) => change_ranking( ranking => {
    const without = lists => ( { ...lists, [ agent ]: names_of( lists[ agent ] ).filter( other => other !== name ) } )
    return { ...ranking, order: without( ranking.order ), paused: without( ranking.paused ) }
}, options )

/**
 * Sort subscriptions by rank and mark the paused ones. Names the ranking does
 * not know (just added) keep their own order, after the ranked ones. Pure.
 * @param {string} agent - Agent name
 * @param {Object[]} accounts - Entries with a `name`
 * @param {Object} ranking - From read_ranking
 * @returns {Object[]} Copies, each with `paused`
 */
export const apply_ranking = ( agent, accounts, ranking ) => {
    const order = names_of( ranking.order[ agent ] )
    const paused = names_of( ranking.paused[ agent ] )
    const rank = ( { name } ) => order.includes( name ) ? order.indexOf( name ) : order.length
    return accounts
        .map( account => ( { ...account, paused: paused.includes( account.name ) } ) )
        .sort( ( first, second ) => rank( first ) - rank( second ) )
}

/**
 * The first reading, in rank order, with room left; when all are low, the one
 * with most. Readings without a number are skipped, unless `unknown_ok`: then
 * only what is known to be low is passed over. Pure.
 * @param {Object[]} readings - `{ name, status, headroom }`, in rank order
 * @param {Object} [options]
 * @param {boolean} [options.unknown_ok=false] - Agents whose limits often can't be read
 * @returns {Object|null}
 */
export const pick_ranked = ( readings = [], { unknown_ok = false } = {} ) => {

    const known = readings.filter( ( { status, headroom } ) => status === `ok` && Number.isFinite( headroom ) )
    const has_room = reading => known.includes( reading ) ? reading.headroom >= MIN_HEADROOM : unknown_ok

    return readings.find( has_room )
        || known.reduce( ( best, reading ) => !best || reading.headroom > best.headroom ? reading : best, null )

}
