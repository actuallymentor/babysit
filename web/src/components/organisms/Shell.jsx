import { Link, NavLink, useMatch } from 'react-router-dom'
import { ChevronLeft, ChevronRight, CloudOff, Inbox, ListOrdered, MessageCircleQuestion, MessagesSquare, RefreshCw, SquarePen } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { Count } from '../atoms/Badge.jsx'
import { StatusGlyph } from '../atoms/StatusGlyph.jsx'
import { AppMenu } from '../molecules/AppMenu.jsx'
import { Overlays } from './Overlays.jsx'
import { ThreadList } from './ThreadList.jsx'
import { glyph_state, use_model } from '../../modules/triage.js'
import { patch_prefs, set_ui, use_store } from '../../modules/store.js'
import { use_desktop } from '../../hooks/use_media.js'
import { use_app_signals, use_shortcuts } from '../../hooks/use_shell.js'

// ── Desktop ─────────────────────────────────────────────────────────

const Desktop = styled.div`
    display: grid;
    grid-template-columns: ${ ( { $rail } ) => $rail ? `4rem` : `clamp(18rem, 26vw, 23rem)` } minmax(0, 1fr);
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
    grid-template-rows: auto minmax(0, 1fr);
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

const SideTop = styled.div`
    display: grid;
    gap: 0.5rem;
    padding: 0.75rem 0.75rem 0.5rem;

    > div { align-items: center; display: flex; gap: 0.25rem; justify-content: space-between; }
`

const Brand = styled( Link )`
    align-items: center;
    border-radius: 0.5rem;
    color: var(--text);
    display: inline-flex;
    font-family: 'Montserrat Variable', system-ui, sans-serif;
    font-size: 1.0625rem;
    gap: 0.5rem;
    margin-right: auto;
    min-height: 2.5rem;
    text-decoration: none;

    img { height: 1.5rem; width: 1.5rem; }
`

// Labelled views (icon + text, active underline); the rail keeps icons only
const Nav = styled.nav`
    align-items: center;
    display: flex;
    flex-direction: ${ ( { $rail } ) => $rail ? `column` : `row` };
    gap: 0.125rem;

    a {
        align-items: center;
        border-radius: 0.5rem;
        color: var(--muted);
        display: inline-flex;
        font-size: 0.875rem;
        font-weight: 600;
        gap: 0.375rem;
        height: 2.25rem;
        justify-content: center;
        padding: 0 ${ ( { $rail } ) => $rail ? `0` : `0.625rem` };
        position: relative;
        text-decoration: none;
        transition: background 160ms ease, color 160ms ease;
        width: ${ ( { $rail } ) => $rail ? `2.5rem` : `auto` };
    }
    a:hover { background: var(--hover); color: var(--text); }
    a[aria-current='page'] { color: var(--primary); }
    a[aria-current='page']::after { background: var(--primary); border-radius: 2px; bottom: 0; content: ''; height: 2px; left: 0.625rem; position: absolute; right: 0.625rem; }
    svg { flex-shrink: 0; height: 1.125rem; width: 1.125rem; }
    ${ Count } { ${ ( { $rail } ) => $rail ? `position: absolute; right: -0.125rem; top: 0;` : `` } }
`

const SideScroll = styled.div`
    min-height: 0;
    overflow-y: auto;
    padding: 0 0.5rem;
`

const Rail = styled.ul`
    align-items: center;
    display: grid;
    gap: 0.25rem;
    justify-items: center;
    list-style: none;
    margin: 0;
    padding: 0.5rem 0;

    a { border-radius: 999px; display: inline-flex; padding: 0.25rem; }
    a[aria-current='page'] { box-shadow: 0 0 0 2px var(--accent); }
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
    grid-template-rows: auto auto minmax(0, 1fr) auto;
    height: 100dvh;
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
    grid-template-columns: repeat(4, minmax(0, 1fr));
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

const PhoneMain = styled.main`
    min-height: 0;
    overflow-y: ${ ( { $thread } ) => $thread ? `hidden` : `auto` };
`

/** Offline / reconnecting marker over a stale snapshot. */
function StaleBar() {
    const stale = use_store( state => state.stale )
    const outbox = use_store( state => state.outbox.length )
    // Always a grid child, so the shell rows never shift
    if( !stale && !outbox ) return <div role="status" />
    return <Stale role="status">
        { stale ? <CloudOff aria-hidden="true" strokeWidth={ 1.5 } /> : <RefreshCw aria-hidden="true" strokeWidth={ 1.5 } /> }
        { stale ? `Offline: showing the last snapshot` : `` }{ stale && outbox ? ` · ` : `` }{ outbox ? `${ outbox } ${ outbox === 1 ? `send` : `sends` } waiting to retry` : `` }
    </Stale>
}

/**
 * The app shell. Desktop: sidebar (logo · New · menu, labelled views, then
 * triage + threads; collapsible to an icon rail) beside the routed view. Home
 * is the status board, so the board has no separate nav entry. Phone: top bar with the menu, routed view, and
 * bottom icon tabs (Inbox · Threads · New · Asks), hidden inside a thread.
 * @param {Object} props
 * @param {Object} props.menu - Props for AppMenu (reading, install, logout, …)
 */
