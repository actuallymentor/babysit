import { get_agent } from '../agents/index.js'
import { docker_command_prefix } from '../docker/run.js'
import { artifact_payload_error, carries_text, control_store, valid_settings, valid_threads_value } from '../docker/assets/effort/control-store.mjs'
import { run } from '../utils/exec.js'
import { capture_pane } from '../tmux/capture.js'
import { send_text, send_keys } from '../tmux/send.js'
import { log } from '../utils/log.js'
import { is_host_session } from '../sessions/store.js'
import { terminal_control } from './terminal.js'

// The helper ships in every container; only workspace sessions in regular mode answer it
export const THREADS_UNAVAILABLE = `babysit threads works only in a workspace session (regular mode)`

// After a chain-safe request settled, the next one is taken at once: the
// first request plus two more, then the 2 s cadence resumes (a few
// `babysit threads` calls never queue up behind it)
export const MAX_DRAIN = 3

// Host handlers whose answer never touches the pane or the session: only these
// (and `settings` reports) continue a drain. `reset`, `exit`, `stuck`, `loop`
// and any handler added later end it, so the monitor looks again first.
export const CHAIN_SAFE = [ `threads`, `ask` ]

/**
 * A launch-scoped control worker. Requests stay inside Docker; the container
 * never receives the host tmux socket or arbitrary host command execution.
 * A host launch's queue lives in this machine's /tmp and is read in-process.
 */
