import { existsSync, realpathSync } from 'fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'path'

import { discover_repos } from '../web_host/discover.js'
import { BABYSIT_DIR } from './paths.js'

/**
 * What a session folder is:
 *
 *   repo       inside a git work tree (the folder or an ancestor holds `.git`)
 *   workspace  not in a repo, with ≥1 git repo up to two levels below (~/dev)
 *   folder     anything else (also: missing folders, older records, and any
 *              folder holding Babysit's own state: ~ is never a workspace)
 *
 * Decided once at launch and stored on the session record; resume reads the
 * stored value. Symlinked children are never followed (discover_repos uses lstat
 * dirents), so a link inside ~/dev cannot pull an outside repo in.
 */

export const WORKSPACE_DEPTH = 2
export const WORKSPACE_REPO_CAP = 200

const real_or_null = path => {
    try {
        return realpathSync( path )
    } catch {
        return null
    }
}

/**
 * Whether the folder or any ancestor holds `.git` (no git process spawned).
 * @param {string} real - Resolved folder
 * @returns {boolean}
 */
export const inside_repo = real => {

    let current = real
    while( true ) {
        if( existsSync( join( current, `.git` ) ) ) return true
        const parent = dirname( current )
        if( parent === current ) return false
        current = parent
    }

}

// `child` is `parent` or lies inside it (both absolute)
const at_or_inside = ( child, parent ) => {
    const path = relative( parent, child )
    return path === `` ||  path !== `..` && !path.startsWith( `..${ sep }` ) && !isAbsolute( path ) 
}

/**
 * Whether a folder holds Babysit's own state: BABYSIT_DIR (realpath when it
 * exists, else the normalized path) lies at or inside the folder, or the
 * folder lies inside BABYSIT_DIR. Such a folder is never a workspace: its
 * sessions would see every thread, and the web would list `~` as one.
 * @param {string} real - Resolved folder
 * @param {string} [babysit_dir] - State dir (tests)
 * @returns {boolean}
 */
export const holds_babysit_state = ( real, babysit_dir = BABYSIT_DIR ) => {
    if( !real ) return false
    const state = real_or_null( babysit_dir ) || resolve( babysit_dir )
    return at_or_inside( state, real ) || at_or_inside( real, state )
}

/**
 * Whether a resolved folder is a workspace root, by the cheapest check: not
 * in a repo, no Babysit state, and at least one repo within WORKSPACE_DEPTH.
 * The web catalog classifies its roots with this same rule.
 * @param {string} real - Resolved folder
 * @param {string} [babysit_dir] - State dir (tests)
 * @returns {boolean}
 */
export const is_workspace_root = ( real, babysit_dir = BABYSIT_DIR ) => !inside_repo( real )
    && !holds_babysit_state( real, babysit_dir )
    && discover_repos( [ real ], { max_depth: WORKSPACE_DEPTH, cap: 1 } ).length > 0

/**
 * Child repositories of a workspace folder, relative names sorted.
 * @param {string} dir - Folder
 * @returns {string[]} Repo paths (absolute realpaths)
 */
export const workspace_repos = dir => {
    const real = real_or_null( dir )
    if( !real || inside_repo( real ) ) return []
    return discover_repos( [ real ], { max_depth: WORKSPACE_DEPTH, cap: WORKSPACE_REPO_CAP } ).filter( path => path !== real )
}

/**
 * Repos below a workspace folder, relative to it, for the system prompt. A
 * folder that is gone (or vanishes mid-walk) yields no list, never a throw.
 * @param {string} workspace - Session workspace
 * @param {Function} [repos_of=workspace_repos] - Repo walk, injected by tests
 * @returns {string[]} Relative repo paths
 */
export const workspace_repo_names = ( workspace, repos_of = workspace_repos ) => {
    try {
        const real = realpathSync( workspace )
        return repos_of( real ).map( repo => relative( real, repo ) )
    } catch {
        return []
    }
}

/**
 * Classify a session folder.
 * @param {string} dir - Folder
 * @param {string} [babysit_dir] - State dir (tests)
 * @returns {'repo'|'workspace'|'folder'}
 */
export const workspace_kind = ( dir, babysit_dir = BABYSIT_DIR ) => {

    const real = real_or_null( dir )
    if( !real ) return `folder`
    if( inside_repo( real ) ) return `repo`
    // Babysit's own state inside (or around) it: never a workspace
    if( holds_babysit_state( real, babysit_dir ) ) return `folder`
    return workspace_repos( real ).length ? `workspace` : `folder`

}

/**
 * Kind stored on a session record; records from before this field are folders.
 * @param {Object} session - Stored session
 * @returns {'repo'|'workspace'|'folder'}
 */
export const session_workspace_kind = session => [ `repo`, `workspace`, `folder` ].includes( session?.workspace_kind ) ? session.workspace_kind : `folder`

/**
 * The stored kind, re-checked for Babysit's own state: a `workspace` record
 * whose folder now holds (or sits inside) BABYSIT_DIR reads as a folder. The
 * monitor gates `babysit threads` and the workspace prompt on this.
 * @param {Object} session - Stored session
 * @param {string} dir - Folder the kind was decided for (original workspace)
 * @param {string} [babysit_dir] - State dir (tests)
 * @returns {'repo'|'workspace'|'folder'}
 */
export const checked_workspace_kind = ( session, dir, babysit_dir = BABYSIT_DIR ) => {
    const kind = session_workspace_kind( session )
    if( kind !== `workspace` ) return kind
    const real = dir ? real_or_null( dir ) || resolve( dir ) : null
    return real && !holds_babysit_state( real, babysit_dir ) ? kind : `folder`
}

export const WORKSPACE_CLONE_REFUSAL = `Workspaces can't be cloned: a clone would copy every repo inside and drop their git history. Start without clone, or start in one repo.`

/**
 * The one clone guard for workspaces: --clone, clone forks and web launches.
 * @param {string} kind - workspace_kind result
 * @throws {Error} When the folder is a workspace
 */
export const assert_clone_allowed = kind => {
    if( kind === `workspace` ) throw new Error( WORKSPACE_CLONE_REFUSAL )
}
