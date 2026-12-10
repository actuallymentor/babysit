import { existsSync, rmSync } from 'fs'
import { hostname } from 'os'
import { randomUUID } from 'crypto'
import { wait } from 'mentie'
import { TMUX_SOCKET } from '../utils/paths.js'
import { inspect_stored_sessions, is_host_session, load_session, session_workspace, update_session } from '../sessions/store.js'
import { acquire_session_lock, get_boot_id, lock_owner_is_stale } from '../sessions/lock.js'
import { docker_identity, permanent_recovery_blocker, recovery_candidates, select_recovery_sessions, session_lock_key, workspace_config_hash } from '../sessions/recovery.js'
import { verify_session_transcript, refresh_durable_identity, read_durable_exit } from '../sessions/transcript.js'
import { wait_for_continuation } from '../sessions/continuation.js'
import { list_sessions, get_session_pane, kill_session } from '../tmux/session.js'
import { inspect_docker_container_state, stop_docker_container } from '../docker/file_transport.js'
import { cmd_start, recover_clone_container, spawn_monitor_daemon } from './start.js'
import { exited_session_message, order_active_sessions } from './list.js'
import { merge_resume_flags } from './resume.js'
import { is_monitor_alive } from './monitor_process.js'
import { set_container_paused } from './freeze.js'
import { log } from '../utils/log.js'
import { container_python, host_python, ingest_source, live_roots } from '../threads/ingest.js'
import { host_entry_alive, host_identity, host_session_dir, read_owned, remove_host_session, session_host_roots, stop_host_session } from '../runtime/host/index.js'
import { carry_initial_prompt, initial_prompt_path } from '../sessions/initial_prompt.js'

// The last transcript read before a close stops the container: bounded, best effort
const FINAL_READ_MS = 15_000

/**
 * Journal what the agent wrote since the monitor's last read, while the
 * container still runs (after `docker stop` the monitor's own close read
 * finds "container is not running"). Cursors and source_id dedupe make a
 * concurrent monitor read harmless.
 * @param {Object} session - Live launch record
 * @returns {Promise<void>}
 */
const final_transcript_read = async session => {
    const host = is_host_session( session )
    if( !host && !session.container_id || !session.agent ) return
    let timer = null
    const deadline = new Promise( resolve => {
        timer = setTimeout( resolve, FINAL_READ_MS )
    } )
    try {
        await Promise.race( [
            ingest_source( {
                thread_id: session.thread_id || session.babysit_id,
                agent: session.agent,
                ident: session.agent_session_id || ``,
                roots: host ? session_host_roots( session ) : live_roots( session ),
                run_python: host ? host_python( { python: session.host_launch?.python } ) : container_python( session.container_id ),
                flush: true,
            } ),
            deadline,
        ] )
    } catch ( error ) {
        log.debug( `Final transcript read before close failed: ${ error.message }` )
    } finally {
        clearTimeout( timer )
    }
}

/** Explain why a durable launch cannot be automatically replayed. */
export const recovery_blocker = ( session, { replay = true, host_files = id => existsSync( host_session_dir( id ) ) } = {} ) => {

    const permanent = permanent_recovery_blocker( session )
    if( permanent ) return permanent
    if( !session.expected_open ) return `Intentionally closed`
    if( session.host !== hostname() ) return `Session belongs to another host`
    if( session.tmux_socket && session.tmux_socket !== TMUX_SOCKET ) return `Use the original BABYSIT_TMUX_SOCKET=${ session.tmux_socket }`
    if( !session_workspace( session ) || !existsSync( session_workspace( session ) ) ) return `Workspace is unavailable`
    if( !replay ) return null
    if( session.clone_path && session.original_pwd && !existsSync( session.original_pwd ) ) return `Original clone source is unavailable; use babysit resume explicitly`
    if( is_host_session( session ) ) {
        if( process.platform !== `linux` ) return `Host recovery is Linux-only`
        if( !host_files( session.babysit_id ) ) return `Host session files are missing`
    } else if( !/^sha256:[a-f0-9]{64}$/.test( session.image_id || `` ) ) return `Immutable launch image was not recorded`
    if( !session.agent_session_id || session.agent_session_id_source !== `structured` ) return `Exact native conversation identity was not captured`
    if( session.launch_spec?.unsupported ) return `Launch contains unsupported replay arguments; use babysit resume explicitly`
    if( !session.launch_spec || session.launch_spec.config_hash !== workspace_config_hash( session_workspace( session ), session.config_path || null ) ) return `Workspace configuration changed; use babysit resume explicitly`
    return null

}

