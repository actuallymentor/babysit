import { antigravity } from './antigravity.js'
import { claude } from './claude.js'
import { codex } from './codex.js'
import { opencode } from './opencode.js'

/**
 * Agent registry — maps agent name to adapter
 */
const agents = {
    claude,
    codex,
    opencode,
    antigravity,
}

// Command-line spellings of an agent (`babysit agy` = antigravity)
const ALIASES = Object.fromEntries( Object.values( agents ).flatMap( agent => ( agent.aliases || [] ).map( alias => [ alias, agent.name ] ) ) )

/**
 * An agent's canonical name: aliases resolve, anything else passes through.
 * Records and launches always store the canonical name.
 * @param {string} name - Agent name or alias
 * @returns {string} Canonical name (or the input unchanged)
 */
export const canonical_agent = name => Object.hasOwn( ALIASES, name || `` ) ? ALIASES[ name ] : name

/**
 * List of supported agent names
 */
export const SUPPORTED_AGENTS = Object.keys( agents )

/**
 * Get an agent adapter by name
 * @param {string} name - Agent name or alias (claude, codex, opencode, antigravity/agy)
 * @returns {Object|null} Agent adapter or null if unknown
 */
export const get_agent = ( name ) => agents[ canonical_agent( name ) ] || null

/**
 * Check if a name is a known agent
 * @param {string} name - Name to check
 * @returns {boolean}
 */
export const is_agent = ( name ) => Object.hasOwn( agents, canonical_agent( name ) || `` )

/**
 * Whether an agent runs on named subscription accounts (`babysit auth accounts`).
 * Only Claude does today; its adapter sets `accounts: true`.
 * @param {string|Object|null} agent - Agent name or adapter
 * @returns {boolean}
 */
export const has_accounts = agent => Boolean( ( typeof agent === `string` ? get_agent( agent ) : agent )?.accounts )

/**
 * Whether an agent takes several file logins (src/subscriptions/logins.js): its
 * threads can start on any of them, but keep the one they started with.
 * @param {string|Object|null} agent - Agent name or adapter
 * @returns {boolean}
 */
export const has_logins = agent => Boolean( ( typeof agent === `string` ? get_agent( agent ) : agent )?.logins )

/**
 * Refuse `--account` for an agent that has no subscription accounts.
 * @param {string} agent_name - Agent name
 * @param {string} [detail] - Message tail naming what was refused
 * @throws {Error} When the agent has no accounts
 */
export const assert_account_support = ( agent_name, detail = `${ agent_name } has none` ) => {
    if( !has_accounts( agent_name ) ) throw new Error( `--account moves only Claude sessions; ${ detail }` )
}

// Agents babysit no longer runs. Old session records may still name them.
const RETIRED_AGENTS = { gemini: `Gemini CLI` }

/**
 * Explain why a retired agent (or its stored session) cannot launch
 * @param {string} name - Agent name from the command line or a session record
 * @returns {string|null} User-facing message, or null for a non-retired name
 */
export const retired_agent_message = ( name ) => Object.hasOwn( RETIRED_AGENTS, name || `` )
    ? `${ RETIRED_AGENTS[ name ] } support was removed from babysit; its sessions cannot be resumed. Start a new session with ${ SUPPORTED_AGENTS.join( `, ` ) }.`
    : null
