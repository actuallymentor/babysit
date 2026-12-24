import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { log } from 'mentie'

const SHA256_PATTERN = /^[a-f0-9]{64}$/
const MAX_LOGIN_CLIENTS = 1_024

const USER_ID = /^u_[a-f0-9]{12}$/
export const ADMIN_ID = `admin`

const parse_access = raw_access => {
    const parsed = JSON.parse( raw_access )

    if( parsed.protocol !== 1 || !SHA256_PATTERN.test( parsed.token_sha256 ) || ![ `read`, `write` ].includes( parsed.role ) ) throw new Error( `Invalid Babysit Web access file` )

    return { role: parsed.role, token_sha256: parsed.token_sha256 }
}

// Grants as the host writes them (src/users/store.js normalize_grants); the
// web only displays them and filters the fleet, the host enforces them
const string_list = value => Array.isArray( value ) ? value.filter( item => typeof item === `string` && item ) : []
const normalize_grants = ( grants = {} ) => ( {
    folders: string_list( grants.folders ),
    devices: string_list( grants.devices ),
    ports: grants.ports === true,
    env: grants.env === true,
    rc_names: string_list( grants.rc_names ),
    mounts: ( Array.isArray( grants.mounts ) ? grants.mounts : [] )
        .filter( mount => typeof mount?.name === `string` && mount.name )
        .map( mount => ( { name: mount.name, writable: mount.writable === true } ) ),
    logins: string_list( grants.logins ),
    session_cap: Number.isInteger( grants.session_cap ) && grants.session_cap >= 0 ? grants.session_cap : 4,
} )

// users.json → colleagues; hashes stay server-side (see public_user)
const parse_users = raw_users => {
    const parsed = JSON.parse( raw_users )
    if( parsed?.protocol !== 1 || !Array.isArray( parsed.users ) ) throw new Error( `Invalid Babysit Web users file` )

    return parsed.users.filter( user => USER_ID.test( user?.id || `` ) ).map( user => ( {
        id: user.id,
        name: typeof user.name === `string` && user.name ? user.name : user.id,
        disabled: user.disabled === true,
        token_sha256: SHA256_PATTERN.test( user.token_sha256 || `` ) ? user.token_sha256 : null,
        invite_sha256: SHA256_PATTERN.test( user.invite_sha256 || `` ) ? user.invite_sha256 : null,
        invite_expires_at: typeof user.invite_expires_at === `string` ? user.invite_expires_at : null,
        git_name: typeof user.git_name === `string` ? user.git_name : ``,
        git_email: typeof user.git_email === `string` ? user.git_email : ``,
        grants: normalize_grants( user.grants ),
    } ) )
}

/**
 * A colleague as browsers may see it: never a hash.
 * @param {Object} user - Parsed users.json entry
 * @returns {Object} `{ id, name, disabled, invited, invite_expires_at, git_name, git_email, grants }`
 */
export const public_user = user => ( {
    id: user.id,
    name: user.name,
    disabled: user.disabled,
    // An open invite: made, not yet accepted (the host clears it on accept)
    invited: !!user.invite_sha256,
    invite_expires_at: user.invite_sha256 ? user.invite_expires_at : null,
    git_name: user.git_name,
    git_email: user.git_email,
    grants: user.grants,
} )

const sha256 = token => createHash( `sha256` ).update( token ).digest()

/**
 * Who may log in. The admin is today's `access.json` (`write` → admin, `read`
 * → admin view-only); colleagues are `users.json` next to it, host-written.
 * Both are hash-only and re-read per request, so rotation, invites and
 * disabling apply without a restart.
 *
 * An identity is `{ access_id, user, name, role, admin, grants }`. `access_id`
 * is what cookies and artifact view keys are signed with: it embeds that one
 * person's token hash, so rotating or disabling one user kills only theirs.
 */
export class AccessStore {

    constructor( access_file, users_file = join( dirname( access_file ), `users.json` ) ) {
        this.access_file = access_file
        this.users_file = users_file
        this.access = null
        this.last_raw = null
        this.expected_hash = null
        this.users_raw = null
        this.users = []
        this.reload()
    }

    reload() {
        const raw = readFileSync( this.access_file, `utf8` )
        // Re-read the tiny (~100B) file on every request so same-tick in-place
        // rotations are never missed, but skip JSON.parse when bytes match.
        if( raw === this.last_raw && this.access ) return this.access
        this.access = parse_access( raw )
        this.last_raw = raw
        this.expected_hash = Buffer.from( this.access.token_sha256, `hex` )
        return this.access
    }

