import { get_boot_id } from './sessions/lock.js'
import { spawnSync } from 'child_process'
import { createHash, randomUUID } from 'crypto'
import {
    accessSync,
    chmodSync,
    constants,
    copyFileSync,
    cpSync,
    linkSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    readlinkSync,
    realpathSync,
    renameSync,
    rmSync,
    statSync,
    symlinkSync,
    writeFileSync,
} from 'fs'
import { homedir, hostname, tmpdir } from 'os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'path'

import { log } from './utils/log.js'
import { CLONES_DIR } from './utils/paths.js'
import { DEFAULT_CLONE_CONFIG } from './babysit/yaml.js'
import { host_git_env } from './utils/host_git.js'
import { slug_of_remote } from './web_host/pulls.js'

export const STATE_DIR_NAME = `.babysit-state`
export const CLONE_STATE_MAGIC = `babysit-clone`
export const CLONE_STATE_VERSION = 1
const DEFAULT_STALE_PARTIAL_MS = 24 * 60 * 60 * 1_000
const CLONE_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/

// ENOTDIR means a path component is a file: the path does not exist either.
const MISSING_PATH_CODES = new Set( [ `ENOENT`, `ENOTDIR` ] )

const path_exists = path => {

    try {
        lstatSync( path )
        return true
    } catch ( error ) {
        if( MISSING_PATH_CODES.has( error.code ) ) return false
        throw error
    }

}

const path_entry = path => {

    try {
        return lstatSync( path )
    } catch ( error ) {
        if( MISSING_PATH_CODES.has( error.code ) ) return null
        throw error
    }

}

const canonical_target_path = path => {

    const tail = []
    let existing = resolve( path )

    while( !path_exists( existing ) ) {
        const parent = dirname( existing )
        if( parent === existing ) throw new Error( `Could not resolve clone path: ${ path }` )

        tail.unshift( basename( existing ) )
        existing = parent
    }

    return join( realpathSync( existing ), ...tail )

}

const is_same_or_descendant = ( parent, candidate ) => {

    const child = relative( parent, candidate )
    return child === `` || child !== `..` && !child.startsWith( `..${ sep }` ) && !isAbsolute( child )

}

const ensure_private_directory = path => {

    const entry = path_entry( path )
    if( entry && ( entry.isSymbolicLink() || !entry.isDirectory() ) ) {
        throw new Error( `Clone state path is not a directory: ${ path }` )
    }

    mkdirSync( path, { recursive: true, mode: 0o700 } )
    chmodSync( path, 0o700 )

    return path

}

/**
 * Create and return the private external state directories for clone workspaces.
 * @param {string} clones_dir - Canonical clone root
 * @returns {Object} Clone root and private state paths
 */
export const clone_state_paths = clones_dir => {

    const root = ensure_private_directory( clones_dir )
    const state = ensure_private_directory( join( root, STATE_DIR_NAME ) )

    return {
        root,
        state,
        manifests: ensure_private_directory( join( state, `manifests` ) ),
        partials: ensure_private_directory( join( state, `partials` ) ),
        locks: ensure_private_directory( join( state, `locks` ) ),
        hooks: ensure_private_directory( join( state, `empty-hooks` ) ),
        trash: ensure_private_directory( join( state, `trash` ) ),
        prune_journals: ensure_private_directory( join( state, `prune-journals` ) ),
    }

}

const read_json = path => {

    try {
        return JSON.parse( readFileSync( path, `utf8` ) )
    } catch {
        return null
    }

}

const write_json_atomically = ( path, value ) => {

    const pending = `${ path }.pending-${ randomUUID() }`

    try {
        writeFileSync( pending, `${ JSON.stringify( value, null, 2 ) }\n`, {
            encoding: `utf8`,
            flag: `wx`,
            mode: 0o600,
        } )
        chmodSync( pending, 0o600 )
        renameSync( pending, path )
    } catch ( error ) {
        rmSync( pending, { force: true } )
        throw error
    }

}

const assert_clone_id = clone_id => {

    if( typeof clone_id !== `string` || !CLONE_ID_PATTERN.test( clone_id ) ) {
        throw new Error( `Clone id must contain only letters, numbers, dots, dashes, and underscores` )
    }

}

const lock_name_for = clone_path => {

    const hash = createHash( `sha256` ).update( resolve( clone_path ) ).digest( `hex` ).slice( 0, 24 )
    return `${ basename( clone_path ) }-${ hash }.lock`

}

const process_is_alive = pid => {

    if( !Number.isSafeInteger( pid ) || pid <= 0 ) return true

    try {
        process.kill( pid, 0 )
        return true
    } catch ( error ) {
        return error.code !== `ESRCH`
    }

}

const remove_dead_lock = ( lock_path, owner, is_process_alive ) => {

    if( owner?.magic !== CLONE_STATE_MAGIC || owner?.version !== CLONE_STATE_VERSION ) return false
    if( owner.hostname !== hostname() ) return false
    const previous_boot = owner.boot_id && get_boot_id() && owner.boot_id !== get_boot_id()
    if( !previous_boot && is_process_alive( owner.pid ) ) return false

    const quarantine = `${ lock_path }.stale-${ randomUUID() }`

    try {
        const current = read_json( lock_path )
        if( current?.token !== owner.token ) return false

        renameSync( lock_path, quarantine )
        rmSync( quarantine, { recursive: true, force: true } )
        return true
    } catch ( error ) {
        if( [ `ENOENT`, `EEXIST`, `ENOTEMPTY` ].includes( error.code ) ) return false
        throw error
    }

}

/**
 * Take an exclusive, crash-recoverable lock for one clone workspace.
 * The returned function releases only the lock created by this call.
 *
 * @param {string} clone_path - Final clone workspace path
 * @param {Object} [options]
 * @param {string} [options.clones_dir] - Clone root, injectable for tests
 * @param {Function} [options.is_process_alive] - Lock-owner liveness probe
 * @returns {Function} Idempotent release function
 */
export const acquire_clone_lock = ( clone_path, {
    clones_dir = dirname( resolve( clone_path ) ),
    is_process_alive = process_is_alive,
} = {} ) => {

    const clone_root = canonical_target_path( clones_dir )
    const target = canonical_target_path( clone_path )
    if( dirname( target ) !== clone_root ) {
        throw new Error( `Clone lock target must be a direct child of ${ clone_root }` )
    }

    const paths = clone_state_paths( clone_root )
    const lock_path = join( paths.locks, lock_name_for( target ) )
    const token = randomUUID()
    const owner = {
        magic: CLONE_STATE_MAGIC,
        version: CLONE_STATE_VERSION,
        token,
        pid: process.pid,
        hostname: hostname(),
        boot_id: get_boot_id(),
        clone_path: target,
        started_at: new Date().toISOString(),
    }

    const pending = join( paths.locks, `.pending-${ token }` )

    try {
        // A full disk may create a file but fail to write its owner. Publish
        // only a complete record; linking is exclusive and never replaces a lock.
        writeFileSync( pending, `${ JSON.stringify( owner, null, 2 ) }\n`, {
            encoding: `utf8`,
            flag: `wx`,
            mode: 0o600,
        } )

        for( let attempt = 0; attempt < 2; attempt++ ) {
            try {
                linkSync( pending, lock_path )
                break
            } catch ( error ) {
                if( error.code !== `EEXIST` ) throw error

                const current_owner = read_json( lock_path )
                if( attempt === 0 && remove_dead_lock( lock_path, current_owner, is_process_alive ) ) continue

                const lock_error = new Error( `Clone workspace is already locked: ${ target }` )
                lock_error.code = `BABYSIT_CLONE_LOCKED`
                throw lock_error
            }
        }
    } finally {
        // Cleanup must neither mask the storage error nor strand a published
        // lock by preventing its release callback from reaching the caller.
        try {
            rmSync( pending, { force: true } )
        } catch {
            // An unpublished pending record never blocks another acquisition.
        }
    }

    let released = false
    const release = () => {

        if( released ) return true

        const current_owner = read_json( lock_path )
        if( current_owner?.token !== token ) return false

        rmSync( lock_path, { force: true } )
        released = true
        return true

    }

    release.path = lock_path
    return release

}

/**
 * Inspect a clone launch lock without mutating it.
 * Same-host dead owners are reported as stale; final acquisition performs the
 * existing token-checked cleanup before destructive work begins.
 * @param {string} clone_path - Direct child of the clone root
 * @param {Object} [options]
 * @param {string} [options.clones_dir] - Clone root, injectable for tests
 * @param {Function} [options.is_process_alive] - Lock-owner liveness probe
 * @returns {'unlocked'|'locked'|'stale'|'unknown'} Lock state
 */
export const clone_lock_status = ( clone_path, {
    clones_dir = dirname( resolve( clone_path ) ),
    is_process_alive = process_is_alive,
} = {} ) => {

    const clone_root = canonical_target_path( clones_dir )
    const target = canonical_target_path( clone_path )
    if( dirname( target ) !== clone_root ) return `unknown`

    const paths = clone_state_paths( clone_root )
    const lock_path = join( paths.locks, lock_name_for( target ) )
    const entry = path_entry( lock_path )
    if( !entry ) return `unlocked`
    if( entry.isSymbolicLink() || !entry.isFile() ) return `unknown`

    const owner = read_json( lock_path )
    if( owner?.magic !== CLONE_STATE_MAGIC || owner?.version !== CLONE_STATE_VERSION ) return `unknown`
    if( owner.clone_path !== target || owner.hostname !== hostname() ) return `unknown`

    if( owner.boot_id && get_boot_id() && owner.boot_id !== get_boot_id() ) return `stale`
    return is_process_alive( owner.pid ) ? `locked` : `stale`

}

const clone_is_locked = ( clone_path, paths ) => path_exists(
    join( paths.locks, lock_name_for( clone_path ) )
)

/**
 * Remove abandoned clone partials only when their Babysit ownership sidecar is
 * valid and old enough. Unknown entries are left untouched.
 *
 * @param {Object} [options]
 * @param {string} [options.clones_dir] - Clone root
 * @param {number} [options.max_age_ms] - Minimum partial age
 * @param {number} [options.now] - Current epoch milliseconds
 * @returns {string[]} Removed partial paths
 */
