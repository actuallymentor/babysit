// stub: replaced by lane B
//
// Host restricted modes (mudbox, sandbox): the contract the launcher wires
// against. Lane B owns the real module (overlay, probes, settings refusals);
// until then readiness fails closed so no restricted launch can start.

import { homedir } from 'os'
import { join } from 'path'

// `${XDG_STATE_HOME:-~/.local/state}/babysit/sandboxes`
const default_scratch_root = () => join( process.env.XDG_STATE_HOME || join( homedir(), `.local`, `state` ), `babysit`, `sandboxes` )

/**
 * The restricted mode of a host launch, or null.
 * @param {Object} [mode] - Launch mode descriptor
 * @returns {'mudbox'|'sandbox'|null}
 */
export const restricted_mode = ( mode = {} ) => {
    if( !mode?.host ) return null
    if( mode.mudbox ) return `mudbox`
    if( mode.sandbox ) return `sandbox`
    return null
}

/**
 * The agent's scratch cwd for a thread: stable across resume/restart/recovery.
 * @param {string} thread_id - Thread the launch belongs to
 * @param {Object} [roots] - { scratch } root override (tests)
 * @returns {string} Absolute path
 */
export const scratch_dir = ( thread_id, roots = { scratch: default_scratch_root() } ) => join( roots.scratch, thread_id )

/**
 * Whether this machine can run the agent sandboxed: settings, deps, probe.
 * @param {Object} options - { agent, mode, workspace, scratch, launch_env }
 * @returns {Promise<{ ok: boolean, error?: string, unix_sockets?: 'filtered'|'open' }>}
 */
export const restricted_readiness = async () => ( { ok: false, error: `Host --sandbox/--mudbox is not available in this build yet.` } )

/**
 * Why these agent arguments cannot run restricted (allowlist), or null.
 * @param {Object} options - { agent, passthrough }
 * @returns {string|null}
 */
export const restricted_passthrough_refusal = () => null
