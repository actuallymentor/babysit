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
export const settle_rows = ( remembered, rows, tier_of, margin_ms = ROW_MARGIN_MS, score = row => row.recent_at || 0 ) => {

    const by_id = new Map( rows.map( row => [ row.thread_id, row ] ) )
    const known = row => score( row ) !== null && score( row ) !== undefined

    // Must `second` sit above `first`? Tier first, then a clear lead; unknown never moves
    const outranks = ( second, first ) => tier_of( second ) !== tier_of( first )
        ? tier_of( second ) < tier_of( first )
        : known( second ) && known( first ) && score( second ) - score( first ) > margin_ms
    const ahead = ( row, other ) => tier_of( row ) < tier_of( other )
        || tier_of( row ) === tier_of( other ) && known( row ) && ( !known( other ) || score( row ) > score( other ) )

    const kept = [ ...new Set( remembered ) ].filter( id => by_id.has( id ) ).map( id => by_id.get( id ) )
    const fresh = rows.filter( row => !kept.includes( row ) )
    const order = fresh.reduce( ( list, row ) => {
        const at = list.findIndex( other => ahead( row, other ) )
        return at < 0 ? [ ...list, row ] : [ ...list.slice( 0, at ), row, ...list.slice( at ) ]
    }, kept )

    // Each swap fixes one inversion of (tier, recency), so the passes end
    let moved = true
    while( moved ) {
        moved = false
        for( let index = 1; index < order.length; index++ ) {
            if( !outranks( order[ index ], order[ index - 1 ] ) ) continue
            order.splice( index - 1, 2, order[ index ], order[ index - 1 ] )
            moved = true
        }
    }
    return order

}
