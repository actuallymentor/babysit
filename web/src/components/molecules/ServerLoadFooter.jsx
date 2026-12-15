import { useEffect, useId, useRef, useState } from 'react'
import { ArrowRight, Cpu, HardDrive, MemoryStick, OctagonAlert, Server, TriangleAlert } from 'lucide-react'
import styled from 'styled-components'
import { set_ui } from '../../modules/store.js'
import { use_model } from '../../modules/triage.js'
import { container_label, format_memory, format_percent, is_system_stale, server_load_summary, system_metric_level } from '../../modules/usage.js'
import { disk_size } from '../../modules/format.js'
import { age_label } from '../../modules/freshness.js'
import { use_clock } from '../../hooks/use_clock.js'

// Graphical tones that meet WCAG 1.4.11 (>= 3:1) on both light and dark surfaces
const GRAPHIC_COLOR = {
    calm: `var(--primary)`,
    warning: `var(--warning-text)`,
    critical: `var(--critical-text)`,
}

const PILL_TEXT = {
    calm: `var(--muted)`,
    warning: `var(--warning-text)`,
    critical: `var(--critical-text)`,
}

const PILL_TINT = {
    calm: `transparent`,
    warning: `color-mix(in srgb, var(--warning) 14%, var(--surface))`,
    critical: `color-mix(in srgb, var(--critical) 14%, var(--surface))`,
}

const PILL_BORDER = {
    calm: `var(--line)`,
    warning: `color-mix(in srgb, var(--warning-text) 55%, var(--line))`,
    critical: `color-mix(in srgb, var(--critical-text) 55%, var(--line))`,
}

const CLOSE_DELAY_MS = 180

const is_touch = () => typeof window !== `undefined` && window.matchMedia?.( `(pointer: coarse)` )?.matches

// Single-line pill beside UsageFooter: quiet "OK" while calm, names the tightest metric when loaded
const Pill = styled.button`
    align-items: center;
    background: ${ ( { $level } ) => PILL_TINT[ $level ] };
    border: 1px solid ${ ( { $level } ) => PILL_BORDER[ $level ] };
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
    position: relative;
    transition: background 160ms ease, border-color 160ms ease, color 160ms ease;
    white-space: nowrap;

    /* Vertical hit area reaches 44px without encroaching horizontally on neighboring buttons */
    &::before { content: ''; inset: -0.5rem 0; position: absolute; }
    &:hover {
        background: ${ ( { $level } ) => $level === `calm` ? `var(--hover)` : `color-mix(in srgb, ${ GRAPHIC_COLOR[ $level ] } 16%, var(--surface))` };
        border-color: ${ ( { $level } ) => $level === `calm` ? `var(--border)` : GRAPHIC_COLOR[ $level ] };
        color: ${ ( { $level } ) => $level === `calm` ? `var(--text)` : PILL_TEXT[ $level ] };
    }
    &:focus-visible { box-shadow: 0 0 0 3px var(--halo); outline: none; }
    svg { flex-shrink: 0; height: 0.75rem; width: 0.75rem; }
`

const Dot = styled.span`
    background: var(--muted);
    border-radius: 50%;
    flex-shrink: 0;
    height: 0.4375rem;
    width: 0.4375rem;
`

