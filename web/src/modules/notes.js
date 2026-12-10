/**
 * Notes to self: one post-it per thread, stored in the host's synced prefs.
 * They live in the web store only, so no agent ever reads them.
 */
import { patch_prefs } from './store.js'

/** Longest note the host accepts. */
export const MAX_NOTE_CHARACTERS = 2_000

/**
 * The note on a thread, or null.
 * @param {Object} prefs - Effective prefs (`model.prefs`)
 * @param {string} thread_id - Thread
 * @returns {{ text: string, at: number|null }|null}
 */
export const note_of = ( prefs, thread_id ) => prefs?.notes?.[ thread_id ] || null

/**
 * Write, replace or clear (empty text) a thread's note. Shows at once; the
 * host stores it a moment later.
 * @param {string} thread_id - Thread
 * @param {string} text - Note text; blank clears it
 */
export const set_note = ( thread_id, text = `` ) => {
    const trimmed = text.trim().slice( 0, MAX_NOTE_CHARACTERS )
    const note = trimmed ? { text: trimmed, at: new Date().toISOString() } : null
    return patch_prefs( { notes: { [ thread_id ]: note } } )
}

// http(s) links inside a note; trailing punctuation stays text
const URL_PATTERN = /https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/g

/**
 * Split note text into plain runs and links, for rendering without HTML.
 * @param {string} text - Note text
 * @returns {{ text: string, url?: string }[]} Parts in order
 */
export const note_parts = ( text = `` ) => {
    const parts = []
    let at = 0
    for( const match of text.matchAll( URL_PATTERN ) ) {
        if( match.index > at ) parts.push( { text: text.slice( at, match.index ) } )
        parts.push( { text: match[ 0 ], url: match[ 0 ] } )
        at = match.index + match[ 0 ].length
    }
    if( at < text.length ) parts.push( { text: text.slice( at ) } )
    return parts
}
