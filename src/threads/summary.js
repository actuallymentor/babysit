import { docker_command_prefix } from '../docker/run.js'
import { list_claude_accounts, DEFAULT_ACCOUNT } from '../cli/claude_accounts.js'
import { read_global_config } from '../babysit/yaml.js'
import { run } from '../utils/exec.js'
import { prompt_text } from '../settings/prompt_store.js'
import { log } from '../utils/log.js'
import { append_journal, read_thread_meta, update_thread_meta } from './journal.js'
import { stamp_plan } from './plan.js'

/**
 * TL;DR + "where we're at": a workhorse model reads what happened since the last
 * summary and answers JSON { substantial, tldr, now, needs, next, plan }.
 * The three fields are the catch-up (now, needs from you, ahead), stored as
 * meta `where` and joined into `summary` for older clients. A TL;DR
 * entry lands only when it judged the stretch substantial; summary and plan
 * refresh at every turn end, or on demand (web Refresh: `run({ force })`).
 * One call in flight per session; failures are logged and skipped. Kill switch: `web: { summaries: false }` in
 * ~/.babysitrc.yaml.
 *
 * Model per family, same login as the session. Workhorses, not the smallest
 * models (user decision 2026-12-01: these summaries are worth a good model):
 *   Claude  → Opus over HTTPS with the session account's setup-token;
 *             without one, `claude -p --model opus` inside the container
 *   Codex / OpenCode → `codex exec -m <codex_summary_model>` inside the container
 */

export const MIN_NEW_CHARS = 200
export const RUNNING_INTERVAL_MS = 10 * 60_000
// Manual refreshes: at most one model call per window per thread
export const FORCE_FLOOR_MS = 30_000
const FAILED_FLOOR_MS = 5_000
const MAX_INPUT_CHARS = 16_000
const MAX_TLDR = 160
const MAX_SUMMARY = 400
const MAX_WHERE = 200
const MAX_PLAN = 12
const EXEC_TIMEOUT_MS = 120_000
const FETCH_TIMEOUT_MS = 60_000
const SUMMARY_MAX_TOKENS = 800

// Workhorse of each family. Config: web.codex_summary_model (legacy: web.codex_small_model)
export const CODEX_SUMMARY_MODEL = `gpt-6.2-sol`
export const CLAUDE_SUMMARY_MODEL = `claude-opus-5-5`
// What the web shows for a report's `model`
const CLAUDE_SUMMARY_LABEL = `Opus 5.5`
// OAuth subscription tokens only answer requests that identify as Claude Code
const CLAUDE_CODE_IDENTITY = `You are Claude Code, Anthropic's official CLI for Claude.`

/**
 * @param {Object} [options] - `{ read_global }` seam
 * @returns {{ enabled: boolean, codex_summary_model: string }}
 */
export const summary_settings = ( { read_global = read_global_config } = {} ) => {
    const web = read_global()?.web || {}
    const valid = value => typeof value === `string` && /^[\w.-]{1,64}$/.test( value )
    const configured = [ web.codex_summary_model, web.codex_small_model ].find( valid )
    return {
        enabled: web.summaries !== false,
        codex_summary_model: configured || CODEX_SUMMARY_MODEL,
    }
}

// What each field should say: the admin can replace this part (Settings › Prompts › Catch-ups),
// never the JSON shape above it
export const SUMMARY_INSTRUCTIONS = `- substantial: false for non-events (acknowledgements, idle check-ins, "keep going", retries with no new outcome)
- tldr: what changed in this stretch, one line, outcome first
- now, needs, next: the catch-up for someone glancing at the thread asking "what did I miss?". One short plain sentence each:
  - now: Right now, what the agent is doing, or what it is waiting for
  - needs: From the person, the specific decision, answer or action needed from them; an empty string when nothing is needed from you
  - next: Ahead, the remaining work, in one line
  Rewrite them from scratch each time; the previous summary is context, not something to append to. No history recap, no lists, no project overview.
- plan: the remaining steps, at most ${ MAX_PLAN }; prefer the agent's own todo list`

