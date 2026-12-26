import { chmodSync, closeSync, constants, copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, rmSync, unlinkSync } from 'fs'
import { open } from 'fs/promises'
import { dirname, join } from 'path'
import { Readable } from 'stream'

import { docker_command_prefix } from '../docker/run.js'
import { run } from '../utils/exec.js'
import { UPLOAD_FILE, UPLOAD_TTL_MS } from '../web_bridge/protocol.js'
import { FileError, reuse_file, store_file } from './files.js'

/**
 * Web message attachments. The web spools `requests/uploads/<uuid>.<ext>`, a
 * text request names the uuids (or the sha256 of a file the host already
 * stores), and the monitor
 *
 *   1. pins the spool (a real dir we own, never a symlink: the web container can swap it)
 *   2. streams each upload from an O_NOFOLLOW fd (regular, nlink 1, within the size
 *      limit) into the host store (files.js), then unlinks the spool entry
 *   3. copies it to /tmp/babysit-attachments/<short hash>/<name> in the container
 *
 * The host hashes the bytes and picks every path; a name from the web is
 * reduced to a safe one first.
 */

export const CONTAINER_DIR = `/tmp/babysit-attachments`
const COPY_TIMEOUT_MS = 5 * 60_000

const MAGIC = {
    png: bytes => bytes.subarray( 0, 8 ).equals( Buffer.from( [ 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a ] ) ),
    jpg: bytes => bytes[ 0 ] === 0xff && bytes[ 1 ] === 0xd8 && bytes[ 2 ] === 0xff,
    gif: bytes => /^GIF8[79]a$/.test( bytes.subarray( 0, 6 ).toString( `latin1` ) ),
    webp: bytes => bytes.subarray( 0, 4 ).toString( `latin1` ) === `RIFF` && bytes.subarray( 8, 12 ).toString( `latin1` ) === `WEBP`,
}

/**
 * Whether bytes start like the claimed image type.
 * @param {Buffer} bytes - At least the first 12 bytes
 * @param {string} type - png | jpg | webp | gif
 * @returns {boolean}
 */
export const magic_matches = ( bytes, type ) => Boolean( MAGIC[ type ]?.( bytes ) )

const NO_FOLLOW = constants.O_NOFOLLOW || 0
const same_entry = ( a, b ) => a.dev === b.dev && a.ino === b.ino
const own_uid = () => process.getuid?.() ?? null

/**
 * Pin a spool directory. The sealed web container can swap `requests/uploads`
 * for a symlink to any host dir, so every host operation on it starts here:
 * a real directory (never a symlink) owned by us. Returns a `check()` that
 * throws once the directory was replaced, called right before each operation.
 * @param {string} directory - Spool or staging directory
 * @returns {{ check: Function }} Throws when the directory is unsafe
 */
export const pin_directory = directory => {
    const pinned = lstatSync( directory )
    const uid = own_uid()
    if( pinned.isSymbolicLink() || !pinned.isDirectory() ) throw new Error( `Upload spool is not a directory` )
    if( uid !== null && pinned.uid !== uid ) throw new Error( `Upload spool has an unexpected owner` )
    const check = () => {
        const current = lstatSync( directory )
        if( current.isSymbolicLink() || !same_entry( current, pinned ) ) throw new Error( `Upload spool was replaced` )
    }
    return { check }
}

// Image type of a file by its magic bytes, or null: agents are told which files are images
const image_type = descriptor => {
    const head = Buffer.alloc( 12 )
    const length = readSync( descriptor, head, 0, 12, 0 )
    return Object.keys( MAGIC ).find( type => magic_matches( head.subarray( 0, length ), type ) ) || null
}

/**
 * Image type of a stored file.
 * @param {string} path - File on the host
 * @returns {string|null} png | jpg | gif | webp, or null for anything else
 */
export const image_type_at = path => {
    const descriptor = openSync( path, constants.O_RDONLY | NO_FOLLOW )
    try {
        return image_type( descriptor )
    } finally {
        closeSync( descriptor )
    }
}

