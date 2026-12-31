/**
 * Web bridge protocol: the request shapes the sealed web container may write
 * and the limits both sides enforce. Pure and dependency-free on purpose:
 * `web/server/protocol.js` is a byte-identical copy (the web image ships
 * without the CLI), and a contract test fails if the two drift.
 *
 * Monitor requests target one live launch: requests/<session_id>--<epoch>--<request_id>.json
 * Host requests target the dispatcher:      requests/host--<request_id>.json
 * `request_id` is the client's operation id and is reused on retry, so hosts
 * can dedupe a request whose acknowledgement was lost.
 */

export const PROTOCOL = 1

// ── Limits ──────────────────────────────────────────────────────────

// A full-length message plus the names of its files
export const MAX_REQUEST_BYTES = 32 * 1_024
export const MAX_TEXT_BYTES = 16 * 1_024
export const MAX_ASK_CHARACTERS = 4_000
export const MAX_NAME_CHARACTERS = 80
export const MAX_LABEL_CHARACTERS = 32
export const MAX_LABELS = 64
export const MAX_PINS = 64
// Notes to self: one post-it per thread, merged per thread (null deletes)
export const MAX_NOTE_CHARACTERS = 2_000
export const MAX_NOTES = 200
export const MAX_NOTES_PER_PATCH = 50
// Snoozes: stored per thread, merged per id; woken ones linger until opened
export const MAX_SNOOZES = 200
export const MAX_SNOOZES_PER_PATCH = 50
export const MAX_KEYS = 32
// Files per message; monitors without `many_files` take LEGACY_MAX_ATTACHMENTS
export const MAX_ATTACHMENTS = 20
export const LEGACY_MAX_ATTACHMENTS = 4
export const MAX_QUEUE_ITEMS = 50
export const MAX_REPORT_QUESTION_CHARACTERS = 2_000
export const MAX_REPORT_CONTEXT = 8
export const MAX_REPORT_CONTEXT_CHARACTERS = 8_000
// Custom status report instructions (web prefs `report_prompt`)
export const MAX_REPORT_PROMPT_CHARACTERS = 4_000
export const MAX_PROMPTS = 32
// Muted reply patterns (web prefs `muted`): plain text or /regex/flags
export const MAX_MUTED = 32
export const MAX_MUTED_CHARACTERS = 200
// Monitors without the `files` capability take images up to this size only
export const LEGACY_IMAGE_MAX_BYTES = 5 * 1_024 * 1_024
export const UPLOAD_MAX_FILES = 3 * MAX_ATTACHMENTS
export const MAX_FILE_NAME_CHARACTERS = 255
// Uploaded files (web prefs `files`, Settings › Files): largest upload, days a
// file is kept after its last use, and the most the host store may hold
export const FILE_LIMITS = {
    max_mb: { min: 1, max: 1_024, fallback: 100 },
    keep_days: { min: 1, max: 365, fallback: 30 },
    store_gb: { min: 1, max: 500, fallback: 5 },
}
export const UPLOAD_TTL_MS = 60 * 60_000
export const REQUEST_TTL_MS = 20_000
// Artifacts: pages and files agents publish (src/artifacts, web/server/artifacts.js)
export const MAX_ARTIFACT_ANSWER_BYTES = 16 * 1_024
export const ARTIFACT_MAX_BYTES = 50 * 1_024 * 1_024
export const ARTIFACT_MAX_FILES = 2_000

// ── Vocabulary ──────────────────────────────────────────────────────

export const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/
export const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
// A live model or effort as agents name it: ids (`openai/gpt-5.6`, `sonnet[1m]`)
// or their own picker labels (`Opus 4.6`, `Opus (1M context)`). Host and server share it.
export const SETTING_LABEL = /^[\w./:@[\]-][\w ./:@[\]()-]{0,63}$/
export const setting_label = value => typeof value === `string` && SETTING_LABEL.test( value ) ? value : null
// A model a launch or fork starts with: one CLI argument, never an option or path/file ref
export const LAUNCH_SETTING = /^[A-Za-z0-9][\w./:@[\]-]{0,63}$/
// Reasoning levels each agent's own flag takes (Claude/agy `--effort`, Codex
// `model_reasoning_effort`); OpenCode has none. NewThreadSheet.jsx mirrors it
export const EFFORTS = {
    claude: [ `low`, `medium`, `high`, `xhigh`, `max` ],
    codex: [ `minimal`, `low`, `medium`, `high`, `xhigh` ],
    antigravity: [ `low`, `medium`, `high`, `xhigh`, `max` ],
}
export const UNSAFE_INPUT_TEXT = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u

export const MONITOR_KINDS = [ `text`, `action`, `keys`, `queue`, `report` ]
// Who sent a request: the web stamps it from the login cookie, never from a body.
// Missing means the admin (a web from before multi-user). See src/users/store.js
export const USER_ID = /^(admin|u_[a-f0-9]{12})$/
export const SHA256_HEX = /^[a-f0-9]{64}$/
// Multi-user host kinds: accept an invite, admin user management, merge-back, own logins
export const USER_KINDS = [ `user_accept`, `user_save`, `user_disable`, `merge_branch`, `ready`, `login_add` ]
// Admin: Babysit settings set from the web (src/settings/store.js SETTINGS, same names)
export const SETTING_NAMES = [ `ARTIFICIAL_ANALYSIS_API_KEY` ]
// Admin: bundled prompts the web may replace (src/settings/prompt_catalog.js says what each is)
export const PROMPT_KEYS = [
    `start`, `start_host`, `host_open`, `host_guarded`, `workspace`, `fork`,
    `yolo`, `clone`, `clone_host`, `clone_readonly`, `sandbox`, `sandbox_host`, `mudbox`, `mudbox_host`, `docker`, `adb`, `ios`, `mac`, `windows`, `read_transcripts`, `no_host_files`, `colleague`, `colleague_github`,
    `watchdog`, `check_in`, `loop`, `recovery`, `account_switch`,
    `title`, `summary`, `stall_check`, `logo`,
]
// Small enough to travel in one request with its JSON escapes
export const MAX_PROMPT_OVERRIDE_BYTES = 12 * 1_024
export const ACTIONS = [ `read`, `shelve`, `freeze`, `unfreeze`, `restart`, `force_restart`, `summarize` ]
export const KEYS = [ `esc`, `enter`, `up`, `down`, `tab`, `ctrl_c`, `left`, `right`, `space`, `backspace`, `delete`, `shift_tab`, `home`, `end`, `page_up`, `page_down` ]

/**
 * One key press: a named key, or one printable character typed literally.
 * Characters need the monitor's `typing` capability (2.22.0+).
 * @param {string} key - Request key
 * @returns {boolean}
 */
export const is_key = key => is_one_of( key, KEYS ) || is_char_key( key )
export const is_char_key = key => typeof key === `string` && [ ...key ].length === 1 && !UNSAFE_INPUT_TEXT.test( key ) && !/[\t\n]/.test( key )

export const QUEUE_OPS = [ `add`, `update`, `remove`, `move`, `pause`, `resume`, `clear`, `ack_uncertain`, `run_loop`, `move_loop` ]
export const QUEUE_TRIGGERS = [ `idle`, `at`, `repeat` ]
// now = a person's Send now: skips the idle settle and unreadable screens, never a dialog
export const QUEUE_BUSY = [ `wait`, `interrupt`, `now` ]
export const QUEUE_STATES = [ `pending`, `sending`, `delivered`, `uncertain` ]
// A repeat item's own wait after idle (seconds): 30s to a day
export const LOOP_IDLE_RANGE = [ 30, 86_400 ]
// The furthest a loop's next run can be moved (`move_loop`)
export const MAX_LOOP_MOVE_MS = 7 * 86_400_000
// Browser and host clocks may disagree this much on a moved loop's time
export const CLOCK_SLACK_MS = 60_000

