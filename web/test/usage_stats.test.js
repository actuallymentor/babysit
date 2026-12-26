// The page buckets in the browser's zone: pin one with a clock change in range
process.env.TZ = `Europe/Amsterdam`

import assert from 'node:assert/strict'
import test from 'node:test'
import { axis_ticks, dollar_count, heat_level, last_days, normalize_usage_stats, normalize_recent, share_label, summarize_usage, token_count, usage_picks, with_starters } from '../src/modules/usage_stats.js'
import { scope_host_document } from '../server/scope.js'

const hour_of = iso => Date.parse( iso ) / 3_600_000
const NOW = Date.parse( `2026-12-23T12:00:00Z` )
const doc = ( rows, extra = {} ) => normalize_usage_stats( {
    protocol: 1, generated_at: `2026-12-23T11:50:00Z`, status: `ok`,
    models: [ `claude-opus-5-6`, `gpt-6.3-astra` ], repos: [ `babysit`, `dolist` ], people: [ { id: `owner`, name: `Owner` }, { id: `p1`, name: `Anna` } ],
    rows, ...extra,
} )

test( `hours land on the local day and weekday, not the UTC ones`, () => {
    // Tuesday 23:00 UTC is Wednesday 00:00 in Amsterdam
    const usage = summarize_usage( doc( [ [ hour_of( `2026-12-22T23:00:00Z` ), 0, 0, 0, 500 ] ] ), { days: 7, dimension: `model`, now: NOW } )
    assert.equal( usage.days.at( -1 ).key, `2026-12-23` )
    assert.equal( usage.days.at( -1 ).total, 500 )
    assert.equal( usage.hours[ 2 ][ 0 ], 500 )
} )

test( `the day list survives both clock changes`, () => {
    for( const now of [ `2026-10-27T00:30:00Z`, `2026-03-31T00:30:00Z` ] ) {
        const keys = last_days( 7, Date.parse( now ) ).map( day => day.key )
        assert.equal( new Set( keys ).size, 7 )
        assert.equal( keys.at( -1 ), now.slice( 0, 10 ) )
    }
} )

test( `the range counts today and leaves out older days; the trend keeps 30`, () => {
    const usage = summarize_usage( doc( [
        [ hour_of( `2026-12-23T10:00:00Z` ), 0, 0, 0, 100 ],
        [ hour_of( `2026-12-17T10:00:00Z` ), 0, 0, 0, 20 ],
        [ hour_of( `2026-12-16T10:00:00Z` ), 0, 0, 0, 3 ],
    ] ), { days: 7, dimension: `model`, now: NOW } )
    assert.equal( usage.total, 120 )
    assert.equal( usage.ranking[ 0 ].trend.length, 30 )
    assert.equal( usage.ranking[ 0 ].trend.reduce( ( a, b ) => a + b ), 123 )
} )

test( `more than five names fold into Other in the chart; the ranking lists them all`, () => {
    const repos = [ `a`, `b`, `c`, `d`, `e`, `f`, `g` ]
    const at = hour_of( `2026-12-23T10:00:00Z` )
    const usage = summarize_usage( doc( repos.map( ( _, index ) => [ at, 0, index, 0, 100 - index ] ), { repos } ), { days: 7, dimension: `repo`, now: NOW } )
    assert.deepEqual( usage.series.map( ( { id } ) => id ), [ `1`, `2`, `3`, `4`, `5`, `other` ] )
    assert.equal( usage.days.at( -1 ).values[ 5 ], 95 + 94 )
    assert.deepEqual( usage.ranking.map( ( { name } ) => name ), repos )
    assert.equal( usage.ranking[ 6 ].id, `other` )
} )

test( `a name keeps its color when the range changes its rank`, () => {
    const stats = doc( [
        [ hour_of( `2026-10-20T10:00:00Z` ), 0, 0, 0, 1_000 ],
        [ hour_of( `2026-12-23T10:00:00Z` ), 0, 0, 0, 1 ],
        [ hour_of( `2026-12-23T10:00:00Z` ), 0, 1, 0, 50 ],
    ] )
    const color = days => summarize_usage( stats, { days, dimension: `repo`, now: NOW } ).ranking.find( ( { name } ) => name === `babysit` ).id
    assert.equal( color( 7 ), color( 90 ) )
    assert.equal( summarize_usage( stats, { days: 7, dimension: `repo`, now: NOW } ).ranking[ 0 ].name, `dolist` )
} )

