import { realpathSync } from 'fs'
import { resolve } from 'path'

import { list_stored_sessions, session_original_workspace } from '../sessions/store.js'
import { read_web_roots } from '../web_host/authorize.js'
import { WEB_USER_ENV } from '../web_host/spawn.js'
import { stored_launch_options } from '../web_host/stored_launch.js'
import { session_workspace_kind } from '../utils/workspace_kind.js'
import { launch_refusal } from '../users/grants.js'

// The host's GitHub logins: they reach a colleague only with the host env grant
export const GITHUB_TOKEN_NAMES = [ `GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN` ]

/**
 * Whether a launch hands the host's GitHub login to its container.
 * @param {Object|null} user - The colleague (null = admin)
 * @returns {boolean}
 */
export const passes_host_github = user => !user || user.grants.env === true
import { count_running_launches, live_tmux_names } from '../users/sessions.js'
import { ADMIN_ID, USER_ID, find_user, is_admin, owner_of } from '../users/store.js'

/*
 * Who a launch belongs to, and what that means for it. The admin's launches
 * are exactly what they were before Babysit Web had users; a colleague's
 * launch (src/users) gets one grant check and a narrower Docker profile.
 * Trusted colleagues: these are guard rails, not a sandbox.
 */

// The web op child is told the requesting user here; one name, set in spawn.js
export { WEB_USER_ENV }

/**
 * Take the web user out of the environment, once, at the start of a web op.
 * Removed so nothing the op starts (tmux server, monitor, later launches from
 * inside it) inherits it and launches as that colleague by accident. The op
 * hands the value on explicitly instead (`cmd.web_user`).
 * @param {Object} [env=process.env] - Environment to take it from
 * @returns {string} A colleague id, or `admin`
 */
export const take_web_user = ( env = process.env ) => {
    const requested = env[ WEB_USER_ENV ]
    delete env[ WEB_USER_ENV ]
    return USER_ID.test( requested || `` ) ? requested : ADMIN_ID
}

/**
 * The owner of a launch. Resume, restart, recover and wake keep the stored
 * record's owner; a fork takes its parent's; a fresh launch is the web user's
 * when the web op named a colleague, else the admin's (every CLI launch).
 * @param {Object} [options]
 * @param {Object|null} [options.stored] - Record being resumed, restarted, recovered or woken
 * @param {Object|null} [options.fork] - Fork context from babysit fork (`owner` = the parent's)
 * @param {string|null} [options.requested] - The web op's user (take_web_user), never the environment
 * @returns {string} User id; `admin` for the admin
 */
export const resolve_launch_owner = ( { stored = null, fork = null, requested = null } = {} ) => {

    if( stored ) return owner_of( stored )
    if( fork ) return owner_of( fork )

    return USER_ID.test( requested || `` ) ? requested : ADMIN_ID

}

/**
 * The colleague behind an owner id, or null for the admin. An id with no user
 * record behind it refuses: a deleted colleague never falls back to admin.
 * @param {string} owner - From resolve_launch_owner
 * @param {Object} [seams] - `find` (find_user)
 * @returns {Object|null}
 * @throws {Error} When the colleague no longer exists
 */
export const launch_user = ( owner, { find = find_user } = {} ) => {

    if( is_admin( owner ) ) return null
    const user = find( owner )
    if( !user ) throw new Error( `This Babysit Web user no longer exists; ask the admin` )
    return user

}

/**
 * A colleague's ~/.babysitrc filter: every rc variable they hold no grant for
 * stays out. The host's GitHub tokens stay out too unless the colleague holds
 * the host env grant, whatever their rc grant says.
 * Their own picks only ever add to it, git identity names included: the
 * session record keeps them, so a resume or restart keeps the pick. The
 * container never unsets those (src/docker/run.js); a colleague's identity
 * comes from colleague_git_identity.
 * @param {string[]} picked - env_exclude the launch resolved
 * @param {Object[]} groups - ~/.babysitrc groups (names only)
 * @param {Object} user - The colleague
 * @returns {string[]} Variable names
 */
export const colleague_env_exclude = ( picked, groups, user ) => {

    const ungranted = groups.flatMap( ( { keys } ) => keys ).filter( key => !user.grants.rc_names.includes( key ) )
    const github = user.grants.env ? [] : GITHUB_TOKEN_NAMES
    return [ ...new Set( [ ...picked, ...ungranted, ...github ] ) ]

}

/**
 * Named mounts a colleague may write; every other one binds read-only.
 * @param {Object|null} user - The colleague (null = admin: no limit)
 * @returns {string[]|null}
 */
export const writable_mount_names = user => user
    ? user.grants.mounts.filter( mount => mount.writable ).map( mount => mount.name )
    : null

/**
 * The one grant check of a colleague's launch, on the fully resolved launch:
 * stored switches, presets, mounts, env and ports already applied. A revoked
 * grant refuses (resume and restart included) instead of dropping the switch.
 * The session cap counts running launches exactly as the dispatcher does
 * (src/users/sessions.js), this launch's own predecessor left out.
 * @param {Object} launch
 * @param {Object} launch.user - The colleague
 * @param {Object} launch.mode - Resolved mode
 * @param {string[]} [launch.ports] - Published ports
 * @param {Object[]} [launch.mounts] - Resolved named mounts `{ name, readonly }`
 * @param {string} launch.workspace_real - Realpath of the original workspace
 * @param {string} launch.kind - repo, workspace or folder
 * @param {string|null} [launch.except] - Record this launch replaces
 * @param {string} [launch.actor] - Who acts: the colleague (a web op as them) or `admin`
 * @param {Object} [seams] - `roots` (read_web_roots), `sessions` (stored records), `live_tmux` (live tmux names)
 * @returns {Promise<string|null>} Refusal, safe to show
 */
