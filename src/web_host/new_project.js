import { execFileSync } from 'child_process'
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'

import { PROJECT_NAME } from '../web_bridge/protocol.js'

/**
 * A new project from the web's "Create new project": an empty folder under one
 * launch root, made a git repo, so the agent starts in a fresh repository.
 *
 * Never trusts the request's path: `root` must be one of the dispatcher's own
 * roots (exact realpath match, re-checked right before use) and `name` a single
 * plain segment. Only the folder made here is ever cleaned up.
 */

const GIT_INIT_TIMEOUT_MS = 15_000

// Inside .git (never in the work tree): the launch group that made the project, so the
// group's later agents (or a retry after a dispatcher restart) join it instead of failing
const GROUP_MARKER = `babysit-new-project`

const same_directory = ( stats, made ) => stats?.isDirectory() && !stats.isSymbolicLink() && stats.ino === made.ino && stats.dev === made.dev

/**
 * The group recorded in a project this module made, or null.
 * @param {string} path - Project folder
 * @returns {string|null}
 */
const made_for_group = path => {
    try {
        if( !lstatSync( path ).isDirectory() ) return null
        return readFileSync( join( path, `.git`, GROUP_MARKER ), `utf8` ).trim() || null
    } catch {
        return null
    }
}

/**
 * Make `<root>/<name>` and `git init` it, or join it when the same launch group made it.
 * @param {Object} target
 * @param {string} target.root - Launch root the web picked
 * @param {string} target.name - New folder name
 * @param {string|null} [target.group=null] - Launch group (multi-agent launch, or a retry)
 * @param {Object} options
 * @param {string[]} options.roots - The dispatcher's launch roots (realpaths)
 * @param {Function} [options.git_init] - (path) => void, throws on failure
 * @returns {string} The project's path
 * @throws {Error} With a message fit for the person (unknown root, taken name, git failure)
 */
export const create_project = ( { root, name, group = null }, {
    roots,
    git_init = path => execFileSync( `git`, [ `init`, `--quiet` ], { cwd: path, stdio: `ignore`, timeout: GIT_INIT_TIMEOUT_MS } ),
} ) => {

    if( !roots.includes( root ) ) throw new Error( `That folder is not a launch root; refresh the folder list` )
    if( !PROJECT_NAME.test( name ) ) throw new Error( `Project names use letters, digits, dot, dash and underscore` )

    // The roots list can be seconds old: the root must still be itself, not a link put there since
    let real_root = null
    try {
        real_root = realpathSync( root )
    } catch {
        // Gone: refused below
    }
    if( real_root !== root ) throw new Error( `${ root } changed or is gone; refresh the folder list` )

    // A repo as root would get a nested repo inside its work tree
    if( existsSync( join( root, `.git` ) ) ) throw new Error( `${ root } is itself a git repository; new projects go in a folder of repos` )

    const path = join( root, name )
    if( group && made_for_group( path ) === group ) return path

    // Not recursive, no exists-check first: a race with another create (or a link left there) fails here
    try {
        mkdirSync( path )
    } catch ( error ) {
        if( error.code === `EEXIST` ) throw new Error( `${ name } already exists in ${ root }` )
        throw new Error( `Could not create ${ path }: ${ error.code || error.message }` )
    }
    const made = lstatSync( path )

    try {
        // Still the folder made above (not swapped for a link): git must write inside the root
        if( !same_directory( lstatSync( path ), made ) ) throw new Error( `the folder changed while it was being set up` )
        git_init( path )
        if( group ) writeFileSync( join( path, `.git`, GROUP_MARKER ), `${ group }\n` )
    } catch ( error ) {
        // Leave nothing half-made behind, and never touch whatever replaced it meanwhile
        const now = lstatSync( path, { throwIfNoEntry: false } )
        if( same_directory( now, made ) ) rmSync( path, { recursive: true, force: true } )
        throw new Error( `git init failed in ${ path }: ${ error.message }` )
    }

    return path

}
