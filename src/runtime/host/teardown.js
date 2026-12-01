import { existsSync, lstatSync, readdirSync, rmSync } from 'fs'
import { join } from 'path'

import { run } from '../../utils/exec.js'
import { log } from '../../utils/log.js'
import { get_boot_id, get_process_identity } from '../../utils/process_identity.js'
import { load_session } from '../../sessions/store.js'
import { lock_owner_is_stale } from '../../sessions/lock.js'
import { is_monitor_alive } from '../../cli/monitor_process.js'
import { read_private_file } from './private_fs.js'
import { group_is_ours } from './groups.js'
import { HOST_ROOTS, assert_host_id, capture_dir, control_dir, host_run_dir, host_session_dir } from './layout.js'

// Host teardown: what a stopped container gives Docker for free.
// 1. TERM the entry's process group, unless the leader pid was reused, and
//    every detached group the entry recorded (Codex app-server, helpers)
// 2. after a grace period, stop the pane's systemd scope. It kills setsid'd and
//    detached escapees too. Recorded in owned.json and stopped whenever still
//    active, independent of the entry (already dead at a normal exit)
// 3. KILL whatever of the groups survived
// Without a scope (tmux outside a systemd user manager) only the recorded
// groups are reachable; processes that left them may survive.

const SCOPE_NAME = /^tmux-spawn-[0-9a-f-]+\.scope$/
const SYSTEMCTL_TIMEOUT_MS = 10_000

// What a host session dir may hold; anything else is not ours to sweep
const HOST_FILES = new Set( [ `launch.json`, `account.env`, `owned.json`, `receipts`, `initial_prompt.txt` ] )
const SECRETS = [ `launch.json`, `account.env` ]

// write_private_file's temporaries (`<name>.<pid>.tmp`): a crash mid-write strands a secret
const is_temporary = name => name.endsWith( `.tmp` )

/** The secrets a session dir still holds, temporaries included. */
const secret_paths = session_dir => {
    let names = []
    try {
        names = readdirSync( session_dir ).filter( is_temporary )
    } catch {
        // No dir, no temporaries
    }
    return [ ...SECRETS, ...names ].map( name => join( session_dir, name ) )
}

const wait = ms => new Promise( resolve => setTimeout( resolve, ms ) )

/**
 * The launch's ownership record (written by the entry), or null.
 * @param {string} id - Babysit session id
 * @param {Object} [roots] - Layout roots
 * @returns {Object|null}
 */
export const read_owned = ( id, roots = HOST_ROOTS ) => {
    try {
        const owned = JSON.parse( read_private_file( join( host_session_dir( id, roots ), `owned.json` ), { max_bytes: 16_384 } ) )
        return owned?.version === 1 ? owned : null
    } catch {
        return null
    }
}

/**
 * Whether the recorded entry still runs: same boot, same pid start time.
 * @param {Object|null} owned - From read_owned
 * @param {Object} [seams] - Identity readers
 * @returns {boolean}
 */
export const host_entry_alive = ( owned, { boot_id = get_boot_id, identity = get_process_identity } = {} ) => {
    if( !Number.isSafeInteger( owned?.entry_pid ) || owned.entry_pid <= 1 || !owned.start_time ) return false
    if( owned.boot_id && owned.boot_id !== boot_id() ) return false
    return identity( owned.entry_pid ) === owned.start_time
}

/** Whether a user scope is still active (`systemctl --user is-active`). */
const scope_active = async ( scope, run_command ) => {
    try {
        return ( await run_command( `systemctl`, [ `--user`, `is-active`, scope ], {}, SYSTEMCTL_TIMEOUT_MS ) ).trim() === `active`
    } catch {
        return false
    }
}

/**
 * Stop everything a host launch started. Safe to repeat; never throws.
 * @param {Object} session - Stored record (`babysit_id`)
 * @param {Object} [options]
 * @param {number} [options.grace_ms=5000] - TERM → scope stop/KILL grace
 * @param {Object} [seams] - `run_command`, `kill`, `alive`, `boot_id`, `identity`, `read`, `sleep` for tests
 * @returns {Promise<{ signalled: boolean, scope: string|null, scope_stopped: boolean }>}
 */