// Open one spooled upload without following links; every check is on the fd itself
const open_upload = async path => {
    let handle
    try {
        handle = await open( path, constants.O_RDONLY | NO_FOLLOW | constants.O_NONBLOCK )
    } catch ( error ) {
        throw new FileError( error.code === `ENOENT` ? `Attachment not found or expired` : `Attachment is not a plain file` )
    }
    const entry = await handle.stat()
    const uid = own_uid()
    if( entry.isFile() && entry.nlink === 1 && ( uid === null || entry.uid === uid ) ) return handle
    await handle.close()
    throw new FileError( `Attachment is not a plain file` )
}

// Our own reads, not createReadStream: Bun closes a borrowed descriptor when a stream fails
const READ_BYTES = 256 * 1_024
async function* chunks_of( handle ) {
    while( true ) {
        const { bytesRead, buffer } = await handle.read( Buffer.allocUnsafe( READ_BYTES ), 0, READ_BYTES, null )
        if( !bytesRead ) return
        yield buffer.subarray( 0, bytesRead )
    }
}

/**
 * Take one upload out of the spool: read from its O_NOFOLLOW fd (never moved or
 * copied by path), its entry unlinked first under the pinned directory. Stored or
 * refused, nothing can send it again.
 * @param {string} uploads - Bridge uploads directory
 * @param {string} id - Upload id
 * @param {Function} store - async ( stream, spool name ) => result
 * @returns {Promise<*>} What `store` returned
 */
export const take_upload = async ( uploads, id, store ) => {

    let spool
    let entry
    try {
        spool = pin_directory( uploads )
        // Regular files only, by lstat-derived dirent type
        entry = readdirSync( uploads, { withFileTypes: true } ).find( candidate => candidate.isFile() && UPLOAD_FILE.exec( candidate.name )?.[ 1 ] === id )
    } catch { /* No spool, or not one we trust: same answer as a missing upload */ }
    if( !entry ) throw new FileError( `Attachment not found or expired` )

    const source = join( uploads, entry.name )
    spool.check()
    const handle = await open_upload( source )
    try {
        // Whoever removes the entry owns the upload: two monitors can't both send it
        try {
            spool.check()
            unlinkSync( source )
        } catch {
            throw new FileError( `Attachment not found or expired` )
        }
        return await store( Readable.from( chunks_of( handle ) ), entry.name )
    } finally {
        await handle.close()
    }

}

/**
 * Take one attachment into the host store. A stored file only refreshes its last use.
 * @param {string} uploads - Bridge uploads directory
 * @param {string|Object} attachment - Upload id, `{ id, name }` or `{ sha256, name }`
 * @param {Object} options
 * @param {{ max_mb: number, keep_days: number, store_gb: number }} options.limits - Web prefs `files`
 * @param {string} [options.user] - Who sends it (missing = admin)
 * @param {string} [options.root] - Store directory
 * @returns {Promise<{ sha256: string, name: string, size: number, path: string, image: boolean }>} Stored file
 */
export const claim_attachment = async ( uploads, attachment, { limits, user, root } ) => {

    const { id, name, sha256 } = typeof attachment === `string` ? { id: attachment } : attachment
    const file = sha256
        ? reuse_file( sha256, name, { limits, user, root } )
        : await take_upload( uploads, id, ( stream, spool_name ) => store_file( stream, name || spool_name, { limits, user, root } ) )
    return { ...file, image: Boolean( image_type_at( file.path ) ) }

}

/**
 * Free the uploads of a message that will never be sent, or they fill the
 * spool until they expire.
 * @param {string} uploads - Bridge uploads directory
 * @param {Array<string|Object>} [attachments] - As in claim_attachment
 */
export const discard_uploads = ( uploads, attachments = [] ) => {
    const ids = attachments.map( attachment => attachment.id || attachment )
    try {
        const spool = pin_directory( uploads )
        const names = readdirSync( uploads, { withFileTypes: true } )
            .filter( entry => entry.isFile() && ids.includes( UPLOAD_FILE.exec( entry.name )?.[ 1 ] ) )
            .map( entry => entry.name )
        for( const name of names ) {
            spool.check()
            rmSync( join( uploads, name ), { force: true } )
        }
    } catch { /* No spool, or not one we trust: the expiry sweep is the fallback */ }
}

