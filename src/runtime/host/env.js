import { accessSync, constants, statSync } from 'fs'
import { delimiter, join, resolve } from 'path'

import { CLAUDE_TOKEN_ENV, OUTRANKING_ENV } from '../../cli/claude_token.js'
import { second_line } from '../../utils/file_head.js'
import { host_codex_home } from './layout.js'

// Second line of every babysit shim (claude-shim.sh, the host codex shim)
const SHIM_MARKERS = new Set( [ `# Installed ahead of the real claude on PATH.`, `# Installed ahead of the real codex on PATH.` ] )

// Babysit's own state reaches nested babysit runs; every other BABYSIT_* is
// launch-scoped (a parent session's control id, sentinel, modifiers)
const KEPT_BABYSIT = new Set( [ `BABYSIT_HOME`, `BABYSIT_TMUX_SOCKET` ] )

// Leftovers when babysit itself runs inside a Claude Code or tmux session.
// Not a CLAUDE_CODE_* blanket: those are legitimate user settings too.
const PARENT_LEFTOVERS = [ `TMUX`, `TMUX_PANE`, `CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_CODE_SSE_PORT` ]

// Routes that outrank a setup-token. The config dir stays: losing it sends Claude into onboarding.
export const COMPETING_ROUTES = OUTRANKING_ENV.filter( key => key !== `CLAUDE_CONFIG_DIR` )

/**
 * The agent's whole environment, built from the launcher's (after
 * ~/.babysitrc and --env-exclude) and never from the tmux server's. Pure:
 * the judge reuses it for a headless host `claude -p`.
 *
 * Auth: an account puts its setup-token in and scrubs every competing route;
 * a configured route (API key, Bedrock, Vertex, Foundry) passes unchanged.
 *
 * @param {Object} options
 * @param {Object} options.launch_env - Launcher environment
 * @param {Object} [options.claude_login] - resolve_claude_login result: `{ account, route }`
 * @param {string[]} [options.env_exclude] - Variables the session keeps out
 * @param {Object} [options.agent] - Adapter; `extra_env( mode )` is merged in
 * @param {Object} [options.mode] - Launch mode (`yolo`)
 * @param {Object} [options.settings] - Babysit settings from the web (src/settings/store.js): win over exclusions
 * @param {Object} [options.ids] - `{ babysit_id, launch_id, control_id, exit_sentinel }`
 * @param {Object} [options.paths] - `{ bin_dir, account_env, receipt_dir, env_file, completion_file, rc_path, helper, claude_tmp }`
 * @returns {Object} Environment
 */
export const build_host_env = ( { launch_env = {}, claude_login = null, env_exclude = [], agent = null, mode = {}, settings = {}, ids = null, paths = null } = {} ) => {

    const excluded = new Set( env_exclude )
    const dropped = key => excluded.has( key )
        || PARENT_LEFTOVERS.includes( key )
        || key.startsWith( `BABYSIT_` ) && !KEPT_BABYSIT.has( key )
        || key === `AGENT_AUTONOMY_MODE`
    const env = Object.fromEntries( Object.entries( launch_env ).filter( ( [ key, value ] ) => value !== undefined && !dropped( key ) ) )

    // Babysit's own settings, like the container entrypoint: after the exclusions
    Object.assign( env, settings )

    // The selected account wins outright
    const token = claude_login?.account?.token
    if( token ) {
        COMPETING_ROUTES.forEach( key => delete env[ key ] )
        env[ CLAUDE_TOKEN_ENV ] = token
    }

    if( mode.yolo ) env.AGENT_AUTONOMY_MODE = `yolo`
    Object.assign( env, agent?.extra_env?.( mode ) || {} )

    if( ids ) Object.assign( env, {
        BABYSIT_HOST_SESSION: ids.babysit_id,
        BABYSIT_SUPERVISED_SESSION: `1`,
        BABYSIT_EXIT_SENTINEL: ids.exit_sentinel,
        BABYSIT_COMPLETION_LAUNCH_ID: ids.launch_id,
        BABYSIT_CONTROL_ID: ids.control_id,
        BABYSIT_CONTROL_AGENT: agent?.name || `claude`,
        BABYSIT_RECOVERY_IDENTITY: `1`,
    } )

    if( paths ) Object.assign( env, {
        PATH: [ paths.bin_dir, launch_env.PATH ].filter( Boolean ).join( delimiter ),
        BABYSIT_RC_LOADED: `1`,
        BABYSIT_RC_EXCLUDE: env_exclude.join( `,` ),
        BABYSIT_CLAUDE_RC: paths.rc_path,
        BABYSIT_CLAUDE_ACCOUNT_ENV: paths.account_env,
        BABYSIT_COMPLETION_FILE: paths.completion_file,
        BABYSIT_RECEIPT_DIR: paths.receipt_dir,
        // The supervisor recognises its capture prefix by this path
        ...paths.helper && { BABYSIT_CAPTURE_HELPER: paths.helper },
        // Claude sources this before every Bash command: nested claude keeps the account
        CLAUDE_ENV_FILE: paths.env_file,
        // Restricted Claude: a per-session temp dir, not the uid-wide /tmp/claude-$UID
        ...paths.claude_tmp && { CLAUDE_CODE_TMPDIR: paths.claude_tmp },
    } )

    // Explicit beats capture.py's default; Codex reads its own home in place
    if( agent?.name === `codex` ) env.CODEX_HOME = host_codex_home( launch_env )

    return env

}

