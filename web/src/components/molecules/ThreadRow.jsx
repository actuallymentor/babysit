import { memo } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Archive, CornerDownRight, MailOpen, Pin, Repeat, StickyNote, TriangleAlert } from 'lucide-react'
import styled from 'styled-components'
import { AgentLetter } from '../atoms/Monogram.jsx'
import { GLYPHS, StatusGlyph } from '../atoms/StatusGlyph.jsx'
import { Popover } from './Popover.jsx'
import { thread_menu } from './thread_menu.js'
import { NEEDS_LABELS, glyph_state, is_loop } from '../../modules/triage.js'
import { ago, countdown } from '../../modules/format.js'
import { archive, mark_read } from '../../modules/actions.js'
import { set_ui } from '../../modules/store.js'
import { use_swipe } from '../../hooks/use_swipe.js'

// State edge: 3px in the row's state color, dashed while waiting. The glyph
// and the state word carry the meaning; the edge only makes it scannable
const EDGES = {
    ask: `var(--warning)`, auth: `var(--warning)`, dry: `var(--warning)`, waiting: `var(--warning)`,
    stuck: `var(--danger)`,
    done: `var(--success)`, turn: `var(--success)`,
    running: `var(--accent)`,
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
    &:hover > div:last-child, &:focus-within > div:last-child, > div:last-child:has([aria-expanded='true']) { opacity: 1; }
    @media (pointer: coarse) { > div:last-child { display: none; } }
`

const Row = styled( Link )`
    align-items: flex-start;
    color: inherit;
    display: grid;
    flex: 1;
    gap: 0.125rem 0.625rem;
    grid-template-columns: auto minmax(0, 1fr);
    min-height: 2.5rem;
    min-width: 0;
    padding: ${ ( { $compact } ) => $compact ? `0.3125rem 0.5rem` : `0.375rem 0.5rem` };
    text-decoration: none;

    &:focus-visible { border-radius: 0 0.5rem 0.5rem 0; box-shadow: inset 0 0 0 3px var(--halo); outline: none; }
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
    time { color: var(--muted); flex-shrink: 0; font-size: 0.75rem; margin-left: auto; font-variant-numeric: tabular-nums; }
    > svg { color: var(--muted); flex-shrink: 0; height: 0.75rem; width: 0.75rem; }
    > svg[data-note] { color: var(--note-text, var(--warning-text)); }
`

// Compact right side: what line 2 used to say, in one slot (reason, loop timer or age)
const Tail = styled.span`
    align-items: center;
    color: var(--muted);
    display: inline-flex;
    flex-shrink: 0;
    font-size: 0.75rem;
    font-variant-numeric: tabular-nums;
    gap: 0.3rem;
    margin-left: auto;
    white-space: nowrap;

    > b { color: ${ ( { $tone } ) => $tone || `var(--muted)` }; font-weight: 700; }
    > i { border-radius: 999px; display: inline-block; height: 0.4rem; width: 0.4rem; }
    svg { flex-shrink: 0; height: 0.75rem; width: 0.75rem; }
    > svg[data-warn] { color: var(--warning-text); }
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

// Line 2: the colored state word, then what it is doing, then the repo; one line
const Meta = styled.span`
    align-items: center;
    color: var(--muted);
    display: flex;
    font-size: 0.8125rem;
    gap: 0.375rem;
    min-width: 0;
    white-space: nowrap;

    > span:not([class]) { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    > span:not([class]) + span:not([class]) { flex-shrink: 0; max-width: 50%; }
    > b + span:not([class])::before, > span:not([class]) + span:not([class])::before { content: '· '; }
    > b { color: ${ ( { $tone } ) => $tone || `var(--muted)` }; flex-shrink: 0; font-weight: 700; }
    svg { flex-shrink: 0; height: 0.75rem; width: 0.75rem; }
`

// A user label: coloured dot plus its text, chosen on purpose so it stays visible
const Tag = styled.span`
    align-items: center;
    color: var(--text);
    display: inline-flex;
    flex-shrink: 0;
    font-size: 0.75rem;
    gap: 0.25rem;

    &::before { background: ${ ( { $color } ) => $color }; border-radius: 999px; content: ''; height: 0.4rem; width: 0.4rem; }
`

const Marker = styled.span`
    align-items: center;
    display: inline-flex;
    flex-shrink: 0;
    font-size: 0.75rem;
    gap: 0.2rem;
`

const Check = styled.input`
    accent-color: var(--primary);
    flex-shrink: 0;
    height: 1.125rem;
    margin: 0 0 0 0.5rem;
    width: 1.125rem;
`

// The state word for rows that do not need you: only states worth a word.
// A loop's glyph already says loop; its line 2 is the latest run's preview
const state_word = session => session?.status === `frozen` ? `Frozen` : session?.status === `stuck` ? `Stuck` : session?.activity === `waiting` && !is_loop( session ) ? `Background work` : null

/**
 * One thread in a list. Compact (the default): one line, glyph · title, and
 * one right-hand slot for why it needs you, the loop countdown, or the age;
 * labels shrink to dots and repo/agent move to the tooltip. Comfortable adds
 * line 2: the colored state word, the latest preview, then the repo (grouped
 * rows drop it). Parked threads render inactive: muted title, hollow glyph.
 * A 3px left edge repeats the state in color. Touch rows swipe right to mark
 * read and left to archive; a
 * long-press opens the menu. Desktop rows show a ⋯ menu on hover, focus and
 * when open; right-click opens it too.
 * @param {Object} props
 * @param {Object} props.row - Thread row from triage
 * @param {boolean} [props.active] - This thread is open
 * @param {boolean} [props.cursor] - Keyboard cursor sits here
 * @param {boolean} [props.selecting] - Bulk selection mode
 * @param {boolean} [props.selected] - Part of the bulk selection
 * @param {boolean} [props.compact] - Compact density: always one line
 * @param {string} [props.context=`list`] - `needs` (word · repo), `list` or `grouped` (no repo)
 * @param {Object} [props.label_colors] - Label → color
 */
export const ThreadRow = memo( function ThreadRow( { row, active = false, cursor = false, selecting = false, selected = false, compact = false, context = `list`, label_colors = {} } ) {

    const navigate = useNavigate()
    const { session } = row
    const live = Boolean( session?.live )
    const { offset, bind } = use_swipe( live ? {
        right: () => mark_read( session ),
        left: () => archive( session ),
        hold: () => set_ui( { menu: row.thread_id } ),
    } : {} )

    const toggle_selected = () => set_ui( ui => ( { selection: ui.selection.includes( row.thread_id ) ? ui.selection.filter( id => id !== row.thread_id ) : [ ...ui.selection, row.thread_id ] } ) )

    // Cmd/Ctrl/Shift-click or selection mode toggles membership instead of opening
    const open = event => {
        if( !selecting && !event.metaKey && !event.ctrlKey && !event.shiftKey ) return set_ui( { cursor: row.thread_id } )
        event.preventDefault()
        toggle_selected()
    }

    const state = glyph_state( row )
    const repeat = session?.queue.items.find( item => item.trigger === `repeat` ) || is_loop( session )
    const title = row.title || row.name

    // Line 2: why it needs you (word · repo), else state word · preview · repo
    const word = row.needs ? NEEDS_LABELS[ row.needs ] : state_word( session )
    const show_repo = context !== `grouped`
    const fresh_preview = !row.needs && session?.preview !== title ? session?.preview : ``
    // Never an empty line 2: fall back to the state's own words (Idle, Running…)
    const preview = fresh_preview || ( !word && !show_repo ? GLYPHS[ state ]?.label : `` )
    const markers = row.labels.length > 0 || repeat && session.queue.next_at || row.old_helpers
    const meta = !compact

    // Compact keeps what line 2 said in the tooltip
    const tooltip = compact
        ? [ row.name, word, row.repo, session?.agent, ...row.labels ].filter( Boolean ).join( ` · ` )
        : title === row.name ? undefined : row.name

    // Right-click opens the row's own ⋯ menu where it is shown, else the touch
    // sheet; a touch long-press is the swipe hook's (it prevents the default).
    // Shift/⌘ keep the browser's menu (open in new tab); Ctrl is a Mac right-click.
    // Events bubbling from the open menu's portal are not the row's.
    const context_menu = event => {
        if( !event.currentTarget.contains( event.target ) || event.shiftKey || event.metaKey ) return
        bind.onContextMenu?.( event )
        if( selecting || event.defaultPrevented ) return
        event.preventDefault()
        const trigger = event.currentTarget.querySelector( `[aria-haspopup="menu"]` )
        if( trigger?.offsetParent ) trigger.click()
        else set_ui( { menu: row.thread_id } )
    }

    return <Wrap data-inactive={ row.inactive || undefined } data-state={ state } data-thread={ row.thread_id }>
        { offset !== 0 && <Behind aria-hidden="true" style={ { background: offset > 0 ? `var(--primary)` : `var(--muted)` } }>
            <span><MailOpen strokeWidth={ 1.5 } />Mark read</span>
            <span>Archive<Archive strokeWidth={ 1.5 } /></span>
        </Behind> }
        <Line $active={ active } $cursor={ cursor && !active } $depth={ row.depth || 0 } $inactive={ row.inactive } $state={ state } style={ offset ? { transform: `translateX(${ offset }px)` } : undefined } { ...bind } onContextMenu={ context_menu }>
            { selecting && <Check aria-label={ `Select ${ row.name }` } checked={ selected } onChange={ toggle_selected } type="checkbox" /> }
            <Row $compact={ compact } aria-current={ active ? `page` : undefined } onClick={ open } to={ `/t/${ row.thread_id }` }>
                <StatusGlyph hollow={ row.inactive && !row.needs } state={ state } />
                <Body>
                    <Top $unread={ session?.unread }>
                        { row.depth > 0 && <CornerDownRight aria-label="Fork" strokeWidth={ 1.5 } /> }
                        <strong title={ tooltip }>{ title }</strong>
                        { row.pinned && <Pin aria-label="Pinned" strokeWidth={ 1.5 } /> }
                        { row.note && <StickyNote aria-label="Has a note to self" data-note strokeWidth={ 1.5 } /> }
                        { compact
                            ? <CompactTail label_colors={ label_colors } markers={ markers } repeat={ repeat } row={ row } word={ row.needs ? word : null } />
                            : <time>{ ago( row.recent_at ) }</time> }
                    </Top>
                    { meta && <Meta $tone={ GLYPHS[ row.needs || state ]?.text }>
                        { word && <b>{ word }</b> }
                        { !compact && preview && <span>{ preview }</span> }
                        { show_repo && <span>{ row.repo }</span> }
                        { show_repo && session && <AgentLetter agent={ session.agent } /> }
                        { row.labels.map( label => <Tag $color={ label_colors[ label ] || `var(--accent)` } key={ label }>{ label }</Tag> ) }
                        { repeat && session.queue.next_at && <Marker title="Next loop"><Repeat aria-hidden="true" strokeWidth={ 1.5 } />{ countdown( session.queue.next_at ) }</Marker> }
                        { row.old_helpers && <Marker title="Runs older Babysit helpers; restart to update"><TriangleAlert aria-hidden="true" strokeWidth={ 1.5 } />old</Marker> }
                    </Meta> }
                </Body>
            </Row>
            <div><Popover items={ thread_menu( row, { navigate } ) } label={ `Actions for ${ row.name }` } nested /></div>
        </Line>
    </Wrap>

} )

/**
 * The compact row's right side: label dots, then one of why it needs you,
 * the loop countdown or the age, plus an old-helpers warning.
 */
function CompactTail( { row, word, repeat, markers, label_colors } ) {
    const { session } = row
    const next = repeat && session.queue.next_at
    return <Tail $tone={ GLYPHS[ row.needs ]?.text }>
        { markers && row.labels.map( label => <i key={ label } style={ { background: label_colors[ label ] || `var(--accent)` } } title={ label } /> ) }
        { row.old_helpers && <TriangleAlert aria-label="Runs older Babysit helpers; restart to update" data-warn strokeWidth={ 1.5 } /> }
        { word
            ? <b>{ word }</b>
            : next
                ? <><Repeat aria-label="Next loop" strokeWidth={ 1.5 } /><time>{ countdown( next ) }</time></>
                : <time>{ ago( row.recent_at ) }</time> }
    </Tail>
}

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
            <Row aria-current={ active ? `page` : undefined } to={ `/t/${ thread_id }` }>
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
            </Row>
        </Line>
    </Wrap>
}
