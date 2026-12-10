import { useEffect, useRef, useState } from 'react'
import { CalendarDays } from 'lucide-react'
import styled from 'styled-components'
import { Sheet } from '../atoms/Sheet.jsx'
import { Button } from '../atoms/Button.jsx'
import { snooze, unsnooze } from '../../modules/actions.js'
import { set_ui } from '../../modules/store.js'
import { MAX_SNOOZE_MS, read_until, until_in, until_label } from '../../modules/snooze.js'
import { local_input_time } from '../../modules/format.js'

const Form = styled.form`
    display: grid;
    gap: 0.75rem;

    input { background: var(--surface); border: 1px solid var(--line); border-radius: 0.5rem; color: var(--text); font-size: 1rem; min-height: 2.75rem; padding: 0.5rem 0.75rem; width: 100%; }
    input:focus { border-color: var(--accent); box-shadow: 0 0 0 5px var(--halo); outline: none; }
`

// The typed field with the calendar fallback at its end
const Field = styled.div`
    align-items: center;
    display: flex;
    gap: 0.5rem;
`

// What the input reads as, or why it doesn't; live as you type
const Preview = styled.p`
    color: var(--muted);
    font-size: 0.875rem;
    margin: 0;
    min-height: 1.3em;

    strong { color: var(--text); }
`

const Footer = styled.div`
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    justify-content: flex-end;
`

/**
 * "Pick time…": one field that takes how long (`45m`, `2h`, `3d`) or until
 * when (`tomorrow`, `fri 14:00`, `18:30`), with a live read-back and a
 * calendar picker as the fallback. The presets live in the menu: you come
 * here because none of them fit.
 * @param {Object} props
 * @param {Object} props.row - Thread row (`thread_id`, `name`, `snoozed`)
 */
export function SnoozeSheet( { row } ) {
    const [ text, set_text ] = useState( `` )
    // Calendar fallback: a datetime-local value instead of typed text
    const [ picking, set_picking ] = useState( false )
    const [ picked, set_picked ] = useState( null )
    const input_ref = useRef( null )
    const now = Date.now()
    const typed = read_until( text, now )
    const at = picking ? picked > now && picked - now <= MAX_SNOOZE_MS ? picked : null : typed.at
    const close = () => set_ui( { snooze: null } )

    useEffect( () => input_ref.current?.focus(), [ picking ] )

    const commit = value => {
        if( !value || value <= Date.now() ) return
        snooze( row.thread_id, value )
        close()
    }

    const preview = !text.trim() ? <>Try <strong>45m</strong>, <strong>2h</strong>, <strong>tomorrow</strong>, <strong>fri 14:00</strong></>
        : at ? <>Until <strong>{ until_label( at, now ) }</strong> · { until_in( at, now ) }</>
            : typed.past ? <>Already past: try <strong>tonight</strong>, <strong>18:00</strong> or <strong>tomorrow</strong></>
                : <>Can&apos;t read that yet</>

    return <Sheet close={ close } title={ `Snooze “${ row.title || row.name }”` } width="26rem">
        { /* data-unsaved: an update reload waits until it closes (pwa.js can_swap) */ }
        <Form data-unsaved onSubmit={ event => {
            event.preventDefault()
            commit( at )
        } }
        >
            <Field>
                { picking
                    ? <input aria-label="Snooze until" id="snooze-when-date" min={ local_input_time( now ) } onChange={ event => set_picked( Date.parse( event.target.value ) || null ) } ref={ input_ref } type="datetime-local" />
                    : <input aria-label="For how long, or until when" autoComplete="off" enterKeyHint="done" id="snooze-when" onChange={ event => set_text( event.target.value ) } placeholder="2h, tomorrow, fri 14:00" ref={ input_ref } spellCheck="false" value={ text } /> }
                <Button $bare $icon aria-label={ picking ? `Type it instead` : `Pick on a calendar` } aria-pressed={ picking } onClick={ () => {
                    set_picking( !picking )
                    set_picked( null )
                } } title={ picking ? `Type it instead` : `Pick on a calendar` } type="button"
                >
                    <CalendarDays aria-hidden="true" strokeWidth={ 1.5 } />
                </Button>
            </Field>
            <Preview aria-live="polite">{ picking ? at && <>Until <strong>{ until_label( at, now ) }</strong> · { until_in( at, now ) }</> : preview }</Preview>

            <Footer>
                { row.snoozed && <Button $quiet onClick={ () => {
                    unsnooze( row.thread_id )
                    close()
                } } type="button"
                >Unsnooze</Button> }
                <Button disabled={ !at } type="submit">Snooze</Button>
            </Footer>
        </Form>
    </Sheet>
}
