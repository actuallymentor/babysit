import { homedir, hostname } from 'os'
import { join } from 'path'

import { BABYSIT_DIR, SESSIONS_DIR } from '../../utils/paths.js'

// Host session layout (Linux, P1):
//
// | Path                                   | Holds                                              | Lifetime                    |
// | -------------------------------------- | -------------------------------------------------- | --------------------------- |
// | sessions/<id>/  (0700, secret)         | launch.json, account.env, owned.json, receipts/,   | close; secrets at teardown  |
// |                                        | initial_prompt.txt                                 |                             |
// | run/<id>/       (0700, agent-readable) | bin/{claude,babysit}, capture.py, env.sh,          | teardown                    |
// |                                        | claude-settings.json                               |                             |
// | /tmp/.babysit-{completion,control}-<x> | live capture + control queue (validated paths)     | teardown                    |
//
// `sessions/<id>.json` stays the registry record; its `<id>/` sibling is safe
// because inspect_stored_sessions only reads `.json` files.

export const RUN_DIR = join( BABYSIT_DIR, `run` )

// Session ids become path segments: 20260428-110000-a1b2c3d4e5f6 and friends
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const LAUNCH_ID = /^[a-f0-9-]{36}$/

/** Throw unless `id` is a single safe path segment. */
export const assert_host_id = id => {
    if( !SAFE_ID.test( id || `` ) || id.includes( `..` ) ) throw new Error( `Invalid host session id: ${ id }` )
    return id
}

// Default roots; tests pass their own
export const HOST_ROOTS = { sessions: SESSIONS_DIR, run: RUN_DIR }

/** Secret per-launch dir: `~/.babysit/sessions/<id>/` */
export const host_session_dir = ( id, roots = HOST_ROOTS ) => join( roots.sessions, assert_host_id( id ) )

/** Non-secret per-launch dir the agent may read: `~/.babysit/run/<id>/` */
export const host_run_dir = ( id, roots = HOST_ROOTS ) => join( roots.run, assert_host_id( id ) )

/** Live capture dir, the same validated path Docker launches use. */
export const capture_dir = launch_id => LAUNCH_ID.test( launch_id || `` ) ? `/tmp/.babysit-completion-${ launch_id }` : null

/** Live control queue dir (control-store.mjs). */
export const control_dir = control_id => LAUNCH_ID.test( control_id || `` ) ? `/tmp/.babysit-control-${ control_id }` : null

/**
 * Claude's native state roots on this host, in adapter order (projects first:
 * transcripts, then plans and todos). Mirrors the Docker state volumes.
 * @param {Object} [env=process.env] - Launch environment (CLAUDE_CONFIG_DIR, HOME)
 * @returns {string[]} Absolute roots
 */
export const host_state_roots = ( env = process.env ) => {
    const config = env.CLAUDE_CONFIG_DIR || join( env.HOME || homedir(), `.claude` )
    return [ `projects`, `plans`, `todos` ].map( name => join( config, name ) )
}

/** A stored host launch's state roots, from its saved launch environment. */
export const session_host_roots = session => host_state_roots( { HOME: homedir(), ...session?.launch_spec?.environment } )

/** Record identity for a host launch; `recovery_blocker` keys on `host`. */
export const host_identity = () => ( { host: hostname(), docker_id: null } )

/** Whether a stored record is a host launch. */
export const is_host_session = session => session?.runtime === `host`