export const HOST_KINDS = [ `launch`, `fork`, `close`, `close_when_safe`, `resume`, `recover`, `dismiss`, `restart`, `freeze`, `archive`, `wake`, `unarchive`, `rename`, `group`, `account`, `prefs`, `notify`, `ask`, `queue`, `artifact`, `public_link`, `setting`, `queue_launch`, `queued_launch`, `pulls`, `repo_sync`, `voice`, `voice_clip`, `voice_setup`, `update`, `count_usage`, `measure_disk`, `logo`, `subscription`, `signin`, `prompt`, ...USER_KINDS ]
export const AGENTS = [ `claude`, `codex`, `opencode`, `antigravity` ]
// Agents with subscriptions the admin adds, ranks and pauses (src/subscriptions/)
export const SUBSCRIPTION_AGENTS = [ `claude`, `codex`, `antigravity` ]
const ACCOUNT_NAME = /^[a-z0-9][a-z0-9_.-]{0,31}$/i
export const MODES = [ `regular`, `sandbox`, `mudbox` ]
// Container DNS presets (src/docker/dns.js)
export const DNS = [ `cf-malware`, `cf-general`, `host`, `google` ]
// Device kinds a launch can grant (src/devices/kinds.js); the web's Devices chip sends all four
export const DEVICE_KINDS = [ `adb`, `ios`, `mac`, `windows` ]
// Switches a web launch or restart may set (fleet `host_features` has `launch_options`)
export const LAUNCH_SWITCHES = [ `yolo`, `clone`, `loop`, `docker`, ...DEVICE_KINDS, `ignore_host_agents_md`, `read_transcripts`, `host` ]
// A restart keeps agent, clone and runtime; the rest may change
// Clone and runtime are fixed per conversation; looping follows the thread queue's repeat item
export const RESTART_SWITCHES = LAUNCH_SWITCHES.filter( key => ![ `clone`, `host`, `loop` ].includes( key ) )
const PORT = /^\d{1,5}(?::\d{1,5})?$/
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/
// Named host mount (src/mounts/store.js); the host still checks each is defined
export const MOUNT_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/
export const MAX_MOUNTS = 16
// A new project's folder: one plain path segment (no dot start, so never `.` or `..`)
export const PROJECT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
export const NOTIFY_LEVELS = [ `needs`, `turn`, `mute` ]
export const ASK_OPS = [ `respond`, `dismiss` ]
// A queued launch (fleet `host_features` has `launch_queue`): what it waits for, and what a person may do to it
export const LAUNCH_WHEN = [ `all_closed`, `threads`, `pulls`, `at` ]
export const LAUNCH_SCOPES = [ `repo`, `everywhere` ]
export const QUEUED_LAUNCH_OPS = [ `run`, `remove` ]
// Threads or pull requests one launch can wait for, and agents it can start
export const MAX_WAIT_FOR = 50
export const MAX_QUEUED_AGENTS = 6
export const DELIVER = [ `idle`, `now` ]
// A stored file is named by the sha256 of its bytes
export const FILE_SHA256 = /^[0-9a-f]{64}$/

// Voice messages (src/voice/). A clip's id is made in the browser. Its mark in a
// message's text is the only link between the two: the host puts the transcript behind
// it, the web draws a player there, and a monitor hands the audio to agents that can hear
export const VOICE_ID = /^v[0-9a-f]{16}$/
export const VOICE_MAX_SECONDS = 10 * 60
export const VOICE_MARK = /\[Voice message (v[0-9a-f]{16}) (\d{1,2}:\d{2})(?:, (transcribed|no speech heard))?\]/
export const VOICE_CLIP_OPS = [ `retry`, `delete` ]
// Host requests that carry a message, and where each keeps its text. All of them take
// `files`; a voice message travels in any but a fork
const MESSAGE_TEXT = { queue: [ `item`, `text` ], wake: [ `text` ], ask: [ `text` ], launch: [ `message` ], queue_launch: [ `launch`, `message` ], fork: [ `message` ] }
const VOICE_KINDS = Object.keys( MESSAGE_TEXT ).filter( kind => kind !== `fork` )

/**
 * The message a host request carries.
 * @param {Object} request - Host request
 * @returns {string|undefined}
 */
export const message_text = request => MESSAGE_TEXT[ request?.kind ]?.reduce( ( part, key ) => part?.[ key ], request )

/**
 * A copy of a request with its message replaced.
 * @param {Object} request - Host request that carries a message
 * @param {string} text - New text
 * @returns {Object}
 */
export const with_message_text = ( request, text ) => {
    const [ first, second ] = MESSAGE_TEXT[ request.kind ]
    return { ...request, [ first ]: second ? { ...request[ first ], [ second ]: text } : text }
}

// Artifact and public link ids: 128 random bits as lowercase hex
export const ARTIFACT_ID = /^[0-9a-f]{32}$/
// Artifact version: sha256 hex over its file manifest
export const ARTIFACT_VERSION = /^[0-9a-f]{64}$/
export const ARTIFACT_OPS = [ `submit`, `delete`, `publicize` ]
export const PUBLIC_LINK_OPS = [ `revoke`, `protect` ]
// A public link's password, only ever as its verifier (link_lock.js)
export const LINK_LOCK = /^scrypt1:[0-9a-f]{32}:[0-9a-f]{64}$/
// Public link lifetimes the user picks from; there is deliberately no "never"
export const PUBLIC_EXPIRY_MS = { '24h': 24 * 60 * 60_000, '7d': 7 * 24 * 60 * 60_000, '30d': 30 * 24 * 60 * 60_000 }
export const REPORT_ROLES = [ `user`, `assistant` ]
export const VIEW_SORTS = [ `recent`, `state` ]
// Per-section sorts under prefs `sections` (mirrors web/src/modules/sections.js)
export const SECTION_SORTS = { needs: [ `rank`, `recent` ], loops: [ `next`, `recent`, `state` ], archive: [ `archived`, `wake`, `size` ] }
// View toggles: where-we're-at rail, loops and quiet threads in Needs you / board, sidebar loop countdown
export const VIEW_FLAGS = [ `where_rail`, `include_loops`, `include_quiet`, `loop_countdown` ]

// The editable half of the status report prompt: tone, focus, language. The
// monitor always adds the grounding rule, the thread's records and the answer
// contract (field meanings + JSON, or plain text on follow-ups), last, so they win.
// web/src/modules/report_prompt.js mirrors it; web/test keeps the two equal.
export const DEFAULT_REPORT_PROMPT = `You brief a busy person on an autonomous coding agent's thread. Lead with outcomes; keep it short and plain.`

// ── Errors ──────────────────────────────────────────────────────────

/** A request the host refuses; the message is safe to show the user. */
export class ProtocolError extends Error {}

const fail = message => {
    throw new ProtocolError( message )
}

// ── Small checks ────────────────────────────────────────────────────

/**
 * Whether a text may replace a bundled prompt: trimmed, not blank, no control or bidi characters.
 * @param {*} text - Candidate
 * @returns {boolean}
 */
export const valid_prompt_override = text => typeof text === `string` && !!text && text.trim() === text && !UNSAFE_INPUT_TEXT.test( text ) && Buffer.byteLength( text ) <= MAX_PROMPT_OVERRIDE_BYTES

const is_object = value => !!value && typeof value === `object` && !Array.isArray( value )
const is_identifier = value => typeof value === `string` && IDENTIFIER.test( value )
const is_one_of = ( value, list ) => list.includes( value )

/**
 * Reject unknown keys and demand the required ones.
 * @param {Object} value - Object to check
 * @param {string[]} required - Keys that must exist
 * @param {string[]} [optional=[]] - Keys that may exist
 * @param {string} [what=`request`] - Name used in the error
 */
export const exact_keys = ( value, required, optional = [], what = `request` ) => {

    if( !is_object( value ) ) fail( `Invalid ${ what }` )

    const allowed = new Set( [ ...required, ...optional ] )
    const keys = Object.keys( value )

    if( !required.every( key => keys.includes( key ) ) ) fail( `Invalid ${ what } schema` )
    if( keys.some( key => !allowed.has( key ) ) ) fail( `Invalid ${ what } schema` )

}

/**
 * Validate free text typed by a person (messages, queue items, ask answers).
 * @param {*} text - Candidate text
 * @param {Object} [options]
 * @param {number} [options.max_bytes=MAX_TEXT_BYTES] - UTF-8 byte cap
 * @param {string} [options.what=`Message`] - Name used in errors
 * @returns {string} The text, unchanged
 */
export const checked_text = ( text, { max_bytes = MAX_TEXT_BYTES, what = `Message` } = {} ) => {

    if( typeof text !== `string` || !text.trim() ) fail( `${ what } is empty` )
    if( new TextEncoder().encode( text ).length > max_bytes ) fail( `${ what } is too large` )
    if( UNSAFE_INPUT_TEXT.test( text ) ) fail( `${ what } contains unsafe control characters` )

    return text

}

