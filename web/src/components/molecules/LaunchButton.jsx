import { useEffect, useRef, useState } from 'react'
import { AlarmClock, ArrowLeft, Check, ChevronDown, GitPullRequest, Layers, ListEnd, MessagesSquare, Moon, RotateCcw, Rocket } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { StatusGlyph } from '../atoms/StatusGlyph.jsx'
import { Switch } from '../atoms/Switch.jsx'
import { use_menu_keys } from './Popover.jsx'
import { WhenField } from './WhenField.jsx'
import { load_pulls } from '../../modules/actions.js'
import { draft_when, toggled } from '../../modules/launch_when.js'
import { glyph_state, is_loop } from '../../modules/triage.js'

// Launch and its ▾ as one pill; the panel hangs from the whole of it, upward: below is the sheet's edge
const Split = styled.div`
    display: inline-flex;
    flex-shrink: 0;
    position: relative;

    > button:first-child:not(:last-child) { border-radius: 999px 0 0 999px; padding-right: 0.75rem; }
    > button[data-arrow] { border-left-color: color-mix(in srgb, var(--on-primary) 35%, transparent); border-radius: 0 999px 999px 0; width: 2.125rem; }
`

const Panel = styled.div`
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 0.75rem;
    bottom: calc(100% + 0.5rem);
    box-shadow: 0 10px 28px rgb(0 0 0 / 16%);
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    padding: 0.375rem;
    position: absolute;
    right: 0;
    width: min(22rem, calc(100vw - 2.5rem));
    z-index: 5;

    &:focus { outline: none; }
    > header { align-items: center; display: flex; gap: 0.25rem; padding-bottom: 0.25rem; }
    > header strong { font-size: 0.9375rem; }
    > p, > div > p { color: var(--muted); font-size: 0.8125rem; margin: 0; padding: 0.375rem 0.625rem; }
    > [data-pad] { padding: 0.25rem 0.625rem 0.5rem; }
    > label { border-top: 1px solid var(--line); margin-top: 0.375rem; padding: 0.5rem 0.625rem 0.25rem; }
`

// The list scrolls, the panel does not: "All" and the switch stay in view
const List = styled.ul`
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    list-style: none;
    margin: 0;
    max-height: min(15rem, 35dvh);
    overflow-y: auto;
    overscroll-behavior-y: contain;
    padding: 0;
`

const Option = styled.button`
    align-items: center;
    background: none;
    border: 0;
    border-radius: 0.5rem;
    color: var(--text);
    cursor: pointer;
    display: flex;
    font: inherit;
    font-size: 0.9375rem;
    gap: 0.625rem;
    min-height: 2.75rem;
    padding: 0.25rem 0.625rem;
    text-align: left;
    width: 100%;

    > svg { color: var(--muted); flex-shrink: 0; height: 1rem; width: 1rem; }
    > span:not([data-box]):not([title]) { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    small { color: var(--muted); flex-shrink: 0; font-size: 0.75rem; max-width: 45%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    &:hover:not(:disabled), &:focus-visible { background: var(--hover); outline: none; }
    &:disabled { cursor: not-allowed; opacity: 0.55; }

    [data-box] { border: 1.5px solid var(--border); border-radius: 0.25rem; display: grid; flex-shrink: 0; height: 1.125rem; place-items: center; width: 1.125rem; }
    [data-box] svg { color: var(--on-primary); height: 0.75rem; visibility: hidden; width: 0.75rem; }
    &[aria-checked='true'] [data-box] { background: var(--primary); border-color: var(--primary); }
    &[aria-checked='true'] [data-box] svg { visibility: visible; }
`

const Tick = ( { checked, change, children, ...props } ) => <Option aria-checked={ checked } onClick={ change } role="checkbox" type="button" { ...props }>
    <span data-box=""><Check aria-hidden="true" strokeWidth={ 3 } /></span>
    { children }
</Option>

/**
 * Which threads to wait for: every one in the repo by default, or picked ones,
 * queued ones included. Other repos only show once asked for.
 */
