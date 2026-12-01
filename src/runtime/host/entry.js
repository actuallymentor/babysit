import { spawn } from 'child_process'
import { randomBytes } from 'crypto'
import { existsSync, readFileSync, rmSync } from 'fs'
import { constants } from 'os'
import { basename, isAbsolute, join } from 'path'

import { get_boot_id, get_process_group, get_process_identity } from '../../utils/process_identity.js'
import { self_command } from '../../utils/run_babysit.js'
import { assert_private_dir, read_private_file, write_private_file } from './private_fs.js'
import { next_groups } from './groups.js'

// The tmux pane process of a host session: `babysit __host-entry <abs sessions/<id>>`.
// JS port of entrypoint.sh's supervised tail. src/index.js dispatches here
// before ~/.babysitrc or BABYSIT_HOME load, so the tmux server's (stale)
// environment chooses nothing: everything comes from launch.json.
// Imports stay at fs/child_process/path plus dependency-free helpers; the
// Codex supervisor (effort/launch.mjs, pure ESM) loads only for Codex.

const load_supervisor = async () => ( await import( '../../docker/assets/effort/launch.mjs' ) ).launch

// tmux 3.6 (systemd user manager) spawns each pane in its own transient scope;
// a scopeless pane (boot recovery's system tmux) re-execs into babysit's own
const scope_pattern = uid => new RegExp( `/user@${ uid }\\.service/.*/((?:tmux-spawn-[0-9a-f-]+|babysit-host-[\\w.-]+)\\.scope)$` )

// Set on the re-exec'd entry: it never re-execs again, whatever its cgroup says
export const SCOPED_ENV = `BABYSIT_HOST_SCOPE`

export const NO_SCOPE_WARNING = `babysit: no systemd user scope for this session; detached processes may survive close\r\n`

/**
 * The pane's systemd scope from /proc/self/cgroup, or null off systemd.
 * @param {string} cgroup - /proc/<pid>/cgroup content
 * @param {number} [uid] - Owning user
 * @returns {string|null} Scope unit name
 */
export const parse_scope = ( cgroup = ``, uid = process.getuid() ) => {
    const line = cgroup.split( `\n` ).find( entry => entry.startsWith( `0::` ) )
    return line?.slice( 3 ).match( scope_pattern( uid ) )?.[ 1 ] || null
}

const read_scope = () => {
    try {
        return parse_scope( readFileSync( `/proc/self/cgroup`, `utf8` ) )
    } catch {
        return null
    }
}

/**
 * The user's runtime dir when its systemd user manager listens there (lingering
 * or logged in), so `systemd-run --user` works. The pane env may lack
 * XDG_RUNTIME_DIR (boot recovery runs from a system unit): the uid path stands in.
 * @param {Object} [options]
 * @param {Object} [options.env] - Environment
 * @param {number} [options.uid] - Owning user
 * @param {Function} [options.exists] - existsSync seam
 * @returns {string|null} Runtime dir holding the `bus` socket
 */
export const user_manager_dir = ( { env = process.env, uid = process.getuid(), exists = existsSync } = {} ) =>
    [ env.XDG_RUNTIME_DIR, `/run/user/${ uid }` ].filter( dir => dir && isAbsolute( dir ) ).find( dir => exists( join( dir, `bus` ) ) ) || null

// `env` pointed at the user manager listening in `runtime_dir`
const bus_env = ( env, runtime_dir ) => runtime_dir
    ? { ...env, XDG_RUNTIME_DIR: runtime_dir, DBUS_SESSION_BUS_ADDRESS: `unix:path=${ join( runtime_dir, `bus` ) }` }
    : env

/**
 * The environment that reaches the user manager: `env` plus XDG_RUNTIME_DIR
 * and DBUS_SESSION_BUS_ADDRESS from user_manager_dir. A boot-recovered monitor
 * lacks both, and `systemctl --user` then fails. Unchanged without a manager.
 * @param {Object} [options] - user_manager_dir options (`env`, `uid`, `exists`)
 * @returns {Object} Environment
 */
export const user_manager_env = ( options = {} ) => bus_env( options.env || process.env, user_manager_dir( options ) )

// A valid session dir whose launch spec nobody has consumed yet
const launch_pending = session_dir => {
    try {
        assert_private_dir( session_dir )
        return existsSync( join( session_dir, `launch.json` ) )
    } catch {
        return false
    }
}

