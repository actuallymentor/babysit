import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { deflateSync } from 'node:zlib'

const crc_table = Array.from( { length: 256 }, ( _, number ) => {
    let checksum = number
    Array.from( { length: 8 } ).forEach( () => {
        checksum = checksum & 1 ? 0xedb88320 ^ checksum >>> 1 : checksum >>> 1
    } )
    return checksum >>> 0
} )

const crc32 = buffer => {
    const checksum = buffer.reduce( ( value, byte ) => crc_table[ ( value ^ byte ) & 0xff ] ^ value >>> 8, 0xffffffff ) ^ 0xffffffff
    const result = Buffer.alloc( 4 )
    result.writeUInt32BE( checksum >>> 0 )
    return result
}

const chunk = ( name, data ) => {
    const type = Buffer.from( name )
    const length = Buffer.alloc( 4 )
    length.writeUInt32BE( data.length )
    return Buffer.concat( [ length, type, data, crc32( Buffer.concat( [ type, data ] ) ) ] )
}

// Palette, shared with public/icon.svg
const NIGHT = [ 21, 34, 31, 255 ]
const CREAM = [ 245, 243, 238, 255 ]
const TEAL = [ 126, 192, 208, 255 ]
const CLEAR = [ 0, 0, 0, 0 ]

// Distance from a point to a line segment, for round-capped strokes
const segment_distance = ( x, y, [ ax, ay ], [ bx, by ] ) => {
    const dx = bx - ax, dy = by - ay
    const t = Math.max( 0, Math.min( 1, ( ( x - ax ) * dx + ( y - ay ) * dy ) / ( dx * dx + dy * dy ) ) )
    return Math.hypot( x - ax - t * dx, y - ay - t * dy )
}

// A polyline stroked with round caps and joins
const on_stroke = ( x, y, points, width ) => points.slice( 1 ).some( ( point, index ) => segment_distance( x, y, points[ index ], point ) <= width / 2 )

const in_rounded_square = ( x, y ) => {
    const radius = 112
    const nearest_x = Math.max( radius, Math.min( 512 - radius, x ) )
    const nearest_y = Math.max( radius, Math.min( 512 - radius, y ) )
    return Math.hypot( x - nearest_x, y - nearest_y ) <= radius
}

// Pram body: flat top at y 262, quadratic bottom corners meeting y 372 (see icon.svg)
const in_body = ( x, y ) => {
    if( y < 262 || y > 372 ) return false
    const t = 1 - Math.sqrt( Math.max( 0, 1 - ( y - 262 ) / 110 ) )
    return x >= 118 + 112 * t * t && x <= 402 - 112 * t * t
}

// Color at a point in 512-unit icon space, topmost shape first
const color_at = ( x, y ) => {

    if( !in_rounded_square( x, y ) ) return CLEAR

    // Wheels: cream rings around a night hub
    const wheel = Math.min( Math.hypot( x - 200, y - 412 ), Math.hypot( x - 322, y - 412 ) )
    if( wheel >= 26 && wheel <= 42 ) return CREAM

    // Prompt on the side: > chevron and a teal cursor
    if( segment_distance( x, y, [ 258.5, 332.5 ], [ 285.5, 332.5 ] ) <= 6.5 ) return TEAL
    if( on_stroke( x, y, [ [ 214, 290 ], [ 238, 312 ], [ 214, 334 ] ], 14 ) ) return NIGHT

    // Push handle, body, then the hood behind it
    if( on_stroke( x, y, [ [ 402, 262 ], [ 440, 174 ], [ 474, 174 ] ], 18 ) ) return CREAM
    if( in_body( x, y ) ) return CREAM
    if( x <= 270 && y <= 262 && Math.hypot( x - 270, y - 262 ) <= 142 ) return TEAL

    return NIGHT
}

// Average a 4x4 grid of samples per pixel for smooth edges
const SAMPLES = 4
const pixel_color = ( x, y, size ) => {
    const scale = 512 / size
    const samples = Array.from( { length: SAMPLES * SAMPLES }, ( _, index ) => color_at(
        ( x + ( index % SAMPLES + 0.5 ) / SAMPLES ) * scale,
        ( y + ( Math.floor( index / SAMPLES ) + 0.5 ) / SAMPLES ) * scale,
    ) )

    // Premultiply so transparent corners do not darken the edge
    const alpha = samples.reduce( ( sum, color ) => sum + color[ 3 ], 0 )
    if( !alpha ) return CLEAR
    const channel = index => Math.round( samples.reduce( ( sum, color ) => sum + color[ index ] * color[ 3 ], 0 ) / alpha )
    return [ channel( 0 ), channel( 1 ), channel( 2 ), Math.round( alpha / samples.length ) ]
}

const png = size => {
    const rows = Array.from( { length: size }, ( _, y ) => {
        const pixels = Array.from( { length: size }, ( __, x ) => pixel_color( x, y, size ) ).flat()
        return Buffer.from( [ 0, ...pixels ] )
    } )
    const header = Buffer.alloc( 13 )
    header.writeUInt32BE( size, 0 )
    header.writeUInt32BE( size, 4 )
    header.set( [ 8, 6, 0, 0, 0 ], 8 )

    return Buffer.concat( [
        Buffer.from( [ 137, 80, 78, 71, 13, 10, 26, 10 ] ),
        chunk( `IHDR`, header ),
        chunk( `IDAT`, deflateSync( Buffer.concat( rows ), { level: 9 } ) ),
        chunk( `IEND`, Buffer.alloc( 0 ) ),
    ] )
}

[ 192, 512 ].forEach( size => writeFileSync( resolve( `public/icon-${ size }.png` ), png( size ) ) )
