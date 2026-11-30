import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Bot, ChevronLeft, Circle, CircleCheck, CircleDot, Clock, Folder, Gauge, MessageCircleQuestion, Pencil, RotateCcw, TriangleAlert, UserRound, X } from 'lucide-react'
import styled from 'styled-components'
import { Badge } from '../atoms/Badge.jsx'
import { Button } from '../atoms/Button.jsx'
import { Monogram, AGENT_ACCENTS } from '../atoms/Monogram.jsx'
import { Notice } from '../atoms/Notice.jsx'
import { StatusGlyph } from '../atoms/StatusGlyph.jsx'
import { Composer } from '../molecules/Composer.jsx'
import { MarkdownMessage } from '../molecules/MarkdownMessage.jsx'
import { Popover } from '../molecules/Popover.jsx'
import { QueuePanel } from '../molecules/QueuePanel.jsx'
import { Timeline } from '../molecules/Timeline.jsx'
import { thread_menu } from '../molecules/thread_menu.js'
import { glyph_state, use_model } from '../../modules/triage.js'
import { host, recent_sends, refresh_detail, sent_preview, set_ui, use_store, watch_session, watch_thread, toast } from '../../modules/store.js'
import { rename, resume, set_notify } from '../../modules/actions.js'
import { ago, AGENT_NAMES, duration, compact_number } from '../../modules/format.js'
import { use_desktop } from '../../hooks/use_media.js'

const Page = styled.div`
    display: grid;
    grid-template-rows: auto minmax(0, 1fr) auto;
    height: 100%;
    min-height: 0;
`

const Header = styled.header`
    background: color-mix(in srgb, var(--background) 92%, transparent);
    backdrop-filter: blur(8px);
    border-bottom: 1px solid var(--line);
    border-top: 3px solid ${ ( { $accent } ) => $accent };
    display: grid;
    gap: 0.25rem;
    padding: max(0.5rem, env(safe-area-inset-top)) 1rem 0.625rem;
    z-index: 2;
`

const TitleRow = styled.div`
    align-items: center;
    display: flex;
    gap: 0.5rem;
    min-width: 0;

    h1 { font-size: 1.375rem; line-height: 1.25; margin: 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    form { display: flex; flex: 1; gap: 0.5rem; min-width: 0; }
    form input { border: 1px solid var(--accent); border-radius: 0.5rem; flex: 1; font-family: 'Montserrat Variable', system-ui, sans-serif; font-size: 1.25rem; min-width: 0; padding: 0.125rem 0.5rem; }
    > span:last-child { margin-left: auto; }
`

const Back = styled( Link )`
    align-items: center;
    border-radius: 999px;
    color: var(--primary);
    display: inline-flex;
    flex-shrink: 0;
    height: 2.75rem;
    justify-content: center;
    margin-left: -0.75rem;
    width: 2.75rem;

    svg { height: 1.5rem; width: 1.5rem; }
`

const Subtitle = styled.p`
    color: var(--muted);
    font-size: 0.875rem;
    margin: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
`

const Meta = styled.div`
    align-items: center;
    color: var(--muted);
    display: flex;
    flex-wrap: wrap;
    font-size: 0.8125rem;
    gap: 0.25rem 0.875rem;

    > span { align-items: center; display: inline-flex; gap: 0.3rem; min-width: 0; }
    svg { flex-shrink: 0; height: 0.875rem; width: 0.875rem; }
    @media (max-width: 47.99rem) { .notify-level { display: none; } }
    select { background: transparent; border: 1px solid var(--line); border-radius: 999px; color: var(--muted); font-size: 0.8125rem; padding: 0.125rem 0.5rem; }
`

const Scroll = styled.div`
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
`

const Body = styled.div`
    display: grid;
    gap: 1rem;
    grid-template-columns: minmax(0, 1fr);
    margin: 0 auto;
    max-width: 52rem;
    padding: 1rem 1rem 1.5rem;
`

