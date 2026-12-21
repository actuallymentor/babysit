import { existsSync, mkdirSync, readFileSync } from 'fs'
import { dirname, join } from 'path'

import { write_private_json } from '../web_bridge/init.js'
import { log } from '../utils/log.js'
import { BABYSIT_DIR } from '../utils/paths.js'
import { build_private_tmpfile } from '../utils/tmpfile.js'

/**
 * Babysit settings the admin sets in Babysit Web: values Babysit itself
 * depends on, stored on the host (0600) and never published. Each one is an
 * environment variable:
 *
 *   host       — applied at CLI boot, after ~/.babysitrc (the web value wins)
 *   containers — a private upload the entrypoint installs at
 *                SETTINGS_CONTAINER_PATH (0600) and reads after the rc and its
 *                exclusions, so every session gets it, colleagues included
 *
 * Clearing a setting falls back to whatever ~/.babysitrc says.
 */

export const SETTINGS_PROTOCOL = 1
export const SETTINGS_CONTAINER_PATH = `/home/node/.babysit-settings.env`
// Uploaded here, then installed as the agent user (src/docker/assets/entrypoint.sh)
export const SETTINGS_BOOTSTRAP_PATH = `/tmp/.babysit-settings.env`
// Host staging prefix: the stale-credential sweep knows it (src/credentials/index.js)
export const SETTINGS_TMP_TAG = [ `settings`, `env` ]

/** Every setting the web may set, by variable name. */
export const SETTINGS = Object.freeze( {
    ARTIFICIAL_ANALYSIS_API_KEY: {
        label: `Artificial Analysis API key`,
        hint: `Benchmarks for babysit model (free key at artificialanalysis.ai)`,
        secret: true,
    },
} )

// One line of an env file: no newline or control character can split it.
// The web protocol checks the same rule (src/web_bridge/protocol.js `setting`)
const VALUE = /^[^\u0000-\u001f\u007f]{1,4096}$/

export const settings_path = () => join( BABYSIT_DIR, `settings.json` )

/**
 * Whether a value may be stored.
 * @param {*} value - Candidate
 * @returns {boolean}
 */
export const valid_setting_value = value => typeof value === `string` && VALUE.test( value ) && value.trim() === value

// Every stored entry, known or not (a newer Babysit may have written more).
// A file that is there but not a settings object throws, with a fixed message:
// a parser's excerpt could quote the key into a receipt
const read_raw = path => {

    if( !existsSync( path ) ) return {}
    let values
    try {
        ( { values } = JSON.parse( readFileSync( path, `utf8` ) ) )
    } catch {
        values = null
    }
    if( !values || typeof values !== `object` || Array.isArray( values ) ) throw new Error( `Unreadable Babysit settings file ${ path }; fix or remove it` )
    return values

}

/**
 * The stored settings, known names only. A missing or broken file means none.
 * @param {Object} [options] - `{ path }`
 * @returns {Object} `{ NAME: value }`
 */
export const read_settings = ( { path = settings_path() } = {} ) => {

    let values = {}
    try {
        values = read_raw( path )
    } catch ( error ) {
        log.warn( error.message )
    }
    return Object.fromEntries( Object.entries( values ).filter( ( [ name, value ] ) => Object.hasOwn( SETTINGS, name ) && valid_setting_value( value ) ) )

}

/**
 * Set or clear one setting. Entries this version does not know are kept, and
 * a file that cannot be parsed is refused rather than overwritten.
 * @param {string} name - A SETTINGS key
 * @param {string|null} value - New value; null or empty clears it
 * @param {Object} [options] - `{ path }`
 * @returns {Object} The stored settings
 */
