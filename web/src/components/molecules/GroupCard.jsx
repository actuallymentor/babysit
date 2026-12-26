import { useId, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ChevronDown, Layers } from 'lucide-react'
import styled, { css } from 'styled-components'
import { RepoAvatar, beside_picture, square_foot, use_picture } from '../atoms/RepoPicture.jsx'
import { RepoPill } from '../atoms/RepoPill.jsx'
import { GLYPHS, StatusGlyph } from '../atoms/StatusGlyph.jsx'
import { Popover } from './Popover.jsx'
import { FoldButton, use_card } from './ThreadCard.jsx'
import { group_menu } from './group_menu.js'
import { thread_menu } from './thread_menu.js'
import { AGENT_NAMES } from '../../modules/format.js'
import { is_working } from '../../modules/pictures.js'
import { group_title } from '../../modules/triage.js'

// The shared prompt on top, one row per agent under it: no boxes inside the box
const Wrap = styled.div`
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 0.625rem;
    display: grid;
    font-size: 0.9375rem;
    grid-template-columns: minmax(0, 1fr);
    line-height: 1.4;

    > header { align-items: center; display: flex; gap: 0.5rem; min-height: 2.75rem; min-width: 0; padding: 0.3125rem 0.25rem 0.3125rem 0.75rem; }
    ${ ( { $pictured } ) => $pictured && css`> header { ${ beside_picture } ${ square_foot } }` }
    /* Without a picture: as wide as the glyphs below it, so titles and names line up */
    > header > svg { color: var(--muted); flex-shrink: 0; height: 1rem; width: 1.5rem; }
    /* As on a thread's card: the whole title, the repo right under it */
    > header > [data-title] { flex: 1; min-width: 0; }
    > header > [data-title] > :is(strong, [data-repo-pill]) { display: block; }
    > header > [data-title] > strong { font-weight: 600; overflow-wrap: anywhere; }
`

const Member = styled.div`
    align-items: center;
    border-top: 1px solid var(--line);
    display: flex;
    min-height: 2.75rem;
    padding-right: 0.25rem;
    transition: background 160ms ease;

    &:last-child { border-radius: 0 0 0.5625rem 0.5625rem; }
    &:hover { --behind: var(--hover); background: var(--behind); }
    && > a:focus-visible { box-shadow: none; }
    &:has(> a:focus-visible) { box-shadow: inset 0 0 0 3px var(--halo); }

    > a { align-items: center; color: inherit; display: grid; flex: 1; gap: 0.5rem; grid-template-columns: auto minmax(0, 1fr); min-width: 0; outline: none; padding: 0.375rem 0.25rem 0.375rem 0.75rem; text-decoration: none; }
    p { -webkit-box-orient: vertical; -webkit-line-clamp: ${ ( { $lines } ) => $lines }; color: ${ ( { $asks } ) => $asks ? `var(--text)` : `var(--muted)` }; display: -webkit-box; font-size: 0.875rem; margin: 0; overflow: hidden; overflow-wrap: anywhere; }
    [data-summary] { color: var(--muted); margin-top: 0.25rem; }
    strong { color: var(--text); font-weight: 600; margin-right: 0.125rem; }

    /* ⋯ shows on hover, keyboard focus and while its menu is open; always on touch */
    > [data-thread-menu] { opacity: 0; transition: opacity 160ms ease; }
    &:hover > [data-thread-menu], &:has(:focus-visible) > [data-thread-menu], > [data-thread-menu]:has([aria-expanded='true']) { opacity: 1; }
    @media (pointer: coarse) { > [data-thread-menu] { opacity: 1; } }
`

// Unfolded, a member shows as much as a card's details do; folded, a question still gets three lines
const LINES = { open: 12, asks: 3, rest: 1 }

/** One agent of the group: state, name and what it says, on one line unless it asks you something. */
function MemberRow( { row, open } ) {

    const navigate = useNavigate()
    const { state, ask, summary, context_menu } = use_card( row )
    const said_id = useId()
    const agent = AGENT_NAMES[ row.session?.agent ] || row.session?.agent
    const asks = Boolean( ask ) && !row.snoozed

    return <Member $asks={ asks } $lines={ open ? LINES.open : asks ? LINES.asks : LINES.rest } data-leaving={ row.session?.leaving || undefined } data-member="" data-thread={ row.thread_id } onContextMenu={ context_menu }>
        <Link aria-describedby={ said_id } aria-disabled={ row.pending || undefined } aria-label={ [ `${ agent }: ${ row.title || row.name }`, GLYPHS[ state ]?.label ].filter( Boolean ).join( `, ` ) } onClick={ event => row.pending && event.preventDefault() } to={ `/t/${ row.thread_id }` }>
            <StatusGlyph agent={ row.session?.agent } hollow={ Boolean( row.snoozed ) } state={ state } />
            <div id={ said_id }>
                <p><strong title={ row.session?.model || undefined }>{ agent }</strong>{ ` ` }{ ask || summary }</p>
                { open && ask && summary && summary !== ask && <p data-summary="">{ summary }</p> }
            </div>
        </Link>
        { !row.pending && <div data-thread-menu=""><Popover items={ () => thread_menu( row, { navigate } ) } label={ `Actions for ${ row.name }` } /></div> }
    </Member>

}

/**
 * A thread group on the board: one card, one row per agent (state, name, what it says).
 * ⌄ in its header unfolds what every agent says. The group ⋯ menu sits beside it;
 * each member keeps its own thread menu.
 * @param {Object} props
 * @param {string} props.group - Group id
 * @param {Object[]} props.rows - Member rows
 */
export function GroupCard( { group, rows } ) {

    const [ open, set_open ] = useState( false )
    // As long as a thread's title can be
    const title = group_title( rows, 200 )
    const picture = use_picture( rows[ 0 ]?.repo_key )

    return <Wrap $pictured={ Boolean( picture ) } aria-label={ `Group: ${ title }` } data-group={ group } role="group">
        <header>
            <RepoAvatar moving={ rows.some( is_working ) } picture={ picture }><Layers aria-hidden="true" strokeWidth={ 1.5 } /></RepoAvatar>
            <div data-title="">
                <strong>{ title }</strong>
                <RepoPill plain={ Boolean( picture ) } quiet row={ rows[ 0 ] } />
            </div>
            <Popover items={ group_menu( group, rows ) } label={ `Actions for group ${ title }` } />
            <FoldButton aria-expanded={ open } aria-label={ `Details of ${ title }` } onClick={ () => set_open( !open ) }><ChevronDown aria-hidden="true" strokeWidth={ 1.5 } /></FoldButton>
        </header>
        { rows.map( row => <MemberRow key={ row.thread_id } open={ open } row={ row } /> ) }
    </Wrap>

}
