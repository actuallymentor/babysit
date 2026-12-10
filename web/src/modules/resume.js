/**
 * Carries what the person had open across an update reload.
 *
 * Before the new shell takes over, `capture_resume` writes one snapshot to
 * sessionStorage: the overlay state (`state.ui`), every filled-in field and
 * the focused one with its caret. The URL already survives a reload. On the
 * next boot the store takes the ui back (`take_resume_ui`) and
 * `restore_fields` refills fields as they mount, since most appear only after
 * data loads. The snapshot is single-use and expires, so a normal reload or a
 * later visit never replays it.
 */

const RESUME_KEY = `babysit-resume`
const MAX_AGE_MS = 60_000
const RESTORE_MS = 15_000
const SETTLE_MS = 150

// Fields whose value must never be stored or that cannot be set from script
const SKIPPED_TYPES = new Set( [ `password`, `file`, `hidden`, `submit`, `button`, `reset`, `image` ] )

const location_path = () => `${ window.location.pathname }${ window.location.search }${ window.location.hash }`

// The pending snapshot, read once per page load
let pending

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

// ── Field identity ──────────────────────────────────────────────────

/**
 * A key that finds the same field after a reload. Stable attributes first
 * (placeholders change with live state, so they only break ties); the
 * position among fields with the same base keeps repeated fields apart.
 */
const base_key = field => {
    const label = field.id || field.name || field.getAttribute( `aria-label` )
    const data = [ ...field.attributes ].filter( ( { name } ) => name.startsWith( `data-` ) ).map( ( { name } ) => name ).join( `,` )
    return [ field.tagName, field.type, label || field.placeholder, data ].join( `|` )
}

const keyed_fields = () => {
    const seen = {}
    return [ ...document.querySelectorAll( `input, textarea, select` ) ]
        .filter( field => !SKIPPED_TYPES.has( field.type ) )
        .map( field => {
            const base = base_key( field )
            seen[ base ] = ( seen[ base ] || 0 ) + 1
            return { field, key: `${ base }#${ seen[ base ] }` }
        } )
}

const is_toggle = field => field.type === `checkbox` || field.type === `radio`

// ── Capture ─────────────────────────────────────────────────────────

// Plain data only: callbacks (a confirm's resolve) cannot cross a reload
const plain = value => {
    try {
        return JSON.parse( JSON.stringify( value ) )
    } catch {
        return null
    }
}

/**
 * Snapshot the open page right before an update reload.
 * @param {Object} ui - The store's ui slice (overlays, sheets, search)
 */
export const capture_resume = ui => {

    const fields = {}
    let focus = null

    keyed_fields().forEach( ( { field, key } ) => {

        const value = is_toggle( field ) ? field.checked : field.value
        if( field === document.activeElement ) focus = { key, start: field.selectionStart ?? null, end: field.selectionEnd ?? null }

        // Empty text and unchecked boxes are what a fresh mount shows anyway
        if( value !== `` && value !== false ) fields[ key ] = value

    } )

    // An open yes/no question holds a live callback: it cannot come back
    const snapshot = { at: Date.now(), path: location_path(), ui: plain( { ...ui, confirm: null } ), fields, focus, scroll: window.scrollY }

    try {
        sessionStorage.setItem( RESUME_KEY, JSON.stringify( snapshot ) )
    } catch { /* Quota or private mode: the reload still happens, just fresh */ }

}

// ── Restore ─────────────────────────────────────────────────────────

/** The ui slice saved before the update reload, or null. */
export const take_resume_ui = () => read_pending()?.ui || null

// React tracks input values itself: set through the native setter, then
// fire the event React listens to so its state follows
const fill = ( field, value ) => {

    if( is_toggle( field ) ) {
        if( field.checked !== value ) field.click()
        return
    }

    if( field.value === value ) return
    const prototype = Object.getPrototypeOf( field )
    Object.getOwnPropertyDescriptor( prototype, `value` )?.set?.call( field, value )
    field.dispatchEvent( new Event( field.tagName === `SELECT` ? `change` : `input`, { bubbles: true } ) )

}

/**
 * Refill saved fields as they mount, then refocus and restore the caret.
 * Each field is filled once, so later typing is never overwritten. Focus
 * waits until the DOM has been still for SETTLE_MS: a sheet's showModal
 * moves focus on open and would undo an earlier caret. Stops when
 * everything is back or after RESTORE_MS.
 */
export const restore_fields = () => {

    const snapshot = read_pending()
    if( !snapshot ) return

    const remaining = new Map( Object.entries( snapshot.fields ) )
    let { focus, scroll } = snapshot
    let observer = null
    let timer = null
    let settle = null

    const stop = () => {
        observer?.disconnect()
        clearTimeout( timer )
        clearTimeout( settle )
    }

    const field_for = wanted => keyed_fields().find( ( { key } ) => key === wanted )?.field

    const place_focus = () => {

        const field = focus && field_for( focus.key )
        if( !field ) return

        field.focus( { preventScroll: true } )
        if( focus.start !== null ) try {
            field.setSelectionRange( focus.start, focus.end )
        } catch { /* Not a text field */ }
        focus = null
        if( !remaining.size && !scroll ) stop()

    }

    const apply = () => {

        keyed_fields().forEach( ( { field, key } ) => {
            if( !remaining.has( key ) ) return
            fill( field, remaining.get( key ) )
            remaining.delete( key )
        } )

        // Page scroll comes back once the page is tall enough to hold it
        if( scroll && document.documentElement.scrollHeight - window.innerHeight >= scroll ) {
            window.scrollTo( 0, scroll )
            scroll = 0
        }

        // Every mutation restarts the wait; focus lands once its field holds its text
        clearTimeout( settle )
        if( focus && !remaining.has( focus.key ) && field_for( focus.key ) ) settle = setTimeout( place_focus, SETTLE_MS )

        if( !remaining.size && !focus && !scroll ) stop()

    }

    observer = new MutationObserver( apply )
    observer.observe( document.body, { childList: true, subtree: true } )
    timer = setTimeout( stop, RESTORE_MS )
    apply()

}