export const write_setting = ( name, value, { path = settings_path() } = {} ) => {

    if( !Object.hasOwn( SETTINGS, name ) ) throw new Error( `Unknown setting ${ name }` )
    const clear = value === null || value === undefined || value === ``
    if( !clear && !valid_setting_value( value ) ) throw new Error( `Invalid value for ${ SETTINGS[ name ].label }` )

    const values = read_raw( path )
    if( clear ) delete values[ name ]
    else values[ name ] = value

    if( !existsSync( dirname( path ) ) ) mkdirSync( dirname( path ), { recursive: true, mode: 0o700 } )
    write_private_json( path, { protocol: SETTINGS_PROTOCOL, values } )
    return read_settings( { path } )

}

// Per environment: the value each name had before a web setting replaced it, so a clear restores it
const replaced = new WeakMap()
const replaced_in = env => {
    if( !replaced.has( env ) ) replaced.set( env, new Map() )
    return replaced.get( env )
}

/**
 * Put the stored settings into an environment, over the rc's values. Names
 * cleared since the last call get their earlier value back, so a long-lived
 * dispatcher hands fresh values to the children it spawns.
 * @param {Object} [env=process.env] - Environment to change
 * @param {Object} [options] - `{ path }`
 * @returns {Object} The settings applied
 */
export const apply_settings = ( env = process.env, options = {} ) => {

    const values = read_settings( options )
    const before = replaced_in( env )

    for( const name of Object.keys( SETTINGS ) ) {
        if( values[ name ] ) {
            if( !before.has( name ) ) before.set( name, env[ name ] )
            env[ name ] = values[ name ]
        } else if( before.has( name ) ) {
            const earlier = before.get( name )
            if( earlier === undefined ) delete env[ name ]
            else env[ name ] = earlier
            before.delete( name )
        }
    }

    return values

}

/**
 * What the web may know: which settings exist and whether each is set. Never a value.
 * @param {Object} [options] - `{ path, env }`; `env` tells whether the host has one of its own
 * @returns {Object[]} `[ { name, label, hint, set, on_host } ]`
 */
export const published_settings = ( { env = process.env, ...options } = {} ) => {

    const values = read_settings( options )
    // The host's own value: what the env held before a web value replaced it
    const before = replaced_in( env )
    const own = name => before.has( name ) ? before.get( name ) : env[ name ]

    return Object.entries( SETTINGS ).map( ( [ name, { label, hint } ] ) => ( {
        name, label, hint,
        set: Boolean( values[ name ] ),
        // From ~/.babysitrc or the environment the host was started with
        on_host: Boolean( own( name )?.trim() ),
    } ) )

}

// Inside a session there is no host store: a nested launch passes on what its own container got
const inherited_settings = ( path = SETTINGS_CONTAINER_PATH ) => {
    if( !existsSync( path ) ) return {}
    try {
        const lines = readFileSync( path, `utf8` ).split( `\n` ).map( line => line.split( /=(.*)/s ) )
        return Object.fromEntries( lines.filter( ( [ name, value ] ) => Object.hasOwn( SETTINGS, name ) && valid_setting_value( value ) ) )
    } catch {
        return {}
    }
}

/**
 * The container's copy: one `NAME=value` line per stored setting, uploaded
 * with the other private files (never a bind mount or Docker metadata).
 * @param {Object} [options] - `{ path, inherited_path }`
 * @returns {Object[]} One `copy` mount, or none when nothing is set
 */
export const settings_mounts = ( { inherited_path, path = settings_path() } = {} ) => {

    // No host store at all (inside a session): pass on what this container got. A cleared one stays cleared
    const values = existsSync( path ) ? read_settings( { path } ) : inherited_settings( inherited_path )
    const lines = Object.entries( values ).map( ( [ name, value ] ) => `${ name }=${ value }` )
    if( !lines.length ) return []

    const copy = build_private_tmpfile( ...SETTINGS_TMP_TAG, `${ lines.join( `\n` ) }\n` )
    if( !copy ) {
        log.warn( `Could not stage Babysit settings (${ Object.keys( values ).join( `, ` ) }); this session falls back to ~/.babysitrc` )
        return []
    }
    return [ { type: `copy`, source: copy.file, target: SETTINGS_BOOTSTRAP_PATH, cleanup: copy.directory } ]

}
