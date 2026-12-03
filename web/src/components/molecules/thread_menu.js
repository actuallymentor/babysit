import { Archive, Bell, Bug, ExternalLink, Keyboard, MailOpen, Moon, Pencil, Pin, PinOff, Power, RotateCcw, Snowflake, Sun, Tag, UserRound } from 'lucide-react'
import { archive, close, mark_read, restart, shelve, toggle_freeze, toggle_pin } from '../../modules/actions.js'
import { can, can_act } from '../../modules/data.js'
import { set_ui } from '../../modules/store.js'

/**
 * Every action a thread offers, grouped by how often you reach for it:
 * organise (daily), session (weekly), advanced (rare), then the destructive
 * pair at the bottom. Items a session cannot take are disabled with the
 * reason instead of hidden, so nothing moves. Rows and the thread page share
 * this one definition; inside the thread, Mark read and Pin are header
 * buttons instead, so the menu leaves them out.
 * @param {Object} row - Thread row from triage
 * @param {Object} options
 * @param {Function} options.navigate - Router navigate
 * @param {boolean} [options.in_thread=false] - Thread page: no Open, but Rename
 * @param {boolean} [options.inline=in_thread] - Mark read and Pin live outside the menu (thread header)
 * @returns {Object[]} `{ id, label, icon, run, group, danger?, disabled?, hint? }`
 */
export const thread_menu = ( row, { navigate, in_thread = false, inline = in_thread } ) => {

    const { session } = row
    const live = Boolean( session?.live )
    const frozen = session?.status === `frozen`
    const restart_hint = `Restart session to enable`

    return [

        // Organise: the everyday actions
        !in_thread && { id: `open`, group: `Organise`, label: `Open`, icon: ExternalLink, run: () => navigate( `/t/${ row.thread_id }` ) },
        !inline && live && ( session.unread || row.needs ) && { id: `read`, group: `Organise`, label: `Mark read`, icon: MailOpen, run: () => mark_read( session ) },
        !inline && { id: `pin`, group: `Organise`, label: row.pinned ? `Unpin` : `Pin`, icon: row.pinned ? PinOff : Pin, run: () => toggle_pin( row.thread_id ) },
        { id: `labels`, group: `Organise`, label: `Labels…`, icon: Tag, run: () => set_ui( { labels: row.thread_id } ) },
        { id: `notify`, group: `Organise`, label: `Notify level…`, icon: Bell, run: () => set_ui( { notify: row.thread_id } ) },
        in_thread && { id: `rename`, group: `Organise`, label: `Rename`, icon: Pencil, run: () => set_ui( { rename: row.thread_id } ) },

        // Session: what the container does
        live && !session.parked && { id: `quiet`, group: `Session`, label: `Move to quiet`, icon: Moon, run: () => shelve( session ), disabled: !can_act( session, `shelve` ), hint: !can_act( session, `shelve` ) && restart_hint },
        live && { id: `restart`, group: `Session`, label: `Restart`, icon: RotateCcw, run: () => restart( session ) },
        live && { id: `freeze`, group: `Session`, label: frozen ? `Unfreeze` : `Freeze`, icon: frozen ? Sun : Snowflake, run: () => toggle_freeze( session ) },
        live && { id: `account`, group: `Session`, label: `Move account…`, icon: UserRound, run: () => set_ui( { account: session.session_id } ) },

        // Advanced: for when something is off
        // One drawer: snapshot, key pad and live typing
        live && { id: `keys`, group: `Advanced`, label: `Send keys…`, icon: Keyboard, run: () => set_ui( { debug: session.session_id, typing: can( session, `typing` ) } ), disabled: !can( session, `keys` ), hint: !can( session, `keys` ) && restart_hint },
        live && { id: `debug`, group: `Advanced`, label: `Terminal & debug`, icon: Bug, run: () => set_ui( { debug: session.session_id, typing: false } ) },

        // Ends the thread's life: always last, unlabelled
        live && { id: `archive`, group: `end`, label: `Archive`, icon: Archive, run: () => archive( session ) },
        live && { id: `close`, group: `end`, label: `Close…`, icon: Power, run: () => close( session ), danger: true },

    ].filter( Boolean )

}
