import { hostname } from 'os'

import { lock_owner_is_stale } from '../sessions/lock.js'

/**
 * When a queued launch may start. Pure rules over facts the dispatcher
 * gathers, so each one is testable on its own.
 *
 * The one principle: "unknown" is never "closed". A thread that crashed, is
 * restarting or is still starting counts as open, and a launch behind it waits.
 */

const MAX_CHAIN = 64

/**
 * Whether a launch was closed by a restart that has not brought the thread
 * back: closed for one, or a failed attempt that followed one. A person's own
 * close (or Dismiss) always ends it.
 * @param {Object|null} session - The thread's newest launch
 * @param {Function} load - ( babysit_id ) => record | null
 * @returns {boolean}
 */
export const is_unfinished_restart = ( session, load ) => {
    let current = session
    for( let step = 0; current && step < MAX_CHAIN; step++ ) {
        if( current.expected_open !== false || current.close_reason === `user` ) return false
        if( current.close_reason === `restart` ) return true
        if( current.status !== `failed` || !current.resumed_from ) return false
        current = load( current.resumed_from )
    }
    // The cause is out of sight (no record, or further back than anyone looks): not known to be closed
    return Boolean( session )
}

/** The launch that speaks for a thread: the newest one nothing replaced. */
export const leaf_of = launches => launches.find( session => !session.superseded_by ) || launches[ 0 ] || null

/**
 * What a thread is doing, or null when it is closed.
 * @param {Object[]} launches - Its launch records, newest first
 * @param {Object} facts
 * @param {Set<string>} facts.live - Live tmux session names
 * @param {boolean} [facts.starting=false] - A launch, resume or restart of it is under way
 * @param {Function} facts.load - ( babysit_id ) => record | null
 * @param {string} [facts.host] - This machine
 * @returns {'running'|'starting'|'restarting'|'crashed'|null}
 */
export const thread_state = ( launches, { live, starting = false, load, host = hostname() } ) => {

    if( launches.some( session => session.tmux_session && live.has( session.tmux_session ) ) ) return `running`
    if( starting ) return `starting`

    const leaf = leaf_of( launches )
    // Another machine's record says nothing here
    if( !leaf || leaf.host && leaf.host !== host ) return null

    if( leaf.expected_open === true ) {
        const booting = leaf.status === `preparing` && leaf.launch_owner && !lock_owner_is_stale( leaf.launch_owner )
        return booting ? `starting` : `crashed`
    }
    return !leaf.archived_at && is_unfinished_restart( leaf, load ) ? `restarting` : null

}

const in_scope = ( entry, thread ) => thread.owner === entry.owner
    // A start whose folder is unknown could be anywhere: it counts everywhere
    && ( entry.when.scope === `everywhere` || !thread.workspace || !entry.repo?.workspace || thread.workspace === entry.repo?.workspace )

const waits = {

    // Loops run until someone stops them, so they never hold this up
    all_closed: ( entry, { threads, entries, is_loop } ) => ( { waiting_on: [
        // Its own agents that already run (the rest of a group is retried) do not hold it either
        ...threads.filter( thread => in_scope( entry, thread ) && !entry.launched?.includes( thread.thread_id ) && !is_loop( thread ) ).map( thread => ( { kind: `thread`, ...thread } ) ),
        // Launches on their way up count too: that is what keeps a line of these one at a time
        ...entries
            .filter( other => other.id !== entry.id && other.state === `launching` && in_scope( entry, { owner: other.owner, workspace: other.repo?.workspace } ) )
            .map( other => ( { kind: `entry`, id: other.id } ) ),
    ] } ),

    threads: ( { when }, { threads, entries, known } ) => ( {
        waiting_on: [
            ...threads.filter( thread => when.thread_ids?.includes( thread.thread_id ) ).map( thread => ( { kind: `thread`, ...thread } ) ),
            ...entries.filter( other => when.entry_ids?.includes( other.id ) ).map( other => ( { kind: `entry`, id: other.id } ) ),
        ],
        // Closed threads keep their record: without one there is nothing to say it closed
        unknown: !when.thread_ids?.length && !when.entry_ids?.length ? `What it waited for is gone; edit it or launch it now`
            : when.thread_ids?.some( id => !known.has( id ) ) ? `A thread it waits for has no record on the host; edit it or launch it now` : null,
    } ),

    pulls: ( { when, slug, updated_at }, { polls } ) => {
        const poll = polls.get( slug )
        const open = ( poll?.pulls || [] ).filter( pull => !when.numbers || when.numbers.includes( pull.number ) )
        // Only an answer asked for after this was queued counts. How old it may be is the dispatcher's
        // to say: it asks again right before a start
        const usable = poll?.pulls && !poll.error && poll.started_at >= Date.parse( updated_at )
        // A picked one missing from the list proves nothing: GitHub has to say it is closed
        const unsure = usable && !open.length && when.numbers?.find( number => !poll.closed.has( number ) )
        return { waiting_on: open.map( ( { number, title } ) => ( { kind: `pull`, number, title } ) ), unknown: !usable ? poll?.error || `Checking GitHub` : unsure ? poll.doubts.get( unsure ) || `Checking GitHub` : null }
    },

    at: ( { when }, { now } ) => ( { waiting_on: now >= Date.parse( when.at ) ? [] : [ { kind: `at`, at: when.at } ] } ),

}

/**
 * Whether a queued launch may start now, and what still holds it.
 * @param {Object} entry - Queue entry
 * @param {Object} facts
 * @param {Object[]} facts.threads - Open threads: `{ thread_id, name, owner, workspace, state }`
 * @param {Set<string>} facts.known - Threads the host has a record of, open or closed
 * @param {Object[]} facts.entries - Every queue entry
 * @param {Function} facts.is_loop - ( thread ) => boolean
 * @param {Map} facts.polls - `owner/repo` → `{ started_at, finished_at, pulls, closed: Set, doubts: Map, error }`
 * @param {string|null} facts.problem - Why the thread facts cannot be trusted
 * @param {number} facts.now - Epoch ms
 * @returns {{ ready: boolean, waiting_on: Object[], note: string|null }}
 */
export const check_when = ( entry, facts ) => {
    const { waiting_on, unknown = null } = waits[ entry.when.kind ]( entry, facts )
    const about_threads = [ `all_closed`, `threads` ].includes( entry.when.kind )
    const note = about_threads && facts.problem || unknown
    return { ready: !waiting_on.length && !note, waiting_on, note: note || null }
}
