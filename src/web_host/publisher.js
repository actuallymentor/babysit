import { spawn } from 'child_process'
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from 'fs'
import { basename, join, sep } from 'path'

import pkg from '../../package.json' with { type: 'json' }
import { read_asks, repo_key_for } from '../asks/store.js'
import { mutate_artifact_index, read_answers, read_artifact_index, remove_tree } from '../artifacts/store.js'
import { list_stored_sessions, session_original_workspace } from '../sessions/store.js'
import { transcript_archive_root } from '../sessions/transcript_archive.js'
import { thread_id_of } from '../threads/identity.js'
import { ingest_thread } from '../threads/ingest.js'
import { read_journal, read_thread_meta } from '../threads/journal.js'
import { read_queue } from '../threads/queue.js'
import { ARTIFACTS_DIR, ASKS_DIR, BABYSIT_DIR, FILES_DIR, THREADS_DIR, USAGE_INDEX_PATH, WEB_PREFS_PATH } from '../utils/paths.js'
import { WEB_BRIDGE_DIR, web_bridge_paths } from '../web_bridge/paths.js'
import { publish_host_file, publish_thread } from '../web_bridge/publish.js'
import { HOST_KINDS, IDENTIFIER, LAUNCH_SETTING } from '../web_bridge/protocol.js'
import { read_prefs } from './prefs.js'
import { prune_files, stored_files } from '../threads/files.js'
import { held_files } from '../threads/held_files.js'
import { sync_images } from '../threads/images.js'
import { prefs_path_for } from '../users/files.js'
import { ADMIN_ID, owner_of, read_users, users_path } from '../users/store.js'
import { log } from '../utils/log.js'
import { leaf_of, thread_state } from './launch_when.js'
import { session_workspace_kind } from '../utils/workspace_kind.js'

/**
 * Host → web publication the dispatcher owns:
 *
 *   state/host/fleet.json   roots, repos, presets, closed-thread history (archived ones
 *                           flagged, with clone size), recover candidates, version,
 *                           host_kinds (request kinds this dispatcher runs)
 *   state/host/prefs.json   the admin's web preferences
 *   state/host/prefs-<id>.json  each colleague's own web preferences
 *   state/host/asks.json    every repo's open asks + the last 50 closed
 *   state/host/artifacts.json  every artifact (+ whether it is served) and live public links
 *   state/host/files.json      uploaded files the host still stores, last used first
 *   state/host/locked_links.json  live public links behind a password, with their verifiers
 *   state/host/prompts.json    Babysit's bundled prompts and the admin's versions, read when their panel opens
 *   state/host/system.json     whole-host CPU, memory, swap and disk usage
 *   state/threads/<id>.json closed threads (monitors publish live ones)
 *
 * Each file is rewritten only when its body changes. Closed threads without a
 * journal are backfilled from the transcript archive through lane H's
 * ingester seam (src/threads/ingest.js), one at a time in the background.
 */

const MAX_HISTORY = 200
const MAX_CLOSED_ASKS = 50
// Per owner, so a colleague's list is as long as the admin's
const MAX_RECENT = 30
const MAX_THREAD_DOCS_PER_PASS = 25
const RECOVER_REFRESH_MS = 60_000
// Clone sizes for the archive drawer: measured in the background, one at a time
const DISK_TTL_MS = 10 * 60_000
const DISK_TIMEOUT_MS = 60_000
// Host load metrics: cheap procfs/statfs reads, sampled every 10s; unchanged idle
// figures republish at most once per minute so freshness stays alive without SSE churn
const SYSTEM_REFRESH_MS = 10_000
const SYSTEM_HEARTBEAT_MS = 60_000
// The transcript archive itself is refreshed every 10 minutes
const USAGE_REFRESH_MS = 10 * 60_000
// Asked for again this soon: the last fresh count is the answer, so nobody can keep the host counting
const RECOUNT_MS = 60_000

// Same label monitors publish as `directory`: the last two path levels
const compact_directory = path => path ? path.split( sep ).filter( Boolean ).slice( -2 ).join( `/` ) || null : null

// A fleet field from a host source that may throw: a plain object, else {}
const safely = source => {
    try {
        const value = source()
        return value && typeof value === `object` && !Array.isArray( value ) ? value : {}
    } catch {
        return {}
    }
}

// Per agent `{ model, isolated_model, effort }`: only launchable values, unknown ones left out
const launch_defaults_of = raw => Object.fromEntries( Object.entries( raw ).map( ( [ agent, entry ] ) => [ agent, Object.fromEntries(
    [ `model`, `isolated_model`, `effort` ].map( key => [ key, entry?.[ key ] ] ).filter( ( [ , value ] ) => typeof value === `string` && LAUNCH_SETTING.test( value ) ),
) ] ).filter( ( [ , entry ] ) => Object.keys( entry ).length ) )

const file_signature = path => {
    try {
        const { size, mtimeMs } = statSync( path )
        return `${ size }:${ mtimeMs }`
    } catch {
        return `none`
    }
}

