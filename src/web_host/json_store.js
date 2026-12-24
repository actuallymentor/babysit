import { existsSync, mkdirSync, readFileSync } from 'fs'
import { basename, dirname, join } from 'path'

import { acquire_session_lock } from '../sessions/lock.js'
import { write_atomic_json } from '../web_bridge/files.js'

/**
 * Small JSON documents with many writers (monitors, dispatcher, CLI).
 * Atomic replacement alone prevents torn files but still loses updates, so
 * every mutation runs under a short lock and bumps `rev`. Readers never lock.
 */

const LOCK_WAIT_MS = 5_000

/**
 * Read a JSON store, falling back when it is missing or unreadable.
 * @param {string} path - Store file
 * @param {Function} fallback - Returns the empty document
 * @param {Object} [options]
 * @param {boolean} [options.strict=false] - Only a missing file is empty; an unreadable one throws
 * @returns {Object} Stored document, or the fallback
 */
export const read_json_store = ( path, fallback, { strict = false } = {} ) => {

    try {
        const value = JSON.parse( readFileSync( path, `utf8` ) )
        if( value && typeof value === `object` && !Array.isArray( value ) ) return value
        if( strict ) throw new Error( `Not a store document: ${ path }` )
        return fallback()
    } catch ( error ) {
        if( strict && error.code !== `ENOENT` ) throw error
        return fallback()
    }

}

/**
 * Run something under a JSON store's lock without writing the store.
 * @param {string} path - Store file
 * @param {Function} task - () => result
 * @param {Object} [options]
 * @param {number} [options.wait_ms=LOCK_WAIT_MS] - Lock contention deadline
 * @returns {*} What the task returned
 */
export const with_store_lock = ( path, task, { wait_ms = LOCK_WAIT_MS } = {} ) => {
    const release = acquire_session_lock( basename( path ), { directory: join( dirname( path ), `.store` ), namespace: `json-store`, wait_ms } )
    try {
        return task()
    } finally {
        release()
    }
}

/**
 * Mutate a JSON store under its lock. The mutator receives a copy and returns
 * the next document (or mutates and returns nothing). Returning the same
 * revision with no changes is cheap but still rewrites: keep mutators honest.
 * @param {string} path - Store file
 * @param {Function} mutate - (document) => next document | undefined
 * @param {Object} options
 * @param {Function} options.fallback - Returns the empty document
 * @param {number} [options.wait_ms=LOCK_WAIT_MS] - Lock contention deadline
 * @returns {Object} The written document
 */
export const mutate_json_store = ( path, mutate, { fallback, wait_ms = LOCK_WAIT_MS } = {} ) => {

    const directory = dirname( path )
    if( !existsSync( directory ) ) mkdirSync( directory, { recursive: true, mode: 0o700 } )

    return with_store_lock( path, () => {
        const current = read_json_store( path, fallback )
        const draft = structuredClone( current )
        const next = mutate( draft ) ?? draft
        next.rev = ( current.rev || 0 ) + 1
        write_atomic_json( path, next )
        return next
    }, { wait_ms } )

}
