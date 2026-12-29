import { spawn } from 'child_process'
import { readFileSync, realpathSync, statSync } from 'fs'
import { homedir } from 'os'
import { basename, dirname } from 'path'
import { createInterface } from 'readline'

import { closed_artifacts } from './artifacts/prune.js'
import { DEFAULT_UNUSED_DAYS, inspect_clone_inventory, select_prune_candidates } from './cli/prune.js'
import { filesystem_of, tilde } from './disk.js'
import { docker_root_dir, image_total_bytes, measure_build_cache } from './docker/disk_usage.js'
import { plan_docker_prune } from './docker/prune.js'
import { read_disk_health } from './disk_health.js'
import { command_exists } from './utils/exec.js'
import { BABYSIT_DIR, CLONES_DIR } from './utils/paths.js'
import { read_web_roots } from './web_host/authorize.js'

/**
 * What fills the disk, as a tree the web can zoom into. One `du` walk per disk
 * sizes every folder; known places (thread copies, projects, Babysit's data, home)
 * then become groups of their own, each without the ones inside it. Docker keeps
 * its files closed to normal users, so it reports its own sizes.
 */

const DAY_MS = 24 * 60 * 60_000
const PROGRESS_MS = 3_000

// Smaller folders are added up as one. It also bounds the tree: at most 1,000 names per level
const MIN_SHARE = 0.001

// Subvolumes and containers of one disk each answer with the same totals, moments apart
const SAME_DISK_BYTES = 100e6

const GROUPS = {
    docker: { name: `Docker`, note: `all projects` },
    clones: { name: `Thread copies` },
    projects: { name: `Projects` },
    babysit: { name: `Babysit data` },
    home: { name: `Home folder`, note: `the rest of ~` },
    system: { name: `System`, note: `everything else` },
}

const quietly = ( make, fallback = null ) => Promise.resolve().then( make ).catch( () => fallback )

const sum = values => values.reduce( ( total, value ) => total + value, 0 )

/** The folder a filesystem starts at: up from `path` until the device changes. */
const mount_of = path => {
    const { dev } = statSync( path )
    const parent = dirname( path )
    return parent === path || statSync( parent ).dev !== dev ? path : mount_of( parent )
}

// A disk of its own is worth a list; a boot partition is not
const MIN_DISK_BYTES = 10e9

/** Folders where real disks are mounted (Linux), so a second one gets its own list. */
export const mounted_disks = ( { read = () => readFileSync( `/proc/mounts`, `utf8` ), filesystem = filesystem_of } = {} ) => {
    try {
        return read().split( `\n` )
            .map( line => line.split( ` ` ) )
            // Loop devices are packaged apps (snap), not storage
            .filter( ( [ source ] ) => source.startsWith( `/dev/` ) && !source.startsWith( `/dev/loop` ) )
            .map( ( [ , path ] ) => path.replaceAll( `\\040`, ` ` ) )
            .filter( path => statSync( path, { throwIfNoEntry: false } )?.isDirectory() && filesystem( path )?.total_bytes >= MIN_DISK_BYTES )
    } catch {
        return []
    }
}

/**
 * Put the known places on the disks that hold them.
 * @param {Array<{ kind: string, path: string }>} places - Missing ones are left out; the first to claim a path keeps it
 * @returns {Object[]} `{ dev, total_bytes, free_bytes, mounts, places: Map<path, kind> }` per disk, in order of appearance
 */
export const find_disks = ( places, { filesystem = filesystem_of, find_mount = mount_of } = {} ) => {

    const disks = []
    for( const { kind, path: listed } of places ) {

        let path
        try {
            path = realpathSync( listed )
        } catch {
            continue
        }

        const found = filesystem( path )
        if( !found ) continue

        let disk = disks.find( ( { dev, total_bytes, free_bytes } ) => dev === found.dev || total_bytes === found.total_bytes && Math.abs( free_bytes - found.free_bytes ) < SAME_DISK_BYTES )
        if( !disk ) disks.push( disk = { ...found, mounts: [], places: new Map() } )

        // A mount only leads to its disk: Docker and snap mount folders of one disk again and again
        if( kind !== `system` && !disk.places.has( path ) ) disk.places.set( path, kind )
        const mount = find_mount( path )
        if( !disk.mounts.includes( mount ) ) disk.mounts.push( mount )
    }

    // What no place claims belongs to the disk itself
    disks.forEach( ( { mounts, places: known } ) => mounts.forEach( mount => known.has( mount ) || known.set( mount, `system` ) ) )
    return disks

}

