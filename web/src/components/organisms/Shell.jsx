import { useEffect, useLayoutEffect, useRef } from 'react'
import { Link, NavLink, useLocation, useMatch } from 'react-router-dom'
import { ChartColumn, ChevronLeft, ChevronRight, CloudOff, LayoutDashboard, MessagesSquare, RefreshCw, Settings as Gear, SquarePen } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { Count } from '../atoms/Badge.jsx'
import { SearchButton, SearchField, use_search_open } from '../molecules/SidebarSearch.jsx'
import { StatusFooter, StatusRail } from '../molecules/StatusFooter.jsx'
import { Overlays } from './Overlays.jsx'
import { RepoSpotlight } from '../atoms/RepoColor.jsx'
import { SectionRail } from './SectionRail.jsx'
import { ThreadList } from './ThreadList.jsx'
import { later } from '../../later.jsx'
import { needs_count, select_model } from '../../modules/triage.js'
import { is_system_stale, server_load_summary } from '../../modules/usage.js'
import { get_state, patch_prefs, select_prefs, set_ui, use_store } from '../../modules/store.js'
import { use_clock } from '../../hooks/use_clock.js'
import { use_desktop } from '../../hooks/use_media.js'
import { use_keyboard_fit } from '../../hooks/use_keyboard_fit.js'
import { use_app_signals, use_shortcuts, use_snooze_wake } from '../../hooks/use_shell.js'

const Settings = later( `settings`, `Settings` )
const SettingsWhenOpen = ( { menu } ) => use_store( state => Boolean( state.ui.settings ) ) && <Settings { ...menu } />

// ── Desktop ─────────────────────────────────────────────────────────

// Enlarged text grows the sidebar too: 40vw keeps the page the bigger half on a tablet
const Desktop = styled.div`
    display: grid;
    grid-template-columns: ${ ( { $rail } ) => $rail ? `4rem` : `clamp(min(18rem, 40vw), 26vw, 23rem)` } minmax(0, 1fr);
    height: 100dvh;
    transition: grid-template-columns 280ms ease;
`

const Sidebar = styled.aside`
    background: var(--sidebar);
    position: relative;
    /* Above Main (and its sticky thread header) so the collapse handle can straddle the border */
    z-index: 3;
    border-right: 1px solid var(--line);
    display: grid;
    /* Never auto: the longest thread title would set the width and spill over the page */
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto minmax(0, 1fr) auto;
    min-height: 0;
    --surface-sidebar: var(--sidebar);
`

// Collapse handle straddling the sidebar's border: always findable, loud on hover
const Edge = styled.button`
    align-items: center;
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 999px;
    color: var(--muted);
    cursor: pointer;
    display: flex;
    height: 1.5rem;
    justify-content: center;
    opacity: 0.7;
    padding: 0;
    position: absolute;
    right: -0.75rem;
    top: 4.25rem;
    transition: opacity 160ms ease, color 160ms ease, box-shadow 160ms ease;
    width: 1.5rem;
    z-index: 4;

    &:hover, &:focus-visible { box-shadow: 0 2px 8px rgb(0 0 0 / 12%); color: var(--primary); opacity: 1; }
    svg { height: 0.875rem; width: 0.875rem; }
`

// One header row: logo (Board, with the needs count) · search · new. Search replaces the logo while open
const SideTop = styled.div`
    align-items: center;
    display: flex;
    flex-direction: ${ ( { $rail } ) => $rail ? `column` : `row` };
    gap: 0.25rem;
    min-height: 3.5rem;
    padding: 0.5rem 0.75rem;
`

// Bottom-left: usage meter, server load pill, and the settings gear (0.5rem keeps Button::before hit areas apart)
const SideFoot = styled.div`
    align-items: center;
    border-top: 1px solid var(--line);
    display: flex;
    flex-direction: ${ ( { $rail } ) => $rail ? `column` : `row` };
    /* Busy server or enlarged text: the usage line takes the bottom row, so the pill stays next to its popover */
    flex-wrap: ${ ( { $rail } ) => $rail ? `nowrap` : `wrap-reverse` };
    gap: 0.5rem;
    justify-content: ${ ( { $rail } ) => $rail ? `center` : `flex-end` };
    padding: 0.375rem 0.5rem;
    position: relative;
`

// Phone header: quiet dot on the gear only when server load is warm or hot
const GearWrap = styled.span`
    display: inline-flex;
    position: relative;
`

// Usage statistics, beside the gear. On its page: brand color and a line under the icon
const UsageButton = styled( Button )`
    &[aria-current='page'] { color: var(--primary); }
    &[aria-current='page']::after { background: var(--primary); border-radius: 2px; bottom: 0; content: ''; height: 2px; left: 0.5rem; position: absolute; right: 0.5rem; }
`

