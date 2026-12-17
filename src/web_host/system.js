import { execFileSync } from 'child_process'
import { readFileSync } from 'fs'
import { cpus as os_cpus, freemem as os_freemem, homedir, hostname as os_hostname, loadavg as os_loadavg, totalmem as os_totalmem } from 'os'

import { filesystem_of } from '../disk.js'
import { read_disk_health } from '../disk_health.js'
import { BABYSIT_DIR, CLONES_DIR } from '../utils/paths.js'

const clamp_percent = ratio => Math.min( 100, Math.max( 0, Math.round( ratio * 100 ) ) )
const round_tenth = value => Math.round( value * 10 ) / 10
const non_negative = value => typeof value === `number` && Number.isFinite( value ) && value >= 0
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u{e0000}-\u{e007f}]/gu

/**
 * Parse the aggregate `cpu` line of Linux `/proc/stat`.
 * Sums only the first 8 columns (`user, nice, system, idle, iowait, irq,
 * softirq, steal`) because Linux 2.6.33+ already folds `guest` into `user`
 * and `guest_nice` into `nice`. Counts `idle + iowait` as idle ticks.
 * @param {string} text - Contents of `/proc/stat`
 * @returns {{ source: 'proc', idle: number, total: number }|null}
 */
export const parse_proc_stat = text => {

    if( typeof text !== `string` ) return null
    const line = text.split( `\n` ).find( row => /^cpu\s+/.test( row ) )
    if( !line ) return null

    const fields = line.trim().split( /\s+/ ).slice( 1, 9 ).map( Number )
    if( fields.length < 4 || fields.some( value => !Number.isFinite( value ) || value < 0 ) ) return null

    const idle = fields[ 3 ] + ( fields[ 4 ] || 0 )
    const total = fields.reduce( ( sum, value ) => sum + value, 0 )
    return total > 0 ? { source: `proc`, idle, total } : null

}

/**
 * Aggregate CPU ticks from Node's `os.cpus()` (cross-platform fallback for macOS).
 * @param {Array<{ times?: Object }>} cpu_list - Result of `os.cpus()`
 * @returns {{ source: 'os', idle: number, total: number }|null}
 */
export const cpu_ticks_from_os = cpu_list => {

    if( !Array.isArray( cpu_list ) || !cpu_list.length ) return null

    let idle = 0
    let total = 0
    for( const cpu of cpu_list ) {
        const times = cpu?.times
        if( !times ) continue
        const values = [ times.user, times.nice, times.sys, times.idle, times.irq ].map( value => Number.isFinite( value ) ? value : 0 )
        idle += values[ 3 ]
        total += values.reduce( ( sum, value ) => sum + value, 0 )
    }

    return total > 0 ? { source: `os`, idle, total } : null

}

/**
 * Compute whole-host CPU usage percentage between two tick snapshots from the
 * same source (`proc` or `os`, never mixing jiffies with milliseconds).
 * @param {{ source?: string, idle: number, total: number }|null} previous - Earlier snapshot
 * @param {{ source?: string, idle: number, total: number }|null} current - Newer snapshot
 * @returns {number|null} Integer 0–100, or null when incompatible or no positive delta exists
 */
export const cpu_percent_between = ( previous, current ) => {

    if( !previous || !current ) return null
    if( previous.source && current.source && previous.source !== current.source ) return null
    const total_delta = current.total - previous.total
    const idle_delta = current.idle - previous.idle
    if( total_delta <= 0 ) return null

    return clamp_percent( ( total_delta - Math.max( 0, idle_delta ) ) / total_delta )

}

/**
 * Parse Linux `/proc/meminfo` into memory and swap totals. Prefers
 * `MemAvailable` so reclaimable page cache is not reported as RAM pressure.
 * Requires at least `MemAvailable` or `MemFree` so partial reads never report 100%.
 * @param {string} text - Contents of `/proc/meminfo`
 * @returns {{ memory: { used_bytes: number, total_bytes: number, percent: number }, swap: { used_bytes: number, total_bytes: number, percent: number }|null }|null}
 */
