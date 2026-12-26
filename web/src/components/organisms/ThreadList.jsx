import { Fragment, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { useMatch } from 'react-router-dom'
import { Archive, ChevronDown, FolderGit2, Folders, History, LifeBuoy, ListChecks, ListEnd, MailOpen, Plus, Power, Repeat, RotateCcw, SlidersHorizontal, Snowflake, StickyNote, X } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { Count } from '../atoms/Badge.jsx'
import { Segmented } from '../atoms/Segmented.jsx'
import { Switch } from '../atoms/Switch.jsx'
import { StatusGlyph } from '../atoms/StatusGlyph.jsx'
import { ClosedRow, ThreadRow } from '../molecules/ThreadRow.jsx'
import { GroupRow } from '../molecules/GroupRow.jsx'
import { QueuedRows } from '../molecules/QueuedThread.jsx'
import { AllUsersToggle, NeedsToggles } from '../molecules/NeedsToggles.jsx'
import { cluster_groups, flat_items, group_of, group_rows, is_loop, nest_forks, row_matcher, row_tier, sort_rows } from '../../modules/triage.js'
import { closed_facts, compile_query } from '../../modules/query.js'
import { SECTION_VIEWS, group_closed, next_score, patch_section, repo_label, section_view, sort_archive, sort_keys, sort_loops, sort_needs } from '../../modules/sections.js'
import { use_model } from '../../modules/triage.js'
import { use_calm_order, use_freeze } from '../../hooks/use_calm_order.js'
import { use_folded_repos, use_section_open } from '../../hooks/use_section_open.js'
import { patch_prefs, set_ui, use_store } from '../../modules/store.js'
import { bulk, dismiss, recover, resume } from '../../modules/actions.js'
import { ago, clock, day_time, disk_size } from '../../modules/format.js'

const Panel = styled.div`
    container: thread-list / inline-size;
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
    grid-template-columns: minmax(0, 1fr);
    padding: 0.75rem;
    position: absolute;
    /* Out to the section's edge (past Corner's inset), so an 18rem sidebar fits it whole */
    right: -1.75rem;
    top: calc(100% + 0.375rem);
    /* Never wider than the list, nor taller than its room there (ViewMenu measures) */
    max-width: 100cqi;
    overflow-y: auto;
    width: 16.5rem;

    /* Low in the sidebar: open upward so the scroller doesn't clip it */
    &[data-up] { bottom: calc(100% + 0.375rem); top: auto; }
    z-index: 5;

    > div:first-child { align-items: center; display: flex; flex-wrap: wrap; gap: 0.375rem; justify-content: space-between; }
    > div:first-child span { flex-shrink: 0; font-weight: 500; }
    > button { justify-content: flex-start; }
`

const Section = styled.section`
    display: grid;
    gap: 0.125rem;
    /* Columns that can shrink: a long group title truncates instead of widening the list */
    grid-template-columns: minmax(0, 1fr);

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
        white-space: nowrap;
    }
    > h2 svg, > details > summary svg { height: 0.875rem; width: 0.875rem; }
    > details > summary > span { font-weight: 600; letter-spacing: 0; }
    > details > summary { cursor: pointer; list-style: none; min-height: 2rem; }
    > details > summary::-webkit-details-marker { display: none; }
    > details > summary > svg:last-child { flex-shrink: 0; margin-left: auto; transform: rotate(-90deg); transition: transform 160ms ease; }
    > details > summary > small { color: var(--muted); font-size: 0.75rem; font-weight: 600; letter-spacing: 0; margin-left: auto; text-transform: none; }
    > details > summary > small + svg:last-child { margin-left: 0.25rem; }
    > details[open] > summary > svg:last-child { transform: none; }
    ul { display: grid; gap: 0.125rem; grid-template-columns: minmax(0, 1fr); margin: 0; padding: 0; }
`

// Tools on a line of their own under the heading, which grows to hold them
const tools_below = `
    > details > summary { min-height: 4.25rem; padding-bottom: 2.25rem; }
    && > details > summary > :nth-last-child(2) { margin-right: 0; }
    > div:last-child { top: 2.25rem; }
`

// Sections with view tools keep their heading right above the list; tools sit in the corner
const CornerSection = styled( Section )`
    position: relative;

    /* Loops' next-run time stays by the title, clear of the corner tools */
    > details > summary > small { margin-left: 0.25rem; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    > details > summary > small + svg:last-child { margin-left: auto; }
    > details > summary > :is(svg, ${ Count }) { flex-shrink: 0; }
    > details > summary > span:not(${ Count }) { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    > details > summary > span:has(+ small) { flex-shrink: 0; }
    /* What comes last before the chevron stops short of the tools */
    > details > summary > :is(small, span):nth-last-child(2) { margin-right: 4rem; }

    /* An 18rem sidebar: the next run's time needs the icon's room */
    @container thread-list (max-width: 18rem) { > details > summary:has(> small) > svg:first-child { display: none; } }

    /* No room beside the heading: enlarged text in a tablet's sidebar, or the wide All users toggle */
    @container thread-list (max-width: 16.5rem) { ${ tools_below } }
    @container thread-list (max-width: 18rem) { &:has([data-chips='users']) { ${ tools_below } } }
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
    > small { font-size: 0.75rem; font-variant-numeric: tabular-nums; }
    > small:last-child { padding-right: 0.5rem; }
`

// Fold chevron of a repo group: points right while folded
const FoldButton = styled.button.attrs( { type: `button` } )`
    align-items: center;
    background: transparent;
    border: 0;
    border-radius: 0.375rem;
    color: inherit;
    cursor: pointer;
    display: inline-flex;
    height: 1.5rem;
    justify-content: center;
    margin-left: -0.375rem;
    padding: 0;
    width: 1.5rem;

    &:hover { background: var(--hover); color: var(--text); }
    &:focus-visible { box-shadow: 0 0 0 3px var(--halo); outline: none; }
    svg { height: 0.875rem; transition: transform 160ms ease; width: 0.875rem; }
    svg[data-folded] { transform: rotate(-90deg); }
    @media (prefers-reduced-motion: reduce) { svg { transition: none; } }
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

// Names need the room in a narrow list (tablet sidebar, flyout, small phone): there the action shows its icon only
const HistoryRow = styled.li`
    --behind: var(--surface-sidebar, var(--background));
    align-items: center;
    background: var(--behind);
    border-radius: 0.5rem;
    container: history-row / inline-size;
    display: grid;
    gap: 0.125rem 0.625rem;
    grid-template-columns: auto minmax(0, 1fr) auto;
    list-style: none;
    padding: 0.5rem;
    transition: background 160ms ease;

    &:hover { --behind: var(--hover); }
    a { color: inherit; font-weight: 600; min-width: 0; overflow: hidden; text-decoration: none; text-overflow: ellipsis; white-space: nowrap; }
    small { color: var(--muted); font-size: 0.75rem; grid-column: 2; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    small[data-note] { align-items: center; color: var(--note-text, var(--warning-text)); display: flex; gap: 0.3rem; }
    small[data-note] svg { flex-shrink: 0; height: 0.75rem; width: 0.75rem; }
    small[data-note] > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    button { grid-row: 1 / 3; grid-column: 3; }
    @container history-row (max-width: 19rem) {
        button { padding: 0; width: 2rem; }
        button > span { display: none; }
    }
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

const NO_FOLDS = new Set()

const SECTION_LABELS = { needs: `Needs you`, threads: `Threads`, loops: `Loops`, archive: `Archive` }

/**
 * One section's view options in a popover: sort (the section's own sorts),
 * group by repo and, on live sections, bulk select. Outside click and
 * Escape close it without undoing anything.
 */
function ViewMenu( { id, prefs, can_view, selecting, toggle_selecting } ) {
    const [ open, set_open ] = useState( false )
    // Opens toward the larger side of the scroller around it, which clips it
    const [ { up, room }, set_side ] = useState( { up: false, room: null } )
    const anchor = useRef( null )
    const view = section_view( prefs, id )
    const toggle = () => {
        const button = anchor.current.getBoundingClientRect()
        const pane = ( anchor.current.closest( `[data-list-scroll], main` ) || document.documentElement ).getBoundingClientRect()
        const above = button.top - pane.top
        const below = pane.bottom - button.bottom
        set_side( { up: above > below, room: Math.max( above, below ) - 14 } )
        set_open( !open )
    }
    const set = patch => patch_prefs( patch_section( prefs, id, patch ) )
    const pick_selecting = () => {
        toggle_selecting()
        set_open( false )
    }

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
        <ViewButton $changed={ view.sort !== sort_keys( id )[ 0 ] } aria-expanded={ open } aria-haspopup="dialog" aria-label={ `${ SECTION_LABELS[ id ] } view options` } onClick={ toggle } title="View options">
            <SlidersHorizontal aria-hidden="true" strokeWidth={ 1.5 } />
        </ViewButton>
        { open && <ViewPanel aria-label={ `${ SECTION_LABELS[ id ] } view options` } data-up={ up || undefined } role="dialog" style={ { maxHeight: room } }>
            { can_view && <>
                <div>
                    <span>Sort</span>
                    <Segmented change={ sort => set( { sort } ) } label="Sort" options={ SECTION_VIEWS[ id ].sorts } value={ view.sort } />
                </div>
                <Switch change={ group_repo => set( { group_repo } ) } checked={ view.group_repo } label="Group by repo" />
            </> }
            { toggle_selecting && <Button $bare aria-pressed={ selecting } onClick={ pick_selecting } type="button">
                <ListChecks aria-hidden="true" strokeWidth={ 1.5 } />{ selecting ? `Stop selecting` : `Select threads` }
            </Button> }
        </ViewPanel> }
    </ViewAnchor>
}

/**
 * A section's corner tools: one-click group toggle plus the View menu. Both
 * write the same synced pref.
 */
function SectionTools( { id, prefs, selecting, toggle_selecting } ) {
    const { group_repo } = section_view( prefs, id )
    const label = SECTION_LABELS[ id ]

    // Threads lives in `view`, which every host accepts. The other sections write
    // `sections`, which a pre-2.34 dispatcher refuses: keep their defaults there
    const has_sections = use_store( state => Boolean( state.snapshot?.fleet?.host_features?.includes( `sections` ) ) )
    const can_view = id === `threads` || has_sections
    if( !can_view && !toggle_selecting ) return null

    return <>
        { can_view && <GroupToggle $on={ group_repo } aria-label={ `Group ${ label } by repo` } aria-pressed={ group_repo } onClick={ () => patch_prefs( patch_section( prefs, id, { group_repo: !group_repo } ) ) } title={ group_repo ? `Grouped by repo: show one list` : `Group by repo` }>
            <FolderGit2 aria-hidden="true" strokeWidth={ 1.5 } />
        </GroupToggle> }
        <ViewMenu can_view={ can_view } id={ id } prefs={ prefs } selecting={ selecting } toggle_selecting={ toggle_selecting } />
    </>
}

/**
 * Repo groups of one section, each foldable (per device). `render` draws a
 * group's rows; flat sections pass one group and get no header.
 * @param {Object} props
 * @param {string} props.section - Section id (fold ids are `<section>:<repo_key>`)
 * @param {Object[]} props.groups - `{ key, name, rows }`
 * @param {boolean} props.grouped - Show repo headers
 * @param {Set<string>} [props.folded] - Folded ids; none = not foldable (rail flyouts)
 * @param {Function} [props.toggle_fold] - Toggle one fold id
 * @param {Function} props.render - rows → list element
 * @param {Function} [props.add] - group → open the new-thread sheet for its repo
 */
export function RepoGroups( { section, groups, grouped, folded, toggle_fold, render, add } ) {
    // Flat: the list sits right under the heading, as it always has
    if( !grouped ) return groups.map( group => <Fragment key={ group.key }>{ render( group.rows ) }</Fragment> )
    return groups.map( group => {
        const id = `${ section }:${ group.key }`
        const is_folded = folded?.has( id )
        return <div key={ group.key }>
            <RepoHeader>
                { toggle_fold && <FoldButton aria-expanded={ !is_folded } aria-label={ `${ is_folded ? `Unfold` : `Fold` } ${ group.name }` } onClick={ () => toggle_fold( id ) } title={ is_folded ? `Unfold` : `Fold` }>
                    <ChevronDown aria-hidden="true" data-folded={ is_folded || undefined } strokeWidth={ 1.5 } />
                </FoldButton> }
                { group.workspace ? <Folders aria-hidden="true" strokeWidth={ 1.5 } /> : <FolderGit2 aria-hidden="true" strokeWidth={ 1.5 } /> }<span>{ group.name }</span>
                { is_folded && <small>{ group.rows.length }</small> }
                { add && <Button $bare $icon aria-label={ `New thread in ${ group.name }` } onClick={ () => add( group ) } type="button"><Plus aria-hidden="true" strokeWidth={ 1.5 } /></Button> }
            </RepoHeader>
            { !is_folded && render( group.rows ) }
        </div>
    } )
}

// Soonest known next run across loops: the loop countdown, else a timed item
const soonest = rows => rows.map( row => row.session.queue.loop_at || row.session.queue.next_at ).filter( Boolean ).sort()[ 0 ] || null

// Line 2 of an archived thread (after when it wakes): repo (unless its group says it), queue and disk
const archive_details = ( thread, with_repo ) => [
    with_repo && repo_label( thread.directory ),
    thread.queue.count > 0 && `${ thread.queue.count } queued`,
    disk_size( thread.disk_bytes ),
]

const open_closed = thread_id => event => {
    event.preventDefault()
    window.history.pushState( {}, ``, `/t/${ thread_id }` )
    window.dispatchEvent( new PopStateEvent( `popstate` ) )
}

/** Note to self for a thread id, from host prefs ('' when none). */
export const note_for = ( prefs, thread_id ) => prefs.notes?.[ thread_id ]?.text || ``

// Plain words only: a queued launch has none of the facts the search tokens ask for
const match_queued = ( entries, query ) => {
    const words = query.toLowerCase().split( /\s+/ ).filter( Boolean )
    return entries.filter( entry => words.every( word => `${ entry.title } ${ entry.repo?.name || `` } ${ entry.launch.message || `` }`.toLowerCase().includes( word ) ) )
}

/**
 * The sidebar's sections as plain lists in each section's sort, without
 * calm ordering: shared by the collapsed rail's flyouts. Every list honours
 * the search query.
 * @param {Object} model - Triage model
 * @param {string} [query] - Search text
 */
export const section_lists = ( model, query = `` ) => {
    const { prefs } = model
    // Compiled once: closed threads go through the same tokens as live rows
    const live_match = row_matcher( query )
    const closed_test = compile_query( query )
    const closed_match = thread => closed_test( closed_facts( thread, prefs ) )
    // A group moves as one: while any member needs you, its siblings join it in Needs you
    // (only needs the search shows: a hidden needy member must not pull its siblings out of Threads)
    const needy_groups = new Set( model.needs.filter( live_match ).map( group_of ).filter( Boolean ) )
    const needs_ids = new Set( model.needs.map( row => row.thread_id ) )
    const siblings = model.active.filter( row => !needs_ids.has( row.thread_id ) && needy_groups.has( group_of( row ) ) )
    siblings.forEach( row => needs_ids.add( row.thread_id ) )
    const visible = row => !needs_ids.has( row.thread_id ) && live_match( row )
    return {
        // Siblings ride after the ranked needs; clustering pulls them up to their group
        needs: [ ...sort_needs( model.needs.filter( live_match ), section_view( prefs, `needs` ).sort ), ...siblings.filter( live_match ) ],
        threads: sort_rows( model.active.filter( row => visible( row ) && !is_loop( row.session ) ), prefs.view.sort ),
        loops: sort_loops( model.loops.filter( visible ), sort_rows, section_view( prefs, `loops` ).sort ),
        archive: sort_archive( model.archive.filter( closed_match ), section_view( prefs, `archive` ).sort ),
        history: model.history.filter( thread => !thread.archived && closed_match( thread ) ),
        recover: model.recover,
        // In the order they start; one that could not start sits under Needs you instead
        queued: match_queued( model.queued.filter( entry => entry.state !== `failed` ), query ),
        queued_failed: match_queued( model.queued_failed, query ),
    }
}

/**
 * Lists as repo groups when their section groups, else one group: the
 * shape RepoGroups and the calm order take.
 * @param {Object} prefs - Normalized prefs
 * @param {string} id - Section id
 * @param {Object[]} rows - Sorted rows (live) or threads (archive)
 */
export const section_groups = ( prefs, id, rows ) => !section_view( prefs, id ).group_repo
    ? [ { key: `all`, rows } ]
    : id === `archive` ? group_closed( rows ) : group_rows( rows )

/** Archive drawer rows (shared by the sidebar and the rail flyout). */
export function ArchiveRows( { threads, open_id, prefs, grouped = false } ) {
    return <ul>
        { threads.map( thread => <ClosedRow
            active={ thread.thread_id === open_id }
            agent={ thread.agent }
            at={ thread.archived.at || thread.closed_at }
            details={ archive_details( thread, !grouped ) }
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
                <StatusGlyph agent={ thread.agent } state="closed" />
                <a href={ `/t/${ thread.thread_id }` } onClick={ open_closed( thread.thread_id ) }>{ thread.name || thread.thread_id }</a>
                { note
                    ? <small data-note title={ note }><StickyNote aria-label="Note to self" strokeWidth={ 1.5 } /><span>{ note }</span></small>
                    : <small>{ [ thread.directory, thread.closed_at && `closed ${ ago( thread.closed_at ) } ago` ].filter( Boolean ).join( ` · ` ) }</small> }
                <Button $quiet aria-label={ `Resume ${ thread.name || thread.thread_id }` } onClick={ () => resume( thread ) } title="Resume" type="button"><RotateCcw aria-hidden="true" strokeWidth={ 1.5 } /><span>Resume</span></Button>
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
            <small>{ candidate.blockers?.length ? candidate.blockers.join( ` · ` ) : candidate.status === `restart_failed` ? `A restart closed it and it did not come back` : `Interrupted; can continue where it stopped` }</small>
            <RowActions>
                { candidate.status === `restart_failed`
                    ? <Button $quiet aria-label={ `Resume ${ candidate.name || candidate.id }` } onClick={ () => resume( candidate ) } title="Resume" type="button"><RotateCcw aria-hidden="true" strokeWidth={ 1.5 } /><span>Resume</span></Button>
                    : <Button $quiet aria-label={ `Recover ${ candidate.name || candidate.id }` } disabled={ [ `blocked`, `skipped` ].includes( candidate.status ) } onClick={ () => recover( candidate ) } title="Recover" type="button"><LifeBuoy aria-hidden="true" strokeWidth={ 1.5 } /><span>Recover</span></Button> }
                { can_dismiss && <Button $bare $icon aria-label={ `Dismiss ${ candidate.name || `session` }` } disabled={ dismissing.has( candidate.id ) } onClick={ () => on_dismiss( candidate ) } title="Dismiss: never recover" type="button"><X aria-hidden="true" strokeWidth={ 1.5 } /></Button> }
            </RowActions>
        </HistoryRow> ) }
    </ul>
}

/**
 * Every thread with triage built in: Needs you on top (only when something
 * does, with the + Loops toggle), then threads, loops, archive and history.
 * Needs you, Threads, Loops and Archive each sort and group by repo on their
 * own (synced prefs), forks nest, and repo groups fold per device. Every
 * section remembers being folded. The search query (with repo:/agent:/
 * label:/is: tokens) filters them all. Live groups keep a calm order, and
 * nothing reorders while the pointer is over the list or for 5 s after a
 * click in it. Shared by the desktop sidebar and the phone Threads tab
 * (which carries its own search button).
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
    const deferred_query = useDeferredValue( query )
    const [ selecting, set_selecting ] = useState( false )
    const [ frozen, freeze_bind ] = use_freeze()
    const [ folded, toggle_fold ] = use_folded_repos()
    const { prefs } = model
    const views = Object.fromEntries( [ `needs`, `threads`, `loops`, `archive` ].map( id => [ id, section_view( prefs, id ) ] ) )

    // Folded sections stay folded (per device)
    const needs_open = use_section_open( `needs` )
    const threads_open = use_section_open( `threads` )
    const loops_open = use_section_open( `loops` )
    const queued_open = use_section_open( `queued` )
    const recover_open = use_section_open( `recover` )
    const archive_open = use_section_open( `archive`, false )
    const history_open = use_section_open( `history`, false )

    // Needs-you rows lead; loops get their own section; the threads list shows the rest
    // The model is memoized per snapshot/prefs change, so this reruns only when they or the query move
    const lists = useMemo( () => section_lists( model, deferred_query ), [ model, deferred_query ] )

    // Calm order per live section: recency sorts settle with a margin (pins
    // and State columns still win at once); Priority and Next run keep their
    // order; everything holds while pointing at the list
    const recency = sort => [ `recent`, `state` ].includes( sort )
    // A woken snooze is a reminder you set: it leads Recent too
    const woke_tier = row => row.needs === `woke` ? 0 : 1
    const view_key = section => `${ views[ section ].sort }|${ views[ section ].group_repo }`
    const calm_needs = use_calm_order( { groups: section_groups( prefs, `needs`, lists.needs ), tier_of: views.needs.sort === `recent` ? woke_tier : null, settle_groups: false, view: view_key( `needs` ) }, frozen )
    const calm_threads = use_calm_order( { groups: section_groups( prefs, `threads`, lists.threads ), tier_of: row_tier( views.threads.sort ), view: view_key( `threads` ) }, frozen )
    // Loops run on a clock: Next run settles by schedule (a run only nudges it), the others by recency
    const by_next = views.loops.sort === `next`
    const calm_loops = use_calm_order( { groups: section_groups( prefs, `loops`, lists.loops ), tier_of: row_tier( views.loops.sort ), score: by_next ? next_score : undefined, settle_groups: by_next || recency( views.loops.sort ), view: view_key( `loops` ) }, frozen )
    const nested = calm => calm.groups.map( group => ( { ...group, rows: nest_forks( group.rows ) } ) )
    const needs_groups = calm_needs.groups
    const thread_groups = nested( calm_threads )
    const loop_groups = nested( calm_loops )
    const needs = needs_groups.flatMap( group => group.rows )
    const loops = loop_groups.flatMap( group => group.rows )
    const next_loop = soonest( loops )

    // Closed threads: archived ones (clone kept, wake triggers) apart from plain history
    const { archive, history } = lists
    const archive_groups = section_groups( prefs, `archive`, archive )
    const archive_bytes = archive.reduce( ( total, thread ) => total + ( thread.disk_bytes || 0 ), 0 )

    // Publish the visible order so j/k walk exactly what the person sees:
    // folded sections and folded repo groups are out of reach
    // While searching, folds step aside (kept for later) so no hit hides in a folded repo
    const folds = query ? NO_FOLDS : folded
    // Clustered as drawn: a group's members walk together
    const shown = ( section, groups ) => groups.filter( group => !views[ section ].group_repo || !folds.has( `${ section }:${ group.key }` ) ).flatMap( group => flat_items( cluster_groups( group.rows ) ) )
    const order = [
        ...needs_open.open ? shown( `needs`, needs_groups ) : [],
        ...threads_open.open ? shown( `threads`, thread_groups ) : [],
        ...loops_open.open ? shown( `loops`, loop_groups ) : [],
    ].map( row => row.thread_id )
    const order_key = order.join( `,` )
    useEffect( () => set_ui( ui => ( { order, ...ui.cursor && !order.includes( ui.cursor ) && { cursor: null } } ) ), [ order_key ] )
    // Unmounted (rail, other tab): j/k must not walk a list nobody sees
    useEffect( () => () => set_ui( { order: [], cursor: null } ), [] )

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
    // Live rows of one section; grouped rows drop their repo chip. Thread groups
    // cluster at their first member: a header with the agents nested under it
    const live_rows = ( section, context ) => rows => <ul>{ cluster_groups( rows ).map( item => item.group
        ? <GroupRow group={ item.group } key={ item.key } row_props={ row_props } rows={ item.rows } />
        : <ThreadRow key={ item.thread_id } { ...row_props( item, views[ section ].group_repo ? `grouped` : context ) } /> ) }</ul>
    const groups_of = section => ( { section, grouped: views[ section ].group_repo, folded: folds, toggle_fold: query ? null : toggle_fold } )
    const tools = section => <SectionTools id={ section } prefs={ prefs } selecting={ selecting } toggle_selecting={ toggle_selecting } />

    return <Panel { ...freeze_bind } data-frozen={ frozen || undefined }>

        { /* Phone: the Threads tab has no sidebar header, so search sits on top */ }

        { /* Needs you: only when something does; Priority = the server's rank (ask > stuck > auth > finished > dry) */ }
        { needs.length + lists.queued_failed.length > 0 && <CornerSection aria-labelledby="needs-heading">
            <details { ...needs_open }>
                <summary id="needs-heading">Needs you <Count>{ /* Needy threads only: a group's calm siblings ride along uncounted (fallback: rows without a needs reason) */ ( needs.filter( row => row.needs ).length || needs.length ) + lists.queued_failed.length }</Count><ChevronDown aria-hidden="true" strokeWidth={ 1.5 } /></summary>
                { lists.queued_failed.length > 0 && <QueuedRows entries={ lists.queued_failed } /> }
                <RepoGroups { ...groups_of( `needs` ) } groups={ needs_groups } render={ live_rows( `needs`, `needs` ) } />
            </details>
            <Corner><NeedsToggles />{ tools( `needs` ) }</Corner>
        </CornerSection> }

        { /* Threads; loops live in their own section below */ }
        <CornerSection aria-labelledby="threads-heading">
            <details { ...threads_open }>
                <summary id="threads-heading">Threads { lists.threads.length > 0 && <span>· { lists.threads.length }</span> }<ChevronDown aria-hidden="true" strokeWidth={ 1.5 } /></summary>
                { lists.threads.length === 0 && <Empty>{ query ? `No matching threads` : `No other live threads` }</Empty> }
                <RepoGroups { ...groups_of( `threads` ) } add={ new_thread && ( group => new_thread( { repo_key: group.rows[ 0 ]?.session.repo_key || group.key } ) ) } groups={ thread_groups } render={ live_rows( `threads`, `list` ) } />
            </details>
            <Corner><AllUsersToggle />{ tools( `threads` ) }</Corner>
        </CornerSection>

        { /* Queued: launches waiting for threads, pull requests or a time */ }
        { lists.queued.length > 0 && <Section>
            <details { ...queued_open }>
                <summary><ListEnd aria-hidden="true" strokeWidth={ 1.5 } />Queued <span>· { lists.queued.length }</span><ChevronDown aria-hidden="true" strokeWidth={ 1.5 } /></summary>
                <QueuedRows entries={ lists.queued } />
            </details>
        </Section> }

        { /* Loops: repeat-queue sessions, out of the Threads groups */ }
        { loops.length > 0 && <CornerSection aria-labelledby="loops-heading">
            <details { ...loops_open }>
                <summary id="loops-heading">
                    <Repeat aria-hidden="true" strokeWidth={ 1.5 } />Loops <span>· { loops.length }</span>
                    { /* A clock time stays true without a ticking render */ }
                    { next_loop && <small>next { clock( next_loop ) }</small> }
                    <ChevronDown aria-hidden="true" strokeWidth={ 1.5 } />
                </summary>
                <RepoGroups { ...groups_of( `loops` ) } groups={ loop_groups } render={ live_rows( `loops`, `list` ) } />
            </details>
            <Corner>{ tools( `loops` ) }</Corner>
        </CornerSection> }

        { /* Recovery: interrupted sessions (reboot, crash), shown only when there are any */ }
        { model.recover.length > 0 && <Section>
            <details { ...recover_open }>
                <summary><LifeBuoy aria-hidden="true" strokeWidth={ 1.5 } />Recover <span>· { model.recover.length }</span><ChevronDown aria-hidden="true" strokeWidth={ 1.5 } /></summary>
                <RecoverRows candidates={ model.recover } />
            </details>
        </Section> }

        { /* Archive drawer: closed threads with their clone kept; open one to wake it */ }
        { archive.length > 0 && <CornerSection aria-labelledby="archive-heading">
            <details { ...archive_open }>
                <summary id="archive-heading"><Archive aria-hidden="true" strokeWidth={ 1.5 } />Archive <span>· { archive.length }{ archive_bytes > 0 && ` · ${ disk_size( archive_bytes ) }` }</span><ChevronDown aria-hidden="true" strokeWidth={ 1.5 } /></summary>
                <RepoGroups { ...groups_of( `archive` ) } groups={ archive_groups } render={ threads => <ArchiveRows grouped={ views.archive.group_repo } open_id={ open_id } prefs={ prefs } threads={ threads } /> } />
            </details>
            <Corner><SectionTools id="archive" prefs={ prefs } /></Corner>
        </CornerSection> }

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
