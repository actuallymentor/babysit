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
 *   diff.ignoreSubmodules  → all     (submodule children drop these env overrides,
 *                                     so git never descends into one)
 *   filter.X.clean/smudge/process, diff.X.textconv/command → empty, filter.X.required → false
 *                                    (attribute drivers run while hashing or diffing;
 *                                     empty means "no driver", checked against git 2.47).
 *                                     Only drivers the repo's own config defines: your
 *                                     global ones (git-lfs, git-crypt) keep working
 *   GIT_NO_LAZY_FETCH=1              (a fake promisor remote can't fetch through a program)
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
    [ `diff.ignoreSubmodules`, `all` ],
]

// Attribute drivers that name a program. Reading config runs nothing
const DRIVER_KEYS = `^(filter|diff)\\..+\\.(clean|smudge|process|textconv|command)$`

// The repo's own (agent-writable) config; included files take their includer's scope
const REPO_SCOPES = [ `local`, `worktree` ]

// One clone or fork asks about the same tree dozens of times in a second
const DRIVER_CACHE_MS = 2_000
const driver_cache = new Map()

/**
 * Driver keys the repo's own config defines. Empty when there's no repo.
 * @param {string} tree - Repo folder
 * @param {Object} env - Environment for the config read
 * @returns {string[]}
 */
const driver_keys = ( tree, env ) => {

    const cached = driver_cache.get( tree )
    if( cached && Date.now() - cached.at < DRIVER_CACHE_MS ) return cached.keys

    const result = spawnSync( `git`, [ `-C`, tree, `config`, `--show-scope`, `--includes`, `--name-only`, `--get-regexp`, DRIVER_KEYS ], { encoding: `utf8`, env, stdio: [ `ignore`, `pipe`, `ignore` ], timeout: 5_000 } )
    const keys = result.status === 0
        ? String( result.stdout ).split( `\n` )
            .map( line => line.split( `\t` ) )
            .filter( ( [ scope, key ] ) => key && REPO_SCOPES.includes( scope ) )
            .map( ( [ , key ] ) => key )
        : []

    driver_cache.set( tree, { at: Date.now(), keys } )
    return keys

}

/**
 * Overrides that switch off a driver key: empty, and a filter is no longer required
 * (an empty required filter would make git fail instead of passing content through).
 * @param {string} key - e.g. filter.evil.clean
 * @returns {string[][]}
 */
const neutralise = key => {
    const filter = key.match( /^filter\.(.+)\.[a-z]+$/ )
    return [ [ key, `` ], ...filter ? [ [ `filter.${ filter[1] }.required`, `false` ] ] : [] ]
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
        ...tree ? [ ...new Map( driver_keys( tree, env ).flatMap( neutralise ) ) ] : [],
    ]

    // Append after any GIT_CONFIG_COUNT entries the caller already set
    const count = Math.max( 0, Math.floor( Number( env.GIT_CONFIG_COUNT ) ) || 0 )
    overrides.forEach( ( [ key, value ], index ) => {
        env[ `GIT_CONFIG_KEY_${ count + index }` ] = key
        env[ `GIT_CONFIG_VALUE_${ count + index }` ] = value
    } )
    env.GIT_CONFIG_COUNT = String( count + overrides.length )
    env.GIT_NO_LAZY_FETCH = `1`

    return env

}
