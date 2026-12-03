/**
 * Thread actions shared by menus, keyboard shortcuts, the palette and bulk
 * select. Each maps to exactly one request kind; consequential ones confirm.
 */
import { action_op, can_act, keys_op, launch_ref, send_op } from './data.js'
import { get_state, host, override_session, patch_prefs, set_ui, submit, toast } from './store.js'
import { select_model } from './triage.js'
import { MAX_KEYS_PER_REQUEST } from './terminal_keys.js'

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

export const archive = async sessions => {
    const list = [ sessions ].flat().filter( session => session?.live )
    if( !list.length ) return
    const names = list.length === 1 ? list[ 0 ].name : `${ list.length } threads`
    const ok = await confirm( { title: `Archive ${ names }?`, body: `Closes the session and archives its workspace changes on the host.`, action: `Archive` } )
    if( ok ) list.forEach( session => host( `archive`, launch_ref( session ), `Archive ${ session.name }` ).catch( report ) )
}

export const rename = ( thread_id, name ) => host( `rename`, { thread_id, name }, `Rename` ).catch( report )

export const move_account = ( session, account ) => host( `account`, { ...launch_ref( session ), account }, `Move ${ session.name } to ${ account }` ).catch( report )

export const recover = candidate => host( `recover`, { babysit_id: candidate.id }, `Recover ${ candidate.name || `session` }` ).catch( report )

export const resume = thread => host( `resume`, { thread_id: thread.thread_id }, `Resume ${ thread.name || `thread` }` ).catch( report )

export const set_notify = ( thread_id, level ) => host( `notify`, { thread_id, level }, `Notify level` ).catch( report )


// ── Typing into a pane ──────────────────────────────────────────────

// The monitor presses one key request per one-second tick and claims files in
// directory order, so batches go out one at a time, a tick apart, to stay in order
const TYPE_GAP_MS = 1_100
const typing = new Map()

// Keys never wait in the offline outbox: replayed later they would press into
// whatever is on screen by then. Resolves false when the request failed.
const press_now = ( session, keys, expect ) => send_op( keys_op( session, keys, expect ) )
    .then( () => true )
    .catch( error => {
        toast( `Keys not sent: ${ error.message }`, { error: true } )
        return false
    } )

/**
 * Answer the question card: one request, refused by the monitor if the
 * dialog changed since the person read it.
 * @param {Object} session - Normalized session
 * @param {string[]} keys - Usually one digit
 * @param {string} [fingerprint] - The question's host fingerprint
 */
export const answer_question = ( session, keys, fingerprint ) => press_now( session, keys, fingerprint )

/**
 * Type keys into a session's pane in order. Keys pressed while a batch is in
 * flight join the next batch, so fast typing costs few requests.
 * @param {Object} session - Normalized session
 * @param {string[]} keys - Key names or single characters
 */
export const type_keys = ( session, keys ) => {
    const line = typing.get( session.session_id ) || { buffer: [], busy: false }
    typing.set( session.session_id, line )
    line.buffer.push( ...keys )
    if( line.busy ) return
    line.busy = true

    const drain = async () => {
        while( line.buffer.length ) {
            const batch = line.buffer.splice( 0, MAX_KEYS_PER_REQUEST )
            // A lost prefix must not leave its suffix (or Enter) to land alone
            if( !await press_now( session, batch ) ) line.buffer.length = 0
            // Hold the line a tick even when empty: a key pressed now must not overtake
            await new Promise( resolve => setTimeout( resolve, TYPE_GAP_MS ) )
        }
        line.busy = false
    }
    drain()
}

/**
 * Forget keys not yet sent (the terminal closed): they were meant for that screen.
 * @param {string} session_id
 */
export const drop_typing = session_id => {
    const line = typing.get( session_id )
    if( line ) line.buffer.length = 0
}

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
