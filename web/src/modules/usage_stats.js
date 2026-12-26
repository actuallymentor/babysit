/**
 * Usage statistics: what `GET /api/usage-stats` carries, cut into the series
 * the /usage charts draw. Pure: the time zone is the browser's own (`Date`).
 *
 * Rows are `[ hour, model, repo, person, tokens, dollars ]`: UTC hours since 1970
 * and indexes into the name tables; dollars null = no known price for the model; repo and person -1 = no session claims the work.
 */
import { model_label } from './format.js'
import { ADMIN_ID, owner_of } from './users.js'

const HOUR_MS = 3_600_000
const MAX_SERIES = 5
const MAX_RECENT = 30

export const RANGES = [ [ 7, `7 days` ], [ 30, `30 days` ], [ 90, `90 days` ] ]
export const DIMENSIONS = [ [ `model`, `Model` ], [ `repo`, `Repo` ], [ `person`, `User` ] ]
// Hosts before 2.67 send no prices, and the page then has tokens only
export const MEASURES = [ [ `tokens`, `Tokens` ], [ `cost`, `API cost` ] ]
export const WEEKDAYS = [ `Mon`, `Tue`, `Wed`, `Thu`, `Fri`, `Sat`, `Sun` ]

export const OTHER = `other`
export const UNLINKED = `unlinked`

/** Range, split and measure from the page address; anything unknown falls back to 30 days by model. */
export const usage_picks = params => {
    const known = ( options, value, fallback ) => options.find( ( [ option ] ) => String( option ) === value )?.[ 0 ] ?? fallback
    return { days: known( RANGES, params.get( `days` ), 30 ), dimension: known( DIMENSIONS, params.get( `by` ), `model` ), measure: known( MEASURES, params.get( `show` ), `tokens` ) }
}

const COLUMN = { model: 1, repo: 2, person: 3 }

const sum = values => values.reduce( ( total, value ) => total + value, 0 )
const list = value => Array.isArray( value ) ? value : []

// Charts group by name, so two people called Alex need two names: `Alex (3f2a)`
const distinct_people = people => people.map( ( { id, name } ) => {
    const shared = people.some( other => other.id !== id && other.name === name )
    return { id, name: shared && id !== ADMIN_ID ? `${ name } (${ id.slice( -4 ) })` : name }
} )

/**
 * Check the document; malformed rows are dropped, not guessed.
 * @param {Object|null} raw - Body of `/api/usage-stats`
 * @returns {{ status: string, generated_at: number|null, names: Object, rows: number[][] }|null}
 */
export const normalize_usage_stats = raw => {

    if( !raw || typeof raw !== `object` ) return null

    const people = distinct_people( list( raw.people ).map( person => ( { id: String( person?.id ), name: String( person?.name || person?.id || `Unknown` ) } ) ) )
    const names = {
        // Dated ids of one model read as one name: `claude-haiku-4-5-20251001` → `Haiku 4.5`
        model: list( raw.models ).map( id => model_label( String( id ).replace( /-20\d{6}$/, `` ) ) ),
        repo: list( raw.repos ).map( String ),
        person: people.map( ( { name } ) => name ),
    }
    const known = ( index, table, optional ) => Number.isInteger( index ) && index < table.length && index >= ( optional ? -1 : 0 )

    return {
        status: [ `ok`, `building`, `archive_off`, `error` ].includes( raw.status ) ? raw.status : `ok`,
        generated_at: Date.parse( raw.generated_at ) || null,
        names,
        people,
        // Day the list prices are from; null without estimates
        prices_at: Date.parse( raw.prices_at ) || null,
        // Set when a very busy host could not fit all 90 days
        counted_from: Number.isInteger( raw.counted_from ) ? raw.counted_from * HOUR_MS : null,
        rows: list( raw.rows ).filter( row => Array.isArray( row )
            && Number.isInteger( row[ 0 ] ) && known( row[ 1 ], names.model ) && known( row[ 2 ], names.repo, true ) && known( row[ 3 ], names.person, true )
            && Number.isFinite( row[ 4 ] ) && row[ 4 ] >= 0 && ( row[ 4 ] > 0 || row[ 5 ] > 0 || row[ 5 ] === null ) ),
    }

}

/** Local calendar day as a sortable key: `2026-12-23`. */
export const day_key = date => `${ date.getFullYear() }-${ String( date.getMonth() + 1 ).padStart( 2, `0` ) }-${ String( date.getDate() ).padStart( 2, `0` ) }`

/**
 * The last N local days, oldest first, today included. Counted on the
 * calendar, so a clock change never skips or repeats a day.
 */
export const last_days = ( count, now = Date.now() ) => Array.from( { length: count }, ( _, index ) => {
    const date = new Date( now )
    date.setHours( 12, 0, 0, 0 )
    date.setDate( date.getDate() - ( count - 1 - index ) )
    return { key: day_key( date ), at: date.getTime() }
} )

