import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, rmSync } from 'fs'
import { join } from 'path'

import { PROJECT_NAME } from '../web_bridge/protocol.js'

/**
 * A new project from the web's "Create new project": an empty folder under one
 * launch root, made a git repo, so the agent starts in a fresh repository.
 *
 * Never trusts the request's path: `root` must be one of the dispatcher's own
 * roots (exact realpath match) and `name` a single plain segment.
 */

const GIT_INIT_TIMEOUT_MS = 15_000

/**
 * Make `<root>/<name>` and `git init` it.
 * @param {Object} target
 * @param {string} target.root - Launch root the web picked
 * @param {string} target.name - New folder name
 * @param {Object} options
 * @param {string[]} options.roots - The dispatcher's launch roots (realpaths)
 * @param {Function} [options.git_init] - (path) => void, throws on failure
 * @returns {string} The new project's path
 * @throws {Error} With a message fit for the person (unknown root, taken name, git failure)
 */
export const create_project = ( { root, name }, {
    roots,
    git_init = path => execFileSync( `git`, [ `init`, `--quiet` ], { cwd: path, stdio: `ignore`, timeout: GIT_INIT_TIMEOUT_MS } ),
} ) => {

    if( !roots.includes( root ) ) throw new Error( `That folder is not a launch root; refresh the folder list` )
    if( !PROJECT_NAME.test( name ) ) throw new Error( `Project names use letters, digits, dot, dash and underscore` )

    const path = join( root, name )
    if( existsSync( path ) ) throw new Error( `${ name } already exists in ${ root }` )

    // Not recursive: the root exists, and a race with another create must fail, not merge
    mkdirSync( path )

    try {
        git_init( path )
    } catch ( error ) {
        // Leave nothing half-made behind: the name stays free for a retry
        rmSync( path, { recursive: true, force: true } )
        throw new Error( `git init failed in ${ path }: ${ error.message }` )
    }

    return path

}