const Card = styled.section`
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 0.75rem;
    display: grid;
    gap: 0.75rem;
    grid-template-columns: minmax(0, 1fr);
    padding: 0.875rem 1rem 1rem;

    > h2 { color: var(--muted); font-family: 'Nunito Variable', system-ui, sans-serif; font-size: 0.75rem; font-weight: 700; letter-spacing: 0.04em; margin: 0; text-transform: uppercase; }
    > p { margin: 0; max-width: 65ch; }
`

const Plan = styled.ul`
    display: grid;
    gap: 0.375rem;
    list-style: none;
    margin: 0;
    padding: 0;

    li { align-items: flex-start; display: flex; gap: 0.5rem; }
    li[data-status='done'] span { color: var(--muted); text-decoration: line-through; text-decoration-color: var(--line); }
    li[data-status='active'] span { font-weight: 600; }
    svg { color: var(--muted); flex-shrink: 0; height: 1rem; margin-top: 0.2rem; width: 1rem; }
    li[data-status='done'] svg, li[data-status='active'] svg { color: var(--primary); }
`

const Ask = styled( Card )`
    background: color-mix(in srgb, var(--accent) 10%, var(--surface));
    border-color: color-mix(in srgb, var(--accent) 45%, var(--line));

    > div:first-child { align-items: flex-start; display: flex; gap: 0.5rem; }
    > div:first-child svg { color: var(--primary); flex-shrink: 0; height: 1.25rem; margin-top: 0.125rem; width: 1.25rem; }
    > div:first-child p { margin: 0; white-space: pre-wrap; }
    > div:first-child small { color: var(--muted); display: block; font-size: 0.75rem; }
    > div:last-child { display: flex; flex-wrap: wrap; gap: 0.5rem; }
`

const Dock = styled.div`
    background: linear-gradient(transparent, var(--background) 0.75rem);
    margin: 0 auto;
    max-width: 52rem;
    padding: 0.5rem 1rem max(0.75rem, env(safe-area-inset-bottom));
    width: 100%;
`

const Skeleton = styled.div`
    background: linear-gradient(90deg, var(--soft) 25%, var(--hover) 50%, var(--soft) 75%) 0 0 / 200% 100%;
    border-radius: 0.75rem;
    height: ${ ( { $height } ) => $height };
    animation: sweep 1800ms linear infinite;
    @keyframes sweep { from { background-position: 100% 0; } to { background-position: -100% 0; } }
`

const Sends = styled.ul`
    color: var(--muted);
    display: grid;
    font-size: 0.8125rem;
    gap: 0.125rem;
    list-style: none;
    margin: 0 0 0.375rem;
    padding: 0 0.25rem;

    li { display: flex; gap: 0.5rem; min-width: 0; }
    strong { color: var(--text); flex-shrink: 0; font-weight: 600; }
    span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
`

const SEND_STATUS = { pending: `Queued`, claimed: `Delivering`, accepted: `Delivered to agent`, rejected: `Rejected`, failed: `Failed`, uncertain: `Delivery uncertain`, timed_out: `Timed out` }
const UNSETTLED = [ `pending`, `claimed` ]

const PLAN_ICONS = { done: CircleCheck, active: CircleDot, pending: Circle }

const BLOCKED = {
    auth: `Logged out on the host. Re-login there (babysit auth), then restart.`,
    limit: `Usage limit hit. Move it to another account from the ⋯ menu, or wait for the reset.`,
    dialog: `A dialog is waiting on screen. Check the debug drawer or send keys.`,
    continuation: `A continuation is pending; recover it on the host.`,
}

const empty = value => value === null || value === `` || Array.isArray( value ) && !value.length

/**
 * Summary (fresh state, every second) over detail (queue items, plan, reply,
 * terminal; refetched per revision). Empty summary fields fall back to detail.
 */
const merge_session = ( summary, detail ) => {
    if( !detail ) return summary
    const merged = Object.fromEntries( Object.entries( summary ).map( ( [ key, value ] ) => [ key, empty( value ) && !empty( detail[ key ] ) ? detail[ key ] : value ] ) )
    return { ...merged, queue: detail.queue.detailed ? detail.queue : summary.queue }
}

