/**
 * Thread actions shared by menus, keyboard shortcuts, the palette and bulk
 * select. Each maps to exactly one request kind; consequential ones confirm.
 */
import { hold_updates } from './api.js'
import { action_op, can, can_act, host_op, keys_op, launch_ref, send_op } from './data.js'
import { get_state, host, host_at_once, override_session, patch_prefs, set_ui, submit, toast, wait_for_result } from './store.js'
import { select_model } from './triage.js'
import { MAX_KEYS_PER_REQUEST } from './terminal_keys.js'
import { note_of, set_note } from './notes.js'
import { snooze_state, until_label } from './snooze.js'
import { merge_ref_of } from './users.js'

// ── Launch queue (host feature `launch_queue`) ──────────────────────

/** Start a queued launch without waiting any longer; also retries one that failed. */
export const run_queued = entry => host( `queued_launch`, { id: entry.id, op: `run`, rev: entry.rev }, `Launch ${ entry.title }` ).catch( report )

/** Open a queued launch in the New thread sheet. */
export const edit_queued = entry => set_ui( { sheet: { queued: entry } } )

/** Take a launch out of the queue; its message goes with it, so it asks first. */
export const remove_queued = async entry => {
    const waiters = select_model( get_state() ).queued.filter( other => other.when.entry_ids?.includes( entry.id ) ).length
    const body = `It never starts, and its message is gone.${ waiters ? ` ${ waiters === 1 ? `A queued thread waits` : `${ waiters } queued threads wait` } for it and will need you.` : `` }`
    if( !await confirm( { title: `Remove “${ entry.title }” from the queue?`, body, action: `Remove`, danger: true } ) ) return
    return host( `queued_launch`, { id: entry.id, op: `remove`, rev: entry.rev }, `Remove ${ entry.title }` ).catch( report )
}

/**
 * Queue a launch (or edit one: `replaces`) and wait for the host's word, so a
 * refusal still finds the sheet open.
 * @param {Object} fields - `queue_launch` fields; the same `request_id` again never queues twice
 * @returns {Promise<string>} The host's message; throws what it refused (`refused`: a definite no)
 */
export const queue_launch = async fields => {
    const { request_id } = await host( `queue_launch`, fields, `Queue`, { queue: false, follow: false } )
    const result = await taken( request_id )
    if( !result ) throw new Error( `the host has not answered yet. Pressing again is safe; to change it, edit it once it shows under Queued` )
    return result.message
}

/**
 * The host's word on a request, so what a refusal needs again (files) is still there.
 * @param {string} request_id - Request the server filed
 * @returns {Promise<Object|undefined>} Its receipt, nothing when it takes too long; throws what it refused (`refused`)
 */
export const taken = async request_id => {
    // A thread that comes up for it can take minutes: that the host took it is enough
    const result = await wait_for_result( request_id, { accepted: true } )
    if( result?.state === `failed` ) throw Object.assign( new Error( result.message ), { refused: true } )
    return result
}

/**
 * Ask the host for something now: never parked in the outbox, no toast of its own.
 * For requests that carry a secret, or whose answer the caller shows.
 * @param {string} kind - Host request kind
 * @param {Object} fields - Kind-specific fields
 * @param {string} label - Human name
 * @param {number} [timeout_ms] - How long the host may take
 * @returns {Promise<Object>} The receipt `{ message, ref }`; throws what went wrong (`refused`: the host said no)
 */
export const ask_host = async ( kind, fields, label, timeout_ms ) => {
    const { request_id, signed_out } = await host( kind, fields, label, { queue: false, follow: false } )
    if( signed_out ) throw new Error( `Sign in to Babysit again first` )
    const result = await wait_for_result( request_id, { ...timeout_ms && { timeout_ms } } )
    if( !result ) throw new Error( `The host has not answered yet` )
    if( result.state === `failed` ) throw Object.assign( new Error( result.message ), { refused: true } )
    return result
}