    /**
     * Every colleague, disabled ones included. Missing file → none. A broken
     * file locks colleagues out (never the admin) until the host fixes it.
     * @returns {Object[]}
     */
    colleagues() {
        let raw = null
        try {
            raw = existsSync( this.users_file ) ? readFileSync( this.users_file, `utf8` ) : null
        } catch {
            raw = null
        }
        if( raw === this.users_raw ) return this.users

        try {
            this.users = raw === null ? [] : parse_users( raw )
        } catch ( error ) {
            log.warn( `Colleagues cannot log in: ${ error.message }` )
            this.users = []
        }
        this.users_raw = raw
        return this.users
    }

    /** The admin's identity, from access.json. */
    admin() {
        const { role, token_sha256 } = this.reload()
        // Same access id as before multi-user: admin cookies survive the upgrade
        return { access_id: `${ token_sha256 }:${ role }`, user: ADMIN_ID, name: `Admin`, role, admin: true, grants: null }
    }

    /** A colleague's identity, or null when unknown, disabled or without a token yet. */
    colleague( user ) {
        if( !user?.token_sha256 || user.disabled ) return null
        return { access_id: `${ user.token_sha256 }:write:${ user.id }`, user: user.id, name: user.name, role: `write`, admin: false, grants: user.grants }
    }

    /**
     * The current identity for a user id (cookie payloads carry it).
     * @param {string} [id] - `admin`, `u_…`, or missing (cookies from before multi-user)
     * @returns {Object|null}
     */
    identity( id = ADMIN_ID ) {
        if( id === ADMIN_ID ) return this.admin()
        return this.colleague( this.colleagues().find( user => user.id === id ) )
    }

    /** Everyone who can currently log in (artifact view keys try each). */
    identities() {
        return [ this.admin(), ...this.colleagues().map( user => this.colleague( user ) ).filter( Boolean ) ]
    }

    /**
     * Identity for a login token, or null. Every candidate is compared in
     * constant time; disabled colleagues never match.
     * @param {string} token - Plaintext access token
     * @returns {Object|null}
     */
    authenticate( token ) {
        const supplied = sha256( token )
        const admin = this.admin()
        if( timingSafeEqual( supplied, this.expected_hash ) ) return admin

        const match = this.colleagues().find( user => user.token_sha256 && timingSafeEqual( supplied, Buffer.from( user.token_sha256, `hex` ) ) )
        return this.colleague( match )
    }

    /** First colleague holding this token hash (invite acceptance polls it). */
    identity_for_hash( token_sha256 ) {
        return this.colleague( this.colleagues().find( user => user.token_sha256 === token_sha256 ) )
    }

    current_access_id() {
        return this.admin().access_id
    }
}

/**
 * Read-only API keys, managed on the host with `babysit web key`.
 * Hash-only like the access file, and re-read per request so added or
 * removed keys apply without a restart. A missing file means no keys.
 */
export class ApiKeyStore {

    constructor( keys_file ) {
        this.keys_file = keys_file
        this.last_raw = null
        this.cached_keys = null
    }

    keys() {
        if( !existsSync( this.keys_file ) ) {
            this.last_raw = null
            this.cached_keys = null
            return []
        }

        const raw = readFileSync( this.keys_file, `utf8` )
        if( raw === this.last_raw && this.cached_keys ) return this.cached_keys
        const parsed = JSON.parse( raw )
        if( parsed.protocol !== 1 || !Array.isArray( parsed.keys ) ) throw new Error( `Invalid Babysit Web API key file` )
        this.cached_keys = parsed.keys
            .filter( key => SHA256_PATTERN.test( key?.token_sha256 ) )
            .map( key => ( { ...key, hash_buf: Buffer.from( key.token_sha256, `hex` ) } ) )
        this.last_raw = raw
        return this.cached_keys
    }

    authenticate( token ) {
        const supplied_hash = createHash( `sha256` ).update( token ).digest()
        const match = this.keys().find( key => timingSafeEqual( supplied_hash, key.hash_buf ) )

        // API keys never write, whatever the browser token's role, and see as the admin does
        return match ? { api_key: match.name, user: ADMIN_ID, name: `Admin`, role: `read`, admin: true, grants: null } : null
    }
}

// Derive the signing key from the person's stored token hash (their access
// id): sessions then survive server restarts with no state to persist, and
// rotating one person's token (or disabling a colleague) changes or removes
// their key, invalidating only their sessions.
// Memoized by access_id so repeated requests skip redundant HMAC derivation.
const SESSION_KEY_CACHE = new Map()
const session_key = access_id => {
    let key = SESSION_KEY_CACHE.get( access_id )
    if( !key ) {
        key = createHmac( `sha256`, access_id ).update( `babysit-web-session-v1` ).digest()
        if( SESSION_KEY_CACHE.size >= 64 ) SESSION_KEY_CACHE.clear()
        SESSION_KEY_CACHE.set( access_id, key )
    }
    return key
}
const sign = ( payload, access_id ) => createHmac( `sha256`, session_key( access_id ) ).update( payload ).digest( `base64url` )

