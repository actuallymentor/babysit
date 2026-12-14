import { useEffect, useRef, useState } from 'react'
import { ArrowRight, Cpu, HardDrive, MemoryStick, Server } from 'lucide-react'
import styled from 'styled-components'
import { set_ui } from '../../modules/store.js'
import { use_model } from '../../modules/triage.js'
import { container_label, format_memory, format_percent, server_load_summary, system_metric_level } from '../../modules/usage.js'
import { disk_size } from '../../modules/format.js'
import { age_label } from '../../modules/freshness.js'

const LEVEL_COLOR = {
    calm: `var(--primary)`,
    warning: `var(--warning)`,
    critical: `var(--critical)`,
}

const PILL_TEXT = {
    calm: `var(--muted)`,
    warning: `var(--warning-text)`,
    critical: `var(--critical-text)`,
}

const DOT_COLOR = {
    calm: `color-mix(in srgb, var(--muted) 60%, transparent)`,
    warning: `var(--warning)`,
    critical: `var(--critical)`,
}

const CLOSE_DELAY_MS = 180
const STALE_SYSTEM_MS = 5 * 60_000

const is_touch = () => typeof window !== `undefined` && window.matchMedia?.( `(pointer: coarse)` )?.matches

// Single-line pill beside UsageFooter: quiet "OK" while calm, names the tightest metric when loaded
const Pill = styled.button`
    align-items: center;
    background: ${ ( { $level } ) => $level === `calm`
        ? `transparent`
        : `color-mix(in srgb, ${ LEVEL_COLOR[ $level ] } 12%, var(--surface))` };
    border: 1px solid ${ ( { $level } ) => $level === `calm`
        ? `var(--line)`
        : `color-mix(in srgb, ${ LEVEL_COLOR[ $level ] } 50%, var(--line))` };
    border-radius: 999px;
    color: ${ ( { $level } ) => PILL_TEXT[ $level ] };
    cursor: pointer;
    display: inline-flex;
    flex-shrink: 0;
    font: inherit;
    font-size: 0.75rem;
    font-variant-numeric: tabular-nums;
    font-weight: 600;
    gap: 0.35rem;
    min-height: 1.75rem;
    padding: 0 0.5rem;
    transition: background 160ms ease, border-color 160ms ease, color 160ms ease;
    white-space: nowrap;

    &:hover {
        background: ${ ( { $level } ) => $level === `calm`
        ? `var(--hover)`
        : `color-mix(in srgb, ${ LEVEL_COLOR[ $level ] } 18%, var(--surface))` };
        border-color: ${ ( { $level } ) => $level === `calm` ? `var(--border)` : LEVEL_COLOR[ $level ] };
        color: ${ ( { $level } ) => $level === `calm` ? `var(--text)` : PILL_TEXT[ $level ] };
    }
    &:focus-visible { box-shadow: 0 0 0 3px var(--halo); outline: none; }
`

const Dot = styled.span`
    background: ${ ( { $level } ) => DOT_COLOR[ $level ] };
    border-radius: 50%;
    flex-shrink: 0;
    height: 0.4375rem;
    width: 0.4375rem;
`

// Collapsed 64px rail: three vertical micro-bars above the gear, only while loaded
const RailButton = styled.button`
    align-items: flex-end;
    background: var(--surface);
    border: 1px solid ${ ( { $level } ) => `color-mix(in srgb, ${ LEVEL_COLOR[ $level ] } 50%, var(--line))` };
    border-radius: 0.5rem;
    cursor: pointer;
    display: inline-flex;
    gap: 4px;
    height: 1.75rem;
    justify-content: center;
    padding: 0.25rem 0.4375rem;
    transition: background 160ms ease, border-color 160ms ease;

    &:hover { background: var(--hover); border-color: ${ ( { $level } ) => LEVEL_COLOR[ $level ] }; }
    &:focus-visible { box-shadow: 0 0 0 3px var(--halo); outline: none; }
`

const RailTrack = styled.span`
    align-items: flex-end;
    background: var(--line);
    border-radius: 999px;
    display: flex;
    height: 100%;
    overflow: hidden;
    width: 4px;

    > i {
        background: ${ ( { $level } ) => $level === `calm` ? `var(--muted)` : LEVEL_COLOR[ $level ] };
        border-radius: inherit;
        display: block;
        height: ${ ( { $percent } ) => Math.min( 100, Math.max( 6, $percent ) ) }%;
        transition: height 280ms ease;
        width: 100%;
    }
`

