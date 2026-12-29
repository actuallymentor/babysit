/**
 * Whether a version comes before another, by its numbers: 2.9.0 is older than 2.10.0.
 * Unknown or unreadable versions are never older: nothing is claimed about them.
 * @param {string|null|undefined} version - Version to test
 * @param {string|null|undefined} than - Version to compare with
 * @returns {boolean}
 */
export const is_older = ( version, than ) => {

    if( !version || !than ) return false
    const [ ours, theirs ] = [ version, than ].map( text => text.split( `.` ).map( Number ) )
    if( [ ...ours, ...theirs ].some( Number.isNaN ) ) return false

    // The first number that differs decides
    const place = theirs.findIndex( ( number, index ) => number !== ( ours[ index ] ?? 0 ) )
    return place >= 0 && ( ours[ place ] ?? 0 ) < theirs[ place ]

}

/**
 * The Babysit a live thread still runs, when its host has a newer one. A thread
 * keeps the version it started with until it restarts.
 * @param {Object|null} session - Live session
 * @param {Object|null} fleet - What the host published
 * @returns {{ runs: string, host: string }|null} Null when up to date or unknown
 */
export const old_version_of = ( session, fleet ) => {
    const [ runs, host ] = [ session?.versions?.babysit, fleet?.version ]
    return is_older( runs, host ) ? { runs, host } : null
}

/** What the marker means, for tooltips and screen readers. */
export const old_version_text = ( { runs, host } ) => `Old version: runs Babysit ${ runs }, the server has ${ host }. Restart to update`
