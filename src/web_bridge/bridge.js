import { get_agent } from '../agents/index.js'
import { observe_pane, screen_view } from '../agents/screen_view.js'
import { model_from_screen } from '../agents/model_screen.js'
import { question_of } from '../threads/readiness.js'
import { createHash, randomBytes } from 'crypto'
import {
    closeSync,
    constants,
    existsSync,
    fstatSync,
    lstatSync,
    openSync,
    opendirSync,
    readFileSync,
    readSync,
    readdirSync,
    renameSync,
    rmSync,
} from 'fs'
import { join } from 'path'
import { stripVTControlCharacters } from 'util'

import { log } from '../utils/log.js'
import { send_keys, send_text } from '../tmux/send.js'
import { capture_pane } from '../tmux/capture.js'
import { get_session_attachment, get_session_pane, list_sessions, mark_read, shelve_session } from '../tmux/session.js'
import { is_idle_session, session_status, session_title } from '../cli/list.js'
import { run_babysit } from '../utils/run_babysit.js'
import { WEB_BRIDGE_DIR, WEB_BRIDGE_PROTOCOL, web_bridge_paths } from './paths.js'
import { create_launch_channel } from '../sessions/launch_channel.js'
import { write_atomic_json } from './files.js'
import { LAUNCH_SETTING, MAX_MOUNTS, MAX_REQUEST_BYTES, ProtocolError, setting_label, validate_monitor_request } from './protocol.js'
import { refresh_account_usage } from './account_usage.js'
import { is_closing, load_session, session_original_workspace } from '../sessions/store.js'
import { AuthorizationError, authorize_workspace, read_web_roots } from '../web_host/authorize.js'
import { begin_receipt, finish_receipt } from '../web_host/receipts.js'
import { WEB_HOST_DIR } from '../utils/paths.js'
import { thread_id_of } from '../threads/identity.js'
import { owns } from '../users/grants.js'
import { find_user, is_admin, owner_of, users_path } from '../users/store.js'
import { session_workspace_kind } from '../utils/workspace_kind.js'
import { cached_usage, host_cpu_percent } from '../docker/stats.js'
import { claim_attachment, copy_attachments, discard_uploads, sweep_expired, with_attachments } from '../threads/attachments.js'
import { publish_image } from '../threads/images.js'
import { FileError } from '../threads/files.js'
import { read_prefs } from '../web_host/prefs.js'
import { FILES_DIR } from '../utils/paths.js'
import { session_account } from '../subscriptions/logins.js'

// A string list published only when complete; otherwise null (unknown)
const whole = ( list, max ) => Array.isArray( list ) && list.length <= max && list.every( item => typeof item === `string` ) ? list : null

const MAX_SCREEN_CHARACTERS = 65_536
const MAX_REQUESTS_PER_TICK = 8
const MAX_DIRECTORY_ENTRIES_PER_TICK = 32
const REQUEST_TTL_MS = 20_000
const MAX_FUTURE_SKEW_MS = 30_000
const MAX_RESULTS = 20
const CONTAINER_REFRESH_MS = 15_000
const ACCOUNT_USAGE_CHECK_MS = 60_000
// One tmux listing per this long feeds the watch-style fields (recency, unread, idle list)
const LISTING_REFRESH_MS = 2_000
// Idle state-file heartbeat cap: skips redundant 64 KB atomic rewrites while
// staying safely below even the 3s heartbeat TTL used in web-bridge E2E tests.
const STATE_HEARTBEAT_MS = 2_000

// The `babysit watch` shortcuts a web request may trigger: space, e, f, r and rr
const ACTIONS = new Set( [ `read`, `shelve`, `freeze`, `unfreeze`, `restart`, `force_restart`, `summarize` ] )
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/
const TOKEN_HASH = /^[a-f0-9]{64}$/
const UNSAFE_DISPLAY_TEXT = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu

class RejectedRequest extends Error {}

const is_safe_identifier = value => typeof value === `string` && IDENTIFIER.test( value )

const compact_directory = directory => {

    if( !directory ) return `-`

    const levels = String( directory ).split( /[\\/]+/ ).filter( Boolean )
    return levels.slice( -2 ).join( `/` ) || `-`

}

/**
 * A launch flag's value from the replayable launch args (`--model x`, `--effort=x`,
 * Codex `-c model_reasoning_effort="x"`). The launch-time fallback only: runtime
 * switches (`babysit model` / `babysit effort`, terminal or RPC) reach the web
 * through the control bridge's `settings` (`settings_fn`), which win over these.
 * @param {string[]} args - `launch_spec.args`
 * @param {string} name - `model` or `effort`
 * @returns {string|null}
 */
export const launch_flag = ( args, name ) => {

    const list = Array.isArray( args ) ? args.map( String ) : []
    const names = name === `model` ? [ `--model`, `-m` ] : [ `--effort` ]
    let value = null

    list.forEach( ( argument, index ) => {
        const [ flag, ...inline ] = argument.split( `=` )
        if( names.includes( flag ) ) value = inline.length ? inline.join( `=` ) : list[ index + 1 ] ?? value
        // Codex takes effort as a config override
        const codex = name === `effort` && ( list[ index - 1 ] === `-c` || list[ index - 1 ] === `--config` ) && argument.match( /^\s*model_reasoning_effort\s*=\s*"?(\w+)"?\s*$/ )
        if( codex ) [ , value ] = codex
    } )

    return typeof value === `string` && LAUNCH_SETTING.test( value ) ? value : null

}

const sanitize_display_text = value => String( value || `` )
    .replace( UNSAFE_DISPLAY_TEXT, `` )
    .slice( -MAX_SCREEN_CHARACTERS )
    .trimEnd()

const private_regular_file = path => {

    try {
        const entry = lstatSync( path )
        return entry.isFile()
            && !entry.isSymbolicLink()
            && entry.nlink === 1
            && ( entry.mode & 0o077 ) === 0
    } catch {
        return false
    }

}

const private_directory = path => {

    try {
        const entry = lstatSync( path )
        return entry.isDirectory()
            && !entry.isSymbolicLink()
            && ( entry.mode & 0o077 ) === 0
    } catch {
        return false
    }

}

/**
 * Check whether `babysit web init` created a safe bridge capability.
 * @param {string} [directory=WEB_BRIDGE_DIR] - Bridge root
 * @returns {boolean} Whether monitor publishing may start
 */
export const web_bridge_initialized = ( directory = WEB_BRIDGE_DIR ) => {

    const paths = web_bridge_paths( directory )
    const directories_safe = [ paths.root, paths.access_dir, paths.state, paths.requests, paths.inflight ]
        .every( private_directory )

    if( !directories_safe || !private_regular_file( paths.access ) ) return false

    try {
        const access = JSON.parse( readFileSync( paths.access, `utf8` ) )
        return access?.protocol === WEB_BRIDGE_PROTOCOL
            && TOKEN_HASH.test( access.token_sha256 )
            && [ `read`, `write` ].includes( access.role )
    } catch {
        return false
    }

}

