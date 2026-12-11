/**
 * OpenCode screen knowledge: activity, owned dialogs, composer drafts and the
 * native /models picker. The shared loops live in src/babysit/activity.js
 * and src/control/terminal.js.
 */
import { clean, pane_tail, unsupported, wait_for } from '../../control/terminal_kit.js'
import { CUT_MARK } from '../question.js'

/**
 * OpenCode on a wide pane (≈ 200+ columns) draws a sidebar on the right:
 * session title, context, LSP, `~/repo:branch` and `• OpenCode 1.19.6` on
 * the last non-blank row. Its rows interleave with the main view, so the footer and
 * dialogs no longer end their lines. The `• OpenCode x.y` badge after a wide
 * gap names the sidebar column; without the badge nothing is cut (an aligned
 * wide table is not a sidebar). Everything from that column right goes.
 *
 * Main-view text that runs into the column (no gap before it) is cut too, but
 * never silently: the row ends in CUT_MARK, which parse_question reports as
 * `truncated` when it lands inside a dialog.
 * @param {string} screen - ANSI-free pane
 * @returns {string} The main view
 */
const SIDEBAR_BADGE = /\s{3,}(?=•\s*OpenCode\s+\d)/
const SIDEBAR_MIN_COLUMN = 100

// Terminal cells per character: wide CJK, Hangul, fullwidth forms and emoji
// take 2, combining marks and zero-width joiners 0. The sidebar sits at a
// CELL column, so a row with wide text holds fewer characters before it.
const WIDE = /[\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6\u{1f300}-\u{1f64f}\u{1f900}-\u{1f9ff}\u{20000}-\u{3fffd}]/u
const ZERO = /^(?:\p{M}|[\u200b-\u200f\u2060])$/u
const cell_width = char => ZERO.test( char ) ? 0 : WIDE.test( char ) ? 2 : 1
const cells = text => [ ...text ].reduce( ( sum, char ) => sum + cell_width( char ), 0 )

/**
 * Split a row at a cell column: what fits left of it, and the rest. A wide
 * character straddling the column goes right (it is not fully left).
 * @returns {[ string, string ]}
 */
