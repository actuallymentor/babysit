import { useState } from 'react'
import { ArrowDown, ArrowUp, Clock, GripVertical, Hourglass, Pause, Pencil, Play, Repeat, RotateCw, Trash2, Zap } from 'lucide-react'
import styled from 'styled-components'
import { Badge } from '../atoms/Badge.jsx'
import { Button } from '../atoms/Button.jsx'
import { Notice } from '../atoms/Notice.jsx'
import { can, host_op, queue_op } from '../../modules/data.js'
import { submit, toast } from '../../modules/store.js'
import { clock } from '../../modules/format.js'

const Card = styled.section`
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 0.75rem;
    display: grid;
    gap: 0.5rem;
    padding: 0.75rem 1rem 1rem;

    > header { align-items: center; display: flex; gap: 0.5rem; justify-content: space-between; min-height: 2.25rem; }
    > header h2 { align-items: center; display: flex; font-size: 1rem; gap: 0.5rem; margin: 0; }
    ol { display: grid; gap: 0.25rem; list-style: none; margin: 0; padding: 0; }
`

const Item = styled.li`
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
    gap: 0.125rem;

    button { color: var(--muted); }
`

const Row = styled.div`
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    grid-column: 2 / -1;
`

const TRIGGER = {
    idle: { icon: Hourglass, label: () => `on idle` },
    at: { icon: Clock, label: item => `at ${ clock( Date.parse( item.at ) ) }` },
    repeat: { icon: Repeat, label: () => `repeat on idle` },
}

const STATE_LABELS = { sending: `sending…`, delivered: `delivered`, uncertain: `delivery uncertain` }

/**
 * The thread's host-side queue: reorder (drag or ↑↓), edit, remove, pause,
 * and settle uncertain deliveries. Live threads talk to their monitor; a
 * dormant thread edits the host store through the dispatcher.
 * @param {Object} props
 * @param {Object} props.session - Full session (live), or a closed-thread stand-in
 * @param {string} props.thread_id - Thread the queue belongs to
 * @param {Object} props.queue - `{ paused, items }`
 */
export function QueuePanel( { session, thread_id, queue } ) {

    const [ editing, set_editing ] = useState( null )
    const [ drag, set_drag ] = useState( null )
    const [ over, set_over ] = useState( null )

    if( session?.live && !can( session, `queue` ) ) return <Card aria-label="Queue">
        <header><h2>Queue</h2></header>
        <Notice>This session runs an older Babysit. Restart session to enable the queue.</Notice>
    </Card>

    const items = queue.items.filter( item => item.state !== `delivered` )

    // Live: the monitor; dormant: the dispatcher edits the store directly
    const run = ( body, label ) => {
        const operation = session?.live ? queue_op( session, body ) : host_op( `queue`, { thread_id, ...body } )
        return submit( operation, { label } ).catch( error => toast( `${ label }: ${ error.message }`, { error: true } ) )
    }

    const move = ( item, to ) => to >= 0 && to < items.length && run( { op: `move`, item_id: item.id, to }, `Reorder` )

    const save = item => {
        if( !editing.text.trim() ) return
        run( { op: `update`, item: { id: item.id, text: editing.text } }, `Edit queue item` )
        set_editing( null )
    }

    const drop = target => {
        const from = items.find( item => item.id === drag )
        if( from && from.id !== target.id ) move( from, items.indexOf( target ) )
        set_drag( null )
        set_over( null )
    }

    return <Card aria-label="Queue">
        <header>
            <h2>Queue { queue.paused && <Badge><Pause aria-hidden="true" strokeWidth={ 1.5 } />paused</Badge> }</h2>
            { items.length > 0 && <Button $quiet onClick={ () => run( { op: queue.paused ? `resume` : `pause` }, queue.paused ? `Resume queue` : `Pause queue` ) } type="button">
                { queue.paused ? <Play aria-hidden="true" strokeWidth={ 1.5 } /> : <Pause aria-hidden="true" strokeWidth={ 1.5 } /> }{ queue.paused ? `Resume` : `Pause` }
            </Button> }
        </header>

        { items.length === 0 && <Notice>Nothing queued. Use Queue in the composer to send something on idle, at a time, or on repeat.</Notice> }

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
                        } } value={ editing.text } />
                        : <p>{ item.text }</p> }
                    <Tools>
                        { editing?.id === item.id
                            ? <Button onClick={ () => save( item ) } type="button">Save</Button>
                            : <>
                                <Button $bare $icon aria-label="Move up" disabled={ index === 0 } onClick={ () => move( item, index - 1 ) } type="button"><ArrowUp aria-hidden="true" strokeWidth={ 1.5 } /></Button>
                                <Button $bare $icon aria-label="Move down" disabled={ index === items.length - 1 } onClick={ () => move( item, index + 1 ) } type="button"><ArrowDown aria-hidden="true" strokeWidth={ 1.5 } /></Button>
                                <Button $bare $icon aria-label="Edit" disabled={ item.state === `sending` } onClick={ () => set_editing( { id: item.id, text: item.text } ) } type="button"><Pencil aria-hidden="true" strokeWidth={ 1.5 } /></Button>
                                <Button $bare $icon aria-label="Remove" onClick={ () => run( { op: `remove`, item_id: item.id }, `Remove queue item` ) } type="button"><Trash2 aria-hidden="true" strokeWidth={ 1.5 } /></Button>
                            </> }
                    </Tools>
                    <Meta>
                        <Badge><TriggerIcon aria-hidden="true" strokeWidth={ 1.5 } />{ trigger.label( item ) }</Badge>
                        { item.trigger === `at` && <Badge>{ item.busy === `interrupt` ? <><Zap aria-hidden="true" strokeWidth={ 1.5 } />interrupts</> : `waits for idle` }</Badge> }
                        { STATE_LABELS[ item.state ] && <Badge $color={ uncertain ? `var(--warning)` : undefined }>{ STATE_LABELS[ item.state ] }</Badge> }
                        { item.source && item.source !== `web` && <Badge>from { item.source }</Badge> }
                    </Meta>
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
