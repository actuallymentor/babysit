/**
 * Environment for git the host runs against a repo an agent can write.
 *
 * Agents in containers write the repo's own `.git/config`, so host-side git
 * must never let that config pick a program to run. Env config outranks every
 * config file, so these overrides win over anything the repo sets:
 *
 *   core.fsmonitor  → false   (would run a program on every status/checkout)
 *   diff.external   → empty   (would run a program on every diff)
 *   core.pager      → cat     (never a configured pager)
 *
 * Inherited GIT_DIR-style variables are dropped so a caller's own repo
 * context can't leak into the command.
 */

const CONTEXT_KEYS = [
    `GIT_DIR`,
    `GIT_WORK_TREE`,
    `GIT_COMMON_DIR`,
    `GIT_INDEX_FILE`,
    `GIT_OBJECT_DIRECTORY`,
    `GIT_ALTERNATE_OBJECT_DIRECTORIES`,
]

const OVERRIDES = [
    [ `core.fsmonitor`, `false` ],
    [ `diff.external`, `` ],
    [ `core.pager`, `cat` ],
]

/**
 * @param {Object} [base=process.env] - Environment to start from
 * @returns {Object} A new environment with the overrides appended
 */
export const host_git_env = ( base = process.env ) => {

    const env = { ...base }
    for( const key of CONTEXT_KEYS ) delete env[ key ]

    // Append after any GIT_CONFIG_COUNT entries the caller already set
    const count = Math.max( 0, Math.floor( Number( env.GIT_CONFIG_COUNT ) ) || 0 )
    OVERRIDES.forEach( ( [ key, value ], index ) => {
        env[ `GIT_CONFIG_KEY_${ count + index }` ] = key
        env[ `GIT_CONFIG_VALUE_${ count + index }` ] = value
    } )
    env.GIT_CONFIG_COUNT = String( count + OVERRIDES.length )

    return env

}
