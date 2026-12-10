import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { Bot, Check, ChevronDown, FolderGit2, Pencil, Rocket, Search, Sparkles, X, Zap } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { Meter } from '../atoms/Meter.jsx'
import { Notice } from '../atoms/Notice.jsx'
import { Segmented } from '../atoms/Segmented.jsx'
import { Sheet } from '../atoms/Sheet.jsx'
import { Switch } from '../atoms/Switch.jsx'
import { use_menu_keys } from '../molecules/Popover.jsx'
import { MAX_REQUEST_BYTES, MAX_TEXT_BYTES, UNSAFE_TEXT, host_op } from '../../modules/data.js'
import { launch, patch_prefs, set_ui, toast } from '../../modules/store.js'
import { use_model } from '../../modules/triage.js'
import { AGENT_NAMES, ago, prompt_hint, shortcut_hint } from '../../modules/format.js'

const Field = styled.div`
    display: grid;
    gap: 0.375rem;
    /* One column that never grows past the sheet: long repo names truncate inside it */
    grid-template-columns: minmax(0, 1fr);

    > label, > span { font-size: 0.875rem; font-weight: 600; }
    input[type='text'], textarea {
        border: 1px solid var(--border);
        border-radius: 0.5rem;
        font: inherit;
        min-height: 2.5rem;
        padding: 0.5rem 0.75rem;
        width: 100%;
    }
    textarea { line-height: 1.5; min-height: 8.5rem; resize: vertical; }
    input:focus, textarea:focus { border-color: var(--accent); box-shadow: 0 0 0 5px var(--halo); outline: 2px solid transparent; }
`

// Closed: a search field (or the picked repo as a chip). Open: the list floats below it.
const Combo = styled.div`
    position: relative;

    > label {
        align-items: center;
        border: 1px solid var(--border);
        border-radius: 0.5rem;
        display: flex;
        gap: 0.5rem;
        padding: 0 0.75rem;
    }
    > label:focus-within { border-color: var(--accent); box-shadow: 0 0 0 5px var(--halo); }
    > label svg { color: var(--muted); height: 1rem; width: 1rem; }
    > label input { background: transparent; border: 0; color: var(--text); flex: 1; font: inherit; min-height: 2.5rem; min-width: 0; outline: none; }
    > label input:focus-visible { box-shadow: none; }

    ul {
        background: var(--surface);
        border: 1px solid var(--line);
        border-radius: 0.5rem;
        box-shadow: 0 10px 28px rgb(0 0 0 / 14%);
        left: 0;
        list-style: none;
        margin: 0.25rem 0 0;
        max-height: 15rem;
        overflow-y: auto;
        padding: 0.25rem;
        position: absolute;
        right: 0;
        top: 100%;
        z-index: 2;
    }

    /* Phone: the list flows inside the sheet, so it scrolls with it instead of
       spilling under the footer or the soft keyboard */
    @media (max-width: 47.99rem) {
        > label { scroll-margin-top: 4.5rem; }
        ul { box-shadow: none; max-height: min(15rem, var(--visible, 100dvh) * 0.35); position: static; }
    }
    li > small { color: var(--muted); display: block; font-size: 0.75rem; font-weight: 600; letter-spacing: 0.04em; padding: 0.375rem 0.5rem 0.125rem; text-transform: uppercase; }
    li button { align-items: center; background: none; border: 0; border-radius: 0.375rem; color: var(--text); cursor: pointer; display: grid; gap: 0 0.5rem; grid-template-columns: auto minmax(0, 1fr) auto; min-height: 2.5rem; padding: 0.25rem 0.5rem; text-align: left; width: 100%; }
    li button:hover, li button[data-active='true'] { background: var(--hover); }
    li button svg { color: var(--muted); height: 1rem; width: 1rem; }
    li button span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    li button small { color: var(--muted); font-size: 0.75rem; grid-column: 2; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    li button > svg:last-child { color: var(--primary); grid-row: 1 / 3; grid-column: 3; }
`

// The picked repo: tap the name to change it, × to clear
const Chip = styled.div`
    align-items: center;
    background: var(--soft);
    border: 1px solid var(--line);
    border-radius: 0.5rem;
    display: flex;
    gap: 0.25rem;
    min-height: 2.5rem;
    padding: 0 0.25rem 0 0.75rem;

    > button:first-child {
        align-items: center;
        background: none;
        border: 0;
        color: var(--text);
        cursor: pointer;
        display: flex;
        flex: 1;
        font: inherit;
        gap: 0.5rem;
        min-height: 2.5rem;
        min-width: 0;
        padding: 0;
        text-align: left;
    }
    > button:first-child svg { color: var(--primary); flex-shrink: 0; height: 1rem; width: 1rem; }
    /* A long name truncates instead of widening the sheet; the path only takes leftover room */
    > button:first-child span { flex: 0 1 auto; font-weight: 600; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    > button:first-child small { color: var(--muted); flex: 1 1 0; font-size: 0.8125rem; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
`