/**
 * Copy stored files into the container; returns the container paths. The hash
 * folder keeps two different files with one name apart.
 * @param {string} container_id - Session container
 * @param {Object[]} files - claim_attachment results
 * @param {Object} [options] - `{ run_command }` seam
 * @returns {Promise<string[]>}
 */
export const copy_attachments = async ( container_id, files, { run_command = run } = {} ) => {
    const [ command, ...prefix ] = docker_command_prefix()
    const targets = files.map( ( { sha256, name } ) => `${ CONTAINER_DIR }/${ sha256.slice( 0, 12 ) }/${ name }` )
    await run_command( command, [ ...prefix, `exec`, `--user`, `node`, container_id, `mkdir`, `-p`, ...targets.map( target => dirname( target ) ) ], {}, 15_000 )
    for( const [ index, file ] of files.entries() ) await run_command( command, [ ...prefix, `cp`, file.path, `${ container_id }:${ targets[ index ] }` ], {}, COPY_TIMEOUT_MS )
    return targets
}

/**
 * Lay stored files out as they go into a container that is still to start: one folder
 * for one `docker cp`. Linked, so nothing is written twice.
 * @param {Object[]} files - claim_attachment results
 * @param {string} directory - Private folder; whoever calls removes it
 * @returns {string} The folder to copy to CONTAINER_DIR
 */
export const stage_files = ( files, directory ) => {
    const staged = join( directory, `attachments` )
    // The agent's own user adds the files of later messages, whatever our umask
    const open_folder = path => {
        mkdirSync( path, { recursive: true } )
        chmodSync( path, 0o777 )
    }
    mkdirSync( directory, { recursive: true, mode: 0o700 } )
    open_folder( staged )
    for( const { sha256, name, path } of files ) {
        const folder = join( staged, sha256.slice( 0, 12 ) )
        const target = join( folder, name )
        open_folder( folder )
        if( existsSync( target ) ) continue
        try {
            linkSync( path, target )
        } catch {
            copyFileSync( path, target )
        }
    }
    return staged
}

const readable_size = bytes => bytes >= 1_024 ** 2 ? `${ ( bytes / 1_024 ** 2 ).toFixed( 1 ) } MB` : `${ Math.max( 1, Math.round( bytes / 1_024 ) ) } KB`

/**
 * The message the agent reads: the person's text plus one line per file.
 * @param {string} text - Message
 * @param {Object[]} files - `{ path, size, image }`, paths inside the container
 * @returns {string}
 */
export const with_attachments = ( text, files ) => files.length
    ? `${ text }\n\n${ files.map( ( { path, size, image } ) => image ? `[Attached image: ${ path }]` : `[Attached file: ${ path } (${ readable_size( size ) })]` ).join( `\n` ) }`
    : text

/**
 * Drop uploads never sent within UPLOAD_TTL_MS. Only regular files named like
 * an upload, in a pinned real directory, are ever unlinked: a spool swapped
 * for a symlink to a host dir is skipped whole.
 * @param {string} directory - Upload spool
 * @param {number} [now=Date.now()] - Epoch ms
 * @returns {number} Files removed
 */
export const sweep_expired = ( directory, now = Date.now() ) => {
    let removed = 0
    let spool
    let entries = []
    try {
        spool = pin_directory( directory )
        entries = readdirSync( directory, { withFileTypes: true } )
    } catch {
        return 0
    }
    for( const entry of entries ) {
        if( !entry.isFile() || !UPLOAD_FILE.test( entry.name ) ) continue
        const path = join( directory, entry.name )
        try {
            const details = lstatSync( path )
            if( !details.isFile() || now - details.mtimeMs <= UPLOAD_TTL_MS ) continue
            spool.check()
            unlinkSync( path )
            removed += 1
        } catch { /* raced with a claim or another sweeper, or the spool was swapped */ }
    }
    return removed
}
