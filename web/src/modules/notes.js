/**
 * Notes to self: one post-it per thread, stored in the host's synced prefs.
 * They live in the web store only, so no agent ever reads them.
 */
import { patch_prefs } from './store.js'

/** Longest note a current host accepts (`long_notes`). */
export const MAX_NOTE_CHARACTERS = 2_000

/** Longest note a host before 2.35 accepts. */
export const LEGACY_NOTE_CHARACTERS = 500

/**
 * How long a new note may be on this host: 2000 once the fleet advertises
 * `long_notes`, else 500 (older hosts, and while the fleet is still loading).
 * @param {Object|null} fleet - Fleet facts (`model.fleet`)
 * @returns {number} Character cap
 */
// A fleet only counts once fetched this session (live): a cached one may name a host since rolled back
export const note_cap = ( fleet, live = true ) => live && fleet?.host_features?.includes( `long_notes` ) ? MAX_NOTE_CHARACTERS : LEGACY_NOTE_CHARACTERS

/**
 * The note on a thread, or null.
 * @param {Object} prefs - Effective prefs (`model.prefs`)
 * @param {string} thread_id - Thread
 * @returns {{ text: string, at: number|null }|null}
 */
export const note_of = ( prefs, thread_id ) => prefs?.notes?.[ thread_id ] || null

/**
 * Write, replace or clear (empty text) a thread's note. Shows at once; the
 * host stores it a moment later. Text is never shortened here, so an existing
 * long note can't be cut by a smaller cap.
 * @param {string} thread_id - Thread
 * @param {string} text - Note text; blank clears it
 */
export const set_note = ( thread_id, text = `` ) => {
    // Never cut: the editor's maxLength caps typing, the host validates the rest
    const trimmed = text.trim()
    const note = trimmed ? { text: trimmed, at: new Date().toISOString() } : null
    return patch_prefs( { notes: { [ thread_id ]: note } } )
}

// http(s) links inside a note; trailing punctuation stays text
const URL_PATTERN = /https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/gi

// A link may end in ")" when it opened one itself: …/Foo_(bar)
const with_closing_paren = ( text, url, end ) => {
    const opened = ( url.match( /\(/g ) || [] ).length
    const closed = ( url.match( /\)/g ) || [] ).length
    return opened > closed && text[ end ] === `)` ? `${ url })` : url
}

/**
 * Split note text into plain runs and links, for rendering without HTML.
 * @param {string} text - Note text
 * @returns {{ text: string, url?: string }[]} Parts in order
 */
export const note_parts = ( text = `` ) => {
    const parts = []
    let at = 0
    for( const match of text.matchAll( URL_PATTERN ) ) {
        const url = with_closing_paren( text, match[ 0 ], match.index + match[ 0 ].length )
        if( match.index > at ) parts.push( { text: text.slice( at, match.index ) } )
        parts.push( { text: url, url } )
        at = match.index + url.length
    }
    if( at < text.length ) parts.push( { text: text.slice( at ) } )
    return parts
}