export const colleague_launch_refusal = async ( { user, mode, ports = [], mounts = [], workspace_real, kind, except = null, actor = user.id }, {
    roots = () => read_web_roots().roots,
    sessions = list_stored_sessions,
    live_tmux = live_tmux_names,
} = {} ) => {

    // Colleagues work in their own clone of a repo; a workspace folder can't be cloned yet
    if( kind !== `repo` ) return `Babysit Web colleagues can only work in Git repositories`

    return launch_refusal( user, {
        mode,
        ports,
        mounts,
        workspace_real,
        roots: roots(),
        live_sessions: await count_running_launches( user.id, { except, sessions, live_tmux } ),
        actor,
    } )

}

/**
 * The grant pre-check of a restart, from every route (web sheet, monitor
 * action, `babysit restart`, account auto-switch): the launch the restart
 * will really make, the stored switches with the picked modes on top, checked
 * while the session still runs. start.js checks again after resolution; this
 * one only exists so a revoked grant never closes a session that can't return.
 * @param {Object} session - Stored record being restarted
 * @param {Object} [restart]
 * @param {Object|null} [restart.modes] - Switches picked for the restart (menu, web sheet)
 * @param {string} [restart.actor=admin] - Who restarts (the web op's user)
 * @param {Object} [seams] - `find` (find_user), plus colleague_launch_refusal's seams
 * @returns {Promise<string|null>} Refusal, safe to show; null for the admin's sessions
 */
export const restart_grant_refusal = async ( session, { modes = null, actor = ADMIN_ID } = {}, { find = find_user, ...seams } = {} ) => {

    const owner = owner_of( session )
    if( is_admin( owner ) ) return null
    const user = find( owner )
    if( !user ) return `This Babysit Web user no longer exists; ask the admin`

    // Picked modes replace stored ones; a key the restart leaves unset keeps the stored value
    const picked = Object.fromEntries( Object.entries( modes || {} ).filter( ( [ , value ] ) => value !== undefined ) )
    const launch = { ...stored_launch_options( session ), ...picked }

    // Realpath like start.js; a vanished folder keeps its stored path (and then refuses)
    const original = session_original_workspace( session )
    let workspace_real = null
    try {
        workspace_real = original && realpathSync.native( original )
    } catch {
        workspace_real = resolve( original )
    }

    return colleague_launch_refusal( {
        user, actor,
        mode: launch,
        ports: launch.ports || [],
        // Bound read-only unless the grant is writable, so only the name can refuse here
        mounts: ( launch.mounts || [] ).map( name => ( { name, readonly: true } ) ),
        workspace_real,
        kind: session_workspace_kind( session ),
        except: session.babysit_id,
    }, seams )

}

/**
 * How a colleague's session stages host logins, for the launch and every
 * monitor that reattaches to it: only the agents their `logins` grant names
 * (a lent login such as OpenCode's Codex included), and never a write back
 * from their container into the admin's credential files.
 * @param {Object|null} user - The colleague (null: admin, nothing to narrow)
 * @returns {Object} Extra setup_credentials options
 */
export const colleague_credential_options = user => user
    ? { allow_agent: name => user.grants.logins.includes( name ), write_back: false }
    : {}

/**
 * A colleague's git identity: their user record by default (name falls back to
 * their display name). A host value wins only where it really passes through
 * to them: the admin granted that rc variable by name and this launch did not
 * exclude it. The committer follows the resolved author unless its own host
 * value passes. Inside the container these are plain environment variables, so
 * the colleague can still export their own.
 * @param {Object} user - The colleague
 * @param {Object} [env={}] - Launch environment (~/.babysitrc already sourced)
 * @param {Object} [options]
 * @param {string[]} [options.excluded=[]] - Variables this launch picked to keep out
 * @returns {Object} `{ GIT_AUTHOR_NAME, … }`, empty values left out
 */
export const colleague_git_identity = ( { name, git_name, git_email, grants }, env = {}, { excluded = [] } = {} ) => {

    const recorded = { NAME: git_name || name, EMAIL: git_email }
    const granted = key => grants?.rc_names?.includes( key ) && !excluded.includes( key )
    const passed = key => granted( key ) && env[ key ]?.trim() ? env[ key ] : null

    // The author first; the committer is the same person unless a host value of its own passes
    const identity = {}
    for( const part of [ `NAME`, `EMAIL` ] ) {
        identity[ `GIT_AUTHOR_${ part }` ] = passed( `GIT_AUTHOR_${ part }` ) || recorded[ part ]
        identity[ `GIT_COMMITTER_${ part }` ] = passed( `GIT_COMMITTER_${ part }` ) || identity[ `GIT_AUTHOR_${ part }` ]
    }
    return Object.fromEntries( Object.entries( identity ).filter( ( [ , value ] ) => value ) )

}

/**
 * What Docker needs to know about a colleague (src/docker/run.js `colleague`).
 * @param {Object} user - The colleague
 * @param {Object} [git] - Their resolved git identity; default: their record alone
 * @returns {{ id: string, git: Object }}
 */
export const colleague_profile = ( user, git = colleague_git_identity( user ) ) => ( {
    id: user.id,
    git,
} )
