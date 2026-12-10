import { Archive, Bell, ExternalLink, GitFork, Info, MailOpen, Pencil, Pin, PinOff, Power, RotateCcw, Route, Snowflake, SquareTerminal, StickyNote, Sun, Tag, UserRound } from 'lucide-react'
import { archive, close, mark_read, restart, toggle_freeze, toggle_pin } from '../../modules/actions.js'
import { can } from '../../modules/data.js'
import { note_of } from '../../modules/notes.js'
import { get_state, set_ui } from '../../modules/store.js'
import { select_model } from '../../modules/triage.js'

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
 * @param {boolean} [options.terminal=true] - Offer Terminal…; the thread page has it as a header icon
 * @returns {Object[]} `{ id, label, icon, run, group, danger?, disabled?, hint? }`
 */
export const thread_menu = ( row, { navigate, in_thread = false, inline = in_thread, info = null, where = null, terminal = true } ) => {

    const { session } = row
    const live = Boolean( session?.live )
    const frozen = session?.status === `frozen`
    // Older dispatchers refuse the `fork` kind: offer it only where the host says so
    // Fork: offered where the dispatcher knows the kind; disabled (with why) where it would refuse
    const { fleet } = select_model( get_state() )
    const has = flag => Boolean( session?.modifiers?.includes( flag ) )
    const can_fork = live && Boolean( fleet?.host_kinds?.includes( `fork` ) )
    const fork_blocked = !fleet?.roots?.length ? `Needs a launch root (babysit web roots add)`
        : has( `host` ) && ( has( `sandbox` ) || has( `mudbox` ) ) ? `Host sandbox and mudbox threads cannot fork` : null
    const has_note = Boolean( row.note ?? note_of( select_model( get_state() ).prefs, row.thread_id ) )

    // The note editor lives in the thread view: open the thread, then edit
    const edit_note = () => {
        set_ui( { note_edit: row.thread_id } )
        if( !in_thread ) navigate( `/t/${ row.thread_id }` )
    }

    return [

        // Catch-up first and ungrouped, so nested menus never bury it
        where && { id: `where`, label: `Where we're at…`, icon: Route, run: where },

        // Organise: the everyday actions
        !in_thread && { id: `open`, group: `Organise`, label: `Open`, icon: ExternalLink, run: () => navigate( `/t/${ row.thread_id }` ) },
        !inline && live && ( session.unread || row.needs ) && { id: `read`, group: `Organise`, label: `Mark read`, icon: MailOpen, run: () => mark_read( session ) },
        !inline && { id: `pin`, group: `Organise`, label: row.pinned ? `Unpin` : `Pin`, icon: row.pinned ? PinOff : Pin, run: () => toggle_pin( row.thread_id ) },
        { id: `labels`, group: `Organise`, label: `Labels…`, icon: Tag, run: () => set_ui( { labels: row.thread_id } ) },
        { id: `note`, group: `Organise`, label: has_note ? `Edit note…` : `Add note…`, icon: StickyNote, run: edit_note },
        { id: `notify`, group: `Organise`, label: `Notify level…`, icon: Bell, run: () => set_ui( { notify: row.thread_id } ) },
        info && { id: `info`, group: `Organise`, label: `Thread info…`, icon: Info, run: info },
        in_thread && { id: `rename`, group: `Organise`, label: `Rename`, icon: Pencil, run: () => set_ui( { rename: row.thread_id } ) },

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
