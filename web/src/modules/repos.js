/**
 * Repo identity on cards: a stable tint per repo, and one repo order shared
 * by Working and Idle so a repo's cards come in the same relative order.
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

/** The name a card's repo goes by; a group card goes by its first member's. */
export const repo_of = item => {
    const row = item.group ? item.rows[ 0 ] : item
    return row?.repo || row?.repo_key || ``
}

/**
 * Order a column's cards by repo name, so Working and Idle share one steady
 * repo order (Needs you keeps its priority ranking and is never passed here).
 * Alphabetical on purpose: blocks only move when repos come or go, not when
 * another column changes. Inside a repo, cards keep the column's own order.
 * @param {Object[]} items - Rows or group items, already in the column's order
 * @returns {Object[]} A sorted copy
 */
export const order_by_repo = items => [ ...items ].sort( ( first, second ) => repo_of( first ).localeCompare( repo_of( second ) ) )
