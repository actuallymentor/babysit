import { createHash, randomUUID } from 'crypto'
import { chmodSync, createWriteStream, existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync } from 'fs'
import { join } from 'path'
import { Transform } from 'stream'
import { pipeline } from 'stream/promises'

import { FILES_DIR } from '../utils/paths.js'
import { mutate_json_store, read_json_store } from '../web_host/json_store.js'
import { FILE_SHA256 } from '../web_bridge/protocol.js'

/**
 * Uploaded files, stored once per content for every thread:
 *
 *   files/<sha256>      the bytes (0644 in a 0700 dir: the agent reads a root-owned copy)
 *   files/index.json    sha256 → { name, size, used_at }
 *
 * Host only: no session mounts it, and the web container can't write to it. A
 * thread gets a copy of exactly the files sent to it. Every change to a stored
 * file happens under the index lock, so pruning can't race a send.
 */

/** A file problem whose message is safe to show the person. */
export class FileError extends Error {}

// A file used this recently is never evicted for space: its copy may still be running
const IN_USE_MS = 60 * 60_000
const DAY_MS = 24 * 60 * 60_000
const GIB = 1_024 ** 3
const MAX_PUBLISHED = 500
const MAX_NAME_BYTES = 200

const empty_index = () => ( { files: {} } )
const index_path = root => join( root, `index.json` )
const read_index = root => Object.entries( read_json_store( index_path( root ), empty_index ).files || {} )
const mutate_index = ( root, mutate ) => mutate_json_store( index_path( root ), mutate, { fallback: empty_index } )

/**
 * A file name that is safe as a path segment and inside a prompt: letters,
 * digits and `._-+@` only, no leading dot or dash, at most 200 bytes.
 * The extension survives truncation.
 * @param {string} name - Name as uploaded
 * @returns {string}
 */
export const safe_file_name = name => {
    const clean = name.normalize( `NFC` ).split( /[\\/]/ ).at( -1 ).replace( /[^\p{L}\p{N}\p{M}._+@-]+/gu, `_` ).replace( /^[.-]+/, `` )
    const [ extension = `` ] = clean.match( /\.[A-Za-z0-9]{1,12}$/ ) || []
    const stem = [ ...clean.slice( 0, clean.length - extension.length ) ]
    while( Buffer.byteLength( stem.join( `` ) + extension ) > MAX_NAME_BYTES ) stem.pop()
    return stem.join( `` ) + extension || `file`
}

/**
 * Store a stream's bytes under their own sha256. The hash is computed here,
 * never taken from the web.
 * @param {import('stream').Readable} source - File bytes
 * @param {string} name - Name as uploaded
 * @param {Object} options
 * @param {number} options.max_bytes - Refuse anything larger
 * @param {string} [options.root=FILES_DIR] - Store directory
 * @param {number} [options.now=Date.now()] - Epoch ms
 * @returns {Promise<{ sha256: string, name: string, size: number, path: string }>}
 */
export const store_file = async ( source, name, { max_bytes, root = FILES_DIR, now = Date.now() } ) => {

    mkdirSync( root, { recursive: true, mode: 0o700 } )
    const temporary = join( root, `.tmp-${ randomUUID() }` )
    const hash = createHash( `sha256` )
    let size = 0

    const measure = new Transform( { transform( chunk, _, done ) {
        size += chunk.length
        if( size > max_bytes ) return done( new FileError( `File is larger than ${ Math.floor( max_bytes / 1_024 ** 2 ) } MB` ) )
        hash.update( chunk )
        done( null, chunk )
    } } )

    try {
        await pipeline( source, measure, createWriteStream( temporary, { flags: `wx`, mode: 0o644 } ) )
        if( !size ) throw new FileError( `File is empty` )
        chmodSync( temporary, 0o644 )

        const sha256 = hash.digest( `hex` )
        const path = join( root, sha256 )
        const stored_name = safe_file_name( name )
        mutate_index( root, index => {
            renameSync( temporary, path )
            index.files = { ...index.files, [ sha256 ]: { name: stored_name, size, used_at: new Date( now ).toISOString() } }
        } )
        return { sha256, name: stored_name, size, path }
    } finally {
        rmSync( temporary, { force: true } )
    }

}

