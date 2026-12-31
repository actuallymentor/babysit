import { Fragment, useEffect, useState } from 'react'
import { Plus, Users } from 'lucide-react'
import styled, { css } from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { Chip } from '../atoms/Chip.jsx'
import { GroupCard } from '../molecules/GroupCard.jsx'
import { RepoFilter } from '../molecules/RepoFilter.jsx'
import { ResetBar } from '../molecules/ResetBar.jsx'
import { QueuedThread } from '../molecules/QueuedThread.jsx'
import { ThreadCard } from '../molecules/ThreadCard.jsx'
import { can_keep_idle, keep_idle } from '../../modules/actions.js'
import { order_by_repo, repo_of } from '../../modules/repos.js'
import { filter_board } from '../../modules/repo_filter.js'
import { set_all_users, set_repo_filter, set_ui, use_store } from '../../modules/store.js'
import { board_items, column_of, use_model } from '../../modules/triage.js'
import { use_desktop } from '../../hooks/use_media.js'

// Phones, upright and sideways: the columns stack and the page scrolls
const stacked = rules => css`
    @media (max-width: 47.99rem), (pointer: coarse) and (max-height: 30rem) { ${ rules } }
`

// Wide: one viewport tall, header then the columns, each column scrolls on its
// own so moving cards never resize the board. Stacked: a normal scrolling page.
const Page = styled.div`
    display: grid;
    gap: 1.25rem;
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto minmax(0, 1fr);
    height: 100%;
    margin: 0 auto;
    max-width: 90rem;
    padding: 1rem;
    width: 100%;

    &:has(> [data-reset-bar]) { grid-template-rows: auto auto minmax(0, 1fr); }

    > header { align-items: center; display: flex; flex-wrap: wrap; gap: 0.5rem 1rem; justify-content: space-between; }
    > header h1 { font-size: 1.625rem; margin: 0; }
    > header p { color: var(--muted); margin: 0.125rem 0 0; }
    > header > .actions:empty { display: none; }
    > header > .actions { align-items: center; display: flex; flex-wrap: wrap; gap: 0.5rem; }

    /* Stacked: slim margins, and the heading shares one line with its counts */
    ${ stacked( `
        align-content: start;
        gap: 0.5rem;
        &, &:has(> [data-reset-bar]) { grid-template-rows: none; }
        height: auto;
        padding: 0.5rem 0.75rem 1rem;
        /* The filter stays on this line; the counts wrap under the title instead */
        > header { flex-wrap: nowrap; }
        > header > div:first-child { align-items: baseline; display: flex; flex-wrap: wrap; gap: 0 0.625rem; }
        > header h1 { font-size: 1.25rem; }
        > header p { font-size: 0.875rem; margin: 0; }
    ` ) }
`

// Three full-height columns that never get narrower than a readable card: where they
// do not fit (tablets, narrow windows) they scroll sideways, up to the board's edges.
// Or stacked and content-sized
const Columns = styled.div`
    display: grid;
    gap: 1rem;
    /* 90%: with enlarged text a column still fits the screen, and the next one peeks in */
    grid-template-columns: repeat(3, minmax(min(20rem, 90%), 1fr));
    grid-template-rows: minmax(0, 1fr);
    margin: 0 -1rem;
    min-height: 0;
    overflow-x: auto;
    /* No overscroll-behavior here: containing the x-axis kills Mac swipe-back over the whole
       board, even where the columns fit and nothing scrolls */
    padding: 0 1rem;
    scroll-padding: 0 1rem;

    /* Stacked: as tall as its cards (min-height 0 would squash them on a short landscape phone) */
    ${ stacked( `gap: 0.5rem; grid-template-columns: minmax(0, 1fr); grid-template-rows: none; margin: 0; min-height: auto; overflow-x: visible; padding: 0;` ) }
`

const Column = styled.section`
    align-content: start;
    background: var(--soft);
    border-radius: 0.75rem;
    display: grid;
    gap: 0.5rem;
    /* Full height for every row: in an overflowing column the clipped heading would shrink to its padding */
    grid-auto-rows: max-content;
    min-height: 0;
    overflow-y: auto;
    padding: 0 0.75rem 0.75rem;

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
        z-index: 2;
    }

    /* Stacked: no panel, the cards sit on the page */
    ${ stacked( `
        background: none;
        border-radius: 0;
        gap: 0.375rem;
        min-height: auto;
        overflow-y: visible;
        padding: 0;
        h2 { background: var(--background); padding: 0.5rem 0.125rem 0.125rem; }
    ` ) }
`

