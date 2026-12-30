import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { BABYSIT_DIR } from '../utils/paths.js'
import { within_deadline } from '../utils/deadline.js'
import { write_atomic_json } from '../web_bridge/files.js'
import { claude_header_request } from '../docker/assets/usage/providers.mjs'
import { collect_usage } from '../docker/assets/usage/command.mjs'
import { CLAUDE_TOKEN_ENV, claude_api_route } from './claude_token.js'
import { find_user, is_admin } from '../users/store.js'
import { user_accounts_path } from '../users/files.js'
import { SUPPORTED_AGENTS } from '../agents/index.js'
import { DEFAULT_ACCOUNT, apply_ranking, forget_ranked, pick_ranked, read_ranking } from '../subscriptions/rank.js'
import { codex_account_logins } from '../subscriptions/logins.js'

/*
 * Several Claude subscriptions, each a named `claude setup-token`. The token in
 * ~/.babysitrc stays the implicit `default` account, so single-token users
 * change nothing. Named tokens live in a 0600 registry under the state dir and
 * reach a container only as a staged file (never `docker run -e`).
 */

export { DEFAULT_ACCOUNT }
export const ACCOUNTS_PATH = join( BABYSIT_DIR, `claude-accounts.json` )
export const ACCOUNT_USAGE_PATH = join( BABYSIT_DIR, `claude-account-usage.json` )

/**
 * A person's own named-token registry, same format as the admin's: the admin's
 * is ACCOUNTS_PATH, a Babysit Web colleague's lives under ~/.babysit/users/<id>/.
 * @param {string|undefined} owner - User id (missing = admin)
 * @returns {string} Registry path
 */
export const accounts_path_for = owner => is_admin( owner ) ? ACCOUNTS_PATH : user_accounts_path( owner )

// Quota headers cost one output token per account, so launches reuse a recent read
export const ACCOUNT_USAGE_TTL_MS = 5 * 60_000

// A launch picks from the last known reading rather than wait longer on a slow or throttled endpoint
const LAUNCH_PROBE_DEADLINE_MS = 1_000

const ACCOUNT_NAME = /^[a-z0-9][a-z0-9_.-]{0,31}$/i
const YEAR_MS = 365 * 24 * 3600_000
const RC_STAMP = /^# Claude setup-token from babysit auth init, (\d{4}-\d{2}-\d{2}); expires ~(\d{4}-\d{2}-\d{2})/m

// Missing or corrupt files read as null
const read_json = path => {
    try {
        return JSON.parse( readFileSync( path, `utf8` ) )
    } catch {
        return null
    }
}

const write_private_json = ( path, value ) => {
    mkdirSync( join( path, `..` ), { recursive: true } )
    write_atomic_json( path, value )
}

// The cache never stores tokens; a hash ties each reading to the token that bought it
const token_hash = token => createHash( `sha256` ).update( token ).digest( `hex` ).slice( 0, 16 )

/**
 * Throw unless the name is a short, shell- and filename-safe word.
 * @param {string} name - Account name
 * @returns {string} The name
 */
export const validate_account_name = name => {
    if( typeof name !== `string` || !ACCOUNT_NAME.test( name ) ) throw new Error( `Account names are 1-32 letters, digits, ".", "_" or "-" (got ${ JSON.stringify( name ) })` )
    return name
}

/**
 * Read the named-token registry. Missing or corrupt files mean no accounts.
 * @param {Object} [options]
 * @param {string} [options.path] - Registry path
 * @returns {{ version: number, accounts: Object }}
 */
export const read_account_registry = ( { path = ACCOUNTS_PATH } = {} ) => {
    const parsed = read_json( path )
    return parsed?.version === 1 && parsed.accounts && typeof parsed.accounts === `object`
        ? parsed
        : { version: 1, accounts: {} }
}

/**
 * Add or replace a named setup-token. The registry is rewritten atomically at 0600.
 * @param {string} name - Account name (not `default`: that one lives in ~/.babysitrc)
 * @param {string} token - Proven setup-token
 * @param {Object} [options] - Path and clock seams
 * @returns {string} Registry path
 */
