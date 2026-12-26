import { readFileSync, rmSync } from 'fs'
import { basename, dirname, isAbsolute, resolve } from 'path'

import { restart_modes, restart_refusal } from '../cli/launcher.js'
import { host_conflicts } from '../modes/host.js'
import { parse_args } from '../cli/parse.js'
import { cmd_start } from '../cli/start.js'
import { cmd_fork } from '../cli/fork.js'
import { get_agent } from '../agents/index.js'
import { close_session, cmd_recover } from '../cli/recover.js'
import { cmd_restart } from '../cli/restart.js'
import { cmd_resume } from '../cli/resume.js'
import { cmd_freeze } from '../cli/freeze.js'
import { take_web_user } from '../cli/launch_owner.js'
import { inspect_docker_container_state, stop_docker_container } from '../docker/file_transport.js'
import { session_original_workspace, update_session } from '../sessions/store.js'
import { archive_thread, unarchive_thread } from '../threads/archive.js'
import { session_probe } from '../threads/close_check.js'
import { thread_id_of } from '../threads/identity.js'
import { append_journal, update_thread_meta } from '../threads/journal.js'
import { without_files } from '../threads/named_files.js'
import { ASKS_DIR, THREADS_DIR } from '../utils/paths.js'
import { write_atomic_json } from '../web_bridge/files.js'
import { log } from '../utils/log.js'
import { WEB_BRIDGE_DIR } from '../web_bridge/paths.js'
import {
    AGENTS,
    EFFORTS,
    IDENTIFIER,
    LAUNCH_SETTING,
    LAUNCH_SWITCHES,
} from '../web_bridge/protocol.js'
import { authorize_workspace, read_web_roots } from './authorize.js'
import { stored_launch_options } from './stored_launch.js'
import { drop_snooze } from './prefs.js'
import { prefs_path_for } from '../users/files.js'
import { owner_of } from '../users/store.js'
import { assert_live_launch, is_attaching, load_exact, with_fenced_launch } from './fence.js'
import { arrival_doubt, files_doubt } from './close_when_safe.js'

/**
 * `babysit __web-op <json>`: one lifecycle operation, run by the dispatcher as
 * an owned child (its own systemd scope where available). The dispatcher has
 * already validated, authorized and fenced the request; this side re-checks
 * the fence under the session's lifecycle lock right before acting, runs the
 * normal CLI code paths non-interactively, and writes its outcome to
 * `op.result` (a host-only file) so a dispatcher restart loses nothing.
 *
 *   launch   { workspace, agent, mode, yolo, clone, loop, docker, name?, account?, dns?, model?, effort?, config_path?, babysit_id }
 *   fork     { parent_id, parent_epoch, babysit_id, message_path?, agent, mode, clone, yolo?, loop?, docker?, name?, account?, dns?, model?, effort? }
 *   close    { babysit_id, epoch }
 *   close_when_safe { babysit_id, epoch }              close, if it is still marked and nothing would be lost
 *   archive  { babysit_id, epoch, thread_id }          close + keep (clone, transcript, queue)
 *   restart  { babysit_id, epoch, force?, account?, continue?, options? }   (`account` requests land here)
 *   freeze   { babysit_id, epoch, unfreeze? }
 *   resume   { babysit_id }                              latest launch of a dormant thread
 *   recover  { babysit_id }
 *   dismiss  { babysit_id }                              closes an interrupted launch so it is never recovered
 */

export const OP_KINDS = [ `launch`, `fork`, `close`, `close_when_safe`, `archive`, `restart`, `freeze`, `resume`, `recover`, `dismiss` ]

// The child already holds the lifecycle lock when it calls close_session
const held = () => () => {}

const CLOSE_SETTLE_MS = 20_000
const LIVE_CONTAINER = new Set( [ `running`, `paused`, `restarting` ] )

/**
 * Whether a close whose `docker stop` reported failure (its 30 s cleanup limit
 * on a loaded host) closed the session anyway: the record says a person closed
 * it and the container is gone or no longer running within a short wait.
 * @param {string} babysit_id - Launch
 * @param {Object} [seams] - `{ load, inspect, wait_ms, poll_ms }`
 * @returns {Promise<boolean>}
 */
