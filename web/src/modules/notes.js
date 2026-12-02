/**
 * Notes to self: one post-it per thread, stored in the host's synced prefs.
 * They live in the web store only, so no agent ever reads them.
 */
import { patch_prefs } from './store.js'

/** Longest note the host accepts. */
export const MAX_NOTE_CHARACTERS = 500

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
