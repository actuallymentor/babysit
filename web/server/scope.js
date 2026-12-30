/**
 * Multi-user read filtering, in one place. Every route reads the bridge
 * through `scope( bridge, identity )`, never the bridge itself, so a new
 * route inherits the filter instead of having to remember it.
 *
 * Rule: the admin sees everything; a colleague sees what they own. A record
 * without an owner is the admin's (records from before multi-user), so a
 * missing owner never matches a colleague. See .notes/MULTI_USER_CONTRACT.md.
 *
 * Writes go through the same view: it stamps a colleague's `user` onto every
 * request the server writes, and only reaches sessions it can see. The admin
 * is never stamped: a missing `user` means the admin, and monitors and
 * dispatchers from before multi-user refuse keys they don't know.
 */

import { createHash } from 'node:crypto'
import { ADMIN_ID } from './auth.js'
import { compute_views } from './views.js'

const USER_ID = /^u_[a-f0-9]{12}$/

// Grant names that are agents; any other login name is a Claude account (`default` = the rc token)
const AGENT_LOGINS = [ `codex`, `opencode`, `antigravity` ]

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

/**
 * Whether this identity may read invite links: only the admin who can act on
 * them (a write-role browser login). API keys and the read-only admin can't.
 * @param {Object} identity
 * @returns {boolean}
 */
export const sees_invites = identity => identity?.admin === true && identity.role === `write` && !identity.api_key

// A receipt without its plaintext invite link (user_save puts one in `ref`) or
// a sign-in's link and code
const without_invite = result => {
    if( result?.ref?.url && result.ref.needs_code !== undefined ) return { ...result, ref: { id: result.ref.id } }
    if( !result?.ref || typeof result.ref !== `object` || !Object.hasOwn( result.ref, `invite_url_path` ) ) return result
    const ref = { ...result.ref }
    delete ref.invite_url_path
    return { ...result, ref }
}

/**
 * Account usage a colleague may see: Claude accounts named in their `logins`
 * grant (a lone, unnamed account is `default`), other agents when granted by name.
 * @param {Object|null} usage - bridge.account_usage()
 * @param {Object} grants - The colleague's grants
 * @returns {Object|null}
 */
export const scope_usage = ( usage, grants ) => {
    if( !usage ) return usage
    const logins = grants?.logins || []
    const granted = entry => entry?.agent === `claude` ? logins.includes( entry.account || `default` ) : AGENT_LOGINS.includes( entry?.agent ) && logins.includes( entry.agent )
    return { ...usage, agents: ( usage.agents || [] ).filter( granted ) }
}

// Usage rows `[ hour, model, repo, person, tokens, dollars ]` index the name tables: a
// colleague gets their own rows, and only the names those rows use
const own_usage = ( document, identity ) => {

    const models = []
    const repos = []
    const reindex = ( names, table, index ) => {
        const name = table?.[ index ]
        if( name === undefined ) return -1
        return names.includes( name ) ? names.indexOf( name ) : names.push( name ) - 1
    }

    const people = document.people || []
    const rows = ( document.rows || [] )
        // An index without a person is nobody's here, unlike a record without an owner
        .filter( ( [ , , , person ] ) => people[ person ] && visible( identity, people[ person ].id ) )
        .map( ( [ hour, model, repo, , tokens, dollars = null ] ) => [ hour, reindex( models, document.models, model ), reindex( repos, document.repos, repo ), 0, tokens, dollars ] )
    // Named fields only: a field added later stays the admin's until someone decides
    const { protocol, generated_at, since, counted_from, prices_at, status } = document
    return { protocol, generated_at, since, counted_from, prices_at, status, models, repos, people: people.filter( ( { id } ) => visible( identity, id ) ), rows }

}

// `path` is the granted folder or inside it (grants are host realpaths)
const under = ( path, folder ) => typeof path === `string` && ( path === folder || path.startsWith( folder.endsWith( `/` ) ? folder : `${ folder }/` ) )

