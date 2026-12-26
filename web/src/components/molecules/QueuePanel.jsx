import { useState } from 'react'
import { ArrowDown, ArrowUp, ChevronDown, Clock, FastForward, GripVertical, Hourglass, ListOrdered, Mic, Paperclip, Pause, Pencil, Play, Repeat, RotateCw, Send, Trash2, TriangleAlert, X, Zap } from 'lucide-react'
import styled from 'styled-components'
import { Badge } from '../atoms/Badge.jsx'
import { Button } from '../atoms/Button.jsx'
import { Notice } from '../atoms/Notice.jsx'
import { PanelPopover } from './Popover.jsx'
import { LoopMoveForm } from '../organisms/LoopMove.jsx'
import { until_label } from '../../modules/snooze.js'
import { hold_updates } from '../../modules/api.js'
import { await_request, can, host_op, message_op, new_request_id, queue_op, send_op } from '../../modules/data.js'
import { remember_send, retryable, submit, toast } from '../../modules/store.js'
import { confirm, unsnooze } from '../../modules/actions.js'
import { has_due_items, hold_reason } from '../../modules/queue_hold.js'
import { use_draft } from '../../hooks/use_draft.js'
import { read_files, with_kept_files } from '../../modules/images.js'
import { read_spoken, spoken_words } from '../../modules/voice.js'
import { clock, countdown, thread_message_text, thread_sender } from '../../modules/format.js'
import { loop_run_prompts } from '../../modules/loop_run.js'
import { use_clock } from '../../hooks/use_clock.js'

// Opens above the composer; the list scrolls inside so the composer stays put
const Card = styled.section`
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 0.75rem;
    box-shadow: 0 -4px 18px rgb(0 0 0 / 6%);
    display: grid;
    gap: 0.5rem;
    grid-template-columns: minmax(0, 1fr);
    margin-bottom: 0.5rem;
    max-height: min(calc(var(--screen, 100vh) * 0.45), 28rem);
    overflow-y: auto;
    /* Vertical only: an x-axis contain blocks pinch-zoom panning and swipe-back over this box */
    overscroll-behavior-y: contain;
    padding: 0.5rem 0.75rem 0.75rem;

    > header { align-items: center; display: flex; flex-wrap: wrap; gap: 0.5rem; justify-content: space-between; min-height: 2.25rem; }
    > header h2 { align-items: center; display: flex; font-size: 1rem; gap: 0.5rem; margin: 0; }
    > header > div { display: flex; gap: 0.5rem; }
    ol { display: grid; gap: 0.25rem; grid-template-columns: minmax(0, 1fr); list-style: none; margin: 0; padding: 0; }
`

// Composer-row chip: how many, and when the next one fires
const Chip = styled.button`
    align-items: center;
    background: ${ ( { $uncertain } ) => $uncertain ? `color-mix(in srgb, var(--warning) 14%, var(--surface))` : `var(--soft)` };
    border: 1px solid ${ ( { $uncertain } ) => $uncertain ? `var(--warning)` : `var(--line)` };
    border-radius: 999px;
    color: var(--text);
    cursor: pointer;
    display: inline-flex;
    font: inherit;
    font-size: 0.8125rem;
    gap: 0.375rem;
    min-height: 2rem;
    min-width: 0;
    padding: 0 0.625rem;
    position: relative;
    transition: background 160ms ease;

    &::before { content: ''; inset: -0.375rem 0; position: absolute; }
    &:hover { background: var(--hover); }
    > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    svg { color: ${ ( { $uncertain } ) => $uncertain ? `var(--warning)` : `var(--muted)` }; flex-shrink: 0; height: 0.875rem; width: 0.875rem; }
    > svg:last-child { transition: transform 160ms ease; }
    &[aria-expanded='true'] > svg:last-child { transform: rotate(180deg); }

    > span small { font-size: inherit; }
    /* Narrow: just the count, so the chip and Send share a row */
    @container composer-bar (max-width: 26rem) { > span small { display: none; } }
    /* Phones: just the number, so the chip, the tools and Send share a row */
    @media (max-width: 47.99rem) {
        > span span, > span small, > svg:last-child { display: none; }
    }
`

