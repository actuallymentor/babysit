import { readFileSync } from 'fs'
import { cpus as os_cpus, freemem as os_freemem, homedir, hostname as os_hostname, loadavg as os_loadavg, totalmem as os_totalmem } from 'os'

import { filesystem_of, tilde } from '../disk.js'
import { read_disk_health } from '../disk_health.js'
import { BABYSIT_DIR, CLONES_DIR } from '../utils/paths.js'

const clamp_percent = ratio => Math.min( 100, Math.max( 0, Math.round( ratio * 100 ) ) )
const round_tenth = value => Math.round( value * 10 ) / 10

/**
 * Parse the aggregate `cpu` line of Linux `/proc/stat`.
 * Counts `idle + iowait` as idle ticks (matching `psutil`/`mpstat`) so slow
 * disk I/O does not masquerade as 100% CPU while `load_avg` still surfaces it.
 * @param {string} text - Contents of `/proc/stat`
 * @returns {{ idle: number, total: number }|null}
 */
export const parse_proc_stat = text => {

    if( typeof text !== `string` ) return null
    const line = text.split( `\n` ).find( row => /^cpu\s+/.test( row ) )
    if( !line ) return null

    const fields = line.trim().split( /\s+/ ).slice( 1 ).map( Number )
    if( fields.length < 4 || fields.some( value => !Number.isFinite( value ) || value < 0 ) ) return null

    const idle = fields[ 3 ] + ( fields[ 4 ] || 0 )
    const total = fields.reduce( ( sum, value ) => sum + value, 0 )
    return total > 0 ? { idle, total } : null

}

/**
 * Aggregate CPU ticks from Node's `os.cpus()` (cross-platform fallback for macOS).
 * @param {Array<{ times?: Object }>} cpu_list - Result of `os.cpus()`
 * @returns {{ idle: number, total: number }|null}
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

    return total > 0 ? { idle, total } : null

}

/**
 * Compute whole-host CPU usage percentage between two tick snapshots.
 * @param {{ idle: number, total: number }|null} previous - Earlier snapshot
 * @param {{ idle: number, total: number }|null} current - Newer snapshot
 * @returns {number|null} Integer 0–100, or null when no positive delta exists
 */
export const cpu_percent_between = ( previous, current ) => {

    if( !previous || !current ) return null
    const total_delta = current.total - previous.total
    const idle_delta = current.idle - previous.idle
    if( total_delta <= 0 ) return null

    return clamp_percent( ( total_delta - Math.max( 0, idle_delta ) ) / total_delta )

}

/**
 * Parse Linux `/proc/meminfo` into memory and swap totals. Prefers
 * `MemAvailable` so reclaimable page cache is not reported as RAM pressure.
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
    if( !Number.isFinite( total_bytes ) || total_bytes <= 0 ) return null

    const available_bytes = Number.isFinite( values.MemAvailable )
        ? values.MemAvailable
        : ( values.MemFree ?? 0 ) + ( values.Buffers ?? 0 ) + ( values.Cached ?? 0 )
    const used_bytes = Math.max( 0, Math.min( total_bytes, total_bytes - available_bytes ) )

    const swap_total = values.SwapTotal
    const swap = Number.isFinite( swap_total ) && swap_total > 0 && Number.isFinite( values.SwapFree )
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
 * Create a lightweight whole-host metrics sampler for the web dispatcher.
 * Reads `/proc/stat`, `/proc/meminfo`, `os.loadavg()`, and `statfs` with
 * cross-platform fallbacks so Linux and macOS both stay fast and shell-free.
 * @param {Object} [seams] - Injectable OS/filesystem seams for tests
 * @returns {Function} `() => Object|null` Host system snapshot
 */
export const create_system_sampler = ( {
    read_file = path => readFileSync( path, `utf8` ),
    cpus = os_cpus,
    totalmem = os_totalmem,
    freemem = os_freemem,
    loadavg = os_loadavg,
    hostname = os_hostname,
    filesystem = filesystem_of,
    disk_health = read_disk_health,
    disk_paths = [ CLONES_DIR, BABYSIT_DIR, homedir() ],
    format_path = tilde,
    now = Date.now,
} = {} ) => {

    const read_cpu_ticks = () => {
        try {
            const parsed = parse_proc_stat( read_file( `/proc/stat` ) )
            if( parsed ) return parsed
        } catch { /* Non-Linux or unreadable procfs: fall back to os.cpus() */ }
        try {
            return cpu_ticks_from_os( cpus() )
        } catch {
            return null
        }
    }

    const read_memory_and_swap = () => {
        try {
            const parsed = parse_proc_meminfo( read_file( `/proc/meminfo` ) )
            if( parsed ) return parsed
        } catch { /* Fall back to Node's os.totalmem / os.freemem */ }
        try {
            const total_bytes = totalmem()
            const free_bytes = freemem()
            if( !Number.isFinite( total_bytes ) || total_bytes <= 0 ) return { memory: null, swap: null }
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
            if( !fs_info || !( fs_info.total_bytes > 0 ) ) continue
            const used_bytes = Math.max( 0, Math.min( fs_info.total_bytes, fs_info.total_bytes - fs_info.free_bytes ) )
            const health = ( () => {
                try {
                    return disk_health() || {}
                } catch {
                    return {}
                }
            } )()
            return {
                path: format_path( candidate ),
                used_bytes,
                total_bytes: fs_info.total_bytes,
                free_bytes: Math.max( 0, fs_info.free_bytes ),
                percent: clamp_percent( used_bytes / fs_info.total_bytes ),
                ...Number.isFinite( health.clones_bytes ) ? { clones_bytes: health.clones_bytes } : {},
                ...Number.isFinite( health.build_cache_bytes ) ? { build_cache_bytes: health.build_cache_bytes } : {},
            }
        }
        return null
    }

    // Seed CPU baseline at creation so the first publish tick already has a delta
    let previous_cpu = read_cpu_ticks()

    return () => {

        const current_cpu = read_cpu_ticks()
        const cpu_percent = cpu_percent_between( previous_cpu, current_cpu )
        if( current_cpu ) previous_cpu = current_cpu

        const cores = ( () => {
            try {
                return cpus()?.length || null
            } catch {
                return null
            }
        } )()

        const load_avg = ( () => {
            try {
                const raw = loadavg()
                return Array.isArray( raw ) && raw.length >= 3 && raw.every( Number.isFinite )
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
                const raw = String( hostname() || `` ).trim()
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
