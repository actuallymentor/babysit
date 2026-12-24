import { describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { create_publisher } from '../src/web_host/publisher.js'
import { cpu_percent_between, cpu_ticks_from_os, create_system_sampler, parse_darwin_swapusage, parse_darwin_vm_stat, parse_proc_meminfo, parse_proc_stat } from '../src/web_host/system.js'

const PROC_STAT_A = `cpu  1000 100 400 8000 500 0 0 0 300 0
cpu0 500 50 200 4000 250 0 0 0 150 0
`

const PROC_STAT_B = `cpu  1400 100 600 8400 500 0 0 0 600 0
cpu0 700 50 300 4200 250 0 0 0 300 0
`

const PROC_MEMINFO = `MemTotal:       33554432 kB
MemFree:         4194304 kB
MemAvailable:   16777216 kB
Buffers:          524288 kB
Cached:         10485760 kB
SwapTotal:       8388608 kB
SwapFree:        6291456 kB
`

const DARWIN_VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                               100000.
Pages active:                             300000.
Pages inactive:                           200000.
Pages speculative:                         50000.
Pages purgeable:                          150000.
`

describe( `parse_proc_stat and CPU delta`, () => {

    test( `parses Linux /proc/stat ignoring guest columns and counting idle + iowait as idle`, () => {
        // guest (300 -> 600) is already folded into user by Linux and must not be double-counted
        expect( parse_proc_stat( PROC_STAT_A ) ).toEqual( { source: `proc`, idle: 8_500, total: 10_000 } )
        expect( parse_proc_stat( PROC_STAT_B ) ).toEqual( { source: `proc`, idle: 8_900, total: 11_000 } )
        expect( cpu_percent_between( parse_proc_stat( PROC_STAT_A ), parse_proc_stat( PROC_STAT_B ) ) ).toBe( 60 )
    } )

    test( `handles invalid proc stat, zero deltas, and mixed sources safely`, () => {
        expect( parse_proc_stat( `` ) ).toBeNull()
        expect( parse_proc_stat( `cpu not numbers` ) ).toBeNull()
        expect( cpu_percent_between( { source: `proc`, idle: 100, total: 200 }, { source: `proc`, idle: 100, total: 200 } ) ).toBeNull()
        expect( cpu_percent_between( { source: `proc`, idle: 100, total: 200 }, { source: `os`, idle: 150, total: 400 } ) ).toBeNull()
        expect( cpu_percent_between( null, { source: `proc`, idle: 100, total: 200 } ) ).toBeNull()
    } )

    test( `aggregates os.cpus() times as cross-platform fallback`, () => {
        const first = cpu_ticks_from_os( [
            { times: { user: 100, nice: 0, sys: 50, idle: 850, irq: 0 } },
            { times: { user: 100, nice: 0, sys: 50, idle: 850, irq: 0 } },
        ] )
        const second = cpu_ticks_from_os( [
            { times: { user: 250, nice: 0, sys: 100, idle: 1_150, irq: 0 } },
            { times: { user: 250, nice: 0, sys: 100, idle: 1_150, irq: 0 } },
        ] )
        expect( cpu_percent_between( first, second ) ).toBe( 40 )
    } )

} )

describe( `parse_proc_meminfo and macOS parsers`, () => {

    test( `uses MemAvailable and extracts swap when configured`, () => {
        const parsed = parse_proc_meminfo( PROC_MEMINFO )
        expect( parsed.memory ).toEqual( {
            used_bytes: 16_777_216 * 1_024,
            total_bytes: 33_554_432 * 1_024,
            percent: 50,
        } )
        expect( parsed.swap ).toEqual( {
            used_bytes: 2_097_152 * 1_024,
            total_bytes: 8_388_608 * 1_024,
            percent: 25,
        } )
    } )

    test( `omits swap when SwapTotal is zero and rejects meminfo missing both MemAvailable and MemFree`, () => {
        const parsed = parse_proc_meminfo( `MemTotal: 1000 kB\nMemFree: 200 kB\nBuffers: 100 kB\nCached: 200 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n` )
        expect( parsed.memory.percent ).toBe( 50 )
        expect( parsed.swap ).toBeNull()
        expect( parse_proc_meminfo( `MemTotal: 1000 kB\nBuffers: 100 kB\n` ) ).toBeNull()
    } )

    test( `parses macOS vm_stat reclaimable memory and sysctl vm.swapusage`, () => {
        const total = 16 * 1024 ** 3
        const mem = parse_darwin_vm_stat( DARWIN_VM_STAT, total )
        // 500,000 pages * 16,384 bytes = 8,192,000,000 bytes (~50% available)
        expect( mem.total_bytes ).toBe( total )
        expect( mem.percent ).toBe( 52 )

        const swap = parse_darwin_swapusage( `total = 2048.00M  used = 512.00M  free = 1536.00M  (encrypted)` )
        expect( swap ).toEqual( { used_bytes: 512 * 1024 ** 2, total_bytes: 2_048 * 1024 ** 2, percent: 25 } )
    } )

} )

describe( `create_system_sampler`, () => {

    test( `samples Linux procfs, loadavg, disk and disk_health cleanly`, () => {
        let tick = 0
        const sampler = create_system_sampler( {
            platform: `linux`,
            read_file: path => {
                if( path === `/proc/stat` ) return tick++ === 0 ? PROC_STAT_A : PROC_STAT_B
                if( path === `/proc/meminfo` ) return PROC_MEMINFO
                throw new Error( `unexpected ${ path }` )
            },
            cpus: () => Array.from( { length: 8 }, () => ( { times: { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 } } ) ),
            loadavg: () => [ 1.44, 1.21, 0.89 ],
            hostname: () => `chonki`,
            filesystem: path => path === `/clones` ? { dev: 1, total_bytes: 500e9, free_bytes: 200e9, zfs: false } : null,
            disk_health: () => ( { clones_bytes: 20e9, build_cache_bytes: 30e9 } ),
            disk_paths: [ `/missing`, `/clones` ],
            now: () => Date.parse( `2026-12-14T10:00:00.000Z` ),
        } )

        const sample = sampler()
        expect( sample ).toEqual( {
            hostname: `chonki`,
            sampled_at: `2026-12-14T10:00:00.000Z`,
            cpu: { percent: 60, cores: 8, load_avg: [ 1.4, 1.2, 0.9 ] },
            memory: { used_bytes: 16_777_216 * 1_024, total_bytes: 33_554_432 * 1_024, percent: 50 },
            swap: { used_bytes: 2_097_152 * 1_024, total_bytes: 8_388_608 * 1_024, percent: 25 },
            disk: {
                used_bytes: 300e9,
                total_bytes: 500e9,
                free_bytes: 200e9,
                percent: 60,
                clones_bytes: 20e9,
                build_cache_bytes: 30e9,
            },
        } )
    } )

    test( `uses vm_stat and sysctl on macOS and rejects NaN readings`, () => {
        let calls = 0
        const sampler = create_system_sampler( {
            platform: `darwin`,
            read_file: () => { throw new Error( `ENOENT` ) },
            exec_cmd: command => command === `vm_stat`
                ? DARWIN_VM_STAT
                : `total = 2048.00M  used = 512.00M  free = 1536.00M`,
            cpus: () => calls++ === 0
                ? [ { times: { user: 100, nice: 0, sys: 0, idle: 900, irq: 0 } } ]
                : [ { times: { user: 200, nice: 0, sys: 0, idle: 1_200, irq: 0 } } ],
            totalmem: () => 16 * 1024 ** 3,
            freemem: () => Number.NaN,
            loadavg: () => [ 2.0, 1.5, 1.0 ],
            hostname: () => `mac-mini`,
            filesystem: () => ( { dev: 1, total_bytes: 500e9, free_bytes: Number.NaN, zfs: false } ),
            now: () => Date.parse( `2026-12-14T10:00:00.000Z` ),
        } )

        const sample = sampler()
        expect( sample.hostname ).toBe( `mac-mini` )
        expect( sample.cpu.percent ).toBe( 25 )
        expect( sample.memory.percent ).toBe( 52 )
        expect( sample.swap.percent ).toBe( 25 )
        expect( sample.disk ).toBeNull()
    } )

} )

describe( `publisher system.json publication`, () => {

    test( `publishes state/host/system.json on change, deduplicates idle ticks, and heartbeats every 60s`, async () => {
        const root = mkdtempSync( join( tmpdir(), `babysit-sys-pub-` ) )
        try {
            let clock = Date.parse( `2026-12-14T10:00:00.000Z` )
            let cpu_value = 10
            let calls = 0
            const publisher = create_publisher( {
                bridge_dir: join( root, `bridge` ),
                asks_root: join( root, `asks` ),
                threads_root: join( root, `threads` ),
                artifacts_root: join( root, `artifacts` ),
                files_root: join( root, `files` ),
                prefs_path: join( root, `prefs.json` ),
                sessions: () => [],
                live_tmux: async () => new Set(),
                now: () => clock,
                sample_system: () => {
                    calls += 1
                    return {
                        hostname: `chonki`,
                        sampled_at: new Date( clock ).toISOString(),
                        cpu: { percent: cpu_value, cores: 8, load_avg: [ 1, 1, 1 ] },
                        memory: { used_bytes: 1_000, total_bytes: 2_000, percent: 50 },
                        swap: null,
                        disk: null,
                    }
                },
            } )

            expect( await publisher.publish_all() ).toContain( `system` )
            expect( calls ).toBe( 1 )

            // Within 10s: neither sampled nor rewritten
            clock += 3_000
            expect( await publisher.publish_all() ).toEqual( [] )
            expect( calls ).toBe( 1 )

            // After 10s with identical metrics: sampled, but NOT rewritten (no SSE churn)
            clock += 10_000
            expect( await publisher.publish_all() ).toEqual( [] )
            expect( calls ).toBe( 2 )

            // After 10s with changed CPU: rewritten immediately
            clock += 10_000
            cpu_value = 45
            expect( await publisher.publish_all() ).toEqual( [ `system` ] )
            expect( calls ).toBe( 3 )

            // After 60s with identical metrics: heartbeat refreshes sampled_at
            clock += 65_000
            expect( await publisher.publish_all() ).toEqual( [ `system` ] )

            const published = JSON.parse( readFileSync( join( root, `bridge`, `state`, `host`, `system.json` ), `utf8` ) )
            expect( published.kind ).toBe( `system` )
            expect( published.cpu.percent ).toBe( 45 )
        } finally {
            rmSync( root, { recursive: true, force: true } )
        }
    } )

} )
