/**
 * Muted replies: loop turns the timeline folds away, synced through host
 * prefs `muted` (the host owns the default, `idle`). A pattern is either
 *   - plain text: matches a reply that IS that text (case, outer spaces and
 *     outer punctuation ignored: `idle` hides "Idle.", "**idle**", not
 *     "the idle timer fired")
 *   - `/regex/flags`: tested against the whole reply text
 * `pattern_error` mirrors the host validator (web/server/protocol.js `muted`).
 */

const REGEX = /^\/(.+)\/([a-z]*)$/s

// A quantified group that is itself quantified: `(a+)+`, `(\w*)*`, `(x+){2,}`.
// The classic catastrophic-backtracking shape; JS can't interrupt a running regex
const NESTED = /\([^()]*[+*][^()]*\)[+*{]/

// Plain patterns need something to compare once punctuation is stripped
const WORDY = /[\p{L}\p{N}]/u

// Strip outer punctuation, markdown marks and spaces; lowercase
const bare = text => text.trim().toLowerCase().replace( /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, `` )

// Heuristic: a reply this much longer than the longest plain word can't be
// that word plus punctuation. Keeps bare() off long replies entirely
const SLACK = 64

// Regexes skip replies longer than this: no loop's "nothing to do" is 20k characters
export const MAX_REGEX_TEXT = 20_000

/**
 * Why a pattern can't be used, or null when it can.
 * @param {string} pattern - Plain text or /regex/flags
 * @returns {string|null}
 */
export const pattern_error = pattern => {

    if( typeof pattern !== `string` || !pattern.trim() ) return `Empty pattern`
    if( pattern.includes( `\n` ) ) return `One line only`

    const regex = pattern.match( REGEX )
    if( !regex ) return WORDY.test( pattern ) ? null : `Needs a letter or digit`
    if( NESTED.test( regex[ 1 ] ) ) return `Nested repeats like (a+)+ can freeze the app`

    try {
        new RegExp( regex[ 1 ], regex[ 2 ] )
        return null
    } catch {
        return `Not a valid regex`
    }

}

/**
 * Usable patterns only, each once: what Settings saves, so a junk entry left
 * in the store never blocks the next save.
 * @param {string[]} patterns
 * @returns {string[]}
 */
export const clean_patterns = patterns => [ ...new Set( ( patterns || [] ).filter( pattern => !pattern_error( pattern ) ) ) ]

/**
 * One predicate for a pattern list, memoizing per reply text (the timeline
 * regroups on every journal entry; each reply is tested once per list).
 * @param {string[]} patterns - Prefs `muted`
 * @returns {(text: string) => boolean} True when any pattern matches
 */
export const muted_by = patterns => {

    const usable = clean_patterns( patterns )
    // Drop `g`/`y`: stateful lastIndex would make test() flip-flop
    const regexes = usable.map( pattern => pattern.match( REGEX ) ).filter( Boolean ).map( ( [ , source, flags ] ) => new RegExp( source, flags.replace( /[gy]/g, `` ) ) )
    const words = new Set( usable.filter( pattern => !REGEX.test( pattern ) ).map( bare ) )
    const longest = Math.max( 0, ...[ ...words ].map( word => word.length ) )
    const seen = new Map()

    const test = text => {
        if( words.size && text.length <= longest + SLACK && words.has( bare( text ) ) ) return true
        return text.length <= MAX_REGEX_TEXT && regexes.some( regex => regex.test( text ) )
    }

    return text => {
        if( !text || !usable.length ) return false
        if( !seen.has( text ) ) seen.set( text, test( text ) )
        return seen.get( text )
    }

}

// One live predicate per pattern list: every card and the timeline share it (and its per-text memo)
let shared = { key: null, test: null }

/**
 * `muted_by`, reused while the list is unchanged (patterns are single-line,
 * so the newline join is a safe key).
 * @param {string[]} patterns - Prefs `muted`
 * @returns {(text: string) => boolean}
 */
export const muted_for = patterns => {
    const key = ( patterns || [] ).join( `\n` )
    if( shared.key !== key ) shared = { key, test: muted_by( patterns ) }
    return shared.test
}
