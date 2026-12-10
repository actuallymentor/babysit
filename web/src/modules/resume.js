/**
 * Carries what the person had open across an update reload.
 *
 * Right before the new shell takes over, `capture_resume` writes one
 * snapshot to sessionStorage: the open overlays (an allowlist of `state.ui`),
 * typed text, the focused field with its caret, and where each marked pane
 * (`data-resume-scroll`: the main view, the thread transcript) was scrolled.
 * The URL already survives a reload. On the next boot the store takes the
 * overlays back (`take_resume_ui`) and `restore_fields` refills text and
 * scroll as things mount, since most appear only after data loads. The
 * snapshot is single-use, so a normal reload or a later visit never replays it.
 *
 * Only text comes back, and only into fields with a stable, unique name:
 * toggles and selects mirror server state, restoring them would fire real
 * handlers, and guessing between same-named fields puts text in the wrong one.
 */

const RESUME_KEY = `babysit-resume`
const MAX_AGE_MS = 24 * 60 * 60_000
const RESTORE_MS = 15_000
const SETTLE_MS = 150
const FOCUS_CAP_MS = 1_000
const GUARD_MS = 1_000

// Overlays worth reopening. Not: confirm (a live callback), selection/cursor/order (stale ids),
// typing (the terminal reopens read-only: live keys must be switched on by the person),
// rename/note_edit (their editors hold updates while open: data-unsaved)
const UI_KEYS = [ `palette`, `help`, `prompts`, `sheet`, `brief`, `terminal`, `settings`, `labels`, `notify`, `account`, `menu`, `answer`, `search`, `query` ]

// Typed text only. `data-no-resume` keeps a field's text out of storage (a
// secret, or a field persisting itself like the composer); its focus still counts
const TEXT_TYPES = [ `text`, `search`, `url`, `email`, `number`, `date`, `time`, `datetime-local` ]
const FIELDS = `textarea, ${ TEXT_TYPES.map( type => `input[type="${ type }"]` ).join( `, ` ) }, input:not([type])`
const keeps_text = field => !field.hasAttribute( `data-no-resume` )

const location_path = () => `${ window.location.pathname }${ window.location.search }${ window.location.hash }`

// The pending snapshot, read once per page load, and the restore working on it
let pending
let stop_restore = () => undefined
let restoring = false

/** A restore is still putting things back: capturing now would save a half-built page. */
export const is_restoring = () => restoring

// Age counts from capture to this boot only, so a slow sign-in never expires it;
// signing out (or a 401) discards it instead, see discard_resume
const read_pending = () => {

    if( pending !== undefined ) return pending
    pending = null

    try {
        const snapshot = JSON.parse( sessionStorage.getItem( RESUME_KEY ) )
        sessionStorage.removeItem( RESUME_KEY )
        if( snapshot && Date.now() - snapshot.at < MAX_AGE_MS && snapshot.path === location_path() ) pending = snapshot
    } catch { /* Private mode or junk: start fresh */ }

    return pending

}

/** Forget any snapshot (logout, expired auth): it must not refill the next person's screen. */
export const discard_resume = () => {
    stop_restore()
    pending = null
    try {
        sessionStorage.removeItem( RESUME_KEY )
    } catch { /* Nothing stored */ }
}

// ── Identity ────────────────────────────────────────────────────────

/** A field's stable name; unnamed fields are never guessed at. */
const field_key = field => field.id || field.name || field.getAttribute( `aria-label` ) || null

// Named fields, each once: a name on two fields is ambiguous, so it maps to null
const named_fields = () => {
    const found = new Map()
    document.querySelectorAll( FIELDS ).forEach( field => {
        const key = field_key( field )
        if( key ) found.set( key, found.has( key ) ? null : field )
    } )
    return found
}

// Scrollers that matter, each marked with a unique name
const marked_panes = () => new Map( [ ...document.querySelectorAll( `[data-resume-scroll]` ) ].map( pane => [ pane.dataset.resumeScroll, pane ] ) )