export const save_account = ( name, token, { path = ACCOUNTS_PATH, now = new Date() } = {} ) => {

    validate_account_name( name )
    if( name.toLowerCase() === DEFAULT_ACCOUNT ) throw new Error( `"${ DEFAULT_ACCOUNT }" is the ~/.babysitrc token; save it without --name` )
    // Colleague grants name Claude accounts and agents in one list
    if( SUPPORTED_AGENTS.includes( name.toLowerCase() ) ) throw new Error( `"${ name }" is an agent's name; pick another for this subscription` )

    const registry = read_account_registry( { path } )
    registry.accounts[ name ] = {
        token,
        added_at: now.toISOString(),
        expires_at: new Date( now.getTime() + YEAR_MS ).toISOString(),
    }
    write_private_json( path, registry )
    return path

}

/**
 * Remove a named account and its cached usage.
 * @param {string} name - Account name
 * @param {Object} [options] - Path seams
 * @returns {boolean} Whether the account existed
 */
export const remove_account = ( name, { path = ACCOUNTS_PATH, usage_path = ACCOUNT_USAGE_PATH } = {} ) => {

    const registry = read_account_registry( { path } )
    if( !registry.accounts[ name ] ) return false

    delete registry.accounts[ name ]
    write_private_json( path, registry )

    const cache = read_json( usage_path )
    if( cache?.[ name ] ) {
        delete cache[ name ]
        write_private_json( usage_path, cache )
    }
    return true

}

// The named tokens of one registry file
const named_accounts = path => Object.entries( read_account_registry( { path } ).accounts )
    .filter( ( [ name, entry ] ) => ACCOUNT_NAME.test( name ) && typeof entry?.token === `string` )
    .map( ( [ name, entry ] ) => ( { name, token: entry.token, added_at: entry.added_at || null, expires_at: entry.expires_at || null } ) )

/**
 * Every usable account: the rc token as `default` first, then named tokens.
 * A named token equal to the rc token is the same subscription and is folded in.
 *
 * A colleague (`owner`) sees only what they may use: their own registry, then
 * the admin's accounts named in their `logins` grant (`default` = the admin's
 * rc token, read from the host env since their session env drops rc names).
 * Launches, restarts and the account auto-switch all pick from this list, in
 * the order set in Babysit Web › Settings › Subscriptions. Paused ones stay
 * listed (their running sessions still need them) and are never picked.
 * @param {Object} [options] - Environment, registry, rc, ranking and owner seams
 * @returns {Array<{ name: string, token: string, added_at: string|null, expires_at: string|null, paused: boolean }>}
 */
export const list_claude_accounts = ( {
    env = process.env,
    path = ACCOUNTS_PATH,
    rc_path = join( homedir(), `.babysitrc` ),
    owner,
    user_path = accounts_path_for( owner ),
    host_env = process.env,
    find = find_user,
    ranking = read_ranking(),
} = {} ) => {

    if( !is_admin( owner ) ) {
        // A disabled colleague keeps their logins: they can't launch (launch_refusal),
        // but the admin may still resume or restart their threads on them
        const user = find( owner )
        if( !user ) return []
        // The ranking is the admin's: a colleague's own logins go first, unranked
        const own = named_accounts( user_path ).map( account => ( { ...account, paused: false } ) )
        const shared = list_claude_accounts( { env: host_env, path, rc_path, ranking } )
            .filter( account => user.grants.logins.includes( account.name ) && !SUPPORTED_AGENTS.includes( account.name ) && !own.some( mine => mine.name === account.name ) )
        return [ ...own, ...shared ]
    }

    const named = named_accounts( path )

    const default_token = env[ CLAUDE_TOKEN_ENV ]
    if( !default_token ) return apply_ranking( `claude`, named, ranking )

    // The managed rc block carries its own mint and expiry dates
    const [ , added, expires ] = existsSync( rc_path ) ? readFileSync( rc_path, `utf8` ).match( RC_STAMP ) || [] : []
    const fallback = { name: DEFAULT_ACCOUNT, token: default_token, added_at: added || null, expires_at: expires || null }
    return apply_ranking( `claude`, [ fallback, ...named.filter( account => account.token !== default_token ) ], ranking )

}

/**
 * Remaining share of the tightest rate window: min over windows of 100 − used.
 * @param {Array<Object>} limits - Normalised limits with used_percent
 * @returns {number|null} 0–100, or null when no window reported a share
 */
