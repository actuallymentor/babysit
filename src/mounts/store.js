import { randomUUID } from 'crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { dirname, isAbsolute, join, normalize, posix, resolve, sep } from 'path'
import { isMap, parseDocument } from 'yaml'

import { BABYSIT_DIR, GLOBAL_CONFIG_PATH } from '../utils/paths.js'

/*
 * Named host mounts: host folders a person offers to sessions by name.
 *
 *   mounts:
 *     nas:
 *       source: /mnt/nas         # host folder (e.g. a samba share mounted on the host)
 *       target: /mnt/nas         # container path, default /mnt/<name>
 *       readonly: true           # default false
 *
 * Defined only in ~/.babysitrc.yaml, edited by `babysit mounts` or by hand on
 * the host. That file is never mounted into a container, and a project's
 * babysit.yaml `mounts:` is never read, so an agent cannot define one. A
 * launch only picks names (`--mounts nas`, the web's Mounts chips).
 *
 * A source may not hold Babysit's own state (~/.babysit, ~/.babysitrc.yaml)
 * or the Docker socket: a writable mount of either would let a session grant
 * itself more.
 */

export const MOUNT_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/
export const MAX_MOUNTS = 16

// Container top-level folders a mount may not land in or over
const RESERVED_ROOTS = [
    `bin`, `boot`, `dev`, `etc`, `home`, `lib`, `lib32`, `lib64`, `libx32`, `opt`, `proc`,
    `root`, `run`, `sbin`, `sys`, `tmp`, `usr`, `var`, `workspace`, `original`, `transcripts`,
]

// Docker sockets: a mount holding one is the host's root
const DOCKER_SOCKETS = [ `/var/run/docker.sock`, `/run/docker.sock` ]

// Commas split docker's --mount fields; controls never belong in a path
const UNSAFE_PATH = /[,\x00-\x1f\x7f]/

const expand_home = ( value, home ) => value === `~` ? home : value.startsWith( `~/` ) ? join( home, value.slice( 2 ) ) : value

// `inner` is `outer` or sits below it
const within = ( inner, outer ) => inner === outer || inner.startsWith( outer.endsWith( sep ) ? outer : `${ outer }${ sep }` )

const real_or_self = path => {
    try {
        return realpathSync( path )
    } catch {
        return path
    }
}

/**
 * Why a container path cannot take a mount, or null.
 * @param {*} target - Container path
 * @returns {string|null}
 */
export const target_problem = target => {

    if( typeof target !== `string` || !posix.isAbsolute( target ) ) return `target must be an absolute container path`
    if( UNSAFE_PATH.test( target ) ) return `target may not contain commas or control characters`
    if( posix.normalize( target ) !== target || target.endsWith( `/` ) ) return `target must be a plain path (no .., //, or trailing /)`

    const [ top ] = target.split( `/` ).filter( Boolean )
    if( !top ) return `target cannot be /`
    if( RESERVED_ROOTS.includes( top ) ) return `target cannot be under /${ top } (try /mnt/…)`

    return null

}

/**
 * Why a host folder cannot be offered, or null. Lexical unless the path
 * exists, then checked again on its realpath.
 * @param {*} source - Host path
 * @param {Object} [protect] - Paths a source may not contain
 * @param {string} [protect.babysit_dir=BABYSIT_DIR]
 * @param {string} [protect.config_path=GLOBAL_CONFIG_PATH]
 * @returns {string|null}
 */
export const source_problem = ( source, { babysit_dir = BABYSIT_DIR, config_path = GLOBAL_CONFIG_PATH } = {} ) => {

    if( typeof source !== `string` || !isAbsolute( source ) ) return `source must be an absolute host path`
    if( UNSAFE_PATH.test( source ) ) return `source may not contain commas or control characters`

    // Both spellings: the path as written and where it really points
    const candidates = [ ...new Set( [ normalize( source ), real_or_self( source ) ] ) ]
    const guarded = [ babysit_dir, config_path, ...DOCKER_SOCKETS ].flatMap( path => [ path, real_or_self( path ) ] )

    for( const candidate of candidates ) {
        if( candidate === sep ) return `source cannot be /`
        if( within( candidate, real_or_self( babysit_dir ) ) || within( candidate, babysit_dir ) ) return `source cannot be inside ${ babysit_dir }`
        const held = guarded.find( path => within( path, candidate ) )
        if( held ) return `source cannot hold Babysit's own state or the Docker socket (${ held })`
    }

    return null

}

