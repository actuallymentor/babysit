import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'fs'
import { join } from 'path'

import { WEB_HOST_DIR } from '../utils/paths.js'
import { mutate_json_store, read_json_store } from './json_store.js'

/**
 * Durable receipts for dispatcher requests. A request id is the client's
 * operation id and is reused on retry, so:
 *
 *   begin → `{ fresh: true }`        first sighting: run the operation
 *   begin → `{ fresh: false, … }`    seen before: return the stored outcome,
 *                                    or `claimed` (outcome unknown, never re-run)
 *
 * The claim is written before any side effect. A receipt stuck at `claimed`
 * after a crash is reported as uncertain instead of replayed.
 */

const RECEIPT_TTL_MS = 7 * 24 * 60 * 60_000

const receipts_dir = root => join( root, `receipts` )
const receipt_path = ( request_id, root ) => join( receipts_dir( root ), `${ request_id }.json` )

/**
 * Claim a request id.
 * @param {string} request_id - Validated request id
 * @param {Object} request - Request summary stored with the claim (kind, user); never a secret
 * @param {Object} [options]
 * @param {string} [options.root=WEB_HOST_DIR] - Store root
 * @param {Function} [options.now=Date.now] - Clock seam
 * @returns {{ fresh: boolean, receipt: Object }} Whether to run, and the receipt
 */
export const begin_receipt = ( request_id, request, { root = WEB_HOST_DIR, now = Date.now } = {} ) => {

    let fresh = false
    const receipt = mutate_json_store( receipt_path( request_id, root ), current => {
        if( current.state ) return current
        fresh = true
        // Who asked (missing = admin): the web shows each person only their own results
        return { request_id, kind: request.kind, ...request.user ? { user: request.user } : {}, state: `claimed`, claimed_at: new Date( now() ).toISOString() }
    }, { fallback: () => ( {} ) } )

    return { fresh, receipt }

}

/**
 * Finish a claimed request.
 * @param {string} request_id - Request id
 * @param {Object} outcome - `{ status: 'done'|'failed', message, ref? }`
 * @param {Object} [options]
 * @param {string} [options.root=WEB_HOST_DIR] - Store root
 * @param {Function} [options.now=Date.now] - Clock seam
 * @returns {Object} Receipt
 */
export const finish_receipt = ( request_id, { status, message, ref }, { root = WEB_HOST_DIR, now = Date.now } = {} ) =>
    mutate_json_store( receipt_path( request_id, root ), receipt => ( {
        ...receipt,
        state: status === `done` ? `done` : `failed`,
        message: String( message ?? `` ).slice( 0, 500 ),
        ...ref ? { ref } : {},
        finished_at: new Date( now() ).toISOString(),
    } ), { fallback: () => ( { request_id } ) } )

/**
 * Attach a progress message and target to a claimed receipt (a long
 * operation still running). Finished receipts are left alone.
 * @param {string} request_id - Request id
 * @param {Object} fields - `{ message?, ref?, workspace? }`; `workspace` stays on the host
 * @param {Object} [options]
 * @param {string} [options.root=WEB_HOST_DIR] - Store root
 * @returns {Object} Receipt
 */
export const note_receipt = ( request_id, { message, ref, workspace }, { root = WEB_HOST_DIR } = {} ) =>
    mutate_json_store( receipt_path( request_id, root ), receipt => receipt.state !== `claimed` ? receipt : {
        ...receipt,
        ...message ? { message: String( message ).slice( 0, 500 ) } : {},
        ...ref ? { ref } : {},
        ...workspace ? { workspace } : {},
    }, { fallback: () => ( { request_id } ) } )

/**
 * @param {string} request_id - Request id
 * @param {Object} [options]
 * @param {string} [options.root=WEB_HOST_DIR] - Store root
 * @returns {Object|null} Receipt
 */
export const read_receipt = ( request_id, { root = WEB_HOST_DIR } = {} ) => {
    const receipt = read_json_store( receipt_path( request_id, root ), () => ( {} ) )
    return receipt.state ? receipt : null
}

/**
 * Newest receipts, for the published results file.
 * @param {Object} [options]
 * @param {number} [options.limit=50] - How many
 * @param {number} [options.since] - Only ones written after this moment (epoch ms)
 * @param {string} [options.root=WEB_HOST_DIR] - Store root
 * @returns {Object[]} Receipts, newest first
 */
export const recent_receipts = ( { limit = 50, since = 0, root = WEB_HOST_DIR } = {} ) => {

    const directory = receipts_dir( root )
    if( !existsSync( directory ) ) return []

    return readdirSync( directory )
        .filter( name => name.endsWith( `.json` ) )
        .map( name => ( { name, mtime: statSync( join( directory, name ) ).mtimeMs } ) )
        .filter( ( { mtime } ) => mtime >= since )
        .sort( ( a, b ) => b.mtime - a.mtime )
        .slice( 0, limit )
        .map( ( { name } ) => read_json_store( join( directory, name ), () => ( {} ) ) )
        .filter( receipt => receipt.state )

}

/**
 * Drop receipts older than a week.
 * @param {Object} [options]
 * @param {string} [options.root=WEB_HOST_DIR] - Store root
 * @param {Function} [options.now=Date.now] - Clock seam
 */
export const prune_receipts = ( { root = WEB_HOST_DIR, now = Date.now } = {} ) => {

    const directory = receipts_dir( root )
    if( !existsSync( directory ) ) return mkdirSync( directory, { recursive: true, mode: 0o700 } )

    for( const name of readdirSync( directory ) ) {
        const path = join( directory, name )
        if( name.endsWith( `.json` ) && now() - statSync( path ).mtimeMs > RECEIPT_TTL_MS ) rmSync( path, { force: true } )
    }

}
