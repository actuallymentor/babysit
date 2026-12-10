import { randomUUID } from 'crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'fs'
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
export const EVENT_TYPES = [ `launch`, `close`, `recover`, `restart`, `account`, `queue`, `limit`, `freeze`, `unfreeze`, `rule`, `dialog`, `share` ]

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

    let entries = parse_lines( readFileSync( path, `utf8` ) )
    if( since ) entries = entries.filter( entry => entry.at > since )
    return limit ? entries.slice( -limit ) : entries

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
        const seen = new Set( read_journal( thread_id, { limit: DEDUPE_WINDOW, root } ).map( entry => entry.source_id ).filter( Boolean ) )
        appended = entries.map( normalize_entry ).filter( entry => {
            if( !entry.source_id ) return true
            if( seen.has( entry.source_id ) ) return false
            seen.add( entry.source_id )
            return true
        } )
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