/** A repo's open pull requests, asked of GitHub by the host; throws what went wrong. `total` can be more than it lists. */
export const load_pulls = async repo_key => {
    const { request_id } = await host( `pulls`, { repo_key }, `Pull requests`, { queue: false, follow: false } )
    const result = await wait_for_result( request_id )
    if( result?.state !== `done` ) throw new Error( result?.message || `The host has not answered yet` )
    const pulls = result.ref?.pulls || []
    return { pulls, total: result.ref?.total || pulls.length }
}

// The host bounds its own network calls: a slow remote with its https retry can take a while
const REPO_SYNC_MS = 4 * 60_000

/**
 * How a repo's default branch compares to its remote; `pull` fast-forwards it first when that is clean.
 * @param {string} repo_key - Fleet repo
 * @param {boolean} [pull=false] - Bring it up to date
 * @returns {Promise<Object>} `{ remote, branch, on, ahead, behind, problem? }`; throws why it could not be told
 */
export const sync_repo = async ( repo_key, pull = false ) => {
    const { request_id } = await host( `repo_sync`, { repo_key, ...pull && { pull } }, `Repo status`, { queue: false, follow: false } )
    const result = await wait_for_result( request_id, { timeout_ms: REPO_SYNC_MS } )
    if( result?.state !== `done` ) throw new Error( result?.message || `The host has not answered yet` )
    return result.ref
}

/**
 * Run `babysit update` on the host. Resolves once it is under way; fleet `update` tells the rest.
 * Throws why it did not start.
 */
export const update_host = async () => {
    const { request_id } = await host( `update`, {}, `Update`, { queue: false, follow: false } )
    const result = await wait_for_result( request_id )
    if( result?.state !== `done` ) throw new Error( result?.message || `The host has not answered yet` )
}

/** Whether this person can turn logos on and off: not on an older host, nor when its config file has them off. A cached fleet can be older too. */
export const can_switch_logos = ( state = get_state() ) => state.role === `write` && state.me?.admin !== false && typeof select_model( state ).fleet?.logo_control?.on === `boolean`

/** Whether they can change one project's. */
export const can_change_logos = ( state = get_state() ) => can_switch_logos( state ) && select_model( state ).fleet.logo_control.on

/**
 * Change one project's logo, or turn all of them on or off. Resolves once the host did, throws why not.
 * @param {Object} fields - `{ op, repo_key?, logo?, png? }` (protocol `logo`)
 */
export const change_logo = async fields => {
    const { request_id } = await host( `logo`, fields, `Project logo`, { queue: false, follow: false } )
    const result = await wait_for_result( request_id )
    if( result?.state !== `done` ) throw new Error( result?.message || `the host has not answered yet` )
}

// Seconds, usually; a big archive takes up to 2 minutes, behind a pass under way twice that. Longer means a first count of a big archive, or no host: the page follows by itself then
const COUNT_MS = 4 * 60_000

/** Whether this person may see what fills the disk: folder names are the admin's. The host has to know how, too. */
export const can_see_disk = state => state.me?.admin !== false && Boolean( select_model( state ).fleet?.host_kinds?.includes( `measure_disk` ) )

/** Whether they may also have the host measure it. */
export const can_measure_disk = state => state.role === `write` && can_see_disk( state )

/** Have the host measure the disk. Resolves once it is under way; the disk map tells the rest. */
export const measure_disk = async () => {
    const { request_id } = await host( `measure_disk`, {}, `Disk`, { queue: false, follow: false } )
    const result = await wait_for_result( request_id )
    if( result?.state !== `done` ) throw new Error( result?.message || `the host has not answered yet` )
}

/** Whether this person may read and change Babysit's bundled prompts: they reach every thread, so the admin's. */
export const can_edit_prompts = state => state.role === `write` && state.me?.admin !== false && Boolean( select_model( state ).fleet?.host_kinds?.includes( `prompt` ) )

/**
 * Replace a bundled prompt, or put its default back. Resolves once the host did, throws why not.
 * @param {string} key - Prompt key, or `all` with null
 * @param {string|null} value - New text; null resets
 */
export const change_prompt = async ( key, value ) => {
    const { request_id } = await host( `prompt`, { key, ...value !== null && { value } }, `Prompt`, { queue: false, follow: false } )
    const result = await wait_for_result( request_id )
    if( result?.state !== `done` ) throw new Error( result?.message || `the host has not answered yet` )
}

