import { useId, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ChevronDown, StickyNote } from 'lucide-react'
import styled, { css } from 'styled-components'
import { AgentMark, has_logo } from '../atoms/AgentMark.jsx'
import { Button } from '../atoms/Button.jsx'
import { ClosingBadge, OwnerPill, ReadyBadge } from '../atoms/OwnerPill.jsx'
import { RepoAvatar, TEXT_LEFT, beside_picture, square_foot, use_picture } from '../atoms/RepoPicture.jsx'
import { RepoPill } from '../atoms/RepoPill.jsx'
import { StatusGlyph } from '../atoms/StatusGlyph.jsx'
import { Popover } from './Popover.jsx'
import { SnoozeChip } from './SnoozeChip.jsx'
import { thread_menu } from './thread_menu.js'
import { glyph_state, use_model } from '../../modules/triage.js'
import { effective_muted, muted_for } from '../../modules/muted.js'
import { is_working } from '../../modules/pictures.js'
import { note_of } from '../../modules/notes.js'
import { set_ui } from '../../modules/store.js'
import { AGENT_NAMES, ago } from '../../modules/format.js'
import { use_coarse } from '../../hooks/use_media.js'
import { swallow_release_click, use_long_press } from '../../hooks/use_long_press.js'

// The card: its line on top, the details under it once unfolded
const Wrap = styled.div`
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 0.625rem;
    container: thread-card / inline-size;
    font-size: 0.9375rem;
    line-height: 1.4;
    transition: transform 160ms ease, box-shadow 160ms ease;

    &:hover { box-shadow: 0 4px 14px rgb(0 0 0 / 8%); transform: translateY(-1px); }
    &:has(> div > a:focus-visible) { box-shadow: 0 0 0 5px var(--halo); }
    a { color: inherit; outline: none; text-decoration: none; }
    /* The card wears the focus ring */
    && a:focus-visible { box-shadow: none; }
    /* A hold is ours: no link preview, no text selection */
    @media (pointer: coarse) { -webkit-touch-callout: none; -webkit-user-select: none; user-select: none; }
    @media (prefers-reduced-motion: reduce) { &:hover { transform: none; } }
`

// A wake time is long. In a column it shares the repo's line, and ⋯ opens to its left
const WAKE_BESIDE = css`
    @container thread-card (max-width: 20rem) {
        &:has(> [data-snooze]) [data-meta] { min-height: 1.25rem; padding-right: 9.25rem; }
        &:has(> [data-snooze]) > [data-thread-menu] > div { right: 9.25rem; }
        > [data-snooze] { bottom: 0.3125rem; position: absolute; right: 2.5rem; }
        /* Its reach upwards would cover the title's line */
        > [data-snooze] button::before { top: 0; }
    }
`

// Beside a picture there is no room for both, on phones either: it gets a line of its own, and ⋯ stays on the repo's
const WAKE_BELOW = css`
    @container thread-card (max-width: 26rem) {
        &:has(> [data-snooze]) > a { padding-bottom: 1.8125rem; }
        &:has(> [data-snooze]) > [data-thread-menu] > div { bottom: 1.3125rem; }
        /* No wider than its chip: the card under the rest of the line opens the thread */
        > [data-snooze] { bottom: 0.3125rem; left: ${ TEXT_LEFT }; margin-left: 0; max-width: calc(100% - ${ TEXT_LEFT } - 2.5rem); position: absolute; width: fit-content; }
        > [data-snooze] button { max-width: 100%; }
        /* Its reach stays off the repo's line, and off the details below */
        > [data-snooze] button::before { bottom: -0.3125rem; top: 0; }
    }
`

// Link, ⋯, wake chip and chevron sit side by side: buttons can't live inside a link
const Head = styled.div`
    align-items: center;
    display: flex;
    min-height: 2.75rem;
    padding-right: 0.25rem;
    position: relative;
    &:not(:last-child) { ${ square_foot } }

    /* Takes no room: it opens leftwards, over the end of the last line (clear of a long title), on hover, keyboard focus and while its menu is open */
    > [data-thread-menu] { align-self: stretch; opacity: 0; position: relative; transition: opacity 160ms ease; width: 0; }
    /* On the last line; its backdrop hides what is under it there, not the title above */
    > [data-thread-menu] > div { background: linear-gradient(var(--surface), var(--surface)) center / 100% 1.25rem no-repeat; bottom: 0; position: absolute; right: 0; }
    /* Its reach stays inside the card and off the title */
    > [data-thread-menu] button::before { bottom: 0; top: 0; }
    &:hover > [data-thread-menu], &:has(:focus-visible) > [data-thread-menu], > [data-thread-menu]:has([aria-expanded='true']) { opacity: 1; z-index: 1; }

    /* Touch has no hover: holding the card opens its menu, as in the thread list. A keyboard still reaches ⋯ */
    @media (pointer: coarse) { > [data-thread-menu]:not(:focus-within, :has([aria-expanded='true'])) { opacity: 0; pointer-events: none; } }

    > [data-snooze] { flex-shrink: 0; margin-left: 0.375rem; }
    ${ ( { $pictured } ) => $pictured ? WAKE_BELOW : WAKE_BESIDE }
`

