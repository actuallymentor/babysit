import { randomBytes } from 'crypto'
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'

import { acquire_session_lock } from '../sessions/lock.js'
import { hash_web_token, write_private_json } from '../web_bridge/init.js'
import { WEB_BRIDGE_DIR, web_bridge_paths } from '../web_bridge/paths.js'

/**
 * Babysit Web users. The admin is today's access token (`access/access.json`,
 * unchanged); colleagues live in `access/users.json` next to it. The host is
 * the only writer; the web mounts `access/` read-only and reads both.
 *
 *   { protocol: 1, users: [ { id, name, disabled, created_at, token_sha256,
 *     invite_sha256, invite_expires_at, git_name, git_email, grants } ] }
 *
 * Trusted colleagues: grants guard against accidents and keep powerful tools
 * (host runtime, Docker daemon, devices, writable shares, secrets) away from
 * people who don't need them yet. See .notes/MULTI_USER_CONTRACT.md.
 */

export const USERS_PROTOCOL = 1
export const ADMIN_ID = `admin`
export const USER_ID = /^u_[a-f0-9]{12}$/
export const ANY_USER_ID = /^(admin|u_[a-f0-9]{12})$/
export const INVITE_TTL_MS = 7 * 86_400_000

const SHA256 = /^[a-f0-9]{64}$/

// Every grant a colleague can hold, at its safe default (nothing)
export const EMPTY_GRANTS = Object.freeze( {
    folders: [],
    devices: [],
    ports: false,
    env: false,
    rc_names: [],
    mounts: [],
    logins: [],
    session_cap: 4,
} )

/**
 * Whether an owner value means the admin. Records from before multi-user have
 * no owner: they are the admin's, never "matching" an equally missing user.
 * @param {string|undefined|null} id - Owner or user id
 * @returns {boolean}
 */
export const is_admin = id => id === undefined || id === null || id === `` || id === ADMIN_ID

/**
 * The owner of a stored record, normalised (missing → admin).
 * @param {Object|null} record - Session record, receipt, ask, artifact…
 * @returns {string}
 */
export const owner_of = record => is_admin( record?.owner ) ? ADMIN_ID : record.owner

/**
 * Path of users.json beside the access file.
 * @param {string} [directory=WEB_BRIDGE_DIR] - Bridge root
 * @returns {string}
 */
export const users_path = ( directory = WEB_BRIDGE_DIR ) => join( web_bridge_paths( directory ).access_dir, `users.json` )

const string_list = value => Array.isArray( value ) ? value.filter( item => typeof item === `string` && item.trim() ).map( item => item.trim() ) : []

/**
 * Normalise a grants object: unknown keys dropped, every field present.
 * @param {Object} [grants] - Raw grants
 * @returns {Object} Complete grants
 */
export const normalize_grants = ( grants = {} ) => ( {
    folders: string_list( grants.folders ),
    devices: string_list( grants.devices ),
    ports: grants.ports === true,
    env: grants.env === true,
    rc_names: string_list( grants.rc_names ),
    mounts: ( Array.isArray( grants.mounts ) ? grants.mounts : [] )
        .filter( mount => typeof mount?.name === `string` && mount.name )
        .map( mount => ( { name: mount.name, writable: mount.writable === true } ) ),
    logins: string_list( grants.logins ),
    session_cap: Number.isInteger( grants.session_cap ) && grants.session_cap >= 0 ? grants.session_cap : EMPTY_GRANTS.session_cap,
} )

const normalize_user = user => ( {
    id: user.id,
    name: typeof user.name === `string` ? user.name : user.id,
    disabled: user.disabled === true,
    created_at: typeof user.created_at === `string` ? user.created_at : null,
    token_sha256: SHA256.test( user.token_sha256 || `` ) ? user.token_sha256 : null,
    invite_sha256: SHA256.test( user.invite_sha256 || `` ) ? user.invite_sha256 : null,
    invite_expires_at: typeof user.invite_expires_at === `string` ? user.invite_expires_at : null,
    git_name: typeof user.git_name === `string` ? user.git_name : ``,
    git_email: typeof user.git_email === `string` ? user.git_email : ``,
    grants: normalize_grants( user.grants ),
} )