// Under the cards in Needs you: what the repository filter keeps out of sight.
// It stays at the foot of the column while a long list scrolls behind it
const Missed = styled.button`
    background: var(--soft);
    bottom: 0;
    border: 1px dashed var(--border);
    border-radius: 0.5rem;
    color: var(--muted);
    cursor: pointer;
    font: inherit;
    font-size: 0.875rem;
    min-height: 2.75rem;
    padding: 0.375rem 0.75rem;
    position: sticky;
    text-align: left;
    z-index: 2;
    ${ stacked( `background: var(--background); position: static;` ) }

    b { color: var(--primary); font-weight: 600; white-space: nowrap; }
    &:hover { background: var(--hover); }
    &:focus-visible { box-shadow: 0 0 0 3px var(--halo); outline: none; }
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

// The drag payload: a thread id under our own type, so links and files dragged in are ignored
const DRAG_TYPE = `application/x-babysit-thread`

/**
 * The status columns: needs / working / idle. Loops join only when toggled
 * in (+ Loops). An empty column stays empty.
 * Thread groups show as one card holding their agents' cards.
 * Drag a Needs you or Working thread card onto Idle and it stays there, whatever
 * its agent does, until you message it or take it out in its ⋯ menu
 * (not on phones; when the host stores that). Snooze in that menu sets a time instead.
 * @param {Object} props
 * @param {Object} props.board - What the repository filter lets through (repo_filter.js)
 */
export function BoardColumns( { board } ) {
    const model = use_model()
    const desktop = use_desktop()
    const { columns, missed } = board

    // Thread groups become one card, then all columns share one repo order.
    // Needs you keeps its priority ranking inside each repo
    const items = order_by_repo( board_items( columns, BOARD_COLUMNS ) )

    // Not on phones, as ever: there a drag is a hold gone astray.
    // What can go to Idle: lone cards in Needs you or Working that Idle will then show
    // (an escalated loop sits in Needs you with + Loops off, and would vanish instead).
    // Keyed by column too: a card that changes column mid-drag is a new card
    const on_board = new Set( model.board.map( row => row.thread_id ) )
    const spot = ( column, thread_id ) => `${ column }:${ thread_id }`
    const movable = new Set( !desktop || !can_keep_idle() ? [] : [ `needs`, `working` ].flatMap( column => items[ column ]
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
        const card = event.currentTarget.closest( `[data-thread]` )
        const box = card.getBoundingClientRect()
        event.dataTransfer.setDragImage( card, event.clientX - box.left, event.clientY - box.top )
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
            // Another tab's card, or one that changed under the pointer: not ours to move
            const thread_id = event.dataTransfer.getData( DRAG_TYPE )
            if( armed && dragged.endsWith( `:${ thread_id }` ) ) keep_idle( thread_id )
        },
    }

    return <Columns data-columns="">
        { BOARD_COLUMNS.map( column => {
            const target = column === `idle` && armed
            // Queued launches rest at the end of Idle; one that could not start leads Needs you
            const queued = column === `needs` ? board.failed : column === `idle` ? board.queued : []
            const queued_cards = queued.map( entry => <QueuedThread card entry={ entry } key={ entry.id } /> )
            return <Column
                aria-label={ COLUMN_TITLES[ column ] }
                data-drop={ target ? over ? `over` : `ready` : undefined }
                key={ column }
                { ...column === `idle` && drop_zone }
            >
                { /* Needs you counts what needs you; the others count the threads they show (a group's siblings sit with it). Armed, Idle says what a drop does */ }
                <h2>{ COLUMN_TITLES[ column ] } · { target ? `drop to keep here` : column === `needs` ? columns.needs.length + queued.length : queued.length + items[ column ].reduce( ( total, item ) => total + ( item.group ? item.rows.length : 1 ), 0 ) }</h2>
                { column === `needs` && queued_cards }
                { items[ column ].map( ( item, index, all ) => {
                    // An empty row doubles the gap where the next repo starts
                    const next_repo = index > 0 && repo_of( item ) !== repo_of( all[ index - 1 ] )
                    return <Fragment key={ item.key || item.thread_id }>
                        { next_repo && <div aria-hidden="true" /> }
                        { item.group
                            ? <GroupCard group={ item.group } rows={ item.rows } />
                            : <ThreadCard onDragStart={ movable.has( spot( column, item.thread_id ) ) ? start( item, column ) : undefined } row={ item } /> }
                    </Fragment>
                } ) }
                { column === `idle` && queued_cards }
                { column === `needs` && missed > 0 && <Missed data-missed="" onClick={ () => set_repo_filter( [] ) } type="button">{ missed }{ board.needs ? ` more` : `` } { missed === 1 ? `needs` : `need` } you in other repositories. <b>Show all</b></Missed> }
            </Column>
        } ) }
    </Columns>
}

/**
 * Home, the Board: live threads by status, Needs you first. Full-height
 * columns side by side, scrolling sideways where they do not fit; phones stack them in one page.
 * Usage and host live in Settings → System (and the sidebar footer).
 */
export function BoardPage() {
    const model = use_model()
    const desktop = use_desktop()
    const ticked = use_store( state => state.repo_filter )
    const loops = model.loops.length
    const all_users_shown = use_store( state => Boolean( state.me?.admin && state.users.length ) )
    const all_users = use_store( state => state.all_users )
    const live = `${ model.rows.length } live${ loops ? ` · ${ loops } ${ loops === 1 ? `loop` : `loops` }` : `` }`

    const board = filter_board( {
        columns: Object.fromEntries( BOARD_COLUMNS.map( column => [ column, column === `needs` ? model.needs : model.board.filter( row => board_column( row ) === column ) ] ) ),
        failed: model.queued_failed,
        queued: model.queued.filter( entry => entry.state !== `failed` ),
    }, ticked )
    const count = board.needs
    // Filtered: what shows here. "Nothing waiting" would be a lie then
    const status = ticked.length ? `${ board.shown } shown` : count ? live : `${ live }, nothing waiting`

    return <Page>
        <header>
            <div>
                <h1>Board</h1>
                <p>{ count ? `${ count } ${ count === 1 ? `needs` : `need` } you · ` : `` }{ status }</p>
            </div>
            <div className="actions">
                <RepoFilter repos={ board.repos } />
                { /* Admin, once colleagues exist: everyone's threads (default) or only yours */ }
                { /* Phones have New in the tab bar, All users on the Threads page */ }
                { desktop && all_users_shown && <Chip icon={ Users } label="All users" on={ all_users } title={ all_users ? `Showing every user's threads: show only yours` : `Showing only your threads: show every user's` } toggle={ () => set_all_users( !all_users ) } /> }
                { desktop && <Button onClick={ () => set_ui( { sheet: {} } ) } type="button"><Plus aria-hidden="true" strokeWidth={ 1.5 } />New thread</Button> }
            </div>
        </header>

        <ResetBar />
        <BoardColumns board={ board } />
    </Page>
}
