import { mkdirSync, realpathSync, statSync } from 'fs'
import { homedir } from 'os'
import { dirname, isAbsolute, join, sep } from 'path'

import { DEFAULT_ACCOUNT, list_claude_accounts, save_account, validate_account_name } from '../cli/claude_accounts.js'
import { SUPPORTED_AGENTS } from '../agents/index.js'
import { DEVICE_NAMES } from '../devices/kinds.js'
import { protected_paths, read_mounts } from '../mounts/store.js'
import { user_accounts_path } from '../users/files.js'
import { find_user, is_admin, new_invite, new_user_id, normalize_grants, write_users } from '../users/store.js'
import { MOUNT_NAME, UNSAFE_INPUT_TEXT } from '../web_bridge/protocol.js'

/**
 * Host side of the admin's user console (`user_save`, `user_disable`) and of
 * `login_add`. The dispatcher has already checked who asked (grants.js);
 * this file checks what they asked for. users.json stays host-written only.
 * `babysit web user` (src/cli/web_user.js) saves through the same functions,
 * so the web console and the CLI accept exactly the same profiles.
 */

const MAX_NAME = 60
const MAX_GIT_FIELD = 200
const MAX_SESSION_CAP = 64
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/
const EMAIL = /^[^\s@]+@[^\s@]+$/

/** A profile or login the host refuses; the message is safe to show. */
export class UserError extends Error {}

const refuse = message => {
    throw new UserError( message )
}

const inside = ( inner, outer ) => inner === outer || inner.startsWith( outer.endsWith( sep ) ? outer : `${ outer }${ sep }` )
const overlap = ( first, second ) => inside( first, second ) || inside( second, first )

const real_or_null = path => {
    try {
        return realpathSync( path )
    } catch {
        return null
    }
}

/**
 * Paths no folder grant may overlap: Babysit's control files and Docker
 * sockets (protected_paths), and `~/.agents`, written as given and resolved.
 * @param {Object} [options] - `{ home }`
 * @returns {string[]}
 */
export const guarded_paths = ( { home = homedir() } = {} ) => {
    const agents = join( home, `.agents` )
    return [ ...new Set( [ ...protected_paths( { home } ), agents, real_or_null( agents ) ].filter( Boolean ) ) ]
}

/**
 * Logins a colleague can be granted: the admin's Claude accounts (`default`
 * is the rc token) and every other agent's host login. `claude` itself is
 * not one: its host login never enters a container, accounts do.
 * @returns {string[]}
 */
export const grantable_logins = () => [ ...new Set( [
    DEFAULT_ACCOUNT,
    ...list_claude_accounts().map( account => account.name ),
    ...SUPPORTED_AGENTS.filter( name => name !== `claude` ),
] ) ]

/**
 * Named mounts defined in ~/.babysitrc.yaml.
 * @returns {string[]}
 */
export const grantable_mounts = () => read_mounts().mounts.map( mount => mount.name )

/**
 * Why a set of grants can't be saved, or null. Folders must be exact
 * realpaths of existing folders inside the web roots, and may never hold
 * Babysit's own control files or `~/.agents` (shared read-only with every
 * colleague) nor sit inside them. Mounts and logins must exist on this host
 * (read only when the grants name any).
 * @param {Object} grants - Normalised grants
 * @param {Object} options
 * @param {string[]} options.roots - web.roots
 * @param {string[]} [options.guarded] - Paths no folder grant may overlap (protected_paths + ~/.agents)
 * @param {string[]} [options.mounts] - Known mount names (default: grantable_mounts)
 * @param {string[]} [options.logins] - Known logins (default: grantable_logins)
 * @returns {string|null}
 */
