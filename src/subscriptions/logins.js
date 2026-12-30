import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'

import { SUPPORTED_AGENTS, get_agent, has_logins } from '../agents/index.js'
import { credential_env_keys, credential_sources, resolve_credential_file } from '../credentials/paths.js'
import { read_keychain_item } from '../credentials/keychain.js'
import { BABYSIT_DIR } from '../utils/paths.js'
import { ACCOUNT_USAGE_FILENAME, web_bridge_paths, WEB_BRIDGE_DIR } from '../web_bridge/paths.js'
import { DEFAULT_ACCOUNT, apply_ranking, pick_ranked, read_ranking } from './rank.js'

/*
 * Extra logins for agents that sign in with a file (Codex, Antigravity): one
 * folder per subscription, holding the file the agent's own CLI wrote. The
 * credential sync treats it like the host's own file, so refreshed tokens come
 * back to it. A thread keeps the login it started with: Codex encrypts its
 * reasoning per organization, so another account may not be able to resume it.
 */

export const LOGINS_DIR = join( BABYSIT_DIR, `logins` )

/** Agents that take several file logins. */
export const LOGIN_AGENTS = SUPPORTED_AGENTS.filter( has_logins )

// Usage older than this says nothing about now
const USAGE_FRESH_MS = 30 * 60_000

/**
 * Where a named login's file lives.
 * @param {string} agent - Agent name
 * @param {string} name - Login name (validated where it enters)
 * @param {string} [root] - Logins root
 * @returns {string}
 */
export const login_file = ( agent, name, root = LOGINS_DIR ) => join( root, agent, name, basename( get_agent( agent ).container_paths.creds ) )

// ChatGPT's account id, in Codex's file only
const account_id_in = text => {
    try {
        return JSON.parse( text )?.tokens?.account_id || null
    } catch {
        return null
    }
}

/**
 * Save a login's file, replacing an earlier one with the same name in place.
 * @param {string} agent - Agent name
 * @param {string} name - Login name
 * @param {string} content - What the agent's CLI wrote
 * @param {string} [root] - Logins root
 */
export const save_login = ( agent, name, content, root = LOGINS_DIR ) => {
    const path = login_file( agent, name, root )
    // Threads of the old account follow this file: another account needs its own name
    const [ before, after ] = [ existsSync( path ) ? readFileSync( path, `utf8` ) : null, content ].map( account_id_in )
    if( before && after && before !== after ) throw new Error( `"${ name }" is another ${ agent } account; add this one under a new name` )
    mkdirSync( join( path, `..` ), { recursive: true, mode: 0o700 } )
    const fresh = `${ path }.new`
    writeFileSync( fresh, content, { mode: 0o600 } )
    chmodSync( fresh, 0o600 )
    renameSync( fresh, path )
}

/**
 * Remove a named login. The caller makes sure no running thread uses it.
 * @param {string} agent - Agent name
 * @param {string} name - Login name
 * @param {string} [root] - Logins root
 * @returns {boolean} Whether it existed
 */
export const remove_login = ( agent, name, root = LOGINS_DIR ) => {
    if( !existsSync( login_file( agent, name, root ) ) ) return false
    rmSync( join( root, agent, name ), { recursive: true, force: true } )
    return true
}

// The page is published often; asking the OS keyring each time would block the dispatcher
const KEYRING_FRESH_MS = 5 * 60_000
const keyring_reads = new Map()
const keyring_has_login = ( agent, source ) => {
    const last = keyring_reads.get( agent )
    if( last && Date.now() - last.at < KEYRING_FRESH_MS ) return last.present
    const present = read_keychain_item( source ).state === `present`
    keyring_reads.set( agent, { at: Date.now(), present } )
    return present
}

/**
 * Whether this computer itself is signed in to an agent.
 * @param {string} agent - Agent name
 * @param {Object} [options] - Environment and keyring seams
 * @returns {boolean}
 */
export const has_own_login = ( agent, { env = process.env, keyring = keyring_has_login } = {} ) => {
    const adapter = get_agent( agent )
    if( credential_env_keys( adapter ).some( key => env[ key ] ) ) return true
    return credential_sources( adapter ).some( source => source.file
        ? existsSync( resolve_credential_file( source.file ) )
        : keyring( agent, source ) )
}

const saved_logins = ( agent, root ) => {
    const folder = join( root, agent )
    if( !existsSync( folder ) ) return []
    return readdirSync( folder )
        .filter( name => existsSync( login_file( agent, name, root ) ) )
        .map( name => ( { name, file: login_file( agent, name, root ), added_at: lstatSync( join( folder, name ) ).birthtime.toISOString() } ) )
}

/**
 * Every login of one agent in rank order: this computer's own (`file: null`), then the added ones.
 * @param {string} agent - Agent name
 * @param {Object} [options] - `{ root, ranking, env, own }`
 * @returns {Array<{ name: string, file: string|null, added_at: string|null, paused: boolean }>}
 */
export const list_logins = ( agent, { root = LOGINS_DIR, ranking = read_ranking(), env = process.env, own = name => has_own_login( name, { env } ) } = {} ) => apply_ranking( agent, [
    ...own( agent ) ? [ { name: DEFAULT_ACCOUNT, file: null, added_at: null } ] : [],
    ...saved_logins( agent, root ),
], ranking )

/**
 * What the last usage read (account-usage.json, kept fresh by the monitors) says per login. Spends nothing.
 * @param {string} agent - Agent name
 * @param {Object[]} logins - From list_logins
 * @param {Object} [options] - `{ path, now }`
 * @returns {Object[]} Readings for pick_ranked, in the same order
 */