/**
 * Group launch records into threads, newest launch first in each.
 * @param {Object[]} sessions - Records, newest first
 * @returns {Map<string, Object[]>} thread_id → launches
 */
export const group_threads = sessions => {
    const by_id = new Map( sessions.map( session => [ session.babysit_id, session ] ) )
    const threads = new Map()
    for( const session of sessions ) {
        const thread_id = thread_id_of( session, id => by_id.get( id ) || null )
        if( !threads.has( thread_id ) ) threads.set( thread_id, [] )
        threads.get( thread_id ).push( session )
    }
    return threads
}

// Between a restart's close and its next launch lies a moment, not minutes
const RESTART_GRACE_MS = 2 * 60_000

/**
 * Threads a restart closed and never brought back. They count as open for a
 * queued launch, so they must be visible: Resume or Dismiss settles each.
 * @param {Map<string, Object[]>} threads - Launches per thread, newest first
 * @param {Set<string>} live - Live tmux names
 * @param {number} now_ms - Epoch ms
 * @returns {Object[]} Rows for the web's Recover list
 */
export const failed_restarts = ( threads, live, now_ms ) => {
    const by_id = new Map( [ ...threads.values() ].flat().map( session => [ session.babysit_id, session ] ) )
    return [ ...threads ].flatMap( ( [ thread_id, launches ] ) => {
        const leaf = leaf_of( launches )
        if( thread_state( launches, { live, load: id => by_id.get( id ) || null } ) !== `restarting` ) return []
        if( leaf.status !== `failed` && now_ms - Date.parse( leaf.closed_at ) < RESTART_GRACE_MS ) return []
        return [ { id: leaf.babysit_id, thread_id, name: leaf.name || null, owner: owner_of( leaf ), status: `restart_failed`, blockers: [] } ]
    } )
}

/**
 * Allocated size of a directory in bytes (`du -sk`, async so a big clone
 * never stalls the dispatcher loop). Null when it cannot be measured.
 * @param {string} path - Directory
 * @returns {Promise<number|null>}
 */
export const measure_disk = path => new Promise( resolve => {
    const child = spawn( `du`, [ `-sk`, `--`, path ], { stdio: [ `ignore`, `pipe`, `ignore` ] } )
    let output = ``
    const timer = setTimeout( () => child.kill( `SIGKILL` ), DISK_TIMEOUT_MS )
    child.stdout.on( `data`, chunk => output += chunk )
    child.on( `error`, () => resolve( null ) )
    child.on( `close`, () => {
        clearTimeout( timer )
        const kib = Number.parseInt( output.trim().split( /\s/ )[0], 10 )
        resolve( Number.isFinite( kib ) ? kib * 1_024 : null )
    } )
} )

/**
 * The archive mark of a closed thread: the thread meta's (web archive), or
 * the latest launch's `archived_at` (`babysit archive`, then closed).
 * @param {Object} meta - Thread meta
 * @param {Object} latest - Latest launch record
 * @returns {{ at: string, wake_at: string|null }|null}
 */
export const archived_mark = ( meta, latest ) => {
    if( meta.archived?.at ) return { at: meta.archived.at, wake_at: meta.archived.wake_at || null }
    return latest?.archived_at ? { at: latest.archived_at, wake_at: null } : null
}

/**
 * Closed threads: the latest launch has no live tmux session. `closed` tells the ones
 * that ended from the ones a restart or crash left without a session for now.
 * @param {Map<string, Object[]>} threads - From group_threads
 * @param {Set<string>} live - Live tmux session names
 * @param {string} threads_root - Thread store root
 * @param {Function} [disk_bytes] - ( clone_path ) => bytes | null (cached sizes)
 * @returns {Object[]} Newest closed first, ≤ 200 plus the newest 30 of each owner
 */
