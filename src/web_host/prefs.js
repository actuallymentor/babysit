import { WEB_PREFS_PATH } from '../utils/paths.js'
import { NOTIFY_LEVELS, validate_prefs_patch } from '../web_bridge/protocol.js'
import { mutate_json_store, read_json_store } from './json_store.js'

/**
 * Web preferences, stored on the host so every device sees the same pins,
 * labels, view toggles and notification levels.
 */

export const default_prefs = () => ( {
    pins: [],
    labels: {},
    label_colors: {},
    view: { sort: `recent`, group_repo: true, density: `comfortable`, rail: false, board: false, where_rail: true, include_loops: false, include_quiet: false },
    notify: {},
    last_active_at: null,
    brief_seen_at: null,
} )

/**
 * @param {Object} [options]
 * @param {string} [options.path=WEB_PREFS_PATH] - Store file
 * @returns {Object} Preferences with defaults filled in
 */
export const read_prefs = ( { path = WEB_PREFS_PATH } = {} ) => {
    const stored = read_json_store( path, default_prefs )
    const defaults = default_prefs()
    return { ...defaults, ...stored, view: { ...defaults.view, ...stored.view } }
}

/**
 * Apply a validated patch: each top-level key replaces, `view` merges.
 * @param {Object} patch - See protocol.validate_prefs_patch
 * @param {Object} [options]
 * @param {string} [options.path=WEB_PREFS_PATH] - Store file
 * @returns {Object} Written preferences
 */
export const patch_prefs = ( patch, { path = WEB_PREFS_PATH } = {} ) => {
    validate_prefs_patch( patch )
    return mutate_json_store( path, prefs => {
        const { view, ...rest } = patch
        Object.assign( prefs, rest )
        if( view ) prefs.view = { ...prefs.view, ...view }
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
    return mutate_json_store( path, prefs => {
        prefs.notify = { ...prefs.notify, [ thread_id ]: level }
        return prefs
    }, { fallback: default_prefs } )
}
