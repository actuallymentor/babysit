/**
 * Antigravity screen knowledge: activity, owned pickers, composer drafts and
 * the native `/model <slug>` and `/effort <level>` commands. Strings observed
 * on agy 1.5.26–1.5.28; the shared loops live in src/babysit/activity.js and
 * src/control/terminal.js.
 */
import { pane_tail, unsupported, wait_for } from '../../control/terminal_kit.js'

const RULE = /^\s*─{20,}\s*$/

// agy 1.5.27 fills the empty composer with a grey hint for the current
// permission mode (`Auto mode: … (shift+tab to cycle)`, also Plan, Accept-edits,
// Best-of-N). The pane arrives ANSI-free, so a lone hint row counts as empty
const MODE_HINT = /^[\w-]+ mode: .+\(shift\+tab to cycle\)$/

// The composer's text ('' when empty) or null: `> …` rows between the last two rules
const composer_text = screen => {
    const rows = screen.trimEnd().split( `\n` ).slice( -12 )
    const bottom = rows.findLastIndex( row => RULE.test( row ) )
    if( bottom < 1 ) return null
    const top = rows.slice( 0, bottom ).findLastIndex( row => RULE.test( row ) )
    if( top === -1 ) return null
    const body = rows.slice( top + 1, bottom )
    const first = body[ 0 ]?.match( /^>\s?(.*)$/ )
    if( !first ) return null
    const text = [ first[ 1 ], ...body.slice( 1 ) ].join( `\n` ).trim()
    return MODE_HINT.test( text ) ? `` : text
}

// agy 1.5.28: a message queued mid-turn swaps the `esc to cancel` footer for
// `Press up to edit queued messages` (key name follows keybindings), so the
// shared INTERRUPT scan misses the running turn
const QUEUED_FOOTER = /^\s*Press \S+ to edit queued messages\b/

// Braille spinner frame at column 0 leading the live working row
// (U+2801+: U+2800 is the blank braille cell some TUIs pad with)
const SPINNER = /^[⠁-⣿]\s/

// Rows agy slots between the spinner and the composer: queued messages
// (`▸ … (alt+m to send immediately)`), a `└ Tip: …` line, their indented
// wrap continuations, blank padding
const BELOW_SPINNER = /^\s*(?:▸|└)|^\s|^$/

// The spinner row just above the composer (past queued/tip rows) means a turn runs
const spinning = screen => {
    const rows = screen.slice( -30 )
    const bottom = rows.findLastIndex( row => RULE.test( row ) )
    const top = rows.slice( 0, bottom ).findLastIndex( row => RULE.test( row ) )
    if( top < 1 ) return false
    const above = rows.slice( 0, top ).findLast( row => !BELOW_SPINNER.test( row ) )
    return SPINNER.test( above || `` )
}

// A turn looks live without its `esc to cancel` hint: queue footer in the
// bottom rows, or the spinner row above the composer
const turn_signal = screen => {
    const rows = screen.trimEnd().split( `\n` )
    return rows.slice( -8 ).some( row => QUEUED_FOOTER.test( row ) ) || spinning( rows )
}

// Footer below the composer: `? for shortcuts` when idle (or a custom
// statusLine's text), `esc to cancel` while a turn runs (shared INTERRUPT scan).
// A queued message hides that hint. Spinner/queue footer hand off to pane
// stability (null), never a hard `running`: a live spinner redraws every
// second, while one frozen by an Escape (no Stop hook) must still go idle
const activity = ( { screen } ) => {

    const text = screen.join( `\n` )
    if( turn_signal( text ) ) return null

    return composer_text( text ) === `` ? `idle` : null

}

// The pickers Babysit may open: title plus the native `Keyboard:` footer
const owned_dialog = screen => /(?:^|\n)\s*(?:Switch Model|Set Effort)\s*\n[\s\S]*?Keyboard:/i.test( pane_tail( screen.trimEnd() ) )

const composer_draft = screen => {
    const text = composer_text( screen )
    if( text === null ) return `Antigravity's composer is not visible.`
    if( text ) return `Antigravity has a draft in its composer.`
    return null
}