export const build_history = ( threads, live, threads_root, disk_bytes = () => null, cache = null ) => {
    const get_meta = thread_id => {
        if( cache?.meta.has( thread_id ) ) return cache.meta.get( thread_id )
        const meta = read_thread_meta( thread_id, { root: threads_root } )
        cache?.meta.set( thread_id, meta )
        return meta
    }
    const get_queue = thread_id => {
        if( cache?.queue.has( thread_id ) ) return cache.queue.get( thread_id )
        const queue = read_queue( thread_id, { root: threads_root } )
        cache?.queue.set( thread_id, queue )
        return queue
    }

    // Sort closed threads by closed_at first and check archived status before
    // reading queue.json, skipping queue I/O for non-archived rows past MAX_HISTORY.
    const per_owner = new Map()
    const candidates = [ ...threads ]
        .filter( ( [ , launches ] ) => !live.has( launches[0].tmux_session ) )
        .map( ( [ thread_id, launches ] ) => {
            const [ latest ] = launches
            const known = IDENTIFIER.test( thread_id )
            const meta = known ? get_meta( thread_id ) : {}
            const archived = archived_mark( meta, latest )
            const closed_at = latest.closed_at || latest.ended_at || latest.last_used_at || latest.started_at || null
            return { thread_id, launches, latest, known, meta, archived, closed_at }
        } )
        .sort( ( a, b ) => ( b.closed_at || `` ).localeCompare( a.closed_at || `` ) )
        // The cap is for History; archived threads always publish, or their wake controls vanish
        // The newest of each owner stay too: a busy admin must not push out a colleague's
        .filter( ( item, index ) => {
            const owner = owner_of( item.latest )
            per_owner.set( owner, ( per_owner.get( owner ) || 0 ) + 1 )
            return item.archived || index < MAX_HISTORY || per_owner.get( owner ) <= MAX_RECENT
        } )

    // A restart closes a launch before starting the next one, and a crash leaves one behind:
    // neither has a tmux session, and neither thread is closed
    const by_id = new Map( [ ...threads.values() ].flat().map( session => [ session.babysit_id, session ] ) )
    const is_closed = launches => thread_state( launches, { live, load: id => by_id.get( id ) || null } ) === null

    return candidates.map( ( { thread_id, launches, latest, known, meta, archived, closed_at } ) => {
        const queue = known ? get_queue( thread_id ) : { items: [] }
        const waiting = queue.items.filter( item => item.state !== `delivered` )
        const workspace = session_original_workspace( latest )
        return {
            thread_id,
            // Who owns it (missing on the record = admin); the web filters on it
            owner: owner_of( latest ),
            // A colleague's clone flagged for the admin to merge (`ready` host kind)
            ready_to_merge: latest.ready_to_merge === true,
            name: meta.name || latest.name || null,
            agent: latest.agent || null,
            repo_key: workspace ? repo_key_for( workspace ) : null,
            directory: compact_directory( workspace ),
            workspace_kind: session_workspace_kind( latest ),
            // Kept on resume: which skills it will have (isolated: no home skills, sandbox: no repo)
            isolated: latest.modifiers?.includes( `ignore-host-agents-md` ) === true,
            sandbox: latest.modifiers?.includes( `sandbox` ) === true,
            closed_at,
            // For good, not between two launches of a restart: the web leaves its page then
            closed: is_closed( launches ),
            summary: meta.summary || null,
            // Thread group (multi-agent launch); meta changes bump meta.rev, so the doc follows
            group: typeof meta.group === `string` && IDENTIFIER.test( meta.group ) ? meta.group : null,
            launches: launches.map( launch => launch.babysit_id ).reverse(),
            // Counts for the outbox; the items ride on the closed thread doc
            queue: { count: waiting.length, paused: queue.paused === true, uncertain: waiting.filter( item => item.state === `uncertain` ).length, rev: queue.rev || 0 },
            // Archived threads go to the Archive drawer, not History
            archived,
            // What deleting the kept clone would free; null without a clone or before it is measured
            disk_bytes: archived && typeof latest.clone_path === `string` ? disk_bytes( latest.clone_path ) : null,
        }
    } )
}

// The numbers a previous dispatcher left, so an error after a restart keeps them
const published_usage = bridge_dir => {
    try {
        const { published_at: _at, ...document } = JSON.parse( readFileSync( join( web_bridge_paths( bridge_dir ).host, `usage_stats.json` ), `utf8` ) )
        return document
    } catch {
        return { models: [], repos: [], people: [], rows: [] }
    }
}

/**
 * The newest threads by first launch, live or closed, with whose they are.
 * @param {Map<string, Object[]>} threads - From group_threads
 * @param {Object} cache - `{ meta }` of this pass
 * @param {string} threads_root - Thread store root
 * @param {Function} opens - `( thread_id, latest )` → whether the web has a page for it
 * @returns {Object[]} ≤ 30 per owner, newest first
 */
export const recent_threads = ( threads, cache, threads_root, opens = () => true ) => {

    const listed = new Map()
    return [ ...threads ]
        .filter( ( [ thread_id, launches ] ) => IDENTIFIER.test( thread_id ) && typeof launches.at( -1 ).started_at === `string` && opens( thread_id, launches[0] ) )
        .sort( ( [ , a ], [ , b ] ) => b.at( -1 ).started_at.localeCompare( a.at( -1 ).started_at ) )
        .filter( ( [ , [ latest ] ] ) => {
            const owner = owner_of( latest )
            listed.set( owner, ( listed.get( owner ) || 0 ) + 1 )
            return listed.get( owner ) <= MAX_RECENT
        } )
        .map( ( [ thread_id, launches ] ) => {
            const [ latest ] = launches
            if( !cache.meta.has( thread_id ) ) cache.meta.set( thread_id, read_thread_meta( thread_id, { root: threads_root } ) )
            const workspace = session_original_workspace( latest )
            return {
                thread_id,
                name: cache.meta.get( thread_id ).name || latest.name || null,
                repo: workspace ? basename( workspace ) : null,
                agent: latest.agent || null,
                started_at: launches.at( -1 ).started_at,
                owner: owner_of( latest ),
            }
        } )

}

