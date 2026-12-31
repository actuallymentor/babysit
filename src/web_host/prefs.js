import { WEB_PREFS_PATH } from '../utils/paths.js'
import { MAX_MUTED, MAX_NOTES, MAX_SNOOZES, NOTIFY_LEVELS, SECTION_SORTS, file_limits, muted_error, validate_prefs_patch } from '../web_bridge/protocol.js'
import { mutate_json_store, read_json_store } from './json_store.js'

/**
 * Web preferences, stored on the host so every device sees the same pins,
 * labels, notes to self, view toggles, notification levels, saved prompts and the status
 * report prompt. Notes never leave the host's web store. The report prompt
 * does: host monitors read it (read_report_prompt) and pass it to each
 * session's model, so it is visible inside session containers.
 */

/** Muted by default: loops that report nothing to do. The web has no default of its own. */
export const DEFAULT_MUTED = `idle`

/** The prompt menu of a new install. The first one is what the menu's one-tap button sends, so it changes nothing. */
export const DEFAULT_SAVED_PROMPTS = [
    { id: `default-remindme`, name: `remindme`, body: `I've been away from this thread for a while. Remind me what we were doing, what the current status is, and what is required to continue.` },
    { id: `default-safeclose`, name: `safeclose`, body: `Can I safely close this thread without losing any work? If so, run babysit exit. If not tell me what we would lose.` },
]

export const default_prefs = () => ( {
    pins: [],
    labels: {},
    label_colors: {},
    notes: {},
    view: { sort: `recent`, group_repo: true, rail: false, board: false, where_rail: true, include_loops: false, include_quiet: false, loop_countdown: true },
    sections: {},
    notify: {},
    // thread_id → { until (ISO, null = no end), at (ISO) }; past `until` = woken, kept until the thread is opened
    snooze: {},
    // Custom status report instructions; null = the default (protocol DEFAULT_REPORT_PROMPT)
    report_prompt: null,
    // The composer's prompt menu; deleting the defaults sticks (an empty list is stored)
    prompts: DEFAULT_SAVED_PROMPTS.map( prompt => ( { ...prompt } ) ),
    last_prompt: null,
    last_launch_prompt: null,
    // Agent replies hidden from the web timeline: plain text (whole reply) or /regex/flags
    muted: [ DEFAULT_MUTED ],
    // Uploaded files: largest upload (MB), days kept since last use, store size (GB)
    files: file_limits(),
} )

// Round 7 dropped the density switch (rows are always one line). Stores written
// earlier still hold `view.density` and the round 6 `compact_default_applied`
// marker; 2.39 dropped the brief with its `brief_seen_at` and `last_active_at`.
// Shed them all on every read and write so none is published again.
const LEGACY_KEYS = [ `compact_default_applied`, `brief_seen_at`, `last_active_at` ]

const shed_legacy = prefs => {
    const shed = { ...prefs, view: { ...prefs.view } }
    for( const key of LEGACY_KEYS ) delete shed[ key ]
    delete shed.view.density
    return shed
}

// Stored sections: plain objects under known ids only; anything else (hand edits, junk) is dropped
const is_plain = value => !!value && typeof value === `object` && !Array.isArray( value )
const known_sections = sections => is_plain( sections )
    ? Object.fromEntries( Object.entries( sections ).filter( ( [ id, section ] ) => Object.hasOwn( SECTION_SORTS, id ) && is_plain( section ) ) )
    : {}

// Stored muted patterns: usable ones, each once; a non-list (hand edits, junk) is the default.
// The host owns this field's shape, so a bad store never reaches a browser or blocks a save
const known_muted = muted => Array.isArray( muted )
    ? [ ...new Set( muted.filter( pattern => !muted_error( pattern ) ) ) ].slice( 0, MAX_MUTED )
    : [ DEFAULT_MUTED ]
// The furthest a snooze reaches; mirrors MAX_SNOOZE_MS in web/src/modules/snooze.js
const MAX_SNOOZE_MS = 366 * 24 * 3_600_000

