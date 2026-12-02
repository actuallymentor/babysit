import { WEB_PREFS_PATH } from '../utils/paths.js'
import { MAX_NOTES, NOTIFY_LEVELS, validate_prefs_patch } from '../web_bridge/protocol.js'
import { mutate_json_store, read_json_store } from './json_store.js'

/**
 * Web preferences, stored on the host so every device sees the same pins,
 * labels, notes to self, view toggles and notification levels. Notes never
 * leave the host's web store: no session or container can read them.
 */

export const default_prefs = () => ( {
    pins: [],
    labels: {},
    label_colors: {},
    notes: {},
    view: { sort: `recent`, group_repo: true, density: `compact`, rail: false, board: false, where_rail: true, include_loops: false, include_quiet: false },
    notify: {},
    last_active_at: null,
    brief_seen_at: null,
} )

// Round 6 made compact the default. Every view patch spreads the whole view, so
// stores written earlier hold `comfortable` without anyone choosing it: reset
// once, then a deliberate switch back sticks. Host-only marker, never published.
const COMPACT_MARK = `compact_default_applied`

const migrate = prefs => {
    if( prefs[ COMPACT_MARK ] ) return prefs
    return { ...prefs, [ COMPACT_MARK ]: true, view: { ...prefs.view, density: `compact` } }
}

/**
 * @param {Object} [options]
 * @param {string} [options.path=WEB_PREFS_PATH] - Store file
 * @returns {Object} Preferences with defaults filled in
 */
export const read_prefs = ( { path = WEB_PREFS_PATH } = {} ) => {
    const stored = { ...migrate( read_json_store( path, default_prefs ) ) }
    delete stored[ COMPACT_MARK ]
    const defaults = default_prefs()
    return { ...defaults, ...stored, view: { ...defaults.view, ...stored.view } }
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
 * Apply a validated patch: each top-level key replaces, `view` and `notes` merge.
 * @param {Object} patch - See protocol.validate_prefs_patch
 * @param {Object} [options]
 * @param {string} [options.path=WEB_PREFS_PATH] - Store file
 * @returns {Object} Written preferences
 */
export const patch_prefs = ( patch, { path = WEB_PREFS_PATH } = {} ) => {
    validate_prefs_patch( patch )
    const written = mutate_json_store( path, stored => {
        const prefs = migrate( stored )
        const { view, notes, ...rest } = patch
        Object.assign( prefs, rest )
        if( view ) prefs.view = { ...prefs.view, ...view }
        if( notes ) prefs.notes = merge_notes( prefs.notes, notes )
        return prefs
    }, { fallback: default_prefs } )
    // The marker stays on disk only
    const published = { ...written }
    delete published[ COMPACT_MARK ]
    return published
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
    return mutate_json_store( path, prefs => {
        prefs.notify = { ...prefs.notify, [ thread_id ]: level }
        return prefs
    }, { fallback: default_prefs } )
}
