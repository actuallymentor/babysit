import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ArrowRight, BellOff, Bot, Check, ChevronDown, ListChecks, SquareTerminal, ChevronLeft, Circle, CircleCheck, CircleDot, Clock, Folder, Gauge, Hash, MailOpen, MessageCircleQuestion, Pencil, Pin, PinOff, RotateCcw, TriangleAlert, UserRound, X } from 'lucide-react'
import styled from 'styled-components'
import { Badge } from '../atoms/Badge.jsx'
import { Button } from '../atoms/Button.jsx'
import { Monogram, AGENT_ACCENTS } from '../atoms/Monogram.jsx'
import { Notice } from '../atoms/Notice.jsx'
import { StatusGlyph } from '../atoms/StatusGlyph.jsx'
import { Composer } from '../molecules/Composer.jsx'
import { Popover } from '../molecules/Popover.jsx'
import { QueueChip, QueuePanel, waiting_items } from '../molecules/QueuePanel.jsx'
import { Timeline, sending } from '../molecules/Timeline.jsx'
import { thread_menu } from '../molecules/thread_menu.js'
import { display_name, glyph_state, use_model } from '../../modules/triage.js'
import { forget_send, host, recent_sends, refresh_detail, remember_send, sent_send, set_ui, submit, use_store, watch_session, watch_thread, toast } from '../../modules/store.js'
import { answer_question, mark_read, rename, resume, toggle_pin } from '../../modules/actions.js'
import { can, message_op, new_request_id } from '../../modules/data.js'
import { read_seen, write_seen } from '../../modules/drafts.js'
import { ago, AGENT_NAMES, duration, compact_number } from '../../modules/format.js'
import { use_desktop } from '../../hooks/use_media.js'

const Page = styled.div`
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto auto minmax(0, 1fr) auto;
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
    > svg { color: var(--muted); flex-shrink: 0; height: 1rem; width: 1rem; }
`

// Mark read, Pin and ⋯ at the row's end
const Actions = styled.div`
    align-items: center;
    display: flex;
    flex-shrink: 0;
    gap: 0.25rem;
    margin-left: auto;
`

// Icon button whose label slides out on hover or keyboard focus
const Expanding = styled( Button )`
    gap: 0;
    min-width: 2rem;
    padding: 0 0.5rem;

    > span { max-width: 0; overflow: hidden; transition: max-width 200ms ease, margin 200ms ease; white-space: nowrap; }
    &:hover > span, &:focus-visible > span { margin-left: 0.375rem; max-width: 8rem; }
    @media (prefers-reduced-motion: reduce) { > span { transition: none; } }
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

const Meta = styled.div`
    align-items: center;
    color: var(--muted);
    display: flex;
    flex-wrap: wrap;
    font-size: 0.8125rem;
    gap: 0.25rem 0.875rem;

    > span { align-items: center; display: inline-flex; gap: 0.3rem; min-width: 0; }
    svg { flex-shrink: 0; height: 0.875rem; width: 0.875rem; }
