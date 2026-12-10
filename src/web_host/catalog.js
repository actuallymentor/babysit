import { createHash } from 'crypto'
import { lstatSync, readdirSync, realpathSync, statSync } from 'fs'
import { basename, dirname, join, relative, sep } from 'path'

import { repo_key_for } from '../asks/store.js'
import { session_original_workspace } from '../sessions/store.js'
import { BABYSIT_DIR } from '../utils/paths.js'
import { is_workspace_root, WORKSPACE_DEPTH, WORKSPACE_REPO_CAP } from '../utils/workspace_kind.js'
import { is_under_roots } from './authorize.js'
import { discover_repos, MAX_REPOS } from './discover.js'

// The walk lives in a leaf module (workspace_kind.js needs it too); existing importers keep this path
export { discover_repos }

/**
 * What the web may pick from: repositories under the web roots (recents from
 * session history first, then a bounded walk for git repos) and presets
 * (config files inside those repos). Both are published as opaque ids; the
 * dispatcher resolves an id back to a path on the host right before use, so a
 * request can never name a path.
 */

const MAX_PRESETS = 200

const is_directory = path => {
    try {
        return statSync( path ).isDirectory()
    } catch {
        return false
    }
}

const is_regular_file = path => {
    try {
        return statSync( path ).isFile()
    } catch {
        return false
    }
}

const real_or_null = path => {
    try {
        return realpathSync( path )
    } catch {
        return null
    }
}

/** Opaque, stable preset id (a hash, never the path). */
export const preset_id_for = path => createHash( `sha256` ).update( `preset:${ path }` ).digest( `hex` ).slice( 0, 16 )

/**
 * Preset files inside one repo: `babysit.yaml`, `babysit/*.yaml`, and the
 * `--config DIR/` sets sessions launched from inside it.
 * @param {string} repo - Repository path
 * @param {string[]} [config_dirs=[]] - Extra config folders seen in history
 * @returns {string[]} Preset file paths
 */
export const discover_presets = ( repo, config_dirs = [] ) => {

    const yaml_in = directory => {
        try {
            return readdirSync( directory ).filter( name => /\.ya?ml$/i.test( name ) ).sort().map( name => join( directory, name ) )
        } catch {
            return []
        }
    }

    return [ ...new Set( [
        join( repo, `babysit.yaml` ),
        ...yaml_in( join( repo, `babysit` ) ),
        ...config_dirs.flatMap( yaml_in ),
    ] ) ].filter( is_regular_file )

}

/**
 * Build the catalog the web picks from.
 * @param {Object} options
 * @param {string[]} options.roots - Realpaths from read_web_roots
 * @param {Object[]} [options.sessions=[]] - Stored session records, newest first
 * @param {Function} [options.discover=discover_repos] - Repo walk seam
 * @param {string} [options.babysit_dir] - State dir: a root holding it is never a workspace (tests)
 * @returns {{ repos: Object[] (`kind` repo|workspace, workspaces add `repo_count`), presets: Object[], repo: Function, preset: Function }}
 */
