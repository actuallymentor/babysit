import { spawnSync } from 'child_process'

/**
 * Environment for git the host runs against a repo an agent can write.
 *
 * Agents in containers write the repo's own `.git/config` and attributes, so
 * host-side git must never let that config pick a program to run. Env config
 * outranks every config file, so these overrides win over anything it sets:
 *
 *   core.fsmonitor         → false   (would run a program on every status)
 *   core.pager             → cat     (never a configured pager)
 *   log.showSignature      → false   (would run gpg.program on log)
 *   filter.X.clean/smudge/process, diff.X.textconv/command → empty
 *                                    (attribute drivers run while hashing or diffing;
 *                                     empty means "no driver", checked against git 2.47)
 *
 * `diff.external` can't be switched off by config (an empty value is run as a
 * program), so diff callers pass `--no-ext-diff`, and GIT_EXTERNAL_DIFF is dropped.
 * Inherited GIT_DIR-style variables are dropped so a caller's own repo context
 * can't leak into the command.
 */

const DROPPED_KEYS = [
    `GIT_DIR`,
    `GIT_WORK_TREE`,
    `GIT_COMMON_DIR`,
    `GIT_INDEX_FILE`,
    `GIT_OBJECT_DIRECTORY`,
    `GIT_ALTERNATE_OBJECT_DIRECTORIES`,
    `GIT_EXTERNAL_DIFF`,
]

const FIXED_OVERRIDES = [
    [ `core.fsmonitor`, `false` ],
    [ `core.pager`, `cat` ],
    [ `log.showSignature`, `false` ],
]

// Attribute drivers that name a program. Reading config runs nothing
const DRIVER_KEYS = `^(filter|diff)\\..+\\.(clean|smudge|process|textconv|command)$`

/**
 * Driver keys a repo's config defines, includes followed. Empty when there's no repo.
 * @param {string} tree - Repo folder
 * @param {Object} env - Environment for the config read
 * @returns {string[]}
 */
const driver_keys = ( tree, env ) => {

    const result = spawnSync( `git`, [ `-C`, tree, `config`, `--includes`, `--name-only`, `--get-regexp`, DRIVER_KEYS ], { encoding: `utf8`, env, stdio: [ `ignore`, `pipe`, `ignore` ], timeout: 5_000 } )
    return result.status === 0 ? String( result.stdout ).split( `\n` ).filter( Boolean ) : []

}

/**
 * @param {Object} [options]
 * @param {Object} [options.base=process.env] - Environment to start from
 * @param {string} [options.tree] - The repo the command runs in, so its attribute drivers get neutralised too
 * @returns {Object} A new environment with the overrides appended
 */
export const host_git_env = ( { base = process.env, tree = null } = {} ) => {

    const env = { ...base }
    for( const key of DROPPED_KEYS ) delete env[ key ]

    const overrides = [
        ...FIXED_OVERRIDES,
        ...tree ? driver_keys( tree, env ).map( key => [ key, `` ] ) : [],
    ]

    // Append after any GIT_CONFIG_COUNT entries the caller already set
    const count = Math.max( 0, Math.floor( Number( env.GIT_CONFIG_COUNT ) ) || 0 )
    overrides.forEach( ( [ key, value ], index ) => {
        env[ `GIT_CONFIG_KEY_${ count + index }` ] = key
        env[ `GIT_CONFIG_VALUE_${ count + index }` ] = value
    } )
    env.GIT_CONFIG_COUNT = String( count + overrides.length )

    return env

}
