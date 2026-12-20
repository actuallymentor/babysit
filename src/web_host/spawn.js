import { spawn } from 'child_process'
import { closeSync, existsSync, mkdirSync, openSync } from 'fs'
import { dirname } from 'path'

import { run } from '../utils/exec.js'

/**
 * Children that must outlive the dispatcher (GOTCHA 133). A web launch starts
 * a tmux server, a monitor and a container; inside the dispatcher's service
 * cgroup a `systemctl --user restart babysit-web` would kill them all.
 *
 *   systemd  every child runs in its own transient scope (`systemd-run --user
 *            --scope --collect`), and the unit also says KillMode=process
 *   launchd  the agent plist sets AbandonProcessGroup
 *   neither  plain detached spawn (own process group, output to a file)
 *
 * Output goes to a log file, never a pipe: a pipe would hand the child EPIPE
 * the moment the dispatcher restarts, mid-launch.
 */

export const SCOPE_PREFIX = [ `systemd-run`, `--user`, `--scope`, `--collect`, `--quiet`, `--` ]

// Who asked for a lifecycle op (`admin` or `u_…`): set on every `__web-op` child.
// The op takes it out of its environment at once (take_web_user) and hands it to
// the launch explicitly, so the tmux server and monitor it starts never inherit it
export const WEB_USER_ENV = `BABYSIT_WEB_USER`

/**
 * Whether children can get their own systemd scope here.
 * @param {Object} [options]
 * @param {string} [options.platform=process.platform] - Platform seam
 * @param {Function} [options.exists=existsSync] - File probe seam
 * @param {Function} [options.execute=run] - Command runner seam
 * @returns {Promise<boolean>}
 */
export const detect_scope = async ( { platform = process.platform, exists = existsSync, execute = run } = {} ) => {

    if( platform !== `linux` || !exists( `/run/systemd/system` ) ) return false

    try {
        await execute( SCOPE_PREFIX[0], [ ...SCOPE_PREFIX.slice( 1 ), `true` ], {}, 10_000 )
        return true
    } catch {
        return false
    }

}

/**
 * Wrap argv so the child lands in its own scope when available.
 * @param {string[]} argv - Absolute command and arguments
 * @param {boolean} scope - From detect_scope
 * @returns {string[]}
 */
export const owned_argv = ( argv, scope ) => scope ? [ ...SCOPE_PREFIX, ...argv ] : argv

/**
 * Spawn an owned child with its output appended to a private log file.
 * @param {string[]} argv - Command and arguments (no shell, ever)
 * @param {Object} options
 * @param {boolean} options.scope - Use a systemd scope
 * @param {string} options.log_path - Output file
 * @param {Object} [options.env] - Extra environment on top of ours (BABYSIT_WEB_USER)
 * @param {Function} [options.spawn_fn=spawn] - Spawn seam
 * @returns {Promise<number|null>} Exit code (null when killed or not started)
 */
export const spawn_owned = ( argv, { scope, log_path, env = {}, spawn_fn = spawn } ) => new Promise( resolve => {

    mkdirSync( dirname( log_path ), { recursive: true, mode: 0o700 } )
    const [ command, ...args ] = owned_argv( argv, scope )
    const descriptor = openSync( log_path, `a`, 0o600 )

    try {
        const child = spawn_fn( command, args, { detached: true, stdio: [ `ignore`, descriptor, descriptor ], env: { ...process.env, ...env } } )
        child.on( `error`, () => resolve( null ) )
        child.on( `exit`, code => resolve( code ) )
        child.unref?.()
    } catch {
        resolve( null )
    } finally {
        closeSync( descriptor )
    }

} )
