import { wait } from 'mentie'
import { log } from '../utils/log.js'
import { capture_pane } from '../tmux/capture.js'
import { without_ghost_text } from '../tmux/ghost_text.js'
import { send_keys } from '../tmux/send.js'
import { has_session, kill_session, mark_idle, mark_read, set_agent_status, set_next_turn, set_session_model } from '../tmux/session.js'
import { model_from_screen } from '../agents/model_screen.js'
import { screen_view } from '../agents/screen_view.js'
import { APPROVAL_HOOK_TIMEOUT_S } from '../agents/completion_capture.js'
import { IdleTracker, evaluate_rule, idle_timeout_for, strip_ansi } from './matcher.js'
import { execute_action } from './actions.js'
import { extract_session_id } from '../sessions/extract.js'
import { write_loop_deadline } from '../statusline/render.js'
import { agent_status as detect_agent_status, turn_running } from './activity.js'
import { WATCHDOG_NUDGE } from './watchdog.js'
import { owes_initial_prompt } from '../sessions/initial_prompt.js'

// Poll interval for pane capture
const POLL_INTERVAL_MS = 1_000

// A failed has-session is not proof the session ended: a busy tmux server or a
// failed spawn looks the same. Ending on one miss orphans a live agent with no
// monitor (no YOLO approvals, no nudges), so confirm across this many checks.
const SESSION_GONE_CHECKS = 5
export const AGENT_EXIT_SENTINEL = `__BABYSIT_AGENT_EXIT__`
const log_shutdown_timing = message => process.env.BABYSIT_DEBUG === `1`
    ? log.info( message )
    : log.debug( message )

// Debounce between consecutive fires of the same rule (sir-claudius lesson: redraw flicker)
export const DEBOUNCE_MS = 3_000

// Give an answered dialog time to close before judging a fresh one.
export const APPROVAL_COOLDOWN_MS = 2_000
// Claude shows a dialog while its PermissionRequest hook runs. Only one that outlives
// the hook waits on the pane approver. Stay under ~6 s: then Claude's permission_prompt
// notification marks the turn blocked
export const APPROVAL_SETTLE_MS = APPROVAL_HOOK_TIMEOUT_S * 1_000 + 1_000

// A lost login on screen asks for a real check at most this often while the
// screen keeps showing it
export const LOGOUT_RECHECK_MS = 15 * 60_000
const LOGOUT_SCREEN_LINES = 25

// A limit message on screen asks for an account switch at most this often
export const LIMIT_RECHECK_MS = 10 * 60_000
const LIMIT_SCREEN_LINES = 15

/**
 * The last `count` non-blank lines of a pane. Claude pins its composer to the
 * bottom, so a short transcript leaves a tall blank gap above it: counting raw
 * rows would cut off the very lines that matter.
 * @param {string} screen - ANSI-free pane capture
 * @param {number} count - Lines to keep
 * @returns {string} Joined tail
 */
const screen_tail = ( screen, count ) => screen
    .split( `\n` )
    .filter( line => line.trim() )
    .slice( -count )
    .join( `\n` )

/**
 * Whether the bottom of the pane shows the agent's subscription-limit message.
 * A hint like shows_logout: the switcher re-reads the account's quota first.
 * @param {string} screen - ANSI-free pane capture
 * @param {Object} agent - Adapter with limit_pattern
 * @returns {boolean} True when the latest lines match
 */
export const shows_limit = ( screen = ``, agent = null ) => {
    const pattern = agent?.limit_pattern
    return Boolean( pattern?.test( screen_tail( screen, LIMIT_SCREEN_LINES ) ) )
}

/**
 * Whether the bottom of the pane shows the agent's own logged-out message.
 * A hint, not a verdict: transcript text can quote the same words.
 * @param {string} screen - ANSI-free pane capture
 * @param {Object} agent - Adapter with auth_check.failure_pattern
 * @returns {boolean} True when the latest lines match
 */
export const shows_logout = ( screen = ``, agent = null ) => {
    const pattern = agent?.auth_check?.failure_pattern
    return Boolean( pattern?.test( screen_tail( screen, LOGOUT_SCREEN_LINES ) ) )
}

