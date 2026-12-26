import { createHash, randomUUID } from 'crypto'
import { chmodSync, createWriteStream, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from 'fs'
import { join } from 'path'
import { Transform } from 'stream'
import { pipeline } from 'stream/promises'

import { ADMIN_ID, ANY_USER_ID } from '../users/store.js'
import { FILES_DIR } from '../utils/paths.js'
import { mutate_json_store, read_json_store, with_store_lock } from '../web_host/json_store.js'
import { FILE_SHA256 } from '../web_bridge/protocol.js'
import { held_files } from './held_files.js'

/**
 * Uploaded files, stored once per content for every thread:
 *
 *   files/<sha256>      the bytes (0644 in a 0700 dir: the agent reads a root-owned copy)
 *   files/index.json    sha256 → { size, used_at, people: { <user id>: { name, used_at } } }
 *
 * Host only: no session mounts it, and the web container can't write to it. A
 * thread gets a copy of exactly the files sent to it. A file sent by two people
 * is stored once, but each sees and reuses only what they sent, under their own name. Every change to a stored
 * file happens under the index lock, so pruning can't race a send.
 */

/** A file problem whose message is safe to show the person. */
export class FileError extends Error {}

// A file used this recently is never evicted for space: its message may still be copying
const IN_USE_MS = 30 * 60_000
// Leftovers of a crash are older than any write still running
const ORPHAN_MS = 60 * 60_000
const DAY_MS = 24 * 60 * 60_000
const GIB = 1_024 ** 3
// Per person, so one busy sender can't push another's files off their list
const MAX_PUBLISHED = 500
const MAX_NAME_BYTES = 200

const empty_index = () => ( { files: {} } )
const index_path = root => join( root, `index.json` )
const is_entry = ( [ sha256, entry ] ) => FILE_SHA256.test( sha256 ) && entry?.size > 0 && Boolean( entry.people ) && typeof entry.people === `object`
const entries_of = index => Object.entries( index.files || {} ).filter( is_entry )
const read_index = root => entries_of( read_json_store( index_path( root ), empty_index ) )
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
 * @param {{ max_mb: number, keep_days: number, store_gb: number }} options.limits - Web prefs `files`
 * @param {string} [options.user] - Who sent it (missing = admin)
 * @param {string} [options.root=FILES_DIR] - Store directory
 * @param {number} [options.now=Date.now()] - Epoch ms
 * @param {Function} [options.held=held_files] - () => short hashes waiting messages need
 * @returns {Promise<{ sha256: string, name: string, size: number, path: string }>}
 */
export const store_file = async ( source, name, { limits, user = ADMIN_ID, root = FILES_DIR, now = Date.now(), held = held_files } ) => {

    mkdirSync( root, { recursive: true, mode: 0o700 } )
    const temporary = join( root, `.tmp-${ randomUUID() }` )
    const hash = createHash( `sha256` )
    let size = 0

    const measure = new Transform( { transform( chunk, _, done ) {
        size += chunk.length
        if( size > limits.max_mb * 1_024 ** 2 ) return done( new FileError( `File is larger than ${ limits.max_mb } MB` ) )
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
            const stored = entries_of( index )
            const known = stored.find( ( [ other ] ) => other === sha256 )?.[ 1 ]
            const used_at = new Date( now ).toISOString()
            const files = { ...Object.fromEntries( stored ), [ sha256 ]: { people: { ...known?.people, [ user ]: { name: stored_name, used_at } }, size, used_at } }

            // Make room first; what is left can only be in use, so a full store refuses
            const dropped = expired_files( Object.entries( files ), limits, now, held )
            dropped.forEach( other => delete files[ other ] )
            const total = Object.values( files ).reduce( ( sum, file ) => sum + file.size, 0 )
            // Counted as new unless this person sent it before: a free pass would tell them someone else has it
            const own = Object.hasOwn( known?.people || {}, user )
            if( !own && total + ( known ? size : 0 ) > limits.store_gb * GIB ) throw new FileError( `File storage is full of recently sent files. Try again in half an hour, or raise the limit in Settings › Files` )

            dropped.forEach( other => rmSync( join( root, other ), { force: true } ) )
            // Bytes already there stay: image previews link to that very file (images.js)
            const kept = known && lstatSync( path, { throwIfNoEntry: false } )?.size === size
            if( !kept ) renameSync( temporary, path )
            index.files = files
        } )
        return { sha256, name: stored_name, size, path }
    } finally {
        rmSync( temporary, { force: true } )
    }

}

/**
 * Take a file already in the store for another send: refreshes its last use.
 * An entry whose bytes are missing or cut short is dropped, so attaching the
 * file again uploads it instead of finding the broken copy.
 * @param {string} sha256 - Content hash
 * @param {string} name - Name to give this copy
 * @param {Object} [options] - `{ limits, user, root, now }`; only someone who sent it before may reuse it
 * @returns {{ sha256: string, name: string, size: number, path: string }}
 */
export const reuse_file = ( sha256, name, { limits, user = ADMIN_ID, root = FILES_DIR, now = Date.now() } = {} ) => {
    const path = join( root, sha256 )
    const gone = () => new FileError( `This file is no longer stored. Attach it again.` )
    // Checked before locking: a missing store must not be created just to say no
    if( !FILE_SHA256.test( sha256 ) || !existsSync( root ) ) throw gone()

    const stored_name = safe_file_name( name )
    const too_large = bytes => limits && bytes > limits.max_mb * 1_024 ** 2
    let size = null
    mutate_index( root, index => {
        const files = Object.fromEntries( entries_of( index ) )
        // Someone else's: the same answer as a file nobody stored
        if( files[ sha256 ] && !Object.hasOwn( files[ sha256 ].people, user ) ) return
        const details = lstatSync( path, { throwIfNoEntry: false } )
        if( files[ sha256 ] && details?.isFile() && details.size === files[ sha256 ].size ) {
            ( { size } = details )
            // Refused below: not a use, so it must not keep the file from expiring
            if( too_large( size ) ) return
            const used_at = new Date( now ).toISOString()
            files[ sha256 ] = { people: { ...files[ sha256 ].people, [ user ]: { name: stored_name, used_at } }, size, used_at }
        } else {
            delete files[ sha256 ]
            rmSync( path, { force: true } )
        }
        index.files = files
    } )
    if( size === null ) throw gone()
    if( too_large( size ) ) throw new FileError( `File is larger than ${ limits.max_mb } MB` )
    return { sha256, name: stored_name, size, path }
}

/**
 * Hand a stored file to someone else: it is theirs too from now on.
 * @param {string} sha256 - Content hash
 * @param {string} name - Its name for them
 * @param {string} user - Who gets it
 * @param {Object} [options] - `{ root, now }`
 */
export const give_file = ( sha256, name, user, { root = FILES_DIR, now = Date.now() } = {} ) => {
    mutate_index( root, index => {
        const entry = index.files?.[ sha256 ]
        if( entry ) entry.people = { ...entry.people, [ user ]: { name: safe_file_name( name ), used_at: new Date( now ).toISOString() } }
    } )
}

// Fresh per call: lets each owner's first MAX_PUBLISHED rows through
const keep_newest = ( counts = new Map() ) => ( { owner } ) => {
    counts.set( owner, ( counts.get( owner ) || 0 ) + 1 )
    return counts.get( owner ) <= MAX_PUBLISHED
}

/**
 * Everything stored: one row per person who sent the file, with their own name and last use.
 * @param {Object} [options] - `{ root }`
 * @returns {{ sha256: string, name: string, size: number, used_at: string, owner: string }[]}
 */
export const every_stored_file = ( { root = FILES_DIR } = {} ) => read_index( root )
    .flatMap( ( [ sha256, { people, size } ] ) => Object.entries( people )
        .filter( ( [ owner ] ) => ANY_USER_ID.test( owner ) )
        .map( ( [ owner, { name, used_at } ] ) => ( { sha256, name, size, used_at, owner } ) ) )

/**
 * Stored files for the web's recent list and duplicate check, last used first.
 * @param {Object} [options] - `{ root }`
 * @returns {Object[]} Rows of every_stored_file, the newest MAX_PUBLISHED per person
 */
export const stored_files = ( options = {} ) => every_stored_file( options )
    .sort( ( first, second ) => Date.parse( second.used_at ) - Date.parse( first.used_at ) )
    .filter( keep_newest() )

// What the limits no longer allow: unused too long, then least recently used until the rest fits.
// Never what a waiting message needs; that is only looked up once something would go
const expired_files = ( entries, { keep_days, store_gb }, now, held ) => {
    const age = ( [ , { used_at } ] ) => now - ( Date.parse( used_at ) || 0 )
    const newest_first = [ ...entries ].sort( ( first, second ) => age( first ) - age( second ) )
    const expired = needed => {
        const is_needed = ( [ sha256 ] ) => needed.has( sha256.slice( 0, 12 ) )
        // What must stay takes its room first
        let total = newest_first.filter( is_needed ).reduce( ( sum, [ , { size } ] ) => sum + size, 0 )
        return newest_first.filter( entry => {
            if( is_needed( entry ) ) return false
            if( age( entry ) > keep_days * DAY_MS ) return true
            total += entry[ 1 ].size
            return total > store_gb * GIB && age( entry ) > IN_USE_MS
        } ).map( ( [ sha256 ] ) => sha256 )
    }
    return expired( new Set() ).length ? expired( held() ) : []
}

/**
 * Delete files past the limits. Lock-free while there is nothing to do, so it
 * can run on every publish pass.
 * @param {{ keep_days: number, store_gb: number }} limits - Web prefs `files`
 * @param {Object} [options] - `{ root, now, held }`, see store_file
 * @returns {number} Files removed
 */
export const prune_files = ( limits, { root = FILES_DIR, now = Date.now(), held = held_files } = {} ) => {
    if( !expired_files( read_index( root ), limits, now, held ).length ) return 0
    let removed = 0
    mutate_index( root, index => {
        for( const sha256 of expired_files( entries_of( index ), limits, now, held ) ) {
            rmSync( join( root, sha256 ), { force: true } )
            delete index.files[ sha256 ]
            removed += 1
        }
    } )
    return removed
}

/**
 * Delete leftovers of a store that crashed mid-write: temporaries, and bytes the
 * index never listed. An hour old at least, so a running write is left alone.
 * Without a readable index every file would look like a leftover: only temporaries go then.
 * @param {Object} [options] - `{ root, now }`
 * @returns {number} Files removed
 */
export const sweep_orphans = ( { root = FILES_DIR, now = Date.now() } = {} ) => {
    if( !existsSync( root ) ) return 0
    const listed = () => {
        try {
            return JSON.parse( readFileSync( index_path( root ), `utf8` ) ).files || null
        } catch {
            return null
        }
    }
    const orphans = () => {
        const files = listed()
        return readdirSync( root )
            .filter( name => name.startsWith( `.tmp-` ) || files && FILE_SHA256.test( name ) && !files[ name ] )
            .map( name => join( root, name ) )
            .filter( path => {
                const details = lstatSync( path, { throwIfNoEntry: false } )
                return details?.isFile() && now - details.mtimeMs > ORPHAN_MS
            } )
    }
    const remove = paths => {
        paths.forEach( path => rmSync( path, { force: true } ) )
        return paths.length
    }
    if( !orphans().length ) return 0
    // Again under the lock: a send may have listed one meanwhile. The index itself is never written here
    return with_store_lock( index_path( root ), () => remove( orphans() ) )
}
