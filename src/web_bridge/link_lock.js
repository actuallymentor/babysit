import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { LINK_LOCK } from './protocol.js'

/*
 * Passwords on public links, stored only as a slow, salted verifier ("lock"):
 * `scrypt1:<salt hex>:<hash hex>`. The host CLI and the web companion both
 * hash, so this file is identical in src/web_bridge/ and web/server/ (tested).
 */

// ~32 MiB and ~60 ms per guess. Node's own memory cap is exactly 32 MiB, which this just exceeds
const COST = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1_024 * 1_024 }
const HASH_BYTES = 32

export const PASSWORD_LENGTH = { min: 10, max: 128 }

const derive = ( password, salt ) => new Promise( ( resolve, reject ) => {
    scrypt( password, salt, HASH_BYTES, COST, ( error, hash ) => error ? reject( error ) : resolve( hash ) )
} )

/**
 * The one spelling of a password both sides hash: `é` typed on a Mac and on a
 * phone may differ in bytes, and pasted passwords drag spaces along.
 * @param {*} password - As typed
 * @returns {string|null} Normalised, or null when it breaks the rules
 */
export const clean_password = password => {
    if( typeof password !== `string` ) return null
    const clean = password.normalize( `NFC` ).trim()
    const fits = clean.length >= PASSWORD_LENGTH.min && clean.length <= PASSWORD_LENGTH.max
    return fits && !/[\u0000-\u001f\u007f]/.test( clean ) ? clean : null
}

/**
 * Hash a password for storage.
 * @param {string} password - As typed
 * @returns {Promise<string|null>} The lock, or null when the password breaks the rules
 */
export const make_lock = async password => {
    const clean = clean_password( password )
    if( !clean ) return null
    const salt = randomBytes( 16 )
    const hash = await derive( clean, salt )
    return `scrypt1:${ salt.toString( `hex` ) }:${ hash.toString( `hex` ) }`
}

/**
 * Whether a password opens a lock. Constant-time on the hash.
 * @param {string} password - As typed
 * @param {string} lock - From make_lock
 * @returns {Promise<boolean>}
 */
export const opens_lock = async ( password, lock ) => {
    const clean = clean_password( password )
    if( !clean || !LINK_LOCK.test( lock || `` ) ) return false
    const [ , salt, hash ] = lock.split( `:` )
    return timingSafeEqual( await derive( clean, Buffer.from( salt, `hex` ) ), Buffer.from( hash, `hex` ) )
}
