import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { parse as parse_toml } from 'smol-toml'
import { expand_home_path } from '../credentials/paths.js'
import { LAUNCH_SETTING } from '../web_bridge/protocol.js'
import { get_host_codex_home } from './codex.js'

// Codex's cache is ~0.7 MB (instructions per model); anything far bigger is not it
const MAX_CACHE_BYTES = 8 * 1024 ** 2
const MAX_MODELS = 64

/**
 * Codex's own model catalog in its priority order (newest frontier first), as
 * its model picker lists it.
 *
 * Codex fetches the catalog from OpenAI when it starts and caches it in
 * `$CODEX_HOME/models_cache.json`. Only the host's cache is read: it is the
 * user's own file, refreshed by every Codex run on the host (`--host`
 * sessions, the user's own). Container caches die with their container.
 * @param {Object} [options]
 * @param {string} [options.path] - Cache file (tests)
 * @returns {string[]} Slugs Codex lists; [] without a usable cache
 */
export const codex_models = ( { path = host_cache_path() } = {} ) => {

    let stat
    try {
        stat = statSync( path )
    } catch {
        return []
    }
    if( !stat.isFile() || stat.size > MAX_CACHE_BYTES ) return []

    // Re-parse only when Codex rewrote the file (it swaps in a new inode).
    // A failed read is not remembered: a half-written file gets another try.
    const key = `${ path }:${ stat.ino }:${ stat.mtimeMs }:${ stat.size }`
    if( memo.key === key ) return memo.value
    const value = parse_cache( path )
    if( value ) memo = { key, value }
    return value || []

}

let memo = { key: null, value: [] }

const host_cache_path = () => join( expand_home_path( get_host_codex_home() ), `models_cache.json` )
const host_config_path = () => join( expand_home_path( get_host_codex_home() ), `config.toml` )

/**
 * The model a Babysit Codex launch without `--model` runs: the host
 * `config.toml` `model` (containers get a copy), else Codex's own default,
 * the catalog's priority-1 model. Lets pickers name "default" (`gpt-6.3-astra`).
 * @param {Object} [options]
 * @param {string} [options.config] - config.toml path (tests)
 * @param {string} [options.path] - Cache file (tests)
 * @returns {string|null} Slug; null when neither file says
 */
export const codex_default_model = ( { config = host_config_path(), path } = {} ) => {

    // An unreadable or invalid config is the launch's problem to report, not ours
    let pinned = null
    try {
        if( statSync( config ).size <= MAX_CACHE_BYTES ) ( { model: pinned } = parse_toml( readFileSync( config, `utf8` ) ) )
    } catch {
        pinned = null
    }
    if( typeof pinned === `string` && LAUNCH_SETTING.test( pinned ) ) return pinned

    return codex_models( path ? { path } : undefined )[ 0 ] || null

}

/** Listed, launchable slugs from one cache file, deduplicated and capped; null when unreadable. */
const parse_cache = path => {

    let models
    try {
        ( { models } = JSON.parse( readFileSync( path, `utf8` ) ) )
    } catch {
        return null
    }
    if( !Array.isArray( models ) ) return null

    // Hidden entries are internal (review, reserve) or retiring
    const rank = model => Number.isFinite( model.priority ) ? model.priority : Number.MAX_SAFE_INTEGER
    const slugs = models
        .filter( model => model?.visibility === `list` && typeof model.slug === `string` && LAUNCH_SETTING.test( model.slug ) )
        .sort( ( a, b ) => rank( a ) - rank( b ) )
        .map( model => model.slug )

    return [ ...new Set( slugs ) ].slice( 0, MAX_MODELS )

}
