import { existsSync, mkdirSync, readFileSync } from 'fs'
import { dirname, join } from 'path'

import { write_private_json } from '../web_bridge/init.js'
import { BABYSIT_DIR } from '../utils/paths.js'
import { build_private_tmpfile } from '../utils/tmpfile.js'

/**
 * Babysit settings the admin sets in Babysit Web: values Babysit itself
 * depends on, stored on the host (0600) and never published. Each one is an
 * environment variable:
 *
 *   host       — applied at CLI boot, after ~/.babysitrc (the web value wins)
 *   containers — a private copy at SETTINGS_CONTAINER_PATH, read by the
 *                entrypoint after the rc and its exclusions, so every session
 *                gets it, colleagues included
 *
 * Clearing a setting falls back to whatever ~/.babysitrc says.
 */

export const SETTINGS_PROTOCOL = 1
export const SETTINGS_CONTAINER_PATH = `/home/node/.babysit-settings.env`

/** Every setting the web may set, by variable name. */
export const SETTINGS = Object.freeze( {
    ARTIFICIAL_ANALYSIS_API_KEY: {
        label: `Artificial Analysis API key`,
        hint: `Benchmarks for babysit model (free key at artificialanalysis.ai)`,
        secret: true,
    },
} )

// One line of an env file: no newline or control character can split it
const VALUE = /^[^\u0000-\u001f\u007f]{1,4096}$/

export const settings_path = () => join( BABYSIT_DIR, `settings.json` )

/**
 * Whether a value may be stored.
 * @param {*} value - Candidate
 * @returns {boolean}
 */
export const valid_setting_value = value => typeof value === `string` && VALUE.test( value ) && value.trim() === value

/**
 * The stored settings, known names only. A missing or broken file means none.
 * @param {Object} [options] - `{ path }`
 * @returns {Object} `{ NAME: value }`
 */
export const read_settings = ( { path = settings_path() } = {} ) => {

    try {
        const { values } = JSON.parse( readFileSync( path, `utf8` ) )
        return Object.fromEntries( Object.entries( values || {} ).filter( ( [ name, value ] ) => Object.hasOwn( SETTINGS, name ) && valid_setting_value( value ) ) )
    } catch {
        return {}
    }

}

/**
 * Set or clear one setting.
 * @param {string} name - A SETTINGS key
 * @param {string|null} value - New value; null or empty clears it
 * @param {Object} [options] - `{ path }`
 * @returns {Object} The stored settings
 */
export const write_setting = ( name, value, { path = settings_path() } = {} ) => {

    if( !Object.hasOwn( SETTINGS, name ) ) throw new Error( `Unknown setting ${ name }` )
    if( value && !valid_setting_value( value ) ) throw new Error( `Invalid value for ${ SETTINGS[ name ].label }` )

    const values = read_settings( { path } )
    if( value ) values[ name ] = value
    else delete values[ name ]

    if( !existsSync( dirname( path ) ) ) mkdirSync( dirname( path ), { recursive: true, mode: 0o700 } )
    write_private_json( path, { protocol: SETTINGS_PROTOCOL, values } )
    return values

}

// Per environment: the value each name had before a web setting replaced it, so a clear restores it
const replaced = new WeakMap()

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
    if( !replaced.has( env ) ) replaced.set( env, new Map() )
    const before = replaced.get( env )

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
 * @param {Object} [options] - `{ path, env }`; `env` tells whether the host rc has one too
 * @returns {Object[]} `[ { name, label, hint, set, in_rc } ]`
 */
export const published_settings = ( { env = process.env, ...options } = {} ) => {

    const values = read_settings( options )
    return Object.entries( SETTINGS ).map( ( [ name, { label, hint } ] ) => ( {
        name, label, hint,
        set: Boolean( values[ name ] ),
        // Without a web value, a value in the environment came from the host (rc or shell)
        in_rc: !values[ name ] && Boolean( env[ name ]?.trim() ),
    } ) )

}

/**
 * The container's copy: one `NAME=value` line per stored setting, uploaded
 * with the other private files (never a bind mount or Docker metadata).
 * @param {Object} [options] - `{ path }`
 * @returns {Object[]} One `copy` mount, or none when nothing is set
 */
export const settings_mounts = ( options = {} ) => {

    const lines = Object.entries( read_settings( options ) ).map( ( [ name, value ] ) => `${ name }=${ value }` )
    if( !lines.length ) return []

    const copy = build_private_tmpfile( `settings`, `babysit-settings.env`, `${ lines.join( `\n` ) }\n`, { file_mode: 0o644 } )
    return copy ? [ { type: `copy`, source: copy.file, target: SETTINGS_CONTAINER_PATH, cleanup: copy.directory } ] : []

}