export const parse_proc_meminfo = text => {

    if( typeof text !== `string` ) return null

    const values = {}
    for( const line of text.split( `\n` ) ) {
        const match = line.match( /^([A-Za-z0-9_()]+):\s+(\d+)\s*kB/i )
        if( match ) values[ match[ 1 ] ] = Number( match[ 2 ] ) * 1_024
    }

    const total_bytes = values.MemTotal
    if( !non_negative( total_bytes ) || total_bytes <= 0 ) return null

    const has_available = non_negative( values.MemAvailable )
    const has_free = non_negative( values.MemFree )
    if( !has_available && !has_free ) return null

    const available_bytes = has_available
        ? values.MemAvailable
        : values.MemFree + ( non_negative( values.Buffers ) ? values.Buffers : 0 ) + ( non_negative( values.Cached ) ? values.Cached : 0 )
    const used_bytes = Math.max( 0, Math.min( total_bytes, total_bytes - available_bytes ) )

    const swap_total = values.SwapTotal
    const swap = non_negative( swap_total ) && swap_total > 0 && non_negative( values.SwapFree )
        ? ( () => {
            const swap_used = Math.max( 0, Math.min( swap_total, swap_total - values.SwapFree ) )
            return { used_bytes: swap_used, total_bytes: swap_total, percent: clamp_percent( swap_used / swap_total ) }
        } )()
        : null

    return {
        memory: { used_bytes, total_bytes, percent: clamp_percent( used_bytes / total_bytes ) },
        swap,
    }

}

/**
 * Parse macOS `vm_stat` output into reclaimable-aware available memory so file
 * cache (`inactive`/`purgeable`/`speculative`) does not cause false-critical RAM.
 * @param {string} text - Output of `vm_stat`
 * @param {number} total_bytes - Total physical RAM from `os.totalmem()`
 * @returns {{ used_bytes: number, total_bytes: number, percent: number }|null}
 */
export const parse_darwin_vm_stat = ( text, total_bytes ) => {

    if( typeof text !== `string` || !non_negative( total_bytes ) || total_bytes <= 0 ) return null

    const page_match = text.match( /page size of (\d+) bytes/i )
    const page_size = page_match ? Number( page_match[ 1 ] ) : 4_096
    if( !Number.isFinite( page_size ) || page_size <= 0 ) return null

    const count = label => {
        const match = text.match( new RegExp( `^${ label }:\\s+(\\d+)\\.?`, `im` ) )
        return match ? Number( match[ 1 ] ) : null
    }
    const free = count( `Pages free` )
    const inactive = count( `Pages inactive` )
    if( free === null && inactive === null ) return null

    const available_pages = ( free || 0 ) + ( inactive || 0 ) + ( count( `Pages purgeable` ) || 0 ) + ( count( `Pages speculative` ) || 0 )
    const available_bytes = available_pages * page_size
    const used_bytes = Math.max( 0, Math.min( total_bytes, total_bytes - available_bytes ) )
    return { used_bytes, total_bytes, percent: clamp_percent( used_bytes / total_bytes ) }

}

const UNIT_MULT = { b: 1, k: 1_024, m: 1_024 ** 2, g: 1_024 ** 3, t: 1_024 ** 4 }

/**
 * Parse macOS `sysctl -n vm.swapusage` (`total = 2048.00M  used = 512.00M  free = 1536.00M`).
 * @param {string} text - Output of `sysctl -n vm.swapusage`
 * @returns {{ used_bytes: number, total_bytes: number, percent: number }|null}
 */
export const parse_darwin_swapusage = text => {

    if( typeof text !== `string` ) return null
    const read = key => {
        const match = text.match( new RegExp( `${ key }\\s*=\\s*([\\d.]+)\\s*([bkmgt])`, `i` ) )
        if( !match ) return null
        const mult = UNIT_MULT[ match[ 2 ].toLowerCase() ]
        return mult ? Math.round( Number( match[ 1 ] ) * mult ) : null
    }
    const total_bytes = read( `total` )
    const used_bytes = read( `used` )
    if( !non_negative( total_bytes ) || total_bytes <= 0 || !non_negative( used_bytes ) ) return null
    const clamped = Math.min( total_bytes, used_bytes )
    return { used_bytes: clamped, total_bytes, percent: clamp_percent( clamped / total_bytes ) }

}

const run_cmd = ( command, args ) => execFileSync( command, args, { encoding: `utf8`, timeout: 1_500, stdio: [ `ignore`, `pipe`, `ignore` ] } )

/**
 * Create a lightweight whole-host metrics sampler for the web dispatcher.
 * Reads `/proc/stat`, `/proc/meminfo`, `os.loadavg()`, and `statfs` on Linux,
 * with `vm_stat`/`sysctl`/`os.cpus()` fallbacks on macOS.
 * @param {Object} [seams] - Injectable OS/filesystem seams for tests
 * @returns {Function} `() => Object|null` Host system snapshot
 */
