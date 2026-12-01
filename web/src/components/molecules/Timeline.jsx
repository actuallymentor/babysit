import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Check, ChevronDown, CircleAlert, Clock3, MessageCircleQuestion, RotateCw, ServerCog, Trash2 } from 'lucide-react'
import styled, { keyframes } from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { MarkdownMessage } from './MarkdownMessage.jsx'
import { clock } from '../../modules/format.js'

const List = styled.ol`
    display: grid;
    gap: 0.75rem;
    grid-template-columns: minmax(0, 1fr);
    list-style: none;
    margin: 0;
    padding: 0;
`

// The agent's turns: a TL;DR headline that opens into the full reply
const Turn = styled.li`
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    justify-items: start;
`

const Toggle = styled.button`
    align-items: flex-start;
    background: none;
    border: 0;
    border-radius: 0.5rem;
    color: var(--text);
    cursor: pointer;
    display: flex;
    font: inherit;
    gap: 0.5rem;
    margin: 0 -0.5rem;
    padding: 0.375rem 0.5rem;
    text-align: left;
    transition: background 160ms ease;
    width: calc(100% + 1rem);

    &:hover { background: var(--hover); }
    > span { flex: 1; min-width: 0; }
    > svg { color: var(--muted); flex-shrink: 0; height: 1rem; margin-top: 0.2rem; transition: transform 160ms ease; width: 1rem; }
    &[aria-expanded='true'] > svg { transform: rotate(180deg); }
`

const Headline = styled.span`
    time { color: var(--muted); font-size: 0.75rem; font-variant-numeric: tabular-nums; margin-right: 0.5rem; }
`

// Full reply: a white bubble from the left, as in any messenger
const Reply = styled.div`
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 0.25rem 0.875rem 0.875rem 0.875rem;
    margin-top: 0.25rem;
    max-width: 100%;
    padding: 0.75rem 1rem;
    width: 100%;
`

// Your messages: tinted bubbles on the right
const Mine = styled.li`
    display: grid;
    justify-items: end;
    padding-left: 15%;

    > div {
        background: color-mix(in srgb, var(--accent) 16%, var(--surface));
        border: 1px solid color-mix(in srgb, var(--accent) 30%, var(--line));
        border-radius: 0.875rem 0.25rem 0.875rem 0.875rem;
        max-width: 100%;
        overflow-wrap: anywhere;
        padding: 0.5rem 0.875rem;
        white-space: pre-wrap;
    }
    > div p { margin: 0; }
    > div p[data-clamped='true'] { -webkit-box-orient: vertical; display: -webkit-box; -webkit-line-clamp: 8; overflow: hidden; }
    > div button { background: none; border: 0; color: var(--primary); cursor: pointer; font: inherit; font-size: 0.8125rem; margin-top: 0.25rem; padding: 0; text-decoration: underline; }
`

/** Bubble text: long messages clamp to 8 lines with Show more / Show less. */
function BubbleText( { text } ) {
    const [ clamped, set_clamped ] = useState( true )
    const [ long, set_long ] = useState( false )
    const ref = useRef( null )
    // Measure on text, toggle and width changes: a narrower pane can push a bubble past 8 lines
    useLayoutEffect( () => {
        const element = ref.current
        if( !clamped || !element ) return
        const measure = () => set_long( element.scrollHeight > element.clientHeight + 1 )
        measure()
        const observer = new ResizeObserver( measure )
        observer.observe( element )
        return () => observer.disconnect()
    }, [ text, clamped ] )
    return <div>
        <p data-clamped={ clamped } ref={ ref }>{ text }</p>
        { long && <button aria-expanded={ !clamped } onClick={ () => set_clamped( !clamped ) } type="button">{ clamped ? `Show more` : `Show less` }</button> }
    </div>
}

// Under a bubble: time and delivery status, small and muted
const Status = styled.small`
    align-items: center;
    color: ${ ( { $problem } ) => $problem ? `var(--warning)` : `var(--muted)` };
    display: flex;
    flex-wrap: wrap;
    font-size: 0.75rem;
    gap: 0.25rem 0.5rem;
    justify-content: flex-end;
    margin-top: 0.25rem;

    > span { align-items: center; display: inline-flex; gap: 0.25rem; }
    svg { height: 0.8125rem; width: 0.8125rem; }
    time { font-variant-numeric: tabular-nums; }
`