const Item = styled.li`
    container: queue-item / inline-size;
    align-items: flex-start;
    background: ${ ( { $over } ) => $over ? `var(--soft)` : `transparent` };
    border: 1px solid ${ ( { $uncertain } ) => $uncertain ? `var(--warning)` : `var(--line)` };
    border-radius: 0.5rem;
    display: grid;
    gap: 0.25rem 0.5rem;
    grid-template-columns: auto minmax(0, 1fr) auto;
    padding: 0.5rem 0.5rem 0.5rem 0.25rem;

    > svg { color: var(--muted); cursor: grab; height: 1rem; margin-top: 0.25rem; width: 1rem; }
    /* Rows preview; the full text (up to 16 KiB) opens in the editor */
    p { -webkit-box-orient: vertical; display: -webkit-box; -webkit-line-clamp: 6; margin: 0; overflow: hidden; overflow-wrap: anywhere; white-space: pre-wrap; }
    textarea { border: 1px solid var(--border); border-radius: 0.5rem; font: inherit; min-height: 4rem; padding: 0.5rem; resize: vertical; width: 100%; }
`

const Meta = styled.div`
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem;
    grid-column: 2 / -1;
`

const Tools = styled.div`
    display: flex;
    flex-wrap: wrap;
    gap: 0.125rem;
    /* Narrow: the message gets the row, the tools the next one */
    @container queue-item (max-width: 22rem) { grid-column: 2 / -1; justify-content: flex-end; }

    button { color: var(--muted); }
`

const Row = styled.div`
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    grid-column: 2 / -1;
`

// The loop's wait field: minutes in, idle_s out (protocol: 30s to 24h)
const Wait = styled.label`
    align-items: center;
    color: var(--muted);
    display: inline-flex;
    font-size: 0.8125rem;
    gap: 0.375rem;

    input { background: var(--background); border: 1px solid var(--line); border-radius: 0.375rem; color: var(--text); font: inherit; font-size: 1rem; padding: 0.125rem 0.375rem; width: 4.5rem; }
    input:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--halo); outline: none; }
`

/**
 * "After idle __ min" for the loop: this thread, this session (never yaml).
 * Saves on Enter or blur; empty goes back to the launch default.
 * @param {Object} props
 * @param {Object} props.item - The repeat item
 * @param {number|null} props.fallback_s - Launch default wait, for the placeholder
 * @param {Function} props.save - ( idle_s|null ) => void
 */
function LoopWait( { item, fallback_s, save } ) {
    const current = item.idle_s ? String( item.idle_s / 60 ) : ``
    const [ value, set_value ] = useState( current )
    const commit = () => {
        const minutes = value.trim() === `` ? null : Number( value )
        const idle_s = minutes === null ? null : Math.round( minutes * 60 )
        if( idle_s === ( item.idle_s || null ) ) return
        if( idle_s !== null && !( idle_s >= 30 && idle_s <= 86_400 ) ) {
            set_value( current )
            return toast( `Loop wait: 0.5 to 1440 minutes`, { error: true } )
        }
        save( idle_s )
    }
    return <Wait title={ `Empty: the launch default${ fallback_s ? ` (${ fallback_s / 60 } min)` : `` }. This thread only` }>
        After idle
        <input inputMode="decimal" max="1440" min="0.5" onBlur={ commit } onChange={ event => set_value( event.target.value ) } onKeyDown={ event => event.key === `Enter` && event.currentTarget.blur() } placeholder={ fallback_s ? String( fallback_s / 60 ) : `` } step="0.5" type="number" value={ value } />
        min
    </Wait>
}

// The next-run badge as a button: it opens the move form
const BadgeButton = styled( Badge ).attrs( { as: `button` } )`
    cursor: pointer;
    font-family: inherit;
    position: relative;

    /* Invisible hit area to ~44px, like the snooze chip (::before is the Badge's dot) */
    /* A taller hit area on touch only: on desktop it would cover the row's tools above */
    @media (pointer: coarse) { &::after { content: ''; inset: -0.5rem -0.25rem; position: absolute; } }
    svg { height: 0.75rem; width: 0.75rem; }
    &:hover { background: color-mix(in srgb, var(--loop) 30%, transparent); }
    &:focus-visible { box-shadow: 0 0 0 3px var(--halo); outline: none; }
`

/**
 * The loop's next run, ticking: `next in 4m`, or the pending Run now. Where
 * the monitor can move it, the badge opens the move form (a typed time).
 */
