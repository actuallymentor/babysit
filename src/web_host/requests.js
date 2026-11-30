import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, opendirSync, readdirSync, readSync, renameSync, rmSync } from 'fs'
import { join } from 'path'

import { HOST_REQUEST_FILE, MAX_REQUEST_BYTES, REQUEST_TTL_MS } from '../web_bridge/protocol.js'
import { web_bridge_paths } from '../web_bridge/paths.js'

/**
 * Claiming `requests/host--<request_id>.json`, hardened like the monitor's
 * reader (src/web_bridge/bridge.js): bounded directory scans that keep their
 * cursor, claim by rename into the host-only `inflight/`, then read through
 * O_NOFOLLOW with nlink, size and age checks.
 */

const MAX_FUTURE_SKEW_MS = 30_000
const MAX_DIRECTORY_ENTRIES_PER_TICK = 64

const modified_at = path => {
    try {
        return lstatSync( path ).mtimeMs
    } catch {
        return Infinity
    }
}

/** A request refused before validation; the message is safe to show. */
export class RejectedRequest extends Error {}

/**
 * Read a claimed request file defensively.
 * @param {string} path - File inside inflight/
 * @param {number} now_ms - Clock
 * @returns {Object} Parsed JSON
 */
export const read_claimed_request = ( path, now_ms ) => {

    const no_follow = constants.O_NOFOLLOW || 0
    let descriptor
    try {
        descriptor = openSync( path, constants.O_RDONLY | no_follow | constants.O_NONBLOCK )
    } catch {
        throw new RejectedRequest( `Unsafe request file` )
    }

    try {
        const entry = fstatSync( descriptor )

        if( !entry.isFile() || entry.nlink !== 1 ) throw new RejectedRequest( `Unsafe request file` )
        if( entry.size <= 0 || entry.size > MAX_REQUEST_BYTES ) throw new RejectedRequest( `Request is too large` )

        const age_ms = now_ms - entry.mtimeMs
        if( age_ms < -MAX_FUTURE_SKEW_MS || age_ms > REQUEST_TTL_MS ) throw new RejectedRequest( `Request expired` )

        // Bounded read from the validated descriptor, even if the file grows
        const buffer = Buffer.alloc( MAX_REQUEST_BYTES + 1 )
        let bytes_read = 0
        while( bytes_read < buffer.length ) {
            const count = readSync( descriptor, buffer, bytes_read, buffer.length - bytes_read, null )
            if( count === 0 ) break
            bytes_read += count
        }
        if( bytes_read > MAX_REQUEST_BYTES ) throw new RejectedRequest( `Request is too large` )

        return JSON.parse( buffer.subarray( 0, bytes_read ).toString( `utf8` ) )
    } catch ( error ) {
        if( error instanceof RejectedRequest ) throw error
        throw new RejectedRequest( `Malformed request` )
    } finally {
        closeSync( descriptor )
    }

}

/**
 * Scanner over the shared requests directory that only takes host requests.
 * @param {Object} options
 * @param {string} options.bridge_dir - Bridge root
 * @returns {{ claim: Function, close: Function }}
 */
export const create_request_claimer = ( { bridge_dir } ) => {

    const paths = web_bridge_paths( bridge_dir )
    const candidates = []
    let directory = null

    // Keep the cursor across ticks: restarting at entry one would let monitor
    // requests starve host ones in a busy directory
    const scan = () => {
        directory ||= opendirSync( paths.requests )
        let scanned = 0
        try {
            while( scanned < MAX_DIRECTORY_ENTRIES_PER_TICK ) {
                const entry = directory.readSync()
                if( !entry ) {
                    directory.closeSync()
                    directory = null
                    break
                }
                scanned += 1
                const match = HOST_REQUEST_FILE.exec( entry.name )
                if( match && !candidates.some( candidate => candidate.filename === entry.name ) ) {
                    candidates.push( { filename: entry.name, request_id: match[1], at: modified_at( join( paths.requests, entry.name ) ) } )
                }
            }
            // Oldest first: a person's clicks apply in the order they made them
            candidates.sort( ( a, b ) => a.at - b.at )
        } catch ( error ) {
            directory?.closeSync()
            directory = null
            throw error
        }
    }

    return {

        /**
         * Claim up to `limit` host requests.
         * @param {number} limit - Batch cap
         * @returns {Array<{ request_id: string, path: string }>} Claimed files in inflight/
         */
        claim( limit ) {
            if( candidates.length < limit ) scan()
            const claimed = []
            while( candidates.length && claimed.length < limit ) {
                const { filename, request_id } = candidates.shift()
                const target = join( paths.inflight, filename )
                // rename overwrites: never replace an earlier claim of the same name
                if( existsSync( target ) ) continue
                try {
                    renameSync( join( paths.requests, filename ), target )
                } catch {
                    continue
                }
                claimed.push( { request_id, path: target } )
            }
            return claimed
        },

        /**
         * Claims a previous dispatcher took but never released (it died
         * between the rename and the release). Regular files only.
         * @returns {Array<{ request_id: string, path: string }>} Stranded files in inflight/
         */
        stranded() {
            if( !existsSync( paths.inflight ) ) return []
            return readdirSync( paths.inflight, { withFileTypes: true } )
                .filter( entry => entry.isFile() )
                .map( entry => ( { match: HOST_REQUEST_FILE.exec( entry.name ), path: join( paths.inflight, entry.name ) } ) )
                .filter( ( { match } ) => match )
                .map( ( { match, path } ) => ( { request_id: match[1], path } ) )
        },

        /** Drop a processed claim. */
        release( path ) {
            rmSync( path, { recursive: true, force: true } )
        },

        close() {
            directory?.closeSync()
            directory = null
        },

    }

}
