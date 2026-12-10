import { createHash } from 'crypto'
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, realpathSync, writeSync } from 'fs'
import { basename, join } from 'path'

import { ARTIFACT_MAX_BYTES, ARTIFACT_MAX_FILES } from '../web_bridge/protocol.js'

/**
 * Safe artifact trees. Every copy into the bridge (from a container's tar
 * stream, a host path, or a private artifact into a public snapshot) goes
 * through one writer: names are validated, files are created exclusively
 * without following links, and the byte and file caps hold while streaming.
 */

const MAX_PATH_CHARACTERS = 1_024
const MAX_SEGMENT_BYTES = 255
const MAX_DEPTH = 32
const READ_CHUNK = 64 * 1_024

/** A refusal whose message names the offending entry; safe to show the agent. */
export class ArtifactError extends Error {}

const refuse = message => {
    throw new ArtifactError( message )
}

/**
 * Validate one relative path inside an artifact.
 * `~` cannot start the first segment: `/a/<id>/~<viewkey>/` is the web's
 * view-key prefix, so such a file could never be addressed.
 * @param {string} path - Relative path, `/`-separated
 * @returns {string} The same path
 */
export const valid_relative_path = path => {

    if( typeof path !== `string` || !path || path.length > MAX_PATH_CHARACTERS ) refuse( `Invalid file name: ${ String( path ).slice( 0, 80 ) }` )
    const segments = path.split( `/` )
    if( segments.length > MAX_DEPTH ) refuse( `Too deeply nested: ${ path.slice( 0, 80 ) }` )

    for( const segment of segments ) {
        if( !segment || segment === `.` || segment === `..` ) refuse( `Unsafe path: ${ path }` )
        if( /[\x00-\x1f\x7f]/.test( segment ) ) refuse( `File names may not contain control characters: ${ JSON.stringify( path ) }` )
        if( segment.includes( `\\` ) ) refuse( `File names may not contain a backslash: ${ path }` )
        if( Buffer.byteLength( segment ) > MAX_SEGMENT_BYTES ) refuse( `File name too long: ${ segment.slice( 0, 80 ) }…` )
    }
    if( segments[0].startsWith( `~` ) ) refuse( `Top-level names may not start with "~": ${ path }` )

    return path

}

/**
 * Write a validated tree under `root` (a fresh private staging dir).
 * Dirs 0700, files 0600, each file hashed as it streams.
 * @param {string} root - Existing, empty staging directory
 * @param {Object} [limits]
 * @param {number} [limits.max_bytes=ARTIFACT_MAX_BYTES]
 * @param {number} [limits.max_files=ARTIFACT_MAX_FILES]
 * @returns {{ directory: Function, open_file: Function, result: Function }}
 */
export const create_tree_writer = ( root, { max_bytes = ARTIFACT_MAX_BYTES, max_files = ARTIFACT_MAX_FILES } = {} ) => {

    const files = []
    const directories = new Set()
    let bytes = 0
    let file_count = 0

    // Parents a tar may never list explicitly; all inside our own staging dir
    const ensure_parents = path => {
        const segments = path.split( `/` ).slice( 0, -1 )
        segments.forEach( ( segment, index ) => directory( segments.slice( 0, index + 1 ).join( `/` ) ) )
    }

    const directory = path => {
        valid_relative_path( path )
        if( directories.has( path ) ) return
        if( directories.size >= max_files ) refuse( `More than ${ max_files } directories` )
        ensure_parents( path )
        mkdirSync( join( root, path ), { mode: 0o700 } )
        directories.add( path )
    }

    return {

        directory,

        /**
         * Create one file. Duplicates fail (O_EXCL), so a tar cannot overwrite.
         * @param {string} path - Relative path
         * @returns {{ write: Function, close: Function }}
         */
        open_file( path ) {

            valid_relative_path( path )
            if( ++file_count > max_files ) refuse( `More than ${ max_files } files; publish a smaller folder` )
            ensure_parents( path )

            let fd
            try {
                fd = openSync( join( root, path ), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600 )
            } catch ( error ) {
                if( error.code === `EEXIST` ) refuse( `Duplicate entry: ${ path }` )
                throw error
            }
            const hash = createHash( `sha256` )
            let size = 0

            return {
                write( chunk ) {
                    bytes += chunk.length
                    if( bytes > max_bytes ) refuse( `Larger than ${ Math.round( max_bytes / 1_048_576 ) } MB; publish something smaller` )
                    let offset = 0
                    while( offset < chunk.length ) offset += writeSync( fd, chunk, offset, chunk.length - offset )
                    hash.update( chunk )
                    size += chunk.length
                },
                close() {
                    closeSync( fd )
                    files.push( { path, size, sha256: hash.digest( `hex` ) } )
                },
                abort() {
                    try {
                        closeSync( fd )
                    } catch {
                        // Already closed
                    }
                },
            }

        },

        /** @returns {{ files: Object[], bytes: number }} Files sorted by path */
        result() {
            return { files: [ ...files ].sort( ( a, b ) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0 ), bytes }
        },

    }

}