/**
 * Lifecycle of each thread, for serving artifacts: `live` (latest launch has
 * a tmux session), `archived` (thread meta or latest launch marked), else
 * `closed`; a thread with no launch records and no archive mark is
 * `unknown`. Callers fail closed on anything but live/archived.
 * @param {Map<string, Object[]>} threads - From group_threads
 * @param {Set<string>} live - Live tmux session names
 * @param {string} threads_root - Thread store root
 * @param {Object|null} [cache] - Optional per-pass meta cache
 * @returns {Function} ( thread_id ) => 'live'|'archived'|'closed'|'unknown'
 */
export const thread_states = ( threads, live, threads_root, cache = null ) => thread_id => {
    const launches = threads.get( thread_id )
    if( launches?.length && live.has( launches[0].tmux_session ) ) return `live`
    let meta = {}
    if( IDENTIFIER.test( thread_id || `` ) ) {
        if( cache?.meta.has( thread_id ) ) meta = cache.meta.get( thread_id )
        else {
            meta = read_thread_meta( thread_id, { root: threads_root } )
            cache?.meta.set( thread_id, meta )
        }
    }
    if( archived_mark( meta, launches?.[0] ) ) return `archived`
    return launches?.length ? `closed` : `unknown`
}

/**
 * The web's artifacts document (contract: .notes/ARTIFACTS_CONTRACT.md).
 * Links behind a password come apart: they go to `locked_links.json`, never into this one.
 * @param {Object} index - Host artifact index
 * @param {Function} state_of - From thread_states
 * @param {Object} options - `{ now, root }` (answers store root)
 * @returns {{ artifacts: Object[], public: Object[], locked: Object[] }} `artifacts` + `public` = the document
 */
export const build_artifacts = ( index, state_of, { now = Date.now(), root = ARTIFACTS_DIR } = {} ) => {

    const links = index.public.filter( link => Date.parse( link.expires_at ) > now )
    const artifacts = [ ...index.artifacts ]
        .sort( ( a, b ) => b.created_at.localeCompare( a.created_at ) )
        .map( artifact => ( {
            id: artifact.id,
            owner: owner_of( artifact ),
            thread_id: artifact.thread_id,
            babysit_id: artifact.babysit_id,
            agent: artifact.agent || null,
            title: artifact.title,
            kind: artifact.kind,
            entry: artifact.entry,
            files: artifact.files,
            bytes: artifact.bytes,
            version: artifact.version,
            created_at: artifact.created_at,
            ask_id: artifact.ask_id || null,
            answers: !artifact.ask_id ? `none` : read_answers( artifact.id, { root } )?.status === `submitted` ? `submitted` : `waiting`,
            serving: [ `live`, `archived` ].includes( state_of( artifact.thread_id ) ),
            // Open links only; the companion fills in the locked ones (bridge.js with_locked_links)
            public_id: links.find( link => link.artifact_id === artifact.id && !link.lock )?.public_id || null,
        } ) )

    // A link belongs to its artifact's owner (a link outliving its artifact keeps the admin's)
    const link_owner = link => owner_of( index.artifacts.find( artifact => artifact.id === link.artifact_id ) )
    const entries = links.map( link => {
        const { public_id, artifact_id, thread_id, title, kind, entry, files, bytes, version, created_at, expires_at, lock } = link
        return { public_id, artifact_id, thread_id, owner: link_owner( link ), title, kind, entry, files, bytes, version, created_at, expires_at, ...lock && { lock } }
    } )
    return {
        artifacts,
        public: entries.filter( link => !link.lock ),
        locked: entries.filter( link => link.lock ),
    }

}

/**
 * Drop expired public links: index entries first (under its lock), then
 * their snapshot dirs. The companion also checks expiry at serve time.
 * @param {Object} options - `{ root, bridge_dir, now }`
 * @returns {number} Links removed
 */
export const prune_expired_public = ( { root = ARTIFACTS_DIR, bridge_dir = WEB_BRIDGE_DIR, now = Date.now() } = {} ) => {
    const expired = link => !( Date.parse( link.expires_at ) > now )
    if( !read_artifact_index( { root } ).public.some( expired ) ) return 0
    let removed = []
    mutate_artifact_index( document => {
        removed = document.public.filter( expired )
        document.public = document.public.filter( link => !removed.includes( link ) )
    }, { root } )
    removed.forEach( link => remove_tree( web_bridge_paths( bridge_dir ).public, link.public_id ) )
    return removed.length
}

/**
 * Every repo's asks for the web: open ones, then the newest closed.
 * @param {string} asks_root - Ask store root
 * @returns {Object[]}
 */
