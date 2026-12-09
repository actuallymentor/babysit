import { Check, MessageCircleQuestion } from 'lucide-react'
import styled from 'styled-components'

// The plan top to bottom: a dot per step on one vertical line.
// `$compact` shrinks it for a turn card; the sheet keeps the roomy size
export const Steps = styled.ol`
    --dot: ${ ( { $compact } ) => $compact ? `1.125rem` : `1.375rem` };
    --gap: ${ ( { $compact } ) => $compact ? `0.5rem` : `0.875rem` };
    --label: ${ ( { $compact } ) => $compact ? `0.8125rem` : `0.875rem` };

    display: grid;
    list-style: none;
    margin: 0;
    padding: 0;

    li { display: grid; gap: 0.625rem; grid-template-columns: var(--dot) minmax(0, 1fr); padding-bottom: var(--gap); position: relative; }
    li::before { background: var(--line); bottom: 0; content: ''; left: calc(var(--dot) / 2 - 1px); position: absolute; top: calc(var(--dot) + 0.125rem); width: 2px; }
    li:last-child { padding-bottom: 0; }
    li:last-child::before { display: none; }
    li[data-status='done']::before { background: color-mix(in srgb, var(--primary) 45%, var(--line)); }

    li > span { align-items: center; background: var(--surface); border: 2px solid var(--line); border-radius: 999px; color: var(--surface); display: grid; height: var(--dot); justify-items: center; width: var(--dot); z-index: 1; }
    li > span svg { height: calc(var(--dot) * 0.6); width: calc(var(--dot) * 0.6); }
    li[data-status='done'] > span { background: color-mix(in srgb, var(--primary) 55%, var(--surface)); border-color: transparent; }
    li[data-status='active'] > span { border-color: var(--primary); box-shadow: 0 0 0 4px var(--halo); }
    li[data-status='active'] > span::after { background: var(--primary); border-radius: 999px; content: ''; height: calc(var(--dot) * 0.36); width: calc(var(--dot) * 0.36); }

    b { display: block; font-size: var(--label); font-weight: 600; padding-top: 0.0625rem; }
    li[data-status='done'] b { color: var(--muted); font-weight: 500; }
    li[data-status='active'] b { font-weight: 800; }
    li[data-status='pending'] b { color: var(--muted); }
    p { color: var(--muted); font-size: 0.8125rem; margin: 0.1875rem 0 0; }
`

/**
 * The plan on a turn card: every step on a compact rail, the current one
 * haloed with what is happening now under it.
 * @param {Object} props
 * @param {Object[]} props.plan - `{ text, status }` steps
 * @param {string} [props.now] - What the agent is doing, under the active step
 */
export const PlanRail = ( { plan, now = `` } ) => <Steps $compact aria-label="Plan">
    { plan.map( ( step, index ) => <li data-status={ step.status } key={ index }>
        <span aria-label={ step.status === `active` ? `current` : step.status }>{ step.status === `done` && <Check aria-hidden="true" strokeWidth={ 2.5 } /> }</span>
        <div>
            <b>{ step.text }</b>
            { step.status === `active` && now && <p>{ now }</p> }
        </div>
    </li> ) }
</Steps>

// Amber: it is your move
const Needs = styled.div`
    align-items: flex-start;
    background: color-mix(in srgb, var(--warning) 16%, var(--surface));
    border-radius: 0.625rem;
    color: var(--warning-text);
    display: flex;
    font-size: 0.8125rem;
    gap: 0.5rem;
    margin-top: 0.5rem;
    padding: 0.5rem 0.625rem;

    svg { flex-shrink: 0; height: 0.875rem; margin-top: 0.15rem; width: 0.875rem; }
`

const Plain = styled.div`
    display: grid;
    font-size: 0.875rem;
    gap: 0.5rem;

    p { margin: 0; }
    p small { color: var(--muted); display: block; font-size: 0.6875rem; font-weight: 800; letter-spacing: 0.06em; text-transform: uppercase; }
`

/**
 * Where we're at: the plan as a vertical timeline. Done steps are greyed with
 * a check, the current one is open with what is happening now (and, in
 * amber, what it needs from you), the next one says what comes next. A
 * finished plan keeps those sentences under its last step.
 * Without a plan the three sentences stand alone; without `where` (older
 * monitors) the summary text takes their place.
 * @param {Object} props
 * @param {Object[]} props.plan - `{ text, status }` steps
 * @param {Object|null} props.where - `{ now, needs, next }`
 * @param {string} props.summary - Fallback prose
 */
export function WhereSteps( { plan, where, summary } ) {

    const now = where?.now || summary
    const active_index = plan.findIndex( step => step.status === `active` )
    const next_index = plan.findIndex( ( step, index ) => step.status === `pending` && index > active_index )

    // The step that carries now/needs: the current one, else the last one done
    // (a finished plan), else the first; its words sit under its label, not under the dot
    const last_done = plan.findLastIndex( step => step.status === `done` )
    const host_index = active_index >= 0 ? active_index : Math.max( last_done, 0 )
    // Next goes under its own step when that comes later, else inline under the host
    const next_inline = next_index <= host_index
    const needs = where?.needs && <Needs role="note"><MessageCircleQuestion aria-hidden="true" strokeWidth={ 1.5 } /><span>{ where.needs }</span></Needs>

    if( !plan.length ) return <Plain>
        { now && <p>{ now }</p> }
        { needs }
        { where?.next && <p><small>Next</small>{ where.next }</p> }
    </Plain>

    return <Steps aria-label="Plan">
        { plan.map( ( step, index ) => <li data-status={ step.status } key={ index }>
            <span aria-label={ step.status === `active` ? `current` : step.status }>{ step.status === `done` && <Check aria-hidden="true" strokeWidth={ 2.5 } /> }</span>
            <div>
                <b>{ step.text }</b>
                { index === host_index && now && <p>{ now }</p> }
                { index === host_index && needs }
                { index === host_index && next_inline && where?.next && <p>Next: { where.next }</p> }
                { index === next_index && !next_inline && where?.next && <p>{ where.next }</p> }
            </div>
        </li> ) }
    </Steps>

}
