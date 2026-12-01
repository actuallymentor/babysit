import { Link, useNavigate } from 'react-router-dom'
import { CircleCheck, Clock, Hourglass, ListOrdered, MessageCircleQuestion, Repeat, TriangleAlert, X } from 'lucide-react'
import styled from 'styled-components'
import { Badge } from '../atoms/Badge.jsx'
import { Button } from '../atoms/Button.jsx'
import { Notice } from '../atoms/Notice.jsx'
import { ThreadCard } from '../molecules/ThreadCard.jsx'
import { Overview } from '../molecules/Overview.jsx'
import { BOARD_COLUMNS, column_of, use_model } from '../../modules/triage.js'
import { host, set_ui, toast, use_store } from '../../modules/store.js'
import { ago, clock } from '../../modules/format.js'

const Page = styled.div`
    align-content: start;
    display: grid;
    gap: 1.25rem;
    grid-template-columns: minmax(0, 1fr);
    margin: 0 auto;
    max-width: ${ ( { $wide } ) => $wide ? `90rem` : `52rem` };
    padding: 1rem;

    > header h1 { font-size: 1.625rem; margin: 0; }
    > header p { color: var(--muted); margin: 0.125rem 0 0; }
    h2 { font-size: 1.0625rem; margin: 0; }
`

const List = styled.ul`
    display: grid;
    gap: 0.5rem;
    list-style: none;
    margin: 0;
    padding: 0;
`

const Item = styled.li`
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 0.75rem;
    display: grid;
    gap: 0.5rem;
    padding: 0.75rem 1rem;

    > div:first-child { align-items: center; color: var(--muted); display: flex; flex-wrap: wrap; font-size: 0.8125rem; gap: 0.25rem 0.75rem; }
    > div:first-child a { color: var(--primary); font-weight: 600; }
    p { margin: 0; overflow-wrap: anywhere; white-space: pre-wrap; }
    > div:last-child { display: flex; flex-wrap: wrap; gap: 0.5rem; }
    svg { height: 0.875rem; width: 0.875rem; }
`

// ── Board ───────────────────────────────────────────────────────────

const Columns = styled.div`
    display: grid;
    gap: 1rem;
    grid-template-columns: repeat(4, minmax(0, 1fr));

    @media (max-width: 64rem) { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    @media (max-width: 40rem) { grid-template-columns: minmax(0, 1fr); }
`

const Column = styled.section`
    align-content: start;
    background: var(--soft);
    border-radius: 0.75rem;
    display: grid;
    gap: 0.5rem;
    padding: 0.75rem;

    h2 { color: var(--muted); font-family: 'Nunito Variable', system-ui, sans-serif; font-size: 0.75rem; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; }
    p { color: var(--muted); font-size: 0.875rem; margin: 0; }
`

const COLUMN_TITLES = { needs: `Needs you`, running: `Running`, waiting: `Waiting`, idle: `Idle` }

/**
 * The status columns: needs / running / waiting / idle, read-only, no drag.
 * Loops and quiet threads join only when toggled in (+ Loops / + Quiet).
 * Shared by the State board and the desktop home.
 */
export function BoardColumns() {
    const model = use_model()
    return <Columns>
        { BOARD_COLUMNS.map( column => {
            const rows = column === `needs` ? model.needs : model.board.filter( row => column_of( row ) === column )
            return <Column aria-label={ COLUMN_TITLES[ column ] } key={ column }>
                <h2>{ COLUMN_TITLES[ column ] } · { rows.length }</h2>
                { rows.map( row => <ThreadCard key={ row.thread_id } row={ row } /> ) }
                { rows.length === 0 && <p>None</p> }
            </Column>
        } ) }
    </Columns>
}

/** State board page: the status columns on their own. */
export function BoardPage() {
    const model = use_model()
    return <Page $wide>
        <header><h1>State board</h1><p>{ model.rows.length } live threads</p></header>
        <BoardColumns />
    </Page>
}

// ── Asks ────────────────────────────────────────────────────────────

/** Every ask across repos: open first (Respond / Dismiss), recent closed below. */
export function AsksPage() {
    const model = use_model()
    const navigate = useNavigate()
    const open = model.asks.filter( ask => ask.status === `open` ).sort( ( first, second ) => ( second.created_at || 0 ) - ( first.created_at || 0 ) )
    const closed = model.asks.filter( ask => ask.status !== `open` ).slice( 0, 20 )
    const live = new Set( model.rows.map( row => row.thread_id ) )

    const respond = ask => {
        set_ui( { answer: { thread_id: ask.thread_id, ask_id: ask.id } } )
        navigate( `/t/${ ask.thread_id }` )
    }
    const dismiss = ask => host( `ask`, { ask_id: ask.id, op: `dismiss` }, `Dismiss note` ).catch( error => toast( error.message, { error: true } ) )

    return <Page>
        <header><h1>Asks</h1><p>Notes agents left for you with <code>babysit ask</code>, per repo</p></header>
        { open.length === 0 && <Notice>No open asks.</Notice> }
        <List aria-label="Open asks">
            { open.map( ask => <Item key={ ask.id }>
                <div>
                    <MessageCircleQuestion aria-hidden="true" strokeWidth={ 1.5 } />
                    <span>{ ask.repo_name || ask.repo_key }</span>
                    { live.has( ask.thread_id ) ? <Link to={ `/t/${ ask.thread_id }` }>{ model.rows.find( row => row.thread_id === ask.thread_id )?.name }</Link> : <span>thread closed</span> }
                    <span>{ ago( ask.created_at ) } ago</span>
                </div>
                <p>{ ask.text }</p>
                <div>
                    <Button onClick={ () => respond( ask ) } type="button">Respond</Button>
                    <Button $quiet onClick={ () => dismiss( ask ) } type="button"><X aria-hidden="true" strokeWidth={ 1.5 } />Dismiss</Button>
                </div>
            </Item> ) }
        </List>
        { closed.length > 0 && <>
            <h2>Closed</h2>
            <List aria-label="Closed asks">
                { closed.map( ask => <Item key={ ask.id }>
                    <div><CircleCheck aria-hidden="true" strokeWidth={ 1.5 } /><span>{ ask.repo_name || ask.repo_key }</span><span>{ ask.status }</span>{ ask.delivery?.state && <span>answer { ask.delivery.state === `pending` ? `waiting for a session` : ask.delivery.state }</span> }</div>
                    <p>{ ask.text }</p>
                    { ask.response && <p style={ { color: `var(--muted)` } }>Answer: { ask.response }</p> }
                </Item> ) }
            </List>
        </> }
    </Page>
}

