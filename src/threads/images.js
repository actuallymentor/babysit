import { copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, renameSync, rmSync } from 'fs'
import { randomUUID } from 'crypto'
import { dirname, join } from 'path'

import { ADMIN_ID } from '../users/store.js'
import { log } from '../utils/log.js'
import { FILES_DIR } from '../utils/paths.js'
import { WEB_BRIDGE_DIR, web_bridge_paths } from '../web_bridge/paths.js'
import { image_type_at } from './attachments.js'
import { every_stored_file } from './files.js'

/**
 * Sent images, where the web can show them:
 *
 *   web-bridge/state/images/<owner>/<short hash>
 *
 * A folder per person: that is the whole access rule. The short hash is the one in
 * the path the agent reads, so a message's own text names its images. Each is a link
 * to the stored file: no extra disk, and it goes when the store drops the file.
 */
const IMAGE_NAME = /^[a-f0-9]{12}$/
const image_path = ( sha256, owner, bridge_dir ) => join( web_bridge_paths( bridge_dir ).images, owner, sha256.slice( 0, 12 ) )

/**
 * Offer a stored image to the web. Doing it again changes nothing.
 * @param {{ sha256: string, path: string }} file - Stored file
 * @param {string} [owner=ADMIN_ID] - Who sent it
 * @param {Object} [options] - `{ bridge_dir }`
 */
export const publish_image = ( { sha256, path }, owner = ADMIN_ID, { bridge_dir = WEB_BRIDGE_DIR } = {} ) => {
    const target = image_path( sha256, owner, bridge_dir )
    if( existsSync( target ) ) return
    mkdirSync( dirname( target ), { recursive: true, mode: 0o755 } )
    try {
        linkSync( path, target )
    } catch ( error ) {
        // The monitor and the dispatcher may both offer it
        if( error.code === `EEXIST` ) return
        // A bridge directory on another disk: a copy, in one step
        const temporary = `${ target }.${ randomUUID() }.tmp`
        try {
            copyFileSync( path, temporary )
            renameSync( temporary, target )
        } finally {
            rmSync( temporary, { force: true } )
        }
    }
}

// Content never changes under its hash: look at each file once
const known_types = new Map()
const is_image = ( sha256, path ) => {
    if( !known_types.has( sha256 ) ) known_types.set( sha256, Boolean( image_type_at( path ) ) )
    return known_types.get( sha256 )
}

// One file that can't be read or linked must not hold back the others: the next pass tries it again
const attempt = ( { sha256 }, action ) => {
    try {
        return action()
    } catch ( error ) {
        log.debug( `Image ${ sha256.slice( 0, 12 ) } not offered to the web: ${ error.message }` )
        return false
    }
}

/**
 * Make the web's images match the store: offer what is missing (also images sent
 * before previews existed), take away what the store dropped.
 * @param {Object} [options] - `{ root, bridge_dir }`
 */
export const sync_images = ( { root = FILES_DIR, bridge_dir = WEB_BRIDGE_DIR } = {} ) => {

    // Only finished ones: a copy under way has a longer name, and is its writer's.
    // Listed before the store is read: an image a monitor adds meanwhile is never taken for a leftover
    const { images } = web_bridge_paths( bridge_dir )
    const offered = existsSync( images )
        ? readdirSync( images, { withFileTypes: true } ).filter( entry => entry.isDirectory() ).flatMap( ( { name: owner } ) => readdirSync( join( images, owner ) ).filter( name => IMAGE_NAME.test( name ) ).map( name => join( images, owner, name ) ) )
        : []

    // Bytes that went missing are the store's to sort out
    const stored = every_stored_file( { root } )
        .map( file => ( { ...file, path: join( root, file.sha256 ) } ) )
        .filter( file => existsSync( file.path ) && attempt( file, () => is_image( file.sha256, file.path ) ) )

    // Leftovers first: a full disk must not keep them
    const wanted = new Set( stored.map( ( { sha256, owner } ) => image_path( sha256, owner, bridge_dir ) ) )
    offered.filter( path => !wanted.has( path ) ).forEach( path => rmSync( path, { force: true } ) )

    stored.forEach( file => attempt( file, () => publish_image( file, file.owner, { bridge_dir } ) ) )

}