const request_filename = ( session_id, epoch, request_id ) =>
    `${ session_id }--${ epoch }--${ request_id }.json`

const request_id_from_filename = ( filename, session_id, epoch ) => {

    const prefix = `${ session_id }--${ epoch }--`
    if( !filename.startsWith( prefix ) || !filename.endsWith( `.json` ) ) return null

    const request_id = filename.slice( prefix.length, -`.json`.length )
    return is_safe_identifier( request_id ) && filename === request_filename( session_id, epoch, request_id )
        ? request_id
        : null

}

const read_claimed_request = ( path, now_ms ) => {

    const no_follow = constants.O_NOFOLLOW || 0
    const descriptor = openSync( path, constants.O_RDONLY | no_follow | constants.O_NONBLOCK )

    try {
        const entry = fstatSync( descriptor )

        if( !entry.isFile() || entry.nlink !== 1 ) throw new RejectedRequest( `Unsafe request file` )
        if( entry.size <= 0 || entry.size > MAX_REQUEST_BYTES ) throw new RejectedRequest( `Request is too large` )

        const age_ms = now_ms - entry.mtimeMs
        if( age_ms < -MAX_FUTURE_SKEW_MS || age_ms > REQUEST_TTL_MS ) throw new RejectedRequest( `Request expired` )

        // Read at most cap+1 from the already-validated descriptor. If the file
        // changes after fstat, it still cannot make this allocation unbounded.
        const buffer = Buffer.alloc( MAX_REQUEST_BYTES + 1 )
        let bytes_read = 0

        while( bytes_read < buffer.length ) {
            const count = readSync( descriptor, buffer, bytes_read, buffer.length - bytes_read, null )
            if( count === 0 ) break
            bytes_read += count
        }

        if( bytes_read > MAX_REQUEST_BYTES ) throw new RejectedRequest( `Request is too large` )

        return JSON.parse( buffer.subarray( 0, bytes_read ).toString( `utf8` ) )
    } catch ( error ) {
        if( error instanceof RejectedRequest ) throw error
        throw new RejectedRequest( `Malformed request` )
    } finally {
        closeSync( descriptor )
    }

}

// Request kinds this monitor executes; published as `capabilities` so the web
// can hide controls an older or partial monitor would refuse. `attachments`
// is a capability, not a kind: text requests may carry upload ids. `queue_now`
// = queue items may carry busy=now (an answer's Send now). `report`
// needs a model that can answer for the session (thread.can_report). `typing`
// = keys may carry literal characters and the wider key set (2.22.0).
// `report_prompt` = reports follow the custom prompt in web prefs (2.33.0).
// `loop_timer` = the queue publishes loop_at/loop_idle_s and takes a repeat
// item's idle_s and the `run_loop` op (Run now) (2.35.0). `loop_move` = the
// `move_loop` op: the loop's next run at a chosen time (repeat item next_at) (2.52.0).
// `close_check` = state publishes the safe-to-close verdict (null while busy) (2.60.0).
// `close_when_safe` = state publishes the mark of a close that waits for that verdict (2.70.0).
// `many_files` = 20 files per message instead of 4, and files named in a queued message are
// copied in before it is typed (2.80.0).
export const MONITOR_CAPABILITIES = [ `text`, `action`, `keys`, `typing`, `queue`, `attachments`, `files`, `report`, `report_prompt`, `queue_now`, `loop_timer`, `loop_move`, `close_check`, `close_when_safe`, `many_files` ]
// Without a thread runtime (queue store, container) a bridge only types and presses keys
const BASIC_CAPABILITIES = [ `text`, `action`, `keys`, `typing` ]

// Key pad names → tmux key names
export const TMUX_KEYS = {
    esc: `Escape`, enter: `Enter`, up: `Up`, down: `Down`, tab: `Tab`, ctrl_c: `C-c`,
    left: `Left`, right: `Right`, space: `Space`, backspace: `BSpace`, delete: `DC`, shift_tab: `BTab`,
    home: `Home`, end: `End`, page_up: `PPage`, page_down: `NPage`,
}

/**
 * An older web image answers every card with the option's lone digit. Where
 * the host knows the digit alone does not answer, the CURRENT option N's own
 * `keys` stand in: Claude's preview question (a digit only moves its cursor:
 * `2` → `2 enter`) and OpenCode's Confirm tab (no numbered rows: `1` → `enter`,
 * `2` → `esc`). Claude's review tab is not one: its digits are real choices.
 * Every other request passes untouched.
 * @param {Object|null} question - The host's current parse
 * @param {string[]} keys - Request keys
 * @param {string} [agent] - Session agent name
 * @returns {string[]}
 */
export const legacy_answer_keys = ( question, keys, agent ) => {

    const [ key ] = keys
    if( keys.length !== 1 || !/^[1-9]$/.test( key ) ) return keys
    const confirm = agent === `opencode` && question?.review
    if( !question?.preview && !confirm ) return keys

    // The option that digit names, when its real answer is something else
    const answer = question.options?.find( option => option.key === key )?.keys
    return Array.isArray( answer ) && answer.length && answer.join( ` ` ) !== key ? answer : keys

}

/**
 * Press a key batch in order: named keys as tmux keys, character runs as
 * UTF-8 bytes (`-H`), so `;`, `-la` or `Enter` typed as text stay text.
 * @param {Function} send - send_keys( target, ...args )
 * @param {string} target - Exact tmux pane
 * @param {string[]} keys - Validated request keys
 */
export const press_keys = async ( send, target, keys, { settle_ms = 150 } = {} ) => {

    // Runs of the same kind share one tmux call: [ names… ] or `-l text`.
    // Enter always opens its own run, so it lands after the settle pause:
    // Claude 2.1.346 drops an Enter that arrives with the → that moved focus
    const runs = []
    for( const key of keys ) {
        const named = Boolean( TMUX_KEYS[ key ] )
        const last = runs.at( -1 )
        if( last?.named === named && key !== `enter` ) last.keys.push( key )
        else runs.push( { named, keys: [ key ] } )
    }

    for( const [ index, { named, keys: run } ] of runs.entries() ) {
        // Codex reads Enter right after a burst of characters as a pasted newline (gotcha 62)
        if( named && run[ 0 ] === `enter` && index > 0 && settle_ms ) await new Promise( resolve => setTimeout( resolve, settle_ms ) )
        if( named ) await send( target, ...run.map( key => TMUX_KEYS[ key ] ) )
        // Hex bytes skip tmux's argument parser: `-l` still eats a trailing `;`
        else await send( target, `-H`, ...[ ...Buffer.from( run.join( `` ), `utf8` ) ].map( byte => byte.toString( 16 ).padStart( 2, `0` ) ) )
    }

}

