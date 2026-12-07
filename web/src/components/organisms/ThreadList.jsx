import { useEffect, useRef, useState } from 'react'
import { useMatch } from 'react-router-dom'
import { Archive, ChevronDown, FolderGit2, History, LifeBuoy, ListChecks, MailOpen, Plus, Power, Repeat, RotateCcw, SlidersHorizontal, Snowflake, StickyNote, X } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { Count } from '../atoms/Badge.jsx'
import { Segmented } from '../atoms/Segmented.jsx'
import { Switch } from '../atoms/Switch.jsx'
import { StatusGlyph } from '../atoms/StatusGlyph.jsx'
import { ClosedRow, ThreadRow } from '../molecules/ThreadRow.jsx'
import { NeedsToggles } from '../molecules/NeedsToggles.jsx'
import { group_rows, is_loop, matches, nest_forks, row_tier, sort_rows } from '../../modules/triage.js'
import { use_model } from '../../modules/triage.js'
import { use_calm_order, use_freeze } from '../../hooks/use_calm_order.js'
import { use_section_open } from '../../hooks/use_section_open.js'
import { patch_prefs, set_ui, use_store } from '../../modules/store.js'
import { bulk, dismiss, recover, resume } from '../../modules/actions.js'
import { ago, clock, day_time, disk_size } from '../../modules/format.js'

const Panel = styled.div`
    display: grid;
    gap: 0.75rem;
    grid-template-columns: minmax(0, 1fr);
    padding-bottom: 1rem;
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
    > details > summary > span { font-weight: 600; letter-spacing: 0; }
    > details > summary { cursor: pointer; list-style: none; min-height: 2rem; }
    > details > summary::-webkit-details-marker { display: none; }
    > details > summary > svg:last-child { margin-left: auto; transform: rotate(-90deg); transition: transform 160ms ease; }
    > details > summary > small { color: var(--muted); font-size: 0.75rem; font-weight: 600; letter-spacing: 0; margin-left: auto; text-transform: none; }
    > details > summary > small + svg:last-child { margin-left: 0.25rem; }
    > details[open] > summary > svg:last-child { transform: none; }
    ul { display: grid; gap: 0.125rem; margin: 0; padding: 0; }
`

// Needs you and Threads keep their heading right above the list; tools sit in the corner
const CornerSection = styled( Section )`
    position: relative;
`

const Corner = styled.div`
    align-items: center;
    display: flex;
    height: 2rem;
    position: absolute;
    right: 1.75rem;
    top: 0.25rem;
`

const GroupToggle = styled( Button ).attrs( { $bare: true, $icon: true, type: `button` } )`
    color: ${ ( { $on } ) => $on ? `var(--primary)` : `var(--muted)` };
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
    small[data-note] { align-items: center; color: var(--note-text, var(--warning-text)); display: flex; gap: 0.3rem; }
    small[data-note] svg { flex-shrink: 0; height: 0.75rem; width: 0.75rem; }
    button { grid-row: 1 / 3; grid-column: 3; }
`

// One line, like the History row links
const RecoverName = styled.span`
    font-weight: 600;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
`

