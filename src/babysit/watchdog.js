import { get_agent } from '../agents/index.js'
import { last_client_activity } from '../control/stuck.js'
import { log } from '../utils/log.js'
import { DEFAULT_PROMPTS } from './prompts.js'

// Default texts live in prompts.js; re-exported for existing importers
export const WATCHDOG_NUDGE = DEFAULT_PROMPTS.watchdog
export const CHECK_IN_NUDGE = DEFAULT_PROMPTS.check_in

// A check-in answered with a bare "idle" back-off: each one adds another waiting_s
// to the next, up to this many extra (15 → 30 → 45 → 60 min at the default 15)
const MAX_BACKOFF_STEPS = 3

// Quiet time after which a started check-in reply counts as over
const SETTLED_MS = 3_000

const BARE_IDLE = /^idle\.?$/i

// Default reply reader: the last bullet (an assistant message or a tool call)
// above the composer (`❯`, `›`; not a `❯ 1. Yes` dialog option), with the
// indented rows that continue it, bullet stripped. `● idle` + `  except worker 2`
// is no bare idle. Rows under the composer are controls, like Claude's `● main`
// agent list, never replies. Blank padding is skipped before the 25-row window
const last_bullet = screen => {

    const rows = screen.split( `\n` )
    const composer = rows.findLastIndex( row => /^\s*[❯›](?!\s*\d+\.)/.test( row ) )
    const above = rows.slice( 0, composer < 0 ? undefined : composer ).filter( row => row.trim() ).slice( -25 )

    const start = above.findLastIndex( row => /^\s*[●•⏺]/.test( row ) )
    if( start < 0 ) return null

    const rest = above.slice( start + 1 )
    const own = rest.findIndex( row => !/^\s/.test( row ) )
    const continued = own < 0 ? rest : rest.slice( 0, own )
    return [ above[ start ], ...continued ].map( row => row.trim() ).join( `\n` ).replace( /^[●•⏺]\s*/, `` )

}

/**
 * Whether the agent's last message is a bare "idle". An adapter whose replies
 * carry no bullet reads its own (`screen.last_reply`, Antigravity).
 * @param {string} screen - Visible pane text, ANSI stripped
 * @param {string} [agent] - Native agent name
 * @returns {boolean}
 */
export const replied_idle = ( screen, agent ) => {
    const read = get_agent( agent )?.screen?.last_reply ?? last_bullet
    return BARE_IDLE.test( read( String( screen ?? `` ) ) ?? `` )
}

/**
 * Watch for agents that went quiet without reason. A quiet stretch starts at
 * the last `running` tick; once it outlasts the threshold for the current
 * status, an LLM judges the screen, at most once per stretch, and a stalled
 * verdict queues one nudge. Typing into the session restarts the stretch.
 * An agent waiting on background work skips the judge and is asked to check in
 * every `waiting_s` until it runs again; check-ins the agent answers with a bare
 * "idle" back off by another `waiting_s` each (up to 4x), and any other reply,
 * or typing, starts over.
 *
 * @param {Object} options
 * @param {string} options.session_name - Tmux session, for the typing check
 * @param {string} [options.agent] - Native agent name, for reading its replies
 * @param {number} options.idle_s - Quiet seconds before judging an idle agent; 0 disables
 * @param {number} options.waiting_s - Quiet seconds between check-ins for a waiting agent; 0 disables
 * @param {Function} options.judge - ({ status, quiet_minutes }) => verdict or null
 * @param {Function} [options.is_stuck] - True while the agent flagged itself stuck
 * @param {Function} [options.skips_idle] - True while an idle rule already nudges
 * @param {Function} [options.typed_at] - Last user keypress in epoch ms, or null
 * @param {Function} [options.now] - Millisecond clock
 * @param {Object} [options.prompts] - Nudge texts keyed `watchdog` and `check_in`; defaults to DEFAULT_PROMPTS
 * @returns {{ observe: Function, take: Function, restart: Function, awaiting: Function }}
 */
