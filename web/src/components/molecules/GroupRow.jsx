import { Layers } from 'lucide-react'
import styled from 'styled-components'
import { FADE, repo_row, use_repo_color } from '../atoms/RepoColor.jsx'
import { ThreadRow } from './ThreadRow.jsx'
import { Popover } from './Popover.jsx'
import { group_menu } from './group_menu.js'
import { NEEDS_LABELS, glyph_state, group_title } from '../../modules/triage.js'

const Wrap = styled.li`
    list-style: none;
    transition: ${ FADE };
    ${ repo_row }

    /* Members hang from a thin rail under the header */
    > ul { border-left: 2px solid var(--accent); margin: 0 0 0.125rem 1.125rem !important; padding-left: 0.25rem !important; }
`

const Head = styled.div`
    align-items: center;
    border-radius: 0.5rem;
    display: flex;
    gap: 0.5rem;
    min-height: 2.25rem;
    padding: 0 0.25rem 0 0.625rem;

    > svg { color: var(--muted); flex-shrink: 0; height: 1rem; width: 1rem; }
    > strong { flex: 1; font-weight: 600; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    /* ⋯ on hover and focus, like a thread row */
    > div:last-child { opacity: 0; transition: opacity 160ms ease; }
    &:hover > div:last-child, &:has(:focus-visible) > div:last-child, > div:last-child:has([aria-expanded='true']) { opacity: 1; }
    &:hover { background: var(--hover); }
    @media (pointer: coarse) { > div:last-child { opacity: 1; } }
`

// A dot's color says "look here" or "busy"; resting states have none
const DOTS = {
    ask: `var(--warning)`, question: `var(--warning)`, auth: `var(--warning)`, dry: `var(--warning)`, waiting: `var(--warning)`,
    stuck: `var(--danger)`,
    done: `var(--success)`, turn: `var(--success)`,
    running: `var(--accent)`, starting: `var(--accent)`, woke: `var(--accent)`,
    loop: `var(--loop)`,
    archived: `var(--cold)`,
}

// One dot per agent in its state color; the member rows below say it in words
const Dots = styled.span`
    display: inline-flex;
    flex-shrink: 0;
    gap: 0.1875rem;

    i { border-radius: 50%; display: block; height: 0.5rem; width: 0.5rem; }
`

/**
 * A thread group in the sidebar: a header (shared title, a state dot per
 * agent, the group ⋯ menu) with its agents nested below as member rows.
 * @param {Object} props
 * @param {string} props.group - Group id
 * @param {Object[]} props.rows - Member rows, in list order
 * @param {Function} props.row_props - Row → ThreadRow props
 */
export const GroupRow = ( { group, rows, row_props } ) => {

    const title = group_title( rows )
    const repo_color = use_repo_color( rows[ 0 ]?.repo )
    const states = rows.map( glyph_state )
    const summary = rows.map( ( row, index ) => `${ row.session?.agent }: ${ NEEDS_LABELS[ states[ index ] ] || states[ index ] }` ).join( `, ` )

    return <Wrap data-group={ group } { ...repo_color }>
        <Head aria-label={ `Group: ${ title }, ${ rows.length } agents` } role="group">
            <Layers aria-hidden="true" strokeWidth={ 1.5 } />
            <strong title={ title }>{ title }</strong>
            <Dots aria-label={ summary } role="img" title={ summary }>
                { states.map( ( state, index ) => <i key={ rows[ index ].thread_id } style={ { background: DOTS[ state ] || `var(--border)` } } /> ) }
            </Dots>
            <div><Popover items={ group_menu( group, rows ) } label={ `Actions for group ${ title }` } /></div>
        </Head>
        <ul>{ rows.map( row => <ThreadRow key={ row.thread_id } { ...row_props( row ) } context="member" /> ) }</ul>
    </Wrap>

}
