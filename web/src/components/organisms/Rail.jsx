import { useState } from 'react'
import { ChevronLeft, ChevronRight, ClipboardList } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { StatusReport } from '../molecules/StatusReport.jsx'
import { RefreshButton } from '../molecules/WhereRefresh.jsx'
import { WhereSteps } from '../molecules/WhereSteps.jsx'
import { ago } from '../../modules/format.js'

const Aside = styled.aside`
    background: var(--surface);
    border-left: 1px solid var(--line);
    display: grid;
    gap: 0.875rem;
    grid-template-rows: auto minmax(0, 1fr) auto;
    min-height: 0;
    padding: max(1rem, env(safe-area-inset-top)) 1.125rem 1rem;
    width: 20rem;

    > header { align-items: center; display: flex; gap: 0.25rem; justify-content: space-between; }
    > header h3 { font-family: 'Nunito Variable', system-ui, sans-serif; font-size: 0.9375rem; font-weight: 600; margin: 0 auto 0 0; }
    > div { min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
    > footer { align-items: center; display: flex; gap: 0.5rem; justify-content: space-between; margin-bottom: -0.375rem; }
    > footer p { color: var(--muted); font-size: 0.75rem; margin: 0; }

    /* The report is a chat: it owns the whole rail */
    &[data-mode='report'] { grid-template-rows: minmax(0, 1fr); }
`

// Folded: a thin strip with the chevron and a vertical label
const Folded = styled.aside`
    align-content: start;
    background: var(--surface);
    border-left: 1px solid var(--line);
    display: grid;
    gap: 0.875rem;
    justify-items: center;
    padding: max(0.75rem, env(safe-area-inset-top)) 0 0.75rem;
    width: 3rem;

    span { color: var(--muted); font-size: 0.75rem; font-weight: 700; writing-mode: vertical-rl; }
`

const ReportButton = styled( Button ).attrs( { $quiet: true, type: `button` } )`
    color: var(--primary);
    font-size: 0.75rem;
    min-height: 1.75rem;
    padding: 0.2em 0.625rem;

    svg { height: 0.875rem; width: 0.875rem; }
`

/**
 * "Where we're at" side rail beside the stream: the plan as a timeline, a
 * Status report side chat on demand, foldable to a thin strip.
 * @param {Object} props
 * @param {Object[]} props.plan - Plan steps
 * @param {Object|null} props.where - `{ now, needs, next, at }`
 * @param {string} props.summary - Fallback prose
 * @param {boolean} props.open - Unfolded (host-synced pref)
 * @param {Function} props.toggle - Fold or unfold
 * @param {Object|null} props.report - use_report result, null when the monitor can't report
 * @param {Object|null} [props.refresh] - use_where_refresh result (manual summary refresh)
 * @param {string} props.agent - Agent display name
 * @param {number|null} [props.at] - When the plan was last rebuilt
 */
export function Rail( { plan, where, summary, open, toggle, report, refresh = null, agent, at, live = true } ) {

    const [ mode, set_mode ] = useState( `plan` )

    if( !open ) return <Folded aria-label="Where we're at">
        <Button $bare $icon aria-expanded="false" aria-label="Show where we're at" onClick={ toggle } title="Show where we're at" type="button"><ChevronLeft aria-hidden="true" strokeWidth={ 1.5 } /></Button>
        <span aria-hidden="true">Where we're at</span>
    </Folded>

    // Opening the report asks for one unless a chat is already there
    const open_report = () => {
        set_mode( `report` )
        if( !report.started ) report.ask()
    }

    if( mode === `report` && report ) return <Aside aria-label="Status report" data-mode="report">
        <StatusReport agent={ agent } back={ () => set_mode( `plan` ) } report={ report } />
    </Aside>

    const empty = !plan.length && !where && !summary
    const age = ago( at )

    return <Aside aria-label="Where we're at">
        <header>
            <h3>Where we're at</h3>
            { report && <ReportButton onClick={ open_report }><ClipboardList aria-hidden="true" strokeWidth={ 1.5 } />Status report</ReportButton> }
            <Button $bare $icon aria-expanded="true" aria-label="Fold where we're at" onClick={ toggle } title="Fold" type="button"><ChevronRight aria-hidden="true" strokeWidth={ 1.5 } /></Button>
        </header>
        <div>
            { empty
                ? <p style={ { color: `var(--muted)`, fontSize: `0.875rem`, margin: 0 } }>No plan yet: it appears after the first turn.</p>
                : <WhereSteps plan={ plan } summary={ summary } where={ where } /> }
        </div>
        { /* A closed or archived thread's summary is history, not a live view */ }
        <footer><p title={ live && plan.length ? `Steps come from the agent's own plan` : undefined }>{ live
            ? <>Rebuilt each turn{ age ? ` · ${ age === `now` ? `just now` : `${ age } ago` }` : `` }</>
            : <>Last summary{ age ? ` · ${ age === `now` ? `just now` : `${ age } ago` }` : `` }. Nothing is running.</> }</p>
            <RefreshButton at={ at } refresh={ refresh } />
        </footer>
    </Aside>

}
