import { load_benchmarks, safe_text } from './benchmark-cache.mjs'
import { benchmark_providers } from './benchmark-providers.mjs'

export const benchmarks_help = `Usage: babysit model --benchmarks [--sort <field>] [--limit <N>] [--all] [--json]
Sort: intelligence (default), cost, cost-per-point, name.
Cost = intelligence benchmark USD/task; cost-per-point = cost / intelligence.
Rows from locally authenticated CLI providers are shown; missing metrics print as — and sort last.
--json also includes logged_in and overview (top, workhorse, cheap per provider from all rows).
--all is accepted for compatibility and changes nothing. --limit is a positive integer; omitted means all rows.
ARTIFICIAL_ANALYSIS_API_KEY is required. ARTIFICIAL_ANALYSIS_TTL_MINUTES defaults to 15; 0 disables caching.`

// Coding/agentic indexes were retired upstream (always null), so they are not offered.
const sort_fields = { intelligence: `intelligence`, cost: `cost`, 'cost-per-point': `cost_per_point`, name: `name` }
const OVERVIEW_HEADER = `Overview · benchmark picks for locally authenticated providers`
const OVERVIEW_LEGEND = `Top: max intelligence. Workhorse: 2nd distinct family. Cheap: min $/point (distinct from top/workhorse).`

const code_point_order = ( a, b ) => a < b ? -1 : a > b ? 1 : 0
const finite_cost = value => Number.isFinite( value ) ? value : Infinity
const number = ( value, digits ) => Number.isFinite( value ) ? value.toFixed( digits ) : `—`

const parse_timestamp = value => {
    if( typeof value !== `number` && ( typeof value !== `string` || !value.trim() ) ) return null
    if( typeof value === `number` && !Number.isFinite( value ) ) return null
    const date = new Date( value )
    return Number.isFinite( date.getTime() ) ? date : null
}

const stale_stamp = date => `${ date.toISOString().slice( 0, 16 ).replace( `T`, ` ` ) } UTC`
const to_error = reason => reason instanceof Error ? reason : new Error( String( reason ?? `Unknown error` ) )
const clean_error = error => safe_text( String( error?.message ?? error ?? `` ).split( /\r?\n/ )[0] ).slice( 0, 200 ).trim()

/** Strip trailing balanced parenthetical tags in O(n) without regex backtracking. */
const strip_trailing_parens = name => {
    let text = String( name ?? `` ).trim()
    while( text.endsWith( `)` ) ) {
        let depth = 0
        let index = text.length - 1
        for( ; index >= 0; index-- ) {
            if( text[index] === `)` ) depth++
            else if( text[index] === `(` ) {
                depth--
                if( depth === 0 ) break
            }
        }
        // Unmatched ')' — stop without erasing the name
        if( depth !== 0 ) break
        text = text.slice( 0, index ).trimEnd()
    }
    return text
}

const base_key = ( name, id ) => strip_trailing_parens( name ).toLowerCase() || `\0id:${ id }`

const family_key = ( name, id ) => {
    const base = strip_trailing_parens( name ).toLowerCase()
    if( !base ) return `\0id:${ id }`
    // Strip standalone version tokens (5.2, 6, v4.1) while keeping parameter-size tokens (35b, a3b)
    const family = base
        .replace( /(^|[\s-])v?\d+(?:\.\d+)*(?=$|[\s-])/g, `$1` )
        .replace( /[\s-]+/g, ` ` )
        .trim()
    return family || base
}

const allowlisted_model = row => ( {
    id: safe_text( row.id ),
    name: safe_text( row.name ),
    provider: safe_text( row.provider ),
    intelligence: Number.isFinite( row.intelligence ) && row.intelligence >= 0 ? row.intelligence : null,
    cost: Number.isFinite( row.cost ) && row.cost >= 0 ? row.cost : null,
    cost_per_point: Number.isFinite( row.cost_per_point ) && row.cost_per_point >= 0 ? row.cost_per_point : null,
} )