export const account_headroom = ( limits = [] ) => {
    const used = limits.map( limit => limit.used_percent ).filter( value => typeof value === `number` && Number.isFinite( value ) )
    return used.length ? Math.max( 0, 100 - Math.max( ...used ) ) : null
}

/**
 * Read each account's quota headers, reusing cached readings younger than max_age_ms.
 * Fresh readings are written back so the next launch or dashboard frame is free.
 * @param {Array<Object>} accounts - From list_claude_accounts
 * @param {Object} [options]
 * @param {number} [options.max_age_ms] - Cache tolerance; 0 always probes
 * @param {number|null} [options.deadline_ms] - Wait at most this long, then use the last known reading
 * @param {Function} [options.request] - Header probe seam (claude_header_request)
 * @param {string} [options.cache_path] - Usage cache path
 * @param {Function} [options.now] - Clock seam
 * @returns {Promise<Array<{ name, status, limits, message, fetched_at, headroom }>>}
 */
export const probe_accounts = async ( accounts, {
    max_age_ms = ACCOUNT_USAGE_TTL_MS,
    deadline_ms = null,
    request = token => claude_header_request( token, { timeout_ms: 10_000 } ),
    cache_path = ACCOUNT_USAGE_PATH,
    now = () => Date.now(),
} = {} ) => {

    const cache = read_json( cache_path ) || {}

    // Each reading lands on its own, so one that outlives a deadline still refreshes the cache
    const remember = ( name, reading ) => write_private_json( cache_path, { ...read_json( cache_path ), [ name ]: reading } )

    const readings = await Promise.all( accounts.map( async ( { name, token } ) => {

        const hash = token_hash( token )
        const cached = cache[ name ]?.token_hash === hash ? cache[ name ] : null
        if( cached && now() - Date.parse( cached.fetched_at ) < max_age_ms ) return { name, ...cached }

        const fetched_at = new Date( now() ).toISOString()
        const fetching = request( token )
            .then( limits => ( { status: `ok`, limits, message: null } ) )
            .catch( error => ( { status: `error`, limits: [], message: error.message } ) )
            .then( reading => {
                // Errors are not cached: the next launch retries instead of trusting a blip
                if( reading.status === `ok` ) remember( name, { token_hash: hash, fetched_at, ...reading } )
                return { name, token_hash: hash, fetched_at, ...reading }
            } )

        // With a deadline, a slow or failed probe falls back to the last known reading, else to unknown headroom
        if( !deadline_ms ) return fetching
        const fallback = () => cached ? { name, ...cached } : { name, status: `error`, limits: [], message: `Usage probe still running`, fetched_at }
        const reading = await within_deadline( fetching, deadline_ms, fallback )
        return reading.status === `ok` ? reading : fallback()

    } ) )

    return readings.map( ( { token_hash: _hash, ...reading } ) => ( { ...reading, headroom: account_headroom( reading.limits ) } ) )

}

/**
 * Last cached reading per account, whatever its age. Spends nothing.
 * @param {Object} [options] - Cache path seam
 * @returns {Object} name → { fetched_at, limits, headroom }
 */
export const cached_account_usage = ( { cache_path = ACCOUNT_USAGE_PATH } = {} ) => Object.fromEntries(
    Object.entries( read_json( cache_path ) || {} ).map( ( [ name, { fetched_at, limits = [] } ] ) => [ name, { fetched_at, limits, headroom: account_headroom( limits ) } ] )
)

/**
 * The first reading with room left, in rank order; when all are low, the one
 * with most. Accounts that could not be read never win over one that could.
 * @param {Array<Object>} readings - From probe_accounts, in rank order
 * @returns {Object|null} Winning reading
 */
export const pick_account = ( readings = [] ) => pick_ranked( readings )

/**
 * The accounts a pick may land on.
 * @param {Array<Object>} accounts - From list_claude_accounts
 * @returns {Array<Object>}
 */
export const active_accounts = accounts => accounts.filter( ( { paused } ) => !paused )

// Restarts often follow a limit hit: a 5-minute-old reading may hide a spent account
const RESTART_PROBE_MAX_AGE_MS = 60_000

/**
 * Name of the account a restart moves a session to: the first in rank order
 * with room left. False with a single account or no readable quota, so the
 * session keeps the one it has (unless that is paused: see resolve_launch_account).
 * @param {Object} [seams] - list/probe seams, and the session `owner` (missing = admin)
 * @returns {Promise<string|false>}
 */
