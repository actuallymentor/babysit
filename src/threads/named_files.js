import { log } from '../utils/log.js'
import { image_type_at } from './attachments.js'
import { every_stored_file, reuse_file, safe_file_name } from './files.js'

/**
 * A message names its files in its own text: one `[Attached …: PATH]` line each, at
 * the end (attachments.js `with_attachments`). A message that waits (a queue, a
 * scheduled launch, an answer) carries nothing else, so whoever delivers it reads the
 * files back from those lines and puts them in the container first.
 */

const FILE_LINES = /(?:\n+\[Attached (?:image|file): \/tmp\/babysit-attachments\/[0-9a-f]{12}\/[^\]\n/]+\])+\s*$/
const FILE_LINE = /^\[Attached (?:image|file): \/tmp\/babysit-attachments\/([0-9a-f]{12})\/([^\s\]/]+)/gm

/** A message's words alone, for titles and "did they say anything". */
export const without_files = text => text.replace( FILE_LINES, `` )

/**
 * The stored files a message names, ready for copy_attachments. Only from the lines at its
 * end: an answer starts with the agent's own question. And only this person's: anyone can type a path. One the store no longer has is left out.
 * @param {string} text - Message
 * @param {Object} options
 * @param {string} options.owner - Whose thread it is
 * @param {string} [options.root] - File store
 * @returns {{ sha256: string, name: string, size: number, path: string, image: boolean }[]}
 */
export const named_files = ( text, { owner, root } ) => {
    const named = [ ...( text.match( FILE_LINES )?.[ 0 ] || `` ).matchAll( FILE_LINE ) ].filter( ( [ , , name ] ) => safe_file_name( name ) === name )
    if( !named.length ) return []
    const stored = every_stored_file( { root } ).filter( file => file.owner === owner )
    return named.flatMap( ( [ , hash, name ] ) => {
        const match = stored.find( ( { sha256 } ) => sha256.startsWith( hash ) )
        if( !match ) {
            log.warn( `${ name } is no longer stored; the message goes without it` )
            return []
        }
        try {
            const file = reuse_file( match.sha256, name, { user: owner, root } )
            return [ { ...file, image: Boolean( image_type_at( file.path ) ) } ]
        } catch ( error ) {
            log.warn( `${ name } left out of the message: ${ error.message }` )
            return []
        }
    } )
}