/**
 * Series for one dimension: the five biggest names by the measure on screen,
 * then Other, then Unlinked. The whole document decides, not the range, so a
 * name keeps its color when the range changes.
 * @returns {{ series: { id: string, name: string }[], slot_of: Function }} `slot_of( name | null )` → index
 */
const build_series = ( stats, dimension, measure ) => {

    const names = stats.names[ dimension ]
    const column = COLUMN[ dimension ]
    const totals = new Map()
    for( const row of stats.rows ) {
        const name = names[ row[ column ] ] ?? null
        const value = measure === `cost` ? row[ 5 ] : row[ 4 ]
        if( value ) totals.set( name, ( totals.get( name ) || 0 ) + value )
    }

    const unlinked = totals.delete( null )
    const ranked = [ ...totals ].sort( ( a, b ) => b[ 1 ] - a[ 1 ] || a[ 0 ].localeCompare( b[ 0 ] ) ).map( ( [ name ] ) => name )
    // The host folds small repos into Other itself when there are very many
    const folded = totals.has( `Other` ) && dimension === `repo`
    const main = ranked.filter( name => !folded || name !== `Other` ).slice( 0, MAX_SERIES )

    const series = main.map( ( name, index ) => ( { id: String( index + 1 ), name } ) )
    if( ranked.length > main.length ) series.push( { id: OTHER, name: `Other` } )
    if( unlinked ) series.push( { id: UNLINKED, name: `Unlinked` } )

    const slots = new Map( main.map( ( name, index ) => [ name, index ] ) )
    const slot_of = name => name === null ? series.length - 1 : slots.get( name ) ?? main.length
    return { series, slot_of }

}

/**
 * Everything the page draws for one range and dimension.
 * @param {Object} stats - From normalize_usage_stats
 * @param {Object} options
 * @param {number} options.days - Range length, today included
 * @param {string} options.dimension - `model`, `repo` or `person`
 * @param {string} [options.measure=tokens] - What the charts add up: `tokens` or `cost` (dollars)
 * @param {number} [options.now=Date.now()] - Clock
 * @returns {{ tokens: number, cost: number|null, unpriced: string[], total: number, series: Object[], days: Object[], ranking: Object[], hours: number[][] }}
 *   tokens, cost: both sums of the range; unpriced: models left out of cost;
 *   days: `{ key, at, total, values, unknown }` with values in series order, unknown = has work without a price;
 *   ranking: every name of the range, biggest first, `{ name, id, total, share, trend }`;
 *   hours: 7 weekdays (Monday first) × 24 local hours, null = only work without a price
 */
export const summarize_usage = ( stats, { days, dimension, measure = `tokens`, now = Date.now() } ) => {

    const { series, slot_of } = build_series( stats, dimension, measure )
    const names = stats.names[ dimension ]
    const names_of_model = stats.names.model
    const column = COLUMN[ dimension ]

    const range = last_days( days, now ).map( day => ( { ...day, total: 0, unknown: false, values: series.map( () => 0 ) } ) )
    const by_day = new Map( range.map( day => [ day.key, day ] ) )
    // The trend line always covers 30 days, whatever the range
    const trend_index = new Map( last_days( 30, now ).map( ( day, index ) => [ day.key, index ] ) )

    const hours = WEEKDAYS.map( () => Array( 24 ).fill( 0 ) )
    const unknown_hours = WEEKDAYS.map( () => [] )
    const totals = new Map()
    const trends = new Map()
    const unpriced = new Set()
    // cost stays null while nothing has a price: that is unknown, not $0
    const both = { tokens: 0, cost: null }

    for( const row of stats.rows ) {

        const date = new Date( row[ 0 ] * HOUR_MS )
        const key = day_key( date )
        const name = names[ row[ column ] ] ?? null
        const [ , model, , , tokens, dollars ] = row
        const priced = Number.isFinite( dollars )
        const value = measure === `cost` ? dollars : tokens

        const day = by_day.get( key )
        if( day ) {
            both.tokens += tokens
            if( priced ) both.cost = ( both.cost || 0 ) + dollars
            else unpriced.add( names_of_model[ model ] )
        }
        // No price is not free: such work stays out of the cost charts
        if( measure === `cost` && !priced ) {
            if( day ) day.unknown = unknown_hours[ ( date.getDay() + 6 ) % 7 ][ date.getHours() ] = true
            continue
        }
        // Asked but never answered: costs money, writes nothing
        if( !value ) continue

        if( trend_index.has( key ) ) {
            if( !trends.has( name ) ) trends.set( name, Array( 30 ).fill( 0 ) )
            trends.get( name )[ trend_index.get( key ) ] += value
        }

        if( !day ) continue
        day.total += value
        day.values[ slot_of( name ) ] += value
        hours[ ( date.getDay() + 6 ) % 7 ][ date.getHours() ] += value
        totals.set( name, ( totals.get( name ) || 0 ) + value )

    }

    // Models without a price have no place in a cost chart
    const shown = series.map( ( _, slot ) => measure !== `cost` || range.some( day => day.values[ slot ] ) )
    range.forEach( day => day.values = day.values.filter( ( _, slot ) => shown[ slot ] ) )

    const total = sum( range.map( day => day.total ) )
    const ranking = [ ...totals ]
        // Unlinked is not a contender: it closes the list
        .sort( ( a, b ) => ( a[ 0 ] === null ) - ( b[ 0 ] === null ) || b[ 1 ] - a[ 1 ] || a[ 0 ].localeCompare( b[ 0 ] ) )
        .map( ( [ name, value ] ) => ( { name: name ?? `Unlinked`, id: series[ slot_of( name ) ].id, total: value, share: total ? value / total : 0, trend: trends.get( name ) || Array( 30 ).fill( 0 ) } ) )

    return {
        ...both, unpriced: [ ...unpriced ].sort(), total, ranking,
        series: series.filter( ( _, slot ) => shown[ slot ] ),
        days: range,
        hours: hours.map( ( row, day ) => row.map( ( value, hour ) => !value && unknown_hours[ day ][ hour ] ? null : value ) ),
    }

}