// Collapsed 64px rail: three vertical micro-bars above the gear, only while loaded
const RailButton = styled.button`
    align-items: flex-end;
    background: var(--surface);
    border: 1.5px solid ${ ( { $level } ) => GRAPHIC_COLOR[ $level ] };
    border-radius: 0.5rem;
    cursor: pointer;
    display: inline-flex;
    gap: 4px;
    height: 1.75rem;
    justify-content: center;
    padding: 0.25rem 0.4375rem;
    position: relative;
    transition: background 160ms ease, border-color 160ms ease;

    &:hover { background: var(--hover); }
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
        background: ${ ( { $level } ) => $level === `calm` ? `var(--muted)` : GRAPHIC_COLOR[ $level ] };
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
    font-size: 0.8125rem;
    left: ${ ( { $rail } ) => $rail ? `calc(100% + 0.5rem)` : `0.5rem` };
    position: absolute;
    right: ${ ( { $rail } ) => $rail ? `auto` : `0.5rem` };
    width: ${ ( { $rail } ) => $rail ? `17.5rem` : `auto` };
    z-index: 25;

    &:focus { outline: none; }
    /* Invisible hover bridge so moving the pointer from the trigger into the card never drops hover */
    &::before {
        content: '';
        height: ${ ( { $rail } ) => $rail ? `100%` : `0.75rem` };
        left: ${ ( { $rail } ) => $rail ? `-1rem` : `0` };
        position: absolute;
        right: ${ ( { $rail } ) => $rail ? `auto` : `0` };
        top: ${ ( { $rail } ) => $rail ? `0` : `100%` };
        width: ${ ( { $rail } ) => $rail ? `1rem` : `auto` };
    }
`

// The card's content scrolls here, never the card itself: the hover bridge
// above sits outside the card and would otherwise add a scroll in both axes
const CardBody = styled.div`
    border-radius: inherit;
    display: grid;
    gap: 0.625rem;
    max-height: calc(100dvh - 1rem);
    overflow-x: hidden;
    overflow-y: auto;
    overscroll-behavior-y: contain;
    padding: 0.75rem 0.875rem;
`

const CardHead = styled.div`
    align-items: baseline;
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem 0.5rem;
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
    flex-wrap: wrap;
    font-variant-numeric: tabular-nums;
    gap: 0.125rem 0.5rem;
    justify-content: space-between;

    > span:first-child { align-items: center; color: var(--text); display: inline-flex; font-weight: 600; gap: 0.35rem; }
    > span:first-child svg { color: var(--muted); flex-shrink: 0; height: 0.875rem; width: 0.875rem; }
    > span:last-child { color: var(--muted); font-size: 0.75rem; margin-left: auto; text-align: right; }
`

const Track = styled.div`
    background: var(--soft);
    border-radius: 999px;
    height: 4px;
    overflow: hidden;

    > i {
        background: ${ ( { $level } ) => GRAPHIC_COLOR[ $level ] };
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

    > p { margin: 0; }
    > div { align-items: baseline; display: flex; font-variant-numeric: tabular-nums; gap: 0.5rem; justify-content: space-between; }
    > div > span:first-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    > div > span:last-child { flex-shrink: 0; }
`

const CardFoot = styled.div`
    align-items: center;
    border-top: 1px solid var(--line);
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem 0.5rem;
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
    white-space: nowrap;

    &:hover { text-decoration: underline; }
    &:focus-visible { box-shadow: 0 0 0 3px var(--halo); outline: none; }
    svg { height: 0.875rem; width: 0.875rem; }
`

const PillGlyph = ( { level } ) => {
    if( level === `critical` ) return <OctagonAlert aria-hidden="true" strokeWidth={ 1.75 } />
    if( level === `warning` ) return <TriangleAlert aria-hidden="true" strokeWidth={ 1.75 } />
    return <Dot aria-hidden="true" />
}

/** Top 3 live threads with container stats, heaviest memory/CPU first. */
const heaviest_threads = rows => rows
    .filter( row => row.session?.container )
    .sort( ( first, second ) =>
        ( second.session.container.memory_bytes || 0 ) - ( first.session.container.memory_bytes || 0 )
        || ( second.session.container.cpu_percent || 0 ) - ( first.session.container.cpu_percent || 0 ) )
    .slice( 0, 3 )

