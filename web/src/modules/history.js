/**
 * Terminal-style message history for the composer.
 *
 * ↑ in an empty box, or with the caret at the very start, walks back through
 * sent messages; ↓ with the caret at the very end walks forward, and past the
 * newest entry restores the unsent draft. While a recalled entry is untouched
 * the first/last line is enough, so repeated ↑/↓ walk without caret hops.
 * Edits to recalled entries are kept until the next send, like bash.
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

/** Fresh browsing state: not browsing, no edits. */
export const fresh_history = () => ( { index: null, shown: null, edits: {} } )

/**
 * Next history step for an arrow key, or null to let the textarea move the caret.
 * @param {Object} state - `{ index, shown, edits }` from fresh_history / a previous step
 * @param {string[]} history - message_history output
 * @param {Object} input - `{ key, text, start, end }`: key and textarea selection
 * @returns {{ state: Object, text: string }|null} New state and the text to show
 */
export const history_step = ( state, history, { key, text, start, end } ) => {

    if( start !== end || !history.length ) return null

    const { index, shown, edits } = state
    const current = index ?? history.length
    // An untouched recalled entry walks from anywhere on its first/last line
    const untouched = index !== null && text === shown

    const up = key === `ArrowUp` && current > 0 && ( !text || start === 0 || untouched && !text.slice( 0, start ).includes( `\n` ) )
    const down = key === `ArrowDown` && index !== null && ( end === text.length || untouched && !text.slice( end ).includes( `\n` ) )
    if( !up && !down ) return null

    // Keep what is in the box (the draft, or an edited entry) for the way back
    const kept = { ...edits, [ current ]: text }
    const next = current + ( up ? -1 : 1 )
    const value = kept[ next ] ?? history[ next ] ?? ``

    return {
        state: { index: next === history.length ? null : next, shown: value, edits: kept },
        text: value,
    }

}