/**
 * The CLAUDE_ENV_FILE script. Claude Code reads the file named by
 * CLAUDE_ENV_FILE once per session and runs it ahead of every Bash tool
 * command (2.1.332: "Session environment loaded from CLAUDE_ENV_FILE").
 * Claude strips its auth variables from tool shells, so without this a nested
 * `claude` whose login shell puts ~/.local/bin first (stock Ubuntu ~/.profile)
 * silently runs as the user's own /login. Exporting the session token here
 * survives any PATH reordering. The token stays in account.env (secret dir);
 * this file only names it. POSIX sh: Claude may run zsh or bash.
 * @param {Object} options
 * @param {string} options.account_env - Absolute account.env path
 * @param {string} [options.user_env_file] - The user's own CLAUDE_ENV_FILE, sourced first
 * @param {Function} options.quote - Shell quoting
 * @returns {string} Script
 */
export const claude_env_script = ( { account_env, user_env_file = null, quote } ) => [
    `# Babysit host session: nested claude uses this session's account`,
    ...user_env_file ? [ `[ -f ${ quote( user_env_file ) } ] && . ${ quote( user_env_file ) }` ] : [],
    `if [ -f ${ quote( account_env ) } ]; then`,
    `    while IFS= read -r babysit_line || [ -n "$babysit_line" ]; do`,
    `        case "$babysit_line" in ${ CLAUDE_TOKEN_ENV }=?*) export "$babysit_line"; unset ${ COMPETING_ROUTES.join( ` ` ) } ;; esac`,
    `    done < ${ quote( account_env ) }`,
    `    unset babysit_line`,
    `fi`,
    ``,
].join( `\n` )

/** Whether `path` is an executable regular file. */
const executable = path => {
    try {
        if( !statSync( path ).isFile() ) return false
        accessSync( path, constants.X_OK )
        return true
    } catch {
        return false
    }
}

/** Whether `path` is a babysit shim (marker on its second line). */
const is_shim = path => SHIM_MARKERS.has( second_line( path ) )

/**
 * First real executable `name` on PATH: never a babysit shim, never a
 * host session's own bin dir.
 * @param {string} name - Command name
 * @param {string} path - PATH to search
 * @param {Object} [options]
 * @param {string} [options.run_root] - Host run root (`<state>/run`); its dirs are skipped
 * @returns {string|null} Absolute path
 */
export const resolve_host_bin = ( name, path = ``, { run_root = null } = {} ) => {

    const skipped = dir => run_root && resolve( dir ).startsWith( `${ resolve( run_root ) }/` )
    const candidates = path.split( delimiter )
        .filter( dir => dir && dir.startsWith( `/` ) && !skipped( dir ) )
        .map( dir => join( dir, name ) )

    return candidates.find( candidate => executable( candidate ) && !is_shim( candidate ) ) || null

}
