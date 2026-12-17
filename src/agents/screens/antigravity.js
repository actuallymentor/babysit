/**
 * Antigravity screen knowledge: activity, owned pickers, composer drafts and
 * the native `/model <slug>` and `/effort <level>` commands. Strings observed
 * on agy 1.5.26–1.5.32; the shared loops live in src/babysit/activity.js and
 * src/control/terminal.js.
 */
import { pane_tail, unsupported, wait_for } from '../../control/terminal_kit.js'

const RULE = /^\s*─{20,}\s*$/

// agy 1.5.27 fills the empty composer with a grey hint for the current
// permission mode (`Auto mode: … (shift+tab to cycle)`, also Plan, Accept-edits,
// Best-of-N). The pane arrives ANSI-free, so a lone hint row counts as empty
const MODE_HINT = /^[\w-]+ mode: .+\(shift\+tab to cycle\)$/

// The composer box: the lowest pair of rules whose body opens with `>`.
// Not simply the last two rules: a background task panel (`● … running`,
// agy 1.5.29) draws its own ruled box between the composer and the footer
const composer_box = rows => {
    const rules = rows.flatMap( ( row, index ) => RULE.test( row ) ? [ index ] : [] )
    for( let i = rules.length - 1; i > 0; i-- ) {
        const [ top, bottom ] = [ rules[ i - 1 ], rules[ i ] ]
        if( /^>/.test( rows[ top + 1 ] || `` ) && top + 1 < bottom ) return { top, bottom }
    }
    return null
}

// Panel rows below the composer: shell tasks (`● [12:26:56] sleep 45 … running`)
// and subagents (`● Agent(self: X) · Gemini 4 Neon  Working · 15m25s`)
const TASK_ROW = /^\s*●\s/

// Pane tail wide enough for a draft, a tall task panel and the footer
const tail_rows = screen => screen.trimEnd().split( `\n` ).slice( -40 )

/**
 * One parse of the pane tail: the composer box, the panel rows between it and
 * the last rule, and the footer rows after that rule. Bottom-anchored means
 * only panel rows, rules or blanks under the composer, then at most 2 footer
 * rows: a dialog opened under an earlier `> …` user turn fails this.
 */
const layout = screen => {
    const rows = tail_rows( screen )
    const box = composer_box( rows )
    if( !box ) return null
    const last_rule = rows.findLastIndex( row => RULE.test( row ) )
    const panel = rows.slice( box.bottom + 1, last_rule )
    const footer = rows.slice( last_rule + 1 )
    const anchored = footer.length <= 2 && panel.every( row => RULE.test( row ) || TASK_ROW.test( row ) || !row.trim() )
    return { rows, box, panel, footer, anchored }
}

// The composer's text ('' when empty) or null when no composer is visible
const read_composer = view => {
    if( !view?.anchored ) return null
    const [ first, ...rest ] = view.rows.slice( view.box.top + 1, view.box.bottom )
    const text = [ first.replace( /^>\s?/, `` ), ...rest ].join( `\n` ).trim()
    return MODE_HINT.test( text ) ? `` : text
}
const composer_text = screen => read_composer( layout( screen ) )

// agy 1.5.28+: a message queued mid-turn swaps the `esc to cancel` footer for
// `Press up to edit queued messages` (key name follows keybindings), so the
// shared INTERRUPT scan misses the running turn
const QUEUED_FOOTER = /^\s*Press \S+ to edit queued messages\b/

// Braille spinner frame at column 0 leading the live working row, with or
// without a timer (`⢿  Loading...`, `⢿  Validating… 29s`). U+2801+: U+2800
// is the blank braille cell some TUIs pad with
const SPINNER = /^[\u2801-\u28FF]\s/

// Rows agy slots between the spinner and the composer, all at column 0:
// a `└ Tip: …` line, queued messages (`▸ … (alt+m to send immediately)`),
// blank padding. Indented rows count only as wraps of a `▸`/`└` row above
const spinner_above = rows => {
    let wrapped = false
    for( const row of rows.toReversed() ) {
        if( /^\s*$/.test( row ) ) continue
        if( /^[▸└]/.test( row ) ) {
            wrapped = false
            continue
        }
        if( /^\s/.test( row ) ) {
            wrapped = true
            continue
        }
        return !wrapped && SPINNER.test( row )
    }
    return false
}

/**
 * A live turn whose `esc to cancel` hint is hidden by a queued message: the
 * queue footer below the composer, or the spinner row right above it.
 * Live-checked on agy 1.5.29: Escape clears both at once (the queued text
 * returns to the composer as a draft), so neither lingers on a dead turn.
 */
const live_turn = view => {
    if( !view ) return false
    const queued = [ ...view.panel, ...view.footer ].some( row => QUEUED_FOOTER.test( row ) )
    return queued || spinner_above( view.rows.slice( 0, view.box.top ) )
}
const turn_signal = screen => live_turn( layout( screen ) )