const split_cells = ( line, column ) => {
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

const view = ( screen = `` ) => {

    const lines = String( screen ).split( `\n` )

    // The badge sits on the pane's last non-blank row, far right; a
    // badge-shaped line anywhere above it is transcript text, not the sidebar
    const badge_row = lines.findLast( line => line.trim() ) || ``
    const gap = SIDEBAR_BADGE.exec( badge_row )
    const column = gap && cells( badge_row.slice( 0, gap.index + gap[ 0 ].length ) )
    if( !column || column < SIDEBAR_MIN_COLUMN ) return screen

    return lines.map( line => {

        const [ main, rest ] = split_cells( line, column )
        if( !rest ) return line

        // A sidebar row sits after a gap; text crossing the column was cut
        const overrun = !/\s{2}$/.test( main ) && rest.trim()
        return overrun ? `${ main.trimEnd() }${ CUT_MARK }` : main.trimEnd()

    } ).join( `\n` )

}

// A question or Confirm tab waiting on the person: the `┃` panel's footer
// (`↑↓ select  enter submit  esc dismiss`, `⇆ tab  enter submit  esc dismiss`)
// ends the pane. Blocks typing even where the full parse fails (a review too
// long to read, a dialog the parser does not know yet).
const QUESTION_FOOTER = /^\s{0,3}┃\s.*\benter submit\s+esc dismiss\s*$/
const question_panel = ( screen = `` ) => {
    const rows = screen.split( `\n` ).filter( line => line.replace( /┃/g, `` ).trim() )
    return QUESTION_FOOTER.test( rows.at( -1 ) || `` )
}

// Its idle footer, once the shared interrupt scan found nothing
const activity = ( { footer } ) => /^\s*tab\s+agents\s+ctrl\+p\s+commands\s*$/m.test( footer ) ? `idle` : null

// The model and variant pickers Babysit opens, by title and native footer
const owned_dialog = screen => {
    const tail = pane_tail( screen )
    return /Select model\s+esc[\s\S]*?Connect provider ctrl\+a/i.test( tail )
        || /(?:^|\n)\s*Select variant\s+esc\s*\n/i.test( tail )
}

// Only the empty `Ask anything… "<suggestion>"` placeholder may take a slash
// command or a queued message; a draft that merely starts with "Ask anything" is a draft
const PLACEHOLDER = /^Ask anything(?:\.\.\.|…)(?:\s+"[^"\n]*")?$/
// Row by row (`[ \t]`, never `\s`): a blank row above must not stand in for the gutter
const COMPOSER = /^[ \t]*┃[ \t]*\n[ \t]*┃[ \t]{2}([^\n]+)\n[ \t]*┃[ \t]*\n[ \t]*┃[ \t]{2}(?:Build|Plan) · /m
// Bottom chrome shared by empty, placeholder, single-line and multiline OpenCode composers
const COMPOSER_CAP = /^[ \t]*┃[ \t]{2}(?:Build|Plan) · [^\n]*\n[ \t]*╹▀{10,}/m
const composer_visible = screen => COMPOSER_CAP.test( pane_tail( screen.trimEnd(), 8 ) )
const composer_draft = screen => {
    const composer = screen.match( COMPOSER )?.[ 1 ]?.trim()
    if( composer === undefined ) return `OpenCode's composer is not visible.`
    if( !PLACEHOLDER.test( composer ) ) return `OpenCode has a draft in its composer.`
    return null
}

const opencode_rows = screen => {
    const start = screen.indexOf( `Select model` )
    const end = screen.indexOf( `Connect provider`, start )
    const picker = start < 0 ? `` : screen.slice( start, end < 0 ? undefined : end )
    return picker.split( `\n` ).flatMap( line => {
        const columns = line.trim().split( /\s{2,}/ )
        if( columns.length !== 2 || /Select|Search|Recent|esc/i.test( columns[ 0 ] ) ) return []
        const selected = /^[●❯>]/.test( columns[ 0 ] )
        return [ { name: columns[ 0 ].replace( /^[●❯>]\s*/, `` ), provider: columns[ 1 ], selected } ]
    } )
}

const opencode_picker_search = ( screen, title, value ) => {
    const lines = screen.split( `\n` )
    const index = lines.findIndex( line => line.includes( title ) )
    return index >= 0 && lines.slice( index + 1 ).find( line => line.trim() )?.trim() === value
}

const opencode_footer_matches = ( screen, target, effort ) => {
    if( /Select (?:model|variant)\s+esc/i.test( screen ) ) return false
    const line = screen.split( `\n` ).find( item => item.includes( `Build ·` ) || item.includes( `Plan ·` ) ) || ``
    return line.includes( target.name ) && line.toLowerCase().includes( target.provider_id.toLowerCase() )
        && ( !effort || effort === `default` || line.includes( `· ${ effort }` ) )
}

const opencode_model_footer_matches = ( screen, target ) => {
    if( /Select (?:model|variant)\s+esc/i.test( screen ) ) return false
    const line = screen.split( `\n` ).find( item => item.includes( `Build ·` ) || item.includes( `Plan ·` ) ) || ``
    return line.includes( target.name ) && line.toLowerCase().includes( target.provider_id.toLowerCase() )
}

const control = async ( { operation, value, target, capture, send_text, send_keys, timeout_ms, timing } ) => {

    // Every wait shares one deadline and the (test-overridable) capture cadence
    const until = predicate => wait_for( capture, predicate, timeout_ms, timing?.poll_ms )

    if( operation !== `model` ) throw unsupported( `OpenCode effort uses its managed inference hook.` )
    if( !value ) throw unsupported( `OpenCode model listing comes from the active provider catalog.` )
    if( !target?.name ) throw new Error( `OpenCode model selection needs a resolved catalog target.` )

    await send_text( `/models` )
    await until( screen => /Select model\s+esc/i.test( screen ) )
    await send_keys( `-l`, target.name )
    const picker = await until( screen => opencode_picker_search( screen, `Select model`, target.name ) )
    const rows = opencode_rows( picker )
    const [ first ] = rows
    if( !first || first.name !== target.name || clean( first.provider ) !== clean( target.provider_id ) ) {
        throw unsupported( `OpenCode model '${ target.id }' was not the first exact picker result (${ first?.name || `none` } / ${ first?.provider || `none` }).` )
    }
    await send_keys( `Enter` )
    const { effort } = target
    const next = await until( screen => /Select variant\s+esc/i.test( screen ) || opencode_model_footer_matches( screen, target ) )
    if( /Select variant\s+esc/i.test( next ) ) {
        if( effort && effort !== `default` && target.efforts?.includes( effort ) ) {
            await send_keys( `-l`, effort )
            const filtered = await until( screen => opencode_picker_search( screen, `Select variant`, effort ) )
            const lines = filtered.split( `\n` ).map( line => line.trim() )
            const options = lines.filter( line => [ `Default`, ...target.efforts ].includes( line ) )
            if( options[ 0 ] !== effort ) throw new Error( `OpenCode variant '${ effort }' was not the first exact picker result.` )
            await send_keys( `Enter` )
        } else await send_keys( `Escape` )
    }
    const result = await until( screen => opencode_model_footer_matches( screen, target ) )
    if( !opencode_footer_matches( result, target, effort ) ) {
        throw unsupported( `OpenCode kept ${ target.name } but did not select its ${ effort } variant. Choose another model first, then retry.` )
    }
    // The variant is the effort now: the one picked, else the model's default
    const variant = effort && effort !== `default` && target.efforts?.includes( effort ) ? effort : `default`
    return {
        message: `Model selected: ${ target.id }${ variant !== `default` ? ` (${ effort })` : `` }. It applies to the next OpenCode request.${ target.notice ? ` ${ target.notice }` : `` }`,
        applied: target.id,
        changed: { effort: variant },
    }
}

export const opencode_screen = {
    view,
    activity,
    owned_dialog,
    question_panel,
    composer_draft,
    // Only the empty placeholder counts as a composer ready for input
    composer: screen => composer_draft( screen ) === null,
    composer_visible,
    control,
}
