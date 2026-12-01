import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'

import { add_completion_hooks, COMPLETION_HELPER_SOURCE } from '../../agents/completion_capture.js'
import { CLAUDE_SHIM_SOURCE } from '../../docker/assets/claude_shim.js'
import { shell_quote } from '../../docker/run.js'
import { self_command } from '../../utils/run_babysit.js'
import { CLAUDE_TOKEN_ENV } from '../../cli/claude_token.js'
import { has_session, kill_session } from '../../tmux/session.js'
import { assert_private_dir, write_private_file } from './private_fs.js'
import { build_host_env, claude_env_script, resolve_host_bin } from './env.js'
import { HOST_ROOTS, capture_dir, control_dir, host_run_dir, host_session_dir, host_state_roots } from './layout.js'
import { CODEX_SHIM_SOURCE, assert_tomllib, codex_host_command } from './codex.js'
import { read_owned, remove_host_session, stop_host_session } from './teardown.js'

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
 * The host Claude command: the settings overlay carries the completion hooks
 * (merged with the user's) and, under --yolo only, the bypass dialog skip.
 * @param {Object} options - `binary`, `args`, `run_dir`, `mode`, `python`, `helper`
 * @returns {string[]} Command
 */
const claude_command = ( { binary, args, run_dir, mode, python, helper } ) => {
    const settings = join( run_dir, `claude-settings.json` )
    const overlay = add_completion_hooks( mode.yolo ? { skipDangerousModePermissionPrompt: true } : {}, `claude`, { python, helper } )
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
 *
 * @param {Object} options
 * @param {string} options.babysit_id - Session id
 * @param {Object} options.agent - Adapter (Claude or Codex)
 * @param {string[]} options.agent_cmd - build_agent_command output; [0] is replaced by the real binary
 * @param {Object} options.launch_env - Launcher env after ~/.babysitrc and --env-exclude
 * @param {Object} options.claude_login - resolve_claude_login result
 * @param {Object} options.mode - Launch mode
 * @param {string} options.workspace - Agent cwd (the clone for --clone)
 * @param {{ launch_id: string, file: string }} options.completion_capture - Capture ids
 * @param {string} options.control_id - Control queue id
 * @param {string} options.exit_sentinel - Pane exit marker id
 * @param {string} [options.tmux_session] - Pane session name, killed on abort
 * @param {string[]} [options.env_exclude] - Excluded variables
 * @param {Object} [seams] - `roots`, `self`, `stop`, `sleep`, `tmux_alive`, `tmux_kill`, `tomllib`, `codex_command` for tests
 * @returns {Promise<Object>} prepared_launch: `{ command, container_id, deferred, await_started, handoff, abort, host_launch }`
 */
export const prepare_host_launch = async ( {
    babysit_id, agent, agent_cmd, launch_env, claude_login, mode = {}, workspace,
    completion_capture, control_id, exit_sentinel, env_exclude = [], tmux_session = null,
}, {
    roots = HOST_ROOTS,
    self = self_command(),
    stop = stop_host_session,
    sleep = wait,
    tmux_alive = has_session,
    tmux_kill = kill_session,
    tomllib = assert_tomllib,
    codex_command = codex_host_command,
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

    // Only what this launch created goes on failure: never a pre-existing dir
    const created = []
    const cleanup = () => created.reverse().forEach( path => rmSync( path, { recursive: true, force: true } ) )
    const [ , ...args ] = agent_cmd

    try {

        mkdirSync( roots.sessions, { recursive: true, mode: 0o700 } )
        mkdirSync( roots.run, { recursive: true, mode: 0o700 } )
        for( const path of [ session_dir, run_dir, join( session_dir, `receipts` ), join( run_dir, `bin` ), live.capture, live.control ] ) {
            fresh_private_dir( path, created )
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
        const user_env_file = launch_env.CLAUDE_ENV_FILE?.startsWith( `${ roots.run }/` ) ? null : launch_env.CLAUDE_ENV_FILE || null
        writeFileSync( paths.env_file, claude_env_script( { account_env: paths.account_env, user_env_file, quote: shell_quote } ), { mode: 0o600 } )

        const env = build_host_env( {
            launch_env, claude_login, env_exclude, agent, mode,
            ids: { babysit_id, launch_id: completion_capture.launch_id, control_id, exit_sentinel },
            paths: { ...paths, helper },
        } )
        write_private_file( join( session_dir, `launch.json` ), JSON.stringify( {
            version: 1,
            agent: agent.name,
            cwd: workspace,
            python,
            helper,
            command: codex ? codex_command( { binary, args, workspace, launch_env, path: env.PATH } ) : claude_command( { binary, args, run_dir, mode, python, helper } ),
            env,
        } ) )

    } catch ( error ) {
        cleanup()
        throw error
    }

    // The pane gets the tmux server's env: the session dir is the only input
    const command = `cd ${ shell_quote( workspace ) } && exec ${ [ ...self, `__host-entry`, session_dir ].map( shell_quote ).join( ` ` ) }`

    let handed_off = false
    let abort_task = null

    return {
        command,
        container_id: null,
        deferred: false,
        // Non-secret record data (session.host_launch)
        host_launch: { version: 1, python, agent_bin: binary, roots: { run: run_dir, state: host_state_roots( agent.name, launch_env ) } },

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
                remove_host_session( { babysit_id, completion_capture, control_id }, roots )
            } )()
            return abort_task
        },
    }

}