export const closed_anyway = async ( babysit_id, { load = load_exact, inspect = inspect_docker_container_state, wait_ms = CLOSE_SETTLE_MS, poll_ms = 1_000 } = {} ) => {
    const session = load( babysit_id )
    if( session?.expected_open !== false || ![ `user`, `restart` ].includes( session.close_reason ) ) return false
    const deadline = Date.now() + wait_ms
    for( ;; ) {
        const state = await inspect( session.container_id || session.container_name ).catch( () => `unknown` )
        if( state === null || !LIVE_CONTAINER.has( String( state ).trim() ) && state !== `unknown` ) return true
        if( Date.now() >= deadline ) return false
        await new Promise( resolve => setTimeout( resolve, poll_ms ) )
    }
}

/**
 * Babysit argv for a web launch; parsed by the normal CLI parser.
 * @param {Object} op - Launch op
 * @returns {string[]}
 */
export const launch_argv = op => [
    op.agent,
    ...op.mode === `sandbox` ? [ `--sandbox` ] : op.mode === `mudbox` ? [ `--mudbox` ] : [],
    ...LAUNCH_SWITCHES.filter( flag => op[ flag ] ).map( flag => `--${ flag.replaceAll( `_`, `-` ) }` ),
    ...( op.ports || [] ).map( port => `--port=${ port }` ),
    // An empty list is meaningful: pass every ~/.babysitrc variable
    ...Array.isArray( op.env_exclude ) ? [ `--env-exclude=${ op.env_exclude.join( `,` ) }` ] : [],
    // An empty list is meaningful too: no named mounts (a restart turning them all off)
    ...Array.isArray( op.mounts ) ? [ `--mounts=${ op.mounts.join( `,` ) }` ] : [],
    ...typeof op.log === `string` ? [ `--log=${ op.log }` ] : [],
    ...op.name ? [ `--name=${ op.name }` ] : [],
    ...op.account ? [ `--account=${ op.account }` ] : [],
    ...op.dns ? [ `--dns=${ op.dns }` ] : [],
    ...op.config_path ? [ `--config=${ op.config_path }` ] : [],
]

/**
 * Restart modes for a web restart sheet: the session as it runs, with the
 * picked options on top, parsed like a menu choice so the CLI path is shared.
 * @param {Object} session - Stored session
 * @param {Object} options - Validated restart options (mode, switches, ports, env_exclude, mounts, dns)
 * @returns {Object} Modes for cmd_resume
 */
export const restart_options_modes = ( session, options ) => {

    // No mounts: unless the sheet sends them, resume resolves the stored ones (requested_mounts)
    const stored = stored_launch_options( session )
    delete stored.mounts
    const host_runtime = Boolean( stored.host )
    const base = {
        agent: session.agent,
        ...stored,
        // No env_exclude: unless the sheet sends one, resume resolves the stored list
        // plus groups added since launch (a new default-off key stays out)
        // Host runtime takes no DNS preset (the record may still carry the default)
        ...session.dns && !host_runtime && { dns: session.dns },
        ...session.name && { name: session.name },
        ...typeof session.launch_spec?.log === `string` && { log: session.launch_spec.log },
    }
    const merged = { ...base, ...options }

    // Refused before the close, so a bad pick never leaves the session down
    // The launch's own host check, run here because there it would come after the close
    const conflicts = host_runtime ? host_conflicts( merged ) : []
    if( conflicts.length ) throw new Error( `A host-runtime session cannot take ${ conflicts.join( `, ` ) }` )
    if( host_runtime && merged.ignore_host_agents_md ) throw new Error( `A host-runtime session runs in your real home; host AGENTS.md cannot be hidden` )

    // Clone and runtime are fixed: restart_modes keeps the stored ones
    const { flags } = parse_args( launch_argv( { ...merged, clone: false } ) )
    const refusal = restart_refusal( session, flags )
    if( refusal ) throw new Error( refusal )
    return restart_modes( session, flags )

}

/**
 * Babysit argv for a web fork: `babysit fork <id> <agent> [flags]`. Switches
 * are explicit both ways, or the parent's would carry over.
 * @param {Object} op - Fork op
 * @returns {string[]}
 */
export const fork_argv = op => [
    `fork`, op.parent_id, op.agent,
    `--${ op.mode || `regular` }`,
    ...[ `yolo`, `loop`, `docker` ].filter( flag => op[ flag ] !== undefined ).map( flag => op[ flag ] ? `--${ flag }` : `--no-${ flag }` ),
    ...op.clone ? [ `--clone` ] : [],
    ...op.name ? [ `--name=${ op.name }` ] : [],
    ...op.account ? [ `--account=${ op.account }` ] : [],
    ...op.dns ? [ `--dns=${ op.dns }` ] : [],
    // Never asks: the default filesystem, and the parent keeps running
    `--yes`,
]

