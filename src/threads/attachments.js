import { chmodSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'

import { docker_command_prefix } from '../docker/run.js'
import { run } from '../utils/exec.js'
import { WEB_HOST_DIR } from '../utils/paths.js'
import { ATTACHMENT_MAX_BYTES, ATTACHMENT_TYPES, UPLOAD_FILE, UPLOAD_TTL_MS } from '../web_bridge/protocol.js'

/**
 * Web image attachments: the web spools `requests/uploads/<uuid>.<ext>`, a
 * text request names the uuids, and the monitor
 *
 *   1. pins the spool (a real dir we own, never a symlink: the web container can swap it)
 *   2. reads each file from an O_NOFOLLOW fd (regular, nlink 1, ≤ 5 MB, magic bytes)
 *      into host staging (~/.babysit/web-host/attachments), then unlinks the spool entry
 *   3. copies it to /tmp/babysit-attachments/<uuid>.<ext> in the container
 *
 * The host picks every path; requests carry ids only.
 */

export const STAGING_DIR = join( WEB_HOST_DIR, `attachments` )
export const CONTAINER_DIR = `/tmp/babysit-attachments`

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

/**
 * Check a staged file: regular, single link, ≤ ATTACHMENT_MAX_BYTES, magic bytes.
 * @param {string} path - Staged path
 * @param {string} type - Claimed type
 * @returns {void} Throws with a message safe to show
 */
export const validate_attachment = ( path, type ) => {
    const descriptor = openSync( path, constants.O_RDONLY | NO_FOLLOW | constants.O_NONBLOCK )
    try {
        const entry = fstatSync( descriptor )
        if( !entry.isFile() || entry.nlink !== 1 ) throw new Error( `Attachment is not a plain file` )
        if( entry.size <= 0 || entry.size > ATTACHMENT_MAX_BYTES ) throw new Error( `Attachment is empty or larger than 5 MB` )
        const head = Buffer.alloc( 12 )
        readSync( descriptor, head, 0, 12, 0 )
        if( !magic_matches( head, type ) ) throw new Error( `Attachment is not a ${ type } image` )
    } finally {
        closeSync( descriptor )
    }
}

// Read at most ATTACHMENT_MAX_BYTES from an open upload; one byte more means it grew past the cap
const read_bounded = descriptor => {
    const buffer = Buffer.alloc( ATTACHMENT_MAX_BYTES + 1 )
    let length = 0
    while( length < buffer.length ) {
        const read = readSync( descriptor, buffer, length, buffer.length - length, null )
        if( !read ) break
        length += read
    }
    if( length > ATTACHMENT_MAX_BYTES ) throw new Error( `Attachment is empty or larger than 5 MB` )
    return buffer.subarray( 0, length )
}

/**
 * Open one spooled upload without following links and take its bytes.
 * Regular, single link, owned by us, ≤ ATTACHMENT_MAX_BYTES, checked on the fd.
 * @param {string} path - `uploads/<uuid>.<ext>`, under a pinned directory
 * @returns {Buffer}
 */
const read_upload = path => {
    let descriptor
    try {
        descriptor = openSync( path, constants.O_RDONLY | NO_FOLLOW | constants.O_NONBLOCK )
    } catch ( error ) {
        throw new Error( error.code === `ENOENT` ? `Attachment not found or expired` : `Attachment is not a plain file` )
    }
    try {
        const entry = fstatSync( descriptor )
        const uid = own_uid()
        if( !entry.isFile() || entry.nlink !== 1 ||  uid !== null && entry.uid !== uid  ) throw new Error( `Attachment is not a plain file` )
        if( entry.size <= 0 || entry.size > ATTACHMENT_MAX_BYTES ) throw new Error( `Attachment is empty or larger than 5 MB` )
        return read_bounded( descriptor )
    } finally {
        closeSync( descriptor )
    }
}

/**
 * Claim and validate one uploaded attachment into host staging. Never moves
 * or copies by path: the bytes come from an O_NOFOLLOW fd into a fresh
 * staging file, then the spool entry is unlinked under the pinned directory.
 * @param {string} uploads - Bridge uploads directory
 * @param {string} id - Attachment uuid
 * @param {Object} [options] - `{ staging }`
 * @returns {{ id: string, type: string, path: string, name: string }} Staged file
 */
export const claim_attachment = ( uploads, id, { staging = STAGING_DIR } = {} ) => {

    let spool
    try {
        spool = pin_directory( uploads )
    } catch {
        throw new Error( `Attachment not found or expired` )
    }

    // Regular files only, by lstat-derived dirent type
    const entry = readdirSync( uploads, { withFileTypes: true } )
        .find( candidate => candidate.isFile() && UPLOAD_FILE.exec( candidate.name )?.[ 1 ] === id )
    if( !entry ) throw new Error( `Attachment not found or expired` )

    const { name } = entry
    const [ , , type ] = UPLOAD_FILE.exec( name )
    if( !ATTACHMENT_TYPES.includes( type ) ) throw new Error( `Invalid attachment` )

    mkdirSync( staging, { recursive: true, mode: 0o700 } )
    const path = join( staging, name )
    const source = join( uploads, name )

    spool.check()
    const bytes = read_upload( source )
    if( !magic_matches( bytes, type ) ) throw new Error( `Attachment is not a ${ type } image` )

    // wx: a second claim of the same id fails instead of overwriting
    try {
        writeFileSync( path, bytes, { flag: `wx`, mode: 0o600 } )
    } catch ( error ) {
        throw new Error( error.code === `EEXIST` ? `Attachment already used` : `Could not stage attachment` )
    }

    try {
        validate_attachment( path, type )
        spool.check()
        unlinkSync( source )
    } catch ( error ) {
        rmSync( path, { force: true } )
        throw error
    }

    // docker cp keeps the mode; the agent (node) must read a root-owned copy
    chmodSync( path, 0o644 )
    return { id, type, path, name }

}

/**
 * Copy staged files into the container; returns the container paths.
 * @param {string} container_id - Session container
 * @param {Object[]} staged - claim_attachment results
 * @param {Object} [options] - `{ run_command }` seam
 * @returns {Promise<string[]>}
 */
export const copy_attachments = async ( container_id, staged, { run_command = run } = {} ) => {
    const [ command, ...prefix ] = docker_command_prefix()
    await run_command( command, [ ...prefix, `exec`, `--user`, `node`, container_id, `mkdir`, `-p`, CONTAINER_DIR ], {}, 15_000 )
    const paths = []
    for( const file of staged ) {
        const target = `${ CONTAINER_DIR }/${ file.name }`
        await run_command( command, [ ...prefix, `cp`, file.path, `${ container_id }:${ target }` ], {}, 30_000 )
        rmSync( file.path, { force: true } )
        paths.push( target )
    }
    return paths
}

/**
 * The message the agent reads: the person's text plus the image paths.
 * @param {string} text - Message
 * @param {string[]} paths - Container paths
 * @returns {string}
 */
export const with_attachments = ( text, paths ) => paths.length
    ? `${ text }\n\n${ paths.map( path => `[Attached image: ${ path }]` ).join( `\n` ) }`
    : text

/**
 * Drop uploads and staged files older than UPLOAD_TTL_MS. Only regular files
 * named like an upload, in a pinned real directory, are ever unlinked: a
 * spool swapped for a symlink to a host dir is skipped whole.
 * @param {string[]} directories - Upload spool and staging
 * @param {number} [now=Date.now()] - Epoch ms
 * @returns {number} Files removed
 */
export const sweep_expired = ( directories, now = Date.now() ) => {
    let removed = 0
    for( const directory of directories ) {
        let spool
        let entries = []
        try {
            spool = pin_directory( directory )
            entries = readdirSync( directory, { withFileTypes: true } )
        } catch {
            continue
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
    }
    return removed
}