const EXIT_SENTINEL_PATTERNS = new Map()

/**
 * Read the supervised entrypoint's process exit marker from pane output.
 * @param {string} output - ANSI-normalised tmux pane output
 * @param {string|null} sentinel - Random token assigned to this session
 * @returns {number|null} Agent exit status, or null while the agent is running
 */
export const agent_exit_status = ( output = ``, sentinel = null ) => {

    if( !sentinel ) return null

    const key = String( sentinel )
    let pattern = EXIT_SENTINEL_PATTERNS.get( key )
    if( !pattern ) {
        const escaped_sentinel = key.replace( /[.*+?^${}()|[\]\\]/g, `\\$&` )
        pattern = new RegExp( `(?:^|\\n)${ AGENT_EXIT_SENTINEL }:${ escaped_sentinel }:(\\d{1,3})(?:\\n|$)` )
        if( EXIT_SENTINEL_PATTERNS.size >= 64 ) EXIT_SENTINEL_PATTERNS.clear()
        EXIT_SENTINEL_PATTERNS.set( key, pattern )
    }
    const text = String( output )
    const normalized = text.includes( `\r` ) ? text.replace( /\r/g, `` ) : text
    const match = normalized.match( pattern )
    const status = match ? Number( match[1] ) : null

    return status !== null && status <= 255 ? status : null

}

/**
 * Publish an activity transition, retaining the previous state on failure so
 * the monitor retries next tick. Going idle stamps the idle stretch: a
 * finished turn (running or waiting → idle) restarts its age and marks the
 * session unread; a turn starting from idle clears it; a monitor's first observation has
 * no previous state and only fills in a missing age (see mark_idle).
 * @param {Object} options
 * @param {string} options.session_name - Babysit tmux session name
 * @param {'idle'|'running'|'waiting'} options.agent_status - Newly observed activity
 * @param {'idle'|'running'|'waiting'|null} options.last_agent_status - Last published activity
 * @param {Function} [options.publish=set_agent_status] - Tmux publisher seam
 * @param {Function} [options.mark=mark_idle] - Idle/unread stamp seam
 * @param {Function} [options.clear=mark_read] - Unread clear seam (a new turn started)
 * @returns {Promise<'idle'|'running'|'waiting'|null>} Last successfully published activity
 */
export const publish_agent_status = async ( {
    session_name,
    agent_status,
    last_agent_status,
    publish = set_agent_status,
    mark = mark_idle,
    clear = mark_read,
} ) => {

    if( agent_status === last_agent_status ) return last_agent_status

    const published = await publish( session_name, agent_status )
    if( !published ) return last_agent_status

    if( agent_status === `idle` && last_agent_status !== `idle` ) {
        await mark( session_name, { finished: [ `running`, `waiting` ].includes( last_agent_status ) } )
    }

    // A new turn supersedes the unread one: the person (or the queue) answered it.
    // Spurious flips self-heal, the turn's end stamps unread again
    if( agent_status === `running` && last_agent_status === `idle` ) await clear( session_name )

    return agent_status

}


/**
 * publish_agent_status seams for a thread that stamps unread itself once it
 * has read the turn's replies (all muted, e.g. "idle", leaves it read): the
 * finish stamps only the idle age and hands the verdict over; a turn start
 * tells the thread before clearing. Empty (monitor stamps) otherwise.
 * @param {Object|null} thread - Thread runtime
 * @param {Object} [seams] - `{ mark_idle_fn, mark_read_fn }`
 * @returns {Object} `{ mark, clear }` or `{}`
 */
export const unread_seams = ( thread, { mark_idle_fn = mark_idle, mark_read_fn = mark_read } = {} ) => {
    if( !thread?.judges_unread?.() ) return {}
    return {
        mark: async ( name, options ) => {
            const marked = await mark_idle_fn( name, { ...options, unread: false } )
            if( options.finished ) thread.turn_finished()
            return marked
        },
        clear: name => {
            thread.turn_started()
            return mark_read_fn( name )
        },
    }
}

