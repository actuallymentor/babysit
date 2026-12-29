/**
 * The board's repository filter. `ticked` is a list of repo display names, as on the cards;
 * none ticked shows everything. Pure (no store, no DOM), so node tests can import it.
 */

/**
 * The board with only the ticked repositories on it.
 * @param {Object} board
 * @param {Object<string, Object[]>} board.columns - `needs`, `working`, `idle` → thread rows (`repo`)
 * @param {Object[]} board.failed - Queued launches that could not start (`repo_name`); they need you too
 * @param {Object[]} board.queued - Launches still waiting (`repo_name`)
 * @param {string[]} ticked - Repo display names
 * @returns {{ columns: Object, failed: Object[], queued: Object[], needs: number, shown: number, missed: number, repos: { name: string, threads: number }[] }}
 *     The same three, filtered; how many need you and how many show; `missed` = how many need you out of sight;
 *     `repos` = what the filter lists: every repo on the board, and the ticked ones that left it
 */
export const filter_board = ( { columns, failed, queued }, ticked ) => {

    // A launch without a repository has nothing to tick: it always shows
    const shows = name => !ticked.length || !name || ticked.includes( name )
    const rows = Object.values( columns ).flat()

    const threads = new Map( ticked.map( name => [ name, 0 ] ) )
    const names = [ ...rows.map( row => row.repo ), ...[ ...failed, ...queued ].map( entry => entry.repo_name ) ]
    names.filter( Boolean ).forEach( name => threads.set( name, ( threads.get( name ) || 0 ) + 1 ) )

    const filtered = {
        columns: Object.fromEntries( Object.entries( columns ).map( ( [ column, list ] ) => [ column, list.filter( row => shows( row.repo ) ) ] ) ),
        failed: failed.filter( entry => shows( entry.repo_name ) ),
        queued: queued.filter( entry => shows( entry.repo_name ) ),
    }
    const needs = filtered.columns.needs.length + filtered.failed.length

    return {
        ...filtered,
        needs,
        shown: Object.values( filtered.columns ).flat().length + filtered.failed.length + filtered.queued.length,
        missed: columns.needs.length + failed.length - needs,
        repos: [ ...threads ].map( ( [ name, count ] ) => ( { name, threads: count } ) ).sort( ( first, second ) => first.name.localeCompare( second.name ) ),
    }

}

/** Tick a repository, or untick it. */
export const toggle_repo = ( ticked, name ) => ticked.includes( name ) ? ticked.filter( other => other !== name ) : [ ...ticked, name ]
