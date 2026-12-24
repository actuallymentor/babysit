/**
 * Central app store, zustand-style: one state object, `set` merges, React
 * reads slices through `use_store`. Owns the live connection (SSE with a
 * polling fallback), the offline cache, the outbox and host-result follow-up.
 */
import { useSyncExternalStore } from 'react'
import { host_op, load_host_files, load_session, load_snapshot, load_thread, normalize_artifacts, normalize_prefs, normalize_status, send_op } from './data.js'
import { merge_sections } from './sections.js'
import { take_resume_ui } from './resume.js'

const SNAPSHOT_KEY = `babysit-snapshot`
const OUTBOX_KEY = `babysit-outbox`
const ALL_USERS_KEY = `babysit-all-users`
// Who the cached snapshot and outbox belong to (missing: the admin, caches from before multi-user)
const IDENTITY_KEY = `babysit-identity`
const POLL_MS = 3_000
const RETRY_MS = 5_000
const STALE_MS = 12_000
const FOLLOW_MS = 60_000
const OVERRIDE_MS = 20_000

// ── Store core ──────────────────────────────────────────────────────

const read_storage = ( key, fallback ) => {
    try {
        return JSON.parse( localStorage.getItem( key ) ) ?? fallback
    } catch {
        return fallback
    }
}

const write_storage = ( key, value ) => {
    try {
        localStorage.setItem( key, JSON.stringify( value ) )
    } catch { /* Private mode or quota: the app works without the cache */ }
}

// A copy saved by an older version may lack newer prefs fields: fill defaults under it
// (not normalize_prefs again: its time parsing would null the stored ms stamps)
const stored = read_storage( SNAPSHOT_KEY, null )
// Copies saved before 2.39 still carry the retired brief and its prefs stamps: shed them for good
if( stored?.brief !== undefined ) {
    delete stored.brief
    delete stored.prefs?.brief_seen_at
    delete stored.prefs?.last_active_at
    write_storage( SNAPSHOT_KEY, stored )
}
const cached = stored && { ...stored, prefs: { ...normalize_prefs( null ), ...stored.prefs } }

// Overlays closed: the boot state, and what signing out returns to
const ui_defaults = () => ( { palette: false, help: false, prompts: false, sheet: null, restart: null, confirm: null, terminal: null, typing: false, selection: [], artifacts: null, artifact: null, publicize: null, protect: null, group_message: null } )

let state = {
    snapshot: cached,
    loaded: Boolean( cached ),
    // The artifact list came from the host, not the cache: a missing id really is missing
    artifacts_fresh: false,
    stale: Boolean( cached ),
    received_at: 0,
    transport: `connecting`,
    threads: {},
    details: {},
    prefs_patch: {},
    overrides: {},
    outbox: read_storage( OUTBOX_KEY, [] ),
    toasts: [],
    follows: {},
    // Launches sent but not yet live: optimistic sidebar/board rows (see launch())
    launches: [],
    // Bumped when a snooze wakes, so the model re-derives with no new snapshot
    wake_tick: 0,
    // Login role from /api/me: `write` may submit, publicize and delete; `read` only looks
    role: null,
    // Who is signed in (modules/users.js normalize_me); null until /api/me lands
    me: null,
    // Colleagues, for the admin's owner pills and console (`/api/users`)
    users: [],
    // The admin's "All users" toggle (per device): off shows only the admin's own threads
    all_users: read_storage( ALL_USERS_KEY, true ) !== false,
    // An update reload puts back the overlays that were open (see resume.js)
    ui: { ...ui_defaults(), ...take_resume_ui() },
}

const listeners = new Set()

/** Current state, for event handlers outside React. */
export const get_state = () => state

/**
 * Merge a patch (or the result of a function of state) into the store.
 * @param {Object|Function} patch - Partial state or `state => partial`
 */
export const set_state = patch => {
    const next = typeof patch === `function` ? patch( state ) : patch
    state = { ...state, ...next }
    listeners.forEach( listener => listener() )
}

const subscribe = listener => {
    listeners.add( listener )
    return () => listeners.delete( listener )
}

/**
 * Read one slice of the store; re-renders only when the slice changes.
 * @param {Function} selector - `state => slice`, must return stable references
 */
export const use_store = selector => useSyncExternalStore( subscribe, () => selector( state ) )

