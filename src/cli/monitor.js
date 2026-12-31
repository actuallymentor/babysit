import { create_launch_channel } from '../sessions/launch_channel.js'
import { continuation_awaits_person, continue_recovered_session } from '../sessions/continuation.js'
import { get_boot_id } from '../sessions/lock.js'
import { read_durable_exit } from '../sessions/transcript.js'
import { spawn } from 'child_process'
import { existsSync } from 'fs'
import { join } from 'path'

import { log } from '../utils/log.js'
import { is_closing, is_host_session, load_session, session_original_workspace, session_workspace, update_session } from '../sessions/store.js'
import { load_config } from '../babysit/yaml.js'
import { approves_prompts } from '../agents/approval_bypass.js'
import { get_agent, retired_agent_message } from '../agents/index.js'
import { build_system_prompt, has_own_start, ensure_clone_safety_prompt } from '../modes/prompt.js'
import { read_prompt_overrides } from '../settings/prompt_store.js'
import { deliver_initial_prompt, release_initial_prompt_claim } from '../sessions/initial_prompt.js'
import { credential_state_tmpfiles, session_credential_states, setup_credentials } from '../credentials/index.js'
import { start_monitor } from '../babysit/monitor.js'
import { create_command_runner } from '../babysit/command_runner.js'
import { create_watchdog } from '../babysit/watchdog.js'
import { create_account_switcher } from '../babysit/account_switch.js'
import { judge_session } from '../babysit/judge.js'
import { strip_ansi } from '../babysit/matcher.js'
import { capture_history } from '../tmux/capture.js'
import { start_caffeinate, stop_caffeinate } from '../utils/caffeinate.js'
import { remove_docker_container, stop_docker_container, wait_for_docker_container_stopped } from '../docker/file_transport.js'
import { reconcile_frozen, set_container_paused } from './freeze.js'
import { start_usage_sampler } from '../docker/stats.js'
import { start_transcript_archiver } from '../sessions/transcript_archive.js'
import { open_web_bridge } from '../web_bridge/bridge.js'
import { create_control_bridge } from '../control/bridge.js'
import { create_exit_controller } from '../control/exit.js'
import { create_stuck_controller } from '../control/stuck.js'
import { create_loop_controller } from '../control/loop.js'
import { create_reset_controller } from '../control/reset.js'
import { create_ask_handler } from '../control/ask.js'
import { create_threads_handler } from '../control/threads.js'
import { checked_workspace_kind, workspace_repo_names } from '../utils/workspace_kind.js'
import { create_artifact_answers_handler, create_artifact_handler } from '../control/artifact.js'
import { create_thread_runtime } from '../threads/runtime.js'
import { send_keys, send_text } from '../tmux/send.js'
import { has_session, kill_session } from '../tmux/session.js'
import {
    clear_host_auth_cache,
    refresh_file_credential_parts,
    refresh_host_auth_cache,
} from '../agents/auth_cache.js'
import { resolve_checker_command } from './auth.js'
import { flags_from_modifiers } from './registry.js'
import { list_claude_accounts } from './claude_accounts.js'
import { build_host_env, cleanup_host_launch, resolve_host_bin, stop_host_session } from '../runtime/host/index.js'
import { RUN_DIR } from '../runtime/host/layout.js'
import { claude_api_route } from './claude_token.js'
import { colleague_credential_options } from './launch_owner.js'
import { session_logins } from '../subscriptions/logins.js'
import { find_user, is_admin, owner_of } from '../users/store.js'

/**
 * Ask a detached `babysit auth check <agent> --force` for a verdict. It
 * outlives the monitor if needed and refreshes the host auth cache.
 * @param {string} agent_name - Agent whose pane shows a lost login
 * @param {Object} [options] - Spawn and command seams
 */
export const request_auth_check = ( agent_name, { spawn_fn = spawn, command = resolve_checker_command() } = {} ) => {
    try {
        const [ bin, ...prefix ] = command
        const child = spawn_fn( bin, [ ...prefix, `auth`, `check`, agent_name, `--force` ], { detached: true, stdio: `ignore` } )
        child.on?.( `error`, error => log.warn( `Authentication check for ${ agent_name } failed to start: ${ error.message }` ) )
        child.unref?.()
    } catch ( error ) {
        log.warn( `Could not start an authentication check for ${ agent_name }: ${ error.message }` )
    }
}

