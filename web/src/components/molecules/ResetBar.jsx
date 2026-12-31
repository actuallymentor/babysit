import { Hourglass, X } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { reset_nudge } from '../../modules/resets.js'
import { close_reset, set_ui, use_store } from '../../modules/store.js'
import { use_model } from '../../modules/triage.js'
import { time_left } from '../../modules/usage.js'
import { use_clock } from '../../hooks/use_clock.js'

const Bar = styled.div`
    align-items: center;
    background: var(--soft);
    border-radius: 0.75rem;
    display: flex;
    font-size: 0.9375rem;
    gap: 0.625rem;
    min-height: 2.75rem;
    padding: 0.375rem 0.5rem 0.375rem 1rem;

    > svg { color: var(--primary); flex-shrink: 0; height: 1.125rem; width: 1.125rem; }
    > span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
    b { font-weight: 600; }

    /* Phones: two lines at most, so the button says less */
    @media (max-width: 47.99rem) {
        font-size: 0.875rem;
        gap: 0.5rem;
        padding: 0.25rem 0.25rem 0.25rem 0.75rem;
        i { display: none; }
    }
`

// Text like a link, a button's reach
const Start = styled.button`
    background: none;
    border: 0;
    border-radius: 0.375rem;
    color: var(--primary);
    cursor: pointer;
    flex-shrink: 0;
    font: inherit;
    font-weight: 600;
    min-height: 2.75rem;
    padding: 0 0.25rem;
    text-decoration: underline;

    i { font-style: normal; }

    &:focus-visible { box-shadow: 0 0 0 3px var(--halo); outline: none; }
`

/**
 * Above the board while a subscription's week is about to reset with much of it left:
 * a new thread on that one is a tap away. Closed, it stays away until the next reset.
 */
export function ResetBar() {

    const { fleet, usage } = use_model()
    const reads_only = use_store( state => state.role === `read` )
    const closed = use_store( state => state.closed_resets )
    const now = use_clock( at => Math.floor( at / 60_000 ) ) * 60_000
    const nudge = reset_nudge( { fleet, usage, closed, now } )
    const left = nudge && time_left( nudge.resets_at, now )
    // Without folders to launch in (or before the host's answer is here), or the right to, there is nothing to start
    if( !left || reads_only || !fleet?.roots?.length ) return null

    return <Bar aria-label="Subscription about to reset" data-reset-bar role="region">
        <Hourglass aria-hidden="true" strokeWidth={ 1.5 } />
        <span><b>{ nudge.name }</b> resets in { left } with { nudge.left }% of its week left</span>
        <Start onClick={ () => set_ui( { sheet: { use_up: nudge } } ) } type="button" aria-label="Start a thread">Start<i> a thread</i></Start>
        <Button $bare $icon aria-label="Close until the next reset" onClick={ () => close_reset( nudge ) } title="Close until the next reset" type="button"><X aria-hidden="true" strokeWidth={ 1.5 } /></Button>
    </Bar>

}