test( `unlinked work is its own last entry, never spread over names, and absent by model`, () => {
    const at = hour_of( `2026-12-23T10:00:00Z` )
    const stats = doc( [ [ at, 0, -1, -1, 900 ], [ at, 0, 0, 1, 100 ] ] )
    for( const dimension of [ `repo`, `person` ] ) {
        const usage = summarize_usage( stats, { days: 7, dimension, now: NOW } )
        assert.deepEqual( usage.series.at( -1 ), { id: `unlinked`, name: `Unlinked` } )
        assert.deepEqual( usage.ranking.map( ( { id, total } ) => [ id, total ] ), [ [ `1`, 100 ], [ `unlinked`, 900 ] ] )
        assert.deepEqual( usage.days.at( -1 ).values, [ 100, 900 ] )
    }
    assert.ok( summarize_usage( stats, { days: 7, dimension: `model`, now: NOW } ).series.every( ( { id } ) => id !== `unlinked` ) )
} )

test( `an empty range is all zeros, with every day present`, () => {
    const usage = summarize_usage( doc( [ [ hour_of( `2026-10-01T10:00:00Z` ), 0, 0, 0, 5 ] ] ), { days: 7, dimension: `person`, now: NOW } )
    assert.equal( usage.total, 0 )
    assert.equal( usage.days.length, 7 )
    assert.deepEqual( usage.ranking, [] )
    assert.equal( summarize_usage( doc( [] ), { days: 30, dimension: `model`, now: NOW } ).total, 0 )
} )

test( `normalizing keeps good rows and reads one model's dated ids as one name`, () => {
    assert.equal( normalize_usage_stats( null ), null )
    const stats = doc( [ [ 1, 0, 0, 0, 5 ], [ 1, 9, 0, 0, 5 ], [ 1, -1, 0, 0, 5 ], [ 1, 0, 0, 0, -5 ], `x`, [ 1.5, 0, 0, 0, 5 ] ], { models: [ `claude-haiku-4-5-20251001`, `claude-haiku-4-5` ], status: `odd` } )
    assert.equal( stats.rows.length, 1 )
    assert.deepEqual( stats.names.model, [ `Haiku 4.5`, `Haiku 4.5` ] )
    assert.equal( stats.status, `ok` )
} )

test( `axis, shade and number labels`, () => {
    assert.deepEqual( axis_ticks( 0 ), [ 0 ] )
    assert.deepEqual( axis_ticks( 16.2e6 ), [ 0, 5e6, 10e6, 15e6, 20e6 ] )
    assert.ok( axis_ticks( 7 ).at( -1 ) >= 7 )
    assert.deepEqual( [ 0, 1, 25, 100 ].map( value => heat_level( value, 100 ) ), [ 0, 1, 3, 5 ] )
    assert.deepEqual( [ 0, 850, 5e6, 12_340, 13_000, 999_600, 999_960, 111_519_785, 1.2e9 ].map( token_count ), [ `0`, `850`, `5M`, `12.3K`, `13.0K`, `999.6K`, `1M`, `112M`, `1.2B` ] )
    assert.deepEqual( [ 0.004, 0.45, 1 ].map( share_label ), [ `<1%`, `45%`, `100%` ] )
} )

test( `recent threads carry the starter's name; an older host has none`, () => {
    const recent = normalize_recent( { threads: [
        { thread_id: `t1`, name: `One`, repo: `babysit`, agent: `claude`, started_at: `2026-12-23T10:00:00Z`, owner: `u_aaaaaaaaaaaa` },
        { thread_id: `t2`, name: null, repo: null, agent: `codex`, started_at: null },
        { thread_id: `t3`, owner: `u_bbbbbbbbbbbb` },
        { name: `no id` },
    ] } )
    assert.deepEqual( with_starters( recent, [ { id: `u_aaaaaaaaaaaa`, name: `Ada` } ] ).map( ( { thread_id, starter } ) => [ thread_id, starter ] ), [ [ `t1`, `Ada` ], [ `t2`, `Admin` ], [ `t3`, `Unknown` ] ] )
    assert.equal( normalize_recent( null ), null )
} )

