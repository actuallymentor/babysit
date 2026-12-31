import { createInterface } from 'readline/promises'
import { realpathSync } from 'fs'
import { join, resolve } from 'path'

import { clone_lock_status, STATE_DIR_NAME } from '../clone.js'
import {
    clone_directory_size,
    list_managed_clones,
    path_is_inside_clone,
    prune_managed_clone,
    recover_prune_operations,
} from '../prune.js'
import { inspect_docker_container_state } from '../docker/file_transport.js'
import { plan_docker_prune, prune_unused_docker, remove_tree_as_root } from '../docker/prune.js'
import { directory_bytes, format_bytes, group_by_filesystem, tilde } from '../disk.js'
import { read_disk_health } from '../disk_health.js'
import { docker_root_dir } from '../docker/disk_usage.js'
import { inspect_stored_sessions, update_session } from '../sessions/store.js'
import { list_sessions } from '../tmux/session.js'
import { CLONES_DIR, SESSIONS_DIR } from '../utils/paths.js'
import { sweep_stale_host_sessions } from '../runtime/host/index.js'
import { closed_artifacts, prune_closed_artifacts } from '../artifacts/prune.js'
import { is_monitor_alive } from './monitor_process.js'
import { format_table } from './list.js'

export const DEFAULT_UNUSED_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1_000
const ACTIVE_CONTAINER_STATES = new Set( [ `created`, `running`, `paused`, `restarting` ] )

const canonical_path = path => {

    try {
        return realpathSync.native( path )
    } catch {
        return resolve( path )
    }

}

const parsed_time = value => {

    const milliseconds = Date.parse( value )
    return Number.isNaN( milliseconds ) ? null : milliseconds

}

const session_matches_clone = ( session, clone ) => {

    if( session.clone_id === clone.clone_id ) return true
    if( typeof session.clone_path === `string` && canonical_path( session.clone_path ) === clone.clone_path ) return true

    return session.babysit_id === clone.clone_id
        && ( session.clone || Array.isArray( session.modifiers ) && session.modifiers.includes( `clone` ) )

}

/**
 * Group stored launch records belonging to one durable clone.
 * @param {Object} clone - Managed clone metadata
 * @param {Array<{ session: Object }>} records - Stored session records
 * @returns {Array<{ session: Object, path: string, updated_at: string }>} Clone-family records
 */
export const clone_session_records = ( clone, records ) =>
    records.filter( ( { session } ) => session_matches_clone( session, clone ) )

/**
 * Resolve the latest trustworthy use time for a clone family.
 * Record mtime covers legacy long-running sessions whose launch timestamp is old.
 * @param {Object} clone - Managed clone metadata
 * @param {Array<{ session: Object, updated_at: string }>} records - Clone-family records
 * @returns {number|null} Epoch milliseconds, or null when no timestamp is usable
 */
export const clone_last_used_at = ( clone, records ) => {

    const timestamps = [
        clone.created_at,
        ...records.flatMap( ( { session, updated_at } ) => [
            session.last_used_at,
            session.ended_at,
            session.monitor_started_at,
            session.started_at,
            updated_at,
        ] ),
    ].map( parsed_time ).filter( Number.isFinite )

    return timestamps.length ? Math.max( ...timestamps ) : null

}