// ▾ menus: inline lists (portals would land behind the modal <dialog>)
const MenuBox = styled.div`
    flex-shrink: 0;
    position: relative;

    > [role='menu'] {
        background: var(--surface);
        border: 1px solid var(--line);
        border-radius: 0.5rem;
        box-shadow: 0 10px 28px rgb(0 0 0 / 14%);
        display: grid;
        /* One shrinkable column: long rows ellipsize instead of widening the list */
        grid-template-columns: minmax(0, 1fr);
        max-width: min(24rem, calc(100vw - 4rem));
        width: max-content;
        min-width: 13rem;
        padding: 0.25rem;
        position: absolute;
        ${ ( { $align } ) => $align === `left` ? `left: 0;` : `right: 0;` }
        /* Menus in the message bar open upward: below them the sheet ends at the sticky footer */
        ${ ( { $up } ) => $up ? `bottom: calc(100% + 0.25rem); max-height: 16rem; overflow-y: auto;` : `top: calc(100% + 0.25rem);` }
        z-index: 2;
    }
    /* Focusable (tabIndex -1): a click on the scrollbar or padding keeps focus inside the menu */
    > [role='menu']:focus { outline: none; }
    > [role='menu'] button { align-items: center; background: none; border: 0; border-radius: 0.375rem; color: var(--text); cursor: pointer; display: flex; font: inherit; gap: 0.5rem; min-height: 2.5rem; padding: 0 0.5rem; text-align: left; white-space: nowrap; }
    > [role='menu'] button:hover, > [role='menu'] button:focus-visible { background: var(--hover); outline: none; }
    > [role='menu'] button svg { color: var(--muted); flex-shrink: 0; height: 1rem; width: 1rem; }
    /* Long names (80 chars) truncate; the hint gives way first */
    > [role='menu'] button span { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    /* The hint only takes what the name leaves */
    > [role='menu'] button small { flex: 1 1 0; min-width: 0; text-align: right; }
    > [role='menu'] button[aria-checked='true'] svg { color: var(--primary); }
    > [role='menu'] button small { color: var(--muted); font-size: 0.75rem; margin-left: auto; overflow: hidden; padding-left: 0.75rem; text-overflow: ellipsis; }
    > [role='menu'] hr { border: 0; border-top: 1px solid var(--line); margin: 0.25rem 0; }
    /* Forced colours drop the hover background: keep a visible focus ring */
    @media (forced-colors: active) { > [role='menu'] button:focus-visible { outline: 2px solid Highlight; } }
`

// First message as a composer: the text, then a bar with prompts (left) and agent (right)
const MessageBox = styled.div`
    border: 1px solid var(--border);
    border-radius: 0.5rem;
    display: grid;
    /* One shrinkable column: a long prompt name truncates in its pill, never widens the sheet */
    grid-template-columns: minmax(0, 1fr);

    &:focus-within { border-color: var(--accent); box-shadow: 0 0 0 5px var(--halo); }
    textarea {
        background: transparent;
        border: 0;
        color: var(--text);
        font: inherit;
        line-height: 1.5;
        min-height: 8.5rem;
        outline: none;
        padding: 0.5rem 0.75rem;
        resize: vertical;
        width: 100%;
    }
    /* The box draws the one focus halo */
    textarea:focus-visible { box-shadow: none; }
    > div { align-items: center; display: flex; gap: 0.5rem; padding: 0 0.375rem 0.375rem; }
    /* Agent ▾ sits right, with or without prompts on the left */
    > div > :last-child { margin-left: auto; }
`

// Saved prompt pill: the composer's ⚡ name + ▾, outline, the name gives way first
const Quick = styled.div`
    display: inline-flex;
    min-width: 0;
    /* The list hangs from the whole pill, not the ▾: it stays inside a phone's sheet */
    position: relative;
    > div { position: static; }

    > button { border-radius: 999px 0 0 999px; flex-shrink: 1; max-width: 16rem; min-width: 0; padding-right: 0.625rem; }
    > button > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    > div > button { border-left: 0; border-radius: 0 999px 999px 0; width: 2rem; }
`

// One line saying what will launch; expands in place to every option
const Options = styled.div`
    border: 1px solid var(--line);
    border-radius: 0.5rem;

    > button {
        align-items: center;
        background: none;
        border: 0;
        border-radius: 0.5rem;
        color: var(--text);
        cursor: pointer;
        display: flex;
        font: inherit;
        gap: 0.75rem;
        min-height: 2.75rem;
        padding: 0 0.75rem;
        text-align: left;
        width: 100%;
    }
    > button:hover { background: var(--hover); }
    > button b { font-size: 0.875rem; }
    > button span { color: var(--muted); flex: 1; font-size: 0.875rem; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    > button svg { color: var(--muted); flex-shrink: 0; height: 1rem; transition: transform 160ms ease; width: 1rem; }
    > button[aria-expanded='true'] svg { transform: rotate(180deg); }
    > div { border-top: 1px solid var(--line); display: grid; gap: 1rem; padding: 0.75rem; }
`

const Switches = styled.div`
    display: grid;
    gap: 0 1.5rem;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr));
`