// Upward popover card anchored to SideFoot (or beside the collapsed rail)
const Card = styled.div`
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 0.75rem;
    box-shadow: 0 10px 28px rgb(0 0 0 / 18%);
    bottom: ${ ( { $rail } ) => $rail ? `0.5rem` : `calc(100% + 0.375rem)` };
    color: var(--text);
    display: grid;
    font-size: 0.8125rem;
    gap: 0.625rem;
    left: ${ ( { $rail } ) => $rail ? `calc(100% + 0.5rem)` : `0.5rem` };
    padding: 0.75rem 0.875rem;
    position: absolute;
    right: ${ ( { $rail } ) => $rail ? `auto` : `0.5rem` };
    width: ${ ( { $rail } ) => $rail ? `17.5rem` : `auto` };
    z-index: 25;
`

const CardHead = styled.div`
    align-items: baseline;
    display: flex;
    gap: 0.5rem;
    justify-content: space-between;

    strong { font-size: 0.8125rem; font-weight: 700; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    small { color: var(--muted); flex-shrink: 0; font-size: 0.75rem; font-variant-numeric: tabular-nums; }
`

const Metrics = styled.div`
    display: grid;
    gap: 0.5rem;
`

const Metric = styled.div`
    display: grid;
    gap: 0.2rem;
`

const MetricHead = styled.div`
    align-items: baseline;
    display: flex;
    font-variant-numeric: tabular-nums;
    gap: 0.5rem;
    justify-content: space-between;

    > span:first-child { align-items: center; color: var(--text); display: inline-flex; font-weight: 600; gap: 0.35rem; }
    > span:first-child svg { color: var(--muted); flex-shrink: 0; height: 0.875rem; width: 0.875rem; }
    > span:last-child { color: var(--muted); font-size: 0.75rem; text-align: right; }
`

const Track = styled.div`
    background: var(--soft);
    border-radius: 999px;
    height: 4px;
    overflow: hidden;

    > i {
        background: ${ ( { $level } ) => LEVEL_COLOR[ $level ] };
        border-radius: inherit;
        display: block;
        height: 100%;
        transition: width 280ms ease;
        width: ${ ( { $percent } ) => Math.min( 100, Math.max( 0, $percent ) ) }%;
    }
`

const SubList = styled.div`
    border-top: 1px solid var(--line);
    color: var(--muted);
    display: grid;
    font-size: 0.75rem;
    gap: 0.25rem;
    padding-top: 0.5rem;

    > div { align-items: baseline; display: flex; font-variant-numeric: tabular-nums; gap: 0.5rem; justify-content: space-between; }
    > div > span:first-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    > div > span:last-child { flex-shrink: 0; }
`

const CardFoot = styled.div`
    align-items: center;
    border-top: 1px solid var(--line);
    display: flex;
    gap: 0.5rem;
    justify-content: space-between;
    padding-top: 0.5rem;

    > small { color: var(--muted); font-size: 0.75rem; }
`

const SystemLink = styled.button`
    align-items: center;
    background: none;
    border: 0;
    border-radius: 0.375rem;
    color: var(--primary);
    cursor: pointer;
    display: inline-flex;
    font: inherit;
    font-size: 0.75rem;
    font-weight: 600;
    gap: 0.25rem;
    margin-left: auto;
    padding: 0.125rem 0.25rem;

    &:hover { text-decoration: underline; }
    &:focus-visible { box-shadow: 0 0 0 3px var(--halo); outline: none; }
    svg { height: 0.875rem; width: 0.875rem; }
`

/** Top 3 live threads with container stats, heaviest memory/CPU first. */
const heaviest_threads = rows => rows
    .filter( row => row.session?.container )
    .sort( ( first, second ) =>
        ( second.session.container.memory_bytes || 0 ) - ( first.session.container.memory_bytes || 0 )
        || ( second.session.container.cpu_percent || 0 ) - ( first.session.container.cpu_percent || 0 ) )
    .slice( 0, 3 )