/**
 * One raw `mounts:` entry as a definition, or a problem line.
 * @returns {{ mount?: Object, problem?: string }}
 */
const parse_entry = ( name, value, home, protect ) => {

    if( !MOUNT_NAME.test( name ) ) return { problem: `mounts.${ name }: names are lowercase letters, digits, - and _ (max 32)` }

    // `nas: /mnt/nas` is shorthand for `nas: { source: /mnt/nas }`
    const entry = typeof value === `string` ? { source: value } : value
    if( !entry || typeof entry !== `object` || Array.isArray( entry ) ) return { problem: `mounts.${ name } must be a folder or { source, target, readonly }` }

    const unknown = Object.keys( entry ).find( key => ![ `source`, `target`, `readonly` ].includes( key ) )
    if( unknown ) return { problem: `mounts.${ name }: unknown key ${ unknown }` }
    if( entry.readonly !== undefined && typeof entry.readonly !== `boolean` ) return { problem: `mounts.${ name }.readonly must be true or false` }

    const source = typeof entry.source === `string` ? expand_home( entry.source.trim(), home ) : entry.source
    const target = entry.target ?? `/mnt/${ name }`
    const problem = source_problem( source, protect ) || target_problem( target )
    if( problem ) return { problem: `mounts.${ name }: ${ problem }` }

    return { mount: { name, source: normalize( source ), target, readonly: entry.readonly === true } }

}

const read_document = path => parseDocument( existsSync( path ) ? readFileSync( path, `utf8` ) : `` )

/**
 * Every valid named mount in ~/.babysitrc.yaml. Broken entries are skipped
 * with a problem line, never guessed at. Sources need not exist yet (a share
 * may mount later); launches check that.
 * @param {Object} [options]
 * @param {string} [options.path=GLOBAL_CONFIG_PATH] - Config file
 * @param {string} [options.home=homedir()] - Home used to expand `~`
 * @param {string} [options.babysit_dir=BABYSIT_DIR] - Protected state dir
 * @returns {{ mounts: Object[], problems: string[] }}
 */