function ThreadsPanel( { draft, change, repo, threads, queued } ) {

    // Launching in several repos, each waits for its own
    const several = repo?.keys?.length > 1
    const here = item => ( repo?.keys || [ repo?.key ] ).includes( item.repo_key )
    // One picked elsewhere stays in view after the switch goes off
    const listed = [
        ...threads.filter( thread => draft.everywhere || here( thread ) || draft.thread_ids.includes( thread.thread_id ) ),
        ...queued.filter( entry => draft.everywhere || entry.repo && here( { repo_key: entry.repo.key } ) || draft.entry_ids.includes( entry.id ) ),
    ]
    // Picked and closed (or started) since: still shown, so it can be let go
    const gone = [
        ...draft.thread_ids.filter( id => !threads.some( thread => thread.thread_id === id ) ).map( id => [ `thread_ids`, id, `Not running any more` ] ),
        ...draft.entry_ids.filter( id => !queued.some( entry => entry.id === id ) ).map( id => [ `entry_ids`, id, `Left the queue` ] ),
    ]
    const running = threads.filter( thread => !thread.loop && thread.mine && ( draft.everywhere || here( thread ) ) ).length
    // Picking one leaves "all"; dropping the last one goes back to it
    const pick = ( key, id ) => {
        const next = { ...draft, [ key ]: toggled( draft[ key ], id ) }
        change( { ...next, all: !next.thread_ids.length && !next.entry_ids.length } )
    }

    return <>
        <Tick change={ () => change( { ...draft, all: true, thread_ids: [], entry_ids: [] } ) } checked={ draft.all }>
            <span>{ draft.everywhere ? `All threads in every repo` : `All threads in ${ repo?.name || `this repo` }` }</span>
            <small>{ running ? `${ running } open` : `none open` }</small>
        </Tick>
        { listed.length + gone.length > 0 && <List aria-label="Threads to wait for" role="group">
            { listed.map( item => item.thread_id
                ? <li key={ item.thread_id }><Tick change={ () => pick( `thread_ids`, item.thread_id ) } checked={ draft.thread_ids.includes( item.thread_id ) }>
                    <StatusGlyph state={ item.state } />
                    <span>{ item.title }</span>
                    { ( !here( item ) || several ) && <small>{ item.repo }</small> }
                </Tick></li>
                : <li key={ item.id }><Tick change={ () => pick( `entry_ids`, item.id ) } checked={ draft.entry_ids.includes( item.id ) }>
                    <StatusGlyph state="queued" />
                    <span>{ item.title }</span>
                    <small>Queued{ item.repo && ( several || !here( { repo_key: item.repo.key } ) ) ? ` · ${ item.repo.name }` : `` }</small>
                </Tick></li> ) }
            { gone.map( ( [ key, id, label ] ) => <li key={ id }><Tick change={ () => pick( key, id ) } checked><span>{ label }</span></Tick></li> ) }
        </List> }
        <p>{ draft.all ? `${ several ? `Each repo starts once its own are` : `Starts once they are all` } closed; idle still counts as open. Loops don't count.` : `Starts once ${ draft.thread_ids.length + draft.entry_ids.length === 1 ? `it is` : `they are all` } closed; idle still counts as open.` }</p>
        <Switch change={ everywhere => change( { ...draft, everywhere } ) } checked={ draft.everywhere } disabled={ !repo?.key || several } label="Include other repos" />
    </>

}