const inspect_clone_protection = async ( clone, family, {
    live_tmux_names,
    current_workspace,
    registry_error = null,
    tmux_error = null,
    inspect_container = inspect_docker_container_state,
    monitor_alive = is_monitor_alive,
    inspect_lock = true,
} ) => {

    if( current_workspace && path_is_inside_clone( clone.clone_path, current_workspace ) ) {
        return { active: false, reason: `protected: current directory` }
    }
    if( registry_error ) return { active: false, reason: `protected: ${ registry_error }` }
    if( tmux_error ) return { active: false, reason: `protected: tmux check failed` }

    if( family.some( ( { session } ) => live_tmux_names.has( session.tmux_session ) ) ) {
        return { active: true, reason: `active: tmux` }
    }

    if( family.some( ( { session } ) => monitor_alive( session.monitor_pid, session.monitor_token ) ) ) {
        return { active: true, reason: `active: monitor` }
    }

    if( inspect_lock ) {
        const lock = clone_lock_status( clone.clone_path )
        if( lock === `locked` ) return { active: true, reason: `active: launch` }
        if( lock === `unknown` ) return { active: false, reason: `protected: clone lock unreadable` }
    }

    // A reboot can remove every process and container while the user still
    // expects this clone to return. Durable intent protects the entire family.
    if( family.some( ( { session } ) => session.recovery_version && session.expected_open === true ) ) {
        return { active: false, reason: `protected: recovery pending` }
    }

    // Archiving puts a session away, it does not discard it: even with its
    // tmux and container gone the clone stays until `babysit open` un-archives
    // it and the session ends normally. Its image stays too (no clone_pruned_at).
    if( family.some( ( { session } ) => session.archived_at ) ) {
        return { active: false, reason: `protected: archived` }
    }

    const uncertain_sessions = family.filter( ( { session } ) =>
        [ `active`, `preparing` ].includes( session.status )
        || session.container_cleaned === false
        || session.credentials_cleaned === false
    )

    for( const { session } of uncertain_sessions ) {
        const container = session.container_id || session.container_name
        if( typeof container !== `string` || !container ) {
            return { active: false, reason: `protected: activity unknown` }
        }

        let state
        try {
            state = await inspect_container( container )
        } catch {
            return { active: false, reason: `protected: Docker check failed` }
        }

        if( ACTIVE_CONTAINER_STATES.has( state ) ) return { active: true, reason: `active: container` }
        if( state || session.credentials_cleaned === false ) {
            return { active: false, reason: `protected: recovery pending` }
        }
    }

    return { active: false, reason: null }

}

const inspect_clone_size = clone => {

    try {
        return { size_bytes: clone_directory_size( clone.clone_path ), size_error: null }
    } catch ( error ) {
        return { size_bytes: null, size_error: error }
    }

}

/**
 * Build the clone inventory used by both listing and destructive selection.
 * Liveness failures remain visible and make every affected clone ineligible.
 * @param {Object} [options]
 * @param {string} [options.clones_dir] - Clone root
 * @param {string} [options.sessions_dir] - Session registry root
 * @param {Function} [options.list_tmux] - Strict tmux session reader
 * @param {Function} [options.inspect_container] - Docker state reader
 * @param {Function} [options.monitor_alive] - Monitor liveness reader
 * @param {Function} [options.get_cwd] - Current directory reader
 * @param {string[]} [options.clone_ids] - Optional clone ids for focused revalidation
 * @param {Function} [options.clone_size] - Clone → `{ size_bytes, size_error }`
 * @returns {Promise<Object>} Clone inventory and safety diagnostics
 */
export const inspect_clone_inventory = async ( {
    clones_dir = CLONES_DIR,
    sessions_dir = SESSIONS_DIR,
    list_tmux = () => list_sessions( { strict: true } ),
    inspect_container = inspect_docker_container_state,
    monitor_alive = is_monitor_alive,
    get_cwd = process.cwd,
    inspect_locks = true,
    clone_ids = null,
    clone_size = inspect_clone_size,
} = {} ) => {

    const managed = list_managed_clones( { clones_dir } )
    const stored = inspect_stored_sessions( { directory: sessions_dir } )
    let tmux_sessions = []
    let tmux_error = null

    try {
        tmux_sessions = await list_tmux()
    } catch ( error ) {
        tmux_error = error
    }

    const live_tmux_names = new Set( tmux_sessions.map( ( { name } ) => name ) )
    const stored_tmux_names = new Set( stored.records.map( ( { session } ) => session.tmux_session ).filter( Boolean ) )
    const unowned_tmux_sessions = tmux_sessions.filter( ( { name } ) => !stored_tmux_names.has( name ) )
    const registry_error = stored.invalid_files.length
        ? `session registry unreadable`
        : unowned_tmux_sessions.length
            ? `session ownership unknown`
            : null
    const current_workspace = canonical_path( get_cwd() )
    const selected_ids = clone_ids ? new Set( clone_ids ) : null
    const selected_clones = selected_ids
        ? managed.clones.filter( ( { clone_id } ) => selected_ids.has( clone_id ) )
        : managed.clones
    const clones = await Promise.all( selected_clones.map( async clone => {
        const records = clone_session_records( clone, stored.records )
        const last_used_at = clone_last_used_at( clone, records )
        const { size_bytes, size_error } = clone_size( clone )
        const protection = await inspect_clone_protection( clone, records, {
            live_tmux_names,
            current_workspace,
            registry_error,
            tmux_error,
            inspect_container,
            monitor_alive,
            inspect_lock: inspect_locks,
        } )
        const size_reason = size_error?.code === `BABYSIT_CLONE_CROSS_DEVICE`
            ? `protected: mounted filesystem`
            : size_error
                ? `protected: unreadable clone`
                : null
        const reason = protection.reason || size_reason
        const latest_record = records.reduce( ( latest, record ) => {
            if( !latest ) return record
            return parsed_time( record.updated_at ) > parsed_time( latest.updated_at ) ? record : latest
        }, null )

        return {
            ...clone,
            records,
            name: latest_record?.session.name || `-`,
            last_used_at,
            size_bytes,
            size_error,
            active: protection.active,
            available: !reason,
            status: reason || `available`,
        }
    } ) )

    return {
        ...managed,
        clones: clones.sort( ( a, b ) => ( a.last_used_at ?? Infinity ) - ( b.last_used_at ?? Infinity ) ),
        invalid_session_files: stored.invalid_files,
        unowned_tmux_sessions,
        tmux_error,
    }

}

