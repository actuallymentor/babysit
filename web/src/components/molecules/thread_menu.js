import { Archive, Bell, Bug, ExternalLink, Keyboard, MailOpen, Moon, Pencil, Pin, PinOff, Power, RotateCcw, Snowflake, Sun, Tag, UserRound } from 'lucide-react'
import { archive, close, mark_read, restart, shelve, toggle_freeze, toggle_pin } from '../../modules/actions.js'
import { can, can_act } from '../../modules/data.js'
import { set_ui } from '../../modules/store.js'

/**
 * Every action a thread offers, in menu order: organise first (labels before
 * acting, as on phones), lifecycle after, close last. Items a session cannot
 * take are disabled with the reason instead of hidden, so nothing moves.
 * @param {Object} row - Thread row from triage
 * @param {Object} options
 * @param {Function} options.navigate - Router navigate
 * @param {boolean} [options.in_thread=false] - Hide "Open" inside the thread
 * @returns {Object[]} `{ id, label, icon, run, danger?, disabled?, hint? }`
 */
export const thread_menu = ( row, { navigate, in_thread = false } ) => {

    const { session } = row
    const live = Boolean( session?.live )
    const frozen = session?.status === `frozen`
    const restart_hint = `Restart session to enable`

    return [
        !in_thread && { id: `open`, label: `Open`, icon: ExternalLink, run: () => navigate( `/t/${ row.thread_id }` ) },
        live && ( session.unread || row.needs ) && { id: `read`, label: `Mark read`, icon: MailOpen, run: () => mark_read( session ) },
        { id: `pin`, label: row.pinned ? `Unpin` : `Pin`, icon: row.pinned ? PinOff : Pin, run: () => toggle_pin( row.thread_id ) },
        { id: `labels`, label: `Labels…`, icon: Tag, run: () => set_ui( { labels: row.thread_id } ) },
        { id: `notify`, label: `Notify level…`, icon: Bell, run: () => set_ui( { notify: row.thread_id } ) },
        in_thread && { id: `rename`, label: `Rename`, icon: Pencil, run: () => set_ui( { rename: row.thread_id } ) },
        live && !session.parked && { id: `quiet`, label: `Move to quiet`, icon: Moon, run: () => shelve( session ), disabled: !can_act( session, `shelve` ), hint: !can_act( session, `shelve` ) && restart_hint },
        live && { id: `restart`, label: `Restart`, icon: RotateCcw, run: () => restart( session ) },
        live && { id: `freeze`, label: frozen ? `Unfreeze` : `Freeze`, icon: frozen ? Sun : Snowflake, run: () => toggle_freeze( session ) },
        live && { id: `account`, label: `Move account…`, icon: UserRound, run: () => set_ui( { account: session.session_id } ) },
        live && { id: `keys`, label: `Send keys…`, icon: Keyboard, run: () => set_ui( { keys: session.session_id } ), disabled: !can( session, `keys` ), hint: !can( session, `keys` ) && restart_hint },
        live && { id: `debug`, label: `Debug drawer`, icon: Bug, run: () => set_ui( { debug: session.session_id } ) },
        live && { id: `archive`, label: `Archive`, icon: Archive, run: () => archive( session ) },
        live && { id: `close`, label: `Close…`, icon: Power, run: () => close( session ), danger: true },
    ].filter( Boolean )

}
