import { existsSync, mkdirSync, readFileSync } from 'fs'
import { dirname, join } from 'path'

import { PROMPT_KEYS, valid_prompt_override } from '../web_bridge/protocol.js'
import { write_private_json } from '../web_bridge/init.js'
import { log } from '../utils/log.js'
import { BABYSIT_DIR } from '../utils/paths.js'

/**
 * The admin's own versions of Babysit's bundled prompts (Settings › Prompts),
 * by key. Only what differs from the default is stored, so a better default in
 * a later release reaches every prompt nobody changed.
 *
 * What each key is, and its default: ./prompt_catalog.js. This file knows
 * neither, so the modules that own a default can read their override here.
 */

export const PROMPTS_PROTOCOL = 1
export const prompts_path = () => join( BABYSIT_DIR, `prompts.json` )

// Every stored entry, known or not (a newer Babysit may have written more)
const read_raw = path => {

    if( !existsSync( path ) ) return {}
    let values
    try {
        ( { values } = JSON.parse( readFileSync( path, `utf8` ) ) )
    } catch {
        values = null
    }
    if( !values || typeof values !== `object` || Array.isArray( values ) ) throw new Error( `Unreadable prompts file ${ path }; fix or remove it` )
    return values

}

/**
 * Why the stored overrides can't be read, for the panel.
 * @param {Object} [options] - `{ path }`
 * @returns {string|null} null when the file is fine or absent
 */
export const prompts_problem = ( { path = prompts_path() } = {} ) => {
    try {
        read_raw( path )
        return null
    } catch ( error ) {
        return error.message
    }
}

// The dispatcher reads the file every few seconds: say what is wrong with it once
const warned = new Set()

/**
 * The stored overrides, usable ones only. A missing or broken file means none.
 * @param {Object} [options] - `{ path }`
 * @returns {Object} `{ key: text }`
 */
export const read_prompt_overrides = ( { path = prompts_path() } = {} ) => {

    let values = {}
    try {
        values = read_raw( path )
    } catch ( error ) {
        if( !warned.has( error.message ) ) log.warn( error.message )
        warned.add( error.message )
    }
    return Object.fromEntries( Object.entries( values ).filter( ( [ key, text ] ) => PROMPT_KEYS.includes( key ) && valid_prompt_override( text ) ) )

}

/**
 * One prompt as it is now: the admin's text, else the default.
 * @param {string} key - A PROMPT_KEYS entry
 * @param {string} fallback - Its default
 * @param {Object} [options] - `{ path }`
 * @returns {string}
 */
export const prompt_text = ( key, fallback, options ) => read_prompt_overrides( options )[ key ] ?? fallback

/**
 * Put real values where a prompt says `{name}`. One pass: a value that itself
 * holds a `{name}` stays as it is. Unknown names stay too, prompts quote code.
 * @param {string} text - Prompt with placeholders
 * @param {Object} values - `{ name: value }`
 * @returns {string}
 */
export const fill_prompt = ( text, values = {} ) => text.replace( /\{([a-z_]+)\}/g, ( match, name ) => Object.hasOwn( values, name ) ? values[ name ] ?? `` : match )

/**
 * Change stored overrides; null resets one. A file that cannot be parsed is
 * refused rather than overwritten, and entries of a newer Babysit are kept.
 * @param {Object} changes - `{ key: text | null }`
 * @param {Object} [options] - `{ path }`
 */
export const write_prompt_overrides = ( changes, { path = prompts_path() } = {} ) => {

    const values = read_raw( path )
    for( const [ key, text ] of Object.entries( changes ) ) {
        if( !PROMPT_KEYS.includes( key ) ) throw new Error( `Unknown prompt ${ key }` )
        if( text !== null && !valid_prompt_override( text ) ) throw new Error( `Invalid text for prompt ${ key }` )
        if( text === null ) delete values[ key ]
        else values[ key ] = text
    }

    if( !existsSync( dirname( path ) ) ) mkdirSync( dirname( path ), { recursive: true, mode: 0o700 } )
    write_private_json( path, { protocol: PROMPTS_PROTOCOL, values } )

}
