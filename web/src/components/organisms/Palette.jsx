import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Columns3, CornerDownLeft, FolderGit2, Gauge, Keyboard, PanelLeft, Plus, Search, Settings as SettingsIcon, SortAsc } from 'lucide-react'
import styled from 'styled-components'
import { StatusGlyph } from '../atoms/StatusGlyph.jsx'
import { thread_menu } from '../molecules/thread_menu.js'
import { glyph_state, row_matcher, use_model } from '../../modules/triage.js'
import { get_state, patch_prefs, set_ui } from '../../modules/store.js'
import { use_draft } from '../../hooks/use_draft.js'
import { MAC } from '../../modules/format.js'

const Dialog = styled.dialog`
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 0.75rem;
    box-shadow: 0 18px 48px rgb(0 0 0 / 28%);
    color: var(--text);
    margin: 12vh auto auto;
    max-width: calc(100vw - 2rem);
    padding: 0;
    width: 36rem;

    &::backdrop { background: rgb(0 20 28 / 45%); }
    > label { align-items: center; border-bottom: 1px solid var(--line); display: flex; gap: 0.625rem; padding: 0 1rem; }
    > label svg { color: var(--muted); height: 1.125rem; width: 1.125rem; }
    > label input { background: transparent; border: 0; flex: 1; font-size: 1.0625rem; min-height: 3.25rem; outline: none; }
    ul { list-style: none; margin: 0; max-height: min(26rem, 60vh); overflow-y: auto; padding: 0.375rem; }
    li { align-items: center; border-radius: 0.5rem; cursor: pointer; display: flex; gap: 0.625rem; min-height: 2.5rem; padding: 0 0.625rem; }
    li[aria-selected='true'] { background: var(--soft); }
    li > svg { color: var(--muted); flex-shrink: 0; height: 1rem; width: 1rem; }
    li span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    li small { color: var(--muted); font-size: 0.75rem; }
`

// A submenu (Snooze ▸) becomes one command per choice, named by the choice's own `command`
const flatten = item => !item.items ? [ item ] : item.items.map( child => ( {
    ...child,
    icon: item.icon,
    hint: child.aside,
    label: child.command || `${ item.label } ${ child.label }`,
} ) )

/**
 * ⌘K: jump to any thread, run any action on the current one, or start a new
 * thread. Arrow keys move, Enter runs, Escape closes.
 */
