import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'

import { redact_git_output } from '../clone.js'
import { BABYSIT_DIR } from '../utils/paths.js'
import { log } from '../utils/log.js'

/**
 * What the last `babysit update` did, step by step, for the web's Update button.
 * A file, not a pipe: the update restarts the dispatcher and the web container
 * halfway, and whoever comes back up reads on from here.
 */

export const UPDATE_STATUS_PATH = join( BABYSIT_DIR, `update-status.json` )

/** The steps of an update, in order. */
export const UPDATE_STEPS = [
    { id: `babysit`, label: `Babysit` },
    { id: `agents_repo`, label: `~/.agents` },
    { id: `image`, label: `Docker image` },
    { id: `web`, label: `Babysit web` },
    { id: `clis`, label: `Agent CLIs` },
]

// A pid gets reused some day: no update runs this long (same limit as its lock)
const MAX_RUN_MS = 2 * 60 * 60_000
const MAX_DETAIL_LENGTH = 300

/**
 * Whether a process still runs.
 * @param {number} pid - Process id
 * @returns {boolean}
 */
export const process_alive = pid => {
    try {
        process.kill( pid, 0 )
        return true
    } catch ( error ) {
        return error.code === `EPERM`
    }
}

// The marks every update line carries: ✓ done, → skipped, ✗ failed
const MARK = /[✓→✗]\s*/

const outcome_of = lines => {

    const marked = lines.filter( line => MARK.test( line ) )
    const failed = marked.filter( line => line.includes( `✗` ) )
    const state = failed.length ? `failed` : marked.some( line => line.includes( `✓` ) ) ? `done` : `skipped`

    // A failure speaks for itself; otherwise everything that happened
    const detail = ( failed.length ? failed : marked ).map( line => line.replace( MARK, `` ).trim() ).join( ` · ` )
    return { state, detail: redact_git_output( detail ).slice( 0, MAX_DETAIL_LENGTH ) }

}

/**
 * Print an update's lines and keep its status file.
 * @param {Object} [options]
 * @param {string} [options.path] - Status file
 * @param {Function} [options.now] - () => epoch ms
 * @returns {{ say: Function, step: Function, finish: Function }} `step( id, run )` returns what `run` returned
 */
export const create_update_report = ( { path = UPDATE_STATUS_PATH, now = Date.now } = {} ) => {

    const status = {
        pid: process.pid,
        started_at: now(),
        finished_at: null,
        steps: UPDATE_STEPS.map( step => ( { ...step, state: `waiting`, detail: `` } ) ),
    }
    let lines = []

    // Renamed into place, so a reader never sees half a file. Only a report: the update goes on without it
    const save = () => {
        try {
            mkdirSync( dirname( path ), { recursive: true } )
            writeFileSync( `${ path }.tmp`, JSON.stringify( status ), { mode: 0o600 } )
            renameSync( `${ path }.tmp`, path )
        } catch ( error ) {
            log.debug( `Update status not saved: ${ error.message }` )
        }
    }

    save()

    return {

        say( line ) {
            console.log( line )
            // A failed command brings its whole stderr: what failed is on the first line, why on the last
            const said = String( line ).trim().split( `\n` ).map( part => part.trim() ).filter( Boolean )
            lines.push( said.length > 1 ? `${ said[0] } … ${ said.at( -1 ) }` : said[0] || `` )
        },

        async step( id, run ) {
            const step = status.steps.find( entry => entry.id === id )
            lines = []
            step.state = `running`
            save()
            try {
                const result = await run()
                Object.assign( step, outcome_of( lines ) )
                return result
            } catch ( error ) {
                Object.assign( step, outcome_of( [ `✗ ${ error.message.split( `\n` )[0] }` ] ) )
                throw error
            } finally {
                save()
            }
        },

        finish() {
            status.finished_at = now()
            save()
        },

    }

}

/**
 * The last update's status, or null when there never was one.
 * @param {Object} [options]
 * @param {string} [options.path] - Status file
 * @param {Function} [options.now] - () => epoch ms
 * @param {Function} [options.alive] - (pid) => whether that process still runs
 * @returns {{ state: string, started_at: number, finished_at: number|null, steps: Object[] }|null}
 *   `state`: running, done, or stopped (it died halfway)
 */
export const read_update_status = ( { path = UPDATE_STATUS_PATH, now = Date.now, alive = process_alive } = {} ) => {

    try {
        const { pid, started_at, finished_at, steps } = JSON.parse( readFileSync( path, `utf8` ) )
        const running = alive( pid ) && now() - started_at < MAX_RUN_MS
        const state = finished_at ? `done` : running ? `running` : `stopped`
        // It died during this step
        const cut_short = step => state === `stopped` && step.state === `running` ? { ...step, state: `failed`, detail: `stopped during this step` } : step
        return { state, started_at, finished_at, steps: steps.map( cut_short ) }
    } catch {
        return null
    }

}

/**
 * Start an update for the web, and wait until it is under way.
 * @param {Object} options
 * @param {Function} options.launch - Starts `babysit update`; resolves its exit code
 * @param {Function} [options.read] - Status reader
 * @param {number} [options.wait_ms=20000] - Give up after
 * @returns {Promise<string>} What to tell the person; throws when it did not start
 */
export const begin_update = async ( { launch, read = read_update_status, wait_ms = 20_000 } ) => {

    const before = read()
    if( before?.state === `running` ) return `Already updating`

    let exited = false
    launch().then( () => exited = true, () => exited = true )

    const deadline = Date.now() + wait_ms
    while( Date.now() < deadline ) {
        const at = read()?.started_at
        if( at && at !== before?.started_at ) return `Updating…`
        if( exited ) break
        await new Promise( resolve => setTimeout( resolve, 200 ) )
    }

    // Another update took the lock a moment earlier: its status is there by now
    if( exited ) {
        await new Promise( resolve => setTimeout( resolve, 1_000 ) )
        if( read()?.state === `running` ) return `Already updating`
    }

    throw new Error( `The update did not start; see ~/.babysit/auto-update.log on the host` )

}
