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

// Rows that open a text field instead of answering
const FREE_TEXT = /^(?:type something|type your own answer|none of the above|chat about this|other)\b/i

const MAX_OPTIONS = 9
const MAX_CONTEXT = 6
const TAIL_ROWS = 45

const short = ( value, max ) => value.length > max ? `${ value.slice( 0, max - 1 ) }…` : value

/**
 * @param {string} screen - ANSI-free pane
 * @returns {{ text: string, context: string[], truncated: boolean, options: Object[], multi: boolean, tabs: Object[], review: boolean }|null}
 */
export const parse_question = ( screen = `` ) => {

    // OpenCode draws its panel behind a `┃` gutter
    const lines = String( screen ).split( `\n` ).slice( -TAIL_ROWS ).map( line => line.replace( GUTTER, `` ).trimEnd() )
    while( lines.length && !lines.at( -1 ).trim() ) lines.pop()
    if( !lines.length ) return null

    // Bottom anchor: a footer, or Claude's review tab (tab bar, options last)
    const tab_row = lines.findLastIndex( line => TABS.test( line ) && /[☐☒✔]/.test( line ) )
    const footer = FOOTER.test( lines.at( -1 ) )
    const review = !footer && tab_row >= 0 && OPTION.test( lines.at( -1 ) )
    if( !footer && !review ) return null
    const body = footer ? lines.slice( 0, -1 ) : lines

    // The lowest run 1, 2, … that reaches the bottom; text between rows = descriptions
    const first = body.findLastIndex( line => OPTION.exec( line )?.[ 2 ] === `1` )
    if( first < 0 ) return null

    const options = []
    for( const line of body.slice( first ) ) {
        const match = OPTION.exec( line )
        if( match && Number( match[ 2 ] ) === options.length + 1 ) {
            const raw = match[ 3 ]
            const box = CHECKBOX.exec( raw )
            const label = raw.replace( CHECKBOX, `` ).trim()
            options.push( {
                key: match[ 2 ],
                label: short( label, 160 ),
                description: ``,
                cursor: Boolean( match[ 1 ] ),
                checked: box ? box[ 1 ].trim() !== `` : null,
                free_text: FREE_TEXT.test( label ),
            } )
            continue
        }
        if( match ) return null
        // Claude's unnumbered multi-choice `Submit` / `Next` row
        if( !line.trim() || RULE.test( line ) || /^\s*(?:Submit|Next)\s*$/.test( line ) ) continue

        // Codex prints the description on the option row after a wide gap
        const option = options.at( -1 )
        option.description = short( [ option.description, line.trim() ].filter( Boolean ).join( ` ` ), 300 )
    }
    if( options.length < 2 || options.length > MAX_OPTIONS ) return null

    // Codex: `1. Postgres (relational)   Use a server-based database.`
    for( const option of options ) {
        const [ label, ...rest ] = option.label.split( /\s{2,}/ )
        if( rest.length ) Object.assign( option, { label, description: short( [ rest.join( ` ` ), option.description ].filter( Boolean ).join( ` ` ), 300 ) } )
        // Claude ends its free-text row with a period: `Type something.`
        option.label = option.label.replace( /\.$/, `` )
    }

    // Question: the nearest line above asking something, else the nearest line
    const above = body.slice( Math.max( tab_row + 1, first - 8 ), first ).filter( line => line.trim() && !RULE.test( line ) )
    const asking = above.findLast( line => line.includes( `?` ) )
    const heading = review ? above[ 0 ] : asking ? asking.slice( 0, asking.lastIndexOf( `?` ) + 1 ) : above.at( -1 )
    const text = ( heading || `` ).trim()

    // Context: what is being approved (a command, a diff head): the dialog
    // block above the question, up to its solid top border or a blank gap
    const asked_at = asking && !review ? body.lastIndexOf( asking, first ) : first
    const block = []
    let blanks = 0
    for( let index = asked_at - 1; index > Math.max( tab_row, asked_at - 20 ); index-- ) {
        const line = body[ index ]
        if( BORDER.test( line ) ) break
        blanks = line.trim() ? 0 : blanks + 1
        if( blanks >= 3 ) break
        if( !RULE.test( line ) && line.trim() !== text ) block.unshift( line )
    }
    const context_lines = block.filter( line => line.trim() )
    const context = context_lines.slice( -MAX_CONTEXT ).map( line => short( line.trimEnd(), 200 ) )

    // Claude's tab bar: `←  ☐ Database  ☒ Features  ✔ Submit  →`
    const tabs = tab_row < 0 ? [] : [ ...TABS.exec( lines[ tab_row ] )[ 1 ].matchAll( /([☐☒✔])\s+(.+?)(?=\s{2,}[☐☒✔]|$)/g ) ]
        .map( ( [ , mark, label ] ) => ( { label: short( label.trim(), 40 ), done: mark !== `☐`, submit: mark === `✔` } ) )

    return {
        text: short( text, 300 ),
        context,
        // More context than shown: the card points at the terminal
        truncated: context_lines.length > MAX_CONTEXT,
        options,
        multi: options.some( option => option.checked !== null ),
        tabs,
        review,
    }

}
