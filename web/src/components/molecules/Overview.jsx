import { ChevronDown, Cpu, HardDrive, MemoryStick, Server } from 'lucide-react'
import styled from 'styled-components'
import { Meter } from '../atoms/Meter.jsx'
import { Section, SectionHeading, Surface } from '../atoms/Layout.jsx'
import { UsageRings } from './UsageRings.jsx'
import { can_see_disk } from '../../modules/actions.js'
import { set_ui, use_store } from '../../modules/store.js'
import { container_label, format_memory, format_percent, heaviest_threads, is_system_stale, system_metric_level } from '../../modules/usage.js'
import { disk_size } from '../../modules/format.js'
import { age_label } from '../../modules/freshness.js'
import { use_clock } from '../../hooks/use_clock.js'

const Stats = styled( Surface ).attrs( { as: `dl` } )`
    display: grid;
    gap: 1rem;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 9.5rem), 1fr));
    margin: 0;
    padding: 1rem;

    > div { align-content: start; display: grid; gap: 0.375rem; min-width: 0; }
    dt { align-items: center; color: var(--muted); display: flex; font-size: 0.8125rem; gap: 0.375rem; }
    dt svg { flex-shrink: 0; height: 1rem; width: 1rem; }
    dd { font-size: 1.25rem; font-variant-numeric: tabular-nums; margin: 0; }
    small { color: var(--muted); font-size: 0.8125rem; }
`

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

const Accounts = styled( Surface )`
    display: grid;
    gap: 0.5rem;
    padding: 0.75rem 1rem;
`

// Most of the disk tile is the button's to tap
const DiskTile = styled.div`
    position: relative;

    button { background: none; border: 0; color: var(--primary); cursor: pointer; font: inherit; font-size: 0.8125rem; font-weight: 600; justify-self: start; padding: 0; }
    button::after { border-radius: 0.5rem; content: ''; inset: -0.5rem; position: absolute; }
    button:hover { text-decoration: underline; }
    button:focus-visible { outline: none; }
    button:focus-visible::after { box-shadow: 0 0 0 3px var(--halo); }
`

const Heaviest = styled.p`
    color: var(--muted);
    font-size: 0.8125rem;
    margin: 0.5rem 0 0;
    overflow-wrap: anywhere;
`

const Muted = styled.p`
    color: var(--muted);
    font-size: 0.875rem;
    margin: 0;
`

const host_cpu_label = cores => cores ? `of ${ cores } ${ cores === 1 ? `core` : `cores` }` : `of host`

