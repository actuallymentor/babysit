/**
 * Thread actions shared by menus, keyboard shortcuts, the palette and bulk
 * select. Each maps to exactly one request kind; consequential ones confirm.
 */
import { action_op, can_act, keys_op, launch_ref } from './data.js'
import { get_state, host, override_session, patch_prefs, set_ui, submit, toast } from './store.js'
import { select_model } from './triage.js'
import { note_of, set_note } from './notes.js'

// ── Confirm dialog ──────────────────────────────────────────────────

/**
 * Ask before acting. Resolves true on confirm, false on cancel.
 * @param {Object} options
 * @param {string} options.title - Question
 * @param {string} [options.body] - Consequence, in one sentence
 * @param {string} options.action - Confirm button label
 * @param {boolean} [options.danger=false] - Destructive styling
 */
export const confirm = options => new Promise( resolve => set_ui( { confirm: { ...options, resolve } } ) )

// ── Helpers ─────────────────────────────────────────────────────────

const has_dispatcher = () => Boolean( select_model( get_state() ).fleet )

const report = error => toast( error.message, { error: true } )

const monitor_action = ( session, action, label ) => submit( action_op( session, action ), { label: `${ label } ${ session.name }` } ).catch( report )

const busy = session => session.activity !== `idle` || Boolean( session.status )

// ── Single-thread actions ───────────────────────────────────────────

/** Mark read = done: drops the thread from Needs you. */
export const mark_read = session => {
    if( !session?.live ) return
    override_session( session.session_id, { unread: false, needs: null } )
    if( can_act( session, `read` ) ) return monitor_action( session, `read`, `Mark read` )
}

/** Move to the quiet drawer. */
export const shelve = session => {
    if( !session?.live ) return
    if( !can_act( session, `shelve` ) ) return toast( `Restart ${ session.name } to enable the quiet drawer`, { error: true } )
    override_session( session.session_id, { parked: true, needs: null } )
    return monitor_action( session, `shelve`, `Quiet` )
}

/** Restart; a busy session asks first and then forces. */
export const restart = async session => {
    if( !session?.live ) return
    const forced = busy( session )
    if( forced && !await confirm( { title: `Restart ${ session.name }?`, body: `It is ${ session.status || session.activity }; the current turn is cut off.`, action: `Restart anyway`, danger: true } ) ) return
    if( has_dispatcher() ) return host( `restart`, forced ? { ...launch_ref( session ), force: true } : launch_ref( session ), `Restart ${ session.name }` ).catch( report )
    return monitor_action( session, forced ? `force_restart` : `restart`, `Restart` )
}

/** Freeze or unfreeze, whichever applies. */
export const toggle_freeze = session => {
    if( !session?.live ) return
    const frozen = session.status === `frozen`
    if( has_dispatcher() ) return host( `freeze`, frozen ? { ...launch_ref( session ), unfreeze: true } : launch_ref( session ), `${ frozen ? `Unfreeze` : `Freeze` } ${ session.name }` ).catch( report )
    return monitor_action( session, frozen ? `unfreeze` : `freeze`, frozen ? `Unfreeze` : `Freeze` )
}

/** Close ALWAYS confirms, from any entry point. */
export const close = async sessions => {
    const list = [ sessions ].flat().filter( session => session?.live )
    if( !list.length ) return false
    const names = list.length === 1 ? list[ 0 ].name : `${ list.length } threads`
    if( !has_dispatcher() ) return toast( `Closing needs the host dispatcher: run babysit web init`, { error: true } )
    const ok = await confirm( { title: `Close ${ names }?`, body: `The agent stops and its container is removed. History stays and the thread can be resumed.`, action: `Close`, danger: true } )
    if( !ok ) return false
    list.forEach( session => host( `close`, launch_ref( session ), `Close ${ session.name }` ).catch( report ) )
    return true
}

/**
 * Archive one or more threads; confirms. A single thread's dialog also takes
 * a note to self (prefilled with its current note), saved on confirm.
 * @param {Object|Object[]} sessions - Live session(s)
 * @returns {Promise<boolean>} True once confirmed and sent, false on cancel
 */
export const archive = async sessions => {
    const list = [ sessions ].flat().filter( session => session?.live )
    if( !list.length ) return false
    const names = list.length === 1 ? list[ 0 ].name : `${ list.length } threads`
    // Dispatchers before 2.18 only mark the session archived; it keeps running
    const closes = select_model( get_state() ).fleet?.host_kinds?.includes( `wake` )
    const body = closes
        ? `Closes the session and frees its memory. Keeps the clone, transcript, queue, pins and labels; wake it any time.`
        : `This host's Babysit only marks it archived; the session keeps running. Run babysit update on the host to archive by closing and keeping.`
    const single = list.length === 1 ? list[ 0 ] : null
    const current = single && note_of( select_model( get_state() ).prefs, single.thread_id )?.text || ``
    const ok = await confirm( { title: `Archive ${ names }?`, body, action: `Archive`, ...single && { note: current } } )
    if( !ok ) return false
    if( single && ok.note.trim() !== current ) set_note( single.thread_id, ok.note )
    list.forEach( session => host( `archive`, launch_ref( session ), `Archive ${ session.name }` ).catch( report ) )
    return true
}

