/** Images in messages: the host puts a line per file under the text, for the agent. */

// The block of file lines that ends a message (src/threads/attachments.js with_attachments)
const FILE_LINES = /(?:\n+\[Attached (?:image|file): \/tmp\/babysit-attachments\/[0-9a-f]{12}\/[^\]\n/]+\])+\s*$/
const IMAGE_LINE = /\n+\[Attached image: \/tmp\/babysit-attachments\/([0-9a-f]{12})\/([^\]\n/]+)\]/g

const FILE_LINE = /\[Attached (image|file): \/tmp\/babysit-attachments\/([0-9a-f]{12})\/([^\]\n/]+?)(?: \([\d.]+ [KM]B\))?\]/

/** Roughly the line the host puts under the text for a file; never shorter than the real one. */
export const file_line = name => `[Attached image: /tmp/babysit-attachments/123456789012/${ name } (1000.0 MB)]`

/** Where a stored image is served, by its content hash. */
export const image_url = sha256 => `/api/images/${ sha256.slice( 0, 12 ) }`

/** Whether a file name reads as an image the app can show. */
export const is_image_name = name => /\.(png|jpe?g|webp|gif)$/i.test( name )

/**
 * Take a message that still waits apart: its words, and every file it takes along.
 * @param {string} text - Message as the host holds it
 * @returns {{ text: string, files: { name: string, line: string, preview: string|null }[] }}
 */
export const read_files = text => {
    const [ lines ] = text?.match( FILE_LINES ) || []
    if( !lines ) return { text, files: [] }
    const files = lines.trim().split( /\n+/ ).flatMap( line => {
        const [ , kind, hash, name ] = line.match( FILE_LINE ) || []
        return name ? [ { name, line, preview: kind === `image` ? image_url( hash ) : null } ] : []
    } )
    return { text: text.slice( 0, -lines.length ), files }
}

/** A message with the files it named before: an edit keeps their lines as they were. */
export const with_kept_files = ( text, items ) => {
    const lines = items.flatMap( ( { line } ) => line || [] )
    return lines.length ? `${ text }\n\n${ lines.join( `\n` ) }` : text
}

/**
 * Take a message apart: its words, and the images sent with it.
 * @param {string} text - Message as the agent got it
 * @returns {{ text: string, images: { name: string, src: string }[] }}
 */
export const read_images = text => {
    const [ lines ] = text?.match( FILE_LINES ) || []
    if( !lines ) return { text, images: [] }
    const images = [ ...lines.matchAll( IMAGE_LINE ) ].map( ( [ , hash, name ] ) => ( { name, src: image_url( hash ) } ) )
    return { text: text.slice( 0, -lines.length ) + lines.replace( IMAGE_LINE, `` ), images }
}
