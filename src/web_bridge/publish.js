import { existsSync, mkdirSync } from 'fs'
import { join } from 'path'

import { WEB_BRIDGE_DIR, web_bridge_paths } from './paths.js'
import { write_atomic_json } from './files.js'
import { IDENTIFIER, PROTOCOL } from './protocol.js'
import { owner_of } from '../users/store.js'

/**
 * Host → web publication of thread documents and global host files. Only
 * sanitized copies of host stores land here; the web container reads them
 * through its read-only state mount.
 *
 *   state/threads/<thread_id>.json
 *   state/host/{fleet,prefs,asks,results}.json
 *   state/host/prefs-<user_id>.json   a colleague's prefs (kind `prefs`, plus `user`)
 */

// `locked_links`: public links behind a password, with their verifiers. The companion's server
// reads it and its API never returns it; companions from before passwords ignore it (link = 404)
export const HOST_FILES = [ `fleet`, `prefs`, `asks`, `results`, `artifacts`, `system`, `files`, `locked_links`, `usage_stats`, `recent_threads`, `launch_queue`, `voice`, `disk_map`, `prompts` ]
// One prefs file per colleague; the admin keeps `prefs`
export const USER_PREFS_FILE = /^prefs-(u_[a-f0-9]{12})$/

const MAX_THREAD_ENTRIES = 500
const MAX_THREAD_BYTES = 1_024 * 1_024
const MAX_TOOLS = 50

const ensure = directory => {
    if( !existsSync( directory ) ) mkdirSync( directory, { recursive: true, mode: 0o700 } )
}

/**
 * A thread's host queue as the web reads it: allowlisted item fields, with
 * the store revision so an open panel refetches when it moves.
 * @param {Object} queue - Queue store document
 * @returns {{ rev: number, paused: boolean, items: Object[] }}
 */
export const queue_snapshot = queue => ( {
    rev: queue.rev || 0,
    paused: queue.paused === true,
    // A `thread` item names its sender (meta.from_thread, meta.from_name, both set by
    // the threads handler); other meta stays host-side
    items: ( queue.items || [] ).map( ( { id, text, trigger, at, busy, state, source, meta } ) => ( {
        id, text, trigger, at: at || null, busy, state, source,
        ...source === `thread` && meta?.from_thread ? { meta: {
            from_thread: meta.from_thread,
            ...typeof meta.from_name === `string` && meta.from_name ? { from_name: meta.from_name.slice( 0, 60 ) } : {},
        } } : {},
    } ) ),
} )

/**
 * Keep the newest entries that fit the byte budget.
 * @param {Object[]} entries - Oldest first
 * @returns {Object[]} Trimmed entries, oldest first
 */
export const trim_entries = entries => {

    const kept = []
    let bytes = 0

    for( const entry of entries.slice( -MAX_THREAD_ENTRIES ).reverse() ) {
        bytes += JSON.stringify( entry ).length + 1
        if( bytes > MAX_THREAD_BYTES ) break
        kept.unshift( entry )
    }

    return kept

}

/**
 * Publish one thread document.
 * @param {Object} thread - `{ thread_id, launches, owner?, name?, summary?, where?, plan?, stats?, entries, tools?, queue?, archived? }`
 * @param {Object} [options]
 * @param {string} [options.directory=WEB_BRIDGE_DIR] - Bridge root
 * @param {Function} [options.now=Date.now] - Clock seam
 * @returns {string} Written path
 */
export const publish_thread = ( thread, { directory = WEB_BRIDGE_DIR, now = Date.now } = {} ) => {

    if( !IDENTIFIER.test( thread.thread_id || `` ) ) throw new Error( `Invalid thread id` )

    const paths = web_bridge_paths( directory )
    ensure( paths.threads )

    const total = thread.entries?.length || 0
    const entries = trim_entries( thread.entries || [] )
    const path = join( paths.threads, `${ thread.thread_id }.json` )

    write_atomic_json( path, {
        protocol: PROTOCOL,
        thread_id: thread.thread_id,
        launches: thread.launches || [],
        // Who owns the thread (missing = admin); the web shows it only to them and the admin
        owner: owner_of( thread ),
        name: thread.name ?? null,
        summary: thread.summary ?? null,
        // `{ now, needs, next, at }`; null until the first structured summary
        where: thread.where ?? null,
        plan: thread.plan || [],
        // When the plan last changed: the web shows a finished plan only on its own turn
        plan_at: thread.plan_at ?? null,
        stats: thread.stats || null,
        entries,
        // Older entries live on the host; the web shows a "more on host" marker
        truncated: total > entries.length,
        tools: ( thread.tools || [] ).slice( -MAX_TOOLS ),
        // Closed threads only: a live thread's queue rides on its session state
        queue: thread.queue ? queue_snapshot( thread.queue ) : null,
        // Closed threads only: `{ at, wake_at }` while put away
        archived: thread.archived ?? null,
        updated_at: new Date( now() ).toISOString(),
    } )

    return path

}

/**
 * Publish one global host file.
 * @param {string} name - One of HOST_FILES, or `prefs-<user_id>`
 * @param {Object} body - Document body
 * @param {Object} [options]
 * @param {string} [options.directory=WEB_BRIDGE_DIR] - Bridge root
 * @param {Function} [options.now=Date.now] - Clock seam
 * @returns {string} Written path
 */
export const publish_host_file = ( name, body, { directory = WEB_BRIDGE_DIR, now = Date.now } = {} ) => {

    const user = name.match( USER_PREFS_FILE )?.[ 1 ]
    if( !HOST_FILES.includes( name ) && !user ) throw new Error( `Unknown host file: ${ name }` )

    const paths = web_bridge_paths( directory )
    ensure( paths.host )

    const path = join( paths.host, `${ name }.json` )
    const kind = user ? { kind: `prefs`, user } : { kind: name }
    write_atomic_json( path, { protocol: PROTOCOL, ...kind, ...body, published_at: new Date( now() ).toISOString() } )

    return path

}
