import { memo } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Archive, CornerDownRight, MailOpen, StickyNote } from 'lucide-react'
import styled from 'styled-components'
import { GLYPHS, StatusGlyph } from '../atoms/StatusGlyph.jsx'
import { OwnerPill } from '../atoms/OwnerPill.jsx'
import { LoopChip, LoopGlyph } from './LoopTimer.jsx'
import { Popover } from './Popover.jsx'
import { use_note_peek } from './NotePeek.jsx'
import { SnoozeChip } from './SnoozeChip.jsx'
import { thread_menu } from './thread_menu.js'
import { NEEDS_LABELS, glyph_state, is_loop } from '../../modules/triage.js'
import { AGENT_NAMES, ago, countdown, day_time } from '../../modules/format.js'
import { archive, mark_read } from '../../modules/actions.js'
import { select_prefs, set_ui, use_store } from '../../modules/store.js'
import { use_swipe } from '../../hooks/use_swipe.js'

// State edge: 3px in the row's state color, dashed while waiting. The glyph
// and the state word carry the meaning; the edge only makes it scannable
export const EDGES = {
    ask: `var(--warning)`, auth: `var(--warning)`, dry: `var(--warning)`, waiting: `var(--warning)`,
    stuck: `var(--danger)`,
    done: `var(--success)`, turn: `var(--success)`,
    running: `var(--accent)`, woke: `var(--accent)`,
    loop: `var(--loop)`,
    archived: `var(--cold)`,
}

/** Left-edge border for a glyph state. */
export const state_edge = state => `3px ${ state === `waiting` ? `dashed` : `solid` } ${ EDGES[ state ] || `var(--line)` }`

const Wrap = styled.li`
    list-style: none;
    overflow: hidden;
    position: relative;

    /* Faint zebra striping separates rows without lines */
    &:nth-of-type(even) { --row-base: color-mix(in srgb, var(--text) 2.5%, var(--surface-sidebar, var(--surface))); }
`

// Revealed behind a swiping row: read on the left, archive on the right
const Behind = styled.div`
    align-items: center;
    color: var(--on-primary);
    display: flex;
    font-size: 0.8125rem;
    font-weight: 600;
    inset: 0;
    justify-content: space-between;
    padding: 0 1rem;
    position: absolute;

    span { align-items: center; display: inline-flex; gap: 0.375rem; }
    svg { height: 1rem; width: 1rem; }
`

// Selected: the hover tint, stronger; the state edge stays on every row
const Line = styled.div`
    align-items: center;
    background: ${ ( { $active, $cursor } ) => $active ? `var(--soft)` : $cursor ? `var(--hover)` : `var(--row-base, var(--surface-sidebar, var(--surface)))` };
    border-left: ${ ( { $state } ) => state_edge( $state ) };
    border-radius: 0 0.5rem 0.5rem 0;
    box-shadow: ${ ( { $cursor } ) => $cursor ? `inset 0 0 0 1px var(--accent)` : `none` };
    display: flex;
    gap: 0.25rem;
    padding-left: ${ ( { $depth } ) => `${ $depth * 1.25 }rem` };
    position: relative;
    touch-action: pan-y;
    transition: background 160ms ease;

    &:hover { background: ${ ( { $active } ) => $active ? `var(--soft)` : `var(--hover)` }; }

    /* Inactive (parked): muted title, restored on hover and while open; && outranks Top's weight */
    ${ ( { $inactive, $active } ) => $inactive && !$active && `
        && strong { color: var(--muted); font-weight: 500; }
        &&:hover strong { color: var(--text); }
    ` }

    /* ⋯ shows on hover, keyboard focus, the open thread, and while its menu is open */
    > div:last-child { opacity: ${ ( { $active } ) => $active ? 1 : 0 }; transition: opacity 160ms ease; }
    &:hover > div:last-child, &:has(:focus-visible) > div:last-child, > div:last-child:has([aria-expanded='true']) { opacity: 1; }
    @media (pointer: coarse) { > div:last-child { display: none; } }
`

const Row = styled( Link )`
    align-items: center;
    color: inherit;
    display: grid;
    flex: 1;
    gap: 0.125rem 0.625rem;
    grid-template-columns: auto minmax(0, 1fr);
    min-height: 2.5rem;
    min-width: 0;
    padding: 0.3125rem 0.5rem;
    text-decoration: none;
    /* The loop chip hides on narrow rows */
    container: row / inline-size;

    &:focus-visible { border-radius: 0 0.5rem 0.5rem 0; box-shadow: inset 0 0 0 3px var(--halo); outline: none; }
`

