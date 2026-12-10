/**
 * Per-section sidebar views: each section sorts and groups on its own.
 * Threads keeps its original prefs (`view.sort`, `view.group_repo`) so older
 * clients and the palette stay in step; the other sections live in the
 * top-level prefs key `sections`, so a host that predates it refuses only
 * section changes, never a plain view patch. Pure, so node tests can import it.
 */

const pins_first = ( first, second ) => Number( Boolean( second.pinned ) ) - Number( Boolean( first.pinned ) )
// A woken snooze is a reminder you set: it leads whatever the sort
const woke_first = ( first, second ) => Number( second.needs === `woke` ) - Number( first.needs === `woke` )
const newest = ( first, second ) => ( second.recent_at || 0 ) - ( first.recent_at || 0 )
// Normalized fleet times are epoch ms; queue times (next_at) stay ISO strings
const time = value => typeof value === `number` ? value : value ? Date.parse( value ) || 0 : 0
// Missing values sort last on ascending keys
const ascending = ( first, second ) => ( first ?? Infinity ) - ( second ?? Infinity )

/**
 * The sections with their own view, their sorts (first = default) and
 * whether they group by repo out of the box. Needs you stays a ranked list.
 */
export const SECTION_VIEWS = {
    needs: { group_repo: false, sorts: [ [ `rank`, `Priority` ], [ `recent`, `Recent` ] ] },
    threads: { group_repo: true, sorts: [ [ `recent`, `Recent` ], [ `state`, `State` ] ] },
    loops: { group_repo: true, sorts: [ [ `next`, `Next run` ], [ `recent`, `Recent` ], [ `state`, `State` ] ] },
    archive: { group_repo: true, sorts: [ [ `archived`, `Archived` ], [ `wake`, `Wakes next` ], [ `size`, `Size` ] ] },
}

/** Section ids stored under prefs `sections` (Threads lives in `view`). */
export const SECTION_IDS = [ `needs`, `loops`, `archive` ]

/** Sort keys one section accepts. */
export const sort_keys = id => SECTION_VIEWS[ id ].sorts.map( ( [ key ] ) => key )

/**
 * One stored section view, cleaned: unknown sorts fall back to the default.
 * @param {string} id - Section id from SECTION_IDS
 * @param {Object} [raw] - Stored `{ sort, group_repo }`
 */
export const normalize_section = ( id, raw = {} ) => ( {
    sort: sort_keys( id ).includes( raw?.sort ) ? raw.sort : sort_keys( id )[ 0 ],
    group_repo: typeof raw?.group_repo === `boolean` ? raw.group_repo : SECTION_VIEWS[ id ].group_repo,
} )

/**
 * A section's effective view.
 * @param {Object} prefs - Normalized prefs
 * @param {string} id - Section id
 * @returns {{ sort: string, group_repo: boolean }}
 */
export const section_view = ( prefs, id ) => id === `threads`
    ? { sort: prefs.view.sort, group_repo: prefs.view.group_repo }
    : normalize_section( id, prefs.sections?.[ id ] )

/**
 * The prefs patch for changing one section, ready for patch_prefs. Only
 * the changed field travels: the host merges `sections` per id and field,
 * so a stale device never reverts another section or another field.
 * @param {Object} prefs - Normalized prefs
 * @param {string} id - Section id
 * @param {Object} patch - `{ sort?, group_repo? }`
 */
export const patch_section = ( prefs, id, patch ) => id === `threads`
    ? { view: { ...prefs.view, ...patch } }
    : { sections: { [ id ]: patch } }

/**
 * Merge per section id, then per field: the host's rule, mirrored for
 * optimistic prefs.
 * @param {Object} [base] - Stored sections
 * @param {Object} [patch] - Changed sections
 */
export const merge_sections = ( base = {}, patch = {} ) => ( {
    ...base,
    ...Object.fromEntries( Object.entries( patch ).map( ( [ id, section ] ) => [ id, { ...base[ id ], ...section } ] ) ),
} )