// Self-pinning panes (the transcript) grow at the bottom: keep the distance from it.
// Others (the board) change anywhere: keep the offset from the top.
const from_bottom = pane => pane.scrollHeight - pane.scrollTop - pane.clientHeight
const pins = pane => `resumePins` in pane.dataset
const position = pane => pins( pane ) ? from_bottom( pane ) : pane.scrollTop
const reach = ( pane, wanted ) => pins( pane ) ? pane.scrollHeight - pane.clientHeight - wanted : wanted

// A pane marked data-resume-pins follows the bottom by itself (ThreadView, from 96 px)
const PINNED_PX = 96
const pinned = pane => pins( pane ) && from_bottom( pane ) <= PINNED_PX

// ── Capture ─────────────────────────────────────────────────────────

/**
 * Snapshot the open page right before an update reload.
 * @param {Object} ui - The store's ui slice (overlays, sheets, search)
 * @param {Object} [options]
 * @param {boolean} [options.panes=true] - Save scroll; off when leaving for another page
 * @returns {boolean} Whether the snapshot was stored
 */
export const capture_resume = ( ui, { panes: with_panes = true } = {} ) => {

    const fields = {}
    let focus = null

    named_fields().forEach( ( field, key ) => {
        if( !field ) return
        // Empty counts: a cleared prefilled field (a note being emptied) must stay cleared
        if( keeps_text( field ) ) fields[ key ] = field.value
        if( field === document.activeElement ) focus = { key, start: field.selectionStart ?? null, end: field.selectionEnd ?? null }
    } )

    const kept = {}
    UI_KEYS.forEach( key => {
        if( ui[ key ] !== undefined ) kept[ key ] = ui[ key ]
    } )

    // A pinned pane re-pins itself; a plain one at the top is where it starts anyway
    const panes = {}
    if( with_panes ) marked_panes().forEach( ( pane, name ) => {
        const starts_there = pins( pane ) ? pinned( pane ) : pane.scrollTop === 0
        if( !starts_there ) panes[ name ] = position( pane )
    } )

    try {
        sessionStorage.setItem( RESUME_KEY, JSON.stringify( { at: Date.now(), path: location_path(), ui: kept, fields, focus, panes } ) )
        return true
    } catch {
        // Quota or blocked storage: say so, the caller keeps the page rather than lose it
        return false
    }

}

// ── Restore ─────────────────────────────────────────────────────────

/** The overlays saved before the update reload, or null. */
export const take_resume_ui = () => read_pending()?.ui || null

// React tracks input values itself: set through the native setter, then
// fire the event React listens to so its state follows
const fill = ( field, value ) => {
    if( field.value === value ) return
    Object.getOwnPropertyDescriptor( Object.getPrototypeOf( field ), `value` )?.set?.call( field, value )
    field.dispatchEvent( new Event( `input`, { bubbles: true } ) )
}

/**
 * Refill saved text and scroll as things mount, then refocus with the caret.
 *
 * - Filled fields and scrolled panes are held until the person first acts:
 *   a mount effect, late data or a pin-to-bottom can reset them. After that
 *   any change (Send clearing the composer) is theirs. Leaving the page ends
 *   the restore, so nothing lands in another thread's fields.
 * - Focus waits for SETTLE_MS of DOM quiet (a sheet's showModal moves focus
 *   on open) but no more than FOCUS_CAP_MS, so streaming can't starve it.
 * - Work runs once per frame (a timer tick while hidden); everything stops GUARD_MS after the last piece
 *   is back, or after RESTORE_MS.
 */
