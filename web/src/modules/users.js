/**
 * Multi-user Babysit Web: who is signed in, what a colleague may pick, and
 * the admin console's wire shapes. Pure helpers plus two loaders.
 *
 *   me     { role, id, name, admin, grants }   (`/api/me`; admin: grants null)
 *   users  [ { id, name, disabled, invited, invite_expires_at, git_name, git_email, grants, status } ]
 *
 * Trusted colleagues: the UI hides what someone can't do, the host enforces
 * it. Nothing here is a security boundary. See .notes/MULTI_USER_CONTRACT.md.
 */
import { api } from './api.js'
import { KIND_KEYS } from './launch_options.js'

export const ADMIN_ID = `admin`

const text = value => typeof value === `string` ? value : ``
const list = value => Array.isArray( value ) ? value : []
const names = value => list( value ).filter( item => typeof item === `string` && item.trim() ).map( item => item.trim() )

// ── Identity ────────────────────────────────────────────────────────

/** A record's owner; missing means the admin (records from before multi-user). */
export const owner_of = record => text( record?.owner ) || ADMIN_ID

/**
 * Grants as the host normalises them (src/users/store.js): every field
 * present, nothing granted by default.
 * @param {Object} [raw] - Grants from `/api/me` or `/api/users`
 * @returns {Object}
 */
export const normalize_grants = ( raw = {} ) => ( {
    folders: names( raw?.folders ),
    devices: names( raw?.devices ),
    ports: raw?.ports === true,
    env: raw?.env === true,
    rc_names: names( raw?.rc_names ),
    mounts: list( raw?.mounts )
        .filter( mount => typeof mount?.name === `string` && mount.name )
        .map( mount => ( { name: mount.name, writable: mount.writable === true } ) ),
    logins: names( raw?.logins ),
    session_cap: Number.isInteger( raw?.session_cap ) && raw.session_cap >= 0 ? raw.session_cap : 4,
} )

/**
 * `/api/me`. A server from before multi-user sends only `{ role }`: that is
 * the admin, with every power.
 * @param {Object} raw - Response body
 * @returns {Object} `{ role, id, name, admin, grants }`
 */
export const normalize_me = raw => {
    const user = raw?.user && typeof raw.user === `object` ? raw.user : null
    const admin = !user || user.admin === true || user.id === ADMIN_ID
    return {
        role: text( raw?.role ) || null,
        id: text( user?.id ) || ADMIN_ID,
        name: text( user?.name ),
        admin,
        grants: admin ? null : normalize_grants( user.grants ),
        // Whether the server knows about users at all (it sent a user)
        multi: Boolean( user ),
    }
}

/** A colleague's grants, or null for the admin (and before /api/me lands). */
export const grants_of = me => me && !me.admin ? me.grants : null

/** Where a colleague stands: `disabled`, `invited` (key not set yet) or `active`. */
export const user_status = user => user.disabled ? `disabled` : user.invited ? `invited` : `active`

/** `/api/users`: hashes never reach the browser, so only these fields matter. */
export const normalize_users = raw => list( raw?.users )
    .filter( user => /^u_[a-f0-9]{12}$/.test( user?.id || `` ) )
    .map( user => {
        const normalized = {
            id: user.id,
            name: text( user.name ) || user.id,
            disabled: user.disabled === true,
            invited: user.invited === true,
            invite_expires_at: Number.isFinite( Date.parse( user.invite_expires_at ) ) ? user.invite_expires_at : null,
            git_name: text( user.git_name ),
            git_email: text( user.git_email ),
            grants: normalize_grants( user.grants ),
        }
        return { ...normalized, status: user_status( normalized ) }
    } )

/** Every colleague (admin only; anyone else gets a 403, read as none). */
export const load_users = async () => {
    try {
        return normalize_users( await api( `/api/users` ) )
    } catch {
        return []
    }
}

/**
 * What a list shows: colleagues only ever get their own threads (the server
 * filters); the admin sees everyone's unless "All users" is off.
 * @param {Object|null} me - Normalized identity
 * @param {boolean} all_users - The admin's toggle
 * @returns {Function} record → boolean
 */
export const visible_to = ( me, all_users ) => record => !me?.admin || all_users || owner_of( record ) === ADMIN_ID

/**
 * Who owns a row, as a pill says it: null for your own threads (no pill).
 * @param {Object|null} me - Normalized identity
 * @param {string} owner - Owner id
 * @param {Object[]} users - Known colleagues
 * @returns {string|null}
 */
export const owner_label = ( me, owner, users = [] ) => {
    if( !me?.admin || owner === ADMIN_ID ) return null
    return users.find( user => user.id === owner )?.name || owner
}

// ── Grants applied to launch options ────────────────────────────────

const inside = ( path, folder ) => path === folder || path.startsWith( folder.endsWith( `/` ) ? folder : `${ folder }/` )

/** Repos a colleague may launch in: under a granted folder. The admin gets all. */
export const granted_repos = ( repos, grants ) => grants ? repos.filter( repo => grants.folders.some( folder => inside( repo.path, folder ) ) ) : repos

