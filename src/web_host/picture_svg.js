import { createHash } from 'crypto'

/**
 * A repository's picture, as an AI answered it: checked, and made safe to show.
 * The web only ever shows it through <img>, where nothing in it can run or load;
 * this refuses the rest, and what would show as a broken image.
 */

export const MAX_SVG_CHARS = 24_000
// Words around the drawing are fine; a flood is not even searched
const MAX_ANSWER_CHARS = 100_000

const ELEMENTS = new Set( [ `svg`, `g`, `defs`, `style`, `title`, `desc`, `path`, `rect`, `circle`, `ellipse`, `line`, `polyline`, `polygon`, `linearGradient`, `radialGradient`, `stop`, `clipPath`, `mask`, `use`, `symbol` ] )

// One tag with well-formed attributes, name="value" or name='value'. No prefixes: one that is not declared breaks the whole image
const TAG = /^<(\/?)([a-zA-Z]+)((?:\s+(?:xmlns:|xml:)?[a-zA-Z_][\w.-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>$/
const ATTRIBUTE = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g

// Links and loads: only to a part of the same drawing. A CSS escape could spell one we don't see
const reaches_out = text => /\\|@import|&(?!(?:amp|lt|gt|quot|apos);)/i.test( text )
    || [ ...text.matchAll( /url\(\s*(.)(.?)/gi ) ].some( ( [ , first, second ] ) => ( /["']/.test( first ) ? second : first ) !== `#` )

// Cutting by a mask or clip path, as an attribute or in CSS
const CUTS = /(?:^|[^\w-])(?:-webkit-)?(?:mask|mask-image|clip-path)\s*[=:]/i
const CUTTERS = [ `mask`, `clipPath` ]

// Copies of one big shape add up as well
const MAX_COPIES = 60

// The frame is ours; what else the root says (`fill="none"`) belongs to the drawing
const ROOT = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"`
const FRAME = [ `viewBox`, `width`, `height`, `preserveAspectRatio` ]
const framed = attributes => [ ...attributes.matchAll( ATTRIBUTE ) ]
    .filter( ( [ , name ] ) => !FRAME.includes( name ) && !name.startsWith( `xmlns` ) )
    .reduce( ( root, [ attribute ] ) => `${ root } ${ attribute }`, ROOT )

/**
 * The drawing in a model's answer.
 * @param {string} answer - Model text; words or a code fence around the drawing are fine
 * @returns {{ svg: string, subject: string }} The clean drawing and what it says it shows; throws why it can't be used
 */
export const read_drawing = answer => {

    const said = String( answer ?? `` )
    if( said.length > MAX_ANSWER_CHARS ) throw new Error( `the answer is too big` )
    const found = said.match( /<svg[\s>][\s\S]*?<\/svg>/ )?.[ 0 ]
    if( !found ) throw new Error( `no drawing in the answer` )
    if( found.length > MAX_SVG_CHARS ) throw new Error( `the drawing is too big` )

    // `xlink:href` needs its namespace declared; plain `href` does the same without
    // Our own `!important` has to win: a picture that stands still, and reduced motion
    const source = found.replace( /<!--[\s\S]*?-->|\/\*[\s\S]*?\*\//g, `` ).replace( /!\s*important/gi, `` ).replace( /\sxlink:href(?=\s*=)/g, ` href` )
    if( /important/i.test( source ) ) throw new Error( `the drawing insists on moving` )
    if( ( source.match( /<use\b/g ) || [] ).length > MAX_COPIES ) throw new Error( `the drawing has too many copies` )
    const open = []
    let subject = ``

    // Tags and the text between them, in turn
    for( const [ part ] of source.matchAll( /<[^>]*>|[^<]+/g ) ) {

        if( part[ 0 ] !== `<` ) {
            if( open.at( -1 )?.name === `title` ) subject = part.replace( /\s+/g, ` ` ).trim().slice( 0, 80 )
            if( open.at( -1 )?.name === `style` && CUTS.test( part ) ) throw new Error( `the drawing cuts from its style` )
            if( reaches_out( part ) ) throw new Error( `the drawing loads something` )
            continue
        }

        const [ , closes, name, attributes, empty ] = part.match( TAG ) || []
        if( !name || !ELEMENTS.has( name ) ) throw new Error( `the drawing has ${ part.slice( 0, 40 ) }` )
        if( closes ) {
            if( attributes || empty || open.pop()?.name !== name ) throw new Error( `the drawing is not valid XML` )
            continue
        }

        const names = []
        for( const [ , attribute, double, single ] of attributes.matchAll( ATTRIBUTE ) ) {
            const value = double ?? single
            if( /^on/i.test( attribute ) || reaches_out( value ) || /href$/i.test( attribute ) && value[ 0 ] !== `#` ) throw new Error( `the drawing has ${ attribute }` )
            names.push( attribute )
        }
        // Twice the same one breaks the whole image in a browser
        if( new Set( names ).size !== names.length ) throw new Error( `the drawing is not valid XML` )
        // A copy inside something that can be copied too: a few of those lines, and a browser hangs
        if( name === `use` && open.some( parent => parent.named ) ) throw new Error( `the drawing copies its copies` )
        // The same with a mask in a mask: five levels took a browser 0.3 s, seven take many seconds
        if( CUTS.test( attributes ) && [ name, ...open.map( parent => parent.name ) ].some( inside => CUTTERS.includes( inside ) ) ) throw new Error( `the drawing cuts its cuts` )
        if( name === `svg` && ( open.length || !/viewBox\s*=\s*["']0 0 400 400["']/.test( attributes ) ) ) throw new Error( `the drawing has another frame` )
        if( !empty ) open.push( { name, named: names.includes( `id` ) } )

    }

    if( open.length ) throw new Error( `the drawing is not valid XML` )
    if( !/@keyframes/.test( source ) ) throw new Error( `the drawing does not move` )

    return { svg: source.replace( /^<svg([^>]*)>/, ( _, attributes ) => `${ framed( attributes ) }>` ), subject }

}

const with_style = ( svg, css ) => svg.replace( /^<svg[^>]*>/, root => `${ root }<style>${ css }</style>` )

/** Its name: the drawing's hash, so a file never changes under a name a browser kept. */
export const picture_id = svg => createHash( `sha256` ).update( svg ).digest( `hex` ).slice( 0, 12 )

/**
 * The two files the web shows. An <img> can't be paused, so standing still is a drawing of its own.
 * @param {string} svg - From read_drawing
 * @returns {{ moving: string, still: string }}
 */
export const picture_files = svg => ( {
    moving: with_style( svg, `@media (prefers-reduced-motion:reduce){*{animation:none!important}}` ),
    still: with_style( svg, `*{animation:none!important}` ),
} )