const Accounts = styled.div`
    display: grid;
    gap: 0.375rem;

    button {
        align-items: center;
        background: var(--surface);
        border: 1px solid var(--line);
        border-radius: 0.5rem;
        color: var(--text);
        cursor: pointer;
        display: grid;
        gap: 0.25rem 0.75rem;
        grid-template-columns: minmax(5rem, auto) minmax(3rem, 1fr) auto;
        padding: 0.5rem 0.75rem;
        text-align: left;
    }
    button[aria-checked='true'] { border-color: var(--accent); box-shadow: 0 0 0 3px var(--halo); }
    button small { color: var(--muted); font-size: 0.75rem; font-variant-numeric: tabular-nums; }
`

// DNS presets: label, servers; a 2×2 grid
const DnsChoices = styled.div`
    display: grid;
    gap: 0.375rem;
    grid-template-columns: repeat(2, minmax(0, 1fr));

    button {
        background: var(--surface);
        border: 1px solid var(--line);
        border-radius: 0.5rem;
        color: var(--text);
        cursor: pointer;
        display: grid;
        gap: 0.125rem;
        padding: 0.5rem 0.75rem;
        text-align: left;
    }
    button[aria-checked='true'] { border-color: var(--accent); box-shadow: 0 0 0 3px var(--halo); }
    button small { color: var(--muted); font-size: 0.75rem; font-variant-numeric: tabular-nums; }
`

// Container resolvers (src/docker/dns.js); the first is the default
const DNS = [
    [ `cf-malware`, `CF Malware Blocked`, `1.1.1.2, 1.0.0.2` ],
    [ `cf-general`, `CF General`, `1.1.1.1, 1.0.0.1` ],
    [ `host`, `Host default`, `Host network's DNS` ],
    [ `google`, `Google DNS`, `8.8.8.8, 8.8.4.4` ],
]

// Launch stays in view however long the sheet gets
const Footer = styled.div`
    align-items: center;
    background: var(--surface);
    border-top: 1px solid var(--line);
    bottom: 0;
    display: flex;
    gap: 0.5rem 1rem;
    justify-content: space-between;
    margin: 0 -1.25rem -1.25rem;
    padding: 0.75rem 1.25rem;
    position: sticky;
    z-index: 1;

    > div { display: grid; min-width: 0; }
    > div > span { color: var(--muted); font-size: 0.875rem; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    /* A message problem wraps on phones: it says why Launch is off */
    > div > span[role='status'] { white-space: normal; }
    kbd { font: inherit; font-size: 0.75rem; }
    i { font-style: normal; }

    /* Phones have no ⌘ */
    @media (max-width: 47.99rem) { i, kbd { display: none; } }
`

const Code = styled.pre`
    background: var(--code-bg);
    border-radius: 0.5rem;
    color: var(--code-text);
    font-size: 0.8125rem;
    margin: 0;
    padding: 0.75rem;
`

const MODES = [ [ `regular`, `Regular` ], [ `sandbox`, `Sandbox` ], [ `mudbox`, `Mudbox` ] ]
const AGENTS = Object.keys( AGENT_NAMES )

// UTF-8 byte length; the size check measures with a request id of the real length
const utf8 = new TextEncoder()
const encode = text => utf8.encode( text ).length
const REQUEST_ID_SIZED = `00000000-0000-0000-0000-000000000000`

// Busiest window decides headroom: a 90%-used weekly limit blocks a fresh 5-hour one
const used_of = entry => Math.max( 0, ...( entry.limits || [] ).map( limit => limit.used_percent ?? ( limit.remaining_percent !== null && limit.remaining_percent !== undefined ? 100 - limit.remaining_percent : 0 ) ) )

// Recents first, then alphabetical
const by_recency = ( first, second ) => ( second.recent_at || 0 ) - ( first.recent_at || 0 ) || first.name.localeCompare( second.name )

/** Close a floating list on outside pointer-down; Escape is handled by its owner. */
const use_outside = ( open, ref, close ) => {

    // Latest close in a ref: it reads the render's state, the listener lives across renders
    const close_ref = useRef( close )
    close_ref.current = close

    useEffect( () => {
        if( !open ) return
        const outside = event => !ref.current?.contains( event.target ) && close_ref.current()
        document.addEventListener( `pointerdown`, outside )
        return () => document.removeEventListener( `pointerdown`, outside )
    }, [ open ] )

}

/**
 * Repo combobox: the sheet opens on its search with the likely repo highlighted,
 * so Enter or Tab keeps it and moves on to the message. Typing searches everything.
 * A pick becomes a chip; tap it to change, × to clear.
 * @param {Object} props
 * @param {Object[]} props.repos - Fleet repos
 * @param {Object} [props.value] - Picked repo
 * @param {Function} props.pick - Receives a repo, or null to clear
 * @param {string[]} props.roots - Launch roots, for the no-match line
 */
