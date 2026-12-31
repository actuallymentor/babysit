import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import styled from 'styled-components'
import { Ring, RingFacts, Rings } from '../atoms/Rings.jsx'
import { Section, SectionHeading, Surface } from '../atoms/Layout.jsx'
import { UsageRings } from './UsageRings.jsx'
import { can_see_disk } from '../../modules/actions.js'
import { set_ui, use_store } from '../../modules/store.js'
import { format_percent, host_rings, is_system_stale } from '../../modules/usage.js'
import { age_label } from '../../modules/freshness.js'
import { use_clock } from '../../hooks/use_clock.js'

// Collapsible: the section heading is the summary, with a turning chevron
const Collapsible = styled.details`
    > summary {
        border-radius: 0.5rem;
        cursor: pointer;
        list-style: none;
        margin: 0 -0.25rem 0.75rem;
        padding: 0.25rem;
    }
    > summary::-webkit-details-marker { display: none; }
    > summary ${ SectionHeading } { margin: 0; }
    > summary h2 { align-items: center; display: inline-flex; gap: 0.375rem; }
    > summary svg { color: var(--muted); height: 1rem; transform: rotate(-90deg); transition: transform 160ms ease; width: 1rem; }
    &[open] > summary svg { transform: none; }
`

const Card = styled( Surface )`
    display: grid;
    gap: 0.5rem;
    padding: 0.75rem 1rem;
`

const Muted = styled.p`
    color: var(--muted);
    font-size: 0.875rem;
    margin: 0;
`

const LEVEL_COLORS = { calm: `var(--primary)`, warning: `var(--warning)`, critical: `var(--critical)` }

// Opens something of its own, unlike its neighbors
const Link = styled.b`color: var(--primary);`

/**
 * The server in four rings. Tapping Disk shows what fills it (for who may see that),
 * any other ring its load, containers and heaviest threads.
 */
function Host( { status: { containers, system, rows } } ) {

    const see_disk = use_store( can_see_disk )
    const [ picked, set_picked ] = useState( null )
    const age = use_clock( at => system?.sampled_at ? age_label( system.sampled_at, at ) : null )
    const stale = use_clock( at => is_system_stale( system, at ) )

    const rings = host_rings( { containers, system, rows } )
    const shown = rings.find( ( { key } ) => key === picked )

    return <Section aria-labelledby="host-heading">
        <SectionHeading>
            <h2 id="host-heading">{ system?.hostname ? `Host · ${ system.hostname }` : `Host` }</h2>
            { age && <span>{ stale ? `Stale · ${ age }` : `Updated ${ age }` }</span> }
        </SectionHeading>
        <Card>
            <Rings $columns={ rings.length } data-host-rings>
                { rings.map( ( { key, name, percent, level, size, facts } ) => {
                    const opens = key === `disk` && see_disk && system
                    const label = [ `${ name } ${ percent === null ? `unknown` : format_percent( percent ) }`, facts || size, opens && `see what is using it` ].filter( Boolean ).join( `, ` )
                    return <button
                        aria-expanded={ opens ? undefined : picked === key }
                        aria-label={ label }
                        key={ key }
                        onClick={ () => opens ? set_ui( { disk: true } ) : set_picked( picked === key ? null : key ) }
                        title={ opens ? `What is using it?` : undefined }
                        type="button"
                    >
                        <Ring arcs={ [ { percent: percent ?? 0, color: LEVEL_COLORS[ level ] } ] } percent={ percent } />
                        <span>{ opens ? <Link>{ name }</Link> : <b>{ name }</b> }{ size && <small>{ size }</small> }</span>
                    </button>
                } ) }
            </Rings>
            { shown && <RingFacts data-host-facts><b>{ shown.name }</b> { shown.facts }</RingFacts> }
        </Card>
    </Section>

}

/** Account rate limits per authenticated agent, as last fetched by a host monitor. */
function AccountUsage( { usage } ) {
    const agents = usage?.agents.filter( agent => agent.status !== `unauthenticated` ) || []
    const age = usage?.fetched_at && age_label( usage.fetched_at )
    const updated = age && `Updated ${ age }`

    return <Section aria-labelledby="usage-heading">
        <Collapsible open>
            <summary>
                <SectionHeading>
                    <h2 id="usage-heading"><ChevronDown aria-hidden="true" strokeWidth={ 1.5 } />Account usage</h2>
                    { updated && <span>{ updated }{ usage.stale && ` · over 15 min old` }</span> }
                </SectionHeading>
            </summary>

            { !usage && <Muted>Limits appear once a session monitor refreshes them, every 5 minutes.</Muted> }
            { usage && agents.length === 0 && <Muted>No signed-in agents on the host.</Muted> }

            { agents.length > 0 && <Card><UsageRings usage={ usage } /></Card> }
        </Collapsible>
    </Section>
}

/** Host totals (whole-host system metrics or container totals) and account limits. */
export function Overview( { status } ) {
    return <>
        { ( status.system || status.containers ) && <Host status={ status } /> }
        <AccountUsage usage={ status.usage } />
    </>
}
