/**
 * Read a numbered-choice question off the bottom of an agent pane.
 *
 * One shape covers Claude (AskUserQuestion, permission and limit prompts),
 * Codex (request_user_input, trust) and OpenCode (question tool):
 *
 *     ←  ☐ Database  ✔ Submit  →             ← tab bar (Claude), `Question 1/2` (Codex), `A   B   Confirm` (OpenCode)
 *     Which database should we use?        ← question (the `?` paragraph, wrapped lines joined)
 *     ❯ 1. Postgres                         ← option, cursor required outside OpenCode's `┃` panel
 *          Relational, mature               ← description
 *       2. SQLite
 *     Enter to select · Esc to cancel       ← dialog footer (action or standalone `Esc to …`)
 *
 * Every agent answers a pressed digit directly (single choice submits, multi
 * choice toggles), so the web offers options as buttons. Each option carries
 * the exact `keys` that answer it: Claude's preview questions (a box drawn
 * beside the options) only move the cursor on a digit, so those add Enter.
 * Review screens have their own shapes: Claude's review tab has no footer
 * (its tab bar stands in); OpenCode's Confirm tab has no numbered rows.
 *
 * OpenCode-only shapes (its plain tab row, its Confirm tab, its `┃` panel and
 * free-text field) apply only when the caller names the agent `opencode`.
 *
 * Panes arrive through the agent's `screen.view` first (agents/screen_view.js,
 * at capture), so OpenCode's wide-pane sidebar is already gone here; a row the
 * cut shortened ends in CUT_MARK and makes the parse `truncated`.
 */

const OPTION = /^\s*(?:([❯›>●])\s*)?([1-9])\.\s+(.+?)\s*$/
const CHECKBOX = /^\[([ ✔✓x×])\]\s*/i
// Standalone Escape-only dialog footer (Claude permission/generic menus):
// capitalized and line-start anchored so Antigravity's lowercase `esc to cancel`
// running-turn status bar and Claude's mid-line `… · esc to cancel` notice never match.
export const STANDALONE_ESC_FOOTER = /^\s*Esc to (?:cancel|exit|go back)(?:\s*·.*)?$/
// Dialog footers name a choice action (`enter …`, `↑↓ select`) or a standalone `Esc to …` footer.
const FOOTER = /(?:\benter\b.*\b(?:select|submit|confirm|continue|toggle)\b|↑↓\s+select)/i
// Claude 2.1.341+ lowercases its footer into `·`-joined key hints
// (`tab to amend · ctrl+x r to report unwanted prompt · esc to cancel`). Every
// segment must be a key hint, so `Continuing automatically at 2:57pm · esc to cancel`
// and Antigravity's `esc to cancel   auto · Gemini …` status bar never match
// (2.1.346 writes its arrows `↑/↓`, `←/→` and drops `enter` from multi-select footers)
//
// A hint is a grammar, not a list of known hints: a chord, then an optional
// repeat (`twice`, `3 times`), then `to <action>`. Claude keeps adding hints
// (`ctrl+x r`, `ctrl+x ctrl+k twice`); new chord sequences parse without a code change.
//
// A strong hint STARTS with a named or modified key; bare characters only continue
// a chord (`ctrl+x r`). A weak hint is one bare character (`n to add notes`):
// fine beside a strong hint, never alone. So prose never parses:
// `Continuing automatically at 2:57pm`, `1 to 5 minutes`, `A to Z` lack a strong hint
const MODIFIED = `(?:(?:ctrl|shift|alt|opt|option|meta|cmd)\\+)+(?:/|[^\\s/]+)`
const NAMED = `(?:esc|enter|tab|space|[↑↓←→]+)`
const LEAD = `(?:${ MODIFIED }|${ NAMED })(?:/(?:${ MODIFIED }|${ NAMED }))*`
const FOLLOW = `(?:${ LEAD }|[^\\s/])`
const REPEAT = `(?:twice|again|\\d+ times)`
const TAIL = `(?:\\s+${ FOLLOW })*(?:\\s+${ REPEAT })?\\s+to\\s+\\S`
const KEY_HINT = new RegExp( `^${ LEAD }${ TAIL }`, `i` )
const WEAK_HINT = /^[a-z0-9?]\s+to\s+\S/i
const ESC_LAST = /^esc to (?:cancel|exit|go back)$/i

