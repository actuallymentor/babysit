import { chmodSync, closeSync, constants, copyFileSync, existsSync, fstatSync, mkdirSync, openSync, readSync, readdirSync, renameSync, rmSync, statSync } from 'fs'
import { join } from 'path'

import { docker_command_prefix } from '../docker/run.js'
import { run } from '../utils/exec.js'
import { WEB_HOST_DIR } from '../utils/paths.js'
import { ATTACHMENT_MAX_BYTES, ATTACHMENT_TYPES, UPLOAD_FILE, UPLOAD_TTL_MS } from '../web_bridge/protocol.js'

/**
 * Web image attachments: the web spools `requests/uploads/<uuid>.<ext>`, a
 * text request names the uuids, and the monitor
 *
 *   1. claims each file by rename into host staging (~/.babysit/web-host/attachments)
 *   2. checks it is a private-enough regular file of the right size and magic bytes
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

// Move, or copy + remove across filesystems
const move = ( from, to ) => {
    try {
        renameSync( from, to )
    } catch ( error ) {
        if( error.code !== `EXDEV` ) throw error
        copyFileSync( from, to, constants.COPYFILE_EXCL )
        rmSync( from, { force: true } )
    }
}

/**
 * Check a staged file: regular, single link, ≤ ATTACHMENT_MAX_BYTES, magic bytes.
 * @param {string} path - Staged path
 * @param {string} type - Claimed type
 * @returns {void} Throws with a message safe to show
 */
export const validate_attachment = ( path, type ) => {
    const descriptor = openSync( path, constants.O_RDONLY | ( constants.O_NOFOLLOW || 0 ) | constants.O_NONBLOCK )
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

/**
 * Claim and validate one uploaded attachment into host staging.
 * @param {string} uploads - Bridge uploads directory
 * @param {string} id - Attachment uuid
 * @param {Object} [options] - `{ staging }`
 * @returns {{ id: string, type: string, path: string, name: string }} Staged file
 */
export const claim_attachment = ( uploads, id, { staging = STAGING_DIR } = {} ) => {

    const type = ATTACHMENT_TYPES.find( candidate => existsSync( join( uploads, `${ id }.${ candidate }` ) ) )
    if( !type ) throw new Error( `Attachment not found or expired` )

    const name = `${ id }.${ type }`
    if( !UPLOAD_FILE.test( name ) ) throw new Error( `Invalid attachment` )

    mkdirSync( staging, { recursive: true, mode: 0o700 } )
    const path = join( staging, name )
    if( existsSync( path ) ) throw new Error( `Attachment already used` )
    move( join( uploads, name ), path )

    try {
        validate_attachment( path, type )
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
 * Drop uploads and staged files older than UPLOAD_TTL_MS.
 * @param {string[]} directories - Upload spool and staging
 * @param {number} [now=Date.now()] - Epoch ms
 * @returns {number} Files removed
 */
export const sweep_expired = ( directories, now = Date.now() ) => {
    let removed = 0
    for( const directory of directories ) {
        let names = []
        try {
            names = readdirSync( directory )
        } catch {
            continue
        }
        for( const name of names ) {
            const path = join( directory, name )
            try {
                if( now - statSync( path ).mtimeMs > UPLOAD_TTL_MS ) {
                    rmSync( path, { force: true } )
                    removed += 1
                }
            } catch { /* raced with another sweeper */ }
        }
    }
    return removed
}