// Closed rows keep two lines: the glyph sits with the title
const TwoLineRow = styled( Row )`
    align-items: flex-start;

    > span:first-child { margin-top: 0.125rem; }
`

const Body = styled.span`
    display: grid;
    gap: 0.0625rem;
    min-width: 0;
`

const Top = styled.span`
    align-items: center;
    display: flex;
    gap: 0.375rem;
    min-width: 0;

    strong { font-weight: ${ ( { $unread } ) => $unread ? 700 : 600 }; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    /* A note mark sits at the row's end, the repo right after it */
    > [data-note-mark] { margin-left: auto; }
    > [data-note-mark] + span { margin-left: 0; }
    time { color: var(--muted); flex-shrink: 0; font-size: 0.75rem; margin-left: auto; font-variant-numeric: tabular-nums; }
    > svg { color: var(--muted); flex-shrink: 0; height: 0.75rem; width: 0.75rem; }
`

// The repo, muted at the row's end; the title truncates first, a long repo past 40%
const Repo = styled.span`
    color: var(--muted);
    flex-shrink: 0;
    font-size: 0.75rem;
    margin-left: auto;
    max-width: 40%;
    overflow: hidden;
    padding-left: 0.5rem;
    text-overflow: ellipsis;
    white-space: nowrap;
`

// The row has a note to self: a small post-it mark, the text on hover
const NoteMark = styled.span`
    background: var(--note);
    border-radius: 0.25rem;
    color: var(--note-text);
    display: inline-grid;
    flex-shrink: 0;
    padding: 0.125rem;
    place-items: center;

    svg { height: 0.75rem; width: 0.75rem; }
`

// A note to self as line 2 of a closed row: warm, quiet, one line
const NoteLine = styled.span`
    align-items: center;
    color: var(--note-text, var(--warning-text));
    display: flex;
    font-size: 0.8125rem;
    gap: 0.375rem;
    min-width: 0;

    svg { flex-shrink: 0; height: 0.75rem; width: 0.75rem; }
    span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
`

// Closed rows' line 2: a colored lead word, then the details; one line
const Meta = styled.span`
    align-items: center;
    color: var(--muted);
    display: flex;
    font-size: 0.8125rem;
    gap: 0.375rem;
    min-width: 0;
    white-space: nowrap;

    > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    > b + span::before { content: '· '; }
    > b { color: ${ ( { $tone } ) => $tone || `var(--muted)` }; flex-shrink: 0; font-weight: 700; }
`

const Check = styled.input`
    accent-color: var(--primary);
    flex-shrink: 0;
    height: 1.125rem;
    margin: 0 0 0 0.5rem;
    width: 1.125rem;
`

// The state word for rows that do not need you: only states worth a word.
// A loop's glyph already says loop
const state_word = session => session?.status === `frozen` ? `Frozen` : session?.status === `stuck` ? `Stuck` : session?.activity === `waiting` && !is_loop( session ) ? `Background work` : null

/**
 * Everything the one-line row leaves out, for the tooltip and the screen
 * reader: state, unread, slug, repo, agent, labels, pin, note, loop timer, helpers.
 * @param {Object} row - Thread row from triage
 * @param {Object} parts
 * @param {string} parts.title - The visible title
 * @param {string} [parts.word] - Why it needs you, or the state word
 * @returns {string[]} Facts, most useful first
 */
const row_facts = ( row, { title, word } ) => {
    const { session } = row
    // The host's loop deadline; `next_at` is timed items, never the loop
    const next = session?.queue?.loop_at
    return [
        title,
        word || GLYPHS[ glyph_state( row ) ]?.label,
        // Bold title is the only visual cue, and the label replaces the link text
        session?.unread && `Unread`,
        row.name !== title && row.name,
        row.repo,
        row.owner_name && `${ row.owner_name }'s thread`,
        session?.ready_to_merge && `Ready to merge`,
        AGENT_NAMES[ session?.agent ] || session?.agent,
        ...row.labels,
        row.pinned && `Pinned`,
        row.snoozed && `Snoozed until ${ day_time( row.snoozed ) }`,
        // The start only: a 2000-char note would drown the row's name
        row.note && `Note: ${ row.note.length > 80 ? `${ row.note.slice( 0, 80 ).trimEnd() }…` : row.note }`,
        next && `Next loop ${ countdown( next ) }`,
        row.old_helpers && `Runs older Babysit helpers; restart to update`,
    ].filter( Boolean )
}

