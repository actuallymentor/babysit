import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { IMAGE_SIGNATURES } from './bridge.js'
import { security_headers } from './headers.js'

const LOGO_ID = /^[a-f0-9]{12}$/

// From a repository, so anybody's file: opened as a page of its own an SVG may style itself, and nothing else
const LOGO_POLICY = `default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; sandbox`

/**
 * Serve a repository's logo.
 * @param {import('node:http').IncomingMessage} request - GET or HEAD
 * @param {import('node:http').ServerResponse} response
 * @param {Object} options
 * @param {string} options.id - Hash of its content
 * @param {string} options.state_dir - Bridge state dir; the host writes `logos/<id>`
 * @param {Object} [options.logos] - The logos this person may see, from their own view of the fleet
 * @returns {Promise<boolean>} Whether there was one
 */
export const serve_logo = async ( request, response, { id, state_dir, logos } ) => {

    if( !LOGO_ID.test( id ) || !Object.values( logos || {} ).includes( id ) ) return false

    const handle = await open( join( state_dir, `logos`, id ), constants.O_RDONLY | constants.O_NOFOLLOW ).catch( () => null )
    if( !handle ) return false
    try {
        // Kept by the browser, but asked for each time: another login must not see it.
        // A proxy may have marked the tag weak
        const etag = `"${ id }"`
        const headers = { ...security_headers, 'Content-Security-Policy': LOGO_POLICY, 'Cache-Control': `private, no-cache`, ETag: etag }
        if( request.headers[ `if-none-match` ]?.includes( etag ) ) {
            response.writeHead( 304, headers ).end()
            return true
        }

        const body = await handle.readFile()
        // The type comes from the bytes; what is no image we know can only be an SVG
        const mime = IMAGE_SIGNATURES.find( ( { matches } ) => matches( body ) )?.mime || `image/svg+xml`
        response.writeHead( 200, { ...headers, 'Content-Type': mime, 'Content-Length': body.length } )
        response.end( request.method === `HEAD` ? undefined : body )
        return true
    } finally {
        await handle.close()
    }

}