/**
 * The summary is a catch-up, not an overview: "what did I miss?" when
 * walking into the meeting. Three sentences, rewritten fresh each time:
 * now (doing / waiting on), needs from you, work ahead.
 * @param {Object} input
 * @param {string} input.text - New transcript text (Person/Agent/Tool lines)
 * @param {string|null} [input.summary] - Previous summary
 * @param {Object[]} [input.plan] - The agent's own todo list, when it keeps one
 * @param {boolean} [input.turn_end=false] - The agent just ended its turn (idle, waiting on the person)
 * @param {string} [input.instructions=SUMMARY_INSTRUCTIONS] - What each field should say
 * @returns {string} Prompt
 */
export const build_summary_prompt = ( { text, summary = null, plan = [], turn_end = false, instructions = SUMMARY_INSTRUCTIONS } ) => `You keep a busy person up to date on an autonomous coding agent's thread.

Previous summary: ${ summary || `(none yet)` }
${ plan?.length ? `Agent's own todo list:\n${ plan.map( item => `- [${ item.status }] ${ item.text }` ).join( `\n` ) }\n` : `` }Agent state: ${ turn_end ? `just finished its turn, now idle until the person replies or it is nudged` : `still working` }

New activity since the last update:
<activity>
${ text.slice( -MAX_INPUT_CHARS ) }
</activity>

Reply with only JSON:
{"substantial": true or false, "tldr": "<= ${ MAX_TLDR } chars", "now": "<= ${ MAX_WHERE } chars", "needs": "<= ${ MAX_WHERE } chars", "next": "<= ${ MAX_WHERE } chars", "plan": [{"text": "...", "status": "pending" | "active" | "done"}]}

${ instructions }`

/**
 * Join the three catch-up sentences into the legacy one-paragraph summary.
 * @param {{ now: string, needs: string, next: string }} where - Catch-up fields
 * @returns {string}
 */
export const join_where = ( { now, needs, next } ) => [ now, needs || ( now || next ? `Nothing needed from you.` : `` ), next ]
    .filter( Boolean )
    .map( sentence => /[.!?]$/.test( sentence ) ? sentence : `${ sentence }.` )
    .join( ` ` )
    .slice( 0, MAX_SUMMARY )

/**
 * Pull the JSON verdict out of a model reply.
 * @param {string} output - Model text
 * @returns {{ substantial: boolean, tldr: string, summary: string, now: string, needs: string, next: string, plan: Object[] }|null}
 */
export const parse_summary = output => {

    const text = String( output ?? `` )
    const start = text.indexOf( `{` )
    const end = text.lastIndexOf( `}` )
    if( start < 0 || end <= start ) return null

    try {
        const value = JSON.parse( text.slice( start, end + 1 ) )
        if( typeof value?.substantial !== `boolean` ) return null
        const clean = ( string, max ) => String( string ?? `` ).replace( /\s+/g, ` ` ).trim().slice( 0, max )
        const where = { now: clean( value.now, MAX_WHERE ), needs: clean( value.needs, MAX_WHERE ), next: clean( value.next, MAX_WHERE ) }
        // "Nothing needed" in words still means nothing needed
        if( /^nothing (is )?needed/i.test( where.needs ) ) where.needs = ``
        return {
            substantial: value.substantial,
            tldr: clean( value.tldr, MAX_TLDR ),
            ...where,
            // Older prompts (and models that ignore the new fields) answer one paragraph
            summary: where.now || where.next ? join_where( where ) : clean( value.summary, MAX_SUMMARY ),
            plan: ( Array.isArray( value.plan ) ? value.plan : [] ).slice( 0, MAX_PLAN ).flatMap( item => {
                const step = clean( item?.text, 200 )
                return step ? [ { text: step, status: [ `pending`, `active`, `done` ].includes( item.status ) ? item.status : `pending` } ] : []
            } ),
        }
    } catch {
        return null
    }

}

// ── Model seams ─────────────────────────────────────────────────────

/**
 * Opus over HTTPS with a setup-token (the body-reading sibling of
 * usage/providers.mjs claude_header_request). Never logs the token or body.
 * @param {string} token - Claude setup-token
 * @param {Object} [options] - `{ fetch_fn, max_tokens, timeout_ms }`
 * @returns {Function} async ( prompt ) => text
 */
export const claude_http_model = ( token, { fetch_fn = fetch, max_tokens = SUMMARY_MAX_TOKENS, timeout_ms = FETCH_TIMEOUT_MS } = {} ) => async prompt => {
    const response = await fetch_fn( `https://api.anthropic.com/v1/messages`, {
        method: `POST`,
        headers: {
            Authorization: `Bearer ${ token }`,
            'anthropic-version': `2023-06-01`,
            'anthropic-beta': `oauth-2025-04-20`,
            'content-type': `application/json`,
        },
        body: JSON.stringify( {
            model: CLAUDE_SUMMARY_MODEL,
            max_tokens,
            system: CLAUDE_CODE_IDENTITY,
            messages: [ { role: `user`, content: prompt } ],
        } ),
        signal: AbortSignal.timeout( timeout_ms ),
        redirect: `error`,
    } )
    if( !response.ok ) {
        response.body?.cancel().catch( () => {} )
        throw new Error( `Claude returned HTTP ${ response.status }` )
    }
    const body = await response.json()
    return ( body?.content || [] ).filter( block => block?.type === `text` ).map( block => block.text ).join( `\n` )
}

