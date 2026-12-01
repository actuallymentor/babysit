import { lstatSync } from 'fs'
import { homedir, hostname } from 'os'
import { basename, dirname, isAbsolute, join, resolve } from 'path'

import { BABYSIT_DIR, SESSIONS_DIR } from '../../utils/paths.js'

// Host session layout (Linux; Claude, Codex):
//
// | Path                                   | Holds                                              | Lifetime                    |
// | -------------------------------------- | -------------------------------------------------- | --------------------------- |
// | sessions/<id>/  (0700, secret)         | launch.json, account.env, owned.json (+groups),    | close; secrets at teardown  |
// |                                        | receipts/, initial_prompt.txt                      |                             |
// | <state>/run/<id>/  (0700, readable)    | bin/{claude,codex,babysit}, capture.py, env.sh,    | teardown                    |
// |                                        | claude-settings.json, tmp/ (claude only)           |                             |
// | <state>/sandboxes/<thread>/  (0700)    | restricted agent cwd (scratch), wiped every launch | sandbox: teardown;          |
// |                                        |                                                    | mudbox: close               |
// | /tmp/.babysit-{completion,control}-<x> | live capture + control queue (validated paths)     | teardown                    |
//
// `sessions/<id>.json` stays the registry record; its `<id>/` sibling is safe
// because inspect_stored_sessions only reads `.json` files. `<state>` sits
// outside the babysit dir on purpose: restricted modes deny reading the whole
// babysit dir, and the agent must still reach its run dir and scratch.

/**
 * `${XDG_STATE_HOME:-~/.local/state}/babysit`. A relative XDG_STATE_HOME is
 * invalid per the spec and ignored.
 * @param {Object} [env=process.env] - Environment (XDG_STATE_HOME, HOME)
 * @returns {string} Absolute path
 */
export const state_root = ( env = process.env ) => {
    const xdg = isAbsolute( env.XDG_STATE_HOME || `` ) ? env.XDG_STATE_HOME : join( env.HOME || homedir(), `.local`, `state` )
    return join( xdg, `babysit` )
}

export const STATE_ROOT = state_root()
export const RUN_DIR = join( STATE_ROOT, `run` )
export const SCRATCH_DIR = join( STATE_ROOT, `sandboxes` )

// P1 run dirs lived in the babysit dir; the sweep removes what is left there
export const LEGACY_RUN_DIR = join( BABYSIT_DIR, `run` )

// Session ids become path segments: 20260428-110000-a1b2c3d4e5f6 and friends
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const LAUNCH_ID = /^[a-f0-9-]{36}$/

/** Throw unless `id` is a single safe path segment. */
export const assert_host_id = id => {
    if( !SAFE_ID.test( id || `` ) || id.includes( `..` ) ) throw new Error( `Invalid host session id: ${ id }` )
    return id
}

// Default roots; tests pass their own
export const HOST_ROOTS = { sessions: SESSIONS_DIR, run: RUN_DIR, scratch: SCRATCH_DIR, legacy_run: LEGACY_RUN_DIR }

/** Secret per-launch dir: `~/.babysit/sessions/<id>/` */
export const host_session_dir = ( id, roots = HOST_ROOTS ) => join( roots.sessions, assert_host_id( id ) )

/** Non-secret per-launch dir the agent may read: `<state>/run/<id>/` */
export const host_run_dir = ( id, roots = HOST_ROOTS ) => join( roots.run, assert_host_id( id ) )

/** A restricted thread's agent cwd: `<state>/sandboxes/<thread_id>/`, stable across resumes. */
export const scratch_dir = ( thread_id, roots = HOST_ROOTS ) => join( roots.scratch, assert_host_id( thread_id ) )

/**
 * Whether `path` is a real directory of ours that nobody else may write to:
 * lstat (a link is never followed), our uid, no world write bit, a group
 * write bit only for our own primary group (umask 002 with user groups).
 * @param {string} path - Absolute path
 * @returns {boolean}
 */
export const private_owned_dir = path => {
    try {
        const status = lstatSync( path )
        const group_safe = !( status.mode & 0o020 ) || status.gid === process.getgid()
        return status.isDirectory() && !status.isSymbolicLink() && status.uid === process.getuid() && !( status.mode & 0o002 ) && group_safe
    } catch {
        return false
    }
}

/**
 * Whether teardown may traverse `root`: it and its babysit-owned base (its
 * parent: `<state>/babysit` for run/sandboxes, the babysit dir for
 * sessions and legacy run) are both private_owned_dir. A symlinked base
 * would otherwise redirect deletion into another tree. Nothing above the
 * base is checked: the user's own `~/.local` may well be a link.
 * @param {string} root - Layout root
 * @returns {boolean}
 */
