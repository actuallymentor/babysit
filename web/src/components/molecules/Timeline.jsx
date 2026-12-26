import { Fragment, memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowDown, Check, CheckCheck, ChevronDown, CircleAlert, Clock3, Dot, EyeOff, FileText, ListOrdered, MessageCircleQuestion, Repeat, RotateCw, ServerCog, SquareTerminal, Trash2 } from 'lucide-react'
import styled, { keyframes } from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { ArtifactCard } from './ArtifactCard.jsx'
import { edge_to_edge } from '../atoms/Layout.jsx'
import { MarkdownMessage } from './MarkdownMessage.jsx'
import { OutgoingVoice, SentRecording } from './VoiceMessage.jsx'
import { MessageImages } from './MessageImages.jsx'
import { ThreadSearch } from './ThreadSearch.jsx'
import { PlanRail } from './WhereSteps.jsx'
import { muted_for } from '../../modules/muted.js'
import { is_loop_event, normalise, timeline_items, turn_cards } from '../../modules/flow.js'
import { card_weight, line_count, lines_label, plan_view, shows_length, window_size } from '../../modules/cards.js'
import { duration, thread_message_text, thread_sender } from '../../modules/format.js'
import { set_ui } from '../../modules/store.js'
import { read_images } from '../../modules/images.js'
import { read_spoken, spoken_words } from '../../modules/voice.js'
import { scroll_within, use_unseen } from '../../hooks/use_unseen.js'
import { match_ranges, squash } from '../../modules/search.js'

// Moved to modules/flow.js; importers of the timeline keep working
export { timeline_items, turn_cards }

// Landing on a search hit: a halo that fades
const found_flash = keyframes`
    from { box-shadow: 0 0 0 3px var(--accent); }
    to { box-shadow: 0 0 0 3px transparent; }
`

// The same on phones, where cards touch the screen's edges: inside the card
const found_flash_inset = keyframes`
    from { box-shadow: inset 0 0 0 3px var(--accent); }
    to { box-shadow: inset 0 0 0 3px transparent; }
`

const List = styled.ol`
    container: timeline / inline-size;
    display: grid;
    gap: 0.75rem;
    grid-template-columns: minmax(0, 1fr);
    list-style: none;
    margin: 0;
    padding: 0;

    /* The reader sets the measure by dragging the column's edges: replies fill their card */
    article { max-width: none; }

    /* A search hit: clamped text lets go so the match shows, the node flashes once */
    li[data-found] p:not([data-clamped]), p[data-found] { -webkit-line-clamp: unset !important; display: block !important; }
    li[data-found] { animation: ${ found_flash } 2.4s ease-out; border-radius: 0.75rem; }
    @media (max-width: 47.99rem) { li[data-found] { animation-name: ${ found_flash_inset }; border-radius: 0; } }
`

// One agent turn: TL;DR title, the prompt that started it, a one-line preview
const Card = styled.li`
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 0.75rem;
    display: grid;
    gap: 0.5rem;
    grid-template-columns: minmax(0, 1fr);
    padding: 0.75rem 1rem;
    transition: border-color 160ms ease;

    &[data-live='true'] {
        border-color: color-mix(in srgb, var(--accent) 60%, var(--line));
        box-shadow: 0 0 0 3px var(--halo);
    }

    ${ edge_to_edge }
    /* No room for a halo at the screen's edge: the running card gets a stripe */
    @media (max-width: 47.99rem) { &[data-live='true'] { box-shadow: inset 3px 0 0 var(--accent); } }
`

// Card header row: the toggle, and on the running card the terminal button beside it
const Row = styled.div`
    align-items: center;
    display: flex;
    gap: 0.75rem;
    min-width: 0;
`

// Card header: the whole row toggles the reply
const Head = styled.div`
    align-items: center;
    background: none;
    border: 0;
    border-radius: 0.5rem;
    color: var(--text);
    display: flex;
    flex: 1;
    font: inherit;
    gap: 0.625rem;
    margin: -0.25rem -0.5rem;
    min-width: 0;
    padding: 0.25rem 0.5rem;
    text-align: left;

    &:is(button) { cursor: pointer; transition: background 160ms ease; }
    &:is(button):hover { background: var(--hover); }
    h3 { flex: 1; font-family: 'Nunito Variable', system-ui, sans-serif; font-size: 0.9375rem; font-weight: 600; line-height: 1.35; margin: 0; min-width: 0; }
    time { color: var(--muted); flex-shrink: 0; font-size: 0.75rem; font-variant-numeric: tabular-nums; white-space: nowrap; }
    > svg { color: var(--muted); flex-shrink: 0; height: 1rem; transition: transform 160ms ease; width: 1rem; }
    &[aria-expanded='true'] > svg { transform: rotate(180deg); }
    @media (prefers-reduced-motion: reduce) { > svg { transition: none; } }

    /* Phones, or beside a tablet's sidebar: the title keeps the width, length and time drop under it */
    @container timeline (max-width: 36rem) {
        align-items: flex-start;
        flex-wrap: wrap;
        row-gap: 0.25rem;
        h3 { flex: 1 1 0; }
        > span:first-child, > svg { margin-top: 0.0625rem; }
        > svg { order: 1; }
    }
`

// Length chip and time: inline on wide screens, a line under the title on phones
const Meta = styled.span`
    display: contents;

    @container timeline (max-width: 36rem) {
        align-items: center;
        display: flex;
        flex-basis: 100%;
        gap: 0.5rem;
        order: 2;
        padding-left: 1.875rem;
    }
`