export function Palette() {

    const model = use_model()
    const navigate = useNavigate()
    const { pathname } = useLocation()
    const ref = useRef( null )
    const [ query, set_query ] = use_draft( `palette`, `` )
    const [ index, set_index ] = useState( 0 )
    const close = () => set_ui( { palette: false } )

    useEffect( () => {
        const dialog = ref.current
        dialog.showModal()
        return () => dialog.close()
    }, [] )

    const current_id = pathname.match( /^\/t\/([^/]+)/ )?.[ 1 ] || get_state().ui.cursor
    const current = model.rows.find( row => row.thread_id === current_id )
    const view = model.prefs.view

    const commands = useMemo( () => [
        { id: `new`, icon: Plus, label: `New thread`, hint: `c`, run: () => set_ui( { sheet: {} } ) },
        ...current ? thread_menu( current, { navigate, in_thread: current.thread_id === pathname.match( /^\/t\/([^/]+)/ )?.[ 1 ], inline: false } ).filter( item => !item.disabled ).flatMap( flatten ).map( item => ( { ...item, id: `thread-${ item.id }`, label: `${ item.label.replace( /…$/, `` ) }: ${ current.name }` } ) ) : [],
        { id: `board`, icon: Columns3, label: `Go to Board`, hint: MAC ? `⌘B` : `Ctrl+B`, run: () => navigate( `/` ) },
        { id: `settings`, icon: SettingsIcon, label: `Settings`, run: () => set_ui( { settings: `appearance` } ) },
        { id: `usage`, icon: Gauge, label: `Usage and host`, run: () => set_ui( { settings: `system` } ) },
        { id: `sort`, icon: SortAsc, label: `Threads: sort by ${ view.sort === `recent` ? `state` : `recent` }`, run: () => patch_prefs( { view: { ...view, sort: view.sort === `recent` ? `state` : `recent` } } ) },
        { id: `group`, icon: FolderGit2, label: view.group_repo ? `Threads: stop grouping by repo` : `Threads: group by repo`, run: () => patch_prefs( { view: { ...view, group_repo: !view.group_repo } } ) },
        { id: `rail`, icon: PanelLeft, label: view.rail ? `Expand sidebar` : `Collapse sidebar to rail`, run: () => patch_prefs( { view: { ...view, rail: !view.rail } } ) },
        { id: `help`, icon: Keyboard, label: `Keyboard shortcuts`, hint: `?`, run: () => set_ui( { help: true } ) },
    ], [ current, view ] )

    const results = useMemo( () => {
        const words = query.toLowerCase()
        // Compile query once instead of per row
        const match = row_matcher( query )
        return [
            ...commands.filter( command => !words || command.label.toLowerCase().includes( words ) ),
            ...model.rows.filter( match ).map( row => ( { id: `jump-${ row.thread_id }`, row, label: row.name, hint: row.repo, run: () => navigate( `/t/${ row.thread_id }` ) } ) ),
            ...words ? model.history.filter( thread => ( thread.name || `` ).toLowerCase().includes( words ) ).slice( 0, 5 ).map( thread => ( { id: `history-${ thread.thread_id }`, glyph: thread.archived ? `archived` : `closed`, label: thread.name, hint: thread.archived ? `archived` : `closed`, run: () => navigate( `/t/${ thread.thread_id }` ) } ) ) : [],
        ].slice( 0, 60 )
    }, [ commands, model.rows, model.history, query, navigate ] )
    const selected = Math.min( index, results.length - 1 )

    const run = result => {
        close()
        result?.run()
    }

    const keydown = event => {
        if( event.key === `ArrowDown` || event.key === `ArrowUp` ) {
            event.preventDefault()
            const step = event.key === `ArrowDown` ? 1 : -1
            set_index( ( selected + step + results.length ) % results.length )
        }
        if( event.key === `Enter` ) {
            event.preventDefault()
            run( results[ selected ] )
        }
    }

    useEffect( () => {
        ref.current?.querySelector( `[aria-selected='true']` )?.scrollIntoView( { block: `nearest` } )
    }, [ selected ] )

    return <Dialog aria-label="Command palette" onCancel={ event => {
        event.preventDefault()
        close()
    } } onClick={ event => event.target === ref.current && close() } ref={ ref }>
        <label>
            <Search aria-hidden="true" strokeWidth={ 1.5 } />
            <input aria-activedescendant={ results[ selected ] ? `palette-${ results[ selected ].id }` : undefined } aria-controls="palette-results" aria-label="Command or thread" autoFocus onChange={ event => {
                set_query( event.target.value )
                set_index( 0 )
            } } onKeyDown={ keydown } placeholder="Jump to a thread or run a command…" role="combobox" aria-expanded="true" value={ query } />
        </label>
        <ul id="palette-results" role="listbox">
            { results.map( ( result, position ) => {
                const Icon = result.icon
                return <li aria-selected={ position === selected } id={ `palette-${ result.id }` } key={ result.id } onClick={ () => run( result ) } onPointerEnter={ () => set_index( position ) } role="option">
                    { result.row ? <StatusGlyph state={ glyph_state( result.row ) } /> : result.glyph ? <StatusGlyph state={ result.glyph } /> : <Icon aria-hidden="true" strokeWidth={ 1.5 } /> }
                    <span>{ result.label }</span>
                    { result.hint && <small>{ result.hint }</small> }
                    { position === selected && <CornerDownLeft aria-hidden="true" strokeWidth={ 1.5 } /> }
                </li>
            } ) }
            { results.length === 0 && <li>No matches</li> }
        </ul>
    </Dialog>

}