/** Issues stateless HMAC-signed browser sessions, each bound to its person's current token. */
export class SessionStore {

    constructor( ttl_ms ) {
        this.ttl_ms = ttl_ms
        // Logged-out session families until their last cookie could expire.
        // In memory only: the server keeps no writable state. Logout also
        // clears the HttpOnly cookie, so the browser itself forgets it.
        this.revoked = new Map()
    }

    // A family is one login; renewals keep it, so logout revokes every
    // cookie descended from that login, not just the one presented.
    // Families are base64url, so they embed safely in artifact view keys.
    create( { access_id, family = randomBytes( 12 ).toString( `base64url` ), role, user } ) {
        const payload = Buffer.from( JSON.stringify( { expires_at: Date.now() + this.ttl_ms, family, role, user } ) ).toString( `base64url` )
        return `${ payload }.${ sign( payload, access_id ) }`
    }

    /**
     * Verify a cookie. The payload names its user; that user's current
     * identity supplies the key, so the signature proves both.
     * @param {string} token - Cookie value
     * @param {Function} identity_of - ( user_id ) => identity | null (AccessStore.identity)
     * @returns {Object|null} The identity plus `{ expires_at, family }`
     */
    get( token, identity_of ) {
        const [ payload, signature, extra ] = typeof token === `string` ? token.split( `.` ) : []
        if( !payload || !signature || extra !== undefined ) return null

        try {
            const session = JSON.parse( Buffer.from( payload, `base64url` ).toString( `utf8` ) )
            // Cookies from before multi-user carry no user: they were the admin's
            const identity = identity_of( session.user ?? ADMIN_ID )
            if( !identity ) return null

            const expected = Buffer.from( sign( payload, identity.access_id ) )
            const supplied = Buffer.from( signature )
            if( supplied.length !== expected.length || !timingSafeEqual( supplied, expected ) ) return null

            if( !Number.isFinite( session.expires_at ) || session.expires_at <= Date.now() ) return null
            if( session.role !== identity.role ) return null
            if( typeof session.family !== `string` || this.revoked.has( session.family ) ) return null
            return { ...identity, expires_at: session.expires_at, family: session.family }
        } catch {
            return null
        }
    }

    /** Sessions past half their lifetime are reissued, so active use never expires. */
    needs_renewal( session ) {
        return session.expires_at - Date.now() < this.ttl_ms / 2
    }

    /**
     * Whether a login (family) was logged out. Artifact view keys carry the
     * family and check it here, so logout kills them with the cookie.
     * @param {string} family - Session family id
     * @returns {boolean} True when revoked
     */
    family_revoked( family ) {
        return this.revoked.has( family )
    }

    /** Revoke a verified session's whole family (see create). */
    delete( session ) {
        const now = Date.now()
        for( const [ family, expires_at ] of this.revoked ) if( expires_at <= now ) this.revoked.delete( family )
        this.revoked.set( session.family, now + this.ttl_ms )
    }
}

/** Applies one process-wide fixed-window login limit. */
export class LoginLimiter {

    constructor( { limit, window_ms } ) {
        this.limit = limit
        this.window_ms = window_ms
        this.attempts = new Map()
    }

    consume( key ) {
        const cutoff = Date.now() - this.window_ms
        const attempts = ( this.attempts.get( key ) || [] ).filter( timestamp => timestamp > cutoff )

        if( attempts.length >= this.limit ) return false

        if( !this.attempts.has( key ) && this.attempts.size >= MAX_LOGIN_CLIENTS ) {
            this.attempts.delete( this.attempts.keys().next().value )
        }
        attempts.push( Date.now() )
        this.attempts.set( key, attempts )
        return true
    }

    /** Give the latest attempt back: it succeeded, so only failures count. */
    refund( key ) {
        this.attempts.get( key )?.pop()
    }
}

/**
 * Extracts one cookie value without trusting malformed cookie pairs.
 * @param {string} cookie_header - Raw Cookie header
 * @param {string} name - Cookie name
 * @returns {string|null} Decoded cookie value
 */
export const cookie_value = ( cookie_header=``, name ) => {
    const pair = cookie_header.split( `;` ).map( value => value.trim() ).find( value => value.startsWith( `${ name }=` ) )
    if( !pair ) return null

    try {
        return decodeURIComponent( pair.slice( name.length + 1 ) )
    } catch {
        return null
    }
}
