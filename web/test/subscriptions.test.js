import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { launch_accounts, launch_pick, left_of, move_accounts, name_problem, reading_of, removal, reordered, subscription_line } from '../src/modules/subscriptions.js'
import { normalize_fleet } from '../src/modules/data.js'

const reading = ( agent, account, used, status = `ok` ) => ( { agent, account, status, limits: [ { name: `five_hour`, used_percent: used, remaining_percent: null, used: null, limit: null } ] } )
const row = ( agent, name, more = {} ) => ( { agent, name, paused: false, ...more } )
const fleet = { subscriptions: [ row( `claude`, `work` ), row( `claude`, `default` ), row( `claude`, `spare`, { paused: true } ), row( `codex`, `default` ) ] }

describe( `subscriptions`, () => {

    it( `a launch takes the first with 5% left, else the one with most left; unread ones only when none is read`, () => {
        const pick = ( ...left ) => launch_pick( left.map( ( value, index ) => ( { name: index, left: value } ) ) )?.name
        assert.equal( pick( 5, 90 ), 0 )
        assert.equal( pick( 4.9, 90 ), 1 )
        assert.equal( pick( 1, 3, 2 ), 1 )
        assert.equal( pick( null, 40 ), 1 )
        assert.equal( pick( null, 2 ), 1 )
        assert.equal( pick( null, null ), 0 )
        assert.equal( pick(), undefined )
        // Codex and Antigravity: limits that can't be read are no reason to skip one
        assert.equal( launch_pick( [ { name: `a`, left: null }, { name: `b`, left: 90 } ], true ).name, `a` )
    } )

    it( `the picker lists unpaused ones in rank order and marks the host's pick`, () => {
        const usage = { agents: [ reading( `claude`, `default`, 10 ), reading( `claude`, `work`, 97 ), reading( `claude`, `spare`, 0 ), reading( `codex`, null, 30 ) ] }
        assert.deepEqual( launch_accounts( fleet, usage, `claude` ).map( ( { account, label, left, auto } ) => [ account, label, left, auto ] ), [ [ `work`, `work`, 3, false ], [ `default`, `This computer`, 90, true ] ] )
        // A lone login is reported without a name
        assert.deepEqual( launch_accounts( fleet, usage, `codex` ).map( ( { account, left, auto } ) => [ account, left, auto ] ), [ [ `default`, 70, true ] ] )
        // No reading yet still leaves something to pick
        assert.deepEqual( launch_accounts( fleet, null, `claude` ).map( ( { left, auto } ) => [ left, auto ] ), [ [ null, true ], [ null, false ] ] )
        assert.deepEqual( launch_accounts( fleet, usage, `opencode` ), [] )
    } )

    it( `without the list (older host, colleague) only Claude's signed-in accounts from the usage are offered`, () => {
        const usage = { agents: [ reading( `claude`, `main`, 10 ), reading( `claude`, `out`, 0, `unauthenticated` ), reading( `codex`, `work`, 5 ) ] }
        for( const old of [ null, {}, { subscriptions: null } ] ) {
            assert.deepEqual( launch_accounts( old, usage, `claude` ), [ usage.agents[ 0 ] ] )
            assert.deepEqual( launch_accounts( old, usage, `codex` ), [] )
        }
    } )

    it( `only Claude threads move`, () => {
        assert.equal( move_accounts( fleet, null, `claude` ).length, 2 )
        assert.deepEqual( move_accounts( fleet, null, `codex` ), [] )
    } )

    it( `a nameless reading belongs to the only one in use, never to one of several`, () => {
        const usage = { agents: [ reading( `claude`, null, 20 ) ] }
        const one = [ row( `claude`, `work` ), row( `claude`, `old`, { paused: true } ) ]
        assert.equal( left_of( reading_of( usage, one[ 0 ], one ) ), 80 )
        assert.equal( reading_of( usage, one[ 1 ], one ), null )
        const two = [ row( `claude`, `work` ), row( `claude`, `home` ) ]
        assert.equal( reading_of( usage, two[ 0 ], two ), null )
    } )

    it( `left is the fullest window; a failed reading says nothing`, () => {
        const limits = [ ...reading( `claude`, `a`, 20 ).limits, ...reading( `claude`, `a`, 95 ).limits ]
        assert.equal( left_of( { status: `ok`, limits } ), 5 )
        assert.equal( left_of( { status: `error`, limits } ), null )
        assert.equal( left_of( { status: `ok`, limits: [] } ), null )
    } )

    it( `names follow the host's rule, and default is taken`, () => {
        for( const name of [ `work`, `a.b_c-1`, `x`.repeat( 32 ) ] ) assert.equal( name_problem( name ), null )
        for( const name of [ `default`, `-a`, `two words`, `x`.repeat( 33 ), `../a` ] ) assert.ok( name_problem( name ), name )
    } )

    it( `moves one row`, () => {
        assert.deepEqual( reordered( [ `a`, `b`, `c` ], 2, 0 ), [ `c`, `a`, `b` ] )
        assert.deepEqual( reordered( [ `a`, `b`, `c` ], 0, 1 ), [ `b`, `a`, `c` ] )
    } )

    it( `the quiet line says paused, first, quota and expiry`, () => {
        const now = Date.parse( `2026-12-30T12:00:00Z` )
        assert.equal( subscription_line( { paused: true, expires_at: null }, { first: false, left: 12.4 } ), `Paused · 12% left` )
        assert.match( subscription_line( { paused: false, expires_at: now + 86_400_000 }, { first: true, left: null, now } ), /^Used first · Expires / )
        assert.match( subscription_line( { paused: false, expires_at: now - 1 }, { now } ), /^Expired / )
        assert.equal( subscription_line( { paused: false, expires_at: null } ), `` )
    } )

    it( `the confirm names the running threads and what happens to them`, () => {
        const session = ( name, agent, account, live = true ) => ( { name, agent, account, live } )
        const sessions = [ session( `one`, `claude`, `work` ), session( `two`, `claude`, `work` ), session( `gone`, `claude`, `work`, false ), session( `cx`, `codex`, `work` ) ]
        assert.match( removal( row( `claude`, `work` ), sessions ).text, /2 running threads: one, two\. They keep running until restarted/ )
        assert.match( removal( row( `codex`, `work` ), sessions ).text, /1 running thread: cx\. Close it first/ )
        assert.deepEqual( [ `claude`, `codex` ].map( agent => removal( row( agent, `work` ), sessions ).blocked ), [ false, true ] )
        assert.match( removal( row( `claude`, `spare` ), sessions ).text, /No running thread/ )
    } )

    it( `the fleet keeps what it knows of each, and null without a list`, () => {
        assert.equal( normalize_fleet( {} ).subscriptions, null )
        assert.deepEqual( normalize_fleet( { subscriptions: [ { agent: `claude`, name: `work`, paused: true, removable: true, expires_at: `2027-01-01T00:00:00.000Z`, token: `x` }, { name: `bad` } ] } ).subscriptions,
            [ { agent: `claude`, name: `work`, paused: true, removable: true, expires_at: Date.parse( `2027-01-01T00:00:00.000Z` ) } ] )
    } )

} )
