import { spawnSync } from 'child_process'
import { accessSync, constants } from 'fs'
import { delimiter, join } from 'path'
import { command_exists } from '../utils/exec.js'
import { log } from '../utils/log.js'
import { second_line } from '../utils/file_head.js'
import { HOST_LINUX_ONLY } from '../modes/host.js'
import { resolve_host_bin } from '../runtime/host/env.js'
import { RUN_DIR } from '../runtime/host/layout.js'

// Required dependencies, their install hints, and the runtimes that need them
const REQUIRED_DEPS = [
    { cmd: `docker`, name: `Docker`, hint: `https://docs.docker.com/get-docker/, or run with --host (Linux, experimental)`, runtimes: [ `docker` ] },
    { cmd: `tmux`, name: `tmux`, hint: `brew install tmux (macOS) or apt install tmux (Linux)`, runtimes: [ `docker`, `host`, `any` ] },
    { cmd: `git`, name: `git`, hint: `brew install git (macOS) or apt install git (Linux)`, runtimes: [ `docker`, `host`, `any` ] },
]

// Host mode runs capture.py on the host python; tomllib-free since 3.9 is enough
// for Claude. Codex's notify hook parses config.toml, so it needs tomllib (3.11).
const MIN_PYTHON = { claude: [ 3, 9 ], codex: [ 3, 11 ] }

// Flags host Codex relies on (no shared daemon, bearer-authenticated app-server), new in 0.171
const CODEX_CAPABILITIES = [
    { args: [ `--help` ], flag: `--no-daemon` },
    { args: [ `app-server`, `--help` ], flag: `--ws-token-sha256` },
]
const CODEX_HINT = `npm install -g @openai/codex@latest`

// Claude version the host spike was proven on; older ones only warn
const TESTED_CLAUDE = [ 2, 1, 330 ]

// Second line of babysit's own claude shim (src/docker/assets/claude-shim.sh)
const SHIM_MARKER = `# Installed ahead of the real claude on PATH.`

// Verbs that drive Docker themselves, whatever runtime a session uses
const DOCKER_VERBS = new Set( [ `doctor`, `auth` ] )

/**
 * Runtime the up-front preflight checks, before any session is resolved.
 * `--host` typed: host deps now, for a friendly early error. Docker-driving
 * verbs: Docker. Everything else: runtime-neutral (tmux, git); `start` checks
 * the resolved runtime once YAML, stored records and forks have decided it.
 * @param {Object} cmd - Parsed command
 * @returns {'host'|'docker'|'any'}
 */
export const runtime_hint = cmd => {
    if( cmd?.flags?.host ) return `host`
    return DOCKER_VERBS.has( cmd?.verb ) ? `docker` : `any`
}

// Dotted version from free text: "2.1.330 (Claude Code)" -> [ 2, 1, 330 ]
const parse_version = text => String( text || `` ).match( /(\d+)\.(\d+)(?:\.(\d+))?/ )?.slice( 1 ).map( part => Number( part || 0 ) ) || null

// a < b, element by element
const older = ( a, b ) => {
    const index = b.findIndex( ( part, i ) => ( a[ i ] || 0 ) !== part )
    return index !== -1 && ( a[ index ] || 0 ) < b[ index ]
}

const executable = path => {
    try {
        accessSync( path, constants.X_OK )
        return true
    } catch {
        return false
    }
}

/**
 * The first real `claude` on PATH, skipping babysit's own shims.
 * @param {Object} [options]
 * @param {Object} [options.env] - Environment whose PATH is walked
 * @param {Function} [options.is_executable] - Executable check seam
 * @param {Function} [options.second_line] - Reads a file's second line
 * @returns {string|null} Absolute path, or null when none
 */
export const find_real_claude = ( { env = process.env, is_executable = executable, second_line: line_two = second_line } = {} ) =>
    String( env.PATH || `` ).split( delimiter ).filter( Boolean )
        .map( dir => join( dir, `claude` ) )
        .find( path => is_executable( path ) && line_two( path ) !== SHIM_MARKER ) || null

const probe = ( cmd, args ) => {
    const { status, stdout } = spawnSync( cmd, args, { encoding: `utf8`, timeout: 10_000, stdio: [ `ignore`, `pipe`, `ignore` ] } )
    return status === 0 ? stdout.trim() : null
}

const missing = ( name, hint, problem = `Missing dependency: ${ name }` ) => {
    log.error( problem )
    log.error( `  Install: ${ hint }` )
    return false
}

/**
 * The real host `codex`, never a babysit shim or a session's own bin dir.
 * @param {Object} [env] - Environment whose PATH is walked
 * @returns {string|null} Absolute path
 */