/**
 * One thread in a list, always one line: state glyph, title, and the repo
 * muted at the end (grouped lists drop it, the group heading says it).
 * State word, slug, agent, labels, pin, note and loop timer live in the
 * tooltip and the accessible name. A note to self adds a post-it mark; hover
 * or keyboard focus shows the note itself (in place of the tooltip). Parked threads render inactive: muted
 * title, hollow glyph. A 3px left edge repeats the state in color. Touch rows
 * swipe right to mark read and left to archive; a long-press opens the menu.
 * Desktop rows show a ⋯ menu on hover, focus and when open; right-click too.
 * @param {Object} props
 * @param {Object} props.row - Thread row from triage
 * @param {boolean} [props.active] - This thread is open
 * @param {boolean} [props.cursor] - Keyboard cursor sits here
 * @param {boolean} [props.selecting] - Bulk selection mode
 * @param {boolean} [props.selected] - Part of the bulk selection
 * @param {string} [props.context=`list`] - `needs`, `list`, `grouped` (no repo) or `member` (of a thread group: agent name, no repo)
 */
export const ThreadRow = memo( function ThreadRow( { row, active = false, cursor = false, selecting = false, selected = false, context = `list` } ) {

    const navigate = useNavigate()
    const { session } = row
    // A launch on its way (row.pending) is shown, never acted on
    const live = Boolean( session?.live ) && !row.pending
    const { offset, bind } = use_swipe( live ? {
        right: () => mark_read( session ),
        left: () => archive( session ),
        hold: () => set_ui( { menu: row.thread_id } ),
    } : {} )

    const toggle_selected = () => set_ui( ui => ( { selection: ui.selection.includes( row.thread_id ) ? ui.selection.filter( id => id !== row.thread_id ) : [ ...ui.selection, row.thread_id ] } ) )

    // Cmd/Ctrl/Shift-click or selection mode toggles membership instead of opening
    const open = event => {
        if( row.pending ) return event.preventDefault()
        if( !selecting && !event.metaKey && !event.ctrlKey && !event.shiftKey ) return set_ui( { cursor: row.thread_id } )
        event.preventDefault()
        toggle_selected()
    }

    const state = glyph_state( row )
    // Only a counting loop mounts the ticking glyph and chip (Settings › Lists can turn them off)
    const countdown_on = use_store( current => select_prefs( current ).view.loop_countdown )
    const counting = countdown_on && Boolean( session?.queue?.loop_at )
    // The colored edge says "look here": a snoozed row shouldn't, its glyph keeps the real state
    const edge = row.snoozed ? `idle` : state
    const title = row.title || row.name
    // A group member goes by its agent: the group header above carries the shared title
    const member = context === `member`
    const label = member ? [ AGENT_NAMES[ session?.agent ] || session?.agent, session?.model ].filter( Boolean ).join( ` · ` ) : title
    const show_repo = ![ `grouped`, `member` ].includes( context ) && Boolean( row.repo )

    // What the row no longer prints: the hover tooltip and the link's accessible name
    // A loop's unread need is dropped from its glyph: the words follow the glyph.
    // A woken snooze says what it was waiting on: "Snooze ended · Stuck"
    // A snoozed row's words follow its hollow glyph (the held need), next to "Snoozed until …"
    const word = row.needs === `woke` ? [ NEEDS_LABELS.woke, NEEDS_LABELS[ row.held ] ].filter( Boolean ).join( ` · ` )
        : NEEDS_LABELS[ state ] || state_word( session )
    const facts = row_facts( row, { title, word } )

    // A row with a note shows a post-it peek instead of the tooltip: title, facts, note.
    // Not on the open thread's row: its post-it is already on screen
    const { bind: peek_bind, peek } = use_note_peek( active ? `` : row.note, {
        title,
        facts: facts.slice( 1 ).filter( fact => !fact.startsWith( `Note: ` ) ),
    } )

    // Right-click opens the row's own ⋯ menu where it is shown, else the touch
    // sheet; a touch long-press is the swipe hook's (it prevents the default).
    // Shift/⌘ keep the browser's menu (open in new tab); Ctrl is a Mac right-click.
    // Events bubbling from the open menu's portal are not the row's.
    const context_menu = event => {
        if( row.pending || !event.currentTarget.contains( event.target ) || event.shiftKey || event.metaKey ) return
        bind.onContextMenu?.( event )
        if( selecting || event.defaultPrevented ) return
        event.preventDefault()
        const trigger = event.currentTarget.querySelector( `[data-thread-menu] [aria-haspopup="menu"]` )
        if( trigger?.offsetParent ) trigger.click()
        else set_ui( { menu: row.thread_id } )
    }

    return <Wrap data-inactive={ row.inactive || undefined } data-state={ edge } data-thread={ row.thread_id } { ...peek_bind }>
        { offset !== 0 && <Behind aria-hidden="true" style={ { background: offset > 0 ? `var(--primary)` : `var(--muted)` } }>
            <span><MailOpen strokeWidth={ 1.5 } />Mark read</span>
            <span>Archive<Archive strokeWidth={ 1.5 } /></span>
        </Behind> }
        <Line $active={ active } $cursor={ cursor && !active } $depth={ row.depth || 0 } $inactive={ row.inactive } $state={ edge } style={ offset ? { transform: `translateX(${ offset }px)` } : undefined } { ...bind } onContextMenu={ context_menu }>
            { selecting && <Check aria-label={ `Select ${ row.name }` } checked={ selected } onChange={ toggle_selected } type="checkbox" /> }
            <Row aria-current={ active ? `page` : undefined } aria-label={ facts.join( `, ` ) } onClick={ open } title={ row.note && !active ? undefined : facts.join( ` · ` ) } data-row-link to={ `/t/${ row.thread_id }` }>
                { counting
                    ? <LoopGlyph hollow={ Boolean( row.snoozed ) || row.inactive && !row.needs } session={ session } state={ state } />
                    : <StatusGlyph hollow={ Boolean( row.snoozed ) || row.inactive && !row.needs } state={ state } /> }
                <Top $unread={ session?.unread }>
                    { row.depth > 0 && <CornerDownRight aria-hidden="true" strokeWidth={ 1.5 } /> }
                    <strong>{ label }</strong>
                    { row.note && <NoteMark aria-hidden="true" data-note-mark><StickyNote strokeWidth={ 1.75 } /></NoteMark> }
                    { /* Admin: a colleague's thread names them, ahead of the repo */ }
                    { row.owner_name && <OwnerPill aria-hidden="true" name={ row.owner_name } style={ { marginLeft: row.note ? 0 : `auto` } } /> }
                    { show_repo && <Repo style={ row.owner_name ? { marginLeft: 0 } : undefined }>{ row.repo }</Repo> }
                    { /* Snoozed: the wake chip is the one clock; the ring keeps the loop's */ }
                    { counting && !row.snoozed && <LoopChip session={ session } /> }
                </Top>
            </Row>
            { row.snoozed && !selecting && <SnoozeChip row={ row } /> }
            { !row.pending && <div data-thread-menu=""><Popover items={ () => thread_menu( row, { navigate } ) } label={ `Actions for ${ row.name }` } nested /></div> }
        </Line>
        { peek }
    </Wrap>

} )

