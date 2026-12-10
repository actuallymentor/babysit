/**
 * Client copy of the protocol's status report prompt defaults (web/src cannot
 * import web/server; the web image builds src/ alone). web/test/report_prompt.test.js
 * keeps them equal to DEFAULT_REPORT_PROMPT and MAX_REPORT_PROMPT_CHARACTERS.
 *
 * Only these instructions (tone, focus, language) are editable: the monitor
 * always adds the grounding rule, the thread's records and the answer contract.
 */

export const MAX_REPORT_PROMPT_CHARACTERS = 4_000

export const DEFAULT_REPORT_PROMPT = `You brief a busy person on an autonomous coding agent's thread. Lead with outcomes; keep it short and plain.`

/**
 * The prompt a report will use: the custom one, else the default.
 * @param {string|null} custom - prefs.report_prompt
 * @returns {string}
 */
export const effective_report_prompt = custom => custom?.trim() || DEFAULT_REPORT_PROMPT

/**
 * What to store for an edited prompt: null when it is blank or the default,
 * so a later change to the default reaches people who never customized it.
 * @param {string} text - Editor value
 * @returns {string|null}
 */
export const stored_report_prompt = text => {
    const trimmed = text.trim()
    return !trimmed || trimmed === DEFAULT_REPORT_PROMPT ? null : trimmed
}

/**
 * A prompt edit the report gear's ✕ kept (`{ base, text }`), in memory for the
 * page's life. Module-level so the PWA can hold updates while one waits.
 */
export const kept_prompt = { current: null }

/** An edited report prompt is waiting: an update reload would lose it. */
export const has_kept_prompt = () => Boolean( kept_prompt.current )
