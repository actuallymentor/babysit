import { existsSync, mkdirSync, readFileSync } from 'fs'
import { dirname } from 'path'

import { log } from '../utils/log.js'
import { USAGE_PRICES_PATH } from '../utils/paths.js'
import { write_atomic_json } from '../web_bridge/files.js'
import { PRICES, PRICES_AT } from './prices.js'

/*
 * Current list prices for the Usage page, from models.dev: one public file with
 * every provider's prices, fetched once a day. The request carries nothing about this host.
 */
const CATALOG_URL = `https://models.dev/api.json`
const REFRESH_MS = 24 * 60 * 60_000
const RETRY_MS = 60 * 60_000
const TIMEOUT_MS = 60_000

// Who makes the model sets its list price; resellers and coding plans charge their own.
// Some makers also host others' models: the first one here wins
const MAKERS = [ `anthropic`, `openai`, `google`, `xai`, `deepseek`, `moonshotai`, `zai`, `minimax`, `meta`, `xiaomi`, `mistral`, `alibaba` ]

const is_price = value => Number.isFinite( value ) && value > 0

// Free or incomplete is no list price: the page then says so instead of counting $0.
// Without a cached price the provider gives no discount
const price_set = ( { input, output, cache_read } = {} ) => is_price( input ) && is_price( output )
    ? [ input, is_price( cache_read ) ? cache_read : input, output ]
    : null

const model_price = cost => {
    const base = price_set( cost )
    if( !base ) return null
    const long_prompts = ( Array.isArray( cost.tiers ) ? cost.tiers : [] )
        .filter( ( { tier } ) => tier?.type === `context` && is_price( tier.size ) )
        .map( set => [ set.tier.size, price_set( set ) ] )
        .filter( ( [ , set ] ) => set )
        .sort( ( [ a ], [ b ] ) => a - b )
        .map( ( [ size, set ] ) => [ size, ...set ] )
    return [ ...base, ...long_prompts ]
}

// Listed only as gemini-3.1-pro-preview or with a date, while agents write the plain name
const plain_name = name => name.replace( /(-20\d{6}|-20\d\d-\d\d-\d\d|-preview)+$/, `` )

/**
 * Turn the models.dev catalog into the shape of PRICES. Pure.
 * @param {Object} catalog - Body of models.dev/api.json
 * @returns {Object} `{ [model]: price }`, see prices.js
 */
export const parse_prices = catalog => {

    const listed = MAKERS
        .flatMap( maker => Object.entries( catalog?.[ maker ]?.models || {} ) )
        .map( ( [ name, model ] ) => [ name, model?.cost && model_price( model.cost ) ] )
        .filter( ( [ , price ] ) => price )

    // Later entries win: plain names give way to exact ones, later makers to earlier ones
    const by_rank = [ ...listed ].reverse()
    return Object.fromEntries( [ ...by_rank.map( ( [ name, price ] ) => [ plain_name( name ), price ] ), ...by_rank ] )

}

const read_saved = path => {
    try {
        return existsSync( path ) ? JSON.parse( readFileSync( path, `utf8` ) ) : {}
    } catch {
        // Damaged: the next fetch replaces it
        return {}
    }
}

/**
 * The prices to count with: fetched when the saved ones are a day old, else the
 * newer of the saved and the built-in list. Never throws, so a host without
 * internet keeps its estimate, and the page shows how old its prices are.
 * @param {Object} [options]
 * @param {string} [options.path] - Where fetched prices are saved
 * @param {AbortSignal} [options.signal] - Stops the fetch
 * @param {Function} [options.now=Date.now] - Clock seam
 * @param {string} [options.url] - Catalog address seam
 * @returns {Promise<{ prices: Object, prices_at: string }>} `prices_at`: the day they are from
 */
export const current_prices = async ( { path = USAGE_PRICES_PATH, signal, now = Date.now, url = CATALOG_URL } = {} ) => {

    let saved = read_saved( path )
    const age = at => Math.abs( now() - ( Date.parse( at ) || 0 ) )

    if( age( saved.fetched_at ) >= REFRESH_MS && age( saved.tried_at ) >= RETRY_MS ) try {

        const tried_at = new Date( now() ).toISOString()
        const save = document => {
            saved = document
            mkdirSync( dirname( path ), { recursive: true, mode: 0o700 } )
            write_atomic_json( path, document )
        }
        // Noted first: a host that cannot reach it tries hourly, not on every count
        save( { ...saved, tried_at } )

        const deadline = AbortSignal.timeout( TIMEOUT_MS )
        const response = await fetch( url, { signal: signal ? AbortSignal.any( [ signal, deadline ] ) : deadline } )
        if( !response.ok ) throw new Error( `HTTP ${ response.status }` )
        const fetched = parse_prices( await response.json() )
        if( !Object.keys( fetched ).length ) throw new Error( `no prices in the answer` )

        // A model that left the catalog keeps its last price: its work still counts for 90 days
        save( { fetched_at: tried_at, tried_at, prices: { ...saved.prices, ...fetched } } )

    } catch ( error ) {
        if( !signal?.aborted ) log.warn( `Model prices not refreshed, using the last known ones: ${ error.message }` )
    }

    // An updated Babysit can carry newer prices than a host that was offline since
    const saved_day = saved.prices ? String( saved.fetched_at ).slice( 0, 10 ) : ``
    return saved_day >= PRICES_AT
        ? { prices: { ...PRICES, ...saved.prices }, prices_at: saved_day }
        : { prices: { ...saved.prices, ...PRICES }, prices_at: PRICES_AT }

}