export const stop_host_session = async ( session, { grace_ms = 5_000 } = {}, {
    run_command = run,
    kill = ( pid, signal ) => process.kill( pid, signal ),
    alive = host_entry_alive,
    boot_id = get_boot_id,
    identity = get_process_identity,
    read = read_owned,
    sleep = wait,
} = {} ) => {

    const result = { signalled: false, scope: null, scope_stopped: false }
    const owned = read( session.babysit_id )
    if( !owned ) return result

    // A group leader's group outlives it: signal the group unless its pid was
    // reused. A non-leader entry is signalled alone, only while verifiably alive.
    // Recorded detached groups follow the same leader rule.
    const ids = { boot_id, identity }
    const leader = owned.pgid === owned.entry_pid
    const entry_target = leader
        ? { ours: () => group_is_ours( { pgid: owned.pgid, leader_pid: owned.entry_pid, start_time: owned.start_time }, owned.boot_id, ids ), pid: -owned.pgid }
        : { ours: () => alive( owned ), pid: owned.entry_pid }
    const groups = ( Array.isArray( owned.groups ) ? owned.groups : [] )
        .filter( group => group?.pgid !== owned.pgid )
        .map( group => ( { ours: () => group_is_ours( group, owned.boot_id, ids ), pid: -group.pgid } ) )
    const targets = [ entry_target, ...groups ]

    // Whether any target took the signal
    const send = ( target, name ) => {
        if( !target.ours() ) return false
        try {
            kill( target.pid, name )
            return true
        } catch {
            // ESRCH: nothing of the group is left
            return false
        }
    }
    const signal = name => targets.map( target => send( target, name ) ).some( Boolean )

    result.signalled = signal( `SIGTERM` )
    for( let waited = 0; result.signalled && waited < grace_ms && signal( 0 ); waited += 100 ) await sleep( 100 )

    // Scope names are per-spawn UUIDs: safe to stop without a live entry
    const scope = SCOPE_NAME.test( owned.scope || `` ) ? owned.scope : null
    result.scope = scope
    if( scope && await scope_active( scope, run_command ) ) {
        try {
            await run_command( `systemctl`, [ `--user`, `stop`, scope ], {}, SYSTEMCTL_TIMEOUT_MS )
            result.scope_stopped = true
        } catch ( error ) {
            log.warn( `Could not stop ${ scope } for ${ session.babysit_id }: ${ error.message }` )
        }
    }

    if( signal( `SIGKILL` ) ) result.signalled = true
    if( !scope && result.signalled ) log.warn( `Host session ${ session.babysit_id } has no systemd scope: processes that left its process group may survive.` )
    return result

}

/** Remove a path; never throws. */
const remove = path => {
    try {
        rmSync( path, { recursive: true, force: true } )
    } catch ( error ) {
        log.debug( `Could not remove ${ path }: ${ error.message }` )
    }
}

/**
 * Remove a launch's credentials: launch.json (if the entry never consumed
 * it), account.env and any stranded `*.tmp`. owned.json, receipts/ and an undelivered
 * initial_prompt.txt stay for recovery and the clean-exit check.
 * @param {string} id - Babysit session id
 * @param {Object} [roots] - Layout roots
 */
export const remove_host_secrets = ( id, roots = HOST_ROOTS ) => {
    secret_paths( host_session_dir( id, roots ) ).forEach( remove )
}

/** The live /tmp dirs a record names, when they are ours to remove. */
const live_dirs = session => [ capture_dir( session?.completion_capture?.launch_id ), control_dir( session?.control_id ) ]
    .filter( path => {
        try {
            const status = lstatSync( path )
            return status.isDirectory() && status.uid === process.getuid()
        } catch {
            return false
        }
    } )

