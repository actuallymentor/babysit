/**
 * What an update reload carries over besides drafts (those live in
 * use_draft): the open overlays and where each thread transcript was read.
 *
 * Right before the reload `capture_resume` writes one snapshot to
 * sessionStorage; the next boot takes it once. Everything comes from app
 * state, except which field had the caret. The URL survives a reload itself.
 */
import { clear_drafts } from '../hooks/use_draft.js'

const RESUME_KEY = `babysit-resume`
const MAX_AGE_MS = 24 * 60 * 60_000

// Overlays worth reopening. Not: confirm (a live callback), selection/cursor/order (stale ids),
// typing (the terminal reopens read-only: live keys are switched on by the person),
// rename (it saves on blur: updates wait while it is open, data-unsaved)
const UI_KEYS = [ `palette`, `help`, `prompts`, `sheet`, `brief`, `terminal`, `settings`, `labels`, `notify`, `account`, `menu`, `note_edit`, `answer`, `search`, `query` ]

const location_path = () => `${ window.location.pathname }${ window.location.search }`

// Where each thread transcript is being read, as distance from the bottom
// (null = following the latest reply); ThreadView keeps it current
const reading = new Map()

/** ThreadView: the transcript of `thread_id` is read this far from the bottom (null when following). */
export const remember_scroll = ( thread_id, from_bottom ) => reading.set( thread_id, from_bottom )

// The snapshot from before this page's reload, read once
let pending

const take = () => {

    if( pending !== undefined ) return pending
    pending = null

    try {
        const snapshot = JSON.parse( sessionStorage.getItem( RESUME_KEY ) )
        sessionStorage.removeItem( RESUME_KEY )
        if( snapshot && Date.now() - snapshot.at < MAX_AGE_MS && snapshot.path === location_path() ) pending = snapshot
    } catch { /* Private mode or junk: start fresh */ }

    // Not an update reload (one you did yourself, a new visit): drafts start fresh too
    if( !pending ) clear_drafts()

    return pending

}

/**
 * Save the open overlays and reading positions right before an update reload.
 * @param {Object} ui - The store's ui slice
 * @returns {boolean} Whether it was stored (if not, the caller keeps the page)
 */
export const capture_resume = ui => {

    const kept = Object.fromEntries( UI_KEYS.filter( key => ui[ key ] !== undefined ).map( key => [ key, ui[ key ] ] ) )
    const scroll = Object.fromEntries( [ ...reading ].filter( ( [ , from_bottom ] ) => from_bottom !== null ) )

    try {
        sessionStorage.setItem( RESUME_KEY, JSON.stringify( { at: Date.now(), path: location_path(), ui: kept, scroll, focus: caret() } ) )
        return true
    } catch {
        return false
    }

}

// ── Caret ───────────────────────────────────────────────────────────

// A text field is found again by its accessible name (every field here has one)
const FIELD = `input, textarea`
const name_of = field => field.id ? `#${ CSS.escape( field.id ) }` : field.getAttribute( `aria-label` ) && `[aria-label="${ CSS.escape( field.getAttribute( `aria-label` ) ) }"]`

const caret = () => {
    const field = document.activeElement
    if( !field?.matches?.( FIELD ) ) return null
    const selector = name_of( field )
    if( !selector || document.querySelectorAll( selector ).length !== 1 ) return null
    let start = null
    let end = null
    try {
        start = field.selectionStart
        end = field.selectionEnd
    } catch { /* Not a text input (date, checkbox): focus is enough */ }
    return { selector, start, end }
}

/**
 * Put the caret back where it was, once its field has mounted (at most 2 s):
 * the text itself is already there, it is app state (use_draft, drafts.js).
 * Called once after sign-in; the person's own click or key wins.
 */
export const restore_caret = () => {

    const focus = take()?.focus
    if( !focus ) return

    // Looked for up to 2 s; once found it is set three times 100 ms apart,
    // since a dialog opening around it focuses its own first field
    const until = Date.now() + 2_000
    let placed = 0
    let stopped = false
    const stop = () => stopped = true
    window.addEventListener( `pointerdown`, stop, { capture: true, once: true } )
    window.addEventListener( `keydown`, stop, { capture: true, once: true } )

    const place = () => {
        if( stopped || Date.now() > until ) return
        const field = document.querySelector( focus.selector )
        if( field ) {
            field.focus( { preventScroll: true } )
            if( focus.start !== null ) try {
                field.setSelectionRange( focus.start, focus.end )
            } catch { /* Field type without a caret */ }
            placed++
        }
        if( placed < 3 ) window.setTimeout( place, 100 )
    }
    place()

}

/** The overlays open before the update reload, or null (the store merges them at boot). */
export const take_resume_ui = () => take()?.ui || null

/** Where the transcript of `thread_id` was read before the update reload, once; null when it followed the bottom. */
export const take_resume_scroll = thread_id => {
    const from_bottom = take()?.scroll?.[ thread_id ] ?? null
    if( pending?.scroll ) delete pending.scroll[ thread_id ]
    return from_bottom
}

/** Signed out: nothing from before carries to the next person. */
export const discard_resume = () => {
    pending = null
    reading.clear()
    clear_drafts()
    try {
        sessionStorage.removeItem( RESUME_KEY )
    } catch { /* Nothing stored */ }
}
