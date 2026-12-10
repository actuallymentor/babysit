import { useEffect, useRef, useState } from 'react'
import { RotateCw, Send } from 'lucide-react'
import styled, { keyframes } from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { Notice } from '../atoms/Notice.jsx'
import { MarkdownMessage } from './MarkdownMessage.jsx'
import { use_draft } from '../../hooks/use_draft.js'
import { await_report, report_op, send_op } from '../../modules/data.js'

// What the first ask means, shown as your bubble (the request carries no question)
const FIRST_QUESTION = `What's going on in this thread?`
const FOLLOW_UPS = [ `What changed today?`, `Any risks?`, `What's in the queue?` ]
const SECTIONS = [ [ `done`, `Done` ], [ `now`, `Happening now` ], [ `needs`, `Needs from you` ], [ `next`, `Next` ] ]

// A report as plain text, for the next follow-up's context
const report_text = report => report.sections
    ? SECTIONS.filter( ( [ key ] ) => report.sections[ key ] ).map( ( [ key, label ] ) => `${ label }: ${ report.sections[ key ] }` ).join( `\n` )
    : report.answer

/**
 * One status report side chat per thread view: the first ask has no
 * question, follow-ups carry the question plus the chat so far. Requests go
 * straight to the server (no offline outbox): a stale report helps no one.
 * A fresh report remembers the thread's `progress` it described and the prompt
 * it was written with; once either moves (a step, a finished turn, a needs/stuck
 * change, a saved prompt) the report is `outdated`.
 * @param {Object|null} session - Normalized live session
 * @param {string} [progress=``] - Fingerprint of what counts as real progress (see ThreadView)
 * @param {string} [prompt=``] - Instructions reports use now (`` when the monitor ignores custom ones)
 * @returns {Object} `{ id, messages, status, error, ask, retry, started, outdated }`
 */
export function use_report( session, progress = ``, prompt = `` ) {

    // The chat and what the last fresh report described stay with the tab (an update reload keeps them)
    const id = session?.session_id || `none`
    const [ messages, set_messages ] = use_draft( `report:${ id }`, [] )
    const [ { status: live_status, error: live_error }, set_status ] = useState( { status: `idle`, error: null } )
    // An ask with no answer and nothing running here: it failed, or a reload cut it off. Offer Retry
    const unanswered = live_status === `idle` && messages.at( -1 )?.role === `user`
    const status = unanswered ? `failed` : live_status
    const error = unanswered ? `The report didn't finish` : live_error
    // The progress the latest fresh report described (null until one lands)
    const [ stamp, set_stamp ] = use_draft( `report-stamp:${ id }`, null )
    const progress_ref = useRef( progress )
    progress_ref.current = progress
    const prompt_ref = useRef( prompt )
    prompt_ref.current = prompt
    const controller_ref = useRef( null )
    const pending_ref = useRef( false )

    // Leaving the thread stops polling
    useEffect( () => () => controller_ref.current?.abort(), [] )

    // A fresh report starts a fresh chat; a follow-up sends the chat so far
    const run = async ( question, base ) => {
        // A ref, not state: two clicks in one render both see status `idle`
        if( !session || pending_ref.current ) return
        pending_ref.current = true

        const context = base.map( message => ( { role: message.role, text: message.role === `user` ? message.text : report_text( message.report ) } ) ).filter( message => message.text )
        set_messages( [ ...base, { role: `user`, text: question || FIRST_QUESTION } ] )
        set_status( { status: `pending`, error: null } )

        // What the report will describe: progress as of the ask, so a change
        // while it is being written still marks it Outdated once it lands
        const asked_at = progress_ref.current
        const asked_prompt = prompt_ref.current
        const controller = new AbortController()
        controller_ref.current = controller
        try {
            const operation = report_op( session, { question, context } )
            await send_op( operation )
            const report = await await_report( session.session_id, operation.body.request_id, { signal: controller.signal } )
            if( controller.signal.aborted ) return
            if( report.status === `failed` ) return set_status( { status: `failed`, error: report.error || `The report failed` } )
            set_messages( current => [ ...current, { role: `assistant`, report } ] )
            set_status( { status: `idle`, error: null } )
            // Follow-ups answer questions; only a fresh report says where things stand
            // The prompt the monitor says it used wins over ours: a save the host has not applied yet stays Outdated
            if( !question ) set_stamp( `${ asked_at }|${ typeof report.prompt === `string` ? report.prompt : asked_prompt }` )
        } catch ( failure ) {
            if( !controller.signal.aborted ) set_status( { status: `failed`, error: failure.message } )
        } finally {
            if( controller_ref.current === controller ) pending_ref.current = false
        }
    }

    const ask = question => run( question, question ? messages : [] )

    // Retry drops the unanswered bubble and asks the same thing again (a fresh report has no question)
    const retry = () => {
        const last = messages.at( -1 )
        const question = last?.role === `user` && last.text !== FIRST_QUESTION ? last.text : null
        run( question, question ? messages.slice( 0, -1 ) : [] )
    }

    const outdated = stamp !== null && stamp !== `${ progress }|${ prompt }` && status !== `pending`

    return { id, messages, status, error, ask, retry, started: messages.length > 0, outdated }

}

