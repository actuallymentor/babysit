/** Why a thread is (or isn't) in Needs you, from the facts its monitor publishes. */

/**
 * One plain-language verdict for the terminal sheet. "Finished" needs all of:
 * idle, an unread turn, and a ready composer; the first missing one is named.
 * @param {Object} session - Normalized live session
 * @param {string|null} need - The need the server ranked for it, if any
 * @returns {string}
 */
export const needs_verdict = ( session, need ) => {
    if( !session?.live ) return `Closed: closed threads never need you.`
    if( need ) return `In Needs you: ${ need }.`
    if( session.status === `frozen` ) return `Frozen: frozen threads stay out of Needs you.`
    if( session.activity !== `idle` ) return `Not in Needs you: the agent is ${ session.activity }, not idle.`
    if( !session.unread ) return `Not in Needs you: no unread turn. It was marked read, or no finished turn was seen since.`
    if( !session.ready ) return `Not in Needs you: finished and unread, but the monitor doesn't call it ready (${ session.blocked || `composer not recognised` }). Finished needs a ready composer.`
    return `Not in Needs you, though idle, unread and ready: likely muted, snoozed or kept in Idle, or the monitor predates needs.`
}

/**
 * The raw facts behind the verdict, as label/value pairs.
 * @param {Object} session - Normalized live session
 * @returns {Array<[string, string]>}
 */
export const needs_facts = session => [
    [ `activity`, session.activity ],
    [ `unread`, String( session.unread ) ],
    [ `ready`, String( session.ready ) ],
    [ `blocked`, session.blocked || `—` ],
    [ `needs`, session.needs || `—` ],
    [ `status`, session.status || `—` ],
    [ `monitor`, session.versions?.babysit || `unknown` ],
]