/** Signed out: close everything, overlays an update reload brought back included. */
export const reset_ui = () => {
    // A confirm still waiting answers "no", so the action awaiting it settles
    state.ui.confirm?.resolve?.( false )
    set_state( { ui: ui_defaults() } )
}

/**
 * Drop everything cached for whoever was signed in: the snapshot, thread
 * docs, prefs patches and the persistent outbox. Queued writes must never
 * replay under another identity.
 */
export const forget_identity_data = () => {
    clearTimeout( save_timer )
    stop_live()
    for( const key of [ SNAPSHOT_KEY, OUTBOX_KEY, IDENTITY_KEY ] ) {
        try {
            localStorage.removeItem( key )
        } catch { /* Private mode: nothing was stored */ }
    }
    set_state( { snapshot: null, loaded: false, artifacts_fresh: false, stale: false, received_at: 0, threads: {}, details: {}, prefs_patch: {}, overrides: {}, outbox: [], follows: {}, launches: [] } )
}

/**
 * Signed in as `id`: when the cached data belongs to someone else, forget it
 * before anything renders or replays. Then remember whose it is.
 * @param {string} id - `/api/me` user id
 */
export const adopt_identity = id => {
    if( !id ) return
    if( read_storage( IDENTITY_KEY, `admin` ) !== id ) forget_identity_data()
    write_storage( IDENTITY_KEY, id )
}

/** The admin's "All users" toggle: kept per device. */
export const set_all_users = on => {
    write_storage( ALL_USERS_KEY, on )
    set_state( { all_users: on } )
}

/** Merge into the UI slice (dialogs, palette, selection). */
export const set_ui = patch => set_state( { ui: { ...state.ui, ...typeof patch === `function` ? patch( state.ui ) : patch } } )

// ── Toasts ──────────────────────────────────────────────────────────

let toast_sequence = 0

/**
 * Show a short status line; errors stay until dismissed.
 * @param {string} text - Message
 * @param {Object} [options]
 * @param {boolean} [options.error=false] - Failure styling, no auto-dismiss
 */
export const toast = ( text, { error = false } = {} ) => {
    const id = ++toast_sequence
    set_state( { toasts: [ ...state.toasts.slice( -3 ), { id, text, error } ] } )
    if( !error ) setTimeout( () => dismiss_toast( id ), 5_000 )
}

export const dismiss_toast = id => set_state( { toasts: state.toasts.filter( entry => entry.id !== id ) } )

// ── Snapshot merging ────────────────────────────────────────────────

// Note edits the host copy doesn't reflect yet: a text it lacks, or a delete it still has
const pending_notes = ( host = {}, local = {} ) => Object.fromEntries( Object.entries( local ).filter( ( [ thread_id, note ] ) => note ? host[ thread_id ]?.text !== note.text?.trim() : thread_id in host ) )

let save_timer = null

const accept = partial => {
    const snapshot = { status: null, fleet: null, asks: [], prefs: normalize_prefs( null ), results: [], artifacts: normalize_artifacts( null ), system: null, files: [], ...state.snapshot, ...partial }
    // Note edits the host now reflects are done: drop them, or a later edit on another device would be masked
    const notes = partial.prefs && state.prefs_patch.notes && pending_notes( partial.prefs.notes, state.prefs_patch.notes )
    const prefs_patch = notes ? { ...state.prefs_patch, notes } : state.prefs_patch
    const artifacts_fresh = state.artifacts_fresh || Boolean( partial.artifacts )
    set_state( { snapshot, prefs_patch, artifacts_fresh, loaded: true, stale: false, received_at: Date.now() } )
    settle_follows( snapshot.results )
    settle_launches( snapshot )

    // Offline cache: the last snapshot, written at most every few seconds
    clearTimeout( save_timer )
    save_timer = setTimeout( () => write_storage( SNAPSHOT_KEY, snapshot ), 2_000 )
}

// ── Live connection ─────────────────────────────────────────────────

let source = null
let poll_timer = null
let started = false
const thread_listeners = new Map()
// Refcounted actively mounted thread views (StrictMode-safe): only watched
// threads are refreshed on poll/reconnect or subscribed on SSE.
const thread_watchers = new Map()
const MAX_CACHED_THREADS = 12
const thread_lru = []

const touch_thread_lru = thread_id => {
    const idx = thread_lru.indexOf( thread_id )
    if( idx !== -1 ) thread_lru.splice( idx, 1 )
    thread_lru.push( thread_id )
}