/**
 * Select available clones under an age or all-unused policy.
 * @param {Object[]} clones - Annotated clone inventory
 * @param {{ mode: 'days'|'all', days?: number }} policy - Retention policy
 * @param {number} [now] - Current epoch milliseconds
 * @returns {Object[]} Eligible clones
 */
export const select_prune_candidates = ( clones, policy, now = Date.now() ) => {

    const available = clones.filter( clone => clone.available )
    if( policy.mode === `all` ) return available

    const cutoff = now - policy.days * DAY_MS
    return available.filter( clone => Number.isFinite( clone.last_used_at ) && clone.last_used_at <= cutoff )

}

/**
 * Parse a custom retention period.
 * @param {string} value - User input
 * @returns {number|null} Whole days, including zero, or null when invalid
 */
export const parse_prune_days = value => {

    const normalized = String( value ).trim()
    if( !/^\d+$/.test( normalized ) ) return null

    const days = Number( normalized )
    return Number.isSafeInteger( days ) ? days : null

}

const format_last_used = milliseconds => Number.isFinite( milliseconds )
    ? new Date( milliseconds ).toISOString().slice( 0, 10 )
    : `unknown`

const format_age = ( milliseconds, now ) => {

    if( !Number.isFinite( milliseconds ) ) return `unknown`
    return `${ Math.max( 0, Math.floor( ( now - milliseconds ) / DAY_MS ) ) }d`

}

const write_line = ( output, value = `` ) => output.write( `${ value }\n` )

const print_inventory_summary = ( inventory, output ) => {

    const active = inventory.clones.filter( clone => clone.active ).length
    const protected_count = inventory.clones.filter( clone => !clone.active && !clone.available ).length
    const noun = inventory.clones.length === 1 ? `clone` : `clones`
    write_line( output, `${ inventory.clones.length } ${ noun } currently in ${ inventory.clone_root } (${ active } active, ${ protected_count } protected).` )

    if( inventory.ignored_entries.length || inventory.invalid_manifests.length ) {
        write_line( output, `${ inventory.ignored_entries.length + inventory.invalid_manifests.length } unrecognized clone entries were ignored.` )
    }
    if( inventory.pending_prunes.length ) {
        write_line( output, `${ inventory.pending_prunes.length } interrupted prune operations remain in quarantine.` )
    }

}

const print_clone_table = ( clones, output, now = Date.now() ) => {

    if( !clones.length ) return

    const table = format_table(
        [ `NAME`, `CLONE ID`, `LAST USED`, `AGE`, `STATUS`, `SIZE`, `DIRECTORY` ],
        clones.map( clone => [
            clone.name,
            clone.clone_id,
            format_last_used( clone.last_used_at ),
            format_age( clone.last_used_at, now ),
            clone.status,
            format_bytes( clone.size_bytes ),
            clone.clone_path,
        ] )
    )

    write_line( output )
    write_line( output, `  ${ table.header }` )
    write_line( output, `  ${ table.divider }` )
    table.rows.forEach( row => write_line( output, `  ${ row }` ) )
    write_line( output )

}

