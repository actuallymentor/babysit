import { ListEnd, Pencil, Rocket, Trash2 } from 'lucide-react'
import styled from 'styled-components'
import { OwnerPill } from '../atoms/OwnerPill.jsx'
import { FADE, repo_card, use_repo_color } from '../atoms/RepoColor.jsx'
import { LOGO_INSET, RepoLogo } from '../atoms/RepoLogo.jsx'
import { RepoPill } from '../atoms/RepoPill.jsx'
import { StatusGlyph } from '../atoms/StatusGlyph.jsx'
import { Popover } from './Popover.jsx'
import { edit_queued, remove_queued, run_queued } from '../../modules/actions.js'
import { use_clock } from '../../hooks/use_clock.js'
import { waiting_line, when_label } from '../../modules/launch_when.js'
import { use_model } from '../../modules/triage.js'

// The condition, tinted like the snooze chip: both say when this comes back
const When = styled.span`
    align-items: center;
    background: color-mix(in srgb, var(--accent) 16%, transparent);
    border-radius: 999px;
    color: var(--primary);
    display: inline-flex;
    font-size: 0.75rem;
    font-weight: 600;
    gap: 0.25rem;
    line-height: 1.3;
    max-width: 100%;
    min-width: 0;
    padding: 0.125rem 0.5rem 0.125rem 0.375rem;

    svg { flex-shrink: 0; height: 0.75rem; width: 0.75rem; }
    span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
`

// Sidebar row and board card share one body; not a link, because there is no thread to open yet
const Wrap = styled.div`
    align-items: start;
    border-radius: 0 0.5rem 0.5rem 0;
    border-left: 3px dashed ${ ( { $failed } ) => $failed ? `var(--danger)` : `var(--border)` };
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    transition: background 160ms ease, ${ FADE };
    /* In the list this dashed line is its repo's edge; one that could not start stays red */
    @supports (color: oklch(50% 0.1 200)) { &[data-repo-name]:not([data-state='failed']) { border-left-color: oklch(var(--repo-dot) var(--hue)); } }

    &:hover { background: var(--hover); }

    > button {
        background: none;
        border: 0;
        color: inherit;
        cursor: pointer;
        display: grid;
        font: inherit;
        gap: 0.25rem;
        grid-template-columns: minmax(0, 1fr);
        justify-items: start;
        min-width: 0;
        padding: 0.4375rem 0.25rem 0.4375rem 0.5rem;
        text-align: left;
    }
    > button:disabled { cursor: default; }
    > button:focus-visible { border-radius: 0.5rem; box-shadow: inset 0 0 0 3px var(--halo); outline: none; }

    [data-title], [data-line] { align-items: center; display: flex; gap: 0.5rem; max-width: 100%; min-width: 0; }
    strong { font-weight: 600; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    [data-hold] { color: ${ ( { $failed } ) => $failed ? `var(--danger)` : `var(--muted)` }; font-size: 0.8125rem; max-width: 100%; overflow-wrap: anywhere; }

    /* On the board: a card like its neighbours, dashed because it is not there yet */
    ${ ( { $card } ) => $card && `
        background: var(--surface);
        &&& { border: 1px dashed var(--border); }
        border-radius: 0.625rem;
        font-size: 0.9375rem;
        > button { padding: 0.5rem 0.25rem 0.5rem ${ LOGO_INSET }; }
        > div { padding: 0.25rem 0.25rem 0 0; }
        /* The card wears the focus ring, as its neighbours do */
        > button:focus-visible { box-shadow: none; }
        &:has(> button:focus-visible) { box-shadow: 0 0 0 5px var(--halo); }
        [data-title] { width: 100%; }
        /* The whole title, as on its neighbours: which repo and whose go right under it */
        [data-line] { flex: 1; flex-wrap: wrap; gap: 0.0625rem 0.375rem; }
        [data-line] strong { flex-basis: 100%; overflow-wrap: anywhere; white-space: normal; }
        /* What it waits for, on one line where both fit; an error keeps its full text */
        [data-why] { align-items: center; display: flex; flex-wrap: wrap; gap: 0.25rem 0.375rem; width: 100%; }
        [data-why] > :first-child { flex: 0 1 auto; }
        &:not([data-state='failed']) [data-hold] { flex: 1 1 6rem; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    ` }
    ${ ( { $card } ) => $card && repo_card }
    ${ ( { $card } ) => $card && `&&:hover { --behind: var(--tinted-hover, var(--hover)); background: var(--behind); }` }
`

const queued_menu = entry => [
    { id: `run`, label: entry.state === `failed` ? `Try again now` : `Launch now`, icon: Rocket, run: () => run_queued( entry ) },
    { id: `edit`, label: `Edit…`, icon: Pencil, run: () => edit_queued( entry ) },
    { id: `remove`, group: `end`, label: `Remove…`, icon: Trash2, run: () => remove_queued( entry ), danger: true },
]

/** Names for the threads and queued launches a condition points at. */
export const use_name_of = () => {
    const { rows, queued } = use_model()
    return ( kind, id ) => {
        if( kind === `entry` ) return queued.find( entry => entry.id === id )?.title || null
        const row = rows.find( candidate => candidate.thread_id === id )
        return row ? row.title || row.name : null
    }
}

/**
 * A launch waiting for its moment: what it will be, what it waits for, and
 * what holds it now. Click to edit; ⋯ launches it now or removes it.
 * @param {Object} props
 * @param {Object} props.entry - Queued launch from the model
 * @param {boolean} [props.card=false] - As a board card
 */
export function QueuedThread( { entry, card = false } ) {

    const name_of = use_name_of()
    // Its countdown goes on while nothing else changes
    const now = use_clock( at => Math.floor( at / 30_000 ) * 30_000 )
    const failed = entry.state === `failed`
    const starting = entry.state === `launching`
    const glyph = failed ? `queue_failed` : starting ? `starting` : `queued`
    const repo = entry.repo_name
    const repo_color = use_repo_color( repo )

    const when_text = when_label( entry.when, { name_of } )
    const hold_text = waiting_line( entry, { name_of, now } )
    const when = <When title={ when_text }><ListEnd aria-hidden="true" strokeWidth={ 2 } /><span>{ when_text }</span></When>
    const hold = <small data-hold="" title={ hold_text }>{ hold_text }{ !card && repo && ` · ${ repo }` }</small>

    return <Wrap $card={ card } $failed={ failed } data-queued={ entry.id } data-state={ entry.state } { ...repo_color }>
        <button aria-label={ `Edit queued thread ${ entry.title }` } disabled={ starting } onClick={ () => edit_queued( entry ) } type="button">
            <span data-title="">
                { card ? <RepoLogo repo={ repo } repo_key={ entry.repo?.key }><StatusGlyph solid state={ glyph } /></RepoLogo> : <StatusGlyph state={ glyph } /> }
                <span data-line="">
                    <strong>{ entry.title }</strong>
                    { card && <RepoPill quiet row={ { repo } } /> }
                    <OwnerPill name={ entry.owner_name } />
                </span>
            </span>
            { /* Reading order: when, then what holds it */ }
            { card ? <span data-why="">{ when }{ hold }</span> : <>{ when }{ hold }</> }
        </button>
        { !starting && <Popover items={ () => queued_menu( entry ) } label={ `Actions for queued ${ entry.title }` } /> }
    </Wrap>

}

/** Queued launches as a sidebar list. */
export const QueuedRows = ( { entries } ) => <ul>
    { entries.map( entry => <li key={ entry.id } style={ { listStyle: `none` } }><QueuedThread entry={ entry } /></li> ) }
</ul>