/**
 * Session-end cleanup, after the final reads: secrets, the run dir and the
 * /tmp capture/control dirs. Recovery evidence stays.
 * @param {Object} session - Stored record
 * @param {Object} [roots] - Layout roots
 */
export const cleanup_host_launch = ( session, roots = HOST_ROOTS ) => {
    remove_host_secrets( session.babysit_id, roots )
    remove( host_run_dir( session.babysit_id, roots ) )
    live_dirs( session ).forEach( remove )
}

/**
 * A user's close: nothing of the launch stays.
 * @param {Object} session - Stored record
 * @param {Object} [roots] - Layout roots
 */
export const remove_host_session = ( session, roots = HOST_ROOTS ) => {
    cleanup_host_launch( session, roots )
    remove( host_session_dir( session.babysit_id, roots ) )
}

/** A launcher still preparing, or a monitor still supervising. */
const owner_alive_default = session => Boolean( session.status === `preparing` && session.launch_owner && !lock_owner_is_stale( session.launch_owner ) )
    || is_monitor_alive( session.monitor_pid, session.monitor_token, { boot_id: session.boot_id } )

/** Child dir names that can be host session ids (skips `.locks` and friends). */
const id_dirs = path => {
    try {
        return readdirSync( path, { withFileTypes: true } )
            .filter( entry => entry.isDirectory() )
            .map( entry => entry.name )
            .filter( name => {
                try {
                    return assert_host_id( name )
                } catch {
                    return false
                }
            } )
    } catch {
        return []
    }
}

/** Whether a record-less dir holds nothing but host session files. */
const only_host_files = path => {
    try {
        return readdirSync( path ).every( name => HOST_FILES.has( name ) || is_temporary( name ) )
    } catch {
        return true
    }
}

/**
 * Crash sweep. A host launch whose launcher, monitor and entry are all gone
 * loses its secrets, run dir and /tmp dirs, whatever its status (crashed
 * `preparing` and `active` records included). Record-less dirs go entirely.
 * Before any file goes, its recorded groups and scope are stopped: a crashed
 * entry or monitor can leave a detached app-server or helper running.
 * @param {Object} [options]
 * @param {Function} [options.load] - Record loader by id
 * @param {Function} [options.owner_alive] - Launcher/monitor liveness of a record
 * @param {Function} [options.entry_alive] - Entry liveness of a record
 * @param {Object} [options.roots] - Layout roots
 * @param {Function} [options.stop] - stop_host_session seam
 * @returns {Promise<string[]>} Ids that were cleaned
 */
export const sweep_stale_host_sessions = async ( {
    load = load_session,
    owner_alive = owner_alive_default,
    entry_alive = null,
    roots = HOST_ROOTS,
    stop = stop_host_session,
} = {} ) => {

    const entry_running = entry_alive || ( session => host_entry_alive( read_owned( session.babysit_id, roots ) ) )
    const ids = [ ...new Set( [ ...id_dirs( roots.sessions ), ...id_dirs( roots.run ) ] ) ]
    const cleaned = []
    const stop_owned = id => stop( { babysit_id: id }, { grace_ms: 2_000 }, { read: owned_id => read_owned( owned_id, roots ) } )

    for( const id of ids ) {
        try {
            const session = load( id )
            const session_dir = host_session_dir( id, roots )
            if( session && session.runtime !== `host` ) continue
            if( session && ( owner_alive( session ) || entry_running( session ) ) ) continue

            if( !session ) {
                if( !only_host_files( session_dir ) ) continue
                await stop_owned( id )
                remove( session_dir )
                remove( host_run_dir( id, roots ) )
            } else {
                const leftovers = secret_paths( session_dir ).some( path => existsSync( path ) )
                    || existsSync( host_run_dir( id, roots ) )
                    || live_dirs( session ).length > 0
                if( !leftovers ) continue
                await stop_owned( id )
                cleanup_host_launch( session, roots )
            }
            cleaned.push( id )
        } catch ( error ) {
            log.debug( `Host sweep skipped ${ id }: ${ error.message }` )
        }
    }

    return cleaned

}