const Line = styled( Link )`
    align-items: center;
    display: grid;
    flex: 1;
    gap: 0.5rem;
    grid-template-columns: ${ ( { $pictured } ) => $pictured ? `` : `auto ` }minmax(0, 1fr);
    min-width: 0;
    padding: 0.3125rem 0 0.3125rem 0.75rem;
    ${ ( { $pictured } ) => $pictured && css`
        align-self: stretch;
        ${ beside_picture }
    ` }

    /* The title is never cut. Everything else starts right under it, on every card, however short the title */
    > div { min-width: 0; }
    > div > strong { display: block; font-weight: 600; overflow-wrap: anywhere; }
    [data-meta] { align-items: center; display: flex; flex-wrap: wrap; gap: 0.0625rem 0.375rem; }
    /* A long repo name gives way, the time never does */
    [data-where] { align-items: center; display: flex; gap: 0.375rem; min-width: 0; }
    time { color: var(--muted); flex-shrink: 0; font-size: 0.75rem; line-height: 1.5; white-space: nowrap; }
    [data-repo-pill] + time::before { content: '·'; margin-right: 0.375rem; }

    [data-owner] { max-width: 9rem; }

    /* Rare marks are icons here; their words are in the details */
    [data-merge-ready] > span, [data-close-when-safe] > span { clip-path: inset(50%); height: 1px; overflow: hidden; position: absolute; width: 1px; }
    [data-merge-ready], [data-close-when-safe] { flex-shrink: 0; padding-left: 0.3125rem; padding-right: 0.3125rem; }
`

const NoteMark = styled.span`
    color: var(--note-text);
    display: inline-flex;
    flex-shrink: 0;

    svg { fill: var(--note); height: 0.875rem; width: 0.875rem; }
`

/** ⌄ that unfolds a card in place; reaches 44px to every side it can. */
export const FoldButton = styled( Button ).attrs( { $bare: true, $icon: true, type: `button` } )`
    color: var(--muted);

    &::before { height: 2.75rem; inset: 50% -0.25rem auto auto; transform: translateY(-50%); width: 2.75rem; }
    svg { transition: transform 160ms ease; }
    &[aria-expanded='true'] svg { transform: rotate(180deg); }
    @media (prefers-reduced-motion: reduce) { svg { transition: none; } }
`

// Unfolded: what the line leaves out. Aligned with the title, or across the card under its picture
const Details = styled( Link )`
    display: grid;
    gap: 0.375rem;
    grid-template-columns: minmax(0, 1fr);
    padding: ${ ( { $pictured } ) => $pictured ? `0.5rem 0.75rem 0.75rem` : `0 0.75rem 0.75rem 2.75rem` };

    > div { align-items: center; display: flex; flex-wrap: wrap; gap: 0.25rem 0.5rem; }
    small { color: var(--muted); font-size: 0.8125rem; }
    p { -webkit-box-orient: vertical; -webkit-line-clamp: 12; display: -webkit-box; font-size: 0.875rem; line-height: 1.5; margin: 0; overflow: hidden; overflow-wrap: anywhere; white-space: pre-line; }
    [data-summary] { color: var(--muted); }

    @container thread-card (max-width: 18.5rem) { padding-left: 0.75rem; }
`

// Note to self as a post-it chip
const NoteChip = styled.span`
    align-items: flex-start;
    background: var(--note);
    border-radius: 0.375rem;
    color: var(--note-text);
    display: inline-flex;
    font-size: 0.75rem;
    font-weight: 600;
    gap: 0.25rem;
    justify-self: start;
    max-width: 100%;
    min-width: 0;
    padding: 0.125rem 0.375rem;

    svg { flex-shrink: 0; height: 0.75rem; margin-top: 0.1875rem; width: 0.75rem; }
    span { -webkit-box-orient: vertical; -webkit-line-clamp: 4; display: -webkit-box; overflow: hidden; overflow-wrap: anywhere; }
`

/**
 * What a thread shows on the board, as a card of its own or as a row in a group's.
 * @param {Object} row - Thread row
 * @returns {{ state: string, ask: string|undefined, summary: string|undefined, note: string|undefined, context_menu: Function }}
 */
export const use_card = row => {

    const { prefs, fleet } = use_model()
    const coarse = use_coarse()

    const state = glyph_state( row )

    // A muted reply (Settings → Muted) never stands in as the card's text
    const muted = muted_for( effective_muted( prefs, fleet ) )
    const summary = [ row.session?.summary, row.session?.preview ].find( said => said && !muted( said ) )

    // Same rules as the sidebar: the ⋯ menu for a mouse, the sheet for touch.
    // Shift/⌘ keep the browser's menu (open in new tab); the menu's portal is not the card's
    const context_menu = event => {
        if( row.pending || !event.currentTarget.contains( event.target ) || event.shiftKey || event.metaKey ) return
        event.preventDefault()
        // Held by touch: lifting the finger must not press what the menu put under it
        swallow_release_click()
        if( coarse ) return set_ui( { menu: row.thread_id } )
        event.currentTarget.querySelector( `[data-thread-menu] [aria-haspopup="menu"]` ).click()
    }

    return { state, ask: row.open_asks?.[ 0 ]?.text, summary, note: row.note ?? note_of( prefs, row.thread_id )?.text, context_menu }

}