/** Whether this person can have the host count usage now; older hosts only count every 10 minutes. */
export const can_recount = state => state.role === `write` && Boolean( select_model( state ).fleet?.host_kinds?.includes( `count_usage` ) )

/** Have the host count usage again at newly fetched prices. Resolves once the numbers are there, throws why not. */
export const recount_usage = async () => {
    const { request_id } = await host( `count_usage`, {}, `Usage`, { queue: false, follow: false } )
    const result = await wait_for_result( request_id, { timeout_ms: COUNT_MS } )
    if( result?.state !== `done` ) throw new Error( result?.message || `the host is still counting, or not running` )
}

// ── Confirm dialog ──────────────────────────────────────────────────

/**
 * Ask before acting. Resolves true on confirm, false on cancel, `other` on the second choice.
 * @param {Object} options
 * @param {string} options.title - Question
 * @param {string} [options.body] - Consequence, in one sentence
 * @param {string} options.action - Confirm button label
 * @param {boolean} [options.danger=false] - Destructive styling
 * @param {string} [options.other] - Label of a second, quieter choice
 * @param {Element} [options.anchor] - The button that asks: a dropdown there on desktop, not a centered dialog
 */
export const confirm = options => new Promise( resolve => set_ui( { confirm: { ...options, resolve } } ) )

// ── Helpers ─────────────────────────────────────────────────────────

const has_dispatcher = () => Boolean( select_model( get_state() ).fleet )

const report = error => toast( error.message, { error: true } )

const monitor_action = ( session, action, label ) => submit( action_op( session, action ), { label: `${ label } ${ session.name }` } ).catch( report )

const busy = session => session.activity !== `idle` || Boolean( session.status )

// ── Snooze (host feature `snooze`) ──────────────────────────────────

/** Whether the host stores snoozes; older dispatchers refuse the prefs key. */
export const can_snooze = () => Boolean( select_model( get_state() ).fleet?.host_features?.includes( `snooze` ) )

/**
 * Snooze a thread until a time: out of Needs you, into Idle, back on top when it wakes.
 * @param {string} thread_id - Thread
 * @param {number} at - Epoch ms, in the future
 */
export const snooze = ( thread_id, at ) => {
    if( !Number.isFinite( at ) || at <= Date.now() ) return Promise.resolve( false )
    return patch_prefs( { snooze: { [ thread_id ]: { until: new Date( at ).toISOString() } } } )
        // Say where it went: the card just left the column you were looking at
        .then( ok => ok && toast( `Snoozed until ${ until_label( at ) }` ) )
}

/** Whether the host stores a snooze with no end (2.85+). */
export const can_keep_idle = () => can_snooze() && select_model( get_state() ).fleet.host_features.includes( `snooze_open` )

/**
 * Keep a thread in Idle, whatever its agent does: no end time, no reminder.
 * Messaging it, or Take out of Idle in its menu, ends it.
 * @param {string} thread_id - Thread
 */
export const keep_idle = thread_id => patch_prefs( { snooze: { [ thread_id ]: { until: null } } } )
    .then( ok => ok && toast( `Stays in Idle until you message it, even when it needs you` ) )

/**
 * End a snooze (or clear a woken one). No-op when the thread has none, so
 * opening or messaging any thread can call it freely.
 * @param {string} thread_id - Thread
 */
export const unsnooze = thread_id => {
    if( !select_model( get_state() ).prefs.snooze?.[ thread_id ] || !can_snooze() ) return
    patch_prefs( { snooze: { [ thread_id ]: null } } )
}

/**
 * Retire a woken snooze ("Snooze ended" in Needs you): opening the thread or
 * marking it read does. A snooze still running stays.
 * @param {string} thread_id - Thread
 */
export const clear_woke = thread_id => {
    if( snooze_state( select_model( get_state() ).prefs, thread_id ) === `woke` ) unsnooze( thread_id )
}

// ── Single-thread actions ───────────────────────────────────────────

