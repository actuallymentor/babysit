import { randomUUID } from 'crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { dirname, join, resolve, sep } from 'path'
import { isMap, isSeq, parseDocument } from 'yaml'

import { GLOBAL_CONFIG_PATH } from '../utils/paths.js'

/**
 * `babysit web roots`: edit `web: roots:` in ~/.babysitrc.yaml from the CLI.
 * Comments and every other key survive (yaml Document API). Folders are
 * stored as written by `~/…` when under home, so the file stays portable.
 */

// Display and store `~/…` for folders under home
const tilde = ( path, home ) => path === home ? `~` : path.startsWith( `${ home }${ sep }` ) ? `~/${ path.slice( home.length + 1 ) }` : path

const expand = ( value, home ) => value === `~` ? home : value.startsWith( `~/` ) ? join( home, value.slice( 2 ) ) : value

/**
 * Resolve a folder argument to its real path; it must exist as a directory.
 * @param {string} input - Folder as typed (relative, absolute or ~/…)
 * @param {Object} options
 * @param {string} options.home - Home directory
 * @param {string} options.cwd - Working directory for relative paths
 * @returns {string} Realpath
 */
const real_folder = ( input, { home, cwd } ) => {
    const path = resolve( cwd, expand( String( input ).trim(), home ) )
    let real
    try {
        real = realpathSync( path )
    } catch {
        throw new Error( `No such folder: ${ input }` )
    }
    if( !statSync( real ).isDirectory() ) throw new Error( `Not a folder: ${ input }` )
    return real
}

const read_document = path => parseDocument( existsSync( path ) ? readFileSync( path, `utf8` ) : `` )

// Replace the file atomically, keeping it private like the rest of Babysit's config
const write_text = ( path, text ) => {
    mkdirSync( dirname( path ), { recursive: true } )
    const pending = `${ path }.pending-${ process.pid }-${ randomUUID() }`
    try {
        writeFileSync( pending, text, { mode: 0o600 } )
        chmodSync( pending, 0o600 )
        renameSync( pending, path )
    } finally {
        rmSync( pending, { force: true } )
    }
}

/**
 * The listed roots, as written in the file (may include missing folders).
 * @param {Object} [options]
 * @param {string} [options.path=GLOBAL_CONFIG_PATH] - Config file
 * @returns {string[]} Entries
 */
export const listed_roots = ( { path = GLOBAL_CONFIG_PATH } = {} ) => {
    const roots = read_document( path ).getIn( [ `web`, `roots` ] )
    const values = isSeq( roots ) ? roots.toJSON() : Array.isArray( roots ) ? roots : []
    return values.filter( value => typeof value === `string` )
}

/**
 * Add or remove roots. Adding checks the folder exists; removing matches the
 * entry as written or by resolved path.
 * @param {'add'|'remove'} action - What to do
 * @param {string[]} folders - Folder arguments
 * @param {Object} [options]
 * @param {string} [options.path=GLOBAL_CONFIG_PATH] - Config file
 * @param {string} [options.home=homedir()] - Home directory
 * @param {string} [options.cwd=process.cwd()] - Base for relative paths
 * @returns {{ roots: string[], changed: string[] }} Entries after the edit, and what changed
 */
export const edit_roots = ( action, folders, { path = GLOBAL_CONFIG_PATH, home = homedir(), cwd = process.cwd() } = {} ) => {

    if( !folders.length ) throw new Error( `babysit web roots ${ action } needs at least one folder` )

    const doc = read_document( path )
    if( doc.errors.length ) throw new Error( `Cannot edit ${ path }: ${ doc.errors[0].message }` )
    if( doc.contents && !isMap( doc.contents ) ) throw new Error( `Cannot edit ${ path }: top level is not a mapping` )

    const current = listed_roots( { path } )
    const resolved = entry => {
        try {
            return realpathSync( expand( entry, home ) )
        } catch {
            return null
        }
    }

    let next = [ ...current ]
    const changed = []

    for( const folder of folders ) {
        if( action === `add` ) {
            const real = real_folder( folder, { home, cwd } )
            if( next.some( entry => resolved( entry ) === real ) ) continue
            next.push( tilde( real, home ) )
            changed.push( tilde( real, home ) )
        } else {
            const target = ( () => {
                try {
                    return real_folder( folder, { home, cwd } )
                } catch {
                    return null
                }
            } )()
            const keep = next.filter( entry => entry !== folder && entry !== tilde( resolve( cwd, expand( folder, home ) ), home ) && ( !target || resolved( entry ) !== target ) )
            if( keep.length === next.length ) throw new Error( `Not a web root: ${ folder }` )
            changed.push( ...next.filter( entry => !keep.includes( entry ) ) )
            next = keep
        }
    }

    if( !changed.length ) return { roots: next, changed }

    // A flow list keeps the file short: roots: [ ~/dev, /srv/work ]
    const node = doc.createNode( next )
    node.flow = true
    if( doc.hasIn( [ `web` ] ) && !isMap( doc.getIn( [ `web` ] ) ) ) throw new Error( `Cannot edit ${ path }: web: is not a mapping` )
    doc.setIn( [ `web`, `roots` ], node )
    write_text( path, String( doc ) )

    return { roots: next, changed }

}
