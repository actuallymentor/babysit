/**
 * Terminal-style message history for the composer.
 *
 * ↑ in an empty box, or with the caret at the very start, walks back through
 * sent messages; ↓ with the caret at the very end walks forward, and past the
 * newest entry restores the unsent draft. While a recalled entry is untouched
 * the first/last line is enough, so repeated ↑/↓ walk without caret hops.
 * Edits to recalled entries are kept while browsing, like bash. The first ↑
 * snapshots the history, so messages landing mid-browse never shift entries.
 */

/**
 * Sent texts, oldest first, each kept once at its latest position.
 * @param {string[]} texts - Sent messages, oldest first
 * @returns {string[]} History
 */
export const message_history = texts => {
    const seen = new Set()
    return texts
        .filter( text => text?.trim() )
        .reverse()
        .filter( text => !seen.has( text ) && seen.add( text ) )
        .reverse()
}

/** Fresh browsing state: not browsing, no snapshot, no edits. */
export const fresh_history = () => ( { index: null, shown: null, edits: {}, list: null } )

/** The unsent draft: the box itself when not browsing, else what ↑ stashed. */
export const history_draft = ( state, text ) => state.index === null ? text : state.edits[ state.list.length ] ?? ``

/**
 * Next history step for an arrow key, or null to let the textarea move the caret.
 * @param {Object} state - `{ index, shown, edits, list }` from fresh_history / a previous step
 * @param {string[]} history - message_history output (only read when a browse starts)
 * @param {Object} input - `{ key, text, start, end }`: key and textarea selection
 * @returns {{ state: Object, text: string }|null} New state and the text to show
 */
export const history_step = ( state, history, { key, text, start, end } ) => {

    if( start !== end ) return null

    // Back at the draft: the next ↑ starts over from the current history
    const browsing = state.index !== null
    const list = browsing ? state.list : history
    if( !list.length ) return null

    const { index, shown } = state
    const edits = browsing ? state.edits : {}
    const current = index ?? list.length
    // An untouched recalled entry walks from anywhere on its first/last line
    const untouched = index !== null && text === shown

    const up = key === `ArrowUp` && current > 0 && ( !text || start === 0 || untouched && !text.slice( 0, start ).includes( `\n` ) )
    const down = key === `ArrowDown` && index !== null && ( end === text.length || untouched && !text.slice( end ).includes( `\n` ) )
    if( !up && !down ) return null

    // Keep what is in the box (the draft, or an edited entry) for the way back
    const kept = { ...edits, [ current ]: text }
    const next = current + ( up ? -1 : 1 )
    const value = kept[ next ] ?? list[ next ] ?? ``
    const done = next === list.length

    return {
        state: done ? fresh_history() : { index: next, shown: value, edits: kept, list },
        text: value,
    }

}