/** Mark read = done: drops the thread from Needs you. */
export const mark_read = session => {
    // Before the live guard: a parked thread's "Snooze ended" clears too
    if( session?.thread_id ) clear_woke( session.thread_id )
    if( !session?.live ) return
    override_session( session.session_id, { unread: false, needs: null } )
    if( can_act( session, `read` ) ) return monitor_action( session, `read`, `Mark read` )
}

/**
 * Restart. With a 2.38+ dispatcher it opens the restart sheet (switches,
 * account, continue); older ones restart as is, a busy session asking first.
 */
export const restart = async session => {
    if( !session?.live ) return
    if( select_model( get_state() ).fleet?.host_features?.includes( `launch_options` ) ) return set_ui( { restart: session.session_id } )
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

// Both sides must know the mark: the monitor shows it, the dispatcher acts on it
const can_wait_until_safe = session => can( session, `close_when_safe` ) && Boolean( select_model( get_state() ).fleet?.host_kinds?.includes( `close_when_safe` ) )

// Mark (or unmark) a session to close itself once the safe-to-close check says so.
// Never parked in the outbox: an old "When safe" sent later would undo a newer Keep open
// The badge waits for the host's word (about 2 s): it promises an unattended close
const set_close_when_safe = ( session, on ) => host( `close_when_safe`, { babysit_id: session.babysit_id, on }, on ? `Close ${ session.name } when safe` : `Keep ${ session.name } open`, { queue: false } ).catch( report )

/**
 * Close ALWAYS confirms, from any entry point: now, or once the safe-to-close
 * check says nothing would be lost. Sessions already waiting offer Keep open.
 * @param {Object|Object[]} sessions - Live session(s)
 * @param {Object} [options]
 * @param {boolean} [options.verdict=false] - Lead with the safe-to-close verdict (thread header and its ⋯ menu)
 * @param {Element} [options.anchor] - The Close button, to ask right there
 */
export const close = async ( sessions, { verdict = false, anchor = null } = {} ) => {
    const list = [ sessions ].flat().filter( session => session?.live )
    if( !list.length ) return false
    const names = list.length === 1 ? list[ 0 ].name : `${ list.length } threads`
    if( !has_dispatcher() ) return toast( `Closing needs the host dispatcher: run babysit web init`, { error: true } )
    // Asked for (the thread header and its ⋯ menu), one thread, a monitor that checks: its live verdict leads
    const close_check = verdict && list.length === 1 && can( list[ 0 ], `close_check` ) ? list[ 0 ].session_id : null
    const can_wait = list.every( can_wait_until_safe )
    const waiting = can_wait && list.every( session => session.close_when_safe )
    const body = [
        `The agent stops and its container is removed. History stays and the thread can be resumed.`,
        waiting ? `Set to close by itself once nothing would be lost.` : can_wait && `“When safe” waits until the agent is done and nothing would be lost.`,
    ].filter( Boolean ).join( ` ` )
    const answer = await confirm( { title: `Close ${ names }?`, body, action: can_wait ? `Close now` : `Close`, danger: true, close_check, anchor, ...can_wait && { other: waiting ? `Keep open` : `When safe` } } )
    if( !answer ) return false
    if( answer === `other` ) {
        list.filter( session => session.close_when_safe === waiting ).forEach( session => set_close_when_safe( session, !waiting ) )
        return true
    }
    list.forEach( session => host_at_once( session, { leaving: true }, `close`, launch_ref( session ), `Close ${ session.name }` ).catch( report ) )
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
    list.forEach( session => host_at_once( session, closes ? { leaving: true } : {}, `archive`, launch_ref( session ), `Archive ${ session.name }` ).catch( report ) )
    // The host drops the thread's snooze once the archive succeeds (op.js)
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

export const rename = ( thread_id, name ) => {
    const session = select_model( get_state() ).sessions.find( candidate => candidate.thread_id === thread_id )
    const sent = session ? host_at_once( session, { name }, `rename`, { thread_id, name }, `Rename` ) : host( `rename`, { thread_id, name }, `Rename` )
    return sent.catch( report )
}

export const move_account = ( session, account ) => host( `account`, { ...launch_ref( session ), account }, `Move ${ session.name } to ${ account }` ).catch( report )

/** Never recover this one: closes it like a person's close. The row clears on the next publish. */
export const dismiss = candidate => host( `dismiss`, { babysit_id: candidate.id }, `Dismiss ${ candidate.name || `session` }` ).catch( report )

export const recover = candidate => host( `recover`, { babysit_id: candidate.id }, `Recover ${ candidate.name || `session` }` ).catch( report )

export const resume = thread => {
    // Back to work on it: one kept in Idle before it closed would hide its questions
    if( select_model( get_state() ).prefs.snooze?.[ thread.thread_id ]?.until === null ) unsnooze( thread.thread_id )
    return host( `resume`, { thread_id: thread.thread_id }, `Resume ${ thread.name || `thread` }` ).catch( report )
}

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
    // Buffered keys must reach the terminal before an update reload
    const release = hold_updates()

    const drain = async () => {
        while( line.buffer.length ) {
            const batch = line.buffer.splice( 0, MAX_KEYS_PER_REQUEST )
            // A lost prefix must not leave its suffix (or Enter) to land alone
            if( !await press_now( session, batch ) ) line.buffer.length = 0
            // Hold the line a tick even when empty: a key pressed now must not overtake
            await new Promise( resolve => setTimeout( resolve, TYPE_GAP_MS ) )
        }
        line.busy = false
        release()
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

// ── Thread groups (host kind `group`) ──────────────────────────────

/**
 * Take one thread out of its group (or move it into one): the rest stay grouped.
 * @param {string} thread_id
 * @param {string|null} [group] - Group id to join; none = leave the group
 */
export const set_group = ( thread_id, group = null ) => host( `group`, { thread_id, ...group && { group } }, group ? `Add to group` : `Remove from group` ).catch( report )

/** Dissolve a group: every member becomes a plain thread. One toast, whatever the outcome. */
export const ungroup_all = async members => {
    // Unfollowed: one toast for the lot, not one receipt toast per member
    const results = await Promise.allSettled( members.map( row => submit( host_op( `group`, { thread_id: row.thread_id } ), { label: `Ungroup` } ) ) )
    const failed = results.filter( result => result.status === `rejected` )
    if( failed.length ) return toast( `Ungroup: ${ failed.length } of ${ members.length } failed · ${ failed[ 0 ].reason?.message || `` }`, { error: true } )
    toast( `Ungrouped ${ members.length } threads` )
}

// ── Multi-user: merge-back ──────────────────────────────────────────

/**
 * A colleague flags (or unflags) their clone as ready for the admin to merge.
 * @param {Object} session - Live session the requester owns
 * @param {boolean} ready
 */
export const set_ready = ( session, ready ) => {
    if( !session?.live ) return
    override_session( session.session_id, { ready_to_merge: ready } )
    return host( `ready`, { babysit_id: session.babysit_id, ready }, ready ? `Ready to merge` : `Not ready to merge` ).catch( report )
}

/**
 * Admin: fetch a colleague's clone branch into the source repo, then say
 * which branch it landed on.
 * @param {Object} session - A colleague's live clone session
 * @param {string} [owner_name] - Whose it is, for the confirm
 */
export const merge_branch = async ( session, owner_name = `their` ) => {
    if( !session?.live ) return
    const ok = await confirm( { title: `Merge ${ owner_name }'s branch?`, body: `Fetches the branch from their copy into your repo under users/. Nothing is checked out or pushed.`, action: `Merge branch` } )
    if( !ok ) return
    const operation = host_op( `merge_branch`, { babysit_id: session.babysit_id } )
    try {
        const sent = await submit( operation, { label: `Merge branch` } )
        if( sent.queued ) return
        const result = await wait_for_result( operation.body.request_id )
        if( !result ) return toast( `Merge branch: the host has not answered yet`, { error: true } )
        if( result.state === `failed` ) return toast( `Merge branch: ${ result.message }`, { error: true } )
        const ref = merge_ref_of( result )
        toast( ref ? `Merged into ${ ref }` : result.message || `Branch merged` )
    } catch ( error ) {
        report( error )
    }
}