/**
 * Size every folder under some mounts, without crossing into other disks.
 * `du` names a folder after everything in it, so a known size is a final one.
 * @param {string[]} mounts - Folders to walk
 * @param {Function} on_size - `( path, bytes )` per folder
 * @returns {Promise<void>} Folders it may not read are skipped, never an error
 */
export const walk_sizes = ( mounts, on_size ) => new Promise( ( resolve, reject ) => {

    const child = spawn( `du`, [ `-kx`, ...mounts ], { stdio: [ `ignore`, `pipe`, `ignore` ] } )
    const lines = createInterface( { input: child.stdout } )
    const read = new Promise( done => lines.on( `close`, done ) )

    lines.on( `line`, line => {
        const [ , kilobytes, path ] = line.match( /^(\d+)\s+(\/.*)$/ ) || []
        if( path ) on_size( path, Number( kilobytes ) * 1_024 )
    } )
    child.on( `error`, reject )
    // Closed folders make it exit with an error, which is fine; cut short is not
    child.on( `close`, ( _code, signal ) => signal ? reject( new Error( `The folder walk was stopped (${ signal })` ) ) : read.then( resolve ) )

} )

/**
 * The groups of one disk, from what is known so far.
 * @param {Object} options
 * @param {Object} options.disk - From find_disks
 * @param {Map<string, number>} options.sizes - Folder → bytes, everything inside included
 * @param {Object[]|null} [options.docker] - Docker's own parts, when it lives on this disk
 * @param {Map<string, Object>} [options.labels] - Thread copy → `{ name, note, can_go }`
 * @param {number} [options.artifact_bytes=0] - What prune would delete of Babysit's data
 * @param {boolean} [options.done=true] - The walk is over
 * @param {string} [options.rest_note] - Why some of it is not measured
 * @returns {Object} `{ path, total_bytes, free_bytes, used_bytes, groups }`; nodes are `{ name, bytes, note?, path?, can_bytes?, kids? }`
 */
export const build_disk = ( { disk, sizes, docker = null, labels = new Map(), artifact_bytes = 0, done = true, rest_note = `Docker containers and volumes, no permission, or kept free by the system` } ) => {

    const { places, total_bytes, free_bytes } = disk
    const used_bytes = Math.max( 0, total_bytes - free_bytes )
    const min_bytes = used_bytes * MIN_SHARE

    // A place counts once: every folder around it, up to the next place, goes without.
    // Above a mount nothing changes: `du` never crossed it
    const elsewhere = new Map()
    for( const place of places.keys() ) {
        let around = place
        while( !disk.mounts.includes( around ) ) {
            around = dirname( around )
            elsewhere.set( around, ( elsewhere.get( around ) || 0 ) + ( sizes.get( place ) || 0 ) )
            if( places.has( around ) ) break
        }
    }
    const own_bytes = path => Math.max( 0, ( sizes.get( path ) || 0 ) - ( elsewhere.get( path ) || 0 ) )

    const inside = new Map()
    for( const path of sizes.keys() ) {
        const parent = dirname( path )
        if( path !== parent && !places.has( path ) ) inside.set( parent, [ ...inside.get( parent ) || [], path ] )
    }

    const with_rest = ( kids, bytes ) => {
        const rest = bytes - sum( kids.map( kid => kid.bytes ) )
        return kids.length && rest >= min_bytes ? [ ...kids, { name: `Smaller folders and files`, bytes: rest } ] : kids
    }

    // Largest first, then what is too small to name and the files right in the folder
    const kids_of = ( path, bytes ) => {
        const kids = ( inside.get( path ) || [] )
            .map( kid => node_of( kid ) )
            .filter( kid => kid.bytes >= min_bytes )
            .sort( ( one, two ) => two.bytes - one.bytes )
        return with_rest( kids, bytes )
    }

    const node_of = path => {
        const bytes = own_bytes( path )
        const { name = basename( path ), note, can_go } = labels.get( path ) || {}
        const kids = kids_of( path, bytes )
        return { name, path: tilde( path ), bytes, ...note && { note }, ...can_go && { can_bytes: bytes }, ...kids.length && { kids } }
    }

    const group_of = kind => {

        const paths = [ ...places ].filter( ( [ , place_kind ] ) => place_kind === kind ).map( ( [ path ] ) => path )
        if( kind === `docker` && docker ) return { id: kind, ...GROUPS.docker, bytes: sum( docker.map( part => part.bytes ) ), can_bytes: sum( docker.map( part => part.can_bytes || 0 ) ), kids: docker }

        // Still being walked: what is inside is known before the folder itself
        const parts = paths.map( path => {
            const known = sizes.has( path )
            const kids = kids_of( path, known ? own_bytes( path ) : 0 )
            return { name: basename( path ) || path, path: tilde( path ), bytes: known ? own_bytes( path ) : sum( kids.map( kid => kid.bytes ) ), ...kids.length && { kids } }
        } )
        const bytes = sum( parts.map( part => part.bytes ) )
        // Several folders in one group (two project roots) keep their own names
        const kids = parts.length === 1
            ? parts[ 0 ].kids || []
            : with_rest( parts.filter( part => part.bytes >= min_bytes ).sort( ( one, two ) => two.bytes - one.bytes ), bytes )
        const can_bytes = kind === `clones`
            ? sum( [ ...labels ].filter( ( [ path, { can_go } ] ) => can_go && sizes.has( path ) && paths.includes( dirname( path ) ) ).map( ( [ path ] ) => own_bytes( path ) ) )
            : kind === `babysit` ? Math.min( bytes, artifact_bytes ) : 0

        return { id: kind, note: paths.map( tilde ).join( `, ` ), ...GROUPS[ kind ], bytes, can_bytes, kids }

    }

    const groups = Object.keys( GROUPS ).map( group_of ).filter( ( { bytes } ) => bytes > 0 && bytes >= min_bytes )
    const rest = used_bytes - sum( groups.map( ( { bytes } ) => bytes ) )
    if( rest >= min_bytes ) groups.push( done
        ? { id: `rest`, name: `Not measured`, note: rest_note, bytes: rest }
        : { id: `rest`, name: `Not measured yet`, bytes: rest } )

    return { path: disk.mounts.includes( `/` ) ? `/` : disk.mounts[ 0 ], total_bytes, free_bytes, used_bytes, groups: groups.sort( ( one, two ) => two.bytes - one.bytes ) }

}