export const private_owned_root = root => private_owned_dir( dirname( root ) ) && private_owned_dir( root )

/**
 * The root of a recorded per-launch dir (`host_launch.roots.run`, a record's
 * `run_workspace`) while it still has babysit's shape and is ours:
 * `<…>/babysit/<kind>/<name>`, normalised, the root and its base private dirs we own,
 * the dir itself (when present) a real dir of ours. A record is never trusted as a bare path.
 * @param {string} path - Recorded path
 * @param {'run'|'sandboxes'} kind - Root it must sit in
 * @param {string} [name] - Expected last segment (session or thread id)
 * @returns {string|null} The root (`<…>/babysit/<kind>`)
 */
export const recorded_root = ( path, kind, name = null ) => {

    if( typeof path !== `string` || !isAbsolute( path ) || resolve( path ) !== path ) return null
    const root = dirname( path )
    const segment = basename( path )
    if( basename( root ) !== kind || basename( dirname( root ) ) !== `babysit` ) return null
    if( name !== null && segment !== name ) return null
    try {
        assert_host_id( segment )
    } catch {
        return null
    }
    if( !private_owned_root( root ) ) return null

    // Gone already is fine; present must be our real dir (its mode is the agent's business)
    try {
        const status = lstatSync( path )
        return status.isDirectory() && !status.isSymbolicLink() && status.uid === process.getuid() ? root : null
    } catch ( error ) {
        return error.code === `ENOENT` ? root : null
    }

}

/**
 * Layout roots for one stored launch: its recorded run/scratch roots when
 * still valid (a close from another environment, e.g. the boot service,
 * must find the original dirs), else `roots`.
 * @param {Object} session - Stored record (`host_launch.roots`, `run_workspace`)
 * @param {Object} [roots] - Current layout roots
 * @returns {Object} Layout roots
 */
export const launch_roots = ( session, roots = HOST_ROOTS ) => {
    const recorded = session?.host_launch?.roots || {}
    const run = recorded_root( recorded.run, `run`, session?.babysit_id ?? null )
    const scratch = recorded_root( recorded.scratch || session?.run_workspace, `sandboxes` )
    return { ...roots, ...run && { run }, ...scratch && { scratch } }
}

/** Live capture dir, the same validated path Docker launches use. */
export const capture_dir = launch_id => LAUNCH_ID.test( launch_id || `` ) ? `/tmp/.babysit-completion-${ launch_id }` : null

/** Live control queue dir (control-store.mjs). */
export const control_dir = control_id => LAUNCH_ID.test( control_id || `` ) ? `/tmp/.babysit-control-${ control_id }` : null

/**
 * The host Codex home, expanded: `CODEX_HOME` or `~/.codex`.
 * @param {Object} [env=process.env] - Launch environment (CODEX_HOME, HOME)
 * @returns {string} Absolute path
 */
export const host_codex_home = ( env = process.env ) => {
    const home = env.HOME || homedir()
    const configured = env.CODEX_HOME?.replace( /^~(?=$|\/)/, home ).replace( /(.)\/+$/, `$1` )
    return configured || join( home, `.codex` )
}

/**
 * An agent's native state roots on this host, transcripts first (readers use
 * `roots[0]`). Mirrors the Docker state volumes:
 * - claude: `<CLAUDE_CONFIG_DIR|~/.claude>/{projects,plans,todos}`
 * - codex: `<CODEX_HOME>/sessions`, then `<CODEX_SQLITE_HOME|CODEX_HOME>`
 * @param {string} [agent=`claude`] - Agent name
 * @param {Object} [env=process.env] - Launch environment
 * @returns {string[]} Absolute roots
 */
export const host_state_roots = ( agent = `claude`, env = process.env ) => {

    if( agent === `codex` ) {
        const codex_home = host_codex_home( env )
        return [ join( codex_home, `sessions` ), env.CODEX_SQLITE_HOME || codex_home ]
    }

    const config = env.CLAUDE_CONFIG_DIR || join( env.HOME || homedir(), `.claude` )
    return [ `projects`, `plans`, `todos` ].map( name => join( config, name ) )

}

/**
 * A stored host launch's state roots: the resolved ones recorded at launch,
 * else derived from its saved launch environment (older records).
 * @param {Object} session - Stored record
 * @returns {string[]} Absolute roots
 */
export const session_host_roots = session => {
    const recorded = session?.host_launch?.roots?.state
    if( Array.isArray( recorded ) && recorded.length ) return recorded
    return host_state_roots( session?.agent, { HOME: homedir(), ...session?.launch_spec?.environment } )
}

/** Record identity for a host launch; `recovery_blocker` keys on `host`. */
export const host_identity = () => ( { host: hostname(), docker_id: null } )
