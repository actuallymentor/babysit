import { is_mapping, read_global_config } from '../babysit/yaml.js'
import { inspect_stored_sessions } from '../sessions/store.js'
import { run } from '../utils/exec.js'
import { SESSIONS_DIR } from '../utils/paths.js'
import { basename, dirname } from 'path'
import { docker_command_prefix, resolve_workspace_mount_source } from './run.js'
import { get_image_name } from './update.js'
import { DEFAULT_BUILD_CACHE_HOURS, image_shared_sizes, measure_build_cache, parse_docker_size } from './disk_usage.js'

const lines = value => value.split( `\n` ).filter( Boolean )

// Other projects share the daemon. Only these repositories are Babysit's to
// remove: the published images, local `babysit:*` builds (e2e), and whatever
// BABYSIT_DOCKER_IMAGE points at.
const repository_of = reference => String( reference ).replace( /:[^:/]*$/, `` )
export const babysit_repositories = () => new Set( [
    `actuallymentor/babysit`, `actuallymentor/babysit-web`, `babysit`, repository_of( get_image_name() ),
] )

/**
 * Hours build cache must go unused before prune clears it: `prune: { build_cache_hours: 72 }`
 * in ~/.babysitrc.yaml. Never a repository's babysit.yaml, the cache belongs to the whole host.
 * Whatever cannot be read throws: guessing could delete cache someone meant to keep.
 * @param {Object} [options]
 * @param {string} [options.config_path] - Global config, ~/.babysitrc.yaml by default
 * @returns {number} Positive whole hours
 */
export const build_cache_hours = ( { config_path } = {} ) => {

    const read_prune = () => {
        try {
            return read_global_config( config_path, { strict: true } ).prune ?? {}
        } catch ( error ) {
            throw new Error( `~/.babysitrc.yaml is unreadable: ${ error.message }` )
        }
    }

    // `prune: 168` or a misspelled key must not quietly mean the default
    const settings = read_prune()
    if( !is_mapping( settings ) || Object.keys( settings ).some( key => key !== `build_cache_hours` ) ) {
        throw new Error( `prune: in ~/.babysitrc.yaml takes only build_cache_hours: HOURS.` )
    }

    const { build_cache_hours: hours = DEFAULT_BUILD_CACHE_HOURS } = settings
    if( !Number.isSafeInteger( hours ) || hours < 1 ) {
        throw new Error( `prune.build_cache_hours in ~/.babysitrc.yaml must be a positive whole number of hours, not ${ JSON.stringify( hours ) }.` )
    }
    return hours

}

const docker_runner = ( run_command, command_prefix ) => {
    const [ command, ...prefix_args ] = command_prefix
    return ( args, timeout_ms = 30_000 ) => run_command( command, [ ...prefix_args, ...args ], {}, timeout_ms )
}

// Images still used by a container that stays. Docker refuses to remove them
// anyway; leaving them out keeps the size estimate honest. Best effort: an
// unreadable answer keeps every candidate, and Docker still says no.
const images_in_use = async ( docker, removed_ids ) => {

    try {
        const remaining = lines( await docker( [ `container`, `ls`, `--all`, `--no-trunc`, `--quiet` ] ) )
            .filter( id => !removed_ids.has( id ) )
        if( !remaining.length ) return new Set()
        return new Set( lines( await docker( [ `container`, `inspect`, `--format`, `{{.Image}}`, ...remaining ] ) ) )
    } catch {
        return new Set()
    }

}

// Containers and images saved sessions still need for resume and recovery
const saved_resources = sessions_dir => {

    const stored = inspect_stored_sessions( { directory: sessions_dir } )
    if( stored.invalid_files.length ) throw new Error( `Session registry unreadable; Docker cleanup skipped.` )

    const sessions = stored.records.map( ( { session } ) => session )
    return {
        containers: new Set( sessions.flatMap( session => [ session.container_id, session.container_name ] ).filter( Boolean ) ),
        images: new Set( sessions.filter( session => !session.clone_pruned_at ).map( session => session.image_id ).filter( Boolean ) ),
    }

}