/** Hover/tap details card shared by the sidebar pill and the collapsed rail micro-bars. */
function DetailsPopover( { system, rows, rail = false, open_system, cancel_close, schedule_close, on_blur } ) {

    const age = system.sampled_at && age_label( system.sampled_at )
    const stale = system.sampled_at && Date.now() - Date.parse( system.sampled_at ) > STALE_SYSTEM_MS
    const storage_parts = [
        system.disk?.clones_bytes !== null && system.disk?.clones_bytes !== undefined && `Clones ${ disk_size( system.disk.clones_bytes ) }`,
        system.disk?.build_cache_bytes !== null && system.disk?.build_cache_bytes !== undefined && `Docker cache ${ disk_size( system.disk.build_cache_bytes ) }`,
    ].filter( Boolean )
    const top = heaviest_threads( rows )

    const load_text = system.cpu?.load_avg
        ? `load ${ system.cpu.load_avg.map( value => value.toFixed( 1 ) ).join( ` · ` ) }${ system.cpu.cores ? ` (${ system.cpu.cores }c)` : `` }`
        : system.cpu?.cores ? `${ system.cpu.cores } cores` : ``

    return <Card
        $rail={ rail }
        aria-label="Server load details"
        data-server-load-popover
        onBlur={ on_blur }
        onMouseEnter={ cancel_close }
        onMouseLeave={ schedule_close }
        role="dialog"
    >
        <CardHead>
            <strong>{ system.hostname ? `Server · ${ system.hostname }` : `Server` }</strong>
            { age && <small>{ stale ? `Stale · ${ age }` : `Updated ${ age }` }</small> }
        </CardHead>

        <Metrics>
            { system.cpu && <Metric>
                <MetricHead>
                    <span><Cpu aria-hidden="true" strokeWidth={ 1.5 } />CPU</span>
                    <span>{ [ system.cpu.percent !== null && format_percent( system.cpu.percent ), load_text ].filter( Boolean ).join( ` · ` ) }</span>
                </MetricHead>
                { system.cpu.percent !== null && <Track $level={ system_metric_level( `cpu`, system.cpu.percent ) } $percent={ system.cpu.percent }><i /></Track> }
            </Metric> }

            { system.memory && <Metric>
                <MetricHead>
                    <span><MemoryStick aria-hidden="true" strokeWidth={ 1.5 } />RAM</span>
                    <span>{ format_percent( system.memory.percent ) } · { format_memory( system.memory.used_bytes ) } / { format_memory( system.memory.total_bytes ) }</span>
                </MetricHead>
                <Track $level={ system_metric_level( `memory`, system.memory.percent ) } $percent={ system.memory.percent }><i /></Track>
            </Metric> }

            { system.swap && <Metric>
                <MetricHead>
                    <span><Server aria-hidden="true" strokeWidth={ 1.5 } />Swap</span>
                    <span>{ format_percent( system.swap.percent ) } · { format_memory( system.swap.used_bytes ) } / { format_memory( system.swap.total_bytes ) }</span>
                </MetricHead>
                <Track $level={ system_metric_level( `swap`, system.swap.percent ) } $percent={ system.swap.percent }><i /></Track>
            </Metric> }

            { system.disk && <Metric>
                <MetricHead>
                    <span><HardDrive aria-hidden="true" strokeWidth={ 1.5 } />Disk</span>
                    <span>{ format_percent( system.disk.percent ) } · { disk_size( system.disk.free_bytes ) } free</span>
                </MetricHead>
                <Track $level={ system_metric_level( `disk`, system.disk.percent ) } $percent={ system.disk.percent }><i /></Track>
            </Metric> }
        </Metrics>

        { ( storage_parts.length > 0 || top.length > 0 ) && <SubList>
            { storage_parts.length > 0 && <div><span>{ storage_parts.join( ` · ` ) }</span></div> }
            { top.map( row => <div key={ row.thread_id }>
                <span>{ row.title || row.name }</span>
                <span>{ container_label( row.session.container ) }</span>
            </div> ) }
        </SubList> }

        <CardFoot>
            <small>Click pill for full view</small>
            <SystemLink onClick={ open_system } type="button">Settings → System<ArrowRight aria-hidden="true" strokeWidth={ 1.5 } /></SystemLink>
        </CardFoot>
    </Card>

}

/** Shared hover/escape/outside-click controller for the sidebar pill and collapsed rail. */
function use_popover() {
    const [ open, set_open ] = useState( false )
    const timer = useRef( null )
    const anchor = useRef( null )

    const cancel_close = () => {
        clearTimeout( timer.current )
        timer.current = null
    }
    const open_now = () => {
        cancel_close()
        set_open( true )
    }
    const schedule_close = () => {
        cancel_close()
        timer.current = setTimeout( () => set_open( false ), CLOSE_DELAY_MS )
    }
    const close_now = () => {
        cancel_close()
        set_open( false )
    }
    const on_blur = event => {
        const next = event.relatedTarget
        if( next && ( anchor.current?.contains( next ) || next.closest?.( `[data-server-load-popover]` ) ) ) return
        close_now()
    }

    useEffect( () => () => cancel_close(), [] )

    useEffect( () => {
        if( !open ) return
        const on_key = event => event.key === `Escape` && close_now()
        const on_outside = event => {
            if( anchor.current?.contains( event.target ) ) return
            if( event.target.closest?.( `[data-server-load-popover]` ) ) return
            close_now()
        }
        document.addEventListener( `keydown`, on_key )
        document.addEventListener( `pointerdown`, on_outside )
        return () => {
            document.removeEventListener( `keydown`, on_key )
            document.removeEventListener( `pointerdown`, on_outside )
        }
    }, [ open ] )

    return { anchor, open, open_now, close_now, cancel_close, schedule_close, on_blur, toggle: () => set_open( value => !value ) }
}