// Borrow the agent's environment (staged credentials), like the watchdog judge
const AGENT_ENV = `agent=$(pgrep -o -u node)
if [ -n "$agent" ]; then
    while IFS= read -r -d '' variable; do export "$variable"; done < /proc/$agent/environ
fi
exec timeout -k 5 110 "$@" < /dev/null`

/**
 * Run a headless CLI inside a session's container, on its logins, from /tmp
 * (which keeps the workspace's agent instructions out of the answer).
 * @param {string} container_id - Session container
 * @param {string[]} argv - Command and arguments
 * @param {Object} [options] - `{ run_command, signal }`
 * @returns {Promise<string>} What it printed
 */
export const run_in_container = ( container_id, argv, { run_command = run, signal } = {} ) => {
    const [ command, ...prefix ] = docker_command_prefix()
    return run_command( command, [ ...prefix, `exec`, `--user`, `node`, `--workdir`, `/tmp`, container_id, `bash`, `-c`, AGENT_ENV, `summary`, ...argv ], signal ? { signal } : {}, EXEC_TIMEOUT_MS )
}

/**
 * A headless CLI inside the session container, as a model.
 * @param {string} container_id - Session container
 * @param {'claude'|'codex'} cli - Which CLI answers
 * @param {Object} [options] - `{ run_command, codex_model }`
 * @returns {Function} async ( prompt ) => text
 */
export const container_model = ( container_id, cli, { run_command = run, codex_model = CODEX_SUMMARY_MODEL } = {} ) => async prompt => run_in_container( container_id, cli === `claude`
    ? [ `claude`, `-p`, prompt, `--model`, `opus`, `--no-session-persistence`, `--safe-mode`, `--strict-mcp-config`, `--tools`, `` ]
    : [ `codex`, `exec`, `--ephemeral`, `--skip-git-repo-check`, `--sandbox`, `read-only`, `--color`, `never`, `-m`, codex_model, `-c`, `mcp_servers={}`, `-c`, `model_reasoning_effort=low`, prompt ], { run_command } )

/**
 * The model for a session: its family's workhorse, on its own login. The
 * returned function carries `model_name`, a display label (what the web shows as `model`).
 * @param {Object} session - Stored session (agent, claude_account, container_id)
 * @param {Object} [options] - `{ accounts, settings, run_command, fetch_fn, max_tokens, timeout_ms }` seams
 * @returns {Function|null} async ( prompt ) => text, or null when none can answer
 */