/**
 * Docker's images and build cache by its own count, with what `babysit prune` would clear of them.
 * Never `docker system df`: it sizes every container, minutes of work for a busy daemon.
 * Containers and volumes stay in "Not measured".
 */
export const measure_docker = async ( { image_bytes = image_total_bytes, plan = plan_docker_prune, measure_cache = measure_build_cache } = {} ) => {

    // No plan (say, a wrong prune: setting): the cache is still there, only what can go is unknown
    const cache_only = async () => ( { build_cache_total_bytes: ( await measure_cache() ).total_bytes } )
    const [ images, prune ] = await Promise.all( [ image_bytes(), quietly( plan, null ).then( planned => planned ?? quietly( cache_only, {} ) ) ] )
    if( !images && !prune.build_cache_total_bytes ) return null

    const parts = [
        // Summed image sizes count shared layers again and again: what only these images hold is closer
        { name: `Images`, bytes: images, can: prune.image_unique_bytes ?? prune.image_bytes },
        { name: `Build cache`, bytes: prune.build_cache_total_bytes, can: prune.build_cache_bytes },
    ].filter( ( { bytes } ) => bytes > 0 )
    return parts
        .map( ( { name, bytes, can } ) => {
            const can_bytes = Math.min( bytes, can || 0 )
            return { name, bytes, ...can_bytes && { can_bytes } }
        } )
        .sort( ( one, two ) => two.bytes - one.bytes )

}

const DAYS_POLICY = { mode: `days`, days: DEFAULT_UNUSED_DAYS }

/** Thread copies as people know them: the thread's name, its repository, and whether prune would take it. */
const label_clones = async ( { now, inventory = inspect_clone_inventory } ) => {

    // Sizes come from the walk; measuring each copy here would read it twice
    const { clones } = await inventory( { clone_size: () => ( { size_bytes: null, size_error: null } ) } )
    const can_go = new Set( select_prune_candidates( clones, DAYS_POLICY, now ) )

    return new Map( clones.map( clone => {
        const days = Math.floor( ( now - clone.last_used_at ) / DAY_MS )
        const state = clone.active ? `open` : clone.available ? Number.isFinite( clone.last_used_at ) && `unused ${ days }d` : clone.status.replace( /^protected: /, `` )
        const note = [ clone.original_workspace && basename( clone.original_workspace ), state ].filter( Boolean ).join( ` · ` )
        return [ clone.clone_path, { name: clone.name === `-` ? clone.clone_id : clone.name, note, can_go: can_go.has( clone ) } ]
    } ) )

}