/**
 * A closed thread in the same row shape (archive drawer): state edge, glyph,
 * title, age, and one muted detail line with an optional colored lead word.
 * @param {Object} props
 * @param {string} props.thread_id - Opens /t/:thread_id
 * @param {string} props.state - Glyph state
 * @param {string} props.title - Line 1
 * @param {number} [props.at] - Age shown on line 1 (epoch ms)
 * @param {string} [props.word] - Colored lead of line 2
 * @param {string[]} [props.details] - Rest of line 2, joined with ·
 * @param {boolean} [props.active] - This thread is open
 * @param {string} [props.note] - Note to self; replaces the details when set
 */
export function ClosedRow( { thread_id, state, title, at, word, details = [], active = false, note = `` } ) {
    return <Wrap data-state={ state } data-thread={ thread_id }>
        <Line $active={ active } $state={ state }>
            <TwoLineRow aria-current={ active ? `page` : undefined } to={ `/t/${ thread_id }` }>
                <StatusGlyph state={ state } />
                <Body>
                    <Top><strong>{ title }</strong><time>{ ago( at ) }</time></Top>
                    { note
                        ? <NoteLine title={ note }><StickyNote aria-label="Note to self" strokeWidth={ 1.5 } /><span>{ note }</span></NoteLine>
                        : <Meta $tone={ GLYPHS[ state ]?.text }>
                            { word && <b>{ word }</b> }
                            { details.some( Boolean ) && <span>{ details.filter( Boolean ).join( ` · ` ) }</span> }
                        </Meta> }
                </Body>
            </TwoLineRow>
        </Line>
    </Wrap>
}