// Lifecycle events and asks: one quiet line, centred like a system note
const System = styled.li`
    color: var(--muted);
    font-size: 0.8125rem;

    > button, > p { align-items: center; background: none; border: 0; border-radius: 0.5rem; color: inherit; display: flex; font: inherit; gap: 0.375rem; margin: 0 -0.5rem; padding: 0.25rem 0.5rem; text-align: left; }
    > button { cursor: pointer; transition: background 160ms ease; }
    > button:hover { background: var(--hover); }
    > button > svg:last-child { transition: transform 160ms ease; }
    > button[aria-expanded='true'] > svg:last-child { transform: rotate(180deg); }
    svg { flex-shrink: 0; height: 0.875rem; width: 0.875rem; }
    time { font-variant-numeric: tabular-nums; }
    ul { display: grid; gap: 0.125rem; list-style: none; margin: 0.125rem 0 0; padding: 0 0 0 1.375rem; }
`

const dots = keyframes`
    0%, 80%, 100% { opacity: 0.25; transform: translateY(0); }
    40% { opacity: 1; transform: translateY(-2px); }
`

// Live "it is working" line at the end of the stream, typing-indicator style
const Working = styled.li`
    align-items: center;
    color: var(--muted);
    display: flex;
    font-size: 0.8125rem;
    gap: 0.5rem;

    > span:first-child { display: inline-flex; gap: 0.1875rem; }
    > span:first-child i { animation: ${ dots } 1200ms ease-in-out infinite; background: var(--primary); border-radius: 999px; height: 0.375rem; width: 0.375rem; }
    > span:first-child i:nth-child(2) { animation-delay: 160ms; }
    > span:first-child i:nth-child(3) { animation-delay: 320ms; }
    @media (prefers-reduced-motion: reduce) { > span:first-child i { animation: none; opacity: 0.6; } }

    /* Idle: no box, but the live region stays in the tree (pull back the list gap) */
    &:empty { margin-top: -0.75rem; }
`

const More = styled.p`
    color: var(--muted);
    font-size: 0.8125rem;
    margin: 0;
    text-align: center;

    button { background: none; border: 0; color: var(--primary); cursor: pointer; font: inherit; padding: 0; text-decoration: underline; }
`

/**
 * Pair each TL;DR with the reply it summarises: same turn when the host says
 * so, else the newest reply at or before it. Replies no TL;DR covers become
 * entries of their own, so nothing the agent said is lost.
 * @param {Object[]} entries - Thread entries, oldest first
 * @returns {Object[]} Timeline items, oldest first (the stream reads down)
 */
export const timeline_items = entries => {

    const replies = entries.filter( entry => entry.kind === `reply` )
    const claimed = new Set()

    const items = entries.flatMap( entry => {
        if( entry.kind === `tldr` ) {
            const reply = replies.find( candidate => entry.meta.turn_id && candidate.meta.turn_id === entry.meta.turn_id )
                || [ ...replies ].reverse().find( candidate => ( candidate.at || 0 ) <= ( entry.at || 0 ) && !claimed.has( candidate.id ) )
            if( reply ) claimed.add( reply.id )
            return [ { ...entry, reply } ]
        }
        if( [ `event`, `user`, `ask` ].includes( entry.kind ) ) return [ entry ]
        return []
    } )

    const orphans = replies.filter( reply => !claimed.has( reply.id ) ).map( reply => ( { ...reply, reply } ) )

    return [ ...items, ...orphans ].sort( ( first, second ) => ( first.at || 0 ) - ( second.at || 0 ) )

}

/**
 * Fold runs of lifecycle events into one item, so they stop splitting the story.
 * @param {Object[]} items - Timeline items, oldest first
 * @returns {Object[]} Items, with `{ kind: 'events', events }` for each run
 */
export const fold_events = items => items.reduce( ( folded, item ) => {
    const last = folded[ folded.length - 1 ]
    if( item.kind !== `event` ) return [ ...folded, item ]
    if( last?.kind === `events` ) return [ ...folded.slice( 0, -1 ), { ...last, events: [ ...last.events, item ] } ]
    return [ ...folded, { kind: `events`, id: `events-${ item.id || item.at }`, at: item.at, events: [ item ] } ]
}, [] )

const normalise = text => text.replace( /\s+/g, ` ` ).trim()