const UPLOAD_SWEEP_MS = 60_000
// Messages waiting behind one whose files are still being copied
// Two under MAX_RESULTS: a freeze refuses them all, the running copy and itself in one go
const MAX_HELD_SENDS = 18
const UNCERTAIN_MESSAGE = `This request may or may not have reached the agent; check the thread`
const RECEIPT_TTL_MS = 7 * 24 * 60 * 60_000

// Fields whose change means the web's open detail (queue panel, plan, summary)
// is stale. Counters that tick every second (stats, activity times) stay out,
// or every watcher would refetch on every heartbeat.
// Summary refresh outcome → published result
const SUMMARIZE_OUTCOMES = {
    refreshed: [ `accepted`, `Summary refreshed` ],
    cached: [ `accepted`, `Just refreshed; try again in half a minute` ],
    empty: [ `failed`, `Nothing to summarize yet` ],
    frozen: [ `failed`, `Session is frozen; unfreeze it first` ],
    failed: [ `failed`, `Could not refresh the summary` ],
}

const DETAIL_FIELDS = [ `name`, `ready`, `blocked`, `needs`, `queue`, `summary`, `where`, `plan`, `preview`, `report` ]

const detail_fingerprint = fields => createHash( `sha256` )
    .update( JSON.stringify( DETAIL_FIELDS.map( key => fields?.[ key ] ?? null ) ) )
    .digest( `hex` )

/**
 * Where a launch keeps its request receipts. Host-only: the default bridge
 * keeps them in ~/.babysit/web-host; a custom bridge root (tests, nested
 * setups) keeps them beside its own host-only folders, never in requests/.
 * @param {string} directory - Bridge root
 * @param {string} session_id - Launch id
 * @returns {string}
 */
const default_receipts_root = ( directory, session_id ) => directory === WEB_BRIDGE_DIR
    ? join( WEB_HOST_DIR, `monitor-receipts`, session_id )
    : join( directory, `monitor-receipts`, session_id )

// A launch whose monitor wrote its state file this recently is alive
const LIVE_STATE_MS = 10 * 60_000

/**
 * Other launches' receipts (crashed monitors never close): each receipt goes
 * by its own mtime, and a launch's folder only once it is empty and the
 * launch has no fresh state file. Folder mtimes say nothing (a write inside
 * receipts/ never touches the launch folder).
 * @param {string} root - This launch's receipts root
 * @param {string} state_dir - Bridge state folder (`<babysit_id>.json` per live launch)
 * @param {number} now_ms - Epoch ms
 */
const prune_launch_receipts = ( root, state_dir, now_ms ) => {
    const age = path => {
        try {
            return now_ms - lstatSync( path ).mtimeMs
        } catch {
            return Infinity
        }
    }
    let entries = []
    try {
        entries = readdirSync( join( root, `..` ), { withFileTypes: true } )
    } catch {
        return
    }
    for( const entry of entries ) {
        const launch = join( root, `..`, entry.name )
        if( !entry.isDirectory() || launch === root ) continue
        if( age( join( state_dir, `${ entry.name }.json` ) ) < LIVE_STATE_MS ) continue
        try {
            const receipts = join( launch, `receipts` )
            const names = existsSync( receipts ) ? readdirSync( receipts ).filter( name => name.endsWith( `.json` ) ) : []
            const left = names.filter( name => {
                if( age( join( receipts, name ) ) <= RECEIPT_TTL_MS ) return true
                rmSync( join( receipts, name ), { force: true } )
                return false
            } )
            if( !left.length ) rmSync( launch, { recursive: true, force: true } )
        } catch ( error ) {
            log.debug( `Could not prune receipts of ${ entry.name }: ${ error.message }` )
        }
    }
}

const validate_request = ( request, expected, capabilities = MONITOR_CAPABILITIES, record = null, find_user_fn = () => null ) => {

    try {
        validate_monitor_request( request )
    } catch ( error ) {
        if( error instanceof ProtocolError ) throw new RejectedRequest( error.message )
        throw error
    }

    if( request.session_id !== expected.session_id || request.epoch !== expected.epoch ) {
        throw new RejectedRequest( `Session changed; refresh and try again` )
    }
    if( request.request_id !== expected.request_id ) throw new RejectedRequest( `Request id mismatch` )
    // Multi-user: a colleague acts only on their own launch (missing user = admin, src/users/grants.js)
    if( !owns( request.user, record ) ) throw new RejectedRequest( `That belongs to someone else` )
    // A colleague the admin disabled or removed since the page loaded types nothing more
    if( !is_admin( request.user ) ) {
        const user = find_user_fn( request.user )
        if( !user ) throw new RejectedRequest( `Unknown account; sign in again` )
        if( user.disabled ) throw new RejectedRequest( `This account is disabled` )
    }
    if( !capabilities.includes( request.kind ) ) throw new RejectedRequest( `This session cannot do that yet; restart it to enable` )
    if( request.kind === `text` && request.attachments?.length && !capabilities.includes( `attachments` ) ) throw new RejectedRequest( `This session cannot take attachments yet; restart it to enable` )

    return request

}

/**
 * A bridge opened without the monitor's shared launch channel owns its own.
 * @param {Object} session - Stored Babysit launch metadata
 * @returns {{read: Function, close: Function}} Completed reply reader
 */
const standalone_completion_reader = session => {
    const channel = create_launch_channel( session )
    return { read: channel.completion_reader.read, close: channel.close }
}

/**
 * Create a bridge bound to one immutable Babysit launch and exact tmux pane.
 * @param {Object} options
 * @param {Object} options.session - Stored Babysit session metadata
 * @param {string} options.tmux_target - Exact tmux pane id such as `%3`
 * @param {string} [options.directory=WEB_BRIDGE_DIR] - Bridge root
 * @param {string} [options.epoch] - Per-monitor capability epoch
 * @param {Function} [options.send_text_fn=send_text] - Input sender seam
 * @param {Function} [options.attachment_fn=get_session_attachment] - Attachment reader seam
 * @param {Function} [options.mark_read_fn=mark_read] - Unread clearing seam
 * @param {Function} [options.shelve_fn=shelve_session] - Idle-list seam, by tmux name
 * @param {Function} [options.run_fn=run_babysit] - Background babysit runner (freeze, restart), resolves { ok, out }
 * @param {Function} [options.list_sessions_fn=list_sessions] - Tmux listing seam for recency, unread and the idle list
 * @param {Function} [options.now_fn=Date.now] - Clock seam
 * @param {Object} [options.completion_reader] - Launch-bound completed reply reader
 * @param {Function} [options.load_session_fn=load_session] - Session record reader for cached container usage
 * @param {Function} [options.refresh_usage_fn=refresh_account_usage] - Shared account usage refresher
 * @param {Function} [options.send_keys_fn=send_keys] - Key sender seam
 * @param {Object|null} [options.thread=null] - Thread runtime: `{ state(listing), queue(request) }` adds queue, readiness and thread fields
 * @param {Function|null} [options.stage_fn] - async ( staged ) => container paths; enables attachments
 * @param {string} [options.files_dir=FILES_DIR] - Host store for claimed uploads
 * @param {Function} [options.file_limits_fn] - Current file limits (web prefs `files`)
 * @param {string} [options.receipts_root] - Per-launch request receipts (dedupe of retried request ids)
 * @param {Function} [options.roots_fn] - Realpaths of `web.roots`; restart actions must pass authorize_workspace
 * @param {Function} [options.find_user_fn] - ( id ) => colleague record or null; a missing or disabled colleague is refused
 * @returns {Object} Monitor bridge controller
 */