export const create_watchdog = ( {
    session_name,
    agent,
    idle_s,
    waiting_s,
    judge,
    is_stuck = () => false,
    skips_idle = () => false,
    typed_at = () => last_client_activity( session_name ),
    now = Date.now,
    prompts = DEFAULT_PROMPTS,
} ) => {

    let stretch = 0
    let quiet_since = null
    let judged = false
    let checking = false
    let nudge = null // Kind of the queued nudge: `watchdog` or `check_in`
    let judged_at = null

    // Consecutive check-ins answered "idle"
    let idle_streak = 0
    let last_seq = 0 // Newest launch-event seq seen; never moves back on a null tick

    /**
     * A delivered check-in awaiting its reply: null, or `{ seq, began, quiet_since }`.
     * The reply begins on a `running` tick, or, from launch events, when a turn
     * starts after delivery (`seq`): exact even if the whole turn fits between
     * polls. It is over once that turn closes, or once the pane stayed
     * non-running for SETTLED_MS after it began: agy closes no turn while
     * background work runs (its Stop says `fullyIdle: false`, live 1.5.32).
     * A permission-blocked turn never settles (the next check-in replaces it);
     * an interrupted or failed one is over but no idle answer. A close is read
     * one poll after it is first seen, so the pane has caught up with the hook.
     * Without turn events a reply that fits between two polls is still missed:
     * the pane alone cannot tell it from the old one.
     */
    let pending = null

    const track_reply = ( status, screen, turn ) => {

        if( !pending ) return

        const fresh = turn?.reports_turns === true && ( turn.started_seq ?? 0 ) > pending.seq
        pending.began ||= status === `running` || fresh
        if( !pending.began || status === `running` || turn?.state === `blocked` ) {
            pending.quiet_since = pending.closed_at = null
            return
        }

        pending.quiet_since ??= now()
        const closed = fresh && turn.state === `closed`
        if( closed && pending.closed_at === null ) {
            pending.closed_at = now()
            return
        }
        if( !closed && now() - pending.quiet_since < SETTLED_MS ) return

        if( closed && turn.status !== `completed` ) idle_streak = 0
        else idle_streak = replied_idle( screen, agent ) ? idle_streak + 1 : 0
        pending = null

    }

    // Someone else took the session (typing, web input): the back-off and any
    // awaited check-in reply no longer describe it
    const forget = () => {
        idle_streak = 0
        pending = null
    }

    const limit_s = status => status === `waiting` ? waiting_s * ( 1 + Math.min( idle_streak, MAX_BACKOFF_STEPS ) ) : idle_s
    const excluded = status => is_stuck() || status === `idle` && skips_idle()

    // A new quiet stretch: the agent ran, or input arrived
    const reset_stretch = () => {
        stretch++
        quiet_since = null
        judged = false
        nudge = null
    }

    const check = async status => {

        const current = stretch
        const stale = () => current !== stretch
        checking = true

        // The user typing counts as activity: they are handling this session
        const typed_since_quiet = async () => {
            const typed = await typed_at()
            if( stale() || !typed || typed <= quiet_since ) return stale()
            quiet_since = typed
            forget()
            return true
        }

        try {

            if( await typed_since_quiet() ) return

            const quiet_minutes = Math.round( ( now() - quiet_since ) / 60_000 )
            const verdict = status === `waiting`
                ? { nudge: true, reason: `check-in`, judge: `none` }
                : await judge( { status, quiet_minutes } )
            if( stale() ) return
            if( !verdict ) throw new Error( `no judge answered` )

            // Judging takes a while; a draft typed meanwhile must not get our text appended
            if( await typed_since_quiet() ) return

            const { nudge: stalled, reason, judge: judged_by } = verdict
            judged = true
            judged_at = now()
            nudge = stalled ? status === `waiting` ? `check_in` : `watchdog` : null
            log.info( `Watchdog ${ stalled ? `nudging` : `leaving` } ${ status } ${ session_name } after ${ quiet_minutes }m (${ judged_by }): ${ reason }` )

        } catch ( error ) {

            // Try again after another full threshold, never on the next tick
            log.warn( `Watchdog could not judge ${ session_name }, retrying later: ${ error.message }` )
            if( !stale() ) quiet_since = now()

        } finally {
            checking = false
        }

    }

    return {

        /**
         * Feed each tick's activity; starts a judgment once a stretch is due.
         * @param {'idle'|'running'|'waiting'} status - Current activity
         * @param {string} [screen] - Visible pane, ANSI stripped
         * @param {Object|null} [turn] - Launch-channel turn state with `reports_turns`, or null
         */
        observe( status, screen = ``, turn = null ) {

            last_seq = turn?.seq ?? last_seq

            // The check-in's turn is over: was the answer a bare "idle"?
            track_reply( status, screen, turn )

            if( status === `running` ) return reset_stretch()

            quiet_since ??= now()

            const limit = limit_s( status )
            if( checking || judged || !limit || excluded( status ) ) return
            if( now() - quiet_since < limit * 1_000 ) return

            check( status )

        },

        /** Whether a delivered check-in still awaits its reply: poll launch events eagerly */
        awaiting: () => pending !== null,

        /**
         * Input from outside tmux (the web companion) starts a fresh stretch.
         */
        restart: () => {
            forget()
            reset_stretch()
        },

        /**
         * Claim a queued nudge, once. Exclusions that arose while the judge
         * thought (stuck, an idle rule taking over) cancel it.
         * @param {'idle'|'running'|'waiting'} status - Current activity
         * @returns {Promise<string|null>} Text the monitor should type, or null
         */
        async take( status ) {

            if( !nudge ) return null
            const kind = nudge
            nudge = null

            // Check-ins repeat every threshold for as long as the agent keeps waiting
            if( kind === `check_in` ) {
                judged = false
                quiet_since = now()
            }

            if( excluded( status ) || kind === `check_in` && status !== `waiting` ) return null

            // Delivery can wait behind other input owners; a draft started since stays untouched
            const typed = await typed_at()
            if( typed && typed > judged_at ) {
                forget()
                reset_stretch()
                return null
            }

            // Turns up to here predate the check-in; its own starts later
            if( kind === `check_in` ) pending = { seq: last_seq, began: false, quiet_since: null, closed_at: null }

            return prompts[ kind ]

        },

    }

}
