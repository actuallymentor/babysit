import { randomUUID } from 'crypto'
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync } from 'fs'
import { join } from 'path'

import { THREADS_DIR } from '../utils/paths.js'
import { mutate_json_store, read_json_store } from '../web_host/json_store.js'

/**
 * A thread's durable story: user messages and final replies projected from
 * native transcripts, plus Babysit's own entries (events, TL;DRs, asks, artifacts).
 *
 *   threads/<thread_id>/journal.jsonl   one entry per line, append-only
 *   threads/<thread_id>/cursor.json     per-source ingest positions
 *   threads/<thread_id>/meta.json       summary, plan, stats, name
 *
 * Entry: { id, at, kind, text, source_id?, turn_id?, meta? }
 * `source_id` names the transcript record an entry came from, so a replayed
 * ingest never duplicates it.
 */

// `artifact`: a page or files the agent published (`babysit artifact`); meta { artifact_id, kind, entry, bytes }
export const ENTRY_KINDS = [ `user`, `reply`, `tldr`, `event`, `ask`, `artifact` ]
// `share`: the person made an artifact public or revoked its link
export const EVENT_TYPES = [ `launch`, `close`, `recover`, `restart`, `account`, `queue`, `limit`, `freeze`, `unfreeze`, `rule`, `dialog`, `dropped`, `share` ]

const MAX_ENTRY_TEXT = 64 * 1_024
// Dedupe looks back this far; ingest cursors make older duplicates impossible
const DEDUPE_WINDOW = 4_000

export const thread_dir = ( thread_id, root = THREADS_DIR ) => join( root, thread_id )
const journal_path = ( thread_id, root ) => join( thread_dir( thread_id, root ), `journal.jsonl` )
const cursor_path = ( thread_id, root ) => join( thread_dir( thread_id, root ), `cursor.json` )
const meta_path = ( thread_id, root ) => join( thread_dir( thread_id, root ), `meta.json` )

const parse_lines = raw => raw.split( `\n` ).filter( Boolean ).flatMap( line => {
    try {
        return [ JSON.parse( line ) ]
    } catch {
        return []
    }
} )

/**
 * Read journal entries, oldest first.
 * @param {string} thread_id - Thread
 * @param {Object} [options]
 * @param {number} [options.limit] - Newest N only
 * @param {string} [options.since] - ISO time; entries strictly after it
 * @param {string} [options.root=THREADS_DIR] - Store root
 * @returns {Object[]} Entries
 */
export const read_journal = ( thread_id, { limit, since, root = THREADS_DIR } = {} ) => {

    const path = journal_path( thread_id, root )
    if( !existsSync( path ) ) return []

    // Bounded tail reads scan backwards in 64 KB chunks instead of parsing the whole journal
    if( limit && !since ) {
        return read_journal_tail( thread_id, {
            limit,
            root,
            max_scan_bytes: Infinity,
            include_offset: false,
        } ).entries
    }

    let entries = parse_lines( readFileSync( path, `utf8` ) )
    if( since ) entries = entries.filter( entry => entry.at > since )
    return limit ? entries.slice( -limit ) : entries

}

// Tail reads: chunk size, the longest line carried across chunks (journal
// texts are capped at 64 KB, so only a corrupt line gets near it), and how far
// back one read may scan before it stops with what it found
const TAIL_CHUNK_BYTES = 64 * 1_024
const TAIL_MAX_LINE_BYTES = 1_024 * 1_024
const TAIL_MAX_SCAN_BYTES = 8 * 1_024 * 1_024

/**
 * Read the newest entries from the end of the journal, never the whole file:
 * 64 KB chunks backwards from `before` (default EOF). Lines are split on the
 * raw `\n` byte before decoding, so a character cut by a chunk edge is joined
 * first. Each chunk's partial first line is carried into the next (older)
 * chunk; every returned `offset` is a line-start byte offset, and so is the
 * `cursor` unless the scan budget ran out inside one line (see below).
 * Lines that do not parse (a fragment after a mid-line `before`, an append in
 * flight) are skipped.
 * @param {string} thread_id - Thread
 * @param {Object} [options]
 * @param {number} [options.before] - Byte offset to read up to (exclusive); a cursor from an earlier read
 * @param {number} [options.limit=15] - Matching entries wanted
 * @param {Function} [options.filter] - ( entry ) => keep
 * @param {string} [options.root=THREADS_DIR] - Store root
 * @param {number} [options.chunk_bytes] - Chunk size (tests)
 * @param {number} [options.max_scan_bytes] - Scan budget per read
 * @returns {{ entries: Object[], cursor: number, more: boolean, scan_limited: boolean, scanned: number }} Entries oldest
 *   first, each with its line's byte `offset`; `cursor` = start of the oldest line looked at (or, when the
 *   budget ran out before any line ended, the scanned position: always below `before`); `more` = older
 *   bytes remain; `scan_limited` = the scan budget stopped the read; `scanned` = bytes read from disk
 */
