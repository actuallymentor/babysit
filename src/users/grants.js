import { DEVICE_NAMES } from '../devices/kinds.js'
import { ADMIN_ID, is_admin, owner_of } from './store.js'

/**
 * What a colleague may do. One rule table for every request kind, applied on
 * the host (dispatcher and each monitor), so a stale button or a web bug can
 * never act beyond a person's grants. Trusted colleagues: these are guard
 * rails against accidents, not a sandbox.
 *
 *   owner  — the target thread/launch/ask/artifact must be theirs (admin: any)
 *   self   — acts on the requester's own space (their prefs, their new launch)
 *   admin  — admin only
 *   public — needs no session (accepting an invite)
 */

export const KIND_POLICY = Object.freeze( {

    // Host dispatcher kinds
    launch: `self`,
    fork: `owner`,
    close: `owner`,
    close_when_safe: `owner`,
    resume: `owner`,
    recover: `owner`,
    dismiss: `owner`,
    restart: `owner`,
    freeze: `owner`,
    archive: `owner`,
    wake: `owner`,
    unarchive: `owner`,
    rename: `owner`,
    group: `owner`,
    account: `admin`,
    prefs: `self`,
    notify: `owner`,
    ask: `owner`,
    queue: `owner`,
    artifact: `owner`,
    public_link: `owner`,
    user_accept: `public`,
    user_save: `admin`,
    user_disable: `admin`,
    merge_branch: `admin`,
    ready: `owner`,
    login_add: `self`,
    setting: `admin`,
    prompt: `admin`,
    subscription: `admin`,
    signin: `admin`,
    // Its launch is checked like any launch, once when queued and again when it starts
    queue_launch: `self`,
    queued_launch: `owner`,
    // The dispatcher also asks for the folder and the host env grant
    pulls: `self`,
    // Moves the admin's own checkout; a colleague's clone never pulls it either
    repo_sync: `admin`,
    // The requests inside are each checked under their own rule
    voice: `self`,
    voice_clip: `owner`,
    voice_setup: `admin`,
    update: `admin`,
    // The Usage page's refresh button; everyone still sees only their own numbers
    count_usage: `self`,
    // Folder names can say something about other people's work
    measure_disk: `admin`,
    // Everyone who has the repository sees it
    logo: `admin`,

    // Monitor kinds (each launch's own consumer)
    text: `owner`,
    action: `owner`,
    keys: `owner`,
    report: `owner`,

} )

/** A request the grant rules refuse; the message is safe to show. */
export class GrantError extends Error {}

/**
 * Whether a person may act on a record. The admin may act on everything.
 * @param {string|undefined} user - Requesting user id (missing = admin)
 * @param {Object|null} record - Target record with an optional `owner`
 * @returns {boolean}
 */
export const owns = ( user, record ) => is_admin( user ) ||  Boolean( record ) && owner_of( record ) === user 

/**
 * Check one request against the policy table.
 * @param {string|undefined} user - Requesting user id
 * @param {string} kind - Request kind
 * @param {Object|null} [target] - Record the request acts on, for `owner` kinds
 * @throws {GrantError} When the request is refused
 */
export const assert_kind_allowed = ( user, kind, target = null ) => {

    const policy = KIND_POLICY[ kind ]
    if( !policy ) throw new GrantError( `Unknown request kind` )
    if( policy === `public` || is_admin( user ) ) return
    if( policy === `admin` ) throw new GrantError( `Only the admin can do that` )
    if( policy === `owner` && !owns( user, target ) ) throw new GrantError( `That belongs to someone else` )

}

/**
 * Why a colleague's launch is refused, or null when it may start. Called once
 * with the fully resolved launch, right before Docker, so presets, stored
 * switches and restarts can't slip a power past it.
 * @param {Object|null} user - The colleague (null = admin, never refused)
 * @param {Object} launch - Resolved launch
 * @param {Object} launch.mode - Resolved mode flags (host, docker, read_transcripts, devices…)
 * @param {string[]} [launch.ports] - Published ports
 * @param {Object[]} [launch.mounts] - Named mounts `{ name, readonly }`
 * @param {string} launch.workspace_real - Realpath of the original workspace
 * @param {string[]} launch.roots - Realpaths of web.roots
 * @param {number} [launch.live_sessions] - The colleague's live launches, this one excluded
 * @param {string} [launch.actor] - Who is acting (default: the colleague). The admin may still
 *   resume, fork or restart a disabled colleague's threads; the colleague profile still applies
 * @returns {string|null}
 */
export const launch_refusal = ( user, { mode = {}, ports = [], mounts = [], workspace_real, roots = [], live_sessions = 0, actor = user?.id } ) => {

    if( !user ) return null
    if( user.disabled && actor === user.id ) return `This account is disabled`

    const { grants } = user
    if( mode.host ) return `The host runtime is admin only`
    if( mode.docker ) return `Docker access is admin only`
    if( mode.read_transcripts ) return `Reading every transcript is admin only`

    const devices = DEVICE_NAMES.filter( name => mode[ name ] )
    const missing_device = devices.find( name => !grants.devices.includes( name ) )
    if( missing_device ) return `No grant for ${ missing_device } devices`

    if( ports.length && !grants.ports ) return `No grant for port forwarding`

    for( const mount of mounts ) {
        const grant = grants.mounts.find( held => held.name === mount.name )
        if( !grant ) return `No grant for the ${ mount.name } mount`
        if( !mount.readonly && !grant.writable ) return `The ${ mount.name } mount is read-only for you`
    }

    // Folders: inside a granted folder, and still inside what the admin opened to the web
    const inside = ( real, root ) => real === root || real.startsWith( root.endsWith( `/` ) ? root : `${ root }/` )
    if( !workspace_real || !grants.folders.some( folder => inside( workspace_real, folder ) ) ) return `No grant for this folder`
    if( !roots.some( root => inside( workspace_real, root ) ) ) return `This folder is outside the web roots`

    if( live_sessions >= grants.session_cap ) return `You have reached your limit of ${ grants.session_cap } running sessions; close one first`

    return null

}

/**
 * The admin id, re-exported so callers import grants from one place.
 */
export { ADMIN_ID }
