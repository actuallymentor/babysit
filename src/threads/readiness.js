import { OPEN_TURN_STALE_S } from '../babysit/activity.js'
import { is_esc_footer, parse_question } from '../agents/question.js'

/**
 * Readiness: may Babysit type a queued message into the pane right now?
 *
 *   ready   = idle, an empty composer positively identified, no dialog,
 *             no lost login or limit, no background work, continuation
 *             settled, not frozen, and the root turn closed per launch events
 *   blocked = why not, when the reason is something other than "working":
 *             dialog | auth | limit | continuation | background | unknown | null
 *
 *   turn_over = only with `background`: the turn itself ended and the composer
 *             is empty, so a message may go in while a shell or subagent runs on.
 *             Loops and scripted steps still wait for that work
 *
 * Unknown screens are never ready: typing into a dialog Babysit does not
 * recognise answers it. Pure on purpose; the monitor feeds it each tick.
 */

export const BLOCKED = [ `dialog`, `auth`, `limit`, `continuation`, `background`, `unknown` ]

// Blocks that a busy=interrupt item may still type over: work in progress
const INTERRUPTIBLE = new Set( [ null, `background` ] )

// A person's Send now also types over screens Babysit cannot read: their call
const FORCEABLE = new Set( [ ...INTERRUPTIBLE, `unknown` ] )

/**
 * Whether the agent's input composer (empty or drafted) owns the pane bottom.
 * Mutually exclusive with a modal question dialog.
 * @param {Object} agent - Adapter with screen.composer_visible or screen.composer
 * @param {string} screen - Viewed pane
 * @returns {boolean}
 */
const has_composer = ( agent, screen = `` ) => Boolean( agent?.screen?.composer_visible?.( screen ) ?? agent?.screen?.composer?.( screen ) )

/**
 * Whether the pane bottom shows a dialog waiting on a person.
 * @param {Object} agent - Adapter (screen.approval, yolo_dialog, screen.owned_dialog, screen.question_panel)
 * @param {string} screen - Viewed pane (agents/screen_view.js)
 * @returns {boolean}
 */
export const shows_dialog = ( agent, screen = `` ) => {

    const rules = agent?.screen || {}
    const lines = screen.trimEnd().split( `\n` ).slice( -8 )

    if( rules.approval && lines.some( line => rules.approval.test( line ) ) ) return true
    if( agent?.yolo_dialog?.( screen ) ) return true
    if( rules.owned_dialog?.( screen ) ) return true
    // Hard bottom-anchored question panels always win over composer heuristics
    if( rules.question_panel?.( screen ) ) return true
    if( has_composer( agent, screen ) ) return false
    if( parse_question( screen, agent ) ) return true

    // Any numbered menu with a cursor above a standalone Escape footer (Claude's
    // generic dialog shape) is a dialog, approving or not. Shares is_esc_footer
    // so Antigravity's `esc to cancel` status bar and Claude's auto-continue notice never trip it.
    const tail = lines.filter( line => line.trim() )
    const footer = is_esc_footer( tail.at( -1 ) )
    return footer && tail.some( line => /^\s*[❯›]\s*\d+\.\s+\S/.test( line ) )

}

/**
 * @param {Object} agent - Adapter with screen.composer
 * @param {string} screen - Viewed pane
 * @returns {boolean} An empty composer is on screen
 */
export const shows_composer = ( agent, screen = `` ) => Boolean( agent?.screen?.composer?.( screen ) )

/**
 * Assess one tick.
 * @param {Object} input
 * @param {Object} input.agent - Adapter
 * @param {string} input.screen - Viewed pane
 * @param {'idle'|'running'|'waiting'} input.activity - Monitor activity
 * @param {Object|null} [input.turn] - Launch-channel turn, with `reports_turns`
 * @param {number} [input.idle_seconds=0] - Seconds the pane has been still
 * @param {boolean} [input.frozen=false] - `babysit freeze` mark
 * @param {boolean} [input.input_allowed=true] - Continuation settled
 * @param {boolean} [input.logout=false] - Pane shows a lost login
 * @param {boolean} [input.limit=false] - Pane shows a usage limit
 * @returns {{ ready: boolean, blocked: string|null, turn_over?: boolean }}
 */