export const read_mounts = ( { path = GLOBAL_CONFIG_PATH, home = homedir(), babysit_dir = BABYSIT_DIR } = {} ) => {

    let raw
    try {
        raw = read_document( path ).toJSON()?.mounts
    } catch ( error ) {
        return { mounts: [], problems: [ `${ path }: ${ error.message }` ] }
    }
    if( raw === undefined || raw === null ) return { mounts: [], problems: [] }
    if( typeof raw !== `object` || Array.isArray( raw ) ) return { mounts: [], problems: [ `mounts must be a mapping of name: folder` ] }

    const protect = { babysit_dir, config_path: path }
    const parsed = Object.entries( raw ).map( ( [ name, value ] ) => parse_entry( name, value, home, protect ) )
    const mounts = parsed.filter( entry => entry.mount ).map( entry => entry.mount )

    // Two mounts on one container path: the later would hide the earlier
    const targets = new Map()
    const problems = parsed.filter( entry => entry.problem ).map( entry => entry.problem )
    const unique = mounts.filter( mount => {
        const clash = [ ...targets.keys() ].find( target => within( target, mount.target ) || within( mount.target, target ) )
        if( clash ) {
            problems.push( `mounts.${ mount.name }: target ${ mount.target } overlaps mounts.${ targets.get( clash ) }` )
            return false
        }
        targets.set( mount.target, mount.name )
        return true
    } )

    return { mounts: unique.slice( 0, MAX_MOUNTS ), problems }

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
 * Add or replace a named mount. The source must exist as a folder now.
 * Comments and every other key in the file survive.
 * @param {Object} mount - { name, source, target?, readonly? }
 * @param {Object} [options] - path, home, cwd, babysit_dir seams
 * @returns {Object} The stored definition
 */
export const add_mount = ( { name, source, target = null, readonly = false }, { path = GLOBAL_CONFIG_PATH, home = homedir(), cwd = process.cwd(), babysit_dir = BABYSIT_DIR } = {} ) => {

    if( !MOUNT_NAME.test( name || `` ) ) throw new Error( `Mount names are lowercase letters, digits, - and _ (max 32): ${ name }` )

    const absolute = resolve( cwd, expand_home( String( source || `` ).trim(), home ) )
    let real
    try {
        real = realpathSync( absolute )
    } catch {
        throw new Error( `No such folder: ${ source }` )
    }
    if( !statSync( real ).isDirectory() ) throw new Error( `Not a folder: ${ source }` )

    const entry = { source: real, ...target ? { target } : {}, ...readonly ? { readonly: true } : {} }
    const { mount, problem } = parse_entry( name, entry, home, { babysit_dir, config_path: path } )
    if( problem ) throw new Error( problem )

    const document = read_document( path )
    if( !isMap( document.get( `mounts` ) ) ) document.set( `mounts`, document.createNode( {} ) )
    document.setIn( [ `mounts`, name ], document.createNode( entry ) )

    // Re-read through the same rules: an overlap with another mount refuses the edit
    const pending = parseDocument( document.toString() ).toJSON()?.mounts || {}
    const clash = Object.entries( pending ).filter( ( [ other ] ) => other !== name ).map( ( [ other, value ] ) => [ other, parse_entry( other, value, home, { babysit_dir, config_path: path } ).mount ] )
        .find( ( [ , other ] ) => other && ( within( other.target, mount.target ) || within( mount.target, other.target ) ) )
    if( clash ) throw new Error( `Target ${ mount.target } overlaps mount ${ clash[0] } (${ clash[1].target }); pick another target` )

    write_text( path, document.toString() )
    return mount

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
 * Validate a --mounts value: comma or space separated names, repeatable.
 * @param {string|string[]|undefined} value - Raw flag value
 * @returns {string[]|null} Names, [] for an explicit "none", null when absent
 */
export const normalise_mount_names = value => {

    if( value === undefined || value === false ) return null
    const names = [ value ].flat().flatMap( item => String( item ).split( /[,\s]+/ ) ).filter( Boolean )
    const invalid = names.find( name => !MOUNT_NAME.test( name ) )
    if( invalid ) throw new Error( `--mounts takes mount names (babysit mounts list); "${ invalid }" is not one` )
    if( names.length > MAX_MOUNTS ) throw new Error( `--mounts takes at most ${ MAX_MOUNTS } names` )
    return [ ...new Set( names ) ]

}

/**
 * The mount names a launch asks for: the flag, else the resumed or forked
 * session's, else none.
 * @param {Object} flags - Parsed flags (`mounts`: string[] | null)
 * @param {Object} [records] - `{ stored, fork }` session records
 * @returns {{ names: string[], explicit: boolean }}
 */
export const requested_mounts = ( flags = {}, { stored = null, fork = null } = {} ) => {
    if( Array.isArray( flags.mounts ) ) return { names: flags.mounts, explicit: true }
    const inherited = [ stored, fork ].map( record => record?.mounts ).find( Array.isArray ) || []
    return { names: inherited.filter( name => MOUNT_NAME.test( name ) ), explicit: false }
}

/**
 * Resolve names to bind mounts, checked against the host as it is now.
 * Names the person just picked must all work; inherited ones (resume,
 * restart, recovery, fork) that no longer do are dropped with a warning so a
 * reboot with an unmounted share still brings the session back.
 * @param {string[]} names - Mount names
 * @param {Object} [options]
 * @param {boolean} [options.explicit=true] - Picked for this launch (refuse) or inherited (warn)
 * @param {Function} [options.read=read_mounts] - Definitions seam
 * @param {Function} [options.warn] - Warning sink for dropped mounts
 * @returns {{ name: string, source: string, target: string, readonly: boolean }[]}
 */
export const resolve_mounts = ( names, { explicit = true, read = read_mounts, warn = () => {} } = {} ) => {

    if( !names.length ) return []
    const { mounts } = read()
    const by_name = new Map( mounts.map( mount => [ mount.name, mount ] ) )

    const resolved = []
    for( const name of names ) {

        const mount = by_name.get( name )
        let problem = mount ? null : `no mount named ${ name } (babysit mounts list)`

        // Realpath now: a symlink swapped since `add` is checked where it lands
        let source = null
        if( mount ) {
            try {
                source = realpathSync( mount.source )
                if( !statSync( source ).isDirectory() ) problem = `mount ${ name }: ${ mount.source } is not a folder`
            } catch {
                problem = `mount ${ name }: ${ mount.source } does not exist (is the share mounted on the host?)`
            }
        }
        problem = problem || source_problem( source )

        if( problem && explicit ) throw new Error( problem )
        if( problem ) {
            warn( `${ problem }; starting without it` )
            continue
        }
        resolved.push( { ...mount, source } )

    }

    return resolved

}
