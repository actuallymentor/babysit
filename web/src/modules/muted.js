/**
 * Muted replies: agent responses the timeline hides, synced through host
 * prefs `muted`. A pattern is either
 *   - plain text: matches a reply that IS that text (case, outer spaces and
 *     outer punctuation ignored: `idle` hides "Idle.", "**idle**", not
 *     "the idle timer fired")
 *   - `/regex/flags`: tested against the whole reply text
 * Mirrors the host validator (web/server/protocol.js `muted`).
 */

/** Muted until the person says otherwise: loops that found nothing to do. */
export const DEFAULT_MUTED = [ `idle` ]

const REGEX = /^\/(.+)\/([a-z]*)$/s

// Strip outer punctuation, markdown marks and spaces; lowercase
const bare = text => text.trim().toLowerCase().replace( /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, `` )

/**
 * One pattern as a predicate; null when it can't be used (bad regex, blank).
 * @param {string} pattern - Plain text or /regex/flags
 * @returns {((text: string) => boolean)|null}
 */
export const matcher = pattern => {

    if( typeof pattern !== `string` || !pattern.trim() ) return null

    const regex = pattern.match( REGEX )
    if( regex ) {
        try {
            // Drop `g`/`y`: stateful lastIndex would make test() flip-flop
            const compiled = new RegExp( regex[ 1 ], regex[ 2 ].replace( /[gy]/g, `` ) )
            return text => compiled.test( text )
        } catch {
            return null
        }
    }

    const word = bare( pattern )
    return word ? text => bare( text ) === word : null

}

/** Whether a pattern parses: plain text always does, a /regex/ must compile. */
export const valid_pattern = pattern => !!matcher( pattern )

/**
 * Build one predicate for a pattern list.
 * @param {string[]} patterns - Prefs `muted`
 * @returns {(text: string) => boolean} True when any pattern matches
 */
export const muted_by = patterns => {
    const tests = ( patterns || [] ).map( matcher ).filter( Boolean )
    return text => !!text && tests.some( test => test( text ) )
}