/**
 * Whether a line is a dialog's Escape footer: standalone `Esc to …`, or a row
 * of key hints ending in `esc to …`.
 * @param {string} [line]
 * @returns {boolean}
 */
export const is_esc_footer = ( line = `` ) => {
    if( STANDALONE_ESC_FOOTER.test( line ) ) return true
    const segments = line.trim().split( /\s+·\s+/ )
    const hints = segments.slice( 0, -1 )
    if( !hints.length || !ESC_LAST.test( segments.at( -1 ) ) ) return false
    return hints.some( hint => KEY_HINT.test( hint ) ) && hints.every( hint => KEY_HINT.test( hint ) || WEAK_HINT.test( hint ) )
}

const is_dialog_footer = line => FOOTER.test( line ) || is_esc_footer( line )
const RULE = /^[\s─━╌▔▁-]+$/
// A dialog's solid top edge (Claude `────`, its tmux hint bar `▔▔▔ … ▔`); dashed `╌` rules sit inside
const BORDER = /^\s*[─━▔▁]{3}/
// OpenCode's panel gutter `┃`, Claude's quote bar `│` on a long question; never a box further right
const GUTTER = /^\s{0,3}[┃│]\s?/
const PANEL = /^\s{0,3}┃/
const BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g

// What a screen view leaves where it cut text off a row (OpenCode's sidebar cut)
export const CUT_MARK = `⋯`

// Where a dialog says which question it is on
const TABS = /^\s*←\s+(.+?)\s+→\s*$/
const MARKS = /[☐☒✔]/
// Claude's lone header above a single question: ` ☐ Color`
const HEADER = /^\s{0,2}([☐☒✔])\s+(\S.*)$/
// Claude 2.1.346+: `Ask  Database ✔   Color   Submit` (the active tab is only
// reverse video) and, for one question, `Ask · Color`. Both sit directly under
// the dialog's top border: anywhere else they are transcript or command text
const ASK_TABS = /^\s{0,2}Ask\s{2,}(\S(?:.*\S)?)\s{2,}Submit(?: ✔)?$/
const ASK_HEADER = /^\s{0,2}Ask · (\S.*)$/
const DONE = /\s+✔$/
const ask_tab = label => ( { label: label.replace( DONE, `` ), done: DONE.test( label ), submit: false } )
// Claude 2.1.346's Submit tab keeps a footer: exactly these two options
const SUBMIT_TAB = [ `Submit answers`, `Cancel` ]
const REVIEW_HEADING = `Review your answers`

/**
 * Whether a row titles an AskUserQuestion dialog (any Claude version): its
 * tab bar or lone header. YOLO never answers those, they are the person's.
 * @param {string} [line]
 * @returns {boolean}
 */
export const is_question_title = ( line = `` ) => ASK_TABS.test( line ) || ASK_HEADER.test( line )
    || TABS.test( line ) && MARKS.test( line ) || HEADER.test( line )
// OpenCode's plain tab row: `Color   Toppings   Confirm`
const OPENCODE_TABS = /^\s*(\S.*?)\s{2,}Confirm$/
// Codex: `Question 1/2 (2 unanswered)`
const PROGRESS = /^\s*(Question \d+\/\d+)\b/

// Claude focused its text field (the footer offers the editor): digits now type into it
const EDITING = /\bctrl\+g to edit\b/i
const OPENCODE_FIELD = /^type your own answer$/i
// Claude's preview box opens on the first option row, right of the labels
const BOX = /\s{3}┌─/
// OpenCode's Confirm tab submits on Enter
const SUBMIT = /\benter submit\b/i