// What kind of card: a small tinted square in front of the title
const KIND_TINTS = {
    report: `background: var(--soft); color: var(--primary);`,
    ask: `background: var(--note); color: var(--note-text);`,
    loop: `background: color-mix(in srgb, var(--loop) 16%, transparent); color: var(--loop);`,
}
const Kind = styled.span`
    border-radius: 0.375rem;
    display: grid;
    flex-shrink: 0;
    height: 1.25rem;
    place-items: center;
    width: 1.25rem;
    ${ ( { $kind } ) => KIND_TINTS[ $kind ] }

    svg { height: 0.8125rem; width: 0.8125rem; }
`

// How long the reply is: a quiet mono chip next to the time
const Lines = styled.span`
    background: color-mix(in srgb, var(--muted) 12%, transparent);
    border-radius: 0.3125rem;
    color: var(--muted);
    flex-shrink: 0;
    font-family: ui-monospace, 'SF Mono', Menlo, monospace;
    font-size: 0.6875rem;
    line-height: 1;
    padding: 0.25rem 0.375rem;
    white-space: nowrap;
`

// A passing update: one quiet line, no card chrome, still opens on click
const Slim = styled.li`
    display: grid;
    gap: 0.375rem;
    grid-template-columns: minmax(0, 1fr);
    padding: 0 0.5rem;

    > button { margin: 0 -0.5rem; padding-block: 0.125rem; }
    @container timeline (max-width: 36rem) { > button > span[title] { display: none; } }
    > button h3 { color: var(--muted); font-size: 0.875rem; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    > button[aria-expanded='true'] h3 { color: var(--text); white-space: normal; }
    > button > svg:first-child { height: 1.5rem; margin: -0.25rem; order: 0; width: 1.5rem; }
`

// An opened update: the reply indented under its dot
const SlimBody = styled.div`
    border-left: 1px solid var(--line);
    display: grid;
    gap: 0.5rem;
    margin-left: 0.5rem;
    padding: 0.25rem 0 0.25rem 1rem;
`

// Running turn: dots, what it is doing, how long it has been at it
const Working = styled.div`
    align-items: center;
    color: var(--muted);
    display: flex;
    flex: 1;
    font-size: 0.8125rem;
    gap: 0.5rem;
    min-width: 0;

    > span:nth-child(2) { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    > span:nth-child(2) b { color: var(--text); font-weight: 600; }
    time { flex-shrink: 0; font-size: 0.75rem; font-variant-numeric: tabular-nums; white-space: nowrap; }
`

// A finished plan folds into this chip; it opens the rail again
const PlanDone = styled.button`
    align-items: center;
    background: color-mix(in srgb, var(--success) 12%, var(--surface));
    border: 0;
    border-radius: 999px;
    color: var(--success);
    cursor: pointer;
    display: inline-flex;
    font: inherit;
    font-size: 0.75rem;
    font-weight: 700;
    gap: 0.375rem;
    justify-self: start;
    padding: 0.125rem 0.625rem;

    svg { height: 0.875rem; width: 0.875rem; }
    &[aria-expanded='true'] > svg:last-child { transform: rotate(180deg); }
    &:focus-visible { box-shadow: 0 0 0 4px var(--halo); outline: none; }
`

// The running card's way into the terminal: a tinted icon pill
const TerminalButton = styled( Button )`
    background: var(--soft);
    color: var(--primary);

    &:hover:not(:disabled) { background: color-mix(in srgb, var(--accent) 24%, var(--surface)); }
`

// Sits centered right above the composer (portalled into the view's slot), clear of the stream's text
const Jump = styled.div`
    display: flex;
    justify-content: center;
    padding-bottom: 0.5rem;

    > button { box-shadow: 0 4px 16px rgb(0 0 0 / 18%); }
`

// Loop runs carry their number
const Run = styled.span`
    background: color-mix(in srgb, var(--accent) 18%, transparent);
    border-radius: 999px;
    color: var(--primary);
    flex-shrink: 0;
    font-size: 0.75rem;
    font-weight: 700;
    line-height: 1.4;
    padding: 0.05rem 0.5rem;
    white-space: nowrap;
`

// The prompt that started the turn: a quoted line
const Quote = styled.p`
    -webkit-box-orient: vertical;
    border-left: 2px solid var(--accent);
    color: var(--muted);
    display: -webkit-box;
    font-size: 0.8125rem;
    -webkit-line-clamp: 2;
    margin: 0;
    overflow: hidden;
    padding-left: 0.625rem;
    white-space: pre-wrap;

    b { color: var(--text); font-weight: 700; }
`

const Preview = styled.p`
    color: var(--muted);
    font-size: 0.875rem;
    margin: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
`

// Full reply inside an open card
const Reply = styled.div`
    border-top: 1px solid var(--line);
    padding-top: 0.75rem;
`

// Latest reply before anything is journaled: a plain bubble
const Fallback = styled.li`
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 0.25rem 0.875rem 0.875rem 0.875rem;
    padding: 0.75rem 1rem;
    ${ edge_to_edge }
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
    > div > button { background: none; border: 0; color: var(--primary); cursor: pointer; font: inherit; font-size: 0.8125rem; margin-top: 0.25rem; padding: 0; text-decoration: underline; }
`

/**
 * Bubble text: long messages clamp to 8 lines with Show more / Show less. The images sent
 * with it go below; `images` are this browser's own copies, while the message is on its way.
 */
