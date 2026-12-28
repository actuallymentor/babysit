/**
 * Repo identity on cards: a stable tint per repo, and one repo order shared
 * by all board columns so a repo's cards form a block, in the same order everywhere.
 */

/**
 * Seven oklch hues for repositories: green, mint, teal, blue, indigo, violet, pink.
 * Evenly 35° apart, about as close as two edges stay easy to tell apart.
 * Red, orange and yellow are left out: along a card's edge they read as trouble or "needs you".
 * Lightness and chroma come from the theme (`--repo-fill`, `--repo-ink`, `--repo-dot`).
 */
export const REPO_HUES = [ 130, 165, 200, 235, 270, 305, 340 ]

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
 * Hues for a set of repos, never sharing one until the palette runs out, and not side by side
 * in the palette while that can be helped: green and mint are easy to mix up.
 * Each repo (alphabetically) takes its hashed hue, or the next fitting one a few hues away,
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

        // Preferred slot first, then across the wheel: one with no neighbour in use, else any free one
        const preferred = hash_of( name ) % REPO_HUES.length
        const free = REPO_HUES.map( ( _, index ) => ( preferred + index * PROBE_STEP ) % REPO_HUES.length ).filter( slot => !taken.has( slot ) )
        const slot = free.find( slot => !taken.has( slot - 1 ) && !taken.has( slot + 1 ) ) ?? free[ 0 ]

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
 * Order every board column by one shared repo order: repos in the most columns
 * first, then those furthest left, so shared repos sit side by side near
 * the top; equals go by name. More cards in a column move nothing.
 * Inside a repo, cards keep the column's own order (so Needs you still ranks a
 * repo's cards by urgency).
 * @param {Object<string, Object[]>} columns - Column → rows or group items, already in that column's order
 * @returns {Object<string, Object[]>} Sorted copies, same keys
 */
export const order_by_repo = columns => {

    // The columns each repo shows up in, left to right: `012` is in all three, `12` misses the first
    const spots = new Map()
    Object.values( columns ).forEach( ( items, index ) => {
        for( const repo of new Set( items.map( repo_of ) ) ) spots.set( repo, `${ spots.get( repo ) || `` }${ index }` )
    } )

    const by_repo = ( first, second ) => {
        const [ one, two ] = [ repo_of( first ), repo_of( second ) ]
        const [ here, there ] = [ spots.get( one ), spots.get( two ) ]
        return there.length - here.length || here.localeCompare( there ) || one.localeCompare( two )
    }

    return Object.fromEntries( Object.entries( columns ).map( ( [ column, items ] ) => [ column, [ ...items ].sort( by_repo ) ] ) )

}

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
