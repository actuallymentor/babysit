import assert from 'node:assert/strict'
import test from 'node:test'
import { is_system_stale, server_load_summary, system_metric_level, tightest_limit, usage_tone } from '../src/modules/usage.js'
import { normalize_system } from '../src/modules/data.js'
import { model_label } from '../src/modules/format.js'

const limit = ( name, used_percent ) => ( { name, used_percent, remaining_percent: null, used: null, limit: null } )

test( `tightest limit picks the account with the least headroom`, () => {
    const usage = { agents: [
        { agent: `claude`, account: `work`, status: `ok`, limits: [ limit( `five_hour`, 42 ), limit( `seven_day`, 61 ) ] },
        { agent: `codex`, account: null, status: `ok`, limits: [ limit( `codex / 10080 min`, 12 ) ] },
        { agent: `claude`, account: `old`, status: `unauthenticated`, limits: [ limit( `five_hour`, 99 ) ] },
    ] }
    assert.deepEqual( tightest_limit( usage ), { name: `Claude · work`, percent: 61 } )
} )

test( `tightest limit is null without usable numbers`, () => {
    assert.equal( tightest_limit( null ), null )
    assert.equal( tightest_limit( { agents: [] } ), null )
    assert.equal( tightest_limit( { agents: [ { agent: `codex`, status: `unavailable`, limits: [ limit( `x`, null ) ] } ] } ), null )
} )

test( `usage tone turns amber above 80% and red at the limit`, () => {
    assert.equal( usage_tone( 42 ), `var(--primary)` )
    assert.equal( usage_tone( 80 ), `var(--primary)` )
    assert.equal( usage_tone( 81 ), `var(--warning)` )
    assert.equal( usage_tone( 100 ), `var(--critical)` )
} )

test( `thread header model label: family names read as words, versioned ids stay`, () => {
    assert.equal( model_label( `opus` ), `Opus` )
    assert.equal( model_label( `claude-sonnet-4-5` ), `Sonnet 4.5` )
    assert.equal( model_label( `gpt-6.1` ), `gpt-6.1` )
    assert.equal( model_label( `kimi-k2` ), `kimi-k2` )
    assert.equal( model_label( `` ), `` )
} )

test( `system_metric_level applies 60/80 for CPU/RAM/Disk and 25/50 for Swap`, () => {
    assert.equal( system_metric_level( `cpu`, 59 ), `calm` )
    assert.equal( system_metric_level( `cpu`, 60 ), `warning` )
    assert.equal( system_metric_level( `cpu`, 80 ), `critical` )
    assert.equal( system_metric_level( `swap`, 24 ), `calm` )
    assert.equal( system_metric_level( `swap`, 25 ), `warning` )
    assert.equal( system_metric_level( `swap`, 50 ), `critical` )
} )

test( `server_load_summary stays calm below thresholds, surfaces tightest stressed metric and swap pressure`, () => {
    assert.equal( server_load_summary( null ), null )
    assert.equal( server_load_summary( {} ), null )

    const calm = server_load_summary( { cpu: { percent: 18 }, memory: { percent: 42 }, disk: { percent: 51 }, swap: { percent: 0 } } )
    assert.deepEqual( calm, { level: `calm`, loaded: false, stale: false, tightest: { key: `disk`, label: `Disk`, percent: 51, level: `calm` } } )

    const warm_ram = server_load_summary( { cpu: { percent: 35 }, memory: { percent: 74 }, disk: { percent: 64 }, swap: { percent: 10 } } )
    assert.equal( warm_ram.level, `warning` )
    assert.equal( warm_ram.loaded, true )
    assert.equal( warm_ram.tightest.label, `RAM` )

    const hot_swap = server_load_summary( { cpu: { percent: 20 }, memory: { percent: 55 }, disk: { percent: 40 }, swap: { percent: 52 } } )
    assert.equal( hot_swap.level, `critical` )
    assert.equal( hot_swap.tightest.label, `Swp` )

    // Critical swap outranks warning CPU; idle swap < 25 never competes even if > calm metrics
    const swap_over_cpu = server_load_summary( { cpu: { percent: 70 }, memory: { percent: 40 }, disk: { percent: 40 }, swap: { percent: 55 } } )
    assert.equal( swap_over_cpu.tightest.label, `Swp` )
    const idle_swap = server_load_summary( { cpu: { percent: 5 }, memory: { percent: 10 }, disk: { percent: 12 }, swap: { percent: 20 } } )
    assert.equal( idle_swap.tightest.label, `Disk` )

    // Stale snapshots (> 5 min) suppress alerts so a dead dispatcher never stays red forever
    const now = Date.parse( `2026-12-14T10:10:00.000Z` )
    const stale = { sampled_at: `2026-12-14T10:00:00.000Z`, cpu: { percent: 95 }, memory: { percent: 90 }, disk: { percent: 90 } }
    assert.equal( is_system_stale( stale, now ), true )
    assert.equal( server_load_summary( stale, now ).loaded, false )
    assert.equal( server_load_summary( stale, now ).level, `calm` )
} )

test( `normalize_system validates fields, clamps percents, and drops incomplete subsystems`, () => {
    assert.equal( normalize_system( null ), null )
    assert.equal( normalize_system( [] ), null )
    assert.equal( normalize_system( { memory: { total_bytes: 1024 } } ), null )

    const clean = normalize_system( {
        hostname: `  chonki\u0007\u202e `,
        sampled_at: `not-a-date`,
        published_at: `2026-12-14T10:00:00.000Z`,
        cpu: { percent: 120, cores: 0, load_avg: [ -1, 2, 3 ] },
        memory: { used_bytes: 2_048, total_bytes: 1_024 },
        disk: { free_bytes: 250, total_bytes: 1_000 },
    } )
    assert.equal( clean.hostname, `chonki` )
    assert.equal( clean.sampled_at, `2026-12-14T10:00:00.000Z` )
    assert.deepEqual( clean.cpu, { percent: 100, cores: null, load_avg: null } )
    assert.equal( clean.memory.percent, 100 )
    assert.equal( clean.disk.used_bytes, 750 )
    assert.equal( clean.disk.percent, 75 )
} )
