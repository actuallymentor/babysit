import { spawn } from 'child_process'
import { readFileSync } from 'fs'
import { join } from 'path'
import { createInterface } from 'readline'

import { log } from '../utils/log.js'
import { web_bridge_paths } from '../web_bridge/paths.js'
import { publish_host_file } from '../web_bridge/publish.js'

/**
 * Runs `babysit __disk-map` when the web asks and publishes what it finds as
 * `state/host/disk_map.json`: `{ measuring, measured_at, checked_at, error, disks }`.
 * A first measurement shows up piece by piece; a later one keeps the old map until it is done.
 */

const MAX_MEASURE_MS = 30 * 60_000

const run_lines = ( argv, on_line, { signal } ) => new Promise( ( resolve, reject ) => {
    // Threads go first: the walk gets the disk and the processor when nobody else wants them
    const child = spawn( `nice`, [ `-n`, `19`, ...argv ], { stdio: [ `ignore`, `pipe`, `ignore` ], signal, killSignal: `SIGKILL` } )
    createInterface( { input: child.stdout } ).on( `line`, on_line ).on( `close`, resolve )
    child.on( `error`, reject )
} )

// The map a previous dispatcher left; one it never finished is worth nothing
const published_map = bridge_dir => {
    try {
        const { measured_at, disks } = JSON.parse( readFileSync( join( web_bridge_paths( bridge_dir ).host, `disk_map.json` ), `utf8` ) )
        return measured_at ? { measured_at, disks } : null
    } catch {
        return null
    }
}

/**
 * @param {Object} options
 * @param {string} options.bridge_dir - Bridge root
 * @param {string[]} options.argv - The command that measures
 * @returns {{ start: Function, close: Function }} `start()` resolves when the measurement is over; asking during one joins it
 */
export const create_disk_map = ( { bridge_dir, argv, run = run_lines, publish = publish_host_file, now = Date.now, max_ms = MAX_MEASURE_MS } ) => {

    let running = null
    const stopping = new AbortController()

    const measure = async () => {

        const kept = published_map( bridge_dir )
        let last = null
        const put = body => publish( `disk_map`, { measured_at: null, disks: [], ...kept, error: null, checked_at: new Date( now() ).toISOString(), ...body }, { directory: bridge_dir, now } )

        try {
            put( { measuring: true } )
            await run( argv, line => {
                last = JSON.parse( line )
                // `checked_at` moves along either way, so the web can tell a stopped one
                if( last.disks && !last.done ) put( { measuring: true, ...!kept && { disks: last.disks } } )
            }, { signal: AbortSignal.any( [ stopping.signal, AbortSignal.timeout( max_ms ) ] ) } )
            if( !last?.done ) throw new Error( last?.error || `The measurement stopped early` )
            put( { measuring: false, measured_at: new Date( now() ).toISOString(), disks: last.disks } )
        } catch ( error ) {
            if( stopping.signal.aborted ) return
            const reason = error.name === `AbortError` ? `It took longer than ${ Math.round( max_ms / 60_000 ) } minutes` : error.message
            log.warn( `Disk not measured: ${ reason }` )
            put( { measuring: false, error: reason, ...!kept && last?.disks && { disks: last.disks } } )
        }

    }

    return {
        start: () => running ||= measure()
            .catch( error => log.warn( `Disk map not published: ${ error.message }` ) )
            .finally( () => running = null ),
        close: () => stopping.abort(),
    }

}
