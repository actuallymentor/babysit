/** Why queued messages wait: plain words for the monitor's readiness block. */

const AGENT_NAMES = { claude: `Claude`, codex: `Codex`, opencode: `OpenCode`, antigravity: `Antigravity` }

// Why an idle thread is not taking queued messages, from the monitor's readiness `blocked`.
// `short` fits the composer chip; `long` explains it in the queue panel
const HOLD_REASONS = {
    dialog: { short: `dialog open`, long: agent => `${ agent } is showing a question or dialog. Answer it in the terminal; queued messages go out after.` },
    unknown: { short: `input not empty`, long: agent => `${ agent }'s input box isn't empty: unsent text, or a screen Babysit can't read. Clear it in the terminal, or use Send now on an item.` },
    continuation: { short: `starting up`, long: agent => `Waiting for ${ agent } to finish starting up or recovering.` },
    auth: { short: `logged out`, long: agent => `${ agent } is logged out or out of usage. Log in again, or move the thread to another account.` },
    limit: { short: `usage limit`, long: agent => `${ agent } hit its usage limit. Messages go out after the reset, or move the thread to another account.` },
}

/**
 * Why pending items are on hold although the thread looks idle, or null.
 * Old monitors publish no readiness: they never explain.
 * @param {Object} session - Normalized live session
 * @returns {{ short: string, long: string }|null}
 */
export const hold_reason = session => {
    if( !session?.live || session.activity !== `idle` || session.ready || session.status ) return null
    const reason = HOLD_REASONS[ session.blocked ]
    if( !reason ) return null
    return { short: reason.short, long: reason.long( AGENT_NAMES[ session.agent ] || session.agent ) }
}

/**
 * Whether any item would go out now if the thread were ready: pending, and
 * on idle, a loop, or a timed item already due. A future timed item is not held.
 * @param {Object[]} items - Normalized queue items
 * @param {number} [now=Date.now()] - Epoch ms
 * @returns {boolean}
 */
export const has_due_items = ( items, now = Date.now() ) => items.some( item => item.state === `pending`
    && ( item.trigger !== `at` || ( Date.parse( item.at ) || 0 ) <= now )
    // A loop moved to later isn't due yet either (Run now wins over the move)
    && ( item.trigger !== `repeat` || item.run_now || !( Date.parse( item.next_at ) > now ) ) )