/**
 * Decide whether a rule should fire on this tick: the rule must match and
 * must not have fired within the debounce window. Idle rules carry their own
 * timing inside evaluate_rule; literal and regex rules fire on sight.
 *
 * @param {Object} rule - Parsed rule with on/timeout_s/last_fired_at
 * @param {Object} context - { output, idle_seconds, config }
 * @param {number} now - `Date.now()` for this tick
 * @returns {boolean} True if the action should fire this tick
 */
export const should_fire_rule = ( rule, context, now ) => {

    // Per-rule debounce — suppresses TUI redraw flicker from re-firing the same rule
    if( now - rule.last_fired_at < DEBOUNCE_MS ) return false

    return evaluate_rule( rule, context )

}

/**
 * Start the babysit monitoring loop
 * Watches a tmux session and executes babysit.yaml rules based on output
 * @param {Object} options
 * @param {string} options.session_name - Tmux session name
 * @param {Object} options.config - Parsed babysit config
 * @param {Array} options.rules - Parsed babysit rules
 * @param {Object} options.agent - Agent adapter
 * @param {Object|null} [options.web_bridge] - Optional filesystem bridge controller
 * @param {Function|null} [options.open_web_bridge_fn] - Retry bridge initialization until enabled
 * @param {number} [options.approval_settle_ms] - How long a dialog must stay before YOLO answers it
 * @param {boolean} [options.approve_dialogs=false] - YOLO: accept the agent's blocking prompts whose default is yes
 * @param {string|null} [options.trust_path] - Host mudbox/sandbox scratch dir: the one folder whose trust dialog Babysit answers
 * @param {string} [options.tmux_target] - Launch-bound agent pane when known
 * @param {Function} [options.on_session_id] - Callback when agent session ID is captured
 * @param {Function} [options.on_logout_screen] - Callback with the agent name when the pane shows a lost login
 * @param {Function} [options.on_limit_screen] - Callback when the pane shows a subscription limit
 * @param {Function} [options.on_status] - Callback with each tick's agent status and ANSI-stripped screen
 * @param {Function} [options.on_user_input] - Callback when the web companion delivered user input
 * @param {Object|null} [options.watchdog] - Stall watchdog from create_watchdog
 * @param {Function} [options.input_allowed] - () => false while recovery owns the pane
 * @param {Function} [options.closing] - () => true while a close is under way: what is typed now would be cut off
 * @param {Object|null} [options.initial_prompt] - Deferred launch prompt: { state(), ready( screen ), deliver( target ) }
 * @param {Function} [options.is_frozen] - Async: the current `babysit freeze` mark, falsy when not frozen
 * @param {Function} [options.on_frozen] - Called with each mark once the monitor stood down for it (freeze waits for that), null on thaw
 * @param {Function} [options.on_exit] - Callback when session ends
 * @param {Object|null} [options.launch_channel] - Live launch events (sessions/launch_channel.js); null = pane only
 * @param {Object|null} [options.thread] - Thread runtime (threads/runtime.js): readiness, queue, journal
 * @param {Function} [options.is_stuck] - () => `babysit stuck` flag, for the Needs-you reason
 * @returns {Promise<void>}
 */