export const sweep_stale_clone_partials = ( {
    clones_dir = CLONES_DIR,
    max_age_ms = DEFAULT_STALE_PARTIAL_MS,
    now = Date.now(),
} = {} ) => {

    const paths = clone_state_paths( canonical_target_path( clones_dir ) )
    const removed = []

    for( const file of readdirSync( paths.partials ) ) {
        if( !file.endsWith( `.json` ) ) continue

        const sidecar_path = join( paths.partials, file )
        const sidecar_entry = path_entry( sidecar_path )
        if( !sidecar_entry?.isFile() || sidecar_entry.isSymbolicLink() ) continue

        const marker = read_json( sidecar_path )
        if( marker?.magic !== CLONE_STATE_MAGIC || marker?.version !== CLONE_STATE_VERSION ) continue
        if( marker.kind !== `partial` || basename( marker.partial_name || `` ) !== marker.partial_name ) continue
        if( !Number.isFinite( marker.created_at_ms ) || now - marker.created_at_ms < max_age_ms ) continue

        const partial_path = join( paths.partials, marker.partial_name )
        const partial_entry = path_entry( partial_path )
        if( partial_entry && ( partial_entry.isSymbolicLink() || !partial_entry.isDirectory() ) ) continue

        const clone_path = join( paths.root, marker.clone_id || `` )
        if( !CLONE_ID_PATTERN.test( marker.clone_id || `` ) || clone_is_locked( clone_path, paths ) ) continue

        if( partial_entry ) rmSync( partial_path, { recursive: true, force: true } )
        rmSync( sidecar_path, { force: true } )
        removed.push( partial_path )
    }

    return removed

}

// Repo config never picks a program (fsmonitor, pager, attribute drivers): see host_git.js
const git_environment = args => host_git_env( { tree: args.includes( `-C` ) ? args[ args.indexOf( `-C` ) + 1 ] : null } )

const run_git = ( args, { allow_failure = false, raw = false, timeout = 30_000, env = {} } = {} ) => {

    // timeout 0 means none

    const result = spawnSync( `git`, args, {
        encoding: `utf8`,
        env: { ...git_environment( args ), ...env },
        stdio: [ `ignore`, `pipe`, `pipe` ],
        timeout,
        maxBuffer: 64 * 1024 * 1024,
    } )

    // NUL-separated listings must not be trimmed: a leading space is a filename.
    if( !result.error && result.status === 0 ) return raw ? String( result.stdout || `` ) : String( result.stdout || `` ).trim()
    if( allow_failure ) return null

    const reason = result.error?.message || String( result.stderr || result.stdout || `` ).trim()
    const error = new Error( `Git command failed: git ${ args.join( ` ` ) }${ reason ? ` (${ reason })` : `` }` )
    error.reason = reason
    throw error

}

const inspect_git_source = ( source, warn ) => {

    const dot_git = join( source, `.git` )
    const dot_git_entry = path_entry( dot_git )

    if( dot_git_entry && ( dot_git_entry.isSymbolicLink() || !dot_git_entry.isDirectory() ) ) {
        throw new Error( `Clone mode does not support Git worktrees or .git pointer files: ${ source }` )
    }

    const top_level = run_git( [ `-C`, source, `rev-parse`, `--show-toplevel` ], {
        allow_failure: !dot_git_entry,
    } )

    if( !top_level ) return { kind: `none`, root: null }

    const repository_root = realpathSync( top_level )
    if( repository_root !== source ) {
        if( dot_git_entry ) {
            throw new Error( `Clone mode does not support a root .git directory configured for another worktree: ${ source }` )
        }

        warn( `Source is inside Git repository ${ repository_root } but is not its root; cloning it as a plain folder.` )
        return { kind: `subdirectory`, root: repository_root }
    }

    if( !dot_git_entry ) {
        throw new Error( `Clone mode requires a standalone .git directory at the repository root: ${ source }` )
    }

    const git_dir = realpathSync( run_git( [ `-C`, source, `rev-parse`, `--absolute-git-dir` ] ) )
    const common_dir_value = run_git( [ `-C`, source, `rev-parse`, `--git-common-dir` ] )
    const common_dir_path = isAbsolute( common_dir_value )
        ? common_dir_value
        : resolve( source, common_dir_value )
    const common_dir = realpathSync( common_dir_path )

    if( !is_same_or_descendant( dot_git, git_dir ) || !is_same_or_descendant( dot_git, common_dir ) ) {
        throw new Error( `Clone mode does not support repositories with Git metadata outside ${ dot_git }` )
    }

    return { kind: `root`, root: repository_root }

}

// Resolve metadata before copying: an absolute path is safe only when its
// real target will be copied too. Symlinked metadata cannot be relocated safely.
const contained_git_path = ( source, path ) => {

    if( !is_same_or_descendant( source, path ) ) {
        throw new Error( `Nested Git metadata resolves outside the clone source: ${ path }` )
    }
    const target = realpathSync( path )
    if( target !== path || !is_same_or_descendant( source, target ) ) {
        throw new Error( `Nested Git metadata uses an unsafe symlink: ${ path }` )
    }
    return target

}

// Agents inside Babysit's container write /workspace paths into linked Git
// metadata. Translate only that known mount, never arbitrary foreign prefixes.
const source_git_path = ( source, base, pointer ) => {

    const path = resolve( base, pointer )
    if( is_same_or_descendant( source, path ) ) return path
    if( isAbsolute( pointer ) && is_same_or_descendant( `/workspace`, path ) ) {
        return join( source, relative( `/workspace`, path ) )
    }
    return path

}

const nested_git_pointer = ( path, source, require_relative = false ) => {

    const raw = readFileSync( path, `utf8` ).trim()
    const match = raw.match( /^gitdir:\s*(.+)$/i )
    if( !match ) throw new Error( `Invalid nested .git pointer: ${ path }` )

    const pointer = match[1].trim()
    if( require_relative && isAbsolute( pointer ) ) {
        throw new Error( `Clone source changed while copying; nested Git pointer is still absolute: ${ path }` )
    }
    return contained_git_path( source, source_git_path( source, dirname( path ), pointer ) )

}

const validate_git_worktree_config = ( source, git_dir ) => {

    // Submodule core.worktree is normally relative to its metadata. Keep
    // that supported layout, but reject overrides pointing elsewhere.
    for( const filename of [ `config`, `config.worktree` ] ) {
        const config = join( git_dir, filename )
        if( !path_exists( config ) ) continue
        contained_git_path( source, config )
        const worktree = run_git( [ `config`, `--file`, config, `--get`, `core.worktree` ], { allow_failure: true } )
        if( !worktree ) continue
        contained_git_path( source, resolve( git_dir, worktree ) )
        if( isAbsolute( worktree ) ) throw new Error( `Nested Git core.worktree must be relative: ${ config }` )
    }

}

// Prepare only metadata edits. Source files are never rewritten, and every
// write is checked again against the copied tree before it is applied.
const git_relocation_plan = ( source, git_entries ) => {

    const writes = new Map()
    const removals = []
    const git_dirs = new Set()
    const relative_link = ( file, target, prefix = `` ) => {
        writes.set( file, { content: `${ prefix }${ relative( dirname( file ), target ) }\n` } )
    }

    for( const path of git_entries ) {
        const git_dir = lstatSync( path ).isDirectory() ? path : nested_git_pointer( path, source )
        git_dirs.add( git_dir )
        if( path !== git_dir ) relative_link( path, git_dir, `gitdir: ` )

        const commondir = join( git_dir, `commondir` )
        if( path_exists( commondir ) ) {
            contained_git_path( source, commondir )
            const common = contained_git_path( source, source_git_path( source, git_dir, readFileSync( commondir, `utf8` ).trim() ) )
            git_dirs.add( common )
            relative_link( commondir, common )
        }

        validate_git_worktree_config( source, git_dir )
    }

    for( const git_dir of git_dirs ) {
        const worktrees = join( git_dir, `worktrees` )
        if( !path_exists( worktrees ) ) continue
        contained_git_path( source, worktrees )
        for( const name of readdirSync( worktrees ) ) {
            const registration = contained_git_path( source, join( worktrees, name ) )
            const backlink = join( registration, `gitdir` )
            if( !path_exists( backlink ) && !git_dirs.has( registration ) ) {
                removals.push( registration )
                continue
            }
            contained_git_path( source, backlink )
            const pointer = readFileSync( backlink, `utf8` ).trim()
            const target = source_git_path( source, registration, pointer )

            // Registrations for checkouts outside the copied tree belong only
            // to the original repository, including stale registrations.
            if( !is_same_or_descendant( source, target ) || !path_exists( target ) ) {
                if( git_dirs.has( registration ) ) {
                    throw new Error( `Nested Git worktree backlink resolves outside the clone source: ${ backlink }` )
                }
                removals.push( registration )
                continue
            }
            contained_git_path( source, target )
            if( nested_git_pointer( target, source ) !== registration ) {
                throw new Error( `Nested Git worktree backlink does not match its pointer: ${ backlink }` )
            }
            // Modern Git's already-relative backlinks survive both the
            // atomic rename and container mounts without a protective lock.
            if( !isAbsolute( pointer ) ) {
                relative_link( backlink, target )
                continue
            }
            writes.set( backlink, { target } )
            const locked = join( registration, `locked` )
            if( !path_exists( locked ) ) {
                // Old Git requires absolute backlinks. A container sees a
                // different mount path, so prevent prune deleting its metadata.
                writes.set( locked, { content: `Babysit clone may be mounted at a different path\n` } )
            }
        }
    }

    return { writes, removals }

}

const relocate_git_metadata = ( source, partial, destination, { writes, removals } ) => {

    const copied_path = path => join( partial, relative( source, path ) )
    for( const path of removals ) {
        rmSync( contained_git_path( partial, copied_path( path ) ), { recursive: true } )
    }
    for( const [ path, { content, target } ] of writes ) {
        const copied = copied_path( path )
        contained_git_path( partial, dirname( copied ) )
        if( path_exists( copied ) ) contained_git_path( partial, copied )
        writeFileSync( copied, target ? `${ join( destination, relative( source, target ) ) }\n` : content )
    }

}

// `**/` spans zero or more directories; a bare `**` spans anything.
const glob_to_regex_source = glob => glob
    .split( /(\*\*\/|\*\*)/ )
    .map( part => part === `**/`
        ? `(?:.*/)?`
        : part === `**`
            ? `.*`
            : part.replace( /[.+^${}()|[\]\\]/g, `\\$&` ).replace( /\*/g, `[^/]*` ).replace( /\?/g, `[^/]` ) )
    .join( `` )