const continuation_result = session => {

    if( [ `sent`, `skipped` ].includes( session?.continuation ) ) return null
    return session?.recovery_error || `Continuation ${ session?.continuation || `unavailable` }; inspect with babysit open (use --no-continue to acknowledge)`

}

const AUTH_ENVIRONMENT = [ `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `OPENCODE_CONFIG_DIR` ]

/** Scope credential cleanup and relaunch to the original host profile. */
export const use_launch_environment = session => {

    const saved = session.launch_spec?.environment
    if( !saved ) return () => {}

    const previous = Object.fromEntries( AUTH_ENVIRONMENT.map( key => [ key, process.env[ key ] ] ) )
    const apply = environment => AUTH_ENVIRONMENT.forEach( key => {
        if( environment[ key ] === undefined ) delete process.env[ key ]
        else process.env[ key ] = environment[ key ]
    } )
    apply( saved )
    return () => apply( previous )

}

/**
 * Fail unless this is the daemon that ran the launch. One that still holds the
 * launch's container is that daemon whatever ID was saved: container IDs are
 * unique, saved IDs can be wrong (a ~/.babysit copied between machines once
 * lent every launch the old machine's cached ID). The record is then repaired.
 */
const confirm_daemon = async ( session, owner, message, { inspect, update } ) => {

    if( owner.docker_id === session.docker_id ) return
    if( !owner.docker_id || !session.container_id || !await inspect( session.container_id ) ) throw new Error( message )

    // Dry-runs pass no update and leave the record as it was
    if( !update ) return
    log.info( `Session ${ session.babysit_id }: daemon ID ${ session.docker_id } → ${ owner.docker_id }, its container is here` )
    update( session.babysit_id, { docker_id: owner.docker_id } )
    session.docker_id = owner.docker_id

}

/** Recover one launch while holding the same workspace lock as manual start/resume. */
export const recover_session = async ( record, flags = {}, {
    load = load_session,
    update = update_session,
    lock = acquire_session_lock,
    sessions = list_sessions,
    pane = get_session_pane,
    inspect = inspect_docker_container_state,
    monitor_alive = is_monitor_alive,
    spawn_monitor = spawn_monitor_daemon,
    reconcile = recover_clone_container,
    verify = verify_session_transcript,
    durable_identity = refresh_durable_identity,
    durable_exit = read_durable_exit,
    identity = docker_identity,
    start = cmd_start,
    wait_continuation = wait_for_continuation,
    entry_alive = session => host_entry_alive( read_owned( session.babysit_id ) ),
    stop_host = stop_host_session,
    remove_host = remove_host_session,
    carry_prompt = carry_initial_prompt,
    host_files = undefined,
} = {} ) => {

    const release = lock( session_lock_key( record ) )
    const cwd = process.cwd()
    const old_image = process.env.BABYSIT_DOCKER_IMAGE
    let restore_environment = () => {}
    try {
        const session = load( record.babysit_id )
        if( !session || session.superseded_by ) return { id: record.babysit_id, status: `skipped`, reason: `Superseded launch` }
        const blocked = recovery_blocker( session, { replay: false, host_files } )
        if( blocked ) return { id: session.babysit_id, status: `skipped`, reason: blocked }
        if( session.status === `preparing` && session.launch_owner && !lock_owner_is_stale( session.launch_owner ) ) {
            return { id: session.babysit_id, status: `preparing`, reason: `Launch is still in progress` }
        }
        restore_environment = use_launch_environment( session )

        // Host launches own no container: the entry process stands in for it
        const host = is_host_session( session )
        const owner = host ? host_identity() : await identity()
        await confirm_daemon( session, owner, `Docker daemon differs from the original launch`, { inspect, update: flags.dry_run ? null : update } )
        const agent_running = async () => host ? entry_alive( session ) : [ `running`, `paused` ].includes( await inspect( session.container_id ) )
        const container_left = async () => !host && await inspect( session.container_id || session.container_name )
        const active = ( await sessions( { strict: true } ) ).some( live => live.name === session.tmux_session )
        const monitoring = monitor_alive( session.monitor_pid, session.monitor_token, { boot_id: session.boot_id } )
        if( active ) {
            const target = await pane( session.tmux_session )
            if( target.pane_id !== session.pane_id || session.boot_id !== get_boot_id() ) throw new Error( `Tmux launch identity differs from saved session` )
            // A frozen session (`babysit freeze`) is alive, just paused
            if( !await agent_running() ) throw new Error( `Agent ${ host ? `process` : `container` } is not running; inspect session before recovery` )
            if( flags.dry_run ) return { id: session.babysit_id, status: monitoring ? `active` : `repairable` }
            if( flags.no_continue && [ `pending`, `blocked`, `sending` ].includes( session.continuation ) ) {
                const acknowledged = update( session.babysit_id, current => monitoring && current.continuation === `sending`
                    ? null : { continuation: `skipped`, recovery_error: null } )
                if( !acknowledged ) return { id: session.babysit_id, status: `blocked`, reason: `Continuation submission is in flight; inspect the conversation before acknowledging` }
            }
            if( !monitoring ) {
                const token = randomUUID()
                update( session.babysit_id, { monitor_token: token, shutdown_boot_id: null } )
                const pid = await spawn_monitor( session.babysit_id, token )
                update( session.babysit_id, { monitor_pid: pid } )
            }
            const latest = load( session.babysit_id )
            const completed = latest.continuation === `pending` ? await wait_continuation( session.babysit_id ) : latest
            const reason = completed.continuation ? continuation_result( completed ) : null
            return { id: session.babysit_id, status: reason ? `blocked` : monitoring ? `active` : `repaired`, ... reason ? { reason } : {}  }
        }

        if( monitoring ) throw new Error( `Monitor is still finalizing this launch; retry shortly` )
        const receipt = await durable_exit( session )
        if( receipt?.exit_status === 0 && !receipt.interrupted ) {
            if( !flags.dry_run ) {
                if( !host ) await reconcile( session )
                if( await container_left() ) throw new Error( `Closed agent container retained for credential recovery` )
                update( session.babysit_id, { expected_open: false, close_reason: `agent_exit`, closed_at: receipt.exited_at } )
            }
            return { id: session.babysit_id, status: `closed`, reason: `Agent exited normally before its monitor recorded closure` }
        }
        const durable = await durable_identity( session )
        if( durable ) {
            session.agent_session_id = durable.session_id
            session.agent_session_id_source = `structured`
            if( !flags.dry_run ) update( session.babysit_id, {
                agent_session_id: durable.session_id,
                agent_session_id_source: `structured`,
            } )
        }
        const replay_blocker = recovery_blocker( session, { host_files } )
        if( replay_blocker ) return { id: session.babysit_id, status: `blocked`, reason: replay_blocker }
        if( session.continuation === `sending` && !flags.no_continue ) {
            return { id: session.babysit_id, status: `blocked`, reason: `Previous continuation delivery is uncertain; inspect history or acknowledge with --no-continue` }
        }
        await verify( session )
        if( flags.dry_run ) return { id: session.babysit_id, status: `recoverable` }

        // Host stands in for reconcile: whatever survived the pane (setsid'd
        // agent, scope members) goes before a second agent joins the
        // conversation. Never throws; owned.json is still on disk to find them.
        if( host ) await stop_host( session )
        else await reconcile( session )
        const reconciled = load( session.babysit_id )
        if( await container_left() ) {
            throw new Error( `Previous container retained for credential recovery; inspect credentials before retrying` )
        }
        process.chdir( session_workspace( session ) )
        if( !host ) process.env.BABYSIT_DOCKER_IMAGE = session.image_id
        const resumed = await start( {
            verb: `resume`, agent: session.agent,
            session_id: session.agent_session_id,
            metadata_resolved: true, stored_session: reconciled,
            lifecycle_locked: true, container_reconciled: true,
            recovering: true, detached: true, no_continue: flags.no_continue,
            flags: { ...merge_resume_flags( session.modifiers, {}, session ), log: session.launch_spec.log ?? false },
            passthrough: session.launch_spec.args || [],
        } )
        if( !resumed ) throw new Error( `Recovery launch did not complete` )
        // The relaunch has its own files; the superseded launch's are spent,
        // except an undelivered initial prompt, which moves over first (any runtime:
        // a slow Docker start parks it too)
        carry_prompt( session.babysit_id, resumed.babysit_id, reconciled?.initial_prompt_state )
        if( host ) remove_host( session )
        const completed = await wait_continuation( resumed.babysit_id )
        const reason = continuation_result( completed )
        return { id: session.babysit_id, recovered_id: resumed.babysit_id, status: reason ? `blocked` : `recovered`, ... reason ? { reason } : {}  }
    } finally {
        restore_environment()
        if( old_image === undefined ) delete process.env.BABYSIT_DOCKER_IMAGE
        else process.env.BABYSIT_DOCKER_IMAGE = old_image
        try {
            process.chdir( cwd )
        } finally {
            release()
        }
    }

}

/** Manual recovery and the bounded boot sweep use identical session policy. */
export const cmd_recover = async ( cmd, dependencies = {} ) => {

    const output = process.stdout.write
    if( cmd.flags?.json ) process.stdout.write = process.stderr.write.bind( process.stderr )
    try {
        const results = await recover_batch( cmd, dependencies )
        if( cmd.flags?.json ) output.call( process.stdout, `${ JSON.stringify( results ) }\n` )
        return results
    } finally {
        process.stdout.write = output
    }

}

async function recover_batch( cmd, { inspect = inspect_stored_sessions, recover = recover_session, load = load_session, wait_fn = wait } = {} ) {

    const flags = cmd.flags || {}
    const { records, invalid_files } = inspect()
    const sessions = records.map( record => record.session )
    // Recovery numbers belong to the global sweep, including blocked launches,
    // so dry-run output remains a useful selector even without a live tmux pane.
    const candidates = recovery_candidates( sessions ).filter( session => session.expected_open !== false )
    const numbered = /^\d+$/.test( cmd.session_id )
    const selected = numbered
        ? [ candidates[ Number( cmd.session_id ) - 1 ] ].filter( Boolean )
        : cmd.session_id ? select_recovery_sessions( sessions, cmd.session_id ) : candidates
    if( numbered && !selected.length ) throw new Error( `No recovery session numbered ${ cmd.session_id }. Run babysit recover --dry-run to see recovery numbers.` )
    if( cmd.session_id && !selected.length ) throw new Error( `No current session found: ${ cmd.session_id }` )
    const results = invalid_files.map( path => ( { id: path, status: `blocked`, reason: `Malformed session record` } ) )
    const result_numbers = new Map()
    // Boot recovery must never fail its unit after starting successful children:
    // systemd would terminate the whole cgroup. Failures stay visible in the journal.
    const deadline = Date.now() + 25 * 60_000
    for( const session of selected ) {
        try {
            if( Date.now() >= deadline ) throw new Error( `Boot recovery time budget exhausted; run babysit recover manually` )
            let result
            let candidate = session
            for( let attempt = 0; attempt < ( flags.boot ? 3 : 1 ); attempt++ ) {
                try {
                    result = await recover( candidate, flags )
                    break
                } catch ( error ) {
                    if( !flags.boot || attempt === 2 ) throw error
                    // Failed attempts retain a complete replay spec. Follow the
                    // durable chain rather than retrying the retired parent.
                    const seen = new Set()
                    while( !seen.has( candidate.babysit_id ) ) {
                        seen.add( candidate.babysit_id )
                        const current = load( candidate.babysit_id )
                        const next = current?.superseded_by && load( current.superseded_by )
                        if( !next ) break
                        candidate = next
                    }
                    await wait_fn( 5_000 * ( attempt + 1 ) )
                }
            }
            results.push( result )
        } catch ( error ) {
            results.push( { id: session.babysit_id, status: `blocked`, reason: error.message } )
        }
        const number = candidates.indexOf( session ) + 1
        if( number ) result_numbers.set( results.at( -1 ), number )
    }
    if( !flags.json && !results.length ) console.log( `No interrupted sessions to recover.` )
    else if( !flags.json ) results.forEach( result => {
        const number = result_numbers.get( result )
        console.log( `${ number ? `${ number }. ` : `` }${ result.id }: ${ result.status }${ result.recovered_id ? ` → ${ result.recovered_id }` : `` }${ result.reason ? ` — ${ result.reason }` : `` }` )
    } )
    if( !flags.boot && results.some( result => result.status === `blocked` ) ) process.exitCode = 1
    return results

}

/** Persist intentional closure before touching processes; shutdown preserves open intent. */
export const close_session = async ( session, { shutdown = false } = {}, {
    load = load_session, update = update_session, lock = acquire_session_lock,
    identity = docker_identity, sessions = list_sessions, pane = get_session_pane,
    inspect = inspect_docker_container_state,
    stop = stop_docker_container, kill = kill_session, monitor_alive = is_monitor_alive,
    reconcile = recover_clone_container,
    unpause = container => set_container_paused( container, false ),
    final_read = final_transcript_read,
    stop_host = stop_host_session,
    remove_host = remove_host_session,
} = {} ) => {

    const release = lock( session_lock_key( session ) )
    let restore_environment = () => {}
    try {
        const latest = load( session.babysit_id )
        if( !latest || latest.superseded_by ) throw new Error( `Session was superseded; close its current launch instead` )
        if( latest.host && latest.host !== hostname() ) throw new Error( `Session belongs to another host` )
        if( latest.status === `preparing` && latest.launch_owner && !lock_owner_is_stale( latest.launch_owner ) ) {
            if( !shutdown ) throw new Error( `Session launch is still in progress; retry close after startup` )
            // The launcher still owns preparation and credential cleanup. Mark
            // suspension now; systemd's signals stop its process tree afterward.
            update( latest.babysit_id, { shutdown_boot_id: get_boot_id() } )
            return
        }
        restore_environment = use_launch_environment( latest )
        update( latest.babysit_id, shutdown
            ? { shutdown_boot_id: get_boot_id() }
            : { expected_open: false, close_reason: `user`, closed_at: new Date().toISOString() } )
        const host = is_host_session( latest )
        const owner = host ? host_identity() : await identity()
        if( latest.docker_id ) await confirm_daemon( latest, owner, `Docker daemon differs from saved launch`, { inspect, update } )
        const active = ( await sessions( { strict: true } ) ).some( live => live.name === latest.tmux_session )
        if( active ) {
            const target = await pane( latest.tmux_session )
            if( latest.pane_id && target.pane_id !== latest.pane_id ) throw new Error( `Tmux pane belongs to another launch` )
        }
        // A paused container cannot take SIGTERM: stop would wait out its whole grace period
        if( latest.frozen_at && !host ) await unpause( latest.container_id ).catch( error => log.debug( `Unpause before close failed: ${ error.message }` ) )
        // A person's close keeps the final reply: read the transcript while the container runs
        if( !shutdown && active ) await final_read( latest )
        if( host ) await stop_host( latest )
        else await stop( latest.container_id || latest.container_name )
        if( active ) await kill( latest.tmux_session )
        // A person's close leaves nothing of a host launch; shutdown keeps recovery evidence
        if( host && !shutdown ) remove_host( latest )
        // A Docker launch's parked prompt (slow start) is the person's text: gone with a person's close
        if( !host && !shutdown ) rmSync( initial_prompt_path( latest.babysit_id ), { force: true } )
        if( !host && !monitor_alive( latest.monitor_pid, latest.monitor_token, { boot_id: latest.boot_id } ) ) await reconcile( load( latest.babysit_id ) )
    } finally {
        restore_environment()
        release()
    }

}

/**
 * Resolve a list number or stored session ID to its current launch record.
 * Recovery reports the original ID even when a retry creates a new launch;
 * keep that ID usable for retiring the whole conversation's current leaf.
 * @param {string} selector - List number or babysit id
 * @param {Object} [options]
 * @param {Function} [options.inspect_records] - Stored session inspector
 * @param {Function} [options.sessions] - Active tmux session loader
 * @returns {Promise<Object>} Stored session
 */
export const select_stored_session = async ( selector, { inspect_records = inspect_stored_sessions, sessions = list_sessions } = {} ) => {

    const { records } = inspect_records()
    let session
    if( /^\d+$/.test( selector ) ) {
        // Match list/open ordinals before metadata lookup. Stored history has
        // a different order and may contain inactive or superseded launches.
        const active = order_active_sessions( await sessions( { strict: true } ), records.map( record => record.session ) )
        const selected = active[ Number( selector ) - 1 ]
        if( !selected ) throw new Error( `No active session numbered ${ selector }. Run babysit list to see active sessions.` )
        session = records.find( record => record.session.tmux_session === selected.name )?.session
        if( !session ) throw new Error( `No stored session found for active session numbered ${ selector } (${ selected.name }).` )
        // An exited fork parent keeps its number but has nothing to close or restart
        if( selected.exited ) throw new Error( exited_session_message( selector, session, selected ) )
    } else [ session ] = select_recovery_sessions( records.map( record => record.session ), selector )
    if( !session ) throw new Error( `No stored session found: ${ selector }` )
    return session

}

/**
 * Resolve every selector up front: list numbers shift once a session closes,
 * so `close 3 4 5` must mean the rows shown before the first close.
 * Duplicates (`1 01`, a number and its id) collapse to one session.
 * @param {string[]} selectors - List numbers or session ids
 * @param {Function} [select] - One-selector resolver
 * @returns {Promise<Object[]>} Stored sessions, in selector order
 */
export const select_each = async ( selectors, select = select_stored_session ) => {

    const sessions = []
    for( const selector of selectors ) sessions.push( await select( selector ) )
    return sessions.filter( ( session, index ) => sessions.findIndex( other => other.babysit_id === session.babysit_id ) === index )

}

/**
 * A select_stored_session bound to one read of the store and the tmux list,
 * so every selector of a batch numbers the same rows even if a session
 * exits or changes while the batch resolves.
 * @param {Object} [options] - Store and tmux seams
 * @returns {Promise<Function>} Selector → stored session
 */
export const snapshot_selector = async ( { inspect_records = inspect_stored_sessions, sessions = list_sessions } = {} ) => {

    const records = inspect_records()
    const live = await sessions( { strict: true } )
    return selector => select_stored_session( selector, { inspect_records: () => records, sessions: async () => live } )

}

/** Close listed numbers or stored session IDs, preserving intentional-close handling. */
export const cmd_close = async ( cmd, { inspect_records = inspect_stored_sessions, sessions = list_sessions, close = close_session, print = console.log } = {} ) => {

    const selected = await select_each( cmd.session_ids || [ cmd.session_id ], await snapshot_selector( { inspect_records, sessions } ) )

    // One failed close must not keep the others open
    const failed = []
    for( const session of selected ) {
        try {
            await close( session )
            print( `Closed ${ session.babysit_id }; it will not be recovered.` )
        } catch ( error ) {
            if( selected.length === 1 ) throw error
            failed.push( session.babysit_id )
            print( `Could not close ${ session.babysit_id }: ${ error.message }` )
        }
    }

    if( failed.length ) throw new Error( `${ failed.length } of ${ selected.length } sessions not closed: ${ failed.join( `, ` ) }` )

}

/** Service stop hook marks every local launch before Docker begins teardown. */
export const cmd_recovery_shutdown = async () => {

    const { records } = inspect_stored_sessions()
    const sessions = recovery_candidates( records.map( record => record.session ) )
        .filter( session => session.expected_open && session.host === hostname() )
    sessions.forEach( session => update_session( session.babysit_id, { shutdown_boot_id: get_boot_id() } ) )
    // Cleanup resolves credential destinations from process.env. Finish and
    // restore each saved profile before loading another session's credentials.
    for( const session of sessions ) await close_session( session, { shutdown: true } ).catch( () => {} )

}
