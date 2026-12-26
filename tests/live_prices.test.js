import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { createServer } from 'http'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { current_prices, parse_prices } from '../src/usage_stats/live_prices.js'
import { PRICES, PRICES_AT } from '../src/usage_stats/prices.js'

const HOUR = 60 * 60_000
const START = Date.parse( `${ PRICES_AT }T12:00:00Z` ) + 48 * HOUR
const day = at => new Date( at ).toISOString().slice( 0, 10 )
const listed = ( input, output, extra = {} ) => ( { cost: { input, output, ...extra } } )

let dir
let path
let server
let answer
let requests
beforeEach( async () => {
    dir = mkdtempSync( join( tmpdir(), `babysit-prices-` ) )
    path = join( dir, `state`, `prices.json` )
    requests = 0
    // A real server: the fetch, its status and its body are the ones production sees
    server = createServer( ( _, response ) => {
        requests++
        const { status = 200, body } = answer()
        response.writeHead( status ).end( body )
    } )
    await new Promise( resolve => server.listen( 0, `127.0.0.1`, resolve ) )
} )
afterEach( () => {
    server.close()
    rmSync( dir, { recursive: true, force: true } )
} )

const at = ( time, options ) => current_prices( { ...options, path, url: `http://127.0.0.1:${ server.address().port }`, now: () => time } )
// The three makers every real catalog has
const with_makers = ( { anthropic = {}, ...others } ) => ( {
    openai: { models: { 'gpt-9': listed( 1, 1 ) } },
    google: { models: { 'gemini-9': listed( 1, 1 ) } },
    ...others,
    anthropic: { models: { 'claude-9': listed( 1, 1 ), ...anthropic } },
} )
const catalog = anthropic => () => ( { body: JSON.stringify( with_makers( { anthropic } ) ) } )