function LoopNext( { item, loop_at, session } ) {
    const now = use_clock()
    if( item.run_now ) return <Badge $color="var(--loop)"><FastForward aria-hidden="true" strokeWidth={ 1.5 } />runs at next idle</Badge>
    // Busy: no countdown; a moved run still says when it's due
    const due = Date.parse( item.next_at )
    const text = loop_at ? `next ${ countdown( loop_at, now ) }`
        : due > now ? `next at ${ until_label( due, now ) }`
            // Due but held back: by a turn it runs at the next idle; a pause holds it
            : Number.isFinite( due ) && !session?.queue?.paused ? `runs at next idle` : null
    // Only a waiting loop moves: the host refuses one that's sending or unsure
    if( !can( session, `loop_move` ) || item.state !== `pending` ) return text && <Badge $color="var(--loop)">{ text }</Badge>
    return <PanelPopover button={ { $color: `var(--loop)`, 'data-loop-next': `` } } icon={ <>{ text || `next run` }<ChevronDown aria-hidden="true" strokeWidth={ 2 } /></> } label={ text ? `${ text }: move` : `Move next loop run` } trigger={ BadgeButton }>
        { close => <LoopMoveForm done={ close } moved_to={ item.next_at } session={ session } /> }
    </PanelPopover>
}

const TRIGGER = {
    idle: { icon: Hourglass, label: () => `on idle` },
    at: { icon: Clock, label: item => `at ${ clock( Date.parse( item.at ) ) }` },
    repeat: { icon: Repeat, label: () => `repeat on idle` },
}

const BUSY_LABELS = { interrupt: <><Zap aria-hidden="true" strokeWidth={ 1.5 } />interrupts</>, now: <><Send aria-hidden="true" strokeWidth={ 1.5 } />sending now</>, wait: `waits for idle` }

const STATE_LABELS = { sending: `sending…`, delivered: `delivered`, uncertain: `delivery uncertain` }

// What goes along with a message, by name
const MAX_NAMED = 3
const FileBadges = ( { files } ) => <>
    { files.slice( 0, MAX_NAMED ).map( ( { name, line }, index ) => <Badge data-file={ name } key={ `${ index }-${ line }` }><Paperclip aria-label="File" strokeWidth={ 1.5 } />{ name }</Badge> ) }
    { files.length > MAX_NAMED && <Badge>+{ files.length - MAX_NAMED } files</Badge> }
</>

/** Items still waiting to go (delivered ones linger briefly on the host). */
export const waiting_items = queue => queue.items.filter( item => item.state !== `delivered` )

/**
 * The queue at a glance: a chip in the composer row, absent when nothing is
 * queued. Amber when a delivery is uncertain; click opens the full list.
 * @param {Object} props
 * @param {Object} props.queue - `{ paused, items }`
 * @param {boolean} props.open - The list is showing
 * @param {Object} [props.session] - Live session, to say when items are on hold
 * @param {Function} props.toggle - Open or close the list
 */
export function QueueChip( { queue, session, open, toggle } ) {
    const items = waiting_items( queue )
    if( !items.length ) return null
    const uncertain = items.some( item => item.state === `uncertain` )
    const next = TRIGGER[ items[ 0 ].trigger ]
    const held = !queue.paused && has_due_items( items ) && hold_reason( session )
    const when = uncertain ? `delivery uncertain` : queue.paused ? `paused` : held ? `on hold: ${ held.short }` : `next ${ next.label( items[ 0 ] ) }`
    return <Chip $uncertain={ uncertain } aria-controls="queue-panel" aria-expanded={ open } aria-label={ `${ items.length } queued · ${ when }` } onClick={ toggle } title={ held?.long || `${ items.length } queued · ${ when }` } type="button">
        { uncertain ? <TriangleAlert aria-hidden="true" strokeWidth={ 1.5 } /> : <ListOrdered aria-hidden="true" strokeWidth={ 1.5 } /> }
        <span>{ items.length }<span> queued</span><small> · { when }</small></span>
        <ChevronDown aria-hidden="true" strokeWidth={ 1.5 } />
    </Chip>
}

/**
 * The thread's host-side queue: reorder (drag or ↑↓), edit, remove, pause,
 * and settle uncertain deliveries. Live threads talk to their monitor; a
 * dormant thread edits the host store through the dispatcher.
 * @param {Object} props
 * @param {Object} props.session - Full session (live), or a closed-thread stand-in
 * @param {string} props.thread_id - Thread the queue belongs to
 * @param {Object} props.queue - `{ paused, items }`
 * @param {Function} props.close - Hide the list again
 */