const Wrap = styled.div`
    display: grid;
    gap: 0.75rem;
    grid-template-rows: auto minmax(0, 1fr) auto auto;
    height: 100%;
    min-height: 0;

    > header { align-items: center; display: flex; gap: 0.375rem; }
    > header h3 { font-family: 'Nunito Variable', system-ui, sans-serif; font-size: 0.9375rem; font-weight: 600; margin: 0; }
    > p { color: var(--muted); font-size: 0.875rem; margin: 0; }
`

const Model = styled.span`
    background: var(--soft);
    border-radius: 999px;
    color: var(--primary);
    font-size: 0.71875rem;
    font-variant-numeric: tabular-nums;
    font-weight: 700;
    margin-left: auto;
    padding: 0.125rem 0.5rem;
    white-space: nowrap;
`

// "Outdated": the report predates real progress; a pill that asks for a new one
export const OutdatedPill = styled.span`
    background: color-mix(in srgb, var(--warning) 18%, transparent);
    border: 0;
    border-radius: 999px;
    color: var(--warning-text, var(--warning));
    font: inherit;
    font-size: 0.71875rem;
    font-weight: 700;
    line-height: 1.4;
    padding: 0.125rem 0.5rem;
    white-space: nowrap;
`

const Outdated = styled( OutdatedPill ).attrs( { as: `button` } )`
    cursor: pointer;
    &:hover { background: color-mix(in srgb, var(--warning) 28%, transparent); }
    &:focus-visible { outline: 2px solid var(--primary); outline-offset: 1px; }
`

const Chat = styled.div`
    align-content: start;
    display: grid;
    gap: 0.625rem;
    min-height: 0;
    overflow-y: auto;
    /* Vertical only: an x-axis contain blocks pinch-zoom panning and swipe-back over this box */
    overscroll-behavior-y: contain;
`

const Me = styled.p`
    background: var(--soft);
    border-radius: 0.75rem 0.75rem 0.25rem 0.75rem;
    font-size: inherit;
    justify-self: end;
    margin: 0;
    max-width: 85%;
    padding: 0.5rem 0.75rem;
    white-space: pre-wrap;
`

const Answer = styled.div`
    /* Normal reading size: the report is the point of the sheet */
    display: grid;
    font-size: inherit;
    gap: 0.25rem;

    > section > h4 { color: var(--muted); font-family: 'Nunito Variable', system-ui, sans-serif; font-size: 0.75rem; font-weight: 800; letter-spacing: 0.06em; margin: 0.625rem 0 0.125rem; text-transform: uppercase; }
    > section > p { margin: 0; }

    /* Markdown, tightened for the side chat */
    article { line-height: 1.6; max-width: none; }
    article p, article ul, article ol, article pre, article blockquote, article table { margin: 0 0 0.5rem; }
    article ul, article ol { padding-left: 1.125rem; }
    article li + li { margin-top: 0.125rem; }
    article h1, article h2, article h3, article h4 { font-size: 1.0625rem; font-weight: 600; margin: 0.5rem 0 0.25rem; }
    [data-you='true'] article { color: var(--warning-text); font-weight: 700; }
`

const Chips = styled.div`
    display: flex;
    flex-wrap: wrap;
    gap: 0.375rem;

    button { background: none; border: 1px solid var(--line); border-radius: 999px; color: var(--muted); cursor: pointer; font: inherit; font-size: 0.875rem; padding: 0.25rem 0.75rem; transition: background 160ms ease, color 160ms ease; }
    button:hover { background: var(--hover); color: var(--text); }
`

const dots = keyframes`
    0%, 80%, 100% { opacity: 0.25; }
    40% { opacity: 1; }
`

const Writing = styled.p`
    align-items: center;
    color: var(--muted);
    display: flex;
    font-size: inherit;
    gap: 0.5rem;
    margin: 0;

    i { animation: ${ dots } 1200ms ease-in-out infinite; background: var(--accent); border-radius: 999px; display: inline-block; height: 0.3125rem; width: 0.3125rem; }
    i:nth-child(2) { animation-delay: 160ms; }
    i:nth-child(3) { animation-delay: 320ms; }
    > span { display: inline-flex; gap: 0.1875rem; }
`

