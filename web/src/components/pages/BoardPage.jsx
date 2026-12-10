import { useState } from 'react'
import { Archive, Check, CircleCheck, Newspaper, Plus } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { ThreadCard } from '../molecules/ThreadCard.jsx'
import { archive, mark_read } from '../../modules/actions.js'
import { set_ui } from '../../modules/store.js'
import { column_of, use_model } from '../../modules/triage.js'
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
    > header > div:last-child { align-items: center; display: flex; flex-wrap: wrap; gap: 0.5rem; }
`

// Three full-height columns; below 64rem they stack, content-sized, and the page scrolls
const Columns = styled.div`
    display: grid;
    gap: 1rem;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    min-height: 0;

    @media (max-width: 64rem) { grid-template-columns: minmax(0, 1fr); }
`

const Column = styled.section`
    align-content: start;
    background: var(--soft);
    border-radius: 0.75rem;
    display: grid;
    gap: 0.5rem;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 0 0.75rem 0.75rem;

    @media (max-width: 64rem) { overflow-y: visible; }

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
        position: sticky;
        text-transform: uppercase;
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

/**
 * The status columns: needs / working / idle, read-only, no drag.
 * Loops join only when toggled in (+ Loops). An empty column stays empty.
 */
export function BoardColumns() {
    const model = use_model()
    return <Columns>
        { BOARD_COLUMNS.map( column => {
            const rows = column === `needs` ? model.needs : model.board.filter( row => board_column( row ) === column )
            return <Column aria-label={ COLUMN_TITLES[ column ] } key={ column }>
                <h2>{ COLUMN_TITLES[ column ] } · { rows.length }</h2>
                { rows.map( row => <ThreadCard key={ row.thread_id } row={ row } /> ) }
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
 * host live in Settings → System (and the sidebar footer). Brief lives here
 * only, in the header.
 */
export function BoardPage() {
    const model = use_model()
    const desktop = use_desktop()
    const count = model.needs.length
    const loops = model.loops.length
    const live = `${ model.rows.length } live${ loops ? ` · ${ loops } ${ loops === 1 ? `loop` : `loops` } running` : `` }`

    return <Page $wide={ desktop }>
        <header>
            <div>
                <h1>Board</h1>
                <p>{ count ? `${ count } ${ count === 1 ? `thread needs` : `threads need` } you · ${ live }` : `${ live }, nothing waiting` }</p>
            </div>
            <div>
                <Button $quiet onClick={ () => set_ui( { brief: true } ) } type="button"><Newspaper aria-hidden="true" strokeWidth={ 1.5 } />Brief</Button>
                { desktop && <Button onClick={ () => set_ui( { sheet: {} } ) } type="button"><Plus aria-hidden="true" strokeWidth={ 1.5 } />New thread</Button> }
            </div>
        </header>

        { desktop ? <BoardColumns /> : <SwipeDeck rows={ model.needs } /> }
    </Page>
}
