/**
 * Snooze: hide a thread from Needs you until a time, then bring it back on top.
 * Pure (no store, no DOM), so node tests can import it.
 *
 * State lives in host prefs: `snooze: { thread_id: { until } }`. Before
 * `until` the thread is `snoozed` (Idle column, out of Needs you); after it,
 * `woke` (top of Needs you, "Snooze ended") until the thread is opened or you
 * message it, which clears the entry.
 */

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** The hour presets and date-only input land on. */
export const MORNING = 9

/** The furthest a snooze can reach; the host clamps to the same. */
export const MAX_SNOOZE_MS = 366 * DAY

const WEEKDAYS = [ `sunday`, `monday`, `tuesday`, `wednesday`, `thursday`, `friday`, `saturday` ]

// ── State ───────────────────────────────────────────────────────────

/**
 * Snooze state of one thread.
 * @param {Object} [prefs] - Normalized prefs (`snooze: { thread_id: { until (ms) } }`)
 * @param {string} thread_id - Thread
 * @param {number} [now=Date.now()] - Epoch ms
 * @returns {string|null} `snoozed` | `woke` | null
 */
export const snooze_state = ( prefs, thread_id, now = Date.now() ) => {
    const until = prefs?.snooze?.[ thread_id ]?.until
    if( !Number.isFinite( until ) ) return null
    return until > now ? `snoozed` : `woke`
}

/**
 * The next moment any snooze wakes, so the UI can re-render right then.
 * @param {Object} [prefs] - Normalized prefs
 * @param {number} [now=Date.now()] - Epoch ms
 * @returns {number|null} Epoch ms
 */
export const next_wake = ( prefs, now = Date.now() ) => Object.values( prefs?.snooze || {} )
    .map( entry => entry?.until )
    .filter( until => Number.isFinite( until ) && until > now )
    .sort( ( first, second ) => first - second )[ 0 ] ?? null

// ── Times ───────────────────────────────────────────────────────────

// Local midnight of the day `offset` days from `now`, at hour:minute
const at_day = ( now, offset, hour = MORNING, minute = 0 ) => {
    const date = new Date( now )
    date.setDate( date.getDate() + offset )
    date.setHours( hour, minute, 0, 0 )
    return date.getTime()
}

// Days until the next given weekday, strictly after today (Monday on a Monday = next week)
const days_until = ( now, weekday ) => ( weekday - new Date( now ).getDay() + 6 ) % 7 + 1

/**
 * The quick choices: two durations, two mornings.
 * @param {number} [now=Date.now()] - Epoch ms
 * @returns {{ id: string, label: string, at: number }[]}
 */
export const presets = ( now = Date.now() ) => [
    { id: `1h`, label: `1 hour`, at: now + HOUR },
    { id: `3h`, label: `3 hours`, at: now + 3 * HOUR },
    { id: `tomorrow`, label: `Tomorrow`, at: at_day( now, 1 ) },
    { id: `monday`, label: `Monday`, at: at_day( now, days_until( now, 1 ) ) },
]

/** Hours and minutes in the viewer's own format: `14:00`, or `2:00 PM` (no leading zero). */
export const clock = at => new Date( at ).toLocaleTimeString( [], { hour: `numeric`, minute: `2-digit` } )

/**
 * When a snooze ends, as short as it can be: `14:00` today, `Tomorrow 09:00`,
 * `Thu 09:00` this week, else `12 Dec 09:00`.
 * @param {number} at - Epoch ms
 * @param {number} [now=Date.now()] - Epoch ms
 * @returns {string}
 */
export const until_label = ( at, now = Date.now() ) => {
    const days = Math.round( ( at_day( at, 0, 0 ) - at_day( now, 0, 0 ) ) / DAY )
    const date = new Date( at )
    if( days === 0 ) return clock( at )
    if( days === 1 ) return `Tomorrow ${ clock( at ) }`
    if( days > 1 && days < 7 ) return `${ date.toLocaleDateString( [], { weekday: `short` } ) } ${ clock( at ) }`
    return `${ date.toLocaleDateString( [], { day: `numeric`, month: `short` } ) } ${ clock( at ) }`
}

/**
 * How far away a time is: `in 45m`, `in 3h 20m`, `in 26h`, `in 3 days`.
 * @param {number} at - Epoch ms
 * @param {number} [now=Date.now()] - Epoch ms
 * @returns {string}
 */