const LoadDot = styled.span`
    background: ${ ( { $level } ) => $level === `critical` ? `var(--critical-text)` : `var(--warning-text)` };
    border: 1.5px solid var(--background);
    border-radius: 50%;
    height: 0.5rem;
    pointer-events: none;
    position: absolute;
    right: 0.375rem;
    top: 0.375rem;
    width: 0.5rem;
`

const Brand = styled( Link )`
    align-items: center;
    border-radius: 0.5rem;
    color: var(--text);
    display: inline-flex;
    font-family: 'Montserrat', system-ui, sans-serif;
    font-size: 1.0625rem;
    gap: 0.5rem;
    margin-right: auto;
    min-height: 2.5rem;
    min-width: 0;
    text-decoration: none;

    img { flex-shrink: 0; height: 1.5rem; width: 1.5rem; }
    > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    ${ Count } { flex-shrink: 0; margin-left: -0.125rem; overflow: visible; }
`

// Who is signed in, muted beside the brand (once there is more than one person)
const Who = styled.span`
    color: var(--muted);
    /* Yields before the brand does */
    flex-shrink: 9999;
    font-family: 'Nunito Variable', system-ui, sans-serif;
    font-size: 0.8125rem;
    font-weight: 600;
    max-width: 8rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
`

/** The signed-in person's name: always for a colleague, for the admin once colleagues exist. */
const use_who = () => use_store( state => state.me?.multi && ( !state.me.admin || state.users.length ) ? state.me.name || `Admin` : null )

// Positioned, so the rows' visually hidden labels scroll in here instead of stretching the document
const SideScroll = styled.div`
    min-height: 0;
    overflow-y: auto;
    padding: 0 0.5rem;
    position: relative;
`

const Main = styled.main`
    min-height: 0;
    min-width: 0;
    overflow-y: ${ ( { $thread } ) => $thread ? `hidden` : `auto` };
    position: relative;
`

const Stale = styled.div`
    align-items: center;
    background: color-mix(in srgb, var(--warning) 18%, var(--background));
    color: var(--warning-text);
    display: flex;
    font-size: 0.8125rem;
    font-weight: 600;
    gap: 0.5rem;
    justify-content: center;
    padding: 0.25rem 1rem;

    svg { height: 0.875rem; width: 0.875rem; }
`

// ── Phone ───────────────────────────────────────────────────────────

const Phone = styled.div`
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto auto minmax(0, 1fr) auto;
    /* In a thread with the iOS keyboard up: the visible part only (use_keyboard_fit) */
    height: var(--screen, 100dvh);
    position: relative;
    top: var(--pan, 0px);
    --tab-height: ${ ( { $tabs } ) => $tabs ? `3.5rem` : `0px` };
`

const TopBar = styled.header`
    align-items: center;
    background: color-mix(in srgb, var(--background) 92%, transparent);
    backdrop-filter: blur(8px);
    display: flex;
    gap: 0.5rem;
    justify-content: space-between;
    min-height: 3.25rem;
    padding: env(safe-area-inset-top) 0.75rem 0 1rem;
`

const Tabs = styled.nav`
    background: var(--surface);
    border-top: 1px solid var(--line);
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    padding-bottom: env(safe-area-inset-bottom);

    a, button {
        align-items: center;
        background: none;
        border: 0;
        color: var(--muted);
        cursor: pointer;
        display: flex;
        height: 3.5rem;
        justify-content: center;
        position: relative;
    }
    /* Active: icon in brand color plus a 3px line on the top edge, no filled pill */
    a[aria-current='page'] { color: var(--primary); }
    a[aria-current='page']::before { background: var(--primary); content: ''; height: 3px; left: 0; position: absolute; right: 0; top: -1px; }
    svg { height: 1.375rem; width: 1.375rem; }
    ${ Count } { left: calc(50% + 0.375rem); position: absolute; top: 0.5rem; }
`

// An artifact in its own tab: the whole window, clear of the notch and home bar
const Solo = styled.main`
    display: flex;
    flex-direction: column;
    height: 100dvh;
    padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);
`

const PhoneMain = styled.main`
    min-height: 0;
    overflow-y: ${ ( { $thread } ) => $thread ? `hidden` : `auto` };
    position: relative;
`

// A phone waking up is back within a second or so: no word about it. Then a hint, and only a real outage is Offline
const SAY_RECONNECTING_MS = 1_500
const SAY_OFFLINE_MS = 6_000
const connection_words = ( stale_since, at ) => {
    // A page that wakes up draws before it reconnects: not a word from its time in the pocket
    if( !stale_since || document.visibilityState !== `visible` || at - stale_since < SAY_RECONNECTING_MS ) return ``
    return at - stale_since < SAY_OFFLINE_MS ? `Reconnecting…` : `Offline: showing the last snapshot`
}

