/**
 * Read a numbered-choice question off the bottom of an agent pane.
 *
 * One shape covers Claude (AskUserQuestion, permission and limit prompts),
 * Codex (request_user_input, trust) and OpenCode (question tool):
 *
 *     Which database should we use?        ← question (nearest `?` line)
 *     ❯ 1. Postgres                         ← option, cursor optional
 *          Relational, mature               ← description
 *       2. SQLite
 *     Enter to select · Esc to cancel       ← footer naming enter/esc
 *
 * Every agent answers a pressed digit directly (single choice submits, multi
 * choice toggles), so the web can offer options as buttons that send `1`–`9`.
 * Claude's multi-question review tab has no footer; its tab bar stands in.
 */

const OPTION = /^\s*(?:([❯›>●])\s*)?([1-9])\.\s+(.+?)\s*$/
const CHECKBOX = /^\[([ ✔✓x×])\]\s*/i
const FOOTER = /(?:\b(?:enter|esc)\b.*\b(?:select|submit|confirm|continue|cancel|dismiss|navigate|back)\b|↑↓\s+select)/i
const TABS = /^\s*←\s+(.+?)\s+→\s*$/
const RULE = /^[\s─━╌▔▁-]+$/
// A dialog's solid top edge (Claude `────`, its tmux hint bar `▔▔▔ … ▔`); dashed `╌` rules sit inside
const BORDER = /^\s*[─━▔▁]{3}/
const GUTTER = /^\s*[┃│]\s?/
const BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g

// Rows that open a text field instead of answering
const FREE_TEXT = /^(?:type something|type your own answer|none of the above|chat about this|other(?:\s*\(.*\))?)$/i

const MAX_OPTIONS = 9
const MAX_CONTEXT = 8
const CONTEXT_WIDTH = 200
const CONTEXT_SCAN = 20
const TAIL_ROWS = 45

/**
 * FNV-1a over the dialog's full text. Countdowns (`… in 1:59, …`) are masked:
 * Claude's auto-block timer ticks every second and must not make an answer
 * stale. Other `m:ss` text (a time in a command) still counts.
 * @param {string[]} parts
 * @returns {string} 8 hex characters
 */
const fingerprint = parts => {
    const source = JSON.stringify( parts.map( part => part.replace( /\bin \d{1,2}:\d{2}(?=[,.\s]|$)/g, `in #:##` ) ) )
    let hash = 0x811c9dc5
    for( let index = 0; index < source.length; index++ ) {
        hash ^= source.charCodeAt( index )
        hash = Math.imul( hash, 0x01000193 ) >>> 0
    }
    return hash.toString( 16 ).padStart( 8, `0` )
}

const short = ( value, max ) => value.length > max ? `${ value.slice( 0, max - 1 ) }…` : value

/**
 * @param {string} screen - ANSI-free pane
 * @returns {{ text: string, context: string[], truncated: boolean, options: Object[], multi: boolean, tabs: Object[], review: boolean, fingerprint: string }|null}
 */
