import { useState } from 'react'
import styled from 'styled-components'
import { Sheet } from '../atoms/Sheet.jsx'
import { Button } from '../atoms/Button.jsx'
import { WhenField } from '../molecules/WhenField.jsx'
import { await_request, queue_op } from '../../modules/data.js'
import { set_ui, submit, toast } from '../../modules/store.js'
import { until_label } from '../../modules/snooze.js'

/** The furthest a loop's next run can be moved; the host refuses past it (MAX_LOOP_MOVE_MS). */
export const MAX_LOOP_MOVE_MS = 7 * 24 * 3_600_000

const Form = styled.form`
    display: grid;
    gap: 0.75rem;
`

const Footer = styled.div`
    align-items: center;
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    justify-content: flex-end;
`

/**
 * Move the loop's next run: to a time (epoch ms), or back to its usual wait (null).
 * Live threads only: the monitor holds the loop (capability `loop_move`).
 * @param {Object} session - Live session
 * @param {number|null} at - Epoch ms, or null for the usual wait
 */
export const move_loop = async ( session, at ) => {
    const label = at === null ? `Loop back to usual wait` : `Move loop`
    const operation = queue_op( session, { op: `move_loop`, at: at === null ? null : new Date( at ).toISOString() } )
    try {
        const sent = await submit( operation, { label } )
        if( sent?.queued ) return
        // Filed is not done: the monitor may still refuse (the loop started sending, say)
        const result = await await_request( session.session_id, operation.body.request_id )
        if( [ `rejected`, `failed` ].includes( result.status ) ) toast( `${ label }: ${ result.message || result.status }`, { error: true } )
    } catch ( error ) {
        toast( `${ label }: ${ error.message }`, { error: true } )
    }
}

/**
 * The typed time (`45m`, `14:00`, `tomorrow`) and its read-back; Usual wait
 * undoes a move. The loop goes at that time, or at the first idle after it,
 * then waits as usual again. Shared by the queue badge and the row menu.
 * @param {Object} props
 * @param {Object} props.session - Live session
 * @param {string|null} props.moved_to - The current moved time (ISO), if any
 * @param {Function} props.done - Close the popover or sheet
 */
export function LoopMoveForm( { session, moved_to, done } ) {
    // The field's reader: `2h` counts from when it's read, so read again at submit
    const [ read, set_read ] = useState( () => () => null )
    const at = read( Date.now() )
    return <Form data-unsaved onSubmit={ event => {
        event.preventDefault()
        const when = read( Date.now() )
        // A clock time can pass while the form sits open
        if( !when ) return toast( `That time has passed`, { error: true } )
        move_loop( session, when )
        done()
    } }
    >
        <WhenField id="loop-move-when" max_ms={ MAX_LOOP_MOVE_MS } set_read={ set_read } too_far="A week ahead at most" verb="Next run" />
        <Footer>
            { moved_to && <Button $quiet onClick={ () => {
                move_loop( session, null )
                done()
            } } title={ `Moved to ${ until_label( Date.parse( moved_to ) ) }` } type="button"
            >Usual wait</Button> }
            <Button disabled={ !at } type="submit">Move</Button>
        </Footer>
    </Form>
}

/**
 * Move next loop run…, from the thread menu.
 * @param {Object} props
 * @param {Object} props.row - Thread row (`session`, `title`, `name`)
 */
export function LoopMoveSheet( { row } ) {
    const close = () => set_ui( { loop_move: null } )
    return <Sheet close={ close } title={ `Next loop run of “${ row.title || row.name }”` } width="26rem">
        <LoopMoveForm done={ close } moved_to={ row.session?.queue?.moved_to } session={ row.session } />
    </Sheet>
}
