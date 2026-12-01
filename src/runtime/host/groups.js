import { get_boot_id, get_process_identity } from '../../utils/process_identity.js'

// Process-group ownership, shared by the entry (which records groups) and
// teardown (which signals them). Dependency-free: the pane entry loads it.

// owned.json stays small: the app-server plus the newest completion helpers
export const MAX_HELPER_GROUPS = 32

/**
 * Whether group signals still reach this launch only. A pgid cannot be reused
 * while any member lives, and a new group with that number needs a live
 * leader with that pid, so only a leader pid of a different identity (pid
 * reuse) or another boot rules the group out. A gone leader does not: its
 * live members must not be stranded.
 * @param {Object} group - `{ pgid, leader_pid, start_time }`
 * @param {string|null} [boot] - Boot id the group was recorded under
 * @param {Object} [seams] - `boot_id`, `identity` readers
 * @returns {boolean}
 */
export const group_is_ours = ( { pgid, leader_pid = pgid, start_time }, boot = null, { boot_id = get_boot_id, identity = get_process_identity } = {} ) => {
    if( !Number.isSafeInteger( pgid ) || pgid <= 1 || !start_time ) return false
    if( boot && boot !== boot_id() ) return false
    const current = identity( leader_pid )
    return !current || current === start_time
}

/** Whether any process of the group still exists (signal 0). */
const has_members = ( pgid, kill ) => {
    try {
        kill( -pgid, 0 )
        return true
    } catch {
        return false
    }
}

/**
 * The owned groups after a spawn: ended or foreign groups dropped, the new
 * one appended, completion helpers capped to the newest MAX_HELPER_GROUPS.
 * Helpers spawn on every notify/identity call, so the list must prune itself.
 * @param {Object[]} groups - Current `{ role, pgid, start_time }` entries
 * @param {Object} spawned - on_spawn payload `{ role, pid, pgid, start_time }`
 * @param {Object} [seams] - `kill`, `boot_id`, `identity`
 * @returns {Object[]} Next groups
 */
export const next_groups = ( groups = [], { role, pgid, start_time }, {
    kill = ( pid, signal ) => process.kill( pid, signal ),
    ...identity_seams
} = {} ) => {

    const live = groups.filter( group => group.pgid !== pgid && has_members( group.pgid, kill ) && group_is_ours( group, null, identity_seams ) )
    const all = Number.isSafeInteger( pgid ) && start_time ? [ ...live, { role, pgid, start_time } ] : live

    // Keep every app-server; only the newest helpers
    const helpers = all.filter( group => group.role !== `codex-app-server` )
    const kept_helpers = new Set( helpers.slice( -MAX_HELPER_GROUPS ) )
    return all.filter( group => group.role === `codex-app-server` || kept_helpers.has( group ) )

}