/**
 * React to a session pane showing a lost login. The host verdict alone
 * misses a session whose own container token died while the host login is
 * fine, so every sighting re-stages the host login into the container (one
 * sync tick: a newer host credential wins) and asks the host for a verdict.
 * The monitor re-asks every LOGOUT_RECHECK_MS while the screen shows it.
 *
 * @param {Object} session - Stored session metadata
 * @param {Object} options - Sync and check seams
 * @returns {Function} on_logout_screen handler; never rejects
 */
export const create_session_logout_handler = ( session, {
    restage = async () => {},
    request_check = request_auth_check,
} = {} ) => async agent_name => {

    try {
        await restage( agent_name )
    } catch ( error ) {
        log.warn( `Could not re-stage the host ${ agent_name } login into session ${ session.babysit_id }: ${ error.message }` )
    }
    request_check( agent_name )

}

// While frozen, how often the monitor asks Docker whether the container is still paused
const FROZEN_RECHECK_MS = 30_000

// Recovery owns the pane until its continuation settles
const input_allowed = session => ![ `pending`, `sending`, `blocked` ].includes( session?.continuation )

const log_shutdown_timing = message => process.env.BABYSIT_DEBUG === `1`
    ? log.info( message )
    : log.debug( message )

/** Resolve closure from native evidence; a later shutdown stamp cannot undo a clean exit. */
export const was_clean_native_exit = async ( session, exit_status, { read_exit = read_durable_exit } = {} ) => {

    const shutting_down = Boolean( session.shutdown_boot_id && session.shutdown_boot_id === get_boot_id() )
    if( session.recovery_version === 1 && ( exit_status === null || shutting_down ) ) {
        try {
            const receipt = await read_exit( session )
            return receipt?.exit_status === 0 && receipt.interrupted === false
        } catch ( error ) {
            log.warn( `Could not verify agent exit; retaining recovery intent: ${ error.message }` )
            return false
        }
    }
    return exit_status === 0 && !shutting_down

}

/**
 * Judge input for a host launch: the real `claude` from PATH (never the
 * session's agent binary, which is codex in a Codex session) on the session's
 * own account (or route) in a clean host env. The monitor's env is the
 * launcher's filtered launch env. Without a claude or a Claude login the judge
 * is explicitly unavailable: a host session never falls through to Docker.
 * @param {Object} session - Stored host record
 * @param {Object} [seams] - `env`, `accounts`, `resolve_bin`, `route`, `run_root`
 * @returns {{ env: Object, claude_bin: string }|{ unavailable: string }}
 */
export const host_judge = ( session, {
    env = process.env,
    accounts = list_claude_accounts,
    resolve_bin = resolve_host_bin,
    route = claude_api_route,
    run_root = RUN_DIR,
} = {} ) => {

    const claude_bin = resolve_bin( `claude`, env.PATH || ``, { run_root } )
    if( !claude_bin ) return { unavailable: `no claude on PATH` }

    const account = session.claude_account ? accounts( { env } ).find( ( { name } ) => name === session.claude_account ) || null : null
    if( !account && !route( { env } ) ) return { unavailable: `no Claude login` }

    return {
        env: build_host_env( { launch_env: env, claude_login: { account }, env_exclude: session.env_exclude || [] } ),
        claude_bin,
    }

}

/**
 * The stored workspace kind, re-checked at monitor start: a folder holding
 * Babysit's own state (~ with ~/.babysit) is never a workspace, whatever an
 * older record says. Never re-derives repo/workspace from the disk otherwise.
 * @param {Object} session - Stored session
 * @param {string} [babysit_dir] - State dir (tests)
 * @returns {'repo'|'workspace'|'folder'}
 */
export const monitor_workspace_kind = ( session, babysit_dir ) => checked_workspace_kind( session, session_original_workspace( session ), babysit_dir )

