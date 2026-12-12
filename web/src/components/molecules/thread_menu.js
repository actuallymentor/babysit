import { AlarmClock, Archive, Bell, ExternalLink, Files, GitFork, Info, Layers2, MailOpen, Pencil, Pin, PinOff, Power, RotateCcw, Route, Search, Snowflake, SquareTerminal, StickyNote, Sun, Tag, UserRound } from 'lucide-react'
import { archive, can_snooze, close, mark_read, restart, set_group, snooze, toggle_freeze, toggle_pin, unsnooze } from '../../modules/actions.js'
import { can } from '../../modules/data.js'
import { note_of } from '../../modules/notes.js'
import { get_state, set_ui } from '../../modules/store.js'
import { select_model } from '../../modules/triage.js'
import { clock, presets, until_label } from '../../modules/snooze.js'

/**
 * The submenu itself, on its own for the chip's menu.
 * @param {Object} row - Thread row
 * @param {number} [now=Date.now()] - Epoch ms
 */
export const snooze_choices = ( row, now = Date.now() ) => [
    row.snoozed && { id: `unsnooze`, label: `Unsnooze`, command: `Unsnooze`, aside: until_label( row.snoozed, now ), run: () => unsnooze( row.thread_id ) },
    ...presets( now ).map( preset => ( {
        id: `snooze-${ preset.id }`,
        label: preset.label,
        command: `Snooze ${ preset.label.toLowerCase() }`,
        // Every preset lands within the week: the clock alone says when
        aside: clock( preset.at ),
        // Resolved again at click: a palette left open must not snooze from a stale `now`
        run: () => snooze( row.thread_id, presets().find( fresh => fresh.id === preset.id ).at ),
    } ) ),
    { id: `snooze-pick`, label: `Pick time…`, command: `Snooze at a custom time…`, run: () => set_ui( { snooze: row.thread_id } ) },
].filter( Boolean )

/**
 * Snooze ▸ : Unsnooze while snoozed, the presets with their resolved time,
 * then Pick time… for anything else. Also the chip's menu (ThreadCard, ThreadRow).
 * @param {Object} row - Thread row
 * @returns {Object} Menu item with `items`
 */
export const snooze_item = row => {
    const now = Date.now()
    if( !can_snooze() ) return { id: `snooze`, group: `Organise`, label: `Snooze`, icon: AlarmClock, run: () => {}, disabled: true, hint: `Needs a newer babysit on the host` }
    return {
        id: `snooze`,
        group: `Organise`,
        label: `Snooze`,
        icon: AlarmClock,
        items: snooze_choices( row, now ),
    }
}

/**
 * Every action a thread offers, grouped by how often you reach for it:
 * organise (daily), session (weekly), advanced (rare), then the destructive
 * pair at the bottom. Items a session cannot take are disabled with the
 * reason instead of hidden, so nothing moves. Rows and the thread page share
 * this one definition. Popovers show Organise and Session as collapsible groups.
 * @param {Object} row - Thread row from triage
 * @param {Object} options
 * @param {Function} options.navigate - Router navigate
 * @param {boolean} [options.in_thread=false] - Thread page: no Open, but Rename
 * @param {boolean} [options.inline=in_thread] - Mark read and Pin live outside the menu
 * @param {Function} [options.info] - Thread page: opens the thread info sheet
 * @param {Function} [options.where] - Thread page: opens the where-we're-at sheet (top, ungrouped)
 * @param {Function} [options.search] - Thread page on phones: opens the thread search (the header pill on desktop)
 * @param {Function} [options.artifacts] - Thread page: opens the thread's artifacts list
 * @param {boolean} [options.terminal=true] - Offer Terminal…; the thread page has it as a header icon
 * @returns {Object[]} `{ id, label, icon, run, group, danger?, disabled?, hint? }`
 */
