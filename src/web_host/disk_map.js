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

// How often the document says it is still being worked on, also while Docker keeps the child waiting
const HEARTBEAT_MS = 10_000

const run_lines = ( argv, on_line, { signal } ) => new Promise( ( resolve, reject ) => {

    // Threads go first: the walk gets the processor when nobody else wants it.
    // A group of its own, so stopping it also stops the `du` and `docker` it started
    const child = spawn( `nice`, [ `-n`, `19`, ...argv ], { stdio: [ `ignore`, `pipe`, `ignore` ], detached: true } )
    const stop = reason => {
        try {
            process.kill( -child.pid, `SIGKILL` )
        } catch {
            // Already gone
        }
        reject( reason )
    }
    const on_abort = () => stop( signal.reason )
    signal.addEventListener( `abort`, on_abort, { once: true } )
    // Once it is over its number can be somebody else's: never kill by it again
    child.on( `close`, () => signal.removeEventListener( `abort`, on_abort ) )

    // A full disk refuses the map right here, in an event nobody else would catch
    createInterface( { input: child.stdout } ).on( `line`, line => {
        try {
            on_line( line )
        } catch ( error ) {
            stop( error )
        }
    } ).on( `close`, resolve )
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

        // `checked_at` moves along, so the web can tell one that stopped
        const put_progress = () => put( { measuring: true, ...!kept && last?.disks && { disks: last.disks } } )
        const heartbeat = setInterval( () => {
            try {
                put_progress()
            } catch ( error ) {
                log.debug( `Disk map progress not published: ${ error.message }` )
            }
        }, HEARTBEAT_MS )

        try {
            put_progress()
            await run( argv, line => {
                // Debug logging writes there too
                if( !line.startsWith( `{` ) ) return
                const message = JSON.parse( line )
                if( message.error ) throw new Error( message.error )
                last = message
                if( !last.done ) put_progress()
            }, { signal: AbortSignal.any( [ stopping.signal, AbortSignal.timeout( max_ms ) ] ) } )
            if( !last?.done ) throw new Error( `The measurement stopped early` )
            put( { measuring: false, measured_at: new Date( now() ).toISOString(), disks: last.disks } )
        } catch ( error ) {
            if( stopping.signal.aborted ) return
            const reason = error.name === `TimeoutError` ? `It took longer than ${ Math.round( max_ms / 60_000 ) } minutes` : error.message
            log.warn( `Disk not measured: ${ reason }` )
            put( { measuring: false, error: reason, ...!kept && last?.disks && { disks: last.disks } } )
        } finally {
            clearInterval( heartbeat )
        }

    }

    return {
        start: () => running ||= measure()
            .catch( error => log.warn( `Disk map not published: ${ error.message }` ) )
            .finally( () => running = null ),
        close: () => stopping.abort(),
    }

}