/** Header name: click the pencil (or ⋯ → Rename) to edit, Enter saves. */
function Name( { thread_id, name } ) {
    const editing = use_store( state => state.ui.rename === thread_id )
    const [ value, set_value ] = useState( name )

    useEffect( () => {
        if( editing ) set_value( name )
    }, [ editing ] )

    const stop = () => set_ui( { rename: null } )
    const save = event => {
        event.preventDefault()
        if( value.trim() && value.trim() !== name ) rename( thread_id, value.trim() )
        stop()
    }

    if( editing ) return <form onSubmit={ save }>
        <input aria-label="Thread name" autoFocus maxLength={ 80 } onBlur={ save } onChange={ event => set_value( event.target.value ) } onKeyDown={ event => event.key === `Escape` && stop() } value={ value } />
    </form>

    return <>
        <h1 title={ name }>{ name }</h1>
        <Button $bare $icon aria-label="Rename thread" onClick={ () => set_ui( { rename: thread_id } ) } type="button"><Pencil aria-hidden="true" strokeWidth={ 1.5 } /></Button>
    </>
}

/**
 * One thread as a status page (layout A): header, where we're at, latest
 * reply, asks, queue, TL;DR timeline, composer. Works for live threads and,
 * read-mostly, for closed ones from history (Resume instead of Send).
 * @param {Object} props
 * @param {string} props.thread_id - Thread to show
 */
