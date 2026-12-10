/**
 * Calm ordering for the sidebar: repo groups keep their place until a repo is
 * clearly fresher than the one above it, and nothing reorders while the person
 * is pointing at the list. Pure functions, no imports, unit-tested.
 */

/** A repo passes the group directly above only when this much fresher. */
export const GROUP_MARGIN_MS = 30 * 60_000

/**
 * Next repo-group order from the remembered one.
 *   - groups that vanished drop out; the rest keep their remembered place
 *   - new repos insert by recency (above the first older group)
 *   - bubble passes: a group moves above its upper neighbour only when its
 *     latest activity is more than `margin_ms` fresher, repeated until stable
 * @param {string[]} remembered - Group keys in the order last shown
 * @param {{ key: string, recent_at: number }[]} groups - Current groups with their latest activity (epoch ms)
 * @param {number} [margin_ms=GROUP_MARGIN_MS] - Freshness a group needs to pass the one above
 * @returns {string[]} Group keys, top first
 */
export const settle_groups = ( remembered, groups, margin_ms = GROUP_MARGIN_MS ) => {

    const recent = new Map( groups.map( ( { key, recent_at } ) => [ key, recent_at || 0 ] ) )
    const kept = [ ...new Set( remembered ) ].filter( key => recent.has( key ) )

    // New repos slot in above the first remembered group that is older
    const fresh = groups.filter( ( { key } ) => !kept.includes( key ) ).sort( ( first, second ) => recent.get( second.key ) - recent.get( first.key ) )
    const inserted = fresh.reduce( ( order, { key } ) => {
        const at = order.findIndex( other => recent.get( other ) < recent.get( key ) )
        return at < 0 ? [ ...order, key ] : [ ...order.slice( 0, at ), key, ...order.slice( at ) ]
    }, kept )

    // Every swap removes one recency inversion, so the passes always end
    const order = [ ...inserted ]
    let moved = true
    while( moved ) {
        moved = false
        for( let index = 1; index < order.length; index++ ) {
            if( recent.get( order[ index ] ) - recent.get( order[ index - 1 ] ) <= margin_ms ) continue
            order.splice( index - 1, 2, order[ index ], order[ index - 1 ] )
            moved = true
        }
    }

    return order

}

/**
 * Keep items in the order they were last shown; items not shown before go
 * after, in their own order. Used while reordering is frozen.
 * @param {string[]} shown - Keys in the order last shown
 * @param {Array} items - Current items
 * @param {Function} [key_of] - Item → key
 * @returns {Array} Items, reordered
 */
export const hold_order = ( shown, items, key_of = item => item ) => {
    const place = new Map( shown.map( ( key, index ) => [ key, index ] ) )
    const rank = ( item, index ) => place.has( key_of( item ) ) ? place.get( key_of( item ) ) : shown.length + index
    return items
        .map( ( item, index ) => ( { item, rank: rank( item, index ) } ) )
        .sort( ( first, second ) => first.rank - second.rank )
        .map( ( { item } ) => item )
}

/** A thread passes the row directly above only when this much fresher. */
export const ROW_MARGIN_MS = 5 * 60_000

/**
 * Next row order inside one list, from the order last shown. Like
 * `settle_groups`, but rows also carry a tier (pinned first, then the State
 * sort's column) that always wins: a row in a better tier moves up at once,
 * inside a tier it passes its upper neighbour only when more than `margin_ms`
 * fresher. New rows slot in where their tier and recency put them.
 * `score` swaps recency for another "higher goes first" key (loops: the
 * sooner next run); a null score is unknown: that row holds its place and
 * new ones slot in below the known.
 * @param {string[]} remembered - Thread ids in the order last shown
 * @param {Object[]} rows - Current rows (`thread_id`, `recent_at`)
 * @param {Function} tier_of - Row → number, lower first
 * @param {number} [margin_ms=ROW_MARGIN_MS]
 * @param {Function} [score] - Row → number (higher first) or null; defaults to recency
 * @returns {Object[]} Rows, top first
 */
export const settle_rows = ( remembered, rows, tier_of, margin_ms = ROW_MARGIN_MS, score_of = row => row.recent_at || 0 ) => {

    const by_id = new Map( rows.map( row => [ row.thread_id, row ] ) )
    const scores = new Map( rows.map( row => [ row, score_of( row ) ?? null ] ) )
    const score = row => scores.get( row )
    const known = row => score( row ) !== null

    const ahead = ( row, other ) => tier_of( row ) < tier_of( other )
        || tier_of( row ) === tier_of( other ) && known( row ) && ( !known( other ) || score( row ) > score( other ) )

    const kept = [ ...new Set( remembered ) ].filter( id => by_id.has( id ) ).map( id => by_id.get( id ) )
    const fresh = rows.filter( row => !kept.includes( row ) )
    // Tiers win at once (stable, so the order inside a tier is kept)
    const by_tier = list => list.map( ( row, index ) => ( { row, index } ) )
        .sort( ( first, second ) => tier_of( first.row ) - tier_of( second.row ) || first.index - second.index )
        .map( ( { row } ) => row )
    const insert = ( list, row ) => {
        const at = list.findIndex( other => ahead( row, other ) )
        return at < 0 ? [ ...list, row ] : [ ...list.slice( 0, at ), row, ...list.slice( at ) ]
    }

    // Unknown scores hold their slot; the known rows (new ones slotted in among
    // them) settle around them, passing the known row above only with a clear lead
    const movable = fresh.filter( known ).reduce( insert, by_tier( kept.filter( known ) ) )
    const outranks = ( second, first ) => tier_of( second ) === tier_of( first ) && score( second ) - score( first ) > margin_ms

    // Each swap fixes one inversion, so the passes end
    let moved = true
    while( moved ) {
        moved = false
        for( let index = 1; index < movable.length; index++ ) {
            if( !outranks( movable[ index ], movable[ index - 1 ] ) ) continue
            movable.splice( index - 1, 2, movable[ index ], movable[ index - 1 ] )
            moved = true
        }
    }

    // Refill: unknown rows at their old index, extra known rows after, new unknown rows last
    let next = 0
    const refilled = kept.map( row => known( row ) ? movable[ next++ ] : row )
    const order = [ ...refilled, ...movable.slice( next ), ...fresh.filter( row => !known( row ) ) ]

    return by_tier( order )

}