/**
 * Decide what Docker cleanup would remove, and roughly how much it frees,
 * without deleting anything. Only Babysit's images and containers are
 * candidates; saved sessions keep theirs, and so does the current image.
 * @param {Object} [options]
 * @param {string} [options.sessions_dir] - Saved session registry
 * @param {Function} [options.run_command] - Docker command runner
 * @param {string[]} [options.command_prefix] - Docker executable and optional sudo prefix
 * @param {Function} [options.measure_cache] - Build cache measurement
 * @param {Function} [options.shared_sizes] - Per-image shared bytes, or null when unavailable
 * @param {Function} [options.cache_hours] - Reads how long unused build cache is kept
 * @returns {Promise<Object>} `{ containers, images, image_bytes, image_unique_bytes, build_cache_hours, build_cache_bytes, build_cache_private_bytes, build_cache_total_bytes }`
 */
export const plan_docker_prune = async ( {
    sessions_dir = SESSIONS_DIR,
    run_command = run,
    command_prefix = docker_command_prefix(),
    measure_cache = options => measure_build_cache( options ),
    shared_sizes = () => image_shared_sizes( { command_prefix } ),
    cache_hours = build_cache_hours,
} = {} ) => {

    // First: a setting that makes no sense stops the cleanup before Docker is asked anything
    const keep_hours = cache_hours()

    const { containers: saved_containers, images: saved_images } = saved_resources( sessions_dir )
    const docker = docker_runner( run_command, command_prefix )

    // Enumerate containers and images concurrently before deleting anything; a
    // failed Docker inspection must not turn missing state into delete permission.
    const [ stopped_raw, images_raw ] = await Promise.all( [
        docker( [
            `container`, `ls`, `--all`,
            `--filter`, `status=created`, `--filter`, `status=exited`, `--filter`, `status=dead`,
            `--no-trunc`, `--format`, `{{.ID}}\t{{.Names}}\t{{.Image}}`,
        ] ),
        docker( [ `image`, `ls`, `--all`, `--no-trunc`, `--format`, `{{.ID}}\t{{.Size}}\t{{.Repository}}\t{{.Tag}}` ] ),
    ] )
    const stopped = lines( stopped_raw ).map( row => row.split( `\t` ) )
    const image_rows = lines( images_raw ).map( row => row.split( `\t` ) )
    if( stopped.some( ( [ id, name ] ) => !id || !name ) ) {
        throw new Error( `Docker container listing unreadable; cleanup skipped.` )
    }

    // Only containers made from a Babysit image are ours; anything else on a
    // shared daemon is left alone. Other accounts' Babysit records are not
    // readable here, so every Babysit-named container stays too.
    const ours = babysit_repositories()
    const containers = stopped
        .filter( ( [ id, name, image ] ) => ours.has( repository_of( image ) ) && !name.startsWith( `babysit-` ) && !saved_containers.has( id ) && !saved_containers.has( name ) )
        .map( ( [ id, name ] ) => ( { id, name } ) )

    // One row per tag. `image rm <id>` refuses an image with several tags
    // (whoever owns the others), so those are neither planned nor counted
    const tags = new Map()
    image_rows.forEach( ( [ id, size, repository, tag ] ) => tags.set( id, {
        bytes: parse_docker_size( size ) ?? 0,
        count: ( tags.get( id )?.count ?? 0 ) + 1,
        reference: `${ repository }:${ tag }`,
        repository,
    } ) )
    const in_use = await images_in_use( docker, new Set( containers.map( ( { id } ) => id ) ) )
    const current = get_image_name()
    const images = [ ...tags ]
        .filter( ( [ id, { count, repository, reference } ] ) => count === 1 && ours.has( repository ) && reference !== current && !saved_images.has( id ) && !in_use.has( id ) )
        .map( ( [ id, { bytes } ] ) => [ id, bytes ] )
        .map( ( [ id, bytes ] ) => ( { id, bytes } ) )

    // Unmeasurable sizes only cost the estimate, never the cleanup
    const [ cache, shared ] = await Promise.all( [
        measure_cache( { run_command, command_prefix, keep_hours } ).catch( () => null ),
        shared_sizes().catch( () => null ),
    ] )

    // Images share layers, so their sizes add up to an upper bound. Bytes no
    // other image uses are certain to go: their sum is the lower bound.
    const unique_bytes = shared && images.every( ( { id } ) => shared.has( id ) )
        ? images.reduce( ( sum, { id, bytes } ) => sum + Math.max( 0, bytes - shared.get( id ) ), 0 )
        : null

    return {
        containers,
        images,
        image_bytes: images.reduce( ( sum, { bytes } ) => sum + bytes, 0 ),
        image_unique_bytes: unique_bytes,
        build_cache_hours: keep_hours,
        build_cache_bytes: cache?.prunable_bytes ?? null,
        build_cache_private_bytes: cache?.private_prunable_bytes ?? null,
        build_cache_total_bytes: cache?.total_bytes ?? null,
    }

}

