import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Check, CircleCheck, Moon, Newspaper, Plus } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { ThreadCard } from '../molecules/ThreadCard.jsx'
import { Overview } from '../molecules/Overview.jsx'
import { mark_read, shelve } from '../../modules/actions.js'
import { set_ui } from '../../modules/store.js'
import { use_model } from '../../modules/triage.js'
import { use_desktop } from '../../hooks/use_media.js'
import { use_swipe } from '../../hooks/use_swipe.js'

// align-content: start keeps rows content-sized in a tall pane (no stretched cards)
const Page = styled.div`
    align-content: start;
    display: grid;
    gap: 1.25rem;
    grid-template-columns: minmax(0, 1fr);
    margin: 0 auto;
    max-width: 52rem;
    padding: 1rem;

    > header { align-items: center; display: flex; flex-wrap: wrap; gap: 0.5rem 1rem; justify-content: space-between; }
    > header h1 { font-size: 1.625rem; margin: 0; }
    > header p { color: var(--muted); margin: 0.125rem 0 0; }
    > header > div:last-child { display: flex; gap: 0.5rem; }
`

const Grid = styled.div`
    align-content: start;
    display: grid;
    gap: 0.75rem;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 15rem), 1fr));
`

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

/** Phone: one card at a time. Swipe right = done (mark read), left = quiet. */
function SwipeDeck( { rows } ) {
    const [ skipped, set_skipped ] = useState( [] )
    const queue = rows.filter( row => !skipped.includes( row.thread_id ) )
    const top = queue[ 0 ]
    const done = () => {
        if( !top ) return
        set_skipped( [ ...skipped, top.thread_id ] )
        mark_read( top.session )
    }
    const later = () => {
        if( !top ) return
        set_skipped( [ ...skipped, top.thread_id ] )
        shelve( top.session )
    }
    const { offset, bind } = use_swipe( { right: done, left: later } )

    if( !top ) return <Empty><CircleCheck aria-hidden="true" strokeWidth={ 1.5 } /><h2>All clear</h2><p>Nothing needs you right now.</p></Empty>

    return <Deck aria-label="Needs you" aria-roledescription="card deck">
        <Stack>
            { queue.slice( 1, 3 ).reverse().map( row => <div aria-hidden="true" key={ row.thread_id }><ThreadCard lines={ 4 } row={ row } tabIndex={ -1 } /></div> ) }
            <Top $dragging={ offset !== 0 } style={ { transform: `translateX(${ offset }px) rotate(${ offset / 30 }deg)` } } { ...bind }>
                <ThreadCard lines={ 6 } row={ top } />
            </Top>
        </Stack>
        <DeckActions>
            <Button $quiet onClick={ later } type="button"><Moon aria-hidden="true" strokeWidth={ 1.5 } />Quiet</Button>
            <Button onClick={ done } type="button"><Check aria-hidden="true" strokeWidth={ 1.5 } />Done</Button>
            <p>{ queue.length } waiting · swipe right for done, left for quiet</p>
        </DeckActions>
    </Deck>
}

/**
 * Home. Phone: Inbox with a swipe deck of Needs-you cards. Desktop: the same
 * cards as a grid (open one, `e` for done and next) plus host and usage.
 */
export function InboxPage() {
    const model = use_model()
    const desktop = use_desktop()
    const count = model.needs.length

    return <Page>
        <header>
            <div>
                <h1>{ desktop ? `Needs you` : `Inbox` }</h1>
                <p>{ count ? `${ count } ${ count === 1 ? `thread needs` : `threads need` } you · ${ model.rows.length } live` : `${ model.rows.length } live threads, nothing waiting` }</p>
            </div>
            <div>
                <Button $quiet onClick={ () => set_ui( { brief: true } ) } type="button"><Newspaper aria-hidden="true" strokeWidth={ 1.5 } />Brief</Button>
                { desktop && <Button onClick={ () => set_ui( { sheet: {} } ) } type="button"><Plus aria-hidden="true" strokeWidth={ 1.5 } />New thread</Button> }
            </div>
        </header>

        { desktop
            ? count
                ? <Grid>{ model.needs.map( row => <ThreadCard key={ row.thread_id } row={ row } /> ) }</Grid>
                : <Empty><CircleCheck aria-hidden="true" strokeWidth={ 1.5 } /><h2>All clear</h2><p>Pick a thread on the left, or <Link to="/board">see the board</Link>.</p></Empty>
            : <SwipeDeck rows={ model.needs } /> }

        { desktop && model.containers && <Overview status={ { containers: model.containers, usage: model.usage } } /> }
    </Page>
}
