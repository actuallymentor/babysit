import { useEffect, useMemo, useRef, useState } from 'react'
import { useMatch } from 'react-router-dom'
import { ChevronDown, CircleCheck, FolderGit2, History, LifeBuoy, ListChecks, Moon, Plus, Repeat, RotateCcw, Search, SlidersHorizontal, Snowflake, Power, Archive, MailOpen, X } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { Count } from '../atoms/Badge.jsx'
import { Segmented } from '../atoms/Segmented.jsx'
import { Switch } from '../atoms/Switch.jsx'
import { StatusGlyph } from '../atoms/StatusGlyph.jsx'
import { ClosedRow, ThreadRow } from '../molecules/ThreadRow.jsx'
import { NeedsToggles } from '../molecules/NeedsToggles.jsx'
import { group_rows, is_loop, matches, nest_forks, sort_rows } from '../../modules/triage.js'
import { use_model } from '../../modules/triage.js'
import { use_calm_order, use_freeze } from '../../hooks/use_calm_order.js'
import { patch_prefs, set_ui, use_store } from '../../modules/store.js'
import { bulk, recover, resume } from '../../modules/actions.js'
import { ago, clock, day_time, disk_size } from '../../modules/format.js'

const Panel = styled.div`
    display: grid;
    gap: 0.75rem;
    grid-template-columns: minmax(0, 1fr);
    padding-bottom: 1rem;
`

// Search plus one View button: the rarely changed list options live behind it
const Tools = styled.div`
    align-items: center;
    display: flex;
    gap: 0.25rem;

    > label { flex: 1; min-width: 0; }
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

const ViewAnchor = styled.div`
    position: relative;
`

const ViewButton = styled( Button ).attrs( { $bare: true, $icon: true, type: `button` } )`
    color: ${ ( { 'aria-expanded': open, $changed } ) => open || $changed ? `var(--primary)` : `var(--muted)` };
    background: ${ ( { 'aria-expanded': open } ) => open ? `var(--soft)` : `transparent` };
`

const ViewPanel = styled.div`
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 0.75rem;
    box-shadow: 0 8px 24px rgb(0 0 0 / 14%);
    display: grid;
    gap: 0.5rem;
    padding: 0.75rem;
    position: absolute;
    right: 0;
    top: calc(100% + 0.375rem);
    width: 15rem;
    z-index: 5;

    > div:first-child { align-items: center; display: flex; justify-content: space-between; }
    > div:first-child span { font-weight: 500; }
    > button { justify-content: flex-start; }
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
    > details > summary > small { color: var(--muted); font-size: 0.75rem; font-weight: 600; letter-spacing: 0; margin-left: auto; text-transform: none; }
    > details > summary > small + svg:last-child { margin-left: 0.25rem; }
    > details[open] > summary > svg:last-child { transform: none; }
    ul { display: grid; gap: 0.125rem; margin: 0; padding: 0; }
`

// Needs you keeps its heading right above the list; the toggles sit in the corner
const NeedsSection = styled( Section )`
    position: relative;
`

const Corner = styled.div`
    display: flex;
    position: absolute;
    right: 1.75rem;
    top: 0.3125rem;
`

const LoopCount = styled( Count )`
    background: var(--loop);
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
 * View options in one popover: sort, group by repo and bulk select. Outside click and Escape close it without
 * undoing anything.
 */
function ViewMenu( { view, set_view, selecting, toggle_selecting } ) {
    const [ open, set_open ] = useState( false )
    const anchor = useRef( null )

    useEffect( () => {
        if( !open ) return
        const outside = event => !anchor.current?.contains( event.target ) && set_open( false )
        const escape = event => event.key === `Escape` && set_open( false )
        document.addEventListener( `pointerdown`, outside )
        document.addEventListener( `keydown`, escape )
        return () => {
            document.removeEventListener( `pointerdown`, outside )
            document.removeEventListener( `keydown`, escape )
        }
    }, [ open ] )

    return <ViewAnchor ref={ anchor }>
        <ViewButton $changed={ view.sort !== `recent` || !view.group_repo } aria-expanded={ open } aria-haspopup="dialog" aria-label="View options" onClick={ () => set_open( !open ) } title="View options">
            <SlidersHorizontal aria-hidden="true" strokeWidth={ 1.5 } />
        </ViewButton>
        { open && <ViewPanel aria-label="View options" role="dialog">
            <div>
                <span>Sort</span>
                <Segmented change={ sort => set_view( { sort } ) } label="Sort" options={ [ [ `recent`, `Recent` ], [ `state`, `State` ] ] } value={ view.sort } />
            </div>
            <Switch change={ group_repo => set_view( { group_repo } ) } checked={ view.group_repo } label="Group by repo" />
            <Button $bare aria-pressed={ selecting } onClick={ () => {
                toggle_selecting()
                set_open( false )
            } } type="button">
                <ListChecks aria-hidden="true" strokeWidth={ 1.5 } />{ selecting ? `Stop selecting` : `Select threads` }
            </Button>
        </ViewPanel> }
    </ViewAnchor>
}

