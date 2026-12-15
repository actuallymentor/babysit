/**
 * Repo identity on cards: a stable tint per repo, and one repo order shared
 * by every board column so a repo's cards line up side by side.
 */

/**
 * Eight oklch hues for repo pills. The warm sector (red → yellow) is left out
 * on purpose: it belongs to the status glyphs and the note chip.
 * Lightness and chroma come from the theme (`--repo-fill`, `--repo-ink`).
 */
export const REPO_HUES = [ 350, 320, 290, 260, 230, 200, 175, 130 ]

/**
 * The repo's hue: a hash of its key, so it is the same on every card,
 * every device and every reload, with nothing stored.
 * @param {string} [key] - repo_key (falls back to the display name upstream)
 * @returns {number} oklch hue
 */
export const repo_hue = ( key = `` ) => {

    // FNV-1a: tiny, and spreads short similar names well
    let hash = 2166136261
    for( const char of key ) hash = Math.imul( hash ^ char.codePointAt( 0 ), 16777619 )

    return REPO_HUES[ ( hash >>> 0 ) % REPO_HUES.length ]

}

/** The key a row's repo is known by; a group card goes by its first member's. */
export const repo_of = item => {
    const row = item.group ? item.rows[ 0 ] : item
    return row?.repo_key || row?.repo || ``
}

/**
 * Order each column by repo, with one repo order for all columns.
 * A repo ranks where its first card shows up reading the columns left to right,
 * so the top of the first column (the most pressing need) stays on top.
 * Inside a repo, cards keep their column's own order.
 * @param {Object[][]} columns - Rows (or group items) per column, each already in its own order
 * @returns {Object[][]} Same columns, cards grouped by repo
 */
export const order_by_repo = columns => {

    const place = new Map()
    for( const row of columns.flat() ) if( !place.has( repo_of( row ) ) ) place.set( repo_of( row ), place.size )

    // Array sort is stable, so ties keep the column's order
    return columns.map( rows => [ ...rows ].sort( ( first, second ) => place.get( repo_of( first ) ) - place.get( repo_of( second ) ) ) )

}
