import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { Check, ChevronDown, FolderGit2, GitFork, Rocket, Search, Sparkles, X } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { Meter } from '../atoms/Meter.jsx'
import { Notice } from '../atoms/Notice.jsx'
import { Segmented } from '../atoms/Segmented.jsx'
import { Sheet } from '../atoms/Sheet.jsx'
import { Switch } from '../atoms/Switch.jsx'
import { launch, set_ui, toast } from '../../modules/store.js'
import { use_model } from '../../modules/triage.js'
import { AGENT_NAMES, ago, shortcut_hint } from '../../modules/format.js'
import { launch_ref } from '../../modules/data.js'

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
    /* A fork's parent is shown, not changed */
    > button:first-child:disabled { cursor: default; opacity: 1; }
    > button:first-child svg { color: var(--primary); flex-shrink: 0; height: 1rem; width: 1rem; }
    /* A long name truncates instead of widening the sheet; the path only takes leftover room */
    > button:first-child span { flex: 0 1 auto; font-weight: 600; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    > button:first-child small { color: var(--muted); flex: 1 1 0; font-size: 0.8125rem; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
`

const Row = styled.div`
    align-items: end;
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem 1rem;
    justify-content: space-between;
`

// Fork effort: six levels stay one line on a phone, scrolling before they ever wrap
const Levels = styled.div`
    max-width: 100%;
    overflow-x: auto;
    scrollbar-width: none;

    button { white-space: nowrap; }
    @media (max-width: 47.99rem) { button { padding: 0 0.5rem; } }
`

// Preset ▾: an inline menu (portals would land behind the modal <dialog>)
const PresetMenu = styled.div`
    position: relative;

    > div {
        background: var(--surface);
        border: 1px solid var(--line);
        border-radius: 0.5rem;
        box-shadow: 0 10px 28px rgb(0 0 0 / 14%);
        display: grid;
        min-width: 13rem;
        padding: 0.25rem;
        position: absolute;
        right: 0;
        top: calc(100% + 0.25rem);
        z-index: 2;
    }
    > div button { align-items: center; background: none; border: 0; border-radius: 0.375rem; color: var(--text); cursor: pointer; display: flex; font: inherit; gap: 0.5rem; min-height: 2.5rem; padding: 0 0.5rem; text-align: left; }
    > div button:hover, > div button:focus-visible { background: var(--hover); outline: none; }
    > div button svg { color: var(--muted); height: 1rem; width: 1rem; }
    > div button[aria-checked='true'] svg { color: var(--primary); }
    > div button small { color: var(--muted); font-size: 0.75rem; margin-left: auto; padding-left: 0.75rem; }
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

    > span { color: var(--muted); font-size: 0.875rem; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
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
const AGENTS = [ [ `claude`, `Claude` ], [ `codex`, `Codex` ], [ `opencode`, `OpenCode` ], [ `antigravity`, `Antigravity` ] ]

// Fork only: reasoning levels each agent's own flag takes (OpenCode has none).
// Mirrors EFFORTS in server/protocol.js, which the dispatcher enforces
const EFFORTS = {
    claude: [ `low`, `medium`, `high`, `xhigh`, `max` ],
    codex: [ `minimal`, `low`, `medium`, `high`, `xhigh` ],
    antigravity: [ `low`, `medium`, `high`, `xhigh`, `max` ],
}

// Fork only: agents without a native CLI fork; theirs is always a summary handoff
const NO_NATIVE_FORK = [ `antigravity` ]

// Fork only: model suggestions; any id the agent takes can be typed
const MODELS = { claude: [ `opus`, `sonnet`, `haiku`, `fable`, `opus[1m]`, `sonnet[1m]` ] }

// A model a fork may launch with: one CLI argument (mirrors protocol LAUNCH_SETTING)
const SETTING = /^[\w.@[][\w./:@[\]-]{0,63}$/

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
 * Preset ▾ menu; picking the checked preset again clears it.
 * @param {Object} props
 * @param {Object[]} props.presets
 * @param {string} [props.value] - Chosen preset id
 * @param {Function} props.change - Receives a preset or null
 */
function Presets( { presets, value, change } ) {

    const [ open, set_open ] = useState( false )
    const ref = useRef( null )
    use_outside( open, ref, () => set_open( false ) )
    const chosen = presets.find( preset => preset.id === value )

    return <PresetMenu onKeyDown={ event => {
        if( event.key !== `Escape` || !open ) return
        event.preventDefault()
        event.stopPropagation()
        set_open( false )
    } } ref={ ref }
    >
        <Button $quiet aria-expanded={ open } aria-haspopup="menu" onClick={ () => set_open( !open ) } type="button">
            <Sparkles aria-hidden="true" strokeWidth={ 1.5 } />{ chosen ? chosen.label : `Preset` }<ChevronDown aria-hidden="true" strokeWidth={ 1.5 } />
        </Button>
        { open && <div aria-label="Presets" role="menu">
            { presets.map( preset => <button aria-checked={ preset.id === value } key={ preset.id } onClick={ () => {
                change( preset.id === value ? null : preset )
                set_open( false )
            } } role="menuitemradio" type="button"
            >
                { preset.id === value ? <Check aria-hidden="true" strokeWidth={ 1.5 } /> : <Sparkles aria-hidden="true" strokeWidth={ 1.5 } /> }{ preset.label }{ preset.repo_label && <small>{ preset.repo_label }</small> }
            </button> ) }
        </div> }
    </PresetMenu>

}

/**
 * New thread: repo (preselected from the open thread or the most recent one),
 * first message, agent, then everything rarer behind one Options line: mode,
 * YOLO/Clone/Loop/Docker, the account with most headroom and DNS. Launch sits
 * in a sticky footer; ⌘/Ctrl+Enter or ⌘/Ctrl+S launches from anywhere. One `launch` request;
 * the page stays put and the thread appears in the sidebar and board right away.
 * @param {Object} props
 * @param {Object} props.prefill - `{ repo_key? }` from a repo header "+"
 */
export function NewThreadSheet( { prefill } ) {

    const { fleet, usage, rows, history } = use_model()
    const { pathname } = useLocation()
    const repos = fleet?.repos || []

    // Fork: a copy of a running thread; its options start as the parent's.
    // Held from the first render, so a parent that goes away mid-edit still names the sheet
    const live_parent = prefill?.fork ? ( rows || [] ).find( row => row.session?.session_id === prefill.fork && !row.pending )?.session : null
    const [ parent ] = useState( live_parent )
    const forking = Boolean( prefill?.fork )
    const parent_has = flag => Boolean( parent?.modifiers?.includes( flag ) )
    const parent_agent = AGENTS.some( ( [ value ] ) => value === parent?.agent ) ? parent.agent : `claude`
    // Host conversations fork in place with the same agent and mode
    const host_parent = parent_has( `host` )

    // Likely repo: explicit prefill, else the open thread's, else the most recent
    const open_thread = pathname.match( /^\/t\/([^/]+)/ )?.[ 1 ]
    const open_repo = [ ...rows || [], ...history || [] ].find( thread => thread.thread_id === open_thread )?.repo_key
    const likely = prefill?.repo_key || open_repo || [ ...repos ].sort( by_recency ).find( repo => repo.recent_at )?.key || null

    const [ repo_key, set_repo_key ] = useState( likely )
    const [ agent, set_agent ] = useState( parent ? parent_agent : `claude` )
    const [ message, set_message ] = useState( `` )
    const [ mode, set_mode ] = useState( parent ? MODES.find( ( [ value ] ) => parent_has( value ) )?.[ 0 ] || `regular` : `regular` )
    const [ flags, set_flags ] = useState( parent
        ? { yolo: parent_has( `yolo` ), clone: true, loop: parent_has( `loop` ), docker: parent_has( `docker` ) }
        : { yolo: true, clone: true, loop: false, docker: false } )
    // Fork: empty = what the host would use anyway (the parent's launch settings for
    // the same agent, else the agent's default). Never prefilled: the published model
    // can be a picker label (`Opus 4.6`) that is no CLI id
    const [ model, set_model ] = useState( `` )
    const [ effort, set_effort ] = useState( `` )
    const [ name, set_name ] = useState( `` )
    const [ preset_id, set_preset_id ] = useState( null )
    const [ account, set_account ] = useState( null )
    // Fork: null = the parent's resolver, which the host carries over
    const [ dns, set_dns ] = useState( forking ? null : DNS[ 0 ][ 0 ] )
    const [ expanded, set_expanded ] = useState( false )
    const [ busy, set_busy ] = useState( false )

    const close = () => set_ui( { sheet: null } )
    const known_repo = repos.find( repo => repo.key === repo_key || repo.path === repo_key )
    const message_ref = useRef( null )

    // A repo header "+" names a known repo: start on its chip, typing the message.
    // Decided once at open; a stale or not-yet-loaded key falls back to the search
    const [ prefilled ] = useState( () => Boolean( prefill?.repo_key && known_repo ) )
    useEffect( () => {
        // A fork has no repo to pick: straight to its message
        if( !prefilled && !parent ) return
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

    // A fork takes an account only where the host does (Claude): others would be refused
    const accounts = ( usage?.agents || [] ).filter( entry => entry.agent === agent && entry.status !== `unauthenticated` && ( !forking || agent === `claude` && entry.account ) )
    // A same-agent fork keeps the parent's account (the host does that), listed or not;
    // otherwise most headroom
    const same_agent = forking && agent === parent?.agent
    // Only Claude has accounts to inherit; other agents publish the nested Claude login
    const inherits_account = Boolean( same_agent && agent === `claude` && parent.account )
    const auto = inherits_account ? accounts.find( entry => entry.account === parent.account ) : [ ...accounts ].sort( ( first, second ) => used_of( first ) - used_of( second ) )[ 0 ]
    const chosen = accounts.find( entry => entry.account === account ) || auto
    const account_label = account ? chosen?.account : inherits_account ? `${ parent.account } (parent's)` : chosen?.account && `${ chosen.account } (auto)`
    // Every preset: this repo's first, others labelled with their repo (picking one switches repo)
    const presets = ( fleet?.presets || [] )
        .map( preset => ( { ...preset, repo_label: preset.repo_key === known_repo?.key ? null : repos.find( repo => repo.key === preset.repo_key )?.name } ) )
        .sort( ( first, second ) => Boolean( first.repo_label ) - Boolean( second.repo_label ) )
    const clone = mode === `regular` && flags.clone
    const efforts = EFFORTS[ agent ] || []
    const model_ok = !model.trim() || SETTING.test( model.trim() )
    // The host refuses all-digit names (they read as list numbers)
    const name_ok = !/^\d+$/.test( name.trim() )
    // An unnamed parent publishes its id as its name: no name to derive a fork name from
    const parent_named = Boolean( parent?.name && parent.name !== parent.session_id )

    // A model or effort of another agent means nothing here
    const pick_agent = value => {
        if( value === agent ) return
        set_agent( value )
        set_account( null )
        set_model( `` )
        set_effort( `` )
    }

    // What the fork gets, as the host decides it (plan_fork_history): the agent's own
    // fork for the same agent with one, outside a sandbox; else a summary. A sandbox
    // parent's files lived in its container: a fork gets the repo instead
    const parent_sandbox = parent_has( `sandbox` )
    const native = same_agent && !parent_sandbox && !NO_NATIVE_FORK.includes( agent ) && mode !== `sandbox`
    const history_label = native ? `History` : `History summary`
    const files_label = host_parent ? `, sharing its workspace`
        : mode === `sandbox` ? `, no files`
            : parent_sandbox ? mode === `regular` ? ` and a fresh copy of the repo` : `, reading the repo`
                : mode === `regular` ? ` and a copy of its files` : `, reading its files`

    const summary = [
        MODES.find( ( [ value ] ) => value === mode )[ 1 ],
        flags.yolo && `YOLO`,
        !forking && clone && `Clone`,
        flags.loop && `Loop`,
        flags.docker && `Docker`,
        account_label,
        // Only a non-default resolver is worth a word
        forking && !host_parent && !dns && `parent's DNS`,
        dns && ( forking || dns !== DNS[ 0 ][ 0 ] ) && DNS.find( ( [ value ] ) => value === dns )[ 1 ],
    ].filter( Boolean ).join( ` · ` )

    // Fork: the parent launch the web saw, plus every option, explicit both ways
    const submit_fork = async () => {
        // The parent's current epoch: a monitor restart while typing is not a replaced launch
        const live = ( rows || [] ).find( row => row.session?.session_id === parent.session_id )?.session
        const fields = {
            ...launch_ref( live?.babysit_id === parent.babysit_id ? live : parent ),
            agent,
            ...!host_parent && { mode },
            yolo: flags.yolo,
            loop: flags.loop,
            // Host threads take neither (the dispatcher refuses them)
            ...!host_parent && { docker: flags.docker },
            ...name.trim() && { name: name.trim() },
            ...message.trim() && { message },
            ...!host_parent && account && chosen?.account && { account: chosen.account },
            // Picked = sent, the default included: unpicked keeps the parent's
            ...dns && { dns },
            ...model.trim() && { model: model.trim() },
            ...effort && { effort },
        }
        const title = name.trim() || ( parent_named ? `${ parent.name }-fork` : `Fork of ${ parent.title || parent.name }` )
        await launch( fields, { directory: parent.directory, title, repo_key: parent.repo_key, forked_from: parent.thread_id }, `Fork ${ parent.name }`, `fork` )
        toast( `Forking ${ parent.name }…` )
        close()
    }

    const submit = async event => {
        event.preventDefault()
        if( forking ) {
            if( !parent || !model_ok || !name_ok || busy ) return
            set_busy( true )
            try {
                await submit_fork()
            } catch ( error ) {
                toast( `Fork: ${ error.message }`, { error: true } )
            } finally {
                set_busy( false )
            }
            return
        }
        if( !known_repo || busy ) return
        set_busy( true )
        const fields = {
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
            ...dns && dns !== DNS[ 0 ][ 0 ] && { dns },
        }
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

    // First message and name
    const words = <>
        { /* First message: the actual work */ }
        <Field>
            <label htmlFor="first-message">First message</label>
            <textarea id="first-message" onChange={ event => set_message( event.target.value ) } placeholder={ forking ? `What should the fork do next? (optional)` : `What should it work on? (optional)` } ref={ message_ref } value={ message } />
        </Field>

        { /* Name: always visible, never tucked into Options */ }
        <Field>
            <label htmlFor="thread-name">Name</label>
            <input aria-invalid={ forking && !name_ok } id="thread-name" maxLength={ 80 } onChange={ event => set_name( event.target.value ) } placeholder={ forking ? parent_named ? `Optional · ${ parent.name }-fork` : `Optional` : `Optional · named from your first message` } type="text" value={ name } />
            { forking && !name_ok && <small style={ { color: `var(--danger)` } }>A name needs a letter (digits alone read as list numbers)</small> }
        </Field>
    </>

    // Agent (and presets), then a fork's model and effort
    const agent_rows = <>
        { /* Agent, and presets for this repo */ }
        <Row>
            <Field><span>Agent</span><Segmented change={ pick_agent } label="Agent" options={ host_parent ? AGENTS.filter( ( [ value ] ) => value === agent ) : AGENTS } value={ agent }
            /></Field>
            { !forking && presets.length > 0 && <Presets change={ preset => {
                set_preset_id( preset?.id || null )
                if( preset ) set_repo_key( preset.repo_key )
            } } presets={ presets } value={ preset_id }
            /> }
        </Row>

        { /* Fork: model and effort, the reason most forks happen */ }
        { forking && <Row style={ { alignItems: `start` } }>
            <Field style={ { flex: `1 1 12rem` } }>
                <label htmlFor="fork-model">Model</label>
                <input aria-invalid={ !model_ok } id="fork-model" list="fork-models" maxLength={ 64 } onChange={ event => set_model( event.target.value ) } placeholder={ same_agent ? `Same as parent${ parent.model ? ` · ${ parent.model }` : `` }` : `${ AGENT_NAMES[ agent ] } default` } spellCheck={ false } type="text" value={ model } />
                <datalist id="fork-models">
                    { ( MODELS[ agent ] || [] ).map( value => <option key={ value } value={ value } /> ) }
                </datalist>
                { !model_ok && <small style={ { color: `var(--danger)` } }>One model id, no spaces</small> }
            </Field>
            { efforts.length > 0 && <Field><span>Effort</span><Levels><Segmented change={ set_effort } label="Effort" options={ [ [ ``, same_agent ? `Parent's` : `Default` ], ...efforts.map( level => [ level, level ] ) ] } value={ effort } /></Levels></Field> }
        </Row> }
    </>

    const sheet_title = forking ? `Fork thread` : `New thread`

    if( forking && !parent ) return <Sheet close={ close } title={ sheet_title }>
        <Notice>That thread is no longer running, so it cannot be forked from here.</Notice>
    </Sheet>

    if( !fleet ) return <Sheet close={ close } title={ sheet_title }>
        <Notice>Launching from the web needs the host dispatcher. Run <code>babysit web init</code> on the host to install it.</Notice>
    </Sheet>

    if( !forking && !fleet.roots.length ) return <Sheet close={ close } title="New thread">
        <Notice>No launch roots configured, so the web cannot start threads. Allow folders on the host:</Notice>
        <Code>babysit web roots add ~/dev</Code>
        <p style={ { color: `var(--muted)`, margin: 0 } }>Git repos under these folders appear here. Existing folders only; nothing outside them can launch.</p>
    </Sheet>

    return <Sheet close={ close } title={ sheet_title } width="38rem">
        <form onKeyDown={ shortcut } onSubmit={ submit } style={ { display: `grid`, gap: `1.25rem`, gridTemplateColumns: `minmax(0, 1fr)` } }>

            { /* Fork: what is copied, in place of the repo */ }
            { forking && <Field>
                <span>Fork of</span>
                <Chip>
                    <button disabled title={ parent.directory } type="button">
                        <GitFork aria-hidden="true" strokeWidth={ 1.5 } />
                        <span>{ parent.name }</span>
                        <small>{ history_label }{ files_label }</small>
                    </button>
                </Chip>
            </Field> }

            { /* Repo */ }
            { !forking && <Field>
                <span id="repo-label">Repo</span>
                <RepoPicker pick={ repo => {
                    set_repo_key( repo?.key || null )
                    set_preset_id( null )
                    if( repo ) requestAnimationFrame( () => message_ref.current?.focus() )
                } } repos={ repos } roots={ fleet.roots } start_on_chip={ prefilled } value={ known_repo }
                />
            </Field> }

            { /* A fork is mostly about the agent and model: those first */ }
            { forking ? <>{ agent_rows }{ words }</> : <>{ words }{ agent_rows }</> }

            { /* Everything rarer, summarised on one line */ }
            <Options>
                <button aria-controls="launch-options" aria-expanded={ expanded } onClick={ () => set_expanded( !expanded ) } type="button">
                    <b>Options</b><span>{ summary }</span><ChevronDown aria-hidden="true" strokeWidth={ 1.5 } />
                </button>
                { expanded && <div id="launch-options">
                    { !host_parent && <Field><span>Mode</span><Segmented change={ set_mode } label="Mode" options={ MODES } value={ mode } /></Field> }

                    <Switches>
                        <Switch change={ yolo => set_flags( { ...flags, yolo } ) } checked={ flags.yolo } hint="Skip permission prompts" label="YOLO" />
                        { !forking && <Switch change={ clone => set_flags( { ...flags, clone } ) } checked={ clone } disabled={ mode !== `regular` } hint={ mode === `regular` ? `Work in a fresh clone` : `Regular mode only` } label="Clone" /> }
                        <Switch change={ loop => set_flags( { ...flags, loop } ) } checked={ flags.loop } hint="Seed a repeat-on-idle item" label="Loop" />
                        { !host_parent && <Switch change={ docker => set_flags( { ...flags, docker } ) } checked={ flags.docker } hint="Docker access inside" label="Docker" /> }
                    </Switches>

                    { /* Account: most headroom wins unless overridden (a fork: the parent's; host: fixed) */ }
                    { !host_parent && accounts.length > 0 && <Field>
                        <span id="account-label">Account { !account && <small style={ { color: `var(--muted)`, fontWeight: 400 } }>· { inherits_account ? `parent's` : `auto-picked` }, tap to override</small> }</span>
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

                    { /* DNS: malware-blocking Cloudflare unless picked otherwise (a fork: the parent's) */ }
                    { !host_parent && <Field>
                        <span id="dns-label">DNS { forking && !dns && <small style={ { color: `var(--muted)`, fontWeight: 400 } }>· parent's, tap to override</small> }{ forking && dns && <small style={ { color: `var(--muted)`, fontWeight: 400 } }>· tap again for the parent's</small> }</span>
                        <DnsChoices aria-labelledby="dns-label" role="radiogroup">
                            { DNS.map( ( [ value, label, servers ] ) => <button aria-checked={ dns === value } key={ value } onClick={ () => set_dns( forking && dns === value ? null : value ) } role="radio" type="button">
                                <span>{ label }</span>
                                <small>{ servers }</small>
                            </button> ) }
                        </DnsChoices>
                    </Field> }
                </div> }
            </Options>

            <Footer>
                { forking ? <>
                    <span>In { parent.directory }<i> · </i><kbd>{ shortcut_hint( `Enter` ) }</kbd></span>
                    <Button disabled={ !model_ok || !name_ok || busy } type="submit"><GitFork aria-hidden="true" strokeWidth={ 1.5 } />{ busy ? `Forking…` : `Fork` }</Button>
                </> : <>
                    <span>{ known_repo ? <>In { known_repo.path }<i> · </i><kbd>{ shortcut_hint( `Enter` ) }</kbd></> : `Pick a repo to launch` }</span>
                    <Button disabled={ !known_repo || busy } type="submit"><Rocket aria-hidden="true" strokeWidth={ 1.5 } />{ busy ? `Launching…` : `Launch` }</Button>
                </> }
            </Footer>

        </form>
    </Sheet>

}