/**
 * Whether a session answers `babysit threads`: a thread, launched in a
 * workspace (stored at launch, re-checked for Babysit state), in regular mode.
 * @param {Object} session - Stored session
 * @param {Object|null} thread - Thread runtime
 * @param {string} [babysit_dir] - State dir (tests)
 * @returns {boolean}
 */
export const threads_helper_allowed = ( session, thread, babysit_dir ) => Boolean( thread )
    && monitor_workspace_kind( session, babysit_dir ) === `workspace`
    && !session.modifiers?.some( modifier => [ `sandbox`, `mudbox` ].includes( modifier ) )

/**
 * Rebuild the launch mode from stored session modifiers.
 * @param {string[]} modifiers - Stored session modifiers
 * @returns {Object} Mode descriptor for prompt construction
 */
// --loop is an idle action, not part of the launch mode
export const mode_from_modifiers = ( modifiers = [] ) => Object.fromEntries(
    Object.entries( flags_from_modifiers( modifiers ) ).filter( ( [ key ] ) => key !== `loop` )
)

/**
 * The transcript archiver for a monitored session, Docker or host, reading
 * the latest record on each run (the native id arrives after launch).
 * @param {Object} session - Stored session
 * @param {Object} [seams] - Record loader and archiver factory
 * @returns {{ run: Function, stop: Function }}
 */
export const session_archiver = ( session, { load = load_session, start = start_transcript_archiver } = {} ) =>
    start( () => load( session.babysit_id ) || session )

/**
 * Prompt paths as start.js builds them: real paths for the host fragments,
 * scratch for mudbox/sandbox (Docker ignores them), and the workspace kind
 * with its repo list, so `babysit reset` keeps the workspace prompt.
 * @param {Object} session - Stored session
 * @param {Object} [seams]
 * @param {Function} [seams.repo_names=workspace_repo_names] - Repo list (never throws)
 * @param {string} [seams.babysit_dir] - State dir (tests)
 * @returns {Object} build_system_prompt paths
 */
export const prompt_paths = ( session, { repo_names = workspace_repo_names, babysit_dir } = {} ) => {
    const workspace = session_workspace( session )
    const kind = monitor_workspace_kind( session, babysit_dir )
    return {
        workspace,
        original: session_original_workspace( session ),
        scratch: session.run_workspace,
        workspace_kind: kind,
        repos: kind === `workspace` && workspace ? repo_names( workspace ) : [],
        texts: read_prompt_overrides( babysit_dir ? { path: join( babysit_dir, `prompts.json` ) } : {} ),
    }
}

/**
 * Load babysit config for a detached monitor using the original launch mode.
 * @param {Object} session - Stored session metadata
 * @returns {{ config: Object, rules: Array }} Parsed config and rules
 */
export const load_monitor_config = ( session = {} ) => {
    const mode = mode_from_modifiers( session.modifiers )
    const paths = prompt_paths( session )
    return load_config( session_workspace( session ), {
        default_initial_prompt: build_system_prompt( mode, paths ),
        config_path: session.config_path || null,
        source_dir: session.clone ? session_original_workspace( session ) : null,
        web_prompts: paths.texts,
        web_start: has_own_start( mode, paths.texts ),
    } )
}

/**
 * Preserve a fresh auth result across a token rotation performed by the
 * already-trusted session. A deliberate host credential replacement clears
 * trust instead, and compare-and-swap protects concurrent launches.
 *
 * @param {Object} session - Stored session metadata
 * @param {Object} agent - Active agent adapter, used for legacy session metadata
 * @param {Object} creds_sync - Completed credential sync controller
 * @param {Object} tmpfiles - Per-agent staged credential files
 * @param {Object} [dependencies] - Cache test seams
 * @param {string[]|null} [dependencies.names] - Limit the refresh to these agents
 * @returns {boolean} Whether cache trust was refreshed
 */