export const thread_menu = ( row, { navigate, in_thread = false, inline = in_thread, info = null, where = null, search = null, artifacts = null, terminal = true } ) => {

    const { session } = row
    const live = Boolean( session?.live )
    const frozen = session?.status === `frozen`
    // Fork: offered where the dispatcher knows the kind; disabled (with why) where it would refuse.
    // Mirrors the dispatcher's host refusals (antigravity: no native fork, so no host handoff)
    const { fleet, prefs } = select_model( get_state() )
    const has = flag => Boolean( session?.modifiers?.includes( flag ) )
    const can_fork = live && Boolean( fleet?.host_kinds?.includes( `fork` ) )
    const fork_blocked = !fleet?.roots?.length ? `Needs a launch root (babysit web roots add)`
        : has( `host` ) && ( has( `sandbox` ) || has( `mudbox` ) ) ? `Host sandbox and mudbox threads cannot fork`
            : has( `host` ) && session?.agent === `antigravity` ? `Antigravity host threads cannot fork` : null
    const has_note = Boolean( row.note ?? note_of( prefs, row.thread_id ) )

    // The note editor lives in the thread view: open the thread, then edit
    const edit_note = () => {
        // Already editing it: just bring the cursor back
        if( get_state().ui.note_edit === row.thread_id ) return document.querySelector( `textarea[data-note]` )?.focus()
        set_ui( { note_edit: row.thread_id } )
        if( !in_thread ) navigate( `/t/${ row.thread_id }` )
    }

    return [

        // Catch-up first and ungrouped, so nested menus never bury it
        where && { id: `where`, label: `Where we're at…`, icon: Route, run: where },
        search && { id: `search`, label: `Search thread…`, icon: Search, run: search },
        // Its own one-item group: shown up front too (nested menus fold only groups of two or more)
        artifacts && { id: `artifacts`, group: `Artifacts`, label: `Artifacts…`, icon: Files, run: artifacts },

        // Organise: the everyday actions
        !in_thread && { id: `open`, group: `Organise`, label: `Open`, icon: ExternalLink, run: () => navigate( `/t/${ row.thread_id }` ) },
        !inline && live && ( session.unread || row.needs ) && { id: `read`, group: `Organise`, label: `Mark read`, icon: MailOpen, run: () => mark_read( session ) },
        !inline && { id: `pin`, group: `Organise`, label: row.pinned ? `Unpin` : `Pin`, icon: row.pinned ? PinOff : Pin, run: () => toggle_pin( row.thread_id ) },
        // Only live threads are rows on the board and in Needs you: a closed one has nowhere to rest or wake
        live && snooze_item( row ),
        { id: `labels`, group: `Organise`, label: `Labels…`, icon: Tag, run: () => set_ui( { labels: row.thread_id } ) },
        { id: `note`, group: `Organise`, label: has_note ? `Edit note…` : `Add note…`, icon: StickyNote, run: edit_note },
        { id: `notify`, group: `Organise`, label: `Notify level…`, icon: Bell, run: () => set_ui( { notify: row.thread_id } ) },
        info && { id: `info`, group: `Organise`, label: `Thread info…`, icon: Info, run: info },
        in_thread && { id: `rename`, group: `Organise`, label: `Rename`, icon: Pencil, run: () => set_ui( { rename: row.thread_id } ) },
        // Pull just this thread out of its group; the other agents stay together
        session?.group && fleet?.host_kinds?.includes( `group` ) && { id: `ungroup`, group: `Organise`, label: `Remove from group`, icon: Layers2, run: () => set_group( row.thread_id ) },

        // Session: what the container does
        // A copy with its own options: history and files carry over, agent and model are picked anew
        can_fork && { id: `fork`, group: `Session`, label: `Fork…`, icon: GitFork, run: () => set_ui( { sheet: { fork: session.session_id } } ), ...fork_blocked && { disabled: true, hint: fork_blocked } },
        live && { id: `restart`, group: `Session`, label: `Restart`, icon: RotateCcw, run: () => restart( session ) },
        live && { id: `freeze`, group: `Session`, label: frozen ? `Unfreeze` : `Freeze`, icon: frozen ? Sun : Snowflake, run: () => toggle_freeze( session ) },
        live && { id: `account`, group: `Session`, label: `Move account…`, icon: UserRound, run: () => set_ui( { account: session.session_id } ) },

        // Advanced: for when something is off
        // One sheet: terminal snapshot, live typing, key pad, tool calls
        terminal && live && { id: `keys`, group: `Advanced`, label: `Terminal…`, icon: SquareTerminal, run: () => set_ui( { terminal: session.session_id, typing: can( session, `typing` ) } ) },

        // Ends the thread's life: always last, unlabelled
        live && { id: `archive`, group: `end`, label: `Archive`, icon: Archive, run: () => archive( session ) },
        live && { id: `close`, group: `end`, label: `Close…`, icon: Power, run: () => close( session ), danger: true },

    ].filter( Boolean )

}