export const session_model = ( session, {
    accounts = list_claude_accounts,
    settings = summary_settings(),
    run_command = run,
    fetch_fn = fetch,
    max_tokens,
    timeout_ms,
} = {} ) => {

    const named = ( fn, model_name ) => Object.assign( fn, { model_name } )

    if( session.agent === `claude` ) {
        const name = session.claude_account || DEFAULT_ACCOUNT
        const token = accounts().find( account => account.name === name )?.token
        if( token ) return named( claude_http_model( token, { fetch_fn, max_tokens, timeout_ms } ), CLAUDE_SUMMARY_LABEL )
        return session.container_id ? named( container_model( session.container_id, `claude`, { run_command } ), `Opus` ) : null
    }

    return session.container_id
        ? named( container_model( session.container_id, `codex`, { run_command, codex_model: settings.codex_summary_model } ), settings.codex_summary_model )
        : null

}

// ── Summarizer ──────────────────────────────────────────────────────

/**
 * One per live thread. Text accumulates between calls; `run` summarizes it
 * when there is enough, at most one call at a time.
 * @param {Object} options
 * @param {string} options.thread_id - Thread
 * @param {Function|null} options.model - async ( prompt ) => text
 * @param {boolean} [options.enabled=true] - Kill switch
 * @param {Function} [options.on_change] - Called after meta or journal changed
 * @param {Object} [options.store] - `{ root }` (tests)
 * @param {Function} [options.now=Date.now] - Clock seam
 * @returns {{ add: Function, run: Function, due: Function, busy: boolean }}
 */