function RepoPicker( { repos, value, pick, roots, start_on_chip = false } ) {

    // Opens on the search, not the chip: the keyboard starts here. A repo header "+"
    // already picked the repo, so that path starts on the chip
    const [ editing, set_editing ] = useState( !start_on_chip )
    // Open from the start: a preselect landing before focus must highlight, not collapse to the chip
    const [ open, set_open ] = useState( !start_on_chip )
    const [ query, set_query ] = useState( `` )
    const [ active, set_active ] = useState( 0 )
    const ref = useRef( null )
    const input_ref = useRef( null )

    // Empty query: recent repos only (all of them when none are recent), plus the
    // preselected repo if it is older; typing searches everything
    const shown = useMemo( () => {
        const sorted = [ ...repos ].sort( by_recency )
        if( query ) {
            const needle = query.toLowerCase()
            return sorted.filter( repo => `${ repo.name } ${ repo.path }`.toLowerCase().includes( needle ) ).slice( 0, 40 )
        }
        const recent = sorted.some( repo => repo.recent_at ) ? sorted.filter( repo => repo.recent_at ).slice( 0, 6 ) : sorted.slice( 0, 6 )
        const missing = value && !recent.some( repo => repo.key === value.key )
        return missing ? [ value, ...recent.slice( 0, 5 ) ] : recent
    }, [ repos, query, value?.key ] )

    // Highlight the picked repo when the list opens without a query
    const preferred = () => Math.max( 0, shown.findIndex( repo => repo.key === value?.key ) )

    const close = () => {
        set_open( false )
        if( value ) set_editing( false )
    }
    use_outside( open, ref, close )

    // Sheet opened: focus the search after <dialog> has placed its own focus
    useEffect( () => {
        if( start_on_chip ) return
        const frame = requestAnimationFrame( () => input_ref.current?.focus() )
        return () => cancelAnimationFrame( frame )
    }, [] )

    // Set from outside while the list is shut (a preset): show the chip.
    // While it is open (a late preselect): highlight it instead
    const seen_ref = useRef( value?.key )
    useEffect( () => {
        if( value?.key === seen_ref.current ) return
        seen_ref.current = value?.key
        if( !value ) return
        if( !open ) return set_editing( false )
        if( !query ) set_active( preferred() )
    }, [ value?.key ] )

    // Phone: lift the field to the top of the sheet so the list has room above the keyboard.
    // On open, focus and typing (the soft keyboard resizes the sheet after focus). Instant:
    // a smooth scroll is cancelled by the focus/caret scroll and never lands
    const lift = () => {
        if( !matchMedia( `(max-width: 47.99rem)` ).matches ) return
        requestAnimationFrame( () => ref.current?.querySelector( `label` )?.scrollIntoView( { block: `start`, behavior: `instant` } ) )
    }
    useEffect( () => {
        if( open ) lift()
    }, [ open ] )

    // Keep the keyboard choice in view in a long result list. Scrolls the list
    // only, never the sheet, so it cannot fight the phone lift above
    useEffect( () => {
        const list = ref.current?.querySelector( `ul` )
        const item = list?.querySelector( `[data-active='true']` )
        if( !open || !item ) return
        const top = item.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop
        if( top < list.scrollTop ) list.scrollTop = top
        else if( top + item.offsetHeight > list.scrollTop + list.clientHeight ) list.scrollTop = top + item.offsetHeight - list.clientHeight
    }, [ active, open ] )

    const choose = repo => {
        pick( repo )
        set_query( `` )
        set_open( false )
        set_editing( false )
    }

    const edit = () => {
        set_editing( true )
        requestAnimationFrame( () => input_ref.current?.focus() )
    }

    const keys = event => {

        // ⌘/Ctrl+Enter and ⌘/Ctrl+S belong to the form (launch with the repo already picked), not to the
        // list. Not while a typed search matches nothing: the picked repo is no longer what the person sees
        if( event.metaKey || event.ctrlKey ) {
            const launch_key = event.key === `Enter` || event.key.toLowerCase() === `s`
            if( launch_key && open && query && !shown.length ) {
                event.preventDefault()
                event.stopPropagation()
            }
            return
        }

        if( event.key === `Escape` && ( open || value ) ) {
            // Close the list (or return to the chip) without closing the sheet
            event.preventDefault()
            event.stopPropagation()
            return close()
        }
        if( event.key === `Enter` ) {
            event.preventDefault()
            const repo = open ? shown[ active ] : value
            if( repo ) choose( repo )
            return
        }

        // Tab accepts the highlight and moves on (the picker hands focus to the message);
        // Shift+Tab just leaves
        if( event.key === `Tab` ) {
            if( event.shiftKey ) return set_open( false )
            // A typed search with no match stays put: falling back to the earlier repo would launch in the wrong place
            if( open && query && !shown.length ) return event.preventDefault()
            const repo = open && shown[ active ] || value
            if( !repo ) return set_open( false )
            event.preventDefault()
            return choose( repo )
        }

        if( ![ `ArrowDown`, `ArrowUp` ].includes( event.key ) ) return
        event.preventDefault()
        if( !open ) return set_open( true )
        set_active( ( active + ( event.key === `ArrowDown` ? 1 : -1 ) + shown.length ) % Math.max( shown.length, 1 ) )
    }

    if( value && !editing ) return <Chip>
        <button aria-label={ `Repo: ${ value.name }, change` } onClick={ edit } title={ value.path } type="button">
            <FolderGit2 aria-hidden="true" strokeWidth={ 1.5 } />
            <span>{ value.name }</span>
            <small>{ value.path }</small>
        </button>
        <Button $bare $icon aria-label="Clear repo" onClick={ () => {
            pick( null )
            edit()
        } } type="button"
        ><X aria-hidden="true" strokeWidth={ 1.5 } /></Button>
    </Chip>

    return <Combo ref={ ref }>
        <label>
            <Search aria-hidden="true" strokeWidth={ 1.5 } />
            <input
                aria-activedescendant={ open && shown[ active ] ? `repo-${ shown[ active ].key }` : undefined }
                aria-autocomplete="list"
                aria-controls="repo-list"
                aria-expanded={ open }
                aria-label="Search repos"
                onChange={ event => {
                    set_query( event.target.value )
                    set_active( 0 )
                    set_open( true )
                    lift()
                } }
                onFocus={ () => {
                    set_open( true )
                    lift()
                    if( !query ) set_active( preferred() )
                } }
                onKeyDown={ keys }
                placeholder={ value ? value.name : `Search repos` }
                ref={ input_ref }
                role="combobox"
                type="search"
                value={ query }
            />
        </label>
        { open && <ul aria-labelledby="repo-label" id="repo-list" role="listbox">
            { !query && shown.some( repo => repo.recent_at ) && <li role="presentation"><small>Recent</small></li> }
            { shown.map( ( repo, index ) => <li key={ repo.key } role="presentation">
                <button aria-selected={ repo.key === value?.key } data-active={ index === active } id={ `repo-${ repo.key }` } onClick={ () => choose( repo ) } onMouseEnter={ () => set_active( index ) } role="option" tabIndex={ -1 } type="button">
                    <FolderGit2 aria-hidden="true" strokeWidth={ 1.5 } />
                    <span>{ repo.name }</span>
                    <small>{ repo.path }{ repo.recent_at ? ` · ${ ago( repo.recent_at ) } ago` : `` }</small>
                    { repo.key === value?.key && <Check aria-hidden="true" strokeWidth={ 1.5 } /> }
                </button>
            </li> ) }
            { shown.length === 0 && <li style={ { color: `var(--muted)`, padding: `0.5rem` } }>No git repos match under { roots.join( `, ` ) }</li> }
        </ul> }
    </Combo>

}

