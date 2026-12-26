import { claim_attachment, CONTAINER_DIR, with_attachments } from '../threads/attachments.js'
import { FileError, give_file } from '../threads/files.js'
import { publish_image } from '../threads/images.js'
import { log } from '../utils/log.js'
import { web_bridge_paths } from '../web_bridge/paths.js'
import { MAX_TEXT_BYTES, UPLOAD_TTL_MS, message_text, with_message_text } from '../web_bridge/protocol.js'

/**
 * Files on their way in with a host request (a launch, fork, wake, queue item or
 * answer). They are stored the moment the request arrives, since an upload lives an
 * hour and a scheduled thread may wait for weeks. From then on the message's text names
 * them; whoever delivers it copies them in (named_files.js).
 */

// A voice message's mark grows once it is transcribed
const VOICE_ROOM = 64

/**
 * @param {Object} options
 * @param {string} options.bridge_dir - Web bridge root
 * @param {string} [options.files_root] - File store
 * @param {Function} options.limits - () => web prefs `files`
 * @param {Function} [options.now=Date.now] - Clock seam
 * @returns {Function} async ( request, { user, owner } ) => `{ request, hand_over }`: files named in the text (a voice message: of its sends), and what to call once the host accepted it
 */
export const create_intake = ( { bridge_dir, files_root, limits, now = Date.now } ) => {

    // An upload can be taken once, but every agent of a group launch names it, so does every repo
    // of a launch in several (those arrive together), and so does a retry after a refusal: what it
    // became, or is becoming, for as long as the upload would have lived
    const taken = new Map()

    const claim = ( source, user ) => claim_attachment( web_bridge_paths( bridge_dir ).uploads, source, { limits: limits(), user, root: files_root } )

    // The first request to name an upload takes it; the others wait for what it became
    const take_once = ( file, key, user ) => {
        const stored = claim( file, user )
        taken.set( key, { stored, at: now() } )
        // Nothing came of it: the next request looks for itself
        stored.catch( () => taken.get( key )?.stored === stored && taken.delete( key ) )
        return stored
    }

    const take = async ( file, user ) => {
        const key = `${ user }/${ file.id }`
        const known = taken.get( key )
        try {
            if( file.id && !known ) return await take_once( file, key, user )
            const { sha256 } = known ? await known.stored : file
            return await claim( known ? { sha256, name: file.name } : file, user )
        } catch ( error ) {
            // Said by name: one of twenty is hard to guess
            if( error instanceof FileError ) throw new FileError( /not found|no longer/.test( error.message ) ? `${ file.name } is no longer on the server. Attach it again` : `${ file.name }: ${ error.message }` )
            throw error
        }
    }

    const offer = ( stored, owner ) => {
        try {
            if( stored.image ) publish_image( stored, owner, { bridge_dir } )
        } catch ( error ) {
            // The next publish pass offers it again
            log.debug( `Image not offered to the web: ${ error.message }` )
        }
    }

    return async ( { files, ...request }, { user, owner } ) => {

        for( const [ key, { at } ] of taken ) if( now() - at > UPLOAD_TTL_MS ) taken.delete( key )

        // Stored ones first: taking them marks them in use, so a new upload can't push them out
        const stored = new Map()
        for( const file of [ ...files ].sort( ( first, second ) => Boolean( second.sha256 ) - Boolean( first.sha256 ) ) ) {
            stored.set( file, await take( file, user ) )
        }

        const named = files.map( file => stored.get( file ) ).map( file => ( { ...file, path: `${ CONTAINER_DIR }/${ file.sha256.slice( 0, 12 ) }/${ file.name }` } ) )
        const add = send => {
            const text = with_attachments( message_text( send ), named )
            if( Buffer.byteLength( text ) > MAX_TEXT_BYTES - ( request.kind === `voice` ? VOICE_ROOM : 0 ) ) throw new FileError( `The message is too long to go with its files. Shorten it` )
            return with_message_text( send, text )
        }
        const complete = request.kind === `voice` ? { ...request, sends: request.sends.map( add ) } : add( request )

        // The admin writing in a colleague's thread hands the files over with the message, never with a refused one
        const hand_over = () => {
            for( const file of stored.values() ) {
                if( owner !== user ) give_file( file.sha256, file.name, owner, { root: files_root } )
                for( const person of new Set( [ user, owner ] ) ) offer( file, person )
            }
        }
        return { request: complete, hand_over }

    }

}