export const best_ranked_account = async ( { list = list_claude_accounts, probe = probe_accounts, route = claude_api_route, owner } = {} ) => {

    const all = list( { owner } )
    const accounts = active_accounts( all )
    // Thrown before the restart closes anything: the launch would refuse it. An API route needs none
    if( !accounts.length && !route() ) throw new Error( `${ all.length ? `Every Claude subscription is paused; switch one on` : `No Claude subscription is left; add one` } in Babysit Web › Settings › Subscriptions` )
    if( accounts.length < 2 ) return false
    return pick_account( await probe( accounts, { max_age_ms: RESTART_PROBE_MAX_AGE_MS } ) )?.name || false

}

/**
 * Refuse an unknown or paused account before a restart closes the session; the launch would refuse it after.
 * @param {string} name - `--account`
 * @param {Object} [options] - `{ list, owner }`
 */
export const refuse_unusable_account = ( name, { list = list_claude_accounts, owner } = {} ) => {
    const account = list( { owner } ).find( entry => entry.name === name )
    if( !account ) throw new Error( `Unknown Claude account "${ name }" (babysit auth accounts)` )
    if( account.paused ) throw new Error( `Claude account "${ name }" is paused; switch it on in Babysit Web › Settings › Subscriptions` )
}

/**
 * Account for a Claude launch: an explicit choice, else the resumed session's,
 * else the only one, else the first in rank order with room left. A paused
 * account is none of these.
 * @param {Object} options
 * @param {string|false} [options.requested] - `--account` value
 * @param {string|null} [options.stored] - Resumed session's claude_account
 * @param {Object} [options.seams] - list/probe seams
 * @returns {Promise<{ account: Object|null, reason: string }>} account null: no setup-token registered
 */
export const resolve_launch_account = async ( { requested = false, stored = null } = {}, {
    list = list_claude_accounts,
    probe = probe_accounts,
} = {} ) => {

    const accounts = list()
    const find = name => accounts.find( account => account.name === name ) || null

    if( requested ) {
        const account = find( requested )
        if( !account ) throw new Error( `Unknown Claude account "${ requested }". Known: ${ accounts.map( ( { name } ) => name ).join( `, ` ) || `none` } (babysit auth accounts)` )
        if( account.paused ) throw new Error( `Claude account "${ requested }" is paused; switch it on in Babysit Web › Settings › Subscriptions` )
        return { account, reason: `requested` }
    }

    if( stored && find( stored ) && !find( stored ).paused ) return { account: find( stored ), reason: `resumed` }

    // One account is used as is
    const active = active_accounts( accounts )
    if( accounts.length && !active.length ) return { account: null, reason: `all paused` }
    if( active.length < 2 ) return { account: active[ 0 ] || null, reason: `single account` }

    const best = pick_account( await probe( active, { deadline_ms: LAUNCH_PROBE_DEADLINE_MS } ) )
    return best
        ? { account: find( best.name ), reason: `first with room (${ best.headroom }% left)` }
        : { account: active[ 0 ], reason: `no readable quota; using the first account` }

}

// Set in the account env file: the entrypoint moves the token into Claude's credentials file
export const HOT_SWAP_ENV = `BABYSIT_CLAUDE_HOT_SWAP`

/**
 * Credential mounts for a chosen account: a private env file the launcher
 * copies in with `docker cp`, sourced after ~/.babysitrc so it wins. Every
 * account is hot-swappable: the entrypoint moves the token into Claude's
 * credentials file, which Claude re-reads before every request, so a limit
 * switches subscriptions in place instead of restarting the session.
 * @param {Object|null} account - Chosen account
 * @returns {Object[]} `account_env` mounts
 */
export const account_credential_mounts = account => {

    if( !account ) return []

    const mount = ( key, value ) => ( { type: `account_env`, key, value, account: account.name } )
    // The launch gate reads the (estimated) expiry; it never reaches the file
    const token = { ...mount( CLAUDE_TOKEN_ENV, account.token ), ...account.expires_at && { expires_at: account.expires_at } }
    return [ token, mount( HOT_SWAP_ENV, `1` ) ]

}