/**
 * Take a file already in the store for another send: refreshes its last use.
 * @param {string} sha256 - Content hash
 * @param {string} name - Name to give this copy
 * @param {Object} [options] - `{ root, now }`
 * @returns {{ sha256: string, name: string, size: number, path: string }}
 */
export const reuse_file = ( sha256, name, { root = FILES_DIR, now = Date.now() } = {} ) => {
    const path = join( root, sha256 )
    const gone = () => new FileError( `This file is no longer stored. Attach it again.` )
    // Checked before locking: a missing store must not be created just to say no
    if( !FILE_SHA256.test( sha256 ) || !existsSync( path ) ) throw gone()

    const stored_name = safe_file_name( name )
    let size = 0
    mutate_index( root, index => {
        const entry = index.files?.[ sha256 ]
        if( !entry || !existsSync( path ) ) throw gone();
        ( { size } = entry )
        index.files[ sha256 ] = { ...entry, name: stored_name, used_at: new Date( now ).toISOString() }
    } )
    return { sha256, name: stored_name, size, path }
}

/**
 * Stored files for the web's recent list and duplicate check, last used first.
 * @param {Object} [options] - `{ root }`
 * @returns {{ sha256: string, name: string, size: number, used_at: string }[]}
 */
export const stored_files = ( { root = FILES_DIR } = {} ) => read_index( root )
    .map( ( [ sha256, { name, size, used_at } ] ) => ( { sha256, name, size, used_at } ) )
    .sort( ( first, second ) => Date.parse( second.used_at ) - Date.parse( first.used_at ) )
    .slice( 0, MAX_PUBLISHED )

// What the limits no longer allow: unused too long, then least recently used until the rest fits
const expired_files = ( entries, { keep_days, store_gb }, now ) => {
    const age = ( [ , { used_at } ] ) => now - ( Date.parse( used_at ) || 0 )
    const newest_first = [ ...entries ].sort( ( first, second ) => age( first ) - age( second ) )
    let total = 0
    return newest_first.filter( entry => {
        if( age( entry ) > keep_days * DAY_MS ) return true
        total += entry[ 1 ].size
        return total > store_gb * GIB && age( entry ) > IN_USE_MS
    } ).map( ( [ sha256 ] ) => sha256 )
}

/**
 * Delete files past the limits. Lock-free while there is nothing to do, so it
 * can run on every publish pass.
 * @param {{ keep_days: number, store_gb: number }} limits - Web prefs `files`
 * @param {Object} [options] - `{ root, now }`
 * @returns {number} Files removed
 */
export const prune_files = ( limits, { root = FILES_DIR, now = Date.now() } = {} ) => {
    if( !expired_files( read_index( root ), limits, now ).length ) return 0
    let removed = 0
    mutate_index( root, index => {
        for( const sha256 of expired_files( Object.entries( index.files ), limits, now ) ) {
            if( FILE_SHA256.test( sha256 ) ) rmSync( join( root, sha256 ), { force: true } )
            delete index.files[ sha256 ]
            removed += 1
        }
    } )
    return removed
}

/**
 * Delete leftovers of a store that crashed mid-write: temporaries, and bytes the
 * index never listed. An hour old at least, so a running write is left alone.
 * @param {Object} [options] - `{ root, now }`
 * @returns {number} Files removed
 */
export const sweep_orphans = ( { root = FILES_DIR, now = Date.now() } = {} ) => {
    if( !existsSync( root ) ) return 0
    let removed = 0
    mutate_index( root, index => {
        const orphans = readdirSync( root ).filter( name => name.startsWith( `.tmp-` ) || FILE_SHA256.test( name ) && !index.files?.[ name ] )
        for( const name of orphans ) {
            const details = lstatSync( join( root, name ), { throwIfNoEntry: false } )
            if( !details?.isFile() || now - details.mtimeMs < IN_USE_MS ) continue
            rmSync( join( root, name ), { force: true } )
            removed += 1
        }
    } )
    return removed
}