export const create_control_bridge = ( session, {
    runner = run,
    capture = capture_pane,
    text = send_text,
    keys = send_keys,
    execute = terminal_control,
    handlers = {},
    now = Date.now,
    local_store = control_store,
} = {} ) => {
    const launch_id = session.control_id
    const pane = session.pane_id
    // Agents whose adapter screen drives native controls. Codex changes
    // model/effort over its own RPC; its bridge serves only the session-level
    // handlers (exit, stuck) the monitor registers.
    const terminal_agent = Boolean( get_agent( session.agent )?.screen?.control )
    if( !terminal_agent && !Object.keys( handlers ).length ) return null
    const host = is_host_session( session )
    if( !/^[a-f0-9-]{36}$/.test( launch_id || `` ) || !/^%\d+$/.test( pane || `` ) ) return null
    if( !host && !/^[a-f0-9]{12,64}$/.test( session.container_id || `` ) ) return null
    const [ command, ...prefix ] = docker_command_prefix()
    let task = null
    let applying = false
    let closed = false
    let next_poll = 0
    let deadline = Infinity
    let revision = 0
    let failures = 0
    // Model/effort switched mid-session, here (terminal) or reported by the agent's
    // own RPC/metadata switch (`settings`); the web header follows it
    const settings = {}
    // Host: the queue is on this machine's /tmp; the store checks it is ours alone
    const host_store = async input => local_store( { ...input, launch_id }, { BABYSIT_CONTROL_ID: launch_id } )
    const container_store = async input => {
        const payload = Buffer.from( JSON.stringify( { ...input, launch_id } ) ).toString( `base64` )
        const output = await runner( command, [ ...prefix, `exec`, `--user`, `node`, session.container_id,
            `node`, `/opt/babysit-effort/control-store-bin.mjs`, payload,
        ], {}, 5_000 )
        if( output.length > 256 * 1_024 ) throw new Error( `Control response too large` )
        return JSON.parse( Buffer.from( output, `base64` ).toString( `utf8` ) )
    }
    const store = host ? host_store : container_store

    // What a switch left in force: the agent's own reading (`applied`) beats the
    // request; a listing (no value) changes nothing. Side effects the agent
    // reports (`changed`, e.g. Claude resetting effort on a model switch) land too.
    const record_settings = ( changed = {} ) => {
        for( const [ name, value ] of Object.entries( changed ) ) {
            if( [ `model`, `effort` ].includes( name ) && typeof value === `string` && value ) settings[ name ] = value
        }
    }
    const record = ( request, result = {} ) => {
        if( request.value === undefined ) return
        settings[ request.operation ] = typeof result.applied === `string` && result.applied ? result.applied : request.value
        record_settings( result.changed )
    }
    /**
     * Answer a request a host handler already carried out. Never `failed`
     * from here on (the work happened): one retry, then log and leave it;
     * the helper times out and says the outcome is unknown.
     * @returns {Promise<boolean>} Whether the answer was written
     */
    const answer_handled = async ( id, message ) => {
        for( let attempt = 1; attempt <= 2; attempt++ ) {
            try {
                await store( { action: `result`, id, status: `applied`, message } )
                return true
            } catch ( error ) {
                if( attempt === 2 ) log.warn( `Control answer for ${ id } not written (the request was handled): ${ error.message }` )
            }
        }
        return false
    }
    const active = () => {
        if( closed ) throw new Error( `Control monitor stopped; verify the current setting before retrying.` )
        if( now() >= deadline ) throw new Error( `Control request timed out; inspect the current setting before retrying.` )
    }
    /**
     * Take and settle one request.
     *
     * Only a CHAIN_SAFE handler's answer (incl. the no-handler threads answer)
     * or a `settings` report continues the chain: neither touches the pane.
     * Any other handler, a terminal control typed into the pane, its failure,
     * an invalid request or a pending result ends it (normal 2 s cadence).
     *
     * A terminal control taken later in a chain is not typed at all: `busy`
     * was read before the chain began, so it goes back to the queue (`pending`)
     * and runs next tick on a fresh reading.
     * @param {boolean} busy - The monitor's busy reading for this tick
     * @param {boolean} first - First request of this tick's chain
     * @returns {Promise<boolean>} Whether the next request may be taken at once
     */
    const poll = async ( busy, first ) => {
        let request
        // Set once the request is routed to a chain-safe handler or a settings report
        let chain_safe = false
        try {
            const started = now()
            request = await store( { action: `take` } )
            failures = 0
            if( !request ) return
            // Taken before anything else, so it always gets an answer (a bare
            // `Invalid control request` would tell the agent nothing)
            if( request.operation === `threads` && !handlers.threads ) {
                await store( { action: `result`, id: request.id, status: `failed`, message: THREADS_UNAVAILABLE } )
                return true
            }
            if( ![ `model`, `effort`, `settings`, ...Object.keys( handlers ) ].includes( request.operation ) || request.value !== undefined && ( typeof request.value !== `string` || !/^[^\x00-\x1f\x7f-\x9f]{1,160}$/.test( request.value ) ) ) throw new Error( `Invalid control request` )
            if( request.operation === `threads` && !valid_threads_value( request.value ) ) throw new Error( `Invalid control request` )
            // Only `ask` and `threads send` carry free text (≤4000 chars, newlines allowed); `value` stays short.
            // `artifact` carries a one-line title in `text` and an absolute `path` (its own rules)
            if( request.text !== undefined && request.operation !== `artifact` && ( !carries_text( request.operation, request.value ) || typeof request.text !== `string` || request.text.length > 4_000 || /[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test( request.text ) ) ) throw new Error( `Invalid control request` )
            if( request.operation === `threads` && carries_text( request.operation, request.value ) && !request.text?.trim() ) throw new Error( `Invalid control request` )
            if( artifact_payload_error( request ) ) throw new Error( `Invalid control request` )
            if( request.target && ( request.target.id !== request.value || typeof request.target.name !== `string` || request.target.name.length > 200 || /[\x00-\x1f\x7f-\x9f]/.test( request.target.name ) ) ) throw new Error( `Invalid model picker target` )
            const remaining = Math.min( 60_000, request.remaining_ms ) - ( now() - started )
            if( !Number.isFinite( remaining ) ) throw new Error( `Invalid control deadline` )
            deadline = now() + remaining
            active()
            if( remaining <= 1_000 ) throw new Error( `Control request timed out before applying.` )
            // A switch the agent made itself (Codex RPC, OpenCode metadata): record only.
            // Same map, same queue order as terminal switches; nothing is typed.
            if( request.operation === `settings` ) {
                chain_safe = true
                if( request.value !== undefined || !valid_settings( request.settings ) ) throw new Error( `Invalid settings report` )
                record_settings( request.settings )
                await store( { action: `result`, id: request.id, status: `applied`, message: `Recorded` } )
                return true
            }
            if( handlers[ request.operation ] ) {
                chain_safe = CHAIN_SAFE.includes( request.operation )
                const message = await handlers[ request.operation ]( request )
                // Succeeded: a lost answer never turns into `failed` (a send already queued)
                return await answer_handled( request.id, message ) && chain_safe
            }
            if( !terminal_agent ) throw new Error( `${ request.operation } is not a terminal control for ${ session.agent }.` )
            // Behind another request in this chain: back to the queue untouched,
            // whatever the agent's control_while_busy says (busy is stale by now)
            if( !first ) {
                await store( { action: `result`, id: request.id, status: `pending`, message: `Waiting for a safe terminal state.` } )
                return false
            }
            applying = true
            const result = await execute( {
                agent: session.agent, operation: request.operation,
                value: request.value, target: request.target, busy,
                timeout_ms: Math.min( 8_000, remaining - 1_000 ),
                // Expiry stops edits, but must still release a dialog we opened.
                dismiss: async predicate => {
                    if( !closed && predicate( await capture( pane ) ) ) await keys( pane, `Escape` )
                },
                capture: async () => {
                    active(); return capture( pane )
                },
                capture_styled: async () => {
                    active(); return capture( pane, 5_000, { escapes: true } )
                },
                send_text: async value => {
                    active(); return text( pane, value )
                },
                send_keys: async ( ...values ) => {
                    active(); return keys( pane, ...values )
                },
            } )
            // The pane changed: the monitor's idle tracking starts over
            revision++
            record( request, result )
            await store( { action: `result`, id: request.id, status: `applied`, message: result.message } )
            // The pane just changed: the monitor looks at it before anything else is typed
            return false
        } catch ( error ) {
            if( request ) {
                const pending = !closed && error.code === `CONTROL_PENDING` && deadline > now()
                // Only a terminal control that failed while applying may have touched
                // the pane. Refusals and handler failures leave it alone, so they never
                // reset the monitor's idle tracking (a refused `threads` call included).
                if( applying && !pending ) revision++
                await store( { action: `result`, id: request.id, status: pending ? `pending` : `failed`, message: error.message } ).catch( () => {} )
                // A pending request goes back to the queue: taking again now would only
                // retake it. A failed handler answer still leaves the pane untouched.
                return chain_safe && !pending
            } else {
                failures++
                next_poll = now() + Math.min( 60_000, 2_000 * 2 ** Math.min( failures, 5 ) )
                log.debug( `Control poll unavailable: ${ error.message }` )
            }
        }
    }
    return {
        get revision() {
            return revision
        },
        get applying() {
            return applying
        },
        /** `{ model?, effort? }` last applied through this bridge (launch flags otherwise) */
        get settings() {
            return { ...settings }
        },
        get busy() {
            return !!task
        },
        tick( { blocked = false, busy = false } = {} ) {
            if( closed || blocked || task || now() < next_poll ) return
            next_poll = now() + 2_000
            // Drain: a chain-safe answer is followed by the next request at
            // once, in queue order, at most MAX_DRAIN in a row. Only the first
            // request may type into the pane; a terminal control later in the
            // chain is deferred to the next tick, so nothing is typed without the
            // monitor looking at the pane in between (it starts no action while `busy`).
            const drain = async () => {
                for( let taken = 0; taken < MAX_DRAIN && !closed; taken++ ) {
                    if( !await poll( busy, taken === 0 ) ) return
                }
            }
            task = drain().finally( () => {
                // Leave monitor ticks for rules/web input even when Docker is slow.
                next_poll = Math.max( next_poll, now() + 2_000 )
                task = null
                applying = false
            } )
        },
        async close() {
            closed = true
            await task
        },
    }
}