const evict_old_threads = () => {
    if( thread_lru.length <= MAX_CACHED_THREADS ) return
    let next = null
    for( let i = 0; i < thread_lru.length && thread_lru.length > MAX_CACHED_THREADS; ) {
        const id = thread_lru[ i ]
        if( ( thread_watchers.get( id ) || 0 ) > 0 ) {
            i++
            continue
        }
        thread_lru.splice( i, 1 )
        if( id in ( next || state.threads ) ) {
            if( !next ) next = { ...state.threads }
            delete next[ id ]
        }
    }
    if( next ) set_state( { threads: next } )
}

const poll = async () => {
    if( document.visibilityState !== `visible` && state.loaded ) return
    try {
        const snapshot = await load_snapshot()
        accept( snapshot )
        refresh_details( snapshot.status.sessions, { force: true } )
        for( const thread_id of thread_watchers.keys() ) refresh_thread( thread_id )
    } catch ( error ) {
        if( error.status_code === 401 ) return
        set_state( { stale: true } )
    }
}

const start_polling = () => {
    if( poll_timer ) return
    set_state( { transport: `poll` } )
    poll()
    poll_timer = setInterval( poll, POLL_MS )
}

// A `thread:<id>` frame only says the doc moved; the doc itself is fetched
const listen_thread = thread_id => {
    if( !source || thread_listeners.has( thread_id ) ) return
    const handler = () => refresh_thread( thread_id )
    thread_listeners.set( thread_id, handler )
    source.addEventListener( `thread:${ thread_id }`, handler )
}

// Session frames carry no container totals; keep the last ones
const accept_sessions = data => {
    const status = normalize_status( data )
    accept( { status: { ...status, containers: status.containers || state.snapshot?.status?.containers || null } } )
    refresh_details( status.sessions )
}

const accept_host = async names => {
    try {
        accept( await load_host_files( names ) )
        return true
    } catch ( error ) {
        if( error.status_code !== 401 ) set_state( { stale: true } )
        return false
    }
}

const start_stream = () => {

    if( typeof EventSource === `undefined` ) return start_polling()

    let opened = false
    let snapshots_seen = 0
    let eager_host_ok = false
    let eager_host_done = false
    let initial_hosts = null
    source = new EventSource( `/api/stream` )
    const on = ( type, handler ) => source.addEventListener( type, event => handler( JSON.parse( event.data || `{}` ) ) )

    // Start core host-file fetches immediately in parallel with opening the SSE stream
    // so cold load doesn't wait a full round-trip for the first `snapshot` event.
    // `system` is omitted here and fetched only when `snapshot` advertises it (avoiding 404s on older hosts).
    const EAGER_HOSTS = [ `fleet`, `asks`, `prefs`, `results`, `artifacts` ]
    const eager_set = new Set( EAGER_HOSTS )
    accept_host( EAGER_HOSTS ).then( ok => {
        eager_host_ok = ok
        eager_host_done = true
        // If the first snapshot arrived while this eager fetch was in flight and failed, retry once now
        if( !ok && snapshots_seen === 1 && initial_hosts?.length ) accept_host( initial_hosts )
    } )

    // snapshot: sessions inline, host files by marker; host: names that moved
    on( `snapshot`, data => {
        snapshots_seen += 1
        accept_sessions( data )
        const host = data.host && Object.keys( data.host ).length ? data.host : null
        // Skip null-marker host docs (e.g. older host without system.json) instead of causing 404s
        const present = host ? Object.keys( host ).filter( name => host[ name ] !== null ) : [ `fleet`, `asks`, `prefs`, `results`, `artifacts`, `system` ]
        const absent = host ? Object.keys( host ).filter( name => host[ name ] === null && name === `system` ) : []
        if( absent.length ) accept( { system: null } )
        // An index from another host would skip uploads this one still needs
        if( host && !host.files ) accept( { files: [] } )
        if( snapshots_seen === 1 ) initial_hosts = present
        // Skip refetching eager docs on the initial snapshot while the boot fetch succeeded or is in flight;
        // still fetch any extra advertised docs (such as `system`) and refetch all on failure or SSE reconnect.
        if( snapshots_seen > 1 || eager_host_done && !eager_host_ok ) {
            if( present.length ) accept_host( present )
        } else {
            const extra = present.filter( name => !eager_set.has( name ) )
            if( extra.length ) accept_host( extra )
        }
        for( const thread_id of thread_watchers.keys() ) refresh_thread( thread_id )
    } )
    on( `sessions`, accept_sessions )
    on( `host`, data => {
        const changed = data.changed || {}
        const present = Object.keys( changed ).filter( name => changed[ name ] !== null )
        if( changed.system === null ) accept( { system: null } )
        if( present.length ) accept_host( present )
    } )

    source.addEventListener( `open`, () => {
        opened = true
        // A (re)connect often follows a redeploy: let the PWA look for a new shell
        window.dispatchEvent( new Event( `babysit-live-open` ) )
        set_state( { transport: `sse` } )
        clearInterval( poll_timer )
        poll_timer = null
    } )

    // A stream that never opened (old server, buffering proxy) means polling
    // for good; a dropped one reconnects by itself while polling bridges the gap
    source.addEventListener( `error`, () => {
        if( !opened || source.readyState === EventSource.CLOSED ) {
            source.close()
            source = null
            thread_listeners.clear()
            return start_polling()
        }
        set_state( { stale: true } )
        start_polling()
    } )

    for( const thread_id of thread_watchers.keys() ) listen_thread( thread_id )

}