`

// The bottom fades out under the composer, so cut-off content reads as scrollable
const Scroll = styled.div`
    mask-image: linear-gradient(to bottom, black calc(100% - 1.5rem), transparent);
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
`

// Where we're at, pinned under the header: one line until opened
const Strip = styled.section`
    border-bottom: 1px solid var(--line);
    background: var(--surface);

    > div { margin: 0 auto; max-width: 52rem; padding: 0 1rem; }
    > div > button {
        align-items: center;
        background: none;
        border: 0;
        color: var(--text);
        cursor: pointer;
        display: flex;
        font: inherit;
        font-size: 0.875rem;
        gap: 0.5rem;
        margin: 0 -0.5rem;
        min-height: 2.5rem;
        padding: 0 0.5rem;
        text-align: left;
        width: calc(100% + 1rem);
    }
    > div > button:hover { background: var(--hover); }
    > div > button strong { color: var(--muted); flex-shrink: 0; font-family: 'Nunito Variable', system-ui, sans-serif; font-size: 0.75rem; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; }
    > div > button span { color: var(--muted); flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    > div > button small { color: var(--muted); flex-shrink: 0; font-size: 0.75rem; font-variant-numeric: tabular-nums; }
    > div > button svg { color: var(--muted); flex-shrink: 0; height: 1rem; transition: transform 160ms ease; width: 1rem; }
    > div > button[aria-expanded='true'] svg { transform: rotate(180deg); }
    > div > div { display: grid; gap: 0.75rem; max-height: 40vh; overflow-y: auto; padding: 0.25rem 0 0.875rem; }
    > div > div > p { margin: 0; max-width: 65ch; }
`

const Body = styled.div`
    display: grid;
    gap: 1rem;
    grid-template-columns: minmax(0, 1fr);
    margin: 0 auto;
    max-width: 52rem;
    padding: 1rem 1rem 2rem;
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

const QuestionCard = styled( Card )`
    background: color-mix(in srgb, var(--warning) 8%, var(--surface));
    border-color: color-mix(in srgb, var(--warning) 45%, var(--line));
    gap: 0.75rem;

    > header { align-items: flex-start; display: flex; gap: 0.5rem; }
    > header svg { color: var(--warning-text); flex-shrink: 0; height: 1.25rem; margin-top: 0.125rem; width: 1.25rem; }
    > header small { color: var(--muted); display: block; font-size: 0.75rem; }
    > header p { font-weight: 600; margin: 0; white-space: pre-wrap; }
    > footer { display: flex; flex-wrap: wrap; gap: 0.5rem; }
`

const Tabs = styled.ol`
    display: flex;
    flex-wrap: wrap;
    gap: 0.375rem;
    list-style: none;
    margin: 0;
    padding: 0;

    li { border: 1px solid var(--line); border-radius: 999px; color: var(--muted); font-size: 0.75rem; padding: 0.05rem 0.5rem; }
    li[data-done='true'] { color: var(--text); }
`

const Choices = styled.div`
    display: grid;
    gap: 0.375rem;

    button {
        align-items: flex-start;
        background: var(--surface);
        border: 1px solid var(--line);
        border-radius: 0.5rem;
        color: var(--text);
        cursor: pointer;
        display: grid;
        font: inherit;
        gap: 0 0.625rem;
        grid-template-columns: 1.5rem minmax(0, 1fr);
        padding: 0.5rem 0.75rem;
        text-align: left;
        transition: background 160ms ease, border-color 160ms ease;
    }
    button:hover:not(:disabled) { background: var(--hover); border-color: var(--accent); }
    button:disabled { cursor: progress; opacity: 0.6; }
    button[aria-pressed='true'], button[data-sent='true'] { border-color: var(--accent); }
    button[data-sent='true'] { background: color-mix(in srgb, var(--accent) 10%, var(--surface)); opacity: 1; }
    kbd { align-items: center; background: var(--soft); border-radius: 0.25rem; display: inline-flex; font-family: ui-monospace, monospace; font-size: 0.75rem; height: 1.5rem; justify-content: center; width: 1.5rem; }
    button[aria-pressed='true'] kbd { background: var(--primary); color: var(--on-primary); }
    span { display: grid; }
    small { color: var(--muted); font-size: 0.8125rem; }
`

const Context = styled.pre`
    background: var(--code-bg);
    border-radius: 0.5rem;
    color: var(--code-text);
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.75rem;
    line-height: 1.45;
    margin: 0;
    overflow-x: auto;
    padding: 0.5rem 0.75rem;
    white-space: pre;
`

const Status = styled.span`
    align-self: center;
    color: ${ ( { $warn } ) => $warn ? `var(--warning-text)` : `var(--muted)` };
    font-size: 0.8125rem;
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

const PLAN_ICONS = { done: CircleCheck, active: CircleDot, pending: Circle }

const BLOCKED = {
    auth: `Logged out on the host. Re-login there (babysit auth), then restart.`,
    limit: `Usage limit hit. Move it to another account from the ⋯ menu, or wait for the reset.`,
    dialog: `A dialog is waiting on screen. Open the terminal from the ⋯ menu to answer it.`,
    continuation: `A continuation is pending; recover it on the host.`,
}

// A sent answer locks the buttons until the pane moves on (or a few ticks pass)
const ANSWER_LOCK_MS = 5_000

/**
 * The numbered-choice dialog on the agent's pane, answerable with a click.
 * Every supported agent takes a digit as the answer: single choice submits,
 * multi choice toggles; free-text rows open the terminal. Each answer carries
 * the question's fingerprint, so a pane that moved on refuses it.
 */
function Question( { session } ) {
    const { question } = session
    const { fingerprint } = question
    // { key, fingerprint, stale }: what was tapped, for which dialog
    const [ sent, set_sent ] = useState( null )
    // Only a host fingerprint lets the monitor refuse a stale answer
    const answerable = can( session, `typing` ) && Boolean( fingerprint )
    const waiting = sent && sent.fingerprint === fingerprint && !sent.stale
    // A multi-select toggle keeps the fingerprint; checkmarks moving is the answer landing
    const marks = question.options.map( option => option.checked ).join()

    useEffect( () => {
        if( !sent ) return
        if( sent.fingerprint !== fingerprint || sent.marks !== marks ) return set_sent( null )
        if( sent.stale ) return
        const timer = setTimeout( () => set_sent( { ...sent, stale: true } ), ANSWER_LOCK_MS )
        return () => clearTimeout( timer )
    }, [ sent, fingerprint, marks ] )

    const terminal = typing => set_ui( { debug: session.session_id, typing } )
    const press = ( key, then ) => {
        set_sent( { key, fingerprint, marks } )
        answer_question( session, [ key ], fingerprint )
        then?.()
    }

    return <QuestionCard aria-label="Question from the agent" role="group">
        <header>
            <ListChecks aria-hidden="true" strokeWidth={ 1.5 } />
            <div>
                <small>{ question.review ? `Review before submitting` : question.multi ? `Pick any, then continue` : `Waiting on your answer` }</small>
                <p>{ question.text || `The agent is asking you to choose` }</p>
            </div>
        </header>
        { question.context.length > 0 && <Context aria-label="What it is asking about">{ question.truncated ? `…\n` : `` }{ question.context.join( `\n` ) }</Context> }
        { question.tabs.length > 1 && <Tabs aria-label="Questions">
            { question.tabs.map( ( tab, index ) => <li data-done={ tab.done && !tab.submit } key={ index }>{ tab.done && !tab.submit && <Check aria-hidden="true" size={ 12 } strokeWidth={ 2 } /> } { tab.label }</li> ) }
        </Tabs> }
        { !answerable && <Notice>This session runs an older monitor. Answer in the terminal, or restart the session to answer here.</Notice> }
        <Choices>
            { question.options.map( option => <button
                aria-pressed={ question.multi && option.checked !== null ? option.checked : undefined }
                data-sent={ waiting && sent.key === option.key }
                disabled={ !answerable || waiting }
                key={ option.key }
                // Free text: open the terminal to read, not live, so no typed key outruns the selection
                onClick={ () => press( option.key, option.free_text ? () => terminal( false ) : null ) }
                type="button"
            >
                <kbd>{ option.checked ? <Check aria-hidden="true" size={ 14 } strokeWidth={ 2 } /> : option.key }</kbd>
                <span>{ option.label }{ option.description && <small>{ option.description }</small> }</span>
            </button> ) }
        </Choices>
        <footer>
            { question.multi && question.tabs.length > 1 && <Button disabled={ !answerable || waiting } onClick={ () => press( `right` ) } type="button"><ArrowRight aria-hidden="true" strokeWidth={ 1.5 } />Next question</Button> }
            <Button $quiet onClick={ () => terminal( answerable ) } type="button"><SquareTerminal aria-hidden="true" strokeWidth={ 1.5 } />{ question.truncated ? `Open terminal for the full text` : `Open terminal` }</Button>
            { waiting && <Status role="status">Sent, waiting for the agent…</Status> }
            { sent?.stale && <Status $warn role="status">No change yet. It may have refused a changed question; check the terminal.</Status> }
        </footer>
    </QuestionCard>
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
function Name( { thread_id, heading } ) {
    const editing = use_store( state => state.ui.rename === thread_id )
    const [ value, set_value ] = useState( heading )

    useEffect( () => {
        if( editing ) set_value( heading )
    }, [ editing ] )

    // Enter, Escape and the blur that follows unmounting all end the edit:
    // only the first one counts, so Escape cancels and Enter saves once
    const done_ref = useRef( false )
    useEffect( () => {
        if( editing ) done_ref.current = false
    }, [ editing ] )

    const stop = () => {
        done_ref.current = true
        set_ui( { rename: null } )
    }
    const save = event => {
        event.preventDefault()
        if( done_ref.current ) return
        if( value.trim() && value.trim() !== heading ) rename( thread_id, value.trim() )
        stop()
    }
    const cancel = event => {
        if( event.key !== `Escape` ) return
        event.preventDefault()
        stop()
    }

    if( editing ) return <form onSubmit={ save }>
        <input aria-label="Thread name" autoFocus maxLength={ 80 } onBlur={ save } onChange={ event => set_value( event.target.value ) } onKeyDown={ cancel } value={ value } />
    </form>

    return <>
        <h1 title={ heading }>{ heading }</h1>
        <Button $bare $icon aria-label="Rename thread" onClick={ () => set_ui( { rename: thread_id } ) } type="button"><Pencil aria-hidden="true" strokeWidth={ 1.5 } /></Button>
    </>
}


/**
 * Open "Where we're at" only when you are catching up: never seen here, away
 * for 30+ minutes, or 2+ turns finished since you last looked.
 * @param {Object[]} entries - Thread entries
 * @param {number|null} seen - When this browser last showed the thread
 * @returns {boolean} Start expanded
 */
const catching_up = ( entries, seen ) => {
    if( !seen || Date.now() - seen >= 30 * 60_000 ) return true
    const since = kind => entries.filter( entry => entry.kind === kind && ( entry.at || 0 ) > seen ).length
    return ( since( `tldr` ) || since( `reply` ) ) >= 2
}

/**
 * One thread as a conversation: header, a pinned "where we're at" strip,
 * asks, then the stream (oldest at the top, latest reply right above the
 * composer). The queue is a chip in the composer row that opens the list.
 * Works for live threads and, read-mostly, for closed ones from history
 * (Resume instead of Send).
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
    // Follow new messages while you are at the bottom, as a messenger does
    const stick_ref = useRef( true )
    // The previous visit, read once before this one is stamped below
    const [ seen ] = useState( () => read_seen( thread_id ) )
    const [ strip, set_strip ] = useState( null )
    const [ queue_open, set_queue_open ] = useState( false )
    const [ dropped, set_dropped ] = useState( [] )

    // Stamp this visit (and its end) for the next one
    useEffect( () => {
        write_seen( thread_id )
        return () => write_seen( thread_id )
    }, [ thread_id ] )

    useEffect( () => watch_thread( thread_id ), [ thread_id ] )
    useEffect( () => session_id ? watch_session( session_id ) : undefined, [ session_id ] )
    useEffect( () => set_ui( { cursor: thread_id } ), [ thread_id ] )

    // The detail has the queue items, plan and last reply; the summary is fresher for state
    const session = summary_session && merge_session( summary_session, detail?.session )
    const doc = thread?.doc
    const asks = model.asks.filter( ask => ask.thread_id === thread_id && ask.status === `open` )
    const answer = asks.find( ask => ask.id === answer_id ) || null

    // Text sends from this page, with the server's delivery status
    const sends = ( detail?.pending || [] )
        .filter( entry => sent_send( entry.request_id ) && !dropped.includes( entry.request_id ) )
        .map( entry => ( { ...sent_send( entry.request_id ), ...entry } ) )
    // Poll while a recent send has no final status yet (status changes move no revision)
    const settled = new Set( sends.filter( entry => !sending( entry ) ).map( entry => entry.request_id ) )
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

    // A failed send leaves the stream when dropped, or is sent again as a new request
    const resending = useRef( new Set() )
    const drop = send => {
        forget_send( send.request_id )
        set_dropped( current => [ ...current, send.request_id ] )
    }
    const resend = send => {
        if( !session?.live ) return toast( `This thread is closed. Resume it to send.`, { error: true } )

        // One replacement per failed send: a second click while the first is in flight is ignored
        if( resending.current.has( send.request_id ) ) return
        resending.current.add( send.request_id )
        const operation = message_op( session, send.text, [] )
        operation.body.request_id = new_request_id()
        remember_send( operation.body.request_id, send.text, session.session_id )
        // The failed bubble stays until the replacement is in, so a failed resend loses nothing
        submit( operation, { label: `Resend` } )
            .then( () => {
                drop( send )
                return refresh_detail( session.session_id )
            } )
            .catch( error => {
                forget_send( operation.body.request_id )
                toast( `Resend: ${ error.message }`, { error: true } )
            } )
            .finally( () => resending.current.delete( send.request_id ) )
    }

    // Decide the strip once the thread document is in
    const entries = thread?.doc?.entries
    useEffect( () => {
        if( strip === null && entries ) set_strip( catching_up( entries, seen ) )
    }, [ entries, strip, seen ] )

    // Land at the latest reply and keep following while you are at the bottom:
    // any resize of the pane or its content re-pins. Opening an entry is
    // reading back, so it stops following until you scroll down again.
    const working = summary_session?.activity === `running`
    const [ scroll_element, set_scroll_element ] = useState( null )
    const pin = () => {
        if( scroll_element && stick_ref.current ) scroll_element.scrollTop = scroll_element.scrollHeight
    }
    // Your own send always brings you back to the bottom, as in a messenger
    const sends_ref = useRef( sends.length )
    useLayoutEffect( () => {
        if( sends.length > sends_ref.current ) stick_ref.current = true
        sends_ref.current = sends.length
    }, [ sends.length ] )
    useLayoutEffect( pin, [ scroll_element, entries?.length, sends.length, working ] )
    useEffect( () => {
        if( !scroll_element ) return
        const observer = new ResizeObserver( pin )
        observer.observe( scroll_element )
        if( scroll_element.firstElementChild ) observer.observe( scroll_element.firstElementChild )
        return () => observer.disconnect()
    }, [ scroll_element ] )
    // Scroll events land a frame late, after content may have grown: only a
    // move up lets go, reaching the bottom again picks it back up
    const last_top_ref = useRef( 0 )
    const follow = () => {
        const { scrollTop, scrollHeight, clientHeight } = scroll_element
        if( scrollHeight - scrollTop - clientHeight < 96 ) stick_ref.current = true
        else if( scrollTop < last_top_ref.current - 1 ) stick_ref.current = false
        last_top_ref.current = scrollTop
    }
    // Opening an entry is reading back: stop following until you scroll down again
    const release_follow = event => {
        if( event.target.closest( `[aria-expanded]` ) ) stick_ref.current = false
    }

    if( !row && !closed && !doc ) {
        if( thread?.error || model.rows.length || model.history.length ) return <Body>
            { !desktop && <Back aria-label="Back to threads" to="/threads"><ChevronLeft aria-hidden="true" strokeWidth={ 1.5 } /></Back> }
            <Notice $error role="alert">This thread is not live and not in history. It may have been closed long ago.</Notice>
        </Body>
        return <Body aria-busy="true"><Skeleton $height="5rem" /><Skeleton $height="8rem" /><Skeleton $height="12rem" /></Body>
    }

    const name = row?.name || closed?.name || doc?.name || thread_id
    const heading = display_name( name, session?.title )
    const agent = session?.agent || closed?.agent
    const summary = doc?.summary || session?.summary || closed?.summary || ``
    const plan = session?.plan?.length ? session.plan : doc?.plan || []
    const last_reply = session?.last_message || [ ...doc?.entries || [] ].reverse().find( entry => entry.kind === `reply` )?.text || ``
    const cost = model.cost[ thread_id ]
    const stand_in = row || { thread_id, name, pinned: model.prefs.pins.includes( thread_id ), labels: model.prefs.labels[ thread_id ] || [], session: null }
    const modes = session?.modifiers || []
    const muted = model.prefs.notify[ thread_id ] === `mute`
    const unread = Boolean( session?.live && ( session.unread || row?.needs ) )
    // No live session: the dispatcher-published host queue of the dormant thread
    const queue = session ? session.queue : doc?.queue || { paused: false, items: [] }
    const queue_known = !session || session.queue.detailed || !session.capabilities.includes( `queue` )
    const queued = queue_known && waiting_items( queue ).length > 0
    // An emptied queue closes its panel, so the next queued item doesn't pop it open again
    if( queue_open && queue_known && !queued ) set_queue_open( false )
    const plan_done = plan.filter( step => step.status === `done` ).length

    return <Page>

        { /* Header: identity, state and the ⋯ menu */ }
        <Header $accent={ AGENT_ACCENTS[ agent ] || `var(--line)` }>
            <TitleRow>
                { !desktop && <Back aria-label="Back to threads" to="/threads"><ChevronLeft aria-hidden="true" strokeWidth={ 1.5 } /></Back> }
                <StatusGlyph state={ row ? glyph_state( row ) : `closed` } />
                <Name heading={ heading } thread_id={ thread_id } />
                { muted && <BellOff aria-label="Notifications muted" role="img" strokeWidth={ 1.5 } /> }
                <Actions>
                    { unread && <Expanding $bare onClick={ () => mark_read( session ) } type="button"><MailOpen aria-hidden="true" strokeWidth={ 1.5 } /><span>Mark read</span></Expanding> }
                    <Expanding $bare onClick={ () => toggle_pin( thread_id ) } type="button">
                        { stand_in.pinned ? <PinOff aria-hidden="true" strokeWidth={ 1.5 } /> : <Pin aria-hidden="true" strokeWidth={ 1.5 } /> }<span>{ stand_in.pinned ? `Unpin` : `Pin` }</span>
                    </Expanding>
                    <Popover items={ thread_menu( stand_in, { navigate, in_thread: true } ) } label="Thread actions" />
                </Actions>
            </TitleRow>
            <Meta>
                { agent && <span><Monogram agent={ agent } />{ [ AGENT_NAMES[ agent ] || agent, session?.model, session?.effort ].filter( Boolean ).join( ` · ` ) }</span> }
                { ( session?.directory || closed?.directory ) && <span><Folder aria-hidden="true" strokeWidth={ 1.5 } />{ session?.directory || closed.directory }</span> }
                { heading !== name && <span title="Thread name"><Hash aria-hidden="true" strokeWidth={ 1.5 } />{ name }</span> }
                { session?.account && <span><UserRound aria-hidden="true" strokeWidth={ 1.5 } />{ session.account }</span> }
                { session?.started_at && <span title="Uptime"><Clock aria-hidden="true" strokeWidth={ 1.5 } />up { duration( Date.now() - session.started_at ) }</span> }
                { cost?.tokens > 0 && <span title="Tokens, and share of the account window this thread used"><Gauge aria-hidden="true" strokeWidth={ 1.5 } />{ compact_number( cost.tokens ) } tokens{ cost.percent !== null && cost.percent !== undefined ? ` · ${ cost.percent.toFixed( 1 ) }% of window` : `` }</span> }
                { closed && <span><Bot aria-hidden="true" strokeWidth={ 1.5 } />closed { ago( closed.closed_at ) } ago</span> }
            </Meta>
            { ( modes.length > 0 || stand_in.labels.length > 0 || row?.old_helpers ) && <Meta>
                { stand_in.labels.map( label => <Badge $color={ model.prefs.label_colors[ label ] || `var(--accent)` } key={ label }>{ label }</Badge> ) }
                { modes.map( mode => <Badge key={ mode }>{ mode }</Badge> ) }
                { row?.old_helpers && <Badge title="Restart to update helpers"><TriangleAlert aria-hidden="true" strokeWidth={ 1.5 } />old helpers</Badge> }
            </Meta> }
        </Header>

        { /* Where we're at: one line, open when you are catching up */ }
        { summary || plan.length > 0 ? <Strip aria-label="Where we're at">
            <div>
                <button aria-controls="where-panel" aria-expanded={ Boolean( strip ) } onClick={ () => set_strip( !strip ) } type="button">
                    <strong>Where we're at</strong>
                    <span>{ strip ? `` : summary }</span>
                    { plan.length > 0 && <small>{ plan_done }/{ plan.length } steps</small> }
                    <ChevronDown aria-hidden="true" strokeWidth={ 1.5 } />
                </button>
                { strip && <div id="where-panel">
                    { summary && <p>{ summary }</p> }
                    { plan.length > 0 && <Plan aria-label="Plan">
                        { plan.map( ( step, index ) => {
                            const Icon = PLAN_ICONS[ step.status ] || Circle
                            return <li data-status={ step.status } key={ index }><Icon aria-label={ step.status } strokeWidth={ 1.5 } /><span>{ step.text }</span></li>
                        } ) }
                    </Plan> }
                </div> }
            </div>
        </Strip> : <div /> }

        <Scroll onClickCapture={ release_follow } onScroll={ follow } ref={ set_scroll_element }>
            <Body>

                { /* State notices */ }
                { session?.status === `stuck` && <Notice $error role="alert">It called itself stuck. Read the latest reply, then answer or restart.</Notice> }
                { session?.status === `frozen` && <Notice>Frozen: the container is paused. Unfreeze from the ⋯ menu.</Notice> }
                { !( session?.question && session.blocked === `dialog` ) && BLOCKED[ session?.blocked ] && <Notice $warning>{ BLOCKED[ session.blocked ] }</Notice> }
                { session && !session.capabilities.length && <Notice>This session runs an older Babysit: queue, keys and attachments are off. Restart session to enable them.</Notice> }
                { closed && <Notice>
                    This thread is closed. <Button onClick={ () => resume( closed ) } style={ { marginLeft: `0.5rem` } } type="button"><RotateCcw aria-hidden="true" strokeWidth={ 1.5 } />Resume</Button>
                </Notice> }

                { /* The conversation: oldest first, latest reply last */ }
                { doc || last_reply || thread?.error
                    ? <Timeline drop={ drop } entries={ doc?.entries || [] } fallback={ last_reply } resend={ resend } sends={ sends } truncated={ Boolean( doc?.truncated ) } working={ working ? AGENT_NAMES[ agent ] || `It` : null } />
                    : <Skeleton $height="12rem" /> }

                { /* A dialog on the pane: answer it right here */ }
                { session?.live && session.question && <Question session={ session } /> }

                { /* Asks: the agent's notes to you, right above the composer */ }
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

            </Body>
        </Scroll>

        { /* Composer */ }
        <Dock>
            { queue_open && queued && <QueuePanel close={ () => set_queue_open( false ) } queue={ queue } session={ session } thread_id={ thread_id } /> }
            <Composer
                answer={ answer }
                chip={ queue_known && <QueueChip open={ queue_open && queued } queue={ queue } toggle={ () => set_queue_open( !queue_open ) } /> }
                clear_answer={ () => set_ui( { answer: null } ) }
                key={ thread_id }
                session={ session }
                textarea_ref={ composer_ref }
                thread_id={ thread_id }
                title={ heading }
            />
        </Dock>

    </Page>

}