export const assess_readiness = ( {
    agent,
    screen = ``,
    activity,
    turn = null,
    idle_seconds = 0,
    frozen = false,
    input_allowed = true,
    logout = false,
    limit = false,
} ) => {

    const not = blocked => ( { ready: false, blocked } )

    // A frozen pane is listed as frozen already; nothing is typed into it
    if( frozen ) return not( null )
    if( !input_allowed ) return not( `continuation` )
    if( logout ) return not( `auth` )
    if( limit ) return not( `limit` )
    if( shows_dialog( agent, screen ) ) return not( `dialog` )

    // A turn the launch channel reports as waiting on a permission is a dialog
    // even while the pane still looks busy: judged before activity, so a
    // busy=interrupt item never types into it. A stale one is an Escape that
    // fired no hook.
    const fresh = idle_seconds < OPEN_TURN_STALE_S
    if( turn?.reports_turns && turn.state === `blocked` && fresh ) return not( `dialog` )

    // Only launch events prove the turn ended: without them the pane alone could be
    // a silent tool. A stale open turn is an Escape that fired no hook, or Antigravity,
    // which reports the end only once its background tasks are done too
    if( activity === `waiting` ) {
        const empty = shows_composer( agent, screen )
        // A permission wait never ages into typeable background work without its composer back
        if( turn?.reports_turns && turn.state === `blocked` && !empty ) return not( `dialog` )
        const ended = Boolean( turn?.reports_turns ) && ( turn.state === `closed` || !fresh )
        return { ...not( `background` ), turn_over: ended && empty }
    }
    if( activity !== `idle` ) return not( null )

    // An open root turn is still working (Codex subagents show nothing in the pane, gotcha 169)
    if( turn?.reports_turns && turn.state === `open` && fresh ) return not( null )

    // A person's draft, or a screen we cannot read: never type into it
    if( !shows_composer( agent, screen ) ) return not( `unknown` )

    return { ready: true, blocked: null }

}

/**
 * Whether a busy=interrupt item may type now: work in progress is fine,
 * anything waiting on a person (dialog, login, limit) or unreadable is not.
 * @param {{ blocked: string|null }} readiness - assess_readiness result
 * @param {boolean} [frozen=false] - Frozen panes never take input
 * @returns {boolean}
 */
export const interruptible = ( { ready, blocked }, frozen = false ) => !frozen && ( ready || INTERRUPTIBLE.has( blocked ) )

/**
 * The question on screen a person should answer, or null. Babysit's own
 * pickers (model/effort switches) are not questions; frozen panes show none.
 * @param {Object} agent - Adapter (screen.owned_dialog)
 * @param {string} screen - Viewed pane
 * @param {boolean} [frozen=false] - `babysit freeze` mark
 * @returns {Object|null} parse_question result
 */
export const question_of = ( agent, screen = ``, frozen = false ) => {
    if( frozen || agent?.screen?.owned_dialog?.( screen ) || has_composer( agent, screen ) ) return null
    return parse_question( screen, agent )
}

/**
 * Whether a person's Send now (busy=now) may type now: anything but a
 * dialog, a lost login or a usage limit.
 * @param {{ ready: boolean, blocked: string|null }} readiness - assess_readiness result
 * @param {boolean} [frozen=false] - Frozen panes never take input
 * @returns {boolean}
 */
export const forceable = ( { ready, blocked }, frozen = false ) => !frozen && ( ready || FORCEABLE.has( blocked ) )

/**
 * The Needs-you reason for a thread, most urgent first.
 * @param {Object} input
 * @param {boolean} input.ready - Readiness
 * @param {string|null} input.blocked - Readiness block
 * @param {boolean} [input.question=false] - A numbered-choice dialog waits on the person
 * @param {boolean} [input.ask=false] - The thread has an open ask
 * @param {boolean} [input.stuck=false] - `babysit stuck`
 * @param {boolean} [input.unread=false] - A turn finished since the person last looked
 * @param {boolean} [input.dry=false] - The queue delivered its last item
 * @returns {'question'|'ask'|'stuck'|'auth'|'done'|'dry'|null}
 */
export const needs_of = ( { ready, blocked, question = false, ask = false, stuck = false, unread = false, dry = false } ) => {
    // The agent is blocked until someone picks an option
    if( question ) return `question`
    if( ask ) return `ask`
    if( stuck ) return `stuck`
    if( blocked === `auth` || blocked === `limit` ) return `auth`
    if( ready && unread ) return `done`
    if( ready && dry ) return `dry`
    return null
}