export const restore_fields = () => {

    const snapshot = read_pending()
    if( !snapshot ) return
    pending = null
    restoring = true

    const waiting = new Map( Object.entries( snapshot.fields ) )
    const filled = new Map()
    const panes = new Map( Object.entries( snapshot.panes || {} ) )
    const unplaced = new Set( panes.keys() )
    let { focus } = snapshot
    let ready_at = 0
    let frame = 0
    let cancel_frame = () => undefined
    let settle = 0
    let finish = 0
    // Set once the watchers start (bottom of this function)
    const watch = { observer: null, deadline: 0 }

    // The first real action anywhere ends the restore: from then on a cleared
    // field (Send, a button-driven reset) or a moved pane is the person's doing,
    // not a mount effect's, and a field mounting later stays as the app made it.
    // Mount resets land in the first frames, long before a person acts.
    const OWN = [ `pointerdown`, `keydown`, `paste`, `input`, `submit` ]
    const listeners = { release: null }

    const stop = () => {
        restoring = false
        document.querySelectorAll( `[data-resume-held]` ).forEach( pane => pane.removeAttribute( `data-resume-held` ) )
        watch.observer.disconnect()
        OWN.forEach( type => document.removeEventListener( type, listeners.release, true ) )
        cancel_frame()
        ;[ settle, finish, watch.deadline ].forEach( clearTimeout )
    }

    listeners.release = event => event.isTrusted && stop()
    OWN.forEach( type => document.addEventListener( type, listeners.release, true ) )

    // All back: keep guarding filled fields a little longer, then let go
    const finish_when_done = () => {
        if( !waiting.size && !focus && !unplaced.size && !finish ) finish = setTimeout( stop, GUARD_MS )
    }

    const place_focus = () => {
        const field = focus && named_fields().get( focus.key )
        if( !field ) return
        field.focus( { preventScroll: true } )
        try {
            if( focus.start !== null ) field.setSelectionRange( focus.start, focus.end )
        } catch { /* email/number fields have no caret API */ }
        focus = null
        finish_when_done()
    }

    const apply = () => {

        frame = 0
        if( location_path() !== snapshot.path ) return stop()
        const named = named_fields()

        // New arrivals, then anything a mount effect has reset
        waiting.forEach( ( value, key ) => {
            const field = named.get( key )
            if( !field ) return
            fill( field, value )
            waiting.delete( key )
            filled.set( key, value )
        } )
        filled.forEach( ( value, key ) => named.get( key ) && fill( named.get( key ), value ) )

        // Panes go back as near the spot as their content allows, refined while it loads.
        // data-resume-held tells a self-pinning pane (ThreadView) not to pin over it.
        marked_panes().forEach( ( pane, name ) => {
            const wanted = panes.get( name )
            const room = pane.scrollHeight - pane.clientHeight
            if( wanted === undefined || room <= 0 ) return
            pane.setAttribute( `data-resume-held`, `` )
            const top = Math.min( room, Math.max( 0, reach( pane, wanted ) ) )
            if( Math.abs( pane.scrollTop - top ) > 2 ) pane.scrollTop = top
            unplaced.delete( name )
        } )

        // Focus: wait for quiet, but never past the cap once its field holds its text
        if( focus && !waiting.has( focus.key ) && named.get( focus.key ) ) {
            ready_at ||= Date.now()
            clearTimeout( settle )
            settle = setTimeout( place_focus, Math.max( 0, Math.min( SETTLE_MS, ready_at + FOCUS_CAP_MS - Date.now() ) ) )
        }

        finish_when_done()

    }

    // Hidden tabs (an update swaps those first) get no animation frames: use a timer there
    const next_frame = () => {
        if( document.hidden ) {
            const timer = setTimeout( apply, 50 )
            cancel_frame = () => clearTimeout( timer )
            return timer
        }
        const id = requestAnimationFrame( apply )
        cancel_frame = () => cancelAnimationFrame( id )
        return id
    }
    watch.observer = new MutationObserver( () => frame ||= next_frame() )
    watch.observer.observe( document.body, { childList: true, subtree: true } )
    watch.deadline = setTimeout( stop, RESTORE_MS )
    stop_restore = stop
    apply()

}
