import { Layers } from 'lucide-react'
import styled from 'styled-components'
import { RepoPill } from '../atoms/RepoPill.jsx'
import { Popover } from './Popover.jsx'
import { ThreadCard } from './ThreadCard.jsx'
import { group_menu } from './group_menu.js'
import { group_title } from '../../modules/triage.js'

// A card holding cards: the shared prompt on top, one small card per agent
const Wrap = styled.div`
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 0.75rem;
    box-shadow: inset 3px 0 0 var(--accent);
    display: grid;
    gap: 0.375rem;
    grid-template-columns: minmax(0, 1fr);
    padding: 0.625rem 0.625rem 0.75rem 0.75rem;

    > header { align-items: center; display: flex; gap: 0.5rem; min-height: 2rem; min-width: 0; }
    > header > svg { color: var(--muted); flex-shrink: 0; height: 1rem; width: 1rem; }
    > header > strong { -webkit-box-orient: vertical; -webkit-line-clamp: 2; display: -webkit-box; flex: 1; font-weight: 600; line-height: 1.3; min-width: 0; overflow: hidden; overflow-wrap: anywhere; }
    > header > small { color: var(--muted); flex-shrink: 0; font-size: 0.75rem; }
    > footer { display: flex; min-width: 0; padding: 0.125rem 0.125rem 0; }
`

/**
 * A thread group on the board: one card with each agent's thread as a small
 * card inside (agent, state, one line). The group ⋯ menu sits in its header;
 * each member keeps its own thread menu.
 * @param {Object} props
 * @param {string} props.group - Group id
 * @param {Object[]} props.rows - Member rows
 */
export function GroupCard( { group, rows } ) {
    const title = group_title( rows )
    return <Wrap aria-label={ `Group: ${ title }` } data-group={ group } role="group">
        <header>
            <Layers aria-hidden="true" strokeWidth={ 1.5 } />
            <strong title={ title }>{ title }</strong>
            <small>{ rows.length } agents</small>
            <Popover items={ group_menu( group, rows ) } label={ `Actions for group ${ title }` } />
        </header>
        { rows.map( row => <ThreadCard key={ row.thread_id } member row={ row } /> ) }
        { /* No repo, no footer: an empty one would still take a row */ }
        { rows[ 0 ]?.repo && <footer><RepoPill row={ rows[ 0 ] } /></footer> }
    </Wrap>
}