const Ask = styled.form`
    align-items: center;
    background: var(--background);
    border: 1px solid var(--line);
    border-radius: 0.75rem;
    display: flex;
    gap: 0.25rem;
    padding: 0.25rem 0.25rem 0.25rem 0.75rem;

    &:focus-within { box-shadow: 0 0 0 4px var(--halo); }
    input { background: none; border: 0; color: var(--text); flex: 1; font-size: inherit; min-width: 0; outline: none; padding: 0.375rem 0; }
`

const seconds = ms => ms === null ? `` : ` · ${ Math.max( 1, Math.round( ms / 1_000 ) ) } s`

/**
 * The status report as a short side chat: Done / Happening now / Needs from
 * you / Next, then suggested and free-form follow-ups. Answers render as
 * (restricted) markdown. Never typed into the
 * session.
 * @param {Object} props
 * @param {Object} props.report - From use_report
 * @param {string} props.agent - Agent's display name, e.g. `Claude`
 */
export function StatusReport( { report, agent } ) {

    const [ question, set_question ] = use_draft( `report-question:${ report.id }`, `` )
    const chat_ref = useRef( null )
    const { messages, status, error } = report
    const answers = messages.filter( message => message.role === `assistant` )
    const latest = answers[ answers.length - 1 ]?.report
    const model = latest?.model

    // Keep the newest exchange in view
    useEffect( () => {
        const element = chat_ref.current
        if( element ) element.scrollTop = element.scrollHeight
    }, [ messages.length, status ] )

    const follow_up = event => {
        event.preventDefault()
        if( !question.trim() || status === `pending` ) return
        report.ask( question.trim() )
        set_question( `` )
    }

    return <Wrap>

        <header>
            { /* The thread moved on since the last fresh report: one click gets a new one */ }
            { report.outdated && <Outdated onClick={ () => report.ask() } title="The thread moved on since this report. Get a new one" type="button">Outdated · New report</Outdated> }
            { model && <Model>{ model }{ seconds( latest.ms ) }</Model> }
            <Button $bare $icon aria-label="New report" disabled={ status === `pending` } onClick={ () => report.ask() } style={ model ? undefined : { marginLeft: `auto` } } title="New report" type="button"><RotateCw aria-hidden="true" strokeWidth={ 1.5 } /></Button>
        </header>

        <Chat aria-label="Status report chat" aria-live="polite" ref={ chat_ref }>
            { messages.map( ( message, index ) => message.role === `user`
                ? <Me key={ index }>{ message.text }</Me>
                : <Answer key={ index }>
                    { message.report.sections
                        ? SECTIONS.map( ( [ key, label ] ) => <section key={ key }>
                            <h4>{ label }</h4>
                            { message.report.sections[ key ]
                                ? <div data-you={ key === `needs` }><MarkdownMessage>{ message.report.sections[ key ] }</MarkdownMessage></div>
                                : <p>{ key === `needs` ? `Nothing right now.` : `–` }</p> }
                        </section> )
                        : <MarkdownMessage>{ message.report.answer }</MarkdownMessage> }
                </Answer> ) }
            { status === `pending` && <Writing><span aria-hidden="true"><i /><i /><i /></span>Writing the report…</Writing> }
            { status === `failed` && <Notice $error role="alert">
                No report: { error }. <Button $quiet onClick={ report.retry } style={ { marginTop: `0.375rem` } } type="button"><RotateCw aria-hidden="true" strokeWidth={ 1.5 } />Retry</Button>
            </Notice> }
            { status === `idle` && latest && <Chips aria-label="Suggested follow-ups">
                { FOLLOW_UPS.map( chip => <button key={ chip } onClick={ () => report.ask( chip ) } type="button">{ chip }</button> ) }
            </Chips> }
        </Chat>

        <Ask onSubmit={ follow_up }>
            <input aria-label="Ask a follow-up" maxLength={ 2_000 } onChange={ event => set_question( event.target.value ) } placeholder="Ask a follow-up…" value={ question } />
            <Button $bare $icon aria-label="Send follow-up" disabled={ !question.trim() || status === `pending` } type="submit"><Send aria-hidden="true" strokeWidth={ 1.5 } /></Button>
        </Ask>

        <p>Side chat with { model || `a workhorse model` } on this thread's account. Never sent to { agent } in the session.</p>

    </Wrap>

}
