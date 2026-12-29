import { readFileSync } from 'fs'
import { join } from 'path'

import { directory_bytes, format_bytes, group_by_filesystem, tilde } from './disk.js'
import { docker_root_dir, measure_build_cache } from './docker/disk_usage.js'
import { BABYSIT_DIR, CLONES_DIR } from './utils/paths.js'
import { command_exists } from './utils/exec.js'
import { list_stored_sessions, session_runtime } from './sessions/store.js'
import { write_atomic_json } from './web_bridge/files.js'

// What Babysit stores (clones, Docker build cache) is slow to measure: `du`
// walks millions of files and `buildx du` waits on daemon locks. So it runs
// hourly in the background, from the web service or any `babysit watch` window,
// and they all share one answer.
// Free space is cheap (statfs) and read live on every frame.
export const DISK_HEALTH_PATH = join( BABYSIT_DIR, `disk-health.json` )
export const DISK_HEALTH_LOG = join( BABYSIT_DIR, `disk-health.log` )

const CHECK_INTERVAL_MS = 60 * 60_000

// Another watch window already measuring; a hung check is retried after this
const CHECK_CLAIM_MS = 15 * 60_000

// Warn when the disk runs low AND Babysit holds a real share of it, so a
// big drive with a big-but-proportionate cache never nags
export const LOW_FREE_RATIO = 0.15
export const HEAVY_SHARE_RATIO = 0.20

// Once warned, stay warned until this much is free again: no flicker at the line
export const CLEAR_FREE_RATIO = 0.20

// A nearly full disk breaks clone locks and launches, whoever filled it.
// Still needs the low ratio, so a small VM disk with 9 GB free stays quiet.
export const CRITICAL_FREE_BYTES = 10e9

// Huge build caches stall launches while the daemon cleans them up; that
// cost is absolute, not relative to the drive. The README recommends a daemon
// cap well below this: Docker reads "200GB" as 215e9 bytes, so a cache kept at
// that cap would warn forever with little for prune to clear.
export const BUILD_CACHE_WARN_BYTES = 200e9

/**
 * The last measurement, whatever its age.
 * @param {string} [path=DISK_HEALTH_PATH]
 * @returns {Object} `{ checked_at?, claimed_at?, clones_dir?, clones_bytes?, docker_root_dir?, build_cache_bytes? }`
 */
export const read_disk_health = ( path = DISK_HEALTH_PATH ) => {
    try {
        return JSON.parse( readFileSync( path, `utf8` ) ) || {}
    } catch {
        return {}
    }
}

/**
 * Whether Docker storage is Babysit's to measure: a host-only machine may
 * have no Docker at all, and its daemon is someone else's business.
 * @returns {boolean}
 */
export const docker_in_use = () => command_exists( `docker` ) && list_stored_sessions().some( session => session_runtime( session ) === `docker` )

/**
 * Whether the last answer is over an hour old and nobody is measuring right now.
 * @param {Object} [health] - From read_disk_health
 * @param {number} [now] - Epoch milliseconds
 * @returns {boolean}
 */
export const disk_health_due = ( health = read_disk_health(), now = Date.now() ) =>
    now - ( health.checked_at ?? -Infinity ) >= CHECK_INTERVAL_MS && now - ( health.claimed_at ?? -Infinity ) >= CHECK_CLAIM_MS

/**
 * Measure Babysit's storage when the last answer is over an hour old and no
 * other process is measuring right now. Never throws: each measurement that
 * fails keeps its previous value, and the next one is due after the claim.
 * @param {Object} [options] - Seams
 * @returns {Promise<Object>} The health record after this call
 */
export const refresh_disk_health = async ( {
    measure_cache = measure_build_cache,
    find_root_dir = docker_root_dir,
    measure_directory = directory_bytes,
    uses_docker = docker_in_use,
    clones_dir = CLONES_DIR,
    now = Date.now,
    path = DISK_HEALTH_PATH,
} = {} ) => {

    const health = read_disk_health( path )
    if( !disk_health_due( health, now() ) ) return health

    const save = record => {
        try {
            write_atomic_json( path, record )
        } catch {
            // Unwritable: the next frame simply measures again later
        }
        return record
    }

    save( { ...health, claimed_at: now() } )

    const settle = promise => promise.then( value => value ?? null, () => null )
    const docker = uses_docker()
    const [ cache, root_dir, clones_bytes ] = await Promise.all( [
        docker ? settle( measure_cache() ) : null,
        // Only changes with daemon config, and `docker info` is slow
        health.docker_root_dir || !docker ? health.docker_root_dir : settle( find_root_dir() ),
        settle( measure_directory( clones_dir ) ),
    ] )

    return save( {
        checked_at: now(),
        clones_dir,
        clones_bytes: clones_bytes ?? health.clones_bytes ?? null,
        docker_root_dir: root_dir ?? health.docker_root_dir ?? null,
        // Without Docker sessions nobody measures it any more: an old size would look current
        build_cache_bytes: docker ? cache?.total_bytes ?? health.build_cache_bytes ?? null : null,
    } )

}