/** Which pull requests to wait for: every open one by default, or picked ones. */
function PullsPanel( { draft, change, repo } ) {

    const [ { pulls, total, error }, set_answer ] = useState( { pulls: null, total: 0, error: null } )
    const [ attempt, set_attempt ] = useState( 0 )

    useEffect( () => {
        let is_current = true
        set_answer( { pulls: null, total: 0, error: null } )
        load_pulls( repo.key ).then(
            found => is_current && set_answer( { ...found, error: null } ),
            problem => is_current && set_answer( { pulls: null, total: 0, error: problem.message } )
        )
        return () => {
            is_current = false
        }
    }, [ repo.key, attempt ] )

    const pick = number => {
        const numbers = toggled( draft.numbers, number )
        change( { ...draft, numbers, all: !numbers.length } )
    }

    // Picked before (Edit) and closed since: still shown, so it can be let go
    const gone = pulls ? draft.numbers.filter( number => !pulls.some( pull => pull.number === number ) ).map( number => ( { number, title: total > pulls.length ? `Not among the newest ${ pulls.length }` : `No longer open` } ) ) : []

    return <>
        <Tick change={ () => change( { ...draft, all: true, numbers: [] } ) } checked={ draft.all }>
            <span>All open pull requests</span>
            { pulls && <small>{ total ? `${ total } open` : `none open` }</small> }
        </Tick>
        <div aria-live="polite">
            { !pulls && !error && <p>Asking GitHub…</p> }
            { error && <p>{ error } <Button $bare onClick={ () => set_attempt( attempt + 1 ) } type="button"><RotateCcw aria-hidden="true" strokeWidth={ 1.5 } />Retry</Button></p> }
        </div>
        { pulls && [ ...pulls, ...gone ].length > 0 && <List aria-label="Pull requests to wait for" role="group">
            { [ ...pulls, ...gone ].map( pull => <li key={ pull.number }><Tick change={ () => pick( pull.number ) } checked={ draft.numbers.includes( pull.number ) } title={ pull.title }>
                <span>#{ pull.number } { pull.title }</span>
                { pull.draft && <small>Draft</small> }
            </Tick></li> ) }
        </List> }
        <p>{ pulls && !pulls.length && !gone.length ? `Nothing is open, so it starts right away.` : `Starts once ${ draft.all ? `none are` : draft.numbers.length === 1 ? `it is no longer` : `they are no longer` } open: merged or closed.` }</p>
    </>

}

const TITLES = { threads: `After threads close`, pulls: `After pull requests close`, at: `At a date or time` }

/**
 * The New thread sheet's main button: Launch, or Queue once ▾ picked something
 * to wait for. The menu turns into the picked choice's panel in place; ▾ opens
 * it again. Without the host feature it is the plain Launch button.
 * @param {Object} props
 * @param {boolean} props.offered - The host has a launch queue
 * @param {boolean} props.disabled - The form cannot be sent
 * @param {boolean} props.busy - Sending
 * @param {number} props.count - Agents it starts
 * @param {boolean} props.editing - Changing a queued launch
 * @param {Object|null} props.draft - What it waits for (launch_when.js), null = launch now
 * @param {Function} props.change - ( draft|null ) => void
 * @param {Object|null} props.repo - `{ key, name, keys }`; `keys` = every picked repo
 * @param {Object[]} props.threads - Open threads: `{ thread_id, title, state, repo, repo_key, loop, mine }`
 * @param {Object[]} props.queued - Queued launches that can be waited for
 * @param {string|null} props.no_pulls - Why pull requests cannot be waited for
 */