export const build_asks = asks_root => {

    if( !existsSync( asks_root ) ) return []

    const all = readdirSync( asks_root ).filter( name => name.endsWith( `.json` ) ).flatMap( name => {
        const repo_key = name.slice( 0, -`.json`.length )
        const document = read_asks( repo_key, { root: asks_root } )
        const repo_name = document.repo ? basename( document.repo ) : null
        return ( document.asks || [] ).map( ask => ( {
            id: ask.id,
            // The asking thread's owner (missing = admin)
            owner: owner_of( ask ),
            repo_key,
            repo_name,
            thread_id: ask.thread_id || null,
            agent: ask.agent || null,
            text: ask.text,
            created_at: ask.created_at,
            status: ask.status,
            resolved_at: ask.resolved_at || null,
            response: ask.response ?? null,
            delivery: ask.delivery ? { state: ask.delivery.state, deliver: ask.delivery.deliver || `idle` } : null,
            // Answered by a page (`babysit artifact --ask`): the web offers "Open page"
            artifact_id: ask.artifact_id || null,
        } ) )
    } )

    const open = all.filter( ask => ask.status === `open` ).sort( ( a, b ) => a.created_at.localeCompare( b.created_at ) )
    const closed = all.filter( ask => ask.status !== `open` )
        .sort( ( a, b ) => ( b.resolved_at || b.created_at ).localeCompare( a.resolved_at || a.created_at ) )
        .slice( 0, MAX_CLOSED_ASKS )

    return [ ...open, ...closed ]

}

/**
 * 2.39 retired the brief: drop its last published copy so an older web server
 * can't keep serving it. Cleanup only, so a failure logs and never blocks startup.
 * Safe to remove once no 2.34 hosts remain.
 * @param {string} [bridge_dir=WEB_BRIDGE_DIR] - Web bridge root
 */
export const retire_brief = ( bridge_dir = WEB_BRIDGE_DIR ) => {
    try {
        rmSync( join( web_bridge_paths( bridge_dir ).host, `brief.json` ), { force: true } )
    } catch ( error ) {
        log.warn( `Could not remove the retired brief.json: ${ error.message }` )
    }
}

/**
 * 2.81 drew a picture per repository, 2.82 took them out: drop the drawings it stored.
 * Cleanup only, so a failure logs and never blocks startup.
 * Safe to remove once no 2.81 hosts remain.
 * @param {Object} [options]
 * @param {string} [options.bridge_dir=WEB_BRIDGE_DIR] - Web bridge root
 * @param {string} [options.babysit_dir=BABYSIT_DIR] - Babysit's own folder
 */
export const retire_pictures = ( { bridge_dir = WEB_BRIDGE_DIR, babysit_dir = BABYSIT_DIR } = {} ) => {
    for( const path of [ join( babysit_dir, `pictures.json` ), join( web_bridge_paths( bridge_dir ).state, `pictures` ) ] ) {
        try {
            rmSync( path, { force: true, recursive: true } )
        } catch ( error ) {
            log.warn( `Could not remove the retired ${ path }: ${ error.message }` )
        }
    }
}

/**
 * Build a publisher. Seams keep tests in temp directories.
 * @param {Object} [options]
 * @returns {{ publish_all: Function, publish_results: Function }}
 */
