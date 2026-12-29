import { useState } from 'react'
import { Send } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { Chip } from '../atoms/Chip.jsx'
import { Monogram } from '../atoms/Monogram.jsx'
import { Sheet } from '../atoms/Sheet.jsx'
import { MAX_TEXT_BYTES, UNSAFE_TEXT, host_op, message_op, new_request_id, queue_op } from '../../modules/data.js'
import { unsnooze } from '../../modules/actions.js'
import { set_ui, submit, toast } from '../../modules/store.js'
import { group_members, group_title, use_model } from '../../modules/triage.js'
import { AGENT_NAMES, shortcut_hint } from '../../modules/format.js'

const Form = styled.form`
    display: grid;
    gap: 1rem;
    grid-template-columns: minmax(0, 1fr);

    textarea {
        border: 1px solid var(--border);
        border-radius: 0.5rem;
        font: inherit;
        line-height: 1.5;
        min-height: 7rem;
        padding: 0.5rem 0.75rem;
        resize: vertical;
        width: 100%;
    }
    textarea:focus { border-color: var(--accent); box-shadow: 0 0 0 5px var(--halo); outline: 2px solid transparent; }
    > div { align-items: center; display: flex; flex-wrap: wrap; gap: 0.5rem; }
    > footer { align-items: center; display: flex; gap: 1rem; justify-content: space-between; }
    > footer span { color: var(--muted); font-size: 0.875rem; }
    kbd { font: inherit; font-size: 0.75rem; }
`

const utf8 = new TextEncoder()

/**
 * Message all agents of a thread group: one text, sent to each picked member.
 * Live threads get it as a message; a dormant one queues it for when it is idle.
 * @param {Object} props
 * @param {string} props.group - Group id
 */
export function GroupMessageSheet( { group } ) {

    const { rows } = use_model()
    // The chips are held from the first render (a member that finishes mid-typing keeps its chip);
    // sessions are read fresh, so a send uses each member's current epoch and live state
    const [ ids ] = useState( () => group_members( rows, group ).filter( row => !row.pending ).map( row => row.thread_id ) )
    const [ held ] = useState( () => new Map( group_members( rows, group ).map( row => [ row.thread_id, row ] ) ) )
    // A member that left the list (closed) queues instead: its old session is gone
    const members = ids.map( id => rows.find( row => row.thread_id === id ) || { ...held.get( id ), session: { ...held.get( id ).session, live: false } } )
    const [ picked, set_picked ] = useState( () => new Set( members.map( row => row.thread_id ) ) )
    const [ text, set_text ] = useState( `` )
    const [ busy, set_busy ] = useState( false )
    const close = () => set_ui( { group_message: null } )

    const too_big = utf8.encode( text ).length > MAX_TEXT_BYTES
    const unsafe = UNSAFE_TEXT.test( text )
    const targets = members.filter( row => picked.has( row.thread_id ) )
    const ready = text.trim() && !too_big && !unsafe && targets.length && !busy

    const flip = id => set_picked( current => {
        const next = new Set( current )
        next.has( id ) ? next.delete( id ) : next.add( id )
        return next
    } )

    const send = async event => {
        event.preventDefault()
        if( !ready ) return
        set_busy( true )
        // Each member on its own: one refusal never holds back the others
        const results = await Promise.allSettled( targets.map( ( { session, thread_id } ) => {
            const queued = { op: `add`, item: { id: new_request_id(), text, trigger: `idle` } }
            const operation = !session.live ? host_op( `queue`, { thread_id, ...queued } )
                : session.status === `frozen` ? queue_op( session, queued )
                    : message_op( session, text, [] )
            return submit( operation, { label: `Message ${ AGENT_NAMES[ session.agent ] || session.agent }` } )
        } ) )
        // As with any message: it ends a snooze
        targets.forEach( ( { thread_id }, index ) => results[ index ].status === `fulfilled` && unsnooze( thread_id ) )
        const failed = results.filter( result => result.status === `rejected` )
        // Offline: the outbox holds them until the connection is back
        const queued = results.filter( result => result.value?.queued ).length
        set_busy( false )
        if( failed.length ) {
            // Only the failed stay picked: a retry never repeats a delivered message
            set_picked( new Set( targets.filter( ( _, index ) => results[ index ].status === `rejected` ).map( row => row.thread_id ) ) )
            return toast( `Message: ${ failed.length } of ${ targets.length } failed · ${ failed[ 0 ].reason?.message || `` }`, { error: true } )
        }
        const count = `${ targets.length } ${ targets.length === 1 ? `agent` : `agents` }`
        toast( queued ? `Queued for ${ count }: sends when you're back online` : `Sent to ${ count }` )
        close()
    }

    const shortcut = event => {
        if( event.key !== `Enter` || !( event.metaKey || event.ctrlKey ) ) return
        event.preventDefault()
        event.currentTarget.requestSubmit()
    }

    return <Sheet close={ close } title={ `Message all · ${ group_title( members ) }` } width="34rem">
        <Form data-unsaved onKeyDown={ shortcut } onSubmit={ send }>
            <textarea aria-label="Message for every agent" autoFocus data-autofocus onChange={ event => set_text( event.target.value ) } placeholder="Same message to each agent" value={ text } />
            <div aria-label="Send to" role="group">
                { members.map( row => <Chip
                    icon={ () => <Monogram agent={ row.session.agent } /> }
                    key={ row.thread_id }
                    label={ AGENT_NAMES[ row.session.agent ] || row.session.agent }
                    on={ picked.has( row.thread_id ) }
                    toggle={ () => flip( row.thread_id ) }
                /> ) }
            </div>
            <footer>
                <span role="status">{ unsafe ? `Unsupported control characters` : too_big ? `Over 16,384 bytes` : <>{ targets.length } of { members.length } agents<i style={ { fontStyle: `normal` } }> · </i><kbd>{ shortcut_hint( `Enter` ) }</kbd></> }</span>
                <Button disabled={ !ready } type="submit"><Send aria-hidden="true" strokeWidth={ 1.5 } />{ busy ? `Sending…` : `Send to ${ targets.length }` }</Button>
            </footer>
        </Form>
    </Sheet>

}
