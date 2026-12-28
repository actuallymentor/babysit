import { useEffect, useId, useRef, useState } from 'react'
import { OctagonAlert, TriangleAlert } from 'lucide-react'
import styled from 'styled-components'
import { UsageFooter } from './UsageFooter.jsx'
import { UsageRings } from './UsageRings.jsx'
import { can_see_disk } from '../../modules/actions.js'
import { set_ui, use_store } from '../../modules/store.js'
import { use_model } from '../../modules/triage.js'
import { format_percent, is_system_stale, server_load_summary, system_metric_level } from '../../modules/usage.js'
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
    /* Wider than the sidebar: it lies over the page */
    width: 29rem;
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
    /* It starts above the footer (3.5rem): taller would run off the top, out of reach */
    max-height: calc(100dvh - 5rem);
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

// Percentages only: sizes, load and the heaviest threads are in Settings → System
const Server = styled.div`
    display: grid;
    gap: 0.125rem 1.25rem;
    grid-template-columns: 1fr 1fr;

    &:not(:first-child) { border-top: 1px solid var(--line); padding-top: 0.625rem; }

    > ${ CardHead } { grid-column: 1 / -1; }
`

const Metric = styled.div`
    align-items: center;
    background: none;
    border: 0;
    border-radius: 0.375rem;
    color: inherit;
    display: grid;
    font: inherit;
    gap: 0.5rem;
    grid-template-columns: 2.5rem 1fr 2.5rem;
    min-height: 1.75rem;
    padding: 0;
    text-align: left;

    > b { font-variant-numeric: tabular-nums; font-weight: 600; text-align: right; }
    &:is(button) { cursor: pointer; }
    &:is(button) > span { color: var(--primary); font-weight: 600; }
    &:is(button):hover > span { text-decoration: underline; }
    &:is(button):focus-visible { box-shadow: 0 0 0 3px var(--halo); outline: none; }
`

const Track = styled.i`
    background: var(--soft);
    border-radius: 999px;
    display: block;
    height: 6px;
    overflow: hidden;

    &::after {
        background: ${ ( { $level } ) => GRAPHIC_COLOR[ $level ] };
        border-radius: inherit;
        content: '';
        display: block;
        height: 100%;
        transition: width 280ms ease;
        width: ${ ( { $percent } ) => Math.min( 100, Math.max( 0, $percent ) ) }%;
    }
`

// Pill and icons wrap as one
const FootTools = styled.div`
    align-items: center;
    display: flex;
    gap: 0.5rem;
    margin-left: auto;
`

const PillGlyph = ( { level } ) => {
    if( level === `critical` ) return <OctagonAlert aria-hidden="true" strokeWidth={ 1.75 } />
    if( level === `warning` ) return <TriangleAlert aria-hidden="true" strokeWidth={ 1.75 } />
    return <Dot aria-hidden="true" />
}

const METRICS = [ [ `cpu`, `CPU` ], [ `memory`, `RAM` ], [ `swap`, `Swap` ], [ `disk`, `Disk` ] ]

/** The server in one look; Disk opens what fills it, for who may see that. */
function ServerPart( { system, open_disk } ) {

    const age = use_clock( at => system.sampled_at ? age_label( system.sampled_at, at ) : null )
    const stale = use_clock( at => is_system_stale( system, at ) )
    const metrics = METRICS.filter( ( [ key ] ) => Number.isFinite( system[ key ]?.percent ) )

    return <Server>
        <CardHead>
            <strong>{ system.hostname ? `Server · ${ system.hostname }` : `Server` }</strong>
            { stale && <small>Stale · { age }</small> }
        </CardHead>
        { metrics.map( ( [ key, label ] ) => {
            const { percent } = system[ key ]
            const open = key === `disk` ? open_disk : null
            return <Metric aria-label={ open ? `Disk ${ format_percent( percent ) }, see what is using it` : undefined } as={ open ? `button` : `div` } key={ key } onClick={ open || undefined } type={ open ? `button` : undefined }>
                <span>{ label }</span>
                <Track $level={ system_metric_level( key, percent ) } $percent={ percent } aria-hidden="true" />
                <b>{ Math.round( percent ) }%</b>
            </Metric>
        } ) }
    </Server>

}

/** One card for accounts and server, whichever of the two is pointed at. */
function StatusCard( { pop, system, rail = false } ) {

    const usage = use_store( state => state.snapshot?.status?.usage || null )
    const see_disk = use_store( can_see_disk )
    const age = use_clock( at => usage?.fetched_at ? age_label( usage.fetched_at, at ) : null )
    const has_usage = Boolean( usage?.agents?.some( agent => agent.status !== `unauthenticated` ) )

    return <Card
        $rail={ rail }
        aria-label="Usage and server"
        data-server-load-popover
        id={ pop.popover_id }
        onBlur={ pop.on_blur }
        onPointerEnter={ event => event.pointerType !== `touch` && pop.cancel_close() }
        onPointerLeave={ event => event.pointerType !== `touch` && pop.schedule_close() }
        role="dialog"
        tabIndex={ -1 }
    >
        <CardBody>
            { has_usage && <>
                <CardHead><strong>Usage</strong>{ age && <small>Updated { age }{ usage.stale && ` · over 15 min old` }</small> }</CardHead>
                <UsageRings narrow usage={ usage } />
            </> }
            { system && <ServerPart open_disk={ see_disk ? () => pop.leave_for( { disk: true } ) : null } system={ system } /> }
        </CardBody>
    </Card>

}