/**
 * Hidden entry point: `babysit __disk-health`, the web dispatcher's child. The record keeps
 * the last known cache size when Docker does not answer; this says so, for the log.
 * @param {Object} [options] - As refresh_disk_health
 * @returns {Promise<number>} Exit code, 1 when the build cache could not be measured
 */
export const cmd_disk_health = async ( { measure_cache = measure_build_cache, ...options } = {} ) => {

    let code = 0
    const noted = () => measure_cache().catch( error => {
        code = 1
        console.error( `${ new Date().toISOString() } Build cache not measured: ${ error.message }` )
        throw error
    } )

    await refresh_disk_health( { ...options, measure_cache: noted } )
    return code

}

/**
 * Whether one filesystem is under pressure, with hysteresis.
 * @param {{ total_bytes: number, free_bytes: number, babysit_bytes: number }} filesystem
 * @param {boolean} [was_pressured] - Warned on the previous check
 * @returns {boolean}
 */
export const under_pressure = ( { total_bytes, free_bytes, babysit_bytes }, was_pressured = false ) => {

    if( !( total_bytes > 0 ) ) return false
    const free_ratio = free_bytes / total_bytes
    const low = free_ratio < ( was_pressured ? CLEAR_FREE_RATIO : LOW_FREE_RATIO )
    if( !low ) return false

    return free_bytes < CRITICAL_FREE_BYTES || babysit_bytes / total_bytes > HEAVY_SHARE_RATIO

}

/**
 * Storage warnings for `babysit watch`, using live free space.
 * @param {Object} health - From read_disk_health
 * @param {Object} [options]
 * @param {Set<number>} [options.pressured] - Filesystems warned about last time
 * @param {Object} [options.seams] - statfs/stat seams for group_by_filesystem
 * @returns {{ lines: string[], pressured: Set<number> }}
 */
export const disk_warnings = ( health = {}, { pressured = new Set(), seams } = {} ) => {

    const lines = []
    const now_pressured = new Set()
    const parts = [
        { path: health.clones_dir, label: `clones`, bytes: health.clones_bytes },
        { path: health.docker_root_dir, label: `Docker build cache`, bytes: health.build_cache_bytes },
    ]

    // Unmeasured parts still put their disk under watch: the nearly-full
    // rule needs only free space, never Babysit's share
    for( const filesystem of group_by_filesystem( parts, seams ) ) {
        const measured = filesystem.parts.filter( ( { bytes } ) => Number.isFinite( bytes ) )
        const babysit_bytes = measured.reduce( ( sum, { bytes } ) => sum + bytes, 0 )
        if( !under_pressure( { ...filesystem, babysit_bytes }, pressured.has( filesystem.dev ) ) ) continue

        now_pressured.add( filesystem.dev )
        const used_percent = Math.round( 100 * ( 1 - filesystem.free_bytes / filesystem.total_bytes ) )
        const breakdown = measured.length
            ? `Babysit stores ${ measured.map( ( { label, bytes } ) => `${ label } ${ format_bytes( bytes ) }` ).join( `, ` ) }`
            : `Babysit's share is not measured yet`
        lines.push( `Disk holding ${ tilde( filesystem.path ) } is ${ used_percent }% full (${ format_bytes( filesystem.free_bytes ) } free); ${ breakdown }. Run \`babysit prune\` to see what can go.` )
    }

    if( health.build_cache_bytes > BUILD_CACHE_WARN_BYTES ) {
        lines.push( `Docker build cache is ${ format_bytes( health.build_cache_bytes ) }: this slows down every launch. Run \`babysit prune\` to clear what has not been used lately.` )
    }

    return { lines, pressured: now_pressured }

}