/** Hover/tap details card shared by the sidebar pill and the collapsed rail micro-bars. */
function DetailsPopover( { id, system, rows, rail = false, open_system, cancel_close, schedule_close, on_blur } ) {

    const age = use_clock( at => system.sampled_at ? age_label( system.sampled_at, at ) : null )
    const stale = use_clock( at => is_system_stale( system, at ) )
    const storage_parts = [
        Number.isFinite( system.disk?.clones_bytes ) && `Clones ${ disk_size( system.disk.clones_bytes ) }`,
        Number.isFinite( system.disk?.build_cache_bytes ) && `Docker cache ${ disk_size( system.disk.build_cache_bytes ) }`,
    ].filter( Boolean )
    const top = heaviest_threads( rows )
    const touch = is_touch()

    const load_text = system.cpu?.load_avg
        ? `load ${ system.cpu.load_avg.map( value => value.toFixed( 1 ) ).join( ` · ` ) }${ system.cpu.cores ? ` (${ system.cpu.cores }c)` : `` }`
        : system.cpu?.cores ? `${ system.cpu.cores } cores` : ``

    const on_pointer_enter = event => {
        if( event.pointerType !== `touch` ) cancel_close()
    }
    const on_pointer_leave = event => {
        if( event.pointerType !== `touch` ) schedule_close()
    }

    return <Card
        $rail={ rail }
        aria-label="Server load details"
        data-server-load-popover
        id={ id }
        onBlur={ on_blur }
        onPointerEnter={ on_pointer_enter }
        onPointerLeave={ on_pointer_leave }
        role="dialog"
        tabIndex={ -1 }
    >
        <CardBody>
            <CardHead>
                <strong>{ system.hostname ? `Server · ${ system.hostname }` : `Server` }</strong>
                { age && <small>{ stale ? `Stale · ${ age }` : `Updated ${ age }` }</small> }
            </CardHead>

            <Metrics>
                { system.cpu && <Metric>
                    <MetricHead>
                        <span><Cpu aria-hidden="true" strokeWidth={ 1.5 } />CPU</span>
                        <span>{ [ Number.isFinite( system.cpu.percent ) && format_percent( system.cpu.percent ), load_text ].filter( Boolean ).join( ` · ` ) }</span>
                    </MetricHead>
                    { Number.isFinite( system.cpu.percent ) && <Track $level={ system_metric_level( `cpu`, system.cpu.percent ) } $percent={ system.cpu.percent }><i /></Track> }
                </Metric> }

                { system.memory && Number.isFinite( system.memory.percent ) && <Metric>
                    <MetricHead>
                        <span><MemoryStick aria-hidden="true" strokeWidth={ 1.5 } />RAM</span>
                        <span>{ format_percent( system.memory.percent ) } · { format_memory( system.memory.used_bytes ) } / { format_memory( system.memory.total_bytes ) }</span>
                    </MetricHead>
                    <Track $level={ system_metric_level( `memory`, system.memory.percent ) } $percent={ system.memory.percent }><i /></Track>
                </Metric> }

                { system.swap && Number.isFinite( system.swap.percent ) && <Metric>
                    <MetricHead>
                        <span><Server aria-hidden="true" strokeWidth={ 1.5 } />Swap</span>
                        <span>{ format_percent( system.swap.percent ) } · { format_memory( system.swap.used_bytes ) } / { format_memory( system.swap.total_bytes ) }</span>
                    </MetricHead>
                    <Track $level={ system_metric_level( `swap`, system.swap.percent ) } $percent={ system.swap.percent }><i /></Track>
                </Metric> }

                { system.disk && Number.isFinite( system.disk.percent ) && <Metric>
                    <MetricHead>
                        <span><HardDrive aria-hidden="true" strokeWidth={ 1.5 } />Disk</span>
                        <span>{ format_percent( system.disk.percent ) } · { disk_size( system.disk.free_bytes ) } free</span>
                    </MetricHead>
                    <Track $level={ system_metric_level( `disk`, system.disk.percent ) } $percent={ system.disk.percent }><i /></Track>
                </Metric> }
            </Metrics>

            { ( storage_parts.length > 0 || top.length > 0 ) && <SubList>
                { storage_parts.length > 0 && <p>{ storage_parts.join( ` · ` ) }</p> }
                { top.map( row => <div key={ row.thread_id }>
                    <span>{ row.title || row.name }</span>
                    <span>{ container_label( row.session.container ) }</span>
                </div> ) }
            </SubList> }

            <CardFoot>
                { !touch && <small>{ rail ? `Click for full view` : `Click pill for full view` }</small> }
                <SystemLink onClick={ open_system } type="button">Settings → System<ArrowRight aria-hidden="true" strokeWidth={ 1.5 } /></SystemLink>
            </CardFoot>
        </CardBody>
    </Card>

}