// When a snooze ends (epoch ms): `until: null` never does, NaN is junk
const snooze_end = entry => entry?.until === null ? Infinity : Date.parse( entry?.until )

/**
 * Stored snoozes, cleaned: plain entries with a parseable (or null) `until` only. The
 * store never trusts itself (hand edits, older writers), so one bad entry
 * can't wedge every later snooze write.
 * @param {*} snooze - Stored value
 * @returns {Object} thread_id → { until, at }
 */
export const clean_snooze = snooze => is_plain( snooze )
    ? Object.fromEntries( Object.entries( snooze ).filter( ( [ , entry ] ) => is_plain( entry ) && !Number.isNaN( snooze_end( entry ) ) ) )
    : {}

/**
 * @param {Object} [options]
 * @param {string} [options.path=WEB_PREFS_PATH] - Store file
 * @returns {Object} Preferences with defaults filled in
 */
export const read_prefs = ( { path = WEB_PREFS_PATH } = {} ) => {
    const stored = shed_legacy( read_json_store( path, default_prefs ) )
    const defaults = default_prefs()
    return { ...defaults, ...stored, view: { ...defaults.view, ...stored.view }, sections: known_sections( stored.sections ), muted: known_muted( stored.muted ), snooze: clean_snooze( stored.snooze ), files: file_limits( stored.files ) }
}


/**
 * Custom status report instructions, or null for the default. A hand-edited
 * or corrupt store yields null, never `[object Object]` in a prompt.
 * @param {Object} [options]
 * @param {string} [options.path=WEB_PREFS_PATH] - Store file
 * @returns {string|null}
 */
export const read_report_prompt = ( { path = WEB_PREFS_PATH } = {} ) => {
    const { report_prompt } = read_json_store( path, default_prefs )
    return typeof report_prompt === `string` && report_prompt.trim() ? report_prompt : null
}

/**
 * Merge per-thread note changes: `null` or blank text deletes, text replaces.
 * The host stamps `at` (client clocks can't skew eviction). Past the cap the
 * oldest notes go first; notes written by this patch never do.
 * @param {Object} notes - Stored notes, thread_id → { text, at }
 * @param {Object} changes - thread_id → { text } | null
 * @param {number} [now=Date.now()] - Epoch ms for the stamp
 * @returns {Object} Merged notes
 */
export const merge_notes = ( notes = {}, changes = {}, now = Date.now() ) => {
    const merged = { ...notes }
    const at = new Date( now ).toISOString()
    for( const [ thread_id, note ] of Object.entries( changes ) ) {
        const text = note?.text?.trim()
        if( text ) merged[ thread_id ] = { text, at }
        else delete merged[ thread_id ]
    }
    const fresh = entry => entry[ 0 ] in changes && merged[ entry[ 0 ] ] ? 1 : 0
    const ranked = Object.entries( merged ).sort( ( first, second ) => fresh( second ) - fresh( first ) || Date.parse( second[ 1 ].at ) - Date.parse( first[ 1 ].at ) )
    return Object.fromEntries( ranked.slice( 0, MAX_NOTES ) )
}

/**
 * Merge per-thread snooze changes: `{ until }` sets (`until: null` = no end), `null` clears. The host
 * stamps `at` and clamps `until` to a year out. Past the cap, woken entries
 * go first (longest awake first), then the oldest snoozes; entries written by
 * this patch never do. Dropping an unseen woken reminder at 200 is accepted.
 * @param {Object} snooze - Stored, thread_id → { until, at }
 * @param {Object} changes - thread_id → { until } | null
 * @param {number} [now=Date.now()] - Epoch ms for the stamp
 * @returns {Object} Merged snoozes
 */