// Unnumbered rows inside the options: Claude's multi-choice `Submit`/`Next`,
// and around a preview its `Chat about this` and `Notes: press n …`. A cursor
// can rest on one of these while the dialog is live.
const AUX = /^\s*(?:([❯›>●])\s*)?(?:Submit|Next|Chat about this|Notes: .*)$/

// Rows that open a text field instead of answering (Codex's `None of the
// above` is not one: its digit submits it, notes are optional)
const FREE_TEXT = /^(?:type something(?: else)?|type your own answer|chat about this|other(?:\s*\(.*\))?)$/i
const RECOMMENDED = /\s*\(Recommended\)$/i

const MAX_OPTIONS = 9
const MAX_CONTEXT = 8
const CONTEXT_WIDTH = 200
const CONTEXT_SCAN = 20
const TAIL_ROWS = 45
// A wrapped question line runs near the pane width; short lines above are context
const WRAPPED_MIN = 40
const QUESTION_LINES = 4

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
const indent = line => line.length - line.trimStart().length

/**
 * The nearest "which question" row above `before`: its index, kind and tabs.
 * @param {string[]} body
 * @param {number} before - Row index to look above
 * @param {boolean} [opencode=false] - OpenCode's plain tab row counts (only OpenCode draws one)
 * @param {number} [scan=CONTEXT_SCAN] - Rows to look up
 * @returns {{ at: number, kind: string|null, tabs: Object[], progress: string }}
 */
const bar_above = ( body, before, opencode = false, scan = CONTEXT_SCAN ) => {

    for( let at = before - 1; at >= Math.max( 0, before - scan ); at-- ) {
        const line = body[ at ]
        if( BORDER.test( line ) ) break

        // Claude: `←  ☐ Database  ☒ Features  ✔ Submit  →`
        const arrows = TABS.exec( line )
        if( arrows && MARKS.test( line ) ) {
            const tabs = [ ...arrows[ 1 ].matchAll( /([☐☒✔])\s+(.+?)(?=\s{2,}[☐☒✔]|$)/g ) ]
                .map( ( [ , mark, label ] ) => ( { label: label.trim(), done: mark !== `☐`, submit: mark === `✔` } ) )
            return { at, kind: `claude`, tabs, progress: `` }
        }

        // Claude 2.1.346+: `Ask  A ✔   B   Submit` / `Ask · A`, only right under the top border
        const under_border = !opencode && BORDER.test( body[ at - 1 ] ?? `` )
        const asked = under_border && ASK_TABS.exec( line )
        if( asked ) {
            const tabs = asked[ 1 ].split( /\s{2,}/ ).map( ask_tab )
            return { at, kind: `claude`, tabs: [ ...tabs, { label: `Submit`, done: true, submit: true } ], progress: `` }
        }
        const lone = under_border && ASK_HEADER.exec( line )
        if( lone ) return { at, kind: `claude_lone`, tabs: [ ask_tab( lone[ 1 ] ) ], progress: `` }

        // Claude, one question: ` ☐ Color` is its header, not context
        const header = HEADER.exec( line )
        if( header ) return { at, kind: `header`, tabs: [ { label: header[ 2 ].trim(), done: header[ 1 ] !== `☐`, submit: false } ], progress: `` }

        // OpenCode: plain labels ending in `Confirm`; which one is active is only color
        if( opencode && OPENCODE_TABS.test( line ) ) {
            const tabs = line.trim().split( /\s{2,}/ ).map( label => ( { label, done: false, submit: label === `Confirm` } ) )
            return { at, kind: `opencode`, tabs, progress: `` }
        }

        // Codex: `Question 1/2 (2 unanswered)`
        const progress = PROGRESS.exec( line )
        if( progress ) return { at, kind: `codex`, tabs: [], progress: progress[ 1 ] }
    }

    return { at: -1, kind: null, tabs: [], progress: `` }

}