/**
 * Copy one regular file by descriptor: O_NOFOLLOW on the last component and
 * an fstat that must match what lstat saw, so a swap to a link or a device
 * between the walk and the open is refused.
 */
const copy_file = ( source, path, seen, writer ) => {

    const fd = openSync( source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK )
    let out = null
    try {
        const stat = fstatSync( fd )
        if( !stat.isFile() || stat.ino !== seen.ino || stat.dev !== seen.dev ) refuse( `${ path } changed while it was being published` )

        // O_NOFOLLOW guards only the last component: a parent directory swapped
        // for a link after the walk looked at it would redirect the open. The
        // walk builds paths from a real root, so a clean path is its own
        // realpath, and that path must still name the file we hold.
        const now = realpathSync( source ) === source && lstatSync( source )
        if( !now || now.ino !== stat.ino || now.dev !== stat.dev ) refuse( `${ path } changed while it was being published` )
        out = writer.open_file( path )
        const buffer = Buffer.alloc( READ_CHUNK )
        let length
        while( ( length = readSync( fd, buffer, 0, buffer.length, null ) ) > 0 ) out.write( buffer.subarray( 0, length ) )
        out.close()
        out = null
    } finally {
        out?.abort()
        closeSync( fd )
    }

}

const kind_of = stat => stat.isSymbolicLink() ? `a symlink`
    : stat.isFIFO() ? `a fifo`
        : stat.isSocket() ? `a socket`
            : stat.isCharacterDevice() || stat.isBlockDevice() ? `a device`
                : `not a regular file`

/**
 * Copy a host file or directory without following any link: lstat every
 * entry, refuse symlinks anywhere, regular files and directories only.
 * A file lands as `<its name>`; a directory's contents land at the root.
 * @param {string} source - Absolute path
 * @param {Object} writer - From create_tree_writer
 * @returns {'file'|'dir'} What the source was
 */
export const copy_tree = ( given, writer ) => {

    // The caller passes a real path (host_source resolves and authorises it).
    // Never re-resolve here: a parent swapped since then would move the walk.
    const top = lstatSync( given )
    const source = given
    if( !top.isSymbolicLink() && realpathSync( given ) !== given ) refuse( `${ basename( given ) } changed while it was being published` )
    if( top.isFile() ) {
        copy_file( source, valid_relative_path( basename( source ) ), top, writer )
        return `file`
    }
    if( !top.isDirectory() ) refuse( `Refusing to publish ${ source }: it is ${ kind_of( top ) }` )

    const walk = ( directory, prefix ) => {
        // A directory swapped for a link since lstat would list someone else's names
        if( realpathSync( directory ) !== directory ) refuse( `${ prefix || basename( directory ) } changed while it was being published` )
        for( const name of readdirSync( directory ).sort() ) {
            const path = prefix ? `${ prefix }/${ name }` : name
            const full = join( directory, name )
            const stat = lstatSync( full )
            if( stat.isDirectory() ) {
                writer.directory( path )
                walk( full, path )
            } else if( stat.isFile() ) copy_file( full, path, stat, writer )
            else refuse( `Refusing to publish: ${ path } is ${ kind_of( stat ) }` )
        }
    }

    walk( source, `` )
    return `dir`

}