/**
 * Agent arguments for a web launch or fork's model and effort, through the
 * agent's own flags. Set as passthrough directly: the CLI parser would mistake
 * Codex's `-c` for a Babysit flag. Re-validates inputs as defense in depth.
 * @param {Object} op - Launch or fork op
 * @returns {string[]}
 */
export const agent_launch_args = op => {
    if( !AGENTS.includes( op.agent ) ) throw new Error( `Unsupported agent: ${ op.agent }` )
    if( op.model !== undefined && ( typeof op.model !== `string` || !LAUNCH_SETTING.test( op.model ) ) ) throw new Error( `Invalid model` )
    if( op.effort !== undefined && !( EFFORTS[ op.agent ] || [] ).includes( op.effort ) ) throw new Error( `Unsupported effort for ${ op.agent }` )
    const { flags } = get_agent( op.agent )
    return [
        ...op.model ? flags.model( op.model ) : [],
        ...op.effort && flags.effort ? flags.effort( op.effort ) : [],
    ]
}

export const fork_agent_args = agent_launch_args

/**
 * Run one operation.
 * @param {Object} op - See the table above
 * @param {Object} [seams] - CLI entry points and readers, for tests
 * @returns {Promise<{ message: string, ref?: Object }>}
 */
export const run_web_op = async ( op, {
    start = cmd_start,
    fork = cmd_fork,
    close = close_session,
    restart = cmd_restart,
    resume = cmd_resume,
    freeze = cmd_freeze,
    recover = cmd_recover,
    load = load_exact,
    roots = () => read_web_roots().roots,
    chdir = directory => process.chdir( directory ),
    bridge_dir = WEB_BRIDGE_DIR,
    fence = {},
    settled = closed_anyway,
    stop_container = stop_docker_container,
    update = update_session,
    threads_root = THREADS_DIR,
    asks_root = ASKS_DIR,
    probe_of = session_probe,
    now = Date.now,
    forget_snooze = drop_snooze,
    // Who asked (take_web_user): a fresh launch is theirs. Every other op keeps its record's owner
    web_user = `admin`,
} = {} ) => {

    const fenced = fn => with_fenced_launch( op, fn, { bridge_dir, ...fence } )
    // Only a slow `docker stop` is forgiven, and only once the container is
    // verifiably down: the close then carries on with its remaining steps
    // (tmux kill, credential reconcile), whose errors still fail the receipt
    const stop = async container => {
        try {
            return await stop_container( container )
        } catch ( error ) {
            if( await settled( op.babysit_id ) ) return true
            throw error
        }
    }
    // A restart passes its options (`reason`), a plain close none
    const fenced_close = ( _session, options = {} ) => fenced( session => close( session, options, { lock: held, stop } ) )

    switch ( op.kind ) {

    case `launch`: {
        // Defense in depth: the dispatcher authorized this path a moment ago
        const workspace = authorize_workspace( op.workspace, { roots: roots() } )
        chdir( workspace )
        const cmd = parse_args( launch_argv( op ) )
        const passthrough = [ ...cmd.passthrough, ...agent_launch_args( op ) ]
        const session = await start( { ...cmd, passthrough, detached: true, batch: true, babysit_id: op.babysit_id, web_user, flags: { ...cmd.flags, yes: true } } )
        const babysit_id = session?.babysit_id || op.babysit_id
        return { message: `Started ${ op.name || op.agent }`, ref: { babysit_id, thread_id: session?.thread_id || babysit_id } }
    }

    case `fork`: {
        // The person's first words, from the dispatcher's host-only file: read and
        // removed before anything can refuse, so a refused fork leaves nothing behind.
        // Only ever a `<request>.message.txt` next to this op's own result
        let message = null
        if( op.message_path ) {
            const own = typeof op.result === `string` && op.result.endsWith( `.result.json` )
                && resolve( op.message_path ) === resolve( dirname( op.result ), basename( op.result ).replace( /\.result\.json$/, `.message.txt` ) )
            if( !isAbsolute( op.message_path ) || !own ) throw new Error( `Invalid message path` )
            try {
                message = readFileSync( op.message_path, `utf8` )
            } finally {
                rmSync( op.message_path, { force: true } )
            }
        }

        // The parent must still be the live launch the web saw, in an allowed root.
        // No lock: a fork reads the parent, and its lifecycle may go on meanwhile
        const parent = assert_live_launch( { babysit_id: op.parent_id, epoch: op.parent_epoch }, { bridge_dir, ...fence } )
        authorize_workspace( session_original_workspace( parent ), { roots: roots() } )

        // exact_parent: the launch fenced above, never an alias or its successor
        const cmd = parse_args( fork_argv( op ) )
        const session = await fork( { ...cmd, passthrough: fork_agent_args( op ), babysit_id: op.babysit_id, batch: true, exact_parent: true, ...message && { message } }, {
            input: { isTTY: false },
        } )
        if( !session ) throw new Error( `The fork did not start` )
        // An unnamed fork (its parent had no name) titles from the person's words, never the
        // transcript (native forks open on the parent's turns). Only once it really started
        if( message && !session.name ) update_thread_meta( session.thread_id || session.babysit_id, { first_message: without_files( message ) }, { root: threads_root } )
        return { message: `Forked into ${ session.name || op.name || session.babysit_id }`, ref: { babysit_id: session.babysit_id, thread_id: session.thread_id || session.babysit_id } }
    }

    case `close`: {
        await fenced_close()
        return { message: `Closed; it will not be recovered`, ref: { babysit_id: op.babysit_id } }
    }

    case `close_when_safe`: {
        // Any doubt leaves it open and marked; the dispatcher looks again later
        const wait = reason => ( { message: `Still open: ${ reason }`, ref: { babysit_id: op.babysit_id } } )
        const doubt = await files_doubt( assert_live_launch( op, { bridge_dir, ...fence } ), probe_of )
        if( doubt ) return wait( doubt )

        return fenced( async session => {
            const { babysit_id } = session

            // Claim the mark and the close in one write: a "Keep open" lands before it, or is told it's too late
            const claimed = update( babysit_id, record => record.close_when_safe && record.expected_open !== false
                ? { close_when_safe: false, expected_open: false, close_reason: `user`, closed_at: new Date( now() ).toISOString() }
                : null )
            if( !claimed ) return wait( `no longer asked to close` )
            // Only our own claim: an agent that exited meanwhile stays exited
            const reopen = close_when_safe => update( babysit_id, record => record.close_reason === `user` ? { close_when_safe, expected_open: true, close_reason: null, closed_at: null } : null )

            // Claimed first, looked second: from here the monitor refuses input, so nothing slips in between
            let arrived = `could not look for new work`
            try {
                arrived = arrival_doubt( claimed, { epoch: op.epoch, bridge_dir, threads_root, asks_root, now } )
            } finally {
                if( arrived ) reopen( true )
            }
            if( arrived ) return wait( arrived )

            // Nobody watches this receipt-less op: the thread's own history says what happened
            const note = text => {
                try {
                    append_journal( thread_id_of( session ), [ { kind: `event`, text, meta: { type: `close`, babysit_id } } ], { root: threads_root } )
                } catch ( error ) {
                    log.debug( `Could not note the close of ${ babysit_id }: ${ error.message }` )
                }
            }
            let stopped = false
            const stop_and_tell = async container => {
                await stop( container )
                stopped = true
            }
            try {
                note( `Safe to close: closing as you asked` )
                await close( session, {}, { lock: held, stop: stop_and_tell } )
            } catch ( error ) {
                // Still running: open again, unmarked, or the web could neither close nor restart it.
                // Stopped and only the cleanup failed: closed is the truth, recovery must not revive it
                if( !stopped ) reopen( false )
                note( `Closing when safe failed: ${ error.message }`.slice( 0, 300 ) )
                throw error
            }
            return { message: `Closed; nothing was left to lose`, ref: { babysit_id: op.babysit_id } }
        } )
    }

    case `archive`: {
        if( op.thread_id !== undefined && !IDENTIFIER.test( String( op.thread_id ) ) ) throw new Error( `Invalid thread id` )
        await fenced( async session => {
            // Marks first: a close that dies half-way still leaves the clone
            // protected (prune skips archived families) and the queue paused
            const thread_id = op.thread_id || session.thread_id || session.babysit_id
            try {
                update( session.babysit_id, { archived_at: new Date( now() ).toISOString() } )
                archive_thread( thread_id, { root: threads_root, now } )
                await close( session, {}, { lock: held, stop } )
            } catch ( error ) {
                // Still running: an archive mark and a paused queue would hide it from every view
                unarchive_thread( thread_id, { root: threads_root } )
                update( session.babysit_id, { archived_at: null } )
                throw error
            }
            // Only once it really is archived; a prefs hiccup never fails the archive.
            // The reminder lives in the thread owner's prefs, not the admin's
            try {
                forget_snooze( thread_id, { path: prefs_path_for( owner_of( session ) ) } )
            } catch {
                // A prefs hiccup leaves a stale reminder at worst
            }
        } )
        return { message: `Archived; wake it from the archive`, ref: { babysit_id: op.babysit_id, thread_id: op.thread_id } }
    }

    case `restart`: {
        const session = assert_live_launch( op, { bridge_dir, ...fence } )
        const lines = []
        await restart( {
            session_id: op.babysit_id,
            session_ids: [ op.babysit_id ],
            flags: { force: Boolean( op.force ), detach: true, batch: true, account: op.account || false, continue_prompt: Boolean( op.continue ), no_continue: !op.continue, web_user },
        }, {
            // The exact launch the web saw; never a successor found by alias
            select: async () => session,
            // The restart sheet's picks replace the stored switches; none keeps them
            choose: () => op.options ? { modes: restart_options_modes( session, op.options ) } : undefined,
            ask: async () => false,
            // The fence is re-checked under the lock right before the close
            close: ( target, options ) => {
                // And a message may have come in since the dispatcher looked
                if( !op.force && is_attaching( op.babysit_id, { bridge_dir } ) ) throw new Error( `Files are still being attached; try again when they are in` )
                return fenced_close( target, options )
            },
            print: line => lines.push( line ),
        } )
        return { message: lines.at( -1 ) || `Restarted`, ref: { babysit_id: op.babysit_id } }
    }

    case `freeze`: {
        const verb = op.unfreeze ? `unfreeze` : `freeze`
        await fenced( () => {} )
        const lines = []
        const code = await freeze( { verb, session_ids: [ op.babysit_id ] }, { print: line => lines.push( line ) } )
        if( code ) throw new Error( lines.at( -1 ) || `Could not ${ verb }` )
        return { message: lines.at( -1 ) || `${ verb === `freeze` ? `Froze` : `Unfroze` }`, ref: { babysit_id: op.babysit_id } }
    }

    case `resume`: {
        if( !load_exact( op.babysit_id ) ) throw new Error( `Session not found` )
        await resume( { verb: `resume`, agent: null, session_id: op.babysit_id, flags: {}, passthrough: [], detached: true, batch: true }, {
            // A web resume never attaches; a live session means nothing to resume
            open_session: async () => {
                throw new Error( `Session is already running` )
            },
        } )
        return { message: `Resumed`, ref: { babysit_id: op.babysit_id } }
    }

    case `recover`: {
        const [ result ] = await recover( { session_id: op.babysit_id, flags: {} } ) || []
        if( !result ) throw new Error( `Nothing to recover` )
        if( result.status === `blocked` ) throw new Error( result.reason || `Recovery is blocked` )
        return { message: `Recovery: ${ result.status }`, ref: { babysit_id: result.recovered_id || op.babysit_id } }
    }

    case `dismiss`: {
        // Same as a person's close: marked closed first, leftover container stopped
        const session = load( op.babysit_id )
        if( !session ) throw new Error( `Session not found` )
        await close( session, {}, { stop } )
        return { message: `Dismissed; it will not be recovered`, ref: { babysit_id: op.babysit_id } }
    }

    default:
        throw new Error( `Unknown web operation: ${ op.kind }` )

    }

}

const first_line = error => String( error?.message || error || `Failed` ).split( `\n` )[0].slice( 0, 500 )

/**
 * Hidden entry point: `babysit __web-op <json>`.
 * @param {string[]} args - argv after the verb
 * @param {Object} [seams] - Forwarded to run_web_op
 * @returns {Promise<number>} Exit code
 */
export const cmd_web_op = async ( args, seams = {} ) => {

    let op
    try {
        op = JSON.parse( args[0] )
    } catch {
        throw new Error( `Internal: __web-op needs a JSON operation` )
    }
    if( !OP_KINDS.includes( op?.kind ) || typeof op.result !== `string` || !isAbsolute( op.result ) || !op.result.endsWith( `.json` ) ) {
        throw new Error( `Internal: invalid __web-op operation` )
    }

    // Read once and removed from the environment: nothing this op starts may inherit it
    const web_user = take_web_user()

    try {
        const { message, ref } = await run_web_op( op, { web_user, ...seams } )
        write_atomic_json( op.result, { status: `done`, message, ...ref ? { ref } : {} } )
        return 0
    } catch ( error ) {
        write_atomic_json( op.result, { status: `failed`, message: first_line( error ) } )
        console.error( error?.stack || error )
        return 1
    }

}