/** Round top for an axis, with its ticks: 0 and three to five even steps. */
export const axis_ticks = max => {
    if( !( max > 0 ) ) return [ 0 ]
    const rough = max / 4
    const power = 10 ** Math.floor( Math.log10( rough ) )
    const step = [ 1, 2, 5, 10 ].find( factor => factor * power >= rough ) * power
    return Array.from( { length: Math.ceil( max / step ) + 1 }, ( _, index ) => index * step )
}

/** Shade 0–5 for one cell; square root, so a single spike never flattens the rest. */
export const heat_level = ( value, max ) => value > 0 ? Math.max( 1, Math.ceil( Math.sqrt( value / max ) * 5 ) ) : 0

/** Tokens in few characters: `850`, `12.4K`, `4.2M`, `112M`. Thousands always show a decimal, or small changes would not show. */
export const token_count = value => {
    const short = ( size, unit ) => `${ ( value / size ).toFixed( value / size < 9.95 ? 1 : 0 ).replace( /\.0$/, `` ) }${ unit }`
    if( value >= 999.5e6 ) return short( 1e9, `B` )
    if( value >= 999.95e3 ) return short( 1e6, `M` )
    return value >= 999.5 ? `${ ( value / 1e3 ).toFixed( 1 ) }K` : String( Math.round( value ) )
}

/** Dollars in few characters: `<$0.01`, `$4.20`, `$310`, `$12.4K`; null (no known price) is `–`. */
export const dollar_count = value => {
    if( value === null ) return `–`
    if( value > 0 && value < 0.01 ) return `<$0.01`
    if( value >= 9_999.5 ) return `$${ token_count( value ) }`
    if( value >= 99.95 ) return `$${ Math.round( value ).toLocaleString( `en-US` ) }`
    return `$${ value.toFixed( 2 ).replace( /\.00$/, `` ) }`
}

/** How the charts name and write each measure. */
export const MEASURE_TEXT = {
    tokens: { title: `Written tokens`, column: `Written`, format: token_count },
    cost: { title: `Estimated API cost`, column: `Cost`, format: dollar_count },
}

/** `45%`; tiny but present shares read `<1%`. */
export const share_label = share => share > 0 && share < 0.01 ? `<1%` : `${ Math.round( share * 100 ) }%`

/** `/api/recent-threads`, newest first; null when the host does not publish it. */
export const normalize_recent = raw => Array.isArray( raw?.threads ) ? raw.threads.filter( thread => typeof thread?.thread_id === `string` ).slice( 0, MAX_RECENT ).map( thread => ( {
    thread_id: thread.thread_id,
    name: thread.name || null,
    repo: thread.repo || null,
    agent: thread.agent || null,
    started_at: Date.parse( thread.started_at ) || null,
    owner: owner_of( thread ),
} ) ) : null

/**
 * Name whoever started each thread: it belongs to them.
 * @param {Object[]} threads - From normalize_recent
 * @param {Object[]} people - Everyone known, `{ id, name }`
 * @returns {Object[]}
 */
export const with_starters = ( threads, people ) => {
    // Usage names come last: they already tell namesakes apart
    const names = new Map( [ [ ADMIN_ID, `Admin` ], ...people.map( ( { id, name } ) => [ id, name ] ) ] )
    return threads.map( thread => ( { ...thread, starter: names.get( thread.owner ) || `Unknown` } ) )
}
