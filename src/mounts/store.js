import { spawnSync } from 'child_process'
import { createHash, randomUUID } from 'crypto'
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { basename, dirname, isAbsolute, join, normalize, posix, resolve, sep } from 'path'
import { fileURLToPath } from 'url'
import { isMap, parseDocument } from 'yaml'

import { docker_socket_candidates, resolve_docker_socket_path } from '../docker/run.js'
import { WEB_BRIDGE_DIR } from '../web_bridge/paths.js'
import { list_stored_sessions, session_original_workspace, session_workspace } from '../sessions/store.js'
import { AGENTS_DIR, BABYSIT_DIR, CLONES_DIR, GLOBAL_CONFIG_PATH } from '../utils/paths.js'
import { detect_mode } from '../utils/platform.js'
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

/**
 * This package's root on the host (src/mounts/ → ../../), or null when there is none.
 * A compiled binary runs from Bun's virtual /$bunfs/, where ../../ would be / and
 * refuse every source: protecting the binary itself (execPath) covers it instead.
 * @param {string} [url=import.meta.url] - A module URL two folders below the root
 * @returns {string|null}
 */
export const code_root = ( url = import.meta.url ) => {
    if( new URL( url ).pathname.startsWith( `/$bunfs/` ) ) return null
    const root = resolve( fileURLToPath( new URL( `../../`, url ) ) )
    return root === sep ? null : root
}

const BABYSIT_CODE = code_root()

