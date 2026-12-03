import { memo } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { CornerDownRight, MailOpen, Moon, Pin, Repeat, TriangleAlert } from 'lucide-react'
import styled from 'styled-components'
import { AgentLetter } from '../atoms/Monogram.jsx'
import { GLYPHS, StatusGlyph } from '../atoms/StatusGlyph.jsx'
import { Popover } from './Popover.jsx'
import { thread_menu } from './thread_menu.js'
import { NEEDS_LABELS, glyph_state } from '../../modules/triage.js'
import { ago, countdown } from '../../modules/format.js'
import { mark_read, shelve } from '../../modules/actions.js'
import { set_ui } from '../../modules/store.js'
import { use_swipe } from '../../hooks/use_swipe.js'

const Wrap = styled.li`
    list-style: none;
    overflow: hidden;
    position: relative;
`

// Revealed behind a swiping row: read on the left, quiet on the right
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

// Selected: the hover tint, stronger, plus a 2px brand edge; no outlined card
const Line = styled.div`
    align-items: center;
    background: ${ ( { $active, $cursor } ) => $active ? `var(--soft)` : $cursor ? `var(--hover)` : `var(--surface-sidebar, var(--surface))` };
    border-radius: 0.5rem;
    box-shadow: ${ ( { $active, $cursor } ) => $active ? `inset 2px 0 0 var(--primary)` : $cursor ? `inset 0 0 0 1px var(--accent)` : `none` };
    display: flex;
    gap: 0.25rem;
    padding-left: ${ ( { $depth } ) => `${ $depth * 1.25 }rem` };
    position: relative;
    touch-action: pan-y;
    transition: background 160ms ease;

    &:hover { background: ${ ( { $active } ) => $active ? `var(--soft)` : `var(--hover)` }; }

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
    padding: ${ ( { $compact } ) => $compact ? `0.375rem 0.5rem` : `0.5rem 0.5rem` };
    text-decoration: none;

    &:focus-visible { border-radius: 0.5rem; box-shadow: inset 0 0 0 3px var(--halo); outline: none; }
    > span:first-child { margin-top: 0.0625rem; }
`

const Body = styled.span`
    display: grid;
    gap: 0.125rem;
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
`

// Line 2: repo (or why it needs you) · agent · labels, all muted and on one line
const Meta = styled.span`
    align-items: center;
    color: var(--muted);
    display: flex;
    font-size: 0.8125rem;
    gap: 0.375rem;
    min-width: 0;
    white-space: nowrap;

    > span:not([class]) { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    > b + span:not([class])::before { content: '· '; }
    > b { color: ${ ( { $tone } ) => $tone || `var(--muted)` }; font-weight: 600; }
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

/**
 * One thread in a list. Line 1: status glyph, title, age. Line 2: the repo
 * with the agent letter and user labels, or, under Needs you, why it is there.
 * Grouped rows drop line 2 (the group header names the repo). Launch flags
 * live in the thread's details, not here. Touch rows swipe right to mark read
 * and left to move to quiet; a long-press opens the menu. Desktop rows show a
 * ⋯ menu on hover, focus and when open; right-click opens it too.
 * @param {Object} props
 * @param {Object} props.row - Thread row from triage
 * @param {boolean} [props.active] - This thread is open
 * @param {boolean} [props.cursor] - Keyboard cursor sits here
 * @param {boolean} [props.selecting] - Bulk selection mode
 * @param {boolean} [props.selected] - Part of the bulk selection
 * @param {boolean} [props.compact] - Compact density: one line, unless it needs you or has labels/markers
 * @param {string} [props.context=`list`] - `needs` (line 2 = reason), `list` or `grouped` (no repo)
 * @param {Object} [props.label_colors] - Label → color
 */
export const ThreadRow = memo( function ThreadRow( { row, active = false, cursor = false, selecting = false, selected = false, compact = false, context = `list`, label_colors = {} } ) {

    const navigate = useNavigate()
    const { session } = row
    const live = Boolean( session?.live )
    const { offset, bind } = use_swipe( live ? {
        right: () => mark_read( session ),
        left: () => shelve( session ),
        hold: () => set_ui( { menu: row.thread_id } ),
    } : {} )

    const toggle_selected = () => set_ui( ui => ( { selection: ui.selection.includes( row.thread_id ) ? ui.selection.filter( id => id !== row.thread_id ) : [ ...ui.selection, row.thread_id ] } ) )

    // Cmd/Ctrl/Shift-click or selection mode toggles membership instead of opening
    const open = event => {
        if( !selecting && !event.metaKey && !event.ctrlKey && !event.shiftKey ) return set_ui( { cursor: row.thread_id } )
        event.preventDefault()
        toggle_selected()
    }

    const repeat = session?.queue.items.find( item => item.trigger === `repeat` ) || session?.modifiers.includes( `loop` )
    const title = row.title || row.name
    const needs = context === `needs` && row.needs

    // Line 2 only when it says something: grouped and compact rows drop the repo,
    // but why it needs you, labels and markers always show
    const markers = row.labels.length > 0 || repeat && session.queue.next_at || row.old_helpers
    const show_repo = context !== `grouped` && !compact
    const meta = needs || markers || show_repo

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

    return <Wrap data-thread={ row.thread_id }>
        { offset !== 0 && <Behind aria-hidden="true" style={ { background: offset > 0 ? `var(--primary)` : `var(--muted)` } }>
            <span><MailOpen strokeWidth={ 1.5 } />Mark read</span>
            <span>Quiet<Moon strokeWidth={ 1.5 } /></span>
        </Behind> }
        <Line $active={ active } $cursor={ cursor && !active } $depth={ row.depth || 0 } style={ offset ? { transform: `translateX(${ offset }px)` } : undefined } { ...bind } onContextMenu={ context_menu }>
            { selecting && <Check aria-label={ `Select ${ row.name }` } checked={ selected } onChange={ toggle_selected } type="checkbox" /> }
            <Row $compact={ compact } aria-current={ active ? `page` : undefined } onClick={ open } to={ `/t/${ row.thread_id }` }>
                <StatusGlyph state={ glyph_state( row ) } />
                <Body>
                    <Top $unread={ session?.unread }>
                        { row.depth > 0 && <CornerDownRight aria-label="Fork" strokeWidth={ 1.5 } /> }
                        <strong title={ title === row.name ? undefined : row.name }>{ title }</strong>
                        { row.pinned && <Pin aria-label="Pinned" strokeWidth={ 1.5 } /> }
                        <time>{ ago( row.recent_at ) }</time>
                    </Top>
                    { meta && <Meta $tone={ needs && GLYPHS[ row.needs ]?.text }>
                        { needs ? <b>{ NEEDS_LABELS[ row.needs ] }</b> : null }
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