/**
 * Build a gitignore-style matcher for clone path lists.
 * A pattern without a slash matches any path segment; one with a slash is
 * anchored at the root and also matches everything beneath a matched directory.
 * `*` and `?` stay within a segment, `**` crosses segments.
 * @param {string[]} patterns - Patterns to match
 * @returns {Function} relative_path => boolean
 */
export const clone_path_matcher = ( patterns = [] ) => {

    const segment_rules = []
    const anchored_rules = []

    for( const raw of patterns ) {
        const pattern = String( raw ).trim().replace( /\/+$/, `` )
        if( !pattern ) continue
        if( pattern.includes( `/` ) ) {
            anchored_rules.push( new RegExp( `^${ glob_to_regex_source( pattern.replace( /^\/+/, `` ) ) }(?:/|$)` ) )
        } else {
            segment_rules.push( new RegExp( `^${ glob_to_regex_source( pattern ) }$` ) )
        }
    }

    return relative_path => {
        const path = String( relative_path ).split( sep ).join( `/` )
        return anchored_rules.some( rule => rule.test( path ) )
            || path.split( `/` ).some( segment => segment_rules.some( rule => rule.test( segment ) ) )
    }

}

// Owner permission bits the current user is missing to copy an entry.
// A directory needs read and search (x): `drw-------` lists its names, but
// every stat inside it fails with EACCES.
const missing_owner_bits = ( entry, directory ) => [
    entry.mode & 0o400 ? `` : `r`,
    directory && !( entry.mode & 0o100 ) ? `x` : ``,
].join( `` )

const MY_UID = typeof process.getuid === `function` ? process.getuid() : null

// Record why the current user cannot copy this entry, or null when it can.
const access_problem = ( path, entry ) => {

    const directory = entry.isDirectory()
    // Fast-path: when owned by the current non-root user and owner r/rx bits are
    // set, skip the redundant `access(2)` syscall (saves thousands of syscalls per clone).
    if( MY_UID !== null && MY_UID !== 0 && entry.uid === MY_UID ) {
        const needed = directory ? 0o500 : 0o400
        if( ( entry.mode & needed ) === needed ) return null
    }
    try {
        accessSync( path, directory ? constants.R_OK | constants.X_OK : constants.R_OK )
        return null
    } catch ( error ) {
        if( error.code !== `EACCES` ) throw error
    }

    const owned = MY_UID !== null && entry.uid === MY_UID
    const bits = owned ? missing_owner_bits( entry, directory ) : ``
    return { path, directory, mode: entry.mode & 0o777, uid: entry.uid, dev: entry.dev, ino: entry.ino, bits }

}

// Unreadable entries are collected, not fatal, so one report covers them all.
// Excluded entries are neither audited nor copied.
const walk_source_tree = ( source, directory, blocked, git_entries, excluded = () => false ) => {

    for( const name of readdirSync( directory ) ) {
        const path = join( directory, name )
        if( excluded( relative( source, path ) ) ) continue
        const entry = lstatSync( path )

        if( entry.isSymbolicLink() ) {
            if( name === `.git` ) throw new Error( `Nested .git symlinks are not safe to clone: ${ path }` )
            continue
        }

        if( entry.isDirectory() ) {
            const problem = access_problem( path, entry )
            if( problem ) blocked.push( problem )
            else {
                if( name === `.git` ) git_entries.push( path )
                walk_source_tree( source, path, blocked, git_entries, excluded )
            }
            continue
        }

        if( entry.isFile() ) {
            const problem = access_problem( path, entry )
            if( problem ) blocked.push( problem )
            else if( name === `.git` && directory !== source ) git_entries.push( path )
            continue
        }

        const kind = entry.isSocket()
            ? `socket`
            : entry.isFIFO()
                ? `FIFO`
                : `special file`
        throw new Error( `Clone source contains an unsupported ${ kind }: ${ path }` )
    }

}

const audit_source_tree = ( source, excluded ) => {

    const problem = access_problem( source, lstatSync( source ) )
    const blocked = problem ? [ problem ] : []
    const git_entries = []
    if( !problem ) walk_source_tree( source, source, blocked, git_entries, excluded )
    if( !blocked.length ) return git_relocation_plan( source, git_entries )

    throw Object.assign( new Error( `Clone source has ${ blocked.length } path(s) the current user cannot read.` ), {
        code: `CLONE_SOURCE_UNREADABLE`,
        source,
        entries: blocked,
        fixable: blocked.every( item => item.bits ),
    } )

}

// Fast post-copy scan for `.git` directories/pointers using `withFileTypes` so
// regular files need zero `lstatSync`/`accessSync` calls and `.git` internals aren't walked.
const find_copied_git_entries = ( root, directory, git_entries ) => {

    let entries
    try {
        entries = readdirSync( directory, { withFileTypes: true } )
    } catch ( error ) {
        if( error.code === `EACCES` ) {
            throw new Error( `Clone source changed while copying; copied metadata cannot be fully checked` )
        }
        throw error
    }

    for( const dirent of entries ) {
        const { name } = dirent
        const path = join( directory, name )

        if( dirent.isSymbolicLink() ) {
            if( name === `.git` ) throw new Error( `Nested .git symlinks are not safe to clone: ${ path }` )
            continue
        }

        if( dirent.isDirectory() ) {
            if( name === `.git` ) {
                git_entries.push( path )
                // Nested repos/worktrees never live inside `.git/` internals
                continue
            }
            find_copied_git_entries( root, path, git_entries )
            continue
        }

        if( dirent.isFile() ) {
            if( name === `.git` && directory !== root ) git_entries.push( path )
            continue
        }

        if( dirent.isSocket() || dirent.isFIFO() || dirent.isBlockDevice() || dirent.isCharacterDevice() ) {
            const kind = dirent.isSocket() ? `socket` : dirent.isFIFO() ? `FIFO` : `special file`
            throw new Error( `Clone source contains an unsupported ${ kind }: ${ path }` )
        }

        // Fallback for filesystems returning DT_UNKNOWN (NFS, older XFS, some FUSE mounts)
        const stat = lstatSync( path )
        if( stat.isSymbolicLink() ) {
            if( name === `.git` ) throw new Error( `Nested .git symlinks are not safe to clone: ${ path }` )
        } else if( stat.isDirectory() ) {
            if( name === `.git` ) git_entries.push( path )
            else find_copied_git_entries( root, path, git_entries )
        } else if( stat.isFile() ) {
            if( name === `.git` && directory !== root ) git_entries.push( path )
        } else {
            const kind = stat.isSocket() ? `socket` : stat.isFIFO() ? `FIFO` : `special file`
            throw new Error( `Clone source contains an unsupported ${ kind }: ${ path }` )
        }
    }

}

// The source may be live while cpSync runs. Recheck the finished snapshot so
// a newly created worktree cannot retain an unplanned link to source metadata.
const verify_copied_git_metadata = ( workspace, destination ) => {

    const git_entries = []
    find_copied_git_entries( workspace, workspace, git_entries )
    const git_dirs = new Set()
    for( const path of git_entries ) {
        const git_dir = lstatSync( path ).isDirectory()
            ? path
            : nested_git_pointer( path, workspace, true )
        git_dirs.add( git_dir )
        validate_git_worktree_config( workspace, git_dir )
        const commondir = join( git_dir, `commondir` )
        if( !path_exists( commondir ) ) continue
        contained_git_path( workspace, commondir )
        const pointer = readFileSync( commondir, `utf8` ).trim()
        if( isAbsolute( pointer ) ) {
            throw new Error( `Clone source changed while copying; Git commondir is still absolute: ${ commondir }` )
        }
        const common = contained_git_path( workspace, resolve( git_dir, pointer ) )
        validate_git_worktree_config( workspace, common )
        git_dirs.add( common )
    }

    for( const git_dir of git_dirs ) {
        const worktrees = join( git_dir, `worktrees` )
        if( !path_exists( worktrees ) ) continue
        contained_git_path( workspace, worktrees )
        for( const name of readdirSync( worktrees ) ) {
            const registration = contained_git_path( workspace, join( worktrees, name ) )
            const backlink = contained_git_path( workspace, join( registration, `gitdir` ) )
            const pointer = readFileSync( backlink, `utf8` ).trim()
            if( isAbsolute( pointer ) && !is_same_or_descendant( destination, pointer ) ) {
                throw new Error( `Clone source changed while copying; Git backlink was not relocated: ${ backlink }` )
            }
            const target = isAbsolute( pointer )
                ? join( workspace, relative( destination, pointer ) )
                : resolve( registration, pointer )
            contained_git_path( workspace, target )
            if( nested_git_pointer( target, workspace, true ) !== registration ) {
                throw new Error( `Copied Git worktree backlink does not match its pointer: ${ backlink }` )
            }
        }
    }

}

/**
 * Grant the owner permission bits a CLONE_SOURCE_UNREADABLE audit reported.
 * Each path must still be the same inode and non-symlink it was when audited.
 * @param {Array<{ path: string, bits: string, dev: number, ino: number }>} entries - Audited entries
 * @returns {number} Paths changed
 */
export const grant_clone_source_access = entries => {

    let changed = 0
    for( const { path, bits, dev, ino } of entries ) {
        if( !bits ) throw new Error( `No owner permission fix applies to ${ path }` )
        const current = lstatSync( path )
        if( current.isSymbolicLink() || current.dev !== dev || current.ino !== ino || current.uid !== process.getuid?.() ) {
            throw new Error( `Clone source changed since it was checked: ${ path }` )
        }
        const add = ( bits.includes( `r` ) ? 0o400 : 0 ) | ( bits.includes( `x` ) ? 0o100 : 0 )
        chmodSync( path, current.mode & 0o7777 | add )
        changed++
    }
    return changed

}

/**
 * Turn a display name and clone id into a portable Git branch name.
 * @param {string|false|null} name - Optional session display name
 * @param {string} clone_id - Babysit clone id
 * @returns {string} Validated `babysit/...` branch name
 */
export const clone_branch_name = ( name, clone_id ) => {

    assert_clone_id( clone_id )

    const slug = value => String( value || `` )
        .normalize( `NFKD` )
        .replace( /[^a-zA-Z0-9_]+/g, `-` )
        .replace( /^-+|-+$/g, `` )

    const name_segment = slug( name ).slice( 0, 80 )
    const id_segment = slug( clone_id )
    const branch = `babysit/${ name_segment ? `${ name_segment }-` : `` }${ id_segment }`

    run_git( [ `check-ref-format`, `--branch`, branch ] )
    return branch

}