/** Shared pointer/keyboard/outside-click controller; the usage line and the pill open the same card. */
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
    // Whoever opened it gets the focus back
    const open_now = event => {
        anchor.current = event.currentTarget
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
    const leave_for = ui => {
        // Focus the trigger so the dialog captures it as previous_focus, then re-arm
        // suppress_focus so closing the dialog returns focus without reopening the popover
        suppress_focus.current = true
        anchor.current?.focus()
        suppress_focus.current = true
        close_now()
        set_ui( ui )
    }
    const on_focus = event => {
        if( suppress_focus.current ) {
            suppress_focus.current = false
            return
        }
        if( event.target.matches( `:focus-visible` ) ) open_now( event )
    }
    const on_blur = event => {
        const next = event.relatedTarget
        if( next && next.closest?.( `[data-status-trigger], [data-server-load-popover]` ) ) return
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
            if( event.target.closest?.( `[data-status-trigger], [data-server-load-popover]` ) ) return
            close_now()
        }
        document.addEventListener( `keydown`, on_key, true )
        document.addEventListener( `pointerdown`, on_outside )
        return () => {
            document.removeEventListener( `keydown`, on_key, true )
            document.removeEventListener( `pointerdown`, on_outside )
        }
    }, [ open ] )

    // `ui`: what a click opens. Touch has no pointing, so a tap opens the card and the card leads on
    const trigger = ui => ( {
        'aria-controls': open ? popover_id : undefined,
        'aria-expanded': open,
        'aria-haspopup': `dialog`,
        'data-status-trigger': true,
        onBlur: on_blur,
        onClick: event => {
            anchor.current = event.currentTarget
            if( !is_touch() ) return leave_for( ui )
            cancel_close()
            set_open( value => !value )
        },
        onFocus: on_focus,
        onPointerEnter: event => event.pointerType !== `touch` && open_now( event ),
        onPointerLeave: event => event.pointerType !== `touch` && schedule_close(),
    } )

    return { open, popover_id, cancel_close, schedule_close, leave_for, on_blur, trigger }
}

const SYSTEM = { settings: `system` }
const DISK = { disk: true }

/** Quiet `OK` while calm; amber or coral with the tightest metric (`CPU 94%`, `Disk 89%`) when loaded. */
function LoadPill( { summary, pop, see_disk } ) {

    const { loaded, level, tightest } = summary
    const to_disk = loaded && tightest.key === `disk` && see_disk
    const hint = is_touch() ? `tap for details` : `hover for details or click for ${ to_disk ? `what is using it` : `System settings` }`

    return <Pill
        $level={ level }
        aria-label={ loaded ? `Server load ${ tightest.label } ${ format_percent( tightest.percent ) } (${ level }); ${ hint }` : `Server load OK; ${ hint }` }
        data-level={ level }
        data-server-load
        type="button"
        { ...pop.trigger( to_disk ? DISK : SYSTEM ) }
    >
        <PillGlyph level={ level } />
        <span>{ loaded ? `${ tightest.label } ${ Math.round( tightest.percent ) }%` : `OK` }</span>
    </Pill>

}

const use_summary = system => {
    const stale = use_clock( at => is_system_stale( system, at ) )
    return server_load_summary( system, stale ? Infinity : 0 )
}

/**
 * Expanded sidebar's foot: the tightest account limit, the server load pill and the
 * given buttons. Pointing at either of the first two opens one card about both.
 */
export function StatusFooter( { children } ) {

    const { system } = use_model()
    const summary = use_summary( system )
    const see_disk = use_store( can_see_disk )
    const pop = use_popover()

    return <>
        <UsageFooter trigger={ pop.trigger( SYSTEM ) } />
        <FootTools>
            { summary && <LoadPill pop={ pop } see_disk={ see_disk } summary={ summary } /> }
            { /* Right after what opens it: Tab goes from the pill into the card */ }
            { pop.open && <StatusCard pop={ pop } system={ summary && system } /> }
            { children }
        </FootTools>
    </>

}

/** Mounted only while loaded in the collapsed rail so calming down clears popover state and listeners. */
function LoadRailView( { system, summary } ) {

    const pop = use_popover()
    const see_disk = use_store( can_see_disk )
    const { level, tightest } = summary
    const to_disk = tightest.key === `disk` && see_disk
    const hint = is_touch() ? `tap for details` : `hover for details or click for ${ to_disk ? `what is using it` : `System settings` }`

    return <>
        <RailButton
            $level={ level }
            aria-label={ `Server load ${ tightest.label } ${ format_percent( tightest.percent ) } (${ level }); ${ hint }` }
            data-level={ level }
            data-server-load-rail
            type="button"
            { ...pop.trigger( to_disk ? DISK : SYSTEM ) }
        >
            { [ `cpu`, `memory`, `disk` ].map( key => {
                const percent = system[ key ]?.percent ?? 0
                return <RailTrack $level={ system_metric_level( key, percent ) } $percent={ percent } aria-hidden="true" key={ key }><i /></RailTrack>
            } ) }
        </RailButton>
        { pop.open && <StatusCard pop={ pop } rail system={ system } /> }
    </>

}

/**
 * Collapsed 64px rail indicator: hidden while calm (auto-hide); renders three
 * vertical micro-bars (CPU · RAM · Disk) above the Settings gear when loaded.
 */
export function StatusRail() {
    const { system } = use_model()
    const summary = use_summary( system )
    return summary?.loaded ? <LoadRailView summary={ summary } system={ system } /> : null
}
