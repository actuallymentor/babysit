import { spawn } from 'child_process'
import { basename, dirname } from 'path'

import { docker_command_prefix } from '../docker/run.js'
import { create_tar_extractor } from './tar_reader.js'

const COPY_TIMEOUT_MS = 45_000
const MAX_STDERR = 4_096

/**
 * Stream a path out of a session container into a tree writer.
 *
 * `tar` runs inside the container as the agent's user (`node`), not through
 * `docker cp`: the daemon's copy reads as root, which would let an agent
 * publish (and then have its page fetch) files it cannot read itself.
 * GNU tar keeps symlinks as links (refused by the reader); hard links are
 * stored as plain files. The stream is parsed as it arrives, caps abort the
 * child at once, and the whole copy is bounded in time.
 *
 * @param {Object} options
 * @param {string} options.container_id - Session container
 * @param {string} options.path - Absolute path inside the container
 * @param {Object} options.writer - From create_tree_writer
 * @param {Function} [options.spawn_fn=spawn] - Process seam (tests)
 * @param {number} [options.timeout_ms=45000]
 * @returns {Promise<'file'|'dir'>} What the path was
 */
export const copy_from_container = ( { container_id, path, writer, spawn_fn = spawn, timeout_ms = COPY_TIMEOUT_MS } ) => new Promise( ( resolve, reject ) => {

    const name = basename( path )
    const [ command, ...prefix ] = docker_command_prefix()
    let extractor
    try {
        extractor = create_tar_extractor( { root_name: name, writer } )
    } catch ( error ) {
        reject( error )
        return
    }

    const child = spawn_fn( command, [
        ...prefix, `exec`, `--user`, `node`, container_id,
        `tar`, `--hard-dereference`, `-C`, dirname( path ), `-cf`, `-`, `--`, name,
    ], { stdio: [ `ignore`, `pipe`, `pipe` ] } )

    let failure = null
    let stderr = ``
    const fail = error => {
        if( failure ) return
        failure = error
        // Close the half-written file now, not when the monitor exits
        extractor.abort()
        child.kill( `SIGKILL` )
    }
    const timer = setTimeout( () => fail( new Error( `Copying took longer than ${ Math.round( timeout_ms / 1_000 ) }s; publish something smaller` ) ), timeout_ms )

    child.stdout.on( `data`, chunk => {
        if( failure ) return
        try {
            extractor.write( chunk )
        } catch ( error ) {
            fail( error )
        }
    } )
    child.stderr.on( `data`, chunk => {
        stderr = ( stderr + chunk ).slice( 0, MAX_STDERR )
    } )
    // A spawn failure may never emit `close`
    child.on( `error`, error => {
        fail( error )
        clearTimeout( timer )
        reject( failure )
    } )
    child.on( `close`, code => {
        clearTimeout( timer )
        if( failure ) return reject( failure )
        if( code !== 0 ) {
            extractor.abort()
            const reason = stderr.split( `\n` ).map( line => line.trim() ).find( line => line && !/^tar: Exiting/.test( line ) )
            return reject( new Error( `Could not read ${ path }${ reason ? `: ${ reason.replace( /^tar: /, `` ) }` : ` (exit ${ code })` }` ) )
        }
        try {
            resolve( extractor.end() )
        } catch ( error ) {
            reject( error )
        }
    } )

} )