// ── Outbox ──────────────────────────────────────────────────────────

const TRIGGER_ICONS = { idle: Hourglass, at: Clock, repeat: Repeat }

/** Everything waiting to go out: queue items across threads, and unsent offline requests. */
export function OutboxPage() {
    const model = use_model()
    const outbox = use_store( state => state.outbox )
    const details = use_store( state => state.details )
    const docs = use_store( state => state.threads )

    // Summaries carry counts; items come from any detail (live) or thread doc (dormant) we hold
    const live = model.rows.filter( row => row.session.queue.count > 0 ).map( row => ( {
        thread_id: row.thread_id, name: row.name, ...row.session.queue,
        items: details[ row.session.session_id ]?.session?.queue.items,
    } ) )
    const dormant = model.history.filter( thread => thread.queue.count > 0 ).map( thread => ( {
        thread_id: thread.thread_id, name: thread.name || thread.thread_id, ...thread.queue, dormant: true,
        items: docs[ thread.thread_id ]?.doc?.queue?.items,
    } ) )
    const threads = [ ...live, ...dormant ]

    return <Page>
        <header><h1>Outbox</h1><p>Queued messages across threads, and sends waiting for the connection</p></header>

        { outbox.length > 0 && <>
            <h2>Waiting for the connection</h2>
            <List aria-label="Offline sends">
                { outbox.map( entry => <Item key={ entry.body.request_id }>
                    <div><TriangleAlert aria-hidden="true" strokeWidth={ 1.5 } /><span>{ entry.label }</span></div>
                    { entry.body.text && <p>{ entry.body.text }</p> }
                </Item> ) }
            </List>
        </> }

        { threads.length === 0 && outbox.length === 0 && <Notice>Nothing queued anywhere.</Notice> }
        <List aria-label="Queued messages">
            { threads.map( thread => {
                const items = thread.items?.filter( item => item.state !== `delivered` )
                const { count, paused, uncertain } = thread
                return <Item key={ thread.thread_id }>
                    <div>
                        <ListOrdered aria-hidden="true" strokeWidth={ 1.5 } />
                        <Link to={ `/t/${ thread.thread_id }` }>{ thread.name }</Link>
                        <span>{ count } queued</span>
                        { thread.dormant && <Badge title="Delivers when the thread runs again">dormant</Badge> }
                        { paused && <Badge>paused</Badge> }
                        { uncertain > 0 && <Badge $color="var(--warning)">{ uncertain } uncertain</Badge> }
                    </div>
                    { items?.map( item => {
                        const Icon = TRIGGER_ICONS[ item.trigger ]
                        return <p key={ item.id }><Icon aria-hidden="true" strokeWidth={ 1.5 } /> { item.trigger === `at` ? clock( Date.parse( item.at ) ) : item.trigger } · { item.text }</p>
                    } ) }
                </Item>
            } ) }
        </List>
    </Page>
}

// ── About ───────────────────────────────────────────────────────────

/** Versions (app, host, per-thread helpers), host load and account usage. */
export function AboutPage() {
    const model = use_model()
    const old = model.rows.filter( row => row.old_helpers )

    return <Page>
        <header><h1>About</h1><p>Babysit web { __APP_VERSION__ }{ model.fleet?.version ? ` · host ${ model.fleet.version }` : `` }</p></header>
        { old.length > 0 && <Notice $warning>{ old.length } { old.length === 1 ? `thread runs` : `threads run` } older helpers; restart to update: { old.map( row => row.name ).join( `, ` ) }</Notice> }
        <List aria-label="Thread versions">
            { model.rows.map( row => <Item key={ row.thread_id }>
                <div>
                    <Link to={ `/t/${ row.thread_id }` }>{ row.name }</Link>
                    { Object.entries( row.session.versions ).map( ( [ name, version ] ) => <span key={ name }>{ name } { version }</span> ) }
                    { !Object.keys( row.session.versions ).length && <span>versions not published</span> }
                    { row.old_helpers && <Badge><TriangleAlert aria-hidden="true" strokeWidth={ 1.5 } />old</Badge> }
                </div>
            </Item> ) }
        </List>
        { model.containers && <Overview status={ { containers: model.containers, usage: model.usage } } /> }
        <p><Link to="/api-docs">API docs</Link></p>
    </Page>
}
