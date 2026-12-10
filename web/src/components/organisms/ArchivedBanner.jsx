import { Archive, CalendarClock, Power, Send, Sun } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { close_for_good, set_wake_at, wake } from '../../modules/actions.js'
import { day_time, disk_size, local_input_time } from '../../modules/format.js'
import { use_draft } from '../../hooks/use_draft.js'
import { use_model } from '../../modules/triage.js'

const DAY = 24 * 60 * 60_000

const Banner = styled.section`
    background: color-mix(in srgb, var(--cold) 12%, var(--surface));
    border: 1px solid color-mix(in srgb, var(--cold) 30%, var(--line));
    border-radius: 0.75rem;
    display: grid;
    gap: 0.75rem;
    padding: 0.75rem 1rem;

    > div:first-child { align-items: flex-start; display: flex; gap: 0.625rem; }
    > div:first-child > svg { color: var(--cold); flex-shrink: 0; height: 1.125rem; margin-top: 0.15rem; width: 1.125rem; }
    p { margin: 0; }
    strong { color: var(--cold); font-weight: 700; }
    small { color: var(--muted); display: block; font-size: 0.8125rem; }
`

const Actions = styled.div`
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;

    > button:first-child { background: var(--cold); border-color: var(--cold); color: var(--surface); }
`

// The inline sheet for "Wake and send…" and "Change wake date"
const Inline = styled.form`
    display: grid;
    gap: 0.5rem;

    label { color: var(--muted); font-size: 0.8125rem; font-weight: 600; }
    textarea, input { border: 1px solid var(--line); border-radius: 0.5rem; padding: 0.5rem 0.625rem; width: 100%; }
    textarea { min-height: 4.5rem; resize: vertical; }
    textarea:focus, input:focus { border-color: var(--accent); box-shadow: 0 0 0 5px var(--halo); outline: none; }
    > div { display: flex; flex-wrap: wrap; gap: 0.5rem; }
`

const archived_ago = at => {
    const days = Math.floor( ( Date.now() - at ) / DAY )
    return days < 1 ? `today` : days === 1 ? `yesterday` : `${ days } days ago`
}

// "Kept: clone (640 MB), transcript, 1 queued message (paused), pins and labels."
const kept_list = thread => {
    const size = disk_size( thread.disk_bytes )
    const queued = thread.queue.count
    return [
        size ? `clone (${ size })` : `clone`,
        `transcript`,
        queued > 0 && `${ queued } queued ${ queued === 1 ? `message` : `messages` } (paused)`,
        `pins and labels`,
    ].filter( Boolean ).join( `, ` )
}

/**
 * Banner over an archived thread: nothing runs, what is kept, and the wake
 * triggers (wake, wake with a first message, schedule, close for good).
 * Renders nothing for threads that are not archived.
 * @param {Object} props
 * @param {Object|null} props.thread - Fleet history entry (with `archived`)
 */
export function ArchivedBanner( { thread } ) {

    // Half-filled wake forms stay with the tab (an update reload keeps them)
    const id = thread?.thread_id || `none`
    const [ mode, set_mode ] = use_draft( `wake-mode:${ id }`, null )
    const [ text, set_text ] = use_draft( `wake-text:${ id }`, `` )
    const [ wake_at, set_wake_input ] = use_draft( `wake-at:${ id }`, `` )
    // Wake and unarchive need a 2.18+ dispatcher; older ones reject the kinds
    const can_wake = use_model().fleet?.host_kinds?.includes( `wake` )

    if( !thread?.archived ) return null
    const { at, wake_at: scheduled } = thread.archived

    const open = next => {
        if( next === `date` ) set_wake_input( local_input_time( scheduled || Date.now() + DAY ) )
        set_mode( mode === next ? null : next )
    }

    const send = event => {
        event.preventDefault()
        if( !text.trim() ) return
        wake( thread, text )
        set_text( `` )
        set_mode( null )
    }

    const schedule = event => {
        event.preventDefault()
        const parsed = Date.parse( wake_at )
        if( !Number.isFinite( parsed ) ) return
        set_wake_at( thread, parsed )
        set_mode( null )
    }

    const clear = () => {
        set_wake_at( thread, null )
        set_mode( null )
    }

    return <Banner aria-label="Archived thread">

        { /* What happened and what is kept */ }
        <div>
            <Archive aria-hidden="true" strokeWidth={ 1.5 } />
            <p>
                <strong>Archived { at ? archived_ago( at ) : `` }. Nothing is running.</strong>
                <small>Kept: { kept_list( thread ) }.{ scheduled ? ` Wakes ${ day_time( scheduled ) }.` : `` }</small>
            </p>
        </div>

        { /* Wake triggers */ }
        { !can_wake && <small>Update Babysit on the host (<code>babysit update</code>) to wake archived threads from here.</small> }
        { can_wake && <Actions>
            <Button onClick={ () => wake( thread ) } type="button"><Sun aria-hidden="true" strokeWidth={ 1.5 } />Wake</Button>
            <Button $quiet aria-expanded={ mode === `send` } onClick={ () => open( `send` ) } type="button"><Send aria-hidden="true" strokeWidth={ 1.5 } />Wake and send…</Button>
            <Button $quiet aria-expanded={ mode === `date` } onClick={ () => open( `date` ) } type="button"><CalendarClock aria-hidden="true" strokeWidth={ 1.5 } />Change wake date</Button>
            <Button $quiet onClick={ () => close_for_good( thread ) } type="button"><Power aria-hidden="true" strokeWidth={ 1.5 } />Close for good</Button>
        </Actions> }

        { /* Inline sheets */ }
        { mode === `send` && <Inline onSubmit={ send }>
            <label htmlFor="wake-text">First message once it is awake</label>
            <textarea autoFocus id="wake-text" onChange={ event => set_text( event.target.value ) } placeholder="What should it do when it wakes?" value={ text } />
            <div>
                <Button disabled={ !text.trim() } type="submit"><Sun aria-hidden="true" strokeWidth={ 1.5 } />Wake and send</Button>
                <Button $bare onClick={ () => set_mode( null ) } type="button">Cancel</Button>
            </div>
        </Inline> }
        { mode === `date` && <Inline onSubmit={ schedule }>
            <label htmlFor="wake-at">Wake on</label>
            <input id="wake-at" min={ local_input_time( Date.now() ) } onChange={ event => set_wake_input( event.target.value ) } type="datetime-local" value={ wake_at } />
            <div>
                <Button disabled={ !wake_at } type="submit"><CalendarClock aria-hidden="true" strokeWidth={ 1.5 } />Save wake date</Button>
                { scheduled && <Button $quiet onClick={ clear } type="button">Clear wake date</Button> }
                <Button $bare onClick={ () => set_mode( null ) } type="button">Cancel</Button>
            </div>
        </Inline> }

    </Banner>
}
