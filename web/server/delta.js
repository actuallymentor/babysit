/**
 * Send only what the other side lacks. A JSON document falls apart into chunks
 * (array items, and object fields down to two levels); whoever receives it lists
 * the chunks it holds as short hashes, and gets references in their place.
 * Nothing is remembered between requests, so restarts, long gaps and a trimmed
 * list all just work. A whole-document checksum catches a hash collision.
 *
 *   held    [ A, B, C ]              → have "aaaaa" "bbbbb" "ccccc"
 *   now     [ B, C, D ]              → [ { $have: [ 1, 2 ] }, D ]
 *
 * Runs in the server and in the app (web/src imports it).
 */

const REF = `$have`
const DEPTH = 2
// Below this a chunk is as short as its reference
const MIN_CHARS = 24
// Five characters each: the list has to fit in one 8 KB request header
const SHORT = 5
const MAX_HAVE = 1_400

const is_object = value => value !== null && typeof value === `object` && !Array.isArray( value )

/** 53-bit string hash (cyrb53): fast, not cryptographic. */
export const hash_text = text => {
    let one = 0xdeadbeef
    let two = 0x41c6ce57
    for( let index = 0; index < text.length; index++ ) {
        const code = text.charCodeAt( index )
        one = Math.imul( one ^ code, 2_654_435_761 )
        two = Math.imul( two ^ code, 1_597_334_677 )
    }
    one = Math.imul( one ^ one >>> 16, 2_246_822_507 ) ^ Math.imul( two ^ two >>> 13, 3_266_489_909 )
    two = Math.imul( two ^ two >>> 16, 2_246_822_507 ) ^ Math.imul( one ^ one >>> 13, 3_266_489_909 )
    return ( 4_294_967_296 * ( 2_097_151 & two ) + ( one >>> 0 ) ).toString( 36 ).padStart( 11, `0` )
}

// Both sides walk a document the same way: `leaf` sees every chunk in order, `list` puts an array back together
const walk = ( value, leaf, list, depth = 0 ) => {
    if( Array.isArray( value ) && depth > 0 ) return list( value.map( item => leaf( item, true ) ) )
    if( is_object( value ) && depth < DEPTH ) return Object.fromEntries( Object.entries( value ).map( ( [ key, field ] ) => [ key, walk( field, leaf, list, depth + 1 ) ] ) )
    return leaf( value, false )
}

const checksum = chunks => hash_text( chunks.map( chunk => chunk.hash ).join( `` ) )

/**
 * The chunks of a document, in order.
 * @param {*} document - Parsed JSON
 * @returns {{ value: *, hash: string }[]}
 */
export const chunks_of = document => {
    const chunks = []
    walk( document, value => {
        const text = JSON.stringify( value )
        if( text?.length >= MIN_CHARS ) chunks.push( { value, hash: hash_text( text ) } )
    }, () => null )
    return chunks
}

// The last ones: a conversation changes at its end
const listed = chunks => chunks.slice( -MAX_HAVE )

/** What a receiver sends along: the hashes of the chunks it holds. */
export const have_of = chunks => listed( chunks ).map( chunk => chunk.hash.slice( -SHORT ) ).join( `` )

/**
 * The document with references for what the receiver holds.
 * @param {*} document - Parsed JSON
 * @param {string} have - From `have_of`
 * @param {Object[]} [chunks] - `chunks_of( document )`, when already known
 * @returns {{ body: *, check: string }|null} Null when it can't be told apart from a plain document
 */
export const encode = ( document, have, chunks = chunks_of( document ) ) => {

    if( JSON.stringify( document ).includes( `"${ REF }"` ) ) return null

    const held = new Map()
    for( let at = 0; at + SHORT <= have.length; at += SHORT ) held.set( have.slice( at, at + SHORT ), at / SHORT )

    // Two chunks of this very document with one short hash: neither can be meant by it
    const owner = new Map()
    for( const { hash } of chunks ) {
        const short = hash.slice( -SHORT )
        if( owner.has( short ) && owner.get( short ) !== hash ) held.delete( short )
        owner.set( short, hash )
    }

    let next = 0
    const body = walk( document, value => {
        if( next >= chunks.length || chunks[ next ].value !== value ) return value
        const at = held.get( chunks[ next++ ].hash.slice( -SHORT ) )
        return at === undefined ? value : { [ REF ]: [ at, 1 ] }
    }, items => items.reduce( ( runs, item ) => {
        // Neighbours stay neighbours: 500 known entries are one reference
        const run = runs.at( -1 )?.[ REF ]
        if( run && item?.[ REF ] && run[ 0 ] + run[ 1 ] === item[ REF ][ 0 ] ) run[ 1 ]++
        else runs.push( item )
        return runs
    }, [] ) )

    return { body, check: checksum( chunks ) }

}

/**
 * Put a document back together.
 * @param {*} body - From `encode`
 * @param {string} check - From `encode`
 * @param {Object[]} held - The chunks `have_of` was made from
 * @returns {{ document: *, chunks: Object[] }|null} Null when it doesn't add up: ask for the whole document
 */
export const decode = ( body, check, held ) => {

    const known = listed( held )
    let missing = false
    const take = item => {
        const run = is_object( item ) ? item[ REF ] : null
        if( !run ) return [ item ]
        const found = known.slice( run[ 0 ], run[ 0 ] + run[ 1 ] )
        missing ||= found.length !== run[ 1 ]
        return found.map( chunk => chunk.value )
    }
    // A reference is itself an object: resolve it before walking into it
    const rebuild = ( value, depth = 0 ) => {
        if( Array.isArray( value ) && depth > 0 ) return value.flatMap( take )
        if( is_object( value ) && !value[ REF ] && depth < DEPTH ) return Object.fromEntries( Object.entries( value ).map( ( [ key, field ] ) => [ key, rebuild( field, depth + 1 ) ] ) )
        return take( value )[ 0 ]
    }

    const document = rebuild( body )
    if( missing ) return null
    const chunks = chunks_of( document )
    return checksum( chunks ) === check ? { document, chunks } : null

}
