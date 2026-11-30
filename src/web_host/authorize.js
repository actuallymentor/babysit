import { realpathSync, statSync } from 'fs'
import { homedir } from 'os'
import { isAbsolute, join, sep } from 'path'

import { read_global_config } from '../babysit/yaml.js'

/**
 * Which folders the web may launch in. One rule, applied by the dispatcher to
 * launch, resume, recover and restart (the last three check the saved
 * workspace): the folder's realpath must sit under the realpath of a root
 * listed in ~/.babysitrc.yaml, and must exist as a directory.
 *
 *   web:
 *     roots: [ ~/code, /srv/work ]
 *
 * No roots means no web launches. Close, freeze, rename and prefs still work.
 */

export const NO_ROOTS_MESSAGE = `Web launches are off: list allowed folders under web: roots: in ~/.babysitrc.yaml (e.g. roots: [ ~/code ])`

/** A request the authorization rule refuses; the message is safe to show. */
export class AuthorizationError extends Error {}

const expand_home = ( value, home ) => value === `~` ? home : value.startsWith( `~/` ) ? join( home, value.slice( 2 ) ) : value

/**
 * Read and validate `web.roots`. Missing or broken entries are skipped with a
 * problem line, never guessed at.
 * @param {Object} [options]
 * @param {Function} [options.read_config=read_global_config] - Global config reader seam
 * @param {string} [options.home=homedir()] - Home used to expand `~`
 * @returns {{ roots: string[], problems: string[] }} Realpaths of existing root directories
 */
export const read_web_roots = ( { read_config = read_global_config, home = homedir() } = {} ) => {

    const web = read_config()?.web
    const listed = web?.roots
    if( listed === undefined || listed === null ) return { roots: [], problems: [] }
    if( !Array.isArray( listed ) ) return { roots: [], problems: [ `web.roots must be a list of folders` ] }

    const roots = []
    const problems = []

    for( const entry of listed ) {

        if( typeof entry !== `string` || !entry.trim() || /[\u0000-\u001f\u007f]/u.test( entry ) ) {
            problems.push( `Ignoring web.roots entry ${ JSON.stringify( entry ) }: not a folder path` )
            continue
        }

        const path = expand_home( entry.trim(), home )
        if( !isAbsolute( path ) ) {
            problems.push( `Ignoring web.roots entry ${ entry }: use an absolute path or ~/…` )
            continue
        }

        try {
            const real = realpathSync( path )
            if( !statSync( real ).isDirectory() ) throw new Error( `not a directory` )
            if( !roots.includes( real ) ) roots.push( real )
        } catch {
            problems.push( `Ignoring web.roots entry ${ entry }: no such folder` )
        }

    }

    return { roots, problems }

}

/**
 * Whether a realpath sits at or under one of the (realpath) roots.
 * @param {string} real - Resolved path
 * @param {string[]} roots - Resolved roots
 * @returns {boolean}
 */
export const is_under_roots = ( real, roots ) => roots.some( root => real === root || real.startsWith( root.endsWith( sep ) ? root : `${ root }${ sep }` ) )

/**
 * The one authorization rule for web-started work.
 * @param {string} path - Workspace the request would run in
 * @param {Object} options
 * @param {string[]} options.roots - Realpaths from read_web_roots
 * @returns {string} The workspace realpath
 * @throws {AuthorizationError} When roots are missing or the folder is outside them
 */
export const authorize_workspace = ( path, { roots } ) => {

    if( !roots?.length ) throw new AuthorizationError( NO_ROOTS_MESSAGE )
    if( typeof path !== `string` || !isAbsolute( path ) ) throw new AuthorizationError( `Workspace is unknown` )

    let real
    try {
        real = realpathSync( path )
        if( !statSync( real ).isDirectory() ) throw new Error( `not a directory` )
    } catch {
        throw new AuthorizationError( `Workspace no longer exists` )
    }

    // Symlinks resolve first, so a link inside a root cannot point outside it
    if( !is_under_roots( real, roots ) ) throw new AuthorizationError( `Workspace is outside the web roots in ~/.babysitrc.yaml` )

    return real

}