/**
 * Lines for the account env file, the same shape babysit-claude-token reads.
 * @param {Object} account - Account with token
 * @returns {string} KEY=value lines
 */
export const hot_swap_env_file = account => account_credential_mounts( account )
    .map( ( { key, value } ) => `${ key }=${ value }\n` )
    .join( `` )

/**
 * probe_accounts' shape from the cache alone. Spends nothing, never waits:
 * a non-Claude launch picks a nested-claude account without a request.
 * @param {Array<Object>} accounts - From list_claude_accounts
 * @param {Object} [options] - Cache path seam
 * @returns {Promise<Array<Object>>} Readings; uncached accounts read as unknown
 */
export const cached_account_readings = async ( accounts, { cache_path = ACCOUNT_USAGE_PATH } = {} ) => {
    const usage = cached_account_usage( { cache_path } )
    return accounts.map( ( { name } ) => usage[ name ]
        ? { name, status: `ok`, message: null, ...usage[ name ] }
        : { name, status: `error`, limits: [], message: `No cached reading`, headroom: null } )
}

/**
 * The Claude login a session stages, whatever its frontend: Codex and
 * OpenCode sessions get one too, for nested `claude` calls. A configured API
 * key, Bedrock, Vertex or Foundry route outranks any token and needs none.
 * Otherwise the chosen setup-token account rides in as hot-swap mounts.
 * @param {Object} [options]
 * @param {string|false} [options.requested] - `--account` value
 * @param {string|null} [options.stored] - Resumed session's claude_account
 * @param {boolean} [options.probe_quota=true] - Probe quota (Claude launches); false reads the cache only
 * @param {Object} [options.env=process.env] - Environment without the session's excluded ~/.babysitrc variables
 * @param {string} [options.owner] - Session owner: a colleague only gets accounts they may use
 * @param {Object} [seams] - list/probe/route/cached seams
 * @returns {Promise<{ account: Object|null, route: string|null, reason: string, mounts: Object[] }>}
 */
export const resolve_claude_login = async ( { requested = false, stored = null, probe_quota = true, env = process.env, owner } = {}, {
    list = list_claude_accounts,
    probe = probe_accounts,
    route = claude_api_route,
    cached = cached_account_readings,
} = {} ) => {

    // An excluded ~/.babysitrc token or API key is no login for this session
    const api_route = route( { env } )
    if( api_route && !requested ) return { account: null, route: api_route, reason: `${ api_route } route`, mounts: [] }

    const { account, reason } = await resolve_launch_account( { requested, stored }, {
        list: () => list( { env, owner } ),
        probe: probe_quota ? probe : accounts => cached( accounts ),
    } )
    return { account, route: api_route, reason, mounts: account_credential_mounts( account ) }

}

/**
 * Per-account Claude usage in collect_usage's shape, so `babysit usage`,
 * `babysit watch`, and a per-session USAGE column (keyed on
 * session.claude_account) share one source. Cached for ACCOUNT_USAGE_TTL_MS.
 * @param {Object} [options] - max_age_ms plus list/probe seams
 * @returns {Promise<{ fetched_at: string, agents: Object[] }>} One `claude` entry per account, each with `account`
 */
export const account_usage_report = async ( { max_age_ms = ACCOUNT_USAGE_TTL_MS, list = list_claude_accounts, probe = probe_accounts } = {} ) => {

    const readings = await probe( list(), { max_age_ms } )

    // A dead named token is re-minted under its own name
    const remint_hint = ( name, message ) => name === DEFAULT_ACCOUNT ? message : message.replace( `--claude-token`, `--claude-token --name ${ name }` )

    return {
        fetched_at: new Date().toISOString(),
        agents: readings.map( ( { name, status, limits, message, fetched_at } ) => ( {
            agent: `claude`,
            provider: `anthropic`,
            account: name,
            fetched_at,
            status,
            limits,
            ...message ? { message: remint_hint( name, message ) } : {},
            ...status === `ok` ? { source: `Claude rate-limit headers (1-token request)` } : {},
        } ) ),
    }

}

/**
 * collect_usage's `claude_accounts` hook: per-account entries, null (the single
 * unchanged entry) with only this computer's own token.
 * @param {Object} [options] - max_age_ms plus list/probe seams
 * @returns {Function} Async hook
 */