test( `range and split come from the address, unknown values fall back`, () => {
    assert.deepEqual( usage_picks( new URLSearchParams( `days=7&by=person` ) ), { days: 7, dimension: `person`, measure: `tokens` } )
    assert.equal( usage_picks( new URLSearchParams( `show=cost` ) ).measure, `cost` )
    assert.deepEqual( usage_picks( new URLSearchParams( `days=12&by=nope` ) ), { days: 30, dimension: `model`, measure: `tokens` } )
} )

test( `a colleague gets only their own usage and threads, names included`, () => {

    const ada = { user: `u_aaaaaaaaaaaa`, admin: false, grants: {} }
    const document = {
        status: `ok`, models: [ `opus`, `astra` ], repos: [ `secret`, `app` ], people: [ { id: `admin`, name: `Admin` }, { id: ada.user, name: `Ada` } ],
        rows: [ [ 1, 0, 0, 0, 500, 9.5 ], [ 1, 1, 1, 1, 20, 0.25 ], [ 2, 1, -1, 1, 3 ], [ 2, 0, 0, -1, 9 ] ],
    }
    // `later` stands for any field added after this was written
    assert.deepEqual( JSON.parse( JSON.stringify( scope_host_document( `usage_stats`, { ...document, later: `secret` }, ada ) ) ), {
        status: `ok`, models: [ `astra` ], repos: [ `app` ], people: [ { id: ada.user, name: `Ada` } ], rows: [ [ 1, 0, 0, 0, 20, 0.25 ], [ 2, 0, -1, 0, 3, null ] ],
    } )

    const threads = [ { thread_id: `t1`, owner: `admin` }, { thread_id: `t2`, owner: ada.user }, { thread_id: `t3` } ]
    assert.deepEqual( scope_host_document( `recent_threads`, { threads }, ada ).threads.map( ( { thread_id } ) => thread_id ), [ `t2` ] )

} )

test( `a folded Other has its own slot, however few repos are named`, () => {
    const now = Date.parse( `2026-12-23T12:00:00Z` )
    const hour = Math.floor( now / 3_600_000 )
    const stats = normalize_usage_stats( { status: `ok`, models: [ `opus` ], repos: [ `Other`, `app` ], people: [ { id: `admin`, name: `Admin` } ], rows: [ [ hour, 0, 0, 0, 50 ], [ hour, 0, 1, 0, 7 ], [ hour, 0, -1, 0, 3 ] ] } )
    const { series, ranking, days } = summarize_usage( stats, { days: 7, dimension: `repo`, now } )
    assert.deepEqual( series.map( ( { name } ) => name ), [ `app`, `Other`, `Unlinked` ] )
    assert.deepEqual( days.at( -1 ).values, [ 7, 50, 3 ] )
    assert.deepEqual( ranking.map( ( { id, total } ) => [ id, total ] ), [ [ `other`, 50 ], [ `1`, 7 ], [ `unlinked`, 3 ] ] )
} )

test( `two people with one name stay two, in the charts and in recent threads`, () => {
    const now = Date.parse( `2026-12-23T12:00:00Z` )
    const hour = Math.floor( now / 3_600_000 )
    const people = [ { id: `admin`, name: `Alex` }, { id: `u_aaaaaaaa1111`, name: `Alex` }, { id: `u_aaaaaaaa2222`, name: `Alex` } ]
    const stats = normalize_usage_stats( { status: `ok`, counted_from: hour - 5, models: [ `opus` ], repos: [], people, rows: [ [ hour, 0, -1, 0, 1 ], [ hour, 0, -1, 1, 2 ], [ hour, 0, -1, 2, 3 ] ] } )
    assert.deepEqual( summarize_usage( stats, { days: 7, dimension: `person`, now } ).ranking.map( ( { name, total } ) => [ name, total ] ), [ [ `Alex (2222)`, 3 ], [ `Alex (1111)`, 2 ], [ `Alex`, 1 ] ] )
    assert.equal( with_starters( [ { owner: `u_aaaaaaaa1111` } ], stats.people )[ 0 ].starter, `Alex (1111)` )
    assert.equal( stats.counted_from, ( hour - 5 ) * 3_600_000 )
} )

