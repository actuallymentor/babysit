/**
 * Client copy of the protocol's status report prompt defaults (web/src cannot
 * import web/server; the web image builds src/ alone). web/test/report_prompt.test.js
 * keeps them equal to DEFAULT_REPORT_PROMPT and MAX_REPORT_PROMPT_CHARACTERS.
 *
 * Only these instructions are editable: the monitor always appends the thread's
 * records and the answer format, so a custom prompt can't break the report.
 */

export const MAX_REPORT_PROMPT_CHARACTERS = 4_000

export const DEFAULT_REPORT_PROMPT = `You brief a busy person on an autonomous coding agent's thread. Use only the records below; say so when they do not tell.

In a report:
- done: what the agent has accomplished so far, outcomes first (a few sentences or "- " lines)
- now: what is happening right now, or what it waits for
- needs: the specific decisions, answers or actions needed from the person; an empty string when none
- next: the remaining work and what comes after it`

/**
 * The prompt a report will use: the custom one, else the default.
 * @param {string|null} custom - prefs.report_prompt
 * @returns {string}
 */
export const effective_report_prompt = custom => custom?.trim() ? custom : DEFAULT_REPORT_PROMPT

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