const create_clone_branch = ( workspace, branch, hooks_path, { keep_checkout_warning = null } = {} ) => {

    const git_prefix = [ `-c`, `core.hooksPath=${ hooks_path }`, `-C`, workspace ]
    const has_head = run_git( [ ...git_prefix, `rev-parse`, `--verify`, `HEAD` ], {
        allow_failure: true,
    } ) !== null

    if( !has_head ) return run_git( [ ...git_prefix, `symbolic-ref`, `HEAD`, `refs/heads/${ branch }` ] )

    // A snapshot copied mid-merge or mid-rebase cannot switch branches. Keep
    // the in-progress checkout and only create the branch at its HEAD.
    const switched = run_git( [ ...git_prefix, `switch`, `-c`, branch ], { allow_failure: Boolean( keep_checkout_warning ) } )
    if( switched !== null ) return

    run_git( [ ...git_prefix, `branch`, branch ] )
    keep_checkout_warning( `Clone keeps the in-progress Git operation checked out; branch ${ branch } was created at HEAD without switching.` )

}

// Merge, rebase, cherry-pick, and revert state lives only in .git, which
// git mode never copies. Snapshots of such trees fall back to copy mode.
const IN_PROGRESS_GIT_STATE = [ `MERGE_HEAD`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`, `rebase-merge`, `rebase-apply` ]
const git_operation_in_progress = source => IN_PROGRESS_GIT_STATE.some( name => path_exists( join( source, `.git`, name ) ) )

// ─── Source pull ────────────────────────────────────────────────────────────
// Agents in a session's container can write the source's .git/config, and the
// pull runs on the host. So that config never chooses a program to run here:
// - the network fetch happens in a throwaway bare repo that reads only the
//   host's own git config (env, global, system) and borrows the source's objects
// - ancestry is settled there, so unrelated history never enters the source
// - the source imports the result over the local file protocol only
// - the fast-forward is plumbing (compare-and-swap ref, then read-tree): no
//   hooks, gc, signature checks or merge config; repos whose checkout could run
//   a filter (LFS, git-crypt, any repo-defined driver) skip the update
// The only thing taken from the repo's ssh command is its identity file paths.
// A GitHub remote that refuses (an ssh remote on a host without a key) is asked
// again over https with the host's own GitHub login, sent to github.com only.

const PULL_FETCH_TIMEOUT_MS = 30_000
const PULL_LOCK_WAIT_MS = 15_000

const shell_quote = value => `'${ value.replaceAll( `'`, `'\\''` ) }'`

// Credentials never reach a warning: URL userinfo (up to its last @) and query strings
export const redact_git_output = text => String( text )
    .replace( /([a-z][\w+.-]*:\/\/)[^/\s]*@/gi, `$1***@` )
    .replace( /(\b[a-z][\w+.-]*:\/\/[^\s'"?]*)\?[^\s'"]*/gi, `$1?***` )

// `ssh -i /workspace/.ssh_key` (or `-o IdentityFile=`), written in a container:
// keep the key paths (container paths map to the source), drop the command.
const repo_identity_files = source => {

    const command = run_git( [ `-C`, source, `config`, `--local`, `--get`, `core.sshCommand` ], { allow_failure: true } ) || ``

    // Shell words: quotes may sit mid-word (-i"/a b"), backslash escapes a character
    const words = []
    for( const [ word ] of command.matchAll( /(?:[^\s'"\\]+|'[^']*'|"(?:[^"\\]|\\.)*"|\\.)+/g ) ) {
        words.push( word.replace( /'([^']*)'|"((?:[^"\\]|\\.)*)"|\\(.)/g, ( _, single, double, escaped ) => single ?? double?.replace( /\\(.)/g, `$1` ) ?? escaped ) )
    }

    const named = words.flatMap( ( word, index ) => {
        const next = words[ index + 1 ]
        if( word === `-i` ) return next ? [ next ] : []
        if( /^-i./.test( word ) ) return [ word.slice( 2 ) ]
        const option = word === `-o` ? next : word.startsWith( `-o` ) ? word.slice( 2 ) : null
        const identity = option?.match( /^IdentityFile[=\s]\s*(.+)$/i )
        return identity ? [ identity[1] ] : []
    } )

    const host_path = path => {
        if( path.startsWith( `~/` ) ) return join( homedir(), path.slice( 2 ) )
        const container_path = !is_same_or_descendant( source, path ) && is_same_or_descendant( `/workspace`, path )
        return container_path ? join( source, relative( `/workspace`, path ) ) : resolve( source, path )
    }

    return named.map( host_path ).filter( path => {
        try {
            return statSync( path ).isFile()
        } catch {
            return false
        }
    } )

}

// Network git never prompts: no terminal, askpass, GUI helper, ssh passphrase,
// or lingering ssh master holding our pipes. The host's own ssh choice (env or
// its global config) is kept as is.
const pull_transport_env = source => {

    const env = {
        GIT_TERMINAL_PROMPT: `0`,
        GIT_ASKPASS: ``,
        SSH_ASKPASS: ``,
        SSH_ASKPASS_REQUIRE: `never`,
        GCM_INTERACTIVE: `never`,
        GIT_ALLOW_PROTOCOL: `https:http:ssh:git:file`,
    }

    // Two addresses may each take the full connect time: that still leaves room before
    // the fetch's own timeout, which would rule out https
    const options = `-o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=10 -o ServerAliveCountMax=2 -o ControlMaster=no`
    const openssh = command => /^\s*(\S*\/)?ssh(\s|$)/.test( command )

    // Git's order: GIT_SSH_COMMAND, core.sshCommand (host scopes only here), GIT_SSH.
    // A host OpenSSH command gets the options appended; ssh keeps its own earlier choices.
    const host_command = process.env.GIT_SSH_COMMAND
        || run_git( [ `config`, `--global`, `--get`, `core.sshCommand` ], { allow_failure: true } )
        || run_git( [ `config`, `--system`, `--get`, `core.sshCommand` ], { allow_failure: true } )
    if( host_command ) {
        if( openssh( host_command ) ) env.GIT_SSH_COMMAND = `${ host_command } ${ options }`
        return env
    }
    if( process.env.GIT_SSH ) {
        if( basename( process.env.GIT_SSH ) === `ssh` ) env.GIT_SSH_COMMAND = `${ shell_quote( process.env.GIT_SSH ) } ${ options }`
        return env
    }

    env.GIT_SSH_COMMAND = [ `ssh ${ options }`, ...repo_identity_files( source ).map( path => `-i ${ shell_quote( path ) }` ) ].join( ` ` )

    return env

}

// Short reason for a warning: what failed, never a credential. ssh banners
// (`@@@@`, `Warning: Identity file ...`) come before the line that matters.
export const git_reason = error => {

    if( error.reason?.includes( `ETIMEDOUT` ) ) return `timed out`

    const lines = String( error.reason || `` ).split( `\n` ).map( line => line.trim() ).filter( line => /[a-z]/i.test( line ) )
    const at = lines.findIndex( line => !/^warning:/i.test( line ) && /^(fatal|error):|denied|refused|timed out|could not|unable|not found|failed|verification/i.test( line ) )
    const fallback = lines.find( line => !/^warning:/i.test( line ) ) || lines[0] || `git failed`
    // "would be overwritten by merge:" names its files on the next line
    const reason = at < 0 ? fallback : lines[ at ].endsWith( `:` ) && lines[ at + 1 ] ? `${ lines[ at ] } ${ lines[ at + 1 ] }` : lines[ at ]

    return redact_git_output( reason ).slice( 0, 300 )

}

// Only an explicit path is resolved against the source; anything else
// (scp-like, URLs, insteadOf aliases such as gh/repo) goes to git untouched
const remote_fetch_url = ( source, url ) => {
    const scheme = /^[a-z][\w+.-]*:\/\//i.test( url ) || /^[^/]*:/.test( url )
    const local = !scheme && !isAbsolute( url ) && ( /^\.\.?[\\/]/.test( url ) || path_exists( resolve( source, url ) ) )
    return local ? resolve( source, url ) : url
}

// The same login the web's pull request list uses (github_token), read synchronously
const host_github_token = () => {
    if( process.env.GH_TOKEN || process.env.GITHUB_TOKEN ) return process.env.GH_TOKEN || process.env.GITHUB_TOKEN
    const { status, stdout } = spawnSync( `gh`, [ `auth`, `token`, `--hostname`, `github.com` ], { encoding: `utf8`, env: process.env, stdio: [ `ignore`, `pipe`, `ignore` ], timeout: 5_000 } )
    return status === 0 ? stdout.trim() : null
}

// Git asks this for a password; the token stays in the environment, never in argv
const TOKEN_HELPER = `!f() { test "$1" = get && echo username=x-access-token && echo "password=$BABYSIT_GITHUB_TOKEN"; }; f`

/**
 * Run one network git command against a remote: as the remote is set up, else
 * (GitHub only) over https with the host's login.
 * @param {string} source - Repository root
 * @param {string} url - Remote url from its config
 * @param {Function} run - Receives `( url, config_args, env )`
 * @param {Object} memory - Kept between calls: a remote that needed https is asked that way at once
 * @returns {*} What `run` returned
 */
const with_remote = ( source, url, run, memory ) => {

    if( memory.https ) return memory.https( run )
    const env = pull_transport_env( source )

    try {
        return run( remote_fetch_url( source, url ), [], env )
    } catch ( error ) {

        // Slow, not refused: https would start the same download over
        if( error.reason?.includes( `ETIMEDOUT` ) ) throw error

        const slug = slug_of_remote( url )
        const token = slug && host_github_token()
        if( slug && !token ) throw Object.assign( error, { reason: `${ git_reason( error ) }; no GitHub login to try https with (gh auth login, or GH_TOKEN in ~/.babysitrc)` } )
        if( !token ) throw error

        // The empty helper drops the host's own ones, which just had their chance; insteadOf
        // itself outranks a host rule that would turn this back into ssh
        const address = `https://github.com/${ slug }.git`
        const config = [
            `credential.https://github.com.helper=`, `credential.https://github.com.helper=${ TOKEN_HELPER }`, `url.${ address }.insteadOf=${ address }`,
        ].flatMap( entry => [ `-c`, entry ] )
        const over_https = attempt => attempt( address, config, { ...env, GIT_ALLOW_PROTOCOL: `https`, BABYSIT_GITHUB_TOKEN: token } )

        try {
            const answer = over_https( run )
            memory.https = over_https
            return answer
        } catch ( https_error ) {
            throw Object.assign( error, { reason: `${ git_reason( error ) }; over https: ${ git_reason( https_error ) }` } )
        }

    }

}

