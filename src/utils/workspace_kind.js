import { existsSync, realpathSync } from 'fs'
import { dirname, join } from 'path'

import { discover_repos } from '../web_host/discover.js'

/**
 * What a session folder is:
 *
 *   repo       inside a git work tree (the folder or an ancestor holds `.git`)
 *   workspace  not in a repo, with ≥1 git repo up to two levels below (~/dev)
 *   folder     anything else (also: missing folders, older records)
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
 * Classify a session folder.
 * @param {string} dir - Folder
 * @returns {'repo'|'workspace'|'folder'}
 */
export const workspace_kind = dir => {

    const real = real_or_null( dir )
    if( !real ) return `folder`
    if( inside_repo( real ) ) return `repo`
    return workspace_repos( real ).length ? `workspace` : `folder`

}

/**
 * Kind stored on a session record; records from before this field are folders.
 * @param {Object} session - Stored session
 * @returns {'repo'|'workspace'|'folder'}
 */
export const session_workspace_kind = session => [ `repo`, `workspace`, `folder` ].includes( session?.workspace_kind ) ? session.workspace_kind : `folder`

export const WORKSPACE_CLONE_REFUSAL = `Workspaces can't be cloned: a clone would copy every repo inside and drop their git history. Start without clone, or start in one repo.`

/**
 * The one clone guard for workspaces: --clone, clone forks and web launches.
 * @param {string} kind - workspace_kind result
 * @throws {Error} When the folder is a workspace
 */
export const assert_clone_allowed = kind => {
    if( kind === `workspace` ) throw new Error( WORKSPACE_CLONE_REFUSAL )
}
