import { memo } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { CornerDownRight, MailOpen, Moon, Pin, Repeat, TriangleAlert } from 'lucide-react'
import styled from 'styled-components'
import { Badge } from '../atoms/Badge.jsx'
import { Monogram } from '../atoms/Monogram.jsx'
import { StatusGlyph } from '../atoms/StatusGlyph.jsx'
import { Popover } from './Popover.jsx'
import { thread_menu } from './thread_menu.js'
import { glyph_state } from '../../modules/triage.js'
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

const Line = styled.div`
    align-items: center;
    background: ${ ( { $active, $cursor } ) => $active ? `var(--soft)` : $cursor ? `var(--hover)` : `var(--surface-sidebar, var(--surface))` };
    border-radius: 0.5rem;
    box-shadow: ${ ( { $cursor } ) => $cursor ? `inset 0 0 0 1px var(--accent)` : `none` };
    display: flex;
    gap: 0.25rem;
    padding-left: ${ ( { $depth } ) => `${ $depth * 1.25 }rem` };
    position: relative;
    touch-action: pan-y;
    transition: background 160ms ease;

    &:hover { background: ${ ( { $active } ) => $active ? `var(--soft)` : `var(--hover)` }; }
    > div:last-child { opacity: 0; transition: opacity 160ms ease; }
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
    min-height: 2.75rem;
    min-width: 0;
    padding: ${ ( { $compact } ) => $compact ? `0.375rem 0.5rem` : `0.625rem 0.5rem` };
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

const Preview = styled.span`
    color: var(--muted);
    font-size: 0.8125rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
`

const Badges = styled.span`
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem;
`

const Check = styled.input`
    accent-color: var(--primary);
    flex-shrink: 0;
    height: 1.125rem;
    margin: 0 0 0 0.5rem;
    width: 1.125rem;
`

const MODE_BADGES = [ `host`, `yolo`, `sandbox`, `mudbox`, `clone`, `loop` ]

/**
 * One thread in a list: glyph, agent, name, age, preview, badges. Touch rows
 * swipe right to mark read and left to move to quiet; a long-press opens the
 * menu. Desktop rows show a ⋯ menu on hover.
 * @param {Object} props
 * @param {Object} props.row - Thread row from triage
 * @param {boolean} [props.active] - This thread is open
 * @param {boolean} [props.cursor] - Keyboard cursor sits here
 * @param {boolean} [props.selecting] - Bulk selection mode
 * @param {boolean} [props.selected] - Part of the bulk selection
 * @param {boolean} [props.compact] - Compact density
 * @param {Object} [props.label_colors] - Label → color
 */
export const ThreadRow = memo( function ThreadRow( { row, active = false, cursor = false, selecting = false, selected = false, compact = false, label_colors = {} } ) {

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

    const modes = session ? session.modifiers.filter( modifier => MODE_BADGES.includes( modifier ) ) : []
    const repeat = session?.queue.items.find( item => item.trigger === `repeat` ) || session?.modifiers.includes( `loop` )
    const preview = row.open_asks?.[ 0 ]?.text || session?.preview || session?.title || ``

    return <Wrap data-thread={ row.thread_id }>
        { offset !== 0 && <Behind aria-hidden="true" style={ { background: offset > 0 ? `var(--primary)` : `var(--muted)` } }>
            <span><MailOpen strokeWidth={ 1.5 } />Mark read</span>
            <span>Quiet<Moon strokeWidth={ 1.5 } /></span>
        </Behind> }
        <Line $active={ active } $cursor={ cursor && !active } $depth={ row.depth || 0 } style={ offset ? { transform: `translateX(${ offset }px)` } : undefined } { ...bind }>
            { selecting && <Check aria-label={ `Select ${ row.name }` } checked={ selected } onChange={ toggle_selected } type="checkbox" /> }
            <Row $compact={ compact } aria-current={ active ? `page` : undefined } onClick={ open } to={ `/t/${ row.thread_id }` }>
                <StatusGlyph state={ glyph_state( row ) } />
                <Body>
                    <Top $unread={ session?.unread }>
                        { row.depth > 0 && <CornerDownRight aria-label="Fork" strokeWidth={ 1.5 } /> }
                        { session && <Monogram agent={ session.agent } /> }
                        <strong>{ row.name }</strong>
                        { row.pinned && <Pin aria-label="Pinned" strokeWidth={ 1.5 } /> }
                        <time>{ ago( row.recent_at ) }</time>
                    </Top>
                    { !compact && preview && <Preview>{ preview }</Preview> }
                    { ( modes.length > 0 || row.labels.length > 0 || repeat || row.old_helpers ) && <Badges>
                        { row.labels.map( label => <Badge $color={ label_colors[ label ] || `var(--accent)` } key={ label }>{ label }</Badge> ) }
                        { modes.map( mode => <Badge key={ mode }>{ mode }</Badge> ) }
                        { repeat && session.queue.next_at && <Badge title="Next loop"><Repeat aria-hidden="true" strokeWidth={ 1.5 } />{ countdown( session.queue.next_at ) }</Badge> }
                        { row.old_helpers && <Badge title="Runs older Babysit helpers; restart to update"><TriangleAlert aria-hidden="true" strokeWidth={ 1.5 } />old</Badge> }
                    </Badges> }
                </Body>
            </Row>
            <div><Popover items={ thread_menu( row, { navigate } ) } label={ `Actions for ${ row.name }` } /></div>
        </Line>
    </Wrap>

} )