// Repo config never picks a program: no hooks, fsmonitor or gc
const quiet_config = hooks_path => [ `-c`, `core.hooksPath=${ hooks_path }`, `-c`, `core.fsmonitor=false`, `-c`, `gc.auto=0`, `-c`, `maintenance.auto=false` ]

// Git on the source: quiet, and local files only
const source_git = ( source, hooks_path ) => ( args, options = {} ) => run_git( [ `-C`, source, ...quiet_config( hooks_path ), ...args ], {
    ...options, env: { GIT_ALLOW_PROTOCOL: `file`, ...options.env },
} )

// Git fetches from a remote's first URL
const remote_url = ( git, remote ) => git( [ `config`, `--get-all`, `remote.${ remote }.url` ], { allow_failure: true } )?.split( `\n` )[0]

// Why the scratch repo can't borrow this repository's objects, or null
const borrow_problem = ( git, source ) => {
    if( path_exists( join( source, `.git`, `objects`, `info`, `alternates` ) ) ) return `the repository borrows objects through alternates`
    if( path_exists( join( source, `.git`, `shallow` ) ) ) return `the repository is shallow`
    const lazy = git( [ `config`, `--get-regexp`, `^(extensions\\.partialclone|remote\\..*\\.promisor)$` ], { allow_failure: true } )
    return lazy ? `partial clones fetch lazily during checkout` : null
}

/**
 * A throwaway bare repo that reads only the host's git config and sees the
 * source's objects, so a fetch downloads just what is new.
 * @returns {{ dir: string, git: Function, fetch: Function, remove: Function }} `fetch( url, ref )` returns the commit
 */
const open_scratch = ( source, { git: in_source, hooks_path, timeout } ) => {

    const dir = mkdtempSync( join( tmpdir(), `babysit-pull-` ) )
    const git = ( args, options ) => run_git( [ `--git-dir=${ dir }`, ...quiet_config( hooks_path ), ...args ], options )
    const remove = () => rmSync( dir, { recursive: true, force: true } )

    try {
        const format = in_source( [ `rev-parse`, `--show-object-format` ], { allow_failure: true } ) || `sha1`
        run_git( [ `init`, `-q`, `--bare`, ...format === `sha1` ? [] : [ `--object-format=${ format }` ], dir ] )
        writeFileSync( join( dir, `objects`, `info`, `alternates` ), `${ join( source, `.git`, `objects` ) }\n` )
    } catch ( error ) {
        remove()
        throw error
    }

    const memory = {}
    const network = ( url, args ) => with_remote( source, url, ( address, config, env ) => git( [
        `-c`, `http.lowSpeedLimit=1000`, `-c`, `http.lowSpeedTime=15`, `-c`, `credential.interactive=false`, ...config, ...args( address ),
    ], { timeout, env } ), memory )

    const fetched = () => git( [ `rev-parse`, `--verify`, `refs/upstream^{commit}` ] )
    const fetch = ( url, ref ) => {
        network( url, address => [ `fetch`, `--quiet`, `--no-tags`, `--no-write-fetch-head`, `--no-recurse-submodules`, `--`, address, `+${ ref }:refs/upstream` ] )
        return fetched()
    }

    return { dir, git, network, fetch, fetched, remove }

}

const declares_filters = text => /(^|\s)filter=/m.test( text )

// Could checking out `upstream` run a filter program? Then the update is skipped.
// Fails closed: anything that can't be read or listed counts as a filter.
const checkout_may_filter = ( git, source, upstream ) => {

    // Filter drivers or attribute sources in the repo's own config are never trusted
    if( git( [ `config`, `--local`, `--list` ], { allow_failure: true } ) === null ) return true
    if( git( [ `config`, `--local`, `--includes`, `--get-regexp`, `^(filter\\.|core\\.attributesfile$|attr\\.tree$)` ], { allow_failure: true } ) ) return true

    // Regular files only: a FIFO would block the read forever
    const read = path => {
        const entry = path_entry( path )
        if( !entry ) return ``
        if( !entry.isFile() ) return `filter=`
        try {
            return readFileSync( path, `utf8` )
        } catch {
            return `filter=`
        }
    }

    const attributes_file = git( [ `config`, `--path`, `--get`, `core.attributesFile` ], { allow_failure: true } )
    const local = [ attributes_file, join( source, `.git`, `info`, `attributes` ) ].filter( Boolean ).map( read )

    // Every .gitattributes, nested ones too: tracked and untracked here, and upstream's
    const list = args => git( args, { allow_failure: true, raw: true } )?.split( `\0` ).filter( Boolean ) ?? null
    const worktree = list( [ `ls-files`, `-z`, `--cached`, `--others`, `--exclude-standard`, `--`, `:(glob)**/.gitattributes` ] )
    const incoming = list( [ `ls-tree`, `-r`, `-z`, `--name-only`, upstream ] )?.filter( path => basename( path ) === `.gitattributes` )
    if( !worktree || !incoming ) return true

    return [
        ...local,
        ...worktree.map( path => read( join( source, path ) ) ),
        ...incoming.map( path => git( [ `cat-file`, `blob`, `${ upstream }:${ path }` ], { allow_failure: true } ) ?? `filter=` ),
    ].some( declares_filters )

}

/**
 * Hold the per-source pull lock, waiting briefly for another clone that is
 * updating or copying the same repository. Returns its release, or null when
 * the lock stayed busy.
 */
export const try_source_pull_lock = ( lock_root, source, { wait_ms = PULL_LOCK_WAIT_MS } = {} ) => {

    const key = `pull-${ createHash( `sha256` ).update( source ).digest( `hex` ).slice( 0, 16 ) }`
    const deadline = Date.now() + wait_ms

    while( true ) {
        try {
            return acquire_clone_lock( join( lock_root, key ), { clones_dir: lock_root } )
        } catch ( error ) {
            if( error.code !== `BABYSIT_CLONE_LOCKED` ) throw error
            if( Date.now() >= deadline ) return null
            Atomics.wait( new Int32Array( new SharedArrayBuffer( 4 ) ), 0, 0, 250 )
        }
    }

}

/**
 * Fast-forward the source's checked-out branch from its upstream, so the clone
 * branches from fresh history. Best effort: every refusal throws
 * CLONE_PULL_FAILED (`reason` says why) with the checkout untouched, and the
 * caller clones from local history with a warning. The caller holds try_source_pull_lock.
 *
 * @param {string} source - Repository root
 * @param {Object} options
 * @param {string} options.hooks_path - Empty hooks directory
 * @param {number} [options.timeout] - Network fetch timeout in milliseconds
 * @param {Object|null} [options.target] - `{ branch, remote, merge, scratch }` to update instead,
 *   from what `scratch` already fetched. When it is not checked out only its ref moves; files stay as they are
 * @returns {string|null} Fast-forward summary, or null when nothing moved
 */