function BubbleText( { text: raw, images: own_images = [], found = false } ) {
    const { text: written, images } = read_images( raw )
    const spoken = read_spoken( written )
    const text = spoken ? [ spoken.typed, spoken.transcript ].filter( Boolean ).join( `\n\n` ) : written
    const [ clamped, set_clamped ] = useState( true )
    // A search hit inside a long bubble shows the whole message (again, on every pick: `found` is its time).
    // Before paint: the landing measures the match in the next frame
    useLayoutEffect( () => {
        if( found ) set_clamped( false )
    }, [ found ] )
    const [ long, set_long ] = useState( false )
    const ref = useRef( null )
    // Short single-paragraph messages cannot overflow 8 lines: skip ResizeObserver + layout read
    const maybe_long = Boolean( text && ( text.length >= 200 || text.includes( `\n` ) ) )
    // Measure on text, toggle and width changes: a narrower pane can push a bubble past 8 lines
    useLayoutEffect( () => {
        if( !maybe_long ) return set_long( false )
        const element = ref.current
        if( !clamped || !element ) return
        const measure = () => set_long( element.scrollHeight > element.clientHeight + 1 )
        measure()
        const observer = new ResizeObserver( measure )
        observer.observe( element )
        return () => observer.disconnect()
    }, [ text, clamped, maybe_long ] )
    return <div>
        { spoken && <SentRecording spoken={ spoken } /> }
        { text && <p data-clamped={ maybe_long && clamped } ref={ ref }>{ text }</p> }
        { spoken?.silent && !text && <p>No speech heard</p> }
        { long && <button aria-expanded={ !clamped } onClick={ () => set_clamped( !clamped ) } type="button">{ clamped ? `Show more` : `Show less` }</button> }
        <MessageImages images={ images.length ? images : own_images } />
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

// A thin line with words in the middle: day separators and Babysit's own events
const Divider = styled.li`
    align-items: center;
    color: var(--muted);
    display: flex;
    font-size: 0.75rem;
    gap: 0.625rem;
    min-width: 0;

    &::before, &::after { background: var(--line); content: ''; flex: 1 0 1.5rem; height: 1px; }
    > span, > button { align-items: center; display: inline-flex; gap: 0.375rem; max-width: calc(100% - 4rem); min-width: 0; }
    > span > span, > button > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    > button { background: none; border: 0; border-radius: 0.5rem; color: inherit; cursor: pointer; font: inherit; padding: 0.125rem 0.375rem; transition: background 160ms ease; }
    > button:hover { background: var(--hover); }
    svg { flex-shrink: 0; height: 0.8125rem; width: 0.8125rem; }
`

const Day = styled( Divider )`
    font-weight: 800;
    letter-spacing: 0.06em;
    text-transform: uppercase;
`

// Where your last visit ended: accent words, accent rule, clear of the sticky header
const Unseen = styled( Divider )`
    color: var(--primary);
    font-weight: 700;
    scroll-margin-top: 5rem;
    @media (max-width: 47.99rem) { scroll-margin-top: 1rem; }

    &::before, &::after { background: color-mix(in srgb, var(--accent) 70%, transparent); }
`

// Opened event line: every event with its time
const Events = styled.li`
    color: var(--muted);
    font-size: 0.8125rem;
    margin-top: -0.375rem;

    ul { display: grid; gap: 0.125rem; list-style: none; margin: 0 auto; max-width: 36rem; padding: 0; }
    time { font-variant-numeric: tabular-nums; margin-right: 0.375rem; }
`

// Asks the stream shows no card for: one quiet line
const Note = styled.li`
    align-items: center;
    color: var(--muted);
    display: flex;
    font-size: 0.8125rem;
    gap: 0.375rem;

    svg { flex-shrink: 0; height: 0.875rem; width: 0.875rem; }
`

const dots = keyframes`
    0%, 80%, 100% { opacity: 0.25; transform: translateY(0); }
    40% { opacity: 1; transform: translateY(-2px); }
`

// Typing indicator in the live card
const Typing = styled.span`
    display: inline-flex;
    flex-shrink: 0;
    gap: 0.1875rem;

    i { animation: ${ dots } 1200ms ease-in-out infinite; background: var(--accent); border-radius: 999px; height: 0.375rem; width: 0.375rem; }
    i:nth-child(2) { animation-delay: 160ms; }
    i:nth-child(3) { animation-delay: 320ms; }
    @media (prefers-reduced-motion: reduce) { i { animation: none; opacity: 0.6; } }
`

const More = styled.p`
    color: var(--muted);
    font-size: 0.8125rem;
    margin: 0;
    text-align: center;

    button { background: none; border: 0; color: var(--primary); cursor: pointer; font: inherit; padding: 0; text-decoration: underline; }
`

const SOURCE_LABELS = { you: `You:`, queue: `Queue:`, loop: `Loop:`, ask: `Answer:` }

// First meaningful line of a markdown reply, stripped of its markup
const strip_line = line => line.replace( /^[#>*\-+\s`|]+/, `` ).replace( /[*_`]/g, `` ).trim()
const headline_of = markdown => markdown.split( `\n` ).map( strip_line ).find( Boolean ) || markdown

// Same words, whatever the case, spacing or closing punctuation
const same_words = ( first, second ) => {
    const words = text => normalise( text ).replace( /[.!?:;…]+$/, `` ).toLowerCase()
    return words( first ) === words( second )
}

/**
 * One-line preview: the reply as plain prose, code and tables left out.
 * A first line that only repeats the card title is skipped.
 * @param {string} markdown - Reply text
 * @param {string} [title] - The card title above the preview
 * @returns {string} Up to 300 characters of prose
 */
export const preview_of = ( markdown, title = `` ) => {
    const prose = markdown.replace( /```[\s\S]*?```/g, ` ` ).split( `\n` ).filter( line => !/^\s*\|/.test( line ) ).map( strip_line ).filter( Boolean )
    const fresh = prose.length && same_words( prose[ 0 ], title ) ? prose.slice( 1 ) : prose
    // Headings and list items end without a full stop: give them one so the line reads as prose
    return fresh.map( line => /[.!?:;…]$/.test( line ) ? line : `${ line }.` ).join( ` ` ).slice( 0, 300 )
}

const TIMELINE_HM_FORMAT = new Intl.DateTimeFormat( undefined, { hour: `2-digit`, minute: `2-digit` } )
const TIMELINE_DAY_FORMAT = new Intl.DateTimeFormat( undefined, { weekday: `short`, day: `numeric`, month: `short` } )
const TIMELINE_DAY_YEAR_FORMAT = new Intl.DateTimeFormat( undefined, { weekday: `short`, day: `numeric`, month: `short`, year: `numeric` } )

const hm = at => at ? TIMELINE_HM_FORMAT.format( new Date( at ) ) : ``

/** Day separator words: Today, Yesterday, or the date. */
const day_of = at => {
    const date = new Date( at )
    const today = new Date()
    const yesterday = new Date( today.getFullYear(), today.getMonth(), today.getDate() - 1 )
    if( date.getFullYear() === today.getFullYear() && date.getMonth() === today.getMonth() && date.getDate() === today.getDate() ) return `Today`
    if( date.getFullYear() === yesterday.getFullYear() && date.getMonth() === yesterday.getMonth() && date.getDate() === yesterday.getDate() ) return `Yesterday`
    return ( date.getFullYear() === today.getFullYear() ? TIMELINE_DAY_FORMAT : TIMELINE_DAY_YEAR_FORMAT ).format( date )
}

/** The key a node renders under: its id, else kind and time. */
const key_of = item => item.id || `${ item.kind }-${ item.at }`

// How an event reads in the folded line
const event_words = event => {
    if( event.meta?.type !== `queue` ) return event.text
    const said = event.text.length > 60 ? `${ event.text.slice( 0, 57 ).trim() }…` : event.text
    return is_loop_event( event ) ? `Loop run sent` : `Queue sent "${ said }"`
}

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
    if( !send ) return <Status><time>{ hm( at ) }</time></Status>
    const role = latest ? `status` : undefined
    const problem = PROBLEM[ send.status ]
    if( problem ) return <Status $problem role={ role }>
        <span><CircleAlert aria-hidden="true" strokeWidth={ 1.5 } />{ problem }{ send.message ? `: ${ send.message }` : `` }</span>
        <Button $quiet onClick={ () => resend( send ) } type="button"><RotateCw aria-hidden="true" strokeWidth={ 1.5 } />Resend</Button>
        <Button $bare onClick={ () => drop( send ) } type="button"><Trash2 aria-hidden="true" strokeWidth={ 1.5 } />Drop</Button>
    </Status>
    return <Status role={ role }>
        <time>{ hm( at ) }</time>
        { sending( send )
            ? <span><Clock3 aria-hidden="true" strokeWidth={ 1.5 } />Sending…</span>
            : <span><Check aria-hidden="true" strokeWidth={ 1.5 } />Delivered</span> }
    </Status>
}

/** Prompt lines on a card: who sent it, then what. */
// `landing`: each prompt is a search target of its own (the running card's prompts are no flow node)
const Prompts = ( { prompts, landing = false, found = null } ) => prompts.map( prompt => {
    // A thread message shows its sender in the label, not the host's prefix
    const { text: written, images } = read_images( thread_message_text( prompt.text, prompt.source ) )
    const text = spoken_words( written )
    const node = landing ? key_of( prompt ) : undefined
    return <Fragment key={ prompt.id || prompt.at }>
        <Quote data-found={ node && node === found || undefined } data-node={ node } title={ text }><b>{ prompt.source === `thread` ? `From ${ thread_sender( prompt.meta ) }:` : SOURCE_LABELS[ prompt.source ] }</b> { text }</Quote>
        <MessageImages images={ images } small />
    </Fragment>
} )

// A muted message's sender in the folded list: `You:` style labels, colon dropped
const sender_of = prompt => prompt.source === `thread` ? `From ${ thread_sender( prompt.meta ) }` : ( SOURCE_LABELS[ prompt.source ] || `You:` ).replace( /:$/, `` )

/** The folded line: "2 muted replies · 1 muted message". */
const muted_words = ( { turns, sent = [] } ) => [
    turns.length && `${ turns.length } muted ${ turns.length === 1 ? `reply` : `replies` }`,
    sent.length && `${ sent.length } muted ${ sent.length === 1 ? `message` : `messages` }`,
].filter( Boolean ).join( ` · ` )

/** Elapsed time that keeps counting while the card is on screen. */
function Elapsed( { from } ) {
    const [ now, set_now ] = useState( Date.now() )
    useEffect( () => {
        const timer = setInterval( () => set_now( Date.now() ), 15_000 )
        return () => clearInterval( timer )
    }, [] )
    if( !from ) return null
    return <time title="Elapsed">{ duration( Math.max( 0, now - from ) ) }</time>
}

// Card kind icons: what the card is, at a glance
const KIND_ICONS = { report: FileText, ask: MessageCircleQuestion, loop: Repeat }

/** A turn's kind: an answer to an ask, a loop run, or a reply worth reading. */
const kind_of = item => {
    if( [ ...item.prompts, ...item.hushed || [] ].some( prompt => prompt.source === `ask` ) ) return `ask`
    if( item.run ) return `loop`
    return `report`
}

/**
 * The running turn's status line: dots, plan step, elapsed. The terminal
 * button sits beside it or in the card header, never inside a toggle.
 * With the plan drawn as a rail the step lives there, not here.
 */
const WorkingLine = ( { live, from, railed = false } ) => <Working>
    <Typing aria-hidden="true"><i /><i /><i /></Typing>
    <span>
        <b>Working</b>
        { live.step && !railed && ` · Step ${ live.step.index } of ${ live.step.total } · ${ live.step.text }` }
    </span>
    <Elapsed from={ from } />
</Working>

/** Opens the agent's terminal sheet, typing live where the monitor allows it. */
const Terminal = ( { live } ) => {
    if( !live.session_id ) return null
    const open_terminal = event => {
        // Never let the click reach a card toggle
        event.stopPropagation()
        set_ui( { terminal: live.session_id, typing: Boolean( live.typing ) } )
    }
    return <TerminalButton $bare $icon aria-label="Open terminal" onClick={ open_terminal } title="Open terminal" type="button">
        <SquareTerminal aria-hidden="true" strokeWidth={ 1.5 } />
    </TerminalButton>
}

/**
 * The thread as a conversation of turn cards, oldest at the top, the running
 * turn at the bottom right above the composer. The latest card opens by
 * default, the rest start collapsed; short updates shrink to slim rows;
 * Babysit's own events fold into one thin line between cards; days get a
 * separator. A divider marks what is new since your last visit here.
 * @param {Object} props
 * @param {string} [props.thread_id] - Thread whose reading position is remembered
 * @param {Object[]} props.entries - Thread entries, oldest first
 * @param {boolean} props.truncated - Older entries live only on the host
 * @param {Function} [props.load_older] - Fetches older entries; none when they are all here
 * @param {Object[]} [props.sends] - This page's sends, with server status
 * @param {string} [props.fallback] - Latest reply when nothing is journaled yet
 * @param {Object|null} [props.live] - Running turn: `{ agent, step?, started_at?, session_id?, typing? }`
 * @param {Object[]} [props.plan] - The thread's plan, `{ text, status }` steps: a rail on the running card
 * @param {number|null} [props.plan_at] - When the plan last changed: a finished plan shows only on the turn that finished it
 * @param {string} [props.now] - What the agent is doing now, under the plan's active step
 * @param {Set<string>} [props.hidden_asks] - Asks shown as cards by the view (keep it stable: it keys the grouping memo)
 * @param {Function} [props.resend] - Resend a failed send
 * @param {Function} [props.drop] - Forget a failed send
 * @param {Function} [props.hold] - Makes the view's pin-to-bottom let go (landing on the unseen divider)
 * @param {boolean} [props.settled=true] - Entries are fresh, not a copy cached from an earlier visit (unseen waits for it)
 * @param {HTMLElement|null} [props.jump_slot] - Where the "N new" pill renders, right above the composer
 * @param {string[]} [props.muted] - Muted reply patterns (prefs `muted`): matching turns are hidden
 * @param {boolean} [props.searching] - The thread search sheet is open
 * @param {Function} [props.end_search] - Closes the search sheet
 */
export const Timeline = memo( function Timeline( { thread_id, entries, truncated, load_older = null, sends = [], fallback = ``, live = null, plan = [], plan_at = null, now = ``, hidden_asks, resend, drop, hold, settled = true, jump_slot = null, muted = [], searching = false, end_search } ) {

    const [ open, set_open ] = useState( {} )
    const [ limit, set_limit ] = useState( 30 )
    // Grouping walks every entry: redo it only when entries, sends or asks change, not on a card toggle
    const items = useMemo( () => timeline_items( entries ), [ entries ] )
    const { statuses, pending } = useMemo( () => match_sends( items, sends ), [ items, sends ] )
    const latest_send = sends.reduce( ( newest, send ) => !newest || send.at > newest.at ? send : newest, null )?.request_id
    // Patterns arrive as a fresh array per prefs frame: the shared predicate stays the same object while they don't change
    const is_muted = muted_for( muted )
    const { flow, open: unanswered } = useMemo( () => turn_cards( items, { hidden_asks, muted: is_muted } ), [ items, hidden_asks, is_muted ] )

    // New since you left: decided before the window, which must reach its divider
    const newest = items.at( -1 )?.at || null
    const { unseen, pill, top_ref, divider_ref, end_ref, jump } = use_unseen( { thread_id, flow, newest, settled, hold } )

    // Older entries still on the server: asked for by the button, or by a search
    const [ asked_older, set_asked_older ] = useState( false )
    const ask_older = () => {
        set_asked_older( true )
        set_limit( limit + 30 )
        load_older().finally( () => set_asked_older( false ) )
    }
    useEffect( () => {
        if( !searching || !load_older ) return
        set_asked_older( true )
        load_older().finally( () => set_asked_older( false ) )
    }, [ searching, load_older ] )

    // The last search hit you landed on: `{ node, key, kind, probe, query, at }`
    const [ found, set_found ] = useState( null )

    // The page you asked for, stretched back (up to a cap) to the first unseen card so landing works,
    // and always back to the search hit: new messages below never page it out while you read it
    const found_index = found ? flow.findIndex( item => key_of( item ) === found.node ) : -1
    const size = Math.max( window_size( flow, unseen.key, limit ), found_index < 0 ? 0 : flow.length - found_index )
    const shown = useMemo( () => flow.slice( -size ), [ flow, size ] )

    // Unseen cards carry `data-unseen`: the jump pill counts the ones still below the fold
    const unseen_ids = useMemo( () => new Set( unseen.ids ), [ unseen.ids ] )
    const fresh = item => item.id && unseen_ids.has( item.id ) || undefined

    // Length, weight, title, and collapsed preview per shown turn: measured once
    // when the flow or page grows, not per render.
    const facts = useMemo( () => new Map( shown.filter( item => item.kind === `turn` ).map( item => {
        const reply = item.reply?.text || ``
        const title = item.entry_kind === `tldr` ? item.text : headline_of( reply )
        const weight = card_weight( { tldr: item.entry_kind === `tldr`, reply } )
        const preview = weight === `report` && reply ? preview_of( reply, title ) : ``
        return [ key_of( item ), { lines: line_count( reply ), weight, title, preview } ]
    } ) ), [ shown ] )

    // The latest card opens by default; a toggle of yours wins over that
    const latest = flow.findLast( item => item.kind === `turn` )
    const latest_key = latest ? key_of( latest ) : null
    const is_open = ( state, key ) => key in state ? state[ key ] : key === latest_key
    const flip = key => set_open( current => ( { ...current, [ key ]: !is_open( current, key ) } ) )

    // ── Search ──────────────────────────────────────────────────────

    // Everything a search can land on: the flow, then the prompts no turn answered yet
    const search_nodes = useMemo( () => [ ...flow, ...unanswered ], [ flow, unanswered ] )

    // A hit: open its node (the window reaches back to it via `found`), stop following, close the sheet
    const pick = ( { node, key, kind, probe }, query ) => {
        set_open( current => ( { ...current, [ node ]: true } ) )
        hold?.( { seek: true } )
        set_found( { node, key, kind, probe, query, at: Date.now() } )
        end_search?.()
    }

    // Once it rendered open: mark every match, scroll the first one to the middle
    useEffect( () => {
        if( !found ) return
        const frame = requestAnimationFrame( () => {
            const nodes = [ ...document.querySelectorAll( `[data-node="${ CSS.escape( found.key ) }"]` ) ]
            const ranges = nodes.flatMap( node => match_ranges( node, found.query ) )
            if( globalThis.CSS?.highlights && globalThis.Highlight ) CSS.highlights.set( `thread-search`, new Highlight( ...ranges ) )
            // Land on the hit's own block: its prompt or event among the card's others (the block
            // holds the start of its text), a reply hit in the reply, else the first match
            // Text over chrome: a folded line's label or a card's title button repeats what the list or reply says
            const readable = ranges.filter( range => !range.startContainer.parentElement.closest( `button` ) )
            const pool = readable.length ? readable : ranges
            // The text's own block; the card itself (an li holding every prompt) is none
            const block = range => {
                const element = range.startContainer.parentElement.closest( `p, li, blockquote, pre, td, th, h1, h2, h3, h4, h5, h6` )
                return element && !element.hasAttribute( `data-node` ) ? squash( element.textContent ) : ``
            }
            const own = found.probe && pool.find( range => block( range ).includes( found.probe ) )
            const in_reply = found.kind === `reply` && pool.find( range => range.startContainer.parentElement.closest( `[data-testid="markdown-message"]` ) )
            // A reply hit trusts the reply first: its opening words may echo the prompt above it
            const target = ( found.kind === `reply` ? in_reply || own : own || in_reply ) || pool[ 0 ]
            // Opening the card grew the stream at the bottom: scroll anchoring may have re-pinned it
            // since the pick, so let go again. Instant: a smooth scroll's first steps read as "at the bottom"
            hold?.( { seek: true } )
            // The match itself to the middle (a tall code block's middle may be far from it); no match: the card's top
            const pane = nodes[ 0 ]?.closest( `[data-transcript]` )
            if( !target || !pane ) return scroll_within( nodes[ 0 ], `start`, `instant` )
            const { top, bottom } = target.getBoundingClientRect()
            const view = pane.getBoundingClientRect()
            pane.scrollTop += ( top + bottom ) / 2 - ( view.top + view.bottom ) / 2
        } )
        return () => cancelAnimationFrame( frame )
    }, [ found ] )
    // The marks go with the visit
    useEffect( () => () => globalThis.CSS?.highlights?.delete( `thread-search` ), [] )
    const found_on = key => found?.key === key || undefined

    const empty = !items.length && !pending.length
    // No journaled reply yet (a fresh launch, an older monitor): show the last one we know
    const orphan_fallback = !empty && !flow.some( item => item.kind === `turn` || item.kind === `muted` ) && fallback
    // A muted last reply with nothing journaled still gets its quiet line, never silence
    const fallback_node = fallback && { kind: `muted`, id: `muted-fallback`, prompts: [], turns: [ { kind: `turn`, text: fallback } ], sent: [] }
    // The running turn holds the prompts it is answering; idle, they stay your bubbles
    const live_prompts = live ? unanswered : []
    const bubbles = live ? [] : unanswered
    const live_from = live && ( live.started_at || unanswered[ 0 ]?.at || null )
    // Running with nothing new asked: the latest card is the turn still going, so it
    // carries the live state. New prompts (or no card yet) get a small card of their own
    // A muted line after it means the newest reply was muted: the small running card shows at the bottom instead
    const newest_reply = flow.findLast( item => item.kind === `turn` || item.kind === `muted` )
    const live_key = live && !live_prompts.length && newest_reply?.kind === `turn` ? latest_key : null

    // A multi-step plan: a rail while steps are left, a chip on the turn that finished it
    // The turn that counts: the running one, else the latest card's (its first prompt, else after the card before it)
    const previous_at = flow.filter( item => item.kind === `turn` ).at( -2 )?.at ?? null
    const since = live ? live_from : latest?.asked_at ?? previous_at
    const { rail: railed, chip, host } = plan_view( { plan, plan_at, live: Boolean( live ), since } )
    const rail_id = useId()
    const plan_key = `plan-${ latest_key }`
    const plan_open = Boolean( open[ plan_key ] )
    // "now" is live news: a finished plan's rail leaves it out
    const rail = <PlanRail compact detail={ index => live && index === host && now && <p>{ now }</p> } id={ rail_id } plan={ plan } />
    const open_plan = () => {
        flip( plan_key )
        if( plan_open ) return
        // Opened at the very bottom: let go of the pin and bring the rail into view
        hold?.()
        requestAnimationFrame( () => scroll_within( document.getElementById( rail_id ), `nearest`, `smooth` ) )
    }
    const plan_chip = <>
        <PlanDone aria-controls={ rail_id } aria-expanded={ plan_open } onClick={ open_plan } type="button">
            <CheckCheck aria-hidden="true" strokeWidth={ 2 } />Plan done · { plan.length } steps<ChevronDown aria-hidden="true" strokeWidth={ 2 } />
        </PlanDone>
        { plan_open && rail }
    </>


    // ── Rendering ───────────────────────────────────────────────────

    // Day separators go in front of the first node of each day
    let day = null
    const day_break = at => {
        if( !at ) return null
        const label = day_of( at )
        if( label === day ) return null
        day = label
        return <Day key={ `day-${ label }` }><span>{ label }</span></Day>
    }

    // The divider goes in front of the first unseen node
    const unseen_break = item => item.id && item.id === unseen.key
        ? <Unseen key="unseen" ref={ divider_ref }><span>New since you left</span></Unseen>
        : null

    const render = item => {
        const key = key_of( item )

        if( item.kind === `events` ) {
            const words = item.events.map( event_words ).join( ` · ` )
            const loop = item.events.some( is_loop_event )
            const Icon = loop ? Repeat : item.events.some( event => event.meta?.type === `queue` ) ? ListOrdered : ServerCog
            const expanded = Boolean( open[ key ] )
            return [
                <Divider data-found={ found_on( key ) } data-node={ key } key={ key }>
                    <button aria-expanded={ expanded } onClick={ () => flip( key ) } title={ words } type="button"><Icon aria-hidden="true" strokeWidth={ 1.5 } /><span>{ words }</span></button>
                </Divider>,
                expanded && <Events data-node={ key } key={ `${ key }-list` }><ul>{ item.events.map( event => <li key={ key_of( event ) }><time>{ hm( event.at ) }</time>{ event.text }</li> ) }</ul></Events>,
            ]
        }

        // Muted loop turns: one quiet line, the replies behind it (prefs `muted`)
        if( item.kind === `muted` ) {
            const expanded = Boolean( open[ key ] )
            // Your muted messages and the replies, in the order they happened (a message first on a tie)
            const hidden = [ ...item.sent || [], ...item.turns ].sort( ( first, second ) => ( first.at || 0 ) - ( second.at || 0 ) )
            return [
                // What you (or the queue, or an answer) said stays unless a pattern matches it: in order.
                // A message from another thread keeps its sender label, never a bubble of yours
                ...item.prompts.map( prompt => prompt.source === `thread` ? <li data-found={ found_on( key_of( prompt ) ) } data-node={ key_of( prompt ) } key={ key_of( prompt ) }><Prompts prompts={ [ prompt ] } /></li> : <Mine data-found={ found_on( key_of( prompt ) ) } data-node={ key_of( prompt ) } key={ key_of( prompt ) }>
                    <BubbleText found={ found_on( key_of( prompt ) ) && found.at } text={ prompt.text } />
                    <Delivery at={ prompt.at } drop={ drop } latest={ statuses.get( prompt.id )?.request_id === latest_send } resend={ resend } send={ statuses.get( prompt.id ) } />
                </Mine> ),
                <Divider data-found={ found_on( key ) } data-node={ key } key={ key }>
                    <button aria-expanded={ expanded } onClick={ () => flip( key ) } title="Hidden by Settings → Muted" type="button"><EyeOff aria-hidden="true" strokeWidth={ 1.5 } /><span>{ muted_words( item ) }</span></button>
                </Divider>,
                expanded && <Events data-node={ key } key={ `${ key }-list` }><ul>{ hidden.map( said => <li key={ key_of( said ) }><time>{ hm( said.at ) }</time>{ said.kind === `turn` ? `${ said.run ? `Run ${ said.run }: ` : `` }${ said.reply?.text || said.text }` : `${ sender_of( said ) }: ${ read_images( said.text ).text }` }</li> ) }</ul></Events>,
            ]
        }

        if( item.kind === `artifact` ) return <ArtifactCard entry={ item } key={ key } node={ key } unseen={ fresh( item ) } />

        if( item.kind === `ask` ) return <Note data-found={ found_on( key ) } data-node={ key } data-unseen={ fresh( item ) } key={ key }><MessageCircleQuestion aria-hidden="true" strokeWidth={ 1.5 } /><time>{ hm( item.at ) }</time> Asked: { item.text }</Note>

        // Agent turn
        const reply = item.reply?.text || ``
        const fact = facts.get( key )
        const title = fact?.title ?? ( item.entry_kind === `tldr` ? item.text : headline_of( reply ) )
        const lines = fact?.lines ?? 0
        const weight = fact?.weight ?? `report`
        const expanded = is_open( open, key ) && Boolean( reply )
        const running = key === live_key
        // Slim rows already read as short: the chip only speaks up from a few lines on
        const length = shows_length( lines ) && <Lines title="Rendered lines in the reply">{ lines_label( lines ) }</Lines>

        // A passing update: a slim row, unless it is the turn still running
        if( weight === `update` && !running ) return <Slim data-found={ found_on( key ) } data-node={ key } data-turn={ key } data-unseen={ fresh( item ) } data-weight="update" key={ key }>
            <Head aria-expanded={ expanded } as="button" onClick={ () => flip( key ) } type="button">
                <Dot aria-hidden="true" strokeWidth={ 1.5 } />
                <h3>{ title }</h3>
                { length }
                <time>{ hm( item.at ) }</time>
            </Head>
            { expanded && <SlimBody>
                <Prompts prompts={ item.prompts } />
                <MarkdownMessage>{ reply }</MarkdownMessage>
            </SlimBody> }
            { /* Plans often end on a short reply: the chip rides along, indented like the reply */ }
            { key === latest_key && chip && <SlimBody>{ plan_chip }</SlimBody> }
        </Slim>

        // A reply worth reading: the full card with its kind in front
        const kind = kind_of( item )
        const KindIcon = KIND_ICONS[ kind ]
        // The title is the TL;DR or the reply's own first line: never say it twice
        const preview = fact?.preview || ``
        const head = <>
            <Kind $kind={ kind } aria-hidden="true"><KindIcon strokeWidth={ 1.5 } /></Kind>
            { item.run && <Run>Run { item.run }</Run> }
            <h3>{ title }</h3>
            <Meta>{ length }<time>{ hm( item.at ) }</time></Meta>
        </>
        return <Card aria-label={ running ? `Running turn` : undefined } data-found={ found_on( key ) } data-live={ running || undefined } data-node={ key } data-turn={ key } data-unseen={ fresh( item ) } data-weight="report" key={ key }>
            <Row>
                { reply
                    ? <Head aria-expanded={ expanded } as="button" onClick={ () => flip( key ) } type="button">{ head }<ChevronDown aria-hidden="true" strokeWidth={ 1.5 } /></Head>
                    : <Head>{ head }</Head> }
                { running && <Terminal live={ live } /> }
            </Row>
            { running && !railed && <WorkingLine from={ live_from } live={ live } /> }
            <Prompts prompts={ item.prompts } />
            { preview && !expanded && <Preview>{ preview }</Preview> }
            { expanded && <Reply><MarkdownMessage>{ reply }</MarkdownMessage></Reply> }
            { /* A planned turn ends with its rail, then the working line, right above the composer */ }
            { running && railed && <>{ rail }<WorkingLine from={ live_from } live={ live } railed /></> }
            { key === latest_key && chip && plan_chip }
        </Card>
    }

    return <>
        { flow.length > size && <More><button onClick={ () => set_limit( size + 30 ) } type="button">Show older entries</button></More> }
        { load_older && flow.length <= size && <More><button disabled={ asked_older } onClick={ ask_older } type="button">{ asked_older ? `Loading older entries…` : `Show older entries` }</button></More> }
        { truncated && !load_older && flow.length <= size && <More>Older history lives on the host (<code>babysit</code> transcript archive).</More> }

        <List aria-label="Timeline" ref={ top_ref }>

            { empty && ( fallback && !is_muted( fallback )
                ? <Fallback><MarkdownMessage>{ fallback }</MarkdownMessage></Fallback>
                : fallback ? render( fallback_node )
                    : !live && <Note><ServerCog aria-hidden="true" strokeWidth={ 1.5 } />No messages yet: replies appear here as turns finish.</Note> ) }

            { shown.flatMap( item => [ day_break( item.at ), unseen_break( item ), render( item ) ] ) }

            { orphan_fallback && ( is_muted( fallback ) ? render( fallback_node ) : <Fallback><MarkdownMessage>{ fallback }</MarkdownMessage></Fallback> ) }

            { /* A message from another thread keeps its sender label, never a bubble of yours */ }
            { bubbles.map( item => [ day_break( item.at ), item.source === `thread` ? <li data-found={ found_on( key_of( item ) ) } data-node={ key_of( item ) } key={ key_of( item ) }><Prompts prompts={ [ item ] } /></li> : <Mine data-found={ found_on( key_of( item ) ) } data-node={ key_of( item ) } key={ key_of( item ) }>
                <BubbleText found={ found_on( key_of( item ) ) && found.at } text={ item.text } />
                <Delivery at={ item.at } drop={ drop } latest={ statuses.get( item.id )?.request_id === latest_send } resend={ resend } send={ statuses.get( item.id ) } />
            </Mine> ] ) }

            { /* Voice messages still uploading or being transcribed */ }
            <OutgoingVoice place={ thread_id } thread_id={ thread_id } />

            { pending.map( send => <Mine key={ send.request_id }>
                <BubbleText images={ send.images } text={ send.text || send.preview } />
                <Delivery at={ send.at } drop={ drop } latest={ send.request_id === latest_send } resend={ resend } send={ send } />
            </Mine> ) }

            { /* A turn with no card yet (fresh thread, or new prompts): a small live card */ }
            { /* With a rail, prompts and plan come first so the working line closes the card */ }
            { live && !live_key && <Card aria-label="Running turn" data-live="true">
                { railed && <><Prompts found={ found?.key } landing prompts={ live_prompts } />{ rail }</> }
                <Row>
                    <WorkingLine from={ live_from } live={ live } railed={ railed } />
                    <Terminal live={ live } />
                </Row>
                { !railed && <Prompts found={ found?.key } landing prompts={ live_prompts } /> }
            </Card> }

            { /* Always mounted so screen readers hear the turn start */ }
            <li aria-live="polite" className="visually-hidden">{ live ? `${ live.agent } is working` : `` }</li>

        </List>

        { /* The stream's end: the jump pill retires once this is in view */ }
        <div aria-hidden="true" ref={ end_ref } />

        { searching && <ThreadSearch close={ () => end_search?.() } loading={ asked_older } key_of={ key_of } nodes={ search_nodes } pick={ pick } truncated={ truncated || Boolean( load_older ) } /> }

        { pill > 0 && jump_slot && createPortal( <Jump>
            <Button onClick={ jump } type="button">{ pill } new<ArrowDown aria-hidden="true" strokeWidth={ 1.5 } /></Button>
        </Jump>, jump_slot ) }
    </>

} )
