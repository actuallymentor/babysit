import { spawnSync } from 'child_process'

import { host_git_env } from '../utils/host_git.js'

/**
 * Bring a colleague's work home. Colleagues commit in their own clone and
 * can't push; the admin fetches the clone's current branch into the source
 * repo under `refs/heads/users/<name>/<branch>`, then reviews and merges it
 * like any branch.
 *
 * Only refs move: `git fetch` into a ref that is not checked out never
 * touches the source working tree or index. Every git call runs with
 * `host_git_env()`, so the clone's agent-writable `.git/config` can't pick a
 * program for the host to run (core.fsmonitor, diff.external, pager).
 */

const GIT_TIMEOUT_MS = 60_000

/** A merge the host refuses; the message is safe to show. */
export class MergeError extends Error {}

/**
 * A ref-safe slug of a person's name: `Ada Lovelace` → `ada-lovelace`.
 * @param {string} name - Display name
 * @param {string} [fallback=`user`] - When nothing usable is left
 * @returns {string}
 */
export const name_slug = ( name, fallback = `user` ) => String( name || `` )
    .normalize( `NFKD` ).replace( /[\u0300-\u036f]/g, `` )
    .toLowerCase().replace( /[^a-z0-9]+/g, `-` ).replace( /^-+|-+$/g, `` ).slice( 0, 40 ) || fallback

const git = ( args, { env } ) => {
    const result = spawnSync( `git`, args, { env, encoding: `utf8`, timeout: GIT_TIMEOUT_MS, stdio: [ `ignore`, `pipe`, `pipe` ] } )
    if( result.error ) throw new MergeError( `git did not run: ${ result.error.message }` )
    return { ok: result.status === 0, out: ( result.stdout || `` ).trim(), err: ( result.stderr || `` ).trim() }
}

/**
 * Fetch a clone's checked-out branch into its source repo as a user branch.
 * @param {Object} options
 * @param {string} options.clone - The colleague's clone (git repo)
 * @param {string} options.source - The source repo it was cloned from
 * @param {string} options.slug - Owner name slug (`ada`)
 * @param {Object} [options.env=host_git_env()] - Git environment seam
 * @returns {{ ref: string, branch: string, commit: string }}
 */
export const merge_branch_into_source = ( { clone, source, slug, env = host_git_env() } ) => {

    // The clone's branch: a detached HEAD has nothing to name the ref after
    const head = git( [ `-C`, clone, `symbolic-ref`, `--quiet`, `--short`, `HEAD` ], { env } )
    if( !head.ok || !head.out ) throw new MergeError( `The clone is not on a branch; ask them to commit to a branch first` )
    const branch = head.out

    const ref = `refs/heads/users/${ slug }/${ branch }`
    if( !git( [ `check-ref-format`, ref ], { env } ).ok ) throw new MergeError( `The branch name ${ branch } can't be fetched as a user branch` )

    // `+`: a colleague who rebased replaces their own users/ branch. No --update-head-ok,
    // so git itself refuses if that ref is somehow checked out in the source
    const fetched = git( [ `-C`, source, `fetch`, `--no-tags`, `--no-recurse-submodules`, `--quiet`, `--`, clone, `+refs/heads/${ branch }:${ ref }` ], { env } )
    if( !fetched.ok ) throw new MergeError( `Fetch failed: ${ fetched.err.split( `\n` ).at( -1 ) || `git exited with an error` }` )

    const commit = git( [ `-C`, source, `rev-parse`, `--short`, ref ], { env } ).out
    return { ref, branch, commit }

}
