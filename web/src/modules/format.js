/** Display formatting: compact times, durations and counts. */

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/**
 * Compact age of an epoch-ms time: `now`, `4m`, `3h`, `2d`.
 * @param {number|null} at - Epoch ms
 * @param {number} [now=Date.now()]
 * @returns {string}
 */
export const ago = ( at, now = Date.now() ) => {
    if( !at ) return ``
    const age = Math.max( 0, now - at )
    if( age < MINUTE ) return `now`
    if( age < HOUR ) return `${ Math.floor( age / MINUTE ) }m`
    if( age < DAY ) return `${ Math.floor( age / HOUR ) }h`
    return `${ Math.floor( age / DAY ) }d`
}

/** Duration as the two largest units: `2d 4h`, `3h 12m`, `45m`, `20s`. */
export const duration = ms => {
    if( !Number.isFinite( ms ) || ms < 0 ) return ``
    if( ms < MINUTE ) return `${ Math.round( ms / 1_000 ) }s`
    const days = Math.floor( ms / DAY )
    const hours = Math.floor( ms % DAY / HOUR )
    const minutes = Math.floor( ms % HOUR / MINUTE )
    const parts = days ? [ `${ days }d`, hours && `${ hours }h` ] : hours ? [ `${ hours }h`, minutes && `${ minutes }m` ] : [ `${ minutes }m` ]
    return parts.filter( Boolean ).join( ` ` )
}

/** Time until a moment, `in 4m`, or `due` once passed. */
export const countdown = ( at, now = Date.now() ) => {
    const ms = Date.parse( at ) - now
    if( !Number.isFinite( ms ) ) return ``
    return ms <= 0 ? `due` : `in ${ duration( ms ) }`
}

/**
 * Time left on a countdown, rounded up so it never reads 0 early:
 * `42s` in the last minute, `4m`, `1h 5m`.
 * @param {number} ms - Milliseconds left
 * @returns {string}
 */
export const time_left = ms => {
    if( ms < MINUTE ) return `${ Math.max( 0, Math.ceil( ms / 1_000 ) ) }s`
    // Round the whole once, then split: 1h 59m 30s is `2h`, never `1h 60m`
    const total = Math.ceil( ms / MINUTE )
    if( total < 60 ) return `${ total }m`
    return `${ Math.floor( total / 60 ) }h${ total % 60 ? ` ${ total % 60 }m` : `` }`
}

// Cached Intl formatters avoid recreating locale formatters on every row/card render
const HM_FORMAT = new Intl.DateTimeFormat( undefined, { hour: `2-digit`, minute: `2-digit` } )
const DAY_MONTH_FORMAT = new Intl.DateTimeFormat( undefined, { day: `numeric`, month: `short` } )
const WEEKDAY_DAY_MONTH_FORMAT = new Intl.DateTimeFormat( undefined, { weekday: `short`, day: `numeric`, month: `short` } )

/** Clock time for timeline entries: `14:05`, with the day when not today. */
export const clock = at => {
    if( !at ) return ``
    const date = new Date( at )
    const now = new Date()
    const today = now.getFullYear() === date.getFullYear() && now.getMonth() === date.getMonth() && now.getDate() === date.getDate()
    const hm = HM_FORMAT.format( date )
    return today ? hm : `${ DAY_MONTH_FORMAT.format( date ) } ${ hm }`
}

/** 12.3k, 4.5M */
export const compact_number = value => {
    if( !Number.isFinite( value ) ) return `–`
    if( value < 1_000 ) return String( value )
    if( value < 1_000_000 ) return `${ ( value / 1_000 ).toFixed( value < 10_000 ? 1 : 0 ) }k`
    return `${ ( value / 1_000_000 ).toFixed( 1 ) }M`
}

/** Local `YYYY-MM-DDTHH:MM` for a datetime-local input, from epoch ms. */
export const local_input_time = at => {
    const date = new Date( at )
    const pad = value => String( value ).padStart( 2, `0` )
    return `${ date.getFullYear() }-${ pad( date.getMonth() + 1 ) }-${ pad( date.getDate() ) }T${ pad( date.getHours() ) }:${ pad( date.getMinutes() ) }`
}

