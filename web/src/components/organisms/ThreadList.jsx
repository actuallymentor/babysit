import { useEffect, useMemo, useState } from 'react'
import { useParams } from 'react-router-dom'
import { ChevronDown, CircleCheck, FolderGit2, History, LifeBuoy, ListChecks, Moon, Plus, RotateCcw, Search, Snowflake, Power, Archive, MailOpen, X } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { Count } from '../atoms/Badge.jsx'
import { Segmented } from '../atoms/Segmented.jsx'
import { StatusGlyph } from '../atoms/StatusGlyph.jsx'
import { ThreadRow } from '../molecules/ThreadRow.jsx'
import { group_rows, matches, nest_forks, sort_rows } from '../../modules/triage.js'
import { use_model } from '../../modules/triage.js'
import { patch_prefs, set_ui, use_store } from '../../modules/store.js'
import { bulk, recover, resume } from '../../modules/actions.js'
import { ago } from '../../modules/format.js'

const Panel = styled.div`
    display: grid;
    gap: 0.75rem;
    grid-template-columns: minmax(0, 1fr);
    padding-bottom: 1rem;
`

const Tools = styled.div`
    display: grid;
    gap: 0.5rem;
`

const SearchBox = styled.label`
    align-items: center;
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 999px;
    display: flex;
    gap: 0.5rem;
    min-height: 2.25rem;
    padding: 0 0.75rem;
    transition: border-color 160ms ease, box-shadow 160ms ease;

    &:focus-within { border-color: var(--accent); box-shadow: 0 0 0 5px var(--halo); }
    svg { color: var(--muted); flex-shrink: 0; height: 1rem; width: 1rem; }
    input { background: transparent; border: 0; color: var(--text); flex: 1; min-width: 0; outline: none; padding: 0.375rem 0; }
    kbd { border: 1px solid var(--line); border-radius: 0.25rem; color: var(--muted); font-size: 0.6875rem; padding: 0 0.3rem; }
`

const Controls = styled.div`
    align-items: center;
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    justify-content: space-between;

    > div { align-items: center; display: flex; gap: 0.25rem; }
`

const Toggle = styled( Button ).attrs( { $bare: true, $icon: true, type: `button` } )`
    color: ${ ( { 'aria-pressed': pressed } ) => pressed ? `var(--primary)` : `var(--muted)` };
    background: ${ ( { 'aria-pressed': pressed } ) => pressed ? `var(--soft)` : `transparent` };
`

const Section = styled.section`
    display: grid;
    gap: 0.125rem;

    > h2, > details > summary {
        align-items: center;
        color: var(--muted);
        display: flex;
        font-family: 'Nunito Variable', system-ui, sans-serif;
        font-size: 0.75rem;
        font-weight: 700;
        gap: 0.375rem;
        letter-spacing: 0.04em;
        margin: 0.25rem 0 0.125rem;
        padding: 0 0.5rem;
        text-transform: uppercase;
    }
    > h2 svg, > details > summary svg { height: 0.875rem; width: 0.875rem; }
    > details > summary { cursor: pointer; list-style: none; min-height: 2rem; }
    > details > summary::-webkit-details-marker { display: none; }
    > details > summary > svg:last-child { margin-left: auto; transform: rotate(-90deg); transition: transform 160ms ease; }
    > details[open] > summary > svg:last-child { transform: none; }
    ul { display: grid; gap: 0.125rem; margin: 0; padding: 0; }
`

const RepoHeader = styled.h3`
    align-items: center;
    color: var(--muted);
    display: flex;
    font-family: 'Nunito Variable', system-ui, sans-serif;
    font-size: 0.8125rem;
    font-weight: 600;
    gap: 0.375rem;
    margin: 0.5rem 0 0;
    padding: 0 0 0 0.5rem;

    > svg { flex-shrink: 0; height: 0.875rem; width: 0.875rem; }
    > span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
`

const Empty = styled.p`
    align-items: center;
    color: var(--muted);
    display: flex;
    font-size: 0.875rem;
    gap: 0.5rem;
    margin: 0;
    padding: 0.5rem;

    svg { height: 1rem; width: 1rem; }
`

const HistoryRow = styled.li`
    align-items: center;
    border-radius: 0.5rem;
    display: grid;
    gap: 0.125rem 0.625rem;
    grid-template-columns: auto minmax(0, 1fr) auto;
    list-style: none;
    padding: 0.5rem;

    &:hover { background: var(--hover); }
    a { color: inherit; font-weight: 600; min-width: 0; overflow: hidden; text-decoration: none; text-overflow: ellipsis; white-space: nowrap; }
    small { color: var(--muted); font-size: 0.75rem; grid-column: 2; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    button { grid-row: 1 / 3; grid-column: 3; }
`

const BulkBar = styled.div`
    align-items: center;
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 0.75rem;
    bottom: 0.5rem;
    box-shadow: 0 8px 24px rgb(0 0 0 / 16%);
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    padding: 0.5rem 0.75rem;
    position: sticky;
    z-index: 3;

    strong { font-size: 0.875rem; margin-right: auto; }
`