/**
 * Display-name characters that never belong in a name: C0/C1 controls, bidi
 * overrides and isolates (Trojan Source look-alikes), line/paragraph
 * separators, and lone surrogates (half an emoji).
 */
export const UNSAFE_NAME = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\u2028\u2029]|\p{Cs}/u

const checked_name = ( name, what = `Name` ) => {

    if( typeof name !== `string` || !name.trim() ) fail( `${ what } is empty` )
    if( name.length > MAX_NAME_CHARACTERS ) fail( `${ what } is too long` )
    if( UNSAFE_NAME.test( name ) ) fail( `${ what } contains control characters` )

    return name

}

// ISO timestamps only; the host compares them as instants
const checked_time = value => {

    if( typeof value !== `string` || Number.isNaN( Date.parse( value ) ) ) fail( `Invalid time` )

    return value

}

// Character-capped free text (report questions and side-chat turns)
const checked_chars = ( text, max, what ) => {

    if( typeof text !== `string` || !text.trim() ) fail( `${ what } is empty` )
    if( text.length > max ) fail( `${ what } is too long` )
    if( UNSAFE_INPUT_TEXT.test( text ) ) fail( `${ what } contains unsafe control characters` )

    return text

}

/**
 * Validate a status report's optional question and side-chat context.
 * @param {Object} request - `{ question?, context? }`
 * @returns {Object} The request
 */
export const validate_report_fields = request => {

    if( request.question !== undefined ) checked_chars( request.question, MAX_REPORT_QUESTION_CHARACTERS, `Question` )
    if( request.context !== undefined ) {
        const { context } = request
        if( !Array.isArray( context ) || context.length > MAX_REPORT_CONTEXT ) fail( `Invalid report context` )
        for( const turn of context ) {
            exact_keys( turn, [ `role`, `text` ], [], `report context` )
            if( !is_one_of( turn.role, REPORT_ROLES ) ) fail( `Invalid report context` )
            checked_chars( turn.text, MAX_REPORT_CONTEXT_CHARACTERS, `Report context` )
        }
    }

    return request

}

// ── Queue items ─────────────────────────────────────────────────────

/**
 * Validate a queue item as the web or CLI submits it (no host-owned state).
 * @param {Object} item - `{ id, text, trigger, at?, busy?, idle_s? }`
 * @param {Object} [options]
 * @param {boolean} [options.partial=false] - Updates may omit fields except `id`
 * @returns {Object} The item
 */
export const validate_queue_item = ( item, { partial = false } = {} ) => {

    const fields = [ `text`, `trigger`, `at`, `busy`, `idle_s` ]
    exact_keys( item, partial ? [ `id` ] : [ `id`, `text`, `trigger` ], partial ? fields : [ `at`, `busy`, `idle_s` ], `queue item` )

    if( !is_identifier( item.id ) ) fail( `Invalid queue item id` )
    if( item.text !== undefined ) checked_text( item.text, { what: `Queue item` } )
    if( item.trigger !== undefined && !is_one_of( item.trigger, QUEUE_TRIGGERS ) ) fail( `Unsupported queue trigger` )
    if( item.busy !== undefined && !is_one_of( item.busy, QUEUE_BUSY ) ) fail( `Unsupported busy policy` )
    if( item.at !== undefined ) checked_time( item.at )
    if( !partial && item.trigger === `at` && item.at === undefined ) fail( `A timed item needs a time` )
    // null clears a repeat item's own wait back to the launch default
    const [ min_idle, max_idle ] = LOOP_IDLE_RANGE
    if( item.idle_s !== undefined && item.idle_s !== null && !( Number.isInteger( item.idle_s ) && item.idle_s >= min_idle && item.idle_s <= max_idle ) ) fail( `Loop wait must be ${ min_idle }s to ${ max_idle / 3_600 }h` )

    return item

}

/**
 * Validate one queue operation (shared by monitor and dispatcher requests).
 * @param {Object} body - `{ op, item?, item_id?, to? }`
 * @returns {Object} The operation
 */
export const validate_queue_op = body => {

    if( !is_one_of( body?.op, QUEUE_OPS ) ) fail( `Unsupported queue operation` )

    if( body.op === `add` ) validate_queue_item( body.item )
    if( body.op === `update` ) validate_queue_item( body.item, { partial: true } )
    if( [ `remove`, `move`, `ack_uncertain`, `run_loop` ].includes( body.op ) && !is_identifier( body.item_id ) ) fail( `Invalid queue item id` )
    if( body.op === `move` && ( !Number.isInteger( body.to ) || body.to < 0 || body.to >= MAX_QUEUE_ITEMS ) ) fail( `Invalid queue position` )
    if( body.op === `ack_uncertain` && !is_one_of( body.resolution, [ `resend`, `drop` ] ) ) fail( `Choose resend or drop` )
    // The loop's next run at a time of your choosing; null goes back to its usual wait
    if( body.op === `move_loop` && body.at !== null ) checked_time( body.at )

    return body

}

const QUEUE_OP_KEYS = {
    add: [ [ `op`, `item` ], [] ],
    update: [ [ `op`, `item` ], [] ],
    remove: [ [ `op`, `item_id` ], [] ],
    move: [ [ `op`, `item_id`, `to` ], [] ],
    pause: [ [ `op` ], [] ],
    resume: [ [ `op` ], [] ],
    clear: [ [ `op` ], [] ],
    ack_uncertain: [ [ `op`, `item_id`, `resolution` ], [] ],
    run_loop: [ [ `op`, `item_id` ], [] ],
    move_loop: [ [ `op`, `at` ], [] ],
}

// ── Prefs ───────────────────────────────────────────────────────────

// Muted reply pattern problems, or null. Mirrors web/src/modules/muted.js
// `pattern_error`: plain text needs a letter or digit; a /regex/ takes flags
// i/m/s/u only and keeps to the grammar a browser can run safely (it can't
// interrupt a regex): one quantifier of any kind and never on a group, four `|`,
// no backreferences
const MUTED_REGEX = /^\/(.+)\/([a-z]*)$/s
const regex_risk = source => {
    if( /\\[1-9]|\\k</.test( source ) ) return `Muted regex has a backreference`
    const plain = source.replace( /\\./g, `_` ).replace( /\[[^\]]*\]/g, `_` ).replace( /\(\?(<?[=!]|<[^>]*>|:)?/g, `(` )
    if( /\)[*+{]/.test( plain ) ) return `Muted regex has a repeated group`
    if( ( plain.match( /[*+?]|\{\d*(,\d*)?\}/g ) || [] ).length > 1 ) return `Muted regex has more than one repeat`
    if( ( plain.match( /\|/g ) || [] ).length > 4 ) return `Muted regex has more than four |`
    return null
}
export const muted_error = pattern => {
    if( typeof pattern !== `string` || !pattern.trim() || pattern.length > MAX_MUTED_CHARACTERS || pattern.includes( `\n` ) ) return `Invalid muted reply`
    const regex = pattern.match( MUTED_REGEX )
    if( !regex ) return /[\p{L}\p{N}]/u.test( pattern ) ? null : `Muted reply needs a letter or digit`
    const [ , source, flags ] = regex
    if( !/^[imsu]*$/.test( flags ) ) return `Muted regex flags: i, m, s, u only`
    const risk = regex_risk( source )
    if( risk ) return risk
    try {
        new RegExp( source, flags )
        return null
    } catch {
        return `Invalid muted regex`
    }
}

/**
 * Whether a reply matches a muted pattern list: plain text when the reply IS
 * exactly that text (literal; surrounding whitespace ignored), a /regex/ on replies
 * up to 500 characters. Mirrors web/src/modules/muted.js `muted_by`; the host
 * uses it to keep muted turns from marking a session unread.
 * @param {string[]} patterns - Prefs `muted`
 * @param {string} text - Reply text
 * @returns {boolean}
 */
export const muted_reply = ( patterns, text ) => {
    if( typeof text !== `string` || !text || !Array.isArray( patterns ) ) return false
    return patterns.filter( pattern => !muted_error( pattern ) ).some( pattern => {
        const regex = pattern.match( MUTED_REGEX )
        if( !regex ) return text.length <= pattern.length + 64 && text.trim() === pattern.trim()
        return text.length <= 500 && new RegExp( regex[1], regex[2] ).test( text )
    } )
}

