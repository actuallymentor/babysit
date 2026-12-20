import { execFile } from 'child_process'
import { promisify } from 'util'

import { host_git_env } from '../utils/host_git.js'
import { ADMIN_ID, is_admin } from '../users/store.js'

/**
 * Bring a colleague's work home. Colleagues commit in their own clone and
 * can't push; the admin fetches the clone's current branch into the source
 * repo under `refs/heads/users/<name>-<id tail>/<branch>`, then reviews and
 * merges it like any branch. Only fast-forwards: a branch the admin fixed up
 * (or a colleague rebased) is never silently replaced.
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

/**
 * The ref folder a person's branches land in. The admin's is `admin`; a
 * colleague's is their name slug plus the last 6 of their immutable id, so
 * two colleagues with the same name never share (or overwrite) a branch.
 * @param {string} owner - Record owner (`admin` or `u_…`)
 * @param {Object|null} user - The colleague's record, when it still exists
 * @returns {string} `admin` or `ada-lovelace-00000a`
 */
export const user_namespace = ( owner, user ) => is_admin( owner )
    ? ADMIN_ID
    : `${ name_slug( user?.name ) }-${ owner.slice( -6 ) }`

const exec_file = promisify( execFile )

/**
 * One git call, async so a slow fetch never blocks the dispatcher's loop.
 * @returns {Promise<{ ok: boolean, out: string, err: string }>} A non-zero exit is `ok: false`
 * @throws {MergeError} When git could not run at all (missing, timed out)
 */
const git = async ( args, { env } ) => {
    try {
        const { stdout, stderr } = await exec_file( `git`, args, { env, encoding: `utf8`, timeout: GIT_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 } )
        return { ok: true, out: stdout.trim(), err: stderr.trim() }
    } catch ( error ) {
        // A numeric code is git's own exit status; anything else means it never ran to the end
        if( typeof error.code !== `number` || error.killed ) throw new MergeError( `git did not run: ${ error.message }` )
        return { ok: false, out: String( error.stdout || `` ).trim(), err: String( error.stderr || `` ).trim() }
    }
}

/**
 * Fetch a clone's checked-out branch into its source repo as a user branch.
 * @param {Object} options
 * @param {string} options.clone - The colleague's clone (git repo)
 * @param {string} options.source - The source repo it was cloned from
 * @param {string} options.namespace - Owner's ref folder (user_namespace)
 * @param {Object} [options.env=host_git_env()] - Git environment seam
 * @returns {Promise<{ ref: string, branch: string, commit: string }>}
 */
export const merge_branch_into_source = async ( { clone, source, namespace, env = host_git_env() } ) => {

    // The clone's full HEAD ref: a detached HEAD has nothing to name the ref after, and
    // only a local branch (refs/heads/…) is fetched, never a tag or remote ref HEAD points at
    const head = await git( [ `-C`, clone, `symbolic-ref`, `--quiet`, `HEAD` ], { env } )
    if( !head.ok || !head.out.startsWith( `refs/heads/` ) ) throw new MergeError( `The clone is not on a branch; ask them to commit to a branch first` )
    const source_ref = head.out
    const branch = source_ref.slice( `refs/heads/`.length )

    const ref = `refs/heads/users/${ namespace }/${ branch }`
    if( !( await git( [ `check-ref-format`, ref ], { env } ) ).ok ) throw new MergeError( `The branch name ${ branch } can't be fetched as a user branch` )

    // No `+`: fast-forward only, so commits the admin added to the users/ branch
    // (or ones a colleague's rebase dropped) are never thrown away. No
    // --update-head-ok, so git itself refuses if that ref is checked out in the source.
    // --no-write-fetch-head: the source repo's FETCH_HEAD stays the admin's own.
    // Not --quiet, and in English: git names a rejected (non-fast-forward) ref only on stderr
    const fetched = await git( [ `-C`, source, `fetch`, `--no-tags`, `--no-recurse-submodules`, `--no-write-fetch-head`, `--`, clone, `${ source_ref }:${ ref }` ], { env: { ...env, LC_ALL: `C` } } )
    if( !fetched.ok && /non-fast-forward|\[rejected\]/.test( fetched.err ) ) {
        throw new MergeError( `${ ref.replace( /^refs\/heads\//, `` ) } has commits the clone's ${ branch } doesn't (a fix-up or a rebase); merge or delete that branch first` )
    }
    if( !fetched.ok ) throw new MergeError( `Fetch failed: ${ fetched.err.split( `\n` ).at( -1 ) || `git exited with an error` }` )

    const commit = ( await git( [ `-C`, source, `rev-parse`, `--short`, ref ], { env } ) ).out
    return { ref, branch, commit }

}