// Native realpath: on macOS it returns the real casing, which the checks compare
const realpath = path => realpathSync.native( path )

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
            return join( realpath( current ), ...missing.reverse() )
        } catch {
            // A dangling symlink still says where its file will be
            const link = link_target( current )
            if( link && depth >= 8 ) throw new Error( `${ path }: too many symlinks` )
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
 * @param {string|null} [options.code=BABYSIT_CODE] - Babysit's code root (null in a compiled binary)
 * @param {string} [options.exec_path=process.execPath] - The running binary
 * @returns {string[]} Real paths
 */
export const protected_paths = ( { home = homedir(), babysit_dir = BABYSIT_DIR, config_path = GLOBAL_CONFIG_PATH, sockets = [], code = BABYSIT_CODE, exec_path = process.execPath } = {} ) => {

    const runtime_dirs = [ process.env.XDG_RUNTIME_DIR, process.getuid && `/run/user/${ process.getuid() }` ].filter( Boolean )
    const known_sockets = [
        `/var/run/docker.sock`, `/run/docker.sock`,
        // Rootless Docker, Colima, and Docker Desktop on any platform
        ...runtime_dirs.map( dir => join( dir, `docker.sock` ) ),
        join( home, `.colima` ),
        ...docker_socket_candidates( { home, platform: `darwin` } ),
        ...sockets,
    ].filter( Boolean )

    // ~/.babysitrc is a shell file the host sources on every babysit command;
    // Babysit's own code and runtime run on every one too
    // The binary itself, as run and where a symlink really points: a folder holding it is refused,
    // its sibling folders are not
    const binaries = [ exec_path, real_path( exec_path ) ]

    const listed = [ babysit_dir, config_path, join( home, `.babysitrc` ), WEB_BRIDGE_DIR, code, ...binaries, ...known_sockets ].filter( Boolean )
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
        const held = guarded.find( path => overlap( path, candidate ) )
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

    // resolve() drops a trailing slash, so `/mnt/nas/` and `/mnt/nas` compare equal
    const written = typeof entry.source === `string` ? expand_home( entry.source.trim(), home ) : entry.source
    const source = typeof written === `string` && isAbsolute( written ) ? resolve( written ) : written
    const target = entry.target ?? `/mnt/${ name }`
    const problem = source_problem( source, protect ) || target_problem( target )
    if( problem ) return fail( problem )

    // The share the source lives on: absolute, and the source sits inside it
    const { mountpoint = null } = entry
    if( mountpoint !== null && ( typeof mountpoint !== `string` || !isAbsolute( mountpoint ) || !within( source, resolve( mountpoint ) ) ) ) return fail( `mountpoint must be an absolute folder holding the source` )

    return { mount: { name, source, target, readonly: entry.readonly === true, mountpoint: mountpoint && resolve( mountpoint ) } }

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
 * Launched from inside a session (container, nested --docker launch, or a
 * host workspace handed through): such a launch binds no named mounts and
 * edits no definitions.
 * @returns {boolean}
 */
export const nested_launch = ( env = process.env ) =>
    detect_mode() === `container` || env.BABYSIT_DOCKER === `1` || Boolean( env.BABYSIT_HOST_WORKSPACE )

/**
 * Why the Docker daemon is not this machine's, or null. Every check reads
 * local disk; a remote daemon (DOCKER_HOST, DOCKER_CONTEXT or the CLI's
 * current context) would bind paths on its own.
 * @param {Object} [options] - env and spawn_sync seams
 * @returns {string|null}
 */
export const remote_daemon = ( { env = process.env, spawn_sync = spawnSync } = {} ) => {
    const local = host => /^\s*(unix|npipe):\/\//i.test( host )
    if( env.DOCKER_HOST ) return local( env.DOCKER_HOST ) ? null : `DOCKER_HOST is ${ env.DOCKER_HOST.trim() }`

    // The active context, as docker itself resolves it (DOCKER_CONTEXT, then config.json)
    const { status, stdout } = spawn_sync( `docker`, [ `context`, `inspect`, `--format`, `{{ .Endpoints.docker.Host }}` ], { encoding: `utf8`, env, stdio: [ `ignore`, `pipe`, `ignore` ], timeout: 2_000 } )
    const host = status === 0 ? String( stdout ).trim() : ``
    return host && !local( host ) ? `the Docker context points to ${ host }` : null
}

/**
 * A workspace that holds Babysit's config or state would let its agent
 * rewrite definitions or records. Clones live under ~/.babysit by design.
 * @param {string[]} workspaces - Host folders a launch binds
 * @param {string[]} guarded - protected_paths
 * @param {string} [babysit_dir=BABYSIT_DIR]
 * @returns {string|undefined} The first such workspace
 */
const exposed_workspace = ( workspaces, guarded, babysit_dir = BABYSIT_DIR ) => {
    const state = real_path( babysit_dir )
    const clones = real_path( babysit_dir === BABYSIT_DIR ? CLONES_DIR : join( babysit_dir, `clones` ) )
    return workspaces.filter( Boolean ).map( real_path ).find( workspace =>
        guarded.some( path => within( path, workspace ) ) || within( workspace, state ) && !within( workspace, clones ) )
}

/**
 * Host folders a session can write: every stored session's workspace (and a
 * clone's original), the writable named mounts it was given (a definition
 * removed since still binds until it stops), plus the shared ~/.agents. A
 * source inside one could be swapped for a symlink before Docker binds it.
 * @returns {string[]} Real paths
 */
export const agent_writable_roots = ( { sessions = list_stored_sessions } = {} ) => {
    // A sandbox binds no workspace and a mudbox binds it read-only
    const binds_workspace = session => ![ `sandbox`, `mudbox` ].some( mode => session.modifiers?.includes( mode ) )
    const listed = sessions().flatMap( session => [
        binds_workspace( session ) && session_workspace( session ),
        binds_workspace( session ) && session.clone_path && session_original_workspace( session ),
        ...( Array.isArray( session.mount_grants ) ? session.mount_grants : [] ).filter( grant => grant?.readonly !== true ).map( grant => grant?.source ),
    ] )
    return [ ...new Set( [ AGENTS_DIR, ...listed ].filter( path => typeof path === `string` && isAbsolute( path ) ).map( real_path ) ) ]
}

/**
 * The host as launches see it, asked once: the running Docker socket joins
 * the protected paths, plus the daemon locality and writable roots.
 * @param {Object} [options]
 * @param {Object} [options.protect] - protected_paths options (sockets given skips asking docker)
 * @param {Function} [options.writable_roots=agent_writable_roots]
 * @returns {{ protect: Object, remote: string|null, writable: string[] }}
 */
export const host_view = ( { protect = {}, writable_roots = agent_writable_roots } = {} ) => {
    const asks_docker = !protect.sockets
    return {
        protect: { ...protect, sockets: protect.sockets || [ resolve_docker_socket_path() ].filter( Boolean ) },
        remote: asks_docker ? remote_daemon() : null,
        writable: writable_roots(),
    }
}

/**
 * Why a defined mount cannot be bound right now, or null. The one health
 * check behind launches and `babysit mounts list`.
 * @param {Object} mount - A read_mounts definition
 * @param {Object} [options]
 * @param {Object} [options.protect] - protected_paths options
 * @param {string|null} [options.remote] - remote_daemon
 * @param {string[]} [options.writable] - agent_writable_roots
 * @returns {string|null}
 */
export const mount_problem = ( mount, { protect = {}, remote = null, writable = [] } = {} ) => {

    if( remote ) return `named mounts need a local Docker daemon (${ remote })`

    // A symlink swapped into the path since `add` is refused, not followed
    let real, folder
    try {
        real = realpath( mount.source )
        folder = statSync( real ).isDirectory()
    } catch {
        return `${ mount.source } does not exist`
    }
    if( real !== mount.source ) return `${ mount.source } now points to ${ real }; check it and re-add the mount`
    if( !folder ) return `${ mount.source } is not a folder`
    if( mount.mountpoint && !is_mounted( mount.mountpoint ) ) return `${ mount.mountpoint } is not mounted on the host`

    // Strictly inside: a session cannot replace its own bind root, only what is under it
    const inside = writable.find( root => real !== root && within( real, root ) )
    if( inside ) return `${ mount.source } sits inside ${ inside }, which sessions can write`

    return source_problem( real, protect )

}

/**
 * Add or replace a named mount. The source must exist as a folder now; when
 * it lives on a share, that share's mountpoint is recorded so later starts
 * refuse it unmounted. Comments and every other key in the file survive.
 * @param {Object} mount - { name, source, target?, readonly? }
 * @param {Object} [options] - path, home, cwd, babysit_dir, writable_roots, sockets seams
 * @returns {Object} The stored definition
 */
export const add_mount = ( { name, source, target = null, readonly = false }, { path = GLOBAL_CONFIG_PATH, home = homedir(), cwd = process.cwd(), babysit_dir = BABYSIT_DIR, writable_roots = agent_writable_roots, sockets } = {} ) => {

    if( !MOUNT_NAME.test( name || `` ) ) throw new Error( `Mount names are lowercase letters, digits, - and _ (max 32): ${ name }` )
    // A blank path would resolve to the current folder
    if( !String( source ?? `` ).trim() ) throw new Error( `Give the host folder to offer: babysit mounts add ${ name } HOST_PATH` )

    let real
    try {
        real = realpath( resolve( cwd, expand_home( String( source || `` ).trim(), home ) ) )
    } catch {
        throw new Error( `No such folder: ${ source }` )
    }
    if( !statSync( real ).isDirectory() ) throw new Error( `Not a folder: ${ source }` )

    const mountpoint = mount_root( real )
    const entry = { source: real, ...target !== null && target !== undefined && { target }, ...readonly && { readonly: true }, ...mountpoint && { mountpoint } }

    const document = read_document( path )
    if( document.has( `mounts` ) && !isMap( document.get( `mounts` ) ) ) throw new Error( `mounts: in ${ path } is not a mapping; fix it by hand first` )
    const options = { home, babysit_dir, config_path: path }
    const before = validate_mounts( document.toJSON()?.mounts, options )

    if( !document.has( `mounts` ) ) document.set( `mounts`, document.createNode( {} ) )
    document.setIn( [ `mounts`, name ], document.createNode( entry ) )

    // The same rules as every read: a problem this edit adds refuses it
    const after = validate_mounts( document.toJSON().mounts, options )
    const added = after.problems.find( problem => !before.problems.includes( problem ) )
    const saved = after.mounts.find( mount => mount.name === name )
    if( added || !saved ) throw new Error( added || after.problems.find( problem => problem.startsWith( `mounts.${ name }:` ) ) || after.problems[0] || `mounts.${ name } could not be saved` )

    // What a launch would refuse is refused now, with the reason, before anything is saved
    const view = host_view( { protect: { home, babysit_dir, config_path: path, ...sockets && { sockets } }, writable_roots } )
    const problem = mount_problem( saved, view )
    if( problem ) throw new Error( problem )

    write_text( path, document.toString() )
    return saved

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
 * @param {Object} [records] - `{ stored, fork }` session records, `read` seam
 * @returns {{ names: string[], explicit: boolean }}
 */
export const requested_mounts = ( flags = {}, { stored = null, fork = null, read = read_mounts } = {} ) => {
    if( Array.isArray( flags.mounts ) ) return { names: flags.mounts, explicit: true }
    const inherited = [ stored, fork ].map( record => record?.mounts_wanted ?? record?.mounts ).find( Array.isArray ) || []
    const names = [ ...new Set( inherited.filter( name => MOUNT_NAME.test( name ) ) ) ]
    if( !names.length ) return { names, explicit: false }

    // A removed mount is forgotten, so re-adding the name later never revives it here;
    // one merely down (or a config with problems) is kept and asked for again next start
    const { mounts, problems } = read()
    const defined = new Set( mounts.map( mount => mount.name ) )
    return { names: problems.length ? names : names.filter( name => defined.has( name ) ), explicit: false }
}

/**
 * A path-free id for the folder a mount grants, so thread privilege compares
 * folders, not names a person may redefine. Device and inode are in it: a
 * different share mounted at the same path is a different grant.
 * @param {string} source - Real host path
 * @returns {string}
 */
export const grant_id = source => {
    // bigint: network filesystems use 64-bit inodes, past Number's precision
    const { dev, ino } = statSync( source, { bigint: true } )
    return createHash( `sha256` ).update( `${ source }\0${ dev }:${ ino }` ).digest( `hex` ).slice( 0, 16 )
}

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
 * @param {Function} [options.writable_roots=agent_writable_roots] - Folders sessions can write
 * @param {Function} [options.warn] - Warning sink for dropped mounts
 * @returns {{ name: string, source: string, target: string, readonly: boolean, grant: string }[]}
 */
export const resolve_mounts = ( names, { explicit = true, workspaces = [], nested = false, read = read_mounts, protect = {}, writable_roots = agent_writable_roots, warn = () => {} } = {} ) => {

    if( !names.length ) return []

    const { mounts, problems } = read()
    const by_name = new Map( mounts.map( mount => [ mount.name, mount ] ) )

    const view = host_view( { protect, writable_roots } )
    const exposed = exposed_workspace( workspaces, protected_paths( view.protect ), protect.babysit_dir )
    // This launch's own workspaces count as writable before its record is saved
    view.writable = [ ...view.writable, ...workspaces.filter( Boolean ).map( real_path ) ]

    const problem_of = mount => {
        if( nested ) return `named mounts are bound by host launches only`
        if( exposed ) return `${ exposed } holds Babysit's config or state, so its sessions get no named mounts`
        if( !mount ) return problems.length ? `no such mount (~/.babysitrc.yaml has problems: babysit mounts list)` : `no such mount (babysit mounts list)`
        return mount_problem( mount, view )
    }

    const resolved = []
    for( const name of names ) {

        const mount = by_name.get( name )
        let problem = problem_of( mount )
        let grant = null
        try {
            grant = problem ? null : grant_id( mount.source )
        } catch {
            problem = `${ mount.source } does not exist`
        }
        if( problem && explicit ) throw new Error( `Mount ${ name }: ${ problem }` )
        if( problem ) {
            warn( `Mount ${ name }: ${ problem }; starting without it` )
            continue
        }
        resolved.push( { name, source: mount.source, target: mount.target, readonly: mount.readonly, grant } )

    }

    return resolved

}