// Close the stream and polling: the next start_live (the next sign-in) reconnects
// as whoever is signed in then, so no frame of the last person's view lands after
const stop_live = () => {
    source?.close()
    source = null
    thread_listeners.clear()
    clearInterval( poll_timer )
    poll_timer = null
}

/** Open the live connection once per page; idempotent. After stop_live it reconnects. */
export const start_live = () => {

    if( started ) {
        if( !source && !poll_timer ) start_stream()
        return
    }
    started = true

    start_stream()
    retry_outbox()

    // A snapshot older than STALE_MS is marked stale even if no error fired
    setInterval( () => {
        if( state.received_at && Date.now() - state.received_at > STALE_MS && !state.stale && state.transport !== `sse` ) set_state( { stale: true } )
    }, 2_000 )
    setInterval( retry_outbox, RETRY_MS )
    window.addEventListener( `online`, () => {
        retry_outbox()
        poll()
    } )
    // Only poll on tab focus when SSE isn't live, is stale, or the tab was hidden
    // long enough (>30s) that a laptop sleep / mobile suspend may have left a half-open socket.
    let hidden_at = 0
    document.addEventListener( `visibilitychange`, () => {
        if( document.visibilityState !== `visible` ) {
            hidden_at = Date.now()
            return
        }
        const slept = hidden_at > 0 && Date.now() - hidden_at > 30_000
        hidden_at = 0
        const sse_healthy = state.transport === `sse` && !state.stale && source?.readyState === EventSource.OPEN
        if( !sse_healthy || slept ) poll()
    } )

}

// ── Thread documents ────────────────────────────────────────────────

const set_thread = ( thread_id, patch ) => set_state( { threads: { ...state.threads, [ thread_id ]: { ...state.threads[ thread_id ], ...patch } } } )

/** Fetch one thread document; keeps the old copy on failure. */
export const refresh_thread = async thread_id => {
    try {
        const doc = await load_thread( thread_id )
        // Don't resurrect an unwatched thread that was already LRU-evicted while in flight
        if( !thread_watchers.has( thread_id ) && !thread_lru.includes( thread_id ) ) return
        set_thread( thread_id, { doc, error: null, stale: !thread_watchers.has( thread_id ) } )
    } catch ( error ) {
        if( !thread_watchers.has( thread_id ) && !thread_lru.includes( thread_id ) ) return
        set_thread( thread_id, { error, stale: !thread_watchers.has( thread_id ) } )
    }
}

/**
 * Keep a thread document fresh while a view shows it.
 * @param {string} thread_id - Thread to watch
 * @returns {Function} Stop watching
 */
export const watch_thread = thread_id => {
    const count = ( thread_watchers.get( thread_id ) || 0 ) + 1
    thread_watchers.set( thread_id, count )
    touch_thread_lru( thread_id )
    // A copy cached from an earlier visit shows at once, but stays stale until
    // the refetch lands: what arrived meanwhile is "new since you left"
    set_thread( thread_id, { doc: state.threads[ thread_id ]?.doc || null, error: null, stale: true } )
    refresh_thread( thread_id )
    listen_thread( thread_id )
    return () => {
        const remaining = ( thread_watchers.get( thread_id ) || 1 ) - 1
        if( remaining > 0 ) {
            thread_watchers.set( thread_id, remaining )
            return
        }
        thread_watchers.delete( thread_id )
        const handler = thread_listeners.get( thread_id )
        if( handler ) source?.removeEventListener( `thread:${ thread_id }`, handler )
        thread_listeners.delete( thread_id )
        // Unwatched, the copy goes stale: the next visit waits for its refetch
        set_thread( thread_id, { stale: true } )
        evict_old_threads()
    }
}