export const parse_question = ( screen = `` ) => {

    // OpenCode draws its panel behind a `┃` gutter
    // Bidi controls become visible: a command must read in its real order
    const lines = String( screen ).split( `\n` ).slice( -TAIL_ROWS ).map( line => line.replace( GUTTER, `` ).replace( BIDI, `�` ).trimEnd() )
    while( lines.length && !lines.at( -1 ).trim() ) lines.pop()
    if( !lines.length ) return null

    // Bottom anchor: a footer, or Claude's review tab (tab bar, options last)
    const tab_row = lines.findLastIndex( line => TABS.test( line ) && /[☐☒✔]/.test( line ) )
    const footer = FOOTER.test( lines.at( -1 ) )
    const review = !footer && tab_row >= 0 && OPTION.test( lines.at( -1 ) )
    if( !footer && !review ) return null
    const body = footer ? lines.slice( 0, -1 ) : lines

    // The options: the run 1, 2, … that reaches the bottom, in one column. A
    // description may hold its own indented list; the outermost column wins.
    const column = line => OPTION.test( line ) ? line.length - line.replace( /^\s*(?:[❯›>●]\s*)?/, `` ).length : -1
    const columns = [ ...new Set( body.map( column ).filter( value => value >= 0 ) ) ].sort( ( a, b ) => a - b )
    const read_run = at => {
        const first = body.findLastIndex( line => column( line ) === at && OPTION.exec( line )[ 2 ] === `1` )
        if( first < 0 ) return null
        const options = []
        for( const line of body.slice( first ) ) {
            const match = column( line ) === at && OPTION.exec( line )
            if( match && Number( match[ 2 ] ) === options.length + 1 ) {
                const raw = match[ 3 ]
                const box = CHECKBOX.exec( raw )
                options.push( {
                    key: match[ 2 ],
                    label: raw.replace( CHECKBOX, `` ).trim(),
                    description: ``,
                    cursor: Boolean( match[ 1 ] ),
                    checked: box ? box[ 1 ].trim() !== `` : null,
                } )
                continue
            }
            if( match ) return null
            // Claude's unnumbered multi-choice `Submit` / `Next` row
            if( !line.trim() || RULE.test( line ) || /^\s*(?:Submit|Next)\s*$/.test( line ) ) continue

            const option = options.at( -1 )
            option.description = [ option.description, line.trim() ].filter( Boolean ).join( ` ` )
        }
        return options.length >= 2 ? { first, options } : null
    }
    const run = columns.map( read_run ).find( Boolean )
    if( !run ) return null
    const { first, options } = run
    if( options.length < 2 || options.length > MAX_OPTIONS ) return null

    for( const option of options ) {
        // Codex prints the description on the option row after a wide gap
        const [ label, ...rest ] = option.label.split( /\s{2,}/ )
        if( rest.length ) Object.assign( option, { label, description: [ rest.join( ` ` ), option.description ].filter( Boolean ).join( ` ` ) } )
        // Claude ends its free-text row with a period: `Type something.`
        option.label = option.label.replace( /\.$/, `` )
        option.free_text = FREE_TEXT.test( option.label )
    }

    // Question: the nearest line above asking something, else the nearest line
    const above = body.slice( Math.max( tab_row + 1, first - 8 ), first ).filter( line => line.trim() && !RULE.test( line ) )
    const asking = above.findLast( line => line.includes( `?` ) )
    const heading = review ? above[ 0 ] : asking ? asking.slice( 0, asking.lastIndexOf( `?` ) + 1 ) : above.at( -1 )
    const text = ( heading || `` ).trim()

    // Context: what is being approved (a command, a diff head): the dialog
    // block above the question, up to its solid top border or a blank gap
    const asked_at = asking && !review ? body.lastIndexOf( asking, first ) : first
    const floor = Math.max( tab_row, asked_at - CONTEXT_SCAN, -1 )
    const block = []
    let blanks = 0
    let closed = false
    for( let index = asked_at - 1; index > floor; index-- ) {
        const line = body[ index ]
        if( BORDER.test( line ) ) {
            closed = true
            break
        }
        blanks = line.trim() ? 0 : blanks + 1
        if( blanks >= 3 ) {
            closed = true
            break
        }
        if( !RULE.test( line ) && line.trim() !== text ) block.unshift( line.trimEnd() )
    }
    // Reaching the tab bar closes it too; running out of scan or pane does not
    closed ||= floor === tab_row && tab_row >= 0
    // And whatever the dialog says between the question and its options
    // (Claude's trust prompt explains itself after the `?`)
    if( asking && !review ) {
        const rest = asking.slice( asking.lastIndexOf( `?` ) + 1 ).trim()
        if( rest ) block.push( rest )
        block.push( ...body.slice( asked_at + 1, first ).filter( line => !RULE.test( line ) ).map( line => line.trimEnd() ) )
    }
    const context_lines = block.filter( line => line.trim() )
    const context = context_lines.slice( 0, MAX_CONTEXT ).map( line => short( line, CONTEXT_WIDTH ) )

    // Claude's tab bar: `←  ☐ Database  ☒ Features  ✔ Submit  →`
    const tabs = tab_row < 0 ? [] : [ ...TABS.exec( lines[ tab_row ] )[ 1 ].matchAll( /([☐☒✔])\s+(.+?)(?=\s{2,}[☐☒✔]|$)/g ) ]
        .map( ( [ , mark, label ] ) => ( { label: short( label.trim(), 40 ), done: mark !== `☐`, submit: mark === `✔` } ) )

    return {
        text: short( text, 300 ),
        context,
        // Anything not shown in full: the card points at the terminal
        truncated: context_lines.length > MAX_CONTEXT || context_lines.some( line => line.length > CONTEXT_WIDTH ) || !closed && context_lines.length > 0,
        options: options.map( option => ( { ...option, label: short( option.label, 160 ), description: short( option.description, 300 ) } ) ),
        multi: options.some( option => option.checked !== null ),
        tabs,
        review,
        // Which dialog this is, over the full text: an answer carries it, the monitor checks it
        fingerprint: fingerprint( [ text, ...context_lines, ...options.flatMap( option => [ option.label, option.description ] ) ] ),
    }

}