export const start_monitor = async ( {
    session_name,
    config,
    rules,
    agent,
    web_bridge = null,
    open_web_bridge_fn = null,
    control_bridge = null,
    approve_dialogs = false,
    approval_settle_ms = APPROVAL_SETTLE_MS,
    trust_path = null,
    tmux_target = session_name,
    on_session_id,
    on_logout_screen = null,
    on_limit_screen = null,
    on_tick,
    on_status = null,
    on_user_input = null,
    watchdog = null,
    input_allowed = () => true,
    closing = () => false,
    initial_prompt = null,
    is_frozen = async () => false,
    on_frozen = null,
    on_exit,
    agent_exit_sentinel = null,
    launch_channel = null,
    thread = null,
    is_stuck = () => false,
    has_session_fn = has_session,
    capture_pane_fn = capture_pane,
    kill_session_fn = kill_session,
    publish_agent_status_fn = publish_agent_status,
    publish_model_fn = set_session_model,
    execute_action_fn = execute_action,
    command_runner = undefined,
    send_keys_fn = send_keys,
    write_loop_deadline_fn = write_loop_deadline,
    set_next_turn_fn = set_next_turn,
    wait_fn = wait,
} ) => {

    const idle_tracker = new IdleTracker()
    // How long the pane itself has sat still. Background work never resets it: that holds the
    // idle clock at zero, but readiness must still see an abandoned turn go stale
    const pane_tracker = new IdleTracker()
    let session_id_captured = false
    let last_written_deadline = null
    let last_next_turn = null
    let last_agent_status = null
    let last_model = null
    let action_task = null
    let action_busy = false
    let reset_after_action = false
    let agent_target = web_bridge?.tmux_target || tmux_target
    let control_revision = control_bridge?.revision || 0
    let approval_ready_at = 0
    let dialog_seen = { key: null, at: 0 }
    let logout_check_ready_at = 0
    let limit_check_ready_at = 0
    let frozen = false
    let acked_mark = null
    let limit_seen = false
    let trust_answered = false

    // Long segmented actions wait for the agent between messages. Keep the
    // monitor heartbeat and pane publishing alive while that happens, but
    // give the work exclusive ownership of tmux input.
    const own_input = ( work, failure ) => {
        action_busy = true
        action_task = Promise.resolve()
            .then( work )
            .catch( error => log.error( `${ failure }: ${ error.message }` ) )
            .finally( () => {
                action_busy = false
                reset_after_action = true
            } )
    }

    const begin_action = ( rule, now ) => {

        // A close may have claimed the session, even since this tick began
        if( closing() ) return
        // The agent is about to work again: a close when safe must not read the old verdict
        thread?.on_rule_input?.()
        log.info( `Rule matched: on=${ rule.on.type }${ rule.on.value ? ` (${ rule.on.value })` : `` }` )
        rule.last_fired_at = now
        if( rule.on.type !== `watchdog` ) thread?.event( `rule`, `Rule on ${ rule.on.type }${ rule.on.value ? ` ${ rule.on.value }` : `` } fired`, { on: rule.on.type } )
        // A failed named command shows in the thread, not only in the monitor log
        const on_command_failed = ( name, message ) => thread?.event( `rule`, `Command ${ name } failed: ${ message }`, { on: `command`, command: name } )
        own_input( () => execute_action_fn( agent_target, rule.do, config, { launch_channel, agent, run_command: command_runner, on_command_failed } ), `Action failed` )

    }

    // A queued message owns tmux input like a rule action
    const begin_delivery = ( { item, interrupt } ) => {

        // The item stays queued and goes out on resume
        if( closing() ) return
        log.info( `Queue: delivering ${ item.trigger } item ${ item.id }${ interrupt ? ` (interrupt)` : `` }` )
        own_input( () => thread.deliver( item, agent_target ), `Queue delivery failed` )

    }

    const finish_action = async () => {
        if( action_task ) await action_task
        action_task = null
    }

    // Find the idle rule once — used to publish the countdown for the statusline
    const idle_rule = rules.find( r => r.on.type === `idle` )

    // The watchdog's nudge runs as a regular action so it owns tmux input the same way
    const watchdog_rule = { on: { type: `watchdog` }, do: WATCHDOG_NUDGE, last_fired_at: 0 }

    // Gone only when every check over ~SESSION_GONE_CHECKS seconds misses
    const session_gone = async () => {
        for( let check = 1; check <= SESSION_GONE_CHECKS; check++ ) {
            if( await has_session_fn( session_name ) ) return false
            if( check < SESSION_GONE_CHECKS ) await wait_fn( POLL_INTERVAL_MS )
        }
        return true
    }

    log.info( `Monitoring session: ${ session_name }` )
    log.debug( `${ rules.length } rules loaded, polling every ${ POLL_INTERVAL_MS }ms` )

    try {

        while( true ) {

            // Web access may be initialized after this session starts. Retry on
            // each tick so running sessions appear without restarting the agent,
            // frozen ones included: the web is where they can be unfrozen.
            if( !web_bridge && open_web_bridge_fn ) {
                web_bridge = await open_web_bridge_fn()
                agent_target = web_bridge?.tmux_target || tmux_target
            }

            // Frozen (`babysit freeze`): anything typed into the paused pane would
            // replay on thaw, and docker exec fails against a paused container.
            // A babysit action still typing finishes first and nothing new starts;
            // then the monitor stands down, acknowledges (freeze pauses only
            // after that) and only watches for the session ending.
            const frozen_mark = await is_frozen()
            if( frozen_mark ) {
                if( !frozen && action_busy ) {
                    await wait_fn( POLL_INTERVAL_MS )
                    continue
                }
                if( !frozen ) {
                    log.info( `Session frozen; monitor standing down until babysit unfreeze` )
                    frozen = true
                }
                // Every freeze waits for its own mark: a quick unfreeze + freeze
                // between ticks must not go unanswered
                if( frozen_mark !== acked_mark ) {
                    acked_mark = frozen_mark
                    await on_frozen?.( frozen_mark )
                }
                // The web keeps listing a frozen session, so it can be unfrozen from there
                if( web_bridge ) {
                    try {
                        await web_bridge.heartbeat()
                        await web_bridge.process_requests( { frozen: true } )
                    } catch ( error ) {
                        log.debug( `Web bridge heartbeat failed for ${ session_name }: ${ error.message }` )
                    }
                }
                if( await session_gone() ) {
                    log.info( `Session ended while frozen: ${ session_name }` )
                    await finish_action()
                    if( on_exit ) await on_exit( { exit_status: null } )
                    break
                }
                await wait_fn( POLL_INTERVAL_MS )
                continue
            }

            if( frozen ) {
                log.info( `Session unfrozen; monitor resumed` )
                frozen = false
                acked_mark = null
                await on_frozen?.( null )
                idle_tracker.reset()
                pane_tracker.reset()
                watchdog?.restart()
                approval_ready_at = Date.now() + APPROVAL_COOLDOWN_MS
                dialog_seen = { key: null, at: 0 }
            }

            on_tick?.()
            if( control_bridge && control_bridge.revision !== control_revision ) {
                idle_tracker.reset()
                pane_tracker.reset()
                control_revision = control_bridge.revision
            }

            if( reset_after_action ) {
                idle_tracker.reset()
                pane_tracker.reset()
                reset_after_action = false
                action_task = null
            }

            // Real tmux `capture_pane` fails whenever the session is gone, so skip
            // the pre-capture `tmux has-session` probe on the happy path. Keep it
            // when a test injects custom `has_session_fn`/`capture_pane_fn` seams.
            const live_tmux_capture = has_session_fn === has_session && capture_pane_fn === capture_pane
            if( !live_tmux_capture && await session_gone() ) {
                log.info( `Session ended: ${ session_name }` )
                write_loop_deadline_fn( `idle` )
                await finish_action()
                if( on_exit ) await on_exit( { exit_status: null } )
                break
            }

            let raw_output
            try {
                // Styled, so readiness can tell Claude's dim suggested prompt from a draft
                raw_output = await capture_pane_fn( agent_target, 5_000, { escapes: true } )
            } catch {
                // What happened meanwhile is unknown: a dialog starts settling anew
                dialog_seen = { key: null, at: 0 }
                if( live_tmux_capture && await session_gone() ) {
                    log.info( `Session ended: ${ session_name }` )
                    write_loop_deadline_fn( `idle` )
                    await finish_action()
                    if( on_exit ) await on_exit( { exit_status: null } )
                    break
                }
                log.debug( `Failed to capture pane, session may be closing` )
                await wait_fn( POLL_INTERVAL_MS )
                continue
            }

            // Strip ANSI once and reuse for both the viewed pane (OpenCode cuts its
            // wide-pane sidebar) and the raw web peek (which keeps the sidebar).
            const plain_output = strip_ansi( raw_output )
            const clean_output = screen_view( agent, plain_output )

            // A startup dialog (trust defaults to "No, exit") or a launch prompt
            // still owed keeps every Babysit submission off the pane: rules, loop,
            // watchdog, control, YOLO and web messages. Web keys and typing pass.
            const startup_dialog = agent?.startup_dialog?.( clean_output ) || null
            const prompt_state = initial_prompt?.state() || null
            const submit_blocked = Boolean( startup_dialog ) || owes_initial_prompt( prompt_state )
            const can_type = !submit_blocked && input_allowed()

            // Track idle state
            const idle_seconds = idle_tracker.update( clean_output )
            const still_seconds = pane_tracker.update( clean_output )

            // Launch events refine pane activity when this launch reports turn
            // starts. Poll the channel at its fast cadence while the agent looks busy.
            // Eager while running, and while a check-in reply is awaited: its close must not lag the pane
            launch_channel?.tick( { eager: last_agent_status === `running` || Boolean( watchdog?.awaiting?.() ) } )
            const turn = launch_channel?.reports_turns() ? { ...launch_channel.turn(), reports_turns: true } : null
            const agent_status = detect_agent_status( clean_output, agent?.name, idle_seconds, turn )

            // Running only because events say so: the pane alone would call it idle
            const events_running = agent_status === `running` && turn_running( turn, idle_seconds )

            // Background terminals are unfinished work, even when their pane
            // is static. Restart the idle timer once their footer disappears.
            if( agent_status === `waiting` ) idle_tracker.reset()
            if( on_status ) await on_status( agent_status, clean_output )
            watchdog?.observe( agent_status, clean_output, turn )

            // Store activity with the tmux session itself. Only transitions issue
            // a command, keeping the one-second monitor poll cheap. Failed writes
            // stay pending so a transient tmux error is retried on the next tick.
            last_agent_status = await publish_agent_status_fn( {
                session_name,
                agent_status,
                last_agent_status,
                ...unread_seams( thread ),
            } )

            // The status bar names the model; a changed screen reading publishes once
            const model = model_from_screen( agent?.name, clean_output )
            if( model && model !== last_model && await publish_model_fn( session_name, model ) ) last_model = model

            // Publish the idle countdown deadline for the statusline (only when it changes)
            // The web's countdown for a yaml `on: idle` loop: only while the agent sits idle
            let rule_timer = null
            if( idle_rule ) {
                const deadline = agent_status === `waiting` ? `idle` : idle_tracker.get_deadline( idle_timeout_for( idle_rule, config ) )
                if( agent_status === `idle` && can_type && Number.isFinite( deadline ) ) rule_timer = { at_s: deadline, wait_s: idle_timeout_for( idle_rule, config ) }
                if( deadline !== null && deadline !== last_written_deadline ) {
                    write_loop_deadline_fn( deadline )
                    last_written_deadline = deadline
                }

                // Per session for `babysit watch`: the deadline only while idle, so a
                // busy pane (new deadline every tick) costs one write, not one a second.
                // Failed writes stay pending and retry next tick.
                const next_turn = agent_status === `idle` && deadline !== null ? deadline : agent_status
                if( next_turn !== last_next_turn && await set_next_turn_fn( session_name, next_turn ) ) last_next_turn = next_turn
            }

            // Try to capture session ID from agent output (one-time). A structured
            // identity from the launch channel outranks scraping, so skip it then.
            if( !session_id_captured && agent?.session_id_pattern && !launch_channel?.identity() ) {
                const captured_id = extract_session_id( clean_output, agent.session_id_pattern )
                if( captured_id ) {
                    session_id_captured = true
                    log.info( `Captured agent session ID: ${ captured_id }` )
                    if( on_session_id ) on_session_id( captured_id )
                }
            }

            // The probe it starts decides the verdict. Re-asks while the
            // screen still shows it, so a check skipped for a busy lease retries.
            const logout_shown = shows_logout( clean_output, agent )
            if( on_logout_screen && Date.now() >= logout_check_ready_at && logout_shown ) {
                log.info( `Pane shows a lost ${ agent.name } login; requesting an authentication check` )
                logout_check_ready_at = Date.now() + LOGOUT_RECHECK_MS
                on_logout_screen( agent.name )
            }

            // Not awaited: the handler probes accounts and may restart the session
            // (it logs the sighting itself, only when an account switch is possible)
            const limit_shown = shows_limit( clean_output, agent )
            if( on_limit_screen && Date.now() >= limit_check_ready_at && limit_shown ) {
                limit_check_ready_at = Date.now() + LIMIT_RECHECK_MS
                on_limit_screen( agent.name )
            }

            // Readiness, stats and background journal work; never awaits docker or models
            if( thread ) {
                try {
                    // Journal a limit once per sighting, not every tick it stays on screen
                    if( limit_shown && !limit_seen ) thread.event( `limit`, `Usage limit reached` )
                    limit_seen = limit_shown
                    thread.observe( {
                        // After a turn Claude pre-fills its composer with a dim suggestion;
                        // as plain text it reads as a draft and the thread never gets ready
                        // Claude only: Codex knows its empty composer by its dim placeholder
                        screen: agent?.name === `claude` ? screen_view( agent, without_ghost_text( raw_output ) ) : clean_output,
                        activity: agent_status,
                        turn,
                        idle_seconds: agent_status === `waiting` ? still_seconds : idle_seconds,
                        input_allowed: can_type,
                        logout: logout_shown,
                        limit: limit_shown,
                        stuck: is_stuck(),
                        rule_timer,
                    } )
                } catch ( error ) {
                    log.debug( `Thread tick failed for ${ session_name }: ${ error.message }` )
                }
            }

            // The entrypoint knows when the coding agent exits before Docker's
            // daemon finishes its bounded stream/task cleanup. Capture the native
            // session id first, then end tmux so the foreground CLI can return while
            // the detached monitor finalises credentials safely.
            // The exit event is a second witness for the same status: a pane
            // that never painted the sentinel (cleared, scrolled) still ends here.
            const exit_status = agent_exit_status( clean_output, agent_exit_sentinel ) ?? launch_channel?.exit()?.exit_status ?? null
            if( exit_status !== null ) {
                const exit_started_at = Date.now()

                log_shutdown_timing( `Shutdown: agent exited with status ${ exit_status }; releasing tmux foreground` )
                write_loop_deadline_fn( `idle` )
                await kill_session_fn( session_name )
                log_shutdown_timing( `Shutdown: tmux released in ${ Date.now() - exit_started_at }ms` )
                await finish_action()
                if( on_exit ) await on_exit( { exit_status } )
                break
            }

            // Host mudbox/sandbox: Claude asks to trust the fresh, empty scratch
            // dir babysit just made. Answer "Yes" (one Down off "No, exit") only
            // for that exact path, once per launch; every other folder stays the user's call.
            const trust_dialog = startup_dialog === `trust` && trust_path && !trust_answered && !action_busy
            if( trust_dialog && agent?.trust_dialog_path?.( clean_output ) === trust_path ) {
                trust_answered = true
                log.info( `Trusting the session scratch dir ${ trust_path }` )
                await send_keys_fn( agent_target, `Down` )
                await send_keys_fn( agent_target, `Enter` )
                thread?.event( `dialog`, `Trusted the session scratch dir` )
                idle_tracker.reset()
                await wait_fn( POLL_INTERVAL_MS )
                continue
            }

            // The deferred launch prompt goes in once the agent can take it
            if( prompt_state === `pending` && !startup_dialog && !action_busy && !control_bridge?.busy && initial_prompt.ready( clean_output ) ) {
                own_input( () => initial_prompt.deliver( agent_target ), `Deferred initial prompt failed` )
                await wait_fn( POLL_INTERVAL_MS )
                continue
            }

            // YOLO: accept prompts that still stop the agent, the way a person
            // would. Babysit's own input owners finish first.
            const dialog = approve_dialogs && agent?.yolo_dialog?.( clean_output )
            if( !dialog || dialog.key !== dialog_seen.key ) dialog_seen = { key: dialog?.key ?? null, at: Date.now() }
            const settled = dialog && Date.now() - dialog_seen.at >= approval_settle_ms
            if( settled && !action_busy && !control_bridge?.busy && can_type && Date.now() >= approval_ready_at ) {
                dialog_seen = { key: null, at: 0 }

                // Look once more right before the key: an Enter after the dialog closed would
                // submit whatever sits in the composer. Input may have a new owner by then too
                const latest = await capture_pane_fn( agent_target, 5_000 ).catch( () => `` )
                const taken = action_busy || control_bridge?.busy || !input_allowed() || closing() || control_bridge && control_bridge.revision !== control_revision
                if( taken || agent.yolo_dialog( screen_view( agent, strip_ansi( latest ) ) )?.key !== dialog.key ) {
                    await wait_fn( POLL_INTERVAL_MS )
                    continue
                }

                log.info( `YOLO answered "${ dialog.answer }" to "${ dialog.question }"${ dialog.title ? ` (${ dialog.title.slice( 0, 120 ) })` : `` }` )
                await send_keys_fn( agent_target, `Enter` )
                thread?.event( `dialog`, `Answered "${ dialog.answer }" to "${ dialog.question }"`.slice( 0, 300 ) )
                approval_ready_at = Date.now() + APPROVAL_COOLDOWN_MS
                idle_tracker.reset()
                await wait_fn( POLL_INTERVAL_MS )
                continue
            }

            // Publish first, then claim a bounded request batch. A person's web
            // message may interrupt the agent or a rule; only a blocked
            // submission (startup dialog, owed launch prompt) refuses it.
            let bridge_sent = false
            control_bridge?.tick( { blocked: action_busy || !can_type || closing(), busy: agent_status === `running` } )
            if( web_bridge ) {
                try {
                    await web_bridge.publish( {
                        // The web peek shows the pane as it is (OpenCode's sidebar included);
                        // the bridge views it itself where it parses questions
                        output: plain_output,
                        activity: agent_status,
                    } )
                    // Polls reserve input briefly; leave web requests queued rather
                    // than claiming and rejecting them during an empty poll.
                    if( !control_bridge?.busy ) {
                        const bridge_result = await web_bridge.process_requests( { submit_blocked } )
                        bridge_sent = bridge_result.sent
                    }
                } catch ( error ) {
                    log.debug( `Web bridge tick failed for ${ session_name }: ${ error.message }` )
                }
            }

            if( bridge_sent ) {
                on_user_input?.()
                thread?.on_user_input()
                watchdog?.restart()
                idle_tracker.reset()
                await wait_fn( POLL_INTERVAL_MS )
                continue
            }

            // A long action can finish while this tick is awaiting tmux or
            // bridge I/O. Reset before evaluating the captured pre-finish
            // screen so it cannot immediately trigger another rule.
            if( reset_after_action || control_bridge && control_bridge.revision !== control_revision ) {
                idle_tracker.reset()
                control_revision = control_bridge?.revision || 0
                reset_after_action = false
                action_task = null
                await wait_fn( POLL_INTERVAL_MS )
                continue
            }

            // A dialog YOLO is about to answer takes no rule text, watchdog nudge or queue item
            if( action_busy || control_bridge?.busy || !can_type || dialog ) {
                await wait_fn( POLL_INTERVAL_MS )
                continue
            }

            // Evaluate rules in order — first match wins
            const now = Date.now()

            // Queue first: due items outrank the watchdog and idle rules
            const delivery = thread?.next_delivery()
            if( delivery ) {
                begin_delivery( delivery )
                await wait_fn( POLL_INTERVAL_MS )
                continue
            }

            // A stalled verdict outranks rules: the stretch it judged is still quiet
            const watchdog_text = await watchdog?.take( agent_status )
            if( watchdog_text ) {
                watchdog_rule.do = { text: watchdog_text }
                begin_action( watchdog_rule, now )
                await wait_fn( POLL_INTERVAL_MS )
                continue
            }

            const context = { output: clean_output, idle_seconds, config }

            for( const rule of rules ) {

                if( rule.on.type === `idle` && ( agent_status === `waiting` || events_running ) ) continue
                if( !should_fire_rule( rule, context, now ) ) continue

                begin_action( rule, now )

                // First match wins — stop evaluating further rules
                break

            }

            await wait_fn( POLL_INTERVAL_MS )

        }
    } finally {
        await finish_action()
        if( control_bridge ) await control_bridge.close()
        if( web_bridge ) await web_bridge.close()
    }

}
