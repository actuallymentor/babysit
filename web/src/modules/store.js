/**
 * Central app store, zustand-style: one state object, `set` merges, React
 * reads slices through `use_store`. Owns the live connection (SSE with a
 * polling fallback), the offline cache, the outbox and host-result follow-up.
 */
import { useSyncExternalStore } from 'react'
import { chunks_of, decode } from '../../server/delta.js'
import { empty_host_files, forget_thread, held_thread, host_op, load_host_files, load_session, load_snapshot, load_thread, normalize_artifacts, normalize_prefs, normalize_status, send_op } from './data.js'
import { make_connection } from './connection.js'
import { drop_documents, forget_documents, renew_reads } from './held.js'
import { clear_drafts } from '../hooks/use_draft.js'
import { clear_drafts_of_threads } from './drafts.js'
import { read_last_read } from './last_read.js'
import { merge_sections } from './sections.js'
import { take_resume_ui } from './resume.js'

const SNAPSHOT_KEY = `babysit-snapshot`
const OUTBOX_KEY = `babysit-outbox`
const ALL_USERS_KEY = `babysit-all-users`
const REPO_FILTER_KEY = `babysit-repo-filter`
const CLOSED_RESETS_KEY = `babysit-closed-resets`
// Who the cached snapshot and outbox belong to (missing: the admin, caches from before multi-user)
const IDENTITY_KEY = `babysit-identity`
// The last `/api/me`: the app opens as that person, and corrects itself if the server disagrees
const ME_KEY = `babysit-me`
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
// Which version of each host document it holds, so only moved ones are fetched. Another
// app version may read more from them: then everything is fetched once
const APP_VERSION = typeof __APP_VERSION__ === `undefined` ? `dev` : __APP_VERSION__
if( stored && stored.app !== APP_VERSION ) delete stored.markers
const cached = stored && { ...stored, prefs: { ...normalize_prefs( null ), ...stored.prefs } }

// Overlays closed: the boot state, and what signing out returns to
const ui_defaults = () => ( { palette: false, help: false, prompts: false, sheet: null, sheets_away: [], restart: null, confirm: null, terminal: null, typing: false, selection: [], artifacts: null, artifact: null, image: null, disk: false, publicize: null, protect: null, group_message: null } )