const better_intelligence = ( candidate, best ) => {
    if( candidate.row.intelligence !== best.row.intelligence ) return candidate.row.intelligence > best.row.intelligence
    const cost_delta = finite_cost( candidate.row.cost ) - finite_cost( best.row.cost )
    if( cost_delta !== 0 ) return cost_delta < 0
    return ( code_point_order( candidate.row.name, best.row.name ) || code_point_order( candidate.row.id, best.row.id ) ) < 0
}

const better_cheap = ( candidate, best ) => {
    if( candidate.row.cost_per_point !== best.row.cost_per_point ) return candidate.row.cost_per_point < best.row.cost_per_point
    if( candidate.row.intelligence !== best.row.intelligence ) return candidate.row.intelligence > best.row.intelligence
    const cost_delta = finite_cost( candidate.row.cost ) - finite_cost( best.row.cost )
    if( cost_delta !== 0 ) return cost_delta < 0
    return ( code_point_order( candidate.row.name, best.row.name ) || code_point_order( candidate.row.id, best.row.id ) ) < 0
}

const pick_best = ( entries, is_better ) => entries.reduce( ( best, entry ) => !best || is_better( entry, best ) ? entry : best, null )

/** Parse only benchmark flags; never reinterpret a model-switch request. */
export const parse_benchmarks = args => {
    const options = { sort: `intelligence`, limit: Infinity, json: false }
    for( let index = 0; index < args.length; index++ ) {
        const argument = args[index]
        if( argument === `--benchmarks` ) continue
        if( [ `--help`, `-h` ].includes( argument ) ) return { help: true }
        // --all once included rows with missing metrics; that is now the only behaviour.
        if( argument === `--all` ) continue
        if( argument === `--json` ) options.json = true
        else if( argument === `--sort` ) {
            options.sort = args[++index]
            if( !Object.hasOwn( sort_fields, options.sort ) ) throw new Error( benchmarks_help )
        } else if( argument === `--limit` ) {
            const value = args[++index]
            if( !/^[1-9]\d*$/.test( value ) || !Number.isSafeInteger( Number( value ) ) ) throw new Error( `--limit must be a positive integer` )
            options.limit = Number( value )
        } else throw new Error( benchmarks_help )
    }
    return options
}

/** Apply local access before sorting and limiting the shared data; missing metrics stay visible. */
export const select_benchmarks = ( models, providers, { sort = `intelligence`, limit = Infinity } = {} ) => {
    const field = sort_fields[sort]
    const ascending = [ `cost`, `cost_per_point`, `name` ].includes( field )
    return models.filter( model => providers.has( model.provider ) )
        .sort( ( a, b ) => {
            if( a[field] === null && b[field] !== null ) return 1
            if( b[field] === null && a[field] !== null ) return -1
            const order = field === `name` ? a.name.localeCompare( b.name ) : ( a[field] ?? 0 ) - ( b[field] ?? 0 )
            return ( ascending ? order : -order ) || a.name.localeCompare( b.name ) || a.id.localeCompare( b.id )
        } ).slice( 0, limit )
}

/**
 * Pick top, workhorse, and cheap models per logged-in provider from the full dataset.
 * Uses version-stripped family dedup first, falling back to paren-stripped base name for
 * single-family providers so effort variants of the same model never duplicate across tiers.
 * @param {Array<Object>} models - Benchmark rows
 * @param {Iterable<string>} logged_in - Authenticated provider names
 * @returns {{ top: Object[], workhorse: Object[], cheap: Object[] }}
 */