// ── Sent message previews ───────────────────────────────────────────
// In memory only: sent text never enters storage; the server tracks status

const sent_previews = new Map()

/** Remember a short preview of a text send, keyed by its request id. */
export const remember_send = ( request_id, text, session_id, files = 0 ) => {
    sent_previews.set( request_id, { preview: text.replace( /\s+/g, ` ` ).trim().slice( 0, 100 ), text, session_id, files, at: Date.now() } )
    if( sent_previews.size > 40 ) sent_previews.delete( sent_previews.keys().next().value )
}

export const sent_preview = request_id => sent_previews.get( request_id )?.preview

/** A remembered send: `{ preview, text, session_id, files, at }`, for resending a failed one. */
export const sent_send = request_id => sent_previews.get( request_id )

/** Drop a remembered send, so its message leaves the stream (callers re-render). */
export const forget_send = request_id => sent_previews.delete( request_id )

/** Request ids of this session's sends from the last `window_ms`. */
export const recent_sends = ( session_id, window_ms = 30_000 ) => [ ...sent_previews ]
    .filter( ( [ , sent ] ) => sent.session_id === session_id && Date.now() - sent.at < window_ms )
    .map( ( [ request_id ] ) => request_id )

// ── Session details ─────────────────────────────────────────────────
// Summaries carry counts only; a watched session's full detail (queue items,
// plan, last reply, terminal) is refetched whenever its revision moves.

// Several views may watch one session (thread page + terminal)
const detail_watchers = new Map()

const set_detail = ( session_id, patch ) => set_state( { details: { ...state.details, [ session_id ]: { ...state.details[ session_id ], ...patch } } } )

/** Fetch one session's full detail. */
export const refresh_detail = async session_id => {
    try {
        const { session, pending } = await load_session( session_id )
        set_detail( session_id, { session, pending, error: null } )
    } catch ( error ) {
        set_detail( session_id, { error } )
    }
}

const refresh_details = ( sessions, { force = false } = {} ) => Object.entries( state.details ).forEach( ( [ session_id, detail ] ) => {
    const summary = sessions.find( session => session.session_id === session_id )
    if( summary && ( force || summary.revision !== detail.session?.revision || summary.epoch !== detail.session?.epoch ) ) refresh_detail( session_id )
} )

/**
 * Keep a session's detail fresh while a view shows it.
 * @param {string} session_id - Session to watch
 * @returns {Function} Stop watching
 */
export const watch_session = session_id => {
    detail_watchers.set( session_id, ( detail_watchers.get( session_id ) || 0 ) + 1 )
    if( !state.details[ session_id ] ) set_detail( session_id, { session: null, pending: [], error: null } )
    refresh_detail( session_id )
    return () => {
        const count = detail_watchers.get( session_id ) - 1
        detail_watchers.set( session_id, count )
        if( count > 0 ) return
        const { [ session_id ]: _, ...rest } = state.details
        set_state( { details: rest } )
    }
}

// ── Outbox: writes that survive offline ─────────────────────────────

const save_outbox = outbox => {
    set_state( { outbox } )
    write_storage( OUTBOX_KEY, outbox )
}

// Network failures and server hiccups retry; a 4xx is the server's final word
export const retryable = error => !error.status_code || error.status_code >= 500 || error.status_code === 408 || error.status_code === 429

let retrying = false

const retry_outbox = async () => {
    if( retrying || !state.outbox.length ) return
    retrying = true
    try {
        for( const entry of state.outbox ) {
            // Forgotten meanwhile (signed out, another person signed in): send nothing more
            if( !state.outbox.includes( entry ) ) break
            try {
                const result = await send_op( entry )
                save_outbox( state.outbox.filter( other => other.body.request_id !== entry.body.request_id ) )
                if( entry.follow ) follow( result.request_id || entry.body.request_id, entry.label )
            } catch ( error ) {
                if( retryable( error ) ) break
                save_outbox( state.outbox.filter( other => other.body.request_id !== entry.body.request_id ) )
                forget_launch( entry.body.request_id )
                toast( `${ entry.label }: ${ error.message }`, { error: true } )
            }
        }
    } finally {
        retrying = false
    }
}