/** Device kinds on offer: the granted ones for a colleague, all for the admin. */
export const granted_kinds = grants => grants ? KIND_KEYS.filter( key => grants.devices.includes( key ) ) : KIND_KEYS

/** Named mounts on offer; a colleague's are read-only unless the grant says writable. */
export const granted_mounts = ( mounts, grants ) => {
    if( !grants ) return mounts
    return mounts.flatMap( mount => {
        const grant = grants.mounts.find( held => held.name === mount.name )
        return grant ? [ { ...mount, readonly: mount.readonly || !grant.writable } ] : []
    } )
}

// The host's GitHub logins: a colleague gets them only with the host env grant
export const GITHUB_TOKEN_NAMES = [ `GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN` ]

/** May this colleague get the named ~/.babysitrc variable? */
const rc_granted = ( key, grants ) => grants.rc_names.includes( key ) && ( grants.env || !GITHUB_TOKEN_NAMES.includes( key ) )

/** ~/.babysitrc groups a colleague can see: granted names only, empty groups gone. */
export const granted_env_groups = ( groups, grants ) => grants
    ? groups.map( group => ( { ...group, keys: group.keys.filter( key => rc_granted( key, grants ) ) } ) ).filter( group => group.keys.length )
    : groups

// ── Invite ──────────────────────────────────────────────────────────

const INVITE = /^[A-Za-z0-9_-]{16,128}$/

/**
 * A strong random key, made in this browser: 32 bytes as base64url.
 * @param {number} [bytes=32]
 * @returns {string}
 */