describe( `live model prices`, () => {

    it( `reads makers' own models: long prompts, plain names, no free, broken or resold ones`, () => {

        const prices = parse_prices( {
            ...with_makers( { anthropic: {
                'claude-new-1': listed( 4, 20, { cache_read: 0.2 } ), broken: listed( `4`, 20 ), 'claude-typo': listed( 1e308, 1 ), 'claude-null': null, [ `claude-${ `x`.repeat( 80 ) }` ]: listed( 1, 1 ),
                // No cached price listed: the discount we knew, not the full price
                'claude-opus-5-6': listed( 2, 15 ),
            } } ),
            reseller: { models: { 'claude-new-1': listed( 1, 1 ) } },
            // Hosts Z.ai's models at its own price, also one that is free or a preview there
            alibaba: { models: { 'glm-9': listed( 7, 7 ), 'glm-free': listed( 7, 7 ), 'qwen-9': listed( 1, 2, { cache_read: 0 } ) } },
            minimax: { models: { 'MiniMax-M9': listed( 1, 2 ) } },
            zai: { models: { 'glm-9-preview': listed( 3, 6 ), 'glm-free': listed( 0, 0 ) } },
            google: { models: {
                'gemini-9-pro-preview': listed( 2, 12, { cache_read: 0.2, tiers: [
                    null,
                    { input: 9, output: 9, tier: { type: `context`, size: `100000` } },
                    { input: 8, output: 30, cache_read: 0.8, tier: { type: `context`, size: 500_000 } },
                    // Cached costs a tenth, as below it
                    { input: 4, output: 18, tier: { type: `context`, size: 200_000 } },
                ] } ),
                // The newest release gives the plain name, however its date is written
                'gemini-8-2026-08-06': listed( 5, 5 ),
                'gemini-8-20260201': listed( 6, 6 ),
                'gemini-8-preview': listed( 7, 7 ),
                'gemini-9-2026-08-06': listed( 5, 5 ),
                'gemini-9': listed( 1, 1 ),
            } },
        } )
        const pro = [ 2, 0.2, 12, [ 200_000, 4, 0.4, 18 ], [ 500_000, 8, 0.8, 30 ] ]
        expect( prices ).toEqual( {
            'claude-9': [ 1, 1, 1 ],
            'claude-new-1': [ 4, 0.2, 20 ],
            'claude-opus-5-6': [ 2, 0.1, 15 ],
            'gpt-9': [ 1, 1, 1 ],
            'gemini-9-pro-preview': pro,
            'gemini-9-pro': pro,
            'gemini-9-2026-08-06': [ 5, 5, 5 ],
            'gemini-9': [ 1, 1, 1 ],
            'gemini-8': [ 5, 5, 5 ],
            'gemini-8-2026-08-06': [ 5, 5, 5 ],
            'gemini-8-20260201': [ 6, 6, 6 ],
            'gemini-8-preview': [ 7, 7, 7 ],
            'minimax-m9': [ 1, 1, 2 ],
            'glm-9': [ 3, 3, 6 ],
            'glm-9-preview': [ 3, 3, 6 ],
            'qwen-9': [ 1, 0, 2 ],
        } )

    } )

    it( `fetches once a day, follows changes and keeps the price of a model that is gone`, async () => {

        answer = catalog( { 'claude-opus-5-6': listed( 3, 15 ), 'claude-old': listed( 1, 2 ) } )
        const first = await at( START )
        expect( first.prices_at ).toBe( day( START ) )
        expect( first.prices[ `claude-opus-5-6` ] ).toEqual( [ 3, expect.closeTo( 0.15 ), 15 ] )
        // Not in the catalog: the built-in list fills in
        expect( first.prices[ `claude-sonnet-4-5` ] ).toEqual( PRICES[ `claude-sonnet-4-5` ] )

        answer = catalog( { 'claude-opus-5-6': listed( 2, 10 ) } )
        expect( ( await at( START + 23 * HOUR ) ).prices[ `claude-opus-5-6` ] ).toEqual( [ 3, expect.closeTo( 0.15 ), 15 ] )
        expect( requests ).toBe( 1 )

        const next = await at( START + 24 * HOUR )
        expect( next.prices[ `claude-opus-5-6` ] ).toEqual( [ 2, expect.closeTo( 0.1 ), 10 ] )
        expect( next.prices[ `claude-old` ] ).toEqual( [ 1, 1, 2 ] )
        expect( next.prices_at ).toBe( day( START + 24 * HOUR ) )

    } )

    it( `fetches again when someone asks, at most once a minute`, async () => {

        const MINUTE = HOUR / 60
        answer = catalog( { 'claude-opus-5-6': listed( 3, 15 ) } )
        await at( START )
        answer = catalog( { 'claude-opus-5-6': listed( 2, 10 ) } )
        await at( START + MINUTE / 2, { fresh: true } )
        expect( requests ).toBe( 1 )
        expect( ( await at( START + MINUTE, { fresh: true } ) ).prices[ `claude-opus-5-6` ] ).toEqual( [ 2, expect.closeTo( 0.1 ), 10 ] )

        // Asking also skips the hour's wait after a failure
        answer = () => ( { status: 503, body: `down` } )
        await at( START + 3 * MINUTE, { fresh: true } )
        await at( START + 5 * MINUTE, { fresh: true } )
        expect( requests ).toBe( 4 )

    } )

    it( `keeps the last known prices when the fetch fails, and tries again an hour later`, async () => {

        answer = () => ( { status: 503, body: `down` } )
        expect( await at( START ) ).toEqual( { prices: PRICES, prices_at: PRICES_AT } )
        await at( START + HOUR / 2 )
        expect( requests ).toBe( 1 )

        answer = catalog( { 'claude-opus-5-6': listed( 3, 15 ) } )
        expect( ( await at( START + HOUR ) ).prices[ `claude-opus-5-6` ] ).toEqual( [ 3, expect.closeTo( 0.15 ), 15 ] )

        for( const broken of [ `<html>`, `{}`, `null`, JSON.stringify( { openai: { models: {} } } ), ` `.repeat( 33 * 1024 ** 2 ) ] ) {
            answer = () => ( { body: broken } )
            const kept = await at( START + ( 30 + requests ) * HOUR )
            expect( kept.prices[ `claude-opus-5-6` ] ).toEqual( [ 3, expect.closeTo( 0.15 ), 15 ] )
            expect( kept.prices_at ).toBe( day( START + HOUR ) )
        }
        expect( requests ).toBe( 7 )

    } )

    it( `prefers a newer built-in list over older saved prices, and survives a damaged file`, async () => {

        answer = () => ( { status: 503, body: `down` } )
        await at( START )
        expect( existsSync( path ) ).toBe( true )
        writeFileSync( path, JSON.stringify( { fetched_at: `2026-01-01T00:00:00Z`, prices: { 'claude-opus-5-6': [ 9, 9, 9 ], 'claude-old': [ 1, 1, 2 ], 'claude-half': [ 1 ], 'claude-text': `4` } } ) )
        const { prices, prices_at } = await at( START + HOUR )
        expect( prices[ `claude-opus-5-6` ] ).toEqual( PRICES[ `claude-opus-5-6` ] )
        expect( prices[ `claude-old` ] ).toEqual( [ 1, 1, 2 ] )
        expect( Object.keys( prices ) ).not.toContain( `claude-half` )
        expect( Object.keys( prices ) ).not.toContain( `claude-text` )
        expect( prices_at ).toBe( PRICES_AT )

        for( const damaged of [ `{ half`, `null`, `[]`, `{ "prices": "bad", "fetched_at": 1 }`, `{ "prices": {} }`, `{ "prices": {}, "fetched_at": 2026 }` ] ) {
            writeFileSync( path, damaged )
            answer = catalog( { 'claude-opus-5-6': listed( 3, 15 ) } )
            expect( ( await at( START + 2 * HOUR ) ).prices[ `claude-opus-5-6` ] ).toEqual( [ 3, expect.closeTo( 0.15 ), 15 ] )
            expect( JSON.parse( readFileSync( path, `utf8` ) ).prices[ `claude-opus-5-6` ] ).toEqual( [ 3, expect.closeTo( 0.15 ), 15 ] )
        }

    } )

    it( `stops with the dispatcher, and the next start tries again right away`, async () => {

        const stopping = new AbortController()
        answer = () => {
            stopping.abort()
            return catalog( {} )()
        }
        const stopped = await current_prices( { path, url: `http://127.0.0.1:${ server.address().port }`, now: () => START, signal: stopping.signal } ).catch( error => error )
        expect( stopped.name ).toBe( `AbortError` )
        expect( existsSync( path ) ).toBe( false )

    } )

} )