/**
 * Read every colleague. A missing file means none; a broken one throws, so a
 * typo never silently widens or drops access.
 * @param {Object} [options]
 * @param {string} [options.path=users_path()] - users.json
 * @returns {Object[]} Normalised users
 */
export const read_users = ( { path = users_path() } = {} ) => {

    if( !existsSync( path ) ) return []
    const parsed = JSON.parse( readFileSync( path, `utf8` ) )
    if( parsed?.protocol !== USERS_PROTOCOL || !Array.isArray( parsed.users ) ) throw new Error( `Invalid Babysit Web users file: ${ path }` )
    return parsed.users.filter( user => USER_ID.test( user?.id || `` ) ).map( normalize_user )

}

/**
 * One colleague by id, or null. The admin has no record here.
 * @param {string} id - User id
 * @param {Object} [options] - `{ path }`
 * @returns {Object|null}
 */
export const find_user = ( id, options = {} ) => USER_ID.test( id || `` ) ? read_users( options ).find( user => user.id === id ) || null : null

/**
 * Change users.json under a lock the CLI and dispatcher share.
 * @param {Function} mutate - ( users ) => users; may throw to abort
 * @param {Object} [options]
 * @param {string} [options.path=users_path()] - users.json
 * @param {string} [options.lock_dir] - Lock directory (tests)
 * @returns {Object[]} The users written
 */
export const write_users = ( mutate, { path = users_path(), lock_dir } = {} ) => {

    const release = acquire_session_lock( `users`, { namespace: `web-users`, wait_ms: 5_000, ...lock_dir && { directory: lock_dir } } )
    try {
        const users = mutate( read_users( { path } ).map( user => ( { ...user } ) ) ).map( normalize_user )
        write_private_json( path, { protocol: USERS_PROTOCOL, users } )
        return users
    } finally {
        release()
    }

}

/**
 * A fresh colleague id.
 * @param {Function} [random_bytes=randomBytes] - Entropy seam
 * @returns {string}
 */
export const new_user_id = ( random_bytes = randomBytes ) => `u_${ random_bytes( 6 ).toString( `hex` ) }`

/**
 * A one-time invite: the plaintext goes in the link, only its hash is stored.
 * @param {Object} [seams] - `{ random_bytes, now }`
 * @returns {{ invite: string, invite_sha256: string, invite_expires_at: string }}
 */
export const new_invite = ( { random_bytes = randomBytes, now = Date.now } = {} ) => {
    const invite = random_bytes( 24 ).toString( `base64url` )
    return { invite, invite_sha256: hash_web_token( invite ), invite_expires_at: new Date( now() + INVITE_TTL_MS ).toISOString() }
}

/**
 * Accept an invite: the browser made the token and sends only its hash.
 * @param {string} invite_sha256 - Hash of the invite in the link
 * @param {string} token_sha256 - Hash of the colleague's new token
 * @param {Object} [options] - `{ path, lock_dir, now }`
 * @returns {Object} The colleague whose invite it was
 */
export const accept_invite = ( invite_sha256, token_sha256, { now = Date.now, ...options } = {} ) => {

    if( !SHA256.test( invite_sha256 || `` ) || !SHA256.test( token_sha256 || `` ) ) throw new Error( `Invalid invite` )

    let accepted = null
    write_users( users => users.map( user => {
        if( user.invite_sha256 !== invite_sha256 ) return user
        if( user.disabled ) throw new Error( `This account is disabled` )
        if( !user.invite_expires_at || Date.parse( user.invite_expires_at ) <= now() ) throw new Error( `This invite has expired; ask for a new one` )
        accepted = { ...user, token_sha256, invite_sha256: null, invite_expires_at: null }
        return accepted
    } ), options )

    if( !accepted ) throw new Error( `This invite was already used or is unknown` )
    return accepted

}