export function Shell( { menu, has_update, update, children } ) {

    use_app_signals()
    use_shortcuts()

    const desktop = use_desktop()
    const model = use_model()
    const thread_match = useMatch( `/t/:thread_id` )
    const rail = model.prefs.view.rail
    const needs = model.needs.length
    const open_asks = model.asks.filter( ask => ask.status === `open` ).length
    const new_thread = prefill => set_ui( { sheet: prefill || {} } )
    const update_button = has_update && <Button onClick={ update } type="button"><RefreshCw aria-hidden="true" strokeWidth={ 1.5 } />Update</Button>

    const toggle_rail = () => patch_prefs( { view: { ...model.prefs.view, rail: !rail } } )

    if( desktop ) return <Desktop $rail={ rail }>
        <Sidebar aria-label="Threads">
            <Edge aria-expanded={ !rail } aria-label={ rail ? `Expand sidebar` : `Collapse sidebar` } onClick={ toggle_rail } title={ rail ? `Expand sidebar` : `Collapse sidebar` } type="button">
                { rail ? <ChevronRight aria-hidden="true" strokeWidth={ 2 } /> : <ChevronLeft aria-hidden="true" strokeWidth={ 2 } /> }
            </Edge>
            <SideTop>
                <div style={ rail ? { flexDirection: `column` } : undefined }>
                    { !rail && <Brand to="/"><img alt="" src="/icon.svg" />Babysit</Brand> }
                    { !rail && update_button }
                    <Button $bare $icon aria-label="New thread (n)" onClick={ () => new_thread() } title="New thread (n)" type="button"><SquarePen aria-hidden="true" strokeWidth={ 1.5 } /></Button>
                    <AppMenu { ...menu } />
                </div>
                <Nav $rail={ rail } aria-label="Views">
                    <NavLink aria-label={ rail ? `Inbox` : undefined } end title={ rail ? `Inbox` : undefined } to="/"><Inbox aria-hidden="true" strokeWidth={ 1.5 } />{ !rail && `Inbox` }{ needs > 0 && <Count>{ needs }</Count> }</NavLink>
                    <NavLink aria-label={ rail ? `Asks` : undefined } title={ rail ? `Asks` : undefined } to="/asks"><MessageCircleQuestion aria-hidden="true" strokeWidth={ 1.5 } />{ !rail && `Asks` }{ open_asks > 0 && <Count>{ open_asks }</Count> }</NavLink>
                    <NavLink aria-label={ rail ? `Outbox` : undefined } title={ rail ? `Outbox` : undefined } to="/outbox"><ListOrdered aria-hidden="true" strokeWidth={ 1.5 } />{ !rail && `Outbox` }</NavLink>
                </Nav>
            </SideTop>
            <SideScroll>
                { rail
                    ? <Rail aria-label="Threads">{ [ ...model.needs, ...model.active.filter( row => !row.needs ) ].map( row => <li key={ row.thread_id }>
                        <NavLink aria-label={ row.name } data-thread={ row.thread_id } title={ row.name } to={ `/t/${ row.thread_id }` }><StatusGlyph state={ glyph_state( row ) } /></NavLink>
                    </li> ) }</Rail>
                    : <ThreadList new_thread={ new_thread } /> }
            </SideScroll>
        </Sidebar>
        <Main $thread={ Boolean( thread_match ) }>
            <div style={ { display: `grid`, gridTemplateRows: `auto minmax(0, 1fr)`, height: thread_match ? `100%` : `auto`, minHeight: thread_match ? 0 : `100%` } }>
                <StaleBar />
                { children }
            </div>
        </Main>
        <Overlays />
    </Desktop>

    // Phone: a chat-app stack; inside a thread the thread header replaces the top bar and tabs
    const in_thread = Boolean( thread_match )

    return <Phone $tabs={ !in_thread }>
        { in_thread ? <div /> : <TopBar>
            <Brand to="/"><img alt="" src="/icon.svg" />Babysit</Brand>
            { update_button }
            <AppMenu { ...menu } />
        </TopBar> }
        <StaleBar />
        <PhoneMain $thread={ in_thread }>{ children }</PhoneMain>
        { in_thread ? <div /> : <Tabs aria-label="Main">
            <NavLink aria-label="Inbox" end to="/"><Inbox aria-hidden="true" strokeWidth={ 1.5 } />{ needs > 0 && <Count>{ needs }</Count> }</NavLink>
            <NavLink aria-label="Threads" to="/threads"><MessagesSquare aria-hidden="true" strokeWidth={ 1.5 } /></NavLink>
            <button aria-label="New thread" onClick={ () => new_thread() } type="button"><SquarePen aria-hidden="true" strokeWidth={ 1.5 } /></button>
            <NavLink aria-label="Asks" to="/asks"><MessageCircleQuestion aria-hidden="true" strokeWidth={ 1.5 } />{ open_asks > 0 && <Count>{ open_asks }</Count> }</NavLink>
        </Tabs> }
        <Overlays />
    </Phone>

}