/**
 * The native footer's right edge, the one grammar for model, effort and
 * background work: `[auto · ]Gemini 4 Neon · high[ · 2 subagent(s)][ · 1 task(s) · /tasks]`.
 * A custom statusLine replaces it (null).
 * @param {string} row - One footer row
 * @returns {{ model: string, effort: string, work: number }|null}
 */
const FOOTER_FIELDS = /^(\S.*?)\s+·\s+(low|medium|high|xhigh|max)((?:\s+·\s+\d+ (?:task|subagent)\(s\)(?:\s+·\s+\/tasks)?)*)$/
const footer_fields = row => {
    const match = row.trim().split( /\s{2,}/ ).at( -1 ).match( FOOTER_FIELDS )
    if( !match ) return null
    const [ , model, effort, counts ] = match
    const work = [ ...counts.matchAll( /(\d+) (?:task|subagent)\(s\)/g ) ].reduce( ( sum, [ , n ] ) => sum + Number( n ), 0 )
    return { model, effort, work }
}

// Background work after the turn ends lives only below the composer (gotcha 169).
// The native footer counts it and is the authority: finished subagents leave the
// panel and the count drops (live, 2 → 1). A custom statusLine hides the count,
// so then the panel rows decide (a shell task row says `running` while it runs)
const WORK_ROW = /^\s*●\s+(?:Agent\(|\[\d{1,2}:\d{2}:\d{2}\]\s.*\brunning\s*$)/

const background_work = view => {
    if( !view?.anchored ) return false
    const native = view.footer.map( footer_fields ).find( Boolean )
    if( native ) return native.work > 0
    return view.panel.some( row => WORK_ROW.test( row ) )
}

// Footer below the composer: `? for shortcuts` when idle (or a custom
// statusLine's text), `esc to cancel` while a turn runs (shared INTERRUPT
// scan). A queued message hides that hint; turn_signal covers it. Subagents
// or tasks still running after the turn mean waiting, like Claude's shells
const activity = ( { screen } ) => {

    const view = layout( screen.join( `\n` ) )
    if( live_turn( view ) ) return `running`
    if( background_work( view ) ) return `waiting`

    return read_composer( view ) === `` ? `idle` : null

}

/**
 * The agent's last reply above the composer, trimmed, or null. agy prints
 * replies as plain indented text (no `●` bullet), after the column-0 row that
 * ends the turn's last step: `● Ran (…)`, `▸ Thought for 3s`, or the `> prompt`.
 * After a tool or thought row every paragraph counts (`Fixed it.` + `idle` is
 * no bare idle). After a `> prompt` only the last paragraph does: the prompt's
 * own paragraphs are indented and blank-separated just like a reply (live
 * 1.5.32), and rows that hug the prompt are its wrap. No step row in view
 * (clipped capture) or no composer: null. The panel below never counts.
 * @param {string} screen - ANSI-free pane capture
 * @returns {string|null}
 */
const last_reply = screen => {

    const view = layout( screen )
    if( !view?.anchored ) return null

    const above = view.rows.slice( 0, view.box.top )
    const step = above.findLastIndex( row => /^\S/.test( row ) )
    if( step < 0 ) return null

    let body = above.slice( step + 1 )
    body = body.slice( 0, body.findLastIndex( row => row.trim() ) + 1 )
    if( /^>/.test( above[ step ] ) ) {
        const blank = body.findLastIndex( row => !row.trim() )
        body = blank < 0 ? [] : body.slice( blank + 1 )
    }

    const text = body.map( row => row.trim() ).join( `\n` ).trim()
    return text || null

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
// 14 rows: a background task box (1.5.29) sits between the reply and the footer
const bottom = screen => pane_tail( screen.trimEnd(), 14 )
const count = ( screen, pattern ) => screen.match( new RegExp( pattern.source, `g` ) )?.length || 0
const fresh = ( before, screen, needle ) => {
    const pattern = typeof needle === `string` ? new RegExp( needle.replace( /[.*+?^${}()|[\]\\]/g, `\\$&` ) ) : needle
    return pattern.test( bottom( screen ) ) && ( !pattern.test( bottom( before ) ) || count( screen, pattern ) > count( before, pattern ) )
}

// `<Family> · <effort>` at the footer's right edge (absent under a custom
// statusLine); background work appends `· N subagent(s)` / `· N task(s) · /tasks`
const footer_reads = ( screen, family, effort ) => {
    const footer = screen.trimEnd().split( `\n` ).at( -1 ) || ``
    if( !footer.includes( `·` ) ) return null
    return footer.includes( family ) && ( !effort || new RegExp( `·\\s*${ effort }\\s*(?:·|$)` ).test( footer ) )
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
    composer_visible: screen => composer_text( screen ) !== null,
    last_reply,
    control,
}

export { composer_text, effort_labels, footer_fields, turn_signal }