export const build_overview = ( models, logged_in ) => {
    const allowed = new Set( logged_in || [] )
    const ordered_providers = [ ...allowed ].sort( code_point_order )
    const by_provider = new Map( ordered_providers.map( provider => [ provider, [] ] ) )

    for( const row of models || [] ) {
        if( !row || !allowed.has( row.provider ) ) continue
        by_provider.get( row.provider ).push( {
            row,
            base: base_key( row.name, row.id ),
            family: family_key( row.name, row.id ),
        } )
    }

    const top = []
    const workhorse = []
    const cheap = []

    for( const provider of ordered_providers ) {
        const entries = by_provider.get( provider )
        const scored = entries.filter( ( { row } ) => Number.isFinite( row.intelligence ) && row.intelligence >= 0 )
        const top_pick = pick_best( scored, better_intelligence )
        if( !top_pick ) continue
        top.push( allowlisted_model( top_pick.row ) )

        // Prefer a different family; fall back to distinct base model for single-family providers
        const workhorse_family = scored.filter( entry => entry.family !== top_pick.family )
        const workhorse_base = scored.filter( entry => entry.base !== top_pick.base )
        const workhorse_pick = pick_best( workhorse_family.length ? workhorse_family : workhorse_base, better_intelligence )
        if( workhorse_pick ) workhorse.push( allowlisted_model( workhorse_pick.row ) )

        const cheap_pool = entries.filter( ( { row } ) =>
            Number.isFinite( row.cost_per_point ) && row.cost_per_point >= 0
            && Number.isFinite( row.intelligence ) && row.intelligence > 0 )
        const cheap_family = cheap_pool.filter( entry => entry.family !== top_pick.family && entry.family !== workhorse_pick?.family )
        const cheap_base = cheap_pool.filter( entry => entry.base !== top_pick.base && entry.base !== workhorse_pick?.base )
        const cheap_pick = pick_best( cheap_family.length ? cheap_family : cheap_base, better_cheap )
        if( cheap_pick ) cheap.push( allowlisted_model( cheap_pick.row ) )
    }

    return { top, workhorse, cheap }
}

const format_columns = ( rows, left_cols ) => {
    const data_rows = rows.filter( Boolean )
    const widths = data_rows[0].map( ( _, index ) => Math.max( ...data_rows.map( row => row[index].length ) ) )
    return rows.map( row => row
        ? row.map( ( value, index ) => index < left_cols ? value.padEnd( widths[index] ) : value.padStart( widths[index] ) ).join( `  ` )
        : `` )
}

export const logins_line = providers => {
    if( providers === null || providers === undefined ) return `Logged in: unavailable`
    const list = [ ...new Set( providers ) ].sort( code_point_order )
    return `Logged in: ${ list.length ? list.map( safe_text ).join( ` · ` ) : `none` }`
}

/** Format the cross-CLI tier overview, stale state, or degraded provider/load message. */
export const format_overview = ( { logged_in = null, overview, stale = false, fetched_at, error = null, error_source = null } = {} ) => {
    const stale_date = stale ? parse_timestamp( fetched_at ) : null
    const header = `${ OVERVIEW_HEADER }${ stale ? ` · stale${ stale_date ? ` (${ stale_stamp( stale_date ) })` : `` }` : `` }`
    const logins = logins_line( Array.isArray( logged_in ) ? logged_in : null )

    if( error ) {
        const detail = clean_error( error )
        const line = error_source === `providers`
            ? detail || `Could not determine logged-in CLI providers`
            : detail ? `Benchmarks unavailable: ${ detail }` : `Benchmarks unavailable`
        return [ header, logins, line ].join( `\n` )
    }

    const tiers = [
        [ `Top`, overview?.top || [] ],
        [ `Workhorse`, overview?.workhorse || [] ],
        [ `Cheap`, overview?.cheap || [] ],
    ].filter( ( [ , list ] ) => list.length )

    if( !tiers.length ) {
        if( Array.isArray( logged_in ) && logged_in.length ) return [ header, logins, `No scored benchmarks for logged-in providers.` ].join( `\n` )
        return [ header, logins ].join( `\n` )
    }

    const table_rows = [ [ `Tier`, `Provider`, `Model`, `Intelligence`, `$/task`, `$/point` ] ]
    tiers.forEach( ( [ label, list ], tier_index ) => {
        if( tier_index > 0 ) table_rows.push( null )
        list.forEach( ( model, row_index ) => {
            table_rows.push( [
                row_index === 0 ? label : ``,
                safe_text( model.provider ),
                safe_text( model.name ),
                number( model.intelligence, 1 ),
                number( model.cost, 4 ),
                number( model.cost_per_point, 6 ),
            ] )
        } )
    } )

    return [ header, logins, ``, ...format_columns( table_rows, 3 ), OVERVIEW_LEGEND ].join( `\n` )
}