// Soonest known next run across loops (repeat timers publish no time yet)
const soonest = rows => rows.map( row => row.session.queue.next_at ).filter( Boolean ).sort()[ 0 ] || null

// Line 2 of an archived thread (after when it wakes): repo, queue and disk
const archive_details = thread => [
    ( thread.directory || `` ).split( `/` ).filter( Boolean ).pop(),
    thread.queue.count > 0 && `${ thread.queue.count } queued`,
    disk_size( thread.disk_bytes ),
]

const open_closed = thread_id => event => {
    event.preventDefault()
    window.history.pushState( {}, ``, `/t/${ thread_id }` )
    window.dispatchEvent( new PopStateEvent( `popstate` ) )
}

/**
 * Every thread with triage built in: Needs you on top (with the + Loops /
 * + Quiet toggles), then threads (sorted, optionally grouped by repo, forks
 * nested), loops, the quiet drawer, archive and history. Repo groups keep a
 * calm order, and nothing reorders while the pointer is over the list or for
 * 5 s after a click in it. Shared by the desktop sidebar and the phone Threads tab.
 * @param {Object} props
 * @param {Function} [props.new_thread] - Open the new-thread sheet, optionally for a repo
 */
export function ThreadList( { new_thread } ) {

    const model = use_model()
    // The list renders outside <Routes>, so match the path instead of useParams
    const open_id = useMatch( `/t/:thread_id` )?.params.thread_id
    const cursor = use_store( state => state.ui.cursor )
    const selection = use_store( state => state.ui.selection )
    const query = use_store( state => state.ui.query || `` )
    const [ selecting, set_selecting ] = useState( false )
    const [ history_query, set_history_query ] = useState( `` )
    const [ frozen, freeze_bind ] = use_freeze()
    const { view, label_colors } = model.prefs

    // Needs-you rows lead; loops get their own section; the threads list shows the rest
    const needs_ids = new Set( model.needs.map( row => row.thread_id ) )
    const visible = row => !needs_ids.has( row.thread_id ) && matches( row, query )
    const rest = sort_rows( model.active.filter( row => visible( row ) && !is_loop( row.session ) ), view.sort )
    const natural_groups = view.group_repo ? group_rows( rest ) : [ { key: `all`, rows: rest } ]

    // Calm order: groups settle with a margin; frozen while pointing at the list
    const calm = use_calm_order( {
        groups: natural_groups,
        lists: {
            needs: model.needs.filter( row => matches( row, query ) ),
            loops: sort_rows( model.loops.filter( visible ), `recent` ),
            quiet: model.quiet.filter( visible ),
        },
    }, frozen )
    const { needs, loops, quiet } = calm.lists
    const groups = calm.groups.map( group => ( { ...group, rows: nest_forks( group.rows ) } ) )
    const next_loop = soonest( loops )

    // Closed threads: archived ones (clone kept, wake triggers) apart from plain history
    const { archive } = model
    const archive_bytes = archive.reduce( ( total, thread ) => total + ( thread.disk_bytes || 0 ), 0 )
    const closed = model.history.filter( thread => !thread.archived )
    const history = closed.filter( thread => matches( { name: thread.name || ``, labels: [], repo: thread.directory || ``, session: { title: thread.summary } }, history_query ) )

    // Publish the visible order so j/k walk exactly what the person sees
    const order = useMemo( () => [ ...needs, ...groups.flatMap( group => group.rows ), ...loops, ...quiet ].map( row => row.thread_id ), [ needs, groups, loops, quiet ] )
    const order_key = order.join( `,` )
    useEffect( () => set_ui( { order } ), [ order_key ] )

    const set_view = patch => patch_prefs( { view: { ...view, ...patch } } )
    const toggle_selecting = () => {
        set_selecting( !selecting )
        set_ui( { selection: [] } )
    }
    const selected_sessions = model.rows.filter( row => selection.includes( row.thread_id ) ).map( row => row.session )
    const row_props = ( row, context = `list` ) => ( {
        active: row.thread_id === open_id,
        compact: view.density === `compact`,
        context,
        cursor: row.thread_id === cursor,
        label_colors,
        row,
        selected: selection.includes( row.thread_id ),
        selecting,
    } )

    return <Panel { ...freeze_bind } data-frozen={ frozen || undefined }>

        { /* Search plus the View popover; every option is a synced pref */ }
        <Tools>
            <SearchBox>
                <Search aria-hidden="true" strokeWidth={ 1.5 } />
                <input aria-label="Search threads" data-search onChange={ event => set_ui( { query: event.target.value } ) } placeholder="Search threads" type="search" value={ query } />
                <kbd aria-hidden="true">/</kbd>
            </SearchBox>
            <ViewMenu selecting={ selecting } set_view={ set_view } toggle_selecting={ toggle_selecting } view={ view } />
        </Tools>

        { /* Needs you: ranked by the server (ask > stuck > auth > finished > dry); loops and quiet threads only when toggled in */ }
        <NeedsSection aria-labelledby="needs-heading">
            <details open>
                <summary id="needs-heading">Needs you { needs.length > 0 && <Count>{ needs.length }</Count> }<ChevronDown aria-hidden="true" strokeWidth={ 1.5 } /></summary>
                { needs.length === 0
                    ? <Empty><CircleCheck aria-hidden="true" strokeWidth={ 1.5 } />Nothing needs you</Empty>
                    : <ul>{ needs.map( row => <ThreadRow key={ row.thread_id } { ...row_props( row, `needs` ) } /> ) }</ul> }
            </details>
            <Corner><NeedsToggles /></Corner>
        </NeedsSection>

        { /* Threads, grouped by repo; loops live in their own section below */ }
        <Section aria-labelledby="threads-heading">
            <details open>
                <summary id="threads-heading">Threads { rest.length > 0 && <span>· { rest.length }</span> }<ChevronDown aria-hidden="true" strokeWidth={ 1.5 } /></summary>
                { rest.length === 0 && <Empty>{ query ? `No matching threads` : `No other live threads` }</Empty> }
                { groups.map( group => <div key={ group.key }>
                    { view.group_repo && <RepoHeader>
                        <FolderGit2 aria-hidden="true" strokeWidth={ 1.5 } /><span>{ group.name }</span>
                        { new_thread && <Button $bare $icon aria-label={ `New thread in ${ group.name }` } onClick={ () => new_thread( { repo_key: group.rows[ 0 ]?.session.repo_key || group.key } ) } type="button"><Plus aria-hidden="true" strokeWidth={ 1.5 } /></Button> }
                    </RepoHeader> }
                    <ul>{ group.rows.map( row => <ThreadRow key={ row.thread_id } { ...row_props( row, view.group_repo ? `grouped` : `list` ) } /> ) }</ul>
                </div> ) }
            </details>
        </Section>

        { /* Loops: repeat-queue sessions, out of the repo groups */ }
        { loops.length > 0 && <Section aria-labelledby="loops-heading">
            <details open>
                <summary id="loops-heading">
                    <Repeat aria-hidden="true" strokeWidth={ 1.5 } />Loops <LoopCount>{ loops.length }</LoopCount>
                    { /* A clock time stays true without a ticking render */ }
                    { next_loop && <small>next { clock( next_loop ) }</small> }
                    <ChevronDown aria-hidden="true" strokeWidth={ 1.5 } />
                </summary>
                <ul>{ loops.map( row => <ThreadRow key={ row.thread_id } { ...row_props( row ) } /> ) }</ul>
            </details>
        </Section> }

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

        { /* Archive drawer: closed threads with their clone kept; open one to wake it */ }
        { archive.length > 0 && <Section>
            <details>
                <summary><Archive aria-hidden="true" strokeWidth={ 1.5 } />Archive <span>· { archive.length }{ archive_bytes > 0 && ` · ${ disk_size( archive_bytes ) }` }</span><ChevronDown aria-hidden="true" strokeWidth={ 1.5 } /></summary>
                <ul>
                    { archive.map( thread => <ClosedRow
                        active={ thread.thread_id === open_id }
                        at={ thread.archived.at || thread.closed_at }
                        details={ archive_details( thread ) }
                        key={ thread.thread_id }
                        state="archived"
                        thread_id={ thread.thread_id }
                        title={ thread.name || thread.thread_id }
                        word={ thread.archived.wake_at ? `Wakes ${ day_time( thread.archived.wake_at ) }` : `` }
                    /> ) }
                </ul>
            </details>
        </Section> }

        { /* History drawer: closed threads, resumable */ }
        <Section>
            <details>
                <summary><History aria-hidden="true" strokeWidth={ 1.5 } />History { closed.length > 0 && <span>· { closed.length }</span> }<ChevronDown aria-hidden="true" strokeWidth={ 1.5 } /></summary>
                { closed.length > 0 && <HistorySearch>
                    <Search aria-hidden="true" strokeWidth={ 1.5 } />
                    <input aria-label="Search history" onChange={ event => set_history_query( event.target.value ) } placeholder="Search closed threads" type="search" value={ history_query } />
                </HistorySearch> }
                { closed.length === 0 && <Empty>{ model.fleet ? `No closed threads yet` : `History appears once the host dispatcher runs` }</Empty> }
                <ul>
                    { history.slice( 0, 60 ).map( thread => <HistoryRow key={ thread.thread_id }>
                        <StatusGlyph state="closed" />
                        <a href={ `/t/${ thread.thread_id }` } onClick={ open_closed( thread.thread_id ) }>{ thread.name || thread.thread_id }</a>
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
            <Button $bare $icon aria-label="Stop selecting" onClick={ toggle_selecting }><X aria-hidden="true" strokeWidth={ 1.5 } /></Button>
        </BulkBar> }

    </Panel>
}