/**
 * Single-line server load pill for the expanded sidebar footer.
 * Collapses to a quiet `OK` pill while calm; shifts to amber/coral with the
 * tightest metric (`CPU 94%`, `RAM 74%`, `Disk 89%`, `Swp 42%`) when loaded.
 * Hover opens the details popover; click opens Settings → System.
 */
export function ServerLoadFooter() {

    const { system, rows } = use_model()
    const summary = server_load_summary( system )
    const pop = use_popover()

    if( !summary ) return null

    const label = summary.loaded
        ? `${ summary.tightest.label } ${ Math.round( summary.tightest.percent ) }%`
        : `OK`
    const aria = summary.loaded
        ? `Server load ${ summary.tightest.label } ${ format_percent( summary.tightest.percent ) }; hover for details or click for System settings`
        : `Server load OK; hover for details or click for System settings`

    const open_system = () => {
        pop.close_now()
        set_ui( { settings: `system` } )
    }

    const activate = () => {
        if( is_touch() ) pop.toggle()
        else open_system()
    }

    return <>
        <Pill
            $level={ summary.level }
            aria-expanded={ pop.open }
            aria-haspopup="dialog"
            aria-label={ aria }
            data-level={ summary.level }
            data-server-load
            onBlur={ pop.on_blur }
            onClick={ activate }
            onFocus={ event => event.target.matches( `:focus-visible` ) && pop.open_now() }
            onMouseEnter={ pop.open_now }
            onMouseLeave={ pop.schedule_close }
            ref={ pop.anchor }
            type="button"
        >
            <Dot $level={ summary.level } aria-hidden="true" />
            <span>{ label }</span>
        </Pill>
        { pop.open && <DetailsPopover
            cancel_close={ pop.cancel_close }
            on_blur={ pop.on_blur }
            open_system={ open_system }
            rows={ rows }
            schedule_close={ pop.schedule_close }
            system={ system }
        /> }
    </>

}

/**
 * Collapsed 64px rail indicator: hidden while calm (auto-hide); renders three
 * vertical micro-bars (CPU · RAM · Disk) above the Settings gear when loaded.
 */
export function ServerLoadRail() {

    const { system, rows } = use_model()
    const summary = server_load_summary( system )
    const pop = use_popover()

    if( !summary?.loaded ) return null

    const bars = [
        { key: `cpu`, percent: system.cpu?.percent ?? 0 },
        { key: `memory`, percent: system.memory?.percent ?? 0 },
        { key: `disk`, percent: system.disk?.percent ?? 0 },
    ]
    const aria = `Server load ${ summary.tightest.label } ${ format_percent( summary.tightest.percent ) }; open System settings`

    const open_system = () => {
        pop.close_now()
        set_ui( { settings: `system` } )
    }

    const activate = () => {
        if( is_touch() ) pop.toggle()
        else open_system()
    }

    return <>
        <RailButton
            $level={ summary.level }
            aria-expanded={ pop.open }
            aria-haspopup="dialog"
            aria-label={ aria }
            data-level={ summary.level }
            data-server-load-rail
            onBlur={ pop.on_blur }
            onClick={ activate }
            onFocus={ event => event.target.matches( `:focus-visible` ) && pop.open_now() }
            onMouseEnter={ pop.open_now }
            onMouseLeave={ pop.schedule_close }
            ref={ pop.anchor }
            title={ `${ summary.tightest.label } ${ Math.round( summary.tightest.percent ) }%` }
            type="button"
        >
            { bars.map( bar => <RailTrack $level={ system_metric_level( bar.key, bar.percent ) } $percent={ bar.percent } aria-hidden="true" key={ bar.key }><i /></RailTrack> ) }
        </RailButton>
        { pop.open && <DetailsPopover
            cancel_close={ pop.cancel_close }
            on_blur={ pop.on_blur }
            open_system={ open_system }
            rail
            rows={ rows }
            schedule_close={ pop.schedule_close }
            system={ system }
        /> }
    </>

}