let state = {
    snapshot: cached,
    loaded: Boolean( cached ),
    // The artifact list came from the host, not the cache: a missing id really is missing
    artifacts_fresh: false,
    stale: Boolean( cached ),
    // Since when: a moment is no reason to say Offline
    stale_since: Date.now(),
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
    // Moves when a message is sent or dropped (sent_previews)
    sent_tick: 0,
    // The server confirmed who this is on this visit: queued writes wait for it
    confirmed: false,
    // The server said nobody is signed in
    signed_out: false,
    // Who is signed in (modules/users.js normalize_me); null until /api/me lands
    me: null,
    // Colleagues, for the admin's owner pills and console (`/api/users`)
    users: [],
    // The admin's "All users" toggle (per device): off shows only the admin's own threads
    all_users: read_storage( ALL_USERS_KEY, true ) !== false,
    // Repositories ticked in the board's filter, by display name (per device); none shows all
    repo_filter: [ read_storage( REPO_FILTER_KEY, [] ) ].flat().filter( name => typeof name === `string` && name ),
    // Reset bars closed on this device: subscription → the reset it was about
    closed_resets: read_storage( CLOSED_RESETS_KEY, {} ),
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

/** Resolves once there is something to show: at once with a cached snapshot, or the login page. */
export const first_data = () => new Promise( resolve => {
    const check = () => {
        // The sessions, not just any small document that landed first
        if( !state.snapshot?.status && !state.signed_out ) return
        listeners.delete( check )
        resolve()
    }
    listeners.add( check )
    check()
} )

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
// Moves when somebody signs out: what they still had under way ends there
let person = 0

export const forget_identity_data = () => {
    person++
    clear_drafts_of_threads()
    clearTimeout( save_timer )
    stop_live()
    // The board's filter and closed bars too: they name their repositories and subscriptions
    for( const key of [ SNAPSHOT_KEY, OUTBOX_KEY, IDENTITY_KEY, ME_KEY, REPO_FILTER_KEY, CLOSED_RESETS_KEY ] ) {
        try {
            localStorage.removeItem( key )
        } catch { /* Private mode: nothing was stored */ }
    }
    forget_documents()
    sent_previews.forEach( release_images )
    sent_previews.clear()
    whole_threads.clear()
    thread_lru.length = 0
    set_state( { snapshot: null, loaded: false, artifacts_fresh: false, stale: false, received_at: 0, threads: {}, details: {}, prefs_patch: {}, overrides: {}, outbox: [], follows: {}, launches: [], toasts: [], repo_filter: [], closed_resets: {} } )
}

// Older than this, the server is asked first
const ME_TRUST_MS = 7 * 24 * 60 * 60_000

/** Who was signed in here last, when their snapshot is here too; null otherwise. */
export const last_identity = () => {
    const { found = null, at = 0 } = read_storage( ME_KEY, null ) || {}
    // A 2.77 tab may have signed in somebody else since, without noting who
    const same = found?.user?.id === read_storage( IDENTITY_KEY, null )
    return same && state.loaded && Date.now() - at < ME_TRUST_MS ? found : null
}

/**
 * The server said who this is: when the cached data belongs to someone else, forget
 * it before anything of it replays. Then remember whose it is.
 * @param {Object} found - `/api/me` body
 */
export const adopt_identity = found => {
    const id = found?.user?.id
    if( id ) {
        // The app may be open already, on the last person's word
        const live = Boolean( connection.active || poll_timer )
        if( read_storage( IDENTITY_KEY, `admin` ) !== id ) {
            forget_identity_data()
            // An open sheet holds their words too, and so do texts kept for a reload
            reset_ui()
            clear_drafts()
            if( live ) start_live()
        }
        write_storage( IDENTITY_KEY, id )
        write_storage( ME_KEY, { found, at: Date.now() } )
    }
    // Only now may queued writes go out
    set_state( { confirmed: true, signed_out: false } )
    retry_outbox()
}

// Another tab signed out, or in as somebody else: what this one holds is no longer
// theirs to see, nor to be saved again
globalThis.addEventListener?.( `storage`, ( { key, newValue: value, oldValue: before } ) => {
    if( key !== IDENTITY_KEY || !before || value === before ) return
    // Until the page is gone, nothing of theirs goes back into storage
    person++
    stop_live()
    clearTimeout( save_timer )
    drop_documents()
    window.location.reload()
} )

/** The server does not know this browser (any more): no live view until the next sign-in. */
export const sign_out_live = () => {
    stop_live()
    forget_documents()
    set_state( { confirmed: false, signed_out: true } )
    try {
        localStorage.removeItem( ME_KEY )
    } catch { /* Private mode: nothing was stored */ }
}

/** The admin's "All users" toggle: kept per device. */
export const set_all_users = on => {
    write_storage( ALL_USERS_KEY, on )
    set_state( { all_users: on } )
}

/** The board's repository filter: kept per device. */
export const set_repo_filter = names => {
    write_storage( REPO_FILTER_KEY, names )
    set_state( { repo_filter: names } )
}

/** Close the bar about a subscription's reset, until its next one: kept per device. */
export const close_reset = ( { key, resets_at } ) => {
    const closed_resets = { ...state.closed_resets, [ key ]: resets_at }
    write_storage( CLOSED_RESETS_KEY, closed_resets )
    set_state( { closed_resets } )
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
    const snapshot = { status: null, fleet: null, asks: [], prefs: normalize_prefs( null ), results: [], artifacts: normalize_artifacts( null ), system: null, files: [], markers: {}, ...state.snapshot, ...partial, app: APP_VERSION }
    // Note edits the host now reflects are done: drop them, or a later edit on another device would be masked
    const notes = partial.prefs && state.prefs_patch.notes && pending_notes( partial.prefs.notes, state.prefs_patch.notes )
    const prefs_patch = notes ? { ...state.prefs_patch, notes } : state.prefs_patch
    const artifacts_fresh = state.artifacts_fresh || Boolean( partial.artifacts )
    set_state( { snapshot, prefs_patch, artifacts_fresh, loaded: true, stale: false, received_at: Date.now() } )
    settle_follows( snapshot.results )
    settle_launches( snapshot )

    // Offline cache: the last snapshot, written at most every few seconds
    clearTimeout( save_timer )
    // Not before the server said who this is: these may be someone else's lists by now.
    // Sign-in links and codes stay out of the browser's storage
    save_timer = setTimeout( () => state.confirmed && write_storage( SNAPSHOT_KEY, { ...snapshot, results: snapshot.results.filter( ( { kind } ) => kind !== `signin` ) } ), 2_000 )
}

// ── Live connection ─────────────────────────────────────────────────

const mark_stale = () => state.stale || set_state( { stale: true, stale_since: Date.now() } )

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

// Counts the session frames of the stream
let frames = 0

const poll = async () => {
    if( document.visibilityState !== `visible` && state.loaded ) return
    try {
        const before = frames
        const { status, ...host_files } = await load_snapshot()
        // The stream came back meanwhile: its sessions are newer
        accept( frames === before ? { status, ...host_files } : host_files )
        refresh_details( status.sessions, { force: true } )
        for( const thread_id of thread_watchers.keys() ) refresh_thread( thread_id )
    } catch ( error ) {
        // Too late to matter when the stream took over meanwhile
        if( error.status_code !== 401 && poll_timer ) mark_stale()
    }
}

const start_polling = () => {
    if( poll_timer ) return
    set_state( { transport: `poll` } )
    poll()
    poll_timer = setInterval( poll, POLL_MS )
}

const stop_polling = () => {
    clearInterval( poll_timer )
    poll_timer = null
}

// A `thread:<id>` frame only says the doc moved; the doc itself is fetched
const listen_thread = thread_id => {
    if( !connection.active || thread_listeners.has( thread_id ) ) return
    thread_listeners.set( thread_id, connection.on( `thread:${ thread_id }`, () => refresh_thread( thread_id ) ) )
}

// Session frames carry no container totals; keep the last ones
const accept_sessions = data => {
    frames++
    const status = normalize_status( data )
    accept( { status: { ...status, containers: status.containers || state.snapshot?.status?.containers || null } } )
    refresh_details( status.sessions )
}

/**
 * Fetch host documents, each on screen as it lands: a big one never holds up the rest.
 * @param {string[]} names - Keys of HOST_FILES
 * @param {Object} [markers] - The version of each that made us ask
 */
const accept_host = ( names, markers = {} ) => Promise.all( names.map( async name => {
    const { round } = connection
    try {
        // A null marker: there is no such document (any more), asking would only bring a 404
        const files = markers[ name ] === null ? empty_host_files( [ name ] ) : await load_host_files( [ name ] )
        accept( { ...files, ...name in markers && name in files && { markers: { ...state.snapshot?.markers, [ name ]: markers[ name ] } } } )
    } catch ( error ) {
        // A newer connection has asked for its own by now
        if( error.status_code === 401 || connection.round !== round ) return
        mark_stale()
        // The stream names a version once: ask again, as long as it is the same connection
        if( name in markers ) setTimeout( () => connection.active && connection.round === round && accept_host( [ name ], markers ), RETRY_MS )
    }
} ) )

const CORE_HOSTS = [ `fleet`, `asks`, `prefs`, `results`, `artifacts` ]

// Tries that fail before polling bridges the gap: most drops are over sooner
const POLL_AFTER_TRIES = 2

// What every new stream listens to
const wire_stream = on => {

    // Session frames build on the one before (server/delta.js)
    let held = []

    const whole = data => {
        if( !data.delta ) return data
        const next = decode( data.delta.body, data.delta.check, held )
        held = next?.chunks || []
        // It doesn't add up: a new connection starts from a whole list
        if( !next ) connection.give_up()
        return next && { ...data, ...next.document }
    }

    // snapshot: sessions inline, host files by marker; host: names that moved
    on( `snapshot`, frame => {
        held = []
        connection.expect_beat( frame.beat_ms )
        const data = whole( frame )
        if( !data ) return
        accept_sessions( data )
        const markers = data.host && Object.keys( data.host ).length ? data.host : null
        const known = state.snapshot?.markers || {}
        const moved = markers ? Object.keys( markers ).filter( name => markers[ name ] !== known[ name ] ) : [ ...CORE_HOSTS, `system` ]
        // An index from another host would skip uploads this one still needs
        if( markers && !markers.files ) accept( { files: [] } )
        // Not moved, or not there at all: the list on screen is the host's
        if( markers && !moved.includes( `artifacts` ) ) set_state( { artifacts_fresh: true } )
        accept_host( moved, markers || {} )
        for( const thread_id of thread_watchers.keys() ) refresh_thread( thread_id )
    } )
    on( `sessions`, frame => {
        const data = whole( frame )
        if( data ) accept_sessions( data )
    } )
    on( `host`, data => {
        const changed = data.changed || {}
        accept_host( Object.keys( changed ), changed )
    } )

    thread_listeners.clear()
    for( const thread_id of thread_watchers.keys() ) listen_thread( thread_id )

}

const connection = make_connection( {

    // `tab`: a new stream replaces this page's last one, which the server may not know is dead
    url: `/api/stream?delta&tab=${ Math.random().toString( 36 ).slice( 2 ) }`,
    wire: wire_stream,

    opened: ( { recovered } ) => {
        // Reads from before hang on the line that failed: the snapshot's own would queue behind them
        if( recovered ) renew_reads()
        // A (re)connect often follows a redeploy: let the PWA look for a new shell
        window.dispatchEvent( new Event( `babysit-live-open` ) )
        set_state( { transport: `sse` } )
        stop_polling()
        retry_outbox()
    },

    // A server that refuses streams, or a proxy that swallows them, means polling meanwhile
    lost: ( { tries, refused } ) => {
        // While polling, the polls say how it goes
        if( !poll_timer ) mark_stale()
        if( refused || tries >= POLL_AFTER_TRIES ) start_polling()
    },

    // A new start: how long it was broken in somebody's pocket says nothing
    renewing: () => set_state( { stale: true, stale_since: Date.now() } ),

    // Reads that left before the phone slept won't be answered, and new ones would wait behind them
    flushed: () => {
        renew_reads()
        if( poll_timer ) poll()
    },

} )

const start_stream = () => {
    if( typeof EventSource === `undefined` ) return start_polling()

    connection.connect()
    // Nothing on screen yet: don't wait a round trip for the first `snapshot`. It asks for
    // these again (they may be older than its markers), which costs next to nothing by then
    if( !state.snapshot?.markers ) accept_host( CORE_HOSTS )
}

// Close the stream and polling: the next start_live (the next sign-in) reconnects
// as whoever is signed in then, so no frame of the last person's view lands after
function stop_live() {
    connection.close()
    thread_listeners.clear()
    stop_polling()
}

/** Open the live connection once per page; idempotent. After stop_live it reconnects. */
export const start_live = () => {

    if( started ) {
        if( !connection.active && !poll_timer ) start_stream()
        return
    }
    started = true

    start_stream()
    if( typeof EventSource !== `undefined` ) connection.watch()
    state.outbox.forEach( remember_queued )
    retry_outbox()

    // A snapshot older than STALE_MS is marked stale even if no error fired. Hidden, nobody polls
    setInterval( () => {
        if( document.visibilityState !== `visible` ) return
        if( state.received_at && Date.now() - state.received_at > STALE_MS && state.transport !== `sse` ) mark_stale()
    }, 2_000 )
    // Not into a dead line: one send that hangs there holds up the rest
    setInterval( () => {
        if( connection.live || !state.stale ) retry_outbox()
    }, RETRY_MS )

}

// ── Thread documents ────────────────────────────────────────────────

const set_thread = ( thread_id, patch ) => set_state( { threads: { ...state.threads, [ thread_id ]: { ...state.threads[ thread_id ], ...patch } } } )

// Threads whose older entries someone asked for
const whole_threads = new Set()

/** Get the older entries of a thread too (Show older entries, search). Resolves when they are here, or it failed: ask again then. */
export const load_older = async thread_id => {
    if( whole_threads.has( thread_id ) || !state.threads[ thread_id ]?.doc?.partial ) return
    whole_threads.add( thread_id )
    await refresh_thread( thread_id )
    if( state.threads[ thread_id ]?.doc?.partial ) whole_threads.delete( thread_id )
}

/** Fetch one thread document; keeps the old copy on failure. */
export const refresh_thread = async thread_id => {
    const { round } = connection
    try {
        // Nothing to read yet: this browser's copy first, still `stale`
        if( !state.threads[ thread_id ]?.doc ) {
            held_thread( thread_id ).then( held => {
                if( held && thread_watchers.has( thread_id ) && !state.threads[ thread_id ]?.doc && !state.threads[ thread_id ]?.error ) set_thread( thread_id, { doc: held, error: null } )
            } )
        }
        const doc = await load_thread( thread_id, {
            whole: () => whole_threads.has( thread_id ),
            // Only on coming back: while reading along, nothing on screen may go
            since: state.threads[ thread_id ]?.stale === false ? null : read_last_read( thread_id ),
        } )
        // Don't resurrect an unwatched thread that was already LRU-evicted while in flight
        if( !thread_watchers.has( thread_id ) && !thread_lru.includes( thread_id ) ) return
        set_thread( thread_id, { doc, error: null, stale: !thread_watchers.has( thread_id ) } )
    } catch ( error ) {
        if( !thread_watchers.has( thread_id ) && !thread_lru.includes( thread_id ) ) return
        // Asked on a connection that is no more: the new one asks again
        if( connection.round !== round ) return
        // Gone, or no longer theirs to read
        const gone = error.status_code === 404
        if( gone ) forget_thread( thread_id )
        set_thread( thread_id, { error, ...gone && { doc: null }, stale: !thread_watchers.has( thread_id ) } )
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
    // The route watches before the page's own code is here: once is enough
    if( count === 1 ) {
        // A copy cached from an earlier visit shows at once, but stays stale until
        // the refetch lands: what arrived meanwhile is "new since you left"
        set_thread( thread_id, { doc: state.threads[ thread_id ]?.doc || null, error: null, stale: true } )
        refresh_thread( thread_id )
        listen_thread( thread_id )
    }
    return () => {
        const remaining = ( thread_watchers.get( thread_id ) || 1 ) - 1
        if( remaining > 0 ) {
            thread_watchers.set( thread_id, remaining )
            return
        }
        thread_watchers.delete( thread_id )
        thread_listeners.get( thread_id )?.()
        thread_listeners.delete( thread_id )
        // Unwatched, the copy goes stale: the next visit waits for its refetch
        set_thread( thread_id, { stale: true } )
        evict_old_threads()
    }
}

// ── Sent message previews ───────────────────────────────────────────
// In memory only: sent text never enters storage; the server tracks status

const sent_previews = new Map()
// Lets go of this browser's own copies
const release_images = ( { images } ) => images.forEach( ( { src } ) => URL.revokeObjectURL( src ) )

/**
 * Remember a short preview of a text send, keyed by its request id. `images` are its
 * pictures, `{ name, src }`: this browser's own copies show until the message is in the journal.
 */
export const remember_send = ( request_id, text, session_id, files = 0, images = [] ) => {
    sent_previews.set( request_id, { preview: text.replace( /\s+/g, ` ` ).trim().slice( 0, 100 ), text, session_id, files, images, at: Date.now() } )
    if( sent_previews.size > 40 ) {
        const [ [ oldest, sent ] ] = sent_previews
        release_images( sent )
        sent_previews.delete( oldest )
    }
    set_state( { sent_tick: state.sent_tick + 1 } )
}

export const sent_preview = request_id => sent_previews.get( request_id )?.preview

/** A remembered send: `{ preview, text, session_id, files, images, at }`, for resending a failed one. */
export const sent_send = request_id => sent_previews.get( request_id )

/**
 * Put a New thread or Fork sheet away while its launch is on the way: another can be
 * opened meanwhile, and a refusal shows this one again, as it was.
 * @param {Object} sheet - Its `ui.sheet` value
 */
export const put_sheet_away = sheet => {
    if( !state.ui.sheets_away.includes( sheet ) ) set_ui( { sheet: state.ui.sheet === sheet ? null : state.ui.sheet, sheets_away: [ ...state.ui.sheets_away, sheet ] } )
}

export const close_sheet = sheet => set_ui( { sheet: state.ui.sheet === sheet ? null : state.ui.sheet, sheets_away: state.ui.sheets_away.filter( other => other !== sheet ) } )

/** Drop a remembered send, so its message leaves the stream. */
export const forget_send = request_id => {
    if( sent_previews.delete( request_id ) ) set_state( { sent_tick: state.sent_tick + 1 } )
}

/** Dropped by the person: its pictures go too. After a refused send they are back in the message box. */
export const drop_send = request_id => {
    const sent = sent_previews.get( request_id )
    if( sent ) release_images( sent )
    forget_send( request_id )
}

// A message in the outbox may be from an earlier page: this one shows it too
const remember_queued = ( { path, body, at } ) => {
    const session_id = path.match( /^\/api\/sessions\/([^/]+)\/messages$/ )?.[ 1 ]
    if( session_id && !sent_previews.has( body.request_id ) ) {
        remember_send( body.request_id, body.text, decodeURIComponent( session_id ), body.attachments?.length )
        // From when it was sent, so it is matched with the server's own copy
        if( at ) sent_previews.get( body.request_id ).at = at
    }
    return Boolean( session_id )
}

/** A message that waited for the connection was refused: it stays in its thread, with Resend and Drop. */
export const refuse_send = ( { path, body }, message ) => {
    if( !remember_queued( { path, body } ) ) return
    Object.assign( sent_previews.get( body.request_id ), { status: `failed`, message, heard: false } )
    set_state( { sent_tick: state.sent_tick + 1 } )
}

const UNHEARD_MS = 5 * 60_000

/** Sends the server has not mentioned yet: their messages show from the tap on. */
export const unheard_sends = session_id => [ ...sent_previews ]
    .filter( ( [ request_id, sent ] ) => sent.session_id === session_id && !sent.heard
        && ( sent.status || Date.now() - sent.at < UNHEARD_MS || state.outbox.some( entry => entry.body.request_id === request_id ) ) )
    .map( ( [ request_id, sent ] ) => ( { request_id, ...sent } ) )

// From here on the server says how a send fares, also by no longer listing it
const hear_sends = pending => pending.forEach( ( { request_id } ) => {
    const sent = sent_previews.get( request_id )
    if( sent ) sent.heard = true
} )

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
        hear_sends( pending || [] )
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

// Every tab has its own list, and the disk holds them all: a change is made to both, never copied over
const change_outbox = change => {
    set_state( { outbox: change( state.outbox ) } )
    // `sending` is about this page's own request
    write_storage( OUTBOX_KEY, change( read_storage( OUTBOX_KEY, [] ) ).map( ( { sending, ...entry } ) => entry ) )
}
const settle_outbox = request_id => change_outbox( list => list.filter( entry => entry.body.request_id !== request_id ) )
// Known already: it keeps its place in line
const add_to_outbox = entry => change_outbox( list => list.some( other => other.body.request_id === entry.body.request_id )
    ? list.map( other => other.body.request_id === entry.body.request_id ? entry : other )
    : [ ...list, entry ] )

// Network failures and server hiccups retry; a 4xx is the server's final word
export const retryable = error => !error.status_code || error.status_code >= 500 || error.status_code === 408 || error.status_code === 429

// What the person typed into a write: a message, a first message, a queued item
const words_of = body => body.text || body.message || body.item?.text

/** Refused after it waited for the connection: its words come back, in a New thread sheet or else in the toast. */
const give_back = ( { body, label }, message ) => {
    const words = words_of( body )
    if( body.kind === `launch` && words && !state.ui.sheet ) set_ui( { sheet: { repo_key: body.repo_key, message: words } } )
    else if( words ) message = `${ message }: "${ words }"`
    toast( `${ label }: ${ message }`, { error: true } )
}

let retrying = false

const retry_outbox = async () => {
    if( retrying || !state.confirmed || !state.outbox.length ) return
    retrying = true
    const asked_by = person
    try {
        for( const entry of state.outbox ) {
            // Forgotten meanwhile (signed out, another person signed in): send nothing more
            if( !state.confirmed || !state.outbox.includes( entry ) ) break
            // On its way already, and nothing overtakes it
            if( entry.sending ) break
            try {
                const result = await send_op( entry )
                if( asked_by !== person ) break
                settle_outbox( entry.body.request_id )
                if( entry.follow ) follow( result.request_id || entry.body.request_id, entry.label )
            } catch ( error ) {
                // Login ended (401): it waits for the same person to be back
                if( asked_by !== person || error.status_code === 401 || retryable( error ) ) break
                settle_outbox( entry.body.request_id )
                forget_launch( entry.body.request_id )
                refuse_send( entry, error.message )
                give_back( entry, error.message )
            }
        }
    } finally {
        retrying = false
    }
}

// path → the last `keep` write there: one at a time, so two quick messages can't swap places
const lines = new Map()

/** Wait for the write before this one; returns what lets the next one go. */
const take_turn = async path => {
    const before = lines.get( path )
    let done = null
    const turn = new Promise( resolve => done = resolve )
    lines.set( path, turn )
    await before
    return () => {
        done()
        if( lines.get( path ) === turn ) lines.delete( path )
    }
}

/**
 * Send a write now; when the network fails, park it in the outbox and retry
 * with the same request_id until the server answers.
 * @param {Object} operation - `{ path, body }` from data.js
 * @param {Object} [options]
 * @param {string} [options.label] - Human name for toasts
 * @param {boolean} [options.follow] - Watch host results for this request
 * @param {Function} [options.undo] - Runs when the watched request fails on the host
 * @param {boolean} [options.keep=false] - In the outbox from the start: a page that dies meanwhile loses nothing
 * @param {boolean} [options.queue=true] - Park in the outbox when offline; false throws instead (secrets never touch localStorage)
 * @returns {Promise<Object>} Server reply, `{ queued: true }` when parked, `{ signed_out: true }` when they left meanwhile
 */
export const submit = async ( operation, { label = `Request`, follow: should_follow = false, queue = true, keep = false, undo } = {} ) => {

    const { request_id } = operation.body
    const entry = { ...operation, label, follow: should_follow, at: Date.now() }
    const asked_by = person
    // The app is open on the last visit's word: this goes out as soon as the server says who it is
    if( queue && !state.confirmed && state.me ) {
        add_to_outbox( entry )
        return { queued: true }
    }
    if( keep ) add_to_outbox( { ...entry, sending: true } )
    // Can't wait in the outbox: the server refuses it when the login turns out to be someone else's
    const signed_in_as = !state.confirmed && operation.path === `/api/host` ? state.me?.id : undefined

    // Messages with files and saved prompts are not kept, but wait their turn like the others
    const in_line = keep || operation.path.endsWith( `/messages` )
    const finish = in_line ? await take_turn( operation.path ) : null

    try {
        if( asked_by !== person ) return { signed_out: true }
        // The one before it is waiting for the connection: line up behind it (saved before 2.78 it has no `at`)
        if( in_line && queue && state.outbox.some( other => other.path === entry.path && !other.sending && ( other.at || 0 ) < entry.at ) ) {
            add_to_outbox( entry )
            return { queued: true }
        }
        const result = await send_op( signed_in_as ? { ...operation, body: { ...operation.body, signed_in_as } } : operation )
        if( asked_by !== person ) return { signed_out: true }
        if( keep ) settle_outbox( request_id )
        if( should_follow ) follow( result.request_id || operation.body.request_id, label, undo )
        return result
    } catch ( error ) {
        // Signed out since: not a word of it to the next person, and never under their name
        if( asked_by !== person ) return { signed_out: true }
        // The login ended (the login page says so): it waits for the same person to be back
        if( queue && error.status_code === 401 ) {
            add_to_outbox( entry )
            return { queued: true }
        }
        if( !queue || !retryable( error ) ) {
            if( keep ) settle_outbox( request_id )
            throw error
        }
        // One toast per kind of write: autosaves while offline would otherwise stack them
        const already = state.outbox.some( queued => queued.label === label && queued.body.request_id !== request_id )
        add_to_outbox( entry )
        if( !already ) toast( `${ label } queued; sends when the connection is back` )
        return { queued: true }
    } finally {
        finish?.()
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
 * @returns {Promise<Object>} Server reply; with files, once the host stored them: a refusal still finds them in the sheet
 */
export const launch = async ( fields, placeholder, label, kind = `launch` ) => {
    const operation = host_op( kind, fields )
    const { request_id } = operation.body
    set_state( { launches: [ ...state.launches, { request_id, at: Date.now(), thread_id: null, fields, ...placeholder } ] } )
    try {
        if( !fields.files ) return await submit( operation, { label, follow: true, keep: true } )
        // Uploads live an hour: never parked until the connection is back
        const answer = await submit( operation, { label, queue: false } )
        if( answer.signed_out ) return answer
        const result = await wait_for_result( request_id, { accepted: true } )
        if( !result ) throw new Error( `the host has not answered yet. Check that it did not start before you try again` )
        if( result.state === `failed` ) throw new Error( result.message )
        // The start itself can take minutes
        follow( request_id, label )
        return answer
    } catch ( error ) {
        forget_launch( request_id )
        throw error
    }
}

const forget_launch = request_id => {
    if( state.launches.some( entry => entry.request_id === request_id ) ) set_state( { launches: state.launches.filter( entry => entry.request_id !== request_id ) } )
}

/**
 * The same "Starting…" row for a launch that rides a voice message: the host runs
 * it, under its own request id, once the recording is text.
 * @param {string} clip - Recording id
 * @param {Object} body - The `launch` request body
 * @param {Object} placeholder - As for launch(), with `message`: what was typed along
 */
export const expect_launch = ( clip, { request_id, ...fields }, { message, ...placeholder } ) => set_state( {
    launches: [ ...state.launches, { request_id, clip, at: Date.now(), thread_id: null, fields: { ...fields, message }, ...placeholder } ],
} )

/** Its recording failed or was removed: nothing is starting. */
export const forget_voice_launch = clip => {
    if( state.launches.some( entry => entry.clip === clip ) ) set_state( { launches: state.launches.filter( entry => entry.clip !== clip ) } )
}

// Learn each launch's thread id from its receipt; drop refused, landed and stale ones
const settle_launches = snapshot => {
    if( !state.launches.length ) return
    const live = new Set( ( snapshot.status?.sessions || [] ).map( session => session.thread_id || session.session_id ) )
    const next = state.launches.flatMap( entry => {
        const result = ( snapshot.results || [] ).find( candidate => candidate.request_id === entry.request_id )
        // A long recording, or a line of them, takes its time: the host is still on it
        const spoken = entry.clip && snapshot.voice?.clips?.find( clip => clip.id === entry.clip )
        if( result?.state === `failed` || spoken?.state === `failed` ) return []
        const transcribing = spoken && snapshot.voice.ready
        if( !transcribing && Date.now() - entry.at > LAUNCH_PENDING_MS ) return []
        const thread_id = result?.ref?.thread_id || entry.thread_id
        if( thread_id && live.has( thread_id ) ) return []
        return [ thread_id === entry.thread_id ? entry : { ...entry, thread_id } ]
    } )
    if( next.length !== state.launches.length || next.some( ( entry, index ) => entry !== state.launches[ index ] ) ) set_state( { launches: next } )
}

// ── Host result follow-up ───────────────────────────────────────────

// A launch never navigates: the thread appears in place (launch()) and the toast says it started
const follow = ( request_id, label, undo ) => {
    set_state( { follows: { ...state.follows, [ request_id ]: { label, at: Date.now(), undo } } } )
    settle_follows( state.snapshot?.results || [] )
}

const settle_follows = results => {

    const pending = Object.entries( state.follows )
    if( !pending.length ) return

    const remaining = Object.fromEntries( pending.filter( ( [ request_id, { label, at, undo } ] ) => {
        const result = results.find( entry => entry.request_id === request_id )
        if( result && [ `done`, `failed` ].includes( result.state ) ) {
            toast( result.message || `${ label }: ${ result.state }`, { error: result.state === `failed` } )
            if( result.state === `failed` ) undo?.()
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
 * @param {Object} [options]
 * @param {number} [options.timeout_ms=FOLLOW_MS]
 * @param {boolean} [options.accepted=false] - A launch the host took (its receipt names the thread) is enough
 * @returns {Promise<Object|null>} The receipt, null on timeout
 */
export const wait_for_result = ( request_id, { timeout_ms = FOLLOW_MS, accepted = false } = {} ) => new Promise( resolve => {
    let timer = null
    const listener = () => check()
    const finish = result => {
        clearTimeout( timer )
        listeners.delete( listener )
        resolve( result )
    }
    const check = () => {
        const result = ( state.snapshot?.results || [] ).find( entry => entry.request_id === request_id && ( [ `done`, `failed` ].includes( entry.state ) || accepted && entry.ref?.thread_id ) )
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

/**
 * Ask the host for a change to a session and show it right away; a refusal, now or
 * in the host's answer, takes it back.
 * @param {Object} session - Normalized session
 * @param {Object} patch - What the session looks like once done
 * @param {string} kind - As for host()
 * @param {Object} fields
 * @param {string} label
 */
export const host_at_once = async ( session, patch, kind, fields, label ) => {
    const undo = () => {
        const now = state.overrides[ session.session_id ] || {}
        // Not what a later change says
        const kept = Object.entries( now ).filter( ( [ key, value ] ) => !( key in patch && patch[ key ] === value ) )
        set_state( { overrides: { ...state.overrides, [ session.session_id ]: Object.fromEntries( kept ) } } )
    }
    override_session( session.session_id, patch )
    try {
        return await submit( host_op( kind, fields ), { label, follow: true, undo } )
    } catch ( error ) {
        undo()
        throw error
    }
}

/** Sessions with unexpired overrides applied. */
export const apply_overrides = ( sessions, overrides ) => sessions.map( session => {
    const override = overrides[ session.session_id ]
    if( !override || override.until < Date.now() ) return session
    const { until, ...patch } = override
    return { ...session, ...patch }
} )
