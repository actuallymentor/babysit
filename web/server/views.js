/**
 * Computed views over published session summaries. Pure functions: no I/O,
 * tolerant of missing or old-monitor data (every input field may be absent).
 */

// Highest priority first
export const NEEDS_ORDER = [ `question`, `ask`, `stuck`, `auth`, `done`, `dry` ]
export const NOTIFY_DEFAULT = `needs`

const finite = value => typeof value === `number` && Number.isFinite( value ) ? value : null

const thread_key = session => session.thread_id || session.session_id

/**
 * Notify level for a thread; unknown or missing falls back to `needs`.
 * @param {Object} [prefs] - Published prefs document (`notify: { thread_id: level }`)
 * @param {string} thread_id - Thread id
 * @returns {string} `needs` | `turn` | `mute`
 */
export const notify_level = ( prefs, thread_id ) => {
    const level = prefs?.notify?.[ thread_id ]
    return [ `needs`, `turn`, `mute` ].includes( level ) ? level : NOTIFY_DEFAULT
}

/**
 * Snooze state for a thread: `snoozed` until its time, then `woke` until the
 * thread is opened (the client clears the entry), else null.
 * @param {Object} [prefs] - Published prefs (`snooze: { thread_id: { until } }`)
 * @param {string} thread_id - Thread id
 * @param {number} [now=Date.now()] - Epoch ms
 * @returns {string|null} `snoozed` | `woke` | null
 */
export const snooze_state = ( prefs, thread_id, now = Date.now() ) => {
    const entry = prefs?.snooze?.[ thread_id ]
    // `until: null`: kept in Idle, with no end
    if( entry?.until === null ) return `snoozed`
    const until = Date.parse( entry?.until )
    if( Number.isNaN( until ) ) return null
    return until > now ? `snoozed` : `woke`
}

/**
 * A loop: the monitor's `loop` verdict (idle rule or repeat item); monitors
 * before 2.18.2 publish none, so the `loop` launch modifier stands in.
 * @param {Object} session - Session summary
 * @returns {boolean}
 */
export const is_loop = session => typeof session?.loop === `boolean`
    ? session.loop
    : Boolean( Array.isArray( session?.modifiers ) && session.modifiers.includes( `loop` ) )

// Needs a loop always escalates; finished turns and a dry queue are its routine
export const LOOP_ESCALATES = [ `ask`, `stuck`, `auth` ]

/**
 * Whether a need reaches Needs you, given the view toggles. Running (unpaused)
 * loops escalate only ask/stuck/auth unless `view.include_loops`. Parked
 * (inactive) threads escalate like any other. Shared with the client fallback.
 * @param {Object} session - Session summary (`modifiers`, `parked`, `queue.paused`)
 * @param {string} need - Need kind
 * @param {Object} [prefs] - Published prefs (`view.include_loops`)
 * @returns {boolean}
 */
export const escalates = ( session, need, prefs ) => {
    const view = prefs?.view || {}
    // A paused loop won't run again by itself: its needs escalate like any thread's
    const loop = is_loop( session ) && session.queue?.paused !== true
    if( loop && view.include_loops !== true ) return LOOP_ESCALATES.includes( need )
    return true
}

/**
 * The reason a session wants the person, or null.
 *   mute => never; needs => the monitor's `needs`; turn => also any finished
 *   unread turn the monitor did not call "done" (e.g. background work still running).
 *   Loops pass `escalates` first. Snoozed => never, until it wakes; woken =>
 *   `woke`, ranked above everything, until opened (even if idle or muted:
 *   a snooze is also a reminder).
 * @param {Object} session - Session summary
 * @param {Object} [prefs] - Published prefs
 * @param {number} [now=Date.now()] - Epoch ms
 * @returns {string|null} Need kind, `turn`, `woke`, or null
 */
export const need_for = ( session, prefs, now = Date.now() ) => {
    const snooze = snooze_state( prefs, thread_key( session ), now )
    if( snooze === `snoozed` ) return null
    if( snooze === `woke` ) return `woke`

    const level = notify_level( prefs, thread_key( session ) )
    if( level === `mute` ) return null

    const need = NEEDS_ORDER.includes( session.needs ) ? session.needs
        : level === `turn` && session.unread === true && session.activity === `idle` ? `turn`
            : null

    return need && escalates( session, need, prefs ) ? need : null
}