/**
 * Reclaim Babysit's own Docker resources without deleting containers or images
 * saved sessions need: stopped containers and unused images from Babysit's
 * repositories, plus old build cache (host-wide by nature). Other projects'
 * containers, images, networks and volumes are never touched.
 * @param {Object} [options]
 * @param {Object} [options.plan] - From plan_docker_prune; planned here when absent
 * @param {string} [options.sessions_dir] - Saved session registry
 * @param {Function} [options.run_command] - Docker command runner
 * @param {string[]} [options.command_prefix] - Docker executable and optional sudo prefix
 * @returns {Promise<string>} Cleanup summary
 */
export const prune_unused_docker = async ( {
    sessions_dir = SESSIONS_DIR,
    run_command = run,
    command_prefix = docker_command_prefix(),
    plan = null,
} = {} ) => {

    const planned = plan || await plan_docker_prune( { sessions_dir, run_command, command_prefix } )

    // A plan can wait minutes for confirmation while sessions start and end.
    // Re-read the registry now, so anything saved meanwhile is kept.
    const saved = saved_resources( sessions_dir )
    const containers = planned.containers.filter( ( { id, name } ) => !saved.containers.has( id ) && !saved.containers.has( name ) )
    const images = planned.images.filter( ( { id } ) => !saved.images.has( id ) )
    const docker = docker_runner( run_command, command_prefix )
    let removed_containers = 0
    let removed_images = 0

    // Remove stopped containers and unused images with bounded concurrency
    const run_bounded = async ( items, concurrency, worker ) => {
        let cursor = 0
        const lanes = Array.from( { length: Math.min( concurrency, items.length ) }, async () => {
            while( cursor < items.length ) await worker( items[ cursor++ ] )
        } )
        await Promise.all( lanes )
    }

    await run_bounded( containers, 4, async ( { id } ) => {
        try {
            await docker( [ `container`, `rm`, id ], 2 * 60_000 )
            removed_containers++
        } catch {
            // Another process may have restarted or removed this container.
        }
    } )

    await run_bounded( images, 4, async ( { id } ) => {
        try {
            await docker( [ `image`, `rm`, id ], 2 * 60_000 )
            removed_images++
        } catch {
            // Docker keeps images used by containers or multiple tags.
        }
    } )

    // No network prune: Babysit creates no networks, so any unused one belongs
    // to another project. The build cache is the one host-wide part (BuildKit
    // keeps no per-project cache). Without --all only dangling cache goes, and old-but-referenced cache grew
    // to 425 GB on one host. The plan's age, not the config's: that is what was
    // confirmed. Deleting hundreds of GB on ZFS took 30 min, so the deadline is generous.
    await docker( [ `builder`, `prune`, `--force`, `--all`, `--filter`, `until=${ planned.build_cache_hours }h` ], 60 * 60_000 )

    return `Docker: removed ${ removed_containers } stopped Babysit containers and ${ removed_images } Babysit images; pruned build cache unused for ${ planned.build_cache_hours } hours (shared by all projects). Other images, containers, networks and volumes untouched.`

}

/**
 * Delete a quarantined clone tree that contains files the host user does not
 * own (written as root inside a container). A throwaway container running as
 * root on the babysit image removes it; only the quarantine's parent is mounted.
 * @param {string} path - Absolute quarantine path
 * @param {Object} [options]
 * @param {Function} [options.run_command] - Docker command runner
 * @param {string[]} [options.command_prefix] - Docker executable and optional sudo prefix
 * @param {string} [options.image] - Image to run `rm` from
 * @returns {Promise<void>}
 */
export const remove_tree_as_root = async ( path, {
    run_command = run,
    command_prefix = docker_command_prefix(),
    image = get_image_name(),
} = {} ) => {

    const [ command, ...prefix_args ] = command_prefix

    // Bind mounts are resolved by the daemon host, so a nested Babysit session
    // must hand over the host-visible path.
    await run_command( command, [
        ...prefix_args, `run`, `--rm`, `--user`, `0`, `--network`, `none`,
        `-v`, `${ resolve_workspace_mount_source( dirname( path ) ) }:/babysit-trash`,
        `--entrypoint`, `rm`, image, `-rf`, `/babysit-trash/${ basename( path ) }`,
    ], {}, 120_000 )

}