/** Disk footprint: `640 MB`, `2.1 GB`; empty when unknown. */
export const disk_size = bytes => {
    if( !Number.isFinite( bytes ) || bytes < 0 ) return ``
    const [ unit, size ] = [ [ `GB`, 1024 ** 3 ], [ `MB`, 1024 ** 2 ], [ `KB`, 1024 ] ].find( ( [ , unit_size ] ) => bytes >= unit_size ) || [ `B`, 1 ]
    const value = bytes / size
    return `${ value < 10 && unit !== `B` ? value.toFixed( 1 ).replace( /\.0$/, `` ) : Math.round( value ) } ${ unit }`
}

/** A day with its time, for schedules: `Mon 8 Dec 09:00`. */
export const day_time = at => {
    if( !at ) return ``
    const date = new Date( at )
    const day = WEEKDAY_DAY_MONTH_FORMAT.format( date ).replace( /,/g, `` )
    return `${ day } ${ HM_FORMAT.format( date ) }`
}

/**
 * Who sent a cross-thread message: `meta.from_name` (2.35.1+), else the short
 * handle of `meta.from_thread`. Thread ids lead with their start time
 * (`20261210-114438-626f0ae3206c`), so the handle is the first 8 of the random
 * tail, never the head (same-day threads share it).
 * @param {Object} [meta] - Queue item or journal event meta
 * @returns {string}
 */
export const thread_sender = meta => {
    const name = typeof meta?.from_name === `string` ? meta.from_name.trim() : ``
    if( name ) return name
    const from = typeof meta?.from_thread === `string` ? meta.from_thread : ``
    return from ? from.split( `-` ).pop().slice( 0, 8 ) : `thread`
}

// What the host puts before a `babysit threads send` message; the agent reads it,
// the web shows the sender in its own chip instead
const THREAD_PREFIX = /^\[From thread "[^"\n]*" \([0-9a-f]{1,12}\) via babysit threads, not the user\] /

/**
 * A thread-sourced message as the web shows it: without the provenance prefix.
 * @param {string} text - Item or prompt text
 * @param {string} [source] - `thread` strips; anything else is returned as is
 * @returns {string}
 */
export const thread_message_text = ( text, source ) => source === `thread` && typeof text === `string` ? text.replace( THREAD_PREFIX, `` ) : text

export const AGENT_NAMES = { claude: `Claude`, codex: `Codex`, opencode: `OpenCode`, antigravity: `Antigravity` }

/**
 * Menu hint for a saved prompt: its first line, unless that just repeats the name.
 * @param {{ name: string, body: string }} prompt
 * @returns {string|undefined}
 */
export const prompt_hint = prompt => {
    const line = prompt.body.trim().split( `\n` )[ 0 ].slice( 0, 60 )
    return line !== prompt.name ? line : undefined
}

const capitalise = word => `${ word.charAt( 0 ).toUpperCase() }${ word.slice( 1 ) }`

/**
 * A model id as the thread header says it: family names read as words
 * (`opus` → `Opus`, `claude-sonnet-4-5` → `Sonnet 4.5`); versioned ids
 * such as `gpt-6.1` or `kimi-k2` stay as they are.
 * @param {string} model - Model id from the launch or a mid-session switch
 * @returns {string}
 */
export const model_label = model => {
    if( !model ) return ``
    if( /^[a-z]+$/.test( model ) ) return capitalise( model )
    const family = model.match( /^(?:claude-)?([a-z]+)-(\d+)-(\d+)$/ )
    if( family ) return `${ capitalise( family[ 1 ] ) } ${ family[ 2 ] }.${ family[ 3 ] }`
    return model
}

// Apple keyboards say ⌘ where everyone else says Ctrl
export const MAC = typeof navigator !== `undefined` && /Mac|iP(hone|ad)/.test( navigator.platform )

/**
 * A shortcut hint in the viewer's keyboard words, e.g. `⌘ Enter` / `Ctrl Enter`.
 * Written out rather than ↵/⇧, which render as boxes in some Linux fonts.
 * @param {string} keys - Keys after the modifier, e.g. `Enter` or `Shift Enter`
 * @returns {string}
 */
export const shortcut_hint = keys => `${ MAC ? `⌘` : `Ctrl` } ${ keys }`