/**
 * Filter one host document for a colleague. Pure: callers cache the result.
 * @param {string} name - fleet, asks, results, artifacts, system, prefs, usage_stats, recent_threads
 * @param {Object} document - Published document
 * @param {Object} identity - A colleague, or an admin who may not see invites (results only)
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
            // A 2.81 host still lists every repository's picture here; nothing shows them anymore
            pictures: undefined,
            logos: Object.fromEntries( Object.entries( document.logos || {} ).filter( ( [ key ] ) => keys.has( key ) ) ),
            // Changing them is the admin's
            logo_control: {},
            history: ( document.history || [] ).filter( mine ),
            recover: ( document.recover || [] ).filter( mine ),
            mounts: ( document.mounts || [] ).filter( mount => mounts.has( typeof mount === `string` ? mount : mount?.name ) ),
            // Shared home skills reach colleagues' sessions, the admin's own Claude skills do not;
            // a repo's only whoever may see that repo
            skills: { user: document.skills?.shared ? document.skills.user : [], repos: Object.fromEntries( Object.entries( document.skills?.repos || {} ).filter( ( [ key ] ) => keys.has( key ) ) ) },
            // Babysit settings are the admin's (names and set-or-not only, still not theirs)
            settings: [],
            // So are the host's subscriptions; undefined keeps their own login form
            subscriptions: undefined,
            // So is updating the host
            update: null,
        }
    }

    if( name === `asks` ) return { ...document, asks: ( document.asks || [] ).filter( mine ) }

    // Receipts name their requester as `user`; invite links are for the write admin only
    if( name === `results` ) return { ...document, results: ( document.results || [] ).filter( result => visible( identity, result?.user ) ).map( without_invite ) }

    if( name === `artifacts` ) {
        const artifacts = ( document.artifacts || [] ).filter( mine )
        const ids = new Set( artifacts.map( artifact => artifact.id ) )
        // A public link follows its artifact's owner (or carries its own)
        const public_links = ( document.public || [] ).filter( link => link?.owner !== undefined ? mine( link ) : ids.has( link?.artifact_id ) )
        return { ...document, artifacts, public: public_links }
    }

    if( name === `recent_threads` ) return { protocol: document.protocol, threads: ( document.threads || [] ).filter( mine ) }

    // Personal for the admin too: names people gave their files, and only their sender may reuse them
    if( name === `files` ) return { ...document, files: ( document.files || [] ).filter( file => owner_of( file?.owner ) === ( identity.admin ? ADMIN_ID : identity.user ) ) }

    if( name === `usage_stats` ) return own_usage( document, identity )

    if( name === `voice` ) return { ...document, clips: ( document.clips || [] ).filter( mine ) }

    if( name === `launch_queue` ) return { ...document, entries: ( document.entries || [] ).filter( mine ) }

    // system: whole-host metrics, fine for everyone. A document nobody wrote a rule for reaches no colleague
    return name === `system` ? document : null

}

/**
 * One person's view of the bridge. Reads are filtered by `visible`; writes
 * carry a colleague's `user`. The admin's view filters nothing (bar invite
 * links for API keys and the read-only role) and stamps nothing.
 * @param {import('./bridge.js').BridgeStore} bridge - Shared store
 * @param {Object} identity - `{ user, admin, role, grants }`
 * @returns {Object} View with the read and write methods routes use
 */
export const scope = ( bridge, identity ) => {

    const admin = identity.admin === true
    const { user } = identity
    // Stamped on writes: colleagues only (missing = admin, see the header)
    const stamp = admin ? undefined : user
    const can_see = owner => visible( identity, owner )

    // Colleague prefs live in prefs-<id>.json; the admin keeps prefs.json
    const prefs_name = admin ? `prefs` : `prefs-${ user }`

    const grants_mark = admin ? `` : createHash( `sha256` ).update( JSON.stringify( identity.grants ?? null ) ).digest( `hex` ).slice( 0, 12 )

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
        // Whose recordings and images this person gets: their own folder, the admin everybody's
        sees: owner => can_see( owner ),
        // Viewers sharing a key see the same thing (the stream groups by it)
        key: !admin ? user : sees_invites( identity ) ? ADMIN_ID : `${ ADMIN_ID }|no-invites`,

        // ── Reads ────────────────────────────────────────────────────

        sessions: () => bridge.sessions().filter( state => can_see( state.owner ) ),

        overview() {
            const sessions = bridge.summaries().filter( summary => can_see( summary.owner ) )
            // Colleagues see only the logins they were granted (and pick from those)
            const usage = admin ? bridge.account_usage() : scope_usage( bridge.account_usage(), identity.grants )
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
            // The admin sees every document whole, but results only with invite links when they may use them
            if( !document || admin && name !== `files` && ( name !== `results` || sees_invites( identity ) ) ) return document
            return bridge.scoped_host_file( name, document, identity )
        },

        // ── Change markers (the stream) ──────────────────────────────

        sessions_marker: ( base = bridge.session_files_marker() ) => `${ base }|prefs@${ bridge.host_marker( prefs_name ) }`,

        host_markers: ( base = bridge.host_markers() ) => ( {
            // A colleague's copy also depends on their grants, and the app keeps copies between visits
            ...admin ? base : Object.fromEntries( Object.entries( base ).map( ( [ name, marker ] ) => [ name, marker && `${ marker }|${ grants_mark }` ] ) ),
            // Without invite links it is another document, also for the same person on a read-only login
            ...admin && base.results && !sees_invites( identity ) && { results: `${ base.results }|no-invites` },
            prefs: bridge.host_marker( prefs_name ),
            // The file's own marker moves (and grows) when anyone stores something: use one of just their list
            files: base.files && createHash( `sha256` ).update( JSON.stringify( view.host_file( `files` )?.files || [] ) ).digest( `hex` ).slice( 0, 16 ),
        } ),

        thread_markers( base = bridge.thread_markers() ) {
            if( admin ) return base
            const owners = thread_owners()
            return Object.fromEntries( Object.entries( base ).filter( ( [ thread_id ] ) => can_see( owners.get( thread_id ) ) ) )
        },

        // ── Writes (colleagues stamped) ──────────────────────────────

        pending_for: state => bridge.pending_for( state ),
        // Upload ids are random and told only to the uploader
        receive_upload: request => bridge.receive_upload( request ),
        discard_upload: id => bridge.discard_upload( id ),
        host_request: ( body, options = {} ) => bridge.host_request( body, { ...options, user: stamp } ),
        send: options => bridge.send( { ...options, user: stamp, stored: view.host_file( `files` )?.files } ),
        send_keys: options => bridge.send_keys( { ...options, user: stamp } ),
        queue_op: options => bridge.queue_op( { ...options, user: stamp } ),
        report: options => bridge.report( { ...options, user: stamp } ),
        act: options => bridge.act( { ...options, user: stamp } ),

    }

    return view

}