const HistorySearch = styled( SearchBox )`
    margin: 0.25rem 0.5rem;
`

/**
 * Every thread with triage built in: Needs you on top, then threads (sorted,
 * optionally grouped by repo, forks nested), the quiet drawer and history.
 * Shared by the desktop sidebar and the phone Threads tab.
 * @param {Object} props
 * @param {Function} [props.new_thread] - Open the new-thread sheet, optionally for a repo
 */
export function ThreadList( { new_thread } ) {

    const model = use_model()
    const { thread_id: open_id } = useParams()
    const cursor = use_store( state => state.ui.cursor )
    const selection = use_store( state => state.ui.selection )
    const query = use_store( state => state.ui.query || `` )
    const [ selecting, set_selecting ] = useState( false )
    const [ history_query, set_history_query ] = useState( `` )
    const { view, label_colors } = model.prefs

    // Needs-you rows lead; the threads list shows the rest
    const needs = model.needs.filter( row => matches( row, query ) )
    const needs_ids = new Set( needs.map( row => row.thread_id ) )
    const rest = sort_rows( model.active.filter( row => !needs_ids.has( row.thread_id ) && matches( row, query ) ), view.sort )
    const groups = view.group_repo ? group_rows( rest ).map( group => ( { ...group, rows: nest_forks( group.rows ) } ) ) : [ { key: `all`, rows: nest_forks( rest ) } ]
    const quiet = model.quiet.filter( row => !needs_ids.has( row.thread_id ) && matches( row, query ) )
    const history = model.history.filter( thread => matches( { name: thread.name || ``, labels: [], repo: thread.directory || ``, session: { title: thread.summary } }, history_query ) )

    // Publish the visible order so j/k walk exactly what the person sees
    const order = useMemo( () => [ ...needs, ...groups.flatMap( group => group.rows ), ...quiet ].map( row => row.thread_id ), [ needs, groups, quiet ] )
    const order_key = order.join( `,` )
    useEffect( () => set_ui( { order } ), [ order_key ] )

    const set_view = patch => patch_prefs( { view: { ...view, ...patch } } )
    const selected_sessions = model.rows.filter( row => selection.includes( row.thread_id ) ).map( row => row.session )
    const row_props = row => ( {
        active: row.thread_id === open_id,
        compact: view.density === `compact`,
        cursor: row.thread_id === cursor,
        label_colors,
        row,
        selected: selection.includes( row.thread_id ),
        selecting,
    } )

    return <Panel>

        { /* Search and view controls; every toggle is a synced pref */ }
        <Tools>
            <SearchBox>
                <Search aria-hidden="true" strokeWidth={ 1.5 } />
                <input aria-label="Search threads" data-search onChange={ event => set_ui( { query: event.target.value } ) } placeholder="Search threads" type="search" value={ query } />
                <kbd aria-hidden="true">/</kbd>
            </SearchBox>
            <Controls>
                <Segmented change={ sort => set_view( { sort } ) } label="Sort" options={ [ [ `recent`, `Recent` ], [ `state`, `State` ] ] } value={ view.sort } />
                <div>
                    <Toggle aria-label="Group by repo" aria-pressed={ view.group_repo } onClick={ () => set_view( { group_repo: !view.group_repo } ) } title="Group by repo"><FolderGit2 aria-hidden="true" strokeWidth={ 1.5 } /></Toggle>
                    <Toggle aria-label="Select threads" aria-pressed={ selecting } onClick={ () => {
                        set_selecting( !selecting )
                        set_ui( { selection: [] } )
                    } } title="Select threads"><ListChecks aria-hidden="true" strokeWidth={ 1.5 } /></Toggle>
                </div>
            </Controls>
        </Tools>

        { /* Needs you: ranked by the server (ask > stuck > auth > finished > dry) */ }
        <Section aria-labelledby="needs-heading">
            <h2 id="needs-heading">Needs you { needs.length > 0 && <Count>{ needs.length }</Count> }</h2>
            { needs.length === 0
                ? <Empty><CircleCheck aria-hidden="true" strokeWidth={ 1.5 } />Nothing needs you</Empty>
                : <ul>{ needs.map( row => <ThreadRow key={ row.thread_id } { ...row_props( row ) } /> ) }</ul> }
        </Section>

        { /* Threads */ }
        <Section aria-labelledby="threads-heading">
            <h2 id="threads-heading">Threads</h2>
            { rest.length === 0 && <Empty>{ query ? `No matching threads` : `No other live threads` }</Empty> }
            { groups.map( group => <div key={ group.key }>
                { view.group_repo && <RepoHeader>
                    <FolderGit2 aria-hidden="true" strokeWidth={ 1.5 } /><span>{ group.name }</span>
                    { new_thread && <Button $bare $icon aria-label={ `New thread in ${ group.name }` } onClick={ () => new_thread( { repo_key: group.rows[ 0 ]?.session.repo_key || group.key } ) } type="button"><Plus aria-hidden="true" strokeWidth={ 1.5 } /></Button> }
                </RepoHeader> }
                <ul>{ group.rows.map( row => <ThreadRow key={ row.thread_id } { ...row_props( row ) } /> ) }</ul>
            </div> ) }
        </Section>

        { /* Quiet drawer: parked threads, back on their next finished turn */ }
        <Section>
            <details>
                <summary><Moon aria-hidden="true" strokeWidth={ 1.5 } />Quiet { quiet.length > 0 && <span>· { quiet.length }</span> }<ChevronDown aria-hidden="true" strokeWidth={ 1.5 } /></summary>
                { quiet.length === 0 ? <Empty>Swipe a thread left or choose Move to quiet</Empty> : <ul>{ quiet.map( row => <ThreadRow key={ row.thread_id } { ...row_props( row ) } /> ) }</ul> }
            </details>
        </Section>

        { /* Recovery: interrupted sessions (reboot, crash), shown only when there are any */ }
        { model.recover.length > 0 && <Section>
            <details open>
                <summary><LifeBuoy aria-hidden="true" strokeWidth={ 1.5 } />Recover <span>· { model.recover.length }</span><ChevronDown aria-hidden="true" strokeWidth={ 1.5 } /></summary>
                <ul>
                    { model.recover.map( candidate => <HistoryRow key={ candidate.id }>
                        <StatusGlyph state="closed" />
                        <span>{ candidate.name || candidate.id }</span>
                        <small>{ candidate.blockers?.length ? candidate.blockers.join( ` · ` ) : `Interrupted; can continue where it stopped` }</small>
                        <Button $quiet disabled={ [ `blocked`, `skipped` ].includes( candidate.status ) } onClick={ () => recover( candidate ) } type="button"><LifeBuoy aria-hidden="true" strokeWidth={ 1.5 } />Recover</Button>
                    </HistoryRow> ) }
                </ul>
            </details>
        </Section> }

        { /* History drawer: closed threads, resumable */ }
        <Section>
            <details>
                <summary><History aria-hidden="true" strokeWidth={ 1.5 } />History { model.history.length > 0 && <span>· { model.history.length }</span> }<ChevronDown aria-hidden="true" strokeWidth={ 1.5 } /></summary>
                { model.history.length > 0 && <HistorySearch>
                    <Search aria-hidden="true" strokeWidth={ 1.5 } />
                    <input aria-label="Search history" onChange={ event => set_history_query( event.target.value ) } placeholder="Search closed threads" type="search" value={ history_query } />
                </HistorySearch> }
                { model.history.length === 0 && <Empty>{ model.fleet ? `No closed threads yet` : `History appears once the host dispatcher runs` }</Empty> }
                <ul>
                    { history.slice( 0, 60 ).map( thread => <HistoryRow key={ thread.thread_id }>
                        <StatusGlyph state="closed" />
                        <a href={ `/t/${ thread.thread_id }` } onClick={ event => {
                            event.preventDefault()
                            window.history.pushState( {}, ``, `/t/${ thread.thread_id }` )
                            window.dispatchEvent( new PopStateEvent( `popstate` ) )
                        } }>{ thread.name || thread.thread_id }</a>
                        <small>{ [ thread.directory, thread.closed_at && `closed ${ ago( thread.closed_at ) } ago` ].filter( Boolean ).join( ` · ` ) }</small>
                        <Button $quiet onClick={ () => resume( thread ) } type="button"><RotateCcw aria-hidden="true" strokeWidth={ 1.5 } />Resume</Button>
                    </HistoryRow> ) }
                </ul>
            </details>
        </Section>

        { /* Bulk actions over the selection */ }
        { selecting && <BulkBar aria-label="Bulk actions" role="toolbar">
            <strong>{ selection.length } selected</strong>
            <Button $quiet $icon aria-label="Mark read" disabled={ !selection.length } onClick={ () => bulk( `read`, selected_sessions ) } title="Mark read"><MailOpen aria-hidden="true" strokeWidth={ 1.5 } /></Button>
            <Button $quiet $icon aria-label="Freeze or unfreeze" disabled={ !selection.length } onClick={ () => bulk( `freeze`, selected_sessions ) } title="Freeze / unfreeze"><Snowflake aria-hidden="true" strokeWidth={ 1.5 } /></Button>
            <Button $quiet $icon aria-label="Restart" disabled={ !selection.length } onClick={ () => bulk( `restart`, selected_sessions ) } title="Restart"><RotateCcw aria-hidden="true" strokeWidth={ 1.5 } /></Button>
            <Button $quiet $icon aria-label="Archive" disabled={ !selection.length } onClick={ () => bulk( `archive`, selected_sessions ) } title="Archive"><Archive aria-hidden="true" strokeWidth={ 1.5 } /></Button>
            <Button $quiet $icon aria-label="Close selected" disabled={ !selection.length } onClick={ () => bulk( `close`, selected_sessions ) } title="Close"><Power aria-hidden="true" strokeWidth={ 1.5 } /></Button>
            <Button $bare $icon aria-label="Stop selecting" onClick={ () => {
                set_selecting( false )
                set_ui( { selection: [] } )
            } }><X aria-hidden="true" strokeWidth={ 1.5 } /></Button>
        </BulkBar> }

    </Panel>
}
