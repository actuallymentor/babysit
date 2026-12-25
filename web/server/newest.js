// About three phone screens of conversation: a quarter second at 50 KB/s
const NEWEST_CHARS = 24_000
// What arrived since the last visit comes along, up to this
const UNSEEN_CHARS = 120_000
const MIN_ENTRIES = 6
const MAX_TURN = 12

/**
 * A thread document with only its newest entries: what fits a first look on a
 * slow line. `partial: true` says there is more. A short thread comes back whole.
 * @param {Object} thread - Published thread document
 * @param {Object} [reach]
 * @param {string} [reach.from] - Oldest entry the app shows: it keeps that one, unless too much arrived since the last visit
 * @param {number} [reach.since] - When this reader last read the thread (epoch ms)
 * @returns {Object}
 */
export const newest = ( thread, { from = null, since = null } = {} ) => {

    const entries = Array.isArray( thread.entries ) ? thread.entries : []
    // OpenCode journals epoch ms, the others ISO strings
    const unseen = ( { at } ) => since > 0 && ( typeof at === `number` ? at : Date.parse( at ) ) > since
    let start = entries.length
    let chars = 0
    while( start > 0 ) {
        const entry = entries[ start - 1 ]
        const room = entries.length - start < MIN_ENTRIES || chars < ( unseen( entry ) ? UNSEEN_CHARS : NEWEST_CHARS )
        if( !room ) break
        chars += JSON.stringify( entry ).length
        start--
    }

    // Back after a long run: a fresh start, not everything since
    const arrived = entries.reduce( ( total, entry ) => unseen( entry ) ? total + JSON.stringify( entry ).length : total, 0 )
    const shown = from && arrived <= UNSEEN_CHARS ? entries.findIndex( entry => entry.id === from ) : -1
    if( shown >= 0 && shown < start ) start = shown
    // Begin at a prompt, so the first card isn't half a turn
    else for( let back = 0; back < MAX_TURN && start >= back; back++ ) if( entries[ start - back ]?.kind === `user` ) {
        start -= back
        break
    }

    return start === 0 ? thread : { ...thread, entries: entries.slice( start ), tools: [], partial: true }

}