/** Offline / reconnecting marker over a stale snapshot. */
function StaleBar() {
    const stale_since = use_store( state => state.stale ? state.stale_since : 0 )
    const stale = use_clock( at => connection_words( stale_since, at ) )
    const outbox = use_store( state => state.outbox.filter( entry => !entry.sending ).length )
    // Always a grid child, so the shell rows never shift
    if( !stale && !outbox ) return <div role="status" />
    return <Stale role="status">
        { stale.startsWith( `Offline` ) ? <CloudOff aria-hidden="true" strokeWidth={ 1.5 } /> : <RefreshCw aria-hidden="true" strokeWidth={ 1.5 } /> }
        { stale }{ stale && outbox ? ` · ` : `` }{ outbox ? `${ outbox } ${ outbox === 1 ? `send` : `sends` } waiting to retry` : `` }
    </Stale>
}

/** Phone settings gear with optional warm/hot host load dot (isolated from Shell re-renders). */
function PhoneGear( { open_settings } ) {
    const system = use_store( state => state.snapshot?.system || null )
    const system_stale = use_clock( at => is_system_stale( system, at ) )
    const server_load = server_load_summary( system, system_stale ? Infinity : 0 )
    const phone_alert = server_load?.loaded
        ? `Server load ${ server_load.level }: ${ server_load.tightest.label } ${ Math.round( server_load.tightest.percent ) }%`
        : null
    return <GearWrap>
        <Button $bare $icon aria-describedby={ phone_alert ? `phone-load-status` : undefined } aria-label="Settings" onClick={ open_settings } title={ phone_alert ? `Settings · ${ phone_alert }` : `Settings` } type="button"><Gear aria-hidden="true" strokeWidth={ 1.5 } /></Button>
        { phone_alert && <>
            <LoadDot $level={ server_load.level } aria-hidden="true" data-phone-load-dot />
            <span className="visually-hidden" id="phone-load-status">{ phone_alert }</span>
        </> }
    </GearWrap>
}

/**
 * The app shell. Desktop: sidebar (one header row: logo · search · new; then
 * triage + threads; a footer with usage and the settings gear), collapsible
 * to a rail of section icons, beside the routed view. The logo leads to the
 * Board (home) and carries the needs count. Phone: top bar with the gear,
 * routed view, and bottom icon tabs (Board · Threads · New), hidden inside
 * a thread. An artifact in its own tab gets no chrome at all. Settings open as one modal from either gear.
 * @param {Object} props
 * @param {Object} props.menu - Props for Settings (reading, install, logout, …)
 */