const finished = child => new Promise( done => {
    child.once( `error`, error => done( { code: 127, error } ) )
    child.once( `exit`, ( code, signal ) => done( { code: code ?? 128 + ( constants.signals[ signal ] || 15 ) } ) )
} )

/**
 * Re-run this entry under its own `systemd-run --user --scope`, so teardown
 * can stop everything the session spawned. A scope execs in place: same pid,
 * process group and tty, so the agent stays in the pane's foreground group.
 * This process only waits: tmux's hangup reaches the whole group directly.
 * @param {string} session_dir - Absolute sessions/<id>/
 * @param {Object} options
 * @param {string} options.runtime_dir - From user_manager_dir
 * @param {Function} options.spawn_fn - spawn seam
 * @returns {Promise<{ code: number }>} The scoped entry's exit
 */
const run_in_scope = ( session_dir, { runtime_dir, spawn_fn } ) => {

    const unit = `babysit-host-${ basename( session_dir ).replace( /[^\w.-]/g, `_` ) }-${ randomBytes( 3 ).toString( `hex` ) }`
    const child = spawn_fn( `systemd-run`, [ `--user`, `--scope`, `--quiet`, `--collect`, `--unit`, unit, `--`, ...self_command(), `__host-entry`, session_dir ], {
        stdio: `inherit`,
        env: { ...bus_env( process.env, runtime_dir ), [ SCOPED_ENV ]: unit },
    } )

    // Teardown signals the scoped entry; a stray TERM here is passed on
    process.on( `SIGHUP`, () => {} )
    process.on( `SIGINT`, () => {} )
    process.on( `SIGTERM`, () => {
        try {
            child.kill( `SIGTERM` )
        } catch { /* Already gone */ }
    } )

    return finished( child )

}

/**
 * Read and consume launch.json: private dir, no links, then deleted so the
 * token-bearing snapshot never outlives the start.
 * @param {string} session_dir - Absolute sessions/<id>/
 * @returns {Object} Launch spec
 */
export const consume_launch = session_dir => {

    if( !isAbsolute( session_dir || `` ) ) throw new Error( `__host-entry needs the absolute session directory` )
    assert_private_dir( session_dir )
    const path = join( session_dir, `launch.json` )
    const content = read_private_file( path )
    if( content === null ) throw new Error( `Host launch spec is missing (already started?): ${ path }` )
    rmSync( path, { force: true } )

    const launch = JSON.parse( content )
    if( launch?.version !== 1 || !Array.isArray( launch.command ) || !launch.python || !launch.helper ) throw new Error( `Invalid host launch spec` )
    return launch

}

/**
 * Claude: capture.py execs the agent as our child. Not detached: only the
 * pane's foreground process group may read the tty (SIGTTIN otherwise), and
 * Node has no tcsetpgrp. The agent pid is the capture root pid.
 * Hangup/terminate reach us from tmux or teardown; the agent gets the same.
 */
const run_captured = ( { launch, helper, finished, record, interrupt } ) => {

    const agent = helper( `launch`, launch.agent, ...launch.command )
    const agent_done = finished( agent )
    if( agent.pid ) record( { agent_pid: agent.pid } )

    for( const signal of [ `SIGHUP`, `SIGTERM` ] ) process.on( signal, () => {
        interrupt()
        try {
            agent.kill( signal )
        } catch { /* Already gone */ }
    } )

    return agent_done

}

/**
 * Codex: the effort supervisor in-process, daemon-free, bearer-authenticated.
 * owned.json exists before anything spawns, then gains each detached group
 * (app-server, completion helpers) as the supervisor reports it. Hangup and
 * terminate only mark the exit interrupted: launch() stops its own children.
 * The cwd is already the workspace: the pane command cds there first.
 */
const run_supervised = async ( { launch, env, owned, record, load_launch, interrupt } ) => {

    record( { groups: [] } )
    for( const signal of [ `SIGHUP`, `SIGTERM` ] ) process.on( signal, interrupt )

    try {
        const supervise = await load_launch()
        const code = await supervise( [ launch.python, launch.helper, `launch`, `codex`, ...launch.command ], {
            env,
            no_daemon: true,
            ws_auth: { token: randomBytes( 32 ).toString( `hex` ) },
            // Best effort: a failed write must not take the supervisor down (the scope still covers it)
            on_spawn: spawned => {
                try {
                    record( { groups: next_groups( owned.groups, spawned ) } )
                } catch { /* owned.json keeps the previous groups */ }
            },
        } )
        return { code }
    } catch ( error ) {
        return { code: 1, error }
    }

}

