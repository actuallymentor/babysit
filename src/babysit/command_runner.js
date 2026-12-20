import { spawn } from 'child_process'
import { homedir } from 'os'

import { docker_command_prefix } from '../docker/run.js'
import { is_host_session, session_agent_cwd } from '../sessions/store.js'

/**
 * Where a `config.commands` entry runs.
 *
 *   ~/.babysitrc.yaml command (you wrote it)   → host, from your home folder
 *   repo babysit.yaml or --config command      → inside the session container
 *   --host session                             → host, where the agent works (no isolation by design)
 *
 * A repo's babysit.yaml is agent-writable, so its commands must never reach a
 * host shell. They were always meant for the container. A global command runs
 * from your home folder, never the workspace, so a repo-triggered `make notify`
 * can't pick up an agent-written Makefile.
 */

// Long enough for any notifier; a hung command must not hold the monitor's input lock forever
export const COMMAND_TIMEOUT_S = 300

// Inside the container the command sees what the agent sees: the agent process
// carries ~/.babysitrc variables (NOTIFY_URL…), so import its environment first.
// Same preamble as the watchdog judge (judge.js)
const AGENT_ENV = `agent=$(pgrep -o -u node)
if [ -n "$agent" ]; then
    while IFS= read -r -d '' variable; do export "$variable"; done < /proc/$agent/environ
fi
exec timeout -k 5 ${ COMMAND_TIMEOUT_S } sh -c "$1"`

/**
 * Run a command and settle on its exit. Never blocks the event loop.
 * @param {string} file - Executable
 * @param {string[]} args - Arguments
 * @param {Object} [options] - spawn options
 * @param {Function} [spawn_fn=spawn] - Spawn seam
 * @returns {Promise<void>} Rejects with `exit N`, `killed by SIG…` or `timed out`
 */
const settle = ( file, args, options = {}, spawn_fn = spawn ) => new Promise( ( resolve, reject ) => {

    // Output lands in the monitor log, as it always has
    const child = spawn_fn( file, args, { stdio: [ `ignore`, `inherit`, `inherit` ], ...options } )

    // Host commands get the same bound the container's `timeout` gives
    let timed_out = false
    const timer = setTimeout( () => {
        timed_out = true
        child.kill?.( `SIGKILL` )
    }, ( COMMAND_TIMEOUT_S + 10 ) * 1000 )
    timer.unref?.()

    child.on( `close`, ( code, signal ) => {
        clearTimeout( timer )
        if( code === 0 ) return resolve()
        // `timeout` exits 124 when it had to stop the command
        if( timed_out || code === 124 ) return reject( new Error( `timed out after ${ COMMAND_TIMEOUT_S }s` ) )
        reject( new Error( signal ? `killed by ${ signal }` : `exit ${ code }` ) )
    } )
    child.on( `error`, error => {
        clearTimeout( timer )
        reject( error )
    } )

} )

/**
 * The argv that runs a repo command inside a session's container.
 * @param {string} container - Container id or name
 * @param {string} command - Shell command string
 * @param {string[]} [prefix=docker_command_prefix()] - `docker` plus context flags
 * @returns {string[]} Full argv, docker first
 */
export const container_command_argv = ( container, command, prefix = docker_command_prefix() ) =>
    [ ...prefix, `exec`, `--user`, `node`, `--workdir`, `/workspace`, container, `bash`, `-c`, AGENT_ENV, `babysit-command`, command ]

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
    if( origin === `global` ) return settle( command, [], { shell: true, cwd: homedir() }, spawn_fn )

    // A host session already runs the agent on the host: run where the agent works
    // (its scratch folder in sandbox/mudbox, never the real project there)
    if( is_host_session( session ) ) return settle( command, [], { shell: true, cwd: session_agent_cwd( session ) || homedir() }, spawn_fn )

    if( !session.container_id ) return Promise.reject( new Error( `no container to run it in` ) )

    const [ docker, ...args ] = container_command_argv( session.container_id, command, prefix_fn() )
    return settle( docker, args, {}, spawn_fn )

}