export const create_system_sampler = ( {
    platform = process.platform,
    read_file = path => readFileSync( path, `utf8` ),
    exec_cmd = run_cmd,
    cpus = os_cpus,
    totalmem = os_totalmem,
    freemem = os_freemem,
    loadavg = os_loadavg,
    hostname = os_hostname,
    filesystem = filesystem_of,
    disk_health = read_disk_health,
    disk_paths = [ CLONES_DIR, BABYSIT_DIR, homedir() ],
    now = Date.now,
} = {} ) => {

    const read_cpus_list = () => {
        try {
            return cpus()
        } catch {
            return null
        }
    }

    const read_cpu_ticks = cpu_list => {
        try {
            const parsed = parse_proc_stat( read_file( `/proc/stat` ) )
            if( parsed ) return parsed
        } catch { /* Non-Linux or unreadable procfs: fall back to os.cpus() */ }
        return cpu_ticks_from_os( cpu_list )
    }

    const read_memory_and_swap = () => {
        try {
            const parsed = parse_proc_meminfo( read_file( `/proc/meminfo` ) )
            if( parsed ) return parsed
        } catch { /* Non-Linux: use macOS vm_stat or os.totalmem/os.freemem */ }

        const total_bytes = ( () => {
            try {
                return totalmem()
            } catch {
                return null
            }
        } )()
        if( !non_negative( total_bytes ) || total_bytes <= 0 ) return { memory: null, swap: null }

        if( platform === `darwin` ) {
            try {
                const memory = parse_darwin_vm_stat( exec_cmd( `vm_stat`, [] ), total_bytes )
                if( memory ) {
                    let swap = null
                    try {
                        swap = parse_darwin_swapusage( exec_cmd( `sysctl`, [ `-n`, `vm.swapusage` ] ) )
                    } catch { /* Swap info unavailable */ }
                    return { memory, swap }
                }
            } catch { /* Fall through to os.freemem() */ }
        }

        try {
            const free_bytes = freemem()
            if( !non_negative( free_bytes ) ) return { memory: null, swap: null }
            const used_bytes = Math.max( 0, Math.min( total_bytes, total_bytes - free_bytes ) )
            return {
                memory: { used_bytes, total_bytes, percent: clamp_percent( used_bytes / total_bytes ) },
                swap: null,
            }
        } catch {
            return { memory: null, swap: null }
        }
    }

    const read_disk = () => {
        for( const candidate of disk_paths ) {
            const fs_info = filesystem( candidate )
            if( !fs_info || !non_negative( fs_info.total_bytes ) || fs_info.total_bytes <= 0 || !non_negative( fs_info.free_bytes ) ) continue
            const free_bytes = Math.min( fs_info.total_bytes, fs_info.free_bytes )
            const used_bytes = Math.max( 0, fs_info.total_bytes - free_bytes )
            const health = ( () => {
                try {
                    return disk_health() || {}
                } catch {
                    return {}
                }
            } )()
            return {
                used_bytes,
                total_bytes: fs_info.total_bytes,
                free_bytes,
                percent: clamp_percent( used_bytes / fs_info.total_bytes ),
                ...non_negative( health.clones_bytes ) ? { clones_bytes: health.clones_bytes } : {},
                ...non_negative( health.build_cache_bytes ) ? { build_cache_bytes: health.build_cache_bytes } : {},
            }
        }
        return null
    }

    // Seed CPU baseline at creation so the first publish tick already has a delta
    let previous_cpu = read_cpu_ticks( read_cpus_list() )

    return () => {

        const cpu_list = read_cpus_list()
        const current_cpu = read_cpu_ticks( cpu_list )
        const cpu_percent = cpu_percent_between( previous_cpu, current_cpu )
        if( current_cpu ) previous_cpu = current_cpu

        const cores = Array.isArray( cpu_list ) && cpu_list.length > 0 ? cpu_list.length : null

        const load_avg = ( () => {
            try {
                const raw = loadavg()
                return Array.isArray( raw ) && raw.length >= 3 && raw.slice( 0, 3 ).every( non_negative )
                    ? raw.slice( 0, 3 ).map( round_tenth )
                    : null
            } catch {
                return null
            }
        } )()

        const { memory, swap } = read_memory_and_swap()
        const disk = read_disk()

        const host_name = ( () => {
            try {
                const raw = String( hostname() || `` ).replace( INVISIBLE, `` ).trim()
                return raw ? raw.slice( 0, 64 ) : null
            } catch {
                return null
            }
        } )()

        const cpu = cpu_percent !== null || cores !== null || load_avg !== null
            ? { percent: cpu_percent, cores, load_avg }
            : null

        if( !cpu && !memory && !disk ) return null

        return {
            hostname: host_name,
            sampled_at: new Date( now() ).toISOString(),
            cpu,
            memory,
            swap,
            disk,
        }

    }

}