/**
 * OpenCode's open free-text field. Under the last option, `Type your own
 * answer`, the textarea (1 to OPENCODE_FIELD_ROWS rows from the label column
 * on: placeholder, a draft, a wrapped draft, a draft that starts with or is
 * only spaces), then the panel's one blank gap row above the footer:
 *
 *     4. Type your own answer        ← closed: the gap row follows directly
 *        my draft, wrapped over      ← open: field rows …
 *        two rows
 *                                    ← … then the gap
 *
 * A saved answer under a CLOSED field reads the same, but OpenCode marks the
 * picked custom answer (` ✓` after the label, `[✓]` in a multi-select): not a field.
 * @param {Object} option - The last option, with its raw `rows`
 * @returns {boolean}
 */
const OPENCODE_FIELD_ROWS = 6
const opencode_field = option => {
    if( !option || !OPENCODE_FIELD.test( option.label ) || option.checked === true ) return false
    const field = option.rows.slice( 0, -1 )
    const gap = option.rows.at( -1 )
    return field.length >= 1 && field.length <= OPENCODE_FIELD_ROWS && gap !== undefined && !gap.trim()
        && field.every( line => !line.trim() || indent( line ) >= option.label_column )
}

/**
 * How a dialog is answered, for its fingerprint: a stale answer from a preview
 * (digit + Enter) or review card must never validate against a plain dialog
 * with the same wording, nor the other way round.
 * @param {Object[]} options - With their `keys`
 * @param {Object} flags - `preview`, `review`, `editing`, `next`
 * @returns {string[]}
 */
const answer_semantics = ( options, { preview = false, review = false, editing = false, next = [] } ) => [
    preview ? `preview` : ``,
    review ? `review` : ``,
    editing ? `editing` : ``,
    `next:${ next.join( `+` ) }`,
    ...options.map( option => `keys:${ option.keys.join( `+` ) }` ),
]

// The keys that move a multi-select on: Claude walks its tabs with →, OpenCode with Tab.
// Claude 2.1.346's lone question (`Ask · X`) has no Submit tab: → lands on its Submit row
const NEXT_KEYS = { claude: [ `right` ], claude_lone: [ `right`, `enter` ], opencode: [ `tab` ] }

/**
 * OpenCode's Confirm tab: `Review`, one `Header: answer` line per question,
 * `enter submit` in the footer and no numbered rows. Enter submits, Escape dismisses.
 * @returns {Object|null} parse_question result
 */
const opencode_review = ( body, footer_line ) => {

    if( !SUBMIT.test( footer_line ) ) return null
    // `body` is OpenCode's panel already: its tab row may sit any distance up (a long review)
    const bar = bar_above( body, body.length, true, body.length )
    if( bar.kind !== `opencode` ) return null

    const rows = body.slice( bar.at + 1 ).map( line => line.trimEnd() ).filter( line => line.trim() )
    if( rows[ 0 ]?.trim() !== `Review` ) return null
    const context = rows.slice( 1 ).map( line => line.trim() )

    const options = [
        { key: `1`, label: `Submit answers`, description: ``, cursor: false, checked: null, free_text: false, recommended: false, keys: [ `enter` ] },
        { key: `2`, label: `Dismiss`, description: `Cancels every answer`, cursor: false, checked: null, free_text: false, recommended: false, keys: [ `esc` ] },
    ]
    const tabs = bar.tabs.map( tab => ( { ...tab, label: short( tab.label, 40 ) } ) )

    return {
        text: `Review`,
        context: context.slice( 0, MAX_CONTEXT ).map( line => short( line, CONTEXT_WIDTH ) ),
        truncated: context.length > MAX_CONTEXT || context.some( line => line.length > CONTEXT_WIDTH ) || context.some( line => line.endsWith( CUT_MARK ) ),
        options,
        multi: false,
        tabs,
        review: true,
        editing: false,
        preview: false,
        next: [],
        fingerprint: fingerprint( [ `opencode-review`, ...context, ...bar.tabs.map( tab => tab.label ), ...answer_semantics( options, { review: true } ) ] ),
    }

}

