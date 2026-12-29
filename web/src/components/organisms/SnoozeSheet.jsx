import { useState } from 'react'
import styled from 'styled-components'
import { Sheet } from '../atoms/Sheet.jsx'
import { Button } from '../atoms/Button.jsx'
import { WhenField } from '../molecules/WhenField.jsx'
import { snooze, unsnooze } from '../../modules/actions.js'
import { set_ui, toast } from '../../modules/store.js'

const Form = styled.form`
    display: grid;
    gap: 0.75rem;
`

const Footer = styled.div`
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    justify-content: flex-end;
`

/**
 * Snooze…: one typed field (`45m`, `2h`, `tomorrow`, `fri 14:00`) with a
 * live read-back and a calendar fallback; the same field moves a loop's next
 * run. Unsnooze sits beside it while snoozed.
 * @param {Object} props
 * @param {Object} props.row - Thread row (`thread_id`, `name`, `snoozed`)
 */
export function SnoozeSheet( { row } ) {
    // The field's reader: `2h` counts from when it's read, so read again at submit
    const [ read, set_read ] = useState( () => () => null )
    const at = read( Date.now() )
    const close = () => set_ui( { snooze: null } )

    const commit = () => {
        const when = read( Date.now() )
        if( !when ) return toast( `That time has passed`, { error: true } )
        snooze( row.thread_id, when )
        close()
    }

    return <Sheet close={ close } title={ `Snooze “${ row.title || row.name }”` } width="26rem">
        { /* data-unsaved: an update reload waits until it closes (pwa.js can_swap) */ }
        <Form data-unsaved onSubmit={ event => {
            event.preventDefault()
            commit()
        } }
        >
            <WhenField id="snooze-when" set_read={ set_read } verb="Until" />
            <Footer>
                { Number.isFinite( row.snoozed ) && <Button $quiet onClick={ () => {
                    unsnooze( row.thread_id )
                    close()
                } } type="button"
                >Unsnooze</Button> }
                <Button disabled={ !at } type="submit">Snooze</Button>
            </Footer>
        </Form>
    </Sheet>
}