export const login_readings = ( agent, logins, { path = join( web_bridge_paths( WEB_BRIDGE_DIR ).state, ACCOUNT_USAGE_FILENAME ), now = Date.now() } = {} ) => {

    let report = null
    try {
        report = JSON.parse( readFileSync( path, `utf8` ) )
    } catch {
        // No bridge, no usage: every login reads as unknown
    }
    const fresh = now - Date.parse( report?.fetched_at ) < USAGE_FRESH_MS

    return logins.map( ( { name } ) => {
        const entry = fresh && report.agents?.find( usage => usage.agent === agent && ( usage.account || DEFAULT_ACCOUNT ) === name )
        const used = ( entry?.limits || [] ).map( limit => limit.used_percent ).filter( Number.isFinite )
        return { name, status: used.length ? `ok` : `unknown`, headroom: used.length ? Math.max( 0, 100 - Math.max( ...used ) ) : null }
    } )

}

// With nothing added there is nothing to choose, so no need to ask the OS keyring
const launchable = env => agent => list_logins( agent, { env, ...!saved_logins( agent, LOGINS_DIR ).length && { own: () => true } } )

/**
 * The login one agent uses in a new launch.
 * @param {string} agent - Agent name
 * @param {Object} [options]
 * @param {string|false} [options.requested] - Picked by hand (`--account`)
 * @param {string|null} [options.stored] - The login this conversation started with: kept, even when paused
 * @param {Object} [options.env] - The launch's environment: an excluded API key is no login
 * @param {Function} [options.list] - list_logins seam
 * @param {Function} [options.read] - login_readings seam
 * @returns {{ name: string, file: string|null }|null|undefined} null: every login is paused; undefined: there is none to choose
 */
export const choose_login = ( agent, { requested = false, stored = null, env = process.env, list = launchable( env ), read = login_readings } = {} ) => {

    const logins = list( agent )
    const find = name => logins.find( login => login.name === name )

    // A conversation never changes login: refuse, rather than resume it on another account
    if( stored && requested && requested !== stored ) throw new Error( `This ${ agent } thread runs on the subscription "${ stored }" and can't move to another; start a new thread for "${ requested }"` )
    if( stored ) {
        const login = find( stored )
        if( login ) return login
        // This computer's own: the agent itself says when it is signed out
        if( stored === DEFAULT_ACCOUNT ) return { name: DEFAULT_ACCOUNT, file: null }
        throw new Error( `This ${ agent } thread runs on the subscription "${ stored }", which was removed; add it again under that name to go on` )
    }

    if( requested ) {
        const login = find( requested )
        if( !login ) throw new Error( `Unknown ${ agent } subscription "${ requested }". Known: ${ logins.map( ( { name } ) => name ).join( `, ` ) || `none` }` )
        if( login.paused ) throw new Error( `The ${ agent } subscription "${ requested }" is paused; switch it on in Babysit Web › Settings › Subscriptions` )
        return login
    }

    if( !logins.length ) return undefined

    const active = logins.filter( login => !login.paused )
    if( active.length < 2 ) return active[ 0 ] || null
    return find( pick_ranked( read( agent, active ), { unknown_ok: true } ).name )

}

/**
 * The logins a launch stages, for every agent in it (nested calls included):
 * a file path, null for this computer's own, false when all are paused.
 * Only the launched agent's conversation is tied to a login.
 * @param {string} agent - Launched agent
 * @param {Object} [options]
 * @param {string|false} [options.requested] - `--account`, for the launched agent
 * @param {string|null} [options.stored] - The login the resumed or forked conversation runs on
 * @param {Object} [options.env] - The launch's environment
 * @param {Function} [options.choose] - choose_login seam
 * @returns {{ names: Object, files: Object }} `names` go on the session record (false = none), `files` to setup_credentials
 */
export const launch_logins = ( agent, { requested = false, stored = null, env = process.env, choose = choose_login } = {} ) => {
    const chosen = LOGIN_AGENTS
        .map( name => [ name, choose( name, { env, ...name === agent && { requested, stored } } ) ] )
        .filter( ( [ , login ] ) => login !== undefined )
    return {
        names: Object.fromEntries( chosen.map( ( [ name, login ] ) => [ name, login ? login.name : false ] ) ),
        files: Object.fromEntries( chosen.map( ( [ name, login ] ) => [ name, login ? login.file : false ] ) ),
    }
}

/**
 * setup_credentials' `logins` for a running session, from its record.
 * @param {Object} session - Stored session
 * @param {string} [root] - Logins root
 * @returns {Object}
 */
export const session_logins = ( session, root = LOGINS_DIR ) => Object.fromEntries(
    Object.entries( session.logins || {} ).map( ( [ agent, name ] ) => [ agent, name === false ? false : name === DEFAULT_ACCOUNT ? null : login_file( agent, name, root ) ] )
)

/**
 * The subscription a session's own agent runs on, for display.
 * @param {Object|null} session - Stored session
 * @returns {string|null}
 */
export const session_account = session => ( has_logins( session?.agent ) ? session.logins?.[ session.agent ] : session?.claude_account ) || null

// An unreadable file reads as signed out, and leaves the other logins alone
const read_auth = file => {
    try {
        return JSON.parse( readFileSync( file, `utf8` ) ) || {}
    } catch {
        return {}
    }
}

/**
 * collect_usage's `codex_accounts` hook: one entry per Codex login (paused too: reading is free), null with only this computer's own.
 * @param {Object} [options] - `{ list }`
 * @returns {Function} Async hook → `[ { account, auth } ]`; `auth` null = this computer's own login
 */
export const codex_account_logins = ( { list = list_logins } = {} ) => async () => {
    const logins = list( `codex` )
    if( logins.every( ( { file } ) => !file ) ) return null
    return logins.map( ( { name, file } ) => ( { account: name, auth: file && read_auth( file ) } ) )
}