// Recover + Dismiss share the row's action column (0.5rem keeps hit areas apart)
const RowActions = styled.span`
    align-items: center;
    display: flex;
    gap: 0.5rem;
    grid-column: 3;
    grid-row: 1 / 3;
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
        <ViewButton $changed={ view.sort !== `recent` } aria-expanded={ open } aria-haspopup="dialog" aria-label="View options" onClick={ () => set_open( !open ) } title="View options">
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

// A closed thread through the same filter as live rows
const closed_matches = ( thread, query ) => matches( { name: thread.name || ``, labels: [], repo: thread.directory || ``, session: { title: thread.summary } }, query )

/** Note to self for a thread id, from host prefs ('' when none). */
export const note_for = ( prefs, thread_id ) => prefs.notes?.[ thread_id ]?.text || ``

/**
 * The sidebar's sections as plain lists, without calm ordering: shared by
 * the collapsed rail's flyouts. Every list honours the search query.
 * @param {Object} model - Triage model
 * @param {string} [query] - Search text
 */
export const section_lists = ( model, query = `` ) => {
    const needs_ids = new Set( model.needs.map( row => row.thread_id ) )
    const visible = row => !needs_ids.has( row.thread_id ) && matches( row, query )
    return {
        needs: model.needs.filter( row => matches( row, query ) ),
        threads: sort_rows( model.active.filter( row => visible( row ) && !is_loop( row.session ) ), model.prefs.view.sort ),
        loops: sort_rows( model.loops.filter( visible ), `recent` ),
        archive: model.archive.filter( thread => closed_matches( thread, query ) ),
        history: model.history.filter( thread => !thread.archived && closed_matches( thread, query ) ),
        recover: model.recover,
    }
}

/** Archive drawer rows (shared by the sidebar and the rail flyout). */
export function ArchiveRows( { threads, open_id, prefs } ) {
    return <ul>
        { threads.map( thread => <ClosedRow
            active={ thread.thread_id === open_id }
            at={ thread.archived.at || thread.closed_at }
            details={ archive_details( thread ) }
            key={ thread.thread_id }
            note={ note_for( prefs, thread.thread_id ) }
            state="archived"
            thread_id={ thread.thread_id }
            title={ thread.name || thread.thread_id }
            word={ thread.archived.wake_at ? `Wakes ${ day_time( thread.archived.wake_at ) }` : `` }
        /> ) }
    </ul>
}

/** History rows: closed threads, resumable; a note to self replaces the details. */
export function HistoryRows( { threads, prefs } ) {
    return <ul>
        { threads.slice( 0, 60 ).map( thread => {
            const note = note_for( prefs, thread.thread_id )
            return <HistoryRow key={ thread.thread_id }>
                <StatusGlyph state="closed" />
                <a href={ `/t/${ thread.thread_id }` } onClick={ open_closed( thread.thread_id ) }>{ thread.name || thread.thread_id }</a>
                { note
                    ? <small data-note title={ note }><StickyNote aria-label="Note to self" strokeWidth={ 1.5 } />{ note }</small>
                    : <small>{ [ thread.directory, thread.closed_at && `closed ${ ago( thread.closed_at ) } ago` ].filter( Boolean ).join( ` · ` ) }</small> }
                <Button $quiet onClick={ () => resume( thread ) } type="button"><RotateCcw aria-hidden="true" strokeWidth={ 1.5 } />Resume</Button>
            </HistoryRow>
        } ) }
    </ul>
}

/** Recover rows: interrupted sessions (reboot, crash). */
export function RecoverRows( { candidates } ) {

    // Older hosts don't know `dismiss`; ids clicked stay disabled until the row clears
    const can_dismiss = use_model().fleet?.host_kinds?.includes( `dismiss` )
    const [ dismissing, set_dismissing ] = useState( () => new Set() )
    const on_dismiss = candidate => {
        set_dismissing( ids => new Set( ids ).add( candidate.id ) )
        dismiss( candidate )
    }

    return <ul>
        { candidates.map( candidate => <HistoryRow key={ candidate.id }>
            <StatusGlyph state="closed" />
            <RecoverName>{ candidate.name || candidate.id }</RecoverName>
            <small>{ candidate.blockers?.length ? candidate.blockers.join( ` · ` ) : `Interrupted; can continue where it stopped` }</small>
            <RowActions>
                <Button $quiet disabled={ [ `blocked`, `skipped` ].includes( candidate.status ) } onClick={ () => recover( candidate ) } type="button"><LifeBuoy aria-hidden="true" strokeWidth={ 1.5 } />Recover</Button>
                { can_dismiss && <Button $bare $icon aria-label={ `Dismiss ${ candidate.name || `session` }` } disabled={ dismissing.has( candidate.id ) } onClick={ () => on_dismiss( candidate ) } title="Dismiss: never recover" type="button"><X aria-hidden="true" strokeWidth={ 1.5 } /></Button> }
            </RowActions>
        </HistoryRow> ) }
    </ul>
}

/**
 * Every thread with triage built in: Needs you on top (only when something
 * does, with the + Loops toggle), then threads (sorted, optionally grouped by
 * repo, forks nested; parked ones muted in place), loops, archive and history.
 * Every section remembers being folded. The search query filters them all.
 * Repo groups keep a calm order, and nothing reorders while the pointer is
 * over the list or for 5 s after a click in it. Shared by the desktop sidebar
 * and the phone Threads tab (which carries its own search button).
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
    const [ frozen, freeze_bind ] = use_freeze()
    const { view } = model.prefs

    // Folded sections stay folded (per device)
    const needs_open = use_section_open( `needs` )
    const threads_open = use_section_open( `threads` )
    const loops_open = use_section_open( `loops` )
    const recover_open = use_section_open( `recover` )
    const archive_open = use_section_open( `archive`, false )
    const history_open = use_section_open( `history`, false )

    // Needs-you rows lead; loops get their own section; the threads list shows the rest
    const lists = section_lists( model, query )
    const natural_groups = view.group_repo ? group_rows( lists.threads ) : [ { key: `all`, rows: lists.threads } ]

    // Calm order: groups and rows settle with a margin (rows: minutes; pins and
    // State columns still win at once); frozen while pointing at the list
    const calm = use_calm_order( {
        groups: natural_groups,
        lists: { needs: lists.needs, loops: lists.loops },
        tier_of: row_tier( view.sort ),
        settled: { loops: row_tier( `recent` ) },
    }, frozen )
    const { needs, loops } = calm.lists
    const groups = calm.groups.map( group => ( { ...group, rows: nest_forks( group.rows ) } ) )
    const next_loop = soonest( loops )

    // Closed threads: archived ones (clone kept, wake triggers) apart from plain history
    const { archive, history } = lists
    const archive_bytes = archive.reduce( ( total, thread ) => total + ( thread.disk_bytes || 0 ), 0 )

    // Publish the visible order so j/k walk exactly what the person sees
    // Folded sections are out of reach: j/k and its shortcuts act only on rows the person can see
    const order = [
        ...needs_open.open ? needs : [],
        ...threads_open.open ? groups.flatMap( group => group.rows ) : [],
        ...loops_open.open ? loops : [],
    ].map( row => row.thread_id )
    const order_key = order.join( `,` )
    useEffect( () => set_ui( ui => ( { order, ...ui.cursor && !order.includes( ui.cursor ) && { cursor: null } } ) ), [ order_key ] )
    // Unmounted (rail, other tab): j/k must not walk a list nobody sees
    useEffect( () => () => set_ui( { order: [], cursor: null } ), [] )

    const set_view = patch => patch_prefs( { view: { ...view, ...patch } } )
    const toggle_selecting = () => {
        set_selecting( !selecting )
        set_ui( { selection: [] } )
    }
    const selected_sessions = model.rows.filter( row => selection.includes( row.thread_id ) ).map( row => row.session )
    const row_props = ( row, context = `list` ) => ( {
        active: row.thread_id === open_id,
        context,
        cursor: row.thread_id === cursor,
        row,
        selected: selection.includes( row.thread_id ),
        selecting,
    } )

    return <Panel { ...freeze_bind } data-frozen={ frozen || undefined }>

        { /* Phone: the Threads tab has no sidebar header, so search sits on top */ }

        { /* Needs you: only when something does; ranked by the server (ask > stuck > auth > finished > dry) */ }
        { needs.length > 0 && <CornerSection aria-labelledby="needs-heading">
            <details { ...needs_open }>
                <summary id="needs-heading">Needs you <Count>{ needs.length }</Count><ChevronDown aria-hidden="true" strokeWidth={ 1.5 } /></summary>
                <ul>{ needs.map( row => <ThreadRow key={ row.thread_id } { ...row_props( row, `needs` ) } /> ) }</ul>
            </details>
            <Corner><NeedsToggles /></Corner>
        </CornerSection> }

        { /* Threads, grouped by repo; loops live in their own section below; view options in the corner */ }
        <CornerSection aria-labelledby="threads-heading">
            <details { ...threads_open }>
                <summary id="threads-heading">Threads { lists.threads.length > 0 && <span>· { lists.threads.length }</span> }<ChevronDown aria-hidden="true" strokeWidth={ 1.5 } /></summary>
                { lists.threads.length === 0 && <Empty>{ query ? `No matching threads` : `No other live threads` }</Empty> }
                { groups.map( group => <div key={ group.key }>
                    { view.group_repo && <RepoHeader>
                        <FolderGit2 aria-hidden="true" strokeWidth={ 1.5 } /><span>{ group.name }</span>
                        { new_thread && <Button $bare $icon aria-label={ `New thread in ${ group.name }` } onClick={ () => new_thread( { repo_key: group.rows[ 0 ]?.session.repo_key || group.key } ) } type="button"><Plus aria-hidden="true" strokeWidth={ 1.5 } /></Button> }
                    </RepoHeader> }
                    <ul>{ group.rows.map( row => <ThreadRow key={ row.thread_id } { ...row_props( row, view.group_repo ? `grouped` : `list` ) } /> ) }</ul>
                </div> ) }
            </details>
            <Corner>
                { /* One click between repo groups and one flat list; the same synced pref as the View menu */ }
                <GroupToggle $on={ view.group_repo } aria-label="Group by repo" aria-pressed={ view.group_repo } onClick={ () => set_view( { group_repo: !view.group_repo } ) } title={ view.group_repo ? `Grouped by repo: show one list` : `Group by repo` }>
                    <FolderGit2 aria-hidden="true" strokeWidth={ 1.5 } />
                </GroupToggle>
                <ViewMenu selecting={ selecting } set_view={ set_view } toggle_selecting={ toggle_selecting } view={ view } />
            </Corner>
        </CornerSection>

        { /* Loops: repeat-queue sessions, out of the repo groups */ }
        { loops.length > 0 && <Section aria-labelledby="loops-heading">
            <details { ...loops_open }>
                <summary id="loops-heading">
                    <Repeat aria-hidden="true" strokeWidth={ 1.5 } />Loops <span>· { loops.length }</span>
                    { /* A clock time stays true without a ticking render */ }
                    { next_loop && <small>next { clock( next_loop ) }</small> }
                    <ChevronDown aria-hidden="true" strokeWidth={ 1.5 } />
                </summary>
                <ul>{ loops.map( row => <ThreadRow key={ row.thread_id } { ...row_props( row ) } /> ) }</ul>
            </details>
        </Section> }

        { /* Recovery: interrupted sessions (reboot, crash), shown only when there are any */ }
        { model.recover.length > 0 && <Section>
            <details { ...recover_open }>
                <summary><LifeBuoy aria-hidden="true" strokeWidth={ 1.5 } />Recover <span>· { model.recover.length }</span><ChevronDown aria-hidden="true" strokeWidth={ 1.5 } /></summary>
                <RecoverRows candidates={ model.recover } />
            </details>
        </Section> }

        { /* Archive drawer: closed threads with their clone kept; open one to wake it */ }
        { archive.length > 0 && <Section>
            <details { ...archive_open }>
                <summary><Archive aria-hidden="true" strokeWidth={ 1.5 } />Archive <span>· { archive.length }{ archive_bytes > 0 && ` · ${ disk_size( archive_bytes ) }` }</span><ChevronDown aria-hidden="true" strokeWidth={ 1.5 } /></summary>
                <ArchiveRows open_id={ open_id } prefs={ model.prefs } threads={ archive } />
            </details>
        </Section> }

        { /* History drawer: closed threads, resumable; the search above filters it too */ }
        <Section>
            <details { ...history_open }>
                <summary><History aria-hidden="true" strokeWidth={ 1.5 } />History { history.length > 0 && <span>· { history.length }</span> }<ChevronDown aria-hidden="true" strokeWidth={ 1.5 } /></summary>
                { history.length === 0 && <Empty>{ query ? `No matching closed threads` : model.fleet ? `No closed threads yet` : `History appears once the host dispatcher runs` }</Empty> }
                <HistoryRows prefs={ model.prefs } threads={ history } />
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
