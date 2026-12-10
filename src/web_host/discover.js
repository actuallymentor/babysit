import { existsSync, readdirSync } from 'fs'
import { join } from 'path'

/**
 * The bounded git repo walk, a leaf module: catalog.js (web picker) and
 * workspace_kind.js (session folders) both use it without importing each other.
 */

export const MAX_DEPTH = 3
export const MAX_REPOS = 500
const MAX_DIRECTORY_ENTRIES = 2_000
const SKIPPED = new Set( [ `node_modules`, `vendor`, `dist`, `build`, `target` ] )

/**
 * Git repositories under the roots: depth ≤ 3, symlinks never followed,
 * dot-folders and dependency trees skipped, no descent into a found repo.
 * @param {string[]} roots - Realpaths
 * @param {Object} [options]
 * @param {number} [options.max_depth=MAX_DEPTH] - Levels below each root
 * @param {number} [options.cap=MAX_REPOS] - Result cap
 * @returns {string[]} Repository paths
 */
export const discover_repos = ( roots, { max_depth = MAX_DEPTH, cap = MAX_REPOS } = {} ) => {

    const found = []
    const queue = roots.map( root => ( { path: root, depth: 0 } ) )

    while( queue.length && found.length < cap ) {

        const { path, depth } = queue.shift()
        if( existsSync( join( path, `.git` ) ) ) {
            found.push( path )
            continue
        }
        if( depth >= max_depth ) continue

        let entries = []
        try {
            entries = readdirSync( path, { withFileTypes: true } ).slice( 0, MAX_DIRECTORY_ENTRIES )
        } catch {
            continue
        }

        // Dirent types come from lstat: a symlinked folder is not a directory here
        for( const entry of entries ) {
            if( !entry.isDirectory() || entry.name.startsWith( `.` ) || SKIPPED.has( entry.name ) ) continue
            queue.push( { path: join( path, entry.name ), depth: depth + 1 } )
        }

    }

    return found.sort()

}
