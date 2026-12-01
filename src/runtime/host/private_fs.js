import { chmodSync, closeSync, constants, fstatSync, lstatSync, openSync, readSync, readdirSync, renameSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'

// Private-file primitives for host sessions. Imports only `fs`: the pane
// entry loads this before ~/.babysitrc or BABYSIT_HOME are resolved.

/**
 * Throw unless `path` is a real directory owned by this user with no group
 * or world bits. Guards every shared or secret host path (/tmp capture dirs,
 * sessions/<id>/) against planted symlinks and foreign owners.
 * @param {string} path - Directory to check
 * @param {Object} [seams] - `lstat` and `uid` seams
 * @returns {string} The path
 */
export const assert_private_dir = ( path, { lstat = lstatSync, uid = process.getuid() } = {} ) => {

    const status = lstat( path )
    if( status.isSymbolicLink() || !status.isDirectory() ) throw new Error( `Unsafe host session path (not a directory): ${ path }` )
    if( status.uid !== uid ) throw new Error( `Unsafe host session path (owned by uid ${ status.uid }): ${ path }` )
    if( status.mode & 0o077 ) throw new Error( `Unsafe host session path (mode ${ ( status.mode & 0o777 ).toString( 8 ) }): ${ path }` )
    return path

}

/**
 * Read a small regular file without following links: one link, bounded size.
 * @param {string} path - File to read
 * @param {Object} [options]
 * @param {number} [options.max_bytes=1048576] - Size cap; larger files throw
 * @returns {string|null} Content, or null when the file does not exist
 */
export const read_private_file = ( path, { max_bytes = 1_024 * 1_024 } = {} ) => {

    let fd
    try {
        fd = openSync( path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK )
    } catch ( error ) {
        if( error.code === `ENOENT` ) return null
        throw error
    }

    try {
        const status = fstatSync( fd )
        if( !status.isFile() || status.nlink !== 1 ) throw new Error( `Unsafe host session file: ${ path }` )
        if( status.size > max_bytes ) throw new Error( `Oversized host session file: ${ path }` )
        const buffer = Buffer.alloc( max_bytes + 1 )
        const length = readSync( fd, buffer, 0, buffer.length, 0 )
        if( length > max_bytes ) throw new Error( `Oversized host session file: ${ path }` )
        return buffer.subarray( 0, length ).toString( `utf8` )
    } finally {
        closeSync( fd )
    }

}

/**
 * Atomically replace a 0600 file: readers never see a partial write.
 * @param {string} path - Destination
 * @param {string} content - File content
 * @param {number} [mode=0o600] - File mode
 */
export const write_private_file = ( path, content, mode = 0o600 ) => {

    const temporary = `${ path }.${ process.pid }.tmp`
    writeFileSync( temporary, content, { mode, flag: `wx` } )
    renameSync( temporary, path )

}

/** Give every real dir of ours below `path` back u+rwx; lstat only, links never followed. */
const restore_access = path => {

    const status = lstatSync( path )
    if( status.isSymbolicLink() || !status.isDirectory() || status.uid !== process.getuid() ) return
    chmodSync( path, status.mode & 0o7777 | 0o700 )
    for( const name of readdirSync( path ) ) {
        try {
            restore_access( join( path, name ) )
        } catch {
            // Gone or foreign: rmSync reports what really blocks
        }
    }

}

/**
 * rmSync -rf, retried once after restoring u+rwx on our own dirs: an agent's
 * `chmod 000` subdir (EACCES) must not strand the tree.
 * @param {string} path - Tree to remove
 */
export const remove_tree = path => {
    try {
        rmSync( path, { recursive: true, force: true } )
    } catch ( error ) {
        if( ![ `EACCES`, `EPERM` ].includes( error.code ) ) throw error
        restore_access( path )
        rmSync( path, { recursive: true, force: true } )
    }
}
