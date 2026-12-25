import { constants, readdirSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { IMAGE_SIGNATURES } from './bridge.js'
import { security_headers } from './headers.js'

const IMAGE_ID = /^[a-f0-9]{12}$/

/**
 * Serve one image somebody sent with a message.
 * @param {import('node:http').IncomingMessage} request - GET or HEAD
 * @param {import('node:http').ServerResponse} response
 * @param {Object} options
 * @param {string} options.id - Short hash, as in the message's text
 * @param {string} options.state_dir - Bridge state dir; the host writes `images/<owner>/<id>`
 * @param {Function} options.sees - ( owner ) => whether this person may see what they sent
 * @returns {Promise<boolean>} Whether there was one
 */
export const serve_image = async ( request, response, { id, state_dir, sees } ) => {

    if( !IMAGE_ID.test( id ) ) return false
    const root = join( state_dir, `images` )
    let owners = []
    try {
        owners = readdirSync( root ).filter( owner => sees( owner ) )
    } catch { /* no image yet */ }

    for( const owner of owners ) {
        const handle = await open( join( root, owner, id ), constants.O_RDONLY | constants.O_NOFOLLOW ).catch( () => null )
        if( !handle ) continue

        // The type comes from the bytes: nothing else is ever served as an image
        const stat = await handle.stat().catch( () => null )
        const { buffer } = stat?.isFile() && await handle.read( Buffer.alloc( 12 ), 0, 12, 0 ).catch( () => null ) || {}
        const type = buffer && IMAGE_SIGNATURES.find( ( { matches } ) => matches( buffer ) )
        if( !type ) {
            await handle.close()
            continue
        }

        // Kept by the browser, but asked for each time: another login must not see it
        const etag = `"${ id }"`
        const headers = { ...security_headers, 'Cache-Control': `private, no-cache`, ETag: etag, 'Content-Type': type.mime }
        // A proxy may have marked it weak
        const known = request.headers[ `if-none-match` ]?.includes( etag )
        if( known || request.method === `HEAD` ) {
            await handle.close()
            response.writeHead( known ? 304 : 200, known ? headers : { ...headers, 'Content-Length': stat.size } ).end()
            return true
        }

        response.writeHead( 200, { ...headers, 'Content-Length': stat.size } )
        const stream = handle.createReadStream( { start: 0 } )
        stream.on( `error`, () => response.destroy() )
        response.on( `close`, () => stream.destroy() )
        stream.pipe( response )
        return true
    }

    return false

}