// ── Sorting ─────────────────────────────────────────────────────────

/**
 * Sort Needs you: Priority keeps the server's rank; Recent is newest first,
 * woken snoozes ahead either way.
 * @param {Object[]} rows - Ranked rows
 * @param {string} sort - `rank` or `recent`
 */
export const sort_needs = ( rows, sort ) => sort === `recent` ? [ ...rows ].sort( ( first, second ) => woke_first( first, second ) || newest( first, second ) ) : rows

// A loop's next run: its countdown, else its next timed item
const next_run = row => time( row.session?.queue?.loop_at || row.session?.queue?.next_at ) || null

/**
 * Sort loops by their next known run (the host's loop_at, else a timed
 * item; pins first); runs with no published
 * time go last, newest first. Recent and State use the Threads sorter.
 * @param {Object[]} rows - Loop rows
 * @param {Function} sort_rows - triage.sort_rows, for `recent` and `state`
 * @param {string} sort - `next`, `recent` or `state`
 */
export const sort_loops = ( rows, sort_rows, sort ) => sort !== `next`
    ? sort_rows( rows, sort )
    : [ ...rows ].sort( ( first, second ) => pins_first( first, second )
        || ascending( next_run( first ), next_run( second ) )
        || newest( first, second ) )

/**
 * Calm-order score for the Next run sort: sooner runs score higher; a loop
 * without a countdown (running, a dialog, something queued first) is unknown,
 * so it holds its place mid-run. Only `loop_at`: a timed item's `next_at`
 * standing in once the countdown clears would move it.
 * @param {Object} row - Loop row
 * @returns {number|null}
 */
export const next_score = row => time( row.session?.queue?.loop_at ) ? -time( row.session.queue.loop_at ) : null

/**
 * Sort archived threads: last archived first, soonest wake first, or
 * largest kept clone first.
 * @param {Object[]} threads - Archived fleet history entries
 * @param {string} sort - `archived`, `wake` or `size`
 */
export const sort_archive = ( threads, sort ) => {
    const archived_at = thread => time( thread.archived?.at || thread.closed_at )
    const by_archived = ( first, second ) => archived_at( second ) - archived_at( first )
    const by = {
        archived: by_archived,
        wake: ( first, second ) => ascending( time( first.archived?.wake_at ) || null, time( second.archived?.wake_at ) || null ) || by_archived( first, second ),
        size: ( first, second ) => ( second.disk_bytes ?? -1 ) - ( first.disk_bytes ?? -1 ) || by_archived( first, second ),
    }
    return [ ...threads ].sort( by[ sort ] || by_archived )
}

// ── Grouping ────────────────────────────────────────────────────────

/**
 * Repo label from a directory: its last segment. Workspace folders (a folder of
 * repos, ~/dev) read `dev · all repos`.
 * @param {string} directory - Host's compact directory label
 * @param {string} [kind] - workspace_kind of the thread
 */
export const repo_label = ( directory, kind ) => {
    const name = ( directory || `` ).split( `/` ).filter( Boolean ).pop() || `Unknown repo`
    return kind === `workspace` ? `${ name } · all repos` : name
}

/**
 * Group closed threads per repo, keeping their order; groups ordered by
 * their first thread. Same shape as triage.group_rows.
 * @param {Object[]} threads - Fleet history entries
 * @returns {{ key: string, name: string, rows: Object[] }[]}
 */
export const group_closed = threads => {
    const groups = new Map()
    threads.forEach( thread => {
        const key = thread.repo_key || thread.directory || `unknown`
        const group = groups.get( key ) || { key, name: repo_label( thread.directory, thread.workspace_kind ), workspace: thread.workspace_kind === `workspace`, rows: [] }
        group.rows.push( thread )
        groups.set( key, group )
    } )
    return [ ...groups.values() ]
}
