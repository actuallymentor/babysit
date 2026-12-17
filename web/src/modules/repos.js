/**
 * Repo identity on cards: a stable tint per repo, and one repo order shared
 * by Working and Idle so a repo's cards come in the same relative order.
 */

/**
 * Nine oklch hues for repo pills, spread around the whole wheel (~40° apart)
 * so no two read alike: pink, coral, olive, green, teal, sky, blue, violet, plum.
 * Only two sit in the blue sector on purpose: blues are the hardest to tell apart.
 * Lightness and chroma come from the theme (`--repo-fill`, `--repo-ink`).
 */
export const REPO_HUES = [ 350, 40, 100, 145, 185, 225, 265, 300, 325 ]

// FNV-1a: tiny, and spreads short similar names well
const hash_of = name => {
    let hash = 2166136261
    for( const char of name || `` ) hash = Math.imul( hash ^ char.codePointAt( 0 ), 16777619 )
    return hash >>> 0
}

/**
 * The repo's preferred hue: a hash of its name, so it is the same on every
 * device and reload with nothing stored. Used alone when no repo list is known.
 * @param {string} [name] - Repo display name
 * @returns {number} oklch hue
 */
export const repo_hue = name => REPO_HUES[ hash_of( name ) % REPO_HUES.length ]

/**
 * Hues for a set of repos, never sharing one until the palette runs out.
 * Each repo (alphabetically) takes its hashed hue, or the next free one,
 * so a repo keeps its color unless a newcomer claims it first.
 * Past nine repos the palette starts over.
 * @param {string[]} names - Repo display names (duplicates and blanks ignored)
 * @returns {Map<string, number>} name → oklch hue
 */
export const repo_hues = names => {

    const hues = new Map()
    let taken = new Set()

    for( const name of [ ...new Set( names.filter( Boolean ) ) ].sort() ) {

        // Palette used up: a new round, still avoiding the hash collisions within it
        if( taken.size === REPO_HUES.length ) taken = new Set()

        // Preferred slot, then probe forward to the first free one
        let slot = hash_of( name ) % REPO_HUES.length
        while( taken.has( slot ) ) slot = ( slot + 1 ) % REPO_HUES.length

        taken.add( slot )
        hues.set( name, REPO_HUES[ slot ] )

    }

    return hues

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