export function ThreadView( { thread_id } ) {

    const desktop = use_desktop()
    const navigate = useNavigate()
    const model = use_model()
    const row = model.rows.find( candidate => candidate.thread_id === thread_id )
    const closed = !row && model.history.find( thread => thread.thread_id === thread_id )
    const summary_session = row?.session || null
    const session_id = summary_session?.session_id
    const detail = use_store( state => session_id ? state.details[ session_id ] : null )
    const thread = use_store( state => state.threads[ thread_id ] )
    const answer_id = use_store( state => state.ui.answer?.thread_id === thread_id ? state.ui.answer.ask_id : null )
    const composer_ref = useRef( null )

    useEffect( () => watch_thread( thread_id ), [ thread_id ] )
    useEffect( () => session_id ? watch_session( session_id ) : undefined, [ session_id ] )
    useEffect( () => set_ui( { cursor: thread_id } ), [ thread_id ] )

    // The detail has the queue items, plan and last reply; the summary is fresher for state
    const session = summary_session && merge_session( summary_session, detail?.session )
    const doc = thread?.doc
    const asks = model.asks.filter( ask => ask.thread_id === thread_id && ask.status === `open` )
    const answer = asks.find( ask => ask.id === answer_id ) || null

    // Text sends from this page, with the server's delivery status
    const sends = ( detail?.pending || [] ).filter( entry => sent_preview( entry.request_id ) )
    // Poll while a recent send has no final status yet (status changes move no revision)
    const settled = new Set( sends.filter( entry => !UNSETTLED.includes( entry.status ) ).map( entry => entry.request_id ) )
    const unsettled = Boolean( session_id ) && recent_sends( session_id ).some( request_id => !settled.has( request_id ) )
    useEffect( () => {
        if( !unsettled || !session_id ) return
        const timer = setInterval( () => refresh_detail( session_id ), 1_500 )
        return () => clearInterval( timer )
    }, [ unsettled, session_id ] )

    const respond = ask => {
        set_ui( { answer: { thread_id, ask_id: ask.id } } )
        setTimeout( () => composer_ref.current?.focus(), 0 )
    }
    const dismiss = ask => host( `ask`, { ask_id: ask.id, op: `dismiss` }, `Dismiss note` ).catch( error => toast( error.message, { error: true } ) )

    if( !row && !closed && !doc ) {
        if( thread?.error || model.rows.length || model.history.length ) return <Body>
            { !desktop && <Back aria-label="Back to threads" to="/threads"><ChevronLeft aria-hidden="true" strokeWidth={ 1.5 } /></Back> }
            <Notice $error role="alert">This thread is not live and not in history. It may have been closed long ago.</Notice>
        </Body>
        return <Body aria-busy="true"><Skeleton $height="5rem" /><Skeleton $height="8rem" /><Skeleton $height="12rem" /></Body>
    }

    const name = row?.name || closed?.name || doc?.name || thread_id
    const agent = session?.agent || closed?.agent
    const summary = doc?.summary || session?.summary || closed?.summary || ``
    const plan = session?.plan?.length ? session.plan : doc?.plan || []
    const last_reply = session?.last_message || [ ...doc?.entries || [] ].reverse().find( entry => entry.kind === `reply` )?.text || ``
    const cost = model.cost[ thread_id ]
    const stand_in = row || { thread_id, name, pinned: model.prefs.pins.includes( thread_id ), labels: model.prefs.labels[ thread_id ] || [], session: null }
    const modes = session?.modifiers || []
    const notify = model.prefs.notify[ thread_id ] || `needs`
    // No live session: the dispatcher-published host queue of the dormant thread
    const queue = session ? session.queue : doc?.queue || { paused: false, items: [] }
    const queue_known = !session || session.queue.detailed || !session.capabilities.includes( `queue` )

    return <Page>

        { /* Header: identity, state and the ⋯ menu */ }
        <Header $accent={ AGENT_ACCENTS[ agent ] || `var(--line)` }>
            <TitleRow>
                { !desktop && <Back aria-label="Back to threads" to="/threads"><ChevronLeft aria-hidden="true" strokeWidth={ 1.5 } /></Back> }
                <StatusGlyph state={ row ? glyph_state( row ) : `closed` } />
                <Name name={ name } thread_id={ thread_id } />
                <span><Popover items={ thread_menu( stand_in, { navigate, in_thread: true } ) } label="Thread actions" /></span>
            </TitleRow>
            { session?.title && <Subtitle>{ session.title }</Subtitle> }
            <Meta>
                { agent && <span><Monogram agent={ agent } />{ [ AGENT_NAMES[ agent ] || agent, session?.model, session?.effort ].filter( Boolean ).join( ` · ` ) }</span> }
                { ( session?.directory || closed?.directory ) && <span><Folder aria-hidden="true" strokeWidth={ 1.5 } />{ session?.directory || closed.directory }</span> }
                { session?.account && <span><UserRound aria-hidden="true" strokeWidth={ 1.5 } />{ session.account }</span> }
                { session?.started_at && <span title="Uptime"><Clock aria-hidden="true" strokeWidth={ 1.5 } />up { duration( Date.now() - session.started_at ) }</span> }
                { cost?.tokens > 0 && <span title="Tokens, and share of the account window this thread used"><Gauge aria-hidden="true" strokeWidth={ 1.5 } />{ compact_number( cost.tokens ) } tokens{ cost.percent !== null && cost.percent !== undefined ? ` · ${ cost.percent.toFixed( 1 ) }% of window` : `` }</span> }
                { closed && <span><Bot aria-hidden="true" strokeWidth={ 1.5 } />closed { ago( closed.closed_at ) } ago</span> }
                <label className="notify-level">
                    <span className="visually-hidden">Notify level</span>
                    <select aria-label="Notify level" onChange={ event => set_notify( thread_id, event.target.value ) } value={ notify }>
                        <option value="needs">Notify: needs me</option>
                        <option value="turn">Notify: every turn</option>
                        <option value="mute">Notify: muted</option>
                    </select>
                </label>
            </Meta>
            { ( modes.length > 0 || stand_in.labels.length > 0 || row?.old_helpers ) && <Meta>
                { stand_in.labels.map( label => <Badge $color={ model.prefs.label_colors[ label ] || `var(--accent)` } key={ label }>{ label }</Badge> ) }
                { modes.map( mode => <Badge key={ mode }>{ mode }</Badge> ) }
                { row?.old_helpers && <Badge title="Restart to update helpers"><TriangleAlert aria-hidden="true" strokeWidth={ 1.5 } />old helpers</Badge> }
            </Meta> }
        </Header>

        <Scroll>
            <Body>

                { /* State notices */ }
                { session?.status === `stuck` && <Notice $error role="alert">It called itself stuck. Read the latest reply, then answer or restart.</Notice> }
                { session?.status === `frozen` && <Notice>Frozen: the container is paused. Unfreeze from the ⋯ menu.</Notice> }
                { BLOCKED[ session?.blocked ] && <Notice $warning>{ BLOCKED[ session.blocked ] }</Notice> }
                { session && !session.capabilities.length && <Notice>This session runs an older Babysit: queue, keys and attachments are off. Restart session to enable them.</Notice> }
                { closed && <Notice>
                    This thread is closed. <Button onClick={ () => resume( closed ) } style={ { marginLeft: `0.5rem` } } type="button"><RotateCcw aria-hidden="true" strokeWidth={ 1.5 } />Resume</Button>
                </Notice> }

                { /* Asks: the agent's notes to you */ }
                { asks.map( ask => <Ask aria-label="Note from the agent" key={ ask.id }>
                    <div>
                        <MessageCircleQuestion aria-hidden="true" strokeWidth={ 1.5 } />
                        <div><small>Asked { ago( ask.created_at ) } ago</small><p>{ ask.text }</p></div>
                    </div>
                    <div>
                        <Button onClick={ () => respond( ask ) } type="button">Respond</Button>
                        <Button $quiet onClick={ () => dismiss( ask ) } type="button"><X aria-hidden="true" strokeWidth={ 1.5 } />Dismiss</Button>
                    </div>
                </Ask> ) }

                { /* Where we're at: summary + plan */ }
                { ( summary || plan.length > 0 ) && <Card aria-labelledby="where-heading">
                    <h2 id="where-heading">Where we're at</h2>
                    { summary && <p>{ summary }</p> }
                    { plan.length > 0 && <Plan aria-label="Plan">
                        { plan.map( ( step, index ) => {
                            const Icon = PLAN_ICONS[ step.status ] || Circle
                            return <li data-status={ step.status } key={ index }><Icon aria-label={ step.status } strokeWidth={ 1.5 } /><span>{ step.text }</span></li>
                        } ) }
                    </Plan> }
                </Card> }

                { /* Latest final reply */ }
                <Card aria-labelledby="reply-heading">
                    <h2 id="reply-heading">Latest reply</h2>
                    { session?.activity === `running` && last_reply && <Subtitle>Previous reply; it is working on the next.</Subtitle> }
                    { last_reply ? <MarkdownMessage>{ last_reply }</MarkdownMessage> : <Subtitle>No completed reply yet.</Subtitle> }
                </Card>

                { /* Queue */ }
                { queue_known && <QueuePanel queue={ queue } session={ session } thread_id={ thread_id } /> }

                { /* TL;DR timeline */ }
                <Card aria-labelledby="timeline-heading">
                    <h2 id="timeline-heading">Timeline</h2>
                    { doc ? <Timeline entries={ doc.entries } truncated={ doc.truncated } /> : thread?.error ? <Subtitle>Timeline appears once the host publishes this thread.</Subtitle> : <Skeleton $height="6rem" /> }
                </Card>

            </Body>
        </Scroll>

        { /* Composer */ }
        <Dock>
            { sends.length > 0 && <Sends aria-label="Recent sends" aria-live="polite">
                { sends.slice( -3 ).map( entry => <li key={ entry.request_id }>
                    <strong>{ SEND_STATUS[ entry.status ] || `Delivery unknown` }</strong>
                    <span>{ sent_preview( entry.request_id ) }</span>
                    { entry.message && <span>{ entry.message }</span> }
                </li> ) }
            </Sends> }
            <Composer answer={ answer } clear_answer={ () => set_ui( { answer: null } ) } key={ thread_id } session={ session } textarea_ref={ composer_ref } thread_id={ thread_id } />
        </Dock>

    </Page>

}