/**
 * Pair this page's sends with the messages the host already journaled: a
 * journaled message that starts with the send's text, from around the time it
 * was sent, carries its delivery status. The rest are still on their way.
 * @param {Object[]} items - Timeline items
 * @param {Object[]} sends - `{ request_id, status, message?, preview, at }`
 * @returns {{ statuses: Map<string, Object>, pending: Object[] }} Status per user entry id, and unjournaled sends
 */
const NEVER_ARRIVED = [ `rejected`, `failed` ]
const UNSURE = [ `timed_out`, `uncertain` ]
const match_sends = ( items, sends ) => {
    const statuses = new Map()
    const pending = sends.filter( send => {
        // Rejected or failed sends never reached the agent: a look-alike earlier message is not theirs
        if( NEVER_ARRIVED.includes( send.status ) ) return true
        const candidates = items.filter( item => item.kind === `user` && !statuses.has( item.id ) && ( item.at || 0 ) >= send.at - 60_000 )
        const preview = normalise( send.preview )
        // Timed-out or uncertain receipts need the exact text: a prefix look-alike would hide their Resend
        const loose = !UNSURE.includes( send.status )
        const entry = candidates.find( item => normalise( item.text ) === normalise( send.text || `` ) )
            || loose && candidates.find( item => normalise( item.text ).startsWith( preview ) )
        if( !entry ) return true
        // In the journal means the agent got it, whatever the receipt said: never invite a double Resend
        statuses.set( entry.id, { ...send, status: `delivered` } )
        return false
    } )
    return { statuses, pending }
}

const SENDING = [ `pending`, `claimed` ]
// Images are accepted first ("Attaching…") and only sent once copied in
export const sending = send => !send.status || SENDING.includes( send.status ) || send.status === `accepted` && send.message === `Attaching…`
const PROBLEM = { rejected: `Not delivered`, failed: `Not delivered`, timed_out: `Timed out`, uncertain: `Delivery uncertain` }

/**
 * Time plus messenger-style delivery status; problems offer Resend / Drop.
 * Only the newest send is a live region, so screen readers hear one update.
 */
function Delivery( { at, send, resend, drop, latest } ) {
    if( !send ) return <Status><time>{ clock( at ) }</time></Status>
    const role = latest ? `status` : undefined
    const problem = PROBLEM[ send.status ]
    if( problem ) return <Status $problem role={ role }>
        <span><CircleAlert aria-hidden="true" strokeWidth={ 1.5 } />{ problem }{ send.message ? `: ${ send.message }` : `` }</span>
        <Button $quiet onClick={ () => resend( send ) } type="button"><RotateCw aria-hidden="true" strokeWidth={ 1.5 } />Resend</Button>
        <Button $bare onClick={ () => drop( send ) } type="button"><Trash2 aria-hidden="true" strokeWidth={ 1.5 } />Drop</Button>
    </Status>
    return <Status role={ role }>
        <time>{ clock( at ) }</time>
        { sending( send )
            ? <span><Clock3 aria-hidden="true" strokeWidth={ 1.5 } />Sending…</span>
            : <span><Check aria-hidden="true" strokeWidth={ 1.5 } />Delivered</span> }
    </Status>
}

/**
 * The thread as a conversation, oldest at the top and the latest reply at the
 * bottom, right above the composer. TL;DRs open into their full reply (the
 * newest is open already); your messages are bubbles on the right with their
 * delivery status; runs of lifecycle events fold into one quiet line.
 * @param {Object} props
 * @param {Object[]} props.entries - Thread entries, oldest first
 * @param {boolean} props.truncated - Older entries live only on the host
 * @param {Object[]} [props.sends] - This page's sends, with server status
 * @param {string} [props.fallback] - Latest reply when nothing is journaled yet
 * @param {string|null} [props.working] - Agent name while a turn runs
 * @param {Function} [props.resend] - Resend a failed send
 * @param {Function} [props.drop] - Forget a failed send
 */