/**
 * Measure every disk that holds something of Babysit's, the projects or the home folder.
 * @param {Object} [options]
 * @param {Function} [options.on_progress] - Gets the disks as known so far, every few seconds
 * @param {Array<{ kind: string, path: string }>} [options.places] - Known places, most specific meaning first
 * @returns {Promise<Object[]>} See build_disk; the disk with the thread copies first
 */
export const measure_disks = async ( {
    on_progress = () => {},
    places = [
        { kind: `clones`, path: CLONES_DIR },
        { kind: `babysit`, path: BABYSIT_DIR },
        { kind: `home`, path: homedir() },
        ...read_web_roots().roots.map( path => ( { kind: `projects`, path } ) ),
    ],
    mounts = [ `/`, ...mounted_disks() ],
    // `docker info` can wait minutes on a busy daemon: the disk watcher remembers its answer
    find_docker = () => command_exists( `docker` ) ? read_disk_health()?.docker_root_dir || docker_root_dir() : null,
    docker_parts = measure_docker,
    clone_labels = label_clones,
    old_artifacts = () => closed_artifacts( DAYS_POLICY ),
    walk = walk_sizes,
    progress_ms = PROGRESS_MS,
    now = Date.now,
} = {} ) => {

    // False: Docker is there but keeps silent, which is not the same as no Docker
    const docker_root = await quietly( find_docker, false )
    // Newer Docker keeps its images with containerd
    const docker_places = docker_root ? [ docker_root, `/var/lib/containerd` ].map( path => ( { kind: `docker`, path } ) ) : []
    const disks = find_disks( [ ...places, ...docker_places, ...mounts.map( path => ( { kind: `system`, path } ) ) ] )
    const docker_home = docker_root && await quietly( () => realpathSync( docker_root ) )
    const docker_disk = docker_home && disks.find( disk => disk.places.get( docker_home ) === `docker` )

    // Docker answers at its own pace; the map shows it once it has
    let docker = null
    let counted = !docker_disk
    const [ labels, artifacts ] = await Promise.all( [ quietly( () => clone_labels( { now: now() } ), new Map() ), quietly( old_artifacts, [] ) ] )
    const asked = docker_disk && quietly( docker_parts ).then( parts => {
        docker = parts
        counted = true
    } )

    const walks = disks.map( disk => ( { disk, sizes: new Map(), done: false } ) )
    const build = () => walks.map( ( { disk, sizes, done } ) => build_disk( {
        disk, sizes, labels,
        done: done && ( counted || disk !== docker_disk ),
        docker: disk === docker_disk ? docker : null,
        ...( docker_root === false || disk === docker_disk ) && !docker && { rest_note: `Docker did not answer, so it is in here` },
        // Older Docker, a remote one or one behind sudo: its images can be most of what is missing
        ...docker && !docker.some( ( { name } ) => name === `Images` ) && disk === docker_disk && { rest_note: `Docker images, containers and volumes, no permission, or kept free by the system` },
        artifact_bytes: sum( artifacts.map( ( { bytes } ) => bytes || 0 ) ),
    } ) )

    const timer = setInterval( () => on_progress( build() ), progress_ms )
    try {
        for( const entry of walks ) {
            const { disk, sizes } = entry
            const min_bytes = ( disk.total_bytes - disk.free_bytes ) * MIN_SHARE
            // Millions of folders pass by; only what can be shown is kept
            await walk( disk.mounts, ( path, bytes ) => ( bytes >= min_bytes || disk.places.has( path ) || labels.has( path ) ) && sizes.set( path, bytes ) )
            entry.done = true
        }
        await asked
    } finally {
        clearInterval( timer )
    }

    return build()

}

/**
 * Hidden entry point: `babysit __disk-map`, the web dispatcher's child. Prints one
 * JSON line `{ disks, done }` every few seconds and a last one with `done: true`.
 * @param {Object} [seams] - `{ measure, print }`
 * @returns {Promise<number>} Exit code
 */
export const cmd_disk_map = async ( { measure = measure_disks, print = console.log } = {} ) => {

    try {
        const disks = await measure( { on_progress: disks => print( JSON.stringify( { disks, done: false } ) ) } )
        print( JSON.stringify( { disks, done: true } ) )
        return 0
    } catch ( error ) {
        print( JSON.stringify( { error: error.message.split( `\n` )[ 0 ].slice( 0, 300 ) } ) )
        return 1
    }

}