/**
 * Run the agent under the capture helper in this pane, then persist its exit
 * and print the sentinel the monitor waits for (entrypoint.sh contract).
 *
 * Claude: capture.py execs the agent as a child of this entry. Codex: the
 * effort supervisor runs in-process (no node on hosts), owns the app-server
 * and the TUI, and reports every detached group it starts; those land in
 * owned.json for teardown.
 *
 * Without a pane scope (boot recovery's system tmux) the entry first re-execs
 * itself under `systemd-run --user --scope` when the user manager is
 * reachable, once (SCOPED_ENV); otherwise teardown falls back to the process
 * group and the pane says so.
 *
 * @param {string} session_dir - Absolute sessions/<id>/
 * @param {Object} [seams] - `spawn_fn`, `load_launch`, `write`, `exit`, `find_scope`, `manager_dir` and `scoped` for tests
 * @returns {Promise<number>} Agent exit status
 */
export const host_entry = async ( session_dir, {
    spawn_fn = spawn,
    load_launch = load_supervisor,
    write = text => process.stdout.write( text ),
    exit = code => process.exit( code ),
    find_scope = read_scope,
    manager_dir = user_manager_dir,
    scoped = Boolean( process.env[ SCOPED_ENV ] ),
} = {} ) => {

    // A hung-up pane must not crash the receipt or sentinel writes
    process.stdout.on?.( `error`, () => {} )

    // Scopeless pane: one re-exec under a user scope. An unconsumed launch.json
    // afterwards means the scoped entry never ran: carry on here, unscoped
    const scope = find_scope()
    const runtime_dir = !scope && !scoped && launch_pending( session_dir ) && manager_dir()
    if( runtime_dir ) {
        const { code } = await run_in_scope( session_dir, { runtime_dir, spawn_fn } )
        if( !launch_pending( session_dir ) ) return exit( code )
    }
    if( !scope ) write( NO_SCOPE_WARNING )

    let launch
    try {
        launch = consume_launch( session_dir )
    } catch ( error ) {
        write( `babysit: ${ error.message }\r\n` )
        return exit( 1 )
    }

    // Snapshot only, plus the pane's terminal type
    const env = {
        ...launch.env,
        TERM: process.env.TERM || `xterm-256color`,
        ...process.env.COLORTERM && { COLORTERM: process.env.COLORTERM },
    }
    const helper = ( ...args ) => spawn_fn( launch.python, [ launch.helper, ...args ], { stdio: `inherit`, env, cwd: launch.cwd } )

    // Ownership record for teardown: the scope outlives us; the pgid only
    // counts while this entry (its leader) is verifiably alive
    const owned = {
        version: 1,
        entry_pid: process.pid,
        pgid: get_process_group(),
        start_time: get_process_identity(),
        boot_id: get_boot_id(),
        scope,
    }
    const record = extra => {
        Object.assign( owned, extra )
        write_private_file( join( session_dir, `owned.json` ), JSON.stringify( owned ) )
    }

    // A raw-mode TUI never produces SIGINT from the tty: survive stray ones
    let interrupted = 0
    process.on( `SIGINT`, () => {} )

    const run = launch.agent === `codex` ? run_supervised : run_captured
    const { code: status, error } = await run( { launch, env, helper, finished, owned, record, load_launch, interrupt: () => interrupted = 1 } )
    if( error ) write( `babysit: could not start ${ launch.agent }: ${ error.message }\r\n` )

    // Durable receipt and the live `exit` event, before the sentinel
    const receipt = await finished( helper( `exit`, launch.agent, String( status ), String( interrupted ) ) )
    if( receipt.code !== 0 ) write( `Could not persist native session exit receipt\r\n` )

    // A signal-handling CLI's zero is not a user closure
    const marker = interrupted && status === 0 ? 143 : status
    write( `\r\n__BABYSIT_AGENT_EXIT__:${ launch.env.BABYSIT_EXIT_SENTINEL }:${ marker }\r\n` )
    return exit( status )

}