export function Timeline( { entries, truncated, sends = [], fallback = ``, working = null, resend, drop } ) {

    const [ open, set_open ] = useState( {} )
    const [ limit, set_limit ] = useState( 30 )
    const items = timeline_items( entries )
    const { statuses, pending } = match_sends( items, sends )
    const latest_send = sends.reduce( ( newest, send ) => !newest || send.at > newest.at ? send : newest, null )?.request_id
    const folded = fold_events( items )
    const shown = folded.slice( -limit )

    // The newest agent turn starts open: it is the latest reply
    const latest = [ ...folded ].reverse().find( item => item.reply )
    const key_of = item => item.id || `${ item.kind }-${ item.at }`
    const is_open = item => open[ key_of( item ) ] ?? item === latest
    const flip = item => set_open( { ...open, [ key_of( item ) ]: !is_open( item ) } )

    // A new reply must not snap shut the one you were reading: the previous
    // latest keeps its open state unless you had closed it yourself
    const latest_key = latest && key_of( latest )
    const previous_ref = useRef( latest_key )
    useEffect( () => {
        const previous = previous_ref.current
        previous_ref.current = latest_key
        if( previous && previous !== latest_key ) set_open( current => previous in current ? current : { ...current, [ previous ]: true } )
    }, [ latest_key ] )

    const empty = !items.length && !pending.length
    // No journaled reply yet (a fresh launch, an older monitor): show the last one we know
    const orphan_fallback = !empty && !latest && fallback

    return <>
        { folded.length > limit && <More><button onClick={ () => set_limit( limit + 30 ) } type="button">Show older entries</button></More> }
        { truncated && folded.length <= limit && <More>Older history lives on the host (<code>babysit</code> transcript archive).</More> }

        <List aria-label="Timeline">

            { empty && ( fallback
                ? <Turn><Reply><MarkdownMessage>{ fallback }</MarkdownMessage></Reply></Turn>
                : <System><p>No messages yet: replies appear here as turns finish.</p></System> ) }

            { shown.map( item => {
                const key = key_of( item )

                if( item.kind === `events` ) {
                    const [ first ] = item.events
                    if( item.events.length === 1 ) return <System key={ key }><p><ServerCog aria-hidden="true" strokeWidth={ 1.5 } /><time>{ clock( first.at ) }</time> { first.text }</p></System>
                    const expanded = Boolean( open[ key ] )
                    return <System key={ key }>
                        <button aria-expanded={ expanded } onClick={ () => set_open( { ...open, [ key ]: !expanded } ) } type="button">
                            <ServerCog aria-hidden="true" strokeWidth={ 1.5 } /><time>{ clock( first.at ) }</time> { item.events.length } lifecycle events
                            <ChevronDown aria-hidden="true" strokeWidth={ 1.5 } />
                        </button>
                        { expanded && <ul>{ item.events.map( event => <li key={ key_of( event ) }><time>{ clock( event.at ) }</time> { event.text }</li> ) }</ul> }
                    </System>
                }

                if( item.kind === `user` ) return <Mine key={ key }>
                    <BubbleText text={ item.text } />
                    <Delivery at={ item.at } drop={ drop } latest={ statuses.get( item.id )?.request_id === latest_send } resend={ resend } send={ statuses.get( item.id ) } />
                </Mine>

                if( item.kind === `ask` ) return <System key={ key }><p><MessageCircleQuestion aria-hidden="true" strokeWidth={ 1.5 } /><time>{ clock( item.at ) }</time> Asked: { item.text }</p></System>

                const expanded = is_open( item )
                const headline = item.kind === `tldr` ? item.text : item.text.split( `\n` ).map( line => line.replace( /^[#>*\-\s`]+/, `` ).trim() ).find( Boolean ) || item.text
                if( !item.reply ) return <Turn key={ key }><Headline><time>{ clock( item.at ) }</time>{ headline }</Headline></Turn>
                return <Turn key={ key }>
                    <Toggle aria-expanded={ expanded } onClick={ () => flip( item ) } type="button">
                        <Headline><time>{ clock( item.at ) }</time>{ headline }</Headline>
                        <ChevronDown aria-hidden="true" strokeWidth={ 1.5 } />
                    </Toggle>
                    { expanded && <Reply><MarkdownMessage>{ item.reply.text }</MarkdownMessage></Reply> }
                </Turn>
            } ) }

            { orphan_fallback && <Turn><Reply><MarkdownMessage>{ fallback }</MarkdownMessage></Reply></Turn> }

            { pending.map( send => <Mine key={ send.request_id }>
                <BubbleText text={ send.text || send.preview } />
                <Delivery at={ send.at } drop={ drop } latest={ send.request_id === latest_send } resend={ resend } send={ send } />
            </Mine> ) }

            { /* Always mounted so the live region exists before its text arrives */ }
            <Working aria-live="polite">{ working && <><span aria-hidden="true"><i /><i /><i /></span>{ working } is working…</> }</Working>

        </List>
    </>

}
