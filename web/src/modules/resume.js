/**
 * Carries what the person had open across an update reload.
 *
 * Right before the new shell takes over, `capture_resume` writes one
 * snapshot to sessionStorage: the open overlays (an allowlist of `state.ui`),
 * typed text, the focused field with its caret, and the main pane's scroll.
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
const MAX_AGE_MS = 10 * 60_000
const RESTORE_MS = 15_000
const SETTLE_MS = 150
const FOCUS_CAP_MS = 1_000
const GUARD_MS = 1_000

// Overlays worth reopening. Not: confirm (a live callback), selection/cursor/order (stale ids)
const UI_KEYS = [ `palette`, `help`, `prompts`, `sheet`, `restart`, `snooze`, `terminal`, `typing`, `settings`, `labels`, `notify`, `account`, `menu`, `rename`, `note_edit`, `answer`, `search`, `query` ]

// Typed text only; `data-no-resume` keeps a field (a secret) out of storage
const TEXT_TYPES = [ `text`, `search`, `url`, `email`, `number`, `date`, `time`, `datetime-local` ]
const FIELDS = `textarea:not([data-no-resume]), ${ TEXT_TYPES.map( type => `input[type="${ type }"]:not([data-no-resume])` ).join( `, ` ) }, input:not([type]):not([data-no-resume])`

const location_path = () => `${ window.location.pathname }${ window.location.search }${ window.location.hash }`

// The pending snapshot, read once per page load
let pending

// Age counts from capture to this boot only: a slow sign-in after it never expires it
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

// The routed view's scroller (desktop Main / phone PhoneMain)
const main_pane = () => document.querySelector( `main` )

// ── Capture ─────────────────────────────────────────────────────────

/**
 * Snapshot the open page right before an update reload.
 * @param {Object} ui - The store's ui slice (overlays, sheets, search)
 */
export const capture_resume = ui => {

    const fields = {}
    let focus = null

    named_fields().forEach( ( field, key ) => {
        if( !field ) return
        if( field.value ) fields[ key ] = field.value
        if( field === document.activeElement ) focus = { key, start: field.selectionStart ?? null, end: field.selectionEnd ?? null }
    } )

    const kept = {}
    UI_KEYS.forEach( key => {
        if( ui[ key ] !== undefined ) kept[ key ] = ui[ key ]
    } )

    // A pane pinned to the bottom re-pins itself; only a read-back position needs saving
    const pane = main_pane()
    const scroll = pane && pane.scrollHeight - pane.scrollTop - pane.clientHeight > 8 ? pane.scrollTop : 0

    try {
        sessionStorage.setItem( RESUME_KEY, JSON.stringify( { at: Date.now(), path: location_path(), ui: kept, fields, focus, scroll } ) )
    } catch { /* Quota, private mode or an odd value: the reload still happens, just fresh */ }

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
 * - A filled field is watched until the page settles: a component's mount
 *   effect (or late data) can reset it, so it is filled again, unless the
 *   person typed there since.
 * - Focus waits for SETTLE_MS of DOM quiet (a sheet's showModal moves focus
 *   on open) but no more than FOCUS_CAP_MS, so streaming can't starve it.
 * - Work runs once per frame; everything stops GUARD_MS after the last piece
 *   is back, or after RESTORE_MS.
 */
export const restore_fields = () => {

    const snapshot = read_pending()
    if( !snapshot ) return
    pending = null

    const waiting = new Map( Object.entries( snapshot.fields ) )
    const filled = new Map()
    let { focus, scroll } = snapshot
    let ready_at = 0
    let frame = 0
    let settle = 0
    let finish = 0
    // Set once the watchers start (bottom of this function)
    const watch = { observer: null, deadline: 0 }

    // A real keystroke in a filled field makes it the person's again
    const typed = event => event.isTrusted && filled.delete( field_key( event.target ) )
    const OWN = [ `input`, `keydown`, `paste` ]
    OWN.forEach( type => document.addEventListener( type, typed, true ) )

    const stop = () => {
        watch.observer.disconnect()
        OWN.forEach( type => document.removeEventListener( type, typed, true ) )
        cancelAnimationFrame( frame )
        ;[ settle, finish, watch.deadline ].forEach( clearTimeout )
    }

    // All back: keep guarding filled fields a little longer, then let go
    const finish_when_done = () => {
        if( !waiting.size && !focus && !scroll && !finish ) finish = setTimeout( stop, GUARD_MS )
    }

    const place_focus = () => {
        const field = focus && named_fields().get( focus.key )
        if( !field ) return
        field.focus( { preventScroll: true } )
        if( focus.start !== null ) field.setSelectionRange?.( focus.start, focus.end )
        focus = null
        finish_when_done()
    }


    const apply = () => {

        frame = 0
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

        // The main pane comes back once it holds enough content to scroll that far
        const pane = main_pane()
        if( scroll && pane && pane.scrollHeight - pane.clientHeight >= scroll ) {
            pane.scrollTop = scroll
            scroll = 0
        }

        // Focus: wait for quiet, but never past the cap once its field holds its text
        if( focus && !waiting.has( focus.key ) && named.get( focus.key ) ) {
            ready_at ||= Date.now()
            clearTimeout( settle )
            settle = setTimeout( place_focus, Math.max( 0, Math.min( SETTLE_MS, ready_at + FOCUS_CAP_MS - Date.now() ) ) )
        }

        finish_when_done()

    }

    watch.observer = new MutationObserver( () => frame ||= requestAnimationFrame( apply ) )
    watch.observer.observe( document.body, { childList: true, subtree: true } )
    watch.deadline = setTimeout( stop, RESTORE_MS )
    apply()

}
