/** Images in messages: the host puts a line per file under the text, for the agent. */

// The block of file lines that ends a message (src/threads/attachments.js with_attachments)
const FILE_LINES = /(?:\n+\[Attached (?:image|file): [^\n]+\])+\s*$/
const IMAGE_LINE = /\n+\[Attached image: \/tmp\/babysit-attachments\/([0-9a-f]{12})\/([^\]\n/]+)\]/g

/** Where a stored image is served, by its content hash. */
export const image_url = sha256 => `/api/images/${ sha256.slice( 0, 12 ) }`

/** Whether a file name reads as an image the app can show. */
export const is_image_name = name => /\.(png|jpe?g|webp|gif)$/i.test( name )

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
