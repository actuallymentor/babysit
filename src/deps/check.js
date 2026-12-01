import { spawnSync } from 'child_process'
import { accessSync, constants, readFileSync } from 'fs'
import { delimiter, join } from 'path'
import { command_exists } from '../utils/exec.js'
import { log } from '../utils/log.js'
import { HOST_LINUX_ONLY } from '../modes/host.js'

// Required dependencies, their install hints, and the runtimes that need them
const REQUIRED_DEPS = [
    { cmd: `docker`, name: `Docker`, hint: `https://docs.docker.com/get-docker/, or run with --host (Linux, experimental)`, runtimes: [ `docker` ] },
    { cmd: `tmux`, name: `tmux`, hint: `brew install tmux (macOS) or apt install tmux (Linux)`, runtimes: [ `docker`, `host` ] },
    { cmd: `git`, name: `git`, hint: `brew install git (macOS) or apt install git (Linux)`, runtimes: [ `docker`, `host` ] },
]

// Host mode runs capture.py on the host python; tomllib-free since 3.9 is enough
const MIN_PYTHON = [ 3, 9 ]

// Claude version the host spike was proven on; older ones only warn
const TESTED_CLAUDE = [ 2, 1, 330 ]

// Second line of babysit's own claude shim (src/docker/assets/claude-shim.sh)
const SHIM_MARKER = `# Installed ahead of the real claude on PATH.`

/**
 * Runtime a command will launch in, for the preflight only. 90%: `--host` on
 * the command line means host; numbered or YAML host resumes keep the Docker
 * preflight (Docker-less host resumes are P4). `resolve_launch` stays the authority.
 * @param {Object} cmd - Parsed command
 * @returns {'host'|'docker'}
 */
export const runtime_hint = cmd => cmd?.flags?.host ? `host` : `docker`

// Dotted version from free text: "2.1.330 (Claude Code)" -> [ 2, 1, 330 ]
const parse_version = text => String( text || `` ).match( /(\d+)\.(\d+)(?:\.(\d+))?/ )?.slice( 1 ).map( part => Number( part || 0 ) ) || null

// a < b, element by element
const older = ( a, b ) => {
    const index = b.findIndex( ( part, i ) => ( a[ i ] || 0 ) !== part )
    return index !== -1 && ( a[ index ] || 0 ) < b[ index ]
}

const second_line_of = path => {
    try {
        return readFileSync( path, `utf8` ).slice( 0, 512 ).split( `\n` )[1] || ``
    } catch {
        return ``
    }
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
export const find_real_claude = ( { env = process.env, is_executable = executable, second_line = second_line_of } = {} ) =>
    String( env.PATH || `` ).split( delimiter ).filter( Boolean )
        .map( dir => join( dir, `claude` ) )
        .find( path => is_executable( path ) && second_line( path ) !== SHIM_MARKER ) || null

const probe = ( cmd, args ) => {
    const { status, stdout } = spawnSync( cmd, args, { encoding: `utf8`, timeout: 10_000, stdio: [ `ignore`, `pipe`, `ignore` ] } )
    return status === 0 ? stdout.trim() : null
}

const missing = ( name, hint ) => {
    log.error( `Missing dependency: ${ name }` )
    log.error( `  Install: ${ hint }` )
    return false
}

/**
 * Check the system dependencies of the runtime a launch resolves to. Docker is
 * never required for host; host needs python3 >= 3.9 and a real claude.
 * @param {Object} [options]
 * @param {'docker'|'host'} [options.runtime='docker'] - From runtime_hint
 * @param {string} [options.platform] - process.platform seam
 * @param {Function} [options.exists] - command_exists seam
 * @param {Function} [options.run] - ( cmd, args ) => stdout|null seam
 * @param {Function} [options.find_claude] - find_real_claude seam
 * @returns {boolean} True if all deps are present
 */
export const check_dependencies = ( {
    runtime = `docker`,
    platform = process.platform,
    exists = command_exists,
    run = probe,
    find_claude = find_real_claude,
} = {} ) => {

    if( runtime === `host` && platform !== `linux` ) {
        log.error( HOST_LINUX_ONLY )
        return false
    }

    // Every check runs so one preflight names everything that is missing
    const results = REQUIRED_DEPS.filter( dep => dep.runtimes.includes( runtime ) )
        .map( dep => exists( dep.cmd ) || missing( dep.name, dep.hint ) )
    if( runtime !== `host` ) return results.every( Boolean )

    const python = parse_version( run( `python3`, [ `-c`, `import sys; print("%d.%d" % sys.version_info[:2])` ] ) )
    if( !python || older( python, MIN_PYTHON ) ) results.push( missing( `python3 >= ${ MIN_PYTHON.join( `.` ) }`, `apt install python3` ) )

    const claude = find_claude()
    if( !claude ) results.push( missing( `claude (the real CLI, not a babysit shim)`, `https://docs.anthropic.com/en/docs/claude-code` ) )
    const claude_version = claude && parse_version( run( claude, [ `--version` ] ) )
    if( claude_version && older( claude_version, TESTED_CLAUDE ) ) {
        log.warn( `claude ${ claude_version.join( `.` ) } is older than ${ TESTED_CLAUDE.join( `.` ) }, the version --host was tested on; run claude update if the session misbehaves.` )
    }

    return results.every( Boolean )

}