// `2 artifacts, 4.1 MB`
const artifact_summary = artifacts => `${ artifacts.length } artifact${ artifacts.length === 1 ? `` : `s` }, ${ format_bytes( artifacts.reduce( ( total, { bytes } ) => total + ( bytes || 0 ), 0 ) ) }`

const clone_total = clones => clones.reduce( ( total, { size_bytes } ) => total + ( size_bytes ?? 0 ), 0 )

// `3 clones, 84 GB` for one retention policy
const policy_summary = ( clones, policy, now ) => {

    const candidates = select_prune_candidates( clones, policy, now )
    const noun = candidates.length === 1 ? `clone` : `clones`
    return `${ candidates.length } ${ noun }, ${ format_bytes( clone_total( candidates ) ) }`

}

// `3.0 GB to 9.0 GB`, or `up to 9.0 GB` when the lower bound is unknown
const range_text = ( low, high ) => Number.isFinite( low ) && low < high
    ? `${ format_bytes( low ) } to ${ format_bytes( high ) }`
    : `up to ${ format_bytes( high ) }`

// Shared layers make image sizes a range: bytes no other image uses go for
// sure, the rest only when every image sharing them goes too
const image_estimate = ( { image_bytes, image_unique_bytes } ) => range_text( image_unique_bytes, image_bytes )

const docker_rows = plan => {

    if( plan.error ) return [ [ `Docker`, `unavailable: ${ plan.error.message }` ] ]

    // Shared cache rows may only drop metadata, so they only raise the upper bound
    const cache = Number.isFinite( plan.build_cache_bytes )
        ? `${ range_text( plan.build_cache_private_bytes, plan.build_cache_bytes ) }${ Number.isFinite( plan.build_cache_total_bytes ) ? ` of ${ format_bytes( plan.build_cache_total_bytes ) }` : `` }`
        : `unknown`

    return [
        [ `Docker build cache unused ${ plan.build_cache_hours }+ hours`, cache ],
        [ `Babysit Docker images, ${ plan.images.length } unused`, image_estimate( plan ) ],
        [ `Babysit stopped containers, ${ plan.containers.length }`, `size not measured` ],
    ]

}

/**
 * Print where reclaimable space is, before anything is deleted.
 * @param {Object} report - `{ docker_plan, clones, trash_bytes, filesystems, now }`
 * @param {NodeJS.WritableStream} output
 */
export const print_reclaimable = ( { docker_plan, clones, trash_bytes, filesystems, now, artifacts = [] }, output ) => {

    const rows = [
        ...docker_plan ? docker_rows( docker_plan ) : [],
        [ `Clones unused ${ DEFAULT_UNUSED_DAYS }+ days`, policy_summary( clones, { mode: `days`, days: DEFAULT_UNUSED_DAYS }, now ) ],
        [ `Clones not in use`, policy_summary( clones, { mode: `all` }, now ) ],
        ...trash_bytes > 0 ? [ [ `Interrupted prune leftovers`, format_bytes( trash_bytes ) ] ] : [],
        ...artifacts.length ? [ [ `Closed-thread artifacts, published ${ DEFAULT_UNUSED_DAYS }+ days ago`, artifact_summary( artifacts ) ] ] : [],
    ]
    const table = format_table( [ `RECLAIMABLE`, `ESTIMATE` ], rows )

    write_line( output )
    write_line( output, `  ${ table.header }` )
    write_line( output, `  ${ table.divider }` )
    table.rows.forEach( row => write_line( output, `  ${ row }` ) )

    for( const { path, total_bytes, free_bytes } of filesystems ) {
        write_line( output, `  Disk holding ${ tilde( path ) }: ${ format_bytes( total_bytes - free_bytes ) } of ${ format_bytes( total_bytes ) } used, ${ format_bytes( free_bytes ) } free.` )
    }

}

