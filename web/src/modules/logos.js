/**
 * Repository logos: a model on the host picks each repository's own (src/web_host/logos.js)
 * and `fleet.logos` lists them as `{ [repo_key]: id }`.
 * They come as they are in the repository, so they are made to fit here: empty borders go,
 * and one that would vanish on a card gets a tile behind it.
 */

// Three pixels for each one shown, for sharp phones
const SIZE = 96
// Corners of an app icon are this empty at most (a circle: 0.21)
const CLEAR = 0.12
const NEAR_WHITE = 0.8

/**
 * What its pixels say about a logo.
 * @param {Uint8ClampedArray} pixels - RGBA of a square
 * @param {number} size - The square's side
 * @returns {{ box: { left: number, top: number, side: number }|null, tile: 'light'|'dark'|null }} `box`: the smallest
 * square around the logo, null when there is nothing; `tile`: what goes behind it, null for one that fills its square
 */
export const measure_logo = ( pixels, size ) => {

    let [ left, top, right, bottom, visible, solid, light ] = [ size, size, -1, -1, 0, 0, 0 ]
    for( let at = 0; at < size * size; at++ ) {
        const alpha = pixels[ at * 4 + 3 ]
        if( alpha < 16 ) continue
        const [ x, y ] = [ at % size, Math.floor( at / size ) ]
        left = Math.min( left, x )
        right = Math.max( right, x )
        top = Math.min( top, y )
        bottom = Math.max( bottom, y )
        visible += 1
        if( alpha >= 128 ) solid += 1
        light += ( 0.2126 * pixels[ at * 4 ] + 0.7152 * pixels[ at * 4 + 1 ] + 0.0722 * pixels[ at * 4 + 2 ] ) / 255
    }
    if( right < 0 ) return { box: null, tile: null }

    // Wide or tall ones stay centered in their square
    const side = Math.max( right - left, bottom - top ) + 1
    const box = { left: ( left + right + 1 - side ) / 2, top: ( top + bottom + 1 - side ) / 2, side }
    if( 1 - solid / side ** 2 <= CLEAR ) return { box, tile: null }
    return { box, tile: light / visible > NEAR_WHITE ? `dark` : `light` }

}

const draw = ( image, { left = 0, top = 0, side = SIZE } = {} ) => {
    const canvas = Object.assign( document.createElement( `canvas` ), { width: SIZE, height: SIZE } )
    const context = canvas.getContext( `2d`, { willReadFrequently: true } )
    const { naturalWidth: width, naturalHeight: height } = image
    context.imageSmoothingQuality = `high`
    // The whole image in the square first; `box` then says which part of that fills it
    const zoom = SIZE / side
    const fit = SIZE / Math.max( width, height ) * zoom
    context.drawImage( image, ( SIZE * zoom - width * fit ) / 2 - left * zoom, ( SIZE * zoom - height * fit ) / 2 - top * zoom, width * fit, height * fit )
    return { canvas, context }
}

const show = async src => {
    const image = new Image()
    image.src = src
    await image.decode()
    return image
}

// An SVG may leave its size out, and some browsers then have none to draw it at
const show_logo = async ( src, read = async () => ( await fetch( src ) ).text() ) => {
    const image = await show( src )
    if( image.naturalWidth ) return image
    const svg = await read()
    const sized = svg.replace( /<svg\b[^>]*/, tag => `<svg width="${ SIZE }" height="${ SIZE }"${ tag.slice( 4 ).replace( /\s(width|height)\s*=\s*("[^"]*"|'[^']*')/g, `` ) }` )
    return show( `data:image/svg+xml,${ encodeURIComponent( sized ) }` )
}

const prepare = async id => {
    const image = await show_logo( `/api/logos/${ id }` )
    const { box, tile } = measure_logo( draw( image ).context.getImageData( 0, 0, SIZE, SIZE ).data, SIZE )
    return box && { src: draw( image, box ).canvas.toDataURL( `image/png` ), tile }
}

// At the smaller size every image fits in a request (protocol MAX_LOGO_CHARACTERS)
const UPLOAD_SIZES = [ SIZE, 64 ]
const MAX_UPLOAD_CHARACTERS = 28_000

/**
 * Someone's own image as the small picture the host keeps: whatever it was, it is a PNG without empty borders now.
 * @param {File} file - Any image this browser can show
 * @returns {Promise<string>} Base64; throws when there is nothing to show
 */
export const picture_of = async file => {
    const src = URL.createObjectURL( file )
    try {
        const image = await show_logo( src, () => file.text() ).catch( () => {
            throw new Error( `this browser can't show that file` )
        } )
        const { box } = measure_logo( draw( image ).context.getImageData( 0, 0, SIZE, SIZE ).data, SIZE )
        if( !box ) throw new Error( `the image is empty` )
        const { canvas } = draw( image, box )
        const pictures = UPLOAD_SIZES.map( size => {
            const small = Object.assign( document.createElement( `canvas` ), { width: size, height: size } )
            const context = small.getContext( `2d` )
            context.imageSmoothingQuality = `high`
            context.drawImage( canvas, 0, 0, size, size )
            return small.toDataURL( `image/png` ).split( `,` )[ 1 ]
        } )
        return pictures.find( picture => picture.length <= MAX_UPLOAD_CHARACTERS )
    } finally {
        URL.revokeObjectURL( src )
    }
}

// Id → its promise: every card of a repository shares one, and an id's content never changes
const preparing = new Map()
// Id → what came of it, so a card that comes back has its logo at once
const ready = new Map()

/**
 * A logo that was loaded before.
 * @param {string} id - From `fleet.logos`
 * @returns {{ src: string, tile: 'light'|'dark'|null }|null|undefined} Null when it can't be shown, undefined while it was never loaded
 */
export const ready_logo = id => ready.get( id )

/**
 * Get a logo ready to show, at any size up to 32px.
 * @param {string} id - From `fleet.logos`
 * @returns {Promise<void>} Once ready_logo knows it
 */
export const load_logo = id => {
    if( !preparing.has( id ) ) preparing.set( id, prepare( id ).catch( () => {
        // Offline, say: whoever asks next tries again
        preparing.delete( id )
        return null
    } ).then( logo => {
        ready.set( id, logo )
    } ) )
    return preparing.get( id )
}