export const read_journal_tail = ( thread_id, {
    before,
    limit = 15,
    filter = () => true,
    root = THREADS_DIR,
    chunk_bytes = TAIL_CHUNK_BYTES,
    max_scan_bytes = TAIL_MAX_SCAN_BYTES,
    include_offset = true,
} = {} ) => {

    const path = journal_path( thread_id, root )
    // Same shape as a read: callers never meet a missing field
    if( !existsSync( path ) ) return { entries: [], cursor: 0, more: false, scan_limited: false, scanned: 0 }

    const fd = openSync( path, `r` )
    try {

        const { size } = fstatSync( fd )
        const end = Number.isSafeInteger( before ) && before >= 0 ? Math.min( before, size ) : size

        // Newest first while scanning
        const found = []
        let position = end
        let cursor = end
        // Tail of a line whose start lies in an older chunk (no newline inside)
        let carry = Buffer.alloc( 0 )

        while( position > 0 && found.length < limit && end - position < max_scan_bytes ) {

            const start = Math.max( 0, position - chunk_bytes )
            const chunk = Buffer.alloc( position - start )
            readSync( fd, chunk, 0, chunk.length, start )
            const data = carry.length ? Buffer.concat( [ chunk, carry ] ) : chunk
            position = start

            // The first line may begin in an older chunk: carry it, unless this is byte 0
            const first_newline = start > 0 ? data.indexOf( 0x0a ) : -1
            if( start > 0 && first_newline === -1 ) {
                // A line longer than the carry cap is dropped; its head will not parse
                carry = data.length > TAIL_MAX_LINE_BYTES ? Buffer.alloc( 0 ) : data
                continue
            }
            const body_start = start > 0 ? first_newline + 1 : 0
            carry = start > 0 ? data.subarray( 0, first_newline ) : Buffer.alloc( 0 )

            // Complete lines of this chunk, newest first, each with its byte offset
            const lines = []
            let line_start = body_start
            for( let index = body_start; index <= data.length; index++ ) {
                if( index < data.length && data[ index ] !== 0x0a ) continue
                if( index > line_start ) lines.push( [ start + line_start, data.subarray( line_start, index ) ] )
                line_start = index + 1
            }

            for( const [ offset, bytes ] of lines.reverse() ) {
                cursor = offset
                let entry
                try {
                    entry = JSON.parse( bytes.toString( `utf8` ) )
                } catch {
                    continue
                }
                if( !entry || typeof entry !== `object` || !filter( entry ) ) continue
                found.push( include_offset ? { ...entry, offset } : entry )
                if( found.length >= limit ) break
            }

        }

        // The scan budget ran out before `limit` entries. With nothing consumed
        // (one huge line without a newline) the cursor would stay at `end` and
        // the next read would repeat this answer: step back to where the scan
        // stopped instead. Not a line start; the fragment there will not parse.
        const scan_limited = position > 0 && found.length < limit
        if( scan_limited && cursor >= end ) cursor = position

        return { entries: found.reverse(), cursor, more: cursor > 0, scan_limited, scanned: end - position }

    } finally {
        closeSync( fd )
    }

}

const normalize_entry = entry => {

    if( !ENTRY_KINDS.includes( entry.kind ) ) throw new Error( `Unknown journal entry kind: ${ entry.kind }` )
    if( entry.kind === `event` && !EVENT_TYPES.includes( entry.meta?.type ) ) throw new Error( `Unknown journal event: ${ entry.meta?.type }` )

    return {
        id: entry.id || randomUUID(),
        at: entry.at || new Date().toISOString(),
        kind: entry.kind,
        text: String( entry.text ?? `` ).slice( 0, MAX_ENTRY_TEXT ),
        ...entry.source_id ? { source_id: String( entry.source_id ) } : {},
        ...entry.turn_id ? { turn_id: String( entry.turn_id ) } : {},
        ...entry.meta ? { meta: entry.meta } : {},
    }

}