export const until_in = ( at, now = Date.now() ) => {
    const minutes = Math.round( ( at - now ) / MINUTE )
    if( minutes < 60 ) return `in ${ Math.max( 1, minutes ) }m`
    const hours = Math.floor( minutes / 60 )
    if( hours < 10 ) return `in ${ hours }h${ minutes % 60 ? ` ${ minutes % 60 }m` : `` }`
    if( hours < 48 ) return `in ${ hours }h`
    const days = Math.round( hours / 24 )
    return `in ${ days } ${ days === 1 ? `day` : `days` }`
}

// ── Parsing ─────────────────────────────────────────────────────────

const UNITS = { m: MINUTE, min: MINUTE, mins: MINUTE, minute: MINUTE, minutes: MINUTE, h: HOUR, hr: HOUR, hrs: HOUR, hour: HOUR, hours: HOUR, d: DAY, day: DAY, days: DAY, w: 7 * DAY, wk: 7 * DAY, wks: 7 * DAY, week: 7 * DAY, weeks: 7 * DAY }

// `45m`, `2h`, `1h30m`, `1.5 days`, `2 weeks`
const parse_duration = text => {
    const parts = [ ...text.matchAll( /(\d+(?:\.\d+)?)\s*([a-z]+)/g ) ]
    if( !parts.length || parts.map( part => part[ 0 ] ).join( `` ).replace( /\s/g, `` ) !== text.replace( /\s/g, `` ) ) return null
    let total = 0
    for( const [ , amount, unit ] of parts ) {
        if( !UNITS[ unit ] ) return null
        total += Number( amount ) * UNITS[ unit ]
    }
    return total > 0 ? total : null
}

// `9`, `9:30`, `09.30`, `9am`, `2pm`, `14`, `14:00` → [ hour, minute ]
const parse_clock = text => {
    const match = text.match( /^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?$/ )
    if( !match ) return null
    let hour = Number( match[ 1 ] )
    const minute = Number( match[ 2 ] || 0 )
    if( match[ 3 ] ) {
        if( hour < 1 || hour > 12 ) return null
        hour = hour % 12 + ( match[ 3 ] === `pm` ? 12 : 0 )
    }
    return hour < 24 && minute < 60 ? [ hour, minute ] : null
}

// `tomorrow`, `fri`, `next monday`, `today`, `tonight` → day offset (and a default hour)
const parse_day = ( word, now ) => {
    if( word === `today` ) return { offset: 0 }
    if( word === `tonight` ) return { offset: 0, hour: 20 }
    if( [ `tomorrow`, `tmrw`, `tom` ].includes( word ) ) return { offset: 1 }
    // `fri`, `thurs`, `friday`: any start of the name, three letters or more
    const weekday = word.length >= 3 ? WEEKDAYS.findIndex( day => day.startsWith( word ) ) : -1
    return weekday >= 0 ? { offset: days_until( now, weekday ) } : null
}

// The raw reading, past or not
const resolve = ( text, now ) => {
    if( !text ) return null

    const length = parse_duration( text )
    if( length ) return now + length

    const words = text.replace( /^next\s+/, `` ).split( /\s+/ )
    const day = parse_day( words[ 0 ], now )
    const time = parse_clock( day ? words.slice( 1 ).join( `` ) : words.join( `` ) )

    // `fri` alone, `fri 14:00`; a day with junk after it doesn't read
    if( day && words.length === 1 ) return at_day( now, day.offset, day.hour ?? MORNING )
    if( day && time ) return at_day( now, day.offset, ...time )
    if( day || !time ) return null

    // Bare time: today, or tomorrow once it has passed
    const today = at_day( now, 0, ...time )
    return today > now ? today : at_day( now, 1, ...time )
}

/**
 * Read what someone typed as a snooze end: a duration (`2h`, `in 3 days`) or
 * a moment (`tomorrow`, `fri 14:00`, `18:30`, `tonight`). A bare time already
 * past today means tomorrow; a named day that has passed (`today 8:00` at
 * noon, `tonight` at 21:00) is `past`, not quietly moved.
 * @param {string} input - What was typed
 * @param {number} [now=Date.now()] - Epoch ms
 * @returns {{ at: number|null, past: boolean }} `at` only when it reads, is ahead and within MAX_SNOOZE_MS
 */
export const read_until = ( input, now = Date.now() ) => {
    const at = resolve( String( input || `` ).trim().toLowerCase().replace( /^(in|for|until|till|til)\s+/, `` ).replace( /\s+at\s+/, ` ` ), now )
    if( at === null || !Number.isFinite( at ) ) return { at: null, past: false }
    if( at <= now ) return { at: null, past: true }
    return { at: at - now <= MAX_SNOOZE_MS ? at : null, past: false }
}

/** read_until's time alone: epoch ms, or null. */
export const parse_until = ( input, now = Date.now() ) => read_until( input, now ).at
