/**
 * Multi-user read filtering, in one place. Every route reads the bridge
 * through `scope( bridge, identity )`, never the bridge itself, so a new
 * route inherits the filter instead of having to remember it.
 *
 * Rule: the admin sees everything; a colleague sees what they own. A record
 * without an owner is the admin's (records from before multi-user), so a
 * missing owner never matches a colleague. See .notes/MULTI_USER_CONTRACT.md.
 *
 * Writes go through the same view: it stamps `user` from the identity onto
 * every request the server writes, and only reaches sessions it can see.
 */

import { ADMIN_ID } from './auth.js'
import { compute_views } from './views.js'

const USER_ID = /^u_[a-f0-9]{12}$/

/**
 * The owner of a published record, normalised: anything but a colleague id is the admin.
 * @param {string|undefined|null} owner - `owner` / `user` field
 * @returns {string}
 */
export const owner_of = owner => USER_ID.test( owner || `` ) ? owner : ADMIN_ID

/**
 * Whether an identity may see a record owned by `owner`.
 * @param {Object} identity - From AccessStore / SessionStore
 * @param {string|undefined|null} owner - The record's owner (missing = admin)
 * @returns {boolean}
 */
export const visible = ( identity, owner ) => identity?.admin === true ||  !!identity?.user && owner_of( owner ) === identity.user 

// `path` is the granted folder or inside it (grants are host realpaths)
const under = ( path, folder ) => typeof path === `string` && ( path === folder || path.startsWith( folder.endsWith( `/` ) ? folder : `${ folder }/` ) )

/**
 * Filter one host document for a colleague. Pure: callers cache the result.
 * @param {string} name - fleet, asks, results, artifacts, system, prefs
 * @param {Object} document - Published document
 * @param {Object} identity - A colleague (admins never get here)
 * @returns {Object} A filtered copy
 */
export const scope_host_document = ( name, document, identity ) => {

    const mine = record => visible( identity, record?.owner )
    const grants = identity.grants || {}

    if( name === `fleet` ) {
        // Repos and presets: only inside the colleague's granted folders
        const folders = grants.folders || []
        const repos = ( document.repos || [] ).filter( repo => folders.some( folder => under( repo.path, folder ) ) )
        const keys = new Set( repos.map( repo => repo.key ) )
        const mounts = new Set( ( grants.mounts || [] ).map( mount => mount.name ) )
        return {
            ...document,
            repos,
            presets: ( document.presets || [] ).filter( preset => keys.has( preset.repo_key ) ),
            history: ( document.history || [] ).filter( mine ),
            recover: ( document.recover || [] ).filter( mine ),
            mounts: ( document.mounts || [] ).filter( mount => mounts.has( typeof mount === `string` ? mount : mount?.name ) ),
        }
    }

    if( name === `asks` ) return { ...document, asks: ( document.asks || [] ).filter( mine ) }

    // Receipts name their requester as `user`
    if( name === `results` ) return { ...document, results: ( document.results || [] ).filter( result => visible( identity, result?.user ) ) }

    if( name === `artifacts` ) {
        const artifacts = ( document.artifacts || [] ).filter( mine )
        const ids = new Set( artifacts.map( artifact => artifact.id ) )
        // A public link follows its artifact's owner (or carries its own)
        const public_links = ( document.public || [] ).filter( link => link?.owner !== undefined ? mine( link ) : ids.has( link?.artifact_id ) )
        return { ...document, artifacts, public: public_links }
    }

    // system: whole-host metrics, fine for everyone; prefs: already per user
    return document

}

/**
 * One person's view of the bridge. Reads are filtered by `visible`; writes
 * carry `user`. The admin's view filters nothing but stamps all the same.
 * @param {import('./bridge.js').BridgeStore} bridge - Shared store
 * @param {Object} identity - `{ user, admin, role, grants }`
 * @returns {Object} View with the read and write methods routes use
 */
export const scope = ( bridge, identity ) => {

    const admin = identity.admin === true
    const { user } = identity
    const can_see = owner => visible( identity, owner )

    // Colleague prefs live in prefs-<id>.json; the admin keeps prefs.json
    const prefs_name = admin ? `prefs` : `prefs-${ user }`

    // Thread id → owner, from what the host published: fleet history (closed
    // threads) and live sessions. Thread frames on the stream use it, so a
    // colleague's snapshot never needs to parse every thread doc.
    const thread_owners = () => {
        const owners = new Map()
        for( const entry of bridge.host_file( `fleet` )?.history || [] ) if( entry?.thread_id ) owners.set( entry.thread_id, entry.owner )
        for( const state of bridge.sessions() ) if( state.thread_id ) owners.set( state.thread_id, state.owner )
        return owners
    }

    const view = {

        identity,
        // Viewers sharing a key see the same thing (the stream groups by it)
        key: admin ? ADMIN_ID : user,

        // ── Reads ────────────────────────────────────────────────────

        sessions: () => bridge.sessions().filter( state => can_see( state.owner ) ),

        overview() {
            const sessions = bridge.summaries().filter( summary => can_see( summary.owner ) )
            const usage = bridge.account_usage()
            return { sessions, usage, views: compute_views( sessions, usage, view.host_file( `prefs` ) ) }
        },

        status: () => bridge.status( view.overview() ),

        session( session_id ) {
            const state = bridge.session( session_id )
            return state && can_see( state.owner ) ? state : null
        },

        thread( thread_id ) {
            const thread = bridge.thread( thread_id )
            if( !thread || admin ) return thread
            // The doc's own owner; a live thread whose doc predates it falls back to its session's
            const owner = thread.owner !== undefined ? thread.owner : thread_owners().get( thread_id )
            return can_see( owner ) ? thread : null
        },

        host_file( name ) {
            if( name === `prefs` ) return bridge.host_file( prefs_name )
            const document = bridge.host_file( name )
            if( !document || admin ) return document
            return bridge.scoped_host_file( name, document, identity )
        },

        // ── Change markers (the stream) ──────────────────────────────

        sessions_marker: ( base = bridge.session_files_marker() ) => `${ base }|prefs@${ bridge.host_marker( prefs_name ) }`,

        host_markers: ( base = bridge.host_markers() ) => ( { ...base, prefs: bridge.host_marker( prefs_name ) } ),

        thread_markers( base = bridge.thread_markers() ) {
            if( admin ) return base
            const owners = thread_owners()
            return Object.fromEntries( Object.entries( base ).filter( ( [ thread_id ] ) => can_see( owners.get( thread_id ) ) ) )
        },

        // ── Writes (always stamped) ──────────────────────────────────

        pending_for: state => bridge.pending_for( state ),
        store_upload: ( bytes, content_type ) => bridge.store_upload( bytes, content_type ),
        host_request: ( body, options = {} ) => bridge.host_request( body, { ...options, user } ),
        send: options => bridge.send( { ...options, user } ),
        send_keys: options => bridge.send_keys( { ...options, user } ),
        queue_op: options => bridge.queue_op( { ...options, user } ),
        report: options => bridge.report( { ...options, user } ),
        act: options => bridge.act( { ...options, user } ),

    }

    return view

}
