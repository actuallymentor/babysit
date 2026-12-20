import { createHash, randomUUID } from 'crypto'
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { basename, dirname, isAbsolute, join, normalize, posix, resolve, sep } from 'path'
import { isMap, parseDocument } from 'yaml'

import { docker_socket_candidates, resolve_docker_socket_path } from '../docker/run.js'
import { WEB_BRIDGE_DIR } from '../web_bridge/paths.js'
import { BABYSIT_DIR, GLOBAL_CONFIG_PATH } from '../utils/paths.js'
import { MAX_MOUNTS, MOUNT_NAME } from './names.js'

export { MAX_MOUNTS, MOUNT_NAME, normalise_mount_names } from './names.js'

/*
 * Named host mounts: host folders a person offers to sessions by name.
 *
 *   mounts:
 *     nas:
 *       source: /mnt/nas         # host folder (e.g. a samba share mounted on the host)
 *       target: /mnt/nas         # container path, default /mnt/<name>
 *       readonly: true           # default false
 *       mountpoint: /mnt/nas     # set by `add`: must still be a mount at every start
 *
 * Defined only in ~/.babysitrc.yaml, edited by `babysit mounts` or by hand on
 * the host. That file is never mounted into a container, and a project's
 * babysit.yaml `mounts:` is never read, so an agent cannot define one. A
 * launch only picks names (`--mounts nas`, the web's Mounts chips).
 *
 * Every start re-checks a mount against the host as it is then:
 *   - the source still resolves to itself (no symlink swapped in since)
 *   - it holds none of Babysit's control files or a Docker socket, which a
 *     writable mount would turn into more access
 *   - its share is still mounted (an unmounted share leaves an empty local
 *     folder behind; binding that would write to the host disk instead)
 */

// Container top-level folders a mount may not land in or over
const RESERVED_ROOTS = [
    `bin`, `boot`, `dev`, `etc`, `home`, `lib`, `lib32`, `lib64`, `libx32`, `node_modules`, `opt`, `proc`,
    `root`, `run`, `sbin`, `sys`, `tmp`, `usr`, `var`, `workspace`, `original`, `transcripts`,
]

