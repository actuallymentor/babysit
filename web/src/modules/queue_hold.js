/** Why queued messages wait: plain words for the monitor's readiness block. */

const AGENT_NAMES = { claude: `Claude`, codex: `Codex`, opencode: `OpenCode` }

// Why an idle thread is not taking queued messages, from the monitor's readiness `blocked`
const HOLD_REASONS = {
    dialog: agent => `${ agent } is showing a dialog. Answer it in the terminal or with Send keys…, or use Send now.`,
    unknown: agent => `${ agent }'s composer doesn't look empty: a draft, or a screen Babysit doesn't recognise. Clear it, or use Send now.`,
    continuation: () => `Waiting for startup or recovery to finish.`,
    auth: agent => `${ agent } is logged out or hit a usage limit.`,
    limit: agent => `${ agent } hit a usage limit.`,
}

/**
 * Why pending items are on hold although the thread looks idle, or null.
 * Old monitors publish no readiness: they never explain.
 * @param {Object} session - Normalized live session
 * @returns {string|null}
 */
export const hold_reason = session => {
    if( !session?.live || session.activity !== `idle` || session.ready || session.status ) return null
    const agent = AGENT_NAMES[ session.agent ] || session.agent
    return HOLD_REASONS[ session.blocked ]?.( agent ) || null
}