/**
 * Send a write now; when the network fails, park it in the outbox and retry
 * with the same request_id until the server answers.
 * @param {Object} operation - `{ path, body }` from data.js
 * @param {Object} [options]
 * @param {string} [options.label] - Human name for toasts
 * @param {boolean} [options.follow] - Watch host results for this request
 * @param {boolean} [options.queue=true] - Park in the outbox when offline; false throws instead (secrets never touch localStorage)
 * @returns {Promise<Object>} Server reply, or `{ queued: true }` when parked
 */
export const submit = async ( operation, { label = `Request`, follow: should_follow = false, queue = true } = {} ) => {

    try {
        const result = await send_op( operation )
        if( should_follow ) follow( result.request_id || operation.body.request_id, label )
        return result
    } catch ( error ) {
        if( !queue || !retryable( error ) ) throw error
        // One toast per kind of write: autosaves while offline would otherwise stack them
        const already = state.outbox.some( queued => queued.label === label )
        save_outbox( [ ...state.outbox, { ...operation, label, follow: should_follow } ] )
        if( !already ) toast( `${ label } queued; sends when the connection is back` )
        return { queued: true }
    }
}

/**
 * Submit a dispatcher request and report its result when the host answers.
 * @param {string} kind - Host request kind
 * @param {Object} fields - Kind-specific fields
 * @param {string} label - Human name, e.g. `Close Mobile release`
 * @param {Object} [options] - `{ queue, follow }`, as for submit; `follow: false` when the caller shows the outcome itself
 */
export const host = ( kind, fields, label, { queue = true, follow = true } = {} ) => submit( host_op( kind, fields ), { label, follow, queue } )

// A launch nobody hears back about stops looking like it is starting
const LAUNCH_PENDING_MS = 5 * 60_000

/**
 * Launch a thread without leaving the page: the new thread shows at once in
 * the sidebar and on the board as a "Starting…" row, until its session goes
 * live, the host refuses it, or LAUNCH_PENDING_MS pass.
 * @param {Object} fields - `launch` (or `fork`) request fields (repo_key, agent, name?, message?, …)
 * @param {Object} placeholder - What the row shows: `{ directory, title, repo_key?, forked_from? }`
 * @param {string} label - Human name for toasts
 * @param {string} [kind=launch] - Host request kind: `launch` or `fork`
 * @returns {Promise<Object>} Server reply
 */
export const launch = async ( fields, placeholder, label, kind = `launch` ) => {
    const operation = host_op( kind, fields )
    const { request_id } = operation.body
    set_state( { launches: [ ...state.launches, { request_id, at: Date.now(), thread_id: null, fields, ...placeholder } ] } )
    try {
        return await submit( operation, { label, follow: true } )
    } catch ( error ) {
        forget_launch( request_id )
        throw error
    }
}

const forget_launch = request_id => {
    if( state.launches.some( entry => entry.request_id === request_id ) ) set_state( { launches: state.launches.filter( entry => entry.request_id !== request_id ) } )
}

// Learn each launch's thread id from its receipt; drop refused, landed and stale ones
const settle_launches = snapshot => {
    if( !state.launches.length ) return
    const live = new Set( ( snapshot.status?.sessions || [] ).map( session => session.thread_id || session.session_id ) )
    const next = state.launches.flatMap( entry => {
        const result = ( snapshot.results || [] ).find( candidate => candidate.request_id === entry.request_id )
        if( result?.state === `failed` || Date.now() - entry.at > LAUNCH_PENDING_MS ) return []
        const thread_id = result?.ref?.thread_id || entry.thread_id
        if( thread_id && live.has( thread_id ) ) return []
        return [ thread_id === entry.thread_id ? entry : { ...entry, thread_id } ]
    } )
    if( next.length !== state.launches.length || next.some( ( entry, index ) => entry !== state.launches[ index ] ) ) set_state( { launches: next } )
}

// ── Host result follow-up ───────────────────────────────────────────

// A launch never navigates: the thread appears in place (launch()) and the toast says it started
const follow = ( request_id, label ) => {
    set_state( { follows: { ...state.follows, [ request_id ]: { label, at: Date.now() } } } )
    settle_follows( state.snapshot?.results || [] )
}

