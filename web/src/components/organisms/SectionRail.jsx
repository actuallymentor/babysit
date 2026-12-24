import { useEffect, useRef, useState } from 'react'
import { useLocation, useMatch } from 'react-router-dom'
import { Archive, BellRing, History, LifeBuoy, ListEnd, MessagesSquare, Repeat } from 'lucide-react'
import styled from 'styled-components'
import { Count } from '../atoms/Badge.jsx'
import { QueuedRows } from '../molecules/QueuedThread.jsx'
import { GroupRow } from '../molecules/GroupRow.jsx'
import { ThreadRow } from '../molecules/ThreadRow.jsx'
import { ArchiveRows, HistoryRows, RecoverRows, RepoGroups, section_groups, section_lists } from './ThreadList.jsx'
import { section_view } from '../../modules/sections.js'
import { cluster_groups, use_model } from '../../modules/triage.js'
import { use_store } from '../../modules/store.js'

const Icons = styled.ul`
    align-items: center;
    display: grid;
    gap: 0.25rem;
    justify-items: center;
    list-style: none;
    margin: 0;
    padding: 0.5rem 0;
`

const IconButton = styled.button`
    align-items: center;
    background: ${ ( { 'aria-expanded': open } ) => open ? `var(--soft)` : `transparent` };
    border: 0;
    border-radius: 0.5rem;
    color: ${ ( { 'aria-expanded': open } ) => open ? `var(--primary)` : `var(--muted)` };
    cursor: pointer;
    display: inline-flex;
    height: 2.5rem;
    justify-content: center;
    position: relative;
    transition: background 160ms ease, color 160ms ease;
    width: 2.5rem;

    &:hover { background: var(--hover); color: var(--text); }
    &:focus-visible { box-shadow: inset 0 0 0 3px var(--halo); outline: none; }
    svg { height: 1.125rem; width: 1.125rem; }
    ${ Count } { position: absolute; right: -0.125rem; top: 0; }
`

// Flyout beside the rail, at the icon's height; scrolls on its own
const Flyout = styled.div`
    background: var(--sidebar);
    border: 1px solid var(--line);
    border-radius: 0.75rem;
    box-shadow: 0 12px 32px rgb(0 0 0 / 18%);
    display: grid;
    gap: 0.25rem;
    grid-template-columns: minmax(0, 1fr);
    left: 4.5rem;
    max-height: min(32rem, calc(100dvh - 1rem));
    max-width: calc(100vw - 5rem);
    overflow-y: auto;
    padding: 0.5rem;
    position: fixed;
    width: 20rem;
    z-index: 20;
    --surface-sidebar: var(--sidebar);

    > h2 { color: var(--muted); font-family: 'Nunito Variable', system-ui, sans-serif; font-size: 0.75rem; font-weight: 700; letter-spacing: 0.04em; margin: 0.25rem 0.5rem; text-transform: uppercase; }
    ul { display: grid; gap: 0.125rem; grid-template-columns: minmax(0, 1fr); margin: 0; padding: 0; }
    > p { color: var(--muted); font-size: 0.875rem; margin: 0; padding: 0.5rem; }
`

/**
 * The collapsed sidebar: one icon per section (Needs you with its count,
 * Threads, Loops, Recover, Archive, History), never a list of threads. An
 * icon opens that section as a flyout beside the rail; picking a thread,
 * Escape or a click outside closes it. Nothing here expands the sidebar:
 * only the edge handle does.
 */
