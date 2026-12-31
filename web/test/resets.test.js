import assert from 'node:assert/strict'
import test from 'node:test'
import { reset_nudge, use_up_list } from '../src/modules/resets.js'
import { host_rings, time_left } from '../src/modules/usage.js'

const NOW = Date.parse( `2030-01-01T12:00:00Z` )
const HOUR = 3_600_000
const at = hours => new Date( NOW + hours * HOUR ).toISOString()
const limit = ( name, used_percent, hours ) => ( { name, used_percent, remaining_percent: null, used: null, limit: null, resets_at: hours === null ? null : at( hours ) } )
const login = ( agent, account, ...limits ) => ( { agent, account, provider: agent, status: `ok`, limits } )
const usage_of = ( ...agents ) => ( { fetched_at: at( -0.1 ), agents } )
const fleet_of = ( ...names ) => ( { subscriptions: names.map( name => ( { agent: name.split( `:` )[ 0 ], name: name.split( `:` )[ 1 ], paused: name.endsWith( `:paused` ) } ) ) } )

test( `time left keeps to few characters`, () => {
    assert.equal( time_left( at( 74.5 ), NOW ), `3d 2h` )
    assert.equal( time_left( at( 48 ), NOW ), `2d` )
    assert.equal( time_left( at( 9.9 ), NOW ), `9h` )
    assert.equal( time_left( at( 0.75 ), NOW ), `45m` )
    assert.equal( time_left( at( -1 ), NOW ), null )
    assert.equal( time_left( null, NOW ), null )
} )

test( `nudge: the earliest reset among the subscriptions a launch may pick`, () => {
    const usage = usage_of(
        login( `claude`, `work`, limit( `five_hour`, 10, 2 ), limit( `seven_day`, 40, 20 ) ),
        login( `claude`, `personal`, limit( `five_hour`, 18, 2 ), limit( `seven_day`, 23, 9 ) ),
        login( `codex`, `default`, limit( `codex / 10080 min`, 5, 3 ) ),
    )
    const all = fleet_of( `claude:work`, `claude:personal`, `codex:default` )
    const pick = ( fleet, more ) => reset_nudge( { fleet, usage, now: NOW, ...more } )

    assert.deepEqual( pick( all ), { key: `codex:default`, agent: `codex`, account: `default`, name: `Codex`, left: 95, resets_at: at( 3 ) } )
    assert.equal( pick( fleet_of( `claude:work`, `claude:personal`, `codex:default:paused` ) ).name, `Claude personal` )
    // Closed: the next one, also when the provider's stamp moved a second; a week later it is back
    assert.equal( pick( all, { closed: { 'codex:default': new Date( NOW + 3 * HOUR + 1_000 ).toISOString() } } ).name, `Claude personal` )
    assert.equal( pick( all, { closed: { 'codex:default': at( 3 - 168 ) } } ).name, `Codex` )
    assert.deepEqual( use_up_list( { fleet: all, usage, now: NOW } ).map( ( { key } ) => key ), [ `codex:default`, `claude:personal`, `claude:work` ] )
    // Old numbers say nothing
    assert.equal( pick( all, { usage: { ...usage, stale: true } } ), null )
    assert.equal( reset_nudge( { fleet: all, usage: { ...usage, fetched_at: at( -0.5 ) }, now: NOW } ), null )
    assert.equal( reset_nudge( { fleet: all, usage: null, now: NOW } ), null )
} )

test( `nudge: only for the general week, in its last day, with a quarter left and room in the 5 hours`, () => {
    const soon = ( ...limits ) => Boolean( reset_nudge( { fleet: fleet_of( `antigravity:default` ), usage: usage_of( login( `antigravity`, null, ...limits ) ), now: NOW } ) )
    assert.equal( soon( limit( `seven_day`, 75, 24 ) ), true )
    assert.equal( soon( limit( `seven_day`, 76, 24 ) ), false )
    assert.equal( soon( limit( `seven_day`, 10, 25 ) ), false )
    assert.equal( soon( limit( `seven_day`, 10, -1 ) ), false )
    assert.equal( soon( limit( `seven_day`, 10, null ) ), false )
    assert.equal( soon( limit( `five_hour`, 96, 2 ), limit( `seven_day`, 10, 5 ) ), false )
    assert.equal( soon( limit( `five_hour`, 10, 2 ) ), false )
    assert.equal( soon( limit( `weekly_scoped / Fable`, 10, 5 ) ), false )
    // The last minute: too late, and it must not hide the next one
    assert.equal( soon( limit( `seven_day`, 10, 0.01 ) ), false )
    // Antigravity's second pool has no reset
    assert.equal( soon( limit( `Weekly Limit Remaining / weekly`, 22, 2 ), limit( `Weekly Limit Remaining / weekly`, 0, null ) ), true )
    // The second pool resets days later: the new thread may burn that one
    assert.equal( soon( limit( `Weekly Limit Remaining / weekly`, 5, 2 ), limit( `Weekly Limit Remaining / weekly`, 70, 90 ) ), false )
    // A full second pool: the new thread may land in it
    assert.equal( soon( limit( `Weekly Limit Remaining / weekly`, 22, 2 ), limit( `Weekly Limit Remaining / weekly`, 100, 3 ) ), false )
} )

test( `a colleague's nudge is about the Claude logins shared with them`, () => {
    const usage = usage_of( login( `codex`, null, limit( `codex / 10080 min`, 5, 3 ) ), login( `claude`, `work`, limit( `seven_day`, 40, 20 ) ) )
    assert.equal( reset_nudge( { fleet: {}, usage, now: NOW } ).key, `claude:work` )
    // The unnamed one is launched by name: left out, the host would take a login of their own first
    const { account, name } = reset_nudge( { fleet: {}, usage: usage_of( login( `claude`, null, limit( `seven_day`, 40, 20 ) ) ), now: NOW } )
    assert.deepEqual( [ account, name ], [ `default`, `Claude` ] )
} )

test( `host rings: one amount under each, the rest in words; containers alone on older hosts`, () => {
    const GIB = 1024 ** 3
    const containers = { sessions: 3, sampled: 2, cpu_percent: 39, memory_bytes: 2 * GIB, host_cpus: 16, host_memory_bytes: 64 * GIB }
    const system = {
        cpu: { percent: 65, cores: 16, load_avg: [ 1.4, 1.2, 0.9 ] },
        memory: { percent: 42, used_bytes: 27 * GIB, total_bytes: 64 * GIB },
        swap: null,
        disk: { percent: 84, free_bytes: 78 * GIB, total_bytes: 480 * GIB },
    }
    const rings = host_rings( { system, containers } )
    assert.deepEqual( rings.map( ( { name, level, size } ) => [ name, level, size ] ), [ [ `CPU`, `warning`, `16 cores` ], [ `Memory`, `calm`, `27.0 GiB` ], [ `Disk`, `critical`, `78 GB free` ] ] )
    assert.equal( rings[ 0 ].facts, `Load 1.4, 1.2, 0.9 · containers 39% · 3 containers, 2 measured` )
    assert.deepEqual( host_rings( { containers } ).map( ( { name, percent } ) => [ name, percent ] ), [ [ `CPU`, 39 ], [ `Memory`, 3.125 ] ] )
    assert.deepEqual( host_rings( {} ), [] )
} )
