import { Link, useNavigate } from 'react-router-dom'
import { StickyNote } from 'lucide-react'
import styled from 'styled-components'
import { Monogram } from '../atoms/Monogram.jsx'
import { ClosingBadge, OwnerPill, ReadyBadge } from '../atoms/OwnerPill.jsx'
import { RepoPill } from '../atoms/RepoPill.jsx'
import { StatusGlyph } from '../atoms/StatusGlyph.jsx'
import { Popover } from './Popover.jsx'
import { SnoozeChip } from './SnoozeChip.jsx'
import { EDGES } from './ThreadRow.jsx'
import { thread_menu } from './thread_menu.js'
import { glyph_state, use_model } from '../../modules/triage.js'
import { effective_muted, muted_for } from '../../modules/muted.js'
import { note_of } from '../../modules/notes.js'
import { set_ui } from '../../modules/store.js'
import { AGENT_NAMES, ago } from '../../modules/format.js'
import { swallow_release_click } from '../../hooks/use_long_press.js'

// The card is a link, so its ⋯ menu sits beside it in this wrapper, over the time corner
const Wrap = styled.div`
    container: thread-card / inline-size;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    position: relative;

    /* ⋯ shows on hover, keyboard focus and while its menu is open; the time steps aside */
    > div:last-child { opacity: 0; position: absolute; right: 0.375rem; top: 0.375rem; transition: opacity 160ms ease; }
    &:hover > div:last-child, &:has(:focus-visible) > div:last-child, > div:last-child:has([aria-expanded='true']) { opacity: 1; }
    &:hover time, &:has(:focus-visible) time, &:has([aria-expanded='true']) time { opacity: 0; }
    /* A group member's state words step aside for the ⋯ the same way */
    [data-member] > div > :last-child { transition: opacity 160ms ease; }
    &:hover [data-member] > div > :last-child, &:has(:focus-visible) [data-member] > div > :last-child, &:has([aria-expanded='true']) [data-member] > div > :last-child { opacity: 0; }

    /* Snoozed: the wake chip sits in the bottom corner beside the repo, clear of the state words and the ⋯ */
    > [data-snooze] { bottom: 0.625rem; position: absolute; right: 0.875rem; }

    /* An owner or Ready to merge can wrap the time off the top line: keep the ⋯ corner free */
    && > a > div:first-child:has([data-owner], [data-merge-ready]) { padding-right: 2rem; }

    /* Touch has no hover: ⋯ always shows, and the top line ends left of it instead of hiding */
    @media (pointer: coarse) {
        > div:last-child { opacity: 1; }
        && time { opacity: 1; }
        /* The top line keeps clear of it, whichever part wrapped */
        &&:has(> [data-thread-menu]) > a > div:first-child { padding-right: 2rem; }
        && [data-member] > div > :last-child { opacity: 1; }
    }
`

const Card = styled( Link )`
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 0.75rem;
    /* The status color as a stripe down the left edge, like the sidebar rows
       (solid even for waiting: a box-shadow can't dash). Resting cards draw it
       transparent, so their edge is just the border. Hover and keyboard focus
       add their shadows beside it, never instead of it */
    --stripe-width: 4px;
    --stripe: inset var(--stripe-width) 0 0 ${ ( { $stripe } ) => $stripe };
    box-shadow: var(--stripe);
    color: inherit;
    display: grid;
    gap: 0.5rem;
    grid-template-columns: minmax(0, 1fr);
    padding: 0.75rem 0.875rem 0.75rem calc(0.875rem + var(--stripe-width));
    text-decoration: none;
    transition: transform 160ms ease, box-shadow 160ms ease;

    &:hover { box-shadow: var(--stripe), 0 4px 14px rgb(0 0 0 / 8%); transform: translateY(-1px); }
    &:focus-visible { box-shadow: var(--stripe), 0 0 0 5px var(--halo); }
    &:hover:focus-visible { box-shadow: var(--stripe), 0 0 0 5px var(--halo), 0 4px 14px rgb(0 0 0 / 8%); }
    > div { align-items: center; display: flex; gap: 0.5rem; min-width: 0; }
    /* State, owner, ready to merge, age: more than fits wraps */
    &:not([data-member]) > div:first-child { flex-wrap: wrap; }
    strong { font-weight: 600; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    time { color: var(--muted); flex-shrink: 0; font-size: 0.75rem; margin-left: auto; transition: opacity 160ms ease; white-space: nowrap; }
    p { color: var(--muted); display: -webkit-box; font-size: 0.875rem; margin: 0; overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: ${ ( { $lines } ) => $lines }; }

    /* A group member: one header line (agent, state), one line of what it is doing */
    /* Its stripe stays no heavier than the group card's own 3px one */
    &[data-member] { --stripe-width: 3px; background: var(--background); border-radius: 0.5rem; gap: 0.25rem; padding: 0.5rem 0.625rem 0.5rem calc(0.625rem + var(--stripe-width)); }
    /* Enlarged text on a phone: the state takes its own line before the agent's name is cut */
    &[data-member] > div { flex-wrap: wrap; }
    &[data-member] > div > :last-child { margin-left: auto; min-width: 0; }

    /* Room for the snooze chip at the repo pill's end; with no pill, room below the content */
    ${ ( { $snoozed } ) => $snoozed && `
        > [data-repo-pill] { max-width: calc(100% - 9rem); }
        @container thread-card (max-width: 18rem) { padding-bottom: 2.5rem; > [data-repo-pill] { max-width: 100%; } }
    ` }
    ${ ( { $chip_row } ) => $chip_row && `padding-bottom: 2.5rem;` }
`