export const refresh_session_auth_cache = ( session, agent, creds_sync, tmpfiles, {
    clear_cache = clear_host_auth_cache,
    refresh_parts = refresh_file_credential_parts,
    refresh_cache = refresh_host_auth_cache,
    names = null,
} = {} ) => {

    const contexts = session.auth_cache_contexts || (
        session.auth_cache_context ? { [ agent.name ]: session.auth_cache_context } : {}
    )
    const selected = Object.entries( contexts ).filter( ( [ name ] ) => !names || names.includes( name ) )
    if( !selected.length ) return false

    try {
        const refreshed = selected.map( ( [ name, context ] ) => {
            if( creds_sync.source_changed?.( name ) ) {
                clear_cache( name, {
                    expected_credential_fingerprint: context.credential_fingerprint,
                    image_identity: context.image_identity,
                } )
                return false
            }

            const refreshed_identity = refresh_parts(
                context.credential_parts,
                tmpfiles[ name ]
            )
            if( !refreshed_identity ) return false

            const refreshed = refresh_cache( name, {
                expected_credential_fingerprint: context.credential_fingerprint,
                next_credential_fingerprint: refreshed_identity.fingerprint,
                image_identity: context.image_identity,
            } )

            // Track the stamped generation so the next rotation's
            // compare-and-swap starts from the fingerprint now on disk.
            if( refreshed ) Object.assign( context, {
                credential_fingerprint: refreshed_identity.fingerprint,
                credential_parts: refreshed_identity.parts,
            } )

            return refreshed
        } )

        return refreshed.every( Boolean )
    } catch ( error ) {
        // Cache metadata is an optimization. Credential recovery already
        // succeeded, so a cache write failure must not retain the container.
        log.debug( `Could not refresh session authentication caches: ${ error.message }` )
        return false
    }

}

/**
 * Run the supervision loop for an already-launched session.
 *
 * Internal subcommand (`babysit __monitor <id>`) — `cmd_start` spawns this
 * detached so the monitor can outlive the foreground process. Without the
 * detach, the monitor would die the moment the user detaches from tmux,
 * leaving the agent unsupervised and tokens un-refreshed.
 *
 * @param {Object} cmd - Parsed command { session_id }
 * @returns {Promise<void>}
 */