test( `cost adds up dollars, names models without a price and never counts them as free`, () => {
    const now = Date.parse( `2026-12-23T12:00:00Z` )
    const hour = Math.floor( now / 3_600_000 )
    const stats = normalize_usage_stats( { status: `ok`, prices_at: `2026-12-23`, models: [ `claude-opus-5-6`, `mystery-1` ], repos: [ `app` ], people: [ { id: `admin`, name: `Admin` } ], rows: [ [ hour, 0, 0, 0, 100, 2.5 ], [ hour - 24, 0, 0, 0, 50, 1 ], [ hour, 1, 0, 0, 900, null ], [ hour - 24 * 20, 0, 0, 0, 1, 40 ] ] } )
    const cost = summarize_usage( stats, { days: 7, dimension: `model`, measure: `cost`, now } )
    assert.deepEqual( [ cost.tokens, cost.cost, cost.total, cost.unpriced ], [ 1050, 3.5, 3.5, [ stats.names.model[ 1 ] ] ] )
    assert.deepEqual( cost.ranking.map( ( { name, total, share } ) => [ name, total, share ] ), [ [ stats.names.model[ 0 ], 3.5, 1 ] ] )
    // The biggest spender leads the cost chart, whoever writes most
    const tokens = summarize_usage( stats, { days: 7, dimension: `model`, now } )
    assert.deepEqual( [ cost, tokens ].map( ( { series } ) => series.map( ( { name } ) => name ) ), [ [ stats.names.model[ 0 ] ], [ stats.names.model[ 1 ], stats.names.model[ 0 ] ] ] )
    // An hour with only unpriced work is unknown, not $0
    assert.deepEqual( [ cost.hours.flat().filter( value => value === null ).length, dollar_count( null ) ], [ 0, `–` ] )
    // Asked, never answered, no price: still named
    assert.deepEqual( summarize_usage( normalize_usage_stats( { prices_at: `2026-12-23`, models: [ `mystery-1` ], rows: [ [ hour, 0, -1, -1, 0, null ] ] } ), { days: 7, dimension: `model`, now } ).unpriced, [ stats.names.model[ 1 ] ] )
    assert.deepEqual( cost.days.at( -1 ).values, [ 2.5 ] )
    assert.equal( tokens.total, 1050 )
    // Only unpriced work: unknown, not $0
    const unknown = summarize_usage( { ...stats, rows: stats.rows.filter( row => row[ 5 ] === null ) }, { days: 7, dimension: `model`, measure: `cost`, now } )
    assert.deepEqual( [ unknown.hours.flat().filter( value => value === null ).length, unknown.days.at( -1 ).unknown ], [ 1, true ] )
    // Unanswered work costs, but writes nothing to rank
    assert.deepEqual( summarize_usage( { ...stats, rows: [ ...stats.rows, [ hour, 0, -1, 0, 0, 3 ] ] }, { days: 7, dimension: `repo`, now } ).ranking.map( ( { name } ) => name ), [ `app` ] )
    assert.deepEqual( [ unknown.tokens, unknown.cost, unknown.total ], [ 900, null, 0 ] )
    // An older host sends no prices
    assert.equal( normalize_usage_stats( { rows: [] } ).prices_at, null )
    assert.deepEqual( [ 0, 0.004, 4.2, 5, 310.4, 1234.5, 9_999.6, 13_000, 13_500 ].map( dollar_count ), [ `$0`, `<$0.01`, `$4.20`, `$5`, `$310`, `$1,235`, `$10.0K`, `$13.0K`, `$13.5K` ] )
} )
