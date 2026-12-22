import { useEffect, useState } from 'react'
import { Archive, Check, CircleCheck, Plus, Users } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { Chip } from '../atoms/Chip.jsx'
import { GroupCard } from '../molecules/GroupCard.jsx'
import { ThreadCard } from '../molecules/ThreadCard.jsx'
import { archive, can_snooze, mark_read, snooze } from '../../modules/actions.js'
import { order_by_repo } from '../../modules/repos.js'
import { set_all_users, set_ui, use_store } from '../../modules/store.js'
import { board_items, column_of, use_model } from '../../modules/triage.js'
import { use_desktop } from '../../hooks/use_media.js'
import { use_swipe } from '../../hooks/use_swipe.js'

// Desktop: one viewport tall, header then the columns, each column scrolls on
// its own so moving cards never resize the board. Phone: a normal scrolling page.
const Page = styled.div`
    display: grid;
    gap: 1.25rem;
    grid-template-columns: minmax(0, 1fr);
    margin: 0 auto;
    max-width: ${ ( { $wide } ) => $wide ? `90rem` : `52rem` };
    padding: 1rem;
    width: 100%;

    ${ ( { $wide } ) => $wide ? `
        grid-template-rows: auto minmax(0, 1fr);
        height: 100%;
        @media (max-width: 64rem) { align-content: start; grid-template-rows: none; height: auto; }
    ` : `align-content: start;` }

    > header { align-items: center; display: flex; flex-wrap: wrap; gap: 0.5rem 1rem; justify-content: space-between; }
    > header h1 { font-size: 1.625rem; margin: 0; }
    > header p { color: var(--muted); margin: 0.125rem 0 0; }
    > header > .actions { align-items: center; display: flex; flex-wrap: wrap; gap: 0.5rem; }
`

// Three full-height columns; below 64rem they stack, content-sized, and the page scrolls
const Columns = styled.div`
    display: grid;
    gap: 1rem;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    min-height: 0;

    /* Stacked: as tall as its cards (min-height 0 would squash them on a short landscape phone) */
    @media (max-width: 64rem) { grid-template-columns: minmax(0, 1fr); min-height: auto; }
`

const Column = styled.section`
    align-content: start;
    background: var(--soft);
    border-radius: 0.75rem;
    display: grid;
    gap: 0.5rem;
    min-height: 0;
    overflow-y: auto;
    padding: 0 0.75rem 0.75rem;

    @media (max-width: 64rem) { min-height: auto; overflow-y: visible; }

    /* Idle as a drop target while a card is dragged: dashed, solid once the card is over it */
    outline: 2px dashed transparent;
    outline-offset: -2px;
    transition: outline-color 160ms ease;
    &[data-drop='ready'] { outline-color: var(--muted); }
    &[data-drop='over'] { outline-color: var(--primary); outline-style: solid; }

    /* The heading stays put while its column scrolls */
    h2 {
        background: var(--soft);
        color: var(--muted);
        font-family: 'Nunito Variable', system-ui, sans-serif;
        font-size: 0.75rem;
        font-weight: 700;
        letter-spacing: 0.04em;
        margin: 0;
        padding: 0.75rem 0 0.25rem;
        overflow: hidden;
        position: sticky;
        text-overflow: ellipsis;
        text-transform: uppercase;
        white-space: nowrap;
        top: 0;
        z-index: 1;
    }
`

/** Board columns, left to right; running and waiting share Working (each card keeps its own glyph). */
export const BOARD_COLUMNS = [ `needs`, `working`, `idle` ]

const COLUMN_TITLES = { needs: `Needs you`, working: `Working`, idle: `Idle` }

/** Column for a row: triage's needs / running / waiting / idle, with running + waiting folded into working. */
export const board_column = row => {
    // Muted threads keep a need but stay out of Needs you: file them by activity
    // Muted threads never need you, except a woken snooze (a reminder you set)
    const column = column_of( row.notify === `mute` && row.needs !== `woke` ? { ...row, needs: null } : row )
    return column === `running` || column === `waiting` ? `working` : column
}

// Dropping a card on Idle snoozes it this long
const IDLE_SNOOZE_MS = 24 * 60 * 60_000

// The drag payload: a thread id under our own type, so links and files dragged in are ignored
const DRAG_TYPE = `application/x-babysit-thread`

/**
 * The status columns: needs / working / idle. Loops join only when toggled
 * in (+ Loops). An empty column stays empty.
 * Thread groups show as one card holding their agents' cards.
 * Drag a Needs you or Working thread card onto Idle to snooze it for 24 hours
 * (when the host stores snoozes); its ⋯ menu offers the same and more.
 */
