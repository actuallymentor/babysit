import { describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { create_publisher } from '../src/web_host/publisher.js'
import { cpu_percent_between, cpu_ticks_from_os, create_system_sampler, parse_proc_meminfo, parse_proc_stat } from '../src/web_host/system.js'

const PROC_STAT_A = `cpu  1000 100 400 8000 500 0 0 0 0 0
cpu0 500 50 200 4000 250 0 0 0 0 0
`

const PROC_STAT_B = `cpu  1400 100 600 8400 500 0 0 0 0 0
cpu0 700 50 300 4200 250 0 0 0 0 0
`

const PROC_MEMINFO = `MemTotal:       33554432 kB
MemFree:         4194304 kB
MemAvailable:   16777216 kB
Buffers:          524288 kB
Cached:         10485760 kB
SwapTotal:       8388608 kB
SwapFree:        6291456 kB
`

describe( `parse_proc_stat and CPU delta`, () => {

    test( `parses Linux /proc/stat counting idle + iowait as idle`, () => {
        expect( parse_proc_stat( PROC_STAT_A ) ).toEqual( { idle: 8_500, total: 10_000 } )
        expect( parse_proc_stat( PROC_STAT_B ) ).toEqual( { idle: 8_900, total: 11_000 } )
        expect( cpu_percent_between( parse_proc_stat( PROC_STAT_A ), parse_proc_stat( PROC_STAT_B ) ) ).toBe( 60 )
    } )

    test( `handles invalid proc stat or zero deltas safely`, () => {
        expect( parse_proc_stat( `` ) ).toBeNull()
        expect( parse_proc_stat( `cpu not numbers` ) ).toBeNull()
        expect( cpu_percent_between( { idle: 100, total: 200 }, { idle: 100, total: 200 } ) ).toBeNull()
        expect( cpu_percent_between( null, { idle: 100, total: 200 } ) ).toBeNull()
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

describe( `parse_proc_meminfo`, () => {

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

    test( `omits swap when SwapTotal is zero and falls back without MemAvailable`, () => {
        const parsed = parse_proc_meminfo( `MemTotal: 1000 kB\nMemFree: 200 kB\nBuffers: 100 kB\nCached: 200 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n` )
        expect( parsed.memory.percent ).toBe( 50 )
        expect( parsed.swap ).toBeNull()
    } )

} )

describe( `create_system_sampler`, () => {

    test( `samples Linux procfs, loadavg, disk and disk_health cleanly`, () => {
        let tick = 0
        const sampler = create_system_sampler( {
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
            format_path: path => path,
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
                path: `/clones`,
                used_bytes: 300e9,
                total_bytes: 500e9,
                free_bytes: 200e9,
                percent: 60,
                clones_bytes: 20e9,
                build_cache_bytes: 30e9,
            },
        } )
    } )

    test( `falls back to Node os APIs when /proc is unavailable (macOS)`, () => {
        let calls = 0
        const sampler = create_system_sampler( {
            read_file: () => { throw new Error( `ENOENT` ) },
            cpus: () => calls++ === 0
                ? [ { times: { user: 100, nice: 0, sys: 0, idle: 900, irq: 0 } } ]
                : [ { times: { user: 200, nice: 0, sys: 0, idle: 1_200, irq: 0 } } ],
            totalmem: () => 16 * 1024 ** 3,
            freemem: () => 4 * 1024 ** 3,
            loadavg: () => [ 2.0, 1.5, 1.0 ],
            hostname: () => `mac-mini`,
            filesystem: () => null,
            now: () => Date.parse( `2026-12-14T10:00:00.000Z` ),
        } )

        const sample = sampler()
        expect( sample.hostname ).toBe( `mac-mini` )
        expect( sample.cpu.percent ).toBe( 25 )
        expect( sample.memory.percent ).toBe( 75 )
        expect( sample.swap ).toBeNull()
        expect( sample.disk ).toBeNull()
    } )

} )

describe( `publisher system.json publication`, () => {

    test( `publishes state/host/system.json and throttles sampling to 10s`, async () => {
        const root = mkdtempSync( join( tmpdir(), `babysit-sys-pub-` ) )
        try {
            let clock = Date.parse( `2026-12-14T10:00:00.000Z` )
            let calls = 0
            const publisher = create_publisher( {
                bridge_dir: join( root, `bridge` ),
                asks_root: join( root, `asks` ),
                threads_root: join( root, `threads` ),
                artifacts_root: join( root, `artifacts` ),
                prefs_path: join( root, `prefs.json` ),
                sessions: () => [],
                live_tmux: async () => new Set(),
                now: () => clock,
                sample_system: () => {
                    calls += 1
                    return {
                        hostname: `chonki`,
                        sampled_at: new Date( clock ).toISOString(),
                        cpu: { percent: calls * 10, cores: 8, load_avg: [ 1, 1, 1 ] },
                        memory: { used_bytes: 1_000, total_bytes: 2_000, percent: 50 },
                        swap: null,
                        disk: null,
                    }
                },
            } )

            const first = await publisher.publish_all()
            expect( first ).toContain( `system` )
            expect( calls ).toBe( 1 )

            // Second call within 10s reuses the cached sample and writes nothing
            clock += 3_000
            const second = await publisher.publish_all()
            expect( second ).toEqual( [] )
            expect( calls ).toBe( 1 )

            // After 10s, samples again and updates state/host/system.json
            clock += 8_000
            const third = await publisher.publish_all()
            expect( third ).toEqual( [ `system` ] )
            expect( calls ).toBe( 2 )

            const published = JSON.parse( readFileSync( join( root, `bridge`, `state`, `host`, `system.json` ), `utf8` ) )
            expect( published.kind ).toBe( `system` )
            expect( published.cpu.percent ).toBe( 20 )
        } finally {
            rmSync( root, { recursive: true, force: true } )
        }
    } )

} )