const settle_follows = results => {

    const pending = Object.entries( state.follows )
    if( !pending.length ) return

    const remaining = Object.fromEntries( pending.filter( ( [ request_id, { label, at } ] ) => {
        const result = results.find( entry => entry.request_id === request_id )
        if( result && [ `done`, `failed` ].includes( result.state ) ) {
            toast( result.message || `${ label }: ${ result.state }`, { error: result.state === `failed` } )
            return false
        }
        if( Date.now() - at > FOLLOW_MS ) {
            toast( `${ label }: the host has not answered yet`, { error: true } )
            return false
        }
        return true
    } ) )

    if( Object.keys( remaining ).length !== pending.length ) set_state( { follows: remaining } )

}

/**
 * Wait for the host's receipt on one request (no toast): for callers that
 * show the outcome themselves, like a merged branch's name.
 * @param {string} request_id - Request to watch
 * @param {number} [timeout_ms=FOLLOW_MS]
 * @returns {Promise<Object|null>} The finished receipt, null on timeout
 */
export const wait_for_result = ( request_id, timeout_ms = FOLLOW_MS ) => new Promise( resolve => {
    let timer = null
    const listener = () => check()
    const finish = result => {
        clearTimeout( timer )
        listeners.delete( listener )
        resolve( result )
    }
    const check = () => {
        const result = ( state.snapshot?.results || [] ).find( entry => entry.request_id === request_id && [ `done`, `failed` ].includes( entry.state ) )
        if( result ) finish( result )
        return Boolean( result )
    }
    if( check() ) return
    timer = setTimeout( () => finish( null ), timeout_ms )
    listeners.add( listener )
} )

// ── Preferences (host-synced) ───────────────────────────────────────

/**
 * Strip prefs keys an older dispatcher would reject, based on its advertised
 * `host_features`.
 * @param {Object} patch - Prefs patch
 * @returns {Object} The patch this host accepts
 */
const for_host = patch => {
    const features = state.snapshot?.fleet?.host_features || []
    let next = patch
    if( next.view && !features.includes( `loop_countdown` ) ) {
        const view = { ...next.view }
        delete view.loop_countdown
        next = { ...next, view }
    }
    if( `last_launch_prompt` in next && !features.includes( `launch_prompt` ) ) {
        const rest = { ...next }
        delete rest.last_launch_prompt
        next = rest
    }
    if( `files` in next && !features.includes( `files` ) ) {
        const rest = { ...next }
        delete rest.files
        next = rest
    }
    return next
}

/**
 * Patch synced preferences: applied locally at once, then stored on the host.
 * Every top-level key replaces that key, as the host does; `notes` merges per
 * thread (null deletes), `snooze` per thread, `sections` per section and field.
 * @param {Object} patch - Subset of pins, labels, label_colors, notes, view, sections, snooze, report_prompt, prompts, last_prompt, last_launch_prompt, muted
 */
export const patch_prefs = patch => {
    // Strip keys this host doesn't advertise before applying or posting
    const wire = for_host( patch )
    if( !Object.keys( wire ).length ) return Promise.resolve( true )
    // Carry earlier local patches only while the host has not published them yet;
    // a confirmed one would otherwise revive over a newer change from another device.
    // Notes retire per entry instead (other writers bump rev without echoing ours)
    const host_rev = state.snapshot?.prefs?.rev || 0
    const previous = state.prefs_patch
    const in_flight = Date.now() - ( previous.at || 0 ) < 30_000 && host_rev < ( previous.rev || 0 )
    const carried = in_flight ? previous : {}
    const kept_notes = pending_notes( state.snapshot?.prefs?.notes, previous.notes )
    const notes = wire.notes ? { ...kept_notes, ...wire.notes } : Object.keys( kept_notes ).length ? kept_notes : null
    // Section patches carry one field each: pending ones stack per id and field, as on the host
    const sections = wire.sections && merge_sections( carried.sections, wire.sections )
    // Snoozes merge per thread on the host: pending ones stack the same way
    const snooze = wire.snooze && { ...carried.snooze, ...wire.snooze }
    // File limits merge per field on the host, too
    const files = wire.files && { ...carried.files, ...wire.files }
    // The host rev that will carry this patch: one past the host's, or past our own
    // patches still on their way. Quick toggles then never drop each other: the echo
    // of the first no longer passes for the second
    const rev = Math.max( host_rev, in_flight ? previous.rev : 0 ) + 1
    set_state( { prefs_patch: { ...carried, ...wire, ...notes && { notes }, ...sections && { sections }, ...snooze && { snooze }, ...files && { files }, at: Date.now(), rev } } )
    // Resolves true once accepted (or queued offline), false after a refusal (toasted)
    return submit( host_op( `prefs`, { patch: wire } ), { label: `Preferences` } ).then( () => true, error => {
        // Refused by the web server (a bad value): drop the whole optimistic overlay and show the
        // host's copy. Patches stacked on this one carry its keys and its predicted rev, so they
        // can't be kept apart; still-unconfirmed notes stay. A dispatcher refusal arrives later as
        // a result; the patch then retires by rev/age instead
        const unconfirmed = pending_notes( state.snapshot?.prefs?.notes, state.prefs_patch.notes )
        // ...minus the notes this very patch carried (those were refused), unless a newer edit replaced them
        const refused = ( thread_id, note ) => patch.notes && thread_id in patch.notes && ( note?.text ?? null ) === ( patch.notes[ thread_id ]?.text ?? null )
        const notes = Object.fromEntries( Object.entries( unconfirmed ).filter( ( [ thread_id, note ] ) => !refused( thread_id, note ) ) )
        set_state( { prefs_patch: Object.keys( notes ).length ? { notes, at: Date.now() } : {} } )
        toast( `Preferences: ${ error.message }`, { error: true } )
        return false
    } )
}