export const grant_problem = ( grants, { roots, guarded = guarded_paths(), mounts, logins } ) => {

    const real_roots = roots.map( real_or_null ).filter( Boolean )

    for( const folder of grants.folders ) {
        if( !isAbsolute( folder ) ) return `Folder grants need absolute paths (got ${ folder })`
        const real = real_or_null( folder )
        if( !real || !statSync( real ).isDirectory() ) return `${ folder } is not an existing folder`
        if( real !== folder ) return `${ folder } is a link or not normalised; grant its real path ${ real }`
        if( !real_roots.some( root => inside( real, root ) ) ) return `${ folder } is outside the web roots`
        const held = guarded.find( path => overlap( real, path ) )
        if( held ) return `${ folder } overlaps ${ held }, which colleagues may not be given`
    }

    const device = grants.devices.find( name => !DEVICE_NAMES.includes( name ) )
    if( device ) return `Unknown device kind ${ device }`
    const mount = grants.mounts.find( entry => !MOUNT_NAME.test( entry.name ) )
    if( mount ) return `Invalid mount name ${ mount.name }`
    const known_mounts = grants.mounts.length ? mounts ?? grantable_mounts() : []
    const unknown_mount = grants.mounts.find( entry => !known_mounts.includes( entry.name ) )
    if( unknown_mount ) return `Unknown mount ${ unknown_mount.name } (babysit mounts)`

    const rc_name = grants.rc_names.find( name => !ENV_NAME.test( name ) )
    if( rc_name ) return `Invalid variable name ${ rc_name }`

    if( grants.logins.includes( `claude` ) ) return `claude is not a login a colleague can hold; grant a Claude account (${ DEFAULT_ACCOUNT } or one from babysit accounts)`
    for( const login of grants.logins ) {
        try {
            validate_account_name( login )
        } catch {
            return `Invalid login name ${ login }`
        }
    }
    const known_logins = grants.logins.length ? logins ?? grantable_logins() : []
    const unknown_login = grants.logins.find( login => !known_logins.includes( login ) )
    if( unknown_login ) return `Unknown login ${ unknown_login }; pick from ${ known_logins.join( `, ` ) }`
    if( grants.session_cap > MAX_SESSION_CAP ) return `The session cap is at most ${ MAX_SESSION_CAP }`

    return null

}

const checked_text = ( value, what, max ) => {
    if( value === undefined ) return ``
    if( typeof value !== `string` || value.length > max || UNSAFE_INPUT_TEXT.test( value ) ) refuse( `Invalid ${ what }` )
    return value.trim()
}

/**
 * Why a colleague's fields can't be saved, or null: a name (unique, any
 * case), an email that looks like one, and grants grant_problem accepts.
 * The web console and `babysit web user` both check through here.
 * @param {Object} fields - `{ name, git_email, grants? }`; no grants = keep the current ones
 * @param {Object} options
 * @param {Object[]} [options.others] - Every other colleague, for the name clash
 * @param {Object} options.checks - grant_problem options `{ roots, guarded?, mounts?, logins? }`
 * @returns {string|null}
 */
export const profile_problem = ( { name, git_email, grants }, { others = [], ...checks } ) => {

    if( !name ) return `A colleague needs a name`
    if( git_email && !EMAIL.test( git_email ) ) return `Git email ${ git_email } does not look like an email address`

    const clash = others.find( user => user.name.toLowerCase() === name.toLowerCase() )
    if( clash ) return `${ clash.id } is already named ${ clash.name }; pick another name`

    return grants ? grant_problem( grants, checks ) : null

}

/**
 * Create or edit a colleague. Create (no `profile.id`) makes a new id and a
 * one-time invite; edit replaces name, git identity, disabled and (when
 * sent) grants, and `invite: true` re-issues a lost invite. An edit without
 * `grants` keeps the current ones. A re-issue also revokes the current
 * sign-in key, so a leaked key stops working at once.
 * @param {Object} profile - `{ id?, name, git_name?, git_email?, grants?, disabled? }`
 * @param {Object} options
 * @param {boolean} [options.invite] - Re-issue an invite on edit
 * @param {string[]} options.roots - web.roots, for folder grants
 * @param {string[]} [options.guarded] - grant_problem seam
 * @param {string[]} [options.mounts] - grant_problem seam (known mounts)
 * @param {string[]} [options.logins] - grant_problem seam (known logins)
 * @param {Object} [options.store] - users store options `{ path, lock_dir }`
 * @param {Function} [options.now=Date.now] - Clock seam
 * @returns {{ user: Object, was: Object|null, invite: string|null }}
 */
