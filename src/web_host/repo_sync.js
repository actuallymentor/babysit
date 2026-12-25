import { redact_git_output, sync_default_branch } from '../clone.js'

/**
 * Hidden entry point: `babysit __repo-sync <json>`. Compares (or, with `pull`,
 * updates) one repo's default branch and prints a single JSON line for the
 * dispatcher. A child of its own: the git calls block, the dispatcher must not.
 *
 * @param {string[]} args - One JSON object `{ path, pull }`; the dispatcher authorized the path
 * @param {Object} [seams] - `{ sync, print }`
 * @returns {number} Exit code
 */
export const cmd_repo_sync = ( [ json ], { sync = sync_default_branch, print = console.log } = {} ) => {

    try {
        const { path, pull = false } = JSON.parse( json )
        print( JSON.stringify( { status: sync( path, { pull } ) } ) )
        return 0
    } catch ( error ) {
        print( JSON.stringify( { error: redact_git_output( error.message ).split( `\n` )[0].slice( 0, 300 ) } ) )
        return 1
    }

}