const rank = need => need === `woke` ? -1 : need === `turn` ? NEEDS_ORDER.length : NEEDS_ORDER.indexOf( need )

/**
 * Needs-you list: woke > question > ask > stuck > auth > done > dry > turn, newest first within a rank.
 * @param {Object[]} sessions - Session summaries
 * @param {Object} [prefs] - Published prefs
 * @returns {{ session_id: string, thread_id: string, need: string }[]} Ranked entries
 */
export const needs_you = ( sessions, prefs ) => sessions
    .flatMap( session => {
        const need = need_for( session, prefs )
        return need ? [ { need, session, thread_id: thread_key( session ) } ] : []
    } )
    .sort( ( first, second ) => rank( first.need ) - rank( second.need )
        // updated_at moves on every heartbeat; real activity ranks first when published
        || String( second.session.last_activity_at || second.session.updated_at || `` ).localeCompare( String( first.session.last_activity_at || first.session.updated_at || `` ) )
        || String( first.session.name ).localeCompare( String( second.session.name ) ) )
    .map( ( { need, session, thread_id } ) => ( { need, session_id: session.session_id, thread_id } ) )

/** Badge = how many threads need the person. */
export const badge_count = needs => needs.length

// Tokens a thread used; split input/output counters count when no total is published
const thread_tokens = stats => finite( stats?.tokens ) ?? ( ( finite( stats?.input_tokens ) ?? 0 ) + ( finite( stats?.output_tokens ) ?? 0 ) )

// Headline window of one agent = its most-used limit
const window_used_percent = ( usage, agent ) => {
    const percents = ( usage?.agents || [] )
        .filter( entry => entry.agent === agent && entry.status === `ok` )
        .flatMap( entry => entry.limits || [] )
        .map( limit => finite( limit.used_percent ) )
        .filter( value => value !== null )

    return percents.length ? Math.max( ...percents ) : null
}

/**
 * Cost share per thread: its tokens ÷ every thread's tokens (same agent) times
 * that agent's window used %. Tolerates missing stats and usage.
 * @param {Object[]} sessions - Session summaries
 * @param {Object} [usage] - Account usage document
 * @returns {Object} `{ [thread_id]: { tokens, share, percent } }`; share/percent null when unknown
 */
export const cost_shares = ( sessions, usage ) => {
    const threads = new Map()

    for( const session of sessions ) {
        const key = thread_key( session )
        const tokens = thread_tokens( session.stats )
        const current = threads.get( key )

        // Several launches of one thread count once, by the biggest
        if( !current || tokens > current.tokens ) threads.set( key, { agent: session.agent, tokens } )
    }

    const totals = {}
    for( const { agent, tokens } of threads.values() ) totals[ agent ] = ( totals[ agent ] || 0 ) + tokens

    // Compute per-agent window utilization once instead of inside the thread loop
    const used_by_agent = {}
    for( const agent of Object.keys( totals ) ) used_by_agent[ agent ] = window_used_percent( usage, agent )

    return Object.fromEntries( [ ...threads ].map( ( [ key, { agent, tokens } ] ) => {
        const share = totals[ agent ] > 0 ? tokens / totals[ agent ] : null
        const used = used_by_agent[ agent ] ?? null

        return [ key, { percent: share !== null && used !== null ? share * used : null, share, tokens } ]
    } ) )
}

/**
 * Everything the client derives from the session list, in one object.
 * @param {Object[]} sessions - Session summaries
 * @param {Object} [usage] - Account usage
 * @param {Object} [prefs] - Published prefs
 * @returns {{ needs: Object[], badge: number, cost: Object }}
 */
export const compute_views = ( sessions, usage, prefs ) => {
    const needs = needs_you( sessions, prefs )

    return { badge: badge_count( needs ), cost: cost_shares( sessions, usage ), needs }
}