/**
 * Space freed per filesystem, from free space before and after. Truthful
 * where estimates are not: shared layers and hard links count once.
 * @param {Object[]} before - group_by_filesystem result before pruning
 * @param {Object[]} after - The same, after
 * @returns {string[]} One line per filesystem
 */
export const freed_lines = ( before, after ) => before.flatMap( previous => {

    const current = after.find( ( { dev } ) => dev === previous.dev )
    if( !current ) return []

    const freed = Math.max( 0, current.free_bytes - previous.free_bytes )
    // ZFS releases deleted blocks in the background, so free space trails deletion
    const lag = previous.zfs ? ` (ZFS frees space in the background; more may follow)` : ``
    return [ `Freed ${ format_bytes( freed ) } on the disk holding ${ tilde( previous.path ) }${ lag }.` ]

} )

const choose_policy = async ( question, output, clones, now ) => {

    write_line( output )
    write_line( output, `Which clone copies should be pruned?` )
    write_line( output, `  1. Unused for ${ DEFAULT_UNUSED_DAYS } days (default): ${ policy_summary( clones, { mode: `days`, days: DEFAULT_UNUSED_DAYS }, now ) }` )
    write_line( output, `  2. All not in use: ${ policy_summary( clones, { mode: `all` }, now ) }` )
    write_line( output, `  3. Custom amount of days` )

    while( true ) {
        const choice = ( await question( `Choose [1]: ` ) ).trim() || `1`
        if( choice === `1` ) return { mode: `days`, days: DEFAULT_UNUSED_DAYS }
        if( choice === `2` ) return { mode: `all` }
        if( choice !== `3` ) {
            write_line( output, `Choose 1, 2, or 3.` )
            continue
        }

        while( true ) {
            const days = parse_prune_days( await question( `Unused for how many days? (0 means all not in use): ` ) )
            if( days === 0 ) return { mode: `all` }
            if( days !== null ) return { mode: `days`, days }
            write_line( output, `Enter a whole number of days, zero or greater.` )
        }
    }

}

const session_marker = sessions_dir => async ( session_ids, pruned_at ) => {

    session_ids.forEach( babysit_id => update_session( babysit_id, {
        clone_pruned_at: pruned_at,
        monitor_pid: null,
        status: `pruned`,
    }, { directory: sessions_dir } ) )

}

/**
 * Show what can be reclaimed and where, then interactively prune unused
 * Docker data and managed workspaces and report the space actually freed.
 * @param {Object} cmd - Parsed prune command
 * @param {Object} [dependencies]
 * @param {NodeJS.ReadableStream} [dependencies.input] - Interactive input
 * @param {NodeJS.WritableStream} [dependencies.output] - Command output
 * @param {string} [dependencies.clones_dir] - Clone root
 * @param {string} [dependencies.sessions_dir] - Session registry root
 * @param {Function} [dependencies.inspect_inventory] - Inventory loader
 * @param {Function} [dependencies.prune_clone] - Managed deletion function
 * @param {Function} [dependencies.recover_prunes] - Interrupted prune recovery
 * @param {Function} [dependencies.ask] - Prompt reader, injectable for tests
 * @param {Function} [dependencies.prune_docker] - Docker cleanup runner
 * @param {Function} [dependencies.plan_docker] - Docker cleanup planner, deletes nothing
 * @param {Function} [dependencies.measure_directory] - Directory size reader for leftovers
 * @param {Function} [dependencies.read_health] - Cached storage health, for Docker's data path
 * @param {Function} [dependencies.find_root_dir] - Docker data path lookup when nothing is cached
 * @param {Object} [dependencies.disk_seams] - statfs/stat seams for free space
 * @param {Function} [dependencies.now] - Epoch millisecond reader
 * @param {Function} [dependencies.sweep_host] - Dead host launch file cleanup
 * @param {Object} [dependencies.artifacts] - Closed-thread artifacts `{ list( policy, { now } ), prune( ids ) }`
 * @returns {Promise<void>}
 */