/**
 * ▾ menu kept inside the sheet, with the app's menu keys (use_menu_keys).
 * Items with `checked` are radios; `divider` draws a hairline above an item.
 * Pass the Check icon yourself to mark the picked one.
 * @param {Object} props
 * @param {string} props.label - Accessible name of the menu
 * @param {Object[]} props.items - `{ id, label, icon, run, hint?, checked?, divider? }`
 * @param {Object} [props.button] - Extra trigger props (`$quiet`, `aria-label`, `disabled`…)
 * @param {string} [props.align='right'] - Edge the list hangs from: `left` or `right`
 * @param {boolean} [props.up=false] - Open above the trigger (scrolls past 16rem)
 * @param {Object} props.children - Trigger contents
 */
function InlineMenu( { label, items, button = {}, align = `right`, up = false, children } ) {

    const [ open, set_open ] = useState( false )
    const anchor_ref = useRef( null )
    const trigger_ref = useRef( null )
    const menu_ref = useRef( null )
    use_menu_keys( { open, close: () => set_open( false ), trigger_ref, menu_ref, anchor_ref, scroll: true } )

    return <MenuBox $align={ align } $up={ up } ref={ anchor_ref }>
        <Button $quiet aria-expanded={ open } aria-haspopup="menu" onClick={ () => set_open( !open ) } ref={ trigger_ref } title={ label } type="button" { ...button }>{ children }</Button>
        { open && <div aria-label={ label } ref={ menu_ref } role="menu" tabIndex={ -1 }>
            { items.map( ( { id, label: text, icon: Icon, run, hint, checked, divider } ) => <Fragment key={ id }>
                { divider && <hr /> }
                <button aria-checked={ checked } onClick={ () => {
                    // Focus back on the trigger first: the item unmounts, and focus on
                    // <body> would miss the form's ⌘/Ctrl+Enter. A run that moves focus wins
                    trigger_ref.current?.focus()
                    set_open( false )
                    run()
                } } role={ checked === undefined ? `menuitem` : `menuitemradio` } type="button"
                >
                    <Icon aria-hidden="true" strokeWidth={ 1.5 } /><span>{ text }</span>{ hint && <small>{ hint }</small> }
                </button>
            </Fragment> ) }
        </div> }
    </MenuBox>

}

/**
 * New thread: repo (preselected from the open thread or the most recent one),
 * then the first message as a composer: ⚡ saved prompt pill (fills the message)
 * and Agent ▾ in its bar. Everything rarer sits behind one Options line: name,
 * preset, mode, YOLO/Clone/Loop/Docker, the account with most headroom and DNS. Launch sits
 * in a sticky footer; ⌘/Ctrl+Enter or ⌘/Ctrl+S launches from anywhere. One `launch` request;
 * the page stays put and the thread appears in the sidebar and board right away.
 * @param {Object} props
 * @param {Object} props.prefill - `{ repo_key? }` from a repo header "+"
 */