/** Plain terminal benchmark table without the leading login line. */
export const format_table = report => {
    if( !report.models.length ) return `No matching benchmarks; check CLI authentication.`
    const rows = [
        [ `Model`, `Provider`, `Intelligence`, `$/task`, `$/point` ],
        ...report.models.map( model => [
            safe_text( model.name ), safe_text( model.provider ),
            number( model.intelligence, 1 ), number( model.cost, 4 ), number( model.cost_per_point, 6 ),
        ] ),
    ]
    return [
        `Artificial Analysis · sorted by ${ report.sort } · ${ report.models.length }/${ report.total } rows${ report.stale ? ` · stale` : `` }`,
        ...format_columns( rows, 2 ),
        `$/task: intelligence benchmark cost. $/point: $/task ÷ intelligence. —: unavailable.`,
    ].join( `\n` )
}

/** Plain terminal table for `--benchmarks`; keeps the login line on top. */
export const format_benchmarks = report => `${ logins_line( report.logged_in || [] ) }\n${ format_table( report ) }`

/**
 * Load authenticated providers and benchmark snapshot concurrently without throwing.
 * Computes the full-dataset overview structurally independent of `--sort` and `--limit`.
 * @param {Object} [options] - `{ sort, limit }`
 * @param {Object} [deps] - `{ load, providers, staged_logins }`
 * @returns {Promise<{ logged_in: string[]|null, report: Object|null, error: Error|null, error_source: 'load'|'providers'|null }>}
 */
export const load_benchmark_state = async (
    { sort = `intelligence`, limit = Infinity } = {},
    { load = load_benchmarks, providers = benchmark_providers, staged_logins } = {},
) => {
    // Wrap each call in Promise.resolve().then so synchronous throws still settle both legs
    const [ providers_res, snapshot_res ] = await Promise.allSettled( [
        Promise.resolve().then( () => providers( { staged: staged_logins?.() } ) ),
        Promise.resolve().then( () => load() ),
    ] )

    const allowed = providers_res.status === `fulfilled` ? new Set( providers_res.value || [] ) : null
    const logged_in = allowed ? [ ...allowed ].sort( code_point_order ) : null

    // Prefer load error over provider error so explicit --benchmarks preserves actionable API-key/network errors
    if( snapshot_res.status === `rejected` ) {
        return { logged_in, report: null, error: to_error( snapshot_res.reason ), error_source: `load` }
    }
    if( providers_res.status === `rejected` ) {
        return {
            logged_in: null,
            report: null,
            error: new Error( `Could not determine logged-in CLI providers`, { cause: providers_res.reason } ),
            error_source: `providers`,
        }
    }

    const snapshot = snapshot_res.value
    const overview = build_overview( snapshot.models, logged_in )
    const selected = select_benchmarks( snapshot.models, allowed, { sort, limit: Infinity } )
    const fetched_at = parse_timestamp( snapshot.fetched_at )?.toISOString() ?? null

    return {
        logged_in,
        report: {
            fetched_at,
            index_version: snapshot.index_version,
            stale: !!snapshot.stale,
            logged_in,
            overview,
            sort,
            total: selected.length,
            models: selected.slice( 0, limit ),
        },
        error: null,
        error_source: null,
    }
}

/** Benchmark listing does not require an active model-control session. */
export const run_benchmarks = async ( args, { load = load_benchmarks, providers = benchmark_providers, staged_logins } = {} ) => {
    const options = parse_benchmarks( args )
    if( options.help ) return benchmarks_help

    const { logged_in, report, error, error_source } = await load_benchmark_state( options, { load, providers, staged_logins } )
    if( error ) {
        // Offline or keyless: preserve the logged-in line on explicit --benchmarks errors
        if( error_source === `load` && logged_in !== null ) {
            throw new Error( `${ logins_line( logged_in ) }\n${ error.message }`, { cause: error } )
        }
        throw error
    }

    return options.json ? JSON.stringify( report, null, 2 ) : format_benchmarks( report )
}