// ── Archived threads (host kinds `wake` / `unarchive`) ──────────────

/**
 * Wake an archived thread: un-archive, resume, un-pause its queue. With text,
 * the text becomes the first queue item, delivered once the agent is ready.
 * @param {Object} thread - Fleet history entry
 * @param {string} [text] - First message after waking
 */
export const wake = ( thread, text = `` ) => host( `wake`, { thread_id: thread.thread_id, ...text.trim() && { text: text.trim() } }, `Wake ${ thread.name || `thread` }` ).catch( report )

/**
 * Schedule (or clear, with null) when an archived thread wakes; nothing launches now.
 * @param {Object} thread - Fleet history entry
 * @param {number|null} at - Epoch ms, or null to clear
 */
export const set_wake_at = ( thread, at ) => host( `wake`, { thread_id: thread.thread_id, wake_at: at ? new Date( at ).toISOString() : null }, at ? `Wake date` : `Clear wake date` ).catch( report )

/** Close for good: drop the archived state, so the thread moves to History. Confirms. */
export const close_for_good = async thread => {
    const ok = await confirm( { title: `Close ${ thread.name || `this thread` } for good?`, body: `It moves to History and is no longer kept for waking. The transcript stays and you can still resume it.`, action: `Close for good`, danger: true } )
    if( ok ) return host( `unarchive`, { thread_id: thread.thread_id }, `Close ${ thread.name || `thread` } for good` ).catch( report )
}

export const rename = ( thread_id, name ) => host( `rename`, { thread_id, name }, `Rename` ).catch( report )

export const move_account = ( session, account ) => host( `account`, { ...launch_ref( session ), account }, `Move ${ session.name } to ${ account }` ).catch( report )

export const recover = candidate => host( `recover`, { babysit_id: candidate.id }, `Recover ${ candidate.name || `session` }` ).catch( report )

export const resume = thread => host( `resume`, { thread_id: thread.thread_id }, `Resume ${ thread.name || `thread` }` ).catch( report )

export const set_notify = ( thread_id, level ) => host( `notify`, { thread_id, level }, `Notify level` ).catch( report )

export const send_keys = ( session, keys ) => submit( keys_op( session, keys ), { label: `Keys to ${ session.name }` } ).catch( report )

// ── Prefs-backed organisation ───────────────────────────────────────

export const toggle_pin = thread_id => {
    const { pins } = select_model( get_state() ).prefs
    patch_prefs( { pins: pins.includes( thread_id ) ? pins.filter( id => id !== thread_id ) : [ ...pins, thread_id ] } )
}

/**
 * Add or remove one label on a thread; new labels get the next palette color.
 * @param {string} thread_id - Thread
 * @param {string} label - Label text
 */
export const toggle_label = ( thread_id, label ) => {
    const { labels, label_colors } = select_model( get_state() ).prefs
    const current = labels[ thread_id ] || []
    const next = current.includes( label ) ? current.filter( entry => entry !== label ) : [ ...current, label ]
    const colors = label_colors[ label ] ? label_colors : { ...label_colors, [ label ]: LABEL_PALETTE[ Object.keys( label_colors ).length % LABEL_PALETTE.length ] }
    patch_prefs( { labels: { ...labels, [ thread_id ]: next }, ...colors !== label_colors && { label_colors: colors } } )
}

export const LABEL_PALETTE = [ `#7ec0d0`, `#e07c5a`, `#f0c040`, `#8fbf7a`, `#b48ead`, `#d08770`, `#88a0d0` ]

// ── Bulk ────────────────────────────────────────────────────────────

/** Run one action over the selected rows, then clear the selection. */
export const bulk = async ( kind, sessions ) => {
    const runners = {
        read: () => sessions.forEach( mark_read ),
        freeze: () => sessions.forEach( toggle_freeze ),
        restart: async () => {
            if( !await confirm( { title: `Restart ${ sessions.length } threads?`, body: `Busy ones are cut off mid-turn.`, action: `Restart all`, danger: true } ) ) return false
            sessions.forEach( session => has_dispatcher()
                ? host( `restart`, { ...launch_ref( session ), force: busy( session ) }, `Restart ${ session.name }` ).catch( report )
                : monitor_action( session, busy( session ) ? `force_restart` : `restart`, `Restart` ) )
        },
        close: () => close( sessions ),
        archive: () => archive( sessions ),
    }
    const done = await runners[ kind ]()
    if( done !== false ) set_ui( { selection: [] } )
}