export function NewThreadSheet( { prefill } ) {

    const { fleet, usage, rows, history, prefs } = use_model()
    const { pathname } = useLocation()
    const repos = fleet?.repos || []

    // Likely repo: explicit prefill, else the open thread's, else the most recent
    const open_thread = pathname.match( /^\/t\/([^/]+)/ )?.[ 1 ]
    const open_repo = [ ...rows || [], ...history || [] ].find( thread => thread.thread_id === open_thread )?.repo_key
    const likely = prefill?.repo_key || open_repo || [ ...repos ].sort( by_recency ).find( repo => repo.recent_at )?.key || null

    const [ repo_key, set_repo_key ] = useState( likely )
    const [ agent, set_agent ] = useState( `claude` )
    const [ message, set_message ] = useState( `` )
    const [ mode, set_mode ] = useState( `regular` )
    const [ flags, set_flags ] = useState( { yolo: true, clone: true, loop: false, docker: false } )
    const [ name, set_name ] = useState( `` )
    const [ preset_id, set_preset_id ] = useState( null )
    const [ account, set_account ] = useState( null )
    const [ dns, set_dns ] = useState( DNS[ 0 ][ 0 ] )
    const [ expanded, set_expanded ] = useState( false )
    const [ busy, set_busy ] = useState( false )

    const close = () => set_ui( { sheet: null } )
    const known_repo = repos.find( repo => repo.key === repo_key || repo.path === repo_key )
    const message_ref = useRef( null )

    // A repo header "+" names a known repo: start on its chip, typing the message.
    // Decided once at open; a stale or not-yet-loaded key falls back to the search
    const [ prefilled ] = useState( () => Boolean( prefill?.repo_key && known_repo ) )
    useEffect( () => {
        if( !prefilled ) return
        const frame = requestAnimationFrame( () => message_ref.current?.focus() )
        return () => cancelAnimationFrame( frame )
    }, [] )

    // The fleet can land after the sheet opened: preselect then, once.
    // Focus stays on the repo search, where Enter/Tab confirm the preselect
    const seeded_ref = useRef( false )
    useEffect( () => {
        if( seeded_ref.current || !likely || !repos.length ) return
        seeded_ref.current = true
        if( !repo_key ) set_repo_key( likely )
    }, [ likely, repos.length ] )

    const accounts = ( usage?.agents || [] ).filter( entry => entry.agent === agent && entry.status !== `unauthenticated` )
    const auto = [ ...accounts ].sort( ( first, second ) => used_of( first ) - used_of( second ) )[ 0 ]
    const chosen = accounts.find( entry => entry.account === account ) || auto
    // Every preset: this repo's first, others labelled with their repo (picking one switches repo)
    const presets = ( fleet?.presets || [] )
        .map( preset => ( { ...preset, repo_label: preset.repo_key === known_repo?.key ? null : repos.find( repo => repo.key === preset.repo_key )?.name } ) )
        .sort( ( first, second ) => Boolean( first.repo_label ) - Boolean( second.repo_label ) )
    const clone = mode === `regular` && flags.clone
    const preset = presets.find( entry => entry.id === preset_id )

    // Saved prompts, as in the thread composer. Older dispatchers lack the prefs keys
    const prompts = prefs?.prompts || []
    const can_prompt = fleet?.host_features?.includes( `prompts` )
    const current_prompt = prompts.find( prompt => prompt.id === prefs?.last_prompt ) || prompts[ 0 ]

    // A pick fills the message (appended below anything typed); Launch starts it
    const use_prompt = prompt => {
        // Trailing whitespace goes; leading indentation (a Markdown code block) stays
        const body = prompt.body.trimEnd()
        // Only trailing newlines go: two trailing spaces are a Markdown line break
        set_message( current => current.trim() ? `${ current.replace( /\n+$/, `` ) }\n\n${ body }` : body )
        // Always: another device may have moved the default since
        patch_prefs( { last_prompt: prompt.id } )
        requestAnimationFrame( () => {
            const box = message_ref.current
            box?.focus()
            box?.setSelectionRange( box.value.length, box.value.length )
        } )
    }
    const prompt_items = [
        // Actions, not radios: a check only marks the pill's current prompt
        ...prompts.map( prompt => ( { id: `prompt-${ prompt.id }`, label: prompt.name, hint: prompt_hint( prompt ), icon: prompt === current_prompt ? Check : Zap, run: () => use_prompt( prompt ) } ) ),
        { id: `prompts-edit`, label: `Edit prompts…`, icon: Pencil, divider: prompts.length > 0, run: () => set_ui( { prompts: true } ) },
    ]
    const agent_items = AGENTS.map( value => ( { id: value, label: AGENT_NAMES[ value ], icon: value === agent ? Check : Bot, checked: value === agent, run: () => {
        // Re-picking the same agent keeps an account override
        if( value === agent ) return
        set_agent( value )
        set_account( null )
    } } ) )
    // Picking the checked preset again clears it; one from another repo switches repo
    const preset_items = presets.map( entry => ( { id: entry.id, label: entry.label, hint: entry.repo_label || undefined, icon: entry.id === preset_id ? Check : Sparkles, checked: entry.id === preset_id, run: () => {
        set_preset_id( entry.id === preset_id ? null : entry.id )
        if( entry.id !== preset_id ) set_repo_key( entry.repo_key )
    } } ) )

    // The launch request, built once: the size check measures exactly what Launch sends
    const fields = known_repo && {
        repo_key: known_repo.key,
        agent,
        mode,
        yolo: flags.yolo,
        clone,
        loop: flags.loop,
        docker: flags.docker,
        ...name.trim() && { name: name.trim() },
        ...message.trim() && { message },
        ...preset_id && { preset_id },
        ...account && chosen?.account && { account: chosen.account },
        // The default is the host's own; an older dispatcher would refuse the key
        ...dns !== DNS[ 0 ][ 0 ] && { dns },
    }

    // The host refuses a first message over its cap or with control characters: say so before Launch does.
    // The web server also caps the whole request (17 KiB), where newlines and quotes count double once
    // JSON-escaped: measure the exact body Launch would send
    const bytes = encode( message )
    const body_too_big = Boolean( fields ) && encode( JSON.stringify( host_op( `launch`, { ...fields, request_id: REQUEST_ID_SIZED } ).body ) ) > MAX_REQUEST_BYTES
    const unsafe = UNSAFE_TEXT.test( message )
    const invalid = bytes > MAX_TEXT_BYTES || body_too_big || unsafe
    const problem = unsafe ? `Unsupported control characters`
        : bytes > MAX_TEXT_BYTES * 0.9 || body_too_big ? `${ bytes.toLocaleString() } / 16,384 bytes${ body_too_big && bytes <= MAX_TEXT_BYTES ? ` · newlines and quotes count double` : `` }` : ``

    // Saved prompt control: the pill + ▾ once any exist, else a button to make one
    const prompt_control = can_prompt && ( current_prompt
        ? <Quick>
            <Button $quiet onClick={ () => use_prompt( current_prompt ) } title={ `Use “${ current_prompt.name }”` } type="button"><Zap aria-hidden="true" strokeWidth={ 1.5 } /><span>{ current_prompt.name }</span></Button>
            <InlineMenu align="left" button={ { $icon: true, 'aria-label': `Saved prompts` } } items={ prompt_items } label="Saved prompts" up><ChevronDown aria-hidden="true" strokeWidth={ 1.5 } /></InlineMenu>
        </Quick>
        : <Button $quiet onClick={ () => set_ui( { prompts: true } ) } title="Saved prompts" type="button"><Zap aria-hidden="true" strokeWidth={ 1.5 } />Prompts</Button> )

    const summary = [
        name.trim() && `“${ name.trim() }”`,
        preset?.label,
        MODES.find( ( [ value ] ) => value === mode )[ 1 ],
        flags.yolo && `YOLO`,
        clone && `Clone`,
        flags.loop && `Loop`,
        flags.docker && `Docker`,
        chosen?.account && `${ chosen.account }${ account ? `` : ` (auto)` }`,
        // Only a non-default resolver is worth a word
        dns !== DNS[ 0 ][ 0 ] && DNS.find( ( [ value ] ) => value === dns )[ 1 ],
    ].filter( Boolean ).join( ` · ` )

    const submit = async event => {
        event.preventDefault()
        if( !known_repo || busy || invalid ) return
        set_busy( true )
        try {
            // Stays on this page: the thread shows up in the sidebar and board as Starting…
            const title = name.trim() || message.trim().split( `\n` )[ 0 ].slice( 0, 80 ) || `New ${ AGENT_NAMES[ agent ] } thread`
            await launch( fields, { directory: known_repo.path, title }, `Launch ${ name.trim() || known_repo.name }` )
            toast( `Launching in ${ known_repo.name }…` )
            close()
        } catch ( error ) {
            toast( `Launch: ${ error.message }`, { error: true } )
        } finally {
            set_busy( false )
        }
    }

    // ⌘/Ctrl+Enter or ⌘/Ctrl+S launches from any field
    const shortcut = event => {
        const launch_key = event.key === `Enter` || event.key.toLowerCase() === `s`
        if( !launch_key || !( event.metaKey || event.ctrlKey ) ) return
        event.preventDefault()
        event.currentTarget.requestSubmit()
    }

    if( !fleet ) return <Sheet close={ close } title="New thread">
        <Notice>Launching from the web needs the host dispatcher. Run <code>babysit web init</code> on the host to install it.</Notice>
    </Sheet>

    if( !fleet.roots.length ) return <Sheet close={ close } title="New thread">
        <Notice>No launch roots configured, so the web cannot start threads. Allow folders on the host:</Notice>
        <Code>babysit web roots add ~/dev</Code>
        <p style={ { color: `var(--muted)`, margin: 0 } }>Git repos under these folders appear here. Existing folders only; nothing outside them can launch.</p>
    </Sheet>

    return <Sheet close={ close } title="New thread" width="38rem">
        <form onKeyDown={ shortcut } onSubmit={ submit } style={ { display: `grid`, gap: `1.25rem`, gridTemplateColumns: `minmax(0, 1fr)` } }>

            { /* Repo */ }
            <Field>
                <span id="repo-label">Repo</span>
                <RepoPicker pick={ repo => {
                    set_repo_key( repo?.key || null )
                    set_preset_id( null )
                    if( repo ) requestAnimationFrame( () => message_ref.current?.focus() )
                } } repos={ repos } roots={ fleet.roots } start_on_chip={ prefilled } value={ known_repo }
                />
            </Field>

            { /* First message as a composer: the actual work, with prompts and agent in its bar */ }
            <MessageBox>
                <textarea aria-describedby="first-message-problem" aria-invalid={ invalid } aria-label="First message" id="first-message" onChange={ event => set_message( event.target.value ) } placeholder="What should it work on? (optional)" ref={ message_ref } value={ message } />
                <div>
                    { prompt_control }
                    <InlineMenu button={ { 'aria-label': `Agent: ${ AGENT_NAMES[ agent ] }` } } items={ agent_items } label="Agent" up>
                        { AGENT_NAMES[ agent ] }<ChevronDown aria-hidden="true" strokeWidth={ 1.5 } />
                    </InlineMenu>
                </div>
            </MessageBox>

            { /* Everything rarer, summarised on one line */ }
            <Options>
                <button aria-controls="launch-options" aria-expanded={ expanded } onClick={ () => set_expanded( !expanded ) } type="button">
                    <b>Options</b><span>{ summary }</span><ChevronDown aria-hidden="true" strokeWidth={ 1.5 } />
                </button>
                { expanded && <div id="launch-options">
                    { /* Rarely typed: threads name themselves from the first message */ }
                    <Field>
                        <label htmlFor="thread-name">Name</label>
                        <input id="thread-name" maxLength={ 80 } onChange={ event => set_name( event.target.value ) } placeholder="Optional · named from your first message" type="text" value={ name } />
                    </Field>

                    { presets.length > 0 && <Field>
                        <span>Preset</span>
                        <div>
                            <InlineMenu align="left" button={ { 'aria-label': `Preset: ${ preset?.label || `None` }` } } items={ preset_items } label="Presets">
                                <Sparkles aria-hidden="true" strokeWidth={ 1.5 } />{ preset ? preset.label : `None` }<ChevronDown aria-hidden="true" strokeWidth={ 1.5 } />
                            </InlineMenu>
                        </div>
                    </Field> }

                    <Field><span>Mode</span><Segmented change={ set_mode } label="Mode" options={ MODES } value={ mode } /></Field>

                    <Switches>
                        <Switch change={ yolo => set_flags( { ...flags, yolo } ) } checked={ flags.yolo } hint="Skip permission prompts" label="YOLO" />
                        <Switch change={ clone => set_flags( { ...flags, clone } ) } checked={ clone } disabled={ mode !== `regular` } hint={ mode === `regular` ? `Work in a fresh clone` : `Regular mode only` } label="Clone" />
                        <Switch change={ loop => set_flags( { ...flags, loop } ) } checked={ flags.loop } hint="Seed a repeat-on-idle item" label="Loop" />
                        <Switch change={ docker => set_flags( { ...flags, docker } ) } checked={ flags.docker } hint="Docker access inside" label="Docker" />
                    </Switches>

                    { /* Account: most headroom wins unless overridden */ }
                    { accounts.length > 0 && <Field>
                        <span id="account-label">Account { !account && <small style={ { color: `var(--muted)`, fontWeight: 400 } }>· auto-picked, tap to override</small> }</span>
                        <Accounts aria-labelledby="account-label" role="radiogroup">
                            { accounts.map( entry => {
                                const used = used_of( entry )
                                return <button aria-checked={ entry === chosen } key={ `${ entry.account }-${ entry.provider }` } onClick={ () => set_account( entry.account ) } role="radio" type="button">
                                    <span>{ entry.account || AGENT_NAMES[ agent ] }</span>
                                    <Meter label={ `${ entry.account } used` } percent={ used } />
                                    <small>{ Math.round( used ) }% used</small>
                                </button>
                            } ) }
                        </Accounts>
                    </Field> }

                    { /* DNS: malware-blocking Cloudflare unless picked otherwise */ }
                    <Field>
                        <span id="dns-label">DNS</span>
                        <DnsChoices aria-labelledby="dns-label" role="radiogroup">
                            { DNS.map( ( [ value, label, servers ] ) => <button aria-checked={ dns === value } key={ value } onClick={ () => set_dns( value ) } role="radio" type="button">
                                <span>{ label }</span>
                                <small>{ servers }</small>
                            </button> ) }
                        </DnsChoices>
                    </Field>
                </div> }
            </Options>

            <Footer>
                { /* Only a problem with the message is announced (it wraps); the repo path is not a live region */ }
                <div>
                    <span id="first-message-problem" role="status">{ problem }</span>
                    { !problem && <span>{ known_repo ? <>In { known_repo.path }<i> · </i><kbd>{ shortcut_hint( `Enter` ) }</kbd></> : `Pick a repo to launch` }</span> }
                </div>
                <Button disabled={ !known_repo || busy || invalid } type="submit"><Rocket aria-hidden="true" strokeWidth={ 1.5 } />{ busy ? `Launching…` : `Launch` }</Button>
            </Footer>

        </form>
    </Sheet>

}
