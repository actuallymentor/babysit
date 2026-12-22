import { chmodSync, existsSync, lstatSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { basename, dirname, join, resolve } from 'path'

import { approves_prompts } from '../../agents/approval_bypass.js'
import { add_completion_hooks, COMPLETION_HELPER_SOURCE } from '../../agents/completion_capture.js'
import { CLAUDE_SHIM_SOURCE } from '../../docker/assets/claude_shim.js'
import { shell_quote } from '../../docker/run.js'
import { self_command } from '../../utils/run_babysit.js'
import { CLAUDE_TOKEN_ENV } from '../../cli/claude_token.js'
import { has_session, kill_session } from '../../tmux/session.js'
import { assert_private_dir, remove_tree, write_private_file } from './private_fs.js'
import { build_host_env, claude_env_script, resolve_host_bin } from './env.js'
import { read_settings } from '../../settings/store.js'
import { HOST_ROOTS, capture_dir, control_dir, host_run_dir, host_session_dir, host_state_roots, scratch_dir } from './layout.js'
import { CODEX_SHIM_SOURCE, assert_tomllib, codex_host_command } from './codex.js'
import { claude_sandbox_overlay, codex_deny_paths, create_host_tmp, remove_host_tmp, restricted_mode, secret_paths } from './sandbox.js'
import { CODEX_PERMISSION_PROFILE } from '../../agents/codex.js'
import { read_owned, remove_host_session, stop_host_session, with_scratch_lock } from './teardown.js'

const STARTED_TIMEOUT_MS = 10_000
const wait = ms => new Promise( resolve => setTimeout( resolve, ms ) )

/**
 * Create a fresh 0700 directory; an existing one (planted or stale) throws.
 * @param {string} path - Directory
 * @param {string[]} created - Collects what this launch created, for cleanup
 * @returns {string} The path
 */
const fresh_private_dir = ( path, created ) => {
    mkdirSync( path, { mode: 0o700 } )
    created.push( path )
    chmodSync( path, 0o700 )
    return assert_private_dir( path )
}

/**
 * Restricted Codex: build_agent_command emitted the permission profile from
 * the scratch alone; the full one also opens this session's control dir and
 * denies the secret list, resolved from the launch env. Apps stay off whatever
 * the user's config says (codex_apps is an MCP server outside the sandbox; a
 * later `-c` wins). Fails closed when the profile is missing or a bypass flag slipped in.
 * @param {string[]} args - Agent args (build_agent_command minus [0])
 * @param {Object} options - `agent`, `mode`, `scratch`, `control_dir`, `launch_env`, `host_env`
 * @returns {string[]} Args with the full profile
 */
const codex_restricted_args = ( args, { agent, mode, scratch, control_dir, launch_env, host_env } ) => {

    const profile = `permissions.${ CODEX_PERMISSION_PROFILE }=`
    const index = args.findIndex( arg => arg.startsWith( profile ) )
    const bypass = args.some( arg => [ `-s`, `--sandbox`, `--yolo`, `--dangerously-bypass-approvals-and-sandbox` ].includes( arg ) )
    if( index < 1 || args[ index - 1 ] !== `-c` || bypass ) throw new Error( `A restricted host Codex launch needs babysit's permission profile and no sandbox override` )

    const full = agent.flags.restricted( mode, { scratch, control_dir, deny: codex_deny_paths( secret_paths( { env: launch_env, host_env } ) ) } )
    return args.with( index, full.find( arg => arg.startsWith( profile ) ) ).toSpliced( index - 1, 0, `-c`, `features.apps=false` )

}

/**
 * A restricted launch's scratch dir, wiped and recreated empty 0700. Only the
 * exact `<roots.scratch>/<thread>` shape is touched, and an existing entry
 * only when it is a real directory of ours (never a followed link).
 * @param {string} path - Recorded run_workspace
 * @param {Object} roots - Layout roots
 * @param {string[]} created - Collects what this launch created
 * @returns {string} The path
 */
const fresh_scratch = ( path, roots, created ) => {

    const expected = roots.scratch && scratch_dir( basename( path || `` ), roots )
    if( !expected || resolve( path ) !== path || path !== expected || dirname( path ) !== roots.scratch ) {
        throw new Error( `Invalid sandbox scratch dir for a host launch: ${ path }` )
    }

    mkdirSync( roots.scratch, { recursive: true, mode: 0o700 } )
    assert_private_dir( roots.scratch )

    // The sweep deletes under the same lock: never between our wipe and mkdir
    return with_scratch_lock( path, roots, () => {

        let status = null
        try {
            status = lstatSync( path )
        } catch ( error ) {
            if( error.code !== `ENOENT` ) throw error
        }
        if( status && ( status.isSymbolicLink() || !status.isDirectory() || status.uid !== process.getuid() ) ) {
            throw new Error( `Unsafe sandbox scratch dir (not our directory): ${ path }` )
        }
        if( status ) remove_tree( path )

        return fresh_private_dir( path, created )

    }, { wait_ms: 10_000 } )

}

/**
 * The host Claude command: the settings overlay carries the completion hooks
 * (merged with the user's), under --yolo the bypass dialog skip and approval hook, and in
 * restricted modes the sandbox overlay.
 * @param {Object} options - `binary`, `args`, `run_dir`, `mode`, `python`, `helper`, `sandbox` (overlay or null), `config`
 * @returns {string[]} Command
 */
const claude_command = ( { binary, args, run_dir, mode, python, helper, sandbox = null, config } ) => {
    const settings = join( run_dir, `claude-settings.json` )
    const base = { ...mode.yolo && { skipDangerousModePermissionPrompt: true }, ...sandbox }
    // The sandbox overlay carries Babysit's own deny rules (secrets): a hook that cannot
    // see why Claude asks must not answer there, so restricted modes keep the pane approver
    const approve_prompts = !sandbox && approves_prompts( mode.yolo, config )
    const overlay = add_completion_hooks( base, `claude`, { python, helper, approve_prompts } )
    writeFileSync( settings, `${ JSON.stringify( overlay, null, 2 ) }\n`, { mode: 0o600 } )
    return [ binary, ...args, `--settings`, settings ]
}

/**
 * Everything a host launch needs before tmux starts, written as files:
 *
 * - sessions/<id>/ (secret): launch.json (env snapshot + command, consumed by
 *   the entry), account.env (no hot-swap flag: the shim would drop the
 *   token), receipts/
 * - run/<id>/ (agent-readable): bin/claude shim, bin/babysit (this very
 *   binary, so in-session verbs never skew), capture.py, env.sh
 *   (CLAUDE_ENV_FILE). Claude: claude-settings.json (completion hooks with
 *   quoted absolute paths, passed as --settings). Codex: bin/codex shim
 *   (nested runs stay daemon-free); `-c` first-run overrides instead
 * - /tmp capture and control dirs, pre-created 0700 so nobody else owns them
 * - restricted (--sandbox/--mudbox): the scratch dir (agent cwd), wiped at
 *   every launch; Claude also gets the sandbox overlay and a short private
 *   /tmp/bsy-<hex> temp root (host_launch.tmp; remove_host_tmp at teardown)
 *
 * @param {Object} options
 * @param {string} options.babysit_id - Session id
 * @param {Object} options.agent - Adapter (Claude or Codex)
 * @param {string[]} options.agent_cmd - build_agent_command output; [0] is replaced by the real binary
 * @param {Object} options.launch_env - Launcher env after ~/.babysitrc and --env-exclude
 * @param {Object} [options.host_env] - Launcher env before --env-exclude (default process.env): excluded endpoints stay denied
 * @param {Object} options.claude_login - resolve_claude_login result
 * @param {Object} options.mode - Launch mode
 * @param {string} options.workspace - Agent cwd (the clone for --clone)
 * @param {{ launch_id: string, file: string }} options.completion_capture - Capture ids
 * @param {string} options.control_id - Control queue id
 * @param {string} options.exit_sentinel - Pane exit marker id
 * @param {string} [options.tmux_session] - Pane session name, killed on abort
 * @param {string[]} [options.env_exclude] - Excluded variables
 * @param {string} [options.run_workspace] - Restricted: the scratch dir (scratch_dir of the thread)
 * @param {'filtered'|'open'} [options.unix_sockets] - Restricted Claude: restricted_readiness result
 * @param {Object} [options.config] - Session config (YOLO approval toggle)
 * @param {Object} [seams] - `roots`, `self`, `stop`, `sleep`, `tmux_alive`, `tmux_kill`, `tomllib`, `codex_command`, `host_tmp` for tests
 * @returns {Promise<Object>} prepared_launch: `{ command, container_id, deferred, await_started, handoff, abort, host_launch }`
 */
export const prepare_host_launch = async ( {
    babysit_id, agent, agent_cmd, launch_env, claude_login, mode = {}, workspace,
    completion_capture, control_id, exit_sentinel, env_exclude = [], tmux_session = null,
    run_workspace = null, unix_sockets = null, host_env = process.env, config = {},
}, {
    roots = HOST_ROOTS,
    self = self_command(),
    stop = stop_host_session,
    sleep = wait,
    tmux_alive = has_session,
    tmux_kill = kill_session,
    tomllib = assert_tomllib,
    codex_command = codex_host_command,
    host_tmp = create_host_tmp,
} = {} ) => {

    const session_dir = host_session_dir( babysit_id, roots )
    const run_dir = host_run_dir( babysit_id, roots )
    const live = {
        capture: capture_dir( completion_capture?.launch_id ),
        control: control_dir( control_id ),
    }
    if( !live.capture || completion_capture.file !== `${ live.capture }/message.json` ) throw new Error( `Invalid completion capture for a host launch` )
    if( !live.control ) throw new Error( `Invalid control id for a host launch` )

    const binary = resolve_host_bin( agent.bin, launch_env.PATH, { run_root: roots.run } )
    if( !binary ) throw new Error( `${ agent.bin } not found on PATH (babysit shims are skipped); install it or fix PATH` )
    const python = resolve_host_bin( `python3`, launch_env.PATH )
    if( !python ) throw new Error( `python3 not found on PATH; host sessions need it for completion capture` )
    const codex = agent.name === `codex`
    if( codex ) tomllib( python )
    const restricted = restricted_mode( mode )
    if( restricted && !run_workspace ) throw new Error( `A host --${ restricted } launch needs its scratch dir` )
    const cwd = restricted ? run_workspace : workspace

    // Only what this launch created goes on failure: never a pre-existing dir
    const created = []
    const cleanup = () => created.reverse().forEach( path => rmSync( path, { recursive: true, force: true } ) )
    const [ , ...agent_args ] = agent_cmd
    const args = restricted && codex ? codex_restricted_args( agent_args, { agent, mode, scratch: run_workspace, control_dir: live.control, launch_env, host_env } ) : agent_args
    // Outlives the try: recorded as host_launch.tmp, removed on abort
    let claude_tmp = null

    try {

        mkdirSync( roots.sessions, { recursive: true, mode: 0o700 } )
        mkdirSync( roots.run, { recursive: true, mode: 0o700 } )
        for( const path of [ session_dir, run_dir, join( session_dir, `receipts` ), join( run_dir, `bin` ), live.capture, live.control ] ) {
            fresh_private_dir( path, created )
        }
        if( restricted ) fresh_scratch( run_workspace, roots, created )
        if( restricted && !codex ) {
            claude_tmp = host_tmp()
            created.push( claude_tmp )
        }

        const paths = {
            bin_dir: join( run_dir, `bin` ),
            account_env: join( session_dir, `account.env` ),
            receipt_dir: join( session_dir, `receipts` ),
            env_file: join( run_dir, `env.sh` ),
            completion_file: completion_capture.file,
            rc_path: join( launch_env.HOME || homedir(), `.babysitrc` ),
        }
        const helper = join( run_dir, `capture.py` )

        // Secrets
        const token = claude_login?.account?.token
        if( token ) write_private_file( paths.account_env, `${ CLAUDE_TOKEN_ENV }=${ token }\n` )

        // Agent-readable helpers
        writeFileSync( join( paths.bin_dir, `claude` ), CLAUDE_SHIM_SOURCE, { mode: 0o700 } )
        if( codex ) writeFileSync( join( paths.bin_dir, `codex` ), CODEX_SHIM_SOURCE, { mode: 0o700 } )
        writeFileSync( join( paths.bin_dir, `babysit` ), `#!/bin/sh\nexec ${ self.map( shell_quote ).join( ` ` ) } "$@"\n`, { mode: 0o700 } )
        writeFileSync( helper, COMPLETION_HELPER_SOURCE, { mode: 0o600 } )

        // Chain the user's own env file, never a parent babysit session's
        const parent_run = [ roots.run, roots.legacy_run ].filter( Boolean ).some( root => launch_env.CLAUDE_ENV_FILE?.startsWith( `${ root }/` ) )
        const user_env_file = parent_run ? null : launch_env.CLAUDE_ENV_FILE || null
        writeFileSync( paths.env_file, claude_env_script( { account_env: paths.account_env, user_env_file, quote: shell_quote } ), { mode: 0o600 } )

        const env = build_host_env( {
            launch_env, claude_login, env_exclude, agent, mode,
            // Babysit settings from the web reach every session, as in a container
            settings: read_settings(),
            ids: { babysit_id, launch_id: completion_capture.launch_id, control_id, exit_sentinel },
            paths: { ...paths, helper, claude_tmp },
        } )
        const sandbox = restricted && !codex
            ? claude_sandbox_overlay( { mode, workspace, scratch: run_workspace, control_dir: live.control, unix_sockets, env: launch_env, host_env } )
            : null
        write_private_file( join( session_dir, `launch.json` ), JSON.stringify( {
            version: 1,
            agent: agent.name,
            cwd,
            python,
            helper,
            command: codex
                ? codex_command( { binary, args, workspace: cwd, launch_env, path: env.PATH } )
                : claude_command( { binary, args, run_dir, mode, python, helper, sandbox, config } ),
            env,
        } ) )

    } catch ( error ) {
        cleanup()
        throw error
    }

    // The pane gets the tmux server's env: the session dir is the only input
    const command = `cd ${ shell_quote( cwd ) } && exec ${ [ ...self, `__host-entry`, session_dir ].map( shell_quote ).join( ` ` ) }`

    let handed_off = false
    let abort_task = null

    return {
        command,
        container_id: null,
        deferred: false,
        // Non-secret record data (session.host_launch)
        host_launch: {
            version: 1,
            python,
            agent_bin: binary,
            roots: { run: run_dir, ...restricted && { scratch: run_workspace }, state: host_state_roots( agent.name, launch_env ) },
            ...claude_tmp && { tmp: claude_tmp },
            ...restricted && { sandbox: { version: 1, unix_sockets: codex ? null : unix_sockets || `filtered` } },
        },

        // The entry writes owned.json as the agent starts
        await_started: async ( { timeout_ms = STARTED_TIMEOUT_MS } = {} ) => {
            for( let waited = 0; waited < timeout_ms; waited += 100 ) {
                if( read_owned( babysit_id, roots ) ) return true
                if( !existsSync( session_dir ) ) return false
                await sleep( 100 )
            }
            return false
        },

        // The monitor owns teardown from here
        handoff: () => {
            handed_off = true
        },

        // Failed launch: stop whatever started, close the pane (it may predate
        // owned.json: entry still starting, or dead early), then remove every file
        abort: () => {
            if( handed_off ) return Promise.resolve()
            abort_task ||= ( async () => {
                if( read_owned( babysit_id, roots ) ) await stop( { babysit_id }, { grace_ms: 2_000 }, { read: id => read_owned( id, roots ) } )
                if( tmux_session && await tmux_alive( tmux_session ) ) await tmux_kill( tmux_session )
                remove_host_session( { babysit_id, completion_capture, control_id, run_workspace: restricted ? run_workspace : null }, roots )
                remove_host_tmp( { host_launch: { tmp: claude_tmp } } )
            } )()
            return abort_task
        },
    }

}
