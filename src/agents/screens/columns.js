/**
 * Side panels: some agents split a wide pane into the conversation on the left
 * and a panel (session info, a diff, …) on the right. tmux captures whole rows,
 * so panel text lands behind every row and nothing ends where rules expect.
 * These helpers find and cut that column, in terminal cells.
 */

// Terminal cells per character: wide CJK, Hangul, fullwidth forms and emoji
// take 2, combining marks and zero-width joiners 0. A panel sits at a
// CELL column, so a row with wide text holds fewer characters before it.
const WIDE = /[\p{Emoji_Presentation}\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6\u{1f300}-\u{1f64f}\u{1f900}-\u{1f9ff}\u{20000}-\u{3fffd}]/u
const ZERO = /^(?:\p{M}|[\u200b-\u200f\u2060])$/u
const cell_width = char => ZERO.test( char ) ? 0 : WIDE.test( char ) ? 2 : 1

/**
 * @param {string} text
 * @returns {number} Terminal cells the text takes
 */
export const cells = text => [ ...text ].reduce( ( sum, char ) => sum + cell_width( char ), 0 )

/**
 * Split a row at a cell column: what fits left of it, and the rest. A wide
 * character straddling the column goes right (it is not fully left).
 * @param {string} line
 * @param {number} column
 * @returns {[ string, string ]}
 */
export const split_cells = ( line, column ) => {
    let used = 0
    let index = 0
    for( const char of line ) {
        const width = cell_width( char )
        if( used + width > column ) break
        used += width
        index += char.length
    }
    return [ line.slice( 0, index ), line.slice( index ) ]
}

// A composer or dialog border: a long solid rule from the very first cell (agents
// indent their transcript). A dialog too tall for the pane leaves only the dashed
// rules of its command box, which some versions draw narrower
const BORDERS = [ /^[─▔]{40,}/, /^╌{40,}/ ]

// The conversation keeps a fair share of the pane: a shorter rule is just text
const MIN_SHARE = 0.4

// The cell between conversation and panel: blank, or a drawn divider
const GUTTER = /^(?:$|[\s│┃▏▕|])/

// Rows that may still cross the gutter: terminals disagree on emoji widths
const MAX_CROSSING = 0.1

// A panel fills rows; one or two longer lines (a footer, a table) are not a panel
const MIN_ROWS = 3

/**
 * Where the conversation ends when a panel shares the pane, or null.
 *
 * Read from geometry, never from what the panel says: borders of the live
 * composer or dialog span exactly the conversation, so content right of the
 * lowest border, behind a clear gutter, is a panel. In a pane without a panel
 * the border runs to the edge and nothing is right of it.
 * @param {string[]} lines - ANSI-free rows
 * @returns {number|null} Cell column to cut at
 */
export const panel_column = lines => {

    const rule = BORDERS.find( pattern => lines.some( line => pattern.test( line ) ) )
    if( !rule ) return null

    const column = lines.findLast( line => rule.test( line ) ).match( rule )[ 0 ].length
    if( column < MIN_SHARE * Math.max( ...lines.map( cells ) ) ) return null

    const beyond = lines.map( line => split_cells( line, column )[ 1 ] ).filter( rest => rest.trim() )
    if( beyond.length < MIN_ROWS ) return null

    const crossing = beyond.filter( rest => !GUTTER.test( rest ) ).length
    return crossing <= Math.max( 1, beyond.length * MAX_CROSSING ) ? column : null

}
