import { strip_ansi } from '../babysit/matcher.js'
import { cells, panel_column, split_cells } from '../agents/screens/columns.js'

// After each turn Claude pre-fills its composer with a dim suggested prompt.
// Plain captures cannot tell that from typing, so drop dim runs from a styled one.
// Readiness types into what this calls empty, so it only ever strips the live
// composer at the bottom, and only when everything in it is dim

// Footer rows Claude draws below the composer's bottom border (status, mode), next to
// one row per subagent: "◯ general-purpose  Checking MTU   2m 59s"
const MAX_FOOTER_ROWS = 10
const AGENT_ROW = /^\s*[○◯◉]\s+\S/

/**
 * A styled capture (`capture-pane -e`) as plain text minus the dim ghost text
 * inside the composer. Unstyled input passes through as `strip_ansi` would, and
 * so does anything that is not plainly a suggestion: a composer that is not at
 * the bottom, a dialog's numbered options, or any non-dim text beside the dim.
 * @param {string} styled - Pane captured with escapes
 * @returns {string} ANSI-free pane, composer ghost text removed
 */
export const without_ghost_text = styled => {
    const lines = styled.split( `\n` )
    const plain = line => strip_ansi( line.replace( /\x1b\[[0-9:;]*m/g, `` ) )

    // A side panel's text beside or below the composer is nobody's prompt, draft or footer
    const width = panel_column( lines.map( plain ) ) ?? Infinity
    const main = lines.map( line => split_cells( plain( line ), width )[ 0 ] )

    const start = main.findLastIndex( line => /^\s*[❯›]/.test( line ) )
    const end = main.findIndex( ( line, index ) => index > start && line.startsWith( `──` ) )
    if( start < 0 || end < 0 ) return strip_ansi( styled )

    // Only the live composer: its border near the bottom, no dialog options inside
    const footer = main.slice( end + 1 ).filter( line => line.trim() && !AGENT_ROW.test( line ) ).length
    const options = main.slice( start, end ).some( line => /^\s*[❯›]\s*\d+\.\s/.test( line ) )
    if( footer > MAX_FOOTER_ROWS || options ) return strip_ansi( styled )

    // Track intensity across colour changes and wrapped rows, but remove text
    // only inside the composer. A dim border/cursor still defines its bounds.
    let dim = false
    let typed = false
    const stripped = strip_ansi( lines.map( ( line, index ) => {
        let past_cursor = index > start
        let used = 0
        return line.split( /(\x1b\[[0-9:;]*m)/ ).map( styled_part => {
            let part = styled_part
            if( /^\x1b\[/.test( part ) && part.endsWith( `m` ) ) {
                const parameters = part.slice( 2, -1 ).split( `;` )
                for( let offset = 0; offset < parameters.length; offset++ ) {
                    const parameter = parameters[ offset ]
                    // RGB/indexed colour payloads can contain 0, 2 or 22. They
                    // are colours, not intensity changes (colon forms too).
                    if( parameter.includes( `:` ) ) continue
                    const code = Number( parameter )
                    if( [ 38, 48, 58 ].includes( code ) ) {
                        offset += parameters[ offset + 1 ] === `2` ? 4 : parameters[ offset + 1 ] === `5` ? 2 : 0
                    } else if( code === 2 ) dim = true
                    else if( code === 0 || code === 22 ) dim = false
                }
                return ``
            }
            if( index < start || index >= end ) return part
            if( width !== Infinity ) {
                const text = strip_ansi( part )
                part = split_cells( text, Math.max( 0, width - used ) )[ 0 ]
                used += cells( text )
            }
            if( !past_cursor ) {
                const cursor = part.search( /[❯›]/ )
                if( cursor < 0 ) return part
                past_cursor = true
                if( !dim && strip_ansi( part.slice( cursor + 1 ) ).trim() ) typed = true
                return dim ? part.slice( 0, cursor + 1 ) : part
            }
            if( !dim && strip_ansi( part ).trim() ) typed = true
            return dim ? `` : part
        } ).join( `` )
    } ).join( `\n` ) )

    // A person's text next to dim text (a chip, a styled paste) is a draft: keep it all
    return typed ? strip_ansi( styled ) : stripped
}