export function QueuePanel( { session, thread_id, queue, close } ) {

    // A half-edited queued message stays with the tab (an update reload keeps it)
    const [ editing, set_editing ] = use_draft( `queue-edit:${ thread_id }`, null )
    const [ drag, set_drag ] = useState( null )
    // The item Send now is moving, so a double click can't send it twice
    const [ skipping, set_skipping ] = useState( null )
    const [ over, set_over ] = useState( null )

    const done = <Button $bare $icon aria-label="Close queue" onClick={ close } type="button"><X aria-hidden="true" strokeWidth={ 1.5 } /></Button>

    if( session?.live && !can( session, `queue` ) ) return <Card aria-label="Queue" id="queue-panel">
        <header><h2>Queue</h2>{ done }</header>
        <Notice>This session runs an older Babysit. Restart session to enable the queue.</Notice>
    </Card>

    const items = waiting_items( queue )

    // Live: the monitor; dormant: the dispatcher edits the store directly
    // `then` runs only once the host took it
    const run = ( body, label, then ) => {
        const operation = session?.live ? queue_op( session, body ) : host_op( `queue`, { thread_id, ...body } )
        return submit( operation, { label } ).then( then ).catch( error => toast( `${ label }: ${ error.message }`, { error: true } ) )
    }

    // `to` is a slot in the visible list; the host splices the full list, where
    // delivered items may still linger, so land next to the item in that slot
    const move = ( item, to ) => {
        if( to < 0 || to >= items.length ) return
        const rest = queue.items.filter( other => other.id !== item.id )
        const after = to > items.indexOf( item ) ? 1 : 0
        run( { op: `move`, item_id: item.id, to: rest.indexOf( items[ to ] ) + after }, `Reorder` )
    }

    /**
     * Skip the line. A plain item leaves the queue first and is typed only once
     * the monitor confirms the removal, so it can't go out twice; a rejected
     * message puts it back at the end. Requests skip the offline outbox: a
     * half-done skip must fail loudly, not replay later. A loop's repeat item
     * stays and sends a copy. Not offered for ask answers (Asks has its own),
     * uncertain or multi-step items, or while the agent waits on a dialog, a
     * login or startup, or is frozen.
     */
    const send_now = async item => {
        if( skipping ) return
        if( session.blocked === `unknown` && !await confirm( { title: `Send now?`, body: `${ session.agent === `claude` ? `Claude` : `The agent` }'s input box may hold unsent text; this message is typed after it.`, action: `Send now` } ) ) return
        set_skipping( item.id )
        // Remove → send → maybe restore: an update reload in a gap would lose the item
        const release = hold_updates()
        try {
            const fail = message => toast( `Send now: ${ message }`, { error: true } )
            if( item.trigger !== `repeat` ) {
                const removal = queue_op( session, { op: `remove`, item_id: item.id } )
                // Lost on the way is not refused: the item may be gone, so ask before giving up on it
                await send_op( removal ).catch( error => {
                    if( !retryable( error ) ) throw error
                } )
                const removed = await await_request( session.session_id, removal.body.request_id )
                if( removed.status !== `accepted` ) return fail( removed.message || `the queue didn't confirm, so nothing was sent. If it is gone from the queue, send it again: "${ item.text }"` )
            }
            const message = message_op( session, item.text )
            remember_send( message.body.request_id, item.text, session.session_id )
            // A lost response is not a refusal: the request may have landed, so ask for its verdict either way
            await send_op( message ).catch( () => null )
            const typed = await await_request( session.session_id, message.body.request_id )
            if( typed.status === `accepted` ) unsnooze( session.thread_id )
            if( item.trigger === `repeat` || typed.status === `accepted` ) return
            if( ![ `rejected`, `failed` ].includes( typed.status ) ) return fail( `delivery not confirmed yet. Check the thread before sending "${ item.text.slice( 0, 60 ) }" again.` )
            const { text, trigger, at, busy } = item
            const restore = queue_op( session, { op: `add`, item: { id: new_request_id(), text, trigger, busy, ...trigger === `at` && { at } } } )
            await send_op( restore ).catch( () => null )
            const restored = await await_request( session.session_id, restore.body.request_id )
            fail( restored.status === `accepted`
                ? `${ typed.message || `not delivered` }. It's back in the queue.`
                : `${ typed.message || `not delivered` }, and it couldn't go back in the queue: "${ text }"` )
        } catch ( error ) {
            toast( `Send now: ${ error.message }`, { error: true } )
        } finally {
            release()
            set_skipping( null )
        }
    }
    // An answer can't leave the queue (that drops the ask): it turns due now
    // with busy=now instead, so its ask is still marked delivered on typing.
    // So does a voice message or one with files: only the queue hands an agent the sound and the files
    const stays = item => item.trigger !== `repeat` && Boolean( read_spoken( item.text ) || read_files( item.text ).files.length )
    const send_answer_now = item => run( { op: `update`, item: { id: item.id, trigger: `at`, at: new Date().toISOString(), busy: `now` } }, `Send now`, () => unsnooze( thread_id ) )
    const can_send_answer_now = item => session?.live && can( session, `queue_now` ) && ( item.source === `ask` || stays( item ) ) && item.state === `pending` && item.busy !== `now`
    // Run now: the loop itself goes at the next settled idle (its === steps
    // and schedule intact). Shows exactly what will be typed first
    const can_run_loop = item => session?.live && can( session, `loop_timer` ) && !queue.paused && item.trigger === `repeat` && item.state === `pending` && !item.run_now
    const run_loop = async item => {
        const prompts = loop_run_prompts( queue.items, item )
        const ahead = prompts.length - 1
        const agent = session.agent === `claude` ? `Claude` : `the agent`
        const when = session.activity === `idle` ? `in a few seconds` : `when ${ agent } finishes this turn`
        const ok = await confirm( {
            title: `Run loop now?`,
            body: `Types ${ ahead ? `these, in order,` : `this` } ${ when }. Then the loop waits its usual time again.`,
            prompts,
            action: `Run now`,
        } )
        if( ok ) run( { op: `run_loop`, item_id: item.id }, `Run loop now` )
    }
    // Default wait for the placeholder: what the host counts with, unless a Run now shortens it
    // (a Run now or a later === step publishes the 5s settle instead: no placeholder then)
    const fallback_wait = item => !item.idle_s && !item.run_now && !item.next_at && !item.segment ? session?.queue?.loop_idle_s : null

    const can_send_now = item => session?.live && !stays( item ) && !read_files( item.text ).files.length && session.status !== `frozen` && [ null, `background`, `unknown` ].includes( session.blocked ) && item.source !== `ask` && item.state === `pending`
        // A multi-step item (=== between steps) goes one step per idle; raw, it would resend done steps
        && !/^={3,}$/m.test( item.text )

    const save = item => {
        if( !editing.text.trim() ) return
        run( { op: `update`, item: { id: item.id, text: with_kept_files( editing.text, read_files( item.text ).files ) } }, `Edit queue item` )
        set_editing( null )
    }

    const drop = target => {
        const from = items.find( item => item.id === drag )
        if( from && from.id !== target.id ) move( from, items.indexOf( target ) )
        set_drag( null )
        set_over( null )
    }

    return <Card aria-label="Queue" id="queue-panel">
        <header>
            <h2>Queue { queue.paused && <Badge><Pause aria-hidden="true" strokeWidth={ 1.5 } />paused</Badge> }</h2>
            <div>
                { items.length > 0 && <Button $quiet onClick={ () => run( { op: queue.paused ? `resume` : `pause` }, queue.paused ? `Resume queue` : `Pause queue` ) } type="button">
                    { queue.paused ? <Play aria-hidden="true" strokeWidth={ 1.5 } /> : <Pause aria-hidden="true" strokeWidth={ 1.5 } /> }{ queue.paused ? `Resume` : `Pause` }
                </Button> }
                { done }
            </div>
        </header>

        { !queue.paused && has_due_items( items ) && hold_reason( session ) && <Notice>On hold. { hold_reason( session ).long }</Notice> }

        <ol aria-label="Queued messages">
            { items.map( ( item, index ) => {
                const trigger = TRIGGER[ item.trigger ]
                const TriggerIcon = trigger.icon
                const uncertain = item.state === `uncertain`
                return <Item
                    $over={ over === item.id }
                    $uncertain={ uncertain }
                    data-item={ item.id }
                    draggable={ editing?.id !== item.id }
                    key={ item.id }
                    onDragEnd={ () => set_drag( null ) }
                    onDragOver={ event => {
                        event.preventDefault()
                        set_over( item.id )
                    } }
                    onDragStart={ () => set_drag( item.id ) }
                    onDrop={ () => drop( item ) }
                >
                    <GripVertical aria-hidden="true" strokeWidth={ 1.5 } />
                    { editing?.id === item.id
                        ? <textarea aria-label="Edit queued message" autoFocus onChange={ event => set_editing( { ...editing, text: event.target.value } ) } onKeyDown={ event => {
                            if( event.key === `Escape` ) set_editing( null )
                            if( event.key === `Enter` && ( event.metaKey || event.ctrlKey ) ) save( item )
                        } } value={ editing.text }
                        />
                        : <p>{ read_spoken( item.text ) && <><Mic aria-label="Voice message" strokeWidth={ 1.5 } style={ { height: `0.875rem`, verticalAlign: `-0.125rem`, width: `0.875rem` } } /> </> }{ spoken_words( read_files( thread_message_text( item.text, item.source ) ).text ) }</p> }
                    <Tools>
                        { editing?.id === item.id
                            ? <Button onClick={ () => save( item ) } type="button">Save</Button>
                            : <>
                                { can_send_answer_now( item ) && <Button $bare $icon aria-label="Send now" onClick={ () => send_answer_now( item ) } title="Send now" type="button"><Send aria-hidden="true" strokeWidth={ 1.5 } /></Button> }
                                { can_run_loop( item ) && <Button $bare $icon aria-label="Run loop now" onClick={ () => run_loop( item ) } title="Run loop now" type="button"><FastForward aria-hidden="true" strokeWidth={ 1.5 } /></Button> }
                                { can_send_now( item ) && !can_send_answer_now( item ) && !( item.trigger === `repeat` && can( session, `loop_timer` ) ) && <Button $bare $icon aria-label="Send now" disabled={ Boolean( skipping ) } onClick={ () => send_now( item ) } title={ item.trigger === `repeat` ? `Send a copy now; the loop keeps its schedule` : `Send now` } type="button"><Send aria-hidden="true" strokeWidth={ 1.5 } /></Button> }
                                <Button $bare $icon aria-label="Move up" disabled={ index === 0 } onClick={ () => move( item, index - 1 ) } type="button"><ArrowUp aria-hidden="true" strokeWidth={ 1.5 } /></Button>
                                <Button $bare $icon aria-label="Move down" disabled={ index === items.length - 1 } onClick={ () => move( item, index + 1 ) } type="button"><ArrowDown aria-hidden="true" strokeWidth={ 1.5 } /></Button>
                                <Button $bare $icon aria-label="Edit" disabled={ item.state === `sending` } onClick={ () => set_editing( { id: item.id, text: read_files( item.text ).text } ) } type="button"><Pencil aria-hidden="true" strokeWidth={ 1.5 } /></Button>
                                <Button $bare $icon aria-label="Remove" onClick={ () => run( { op: `remove`, item_id: item.id }, `Remove queue item` ) } type="button"><Trash2 aria-hidden="true" strokeWidth={ 1.5 } /></Button>
                            </> }
                    </Tools>
                    <Meta>
                        <FileBadges files={ read_files( item.text ).files } />
                        <Badge><TriggerIcon aria-hidden="true" strokeWidth={ 1.5 } />{ trigger.label( item ) }</Badge>
                        { item.trigger === `at` && <Badge>{ BUSY_LABELS[ item.busy ] || BUSY_LABELS.wait }</Badge> }
                        { STATE_LABELS[ item.state ] && <Badge $color={ uncertain ? `var(--warning)` : undefined }>{ STATE_LABELS[ item.state ] }</Badge> }
                        { item.source && item.source !== `web` && <Badge>from { item.source === `thread` ? thread_sender( item.meta ) : item.source }</Badge> }
                        { item.trigger === `repeat` && session?.live && <LoopNext item={ item } loop_at={ session.queue?.loop_at } session={ session } /> }
                    </Meta>
                    { item.trigger === `repeat` && session?.live && can( session, `loop_timer` ) && <Row>
                        <LoopWait fallback_s={ fallback_wait( item ) } item={ item } key={ `${ item.id }:${ item.idle_s }` } save={ idle_s => run( { op: `update`, item: { id: item.id, idle_s } }, `Loop wait` ) } />
                    </Row> }
                    { uncertain && <Row>
                        <small>The host restarted mid-send; it may or may not have arrived.</small>
                        <Button $quiet onClick={ () => run( { op: `ack_uncertain`, item_id: item.id, resolution: `resend` }, `Resend` ) } type="button"><RotateCw aria-hidden="true" strokeWidth={ 1.5 } />Resend</Button>
                        <Button $quiet onClick={ () => run( { op: `ack_uncertain`, item_id: item.id, resolution: `drop` }, `Drop` ) } type="button"><Trash2 aria-hidden="true" strokeWidth={ 1.5 } />Drop</Button>
                    </Row> }
                </Item>
            } ) }
        </ol>
    </Card>

}