export const cmd_monitor = async ( cmd ) => {

    const { session_id } = cmd

    if( !session_id ) {
        log.error( `Internal: __monitor requires a session id` )
        process.exit( 1 )
    }

    const session = load_session( session_id )
    if( !session ) {
        log.error( `Internal: session not found for ${ session_id }` )
        process.exit( 1 )
    }

    if( session.monitor_token && cmd.monitor_token !== session.monitor_token ) {
        log.error( `Internal: monitor token mismatch for ${ session_id }` )
        process.exit( 1 )
    }

    const agent = get_agent( session.agent )
    if( !agent ) {
        throw new Error( retired_agent_message( session.agent ) || `Cannot monitor unsupported agent: ${ session.agent }` )
    }

    // Restore the original working directory so cwd-relative paths in
    // babysit.yaml (./IDLE.md, ./LOOP.md) resolve the same way the
    // foreground saw them when it parsed the rules.
    const workspace = session_workspace( session )
    if( workspace && existsSync( workspace ) ) {
        try {
            process.chdir( workspace )
        } catch ( e ) {
            log.warn( `Could not chdir to ${ workspace }: ${ e.message }` )
        }
    }

    update_session( session.babysit_id, {
        monitor_pid: process.pid,
        monitor_started_at: new Date().toISOString(),
        status: `active`,
    } )


    // Durable sync states from the foreground capture. Records written
    // before them (creds_tmpfile(s) + baselines) are converted once.
    const credential_states = session_credential_states( session )
    if( !session.creds_states && Object.keys( credential_states ).length ) {
        update_session( session.babysit_id, { creds_states: credential_states } )
    }
    const existing_tmpfiles = credential_state_tmpfiles( credential_states )

    // One live exec per poll feeds identity, the web bridge reply and turn events
    const launch_channel = create_launch_channel( session )
    const host = is_host_session( session )
    let frozen_checked_at = 0
    let observed_identity = session.agent_session_id
    let { continuation } = session

    let creds_sync = null
    let thread = null
    let usage_sampler = null
    let transcript_archiver = null
    let final_archive_task = null

    // One last mirror per monitor: before a sandbox's removal, or at teardown
    const final_archive = () => {
        if( !transcript_archiver ) return Promise.resolve()
        final_archive_task ||= transcript_archiver.stop().then( () => transcript_archiver.run() )
        return final_archive_task
    }
    let exit_controller = null
    let stuck_controller = null
    let credential_setup_complete = false
    let caffeinate = null
    let container_cleaned = false
    let credentials_cleaned = false
    let credential_cleanup_task = null
    let credential_cleanup_result = null
    let container_cleanup_task = null
    let container_cleanup_result = null
    let container_stop_task = null

    const wait_for_container_stop = () => {
        if( !session.container_id ) return Promise.resolve( null )
        if( container_stop_task ) return container_stop_task

        const started_at = Date.now()
        container_stop_task = wait_for_docker_container_stopped( session.container_id )
            .then( status => {
                log_shutdown_timing( `Shutdown: Docker reached ${ status } in ${ Date.now() - started_at }ms` )
                return status
            } )

        return container_stop_task
    }

    const cleanup_credentials = async () => {
        if( credential_cleanup_result !== null ) return credential_cleanup_result
        if( credentials_cleaned ) return true
        if( !credential_setup_complete ) {
            const has_recovery_files = Object.keys( credential_states ).length > 0
            if( has_recovery_files ) {
                log.warn( `Credential recovery could not start; retaining container and private recovery files.` )
                credential_cleanup_result = false
                return false
            }

            credential_cleanup_result = true
            return true
        }
        if( !creds_sync ) {
            credential_cleanup_result = true
            return true
        }
        if( credential_cleanup_task ) return credential_cleanup_task

        credential_cleanup_task = ( async () => {
            const started_at = Date.now()
            try {
                await wait_for_container_stop()
                await creds_sync.stop()
                refresh_session_auth_cache( session, agent, creds_sync, existing_tmpfiles )
                if( !creds_sync.cleanup() ) {
                    log.warn( `Could not remove private credential recovery files; retaining the stopped container for retry.` )
                    credential_cleanup_result = false
                    return false
                }
                credentials_cleaned = true
                credential_cleanup_result = true
                log_shutdown_timing( `Shutdown: credential finalisation completed in ${ Date.now() - started_at }ms` )
                return true
            } catch ( error ) {
                log.warn(
                    `Could not flush completed session credentials; retaining container and private recovery files: ${ error.message }`
                )
                credential_cleanup_result = false
                return false
            }
        } )()

        return credential_cleanup_task
    }

    // A host launch's "container": once its pane is gone, stop stragglers in
    // its scope and remove secrets, run dir and /tmp dirs. A live pane (a
    // monitor that failed early) keeps everything for close or the sweep.
    const cleanup_host = async () => {
        if( await has_session( session.tmux_session ) ) return false
        await stop_host_session( session )
        cleanup_host_launch( session )
        return true
    }

    const cleanup_container = async () => {
        if( container_cleanup_result !== null ) return container_cleanup_result
        if( host ) {
            container_cleanup_task ||= cleanup_host().catch( error => {
                log.debug( `Host session cleanup failed: ${ error.message }` )
                return false
            } )
            container_cleanup_result = await container_cleanup_task
            return container_cleanup_result
        }
        if( container_cleaned || !session.container_id ) {
            container_cleanup_result = true
            return true
        }
        if( container_cleanup_task ) return container_cleanup_task

        container_cleanup_task = ( async () => {
            const started_at = Date.now()
            try {
                await wait_for_container_stop()
                // Last pass while a sandbox's state still exists: removal deletes it
                await final_archive()
                await remove_docker_container( session.container_id )
                container_cleaned = true
                container_cleanup_result = true
                log_shutdown_timing( `Shutdown: container removal completed in ${ Date.now() - started_at }ms` )
                return true
            } catch ( error ) {
                container_cleanup_result = false
                log.debug( `Could not remove completed Docker container ${ session.container_id }: ${ error.message }` )
                return false
            }
        } )()

        return container_cleanup_task
    }

    try {

        // Set up our own credential sync before loading monitor configuration.
        // If config parsing then fails, the outer teardown can still perform a
        // final Docker pull instead of deleting the only refreshed copy.
        // Host launches stage nothing: the agent reads the host's own stores
        // A colleague's session keeps their launch's narrowing: granted logins only, one way.
        // A colleague deleted since stays narrowed to nothing, never widened to the admin's
        const owner = owner_of( session )
        const colleague_record = () => {
            try {
                return find_user( owner )
            } catch {
                return null
            }
        }
        const colleague = is_admin( owner ) ? null : colleague_record() || { grants: { logins: [] } }
        const credential_setup = host ? { sync: null } : await setup_credentials( agent, {
            existing_states: credential_states,
            logins: session_logins( session ),
            ...colleague_credential_options( colleague ),
        } )
        creds_sync = credential_setup.sync
        credential_setup_complete = true
        if( creds_sync && session.container_id ) creds_sync.connect( session.container_id )
        // Cache CPU/memory on the session record so `babysit list` never waits on Docker.
        if( session.container_id ) usage_sampler = start_usage_sampler( session )
        // Mirror native transcripts (subagents included) into the configured archive;
        // a host session mirrors only its own files out of the user's stores
        transcript_archiver = session_archiver( session )

        // Long sessions rotate OAuth tokens while they run. Re-stamp the host
        // auth cache on each trusted writeback so a parallel launch still hits
        // instead of paying a full probe for a token this session refreshed.
        creds_sync?.on_pull?.( name => {
            refresh_session_auth_cache( session, agent, creds_sync, existing_tmpfiles, { names: [ name ] } )
        } )

        const { config, rules } = load_monitor_config( session )

        // The thread side: queue (--loop is its repeat item, seeded once per
        // thread), journal, TL;DRs, asks. Cleanup-only monitors leave it alone.
        let bridge_open = false
        if( !cmd.cleanup_only ) thread = create_thread_runtime( {
            session, agent, config, rules, workspace,
            publishing: () => bridge_open,
            identity: () => launch_channel.identity()?.session_id || load_session( session.babysit_id )?.agent_session_id || session.agent_session_id,
            update_session_fn: update_session,
        } )
        const recovered = continuation === `pending`

        if( !cmd.cleanup_only && continuation === `pending` ) {
            const { wait_for_initial_prompt_ready } = await import( './start.js' )
            continuation = await continue_recovered_session( session, {
                ready: name => wait_for_initial_prompt_ready( name, agent ),
                read_identity: () => launch_channel.refresh(),
                prompt: config.prompts.recovery,
            } )
        }

        thread?.start( { recovered } )
        log.info( `Monitor watching session ${ session.babysit_id } (${ session.tmux_session })` )
        caffeinate = start_caffeinate()

        // `babysit exit` inside the container: mark the close intentional, let
        // the turn finish, then ask the agent to quit; force it after a grace period.
        exit_controller = create_exit_controller( session, {
            send_text,
            send_keys,
            update: update_session,
            // This monitor owns the launch, so it stops its own container and
            // pane directly: the user-facing close adds workspace-lock and
            // ownership checks that can refuse a session closing itself
            force_close: async () => {
                if( host ) await stop_host_session( session )
                else {
                    if( load_session( session.babysit_id )?.frozen_at ) {
                        await set_container_paused( session.container_id, false ).catch( error => log.debug( `Unpause before forced close failed: ${ error.message }` ) )
                    }
                    await stop_docker_container( session.container_id || session.container_name )
                }
                await kill_session( session.tmux_session )
                // kill_session swallows tmux errors; a survivor earns a retry
                if( await has_session( session.tmux_session ) ) throw new Error( `tmux session ${ session.tmux_session } is still open` )
            },
        } )

        // `babysit stuck`: a list status that only the user's typing clears.
        stuck_controller = create_stuck_controller( session, { update: update_session } )
        // `babysit loop`: toggle the idle nudge without restarting the session.
        const loop_controller = create_loop_controller( session, {
            thread_id: session.thread_id || session.babysit_id,
            workspace, update: update_session,
            load_rules: () => load_monitor_config( session ).rules,
            // Re-read per toggle so a yaml edit to prompts.loop applies
            loop_text: () => load_monitor_config( session ).config.prompts.loop,
        } )

        // `babysit reset`: new conversation, then the configured initial prompt again.
        // The yaml is re-read so edits since launch apply.
        const reset_controller = create_reset_controller( session, {
            clear_command: agent.reset_command || null,
            prompt: async () => {
                const { resolve_initial_prompt } = await import( './start.js' )
                return ensure_clone_safety_prompt( resolve_initial_prompt( load_monitor_config( session ).config ), mode_from_modifiers( session.modifiers ), prompt_paths( session ) )
            },
            send_text,
            wait_ready: async () => {
                const { wait_for_initial_prompt_ready } = await import( './start.js' )
                return wait_for_initial_prompt_ready( session.tmux_session, agent )
            },
        } )

        // Nudge agents that went quiet mid-task. Judging runs in the session
        // container, or as a host `claude -p` for host launches; other
        // containerless sessions are left alone.
        const tmux_target = session.pane_id || session.tmux_session
        const watchdog = session.container_id || host ? create_watchdog( {
            session_name: session.tmux_session,
            agent: session.agent,
            idle_s: config.watchdog_idle_s,
            waiting_s: config.watchdog_waiting_s,
            prompts: config.prompts,
            is_stuck: () => stuck_controller.stuck,
            // The loop is a repeat queue item now; it nudges idle agents too
            skips_idle: () => rules.some( rule => rule.on.type === `idle` ) || Boolean( thread?.has_repeat() ),
            judge: async ( { status, quiet_minutes } ) => judge_session( {
                container_id: session.container_id,
                host: host ? host_judge( session ) : null,
                screen: strip_ansi( await capture_history( tmux_target, 150 ) ),
                status,
                quiet_minutes,
            } ),
        } ) : null

        // A launch prompt the agent was not ready for waits for the tick to deliver it.
        // A predecessor monitor that died mid-delivery left `sending`: retry it.
        const { is_initial_prompt_ready } = await import( './start.js' )
        if( release_initial_prompt_claim( session.babysit_id ) ) log.warn( `Deferred initial prompt delivery for ${ session.babysit_id } was interrupted; retrying it` )

        // Model/effort switches it applies also reach the web header
        const control_bridge = create_control_bridge( session, { handlers: {
            exit: () => exit_controller.request(),
            stuck: () => stuck_controller.request(),
            loop: () => loop_controller.toggle(),
            reset: () => reset_controller.request(),
            // `babysit ask`: filed per repository, answered later through the queue
            ...thread ? { ask: create_ask_handler( session, { thread_id: thread.thread_id } ) } : {},
            // `babysit threads`: workspace sessions in regular mode only; without
            // it the bridge answers that the helper does not work here
            ...threads_helper_allowed( session, thread ) ? { threads: create_threads_handler( session, { thread_id: thread.thread_id } ) } : {},
            // `babysit artifact`: copied into the web bridge; its journal card republishes the thread
            ...thread ? {
                artifact: create_artifact_handler( session, { thread_id: thread.thread_id, on_publish: () => thread.touch() } ),
                artifact_answers: create_artifact_answers_handler( session, { thread_id: thread.thread_id } ),
            } : {},
        } } )

        await start_monitor( {
            session_name: session.tmux_session,
            config,
            rules,
            agent,
            open_web_bridge_fn: async () => {
                const bridge = await open_web_bridge( { session, bridge_options: { completion_reader: launch_channel.completion_reader, thread, settings_fn: () => control_bridge?.settings } } )
                bridge_open = Boolean( bridge )
                return bridge
            },
            launch_channel,
            // Repo commands run in this session's container (global ones on the host)
            // Re-read each time: a restart changes the container id. No record, no command (never a stale container)
            command_runner: create_command_runner( () => load_session( session.babysit_id ) ),
            thread,
            is_stuck: () => stuck_controller.stuck,
            control_bridge,
            on_status: async ( status, screen ) => {
                await exit_controller.on_status( status, screen )
                await reset_controller.on_status( status )
                await stuck_controller.tick()
            },
            on_user_input: () => {
                stuck_controller.clear()
                // A person took over: the undelivered continuation is settled, rules may resume
                update_session( session.babysit_id, latest => continuation_awaits_person( latest )
                    ? { continuation: `skipped`, recovery_error: null } : null )
            },
            watchdog,
            // A newer host login wins the sync tick, so this re-stages it
            on_logout_screen: create_session_logout_handler( session, {
                restage: name => creds_sync?.flush( name ),
            } ),
            // Claude limit hit: move to another registered account with headroom
            on_limit_screen: agent.accounts && config.claude_account_auto_switch !== false
                ? create_account_switcher( session, { prompt: config.prompts.account_switch } ) : null,
            approve_dialogs: approves_prompts( session.modifiers?.includes( `yolo` ), config ),
            // Host mudbox/sandbox: the fresh scratch dir babysit made is the only folder ever trusted for the user
            trust_path: session.run_workspace || null,
            tmux_target,
            agent_exit_sentinel: session.agent_exit_sentinel,
            on_tick: () => {
                const identity = launch_channel.identity()
                if( identity && ( identity.session_id !== observed_identity || session.agent_session_id_source !== `structured` ) ) {
                    observed_identity = identity.session_id
                    session.agent_session_id_source = `structured`
                    update_session( session.babysit_id, { agent_session_id: identity.session_id, agent_session_id_source: `structured` } )
                }
            },
            input_allowed: () => input_allowed( load_session( session.babysit_id ) ),
            closing: () => is_closing( load_session( session.babysit_id ) ),
            initial_prompt: {
                state: () => load_session( session.babysit_id )?.initial_prompt_state,
                ready: screen => is_initial_prompt_ready( agent, screen ),
                deliver: target => deliver_initial_prompt( session.babysit_id, target ),
            },
            // The record decides each tick; Docker is asked at most every
            // FROZEN_RECHECK_MS whether a mark is stale (reboot, outside
            // unpause, a freeze killed before its pause), the first time at once
            is_frozen: async () => {
                const latest = load_session( session.babysit_id )
                if( !latest?.frozen_at ) return null
                if( Date.now() - frozen_checked_at < FROZEN_RECHECK_MS ) return latest.frozen_at
                frozen_checked_at = Date.now()
                return await reconcile_frozen( latest ) ? load_session( session.babysit_id )?.frozen_at : null
            },
            on_frozen: mark => {
                thread?.on_frozen( mark )
                return update_session( session.babysit_id, { frozen_ack: mark } )
            },
            on_session_id: ( id ) => {
                if( session.agent_session_id_source !== `structured` ) update_session( session.babysit_id, { agent_session_id: id } )
            },
            on_exit: async ( { exit_status } ) => {
                const latest = load_session( session.babysit_id )
                const clean_exit = await was_clean_native_exit( { ...session, ...latest }, exit_status )
                // The receipt records whether the native process was interrupted,
                // even if shutdown stamped the registry after it exited normally.
                if( !cmd.cleanup_only && clean_exit ) {
                    update_session( session.babysit_id, { expected_open: false, close_reason: `agent_exit` } )
                }
                // Last transcript read and the close event, before the container goes
                await thread?.close( { reason: clean_exit ? `agent_exit` : load_session( session.babysit_id )?.close_reason || null } )
                // Await so the sync's final flush completes before the process
                // exits — otherwise a token refresh that happened in the last
                // REFRESH_INTERVAL_MS window never makes it back to the host file.
                if( await cleanup_credentials() ) await cleanup_container()
            },
        } )

    } finally {
        await thread?.close().catch( error => log.debug( `Thread close failed: ${ error.message }` ) )
        exit_controller?.stop()
        await usage_sampler?.stop()
        await final_archive()
        launch_channel.close()
        const credentials_recovered = await cleanup_credentials()
        const container_removed = credentials_recovered
            ? await cleanup_container()
            : false
        stop_caffeinate( caffeinate )

        // Do not clear a newer monitor spawned during recovery.
        const latest = load_session( session.babysit_id )
        if( latest?.monitor_pid === process.pid ) {
            const ended_at = new Date().toISOString()
            update_session( session.babysit_id, {
                container_cleaned: container_removed,
                credentials_cleaned: credentials_recovered,
                ended_at,
                last_used_at: ended_at,
                monitor_pid: null,
                status: `exited`,
            } )
        }
    }

    log.info( `Monitor exited for session ${ session.babysit_id }` )

}