/**
 * Append entries, skipping any whose source_id is already journaled.
 * Serialised with the thread's meta lock so concurrent ingests cannot interleave.
 * @param {string} thread_id - Thread
 * @param {Object[]} entries - Entries without ids are given one
 * @param {Object} [options]
 * @param {string} [options.root=THREADS_DIR] - Store root
 * @returns {Object[]} Entries actually appended
 */
export const append_journal = ( thread_id, entries, { root = THREADS_DIR } = {} ) => {

    if( !entries.length ) return []

    const directory = thread_dir( thread_id, root )
    mkdirSync( directory, { recursive: true, mode: 0o700 } )

    let appended = []

    // The meta store's lock doubles as the journal's append lock
    mutate_json_store( meta_path( thread_id, root ), meta => {
        const normalized = entries.map( normalize_entry )
        // Only scan the journal for duplicate source_ids when at least one incoming entry carries one
        const has_source_id = normalized.some( entry => entry.source_id )
        const seen = has_source_id
            ? new Set( read_journal( thread_id, { limit: DEDUPE_WINDOW, root } ).map( entry => entry.source_id ).filter( Boolean ) )
            : null
        appended = has_source_id
            ? normalized.filter( entry => {
                if( !entry.source_id ) return true
                if( seen.has( entry.source_id ) ) return false
                seen.add( entry.source_id )
                return true
            } )
            : normalized
        if( appended.length ) {
            appendFileSync( journal_path( thread_id, root ), appended.map( entry => `${ JSON.stringify( entry ) }\n` ).join( `` ), { mode: 0o600 } )
            meta.updated_at = appended.at( -1 ).at
        }
        return meta
    }, { fallback: () => ( { thread_id } ) } )

    return appended

}

/**
 * Thread metadata: summary, plan, stats, display name, launches.
 * @param {string} thread_id - Thread
 * @param {Object} [options]
 * @param {string} [options.root=THREADS_DIR] - Store root
 * @returns {Object} Meta document
 */
export const read_thread_meta = ( thread_id, { root = THREADS_DIR } = {} ) =>
    read_json_store( meta_path( thread_id, root ), () => ( { thread_id } ) )

/**
 * Merge fields into thread metadata under its lock.
 * @param {string} thread_id - Thread
 * @param {Object|Function} patch - Fields to merge, or (meta) => meta
 * @param {Object} [options]
 * @param {string} [options.root=THREADS_DIR] - Store root
 * @returns {Object} Written meta
 */
export const update_thread_meta = ( thread_id, patch, { root = THREADS_DIR } = {} ) =>
    mutate_json_store( meta_path( thread_id, root ), meta => typeof patch === `function` ? patch( meta ) : Object.assign( meta, patch ), {
        fallback: () => ( { thread_id } ),
    } )

/**
 * Ingest cursors, keyed by source (e.g. a transcript file id).
 * @param {string} thread_id - Thread
 * @param {Object} [options]
 * @param {string} [options.root=THREADS_DIR] - Store root
 * @returns {Object} `{ sources: { [source]: position } }`
 */
export const read_cursor = ( thread_id, { root = THREADS_DIR } = {} ) =>
    read_json_store( cursor_path( thread_id, root ), () => ( { sources: {} } ) )

/**
 * Record a source's ingest position.
 * @param {string} thread_id - Thread
 * @param {string} source - Source key
 * @param {*} position - Opaque position (byte offset, rowid, …)
 * @param {Object} [options]
 * @param {string} [options.root=THREADS_DIR] - Store root
 * @returns {Object} Written cursor document
 */
export const write_cursor = ( thread_id, source, position, { root = THREADS_DIR } = {} ) =>
    mutate_json_store( cursor_path( thread_id, root ), cursor => {
        cursor.sources = { ...cursor.sources, [ source ]: position }
        return cursor
    }, { fallback: () => ( { sources: {} } ) } )
