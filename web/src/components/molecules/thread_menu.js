import { AlarmClock, Archive, Bell, CalendarClock, ExternalLink, Files, GitFork, GitMerge, Image, Info, Layers2, ListRestart, MailOpen, Pencil, Pin, PinOff, Power, RotateCcw, Route, Search, Snowflake, SquareTerminal, StickyNote, Sun, Tag, UserRound } from 'lucide-react'
import { close_look } from '../../modules/close_check.js'
import { archive, can_change_logos, can_snooze, close, mark_read, merge_branch, restart, set_group, set_ready, toggle_freeze, toggle_pin, unsnooze } from '../../modules/actions.js'
import { can } from '../../modules/data.js'
import { note_of } from '../../modules/notes.js'
import { get_state, set_ui } from '../../modules/store.js'
import { select_model } from '../../modules/triage.js'
import { until_label } from '../../modules/snooze.js'
import { merge_powers } from '../../modules/users.js'

/**
 * A snoozed thread's choices, also the chip's menu: Unsnooze, or a new time.
 * @param {Object} row - Thread row
 * @param {number} [now=Date.now()] - Epoch ms
 */
export const snooze_choices = ( row, now = Date.now() ) => [
    { id: `unsnooze`, label: `Unsnooze`, command: `Unsnooze`, aside: until_label( row.snoozed, now ), run: () => unsnooze( row.thread_id ) },
    { id: `snooze-pick`, label: `Change time…`, command: `Snooze until…`, run: () => set_ui( { snooze: row.thread_id } ) },
]

/**
 * Snooze…: the typed field (no presets) in a sheet. While snoozed, Snooze ▸
 * holds Unsnooze and Change time… (as the chip's menu does).
 * @param {Object} row - Thread row
 * A thread kept in Idle has no time to change: it gets Snooze… like any other.
 * @returns {Object} Menu item, with `items` while snoozed
 */
export const snooze_item = row => {
    if( !can_snooze() ) return { id: `snooze`, group: `Organise`, label: `Snooze`, icon: AlarmClock, run: () => {}, disabled: true, hint: `Needs a newer babysit on the host` }
    if( Number.isFinite( row.snoozed ) ) return { id: `snooze`, group: `Organise`, label: `Snooze`, icon: AlarmClock, items: snooze_choices( row ) }
    return { id: `snooze`, group: `Organise`, label: `Snooze…`, icon: AlarmClock, run: () => set_ui( { snooze: row.thread_id } ) }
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
 * @param {Function} [options.search] - Thread page: opens the thread search
 * @param {Function} [options.artifacts] - Thread page: opens the thread's artifacts list
 * @param {boolean} [options.terminal=true] - Offer Terminal…; the thread page has it as a header icon
 * @returns {Object[]} `{ id, label, icon, run, group, danger?, disabled?, hint? }`
 */
export const thread_menu = ( row, { navigate, in_thread = false, inline = in_thread, info = null, where = null, search = null, artifacts = null, terminal = true } ) => {

    const { session } = row
    const live = Boolean( session?.live )
    const frozen = session?.status === `frozen`
    // In a thread its Close… carries the safe-to-close color, like the header icon
    const look = in_thread && live ? close_look( session ) : null
    // Fork: offered where the dispatcher knows the kind; disabled (with why) where it would refuse.
    // Mirrors the dispatcher's host refusals (antigravity: no native fork, so no host handoff)
    const { fleet, prefs, me } = select_model( get_state() )
    // Multi-user merge-back: a colleague flags their clone ready; the admin merges a colleague's clone
    const colleague = Boolean( me && !me.admin )
    const { can_ready, can_merge } = merge_powers( me, fleet, session )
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
        live && row.snoozed === `kept` && { id: `unkeep`, group: `Organise`, label: `Take out of Idle`, icon: ListRestart, run: () => unsnooze( row.thread_id ) },
        live && snooze_item( row ),
        // A --loop thread: its next run at a time of your choosing (the queue badge has the same)
        live && session.queue?.repeat && can( session, `loop_move` ) && { id: `loop-move`, group: `Organise`, label: `Move next loop run…`, icon: CalendarClock, run: () => set_ui( { loop_move: row.thread_id } ) },
        { id: `labels`, group: `Organise`, label: `Labels…`, icon: Tag, run: () => set_ui( { labels: row.thread_id } ) },
        { id: `note`, group: `Organise`, label: has_note ? `Edit note…` : `Add note…`, icon: StickyNote, run: edit_note },
        { id: `notify`, group: `Organise`, label: `Notify level…`, icon: Bell, run: () => set_ui( { notify: row.thread_id } ) },
        // Cards show it
        !in_thread && row.repo_key && can_change_logos() && { id: `logo`, group: `Organise`, label: `Project logo…`, icon: Image, run: () => set_ui( { logo: { repo_key: row.repo_key, repo: row.repo } } ) },
        info && { id: `info`, group: `Organise`, label: `Thread info…`, icon: Info, run: info },
        in_thread && { id: `rename`, group: `Organise`, label: `Rename`, icon: Pencil, run: () => set_ui( { rename: row.thread_id } ) },
        // Pull just this thread out of its group; the other agents stay together
        session?.group && fleet?.host_kinds?.includes( `group` ) && { id: `ungroup`, group: `Organise`, label: `Remove from group`, icon: Layers2, run: () => set_group( row.thread_id ) },

        // Session: what the container does
        // A copy with its own options: history and files carry over, agent and model are picked anew
        can_fork && { id: `fork`, group: `Session`, label: `Fork…`, icon: GitFork, run: () => set_ui( { sheet: { fork: session.session_id } } ), ...fork_blocked && { disabled: true, hint: fork_blocked } },
        live && { id: `restart`, group: `Session`, label: `Restart`, icon: RotateCcw, run: () => restart( session ) },
        live && { id: `freeze`, group: `Session`, label: frozen ? `Unfreeze` : `Freeze`, icon: frozen ? Sun : Snowflake, run: () => toggle_freeze( session ) },
        // Only Claude's threads can move, and only the admin moves them (colleagues use their granted logins)
        live && !colleague && session.agent === `claude` && { id: `account`, group: `Session`, label: `Move account…`, icon: UserRound, run: () => set_ui( { account: session.session_id } ) },
        can_ready && { id: `ready`, group: `Session`, label: session.ready_to_merge ? `Not ready to merge` : `Ready to merge`, icon: GitMerge, run: () => set_ready( session, !session.ready_to_merge ) },
        can_merge && { id: `merge`, group: `Session`, label: `Merge branch…`, icon: GitMerge, run: () => merge_branch( session, row.owner_name || undefined ) },

        // Advanced: for when something is off
        // One sheet: terminal snapshot, live typing, key pad, tool calls
        terminal && live && { id: `keys`, group: `Advanced`, label: `Terminal…`, icon: SquareTerminal, run: () => set_ui( { terminal: session.session_id, typing: can( session, `typing` ) } ) },

        // Ends the thread's life: always last, unlabelled
        live && { id: `archive`, group: `end`, label: `Archive`, icon: Archive, run: () => archive( session ) },
        live && { id: `close`, group: `end`, label: `Close…`, icon: Power, run: () => close( session, { verdict: in_thread } ), danger: true, ...look && { tone: look.color, tone_name: look.tone, hint: look.label } },

    ].filter( Boolean )

}