export const create_web_bridge = ( {
    session,
    tmux_target,
    directory = WEB_BRIDGE_DIR,
    epoch = randomBytes( 16 ).toString( `hex` ),
    send_text_fn = send_text,
    attachment_fn = get_session_attachment,
    mark_read_fn = mark_read,
    shelve_fn = shelve_session,
    run_fn = run_babysit,
    list_sessions_fn = list_sessions,
    now_fn = Date.now,
    completion_reader = standalone_completion_reader( session ),
    load_session_fn = load_session,
    refresh_usage_fn = refresh_account_usage,
    send_keys_fn = send_keys,
    thread = null,
    stage_fn = session?.container_id ? staged => copy_attachments( session.container_id, staged ) : null,
    files_dir = FILES_DIR,
    file_limits_fn = () => read_prefs().files,
    receipts_root = null,
    roots_fn = () => read_web_roots().roots,
    settings_fn = () => ( {} ),
    capture_fn = capture_pane,
    live_question_fn = null,
    // Who a colleague's request comes from, read fresh per request (users.json beside the bridge)
    find_user_fn = id => find_user( id, { path: users_path( directory ) } ),
} ) => {

    const session_id = session?.babysit_id
    if( !is_safe_identifier( session_id ) ) throw new Error( `Web bridge requires a safe session id` )
    if( !/^%\d+$/.test( tmux_target ) ) throw new Error( `Web bridge requires an exact tmux pane id` )
    if( !is_safe_identifier( epoch ) ) throw new Error( `Web bridge requires a safe launch epoch` )

    // The question on the pane right now, read as the monitor reads it: a card
    // answer is checked against this just before its keys go out (an attached
    // person or an earlier answer may have moved the dialog since the last tick)
    const live_question = live_question_fn || ( async () => {
        const agent = get_agent( session.agent )
        return question_of( agent, observe_pane( agent, await capture_fn( tmux_target ) ) )
    } )

    const paths = web_bridge_paths( directory )
    const receipt_options = { root: receipts_root || default_receipts_root( directory, session_id ), now: now_fn }
    prune_launch_receipts( receipt_options.root, paths.state, now_fn() )
    const state_path = join( paths.state, `${ session_id }.json` )
    const results = []
    const candidates = []
    let attachment = `unknown`
    let raw_screen = ``
    let last_message = null
    let last_completion = null
    let revision = 0
    let detail_seen = null
    let current_activity = `running`
    // The model the agent's own footer names: covers launches without a model flag (Codex 2.45+)
    let screen_model = null
    let request_directory = null
    let container = null
    let container_read_at = -Infinity
    let usage_checked_at = -Infinity
    let listing = { last_opened: null, unread: false, parked: false, status: null, title: null, account: session_account( session ), ready_to_merge: session?.ready_to_merge === true, close_when_safe: Boolean( session?.close_when_safe ) }
    let listing_read_at = -Infinity
    let swept_at = -Infinity
    // Text with attachments waits for its docker cp; later requests wait behind it
    let staging = null
    const staged_sends = []
    // Text requests that arrived behind it, in order
    const held_sends = []
    // One of these is being typed: a restart now would still cut it off
    let delivering = false
    // Handled requests whose outcome is not in the published state yet
    const handled_claims = new Set()
    const capabilities = thread
        ? MONITOR_CAPABILITIES.filter( kind => ( ![ `attachments`, `files`, `many_files` ].includes( kind ) || stage_fn ) && ( ![ `report`, `report_prompt` ].includes( kind ) || thread.can_report ) )
        : BASIC_CAPABILITIES

    // The monitor's sampler caches docker stats on the session record; reuse it.
    const read_container = () => {
        if( now_fn() - container_read_at < CONTAINER_REFRESH_MS ) return
        container_read_at = now_fn()

        try {
            const usage = cached_usage( load_session_fn( session_id ), now_fn() )
            container = usage && {
                // Raw docker CPU is per core; without a core count it cannot sum with host shares.
                cpu_percent: usage.host_cpus > 0 ? host_cpu_percent( usage ) : null,
                memory_bytes: usage.memory_bytes,
                host_cpus: usage.host_cpus ?? null,
                host_memory_bytes: usage.host_memory_bytes ?? null,
                sampled_at: usage.sampled_at,
            }
        } catch {
            container = null
        }
    }

    // The same facts `babysit watch` sorts and splits on, from one tmux listing
    const read_listing = async () => {
        if( now_fn() - listing_read_at < LISTING_REFRESH_MS ) return
        listing_read_at = now_fn()

        try {
            const tmux = ( await list_sessions_fn() ).find( row => row.name === session.tmux_session )
            if( !tmux ) return
            const stored = load_session_fn( session_id ) || session
            const { title } = session_title( tmux, stored )
            const status = session_status( tmux, stored )
            listing = {
                last_opened: tmux.last_opened,
                unread: tmux.unread,
                parked: is_idle_session( tmux, stored, now_fn() ),
                // Only the states activity cannot express: frozen and stuck
                status: [ `frozen`, `stuck` ].includes( status ) ? status : null,
                title: title ? sanitize_display_text( title ) : null,
                // `babysit account` moves a live session; follow the record
                account: session_account( stored ),
                // A colleague's clone flagged for the admin to merge (the `ready` host kind)
                ready_to_merge: stored.ready_to_merge === true,
                // The dispatcher closes it once close_check reads safe
                close_when_safe: Boolean( stored.close_when_safe ),
            }
        } catch ( error ) {
            log.debug( `Web bridge listing failed for ${ session_id }: ${ error.message }` )
        }
    }

    // Fire and forget: provider calls must never delay pane publishing.
    const offer_account_usage = () => {
        if( now_fn() - usage_checked_at < ACCOUNT_USAGE_CHECK_MS ) return
        usage_checked_at = now_fn()
        Promise.resolve()
            .then( () => refresh_usage_fn( { directory } ) )
            .catch( error => log.debug( `Web account usage refresh failed: ${ error.message }` ) )
    }

    // Fixed for the launch: the record's launch args, workspace hash and fork parent
    const workspace_key = createHash( `sha256` ).update( String( session.original_pwd || session.pwd || `` ) ).digest( `hex` ).slice( 0, 16 )
    const launch_facts = {
        model: launch_flag( session.launch_spec?.args, `model` ),
        effort: launch_flag( session.launch_spec?.args, `effort` ),
        started_at: typeof session.started_at === `string` ? session.started_at : null,
        // What the web's restart sheet prefills beyond the modifiers (2.38.0)
        launch: {
            // Legacy clones carry a clone path but no modifier
            clone: Boolean( session.clone_path || session.modifiers?.includes( `clone` ) ),
            // A list the web can't carry whole is unknown (null): never a truncated replacement
            ports: whole( session.ports ?? [], 32 ),
            dns: typeof session.dns === `string` ? session.dns : null,
            env_exclude: whole( session.env_exclude, 256 ),
            // Variables on offer at launch: a default-off group added since stays off
            env_known: whole( session.env_known, 512 ),
            // Named host mounts it asks for (names only; one skipped while its share was
            // down still counts, so a touched sheet keeps it); none on records before 2.61
            mounts: whole( session.mounts_wanted ?? session.mounts ?? [], MAX_MOUNTS ),
        },
        // The parent's thread, so the web can nest forks under it
        forked_from: ( () => {
            if( !session.forked_from ) return null
            try {
                const parent = load_session_fn( session.forked_from )
                return parent ? thread_id_of( parent, load_session_fn ) : session.forked_from
            } catch {
                return session.forked_from
            }
        } )(),
    }

    // Only the two switchable facts, as ids or the agent's own short labels
    // (Claude's picker reads `Opus 4.6`, `Opus (1M context)`): protocol's shared validator
    const live_settings = () => {
        const applied = settings_fn() || {}
        return Object.fromEntries( [ `model`, `effort` ]
            .filter( name => setting_label( applied[ name ] ) )
            .map( name => [ name, applied[ name ] ] ) )
    }

    const state_document = thread_fields => ( {
        protocol: WEB_BRIDGE_PROTOCOL,
        session_id,
        epoch,
        // Messages waiting for a file copy live in this process: a restart would lose them
        attaching: sending_files(),
        name: typeof session.name === `string` && session.name ? sanitize_display_text( session.name ) : null,
        agent: sanitize_display_text( session.agent || `unknown` ),
        activity: current_activity,
        attachment,
        modifiers: Array.isArray( session.modifiers )
            ? session.modifiers.filter( value => typeof value === `string` ).slice( 0, 16 ).map( sanitize_display_text )
            : [],
        directory: compact_directory( session.original_pwd || session.pwd ),
        // Full paths stay on the host; this only tells equal compact labels apart
        workspace: workspace_key,
        // Same hash under the name fleet.json and asks use
        repo_key: workspace_key,
        // repo | workspace | folder, as stored at launch (the web groups workspace threads apart)
        workspace_kind: session_workspace_kind( session ),
        // Who owns this launch (missing on the record = admin); the web filters on it
        owner: owner_of( session ),
        ready_to_merge: listing.ready_to_merge,
        close_when_safe: listing.close_when_safe,
        ...launch_facts,
        // What the screen says beats the launch flag; a `babysit model` / `babysit effort` switch beats both
        ...screen_model && { model: screen_model },
        ...live_settings(),
        account: listing.account,
        container,
        // Watch parity: newest-opened first, unread dots, the idle list below
        last_opened: listing.last_opened,
        unread: listing.unread,
        parked: listing.parked,
        status: listing.status,
        title: listing.title,
        last_message,
        // Threadless bridges: the reply is the preview; the thread runtime overrides both
        preview: last_message ? last_message.replace( /\s+/g, ` ` ).trim().slice( 0, 200 ) : null,
        last_activity_at: null,
        raw_screen,
        revision,
        updated_at: new Date( now_fn() ).toISOString(),
        results: [ ...results ],
        // Actions this monitor runs. Monitors from before 2.8.0 omit it and reject
        // action requests as schema errors, so the web offers them nothing.
        // `summarize` only where a thread runtime has a model to ask
        actions: [ ...ACTIONS ].filter( action => action !== `summarize` || thread?.can_summarize?.() ),
        // Request kinds this monitor executes (web hides the rest)
        capabilities: [ ...capabilities ],
        // The stable conversation this launch belongs to; repo key = `workspace`
        thread_id: session.thread_id || session.babysit_id,
        babysit_id: session.babysit_id,
        ...thread_fields,
    } )

    const state_value = () => {

        // Readiness, needs, queue, summary, plan, stats, versions
        const thread_fields = thread?.state( { unread: listing.unread } )

        // The web refetches a watched detail only when `revision` moves, so a
        // queue edit, plan or summary change must move it like a new screen
        const fingerprint = detail_fingerprint( thread_fields )
        if( detail_seen !== null && fingerprint !== detail_seen ) revision += 1
        detail_seen = fingerprint

        return state_document( thread_fields )

    }

    // A detached child finishing after close() must not resurrect the state file
    let closed = false
    let last_written_at = -Infinity
    let last_written_body = null
    const write_state = ( { force = true } = {} ) => {
        if( closed ) return true
        const doc = state_value()
        // Compare semantic state (everything except the moving heartbeat timestamp)
        // so idle ticks don't rewrite a 64 KB state file every second.
        const semantic = JSON.stringify( { ...doc, updated_at: null } )
        const now_ms = now_fn()
        if( !force && semantic === last_written_body && now_ms - last_written_at < STATE_HEARTBEAT_MS ) {
            return true
        }
        const wrote = write_atomic_json( state_path, doc )
        // Published: what these requests changed is visible, so their claims may go
        for( const path of handled_claims ) rmSync( path, { recursive: true, force: true } )
        handled_claims.clear()
        // Record last-written markers only after the atomic write succeeds
        last_written_body = semantic
        last_written_at = now_ms
        return wrote
    }

    const publish_result = ( request_id, status, message ) => {
        // One slot per request, or a long copy's two results push others out early
        const earlier = results.findIndex( result => result.request_id === request_id )
        if( earlier >= 0 ) results.splice( earlier, 1 )
        results.push( {
            request_id,
            status,
            message,
            completed_at: new Date( now_fn() ).toISOString(),
        } )
        if( results.length > MAX_RESULTS ) results.splice( 0, results.length - MAX_RESULTS )
    }

    // Every outcome also lands in the request's receipt, so a retry of the
    // same request id re-publishes it instead of typing again
    const add_result = ( request_id, status, message ) => {
        publish_result( request_id, status, message )
        try {
            finish_receipt( request_id, { status: status === `accepted` ? `done` : `failed`, message, ref: { status } }, receipt_options )
        } catch ( error ) {
            log.debug( `Could not record web request receipt ${ request_id }: ${ error.message }` )
        }
    }

    /**
     * Claim a request id before any side effect.
     * @param {string} request_id - Validated request id
     * @param {string} kind - Request kind
     * @returns {boolean} Whether this is the first sighting (run it)
     */
    const first_sighting = ( request_id, kind ) => {
        const { fresh, receipt } = begin_receipt( request_id, { kind }, receipt_options )
        if( fresh ) return true

        // Seen before: show the stored outcome again. A bare claim means the
        // first attempt is still running or died mid-way: never run it twice,
        // and never call it delivered either
        if( [ `accepted`, `rejected`, `failed` ].includes( receipt.ref?.status ) ) publish_result( request_id, receipt.ref.status, receipt.message || `Already received` )
        else publish_result( request_id, `uncertain`, UNCERTAIN_MESSAGE )
        return false
    }

    // `web.roots` gates web restarts exactly like the dispatcher's restart kind
    const authorize_restart = () => {
        try {
            authorize_workspace( session_original_workspace( load_session_fn( session_id ) || session ), { roots: roots_fn() } )
        } catch ( error ) {
            if( error instanceof AuthorizationError ) throw new RejectedRequest( `Restart from the web is not allowed here. ${ error.message }` )
            throw error
        }
    }

    /**
     * Run one `babysit watch` shortcut. Tmux-only ones finish here; freeze and
     * restart run detached (the monitor must keep ticking to acknowledge a
     * freeze, and a restart replaces it) and report back when done.
     * @param {string} request_id - Result key
     * @param {string} action - One of ACTIONS
     * @param {boolean} frozen - The monitor stood down for `babysit freeze`
     * @returns {Promise<void>}
     */
    const run_action = async ( request_id, action, frozen ) => {

        if( action === `read` ) {
            await mark_read_fn( session.tmux_session )
            listing = { ...listing, unread: false }
            return add_result( request_id, `accepted`, `Marked read` )
        }

        if( action === `shelve` ) {
            await shelve_fn( session.tmux_session )
            listing = { ...listing, unread: false }
            listing_read_at = -Infinity
            return add_result( request_id, `accepted`, `Moved to the idle list` )
        }

        // Refresh "where we're at": the model call runs detached. Only the outcome
        // is published, so the web reads any result for this request as final
        if( action === `summarize` ) {
            if( !thread?.can_summarize?.() ) throw new RejectedRequest( `Summaries are off for this session` )
            if( frozen ) throw new RejectedRequest( `Session is frozen; unfreeze it first` )
            thread.summarize()
                .catch( () => `failed` )
                .then( outcome => {
                    const [ status, message ] = SUMMARIZE_OUTCOMES[ outcome ] || SUMMARIZE_OUTCOMES.failed
                    add_result( request_id, status, message )
                    write_state()
                } )
                .catch( error => log.debug( `Could not publish summary refresh for ${ session_id }: ${ error.message }` ) )
            return
        }

        if( action === `freeze` && frozen ) throw new RejectedRequest( `Session is already frozen` )
        if( action === `unfreeze` && !frozen ) throw new RejectedRequest( `Session is not frozen` )

        if( action === `restart` || action === `force_restart` ) authorize_restart()
        // Messages still waiting live in this monitor only: a plain restart would lose them
        if( action === `restart` && sending_files() ) throw new RejectedRequest( `Files are still being attached; restart when they are in` )

        // Only an explicit force_restart (the web asked twice, like rr in watch) may
        // cut off a turn; a plain restart keeps the CLI's busy-session guard
        const args = {
            restart: [ `restart`, session_id, `--detach` ],
            force_restart: [ `restart`, session_id, `--detach`, `--force` ],
        }[ action ] || [ action, session_id ]
        const doing = { freeze: `Freezing`, unfreeze: `Unfreezing`, restart: `Restarting`, force_restart: `Restarting` }[ action ]
        add_result( request_id, `accepted`, `${ doing }…` )

        run_fn( args ).then( ( { ok, out } ) => {
            add_result( request_id, ok ? `accepted` : `failed`, ok ? `${ doing } done` : out || `${ doing } failed` )
            listing_read_at = -Infinity
            try {
                write_state()
            } catch {
                log.debug( `Could not publish web action result for ${ session_id }` )
            }
        } )

    }

    const sending_files = () => Boolean( staging || delivering || staged_sends.length || held_sends.length )

    // Before the message is typed, so its picture is there when the web shows it. Never worth failing a send for
    const show_image = ( file, user ) => {
        try {
            publish_image( file, user, { bridge_dir: paths.root } )
        } catch ( error ) {
            log.debug( `Image preview not published for ${ session_id }: ${ error.message }` )
        }
    }

    // Claim uploads into the host store and copy them into the container, both in
    // the background: a big file must not hold up the monitor's own tick
    const begin_attachment_send = ( request_id, request, claimed_path ) => {
        add_result( request_id, `accepted`, `Attaching…` )
        const claim_all = async () => {
            const limits = file_limits_fn()
            const files = []
            // Stored files first: taking them marks them in use, so a new upload can't push them out
            const order = [ ...request.attachments.keys() ].sort( ( first, second ) => Boolean( request.attachments[ second ].sha256 ) - Boolean( request.attachments[ first ].sha256 ) )
            for( const index of order ) {
                if( current.cancelled ) return []
                files[ index ] = await claim_attachment( paths.uploads, request.attachments[ index ], { root: files_dir, limits, user: request.user } )
                if( files[ index ].image ) show_image( files[ index ], request.user )
            }
            if( current.cancelled ) return []
            const container_paths = await stage_fn( files )
            return files.map( ( file, index ) => ( { ...file, path: container_paths[ index ] } ) )
        }
        const current = { request_id, claimed_path, attachments: request.attachments, cancelled: false }
        staging = current
        claim_all()
            .then( files => {
                staging = null
                if( !current.cancelled ) staged_sends.push( { request_id, claimed_path, text: with_attachments( request.text, files ) } )
            } )
            .catch( error => {
                staging = null
                discard_uploads( paths.uploads, request.attachments )
                if( current.cancelled ) return
                const refused = error instanceof FileError
                add_result( request_id, refused ? `rejected` : `failed`, refused ? error.message : `Could not attach files` )
                handled_claims.add( claimed_path )
                // The page stopped polling long ago: a new revision brings it the outcome
                revision += 1
                log.debug( `Attachment copy failed for ${ session_id }: ${ error.message }` )
                try {
                    write_state()
                } catch {
                    log.debug( `Could not publish the attachment result for ${ session_id }` )
                }
            } )
    }

    // A close under way would swallow it: say so instead of "sent"
    const refuse_while_closing = () => {
        if( is_closing( load_session_fn( session_id ), now_fn() ) ) throw new RejectedRequest( `This thread is closing; resume it to go on` )
    }

    const deliver_staged = async () => {
        const { request_id, claimed_path, text } = staged_sends.shift()
        delivering = true
        try {
            // Publish the cleared verdict, then look: a close either sees it or is seen here
            thread?.on_user_input?.()
            write_state()
            refuse_while_closing()
            await send_text_fn( tmux_target, text, { redact: true } )
            add_result( request_id, `accepted`, `Message sent` )
            if( session.tmux_session ) await mark_read_fn( session.tmux_session )
            return true
        } catch ( error ) {
            add_result( request_id, `failed`, error instanceof RejectedRequest ? error.message : `Could not send message` )
            return false
        } finally {
            handled_claims.add( claimed_path )
            delivering = false
            // Either way: the page may have stopped polling during a long copy
            revision += 1
            try {
                write_state()
            } catch {
                log.debug( `Could not publish web bridge request result for ${ session_id }` )
            }
        }
    }

    return {
        epoch,
        session_id,
        tmux_target,

        /**
         * Keep the session listed while the monitor stands down (frozen): no
         * pane capture, only the heartbeat and the watch-style fields.
         * @returns {Promise<void>}
         */
        async heartbeat() {
            await read_listing()
            try {
                attachment = await attachment_fn( session.tmux_session )
            } catch {
                attachment = `unknown`
            }
            write_state()
        },

        /**
         * Publish the latest allowlisted pane state and heartbeat.
         * @param {Object} snapshot - Current monitor snapshot
         * @param {string} snapshot.output - ANSI-cleaned pane output
         * @param {'idle'|'running'|'waiting'} snapshot.activity - Agent activity
         */
        async publish( { output, activity } ) {

            const next_screen = sanitize_display_text( output )
            if( next_screen !== raw_screen ) {
                raw_screen = next_screen
                revision += 1
            }
            const completion = completion_reader.read()
            if( completion && completion !== last_completion ) {
                // Completion events carry the reply itself. Terminal stability
                // only describes activity and must never define a message.
                last_message = stripVTControlCharacters( completion.text ).replace( UNSAFE_DISPLAY_TEXT, `` ).trimEnd()
                last_completion = completion
                revision += 1
            }
            current_activity = [ `idle`, `waiting` ].includes( activity ) ? activity : `running`
            screen_model = setting_label( model_from_screen( session.agent, output ) ) || screen_model
            read_container()
            await read_listing()
            offer_account_usage()
            if( now_fn() - swept_at >= UPLOAD_SWEEP_MS ) {
                swept_at = now_fn()
                sweep_expired( paths.uploads, now_fn() )
            }

            try {
                attachment = await attachment_fn( session.tmux_session )
            } catch {
                attachment = `unknown`
            }

            write_state( { force: false } )
        },

        /**
         * Claim and handle a bounded request batch before monitor rules run.
         * @param {Object} [options]
         * @param {boolean} [options.frozen=false] - Monitor stood down: actions only, no typing into the paused pane
         * @param {boolean} [options.submit_blocked=false] - A startup dialog or an owed launch prompt: keys pass, messages wait
         * @returns {Promise<{ sent: boolean, processed: number }>} Batch outcome
         */
        async process_requests( { frozen = false, submit_blocked = false } = {} ) {

            // Freezing stops what has not been typed yet, like a message sent while frozen
            const copying = staging && !staging.cancelled ? [ staging ] : []
            if( frozen && ( copying.length || staged_sends.length || held_sends.length ) ) {
                // The file being copied runs on; the rest is skipped and the message never typed
                copying.forEach( send => {
                    send.cancelled = true
                } )
                for( const { request_id, claimed_path, attachments } of [ ...copying, ...staged_sends.splice( 0 ), ...held_sends.splice( 0 ) ] ) {
                    discard_uploads( paths.uploads, attachments )
                    add_result( request_id, `rejected`, `Session was frozen before this could be sent` )
                    handled_claims.add( claimed_path )
                }
                revision += 1
                try {
                    write_state()
                } catch {
                    log.debug( `Could not publish the refused messages for ${ session_id }` )
                }
            }

            // Preserve the cursor across bounded scans. Restarting at entry one
            // lets requests for other sessions starve this monitor indefinitely.
            request_directory ||= opendirSync( paths.requests )
            let entries_scanned = 0

            try {
                while(
                    entries_scanned < MAX_DIRECTORY_ENTRIES_PER_TICK
                    && candidates.length < MAX_REQUESTS_PER_TICK
                ) {
                    const entry = request_directory.readSync()
                    if( !entry ) {
                        request_directory.closeSync()
                        request_directory = null
                        break
                    }
                    entries_scanned += 1

                    const request_id = request_id_from_filename( entry.name, session_id, epoch )
                    if( request_id ) candidates.push( { filename: entry.name, request_id } )
                }
            } catch ( error ) {
                request_directory?.closeSync()
                request_directory = null
                throw error
            }

            // A folder lists its files in any order: two quick messages go in as they were written
            const written = ( { filename } ) => {
                try {
                    return lstatSync( join( paths.requests, filename ) ).mtimeMs
                } catch {
                    return 0
                }
            }
            if( candidates.length > 1 ) {
                const at = new Map( candidates.map( candidate => [ candidate, written( candidate ) ] ) )
                candidates.sort( ( one, two ) => at.get( one ) - at.get( two ) )
            }

            let sent = false
            let acted = false
            let processed = 0

            while( candidates.length ) {
                const { filename, request_id } = candidates.shift()
                const request_path = join( paths.requests, filename )
                const claimed_path = join( paths.inflight, filename )

                // The inflight directory is host-only. Checking first prevents
                // rename's overwrite semantics from replacing a prior claim.
                if( existsSync( claimed_path ) ) continue

                try {
                    renameSync( request_path, claimed_path )
                } catch {
                    continue
                }

                processed += 1
                let action = null
                let request = null
                // Files are being copied for it, or for one before it: not typed yet
                let waiting = false

                try {
                    request = validate_request(
                        read_claimed_request( claimed_path, now_fn() ),
                        { session_id, epoch, request_id },
                        capabilities,
                        session,
                        find_user_fn
                    )

                    // Receipt first: a retried request id must never type twice
                    if( !first_sighting( request_id, request.kind ) ) continue

                    if( request.kind === `action` ) {
                        ( { action } = request )
                        acted = true
                        await run_action( request_id, request.action, frozen )
                        continue
                    }

                    // Queue edits touch only the host store: fine while frozen
                    if( request.kind === `queue` ) {
                        let message
                        try {
                            message = await thread.queue( request )
                        } catch ( error ) {
                            throw new RejectedRequest( error.message )
                        }
                        add_result( request_id, `accepted`, message )
                        continue
                    }
                    // A report only reads host records and asks a model: never the pane
                    if( request.kind === `report` ) {
                        let message
                        try {
                            message = thread.report( request )
                        } catch ( error ) {
                            throw new RejectedRequest( error.message )
                        }
                        add_result( request_id, `accepted`, message )
                        continue
                    }
                    if( frozen ) throw new RejectedRequest( `Session is frozen; unfreeze it first` )
                    // Its Enter would answer the dialog (trust defaults to "No, exit").
                    // Keys pass on purpose: they are how a person answers it from the web.
                    if( submit_blocked && request.kind !== `keys` ) throw new RejectedRequest( `The agent is showing a startup dialog or taking its launch prompt; answer it with keys, then send again` )

                    refuse_while_closing()

                    // Input is about to land: the state written after it must not still say "safe to close"
                    thread?.on_user_input?.()

                    if( request.kind === `keys` ) {
                        let { keys } = request
                        // An answer from the question card: refuse it if the dialog changed meanwhile
                        if( request.expect !== undefined ) {
                            // The runtime's own parse is what the card showed; threadless bridges read the pane
                            const question = thread?.current_question ? thread.current_question() : question_of( get_agent( session.agent ), screen_view( session.agent, raw_screen ) )
                            if( question?.fingerprint !== request.expect ) throw new RejectedRequest( `The question changed before your answer arrived; check it and answer again` )
                            // A focused text field would take a digit as typed text, not as a choice
                            if( question.editing && request.keys.some( key => /^[1-9]$/.test( key ) ) ) throw new RejectedRequest( `The agent is waiting for typed text; finish it in the terminal` )
                            // Last look before pressing: the live pane must still show that dialog
                            const live = await live_question().catch( () => null )
                            if( live?.fingerprint !== request.expect ) throw new RejectedRequest( `The question changed before your answer arrived; check it and answer again` )
                            keys = legacy_answer_keys( live, request.keys, session.agent )
                        }
                        await press_keys( send_keys_fn, tmux_target, keys )
                        add_result( request_id, `accepted`, `Keys sent` )
                        sent = true
                    } else if( sending_files() ) {
                        if( held_sends.length >= MAX_HELD_SENDS ) throw new RejectedRequest( `Files are still being attached; send this again in a moment` )
                        held_sends.push( { ...request, claimed_path } )
                        waiting = true
                        add_result( request_id, `accepted`, `Attaching…` )
                    } else if( request.attachments?.length ) {
                        begin_attachment_send( request_id, request, claimed_path )
                        waiting = true
                    } else {

                        await send_text_fn( tmux_target, request.text, { redact: true } )
                        add_result( request_id, `accepted`, `Message sent` )

                        // Paste input skips tmux key handling, so a web reply clears unread itself
                        if( session.tmux_session ) await mark_read_fn( session.tmux_session )
                        sent = true
                    }
                } catch ( error ) {
                    // Never sent now, and the page asks for its files again
                    discard_uploads( paths.uploads, request?.attachments )
                    const rejected = error instanceof RejectedRequest
                    add_result(
                        request_id,
                        rejected ? `rejected` : `failed`,
                        rejected || error instanceof ProtocolError ? error.message : action ? `Could not ${ action } the session` : `Could not send message`
                    )
                } finally {
                    // State first: a close when safe sees either the claim or the cleared verdict, never neither.
                    // An unpublished state keeps the claim, which keeps the thread open; so does an image still copying
                    try {
                        if( !waiting ) handled_claims.add( claimed_path )
                        write_state()
                    } catch {
                        // Delivery already happened. A state write failure must
                        // not hide `sent: true` and let a rule submit again.
                        log.debug( `Could not publish web bridge request result for ${ session_id }` )
                    }
                }

                // One submitted message changes the agent state. Leave later
                // requests unclaimed until the next fresh pane capture.
                if( sent ) break
            }

            // Copying a big file takes a while, so later messages wait behind it here.
            // Last, one per pass: keys and a freeze that just arrived go first. Never into a
            // question that opened meanwhile: the Enter would answer something the sender never saw
            if( !sent && !acted && !frozen && !submit_blocked && !thread?.current_question?.() ) {
                const next = !staging && !staged_sends.length && held_sends.shift()
                if( next?.attachments?.length ) begin_attachment_send( next.request_id, next, next.claimed_path )
                else if( next ) staged_sends.push( next )
                if( staged_sends.length ) return { sent: await deliver_staged(), processed: processed + 1 }
            }

            return { sent, processed }
        },

        /** Remove this monitor's published state when its session ends. */
        close() {
            closed = true
            // The epoch dies with this monitor, so no retry can name these ids again
            rmSync( receipt_options.root, { recursive: true, force: true } )
            completion_reader.close()
            request_directory?.closeSync()
            request_directory = null

            try {
                const current = JSON.parse( readFileSync( state_path, `utf8` ) )
                if( current?.epoch === epoch ) rmSync( state_path, { force: true } )
            } catch ( error ) {
                if( error?.code !== `ENOENT` ) log.debug( `Could not remove web bridge state for ${ session_id }` )
            }
        },
    }

}

/**
 * Open a bridge for an active monitor when `babysit web init` enabled it.
 * @param {Object} options
 * @param {Object} options.session - Stored Babysit session metadata
 * @param {string} [options.directory=WEB_BRIDGE_DIR] - Bridge root
 * @param {Function} [options.resolve_pane=get_session_pane] - Exact pane resolver seam
 * @param {Object} [options.bridge_options] - Options forwarded to create_web_bridge
 * @returns {Promise<Object|null>} Controller, or null when bridge is disabled
 */
export const open_web_bridge = async ( {
    session,
    directory = WEB_BRIDGE_DIR,
    resolve_pane = get_session_pane,
    bridge_options = {},
} ) => {

    if( !web_bridge_initialized( directory ) ) return null

    try {
        // A user may select another pane before enabling web access. Preserve
        // the launch-bound agent pane instead of resolving the active pane.
        const pane_id = session.pane_id || ( await resolve_pane( session.tmux_session ) ).pane_id
        return create_web_bridge( {
            session,
            tmux_target: pane_id,
            directory,
            ...bridge_options,
        } )
    } catch ( error ) {
        log.warn( `Could not start the web bridge for ${ session.babysit_id }: ${ error.message }` )
        return null
    }

}
