import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { security_headers } from './headers.js'

const PICTURE_NAME = /^([a-f0-9]{12})(?:-still)?\.svg$/

// Drawn by a model: opened as a page of its own it may style itself, and nothing else
const PICTURE_POLICY = `default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; sandbox`

/**
 * Serve a repository's picture, or its still copy.
 * @param {import('node:http').IncomingMessage} request - GET or HEAD
 * @param {import('node:http').ServerResponse} response
 * @param {Object} options
 * @param {string} options.name - `<id>.svg` or `<id>-still.svg`
 * @param {string} options.state_dir - Bridge state dir; the host writes `pictures/<name>`
 * @param {Object} [options.pictures] - The pictures this person may see, from their own view of the fleet
 * @returns {Promise<boolean>} Whether there was one
 */
export const serve_picture = async ( request, response, { name, state_dir, pictures = {} } ) => {

    const [ , id ] = name.match( PICTURE_NAME ) || []
    if( !id || !Object.values( pictures ).some( ( { earlier = [], ...current } ) => [ current, ...earlier ].some( picture => picture.id === id ) ) ) return false

    const handle = await open( join( state_dir, `pictures`, name ), constants.O_RDONLY | constants.O_NOFOLLOW ).catch( () => null )
    if( !handle ) return false
    try {
        const body = await handle.readFile()
        // The name is the drawing's hash: what is behind it never changes, so nobody asks twice
        response.writeHead( 200, { ...security_headers, 'Content-Security-Policy': PICTURE_POLICY, 'Cache-Control': `private, max-age=31536000, immutable`, 'Content-Type': `image/svg+xml`, 'Content-Length': body.length } )
        response.end( request.method === `HEAD` ? undefined : body )
        return true
    } finally {
        await handle.close()
    }

}
