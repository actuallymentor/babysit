import { CLAUDE_TOKEN_PATTERN, adopt_managed_token, drop_claude_token, has_managed_token } from '../cli/claude_token.js'
import { list_claude_accounts, remove_account, save_account, validate_account_name } from '../cli/claude_accounts.js'
import { list_logins, LOGIN_AGENTS, remove_login, save_login } from './logins.js'
import { DEFAULT_ACCOUNT, forget_ranked, save_order, save_paused } from './rank.js'

/*
 * What Babysit Web › Settings › Subscriptions shows and changes (admin only).
 * Names and dates leave the host; tokens and login files never do.
 */

/** Agents with subscriptions, in the order the page shows them. */
export const SUBSCRIPTION_AGENTS = [ `claude`, ...LOGIN_AGENTS ]

const accounts_of = agent => {
    if( agent !== `claude` ) return list_logins( agent )
    // `babysit auth init` may have saved one after this process read the rc
    adopt_managed_token()
    return list_claude_accounts()
}

/**
 * Refuse a name that differs from an existing one in case only: on a Mac both are the same folder.
 * @param {string} agent - Agent name
 * @param {string} name - New name
 * @param {string[]} [known] - Existing names
 */
export const refuse_lookalike = ( agent, name, known = accounts_of( agent ).map( account => account.name ) ) => {
    const twin = known.find( other => other !== name && other.toLowerCase() === name.toLowerCase() )
    if( twin ) throw new Error( `There is already a ${ agent } subscription named ${ twin }` )
}

/**
 * Every subscription, in rank order per agent.
 * @returns {Array<{ agent: string, name: string, default: boolean, paused: boolean, added_at: string|null, expires_at: string|null, removable: boolean }>}
 */
export const published_subscriptions = () => SUBSCRIPTION_AGENTS.flatMap( agent => accounts_of( agent ).map( ( { name, paused, added_at, expires_at } ) => ( {
    agent, name, paused,
    default: name === DEFAULT_ACCOUNT,
    added_at: added_at || null,
    expires_at: expires_at || null,
    // This computer's own login is not Babysit's to delete, except the token block Babysit wrote
    removable: name !== DEFAULT_ACCOUNT || agent === `claude` && has_managed_token(),
} ) ) )

/**
 * Keep what a finished sign-in wrote. The same name replaces the earlier login.
 * @param {string} agent - Agent name
 * @param {string} name - Subscription name
 * @param {string} login - Setup-token (Claude) or login file text
 */
export const save_subscription = ( agent, name, login ) => {
    validate_account_name( name )
    if( name === DEFAULT_ACCOUNT ) throw new Error( `"${ DEFAULT_ACCOUNT }" is this computer's own login; pick another name` )
    refuse_lookalike( agent, name )
    if( agent !== `claude` ) return save_login( agent, name, login )
    if( !CLAUDE_TOKEN_PATTERN.test( login ) ) throw new Error( `Claude returned no setup-token` )
    save_account( name, login )
}

const drop = ( agent, name ) => {
    if( agent !== `claude` ) remove_login( agent, name )
    else if( name === DEFAULT_ACCOUNT ) drop_claude_token()
    else remove_account( name )
}

/**
 * Reorder, pause, unpause or remove.
 * @param {Object} request - `{ op, agent, name?, names? }`, shape-checked by the protocol
 * @returns {string} What to tell the admin
 */
export const change_subscription = ( { op, agent, name, names } ) => {

    if( op === `order` ) {
        // Only names that exist: the page may be a moment behind
        const known = accounts_of( agent ).map( account => account.name )
        save_order( agent, [ ...names.filter( wanted => known.includes( wanted ) ), ...known.filter( other => !names.includes( other ) ) ] )
        return `Order saved`
    }

    const found = published_subscriptions().find( entry => entry.agent === agent && entry.name === name )
    if( !found ) throw new Error( `No ${ agent } subscription named ${ name }` )

    if( op !== `remove` ) {
        save_paused( agent, name, op === `pause` )
        return op === `pause` ? `Paused ${ name }` : `${ name } is on again`
    }

    if( !found.removable ) throw new Error( `This computer's own login can be paused, not removed` )
    // First: with an unreadable ranking nothing is removed
    forget_ranked( agent, name )
    drop( agent, name )
    // Running monitors still have the removed token in their environment: a pause reaches them
    if( agent === `claude` && name === DEFAULT_ACCOUNT ) save_paused( agent, name, true )
    return `Removed ${ name }`

}