export function BoardColumns() {
    const model = use_model()
    const columns = Object.fromEntries( BOARD_COLUMNS.map( column => [ column, column === `needs` ? model.needs : model.board.filter( row => board_column( row ) === column ) ] ) )

    // Thread groups become one card, then Working and Idle share one repo order.
    // Needs you keeps its priority ranking
    const grouped = board_items( columns, BOARD_COLUMNS )
    const items = { ...grouped, working: order_by_repo( grouped.working ), idle: order_by_repo( grouped.idle ) }

    // What can go to Idle: lone cards in Needs you or Working that Idle will then show
    // (an escalated loop sits in Needs you with + Loops off, and would vanish instead).
    // Keyed by column too: a card that changes column mid-drag is a new card
    const on_board = new Set( model.board.map( row => row.thread_id ) )
    const spot = ( column, thread_id ) => `${ column }:${ thread_id }`
    const movable = new Set( !can_snooze() ? [] : [ `needs`, `working` ].flatMap( column => items[ column ]
        .filter( item => !item.group && !item.pending && on_board.has( item.thread_id ) )
        .map( item => spot( column, item.thread_id ) ) ) )

    // The card being dragged from this page (`column:thread_id`), and whether it hovers over Idle
    const [ dragged, set_dragged ] = useState( null )
    const [ over, set_over ] = useState( false )
    const armed = movable.has( dragged )

    // A drag ends wherever it lands. A live update can also move or remove the
    // card mid-drag: its dragend then fires on a detached node React never hears,
    // so the gesture ends as soon as the card leaves its spot
    useEffect( () => {
        if( !dragged ) return
        const end = () => {
            set_dragged( null )
            set_over( false )
        }
        if( !armed ) {
            end()
            return
        }
        window.addEventListener( `dragend`, end )
        window.addEventListener( `drop`, end )
        return () => {
            window.removeEventListener( `dragend`, end )
            window.removeEventListener( `drop`, end )
        }
    }, [ dragged, armed ] )

    const start = ( row, column ) => event => {
        // A text selection dragged out of the card stays a text drag
        if( event.target !== event.currentTarget ) return
        event.dataTransfer.setData( DRAG_TYPE, row.thread_id )
        // Still a link: dropping it on the tab strip keeps opening the thread
        event.dataTransfer.effectAllowed = `all`
        // The whole card follows the pointer (Safari would show the link's URL)
        const box = event.currentTarget.getBoundingClientRect()
        event.dataTransfer.setDragImage( event.currentTarget, event.clientX - box.left, event.clientY - box.top )
        set_dragged( spot( column, row.thread_id ) )
        set_over( false )
    }

    // Idle takes this page's own drag only; dragenter and dragover must cancel for a drop to fire
    const accept = event => {
        if( !armed || !event.dataTransfer.types.includes( DRAG_TYPE ) ) return
        event.preventDefault()
        event.dataTransfer.dropEffect = `move`
        set_over( true )
    }
    const drop_zone = {
        onDragEnter: accept,
        onDragOver: accept,
        // Crossing onto a card inside is not leaving (Safari sends no relatedTarget, so ask the box)
        onDragLeave: event => {
            if( !armed ) return
            if( event.relatedTarget ) return !event.currentTarget.contains( event.relatedTarget ) && set_over( false )
            const box = event.currentTarget.getBoundingClientRect()
            const inside = event.clientX > box.left && event.clientX < box.right && event.clientY > box.top && event.clientY < box.bottom
            if( !inside ) set_over( false )
        },
        onDrop: event => {
            if( !event.dataTransfer.types.includes( DRAG_TYPE ) ) return
            // Ours either way: a refused card link must not navigate (Firefox opens dropped links)
            event.preventDefault()
            // Another tab's card, or one that changed under the pointer: not ours to snooze
            const thread_id = event.dataTransfer.getData( DRAG_TYPE )
            if( armed && dragged.endsWith( `:${ thread_id }` ) ) snooze( thread_id, Date.now() + IDLE_SNOOZE_MS )
        },
    }

    return <Columns>
        { BOARD_COLUMNS.map( column => {
            const target = column === `idle` && armed
            return <Column
                aria-label={ COLUMN_TITLES[ column ] }
                data-drop={ target ? over ? `over` : `ready` : undefined }
                key={ column }
                { ...column === `idle` && drop_zone }
            >
                { /* Needs you counts what needs you; the others count the threads they show (a group's siblings sit with it). Armed, Idle says what a drop does */ }
                <h2>{ COLUMN_TITLES[ column ] } · { target ? `drop to snooze 24h` : column === `needs` ? columns.needs.length : items[ column ].reduce( ( total, item ) => total + ( item.group ? item.rows.length : 1 ), 0 ) }</h2>
                { items[ column ].map( item => item.group
                    ? <GroupCard group={ item.group } key={ item.key } rows={ item.rows } />
                    : <ThreadCard key={ item.thread_id } onDragStart={ movable.has( spot( column, item.thread_id ) ) ? start( item, column ) : undefined } row={ item } /> ) }
            </Column>
        } ) }
    </Columns>
}

