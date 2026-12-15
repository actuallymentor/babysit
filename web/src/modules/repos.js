/**
 * Repo identity on cards: a stable tint per repo, and one repo order shared
 * by the board columns so a repo's cards come in the same relative order.
 */

/**
 * Eight oklch hues for repo pills. The warm sector (red → yellow) is left out
 * on purpose: it belongs to the status glyphs and the note chip.
 * Lightness and chroma come from the theme (`--repo-fill`, `--repo-ink`).
 * Eight is few on purpose (each tuned for contrast): several repos can share
 * a hue. The name on the pill is the identity, the tint is only a hint.
 */
export const REPO_HUES = [ 335, 305, 275, 245, 215, 190, 165, 135 ]

/**
 * The repo's hue: a hash of its name, so it is the same on every card,
 * every device and every reload (two checkouts of one repo included), with nothing stored.
 * @param {string} [name] - Repo display name
 * @returns {number} oklch hue
 */
export const repo_hue = name => {

    // FNV-1a: tiny, and spreads short similar names well
    let hash = 2166136261
    for( const char of name || `` ) hash = Math.imul( hash ^ char.codePointAt( 0 ), 16777619 )

    return REPO_HUES[ ( hash >>> 0 ) % REPO_HUES.length ]

}

/** The key a card's repo is known by; a group card goes by its first member's. */
export const repo_of = item => {
    const row = item.group ? item.rows[ 0 ] : item
    return row?.repo_key || row?.repo || ``
}

/** Display name of a card's repo, for the alphabetical tail of the order. */
const name_of = item => ( item.group ? item.rows[ 0 ] : item )?.repo || ``

/**
 * Order the following columns by the lead column's repos.
 * The lead column (Needs you) keeps its priority order untouched. Its repos,
 * in order of first appearance, come first in every other column; repos with
 * nothing in the lead follow alphabetically, so they don't reshuffle when
 * recency changes. Inside a repo, cards keep their column's own order.
 * @param {Object[]} lead - The ranked lead column (rows or group items)
 * @param {Object[][]} rest - The other columns, each already in its own order
 * @returns {Object[][]} The other columns, repo-ordered
 */
export const order_by_repo = ( lead, rest ) => {

    const place = new Map()
    for( const item of lead ) if( !place.has( repo_of( item ) ) ) place.set( repo_of( item ), place.size )

    const others = rest.flat().filter( item => !place.has( repo_of( item ) ) )
    others.sort( ( first, second ) => name_of( first ).localeCompare( name_of( second ) ) || repo_of( first ).localeCompare( repo_of( second ) ) )
    for( const item of others ) if( !place.has( repo_of( item ) ) ) place.set( repo_of( item ), place.size )

    // Array sort is stable, so ties keep the column's order
    return rest.map( items => [ ...items ].sort( ( first, second ) => place.get( repo_of( first ) ) - place.get( repo_of( second ) ) ) )

}