const is_file_limit = ( field, value ) => Number.isInteger( value ) && value >= FILE_LIMITS[ field ].min && value <= FILE_LIMITS[ field ].max

/**
 * Stored file limits, cleaned: anything missing or out of range is its default.
 * @param {*} stored - Prefs `files`
 * @returns {{ max_mb: number, keep_days: number, store_gb: number }}
 */
export const file_limits = stored => Object.fromEntries( Object.entries( FILE_LIMITS )
    .map( ( [ field, { fallback } ] ) => [ field, is_file_limit( field, stored?.[ field ] ) ? stored[ field ] : fallback ] ) )

/**
 * Validate a preferences patch. Every top-level key replaces that key.
 * `notes` is the exception: it merges per thread, and `null` deletes one.
 * `report_prompt`: custom status report instructions, `null` restores the default.
 * @param {Object} patch - Subset of `{ pins, labels, label_colors, notes, view, report_prompt, prompts, last_prompt, last_launch_prompt, muted, files }`
 * @returns {Object} The patch
 */
export const validate_prefs_patch = patch => {

    exact_keys( patch, [], [ `pins`, `labels`, `label_colors`, `notes`, `view`, `sections`, `report_prompt`, `prompts`, `last_prompt`, `last_launch_prompt`, `muted`, `snooze`, `files` ], `preferences` )
    if( !Object.keys( patch ).length ) fail( `Empty preferences patch` )

    if( patch.pins !== undefined ) {
        if( !Array.isArray( patch.pins ) || patch.pins.length > MAX_PINS || !patch.pins.every( is_identifier ) ) fail( `Invalid pins` )
    }
    if( patch.labels !== undefined ) {
        if( !is_object( patch.labels ) || Object.keys( patch.labels ).length > 500 ) fail( `Invalid labels` )
        for( const [ thread_id, labels ] of Object.entries( patch.labels ) ) {
            if( !is_identifier( thread_id ) || !Array.isArray( labels ) || labels.length > 8 ) fail( `Invalid labels` )
            for( const label of labels ) {
                checked_name( label, `Label` )
                if( label.length > MAX_LABEL_CHARACTERS ) fail( `Label is too long` )
            }
        }
    }
    if( patch.label_colors !== undefined ) {
        if( !is_object( patch.label_colors ) || Object.keys( patch.label_colors ).length > MAX_LABELS ) fail( `Invalid label colors` )
        for( const [ label, color ] of Object.entries( patch.label_colors ) ) {
            checked_name( label, `Label` )
            if( typeof color !== `string` || !/^#[0-9a-f]{6}$/i.test( color ) ) fail( `Invalid label color` )
        }
    }
    if( patch.notes !== undefined ) {
        if( !is_object( patch.notes ) || Object.keys( patch.notes ).length > MAX_NOTES_PER_PATCH ) fail( `Invalid notes` )
        for( const [ thread_id, note ] of Object.entries( patch.notes ) ) {
            if( !is_identifier( thread_id ) ) fail( `Invalid notes` )
            if( note === null ) continue
            if( !is_object( note ) ) fail( `Invalid note` )
            // `at` is accepted for older clients but ignored: the host stamps notes
            exact_keys( note, [ `text` ], [ `at` ], `note` )
            checked_chars( note.text, MAX_NOTE_CHARACTERS, `Note` )
            if( note.at !== undefined ) checked_time( note.at )
        }
    }
    // Snooze: thread_id → { until } snoozes (or moves) it, `until: null` keeps it in Idle with no end, null clears it; merged per id by the host
    if( patch.snooze !== undefined ) {
        if( !is_object( patch.snooze ) || Object.keys( patch.snooze ).length > MAX_SNOOZES_PER_PATCH ) fail( `Invalid snooze` )
        for( const [ thread_id, entry ] of Object.entries( patch.snooze ) ) {
            if( !is_identifier( thread_id ) ) fail( `Invalid snooze` )
            if( entry === null ) continue
            if( !is_object( entry ) ) fail( `Invalid snooze` )
            exact_keys( entry, [ `until` ], [], `snooze` )
            if( entry.until !== null ) checked_time( entry.until )
        }
    }
    if( patch.view !== undefined ) {
        // `density` is gone (round 7, one-line rows only); older clients still
        // spread it into every view patch, so it is accepted and ignored
        exact_keys( patch.view, [], [ `sort`, `group_repo`, `density`, `rail`, `board`, ...VIEW_FLAGS ], `view` )
        if( patch.view.sort !== undefined && !is_one_of( patch.view.sort, VIEW_SORTS ) ) fail( `Invalid sort` )
        for( const flag of [ `group_repo`, `rail`, `board`, ...VIEW_FLAGS ] ) {
            if( patch.view[ flag ] !== undefined && typeof patch.view[ flag ] !== `boolean` ) fail( `Invalid ${ flag }` )
        }
    }
    // File limits: whole numbers in range, merged per field by the host
    if( patch.files !== undefined ) {
        exact_keys( patch.files, [], Object.keys( FILE_LIMITS ), `files` )
        for( const [ field, value ] of Object.entries( patch.files ) ) if( !is_file_limit( field, value ) ) fail( `Invalid ${ field }` )
    }
    // Per-section sort and grouping, merged per id and field by the host (Threads stays in `view`)
    if( patch.sections !== undefined ) {
        exact_keys( patch.sections, [], Object.keys( SECTION_SORTS ), `sections` )
        for( const [ id, section ] of Object.entries( patch.sections ) ) {
            exact_keys( section, [], [ `sort`, `group_repo` ], `section` )
            if( section.sort !== undefined && !is_one_of( section.sort, SECTION_SORTS[ id ] ) ) fail( `Invalid sort` )
            if( section.group_repo !== undefined && typeof section.group_repo !== `boolean` ) fail( `Invalid group_repo` )
        }
    }
    // Saved prompts: the whole list replaces; the request byte cap bounds the total
    if( patch.prompts !== undefined ) {
        if( !Array.isArray( patch.prompts ) || patch.prompts.length > MAX_PROMPTS ) fail( `Invalid prompts` )
        for( const prompt of patch.prompts ) {
            exact_keys( prompt, [ `id`, `name`, `body` ], [], `prompt` )
            if( !is_identifier( prompt.id ) ) fail( `Invalid prompt id` )
            checked_name( prompt.name, `Prompt name` )
            checked_text( prompt.body, { what: `Prompt` } )
        }
        if( new Set( patch.prompts.map( prompt => prompt.id ) ).size !== patch.prompts.length ) fail( `Duplicate prompt id` )
    }
    // Muted replies: the whole list replaces; each pattern once
    if( patch.muted !== undefined ) {
        if( !Array.isArray( patch.muted ) || patch.muted.length > MAX_MUTED ) fail( `Invalid muted replies` )
        for( const pattern of patch.muted ) {
            const error = muted_error( pattern )
            if( error ) fail( error )
        }
        if( new Set( patch.muted ).size !== patch.muted.length ) fail( `Duplicate muted reply` )
    }
    if( patch.last_prompt !== undefined && patch.last_prompt !== null && !is_identifier( patch.last_prompt ) ) fail( `Invalid last prompt` )
    if( patch.last_launch_prompt !== undefined && patch.last_launch_prompt !== null && !is_identifier( patch.last_launch_prompt ) ) fail( `Invalid last launch prompt` )
    if( patch.report_prompt !== undefined && patch.report_prompt !== null ) checked_chars( patch.report_prompt, MAX_REPORT_PROMPT_CHARACTERS, `Report prompt` )

    return patch

}

// ── Monitor requests ────────────────────────────────────────────────

/**
 * One message attachment: a fresh upload (`{ id, name }`), a file the host
 * already stores (`{ sha256, name }`), or a bare upload id (monitors without `files`).
 * @param {*} attachment - Request attachment
 * @returns {boolean}
 */
export const is_attachment = attachment => {
    if( typeof attachment === `string` ) return REQUEST_ID.test( attachment )
    if( !is_object( attachment ) || Object.keys( attachment ).length !== 2 ) return false
    const { id, sha256, name } = attachment
    if( typeof name !== `string` || !name.trim() || name.length > MAX_FILE_NAME_CHARACTERS || UNSAFE_INPUT_TEXT.test( name ) ) return false
    return typeof id === `string` ? REQUEST_ID.test( id ) : typeof sha256 === `string` && FILE_SHA256.test( sha256 )
}

/**
 * Validate a request body for one live launch. The caller still checks that
 * session_id, epoch and request_id match the claimed file name.
 * @param {Object} request - Parsed request
 * @returns {Object} The request
 */
export const validate_monitor_request = request => {

    const base = [ `protocol`, `session_id`, `epoch`, `request_id`, `kind` ]
    const kind = request?.kind
    if( !is_one_of( kind, MONITOR_KINDS ) ) fail( `Unsupported request kind` )

    const shapes = {
        text: [ [ ...base, `text` ], [ `created_at`, `user`, `attachments` ] ],
        action: [ [ ...base, `action` ], [ `created_at`, `user` ] ],
        keys: [ [ ...base, `keys` ], [ `created_at`, `user`, `expect` ] ],
        queue: [ [ ...base, ... QUEUE_OP_KEYS[ request.op ]?.[ 0 ] || [ `op` ]  ], [ `created_at`, `user` ] ],
        report: [ base, [ `created_at`, `user`, `question`, `context` ] ],
    }
    exact_keys( request, ...shapes[ kind ] )
    if( request.user !== undefined && !USER_ID.test( request.user ) ) fail( `Invalid user` )

    if( request.protocol !== PROTOCOL ) fail( `Unsupported protocol` )
    if( !is_identifier( request.session_id ) || !is_identifier( request.epoch ) ) fail( `Invalid session` )
    if( !REQUEST_ID.test( request.request_id ) ) fail( `Invalid request id` )
    if( request.created_at !== undefined && typeof request.created_at !== `string` ) fail( `Invalid creation time` )

    if( kind === `text` ) {
        checked_text( request.text )
        if( request.attachments !== undefined ) {
            const { attachments } = request
            if( !Array.isArray( attachments ) || attachments.length > MAX_ATTACHMENTS || !attachments.every( is_attachment ) ) fail( `Invalid attachments` )
        }
    }
    if( kind === `action` && !is_one_of( request.action, ACTIONS ) ) fail( `Unsupported action` )
    if( kind === `keys` ) {
        const { keys } = request
        if( !Array.isArray( keys ) || !keys.length || keys.length > MAX_KEYS || !keys.every( is_key ) ) fail( `Invalid keys` )
        if( request.expect !== undefined && !/^[0-9a-f]{8}$/.test( request.expect ) ) fail( `Invalid question fingerprint` )
    }
    if( kind === `queue` ) validate_queue_op( request )
    if( kind === `report` ) validate_report_fields( request )

    return request

}

// ── Subscriptions ───────────────────────────────────────────────────

const has_exactly = ( request, wanted, all ) => all.every( key => wanted.includes( key ) === ( request[ key ] !== undefined ) )
const is_account_name = name => typeof name === `string` && ACCOUNT_NAME.test( name )

const validate_subscription = request => {
    const { op, agent, name, names } = request
    if( !is_one_of( op, [ `order`, `pause`, `unpause`, `remove` ] ) ) fail( `Unsupported subscription operation` )
    if( !is_one_of( agent, SUBSCRIPTION_AGENTS ) ) fail( `Unsupported agent` )
    if( !has_exactly( request, op === `order` ? [ `names` ] : [ `name` ], [ `name`, `names` ] ) ) fail( `Invalid subscription operation` )
    if( op === `order` ? !Array.isArray( names ) || names.length > 100 || !names.every( is_account_name ) : !is_account_name( name ) ) fail( `Invalid subscription name` )
}

const SIGNIN_FIELDS = { start: [ `agent`, `name` ], code: [ `id`, `code` ], check: [ `id` ], cancel: [ `id` ] }

const validate_signin = request => {
    const { op, agent, name, id, code } = request
    if( !is_one_of( op, Object.keys( SIGNIN_FIELDS ) ) || !has_exactly( request, SIGNIN_FIELDS[ op ], [ `agent`, `name`, `id`, `code` ] ) ) fail( `Unsupported sign-in operation` )
    if( op === `start` && ( !is_one_of( agent, SUBSCRIPTION_AGENTS ) || !is_account_name( name ) || name.toLowerCase() === `default` ) ) fail( `Subscription names are 1-32 letters, digits, ".", "_" or "-"` )
    // Colleague grants name Claude subscriptions and agents in one list
    if( op === `start` && agent === `claude` && AGENTS.includes( name.toLowerCase() ) ) fail( `That is an agent's name; pick another for this subscription` )
    if( op !== `start` && !/^[a-f0-9]{16}$/.test( id ) ) fail( `Invalid sign-in` )
    // One line, no spaces: it is typed into the agent's own prompt
    if( op === `code` && ( typeof code !== `string` || !/^[\x21-\x7e]{1,4096}$/.test( code ) ) ) fail( `Invalid code` )
}

// ── Host requests ───────────────────────────────────────────────────

// `files` = attachments of the message a request carries (is_attachment objects). The host
// stores them on arrival and names them in the text (src/web_host/intake.js)
const HOST_SHAPES = {
    // `group` ties the threads of one multi-agent submit together (fleet `host_features` has `groups`)
    // An existing repo (`repo_key`), or a new project: folder `project` made under launch root `root`
    launch: [ [ `agent` ], [ `repo_key`, `project`, `root`, `mode`, ...LAUNCH_SWITCHES, `ports`, `env_exclude`, `mounts`, `name`, `account`, `dns`, `message`, `preset_id`, `group`, `model`, `effort`, `files` ] ],
    // Copies a live thread (history + files) into a new one with its own options
    fork: [ [ `babysit_id`, `epoch`, `agent` ], [ `mode`, `yolo`, `loop`, `docker`, `name`, `account`, `dns`, `message`, `model`, `effort`, `files` ] ],
    close: [ [ `babysit_id`, `epoch` ], [] ],
    // Mark (or unmark) a launch to close itself once its safe-to-close check is green
    close_when_safe: [ [ `babysit_id`, `on` ], [] ],
    resume: [ [ `thread_id` ], [] ],
    recover: [ [ `babysit_id` ], [] ],
    dismiss: [ [ `babysit_id` ], [] ],
    restart: [ [ `babysit_id`, `epoch` ], [ `force`, `mode`, ...RESTART_SWITCHES, `ports`, `env_exclude`, `mounts`, `account`, `dns`, `continue` ] ],
    freeze: [ [ `babysit_id`, `epoch` ], [ `unfreeze` ] ],
    archive: [ [ `babysit_id`, `epoch` ], [] ],
    wake: [ [ `thread_id` ], [ `text`, `wake_at`, `files` ] ],
    unarchive: [ [ `thread_id` ], [] ],
    rename: [ [ `thread_id`, `name` ], [] ],
    // With `group`: join that group. Without: leave the current one (the rest stay grouped)
    group: [ [ `thread_id` ], [ `group` ] ],
    account: [ [ `babysit_id`, `epoch`, `account` ], [] ],
    prefs: [ [ `patch` ], [] ],
    notify: [ [ `thread_id`, `level` ], [] ],
    ask: [ [ `ask_id`, `op` ], [ `text`, `deliver`, `files` ] ],
    queue: [ [ `thread_id`, `op` ], [ `item`, `item_id`, `to`, `resolution`, `at`, `files` ] ],
    artifact: [ [ `artifact_id`, `op` ], [ `payload`, `version`, `expiry`, `lock`, `keep_lock` ] ],
    public_link: [ [ `public_id`, `op` ], [ `lock` ] ],
    // The browser makes the colleague's token; only hashes travel
    user_accept: [ [ `invite_sha256`, `token_sha256` ], [] ],
    // Admin: create or edit a colleague (`profile.id` absent = create, which returns an invite).
    // Not `user`: that key is the requester the web stamps on every request
    user_save: [ [ `profile` ], [ `invite` ] ],
    user_disable: [ [ `id`, `disabled` ], [] ],
    // Admin: fetch a colleague's clone branch into the source as users/NAME/…
    merge_branch: [ [ `babysit_id` ], [] ],
    // Owner: flag (or unflag) a clone as ready to merge
    ready: [ [ `babysit_id`, `ready` ], [] ],
    // A pasted login (Claude setup-token) for the requester, or for the host when the admin sends `host: true`
    login_add: [ [ `name`, `token` ], [ `host` ] ],
    // Admin: `order` one agent's subscriptions (`names`, first = used first), or `pause`, `unpause` or `remove` one
    subscription: [ [ `op`, `agent` ], [ `name`, `names` ] ],
    // Admin: sign in to a new subscription. `start` answers with the link in the receipt's
    // `ref`; `code` hands back what the provider's page showed; `check` and `cancel` take the id
    signin: [ [ `op` ], [ `agent`, `name`, `id`, `code` ] ],
    // Admin: set a Babysit setting, or clear it (no `value`). The value is never published
    setting: [ [ `name` ], [ `value` ] ],
    // Admin: replace a bundled prompt, or go back to its default (no `value`); key `all` resets every one
    prompt: [ [ `key` ], [ `value` ] ],
    // Launch later: `launch` holds the fields every agent shares, `agents` one `{ agent, model?, effort? }`
    // each. `replaces` = Edit: that queued launch, with its place in line, gets this content;
    // `rev` is the version the edit was made from
    queue_launch: [ [ `when`, `launch`, `agents` ], [ `replaces`, `rev`, `files` ] ],
    // A queued launch, as of version `rev`: `run` it now (also: retry a failed one) or `remove` it
    queued_launch: [ [ `id`, `op`, `rev` ], [] ],
    // A repo's open pull requests, answered in the receipt's `ref.pulls`
    pulls: [ [ `repo_key` ], [] ],
    // Admin: how a repo's default branch compares to its remote, in the receipt's `ref`;
    // `pull: true` fast-forwards it first when that is clean
    repo_sync: [ [ `repo_key` ], [ `pull` ] ],
    // A recording and the requests to run with its transcript: one per agent on a group
    // launch, else one. `clip` is `{ id, upload, seconds }`, `upload` its spool id.
    // `files` go with every one of them
    voice: [ [ `clip`, `sends` ], [ `files` ] ],
    // Transcribe a failed one again, or delete a recording
    voice_clip: [ [ `id`, `op` ], [] ],
    // Admin: download the speech model and turn voice messages on
    voice_setup: [ [], [] ],
    // Admin: run `babysit update` on the host; fleet `update` says how it goes
    update: [ [], [] ],
    // Count usage again at newly fetched prices; `done` once `/api/usage-stats` has it
    count_usage: [ [], [] ],
    // Look at what fills the disk; `/api/disk-map` follows it
    measure_disk: [ [], [] ],
    // Admin: a project's logo. `ignore` the one shown (`logo`: the id the page shows, for what replaces it too), always the `letter`, `find` one in the
    // repository again, or `upload` one (`png`: base64); without a project, all of them `on` or `off`
    logo: [ [ `op` ], [ `repo_key`, `logo`, `png` ] ],
}

// For one project, and for all of them
const REPO_LOGO_OPS = [ `ignore`, `letter`, `find`, `upload` ]
const LOGO_OPS = [ ...REPO_LOGO_OPS, `on`, `off` ]
/** An uploaded logo travels in its request, which the web server takes up to 30,000 bytes of. */
export const MAX_LOGO_CHARACTERS = 28_000
// Base64 of a PNG: its first bytes are always these
const LOGO_PNG = /^iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/

const validate_logo = ( { op, repo_key, logo, png } ) => {
    if( !is_one_of( op, LOGO_OPS ) ) fail( `Unsupported logo operation` )
    if( REPO_LOGO_OPS.includes( op ) !== ( repo_key !== undefined ) ) fail( `Invalid repo key` )
    const is_id = typeof logo === `string` && /^[a-f0-9]{12}$/.test( logo )
    if( logo === undefined ? op === `ignore` : !is_id || !REPO_LOGO_OPS.includes( op ) ) fail( `Invalid logo` )
    const is_png = typeof png === `string` && png.length <= MAX_LOGO_CHARACTERS && LOGO_PNG.test( png )
    if( op === `upload` ? !is_png : png !== undefined ) fail( `Invalid logo image` )
}

const is_lock = value => typeof value === `string` && LINK_LOCK.test( value )

/**
 * Artifact ops from the web. Only a person's write session reaches these:
 * agents have no path to `requests/` (see .notes/PAGES_RESEARCH.md).
 *   submit    — the page's saved answers, frozen by the viewer (JSON object)
 *   delete    — remove the artifact and its files
 *   publicize — snapshot exactly `version` into a public link for `expiry`,
 *               behind a password when `lock` (its verifier) is given;
 *               `keep_lock`: only with the password of the link it replaces
 * @param {Object} request - Host request with kind `artifact`
 */
const validate_artifact_op = request => {

    const { artifact_id, op, payload, version, expiry, lock, keep_lock } = request
    if( !ARTIFACT_ID.test( artifact_id ) ) fail( `Invalid artifact id` )
    if( !is_one_of( op, ARTIFACT_OPS ) ) fail( `Unsupported artifact operation` )

    // Each op takes exactly its own fields
    const allowed = { submit: [ `payload` ], delete: [], publicize: [ `version`, `expiry` ] }[ op ]
    for( const key of [ `payload`, `version`, `expiry` ] ) {
        const given = request[ key ] !== undefined
        if( given !== allowed.includes( key ) ) fail( given ? `Unexpected ${ key }` : `Missing ${ key }` )
    }

    if( op === `submit` ) {
        if( !is_object( payload ) ) fail( `Answers must be an object` )
        if( new TextEncoder().encode( JSON.stringify( payload ) ).length > MAX_ARTIFACT_ANSWER_BYTES ) fail( `Answers are too large` )
    }
    if( op === `publicize` ) {
        if( typeof version !== `string` || !ARTIFACT_VERSION.test( version ) ) fail( `Invalid artifact version` )
        if( !Object.hasOwn( PUBLIC_EXPIRY_MS, expiry ) ) fail( `Unsupported expiry` )
    }
    if( lock !== undefined && ( op !== `publicize` || !is_lock( lock ) ) ) fail( `Invalid link password` )
    if( keep_lock !== undefined && ( op !== `publicize` || keep_lock !== true || lock !== undefined ) ) fail( `Invalid link password` )

}

/**
 * Values shared by launch and restart: mode, account, DNS, ports, env exclusions, mounts.
 * @param {Object} request - Host request
 */
const checked_launch_options = request => {
    if( request.mode !== undefined && !is_one_of( request.mode, MODES ) ) fail( `Unsupported mode` )
    if( request.account !== undefined ) checked_name( request.account, `Account` )
    if( request.dns !== undefined && !is_one_of( request.dns, DNS ) ) fail( `Unsupported DNS preset` )
    const { ports, env_exclude, mounts } = request
    const in_range = port => port.split( `:` ).every( part => +part >= 1 && +part <= 65_535 )
    if( ports !== undefined && ( !Array.isArray( ports ) || ports.length > 32 || !ports.every( port => typeof port === `string` && PORT.test( port ) && in_range( port ) ) ) ) fail( `Invalid ports` )
    // Docker binds each host port once: a second mapping would fail after the close
    const host_ports = ( ports || [] ).map( port => Number( port.split( `:` )[ 0 ] ) )
    if( new Set( host_ports ).size !== host_ports.length ) fail( `Duplicate host port` )
    if( env_exclude !== undefined && ( !Array.isArray( env_exclude ) || env_exclude.length > 256 || !env_exclude.every( key => typeof key === `string` && ENV_NAME.test( key ) ) ) ) fail( `Invalid env exclusions` )
    if( mounts !== undefined && ( !Array.isArray( mounts ) || mounts.length > MAX_MOUNTS || new Set( mounts ).size !== mounts.length || !mounts.every( name => typeof name === `string` && MOUNT_NAME.test( name ) ) ) ) fail( `Invalid mounts` )
}

/**
 * A launch names exactly one place: a known repo, or a new project under a root.
 * The dispatcher still checks `root` against its own roots and that the folder is new.
 * @param {Object} request - Host request with kind `launch`
 */
const checked_launch_target = ( { repo_key, project, root, preset_id, clone } ) => {
    const fresh = project !== undefined || root !== undefined
    if( fresh === ( repo_key !== undefined ) ) fail( `Launch needs a repository or a new project` )
    if( !fresh ) return
    if( typeof project !== `string` || !PROJECT_NAME.test( project ) ) fail( `Project names use letters, digits, dot, dash and underscore` )
    if( typeof root !== `string` || !root.startsWith( `/` ) || root.length > 4096 ) fail( `Invalid launch root` )
    // An empty repo has no presets, and nothing to clone
    if( preset_id !== undefined ) fail( `A new project has no presets` )
    if( clone ) fail( `A new project cannot be cloned` )
}

// One to MAX_WAIT_FOR distinct values. An empty list never means "all": it is refused
const is_wait_list = ( value, valid ) => Array.isArray( value ) && value.length > 0 && value.length <= MAX_WAIT_FOR
    && new Set( value ).size === value.length && value.every( valid )

/**
 * What a queued launch waits for. Four shapes, each with exactly its own keys:
 *   { kind: `all_closed`, scope }                  every thread in its repo, or anywhere, closed (idle is open)
 *   { kind: `threads`, thread_ids?, entry_ids? }   these threads and queued launches closed
 *   { kind: `pulls`, numbers }                     these pull requests closed; null = every one
 *   { kind: `at`, at }                             a moment
 * @param {Object} when - Condition
 */
export const validate_launch_when = when => {

    if( !is_object( when ) || !is_one_of( when.kind, LAUNCH_WHEN ) ) fail( `Unsupported launch condition` )
    const [ required, optional ] = {
        all_closed: [ [ `scope` ], [] ],
        threads: [ [], [ `thread_ids`, `entry_ids` ] ],
        pulls: [ [ `numbers` ], [] ],
        at: [ [ `at` ], [] ],
    }[ when.kind ]
    exact_keys( when, [ `kind`, ...required ], optional, `launch condition` )

    if( when.kind === `all_closed` && !is_one_of( when.scope, LAUNCH_SCOPES ) ) fail( `Unsupported thread scope` )
    if( when.kind === `threads` ) {
        const { thread_ids, entry_ids } = when
        if( thread_ids === undefined && entry_ids === undefined ) fail( `Pick a thread to wait for` )
        for( const ids of [ thread_ids, entry_ids ] ) if( ids !== undefined && !is_wait_list( ids, is_identifier ) ) fail( `Invalid threads to wait for` )
        if( ( thread_ids?.length || 0 ) + ( entry_ids?.length || 0 ) > MAX_WAIT_FOR ) fail( `Too many threads to wait for` )
    }
    if( when.kind === `pulls` && when.numbers !== null && !is_wait_list( when.numbers, number => Number.isSafeInteger( number ) && number > 0 ) ) fail( `Invalid pull requests to wait for` )
    if( when.kind === `at` ) checked_time( when.at )

}

/**
 * The ordinary launch requests a queued launch stands for, one per agent.
 * @param {Object} entry - `{ launch, agents }`
 * @returns {Object[]} Launch fields without request id
 */
export const queued_requests = ( { launch, agents } ) => agents.map( ( { agent, model, effort } ) => ( { ...launch, agent, ...model && { model }, ...effort && { effort } } ) )

const validate_queue_launch = request => {
    const { when, launch, agents, replaces, rev } = request
    validate_launch_when( when )
    if( replaces !== undefined && !is_identifier( replaces ) ) fail( `Invalid queued launch` )
    if( replaces === undefined ? rev !== undefined : !Number.isSafeInteger( rev ) ) fail( `An edit names the version it was made from` )
    if( !is_object( launch ) || [ `agent`, `model`, `effort`, `user`, `request_id`, `protocol`, `kind`, `created_at`, `files` ].some( key => key in launch ) ) fail( `Invalid launch` )
    if( !Array.isArray( agents ) || !agents.length || agents.length > MAX_QUEUED_AGENTS ) fail( `A queued launch starts one to ${ MAX_QUEUED_AGENTS } agents` )
    for( const agent of agents ) exact_keys( agent, [ `agent` ], [ `model`, `effort` ], `agent` )
    // Each agent must be a launch this host would take right now
    for( const fields of queued_requests( request ) ) validate_host_request( { protocol: PROTOCOL, request_id: request.request_id, kind: `launch`, ...fields } )
    // Fixed host ports bind once: a second container on the same port would fail to start
    if( agents.length > 1 && launch.ports?.length ) fail( `Several agents cannot share ports` )
    // Threads of one submit belong together, as on a direct launch
    if( agents.length > 1 && !launch.group ) fail( `Several agents launch as one group` )
}

const validate_voice = ( { clip, sends } ) => {
    if( !is_object( clip ) ) fail( `Invalid recording` )
    exact_keys( clip, [ `id`, `upload`, `seconds` ], [], `recording` )
    if( typeof clip.id !== `string` || !VOICE_ID.test( clip.id ) || typeof clip.upload !== `string` || !REQUEST_ID.test( clip.upload ) ) fail( `Invalid recording` )
    if( !Number.isInteger( clip.seconds ) || clip.seconds < 0 || clip.seconds > VOICE_MAX_SECONDS ) fail( `A recording is at most ${ VOICE_MAX_SECONDS / 60 } minutes` )
    if( !Array.isArray( sends ) || !sends.length || sends.length > MAX_QUEUED_AGENTS ) fail( `A recording goes with one to ${ MAX_QUEUED_AGENTS } requests` )
    for( const send of sends ) {
        // The wrapper names the person and the files; a request inside must not name others
        if( !VOICE_KINDS.includes( send?.kind ) || send.user !== undefined || send.files !== undefined ) fail( `A recording cannot go with that` )
        validate_host_request( send )
        if( message_text( send )?.match( VOICE_MARK )?.[ 1 ] !== clip.id ) fail( `The message does not name its recording` )
        // The mark grows once transcribed
        checked_text( message_text( send ), { max_bytes: MAX_TEXT_BYTES - 64 } )
    }
}

// Files go with words, into a container
const validate_files = request => {
    const { files, kind, sends } = request
    if( !Array.isArray( files ) || !files.length || files.length > MAX_ATTACHMENTS || !files.every( file => is_object( file ) && is_attachment( file ) ) ) fail( `Invalid files` )
    for( const send of kind === `voice` ? sends : [ request ] ) {
        if( message_text( send ) === undefined || send.kind === `queue` && send.op !== `add` ) fail( `Files need a message to go with` )
        if( send.host || send.launch?.host ) fail( `A thread on the host runtime cannot take files` )
    }
}

/**
 * Validate a dispatcher request body.
 * @param {Object} request - Parsed request
 * @returns {Object} The request
 */
export const validate_host_request = request => {

    const kind = request?.kind
    if( !is_one_of( kind, HOST_KINDS ) ) fail( `Unsupported request kind` )

    const [ required, optional ] = HOST_SHAPES[ kind ]
    exact_keys( request, [ `protocol`, `request_id`, `kind`, ...required ], [ `created_at`, `user`, ...optional ] )

    if( request.protocol !== PROTOCOL ) fail( `Unsupported protocol` )
    if( !REQUEST_ID.test( request.request_id ) ) fail( `Invalid request id` )
    if( request.user !== undefined && !USER_ID.test( request.user ) ) fail( `Invalid user` )
    if( request.created_at !== undefined && typeof request.created_at !== `string` ) fail( `Invalid creation time` )

    for( const key of [ `babysit_id`, `epoch`, `thread_id`, `repo_key`, `preset_id`, `ask_id`, `group` ] ) {
        if( request[ key ] !== undefined && !is_identifier( request[ key ] ) ) fail( `Invalid ${ key.replace( `_`, ` ` ) }` )
    }
    for( const key of [ ...LAUNCH_SWITCHES, `force`, `unfreeze`, `continue`, `pull` ] ) {
        if( request[ key ] !== undefined && typeof request[ key ] !== `boolean` ) fail( `Invalid ${ key.replaceAll( `_`, ` ` ) }` )
    }
    // A fork takes only mode/account/dns of these (its shape has no ports or env)
    if( kind === `launch` || kind === `restart` || kind === `fork` ) checked_launch_options( request )

    if( kind === `launch` || kind === `fork` ) {
        if( !is_one_of( request.agent, AGENTS ) ) fail( `Unsupported agent` )
        if( request.clone && request.mode && request.mode !== `regular` ) fail( `Clone needs regular mode` )
        if( request.model !== undefined && ( typeof request.model !== `string` || !LAUNCH_SETTING.test( request.model ) ) ) fail( `Invalid model` )
        if( request.effort !== undefined && !is_one_of( request.effort, EFFORTS[ request.agent ] || [] ) ) fail( `Unsupported effort for ${ request.agent }` )
        if( request.name !== undefined ) checked_name( request.name )
        if( request.message !== undefined ) checked_text( request.message )
    }
    if( kind === `launch` ) checked_launch_target( request )
    if( kind === `queue_launch` ) validate_queue_launch( request )
    if( kind === `queued_launch` && ( !is_identifier( request.id ) || !is_one_of( request.op, QUEUED_LAUNCH_OPS ) || !Number.isSafeInteger( request.rev ) ) ) fail( `Unsupported queued launch operation` )
    // Sandbox mounts no conversation storage: the resumed agent would start blank
    if( kind === `restart` && request.mode === `sandbox` ) fail( `Sandbox has no conversation storage; a restart would lose the conversation` )
    if( kind === `wake` ) {
        if( request.text !== undefined ) checked_text( request.text, { what: `Message` } )
        // null clears a scheduled wake; a time sets one
        if( request.wake_at !== undefined && request.wake_at !== null ) checked_time( request.wake_at )
    }
    if( kind === `rename` ) checked_name( request.name )
    if( kind === `account` ) checked_name( request.account, `Account` )
    if( kind === `prefs` ) validate_prefs_patch( request.patch )
    if( kind === `notify` && !is_one_of( request.level, NOTIFY_LEVELS ) ) fail( `Unsupported notify level` )
    if( kind === `ask` ) {
        if( !is_one_of( request.op, ASK_OPS ) ) fail( `Unsupported ask operation` )
        if( request.op === `respond` ) checked_text( request.text, { max_bytes: MAX_TEXT_BYTES, what: `Answer` } )
        if( request.op === `dismiss` && request.text !== undefined ) fail( `Dismiss takes no text` )
        if( request.deliver !== undefined && !is_one_of( request.deliver, DELIVER ) ) fail( `Unsupported delivery` )
    }
    if( kind === `queue` ) {
        const [ op_required, op_optional ] = QUEUE_OP_KEYS[ request.op ] || fail( `Unsupported queue operation` )
        const op_body = Object.fromEntries( Object.entries( request ).filter( ( [ key ] ) => [ ...op_required, ...op_optional ].includes( key ) ) )
        exact_keys( op_body, op_required, op_optional, `queue operation` )
        validate_queue_op( request )
    }
    if( kind === `artifact` ) validate_artifact_op( request )
    if( kind === `public_link` ) {
        if( !ARTIFACT_ID.test( request.public_id ) ) fail( `Invalid public link id` )
        if( !is_one_of( request.op, PUBLIC_LINK_OPS ) ) fail( `Unsupported public link operation` )
        const wanted = request.op === `protect`
        if( wanted ? !is_lock( request.lock ) : request.lock !== undefined ) fail( `Invalid link password` )
    }
    if( kind === `user_accept` && ( !SHA256_HEX.test( request.invite_sha256 ) || !SHA256_HEX.test( request.token_sha256 ) ) ) fail( `Invalid invite` )
    if( kind === `user_save` ) {
        if( !is_object( request.profile ) ) fail( `Invalid user profile` )
        if( request.invite !== undefined && typeof request.invite !== `boolean` ) fail( `Invalid invite flag` )
    }
    if( kind === `user_disable` && ( !USER_ID.test( request.id ) || request.id === `admin` || typeof request.disabled !== `boolean` ) ) fail( `Invalid user` )
    if( kind === `voice` ) validate_voice( request )
    if( request.files !== undefined ) validate_files( request )
    if( kind === `voice_clip` && ( typeof request.id !== `string` || !VOICE_ID.test( request.id ) || !is_one_of( request.op, VOICE_CLIP_OPS ) ) ) fail( `Unsupported recording operation` )
    if( kind === `logo` ) validate_logo( request )
    if( kind === `ready` && typeof request.ready !== `boolean` ) fail( `Invalid ready flag` )
    if( kind === `close_when_safe` && typeof request.on !== `boolean` ) fail( `Invalid close when safe flag` )
    if( kind === `login_add` ) {
        checked_name( request.name, `Login` )
        if( typeof request.token !== `string` || !request.token || request.token.length > 4_096 || UNSAFE_INPUT_TEXT.test( request.token ) ) fail( `Invalid login token` )
        if( request.host !== undefined && typeof request.host !== `boolean` ) fail( `Invalid host flag` )
    }
    if( kind === `subscription` ) validate_subscription( request )
    if( kind === `signin` ) validate_signin( request )
    if( kind === `prompt` ) {
        if( !is_one_of( request.key, [ ...PROMPT_KEYS, `all` ] ) ) fail( `Unknown prompt` )
        if( request.value !== undefined && ( request.key === `all` || !valid_prompt_override( request.value ) ) ) fail( `Invalid prompt text` )
    }
    if( kind === `setting` ) {
        if( !is_one_of( request.name, SETTING_NAMES ) ) fail( `Unknown setting` )
        const { value } = request
        if( value !== undefined && ( typeof value !== `string` || !value || value.length > 4_096 || value.trim() !== value || /[\u0000-\u001f\u007f]/.test( value ) ) ) fail( `Invalid setting value` )
    }

    return request

}

// ── Questions ───────────────────────────────────────────────────────

const clip = ( value, max ) => typeof value === `string` ? value.slice( 0, max ) : ``

// The keys a card button may press: a digit, or a few named keys (Enter after a
// preview pick, Escape to dismiss, Tab/→ to the next question). Anything else
// falls back: an option to its digit, a present but unusable `next` to none.
const ANSWER_KEY = /^(?:[1-9]|enter|esc|tab|left|right)$/
const answer_keys = ( value, fallback ) => Array.isArray( value ) && value.length > 0 && value.length <= 4 && value.every( key => typeof key === `string` && ANSWER_KEY.test( key ) ) ? [ ...value ] : fallback

/**
 * A numbered-choice dialog the monitor read off the pane, or null. Both the
 * web server and the client normalize through this. `fingerprint` is the
 * host's hash of the full dialog; answers send it back as `expect`.
 * @param {*} raw - Published `question`
 * @returns {Object|null}
 */
export const normalize_question = raw => {
    if( !raw || typeof raw !== `object` || !Array.isArray( raw.options ) ) return null
    const options = raw.options.slice( 0, 9 ).filter( option => option && typeof option === `object` ).map( ( option, index ) => ( {
        key: String( index + 1 ),
        label: clip( option.label, 160 ),
        description: clip( option.description, 300 ),
        cursor: option.cursor === true,
        checked: typeof option.checked === `boolean` ? option.checked : null,
        free_text: option.free_text === true,
        recommended: option.recommended === true,
        // Older monitors publish no keys: every option was its digit
        keys: answer_keys( option.keys, [ String( index + 1 ) ] ),
    } ) )
    if( options.length < 2 ) return null
    return {
        text: clip( raw.text, 300 ),
        context: Array.isArray( raw.context ) ? raw.context.slice( 0, 8 ).map( line => clip( line, 200 ) ) : [],
        truncated: raw.truncated === true,
        options,
        multi: raw.multi === true,
        review: raw.review === true,
        // A focused text field takes digits as text: answer in the terminal
        editing: raw.editing === true,
        preview: raw.preview === true,
        // How a multi-select moves on (Claude →, OpenCode Tab). `[]`: the monitor
        // knows no key (Codex). null only when absent: an older monitor
        next: raw.next == null ? null : answer_keys( raw.next, [] ),
        fingerprint: typeof raw.fingerprint === `string` && /^[0-9a-f]{8}$/.test( raw.fingerprint ) ? raw.fingerprint : null,
        tabs: Array.isArray( raw.tabs ) ? raw.tabs.slice( 0, 8 ).filter( tab => tab && typeof tab === `object` ).map( tab => ( { label: clip( tab.label, 40 ), done: tab.done === true, submit: tab.submit === true } ) ) : [],
    }
}

// ── File names ──────────────────────────────────────────────────────

export const HOST_REQUEST_FILE = /^host--([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/
export const MONITOR_REQUEST_FILE = /^([A-Za-z0-9][A-Za-z0-9-]{0,127})--([A-Za-z0-9][A-Za-z0-9-]{0,127})--([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/
export const UPLOAD_FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(png|jpg|webp|gif|bin)$/

export const host_request_name = request_id => `host--${ request_id }.json`
export const monitor_request_name = ( session_id, epoch, request_id ) => `${ session_id }--${ epoch }--${ request_id }.json`
