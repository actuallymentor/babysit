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