export function LaunchButton( { offered, disabled, busy, count, editing, draft, change, repo, threads, queued, no_pulls } ) {

    // null | `menu` | `panel`
    const [ open, set_open ] = useState( null )
    const anchor_ref = useRef( null )
    const arrow_ref = useRef( null )
    const menu_ref = useRef( null )
    const panel_ref = useRef( null )
    const close = () => set_open( null )

    use_menu_keys( { open: open === `menu`, close, trigger_ref: arrow_ref, menu_ref, anchor_ref } )

    // The panel holds fields, so Tab and arrows stay theirs: only Escape and a press outside close it
    useEffect( () => {
        if( open !== `panel` ) return
        const frame = requestAnimationFrame( () => ( panel_ref.current?.querySelector( `[data-autofocus]` ) || panel_ref.current?.querySelector( `[aria-checked="true"]` ) || panel_ref.current )?.focus() )
        const outside = event => !anchor_ref.current?.contains( event.target ) && close()
        const escape = event => {
            if( event.key !== `Escape` ) return
            // Not the sheet around it
            event.preventDefault()
            event.stopPropagation()
            close()
            arrow_ref.current?.focus()
        }
        document.addEventListener( `pointerdown`, outside )
        document.addEventListener( `keydown`, escape, true )
        return () => {
            cancelAnimationFrame( frame )
            document.removeEventListener( `pointerdown`, outside )
            document.removeEventListener( `keydown`, escape, true )
        }
    }, [ open, draft?.kind ] )

    const pick = kind => {
        // Back in the menu, the same choice keeps its picks
        change( kind === draft?.kind ? draft : { ...draft_when( kind ), ...kind === `threads` && !repo?.key && { everywhere: true } } )
        set_open( `panel` )
    }
    // The everyday one is a single press; ▾ still shows what it covers
    const pick_all = () => {
        change( { ...draft_when( `threads` ), everywhere: !repo?.key } )
        close()
        arrow_ref.current?.focus()
    }
    const pick_now = () => {
        change( null )
        close()
        arrow_ref.current?.focus()
    }
    const all = draft?.kind === `threads` && draft.all

    const items = [
        { id: `now`, label: `Launch now`, icon: Rocket, checked: !draft, run: pick_now },
        { id: `all`, label: `When all threads are closed`, icon: Moon, checked: all, run: pick_all },
        { id: `threads`, label: `After specific threads…`, icon: MessagesSquare, checked: draft?.kind === `threads` && !all, run: () => pick( `threads` ) },
        { id: `pulls`, label: `After pull requests…`, icon: GitPullRequest, checked: draft?.kind === `pulls`, run: () => pick( `pulls` ), disabled: Boolean( no_pulls ), hint: no_pulls },
        { id: `at`, label: `At a date or time…`, icon: AlarmClock, checked: draft?.kind === `at`, run: () => pick( `at` ) },
    ]

    const words = draft ? editing ? [ `Save`, `Saving…` ] : [ `Queue`, `Queueing…` ] : [ `Launch`, `Launching…` ]
    const Icon = draft ? ListEnd : count > 1 ? Layers : Rocket

    return <Split ref={ anchor_ref }>

        <Button disabled={ disabled || busy } type="submit"><Icon aria-hidden="true" strokeWidth={ 1.5 } />{ busy ? words[ 1 ] : `${ words[ 0 ] }${ count > 1 ? ` ${ count }` : `` }` }</Button>

        { offered && <Button
            $icon aria-expanded={ Boolean( open ) } aria-haspopup={ draft ? `dialog` : `menu` } aria-label="Launch options" data-arrow="" disabled={ busy }
            onClick={ () => set_open( open ? null : draft ? `panel` : `menu` ) } ref={ arrow_ref } title="Launch now or later" type="button"
        ><ChevronDown aria-hidden="true" strokeWidth={ 1.5 } /></Button> }

        { open === `menu` && <Panel aria-label="Launch options" ref={ menu_ref } role="menu" tabIndex={ -1 }>
            { items.map( ( { id, label, icon: ItemIcon, checked, run, hint, disabled: off } ) => <Option aria-checked={ checked } data-item={ id } disabled={ off } key={ id } onClick={ run } role="menuitemradio" type="button">
                <ItemIcon aria-hidden="true" strokeWidth={ 1.5 } /><span>{ label }</span>{ hint ? <small>{ hint }</small> : checked && <Check aria-hidden="true" strokeWidth={ 2 } /> }
            </Option> ) }
        </Panel> }

        { open === `panel` && draft && <Panel aria-label={ TITLES[ draft.kind ] } ref={ panel_ref } role="dialog" tabIndex={ -1 }>
            <header>
                <Button $bare $icon aria-label="All launch options" onClick={ () => set_open( `menu` ) } title="All launch options" type="button"><ArrowLeft aria-hidden="true" strokeWidth={ 1.5 } /></Button>
                <strong>{ TITLES[ draft.kind ] }</strong>
            </header>
            { draft.kind === `threads` && <ThreadsPanel change={ change } draft={ draft } queued={ queued } repo={ repo } threads={ threads } /> }
            { draft.kind === `pulls` && repo?.key && <PullsPanel change={ change } draft={ draft } repo={ repo } /> }
            { draft.kind === `pulls` && !repo?.key && <p>Pick a repo first.</p> }
            { draft.kind === `at` && <div data-pad=""><WhenField id="launch-when" initial={ draft.field } set_read={ ( make, field ) => change( { kind: `at`, read: make(), field } ) } verb="Starts" /></div> }
        </Panel> }

    </Split>

}

/** The open threads the panel offers, from the model's live rows. */
export const waitable_threads = ( rows, is_mine ) => rows.filter( row => !row.pending ).map( row => ( {
    thread_id: row.thread_id,
    title: row.title || row.name,
    state: glyph_state( row ),
    repo: row.repo,
    repo_key: row.session?.repo_key,
    loop: is_loop( row.session ),
    mine: is_mine( row.session ),
} ) )