// Readback must be new, not history: the reply lands just above the composer,
// and either the bottom changed since `before` or the line count grew (a repeat
// of the same command scrolls the old one up, so the bottom alone can match)
const bottom = screen => pane_tail( screen.trimEnd(), 8 )
const count = ( screen, pattern ) => screen.match( new RegExp( pattern.source, `g` ) )?.length || 0
const fresh = ( before, screen, needle ) => {
    const pattern = typeof needle === `string` ? new RegExp( needle.replace( /[.*+?^${}()|[\]\\]/g, `\\$&` ) ) : needle
    return pattern.test( bottom( screen ) ) && ( !pattern.test( bottom( before ) ) || count( screen, pattern ) > count( before, pattern ) )
}

// `<Family> · <effort>` at the footer's right edge (absent under a custom statusLine)
const footer_reads = ( screen, family, effort ) => {
    const footer = screen.trimEnd().split( `\n` ).at( -1 ) || ``
    if( !footer.includes( `·` ) ) return null
    return footer.includes( family ) && ( !effort || new RegExp( `·\\s*${ effort }\\s*$` ).test( footer ) )
}

// Effort labels under the Set Effort slider: `low   medium   high`
const effort_labels = screen => {
    const lines = screen.split( `\n` )
    const title = lines.findLastIndex( line => /^\s*Set Effort\s*$/.test( line ) )
    const row = lines.slice( title + 1 ).find( line => /^\s*(?:low|medium|high|xhigh|max)(?:\s+(?:low|medium|high|xhigh|max))*\s*$/.test( line ) )
    return row ? row.trim().split( /\s+/ ) : []
}

const control = async ( { operation, value, target, capture, send_text, send_keys, timeout_ms, screen_before = `` } ) => {

    if( operation === `model` ) {
        if( !value ) throw unsupported( `Antigravity models come from its catalog (agy models).` )
        if( !target?.name || target.id !== value || !/^[a-zA-Z0-9_.:/[\]-]+$/.test( value ) ) {
            throw new Error( `Antigravity model selection needs a resolved catalog slug.` )
        }
        // `/model <slug>` alone switches; `/model <slug> <prompt>` would run a one-off prompt
        const confirmation = `Model set to ${ target.name }`
        await send_text( `/model ${ value }` )
        const result = await wait_for( capture, screen => fresh( screen_before, screen, confirmation ), timeout_ms )
        const family = target.name.replace( /\s*\([^)]*\)\s*$/, `` )
        if( footer_reads( result, family, target.effort ) === false ) throw new Error( `Antigravity model readback differed from ${ value }.` )
        return { message: `Model selected: ${ value } for this Antigravity session.`, applied: value }
    }

    // Effort: list through the native picker, set through the slash command
    if( !value ) {
        await send_text( `/effort` )
        const picker = await wait_for( capture, screen => /^\s*Set Effort\s*$/m.test( screen ) && effort_labels( screen ).length > 0, timeout_ms )
        const supported = effort_labels( picker )
        // An Escape that lands while the picker is still drawing is dropped: confirm it closed
        const closed = screen => !owned_dialog( screen )
        await send_keys( `Escape` )
        await wait_for( capture, closed, 1_500 ).catch( async () => {
            // Press again only if the picker is still there: a bare Escape cancels a turn
            if( closed( await capture() ) ) return
            await send_keys( `Escape` )
            await wait_for( capture, closed, timeout_ms )
        } )
        return { message: supported.join( `\n` ), supported }
    }

    if( !/^(?:low|medium|high|xhigh|max)$/.test( value ) ) throw unsupported( `Antigravity effort is one of low, medium, high, xhigh, max.` )
    const done = `Effort set to ${ value }`
    const refused = new RegExp( `has no "${ value }" effort \\(available: ([^)]+)\\)` )
    await send_text( `/effort ${ value }` )
    // A refusal left over from an earlier attempt must not answer this one
    const result = await wait_for( capture, screen => fresh( screen_before, screen, done ) || fresh( screen_before, screen, refused ), timeout_ms )
    const available = bottom( result ).match( refused )?.[ 1 ]
    if( available && !fresh( screen_before, result, done ) ) {
        throw unsupported( `${ value } is unavailable for this Antigravity model. Supported: ${ available }.` )
    }
    return { message: `Effort set to ${ value } for this Antigravity session.`, applied: value }

}

export const antigravity_screen = {
    activity,
    owned_dialog,
    composer_draft,
    composer: screen => composer_draft( screen ) === null,
    control,
}

export { composer_text, effort_labels, turn_signal }
