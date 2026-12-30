import { used_percent } from './usage.js'

/**
 * Subscriptions the host publishes to the admin (fleet `subscriptions`): one ranked list per
 * agent, the top one the default. The host decides what a launch really gets; `launch_pick`
 * mirrors its rule (src/subscriptions/rank.js) so the sheet can say it beforehand.
 */

/** Agents that can hold several subscriptions, in the order Settings shows them. */
export const SUBSCRIPTION_AGENTS = [ `claude`, `codex`, `antigravity` ]

/** This computer's own login. */
export const OWN_LOGIN = `default`

// A launch skips a subscription with less than this left, while another has more
const MIN_LEFT = 5

// As the host checks it (src/cli/claude_accounts.js)
const NAME = /^[a-z0-9][a-z0-9_.-]{0,31}$/i

export const subscription_label = name => name === OWN_LOGIN ? `This computer` : name

/**
 * What is wrong with a new subscription's name, or null.
 * @param {string} name - Typed name
 * @param {string} [agent] - Whose subscription
 * @returns {string|null}
 */
export const name_problem = ( name, agent ) => {
    if( name.toLowerCase() === OWN_LOGIN ) return `“${ OWN_LOGIN }” is this computer's own login; pick another name`
    // Colleague grants name Claude subscriptions and agents in one list
    if( agent === `claude` && [ ...SUBSCRIPTION_AGENTS, `opencode` ].includes( name.toLowerCase() ) ) return `That is an agent's name; pick another`
    return NAME.test( name ) ? null : `Up to 32 letters, digits, “.”, “_” or “-”, starting with a letter or digit`
}

/** One agent's subscriptions in rank order; none when the host publishes no list. */
export const subscriptions_of = ( fleet, agent ) => ( fleet?.subscriptions || [] ).filter( entry => entry.agent === agent )

/**
 * The usage reading of one subscription, or null. One without a name is this computer's own login.
 * @param {Object|null} usage - Snapshot usage
 * @param {Object} subscription - `{ agent, name }`
 * @returns {Object|null}
 */
export const reading_of = ( usage, { agent, name } ) => ( usage?.agents || [] )
    .find( entry => entry.agent === agent && ( entry.account || OWN_LOGIN ) === name ) || null

/**
 * Percent left in a reading's fullest window, or null when it says nothing.
 * @param {Object|null} reading - Usage entry
 * @returns {number|null}
 */
export const left_of = reading => {
    const used = ( reading?.limits || [] ).map( used_percent ).filter( Number.isFinite )
    return reading?.status === `ok` && used.length ? Math.max( 0, 100 - Math.max( ...used ) ) : null
}

/**
 * The one a new thread gets: the first with enough left, else the one with
 * most left. A Claude one without a reading only wins when none has one; for the
 * others only what is known to be low is passed over.
 * @param {Object[]} rows - Unpaused, in rank order, each with `left` (null = unknown)
 * @param {boolean} [unknown_ok=false] - Not Claude
 * @returns {Object|null}
 */
export const launch_pick = ( rows, unknown_ok = false ) => {
    const read = rows.filter( ( { left } ) => left !== null )
    const most = read.reduce( ( best, row ) => !best || row.left > best.left ? row : best, null )
    return rows.find( ( { left } ) => left === null ? unknown_ok : left >= MIN_LEFT ) || most || rows[ 0 ] || null
}

/**
 * What the account picker of a launch offers. Hosts that publish subscriptions:
 * the unpaused ones in rank order, the one the host would pick marked `auto`.
 * Others: every signed-in account the usage names, as before.
 * @param {Object|null} fleet - Normalized fleet
 * @param {Object|null} usage - Snapshot usage
 * @param {string} agent - Agent key
 * @returns {Object[]} Usage-like entries `{ agent, account, limits, … }`; with subscriptions also `{ label, left, auto }`
 */
export const launch_accounts = ( fleet, usage, agent ) => {

    // Without the list (older host, or a colleague) only Claude's accounts can be picked
    if( !fleet?.subscriptions ) return agent !== `claude` ? [] : ( usage?.agents || [] ).filter( entry => entry.agent === agent && entry.status !== `unauthenticated` )

    const subscriptions = subscriptions_of( fleet, agent )
    const rows = subscriptions.filter( ( { paused } ) => !paused ).map( subscription => {
        const reading = reading_of( usage, subscription )
        return { limits: [], ...reading, agent, account: subscription.name, label: subscription_label( subscription.name ), left: left_of( reading ) }
    } )
    const pick = launch_pick( rows, agent !== `claude` )
    return rows.map( row => ( { ...row, auto: row === pick } ) )

}

/**
 * Accounts an existing thread can move to. Only Claude's threads move: a Codex or
 * Antigravity thread stays on the subscription it started with.
 */
export const move_accounts = ( fleet, usage, agent ) => fleet?.subscriptions && agent !== `claude` ? [] : launch_accounts( fleet, usage, agent )

/** `names` with the one at `from` put at `to`. */
export const reordered = ( names, from, to ) => {
    const rest = names.filter( ( _, index ) => index !== from )
    return [ ...rest.slice( 0, to ), names[ from ], ...rest.slice( to ) ]
}

const day = at => new Date( at ).toLocaleDateString( undefined, { day: `numeric`, month: `short`, year: `numeric` } )

/**
 * The quiet line under a subscription's name.
 * @param {Object} subscription - `{ agent, name, paused, expires_at }`
 * @param {Object} context - `{ first, left, now }`: first = the top unpaused one, left = percent or null
 * @returns {string}
 */
export const subscription_line = ( { agent, name, paused, expires_at }, { first = false, left = null, now = Date.now() } = {} ) => [
    paused ? `Paused` : first && `Used first`,
    left !== null && `${ Math.round( left ) }% left`,
    // Its CLI only answers for this computer's own login, so a full one is not skipped
    agent === `antigravity` && name !== OWN_LOGIN && `Limits unknown`,
    expires_at && ( expires_at <= now ? `Expired ${ day( expires_at ) }` : `Expires ${ day( expires_at ) }` ),
].filter( Boolean ).join( ` · ` )

/**
 * What the confirm says before a subscription goes, and whether it can go:
 * running Codex and Antigravity threads can't move to another one.
 * @param {Object} subscription - `{ agent, name }`
 * @param {Object[]} sessions - Live sessions
 * @returns {{ blocked: boolean, text: string }}
 */
export const removal = ( { agent, name }, sessions ) => {

    const names = sessions.filter( session => session.live && session.agent === agent && session.account === name ).map( session => session.name )
    if( !names.length ) return { blocked: false, text: agent === `claude`
        ? `No running thread uses it. To use it again, sign in here${ name === OWN_LOGIN ? ` and give it a name` : `` }.`
        : `Closed threads that used it can't go on until you add it again under the same name.` }

    const one = names.length === 1
    const used = `Used by ${ names.length } running ${ one ? `thread` : `threads` }: ${ names.join( `, ` ) }.`
    if( agent !== `claude` ) return { blocked: true, text: `${ used } Close ${ one ? `it` : `them` } first, or switch the subscription off so no new thread uses it.` }
    return { blocked: false, text: `${ used } ${ one ? `It keeps` : `They keep` } running until restarted, then ${ one ? `moves` : `move` } to another subscription.` }

}