/**
 * @param {string} screen - ANSI-free pane (through the agent's screen.view)
 * @param {string|Object} [agent] - Agent name or adapter; OpenCode's own shapes need `opencode`
 * @returns {{ text: string, context: string[], truncated: boolean, options: Object[], multi: boolean, tabs: Object[], review: boolean, editing: boolean, preview: boolean, next: string[]|null, fingerprint: string }|null}
 */
export const parse_question = ( screen = ``, agent = null ) => {

    const opencode = ( typeof agent === `string` ? agent : agent?.name ) === `opencode`

    // Gutters go; bidi controls become visible: a command must read in its real order
    const raw = String( screen ).split( `\n` ).slice( -TAIL_ROWS )
    const lines = raw.map( line => line.replace( GUTTER, `` ).replace( BIDI, `�` ).trimEnd() )
    while( lines.length && !lines.at( -1 ).trim() ) lines.pop()

    if( !lines.length ) return null

    // OpenCode's dialog is the unbroken `┃` panel that holds its footer: the
    // transcript above it (earlier answers, the prompt, a numbered list) is
    // never options, question or context, so everything above the panel goes
    const panel = opencode && PANEL.test( raw[ lines.length - 1 ] || `` )
    if( panel ) {
        let panel_top = lines.length - 1
        while( panel_top > 0 && PANEL.test( raw[ panel_top - 1 ] ) ) panel_top--
        lines.splice( 0, panel_top )
    }

    // Bottom anchor: a footer, or Claude's review tab (tab bar, options last)
    const footer_line = lines.at( -1 )
    const footer = is_dialog_footer( footer_line )
    const claude_bar = lines.findLastIndex( line => TABS.test( line ) && MARKS.test( line ) )
    const footerless_review = !footer && claude_bar >= 0 && OPTION.test( footer_line )
    if( !footer && !footerless_review ) return null
    let editing = footer && EDITING.test( footer_line )
    let body = footer ? lines.slice( 0, -1 ) : lines

    // The options: the run 1, 2, … that reaches the bottom, in one column. A
    // description may hold its own indented list; the outermost column wins.
    const column = line => OPTION.test( line ) ? line.length - line.replace( /^\s*(?:[❯›>●]\s*)?/, `` ).length : -1
    const columns = [ ...new Set( body.map( column ).filter( value => value >= 0 ) ) ].sort( ( a, b ) => a - b )
    const read_run = at => {
        const first = body.findLastIndex( line => column( line ) === at && OPTION.exec( line )[ 2 ] === `1` )
        if( first < 0 ) return null
        const options = []
        const option_rows = []
        let aux_cursor = false
        let after_rule = false
        let box_column = -1
        for( const [ offset, raw_line ] of body.slice( first ).entries() ) {
            // Once a preview box opens on an option row, everything from its column right
            // belongs to the box (never option text, AUX matching, or indent boundaries)
            const line = box_column >= 0 ? raw_line.slice( 0, box_column ).trimEnd() : raw_line
            const match = column( line ) === at && OPTION.exec( line )
            if( match && Number( match[ 2 ] ) === options.length + 1 ) {
                if( box_column < 0 && BOX.test( line ) ) box_column = line.search( BOX ) + 3
                const clean_line = box_column >= 0 ? line.slice( 0, box_column ).trimEnd() : line
                const clean_match = OPTION.exec( clean_line )
                if( !clean_match ) return null
                option_rows.push( first + offset )
                after_rule = false
                const [ , cursor_glyph, key, raw_label ] = clean_match
                const box = CHECKBOX.exec( raw_label )
                options.push( {
                    key,
                    label: raw_label.replace( CHECKBOX, `` ).trim(),
                    description: ``,
                    cursor: Boolean( cursor_glyph ),
                    checked: box ? box[ 1 ].trim() !== `` : null,
                    // Where the label starts, and every row below it (blanks too): the field shape
                    label_column: clean_line.length - clean_line.replace( /^\s*(?:[❯›>●]\s*)?[1-9]\.\s+/, `` ).length,
                    rows: [],
                } )
                continue
            }
            if( match ) return null
            options.at( -1 ).rows.push( line )
            if( !line.trim() ) continue
            if( RULE.test( line ) ) {
                // Only TUI box-drawing dividers end an option description; ASCII `---` in text does not
                if( BORDER.test( line ) ) after_rule = true
                continue
            }
            const aux = AUX.exec( line )
            if( aux ) {
                aux_cursor ||= Boolean( aux[ 1 ] )
                continue
            }
            // Outside OpenCode's bounded `┃` panel, a real option description sits
            // indented past the option number and never follows a horizontal rule;
            // anything else means this list ended earlier in the transcript.
            if( !panel && ( after_rule || indent( line ) <= at ) ) return null

            const option = options.at( -1 )
            option.description = [ option.description, line.trim() ].filter( Boolean ).join( ` ` )
        }
        // Only OpenCode's `┃` panel omits a selection cursor (ANSI highlight only).
        // Elsewhere, a numbered list without any cursor is transcript prose, not a dialog.
        const has_cursor = options.some( option => option.cursor ) || aux_cursor
        if( !panel && !has_cursor ) return null
        return options.length >= 2 ? { at, first, options, option_rows, preview: box_column >= 0 } : null
    }
    let run = null
    for( const at of columns ) {
        run = read_run( at )
        if( run ) break
    }
    if( !run ) return footer && opencode ? opencode_review( body, footer_line ) : null

    const { first, options, preview } = run
    if( options.length < 2 || options.length > MAX_OPTIONS ) return null

    // OpenCode opens its text field right under `Type your own answer`, from
    // its label column, last before the footer: from then on digits type into it
    editing ||= opencode && opencode_field( options.at( -1 ) )

    for( const option of options ) {
        // Codex prints the description on the option row after a wide gap
        const [ label, ...rest ] = option.label.split( /\s{2,}/ )
        if( rest.length ) Object.assign( option, { label, description: [ rest.join( ` ` ), option.description ].filter( Boolean ).join( ` ` ) } )
        // Claude ends its free-text row with a period: `Type something.` (only that row: `Use v2.` keeps it)
        option.label = option.label.replace( /^(type something(?: else)?)\.$/i, `$1` )
        option.recommended = RECOMMENDED.test( option.label )
        option.label = option.label.replace( RECOMMENDED, `` )
        // While editing, the focused row holds the person's draft, whatever it reads
        option.free_text = FREE_TEXT.test( option.label ) || editing && option.cursor
        option.keys = preview ? [ option.key, `enter` ] : [ option.key ]
    }

    // Claude 2.1.346's Submit tab keeps the footer: its answers (any number of
    // rows) sit between the tab bar and exactly `Submit answers` / `Cancel`
    const submit_shape = footer && options.map( option => option.label ).join( `\n` ) === SUBMIT_TAB.join( `\n` )

    // Which question this is: a tab bar, a lone header, Codex's progress row
    const bar = bar_above( body, first, opencode, submit_shape ? body.length : CONTEXT_SCAN )
    const submit_tab = submit_shape && bar.kind === `claude`
    const review = footerless_review || submit_tab

    // Question: the nearest line above asking something, else the nearest line
    const above = body.slice( Math.max( bar.at + 1, first - 8 ), first ).filter( line => line.trim() && !RULE.test( line ) )
    const asking = above.findLast( line => line.includes( `?` ) )
    const asked_at = asking && !review ? body.lastIndexOf( asking, first ) : first

    // A question wrapped over several rows: join the paragraph that ends at the `?`.
    // Only on plain question screens (a tab bar, header, `Question N/M`, OpenCode's
    // panel): on a permission dialog the row above the `?` is the command, context.
    const plain = bar.kind !== null || panel
    let start = asked_at
    if( asking && !review && plain ) {
        const fits = line => line?.trim() && !RULE.test( line ) && !BORDER.test( line ) && !line.includes( `?` )
            && indent( line ) === indent( asking ) && line.trim().length >= WRAPPED_MIN
        while( start - 1 > bar.at && asked_at - start < QUESTION_LINES - 1 && fits( body[ start - 1 ] ) ) start--
    }
    const heading = submit_tab ? REVIEW_HEADING : review ? above[ 0 ]
        : asking ? [ ...body.slice( start, asked_at ).map( line => line.trim() ), asking.slice( 0, asking.lastIndexOf( `?` ) + 1 ).trim() ].join( ` ` )
            : above.at( -1 )
    const text = ( heading || `` ).trim()

    // Context: what is being approved (a command, a diff head): the dialog
    // block above the question, up to its solid top border, a blank gap, the
    // bar, or the top of OpenCode's panel (already the top of `body`)
    const top = bar.at
    const floor = Math.max( top, start - CONTEXT_SCAN, -1 )
    const block = []
    let blanks = 0
    let closed = false
    for( let index = start - 1; index > floor; index-- ) {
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
    // Reaching the bar or the panel's top closes it too; running out of scan or pane does not
    closed ||= floor === top && ( top >= 0 || panel )
    // And whatever the dialog says between the question and its options
    // (Claude's trust prompt explains itself after the `?`)
    if( asking && !review ) {
        const rest = asking.slice( asking.lastIndexOf( `?` ) + 1 ).trim()
        if( rest ) block.push( rest )
        block.push( ...body.slice( asked_at + 1, first ).filter( line => !RULE.test( line ) ).map( line => line.trimEnd() ) )
    }
    const context_lines = block.filter( line => line.trim() )
    const context = context_lines.slice( 0, MAX_CONTEXT ).map( line => short( line, CONTEXT_WIDTH ) )

    const multi = options.some( option => option.checked !== null )
    // How a multi-select moves on to the next tab (Submit included); `[]`:
    // no known key (Codex, single choice). The web falls back only when absent.
    const next = multi ? NEXT_KEYS[ bar.kind ] || [] : []

    // A screen view cut text off a dialog row (OpenCode's sidebar): never silently.
    // The dialog is its context, the question down to the options, and the footer.
    const cut = [ ...context_lines, ...body.slice( start ), footer_line ].some( line => line.endsWith( CUT_MARK ) )

    return {
        text: short( text, 300 ),
        context,
        // Anything not shown in full: the card points at the terminal
        truncated: cut || context_lines.length > MAX_CONTEXT || context_lines.some( line => line.length > CONTEXT_WIDTH ) || !closed && context_lines.length > 0,
        options: options.map( ( { label_column, rows, ...option } ) => ( { ...option, label: short( option.label, 160 ), description: short( option.description, 300 ) } ) ),
        multi,
        tabs: bar.tabs.map( tab => ( { ...tab, label: short( tab.label, 40 ) } ) ),
        review,
        // Digits would type into the focused text field: answer in the terminal
        editing,
        preview,
        next,
        // Which dialog this is, over its full text and how it is answered: an answer
        // carries it, the monitor checks it. Checkmarks and the cursor stay out
        // (a toggle is an answer landing, not a new dialog).
        fingerprint: fingerprint( [
            text,
            ...context_lines,
            ...options.flatMap( option => [ option.label, option.description ] ),
            ...bar.tabs.map( tab => tab.label ),
            bar.progress,
            ...answer_semantics( options, { preview, review, editing, next } ),
        ] ),
    }

}