export const build_catalog = ( { roots, sessions = [], discover = discover_repos, babysit_dir = BABYSIT_DIR } ) => {

    // realpath → { key, path, name, recent_at }; recents keep the path sessions
    // recorded so their key matches the `workspace` hash monitors publish
    const by_real = new Map()
    const add = ( path, recent_at = null ) => {
        const real = real_or_null( path )
        if( !real || !is_directory( real ) || !is_under_roots( real, roots ) ) return
        const known = by_real.get( real )
        if( known ) {
            if( recent_at && ( !known.recent_at || recent_at > known.recent_at ) ) known.recent_at = recent_at
            return
        }
        by_real.set( real, { key: repo_key_for( path ), path, real, name: basename( real ), recent_at } )
    }

    // One walk over every root feeds both the repo list and the workspace status
    const discovered = roots.length ? [ ...new Set( discover( roots ) ) ] : []
    if( roots.length ) {
        for( const session of sessions ) {
            const workspace = session_original_workspace( session )
            if( workspace ) add( workspace, session.started_at || null )
        }
        for( const repo of discovered ) add( repo )
    }

    // A web root that is not in a repo but holds repos (~/dev) is a workspace entry: the
    // picker pins it. Same key scheme as repos, so recents from sessions started there merge.
    // Each root is classified on its own with a bounded walk that stops at the first repo,
    // so roots the shared walk never reached (its 500 cap spent elsewhere) still count.
    // workspace_kind's rule: a root holding Babysit's state (~) is never a workspace.
    const holds_repos = root => is_workspace_root( root, babysit_dir )
    // The count comes from the shared walk with workspace_kind's depth and cap; a walk
    // cut short may undercount, never below the one repo the bounded check saw
    const repos_below = root => Math.max( 1, Math.min( WORKSPACE_REPO_CAP, discovered.filter( repo => {
        if( repo === root || !is_under_roots( repo, [ root ] ) ) return false
        return relative( root, repo ).split( sep ).length <= WORKSPACE_DEPTH
    } ).length ) )
    const workspaces = new Map( roots.filter( holds_repos ).map( root => [ root, repos_below( root ) ] ) )
    for( const root of workspaces.keys() ) add( root )
    for( const entry of by_real.values() ) {
        const count = workspaces.get( entry.real )
        Object.assign( entry, count ? { kind: `workspace`, repo_count: count } : { kind: `repo` } )
    }

    // Workspace entries are reserved before the cap: many repos under one root
    // never push another root's workspace entry out of the list
    const ordered = [ ...by_real.values() ]
        .sort( ( a, b ) => ( b.recent_at || `` ).localeCompare( a.recent_at || `` ) || a.name.localeCompare( b.name ) )
    const reserved = ordered.filter( entry => entry.kind === `workspace` ).slice( 0, MAX_REPOS )
    const room = ordered.filter( entry => entry.kind !== `workspace` ).slice( 0, MAX_REPOS - reserved.length )
    const kept = new Set( [ ...reserved, ...room ] )
    const repos = ordered.filter( entry => kept.has( entry ) )

    // --config DIR/ sets seen in history, grouped by the repo they live in
    const config_dirs = sessions
        .map( session => session.config_path && real_or_null( dirname( session.config_path ) ) )
        .filter( Boolean )

    const presets = repos.flatMap( repo => {
        // A workspace holds only its own presets, not those of the repos beneath it
        const inside = repo.kind === `workspace` ? [] : [ ...new Set( config_dirs.filter( directory => is_under_roots( directory, [ repo.real ] ) ) ) ]
        return discover_presets( repo.real, inside ).flatMap( path => {
            const real = real_or_null( path )
            // A preset symlinked out of its repo is not a preset of that repo
            if( !real || !is_under_roots( real, [ repo.real ] ) ) return []
            return [ { id: preset_id_for( real ), repo_key: repo.key, label: relative( repo.real, real ), path: real } ]
        } )
    } ).slice( 0, MAX_PRESETS )

    return {
        repos,
        presets,
        repo: key => repos.find( repo => repo.key === key ) || null,
        preset: id => presets.find( preset => preset.id === id ) || null,
    }

}

/**
 * Re-check a preset right before use: still a regular file, not a symlink
 * swapped in since discovery, still inside its repo and the roots.
 * @param {Object} preset - Catalog preset
 * @param {Object} repo - Catalog repo
 * @param {string[]} roots - Realpaths
 * @returns {string} Preset path
 */
export const resolve_preset_path = ( preset, repo, roots ) => {

    const real = real_or_null( preset.path )
    const swapped = !real || real !== preset.path || lstatSync( preset.path ).isSymbolicLink()
    if( swapped || !is_regular_file( real ) || !is_under_roots( real, [ repo.real ] ) || !is_under_roots( real, roots ) ) {
        throw new Error( `Preset is no longer available` )
    }
    return real

}