// Commas and quotes split docker's --mount CSV fields; controls never belong in a path
const UNSAFE_PATH = /[,"\x00-\x1f\x7f]/

const ENTRY_KEYS = [ `source`, `target`, `readonly`, `mountpoint` ]

const expand_home = ( value, home ) => value === `~` ? home : value.startsWith( `~/` ) ? join( home, value.slice( 2 ) ) : value

// `inner` is `outer` or sits below it
const within = ( inner, outer ) => inner === outer || inner.startsWith( outer.endsWith( sep ) ? outer : `${ outer }${ sep }` )
const overlap = ( first, second ) => within( first, second ) || within( second, first )

const link_target = path => {
    try {
        return lstatSync( path ).isSymbolicLink() ? readlinkSync( path ) : null
    } catch {
        return null
    }
}

/**
 * Where a path really points, even when its tail does not exist yet: the
 * deepest existing ancestor is resolved and the rest re-joined (so a missing
 * ~/.babysitrc.yaml under a symlinked /home still compares correctly).
 */
const real_path = ( path, depth = 0 ) => {
    const missing = []
    let current = normalize( path )
    for( ;; ) {
        try {
            return join( realpathSync( current ), ...missing.reverse() )
        } catch {
            // A dangling symlink still says where its file will be
            const link = depth < 8 && link_target( current )
            if( link ) return join( real_path( resolve( dirname( current ), link ), depth + 1 ), ...missing.reverse() )
            const parent = dirname( current )
            if( parent === current ) return normalize( path )
            missing.push( basename( current ) )
            current = parent
        }
    }
}

/**
 * The mount a folder lives on: the nearest ancestor (or itself) on another
 * device than its parent. Null when that is `/`.
 * @param {string} path - Existing folder
 * @returns {string|null}
 */
export const mount_root = path => {
    let current = path
    while( current !== dirname( current ) ) {
        const parent = dirname( current )
        if( statSync( parent ).dev !== statSync( current ).dev ) return current
        current = parent
    }
    return null
}

const is_mounted = path => {
    try {
        return statSync( path ).dev !== statSync( dirname( path ) ).dev
    } catch {
        return false
    }
}

/**
 * Paths a mount source may not contain: Babysit's state and config, the
 * host-sourced rc, the web bridge, and every Docker socket Babysit knows of.
 * @param {Object} [options]
 * @param {string} [options.home=homedir()]
 * @param {string} [options.babysit_dir=BABYSIT_DIR]
 * @param {string} [options.config_path=GLOBAL_CONFIG_PATH]
 * @param {string[]} [options.sockets=[]] - More sockets (the resolved one at launch)
 * @returns {string[]} Real paths
 */
export const protected_paths = ( { home = homedir(), babysit_dir = BABYSIT_DIR, config_path = GLOBAL_CONFIG_PATH, sockets = [] } = {} ) => {

    const runtime_dir = process.env.XDG_RUNTIME_DIR || ( process.getuid ? `/run/user/${ process.getuid() }` : null )
    const known_sockets = [
        `/var/run/docker.sock`, `/run/docker.sock`,
        // Rootless Docker, Colima, and Docker Desktop on any platform
        runtime_dir && join( runtime_dir, `docker.sock` ),
        join( home, `.colima` ),
        ...docker_socket_candidates( { home, platform: `darwin` } ),
        ...sockets,
    ].filter( Boolean )

    // ~/.babysitrc is a shell file the host sources on every babysit command
    const listed = [ babysit_dir, config_path, join( home, `.babysitrc` ), WEB_BRIDGE_DIR, ...known_sockets ]
    return [ ...new Set( listed.flatMap( path => [ normalize( path ), real_path( path ) ] ) ) ]

}

/**
 * Why a container path cannot take a mount, or null.
 * @param {*} target - Container path
 * @returns {string|null}
 */
export const target_problem = target => {

    if( typeof target !== `string` || !posix.isAbsolute( target ) ) return `target must be an absolute container path`
    if( UNSAFE_PATH.test( target ) ) return `target may not contain commas, quotes or control characters`
    if( posix.normalize( target ) !== target || target.endsWith( `/` ) ) return `target must be a plain path (no .., //, or trailing /)`

    const [ top ] = target.split( `/` ).filter( Boolean )
    if( !top ) return `target cannot be /`
    if( RESERVED_ROOTS.includes( top ) ) return `target cannot be under /${ top } (try /mnt/…)`

    return null

}

/**
 * Why a host folder cannot be offered, or null. Checked as written and where
 * it really points.
 * @param {*} source - Host path
 * @param {Object} [protect] - protected_paths options
 * @returns {string|null}
 */
export const source_problem = ( source, protect = {} ) => {

    if( typeof source !== `string` || !isAbsolute( source ) ) return `source must be an absolute host path`
    if( UNSAFE_PATH.test( source ) ) return `source may not contain commas, quotes or control characters`

    const guarded = protected_paths( protect )
    const babysit_dirs = [ protect.babysit_dir || BABYSIT_DIR ].flatMap( path => [ normalize( path ), real_path( path ) ] )

    for( const candidate of new Set( [ normalize( source ), real_path( source ) ] ) ) {
        if( candidate === sep ) return `source cannot be /`
        if( babysit_dirs.some( dir => within( candidate, dir ) ) ) return `source cannot be inside ${ babysit_dirs[0] }`
        const held = guarded.find( path => within( path, candidate ) )
        if( held ) return `source cannot hold Babysit's control files or a Docker socket (${ held })`
    }

    return null

}

/**
 * One raw `mounts:` entry as a definition, or a problem line.
 * @returns {{ mount?: Object, problem?: string }}
 */
const parse_entry = ( name, value, home, protect ) => {

    const fail = problem => ( { problem: `mounts.${ name }: ${ problem }` } )
    if( !MOUNT_NAME.test( name ) ) return fail( `names are lowercase letters, digits, - and _ (max 32)` )

    // `nas: /mnt/nas` is shorthand for `nas: { source: /mnt/nas }`
    const entry = typeof value === `string` ? { source: value } : value
    if( !entry || typeof entry !== `object` || Array.isArray( entry ) ) return fail( `must be a folder or { source, target, readonly }` )

    const unknown = Object.keys( entry ).find( key => !ENTRY_KEYS.includes( key ) )
    if( unknown ) return fail( `unknown key ${ unknown }` )
    if( entry.readonly !== undefined && typeof entry.readonly !== `boolean` ) return fail( `readonly must be true or false` )

    const source = typeof entry.source === `string` ? normalize( expand_home( entry.source.trim(), home ) ) : entry.source
    const target = entry.target ?? `/mnt/${ name }`
    const problem = source_problem( source, protect ) || target_problem( target )
    if( problem ) return fail( problem )

    // The share the source lives on: absolute, and the source sits inside it
    const { mountpoint = null } = entry
    if( mountpoint !== null && ( typeof mountpoint !== `string` || !isAbsolute( mountpoint ) || !within( source, normalize( mountpoint ) ) ) ) return fail( `mountpoint must be an absolute folder holding the source` )

    return { mount: { name, source, target, readonly: entry.readonly === true, mountpoint: mountpoint && normalize( mountpoint ) } }

}

/**
 * Validate a raw `mounts:` mapping. Broken entries are skipped with a problem
 * line, never guessed at. Two mounts may not share a container path (the
 * later would hide the earlier) or nest their sources (a writable outer one
 * could swap the inner one for a symlink between starts).
 * @param {*} raw - The parsed `mounts:` value
 * @param {Object} options - home and protected_paths options
 * @returns {{ mounts: Object[], problems: string[] }}
 */
const validate_mounts = ( raw, { home, ...protect } ) => {

    if( raw === undefined || raw === null ) return { mounts: [], problems: [] }
    if( typeof raw !== `object` || Array.isArray( raw ) ) return { mounts: [], problems: [ `mounts must be a mapping of name: folder` ] }

    const problems = []
    const mounts = []
    for( const [ name, value ] of Object.entries( raw ) ) {

        const { mount, problem } = parse_entry( name, value, home, protect )
        if( problem ) {
            problems.push( problem )
            continue
        }

        const clash = mounts.find( other => overlap( other.target, mount.target ) || overlap( other.source, mount.source ) )
        if( clash ) {
            const what = overlap( clash.target, mount.target ) ? `target ${ mount.target }` : `source ${ mount.source }`
            problems.push( `mounts.${ name }: ${ what } overlaps mounts.${ clash.name }` )
            continue
        }

        mounts.push( mount )
    }

    if( mounts.length > MAX_MOUNTS ) problems.push( `at most ${ MAX_MOUNTS } mounts; ignored ${ mounts.slice( MAX_MOUNTS ).map( mount => mount.name ).join( `, ` ) }` )
    return { mounts: mounts.slice( 0, MAX_MOUNTS ), problems }

}

/**
 * The config as a yaml Document. A file the parser has doubts about is
 * refused whole: duplicate keys, for one, would silently keep the last entry.
 */
const read_document = path => {
    const document = parseDocument( existsSync( path ) ? readFileSync( path, `utf8` ) : `` )
    if( document.errors.length ) throw new Error( `${ path }: ${ document.errors[0].message.split( `\n` )[0] }` )
    if( document.contents && !isMap( document.contents ) ) throw new Error( `${ path } must be a mapping` )
    return document
}

/**
 * Every valid named mount in ~/.babysitrc.yaml. Sources need not exist yet
 * (a share may mount later); launches check that.
 * @param {Object} [options]
 * @param {string} [options.path=GLOBAL_CONFIG_PATH] - Config file
 * @param {string} [options.home=homedir()] - Home used to expand `~`
 * @param {string} [options.babysit_dir=BABYSIT_DIR] - Protected state dir
 * @returns {{ mounts: Object[], problems: string[] }}
 */
export const read_mounts = ( { path = GLOBAL_CONFIG_PATH, home = homedir(), babysit_dir = BABYSIT_DIR } = {} ) => {
    try {
        return validate_mounts( read_document( path ).toJSON()?.mounts, { home, babysit_dir, config_path: path } )
    } catch ( error ) {
        // Fail closed: a file that does not parse offers nothing
        return { mounts: [], problems: [ error.message ] }
    }
}

// Replace the file atomically, private like the rest of Babysit's config
const write_text = ( path, text ) => {
    mkdirSync( dirname( path ), { recursive: true } )
    const pending = `${ path }.pending-${ process.pid }-${ randomUUID() }`
    try {
        writeFileSync( pending, text, { mode: 0o600 } )
        chmodSync( pending, 0o600 )
        renameSync( pending, path )
    } finally {
        rmSync( pending, { force: true } )
    }
}

/**
 * Add or replace a named mount. The source must exist as a folder now; when
 * it lives on a share, that share's mountpoint is recorded so later starts
 * refuse it unmounted. Comments and every other key in the file survive.
 * @param {Object} mount - { name, source, target?, readonly? }
 * @param {Object} [options] - path, home, cwd, babysit_dir seams
 * @returns {Object} The stored definition
 */
export const add_mount = ( { name, source, target = null, readonly = false }, { path = GLOBAL_CONFIG_PATH, home = homedir(), cwd = process.cwd(), babysit_dir = BABYSIT_DIR } = {} ) => {

    if( !MOUNT_NAME.test( name || `` ) ) throw new Error( `Mount names are lowercase letters, digits, - and _ (max 32): ${ name }` )

    let real
    try {
        real = realpathSync( resolve( cwd, expand_home( String( source || `` ).trim(), home ) ) )
    } catch {
        throw new Error( `No such folder: ${ source }` )
    }
    if( !statSync( real ).isDirectory() ) throw new Error( `Not a folder: ${ source }` )

    const mountpoint = mount_root( real )
    const entry = { source: real, ...target && { target }, ...readonly && { readonly: true }, ...mountpoint && { mountpoint } }

    const document = read_document( path )
    if( document.has( `mounts` ) && !isMap( document.get( `mounts` ) ) ) throw new Error( `mounts: in ${ path } is not a mapping; fix it by hand first` )
    const options = { home, babysit_dir, config_path: path }
    const before = validate_mounts( document.toJSON()?.mounts, options )

    if( !document.has( `mounts` ) ) document.set( `mounts`, document.createNode( {} ) )
    document.setIn( [ `mounts`, name ], document.createNode( entry ) )

    // The same rules as every read: a problem this edit adds refuses it
    const after = validate_mounts( document.toJSON().mounts, options )
    const added = after.problems.find( problem => !before.problems.includes( problem ) )
    if( added ) throw new Error( added )

    write_text( path, document.toString() )
    return after.mounts.find( mount => mount.name === name )

}

/**
 * Remove a named mount. Sessions that had it lose it on their next start.
 * @param {string} name - Mount name
 * @param {Object} [options] - path seam
 * @returns {boolean} Whether it existed
 */
export const remove_mount = ( name, { path = GLOBAL_CONFIG_PATH } = {} ) => {

    const document = read_document( path )
    if( !document.hasIn( [ `mounts`, name ] ) ) return false

    document.deleteIn( [ `mounts`, name ] )
    write_text( path, document.toString() )
    return true

}

/**
 * The mount names a launch asks for: the flag, else what the resumed or
 * forked session asked for (not only what it got: a share that was down at
 * one start comes back at the next), else none.
 * @param {Object} flags - Parsed flags (`mounts`: string[] | null)
 * @param {Object} [records] - `{ stored, fork }` session records
 * @returns {{ names: string[], explicit: boolean }}
 */
export const requested_mounts = ( flags = {}, { stored = null, fork = null } = {} ) => {
    if( Array.isArray( flags.mounts ) ) return { names: flags.mounts, explicit: true }
    const inherited = [ stored, fork ].map( record => record?.mounts_wanted ?? record?.mounts ).find( Array.isArray ) || []
    return { names: inherited.filter( name => MOUNT_NAME.test( name ) ), explicit: false }
}

/**
 * A stable, path-free id for what a mount grants, so thread privilege
 * compares folders, not names a person may redefine.
 * @param {string} source - Real host path
 * @returns {string}
 */
export const grant_id = source => createHash( `sha256` ).update( source ).digest( `hex` ).slice( 0, 16 )

/**
 * Resolve names to bind mounts, checked against the host as it is now.
 * Names the person just picked must all work; inherited ones (resume,
 * restart, recovery, fork) that no longer do are dropped with a warning so a
 * reboot with an unmounted share still brings the session back.
 * @param {string[]} names - Mount names
 * @param {Object} [options]
 * @param {boolean} [options.explicit=true] - Picked for this launch (refuse) or inherited (warn)
 * @param {string[]} [options.workspaces=[]] - Host folders this launch also binds
 * @param {boolean} [options.nested=false] - Launched from inside a session container
 * @param {Function} [options.read=read_mounts] - Definitions seam
 * @param {Object} [options.protect] - protected_paths options
 * @param {Function} [options.warn] - Warning sink for dropped mounts
 * @returns {{ name: string, source: string, target: string, readonly: boolean, grant: string }[]}
 */
export const resolve_mounts = ( names, { explicit = true, workspaces = [], nested = false, read = read_mounts, protect = {}, warn = () => {} } = {} ) => {

    if( !names.length ) return []

    const { mounts, problems } = read()
    const by_name = new Map( mounts.map( mount => [ mount.name, mount ] ) )

    // The running Docker socket, wherever its context points (asked once, only when needed)
    const sockets = protect.sockets || [ resolve_docker_socket_path() ].filter( Boolean )
    const guarded = protected_paths( { ...protect, sockets } )

    // A workspace holding Babysit's config would let the agent rewrite the definitions
    const exposed = workspaces.filter( Boolean ).map( real_path ).find( workspace => guarded.some( path => within( path, workspace ) ) )

    const problem_of = mount => {
        if( nested ) return `named mounts are bound by host launches only`
        if( exposed ) return `${ exposed } holds Babysit's config, so its sessions get no named mounts`
        if( !mount ) return problems[0] || `no such mount (babysit mounts list)`

        // A symlink swapped into the path since `add` is refused, not followed
        let real
        try {
            real = realpathSync( mount.source )
        } catch {
            return `${ mount.source } does not exist`
        }
        if( real !== mount.source ) return `${ mount.source } now points to ${ real }; check it and re-add the mount`
        if( !statSync( real ).isDirectory() ) return `${ mount.source } is not a folder`
        if( mount.mountpoint && !is_mounted( mount.mountpoint ) ) return `${ mount.mountpoint } is not mounted on the host`
        return source_problem( real, { ...protect, sockets } )
    }

    const resolved = []
    for( const name of names ) {

        const mount = by_name.get( name )
        const problem = problem_of( mount )
        if( problem && explicit ) throw new Error( `Mount ${ name }: ${ problem }` )
        if( problem ) {
            warn( `Mount ${ name }: ${ problem }; starting without it` )
            continue
        }
        resolved.push( { name, source: mount.source, target: mount.target, readonly: mount.readonly, grant: grant_id( mount.source ) } )

    }

    return resolved

}