/** Shared pointer/keyboard/outside-click controller for the sidebar pill and collapsed rail. */
function use_popover() {
    const [ open, set_open ] = useState( false )
    const timer = useRef( null )
    const anchor = useRef( null )
    const suppress_focus = useRef( false )
    const popover_id = useId()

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
    const close_now = ( { restore_focus = false } = {} ) => {
        cancel_close()
        set_open( false )
        if( restore_focus && anchor.current ) {
            suppress_focus.current = true
            anchor.current.focus()
        }
    }
    const focus_for_settings = () => {
        // Focus the trigger so Settings captures it as previous_focus, then re-arm
        // suppress_focus so closing Settings returns focus without reopening the popover
        suppress_focus.current = true
        anchor.current?.focus()
        suppress_focus.current = true
        close_now()
    }
    const on_focus = event => {
        if( suppress_focus.current ) {
            suppress_focus.current = false
            return
        }
        if( event.target.matches( `:focus-visible` ) ) open_now()
    }
    const on_blur = event => {
        const next = event.relatedTarget
        if( next && ( anchor.current?.contains( next ) || next.closest?.( `[data-server-load-popover]` ) ) ) return
        close_now()
    }

    useEffect( () => () => cancel_close(), [] )

    useEffect( () => {
        if( !open ) return
        const on_key = event => {
            if( event.key !== `Escape` ) return
            event.stopPropagation()
            const inside = document.activeElement?.closest?.( `[data-server-load-popover]` )
            close_now( { restore_focus: Boolean( inside ) } )
        }
        const on_outside = event => {
            if( anchor.current?.contains( event.target ) ) return
            if( event.target.closest?.( `[data-server-load-popover]` ) ) return
            close_now()
        }
        document.addEventListener( `keydown`, on_key, true )
        document.addEventListener( `pointerdown`, on_outside )
        return () => {
            document.removeEventListener( `keydown`, on_key, true )
            document.removeEventListener( `pointerdown`, on_outside )
        }
    }, [ open ] )

    return {
        anchor, open, popover_id,
        open_now, close_now, cancel_close, schedule_close,
        focus_for_settings, on_focus, on_blur,
        toggle: () => set_open( value => !value ),
    }
}