export function Shell( { menu, children } ) {

    const artifact_id = useMatch( `/artifact/:artifact_id` )?.params.artifact_id
    const artifact_title = use_store( state => artifact_id ? select_model( state ).artifacts.find( ( { id } ) => id === artifact_id )?.title : null )

    use_app_signals( artifact_title )
    use_shortcuts()
    use_snooze_wake()

    const desktop = use_desktop()
    // Narrow primitive selectors keep Shell from re-rendering on every snapshot tick
    const rail = use_store( state => select_prefs( state ).view.rail )
    const needs = use_store( state => needs_count( select_model( state ) ) )
    const search_open = use_search_open()
    const who = use_who()
    const who_label = who && <Who data-who title={ `Signed in as ${ who }` }>{ who }</Who>
    const thread_match = useMatch( `/t/:thread_id` )
    use_keyboard_fit( !desktop && Boolean( thread_match ) )
    const threads_tab = Boolean( useMatch( `/threads` ) )
    const new_thread = prefill => set_ui( { sheet: prefill || {} } )
    const open_settings = () => set_ui( { settings: `appearance` } )
    const gear = <Button $bare $icon aria-label="Settings" onClick={ open_settings } title="Settings" type="button"><Gear aria-hidden="true" strokeWidth={ 1.5 } /></Button>
    const usage_link = <UsageButton $bare $icon aria-label="Usage statistics" as={ NavLink } title="Usage statistics" to="/usage"><ChartColumn aria-hidden="true" strokeWidth={ 1.5 } /></UsageButton>
    const new_button = <Button $bare $icon aria-label="New thread (c)" onClick={ () => new_thread() } title="New thread (c)" type="button"><SquarePen aria-hidden="true" strokeWidth={ 1.5 } /></Button>

    // Phone pages share one scroller: each opens at its top (the Board has its own, new on every visit)
    const phone_main = useRef( null )
    const { pathname } = useLocation()
    useLayoutEffect( () => {
        if( phone_main.current ) phone_main.current.scrollTop = 0
    }, [ pathname ] )

    // Only the edge handle folds or unfolds the sidebar
    const toggle_rail = () => {
        const { view } = select_prefs( get_state() )
        patch_prefs( { view: { ...view, rail: !view.rail } } )
    }

    // A filter nobody can see must not keep narrowing the rail's flyouts, however the rail was entered
    const rail_showing = desktop && rail
    useEffect( () => {
        if( rail_showing ) set_ui( { search: false, query: `` } )
    }, [ rail_showing ] )

    // Overlays stay: Submit, Delete and Make public confirm through them
    if( artifact_id ) return <>
        <Solo>
            <StaleBar />
            { children }
        </Solo>
        <Overlays />
    </>

    // Settings and Overlays sit beside every layout, at the same place: turning a phone (or resizing across
    // the breakpoint) swaps the layout but keeps an open sheet and what was typed in it
    if( desktop ) return <><Desktop $rail={ rail }>
        <Sidebar aria-label="Threads" data-sidebar>
            <Edge aria-expanded={ !rail } aria-label={ rail ? `Expand sidebar` : `Collapse sidebar` } onClick={ toggle_rail } title={ rail ? `Expand sidebar` : `Collapse sidebar` } type="button">
                { rail ? <ChevronRight aria-hidden="true" strokeWidth={ 2 } /> : <ChevronLeft aria-hidden="true" strokeWidth={ 2 } /> }
            </Edge>
            <SideTop $rail={ rail }>
                { rail
                    ? <Brand aria-label={ needs ? `Board, ${ needs } need you` : `Board` } title="Board" to="/"><img alt="" src="/icon.svg" /></Brand>
                    : search_open
                        ? <SearchField />
                        : <>
                            <Brand aria-label={ [ `Babysit board`, needs && `${ needs } need you`, who && `signed in as ${ who }` ].filter( Boolean ).join( `, ` ) } title="Board" to="/"><img alt="" src="/icon.svg" /><span>Babysit</span>{ needs > 0 && <Count>{ needs }</Count> }{ who_label }</Brand>
                            <SearchButton />
                        </> }
                { new_button }
            </SideTop>
            <SideScroll data-list-scroll="">
                { rail ? <SectionRail /> : <ThreadList new_thread={ new_thread } /> }
            </SideScroll>
            <SideFoot $rail={ rail }>
                { rail
                    ? <><StatusRail />{ usage_link }{ gear }</>
                    : <StatusFooter>{ usage_link }{ gear }</StatusFooter> }
            </SideFoot>
        </Sidebar>
        <Main $thread={ Boolean( thread_match ) }>
            { /* Definite height on every route: the board fills it, the thread view scrolls inside it */ }
            <div style={ { display: `grid`, gridTemplateColumns: `minmax(0, 1fr)`, gridTemplateRows: `auto minmax(0, 1fr)`, height: `100%`, minHeight: 0 } }>
                <StaleBar />
                { children }
            </div>
        </Main>
    </Desktop><RepoSpotlight /><SettingsWhenOpen menu={ menu } /><Overlays /></>

    // Phone: a chat-app stack; inside a thread the thread header replaces the top bar and tabs
    const in_thread = Boolean( thread_match )

    return <><Phone $tabs={ !in_thread }>
        { in_thread ? <div /> : <TopBar>
            { /* Threads tab: search sits beside the gear and replaces the brand while open */ }
            { threads_tab && search_open ? <SearchField /> : <Brand aria-label={ who ? `Babysit, signed in as ${ who }` : `Babysit` } to="/"><img alt="" src="/icon.svg" /><span>Babysit</span>{ who_label }</Brand> }
            <span style={ { display: `flex`, gap: `0.5rem` } }>{ threads_tab && !search_open && <SearchButton /> }{ usage_link }<PhoneGear open_settings={ open_settings } /></span>
        </TopBar> }
        <StaleBar />
        <PhoneMain $thread={ in_thread } ref={ phone_main }>{ children }</PhoneMain>
        { in_thread ? <div /> : <Tabs aria-label="Main">
            <NavLink aria-label="Board" end to="/"><LayoutDashboard aria-hidden="true" strokeWidth={ 1.5 } />{ needs > 0 && <Count>{ needs }</Count> }</NavLink>
            <NavLink aria-label="Threads" to="/threads"><MessagesSquare aria-hidden="true" strokeWidth={ 1.5 } /></NavLink>
            <button aria-label="New thread" onClick={ () => new_thread() } type="button"><SquarePen aria-hidden="true" strokeWidth={ 1.5 } /></button>
        </Tabs> }
    </Phone><RepoSpotlight /><SettingsWhenOpen menu={ menu } /><Overlays /></>

}