export function SectionRail() {

    const model = use_model()
    const query = use_store( state => state.ui.query || `` )
    const open_id = useMatch( `/t/:thread_id` )?.params.thread_id
    const { pathname } = useLocation()
    const [ open, set_open ] = useState( null )
    const [ top, set_top ] = useState( 0 )
    const root = useRef( null )
    const lists = section_lists( model, query )

    // Navigating (a thread picked) closes the flyout
    useEffect( () => set_open( null ), [ pathname ] )

    // Keyboard path: focus lands on the flyout's first link when it opens
    const trigger = useRef( null )
    useEffect( () => {
        if( open ) requestAnimationFrame( () => root.current?.querySelector( `#rail-flyout a, #rail-flyout button` )?.focus() )
    }, [ open ] )

    useEffect( () => {
        if( !open ) return
        // A row's ⋯ menu renders in a portal: clicks in it belong to the flyout
        const outside = event => !root.current?.contains( event.target ) && !event.target.closest?.( `[role="menu"]` ) && set_open( null )
        const escape = event => {
            if( event.key !== `Escape` ) return
            set_open( null )
            trigger.current?.focus()
        }
        document.addEventListener( `pointerdown`, outside )
        document.addEventListener( `keydown`, escape )
        return () => {
            document.removeEventListener( `pointerdown`, outside )
            document.removeEventListener( `keydown`, escape )
        }
    }, [ open ] )

    // Flyouts group like their sidebar section (no folds: a flyout is a glance)
    const grouped = id => section_view( model.prefs, id ).group_repo
    const row_props = id => row => ( { active: row.thread_id === open_id, context: grouped( id ) ? `grouped` : `list`, row } )
    const row_list = id => list => <ul>{ cluster_groups( list ).map( item => item.group
        ? <GroupRow group={ item.group } key={ item.key } row_props={ row_props( id ) } rows={ item.rows } />
        : <ThreadRow key={ item.thread_id } { ...row_props( id )( item ) } /> ) }</ul>
    const rows = id => <RepoGroups grouped={ grouped( id ) } groups={ section_groups( model.prefs, id, lists[ id ] ) } render={ row_list( id ) } section={ id } />

    // Sections that exist right now; Threads and History always do
    const sections = [
        lists.needs.length + lists.queued_failed.length > 0 && {
            id: `needs`, label: `Needs you`, icon: BellRing,
            count: ( lists.needs.filter( row => row.needs ).length || lists.needs.length ) + lists.queued_failed.length,
            body: () => <>{ lists.queued_failed.length > 0 && <QueuedRows entries={ lists.queued_failed } /> }{ rows( `needs` ) }</>,
        },
        { id: `threads`, label: `Threads`, icon: MessagesSquare, body: () => lists.threads.length ? rows( `threads` ) : <p>No other live threads</p> },
        lists.queued.length > 0 && { id: `queued`, label: `Queued`, icon: ListEnd, body: () => <QueuedRows entries={ lists.queued } /> },
        lists.loops.length > 0 && { id: `loops`, label: `Loops`, icon: Repeat, body: () => rows( `loops` ) },
        lists.recover.length > 0 && { id: `recover`, label: `Recover`, icon: LifeBuoy, body: () => <RecoverRows candidates={ lists.recover } /> },
        lists.archive.length > 0 && { id: `archive`, label: `Archive`, icon: Archive, body: () => <RepoGroups grouped={ grouped( `archive` ) } groups={ section_groups( model.prefs, `archive`, lists.archive ) } render={ threads => <ArchiveRows grouped={ grouped( `archive` ) } open_id={ open_id } prefs={ model.prefs } threads={ threads } /> } section="archive" /> },
        { id: `history`, label: `History`, icon: History, body: () => lists.history.length ? <HistoryRows prefs={ model.prefs } threads={ lists.history } /> : <p>No closed threads yet</p> },
    ].filter( Boolean )
    const current = sections.find( section => section.id === open )

    const toggle = ( id, event ) => {
        trigger.current = event.currentTarget
        set_top( Math.max( 8, event.currentTarget.getBoundingClientRect().top - 8 ) )
        set_open( open === id ? null : id )
    }

    return <nav aria-label="Sections" data-rail ref={ root }>
        <Icons>
            { sections.map( ( { id, label, icon: Icon, count } ) => <li key={ id }>
                <IconButton aria-controls={ open === id ? `rail-flyout` : undefined } aria-expanded={ open === id } aria-label={ count ? `${ label }, ${ count }` : label } onClick={ event => toggle( id, event ) } title={ label } type="button">
                    <Icon aria-hidden="true" strokeWidth={ 1.5 } />
                    { count > 0 && <Count>{ count }</Count> }
                </IconButton>
            </li> ) }
        </Icons>
        { current && <Flyout aria-label={ current.label } id="rail-flyout" role="dialog" style={ { maxHeight: `min(32rem, calc(100dvh - ${ top + 8 }px))`, top } }>
            <h2>{ current.label }</h2>
            { current.body() }
        </Flyout> }
    </nav>

}
