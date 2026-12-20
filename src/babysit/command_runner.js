import { spawn } from 'child_process'

import { docker_command_prefix } from '../docker/run.js'
import { is_host_session, session_workspace } from '../sessions/store.js'

/**
 * Where a `config.commands` entry runs.
 *
 *   ~/.babysitrc.yaml command (you wrote it)   → host, as before
 *   repo babysit.yaml or --config command      → inside the session container
 *   --host session                             → host, in the session folder (no isolation by design)
 *
 * A repo's babysit.yaml is agent-writable, so its commands must never reach a
 * host shell. They were always meant for the container.
 */

/**
 * Run a shell command and settle on its exit. Never blocks the event loop.
 * @param {string} file - Executable
 * @param {string[]} args - Arguments
 * @param {Object} [options] - spawn options
 * @param {Function} [spawn_fn=spawn] - Spawn seam
 * @returns {Promise<void>} Rejects with `exit N` on a non-zero status
 */
const settle = ( file, args, options = {}, spawn_fn = spawn ) => new Promise( ( resolve, reject ) => {

    // Output lands in the monitor log, as it always has
    const child = spawn_fn( file, args, { stdio: [ `ignore`, `inherit`, `inherit` ], ...options } )

    child.on( `close`, code => code === 0 ? resolve() : reject( new Error( `exit ${ code }` ) ) )
    child.on( `error`, reject )

} )

/**
 * The argv that runs a repo command inside a session's container.
 * @param {string} container - Container id or name
 * @param {string} command - Shell command string
 * @param {string[]} [prefix=docker_command_prefix()] - `docker` plus context flags
 * @returns {string[]} Full argv, docker first
 */
export const container_command_argv = ( container, command, prefix = docker_command_prefix() ) =>
    [ ...prefix, `exec`, `--user`, `node`, `--workdir`, `/workspace`, container, `sh`, `-c`, command ]

/**
 * Build the runner a monitor uses for named commands.
 * @param {Object|Function} session - Stored session record, or a getter for the latest one (the container id can change)
 * @param {Object} [seams]
 * @param {Function} [seams.spawn_fn=spawn] - Spawn seam
 * @param {Function} [seams.prefix_fn=docker_command_prefix] - Docker argv prefix seam
 * @returns {Function} ( command, { origin } ) => Promise<void>
 */
export const create_command_runner = ( session_source = {}, { spawn_fn = spawn, prefix_fn = docker_command_prefix } = {} ) => ( command, { origin = `workspace` } = {} ) => {

    const session = ( typeof session_source === `function` ? session_source() : session_source ) || {}

    // Your own global commands keep their host behaviour (notifiers, `say`, curl to a LAN box)
    if( origin === `global` ) return settle( command, [], { shell: true }, spawn_fn )

    // A host session already runs the agent on the host: same place, its own folder
    if( is_host_session( session ) ) return settle( command, [], { shell: true, cwd: session_workspace( session ) || undefined }, spawn_fn )

    if( !session.container_id ) return Promise.reject( new Error( `no container to run it in` ) )

    const [ docker, ...args ] = container_command_argv( session.container_id, command, prefix_fn() )
    return settle( docker, args, {}, spawn_fn )

}
