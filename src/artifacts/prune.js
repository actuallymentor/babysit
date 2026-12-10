import { dismiss_ask } from '../asks/store.js'
import { list_stored_sessions } from '../sessions/store.js'
import { list_sessions } from '../tmux/session.js'
import { ARTIFACTS_DIR, ASKS_DIR, THREADS_DIR } from '../utils/paths.js'
import { WEB_BRIDGE_DIR, web_bridge_paths } from '../web_bridge/paths.js'
import { group_threads, thread_states } from '../web_host/publisher.js'
import { mutate_artifact_index, read_artifact_index, remove_answers, remove_tree } from './store.js'

/**
 * `babysit prune`: artifacts of closed threads. A live or archived thread's
 * artifacts are served and never offered; a closed (or forgotten) thread's
 * are kept but unserved until its age passes the policy. Deletion
 * re-checks every candidate under the index lock with fresh thread state,
 * so a resume that raced the prompt wins.
 */

const DAY_MS = 24 * 60 * 60 * 1_000
// Only threads known to be closed: unknown liveness never deletes
const RECLAIMABLE = [ `closed` ]

const default_seams = {
    root: ARTIFACTS_DIR,
    asks_root: ASKS_DIR,
    threads_root: THREADS_DIR,
    bridge_dir: WEB_BRIDGE_DIR,
    sessions: () => list_stored_sessions(),
    // strict: a tmux failure throws instead of looking like "nothing is live"
    live_tmux: async () => new Set( ( await list_sessions( { strict: true } ) ).map( session => session.name ) ),
}

const state_reader = async seams => thread_states( group_threads( seams.sessions() ), await seams.live_tmux(), seams.threads_root )

/**
 * Artifacts of closed threads older than the policy.
 * @param {{ mode: 'days'|'all', days?: number }} policy - Same policy as clones
 * @param {Object} [options] - Seams + `now`
 * @returns {Promise<Object[]>} Index entries
 */
export const closed_artifacts = async ( policy, { now = Date.now(), ...overrides } = {} ) => {
    const seams = { ...default_seams, ...overrides }
    const { artifacts } = read_artifact_index( { root: seams.root } )
    if( !artifacts.length ) return []
    const state_of = await state_reader( seams )
    const cutoff = policy.mode === `all` ? Infinity : now - policy.days * DAY_MS
    return artifacts.filter( artifact => RECLAIMABLE.includes( state_of( artifact.thread_id ) ) && Date.parse( artifact.created_at ) <= cutoff )
}

/**
 * Delete the given artifacts if they are still unserved.
 * @param {string[]} ids - From closed_artifacts
 * @param {Object} [options] - Seams
 * @returns {Promise<number>} Artifacts deleted
 */
export const prune_closed_artifacts = async ( ids, overrides = {} ) => {
    const seams = { ...default_seams, ...overrides }
    const state_of = await state_reader( seams )
    const wanted = new Set( ids )
    let removed = []
    mutate_artifact_index( document => {
        removed = document.artifacts.filter( artifact => wanted.has( artifact.id ) && RECLAIMABLE.includes( state_of( artifact.thread_id ) ) )
        document.artifacts = document.artifacts.filter( artifact => !removed.includes( artifact ) )
    }, { root: seams.root } )
    for( const artifact of removed ) {
        remove_tree( web_bridge_paths( seams.bridge_dir ).artifacts, artifact.id )
        remove_answers( artifact.id, { root: seams.root } )
        if( artifact.ask_id && artifact.repo_key ) {
            try {
                dismiss_ask( artifact.repo_key, artifact.ask_id, { root: seams.asks_root } )
            } catch {
                // Already answered or dismissed
            }
        }
    }
    return removed.length
}