export const pull_source_branch = ( source, { hooks_path, timeout = PULL_FETCH_TIMEOUT_MS, target = null } ) => {

    const git = source_git( source, hooks_path )

    const current_branch = () => git( [ `symbolic-ref`, `--quiet`, `--short`, `HEAD` ], { allow_failure: true } )
    const checked_out = current_branch()
    const branch = target?.branch || checked_out
    const in_place = branch === checked_out
    const config = key => branch && git( [ `config`, `--get`, `branch.${ branch }.${ key }` ], { allow_failure: true } )

    // Pushed without -u, a branch has no upstream: origin's branch of that name then, if there is one
    const guessed = !target && branch && !config( `remote` ) && Boolean( remote_url( git, `origin` ) )
    const { remote, merge } = target || ( guessed ? { remote: `origin`, merge: `refs/heads/${ branch }` } : { remote: config( `remote` ), merge: config( `merge` ) } )

    const abort = reason => {
        const error = new Error( `Could not update ${ branch || `HEAD` } from ${ remote || `its remote` } (${ reason }); cloning from local history instead. Your checkout was not changed.` )
        error.code = `CLONE_PULL_FAILED`
        error.reason = reason
        throw error
    }

    // A rebase detaches HEAD; never clone past any half-done operation silently
    if( git_operation_in_progress( source ) ) abort( `a merge, rebase, cherry-pick or revert is in progress` )

    // Detached, unborn, untracked, or tracking a local branch (remote ".")
    const branch_ref = `refs/heads/${ branch }`
    const branch_commit = () => branch && git( [ `rev-parse`, `--verify`, `--quiet`, branch_ref ], { allow_failure: true } )
    const head = branch_commit()
    if( !head || !remote || !merge || remote === `.` ) return null

    if( !/^refs\/[^\s:]+$/.test( merge ) ) abort( `unsupported upstream ${ merge }` )
    const borrow = borrow_problem( git, source )
    if( borrow ) abort( borrow )

    const url = remote_url( git, remote )
    if( !url ) abort( `${ remote } has no URL` )

    // Only when this branch tracks what is fetched here (it may track a second remote instead)
    const tracks = config( `remote` ) === remote && config( `merge` ) === merge
    const tracking = tracks && git( [ `for-each-ref`, `--format=%(upstream)`, branch_ref ], { allow_failure: true } ) || ``
    const tracking_before = tracking.startsWith( `refs/remotes/` ) && git( [ `rev-parse`, `--verify`, `--quiet`, tracking ], { allow_failure: true } ) || ``

    log.info( `Updating ${ branch } from ${ remote }...` )

    const scratch_ref = `refs/babysit/pull/${ randomUUID() }`
    let scratch = null
    try {

        // Network fetch with only the host's config, into a repo that sees the source's objects
        let upstream
        try {
            scratch = target?.scratch || open_scratch( source, { git, hooks_path, timeout } )
            upstream = target ? scratch.fetched() : scratch.fetch( url, merge )
        } catch ( error ) {
            // Never pushed: nothing to be behind of
            if( guessed && /couldn't find remote ref/i.test( error.reason ) ) return null
            abort( `fetch failed: ${ git_reason( error ) }` )
        }

        // Settle ancestry before importing anything, so unrelated history never enters the source
        const scratch_ancestor = ( ancestor, commit ) => scratch.git( [ `merge-base`, `--is-ancestor`, ancestor, commit ], { allow_failure: true } ) !== null
        if( upstream === head || scratch_ancestor( upstream, head ) ) return null
        if( !scratch_ancestor( head, upstream ) ) abort( `local and remote history diverged` )

        try {
            git( [
                `-c`, `core.alternateRefsCommand=true`,
                `fetch`, `--quiet`, `--no-tags`, `--no-write-fetch-head`, `--no-recurse-submodules`, `--refmap=`, `--`, scratch.dir, `+refs/upstream:${ scratch_ref }`,
            ] )
        } catch ( error ) {
            abort( `import failed: ${ git_reason( error ) }` )
        }
        if( git( [ `rev-parse`, `--verify`, `--quiet`, `${ scratch_ref }^{commit}` ], { allow_failure: true } ) !== upstream ) abort( `import fetched the wrong commit` )

        if( in_place && checkout_may_filter( git, source, upstream ) ) abort( `checking it out could run attribute filters (LFS, git-crypt)` )

        // Fetching took a while: the user may have switched, committed or started an operation
        const now_at = branch_commit()
        if( current_branch() !== checked_out || git_operation_in_progress( source ) ) abort( `${ branch } changed while fetching` )
        if( now_at !== head ) {
            if( git( [ `merge-base`, `--is-ancestor`, upstream, now_at ], { allow_failure: true } ) !== null ) return null
            abort( `${ branch } changed while fetching` )
        }

        // read-tree would replace ignored files (.env) the update adds; refuse instead.
        // Paths tracked now are read-tree's own business (file<->dir swaps, case renames).
        const names = args => !in_place ? [] : ( git( args, { raw: true } ) || `` ).split( `\0` ).filter( Boolean )
        const fold = git( [ `config`, `--bool`, `core.ignoreCase` ], { allow_failure: true } ) === `true` ? path => path.toLowerCase() : path => path
        const tracked = new Set( names( [ `ls-tree`, `-r`, `-t`, `-z`, `--name-only`, head ] ).map( fold ) )
        const added = names( [ `diff-tree`, `-r`, `-z`, `--name-only`, `--no-renames`, `--diff-filter=A`, head, upstream ] )
        const in_the_way = in_place && added.find( path => {
            const parts = path.split( `/` )
            return parts.some( ( _, index ) => {
                const prefix = parts.slice( 0, index + 1 ).join( `/` )
                if( tracked.has( fold( prefix ) ) ) return false
                const entry = path_entry( join( source, prefix ) )
                return entry && ( index === parts.length - 1 || !entry.isDirectory() )
            } )
        } )
        if( in_the_way ) abort( `the update would overwrite untracked ${ in_the_way }` )

        // A file only touched since (same contents) is not a local edit: read-tree
        // goes by the index's timestamps, so bring those up to date first
        if( in_place ) git( [ `update-index`, `-q`, `--ignore-submodules`, `--refresh` ], { allow_failure: true } )

        // Moving a branch under another worktree's files would show there as a pile of edits
        const worktrees = in_place ? `` : git( [ `worktree`, `list`, `--porcelain` ], { allow_failure: true } )
        if( worktrees === null ) abort( `the repository's worktrees could not be listed` )
        if( worktrees.split( `\n` ).includes( `branch ${ branch_ref }` ) ) abort( `${ branch } is checked out in another worktree` )

        // Compare-and-swap the branch, then move index and files. read-tree keeps
        // local edits the update doesn't touch and refuses to overwrite the rest,
        // ignored files included. A refusal puts the branch back.
        try {
            git( [ `update-ref`, `-m`, `babysit: fast-forward`, branch_ref, upstream, head ] )
        } catch ( error ) {
            abort( `${ branch } moved: ${ git_reason( error ) }` )
        }
        if( in_place ) try {
            if( git( [ `symbolic-ref`, `--quiet`, `HEAD` ], { allow_failure: true } ) !== branch_ref ) throw new Error( `${ branch } is no longer checked out` )
            git( [ `-c`, `submodule.recurse=false`, `read-tree`, `-m`, `-u`, head, upstream ], { timeout: 0 } )
        } catch ( error ) {
            const restored = git( [ `update-ref`, `-m`, `babysit: undo fast-forward`, branch_ref, head, upstream ], { allow_failure: true } ) !== null
            if( !restored ) throw new Error( `Fast-forwarding ${ branch } in ${ source } stopped partway (branch at ${ upstream.slice( 0, 7 ) }, files at ${ head.slice( 0, 7 ) }); check that repository.` )
            const [ , edited ] = error.reason?.match( /Entry '(.+)' not uptodate/ ) || []
            abort( `fast-forward refused: ${ edited ? `${ edited } has uncommitted edits` : error.reason ? git_reason( error ) : error.message }` )
        }

        // Keep origin/<branch> in step unless another fetch moved it meanwhile. Cosmetic.
        if( tracking.startsWith( `refs/remotes/` ) ) git( [ `update-ref`, `-m`, `babysit: fetch`, tracking, upstream, tracking_before ], { allow_failure: true } )

        return `fast-forwarded ${ branch } ${ head.slice( 0, 7 ) }..${ upstream.slice( 0, 7 ) } from ${ remote }`

    } finally {
        git( [ `update-ref`, `-d`, scratch_ref ], { allow_failure: true } )
        if( !target ) scratch?.remove()
    }

}

/**
 * Fast-forward a repository's checked-out branch, outside of any clone: the
 * hardened pull above, with its lock and its https way around a refused ssh.
 * @param {string} source - Repository root
 * @param {Object} [options]
 * @param {string} [options.clones_dir] - Clone root (locks, empty hooks folder)
 * @returns {{ pulled: string|null, remote: boolean }} `pulled` is the fast-forward summary, null when
 *   nothing was new; `remote` is false when there is none to pull from
 * @throws {Error} When it could not be updated; `reason` says why, when git did
 */
export const pull_checkout = ( source, { clones_dir = CLONES_DIR } = {} ) => {

    const root = realpathSync( resolve( source ) )
    if( !path_entry( join( root, `.git` ) )?.isDirectory() ) throw new Error( `not a plain repository` )
    inspect_git_source( root, () => {} )

    const clone_root = canonical_target_path( clones_dir )
    const { hooks: hooks_path } = clone_state_paths( clone_root )

    // Nothing to follow is no failure for a clone, but nothing was pulled here
    const git = source_git( root, hooks_path )
    if( !git( [ `symbolic-ref`, `--quiet`, `HEAD` ], { allow_failure: true } ) ) throw new Error( `no branch is checked out` )
    if( !remote_url( git, `origin` ) && !git( [ `rev-parse`, `--abbrev-ref`, `@{upstream}` ], { allow_failure: true } ) ) return { pulled: null, remote: false }

    const release = try_source_pull_lock( clone_root, root )
    if( !release ) throw new Error( `a clone is copying this repository; try again shortly` )
    try {
        return { pulled: pull_source_branch( root, { hooks_path } ), remote: true }
    } finally {
        release()
    }

}

/**
 * How a repository's default branch (main, master, whatever `origin` calls it)
 * compares to the remote; with `pull`, fast-forward it first when that is
 * clean. Checking changes nothing in the repository.
 *
 * @param {string} source - Repository root
 * @param {Object} [options]
 * @param {boolean} [options.pull=false] - Bring it up to date
 * @param {string} [options.clones_dir] - Clone root (locks, empty hooks folder)
 * @param {number} [options.timeout] - Timeout per network call, in milliseconds
 * @returns {Object} `{ remote: false }` without an origin, else `{ remote, branch, on, ahead, behind }`:
 *   `on` is the checked-out branch (null when detached), `ahead` is null when there is no local
 *   copy of the branch. `problem` says why a pull was refused
 * @throws {Error} When the remote could not be compared; the message is safe to show
 */
export const sync_default_branch = ( source, { pull = false, clones_dir = CLONES_DIR, timeout = PULL_FETCH_TIMEOUT_MS } = {} ) => {

    const root = realpathSync( resolve( source ) )
    // Plain folders, subfolders and linked worktrees (which clones refuse too)
    if( !path_entry( join( root, `.git` ) )?.isDirectory() ) return { remote: false }
    // Throws when the repo keeps its files (core.worktree) or its Git data (commondir) somewhere else
    inspect_git_source( root, () => {} )

    const clone_root = canonical_target_path( clones_dir )
    const { hooks: hooks_path } = clone_state_paths( clone_root )
    const git = source_git( root, hooks_path )

    const url = remote_url( git, `origin` )
    if( !url ) return { remote: false }

    const scratch = open_scratch( root, { git, hooks_path, timeout } )

    const compare = () => {
        try {

            // One round trip answers the usual case: nothing new
            const listed = scratch.network( url, address => [ `ls-remote`, `--symref`, `--`, address, `HEAD` ] )
            const [ , branch ] = listed.match( /^ref: refs\/heads\/(\S+)\tHEAD$/m ) || []
            const [ , latest ] = listed.match( /^([0-9a-f]{40,64})\tHEAD$/m ) || []
            if( !branch || !latest ) throw new Error( `The remote has no default branch` )

            const on = git( [ `symbolic-ref`, `--quiet`, `--short`, `HEAD` ], { allow_failure: true } )
            const local = git( [ `rev-parse`, `--verify`, `--quiet`, `refs/heads/${ branch }` ], { allow_failure: true } )
            const facts = { remote: true, branch, on }
            if( !local ) return { ...facts, ahead: null, behind: null }
            if( local === latest ) return { ...facts, ahead: 0, behind: 0 }

            const borrow = borrow_problem( git, root )
            if( borrow ) throw new Error( `${ branch } differs from the remote, but ${ borrow }` )

            const upstream = scratch.fetch( url, `refs/heads/${ branch }` )
            const [ ahead, behind ] = scratch.git( [ `rev-list`, `--left-right`, `--count`, `${ local }...${ upstream }` ] ).split( /\s+/ ).map( Number )
            return { ...facts, ahead, behind }

        } catch ( error ) {
            throw `reason` in error ? new Error( git_reason( error ) ) : error
        }
    }

    let status = null
    let release = null
    try {

        status = compare()
        if( !pull || !status.behind ) return status

        const { branch, ahead } = status
        if( ahead ) return { ...status, problem: `${ branch } has ${ ahead } commit${ ahead === 1 ? `` : `s` } the remote doesn't; merge it by hand` }

        release = try_source_pull_lock( clone_root, root )
        if( !release ) return { ...status, problem: `a clone is copying this repo; try again shortly` }

        const pulled = pull_source_branch( root, { hooks_path, target: { branch, remote: `origin`, merge: `refs/heads/${ branch }`, scratch } } )
        // Nothing moved: the branch changed since the comparison, so look again
        return pulled ? { ...status, behind: 0 } : compare()

    } catch ( error ) {
        if( error.code !== `CLONE_PULL_FAILED` ) throw error
        return { ...status, problem: redact_git_output( error.reason.replace( /^fast-forward refused: /, `` ) ) }
    } finally {
        release?.()
        scratch.remove()
    }

}

const copy_directory_contents = ( source, destination, { exclude = [], excluded = clone_path_matcher( exclude ) } = {} ) => {

    mkdirSync( destination, { mode: 0o700 } )
    const entries = readdirSync( source ).filter( entry => !excluded( entry ) )

    if( process.platform === `linux` ) {
        // One transfer keeps hard links across top-level entries. Listing
        // contents with no implied dirs leaves the private root's attributes alone.
        // Plain-name excludes mean the same to rsync as to clone_path_matcher.
        const result = spawnSync( `rsync`, [
            `-aHAXS`, `--recursive`, `--no-implied-dirs`, `--from0`, `--files-from=-`,
            ...exclude.map( pattern => `--exclude=${ pattern }` ),
            `--`,
            `${ source }/`, `${ destination }/`,
        ], {
            // Even --from0 treats leading # and ; as comments in files-from.
            input: entries.map( entry => `./${ entry }\0` ).join( `` ),
            encoding: `utf8`,
            stdio: [ `pipe`, `pipe`, `pipe` ],
        } )
        if( result.error?.code === `ENOENT` ) {
            throw new Error( `Linux clone creation requires rsync. Install it with your package manager (for example: sudo apt install rsync) and retry.` )
        }
        if( result.error || result.signal || result.status !== 0 ) {
            const reason = result.error?.message || result.signal || `exit ${ result.status }`
            const detail = String( result.stderr || `` ).trim()
            throw new Error( `Clone copy failed: rsync ${ reason }${ detail ? ` (${ detail })` : `` }` )
        }
        return
    }

    // APFS clones files instantly through COPYFILE_FICLONE; other filesystems
    // fall back to a regular copy with the same independence guarantees.
    for( const entry of entries ) {
        cpSync( join( source, entry ), join( destination, entry ), {
            recursive: true,
            dereference: false,
            errorOnExist: true,
            force: false,
            preserveTimestamps: true,
            verbatimSymlinks: true,
            mode: constants.COPYFILE_FICLONE,
            filter: path => !excluded( relative( source, path ) ),
        } )
    }

}

const has_commits = repository => run_git( [ `-C`, repository, `rev-parse`, `--verify`, `--quiet`, `HEAD` ], { allow_failure: true } ) !== null

// Paths git reports relative to the source root, NUL separated. `--directory`
// collapses wholly untracked or ignored directories (and nested repositories)
// into one `dir/` entry, so dependency trees are never walked.
const list_git_others = ( source, { ignored = false } = {} ) => run_git( [
    `-C`, source, `ls-files`, `-z`, `--others`, `--exclude-standard`, `--directory`, ... ignored ? [ `--ignored` ] : [],
], { raw: true } ).split( `\0` ).filter( Boolean )

// Dirtiness without touching the source: no index refresh, no lock.
const has_uncommitted_changes = source => Boolean( run_git( [
    `-C`, source, `--no-optional-locks`, `status`, `--porcelain`, `--untracked-files=no`,
], { raw: true } ).trim() )

// Every ancestor inside the clone must be a real directory before a carried
// file lands: a checked-out symlink in its place would redirect the write.
const ensure_real_ancestors = ( source, destination, relative_path ) => {

    const segments = relative_path.split( `/` ).slice( 0, -1 )
    let current = ``

    for( const segment of segments ) {
        current = current ? `${ current }/${ segment }` : segment
        const target = join( destination, current )
        const entry = path_entry( target )
        if( !entry ) {
            mkdirSync( target, { mode: lstatSync( join( source, current ) ).mode & 0o777 } )
            continue
        }
        if( entry.isSymbolicLink() || !entry.isDirectory() ) return false
    }

    return true

}

const copy_carried_path = ( source, destination, relative_path, { warn, excluded } ) => {

    const from = join( source, relative_path )
    const to = join( destination, relative_path )
    const entry = lstatSync( from )

    if( !entry.isFile() && !entry.isSymbolicLink() && !entry.isDirectory() ) {
        warn( `Clone skips unsupported carried entry: ${ relative_path }` )
        return false
    }
    if( !ensure_real_ancestors( source, destination, relative_path ) ) {
        warn( `Clone skips carried path behind a symlink or file: ${ relative_path }` )
        return false
    }
    if( path_exists( to ) ) rmSync( to, { force: true, recursive: entry.isDirectory() } )

    if( entry.isSymbolicLink() ) symlinkSync( readlinkSync( from ), to )
    else if( entry.isFile() ) copyFileSync( from, to, constants.COPYFILE_FICLONE )
    else cpSync( from, to, {
        recursive: true,
        dereference: false,
        verbatimSymlinks: true,
        preserveTimestamps: true,
        mode: constants.COPYFILE_FICLONE,
        // Nested repositories inside a carried folder become plain folders.
        filter: path => basename( path ) !== `.git` && !excluded( relative( source, path ) ),
    } )

    return true

}

// LFS and git-crypt checkouts depend on filters and local object stores a
// fresh clone does not have; the working tree copy still carries them.
const uses_attribute_filters = ( source, warn ) => {

    const declared = [ join( source, `.gitattributes` ), join( source, `.git`, `info`, `attributes` ) ]
        .filter( path => path_exists( path ) && lstatSync( path ).isFile() )
        .some( path => /(^|\s)filter=/m.test( readFileSync( path, `utf8` ) ) )
    if( declared ) warn( `Repository declares Git attribute filters (LFS or git-crypt); copying the working tree instead of cloning.` )
    return declared

}

/**
 * Create the clone from the repository's committed state instead of copying
 * the working tree: dependencies and build output are never cloned, and the
 * copy cost no longer scales with ignored files.
 * The source is only read. Remotes are copied so pushes keep their targets;
 * `.git/info/exclude` is copied so carried secrets stay ignored in the clone.
 */
const clone_repository_contents = ( source, destination, {
    hooks_path,
    warn,
    carry = DEFAULT_CLONE_CONFIG.carry,
    changes = false,
    depth = null,
    exclude = DEFAULT_CLONE_CONFIG.exclude,
} ) => {

    if( path_exists( join( source, `.git`, `objects`, `info`, `alternates` ) ) ) {
        throw new Error( `Clone mode cannot clone a repository that borrows objects through alternates: ${ source }` )
    }
    if( path_exists( join( source, `.gitmodules` ) ) ) {
        warn( `Submodules are not initialised in the clone; set config.clone.mode: copy to copy their checkouts.` )
    }

    const git_prefix = [ `-c`, `core.hooksPath=${ hooks_path }` ]
    mkdirSync( destination, { mode: 0o700 } )
    run_git( [
        ...git_prefix, `clone`, `--quiet`, `--no-hardlinks`,
        // Depth needs the pack protocol, which git only speaks over a URL.
        ... depth ? [ `--depth`, String( depth ), `--no-single-branch`, `file://${ source }` ] : [ source ],
        destination,
    ], { timeout: 10 * 60_000 } )

    // The clone's origin is the source path, useless inside the container.
    // Dropping it also drops the source's branches it mirrored, so fetch every
    // local branch, remote-tracking ref, and tag from the source afterwards.
    run_git( [ `-C`, destination, `remote`, `remove`, `origin` ], { allow_failure: true } )
    // Read all remote urls/pushurls in one git config call instead of 3N spawns
    const remote_config = run_git( [ `-C`, source, `config`, `--local`, `--null`, `--get-regexp`, `^remote\\..*\\.(url|pushurl)$` ], { allow_failure: true } )
    const remotes = new Map()
    for( const entry of ( remote_config || `` ).split( `\0` ).filter( Boolean ) ) {
        const split = entry.indexOf( `\n` )
        if( split < 0 ) continue
        const key = entry.slice( 0, split )
        const value = entry.slice( split + 1 )
        const match = key.match( /^remote\.(.+)\.(url|pushurl)$/ )
        if( !match ) continue
        const [ , name, field ] = match
        const record = remotes.get( name ) || { urls: [], pushurls: [] }
        if( field === `url` ) record.urls.push( value )
        else record.pushurls.push( value )
        remotes.set( name, record )
    }
    for( const [ name, { urls, pushurls } ] of remotes ) {
        if( !urls.length ) continue
        run_git( [ `-C`, destination, `remote`, `add`, name, urls[ 0 ] ] )
        for( const extra of urls.slice( 1 ) ) run_git( [ `-C`, destination, `remote`, `set-url`, `--add`, name, extra ] )
        if( pushurls.length ) {
            run_git( [ `-C`, destination, `remote`, `set-url`, `--push`, name, pushurls[ 0 ] ] )
            for( const extra of pushurls.slice( 1 ) ) run_git( [ `-C`, destination, `remote`, `set-url`, `--push`, `--add`, name, extra ] )
        }
    }
    run_git( [
        ...git_prefix, `-C`, destination, `fetch`, `--quiet`, `--update-head-ok`, `--no-tags`,
        ... depth ? [ `--depth`, String( depth ) ] : [],
        source, `+refs/heads/*:refs/heads/*`, `+refs/remotes/*:refs/remotes/*`, `+refs/tags/*:refs/tags/*`,
    ], { timeout: 10 * 60_000 } )

    const local_exclude = join( source, `.git`, `info`, `exclude` )
    if( path_exists( local_exclude ) && lstatSync( local_exclude ).isFile() ) {
        mkdirSync( join( destination, `.git`, `info` ), { recursive: true } )
        copyFileSync( local_exclude, join( destination, `.git`, `info`, `exclude` ) )
    }

    // Uncommitted edits travel as a stash commit: binary safe, and staged
    // versus unstaged state survives. `stash create` adds only unreferenced
    // objects to the source (no ref, no file change), and only runs when asked.
    const dirty = has_commits( source ) && has_uncommitted_changes( source )
    if( dirty && !changes ) warn( `Uncommitted changes in ${ source } are not carried into the clone; set config.clone.changes: true to include them.` )
    if( dirty && changes ) {
        const stash = run_git( [ `-C`, source, `stash`, `create` ], { allow_failure: true } )
        if( !stash ) throw Object.assign(
            new Error( `Clone could not capture uncommitted changes in ${ source }; finish any merge or rebase, or set config.clone.changes: false` ),
            { code: `CLONE_STASH_FAILED` }
        )
        run_git( [ ...git_prefix, `-c`, `uploadpack.allowAnySHA1InWant=true`, `-C`, destination, `fetch`, `--quiet`, `--no-tags`, source, stash ] )
        run_git( [ ...git_prefix, `-C`, destination, `stash`, `apply`, `--index`, `--quiet`, stash ] )
    }

    // Carry after applying edits so a tracked file turned directory is removed first.
    const excluded = clone_path_matcher( exclude )
    const carried = clone_path_matcher( carry )
    const strip = entry => entry.replace( /\/$/, `` )
    const candidates = new Set( [
        ...list_git_others( source ).filter( entry => changes || carried( strip( entry ) ) ),
        ...list_git_others( source, { ignored: true } ).filter( entry => carried( strip( entry ) ) ),
    ].map( strip ) )
    let carried_count = 0

    for( const path of candidates ) {
        if( excluded( path ) ) continue
        if( path_exists( join( source, path, `.git` ) ) ) {
            warn( `Clone skips nested repository ${ path }/` )
            continue
        }
        try {
            if( copy_carried_path( source, destination, path, { warn, excluded } ) ) carried_count++
        } catch ( error ) {
            if( error.code !== `EACCES` ) throw error
            throw new Error( `Clone cannot read carried path ${ path }; fix its permissions or remove it from config.clone.carry` )
        }
    }

    return { carried: carried_count }

}

const result_from_manifest = ( manifest, reused ) => ( {
    original_workspace: manifest.original_workspace,
    workspace: manifest.clone_path,
    clone_path: manifest.clone_path,
    clone_id: manifest.clone_id,
    clone_branch: manifest.clone_branch,
    git_repository: manifest.git_repository,
    git_repository_kind: manifest.git_repository_kind,
    git_root: manifest.git_root,
    clone_mode: manifest.clone_mode || `copy`,
    reused,
} )

const completed_clone = ( clone_path, manifest_path, { source, clone_id } ) => {

    const entry = path_entry( clone_path )
    if( !entry ) return null
    if( entry.isSymbolicLink() || !entry.isDirectory() ) {
        throw new Error( `Existing clone path is not a directory: ${ clone_path }` )
    }

    const manifest = read_json( manifest_path )
    const valid = manifest?.magic === CLONE_STATE_MAGIC
        && manifest.version === CLONE_STATE_VERSION
        && manifest.status === `complete`
        && manifest.clone_id === clone_id
        && manifest.original_workspace === source
        && manifest.clone_path === clone_path

    if( !valid ) {
        throw new Error( `Refusing to reuse clone without matching Babysit metadata: ${ clone_path }` )
    }

    if( realpathSync( clone_path ) !== clone_path ) {
        throw new Error( `Refusing to reuse clone through a redirected path: ${ clone_path }` )
    }

    return result_from_manifest( manifest, true )

}

/**
 * Prepare an isolated clone workspace with an atomic first-copy boundary.
 * Existing clones are reused only when their external Babysit manifest matches.
 *
 * @param {Object} options
 * @param {string} options.source - Directory to copy
 * @param {string} options.clone_id - Stable clone identifier
 * @param {string|false|null} [options.name] - Optional session display name
 * @param {Object} [options.clone_config] - `config.clone` from the source's babysit.yaml
 * @param {string} [options.clones_dir] - Clone root, injectable for tests
 * @param {Function} [options.warn] - Warning sink
 * @param {number} [options.now] - Current epoch milliseconds
 * @param {number} [options.stale_partial_ms] - Partial cleanup threshold
 * @param {boolean} [options.snapshot=false] - Full snapshot (babysit fork): always carry
 *   uncommitted and untracked files; copy mode when a Git operation is in progress
 * @param {string|null} [options.tree=null] - Tree to copy when it differs from `source`,
 *   e.g. a parent clone; the manifest still records `source` as the original
 * @param {boolean} [options.pull=true] - Fast-forward the source branch from its upstream
 *   first; throws (nothing changed) when that cannot be done cleanly
 * @returns {Object} Original/clone paths, Git metadata, and reuse state
 */
export const prepare_clone_workspace = ( {
    source,
    clone_id,
    name = null,
    clone_config = DEFAULT_CLONE_CONFIG,
    clones_dir = CLONES_DIR,
    warn = message => log.warn( message ),
    now = Date.now(),
    stale_partial_ms = DEFAULT_STALE_PARTIAL_MS,
    snapshot = false,
    tree = null,
    pull = true,
} ) => {

    assert_clone_id( clone_id )
    const { mode, carry, changes: configured_changes, depth, exclude } = { ...DEFAULT_CLONE_CONFIG, ...clone_config }

    // A snapshot ignores config.clone.changes: the fork must see what its parent sees
    const changes = snapshot || configured_changes

    const original_workspace = realpathSync( resolve( source ) )
    if( !lstatSync( original_workspace ).isDirectory() ) {
        throw new Error( `Clone source is not a directory: ${ original_workspace }` )
    }

    // Everything below reads the tree being copied; ownership stays with the original
    const tree_source = tree ? realpathSync( resolve( tree ) ) : original_workspace
    if( !lstatSync( tree_source ).isDirectory() ) {
        throw new Error( `Clone snapshot tree is not a directory: ${ tree_source }` )
    }

    const clone_root = canonical_target_path( clones_dir )
    if( [ original_workspace, tree_source ].some( path => is_same_or_descendant( path, clone_root ) ) ) {
        throw new Error( `Clone source cannot contain the clone root: ${ clone_root }` )
    }

    const paths = clone_state_paths( clone_root )
    sweep_stale_clone_partials( {
        clones_dir: clone_root,
        max_age_ms: stale_partial_ms,
        now,
    } )

    const clone_path = join( clone_root, clone_id )
    const manifest_path = join( paths.manifests, `${ clone_id }.json` )
    const release_lock = acquire_clone_lock( clone_path, { clones_dir: clone_root } )
    let release_source = null

    try {
        const existing = completed_clone( clone_path, manifest_path, {
            source: original_workspace,
            clone_id,
        } )
        if( existing ) return existing

        const repository = inspect_git_source( tree_source, warn )

        // New clones branch from fresh history. Snapshots (forks) copy what
        // their parent sees, so they never pull.
        if( pull && !snapshot && !tree && repository.kind === `root` ) {
            // Best effort: an offline remote, missing credentials, or local
            // edits in the way never block a clone, they only skip the update.
            // The lock stays held through the copy, so no other clone's update
            // moves the source underneath it.
            try {
                release_source = try_source_pull_lock( clone_root, tree_source )
                if( !release_source ) throw Object.assign( new Error( `Another clone is still updating or copying ${ tree_source }; cloning from local history instead.` ), { code: `CLONE_PULL_FAILED` } )
                const pulled = pull_source_branch( tree_source, { hooks_path: paths.hooks } )
                if( pulled ) log.info( `Source updated before cloning: ${ pulled }` )
            } catch ( error ) {
                warn( redact_git_output( error.code === `CLONE_PULL_FAILED` ? error.message : `Could not update ${ tree_source } before cloning (${ error.message }); cloning from local history instead.` ) )
            }
        }

        const in_progress = snapshot && repository.kind === `root` && git_operation_in_progress( tree_source )
        if( in_progress && mode === `git` ) warn( `A Git merge or rebase is in progress in ${ tree_source }; copying the working tree instead of cloning.` )
        // Git mode copies only listed files, so the tree audit and metadata
        // relocation belong to copy mode; the copied result is verified in both.
        let clone_mode = mode === `git` && repository.kind === `root` && !in_progress && !uses_attribute_filters( tree_source, warn ) ? `git` : `copy`
        const excluded = clone_path_matcher( exclude )
        const git_relocations = clone_mode === `copy` ? audit_source_tree( tree_source, excluded ) : null
        const clone_branch = repository.kind === `root`
            ? clone_branch_name( name, clone_id )
            : null
        const partial_name = `${ clone_id }.partial-${ randomUUID() }`
        const partial_path = join( paths.partials, partial_name )
        const sidecar_path = join( paths.partials, `${ partial_name }.json` )
        const partial_marker = {
            magic: CLONE_STATE_MAGIC,
            version: CLONE_STATE_VERSION,
            kind: `partial`,
            clone_id,
            partial_name,
            original_workspace,
            created_at_ms: now,
        }

        write_json_atomically( sidecar_path, partial_marker )

        try {
            if( clone_mode === `git` ) {
                try {
                    clone_repository_contents( tree_source, partial_path, {
                        hooks_path: paths.hooks, warn, carry, changes, depth, exclude,
                    } )
                } catch ( error ) {
                    // A snapshot must not lose edits Git cannot stash; copy them as files
                    if( !snapshot || error.code !== `CLONE_STASH_FAILED` ) throw error
                    warn( `${ error.message.split( `;` )[0] }; copying the working tree instead.` )
                    rmSync( partial_path, { recursive: true, force: true } )
                    clone_mode = `copy`
                }
            }
            if( clone_mode === `copy` ) {
                copy_directory_contents( tree_source, partial_path, { exclude, excluded } )
                relocate_git_metadata( tree_source, partial_path, clone_path, git_relocations || audit_source_tree( tree_source, excluded ) )
            }
            verify_copied_git_metadata( partial_path, clone_path )
            if( clone_branch ) create_clone_branch( partial_path, clone_branch, paths.hooks, {
                keep_checkout_warning: snapshot ? warn : null,
            } )

            if( path_exists( clone_path ) ) {
                throw new Error( `Clone path appeared while preparing the workspace: ${ clone_path }` )
            }

            const manifest = {
                magic: CLONE_STATE_MAGIC,
                version: CLONE_STATE_VERSION,
                status: `complete`,
                clone_id,
                clone_path,
                original_workspace,
                clone_branch,
                git_repository: repository.kind === `root`,
                git_repository_kind: repository.kind,
                git_root: repository.root,
                clone_mode,
                created_at: new Date( now ).toISOString(),
            }

            // The lock prevents readers until rename completes. Writing the
            // manifest first closes the power-loss gap between rename and state.
            write_json_atomically( manifest_path, manifest )
            renameSync( partial_path, clone_path )
            rmSync( sidecar_path, { force: true } )

            return result_from_manifest( manifest, false )
        } catch ( error ) {
            rmSync( partial_path, { recursive: true, force: true } )
            rmSync( sidecar_path, { force: true } )

            const manifest = read_json( manifest_path )
            if( manifest?.clone_id === clone_id && !path_exists( clone_path ) ) {
                rmSync( manifest_path, { force: true } )
            }

            throw error
        }
    } finally {
        release_source?.()
        release_lock()
    }

}
