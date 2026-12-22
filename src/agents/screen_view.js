import { get_agent } from './index.js'
import { strip_ansi } from '../babysit/matcher.js'

/**
 * The pane as an agent's rules read it. OpenCode and Claude cut a side panel
 * here (`screen.view`); every other agent passes through.
 *
 * Applied ONCE, where a pane is captured for reading: the monitor tick, the
 * control driver, `babysit list` / `restart` samples. Consumers downstream
 * (readiness, activity, questions, matchers, logout/limit rules, composer
 * checks) take the viewed pane as is. Idempotent, so a stray second pass is harmless.
 * @param {string|Object|null} agent - Agent name or adapter
 * @param {string} screen - ANSI-free pane
 * @returns {string}
 */
export const screen_view = ( agent, screen = `` ) => {
    const rules = ( typeof agent === `string` ? get_agent( agent ) : agent )?.screen
    return rules?.view ? rules.view( screen ) : screen
}

/**
 * A raw tmux capture (ANSI allowed) as the agent's rules read it.
 * @param {string|Object|null} agent - Agent name or adapter
 * @param {string} raw - tmux capture
 * @returns {string}
 */
export const observe_pane = ( agent, raw = `` ) => screen_view( agent, strip_ansi( raw ) )