/**
 * A thread as a compact card (board columns): its repo's picture down the left side with the state as a badge on it
 * (without a picture: the state glyph with the agent's logo on it), the full title (the slug is the tooltip),
 * and under it the agent's logo, the repo and age, then rare marks. ⌄ unfolds the rest in
 * place: state and agent in words, the open ask, the summary and the note to self.
 * Like a sidebar row it has the thread's ⋯ menu: on hover, right-click, or a long-press on touch.
 * @param {Object} props
 * @param {Object} props.row - Thread row; other props go to its link
 */
export function ThreadCard( { row, ...props } ) {

    const navigate = useNavigate()
    const details_id = useId()
    const [ open, set_open ] = useState( false )
    const { state, ask, summary, note, context_menu } = use_card( row )
    const picture = use_picture( row.repo_key )
    const agent = row.session?.agent

    // A launch on its way is shown, never opened or acted on
    const live = !row.pending
    const bind = use_long_press( live ? () => set_ui( { menu: row.thread_id } ) : null )
    const { session } = row
    const title = row.title || row.name
    const to = `/t/${ row.thread_id }`

    // A touch hold is the hook's (it prevents the default); a mouse's right-click is the menu's
    const open_menu = event => {
        bind.onContextMenu( event )
        if( !event.defaultPrevented ) context_menu( event )
    }

    return <Wrap data-leaving={ row.session?.leaving || undefined } data-thread={ row.thread_id } { ...bind } onContextMenu={ open_menu }>
        <Head $pictured={ Boolean( picture ) }>
            <Line $pictured={ Boolean( picture ) } aria-disabled={ row.pending || undefined } to={ to } { ...props } onClick={ row.pending ? event => event.preventDefault() : props.onClick }>
                { /* Snoozed: its real state, hollow, so it reads as resting rather than idle */ }
                <RepoAvatar moving={ is_working( row ) } picture={ picture }><StatusGlyph agent={ agent } bare={ Boolean( picture ) } hollow={ Boolean( row.snoozed ) } state={ state } /></RepoAvatar>
                <div>
                    <strong title={ row.title !== row.name ? row.name : undefined }>{ title }</strong>
                    <span data-meta="">
                        <span data-where="">
                            { picture && has_logo( agent ) && <AgentMark agent={ agent } inline /> }
                            <RepoPill plain={ Boolean( picture ) } quiet row={ row } />
                            { !row.snoozed && <time>{ ago( row.recent_at ) }</time> }
                        </span>
                        { note && <NoteMark data-note-mark="" title={ note }><StickyNote aria-label="Note to self" strokeWidth={ 1.75 } /></NoteMark> }
                        { /* The admin's view of a colleague's thread: whose, and whether its branch waits to merge */ }
                        <OwnerPill name={ row.owner_name } />
                        { session?.ready_to_merge && <ReadyBadge /> }
                        { session?.close_when_safe && <ClosingBadge /> }
                    </span>
                </div>
            </Line>
            { live && <div data-thread-menu=""><Popover items={ () => thread_menu( row, { navigate } ) } label={ `Actions for ${ row.name }` } /></div> }
            { live && row.snoozed && <span data-snooze=""><SnoozeChip row={ row } /></span> }
            { live && <FoldButton aria-controls={ open ? details_id : undefined } aria-expanded={ open } aria-label={ `Details of ${ title }` } onClick={ () => set_open( !open ) }><ChevronDown aria-hidden="true" strokeWidth={ 1.5 } /></FoldButton> }
        </Head>
        { /* Opens the thread and drags like the line; the keyboard already has that one */ }
        { live && open && <Details $pictured={ Boolean( picture ) } data-details="" id={ details_id } onDragStart={ props.onDragStart } tabIndex={ -1 } to={ to }>
            <div>
                <StatusGlyph hollow={ Boolean( row.snoozed ) } labelled quiet state={ state } />
                { session && <small>{ AGENT_NAMES[ session.agent ] || session.agent }</small> }
                { session?.ready_to_merge && <ReadyBadge /> }
                { session?.close_when_safe && <ClosingBadge /> }
            </div>
            { ask && <p>{ ask }</p> }
            { summary && summary !== ask && <p data-summary="">{ summary }</p> }
            { note && <NoteChip><StickyNote aria-label="Note to self" strokeWidth={ 1.75 } /><span>{ note }</span></NoteChip> }
        </Details> }
    </Wrap>

}
