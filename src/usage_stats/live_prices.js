import { mkdirSync, readFileSync } from 'fs'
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
// About four times the catalog of late 2026
const MAX_BYTES = 32 * 1024 ** 2

// Who makes the model sets its list price. Resellers and coding plans charge their own, and
// makers host each other's models too: each one counts for its own names only
const MAKERS = {
    anthropic: /^claude/,
    openai: /^(gpt|o\d)/,
    google: /^(gemini|gemma)/,
    xai: /^grok/,
    deepseek: /^deepseek/,
    moonshotai: /^kimi/,
    zai: /^glm/,
    minimax: /^minimax/i,
    meta: /^(muse|llama)/,
    xiaomi: /^mimo/,
    mistral: /^(mistral|ministral|magistral|codestral|devstral)/,
    alibaba: /^qwen/,
}

// Babysit's own agents run on these: a catalog without them is broken, not up to date
const EXPECTED = [ `anthropic`, `openai`, `google` ]

// Above any real price; a typo upstream must not blow up the sums
const is_number = value => Number.isFinite( value ) && value >= 0 && value < 10_000

// Free or incomplete is no list price: the page then says so instead of counting $0.
// Without a cached price: the one we knew, else no discount
const price_set = ( cost, known_cached ) => {
    const { input, output, cache_read } = cost || {}
    if( !is_number( input ) || !is_number( output ) || !input || !output ) return null
    return [ input, is_number( cache_read ) ? cache_read : known_cached ?? input, output ]
}

const model_price = ( cost, known ) => {
    const base = price_set( cost, known?.[1] )
    const tiers = base && Array.isArray( cost.tiers ) ? cost.tiers : []
    const long_prompts = tiers
        .filter( set => set?.tier?.type === `context` && set.tier.size > 0 && price_set( set ) )
        .map( set => [ set.tier.size, ...price_set( set ) ] )
        .sort( ( [ a ], [ b ] ) => a - b )
    return base && [ ...base, ...long_prompts ]
}

// Listed only as gemini-3.1-pro-preview or with a date, while agents write the plain name
const plain_name = name => name.replace( /(-20\d{6}|-20\d\d-\d\d-\d\d|-preview)+$/, `` )

/**
 * Turn the models.dev catalog into the shape of PRICES. Pure.
 * @param {Object} catalog - Body of models.dev/api.json
 * @returns {Object} `{ [model]: price }`, see prices.js
 */
export const parse_prices = catalog => {

    const listed = Object.entries( MAKERS ).flatMap( ( [ maker, own_names ] ) => {
        const prices = Object.entries( catalog?.[ maker ]?.models || {} )
            .filter( ( [ name ] ) => own_names.test( name ) )
            .map( ( [ name, model ] ) => [ name, model_price( model?.cost, PRICES[ name ] ) ] )
            .filter( ( [ , price ] ) => price )
        if( !prices.length && EXPECTED.includes( maker ) ) throw new Error( `no prices for ${ maker }` )
        return prices
    } )

    // Later entries win: exact names over plain ones, and the newest date gives the plain name
    const by_date = listed.toSorted( ( [ a ], [ b ] ) => a < b ? -1 : 1 )
    return Object.fromEntries( [ ...by_date.map( ( [ name, price ] ) => [ plain_name( name ), price ] ), ...listed ] )

}

const fetch_catalog = async ( url, signal ) => {

    const deadline = AbortSignal.timeout( TIMEOUT_MS )
    const response = await fetch( url, { signal: signal ? AbortSignal.any( [ signal, deadline ] ) : deadline } )
    if( !response.ok ) throw new Error( `HTTP ${ response.status }` )

    const chunks = []
    let bytes = 0
    for await ( const chunk of response.body ) {
        bytes += chunk.length
        if( bytes > MAX_BYTES ) throw new Error( `the answer is too big` )
        chunks.push( chunk )
    }
    return JSON.parse( Buffer.concat( chunks ).toString( `utf8` ) )

}

const read_saved = path => {
    try {
        const { tried_at, fetched_at, prices, gone } = JSON.parse( readFileSync( path, `utf8` ) )
        return Date.parse( fetched_at ) && prices?.constructor === Object ? { tried_at, fetched_at, prices, gone } : { tried_at }
    } catch {
        // None yet, or damaged: the next fetch replaces it
        return {}
    }
}

/**
 * The prices to count with: fetched when the saved ones are a day old, else the
 * newer of the saved and the built-in list. A failed fetch never throws: a host without
 * internet keeps its estimate, and the page shows how old its prices are.
 * @param {Object} [options]
 * @param {string} [options.path] - Where fetched prices are saved
 * @param {AbortSignal} [options.signal] - Stops the fetch; the only thing that rejects
 * @param {Function} [options.now=Date.now] - Clock seam
 * @param {string} [options.url] - Catalog address seam
 * @returns {Promise<{ prices: Object, prices_at: string }>} `prices_at`: the day they are from
 */
export const current_prices = async ( { path = USAGE_PRICES_PATH, signal, now = Date.now, url = CATALOG_URL } = {} ) => {

    let saved = read_saved( path )
    const age = at => Math.abs( now() - ( Date.parse( at ) || 0 ) )
    const save = document => {
        saved = document
        mkdirSync( dirname( path ), { recursive: true, mode: 0o700 } )
        write_atomic_json( path, document )
    }

    if( age( saved.fetched_at ) >= REFRESH_MS && age( saved.tried_at ) >= RETRY_MS ) try {
        const prices = parse_prices( await fetch_catalog( url, signal ) )
        // Models that left the catalog keep their last price: their work still counts for 90 days
        save( { fetched_at: new Date( now() ).toISOString(), prices, gone: { ...saved.gone, ...saved.prices } } )
    } catch ( error ) {
        signal?.throwIfAborted()
        log.warn( `Model prices not refreshed, using the last known ones: ${ error.message }` )
        try {
            // Hourly from here, not on every count
            save( { ...saved, tried_at: new Date( now() ).toISOString() } )
        } catch ( problem ) {
            log.debug( `Model prices not saved: ${ problem.message }` )
        }
    }

    // An updated Babysit can carry newer prices than a host that was offline since
    const saved_day = saved.fetched_at?.slice( 0, 10 ) || ``
    return saved_day >= PRICES_AT
        ? { prices: { ...saved.gone, ...PRICES, ...saved.prices }, prices_at: saved_day }
        : { prices: { ...saved.gone, ...saved.prices, ...PRICES }, prices_at: PRICES_AT }

}