export const create_publisher = ( {
    bridge_dir = WEB_BRIDGE_DIR,
    asks_root = ASKS_DIR,
    threads_root = THREADS_DIR,
    artifacts_root = ARTIFACTS_DIR,
    files_root = FILES_DIR,
    prefs_path = WEB_PREFS_PATH,
    // Colleagues: each gets their own prefs-<id>.json (src/users/files.js)
    users = () => read_users( { path: users_path( bridge_dir ) } ),
    users_root = undefined,
    now = Date.now,
    roots = () => [],
    sessions = () => list_stored_sessions(),
    live_tmux = async () => new Set(),
    catalog = () => ( { repos: [], presets: [] } ),
    env_groups = () => [],
    mounts = () => [],
    // Babysit settings: names and whether each is set, never a value (src/settings/store.js)
    settings = () => [],
    // Bundled prompts for Settings › Prompts (src/settings/prompt_catalog.js); null publishes none
    prompts = () => null,
    subscriptions = () => [],
    models = () => ( {} ),
    usage_index = USAGE_INDEX_PATH,
    // Off unless given (serve.js): tests must never count the real archive
    collect_usage = null,
    // Logos per repository (logos.js); off unless given, for the same reason: they ask a model
    logos = null,
    // Skills per repo and from the user's home (src/web_host/skills.js)
    skills = () => ( { user: [], shared: false, repos: {} } ),
    defaults = () => ( {} ),
    // The last `babysit update`, step by step (src/cli/update_status.js)
    update_status = () => null,
    recover_candidates = async () => [],
    archive_root = () => transcript_archive_root(),
    ingest = ingest_thread,
    version = pkg.version,
    publish = publish_host_file,
    publish_thread_fn = publish_thread,
    measure = measure_disk,
    sample_system = () => null,
} = {} ) => {

    const published = new Map()
    const thread_signatures = new Map()
    const backfill_tried = new Set()
    let backfilling = null
    let recover = []
    let recover_at = -Infinity
    let recovering = null
    let system_sample = null
    let system_signature = null
    let system_at = -Infinity
    let system_published_at = -Infinity
    const disk_cache = new Map()
    let measuring = null
    let counting = null
    let counting_fresh = false
    let recounted_at = -Infinity
    let count_error = null
    let counted_at = -Infinity
    let last_usage = null
    const stopping = new AbortController()

    // Write only when the body changed (published_at alone is no change)
    const publish_if_changed = ( name, body ) => {
        const text = JSON.stringify( body )
        if( published.get( name ) === text ) return false
        publish( name, body, { directory: bridge_dir, now } )
        published.set( name, text )
        return true
    }

    // `recover --dry-run --json` is slow; refresh in the background
    const refresh_recover = records => {
        if( recovering || now() - recover_at < RECOVER_REFRESH_MS ) return
        recover_at = now()
        const names = new Map( records.map( session => [ session.babysit_id, session.name || null ] ) )
        const owners = new Map( records.map( session => [ session.babysit_id, owner_of( session ) ] ) )
        recovering = Promise.resolve()
            .then( recover_candidates )
            .then( results => {
                recover = ( results || [] )
                    .filter( result => result && result.status !== `active` && IDENTIFIER.test( result.id || `` ) )
                    .map( result => ( { id: result.id, name: names.get( result.id ) ?? null, owner: owners.get( result.id ) || owner_of( null ), status: result.status, blockers: result.reason ? [ result.reason ] : [] } ) )
            } )
            .catch( error => log.debug( `Recover candidates unavailable: ${ error.message }` ) )
            .finally( () => recovering = null )
    }

    // Cached size, or null while unknown; a stale or missing entry starts one background measure
    const disk_bytes = path => {
        const cached = disk_cache.get( path )
        if( ( !cached || now() - cached.at > DISK_TTL_MS ) && !measuring ) {
            disk_cache.set( path, { bytes: cached?.bytes ?? null, at: now() } )
            measuring = Promise.resolve()
                .then( () => existsSync( path ) ? measure( path ) : null )
                .then( bytes => disk_cache.set( path, { bytes: Number.isFinite( bytes ) ? bytes : null, at: now() } ) )
                .catch( () => {} )
                .finally( () => measuring = null )
        }
        return cached?.bytes ?? null
    }

    const publish_closed_threads = ( history, threads, cache = null ) => {
        let written = 0
        for( const entry of history ) {
            if( written >= MAX_THREAD_DOCS_PER_PASS ) break
            if( !IDENTIFIER.test( entry.thread_id ) ) continue
            const directory = join( threads_root, entry.thread_id )
            const meta = cache?.meta.get( entry.thread_id ) ?? read_thread_meta( entry.thread_id, { root: threads_root } )
            const queue = cache?.queue.get( entry.thread_id ) ?? read_queue( entry.thread_id, { root: threads_root } )
            // Queue edits on a dormant thread must republish its doc too
            const signature = `${ file_signature( join( directory, `journal.jsonl` ) ) }|${ meta.rev || 0 }|${ queue.rev || 0 }|${ entry.name }|${ JSON.stringify( entry.archived ) }`
            if( thread_signatures.get( entry.thread_id ) === signature ) continue
            publish_thread_fn( {
                thread_id: entry.thread_id,
                launches: entry.launches,
                owner: entry.owner,
                name: entry.name,
                summary: meta.summary,
                where: meta.where || null,
                plan: meta.plan,
                plan_at: meta.plan_at || null,
                stats: meta.stats,
                entries: read_journal( entry.thread_id, { root: threads_root } ),
                queue,
                archived: entry.archived,
            }, { directory: bridge_dir, now } )
            thread_signatures.set( entry.thread_id, signature )
            written += 1
        }
        backfill( history, threads )
    }

    // One background ingest at a time, each thread tried once per process
    const backfill = ( history, threads ) => {
        if( backfilling ) return
        const root = archive_root()
        if( !root || !existsSync( root ) ) return
        const next = history.find( entry => !backfill_tried.has( entry.thread_id )
            && IDENTIFIER.test( entry.thread_id )
            && !existsSync( join( threads_root, entry.thread_id, `journal.jsonl` ) ) )
        if( !next ) return
        backfill_tried.add( next.thread_id )
        const launches = [ ...threads.get( next.thread_id ) || [] ].reverse()
        backfilling = Promise.resolve()
            .then( () => ingest( { thread_id: next.thread_id, sessions: launches, archive_root: root } ) )
            .catch( error => log.debug( `Backfill of ${ next.thread_id } failed: ${ error.message }` ) )
            .finally( () => backfilling = null )
    }

    // Expired links go first, so the doc never lists a link whose files are gone
    const offer_artifacts = ( threads, live, cache = null ) => {
        try {
            prune_expired_public( { root: artifacts_root, bridge_dir, now: now() } )
        } catch ( error ) {
            log.debug( `Expired public links not pruned: ${ error.message }` )
        }
        const index = read_artifact_index( { root: artifacts_root } )
        const { locked, ...document } = build_artifacts( index, thread_states( threads, live, threads_root, cache ), { now: now(), root: artifacts_root } )
        // This order: a link that just got a password leaves the open list first. Stopped
        // halfway it is a 404, for companions of any version, never still open
        const changed = publish_if_changed( `artifacts`, document )
        return publish_if_changed( `locked_links`, { links: locked } ) || changed
    }

    // Counting reads the whole archive: one pass at a time, never awaited by the publish loop
    // `fresh`: someone asked, so not in ten minutes but now, at newly fetched prices
    const refresh_usage = ( records, colleagues, { fresh = false } = {} ) => {
        if( !collect_usage || counting ) return
        if( !fresh && now() - counted_at < USAGE_REFRESH_MS ) return
        counted_at = now()
        counting_fresh = fresh
        count_error = null
        counting = Promise.resolve()
            .then( () => collect_usage( {
                archive: archive_root(),
                index: usage_index,
                sessions: records,
                people: [ { id: ADMIN_ID, name: `Admin` }, ...colleagues ],
                fresh,
                signal: stopping.signal,
                now,
            } ) )
            .then( ( { document, errors } ) => {
                errors.forEach( error => log.warn( `Usage statistics, not counted: ${ error }` ) )
                last_usage = document
                publish_if_changed( `usage_stats`, document )
                // A cut-short first pass goes on right away
                if( document.status === `building` ) counted_at = -Infinity
                else if( fresh ) recounted_at = now()
            } )
            .catch( error => {
                if( stopping.signal.aborted ) return
                count_error = error
                log.warn( `Usage statistics unavailable: ${ error.message }` )
                // The page keeps the last numbers and says they stopped
                last_usage ||= published_usage( bridge_dir )
                publish_if_changed( `usage_stats`, { ...last_usage, status: `error` } )
            } )
            // A full disk fails the notice too; the next pass tries again
            .catch( error => log.warn( `Usage statistics not published: ${ error.message }` ) )
            .finally( () => counting = null )
    }

    // Pruned first, so the web never offers a file that is gone. A failing store never stops the pass
    const offer_files = limits => {
        try {
            prune_files( limits, { root: files_root, now: now(), held: () => held_files( { threads_root, asks_root } ) } )
            return publish_if_changed( `files`, { files: stored_files( { root: files_root } ) } )
        } catch ( error ) {
            log.debug( `Uploaded files not published: ${ error.message }` )
            return false
        }
    }

    // Apart from the list: a picture that can't be shown must not hold back what can be sent again
    const offer_images = () => {
        try {
            sync_images( { root: files_root, bridge_dir } )
        } catch ( error ) {
            log.debug( `Images not offered to the web: ${ error.message }` )
        }
    }

    return {

        /**
         * Publish fleet, prefs, asks and closed thread docs (only changes).
         * @returns {Promise<string[]>} Names of the files rewritten
         */
        async publish_all() {

            const records = sessions()
            const live = await live_tmux()
            const threads = group_threads( records )
            // Share one pass of meta.json / queue.json reads across build_history,
            // publish_closed_threads, and artifact thread_states.
            const pass_cache = { meta: new Map(), queue: new Map() }
            const history = build_history( threads, live, threads_root, disk_bytes, pass_cache )
            const prefs = read_prefs( { path: prefs_path } )
            const asks = build_asks( asks_root )
            const current = catalog()
            refresh_recover( records )
            // Decoration: never a reason for the board to stop updating
            safely( () => logos?.look( records, live ) )
            // Checked every publish, so a dismiss or archive clears its row at once:
            // archived threads live in the Archive drawer, closed ones are done
            const settled = new Set( records.filter( session => session.archived_at || session.expected_open === false ).map( session => session.babysit_id ) )

            const written = []
            const offer = ( name, body ) => publish_if_changed( name, body ) && written.push( name )

            offer( `fleet`, {
                roots: roots(),
                repos: current.repos.map( ( { key, path, name, recent_at, kind, repo_count } ) => ( { key, path, name, recent_at: recent_at || null, kind: kind || `repo`, ...kind === `workspace` ? { repo_count } : {} } ) ),
                presets: current.presets.map( ( { id, repo_key, label } ) => ( { id, repo_key, label } ) ),
                history,
                recover: [ ...recover.filter( candidate => !settled.has( candidate.id ) ), ...failed_restarts( threads, live, now() ) ],
                version,
                update: update_status(),
                // Request kinds this dispatcher runs: the web gates wake/unarchive on it
                host_kinds: [ ...HOST_KINDS ],
                // Prefs features this dispatcher validates: the web hides saved prompts / section views without them.
                // `groups`: launch `group` + the `group` op; `launch_model`: launch `model`/`effort`
                // `public_passwords`: a `lock` on publicize, and the public_link `protect` op
                // `message_files`: `files` on every request that carries a message
                // `snooze_open`: a snooze with `until: null`, which never ends by itself
                // `users`: per-user prefs files, owners on every published record, and the USER_KINDS
                host_features: [ `prompts`, `sections`, `loop_countdown`, `muted`, `launch_options`, `launch_model`, `launch_prompt`, `long_notes`, `snooze`, `snooze_open`, `groups`, `new_project`, `mounts`, `users`, `skills`, `public_passwords`, `files`, `launch_queue`, `voice`, `repo_sync`, `message_files` ],
                // Repo key → its logo's file
                logos: safely( () => logos?.published() ),
                // Whether they are on, and where each came from, for the admin's Project logo dialog
                logo_control: safely( () => logos?.control() ),
                // ~/.babysitrc groups for the launch/restart env chips: variable names only, never values
                env_groups: ( () => {
                    try {
                        return env_groups()
                    } catch {
                        return []
                    }
                } )(),
                // Babysit settings for the admin's Settings › Babysit pane: set or not, never the value
                settings: ( () => {
                    try {
                        return settings()
                    } catch {
                        return []
                    }
                } )(),
                // Subscriptions per agent, in rank order, for the admin: names and dates, never a token
                subscriptions: ( () => {
                    try {
                        return subscriptions()
                    } catch {
                        return []
                    }
                } )(),
                // Named host mounts (babysit mounts) for the launch chips; a failing read publishes none
                mounts: ( () => {
                    try {
                        return mounts()
                    } catch {
                        return []
                    }
                } )(),
                // Skill names per agent for the composer's / menu; a failing read publishes none
                skills: safely( () => skills( current.repos ) ),
                // Model suggestions per agent for the pickers (Codex's own catalog), and the
                // model each agent's "default" runs; a failing source publishes none
                models: safely( models ),
                defaults: launch_defaults_of( safely( defaults ) ),
            } )
            // Not in fleet: a web server from before 2.66 would hand colleagues the whole list
            const closed = new Set( history.map( ( { thread_id } ) => thread_id ) )
            offer( `recent_threads`, { threads: recent_threads( threads, pass_cache, threads_root, ( thread_id, latest ) => closed.has( thread_id ) || live.has( latest.tmux_session ) ) } )
            // Top-level fields: the web server reads `notify`, `pins`, … directly
            offer( `prefs`, prefs )
            // A broken users.json publishes no colleague prefs this pass, never someone else's
            let colleagues = null
            try {
                colleagues = users()
            } catch ( error ) {
                log.warn( `Colleague prefs not published: ${ error.message }` )
            }
            for( const user of colleagues || [] ) offer( `prefs-${ user.id }`, {
                ...read_prefs( { path: prefs_path_for( user.id, { root: users_root } ) } ),
                // The admin's file limits hold for everybody
                files: prefs.files,
            } )
            const bundled_prompts = safely( prompts )
            if( bundled_prompts?.prompts ) offer( `prompts`, bundled_prompts )
            offer( `asks`, { asks } )
            if( offer_artifacts( threads, live, pass_cache ) ) written.push( `artifacts` )
            if( offer_files( prefs.files ) ) written.push( `files` )
            offer_images()

            // Whole-host CPU, RAM, swap and disk usage (sampled every 10s; republished on change or every 60s)
            if( now() - system_at >= SYSTEM_REFRESH_MS ) {
                system_at = now()
                try {
                    const sampled = sample_system()
                    if( sampled && typeof sampled === `object` && !Array.isArray( sampled ) ) {
                        const metrics = { ...sampled }
                        delete metrics.sampled_at
                        const signature = JSON.stringify( metrics )
                        if( signature !== system_signature || now() - system_published_at >= SYSTEM_HEARTBEAT_MS ) {
                            system_sample = sampled
                            system_signature = signature
                            system_published_at = now()
                        }
                    } else {
                        system_sample = null
                        system_signature = null
                    }
                } catch ( error ) {
                    log.debug( `Host system sample unavailable: ${ error.message }` )
                }
            }
            if( system_sample ) offer( `system`, system_sample )

            publish_closed_threads( history, threads, pass_cache )
            // Without the names everyone would read as a former user: the next pass counts
            if( colleagues ) refresh_usage( records, colleagues )
            return written

        },

        /**
         * Count usage now, at newly fetched prices, and publish it. A scheduled pass under
         * way may have older prices, so it ends first; one that somebody asked for is shared,
         * also for a minute after it.
         * @returns {Promise<void>} Once published; throws why a count failed (the page's document says so too)
         */
        async recount_usage() {
            while( counting && !counting_fresh ) await counting
            if( now() - recounted_at < RECOUNT_MS ) return
            refresh_usage( sessions(), users(), { fresh: true } )
            await counting
            if( count_error ) throw count_error
        },

        /** Stop the usage reader: the service's children outlive it otherwise */
        close() {
            stopping.abort()
        },

        /**
         * Republish only the artifacts doc (after a dispatcher artifact request).
         * @returns {Promise<boolean>} Whether it changed
         */
        async publish_artifacts() {
            return offer_artifacts( group_threads( sessions() ), await live_tmux() )
        },

        /** @param {Object} body - From results_body */
        publish_results( body ) {
            publish_if_changed( `results`, body )
        },

        /** Publish the queued launches (the dispatcher knows what each waits for). */
        publish_launch_queue( body ) {
            publish_if_changed( `launch_queue`, body )
        },

        /** Publish voice messages still under way, and whether the speech model is there. */
        publish_voice( body ) {
            publish_if_changed( `voice`, body )
        },

        /** Background work still in flight (tests await it). */
        settled() {
            return Promise.all( [ recovering, backfilling, measuring ] )
        },

    }

}