export const claude_account_entries = ( { max_age_ms = ACCOUNT_USAGE_TTL_MS, list = list_claude_accounts, probe = probe_accounts } = {} ) => async () => {

    // A paused account is not probed: each reading costs a request on it
    const accounts = list()
    if( accounts.every( ( { name, paused } ) => name === DEFAULT_ACCOUNT && !paused ) ) return null

    const { agents } = await account_usage_report( { max_age_ms, list: () => active_accounts( accounts ), probe } )
    return agents

}

/**
 * collect_usage, with Claude and Codex split per account when two or more exist.
 * @param {Object} [options] - collect_usage options plus max_age_ms
 * @returns {Promise<Object>} Usage report
 */
export const collect_account_usage = ( { max_age_ms = ACCOUNT_USAGE_TTL_MS, ...options } = {} ) => collect_usage( {
    ...options,
    claude_accounts: claude_account_entries( { max_age_ms } ),
    codex_accounts: codex_account_logins(),
} )

const day = value => value ? String( value ).slice( 0, 10 ) : `-`

/**
 * One row per account for `babysit auth accounts`. Never includes tokens.
 * @param {Array<Object>} accounts - From list_claude_accounts
 * @param {Object} usage - From cached_account_usage
 * @param {number} [now] - Epoch ms for the reading's age
 * @returns {string} Aligned table ending in a newline
 */
export const format_accounts_table = ( accounts, usage, now = Date.now() ) => {

    // Minutes under an hour, hours under two days, then days
    const age = fetched_at => {
        const minutes = Math.max( 0, Math.round( ( now - Date.parse( fetched_at ) ) / 60_000 ) )
        if( minutes < 60 ) return `${ minutes }m`
        if( minutes < 2_880 ) return `${ Math.round( minutes / 60 ) }h`
        return `${ Math.round( minutes / 1_440 ) }d`
    }
    const headroom = name => {
        const reading = usage[ name ]
        if( reading?.headroom === null || reading?.headroom === undefined ) return `unknown`
        return `${ reading.headroom }% left (${ age( reading.fetched_at ) } ago)`
    }

    const rows = [
        [ `NAME`, `ADDED`, `EXPIRES`, `HEADROOM` ],
        ...accounts.map( ( { name, added_at, expires_at, paused } ) => [ name, day( added_at ), day( expires_at ), paused ? `paused` : headroom( name ) ] ),
    ]
    const widths = rows[ 0 ].map( ( _, column ) => Math.max( ...rows.map( row => row[ column ].length ) ) )
    return rows.map( row => row.map( ( cell, column ) => cell.padEnd( widths[ column ] ) ).join( `  ` ).trimEnd() ).join( `\n` ) + `\n`

}

/**
 * `babysit auth accounts [remove <name>]`.
 * @param {Object} cmd - Parsed command with account_verb and account_name
 * @param {Object} [options] - Output and registry seams
 * @returns {Promise<number>} Exit code
 */
export const cmd_auth_accounts = async ( cmd, {
    output = process.stdout,
    list = list_claude_accounts,
    usage = cached_account_usage,
    remove = remove_account,
    forget = forget_ranked,
} = {} ) => {

    if( cmd.account_verb === `remove` ) {
        if( cmd.account_name === DEFAULT_ACCOUNT ) {
            output.write( `"${ DEFAULT_ACCOUNT }" is the ${ CLAUDE_TOKEN_ENV } export in ~/.babysitrc; delete that block to drop it.\n` )
            return 1
        }
        const removed = remove( cmd.account_name )
        if( removed ) forget( `claude`, cmd.account_name )
        output.write( removed ? `Removed Claude account "${ cmd.account_name }".\n` : `No Claude account named "${ cmd.account_name }".\n` )
        return removed ? 0 : 1
    }

    const accounts = list()
    if( !accounts.length ) {
        output.write( `No Claude accounts. Add one: babysit auth init --claude-token [--name <account>]\n` )
        return 0
    }

    output.write( format_accounts_table( accounts, usage() ) )
    if( accounts.length > 1 ) output.write( `Used from the top. Reorder or pause: Babysit Web › Settings › Subscriptions.\n` )
    if( accounts.length < 2 ) output.write( `One account: every session uses it. Add another with babysit auth init --claude-token --name <account>.\n` )
    return 0

}