/** Mounted only while server metrics exist so hidden state never retains open popovers or listeners. */
function ServerLoadPillView( { system, summary, rows } ) {

    const pop = use_popover()
    const label = summary.loaded
        ? `${ summary.tightest.label } ${ Math.round( summary.tightest.percent ) }%`
        : `OK`
    const severity = summary.loaded ? ` (${ summary.level })` : ``
    const hint = is_touch() ? `tap for details` : `hover for details or click for System settings`
    const aria = summary.loaded
        ? `Server load ${ summary.tightest.label } ${ format_percent( summary.tightest.percent ) }${ severity }; ${ hint }`
        : `Server load OK; ${ hint }`

    const open_system = () => {
        pop.focus_for_settings()
        set_ui( { settings: `system` } )
    }

    const activate = () => {
        if( is_touch() ) pop.toggle()
        else open_system()
    }

    return <>
        <Pill
            $level={ summary.level }
            aria-controls={ pop.open ? pop.popover_id : undefined }
            aria-expanded={ pop.open }
            aria-haspopup="dialog"
            aria-label={ aria }
            data-level={ summary.level }
            data-server-load
            onBlur={ pop.on_blur }
            onClick={ activate }
            onFocus={ pop.on_focus }
            onPointerEnter={ event => event.pointerType !== `touch` && pop.open_now() }
            onPointerLeave={ event => event.pointerType !== `touch` && pop.schedule_close() }
            ref={ pop.anchor }
            type="button"
        >
            <PillGlyph level={ summary.level } />
            <span>{ label }</span>
        </Pill>
        { pop.open && <DetailsPopover
            cancel_close={ pop.cancel_close }
            id={ pop.popover_id }
            on_blur={ pop.on_blur }
            open_system={ open_system }
            rows={ rows }
            schedule_close={ pop.schedule_close }
            system={ system }
        /> }
    </>

}

/**
 * Single-line server load pill for the expanded sidebar footer.
 * Collapses to a quiet `OK` pill while calm; shifts to amber/coral with the
 * tightest metric (`CPU 94%`, `RAM 74%`, `Disk 89%`, `Swp 42%`) when loaded.
 * Hover opens the details popover; click opens Settings → System.
 */
export function ServerLoadFooter() {
    const { system, rows } = use_model()
    const stale = use_clock( at => is_system_stale( system, at ) )
    const summary = server_load_summary( system, stale ? Infinity : 0 )
    if( !summary ) return null
    return <ServerLoadPillView rows={ rows } summary={ summary } system={ system } />
}

/** Mounted only while loaded in the collapsed rail so calming down clears popover state and listeners. */
function ServerLoadRailView( { system, summary, rows } ) {

    const pop = use_popover()
    const bars = [
        { key: `cpu`, percent: system.cpu?.percent ?? 0 },
        { key: `memory`, percent: system.memory?.percent ?? 0 },
        { key: `disk`, percent: system.disk?.percent ?? 0 },
    ]
    const hint = is_touch() ? `tap for details` : `hover for details or click for System settings`
    const aria = `Server load ${ summary.tightest.label } ${ format_percent( summary.tightest.percent ) } (${ summary.level }); ${ hint }`

    const open_system = () => {
        pop.focus_for_settings()
        set_ui( { settings: `system` } )
    }

    const activate = () => {
        if( is_touch() ) pop.toggle()
        else open_system()
    }

    return <>
        <RailButton
            $level={ summary.level }
            aria-controls={ pop.open ? pop.popover_id : undefined }
            aria-expanded={ pop.open }
            aria-haspopup="dialog"
            aria-label={ aria }
            data-level={ summary.level }
            data-server-load-rail
            onBlur={ pop.on_blur }
            onClick={ activate }
            onFocus={ pop.on_focus }
            onPointerEnter={ event => event.pointerType !== `touch` && pop.open_now() }
            onPointerLeave={ event => event.pointerType !== `touch` && pop.schedule_close() }
            ref={ pop.anchor }
            title={ `${ summary.tightest.label } ${ Math.round( summary.tightest.percent ) }% (${ summary.level })` }
            type="button"
        >
            { bars.map( bar => <RailTrack $level={ system_metric_level( bar.key, bar.percent ) } $percent={ bar.percent } aria-hidden="true" key={ bar.key }><i /></RailTrack> ) }
        </RailButton>
        { pop.open && <DetailsPopover
            cancel_close={ pop.cancel_close }
            id={ pop.popover_id }
            on_blur={ pop.on_blur }
            open_system={ open_system }
            rail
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
    const stale = use_clock( at => is_system_stale( system, at ) )
    const summary = server_load_summary( system, stale ? Infinity : 0 )
    if( !summary?.loaded ) return null
    return <ServerLoadRailView rows={ rows } summary={ summary } system={ system } />
}
