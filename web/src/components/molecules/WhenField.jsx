import { useEffect, useRef, useState } from 'react'
import { CalendarDays } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { MAX_SNOOZE_MS, read_until, until_in, until_label } from '../../modules/snooze.js'
import { local_input_time } from '../../modules/format.js'

const Wrap = styled.div`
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

/**
 * How to read an input at any moment: a duration (`2h`) counts from when
 * it's read; a clock or calendar time (`14:00`, `tomorrow`) stays the instant
 * it showed, and lapses once past (never rolls on to tomorrow at submit).
 * @returns {Function} ( now ) => epoch ms|null
 */
const make_reader = ( text, picking, picked, max_ms ) => {
    const fits = ( at, now ) => at > now && at - now <= max_ms ? at : null
    if( picking ) return now => fits( picked, now )
    const then = Date.now()
    const shown = read_until( text, then, max_ms ).at
    if( shown === null ) return () => null
    // Read a minute later: a duration moves with the clock, an instant doesn't
    const duration = read_until( text, then + 60_000, Infinity ).at === shown + 60_000
    return now => duration ? read_until( text, now, max_ms ).at : fits( shown, now )
}

/**
 * One field for a time ahead, shared by Snooze and the loop's next run: how
 * long (`45m`, `2h`, `3d`) or until when (`tomorrow`, `fri 14:00`, `18:30`),
 * with a live read-back and a calendar picker as the fallback. No presets:
 * typing is the whole interface. Lives inside the caller's form, so Enter
 * submits it. On every edit it hands the caller a reader, `now => epoch ms|null`:
 * `2h` means two hours from whenever it's read, so read it again at submit.
 * @param {Object} props
 * @param {string} props.id - Input id (stable, for labels and tests)
 * @param {string} props.verb - Read-back lead: `Until`, `Next run`
 * @param {Function} props.set_read - ( read, field ) => void, on every edit; `field` is what `initial` takes
 * @param {number} [props.max_ms=MAX_SNOOZE_MS] - The furthest ahead it takes
 * @param {string} [props.too_far] - Read-back past max_ms
 * @param {Object} [props.initial] - What it held before: `{ text, picking, picked }`, any of them
 */
export function WhenField( { id, verb, set_read, max_ms = MAX_SNOOZE_MS, too_far = `Too far ahead`, initial = {} } ) {
    const [ text, set_text ] = useState( initial.text || `` )
    // Calendar fallback: a datetime-local value instead of typed text
    const [ picking, set_picking ] = useState( Boolean( initial.picking ) )
    const [ picked, set_picked ] = useState( initial.picked || null )
    const [ read, set_local_read ] = useState( () => make_reader( text, picking, picked, max_ms ) )
    const input_ref = useRef( null )
    const toggled = useRef( false )
    const now = Date.now()
    const typed = read_until( text, now, max_ms )
    const at = read( now )

    // Opening focuses [data-autofocus] (Sheet, PanelPopover); this follows a calendar toggle
    useEffect( () => {
        if( toggled.current ) input_ref.current?.focus()
    }, [ picking ] )

    // Hand up how to read the input, on edits only (never from render)
    const edit = ( next_text, next_picking, next_picked ) => {
        set_text( next_text )
        set_picking( next_picking )
        set_picked( next_picked )
        const reader = make_reader( next_text, next_picking, next_picked, max_ms )
        set_local_read( () => reader )
        set_read( () => reader, { text: next_text, picking: next_picking, picked: next_picked } )
    }

    const reads = at && <>{ verb } <strong>{ until_label( at, now ) }</strong> · { until_in( at, now ) }</>
    const picked_preview = reads || picked && ( picked <= now ? `Already past` : too_far )
    const preview = !text.trim() ? <>Try <strong>45m</strong>, <strong>2h</strong>, <strong>tomorrow</strong>, <strong>fri 14:00</strong></>
        : at ? reads
            : typed.past || typed.at ? <>Already past: try <strong>tonight</strong>, <strong>18:00</strong> or <strong>tomorrow</strong></>
                : typed.far ? too_far
                    : <>Can&apos;t read that yet</>

    return <Wrap>
        <Field>
            { picking
                ? <input aria-label={ verb } data-autofocus defaultValue={ picked ? local_input_time( picked ) : undefined } id={ `${ id }-date` } key="date" max={ local_input_time( now + max_ms ) } min={ local_input_time( now ) } onChange={ event => edit( text, true, Date.parse( event.target.value ) || null ) } ref={ input_ref } type="datetime-local" />
                : <input aria-label="For how long, or until when" autoComplete="off" data-autofocus key="text" enterKeyHint="done" id={ id } onChange={ event => edit( event.target.value, false, null ) } placeholder="2h, tomorrow, fri 14:00" ref={ input_ref } spellCheck="false" value={ text } /> }
            <Button $bare $icon aria-label={ picking ? `Type it instead` : `Pick on a calendar` } aria-pressed={ picking } onClick={ () => {
                toggled.current = true
                edit( text, !picking, null )
            } } title={ picking ? `Type it instead` : `Pick on a calendar` } type="button"
            >
                <CalendarDays aria-hidden="true" strokeWidth={ 1.5 } />
            </Button>
        </Field>
        <Preview aria-live="polite">{ picking ? picked_preview : preview }</Preview>
    </Wrap>
}
