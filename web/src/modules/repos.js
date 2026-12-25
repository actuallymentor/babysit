/**
 * Repo identity on cards: a stable tint per repo, and one repo order shared
 * by Working and Idle so a repo's cards come in the same relative order.
 */

/**
 * Seven oklch hues for repo pills: the Solarized accents (magenta, orange,
 * yellow, green, cyan, blue, violet), matching the Solarized dark surfaces.
 * Solarized red is left out: at pill strength it reads as orange.
 * Closest pairs are yellow/green (86/119) and blue/violet (245/279), ~33°:
 * don't squeeze another hue between them.
 * Lightness and chroma come from the theme (`--repo-fill`, `--repo-ink`).
 */
export const REPO_HUES = [ 356, 40, 86, 119, 187, 245, 279 ]

// Collisions probe 3 slots on (coprime with 7, so every slot is reached):
// the hues run around the wheel, and a step of 1 would land on the nearest neighbour
const PROBE_STEP = 3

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
 * Each repo (alphabetically) takes its hashed hue, or the next free one a few hues away,
 * so a repo keeps its color unless a newcomer claims it first.
 * Past seven repos the palette starts over.
 * @param {string[]} names - Repo display names (duplicates and blanks ignored)
 * @returns {Map<string, number>} name → oklch hue
 */
export const repo_hues = names => {

    const hues = new Map()
    let taken = new Set()

    for( const name of [ ...new Set( names.filter( Boolean ) ) ].sort() ) {

        // Palette used up: a new round, still avoiding the hash collisions within it
        if( taken.size === REPO_HUES.length ) taken = new Set()

        // Preferred slot, then probe across the wheel to the first free one
        let slot = hash_of( name ) % REPO_HUES.length
        while( taken.has( slot ) ) slot = ( slot + PROBE_STEP ) % REPO_HUES.length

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

/**
 * What the New thread sheet says about a repo's default branch and its remote.
 * @param {Object} answer
 * @param {Object|null} answer.status - From sync_repo: `{ remote, branch, on, ahead, behind, problem? }`
 * @param {string|null} answer.error - Why there is no status
 * @param {boolean} [answer.pulled] - The error came from a pull
 * @param {string|null} answer.busy - `check` or `pull` while the host works on it
 * @returns {{ text: string, tone: string|undefined }} `tone` is `warning` when it needs a person
 */
export const remote_label = ( { status, error, pulled, busy } ) => {

    if( busy ) return { text: busy === `pull` ? `Pulling from the remote…` : `Checking the remote…` }
    if( error ) return { text: `${ pulled ? `Pull failed` : `Can't check the remote` }: ${ error }`, tone: `warning` }
    if( !status?.remote ) return { text: `No remote to compare with` }

    const { branch, on, ahead, behind, problem } = status
    // Threads start from what is checked out, which may not be the branch compared here
    const elsewhere = on === branch ? `` : on ? ` · ${ on } is checked out` : ` · no branch is checked out`
    if( ahead === null ) return { text: `No local ${ branch }${ elsewhere }` }

    const commits = count => `${ count } commit${ count === 1 ? `` : `s` }`
    if( !behind ) return { text: `${ branch } is up to date${ ahead ? ` · ${ commits( ahead ) } not pushed` : `` }${ elsewhere }` }

    const gap = `${ branch } is ${ commits( behind ) } behind${ ahead ? `, ${ ahead } ahead` : `` }`
    return { text: `${ gap }${ problem ? `. Not pulled: ${ problem }` : elsewhere }`, tone: `warning` }

}
