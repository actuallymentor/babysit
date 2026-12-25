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

// Entry times are ms; pending sends may carry ISO strings
const stamp = at => typeof at === `number` ? at : Date.parse( at ) || 0

/**
 * Sent texts in time order, each kept once at its latest send. Sources mix
 * (journal, pending sends, this composer), so order comes from `at`, not position.
 * @param {{ text: string, at?: number|string }[]} items - Sent messages, any order
 * @returns {string[]} History, oldest first
 */
export const message_history = items => {
    const seen = new Set()
    return items
        .filter( item => item?.text?.trim() )
        .map( ( item, index ) => ( { text: item.text, at: stamp( item.at ), index } ) )
        // Stable: equal times keep their given order
        .sort( ( first, second ) => first.at - second.at || first.index - second.index )
        .map( item => item.text )
        .reverse()
        .filter( text => !seen.has( text ) && seen.add( text ) )
        .reverse()
}

/** Fresh browsing state: not browsing, no snapshot, no edits. */
export const fresh_history = () => ( { index: null, shown: null, edits: {}, list: null } )

/**
 * Older messages arrived mid-browse: they go in front, and everything recalled keeps its place.
 * @param {Object} state - Browsing state
 * @param {string[]} history - message_history output now
 * @returns {Object} Browsing state; the same one when there is nothing older
 */
export const with_older = ( state, history ) => {
    const more = state.index === null ? 0 : history.length - state.list.length
    if( more <= 0 || state.list.some( ( text, index ) => history[ index + more ] !== text ) ) return state
    const edits = Object.fromEntries( Object.entries( state.edits ).map( ( [ index, text ] ) => [ Number( index ) + more, text ] ) )
    return { ...state, index: state.index + more, edits, list: history }
}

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