// Pending snooze changes over the host copy: `{ until }` sets, null clears
const apply_snooze = ( snooze = {}, changes = {} ) => {
    const merged = { ...snooze }
    Object.entries( changes ).forEach( ( [ thread_id, entry ] ) => entry ? merged[ thread_id ] = entry : delete merged[ thread_id ] )
    return merged
}

const DEFAULT_PREFS = normalize_prefs( null )
let prefs_memo = { base: null, patch: null, expires_at: Infinity, result: DEFAULT_PREFS }

/** Effective preferences: host copy plus local patches the host has not echoed yet. */
export const select_prefs = current => {
    const base = current.snapshot?.prefs || DEFAULT_PREFS
    const raw_patch = current.prefs_patch
    const now_ms = Date.now()
    if( prefs_memo.base === base && prefs_memo.patch === raw_patch && now_ms < prefs_memo.expires_at ) return prefs_memo.result

    const { at, rev, ...patch } = raw_patch
    const recent = Boolean( at && now_ms - at < 30_000 )
    // Ours until the host publishes the rev that carries it
    const fresh = recent && ( base.rev || 0 ) < ( rev || 0 )
    // Notes retire per entry (other writers bump rev without echoing ours); the rest by rev
    const unconfirmed = recent ? pending_notes( base.notes, patch.notes ) : {}
    let result
    if( !fresh && !Object.keys( unconfirmed ).length ) result = base
    else if( !fresh ) result = { ...base, notes: apply_notes( base.notes, unconfirmed ) }
    else if( !Object.keys( patch ).length ) result = base
    else {
        const notes = apply_notes( base.notes, unconfirmed )
        result = normalize_prefs( { ...base, ...patch, notes, view: { ...base.view, ...patch.view }, files: { ...base.files, ...patch.files }, sections: merge_sections( base.sections, patch.sections ), snooze: apply_snooze( base.snooze, patch.snooze ) } )
    }

    prefs_memo = { base, patch: raw_patch, expires_at: recent ? at + 30_000 : Infinity, result }
    return result
}

const apply_notes = ( notes = {}, changes = {} ) => {
    const merged = { ...notes }
    // Local edits carry ISO stamps; the normalized host copy uses epoch ms
    Object.entries( changes ).forEach( ( [ thread_id, note ] ) => note ? merged[ thread_id ] = { text: note.text, at: typeof note.at === `string` ? Date.parse( note.at ) : note.at } : delete merged[ thread_id ] )
    return merged
}

// ── Optimistic session overrides ────────────────────────────────────

/**
 * Show a change before the host confirms it (mark read, shelve, notify).
 * @param {string} session_id - Session to override
 * @param {Object} patch - Fields to show
 */
export const override_session = ( session_id, patch ) => set_state( {
    overrides: { ...state.overrides, [ session_id ]: { ...state.overrides[ session_id ], ...patch, until: Date.now() + OVERRIDE_MS } },
} )

/** Sessions with unexpired overrides applied. */
export const apply_overrides = ( sessions, overrides ) => sessions.map( session => {
    const override = overrides[ session.session_id ]
    if( !override || override.until < Date.now() ) return session
    const { until, ...patch } = override
    return { ...session, ...patch }
} )
