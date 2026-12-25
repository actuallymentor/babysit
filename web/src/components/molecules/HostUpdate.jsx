import { useState } from 'react'
import { Check, Circle, CircleAlert, LoaderCircle, Minus, RefreshCw } from 'lucide-react'
import styled, { keyframes } from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { update_host } from '../../modules/actions.js'
import { update_summary } from '../../modules/host_update.js'
import { toast } from '../../modules/store.js'
import { use_clock } from '../../hooks/use_clock.js'

const spin = keyframes`
    to { transform: rotate(360deg); }
`

const Panel = styled.div`
    display: grid;
    gap: 0.75rem;

    > div { align-items: center; display: flex; flex-wrap: wrap; gap: 0.5rem 0.75rem; }
    [role='status'] { color: var(--muted); font-size: 0.875rem; min-width: 0; }
    &[data-tone='warning'] [role='status'] { color: var(--warning-text); }

    svg[data-spins] { animation: ${ spin } 900ms linear infinite; }
    @media (prefers-reduced-motion: reduce) { svg[data-spins] { animation: none; } }
`

const Steps = styled.ul`
    display: grid;
    font-size: 0.875rem;
    gap: 0.375rem;
    list-style: none;
    margin: 0;
    padding: 0;

    li { display: grid; gap: 0 0.5rem; grid-template-columns: 1rem minmax(0, 1fr); }
    svg { color: var(--muted); height: 1rem; margin-top: 0.125rem; width: 1rem; }
    li[data-state='done'] svg { color: var(--success); }
    li[data-state='failed'] svg { color: var(--danger); }
    li[data-state='waiting'] { color: var(--muted); }
    small { color: var(--muted); font-size: 0.8125rem; grid-column: 2; overflow-wrap: anywhere; }
`

const ICONS = { waiting: Circle, running: LoaderCircle, done: Check, skipped: Minus, failed: CircleAlert }
const WORDS = { waiting: `waiting`, running: `running`, done: `done`, skipped: `skipped`, failed: `failed` }

/**
 * Updates the whole host: Babysit, ~/.agents, the image, this web app and the
 * agent CLIs (`babysit update`). The host publishes each step, so this picks up
 * where it was after the web app itself restarts.
 * @param {Object} props
 * @param {Object|null} props.update - Fleet `update`, the last run
 */
export function HostUpdate( { update } ) {

    // The run on screen when it was pressed: busy until the host shows a newer one
    const [ pressed, set_pressed ] = useState( null )
    const starting = Boolean( pressed ) && update?.started_at === pressed.after
    const busy = starting || update?.state === `running`

    // Recomputed each second, so its age never goes stale; a string, so only a change renders
    const summary = JSON.parse( use_clock( now => JSON.stringify( update_summary( update, now ) ) ) )

    const start = async () => {
        set_pressed( { after: update?.started_at } )
        try {
            await update_host()
        } catch ( failure ) {
            set_pressed( null )
            toast( `Update: ${ failure.message }`, { error: true } )
        }
    }

    return <Panel data-host-update data-tone={ starting ? undefined : summary.tone }>
        <div>
            <Button aria-busy={ busy } disabled={ busy } onClick={ start } type="button">
                <RefreshCw aria-hidden="true" data-spins={ busy || undefined } strokeWidth={ 1.5 } />{ busy ? `Updating…` : `Update Babysit` }
            </Button>
            <span role="status">{ starting ? `Starting…` : summary.text || `Babysit, ~/.agents, Docker image, this web app and the agent CLIs` }</span>
        </div>
        { !starting && summary.steps.length > 0 && <Steps aria-label="Update steps">
            { summary.steps.map( ( { id, label, state, detail } ) => {
                const Icon = ICONS[ state ] || Circle
                return <li data-state={ state } key={ id }>
                    <Icon aria-label={ WORDS[ state ] || state } data-spins={ state === `running` || undefined } role="img" strokeWidth={ 1.5 } />
                    <span>{ label }</span>
                    { detail && <small>{ detail }</small> }
                </li>
            } ) }
        </Steps> }
    </Panel>

}