export const random_token = ( bytes = 32 ) => {
    const buffer = crypto.getRandomValues( new Uint8Array( bytes ) )
    return btoa( String.fromCharCode( ...buffer ) ).replace( /\+/g, `-` ).replace( /\//g, `_` ).replace( /=+$/, `` )
}

const INVITE_KEY = `babysit-invite`

// The key this browser made for the kept invite: same tab, same lifetime. A
// refresh during a slow accept must send the same key, since the host may
// already have bound the invite to it.
const INVITE_TOKEN_KEY = `babysit-invite-key`

/**
 * Read the invite from `/invite#<invite>` and wipe it from the address bar
 * (and history), so it never lingers in a screenshot or a synced tab. This
 * tab keeps it in sessionStorage until the invite is accepted, so a refresh
 * before "Open Babysit" doesn't kill the link (see forget_invite).
 * @param {Location} [where=window.location]
 * @param {History} [history=window.history]
 * @param {Storage} [storage=window.sessionStorage]
 * @returns {string|null}
 */
export const take_invite = ( where = window.location, history = window.history, storage = window.sessionStorage ) => {
    const from_hash = decodeURIComponent( where.hash.replace( /^#/, `` ) )
    if( where.hash ) history.replaceState( null, ``, where.pathname )
    if( INVITE.test( from_hash ) ) {
        // A different invite gets a fresh key
        if( storage.getItem( INVITE_KEY ) !== from_hash ) storage.removeItem( INVITE_TOKEN_KEY )
        storage.setItem( INVITE_KEY, from_hash )
        return from_hash
    }
    const kept = storage.getItem( INVITE_KEY ) || ``
    return INVITE.test( kept ) ? kept : null
}

/**
 * The key for the kept invite: made once in this browser, then kept beside
 * the invite so a refresh shows (and sends) the same one.
 * @param {Storage} [storage=window.sessionStorage]
 * @returns {string}
 */
export const invite_token = ( storage = window.sessionStorage ) => {
    const kept = storage.getItem( INVITE_TOKEN_KEY ) || ``
    if( /^[A-Za-z0-9_-]{43}$/.test( kept ) ) return kept
    const token = random_token()
    storage.setItem( INVITE_TOKEN_KEY, token )
    return token
}

/** Accepted: this tab forgets the invite and its key. */
export const forget_invite = ( storage = window.sessionStorage ) => {
    storage.removeItem( INVITE_KEY )
    storage.removeItem( INVITE_TOKEN_KEY )
}

// ── Admin console ───────────────────────────────────────────────────

/** A blank create-user form. */
export const empty_user_form = () => ( { id: null, name: ``, git_name: ``, git_email: ``, grants: normalize_grants() } )

/** An existing colleague as an editable form. */
export const user_form = user => ( { id: user.id, name: user.name, git_name: user.git_name, git_email: user.git_email, grants: normalize_grants( user.grants ) } )

/**
 * The `user_save` fields for a form. No id creates the colleague (the host
 * makes an invite); `invite: true` on an existing one makes a fresh invite.
 * @param {Object} form - `{ id, name, git_name, git_email, grants }`
 * @param {Object} [options] - `{ invite }`
 * @returns {Object} `{ profile, invite? }`
 */
export const user_request = ( form, { invite = false } = {} ) => ( {
    // `profile`, never `user`: the server stamps `user` (the requester) and refuses a body carrying one
    profile: {
        ...form.id && { id: form.id },
        name: form.name.trim(),
        git_name: form.git_name.trim(),
        git_email: form.git_email.trim(),
        grants: normalize_grants( form.grants ),
    },
    ...invite && { invite: true },
} )

/** What's wrong with a form, or null. */
export const user_form_error = form => {
    if( !form.name.trim() ) return `Give them a name`
    if( form.git_email.trim() && !/^[^\s@]+@[^\s@]+$/.test( form.git_email.trim() ) ) return `That git email looks off`
    if( !form.grants.folders.length ) return `Pick at least one folder`
    return null
}

/** One receipt from results.json, or null. */
export const result_of = ( results, request_id ) => request_id && results.find( entry => entry.request_id === request_id ) || null

/** The invite link path a `user_save` result carries (`ref` per receipts.js, top level tolerated). */
export const invite_path_of = result => {
    const path = result?.ref?.invite_url_path || result?.invite_url_path
    return typeof path === `string` && path.startsWith( `/invite#` ) ? path : null
}

/** The branch a `merge_branch` result names (`ref.branch`, `ref.ref` or a string ref). */
export const merge_ref_of = result => {
    const ref = result?.ref
    if( typeof ref === `string` ) return ref
    return text( ref?.branch ) || text( ref?.ref ) || null
}

/** A clone branch the owner flagged ready (`ready_to_merge` on the session). */
export const ready_to_merge = session => session?.ready_to_merge === true

/** Whether a thread works in its own copy (the only kind with a branch to merge). */
export const is_clone = session => Boolean( session?.modifiers?.includes( `clone` ) || session?.launch?.clone )

/**
 * Merge-back powers on one thread: its colleague owner may flag a live clone
 * ready, the admin may merge a colleague's live clone. Both need a host that runs the kind.
 * @param {Object|null} me - Normalized identity
 * @param {Object|null} fleet - Normalized fleet (`host_kinds`)
 * @param {Object|null} session - Normalized session
 * @returns {{ can_ready: boolean, can_merge: boolean }}
 */
export const merge_powers = ( me, fleet, session ) => {
    const clone = Boolean( session?.live ) && is_clone( session )
    const runs = kind => Boolean( fleet?.host_kinds?.includes( kind ) )
    return {
        can_ready: Boolean( me && !me.admin ) && clone && runs( `ready` ),
        can_merge: Boolean( me?.admin ) && clone && owner_of( session ) !== ADMIN_ID && runs( `merge_branch` ),
    }
}

/**
 * Live sessions per owner, for the admin console.
 * @param {Object[]} sessions - Normalized sessions
 * @returns {Map<string, Object[]>}
 */
export const sessions_by_owner = sessions => sessions.reduce( ( owners, session ) => {
    const owner = owner_of( session )
    owners.set( owner, [ ...owners.get( owner ) || [], session ] )
    return owners
}, new Map() )

/**
 * Recent activity: host receipts that name who asked, newest first.
 * @param {Object[]} results - results.json entries
 * @param {number} [limit=20]
 * @returns {Object[]}
 */
export const recent_activity = ( results, limit = 20 ) => results
    .filter( result => typeof result?.user === `string` && result.user )
    .map( result => ( { ...result, at: Date.parse( result.finished_at || result.claimed_at ) || null } ) )
    .sort( ( first, second ) => ( second.at || 0 ) - ( first.at || 0 ) )
    .slice( 0, limit )

/**
 * Folders an admin can grant: the launch roots, then each repo under them.
 * @param {Object} fleet - Normalized fleet
 * @returns {Object[]} `{ path, name, root }`
 */
export const folder_choices = fleet => {
    const roots = list( fleet?.roots ).filter( root => typeof root === `string` )
    const repos = list( fleet?.repos ).filter( repo => repo.kind !== `workspace` && repo.path && !roots.includes( repo.path ) )
    return [
        ...roots.map( path => ( { path, name: path, root: true } ) ),
        ...[ ...repos ].sort( ( first, second ) => first.name.localeCompare( second.name ) ).map( repo => ( { path: repo.path, name: repo.name, root: false } ) ),
    ]
}

// Agents whose host login a grant shares by the agent's name (src/cli/web_user.js)
export const AGENT_LOGINS = [ `codex`, `opencode`, `antigravity` ]

/**
 * Logins an admin can grant, in the host's two kinds (one `grants.logins`
 * list holds both): Claude account names, where `default` is the rc token
 * and an unnamed usage entry, and agent logins, named by the agent.
 * @param {Object[]} agents - usage.agents entries
 * @param {string[]} [granted] - Names already granted: kept pickable even when usage doesn't list them
 * @returns {{ accounts: string[], agents: string[] }}
 */
export const login_choices = ( agents, granted = [] ) => {
    const reported = list( agents ).filter( entry => text( entry?.agent ) === `claude` ).map( entry => text( entry.account ) || `default` )
    const kept = names( granted ).filter( name => !AGENT_LOGINS.includes( name ) )
    return { accounts: [ ...new Set( [ `default`, ...reported, ...kept ] ) ], agents: AGENT_LOGINS }
}

/** Flip one name in a list. */
export const toggle_name = ( items, name ) => items.includes( name ) ? items.filter( item => item !== name ) : [ ...items, name ]