/** Whole-host CPU, memory, swap, disk and container totals. */
function Host( { containers, system, rows } ) {

    const see_disk = use_store( can_see_disk )
    const heaviest = heaviest_threads( rows )

    const age = use_clock( at => system?.sampled_at ? age_label( system.sampled_at, at ) : null )
    const stale = use_clock( at => is_system_stale( system, at ) )

    if( system ) {
        const load_parts = [
            system.cpu?.load_avg && `load ${ system.cpu.load_avg.map( value => value.toFixed( 1 ) ).join( ` · ` ) }`,
            system.cpu?.cores && `${ system.cpu.cores } ${ system.cpu.cores === 1 ? `core` : `cores` }`,
        ].filter( Boolean )
        const disk_parts = [
            system.disk && `${ disk_size( system.disk.free_bytes ) } free of ${ disk_size( system.disk.total_bytes ) }`,
            Number.isFinite( system.disk?.clones_bytes ) && `clones ${ disk_size( system.disk.clones_bytes ) }`,
            Number.isFinite( system.disk?.build_cache_bytes ) && `cache ${ disk_size( system.disk.build_cache_bytes ) }`,
        ].filter( Boolean )
        const container_summary = containers && [
            Number.isFinite( containers.cpu_percent ) && `${ format_percent( containers.cpu_percent ) } CPU`,
            Number.isFinite( containers.memory_bytes ) && format_memory( containers.memory_bytes ),
        ].filter( Boolean ).join( ` · ` )

        return <Section aria-labelledby="host-heading">
            <SectionHeading>
                <h2 id="host-heading">{ system.hostname ? `Host · ${ system.hostname }` : `Host` }</h2>
                { age && <span>{ stale ? `Stale · ${ age }` : `Updated ${ age }` }</span> }
            </SectionHeading>
            <Stats>
                { system.cpu && <div>
                    <dt><Cpu aria-hidden="true" strokeWidth={ 1.5 } />CPU</dt>
                    <dd>{ Number.isFinite( system.cpu.percent ) ? format_percent( system.cpu.percent ) : `–` }</dd>
                    { Number.isFinite( system.cpu.percent ) && <Meter label="Host CPU" level={ system_metric_level( `cpu`, system.cpu.percent ) } percent={ system.cpu.percent } /> }
                    { load_parts.length > 0 && <small>{ load_parts.join( ` · ` ) }</small> }
                </div> }
                { system.memory && Number.isFinite( system.memory.percent ) && <div>
                    <dt><MemoryStick aria-hidden="true" strokeWidth={ 1.5 } />Memory</dt>
                    <dd>{ format_memory( system.memory.used_bytes ) }</dd>
                    <Meter label="Host memory" level={ system_metric_level( `memory`, system.memory.percent ) } percent={ system.memory.percent } />
                    <small>of { format_memory( system.memory.total_bytes ) } · { format_percent( system.memory.percent ) }</small>
                </div> }
                { system.swap && Number.isFinite( system.swap.percent ) && <div>
                    <dt><Server aria-hidden="true" strokeWidth={ 1.5 } />Swap</dt>
                    <dd>{ format_percent( system.swap.percent ) }</dd>
                    <Meter label="Host swap" level={ system_metric_level( `swap`, system.swap.percent ) } percent={ system.swap.percent } />
                    <small>{ format_memory( system.swap.used_bytes ) } of { format_memory( system.swap.total_bytes ) }</small>
                </div> }
                { system.disk && Number.isFinite( system.disk.percent ) && <DiskTile>
                    <dt><HardDrive aria-hidden="true" strokeWidth={ 1.5 } />Disk</dt>
                    <dd>{ format_percent( system.disk.percent ) }</dd>
                    <Meter label="Host disk" level={ system_metric_level( `disk`, system.disk.percent ) } percent={ system.disk.percent } />
                    <small>{ disk_parts.join( ` · ` ) }</small>
                    { see_disk && <button onClick={ () => set_ui( { disk: true } ) } type="button">What is using it?</button> }
                </DiskTile> }
                { containers && <div>
                    <dt><Server aria-hidden="true" strokeWidth={ 1.5 } />Containers</dt>
                    <dd>{ containers.sessions }</dd>
                    <small>{ container_summary || ( containers.sampled === containers.sessions ? `All sampled` : `${ containers.sampled } sampled` ) }</small>
                </div> }
            </Stats>
            { heaviest.length > 0 && <Heaviest>Heaviest threads: { heaviest.map( row => `${ row.title || row.name } (${ container_label( row.session.container ) })` ).join( `, ` ) }</Heaviest> }
        </Section>
    }

    const { cpu_percent, host_cpus, host_memory_bytes, memory_bytes, sampled, sessions } = containers
    const memory_share = memory_bytes !== null && host_memory_bytes ? memory_bytes / host_memory_bytes * 100 : null

    return <Section aria-labelledby="host-heading">
        <SectionHeading><h2 id="host-heading">Host</h2></SectionHeading>
        <Stats>
            <div>
                <dt><Server aria-hidden="true" strokeWidth={ 1.5 } />Containers</dt>
                <dd>{ sessions }</dd>
                <small>{ sampled === sessions ? `All sampled` : `${ sampled } sampled` }</small>
            </div>
            <div>
                <dt><Cpu aria-hidden="true" strokeWidth={ 1.5 } />CPU</dt>
                <dd>{ cpu_percent === null ? `–` : format_percent( cpu_percent ) }</dd>
                { cpu_percent !== null && <Meter label="Total container CPU" percent={ cpu_percent } /> }
                <small>{ host_cpu_label( host_cpus ) }</small>
            </div>
            <div>
                <dt><MemoryStick aria-hidden="true" strokeWidth={ 1.5 } />Memory</dt>
                <dd>{ memory_bytes === null ? `–` : format_memory( memory_bytes ) }</dd>
                { memory_share !== null && <Meter label="Total container memory" percent={ memory_share } /> }
                <small>{ host_memory_bytes ? `of ${ format_memory( host_memory_bytes ) }` : `of host` }</small>
            </div>
        </Stats>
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

            { agents.length > 0 && <Accounts><UsageRings usage={ usage } /></Accounts> }
        </Collapsible>
    </Section>
}

/** Host totals (whole-host system metrics or container totals) and account limits. */
export function Overview( { status } ) {
    return <>
        { ( status.system || status.containers ) && <Host containers={ status.containers } rows={ status.rows || [] } system={ status.system } /> }
        <AccountUsage usage={ status.usage } />
    </>
}