export const cmd_prune = async ( cmd, {
    input = process.stdin,
    output = process.stdout,
    clones_dir = CLONES_DIR,
    sessions_dir = SESSIONS_DIR,
    inspect_inventory = options => inspect_clone_inventory( options ),
    prune_clone = prune_managed_clone,
    recover_prunes = recover_prune_operations,
    prune_docker = prune_unused_docker,
    plan_docker = plan_docker_prune,
    remove_as_root = remove_tree_as_root,
    measure_directory = directory_bytes,
    read_health = read_disk_health,
    find_root_dir = () => docker_root_dir( { timeout_ms: 20_000 } ),
    disk_seams = undefined,
    ask = null,
    now = Date.now,
    sweep_host = sweep_stale_host_sessions,
    artifacts = { list: closed_artifacts, prune: prune_closed_artifacts },
} = {} ) => {

    if( !cmd.flags.list && !input.isTTY ) {
        throw new Error( `babysit prune requires an interactive terminal; use babysit prune --list to inspect clones.` )
    }

    const inventory_options = { clones_dir, sessions_dir }
    const mark_sessions = session_marker( sessions_dir )

    // Free space before anything is deleted, recovery included
    const storage = [
        { path: clones_dir, label: `clones` },
        // Without a cached answer from `watch`, ask once: Docker cleanup may
        // free space on a disk other than the clones
        { path: read_health().docker_root_dir ?? await find_root_dir().catch( () => null ), label: `Docker` },
    ]
    const measure_filesystems = () => group_by_filesystem( storage, disk_seams )
    const filesystems_before = measure_filesystems()
    let deleted = false

    if( !cmd.flags.list ) {
        // Finish prunes that were confirmed earlier but never fully deleted.
        // A quarantine with root-owned files is reported with the fix and skipped.
        const recovery = await recover_prunes( { clones_dir, mark_sessions, remove_as_root } )
        recovery.recovered.forEach( clone_id => write_line( output, `Finished interrupted prune: ${ clone_id }` ) )
        deleted = recovery.recovered.length > 0
        recovery.failed.forEach( ( { path, clone_id, error } ) => write_line( output, error.code === `EFOREIGN`
            ? `Skipping quarantined clone ${ clone_id }: it has files owned by another user and Docker could not delete them. Run: sudo rm -rf ${ error.path }`
            : `Could not finish interrupted prune ${ path }: ${ error.message }` ) )
        // Host launches whose processes all died keep no secrets or run files
        const swept = await sweep_host()
        if( swept.length ) write_line( output, `Removed files of ${ swept.length } ended host session${ swept.length === 1 ? `` : `s` }` )
    }

    const initial = await inspect_inventory( inventory_options )
    print_inventory_summary( initial, output )

    // Plan everything before asking anything, so every question carries its size
    write_line( output, `Measuring reclaimable space...` )
    const [ docker_plan, trash_bytes ] = await Promise.all( [
        plan_docker( { sessions_dir } ).catch( error => ( { error } ) ),
        // An empty quarantine still has a directory's few kB; only journals mean leftovers
        initial.pending_prunes.length ? measure_directory( join( initial.clone_root, STATE_DIR_NAME, `trash` ) ).catch( () => null ) : 0,
    ] )
    // Unserved pages and files of threads closed long ago; unknown liveness offers none
    const stale_artifacts = await artifacts.list( { mode: `days`, days: DEFAULT_UNUSED_DAYS }, { now: now() } ).catch( () => [] )
    print_reclaimable( { docker_plan, clones: initial.clones, trash_bytes, filesystems: filesystems_before, now: now(), artifacts: stale_artifacts }, output )

    if( cmd.flags.list ) {
        stale_artifacts.forEach( artifact => write_line( output, `  Artifact ${ artifact.id } "${ artifact.title }" (${ format_bytes( artifact.bytes ) }, ${ artifact.created_at.slice( 0, 10 ) })` ) )
        if( !initial.clones.length ) write_line( output, `No clone workspaces found.` )
        else print_clone_table( initial.clones, output, now() )
        return
    }

    const rl = ask ? null : createInterface( { input, output } )
    const question = ask || ( prompt => rl.question( prompt ) )

    try {
        write_line( output )

        // The planner's listing is the cleanup's safety check: no plan, no cleanup
        if( docker_plan.error ) write_line( output, `Skipping Docker cleanup: ${ docker_plan.error.message }` )
        else {
            // Unknown is not zero: an unmeasured cache is named, never counted as 0 B
            const { build_cache_hours, build_cache_bytes, build_cache_private_bytes, image_bytes, image_unique_bytes } = docker_plan
            const cache_known = Number.isFinite( build_cache_bytes )
            const low = cache_known && Number.isFinite( image_unique_bytes ) ? ( build_cache_private_bytes ?? 0 ) + image_unique_bytes : null
            const high = ( cache_known ? build_cache_bytes : 0 ) + image_bytes
            const estimate = `${ range_text( low, high ) }${ cache_known ? `` : ` plus build cache of unknown size` }`
            const clean_docker = /^(?:y|yes)$/i.test( ( await question(
                `Prune Babysit's unused Docker containers and images, and build cache unused for ${ build_cache_hours } hours (${ estimate }; the cache is shared by all projects; nothing else is touched)? [y/N] `
            ) ).trim() )

            if( clean_docker ) {
                try {
                    write_line( output, `Pruning unused Docker resources...` )
                    deleted = true
                    write_line( output, await prune_docker( { sessions_dir, plan: docker_plan } ) )
                } catch ( error ) {
                    write_line( output, `Could not prune Docker: ${ error.message }` )
                }
            }
        }

        if( stale_artifacts.length && /^(?:y|yes)$/i.test( ( await question(
            `Delete ${ artifact_summary( stale_artifacts ) } published ${ DEFAULT_UNUSED_DAYS }+ days ago by threads now closed (archived threads keep theirs)? [y/N] `
        ) ).trim() ) ) {
            try {
                const removed = await artifacts.prune( stale_artifacts.map( artifact => artifact.id ) )
                deleted ||= removed > 0
                write_line( output, `Deleted ${ removed } of ${ stale_artifacts.length } artifacts.` )
            } catch ( error ) {
                write_line( output, `Could not prune artifacts: ${ error.message }` )
            }
        }

        if( !initial.clones.length ) {
            write_line( output, `No clone workspaces found.` )
            return
        }

        const policy = await choose_policy( question, output, initial.clones, now() )
        const candidates = select_prune_candidates( initial.clones, policy, now() )

        if( !candidates.length ) {
            write_line( output, `No clone workspaces match that policy.` )
            return
        }

        print_clone_table( candidates, output, now() )
        const total_bytes = clone_total( candidates )
        const confirmed = /^(?:y|yes)$/i.test( ( await question(
            `Prune ${ candidates.length } clone workspaces (${ format_bytes( total_bytes ) })? [y/N] `
        ) ).trim() )
        if( !confirmed ) {
            write_line( output, `Prune cancelled.` )
            return
        }

        let pruned = 0
        for( const clone of candidates ) {
            try {
                const result = await prune_clone( {
                    clone,
                    session_ids: clone.records.map( ( { session } ) => session.babysit_id ).filter( Boolean ),
                    clones_dir,
                    mark_sessions,
                    remove_as_root,
                    now: now(),
                    revalidate: async current => {
                        const fresh = await inspect_inventory( {
                            ...inventory_options,
                            inspect_locks: false,
                            clone_ids: [ current.clone_id ],
                        } )
                        const refreshed = fresh.clones.find( item => item.clone_id === current.clone_id )
                        if( !refreshed ) return `clone ownership changed`
                        if( !select_prune_candidates( [ refreshed ], policy, now() ).length ) {
                            return refreshed.status === `available` ? `clone no longer meets age policy` : refreshed.status
                        }
                        return {
                            session_ids: refreshed.records
                                .map( ( { session } ) => session.babysit_id )
                                .filter( Boolean ),
                        }
                    },
                } )

                if( result.pruned ) {
                    pruned++
                    deleted = true
                    write_line( output, `Pruned ${ clone.clone_id }` )
                } else write_line( output, `Skipped ${ clone.clone_id }: ${ result.reason }` )
            } catch ( error ) {
                write_line( output, `Could not prune ${ clone.clone_id }: ${ error.message }` )
            }
        }

        write_line( output, `Pruned ${ pruned } of ${ candidates.length } clone workspaces.` )
    } finally {
        rl?.close()
        if( deleted ) freed_lines( filesystems_before, measure_filesystems() ).forEach( line => write_line( output, line ) )
    }

}