export const find_real_codex = ( env = process.env ) => resolve_host_bin( `codex`, env.PATH, { run_root: RUN_DIR } )

/**
 * Host python floor for an agent, probed with what capture.py imports.
 * @param {string|null} agent - Agent name
 * @param {Function} run - ( cmd, args ) => stdout|null
 * @returns {boolean} Present and new enough (logs when not)
 */
const check_python = ( agent, run ) => {

    const floor = MIN_PYTHON[ agent ] || MIN_PYTHON.claude
    // Codex: the tomllib import itself is the proof, whatever the version says
    const imports = agent === `codex` ? `sys, tomllib` : `sys`
    const python = parse_version( run( `python3`, [ `-c`, `import ${ imports }; print("%d.%d" % sys.version_info[:2])` ] ) )
    if( python && !older( python, floor ) ) return true

    return missing( `python3 >= ${ floor.join( `.` ) }`, `apt install python3` )

}

/**
 * Real codex with the host-mode flags. Capability probes, not version numbers.
 * @param {Function} run - ( cmd, args ) => stdout|null
 * @param {Function} find_codex - find_real_codex seam
 * @returns {boolean}
 */
const check_codex = ( run, find_codex ) => {

    const codex = find_codex()
    if( !codex ) return missing( `codex (the real CLI, not a babysit shim)`, CODEX_HINT )

    const absent = CODEX_CAPABILITIES.filter( ( { args, flag } ) => !run( codex, args )?.includes( flag ) )
    if( !absent.length ) return true

    return missing( `codex >= 0.171 for --host (no ${ absent.map( ( { flag } ) => flag ).join( `, ` ) })`, CODEX_HINT )

}

/**
 * Real claude: the agent of a Claude session, only nested claude and the
 * watchdog judge of a Codex one, so there it merely warns.
 * @param {string|null} agent - Agent name
 * @param {Function} run - ( cmd, args ) => stdout|null
 * @param {Function} find_claude - find_real_claude seam
 * @returns {boolean}
 */
const check_claude = ( agent, run, find_claude ) => {

    const claude = find_claude()
    if( !claude && agent === `codex` ) {
        log.warn( `No real claude on PATH: nested claude and the watchdog judge are unavailable in this Codex session.` )
        return true
    }
    if( !claude ) return missing( `claude (the real CLI, not a babysit shim)`, `https://docs.anthropic.com/en/docs/claude-code` )

    const claude_version = parse_version( run( claude, [ `--version` ] ) )
    if( claude_version && older( claude_version, TESTED_CLAUDE ) ) {
        log.warn( `claude ${ claude_version.join( `.` ) } is older than ${ TESTED_CLAUDE.join( `.` ) }, the version --host was tested on; run claude update if the session misbehaves.` )
    }
    return true

}

/**
 * Check the system dependencies of the runtime a launch resolves to. Docker is
 * never required for host; `any` is the runtime-neutral subset. Host Claude needs python3 >= 3.9 and a real claude;
 * host Codex needs python3 >= 3.11 and a real codex >= 0.171 (claude optional). Without an agent
 * (`babysit resume 3 --host` before the record resolves) the agent checks wait: runtime_preflight
 * in start re-checks once the agent is known.
 * @param {Object} [options]
 * @param {'docker'|'host'|'any'} [options.runtime='docker'] - From runtime_hint, or the resolved runtime
 * @param {string|null} [options.agent] - Agent name, when the command names one
 * @param {string} [options.platform] - process.platform seam
 * @param {Function} [options.exists] - command_exists seam
 * @param {Function} [options.run] - ( cmd, args ) => stdout|null seam
 * @param {Function} [options.find_claude] - find_real_claude seam
 * @param {Function} [options.find_codex] - find_real_codex seam
 * @returns {boolean} True if all deps are present
 */
export const check_dependencies = ( {
    runtime = `docker`,
    agent = null,
    platform = process.platform,
    exists = command_exists,
    run = probe,
    find_claude = find_real_claude,
    find_codex = find_real_codex,
} = {} ) => {

    if( runtime === `host` && platform !== `linux` ) {
        log.error( HOST_LINUX_ONLY )
        return false
    }

    // Every check runs so one preflight names everything that is missing
    const results = REQUIRED_DEPS.filter( dep => dep.runtimes.includes( runtime ) )
        .map( dep => exists( dep.cmd ) || missing( dep.name, dep.hint, `${ dep.name } not found` ) )
    if( runtime !== `host` || !agent ) return results.every( Boolean )

    results.push( check_python( agent, run ) )
    if( agent === `codex` ) results.push( check_codex( run, find_codex ) )
    results.push( check_claude( agent, run, find_claude ) )

    return results.every( Boolean )

}
