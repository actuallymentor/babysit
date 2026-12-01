import { spawnSync } from 'child_process'
import { readFileSync } from 'fs'
import { join, resolve } from 'path'

import { codex_host_overrides, parse_codex_config } from '../../agents/setup.js'
import { host_codex_home } from './layout.js'

// Host Codex specifics: the nested-codex shim and the launch command.

// Root subcommands that never start the shared daemon (codex-cli 0.171 --help).
// Anything else positional is a prompt: the interactive TUI.
const PASSTHROUGH_COMMANDS = `agents exec e review login logout mcp mcp-server plugin app-server remote-control completion update doctor sandbox debug apply a queue archive delete migrate-rollouts migrate-nfs-db unarchive cloud exec-server features help`

// Root flags that take a separate value (effort/launch.mjs VALUE_FLAGS)
const VALUE_FLAGS = `-c|--config|--enable|--disable|-i|--image|-m|--model|--local-provider|-p|--profile|-s|--sandbox|-C|--cd|--add-dir|-a|--ask-for-approval`

/**
 * run/<id>/bin/codex. A plain nested `codex` from a tool shell auto-starts
 * Codex's shared app-server daemon: setsid'd, carrying this session's env,
 * outliving the session and serving the user's later codex runs. The
 * interactive forms (no subcommand, a prompt, `resume`, `fork`) get
 * `--no-daemon` unless they dial `--remote` (fatal together). Everything else
 * passes through untouched. Same PATH-reorder gap as the claude shim.
 */
export const CODEX_SHIM_SOURCE = `#!/bin/bash
# Installed ahead of the real codex on PATH.
#
# Babysit host session: interactive codex runs embedded (--no-daemon), so a
# nested codex never leaves a shared daemon behind. Always exec.

# The real codex is the next one on PATH after this directory, never a shim
self_dir="$(cd "\${BASH_SOURCE[0]%/*}" && pwd -P)"
IFS=: read -ra path_entries <<< "$PATH"

is_shim() {
    local first second
    { IFS= read -r first; IFS= read -r second; } < "$1" 2> /dev/null || return 1
    [ "$second" = "# Installed ahead of the real codex on PATH." ]
}

real=""
for entry in "\${path_entries[@]}"; do
    dir="$(cd "$entry" 2> /dev/null && pwd -P)" || continue
    [ "$dir" = "$self_dir" ] && continue
    [ -x "$dir/codex" ] && [ ! -d "$dir/codex" ] || continue
    is_shim "$dir/codex" && continue
    real="$dir/codex"
    break
done

if [ -z "$real" ]; then
    echo "codex: not found on PATH" >&2
    exit 127
fi

# --remote and --no-daemon are fatal together; help needs nothing
for arg in "$@"; do
    case "$arg" in
        --) break ;;
        --remote|--remote=*|--no-daemon|-h|--help|-V|--version) exec "$real" "$@" ;;
    esac
done

# The first positional word decides: a subcommand, or a prompt
command=""
skip=0
for arg in "$@"; do
    if [ "$skip" = 1 ]; then skip=0; continue; fi
    case "$arg" in
        --) break ;;
        ${ VALUE_FLAGS }) skip=1 ;;
        -*) ;;
        *) command="$arg"; break ;;
    esac
done

case " ${ PASSTHROUGH_COMMANDS } " in
    *" $command "*) [ -n "$command" ] && exec "$real" "$@" ;;
esac
exec "$real" --no-daemon "$@"
`

/** The git toplevel of `cwd`, or null outside a repository. */
const git_toplevel = cwd => {
    const result = spawnSync( `git`, [ `-C`, cwd, `rev-parse`, `--show-toplevel` ], { encoding: `utf8`, timeout: 5_000 } )
    return result.status === 0 ? result.stdout.trim() || null : null
}

/** A file's content, empty when missing. */
const read_optional = path => {
    try {
        return readFileSync( path, `utf8` )
    } catch ( error ) {
        if( error.code === `ENOENT` ) return ``
        throw error
    }
}

/**
 * Pin the tool shells' PATH to the agent's own. Codex sources a snapshot of
 * the user's rc (`zsh -lc`/`bash -lc`), and a stock rc prepends ~/.local/bin,
 * so the session's babysit/codex/claude shims lost to the user's installs
 * (live, codex 0.172). An explicit `shell_environment_policy.set` is applied
 * after that snapshot. A user's own `set.PATH` wins.
 * @param {string} raw_config - Host config.toml content
 * @param {string} [path] - Agent PATH (run/<id>/bin first)
 * @returns {string[]} `-c` pair, or none
 */
const shell_path_override = ( raw_config, path ) => {
    if( !path ) return []
    const set = parse_codex_config( raw_config ).shell_environment_policy?.set
    if( set && typeof set === `object` && set.PATH !== undefined ) return []
    return [ `-c`, `shell_environment_policy.set.PATH=${ JSON.stringify( path ) }` ]
}

/**
 * The host Codex command: the real binary, the first-run overrides read from
 * the user's own config.toml, then build_agent_command's args. Root `-c`
 * works ahead of `resume <id>`. Trusts the workspace and its git toplevel
 * (Codex keys trust on the repository root).
 * @param {Object} options
 * @param {string} options.binary - Real codex
 * @param {string[]} options.args - Agent args (build_agent_command minus [0])
 * @param {string} options.workspace - Agent cwd (the clone for --clone)
 * @param {Object} options.launch_env - Launch environment (CODEX_HOME, HOME)
 * @param {string} [options.path] - Agent PATH, pinned for tool shells
 * @param {Object} [seams] - `read`, `toplevel` for tests
 * @returns {string[]} Command
 */
export const codex_host_command = ( { binary, args, workspace, launch_env, path }, { read = read_optional, toplevel = git_toplevel } = {} ) => {
    const raw_config = read( join( host_codex_home( launch_env ), `config.toml` ) )
    const top = toplevel( workspace )
    const workspaces = [ resolve( workspace ), top && resolve( top ) ]
    return [ binary, ...codex_host_overrides( raw_config, { workspaces } ), ...shell_path_override( raw_config, path ), ...args ]
}

/**
 * Throw unless `python` imports tomllib (3.11+). capture.py's notify chain
 * needs it; without it completion observation fails and the session dies.
 * @param {string} python - Absolute interpreter
 * @param {Object} [seams] - `run` for tests
 */
export const assert_tomllib = ( python, { run = spawnSync } = {} ) => {
    const result = run( python, [ `-I`, `-c`, `import tomllib` ], { encoding: `utf8`, timeout: 10_000 } )
    if( result.status !== 0 ) throw new Error( `Host Codex sessions need python >= 3.11 (tomllib); ${ python } has none` )
}