export const create_summarizer = ( { thread_id, model, enabled = true, on_change = () => {}, store = {}, now = Date.now } ) => {

    let pending = ``
    // Rolling context that survives a summary, so a manual refresh has something to read
    let recent = ``
    let in_flight = null
    // One follow-up run behind the current call; later asks merge into it
    let queued = null
    let follow_up = null
    let last_at = now()
    let forced_at = -Infinity
    let failed_at = -Infinity
    let last_verdict = null
    // The newest written summary was rebuilt while the agent idled (or none yet
    // this launch): only a mid-turn write makes a short turn end worth a call
    let idle_written = true

    const summarize = async ( { turn_end, turn_id, force, idle } ) => {
        // A plain refresh reads the rolling context and leaves `pending` (and its
        // TL;DR) to the turn end, which pairs it with the reply. Everything else
        // summarizes the new stretch when there is one
        const refresh_only = force && !turn_end
        const fresh = !refresh_only && pending.trim().length >= MIN_NEW_CHARS
        const text = fresh ? pending : recent
        if( fresh ) pending = ``
        last_at = now()
        // The plan describes the stretch as it was when asked: a slow answer mustn't land in the next turn
        const asked_at = new Date( last_at ).toISOString()

        const meta = read_thread_meta( thread_id, store )
        let verdict = null
        try {
            verdict = parse_summary( await model( build_summary_prompt( { text, summary: meta.summary, plan: meta.plan, turn_end: turn_end || idle, instructions: prompt_text( `summary`, SUMMARY_INSTRUCTIONS ) } ) ) )
            // `{ substantial: false }` alone parses, but there is nothing to show
            if( !verdict || !( verdict.summary || verdict.now || verdict.next ) ) throw new Error( `model answered without a summary` )
        } catch ( error ) {
            // Give the stretch back (ahead of what arrived meanwhile), so the next run still journals it
            if( fresh ) pending = `${ text }\n${ pending }`.slice( -MAX_INPUT_CHARS )
            if( force ) failed_at = now()
            throw error
        }
        if( verdict.substantial && verdict.tldr && fresh ) append_journal( thread_id, [ { kind: `tldr`, text: verdict.tldr, ...turn_id ? { turn_id } : {}, meta: { turn_end } } ], store )
        if( turn_end || force || verdict.substantial ) {
            idle_written = Boolean( turn_end || idle )
            const at = new Date( now() ).toISOString()
            update_thread_meta( thread_id, current => ( {
                ...current,
                summary: verdict.summary || current.summary || null,
                // The structured catch-up; a paragraph-only answer drops the stale one
                where: verdict.now || verdict.next ? { now: verdict.now, needs: verdict.needs, next: verdict.next, at } : null,
                // The agent's own todo list outranks the model's guess
                ...current.plan_source === `agent` ? {} : stamp_plan( current, verdict.plan, asked_at ),
                summary_at: at,
            } ), store )
        }
        // The floor counts written refreshes only: a failed one can be retried soon
        if( force ) forced_at = now()
        last_verdict = verdict
        on_change()
        return verdict
    }

    /**
     * @param {Object} [options]
     * @param {boolean} [options.turn_end=false] - Refresh summary and plan too
     * @param {string} [options.turn_id] - The turn's reply, so the TL;DR pairs with it
     * @param {boolean} [options.force=false] - Manual refresh: write summary and plan now, however little is new
     * @param {boolean} [options.idle=false] - The agent sits idle (prompt state only; no turn pairing)
     * @returns {Promise<Object|null>} Verdict (`cached: true` inside the refresh floor), or null when skipped
     */
    const run = ( { turn_end = false, turn_id = null, force = false, idle = false } = {} ) => {

        if( !enabled || !model ) return Promise.resolve( null )

        // Busy: a turn end or refresh waits for one shared follow-up run
        if( in_flight ) {
            if( !turn_end && !force ) return Promise.resolve( null )
            queued = {
                turn_end: turn_end || Boolean( queued?.turn_end ),
                turn_id: turn_id || queued?.turn_id || null,
                force: force || Boolean( queued?.force ),
                idle: idle || Boolean( queued?.idle ),
            }
            follow_up ||= in_flight.then( () => {
                const options = queued
                queued = null
                follow_up = null
                return run( options )
            } )
            return follow_up
        }

        const fresh = pending.trim().length >= MIN_NEW_CHARS
        // A turn end is never a refresh: it keeps its own rules and pairing
        if( force && !turn_end ) {
            // Nothing read yet (fresh monitor): no call, no rewrite from thin air
            if( !recent.trim() ) return Promise.resolve( null )
            // Spam floor: one paid refresh per window, whoever asks, new text or not
            if( last_verdict && now() - forced_at < FORCE_FLOOR_MS ) return Promise.resolve( { ...last_verdict, cached: true } )
            // A failing model gets a short breather too
            if( now() - failed_at < FAILED_FLOOR_MS ) return Promise.resolve( null )
        }
        // A turn end after a mid-turn summary ate its stretch: rebuild from context,
        // or the panel keeps saying "still working" (no TL;DR: nothing new to pair)
        const stale_turn_end = turn_end && !fresh && !idle_written && Boolean( recent.trim() )
        if( !force && !fresh && !stale_turn_end ) {
            last_at = now()
            return Promise.resolve( null )
        }

        in_flight = summarize( { turn_end, turn_id, force, idle } )
            .catch( error => {
                log.info( `Thread summary skipped for ${ thread_id }: ${ error.message }` )
                return null
            } )
            .finally( () => {
                in_flight = null
            } )
        return in_flight

    }

    return {

        get busy() {
            return Boolean( in_flight )
        },

        /** New transcript text since the last summary */
        add( text ) {
            if( !text ) return
            pending = `${ pending }\n${ text }`.slice( -MAX_INPUT_CHARS )
            recent = `${ recent }\n${ text }`.slice( -MAX_INPUT_CHARS )
        },

        /** Whether a model can answer at all (the web offers Refresh only then) */
        available: () => Boolean( enabled && model ),

        /** Whether there is anything to summarize on demand */
        has_context: () => Boolean( recent.trim() ),

        /** Context only (never `pending`, so no TL;DR): the journal tail after a monitor restart */
        seed( text ) {
            if( text && !recent.trim() ) recent = String( text ).slice( -MAX_INPUT_CHARS )
        },

        /** While running: every RUNNING_INTERVAL_MS */
        due: () => now() - last_at >= RUNNING_INTERVAL_MS,

        run,

    }

}
