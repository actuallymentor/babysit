import { constants, readdirSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { parse_range } from './artifacts.js'
import { VOICE_ID } from './protocol.js'

const FOLDER = /^(admin|u_[a-f0-9]{12})$/

/**
 * Serve one recording, with ranges: iPhones play nothing without them.
 * @param {import('node:http').IncomingMessage} request - GET or HEAD
 * @param {import('node:http').ServerResponse} response
 * @param {Object} options
 * @param {string} options.id - Recording id
 * @param {string} options.state_dir - Bridge state dir; the host writes `voice/<owner>/<id>.m4a`
 * @param {Function} options.plays - ( owner ) => whether this person may play their recordings
 * @returns {Promise<boolean>} Whether there was one
 */
export const serve_recording = async ( request, response, { id, state_dir, plays } ) => {

    if( !VOICE_ID.test( id ) ) return false
    const root = join( state_dir, `voice` )
    let owners = []
    try {
        owners = readdirSync( root ).filter( name => FOLDER.test( name ) && plays( name ) )
    } catch { /* no recording yet */ }

    for( const owner of owners ) {
        const handle = await open( join( root, owner, `${ id }.m4a` ), constants.O_RDONLY | constants.O_NOFOLLOW ).catch( () => null )
        if( !handle ) continue

        const stat = await handle.stat()
        if( !stat.isFile() || !stat.size ) {
            await handle.close()
            continue
        }
        const { size } = stat
        const range = parse_range( request.headers.range, size )
        const headers = { 'Accept-Ranges': `bytes`, 'Content-Type': `audio/mp4`, 'Cache-Control': `no-store` }
        if( range === `unsatisfiable` ) {
            await handle.close()
            response.writeHead( 416, { ...headers, 'Content-Range': `bytes */${ size }` } ).end()
            return true
        }

        const { start, end } = range || { start: 0, end: size - 1 }
        response.writeHead( range ? 206 : 200, { ...headers, 'Content-Length': end - start + 1, ...range && { 'Content-Range': `bytes ${ start }-${ end }/${ size }` } } )
        if( request.method === `HEAD` ) {
            await handle.close()
            response.end()
            return true
        }
        const stream = handle.createReadStream( { start, end } )
        stream.on( `error`, () => response.destroy() )
        response.on( `close`, () => stream.destroy() )
        stream.pipe( response )
        return true
    }

    return false

}