export const merge_snooze = ( snooze = {}, changes = {}, now = Date.now() ) => {
    const merged = clean_snooze( snooze )
    const at = new Date( now ).toISOString()
    for( const [ thread_id, entry ] of Object.entries( changes ) ) {
        const until = snooze_end( entry )
        if( until === Infinity ) merged[ thread_id ] = { until: null, at }
        else if( Number.isFinite( until ) ) merged[ thread_id ] = { until: new Date( Math.min( until, now + MAX_SNOOZE_MS ) ).toISOString(), at }
        else delete merged[ thread_id ]
    }
    // Lower keeps: this patch, then running snoozes (newest first), then woken ones (latest wake first)
    const keep = ( [ thread_id, entry ] ) => thread_id in changes ? [ 0, 0 ]
        : snooze_end( entry ) > now ? [ 1, -Date.parse( entry.at ) || 0 ]
            : [ 2, -Date.parse( entry.until ) ]
    const ranked = Object.entries( merged ).sort( ( first, second ) => {
        const [ tier_a, age_a ] = keep( first )
        const [ tier_b, age_b ] = keep( second )
        return tier_a - tier_b || age_a - age_b
    } )
    return Object.fromEntries( ranked.slice( 0, MAX_SNOOZES ) )
}

/**
 * Apply a validated patch: each top-level key replaces; `view`, `notes`, `snooze`, `files` and `sections` (per id) merge.
 * @param {Object} patch - See protocol.validate_prefs_patch
 * @param {Object} [options]
 * @param {string} [options.path=WEB_PREFS_PATH] - Store file
 * @returns {Object} Written preferences
 */
export const patch_prefs = ( patch, { path = WEB_PREFS_PATH } = {} ) => {
    validate_prefs_patch( patch )
    return mutate_json_store( path, stored => {
        const prefs = shed_legacy( stored )
        const { view, notes, sections, snooze, files, ...rest } = patch
        Object.assign( prefs, rest )

        // Older clients still send `density`: accepted by the validator, never stored
        if( view ) prefs.view = shed_legacy( { view: { ...prefs.view, ...view } } ).view
        // Per section, then per field: a device changing Loops never reverts another device's Archive
        if( sections ) {
            const stored_sections = known_sections( prefs.sections )
            prefs.sections = { ...stored_sections, ...Object.fromEntries( Object.entries( sections ).map( ( [ id, section ] ) => [ id, { ...stored_sections[ id ], ...section } ] ) ) }
        }
        if( notes ) prefs.notes = merge_notes( prefs.notes, notes )
        if( files ) prefs.files = file_limits( { ...prefs.files, ...files } )
        if( snooze ) prefs.snooze = merge_snooze( prefs.snooze, snooze )
        return prefs
    }, { fallback: default_prefs } )
}

/**
 * Set one thread's in-app notification level.
 * @param {string} thread_id - Thread
 * @param {string} level - One of NOTIFY_LEVELS
 * @param {Object} [options]
 * @param {string} [options.path=WEB_PREFS_PATH] - Store file
 * @returns {Object} Written preferences
 */
export const set_notify_level = ( thread_id, level, { path = WEB_PREFS_PATH } = {} ) => {
    if( !NOTIFY_LEVELS.includes( level ) ) throw new Error( `Unsupported notify level` )
    return mutate_json_store( path, stored => {
        const prefs = shed_legacy( stored )
        prefs.notify = { ...prefs.notify, [ thread_id ]: level }
        return prefs
    }, { fallback: default_prefs } )
}

/**
 * Drop one thread's snooze, if it has one: archiving shelves a thread, and a
 * snooze kept with it would only come back months later as a stale "Snooze
 * ended". Reads first, so hosts (and tests) without one never write the store.
 * @param {string} thread_id - Thread
 * @param {Object} [options]
 * @param {string} [options.path=WEB_PREFS_PATH] - Store file
 * @returns {boolean} Whether one was dropped
 */
export const drop_snooze = ( thread_id, { path = WEB_PREFS_PATH } = {} ) => {
    if( !clean_snooze( read_json_store( path, default_prefs ).snooze )[ thread_id ] ) return false
    patch_prefs( { snooze: { [ thread_id ]: null } }, { path } )
    return true
}
