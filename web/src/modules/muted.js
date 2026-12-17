/**
 * Muted: replies (and your answered messages) the timeline folds away, synced through host
 * prefs `muted` (the host owns the default, `idle`). A pattern is either
 *   - plain text: a literal match, the reply IS exactly that text (only
 *     surrounding whitespace ignored): `idle` hides "idle", not "Idle.",
 *     "**idle**" or "the idle timer fired"; regexes cover the rest
 *   - `/regex/flags`: tested against the whole reply text
 * `pattern_error` mirrors the host validator (web/server/protocol.js `muted_error`).
 */

const REGEX = /^\/(.+)\/([a-z]*)$/s

// Plain patterns need a letter or digit: whitespace or punctuation alone mutes by accident
const WORDY = /[\p{L}\p{N}]/u

// Whitespace a literal reply may carry around it; longer replies skip the compare entirely
const SLACK = 64

// Regexes test status-sized replies only: no loop's "nothing to do" runs past this
export const MAX_REGEX_TEXT = 500

// Same limits as the host (web/server/protocol.js MAX_MUTED, MAX_MUTED_CHARACTERS)
export const MAX_PATTERNS = 32
export const MAX_PATTERN_CHARACTERS = 200

/**
 * Why a regex source could freeze a browser, or null. JS can't interrupt a
 * running regex, so muted regexes keep to a small grammar with a real bound:
 * at most one quantifier of any kind (`*` `+` `?` `{n,m}`) and never on a
 * group (`(a|aa)+` is exponential on its own), at most four `|`, no backreferences. On replies of MAX_REGEX_TEXT (500) characters that caps
 * the work near (alternatives) × n² ≈ 16 × 250k steps, whatever the pattern.
 * Escapes and [classes] are blanked first so `\(` or `[+*]` never count.
 * Mirrors protocol.js `regex_risk`.
 * @param {string} source - Regex body, without slashes and flags
 * @returns {string|null}
 */
const regex_risk = source => {
    if( /\\[1-9]|\\k</.test( source ) ) return `No backreferences`
    // `(?:` `(?=` `(?!` `(?<` open groups; their `?` is no quantifier
    const plain = source.replace( /\\./g, `_` ).replace( /\[[^\]]*\]/g, `_` ).replace( /\(\?(<?[=!]|<[^>]*>|:)?/g, `(` )
    if( /\)[*+{]/.test( plain ) ) return `Repeated groups like (a|b)+ can freeze the app`
    if( ( plain.match( /[*+?]|\{\d*(,\d*)?\}/g ) || [] ).length > 1 ) return `One repeat (* + ? or {}) at most`
    if( ( plain.match( /\|/g ) || [] ).length > 4 ) return `Four | at most`
    return null
}

/**
 * Why a pattern can't be used, or null when it can.
 * @param {string} pattern - Plain text or /regex/flags
 * @returns {string|null}
 */
export const pattern_error = pattern => {

    if( typeof pattern !== `string` || !pattern.trim() ) return `Empty pattern`
    if( pattern.length > MAX_PATTERN_CHARACTERS ) return `${ MAX_PATTERN_CHARACTERS } characters max`
    if( pattern.includes( `\n` ) ) return `One line only`

    const regex = pattern.match( REGEX )
    if( !regex ) return WORDY.test( pattern ) ? null : `Needs a letter or digit`

    const [ , source, flags ] = regex
    if( !/^[imsu]*$/.test( flags ) ) return `Flags: i, m, s, u only`
    const risk = regex_risk( source )
    if( risk ) return risk

    try {
        new RegExp( source, flags )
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
export const clean_patterns = patterns => [ ...new Set( ( patterns || [] ).filter( pattern => !pattern_error( pattern ) ) ) ].slice( 0, MAX_PATTERNS )

/** True for a `/regex/flags` pattern (usable or not), false for plain text. */
export const is_regex = pattern => REGEX.test( pattern )

/**
 * One compiled pass over a pattern list: text → the pattern that mutes it, or null.
 * Literals first (each allows SLACK whitespace of its own, as the host's
 * `muted_reply` does), then regexes in list order.
 * @param {string[]} patterns - Prefs `muted`
 * @returns {{ usable: string[], longest: number, regexes: Array, match: (text: string) => string|null }}
 */
const compile = patterns => {

    const usable = clean_patterns( patterns )
    // Trimmed text → the pattern and its whitespace allowance (untrimmed length + SLACK, as on the host).
    // Reversed so a duplicate's first entry wins
    const words = new Map( usable.filter( pattern => !is_regex( pattern ) ).reverse().map( pattern => [ pattern.trim(), { pattern, max: pattern.length + SLACK } ] ) )
    // Flags are i/m/s/u only (pattern_error): no stateful g/y lastIndex
    const regexes = usable.filter( is_regex ).map( pattern => {
        const [ , source, flags ] = pattern.match( REGEX )
        return [ pattern, new RegExp( source, flags ) ]
    } )
    const longest = Math.max( 0, ...[ ...words.values() ].map( word => word.pattern.length ) )

    const match = text => {
        // Fast path first: a text longer than every allowance skips the trim
        if( words.size && text.length <= longest + SLACK ) {
            const word = words.get( text.trim() )
            if( word && text.length <= word.max ) return word.pattern
        }
        if( text.length > MAX_REGEX_TEXT ) return null
        return regexes.find( ( [ , regex ] ) => regex.test( text ) )?.[ 0 ] ?? null
    }

    return { usable, longest, regexes, match }

}

/**
 * One predicate for a pattern list, memoizing per reply text (the timeline
 * regroups on every journal entry; each reply is tested once per list).
 * @param {string[]} patterns - Prefs `muted`
 * @returns {(text: string) => boolean} True when any pattern matches
 */
export const muted_by = patterns => {

    const { usable, longest, regexes, match } = compile( patterns )
    const seen = new Map()

    // Only status-sized texts are worth remembering: longer ones fail both guards instantly
    const cacheable = Math.max( longest + SLACK, regexes.length ? MAX_REGEX_TEXT : 0 )

    return text => {
        if( !text || !usable.length ) return false
        if( text.length > cacheable ) return false
        if( !seen.has( text ) ) {
            if( seen.size >= 2_000 ) seen.clear()
            seen.set( text, match( text ) !== null )
        }
        return seen.get( text )
    }

}

/**
 * The pattern that mutes a text, or null: what Settings › Muted › Test names.
 * The very matcher `muted_by` uses, so the two can't disagree.
 * @param {string[]} patterns - Plain text or /regex/flags
 * @param {string} text - A reply or message to try
 * @returns {string|null}
 */
export const muting_pattern = ( patterns, text ) => text ? compile( patterns ).match( text ) : null

/**
 * `muting_pattern` for one list, compiled once: Settings › Test keeps it while the list
 * is unchanged, so a keystroke in the test field never recompiles.
 * @param {string[]} patterns
 * @returns {{ match: (text: string) => string|null, regexes: boolean }}
 */
export const pattern_matcher = patterns => {
    const { match, regexes } = compile( patterns )
    return { match: text => text ? match( text ) : null, regexes: regexes.length > 0 }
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

/**
 * The patterns in force: the host's list, but only on a host that still
 * advertises the feature (a downgraded host may republish a stored list the
 * web could no longer edit).
 * @param {Object} prefs - Normalized prefs
 * @param {Object|null} fleet - Normalized fleet
 * @returns {string[]}
 */
export const effective_muted = ( prefs, fleet ) => fleet?.host_features?.includes( `muted` ) ? prefs.muted : []