// Note to self as a post-it chip: up to two lines, the full text in the tooltip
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
    span { display: -webkit-box; overflow: hidden; overflow-wrap: anywhere; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
`

// A numbered-choice question needs you as much as a plain ask does; a launch on its way is busy
const CARD_EDGES = { ...EDGES, question: `var(--warning)`, starting: `var(--accent)` }

/**
 * A thread as a card (board columns): state as plain words with a left-edge stripe in its color, agent,
 * title (the slug is the tooltip), repo as a tinted pill, and the most useful line (open ask, else summary, else preview),
 * plus the note to self as a chip when there is one.
 * Like a sidebar row it has the thread's ⋯ menu: on hover, and on right-click.
 * Snoozed cards show when they wake in a chip at the bottom corner.
 * @param {Object} props
 * @param {Object} props.row - Thread row
 * @param {boolean} [props.member=false] - Inside a group card: agent and state on one line, one line of text, no repo
 */
export function ThreadCard( { row, member = false, ...props } ) {

    // A launch on its way is shown, never opened or acted on
    const menu = !row.pending

    const navigate = useNavigate()
    const { prefs, fleet } = use_model()

    // The stripe uses the sidebar's edge colors: a color says "look here" or "busy",
    // resting states (idle, frozen, snoozed) have none
    const state = glyph_state( row )
    const stripe = !row.snoozed && CARD_EDGES[ state ] || `transparent`

    const note = row.note ?? note_of( prefs, row.thread_id )?.text
    // A muted reply (Settings → Muted) never stands in as the card's text
    const muted = muted_for( effective_muted( prefs, fleet ) )
    const text = row.open_asks?.[ 0 ]?.text || [ row.session?.summary, row.session?.preview ].find( said => said && !muted( said ) ) || row.session?.title

    // Same rules as the sidebar: the ⋯ menu where it shows, else the touch sheet.
    // Shift/⌘ keep the browser's menu (open in new tab); the menu's portal is not the card's
    const context_menu = event => {
        if( !menu || !event.currentTarget.contains( event.target ) || event.shiftKey || event.metaKey ) return
        event.preventDefault()
        // Held by touch: lifting the finger must not press what the menu put under it
        swallow_release_click()
        const trigger = event.currentTarget.querySelector( `[data-thread-menu] [aria-haspopup="menu"]` )
        if( trigger?.offsetParent ) trigger.click()
        else set_ui( { menu: row.thread_id } )
    }

    return <Wrap data-thread={ row.thread_id } onContextMenu={ context_menu }>
        { member ? <Card $lines={ 1 } $stripe={ stripe } aria-disabled={ row.pending || undefined } aria-label={ `${ AGENT_NAMES[ row.session?.agent ] || row.session?.agent }: ${ row.title || row.name }` } data-member="" to={ `/t/${ row.thread_id }` } { ...props } onClick={ row.pending ? event => event.preventDefault() : props.onClick }>
            <div>
                { row.session && <Monogram agent={ row.session.agent } /> }
                <strong title={ row.session?.model || undefined }>{ AGENT_NAMES[ row.session?.agent ] || row.session?.agent }</strong>
                <StatusGlyph hollow={ Boolean( row.snoozed ) } labelled quiet state={ state } />
            </div>
            { text && <p>{ text }</p> }
        </Card> : <Card $lines={ 2 } $chip_row={ Boolean( menu && row.snoozed && !row.repo ) } $snoozed={ Boolean( menu && row.snoozed ) } $stripe={ stripe } aria-disabled={ row.pending || undefined } to={ `/t/${ row.thread_id }` } { ...props } onClick={ row.pending ? event => event.preventDefault() : props.onClick }>
            <div>
                { /* Plain words beside a colored icon; the color itself is the stripe.
                     Snoozed: its real state, muted, so it reads as resting rather than idle */ }
                <StatusGlyph hollow={ Boolean( row.snoozed ) } labelled quiet state={ state } />
                { /* The admin's view of a colleague's thread: whose, and whether its branch waits to merge */ }
                <OwnerPill name={ row.owner_name } />
                { row.session?.ready_to_merge && <ReadyBadge /> }
                { row.session?.close_when_safe && <ClosingBadge /> }
                <time>{ ago( row.recent_at ) }</time>
            </div>
            <div>
                { row.session && <Monogram agent={ row.session.agent } /> }
                <strong title={ row.title !== row.name ? row.name : undefined }>{ row.title || row.name }</strong>
            </div>
            { text && <p>{ text }</p> }
            { note && <NoteChip title={ note }><StickyNote aria-label="Note to self" strokeWidth={ 1.75 } /><span>{ note }</span></NoteChip> }
            <RepoPill row={ row } />
        </Card> }
        { menu && !member && row.snoozed && <span data-snooze=""><SnoozeChip row={ row } /></span> }
        { menu && <div data-thread-menu=""><Popover items={ () => thread_menu( row, { navigate } ) } label={ `Actions for ${ row.name }` } /></div> }
    </Wrap>

}