const Deck = styled.div`
    display: grid;
    gap: 1rem;
    justify-items: stretch;
`

const Stack = styled.div`
    display: grid;
    position: relative;

    > * { grid-area: 1 / 1; }
    > div:not(:last-child) { opacity: 0.6; pointer-events: none; transform: translateY(0.5rem) scale(0.97); }
`

const Top = styled.div`
    touch-action: pan-y;
    transition: ${ ( { $dragging } ) => $dragging ? `none` : `transform 240ms cubic-bezier(0.2, 0.8, 0.2, 1)` };

    > a { min-height: 12rem; }
`

const DeckActions = styled.div`
    display: grid;
    gap: 0.75rem;
    grid-template-columns: 1fr 1fr;

    button { justify-content: center; }
    p { color: var(--muted); font-size: 0.8125rem; grid-column: 1 / -1; margin: 0; text-align: center; }
`

const Empty = styled.div`
    align-items: center;
    display: grid;
    gap: 0.5rem;
    justify-items: center;
    padding: 3rem 1rem;
    text-align: center;

    svg { color: var(--primary); height: 2rem; width: 2rem; }
    h2 { font-size: 1.25rem; margin: 0; }
    p { color: var(--muted); margin: 0; }
`

/** Phone: one card at a time. Swipe right = done (mark read), left = archive (asks first). */
function SwipeDeck( { rows } ) {
    const [ skipped, set_skipped ] = useState( [] )
    const queue = rows.filter( row => !skipped.includes( row.thread_id ) )
    const top = queue[ 0 ]
    const done = () => {
        if( !top ) return
        set_skipped( [ ...skipped, top.thread_id ] )
        mark_read( top.session )
    }
    // Archive asks first (with an optional note); an archived thread leaves
    // Needs you on its own, a cancelled one stays on top
    const put_away = () => top && archive( top.session )
    const { offset, bind } = use_swipe( { right: done, left: put_away } )

    if( !top ) return <Empty><CircleCheck aria-hidden="true" strokeWidth={ 1.5 } /><h2>All clear</h2><p>Nothing needs you right now.</p></Empty>

    return <Deck aria-label="Needs you" aria-roledescription="card deck">
        <Stack>
            { queue.slice( 1, 3 ).reverse().map( row => <div aria-hidden="true" key={ row.thread_id }><ThreadCard lines={ 4 } menu={ false } row={ row } tabIndex={ -1 } /></div> ) }
            <Top $dragging={ offset !== 0 } style={ { transform: `translateX(${ offset }px) rotate(${ offset / 30 }deg)` } } { ...bind }>
                <ThreadCard lines={ 6 } row={ top } />
            </Top>
        </Stack>
        <DeckActions>
            <Button $quiet onClick={ put_away } type="button"><Archive aria-hidden="true" strokeWidth={ 1.5 } />Archive</Button>
            <Button onClick={ done } type="button"><Check aria-hidden="true" strokeWidth={ 1.5 } />Done</Button>
            <p>{ queue.length } waiting · swipe right for done, left to archive</p>
        </DeckActions>
    </Deck>
}

/**
 * Home, the Board. Phone: a swipe deck of Needs-you cards. Desktop: every
 * live thread as full-height status columns (Needs you first). Usage and
 * host live in Settings → System (and the sidebar footer).
 */
export function BoardPage() {
    const model = use_model()
    const desktop = use_desktop()
    const count = model.needs.length
    const loops = model.loops.length
    const all_users_shown = use_store( state => Boolean( state.me?.admin && state.users.length ) )
    const all_users = use_store( state => state.all_users )
    const live = `${ model.rows.length } live${ loops ? ` · ${ loops } ${ loops === 1 ? `loop` : `loops` } running` : `` }`

    return <Page $wide={ desktop }>
        <header>
            <div>
                <h1>Board</h1>
                <p>{ count ? `${ count } ${ count === 1 ? `thread needs` : `threads need` } you · ${ live }` : `${ live }, nothing waiting` }</p>
            </div>
            { desktop && <div className="actions">
                { /* Admin, once colleagues exist: everyone's threads (default) or only yours */ }
                { all_users_shown && <Chip icon={ Users } label="All users" on={ all_users } title={ all_users ? `Showing every user's threads: show only yours` : `Showing only your threads: show every user's` } toggle={ () => set_all_users( !all_users ) } /> }
                <Button onClick={ () => set_ui( { sheet: {} } ) } type="button"><Plus aria-hidden="true" strokeWidth={ 1.5 } />New thread</Button>
            </div> }
        </header>

        { desktop ? <BoardColumns /> : <SwipeDeck rows={ model.needs } /> }
    </Page>
}