export const save_user_profile = ( profile, { invite = false, roots, guarded, mounts, logins, store = {}, now = Date.now } ) => {

    const name = checked_text( profile.name, `name`, MAX_NAME )
    const git_name = checked_text( profile.git_name, `git name`, MAX_GIT_FIELD )
    const git_email = checked_text( profile.git_email, `git email`, MAX_GIT_FIELD )
    if( profile.disabled !== undefined && typeof profile.disabled !== `boolean` ) refuse( `Invalid disabled flag` )
    if( profile.grants !== undefined && ( !profile.grants || typeof profile.grants !== `object` || Array.isArray( profile.grants ) ) ) refuse( `Invalid grants` )

    const creating = profile.id === undefined
    if( !creating && ( typeof profile.id !== `string` || !find_user( profile.id, store ) ) ) refuse( `Unknown colleague` )

    // A new colleague starts from nothing; an edit that sends no grants keeps theirs
    const grants = creating || profile.grants !== undefined ? normalize_grants( profile.grants ) : null
    const checks = { roots, ...guarded && { guarded }, ...mounts && { mounts }, ...logins && { logins } }

    // Only the hash is stored; the plaintext rides back once, in the admin's result
    const fresh = creating || invite ? new_invite( { now } ) : null
    let user = null
    let was = null

    write_users( users => {

        // Checked under the users lock, so two saves can't both take one name
        const others = users.filter( current => current.id !== profile.id )
        const problem = profile_problem( { name, git_email, grants }, { others, ...checks } )
        if( problem ) refuse( problem )

        if( creating ) {
            user = {
                id: new_user_id(), name, git_name, git_email, grants, disabled: false,
                created_at: new Date( now() ).toISOString(),
                token_sha256: null, invite_sha256: fresh.invite_sha256, invite_expires_at: fresh.invite_expires_at,
            }
            return [ ...users, user ]
        }
        return users.map( current => {
            if( current.id !== profile.id ) return current
            was = current
            user = {
                ...current, name, git_name, git_email,
                ...grants && { grants },
                ...profile.disabled !== undefined && { disabled: profile.disabled },
                // A new invite replaces the old key: the colleague signs in again with the link
                ...fresh && { invite_sha256: fresh.invite_sha256, invite_expires_at: fresh.invite_expires_at, token_sha256: null },
            }
            return user
        } )
    }, store )

    return { user, was, invite: fresh?.invite || null }

}

/**
 * Disable or re-enable a colleague. Their sessions are the caller's business.
 * @param {string} id - Colleague id
 * @param {boolean} disabled - New state
 * @param {Object} [store] - users store options `{ path, lock_dir }`
 * @returns {{ user: Object, was: Object }}
 */
export const set_user_disabled = ( id, disabled, store = {} ) => {
    let user = null
    let was = null
    write_users( users => users.map( current => {
        if( current.id !== id ) return current
        was = current
        user = { ...current, disabled }
        return user
    } ), store )
    if( !user ) refuse( `Unknown colleague` )
    return { user, was }
}

/**
 * Save a pasted Claude login. The admin's go to the host registry (every
 * session may use them by grant); a colleague's to their own registry in the
 * same format. The token is never returned, logged or put in a receipt.
 * @param {string} user - Requester (missing = admin)
 * @param {Object} login - `{ name, token, host? }`
 * @param {Object} [options]
 * @param {string} [options.host_path] - Host registry (tests)
 * @param {string} [options.users_root] - Users root (tests)
 * @returns {{ name: string, host: boolean }}
 */
export const add_login = ( user, { name, token, host = false }, { host_path, users_root } = {} ) => {
    const admin = is_admin( user )
    if( host && !admin ) refuse( `Only the admin can add host logins` )
    try {
        const path = admin ? null : user_accounts_path( user, users_root )
        // A colleague's folder is theirs alone on the host: private like ~/.babysit
        if( path ) mkdirSync( dirname( path ), { recursive: true, mode: 0o700 } )
        save_account( name, token, admin ? { ...host_path && { path: host_path } } : { path } )
    } catch ( error ) {
        // save_account's messages name the account, never the token
        refuse( error.message )
    }
    return { name, host: admin }
}

