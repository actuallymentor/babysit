import { spawnSync } from 'child_process'
import { randomBytes } from 'crypto'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { basename, dirname, isAbsolute, join, resolve } from 'path'

import { CODEX_PERMISSION_PROFILE } from '../../agents/codex.js'
import { parse_codex_config } from '../../agents/setup.js'
import { BABYSIT_DIR } from '../../utils/paths.js'
import { resolve_host_bin } from './env.js'
import { assert_private_dir, remove_tree } from './private_fs.js'
import { HOST_ROOTS, host_codex_home, scratch_dir } from './layout.js'

// Host mudbox + sandbox ("restricted"): the agent's own OS sandbox, not
// isolation. The agent runs as the user; these are guard rails.
//
// | Mode    | Agent cwd           | Writes                           | Project (W)           |
// | ------- | ------------------- | -------------------------------- | --------------------- |
// | mudbox  | scratch (per thread) | scratch + own control dir        | read-only             |
// | sandbox | scratch (per thread) | scratch + own control dir        | none attached         |
//
// Both: one secret list denied to sandboxed commands and the agent's read tools,
// MCP off (Claude), nested claude unsupported (its credentials are denied).

export { scratch_dir }

const PROBE_TIMEOUT_MS = 10_000
// Claude's policy dir: managed-settings.json + managed-settings.d/*.json
const MANAGED_DIR = `/etc/claude-code`

const INSTALL_HINT = `sudo apt-get install -y bubblewrap socat (Fedora: sudo dnf install -y bubblewrap socat; Arch: sudo pacman -S bubblewrap socat)`
const USERNS_HINT = `Unprivileged user namespaces are blocked for bwrap. On Ubuntu 24.04+, install and load the bwrap-userns-restrict AppArmor profile (apparmor >= 4.0), or use Docker (drop --host).`

// bwrap's smallest useful sandbox, and the nested user namespace Claude's
// apply-seccomp step needs (p3-spike Q3: fails exactly where Claude does)
const BWRAP_BASE = [ `--ro-bind`, `/`, `/`, `--dev`, `/dev`, `--proc`, `/proc`, `--unshare-user`, `--unshare-net`, `--` ]

/**
 * Which restricted mode a launch runs in; only host launches have one.
 * @param {Object} mode - Launch mode
 * @returns {'mudbox'|'sandbox'|null}
 */
export const restricted_mode = mode => {
    if( !mode?.host ) return null
    if( mode.mudbox ) return `mudbox`
    if( mode.sandbox ) return `sandbox`
    return null
}

/**
 * A path's canonical form: the deepest existing ancestor through realpath,
 * the missing rest appended, so a symlinked parent of a not-yet-created dir
 * still resolves to where it would really land.
 */
const real = path => {
    const absolute = resolve( path )
    try {
        return realpathSync( absolute )
    } catch {
        const parent = dirname( absolute )
        if( parent === absolute ) return absolute
        return join( real( parent ), basename( absolute ) )
    }
}

/** `inner` is `outer` or lies under it, compared as canonical paths. */
const within = ( inner, outer ) => {
    const [ a, b ] = [ real( inner ), real( outer ) ]
    return a === b || a.startsWith( `${ b }/` )
}

/** The unix socket path of a `unix://` DOCKER_HOST. */
const docker_host_socket = value => value?.startsWith( `unix://` ) ? value.slice( `unix://`.length ) : null

/** Every `unix:path=` socket in a D-Bus address list (`abstract=` has no file). */
const dbus_sockets = value => ( value || `` ).split( `;` )
    .filter( address => address.startsWith( `unix:` ) )
    .flatMap( address => address.slice( `unix:`.length ).split( `,` ) )
    .filter( pair => pair.startsWith( `path=` ) )
    .map( pair => pair.slice( `path=`.length ) )

/** One env's share of the secret list (see secret_paths). */
const env_secret_paths = ( env, uid, babysit_dir ) => {

    const home = env.HOME || homedir()
    const claude_config = env.CLAUDE_CONFIG_DIR || join( home, `.claude` )
    const data_home = isAbsolute( env.XDG_DATA_HOME || `` ) ? env.XDG_DATA_HOME : join( home, `.local`, `share` )

    const paths = [
        babysit_dir,
        join( home, `.babysitrc` ),
        join( home, `.ssh` ),
        join( home, `.docker` ),
        join( claude_config, `.credentials.json` ),
        join( host_codex_home( env ), `auth.json` ),
        join( data_home, `opencode`, `auth.json` ),
        join( env.TMUX_TMPDIR || `/tmp`, `tmux-${ uid }` ),
        `/run/user/${ uid }`,
        `/var/run/docker.sock`,
        `/run/docker.sock`,
        docker_host_socket( env.DOCKER_HOST ),
        ...dbus_sockets( env.DBUS_SESSION_BUS_ADDRESS ),
        env.SSH_AUTH_SOCK && dirname( env.SSH_AUTH_SOCK ),
    ]

    return [ ...new Set( paths.filter( path => path && isAbsolute( path ) ).map( path => resolve( path ) ) ) ]

}

/**
 * The one secret list: denyRead and Read() deny for Claude, `deny` entries in
 * Codex's permission profile. Credentials, babysit's own state, and every
 * endpoint that reaches outside the sandbox (tmux servers, the user bus,
 * Docker, ssh-agent). Derived from the launch env and the launcher's own,
 * unfiltered one: `--env-exclude SSH_AUTH_SOCK` hides the variable, never
 * the socket.
 * @param {Object} [options]
 * @param {Object} [options.env] - Launch environment
 * @param {Object} [options.host_env] - Launcher env before --env-exclude
 * @param {number} [options.uid] - User id
 * @param {string} [options.babysit_dir] - BABYSIT_HOME-aware babysit dir
 * @returns {string[]} Absolute paths, unique
 */
export const secret_paths = ( { env = process.env, host_env = env, uid = process.getuid(), babysit_dir = BABYSIT_DIR } = {} ) => {
    const paths = [ env, host_env ].flatMap( source => env_secret_paths( source, uid, babysit_dir ) )
    return [ ...new Set( paths ) ]
}

// Restricted Claude's per-session temp root (CLAUDE_CODE_TMPDIR). Claude
// 2.1.332 falls back to the shared /tmp/claude-$UID once
// `<CLAUDE_CODE_TMPDIR>/claude-<uid>` passes 44 bytes (AF_UNIX limit), so
// this stays short: /tmp/bsy-<8 hex>/claude-1000 is 29
const HOST_TMP = /^\/tmp\/bsy-[0-9a-f]{8}$/
const HOST_TMP_ATTEMPTS = 8

/**
 * Create a fresh 0700 `/tmp/bsy-<8 hex>`; a taken name (planted or a
 * neighbour's) is never reused, a new one is drawn.
 * @param {Object} [seams] - `random` (→ 8 hex chars) for tests
 * @returns {string} The path
 */
export const create_host_tmp = ( { random = () => randomBytes( 4 ).toString( `hex` ) } = {} ) => {

    for( let attempt = 0; attempt < HOST_TMP_ATTEMPTS; attempt++ ) {
        const path = `/tmp/bsy-${ random() }`
        if( !HOST_TMP.test( path ) ) throw new Error( `Invalid host temp dir name: ${ path }` )
        try {
            mkdirSync( path, { mode: 0o700 } )
        } catch ( error ) {
            if( error.code === `EEXIST` ) continue
            throw error
        }
        chmodSync( path, 0o700 )
        return assert_private_dir( path )
    }

    throw new Error( `Could not create a private host temp dir under /tmp` )

}

/**
 * Remove a session's recorded temp root (`host_launch.tmp`). Only the exact
 * `/tmp/bsy-<8 hex>` shape, and only a real directory of ours: a planted
 * link or foreign dir is left alone.
 * @param {Object} session - Session record (or `{ host_launch }`)
 * @returns {boolean} Whether it was removed
 */
export const remove_host_tmp = session => {

    const path = session?.host_launch?.tmp
    if( typeof path !== `string` || !HOST_TMP.test( path ) ) return false

    let status = null
    try {
        status = lstatSync( path )
    } catch {
        return false
    }
    if( status.isSymbolicLink() || !status.isDirectory() || status.uid !== process.getuid() ) return false

    remove_tree( path )
    return true

}

/**
 * The secret list as Codex's profile can take it. Its bwrap mounts over every
 * `deny` entry, so a missing path, or one behind a symlinked dir
 * (`/var/run` → `/run`), fails the whole sandbox: "bwrap: Can't create file
 * at /var/run/docker.sock" (chonki p3e2e). Keep existing paths, resolved;
 * drop any inside another. A secret created after launch is not covered.
 * @param {string[]} paths - secret_paths()
 * @param {Object} [seams] - `real` (realpath, throws when missing)
 * @returns {string[]}
 */
export const codex_deny_paths = ( paths, { real: real_path = realpathSync } = {} ) => {
    const resolved = [ ...new Set( paths.flatMap( path => {
        try {
            return [ real_path( path ) ]
        } catch {
            return []
        }
    } ) ) ]
    return resolved.filter( path => !resolved.some( other => other !== path && path.startsWith( `${ other }/` ) ) )
}

// Permission rules take `//abs` for absolute paths (single slash = settings-relative)
const rule_path = path => `/${ path }`

/**
 * The Claude `--settings` overlay for a restricted launch. Arrays merge with
 * the user's settings and deny always wins, so user allows can't reopen it.
 * @param {Object} options
 * @param {Object} options.mode - Launch mode
 * @param {string} options.workspace - Project dir (W)
 * @param {string} options.scratch - Agent cwd (S)
 * @param {string} options.control_dir - This session's control queue dir
 * @param {'filtered'|'open'} [options.unix_sockets] - Readiness probe result
 * @param {Object} [options.env] - Launch environment
 * @param {Object} [options.host_env] - Launcher env before --env-exclude (secret_paths)
 * @param {number} [options.uid] - User id
 * @param {string} [options.babysit_dir] - Babysit dir
 * @returns {Object} Settings
 */
export const claude_sandbox_overlay = ( { mode, workspace, scratch, control_dir, unix_sockets = `filtered`, env = process.env, host_env = env, uid = process.getuid(), babysit_dir = BABYSIT_DIR } ) => {

    const mudbox = restricted_mode( mode ) === `mudbox`
    const secrets = secret_paths( { env, host_env, uid, babysit_dir } )

    return {
        sandbox: {
            enabled: true,
            failIfUnavailable: true,
            allowUnsandboxedCommands: false,
            autoAllowBashIfSandboxed: true,
            filesystem: {
                denyRead: secrets,
                allowWrite: [ control_dir ].filter( Boolean ),
                denyWrite: mudbox ? [ workspace ] : [],
            },
            // No seccomp socket filter on this kernel: sockets stay open, so
            // the secret list hides their dirs instead (p3-spike Q4)
            network: unix_sockets === `open` ? { allowAllUnixSockets: true } : {},
        },
        permissions: {
            blockWritesOutsideWorkingDirectories: true,
            deny: [
                ...secrets.flatMap( path => [ `Read(${ rule_path( path ) })`, `Read(${ rule_path( path ) }/**)` ] ),
                `mcp__*`,
                // Bypass mode lets the Write tool rewrite cwd settings (p3-spike Q1)
                `Edit(${ rule_path( scratch ) }/.claude/**)`,
                `Edit(${ rule_path( scratch ) }/.mcp.json)`,
                ...mudbox ? [ `Edit(${ rule_path( workspace ) }/**)` ] : [],
            ],
        },
    }

}

/** A settings file as an object, null when missing or unreadable. */
const read_json = path => {
    try {
        return JSON.parse( readFileSync( path, `utf8` ) )
    } catch {
        return null
    }
}

/** A dir's entry names, [] when missing or unreadable. */
const list_dir = path => {
    try {
        return readdirSync( path )
    } catch {
        return []
    }
}

const non_empty = value => Array.isArray( value ) ? value.length > 0 : Boolean( value )

// File-tool allow rules double as sandbox write grants: only ones that stay
// inside the scratch (relative to cwd, or `//abs` under it) pass
const WRITE_TOOL_RULE = /^(?:Edit|Write|MultiEdit|NotebookEdit)\((.*)\)$/s
const widening_write_rule = ( rule, scratch ) => {
    const [ , specifier ] = typeof rule === `string` && rule.match( WRITE_TOOL_RULE ) || []
    if( specifier === undefined ) return false
    if( specifier.startsWith( `//` ) ) return !scratch || !within( specifier.slice( 1 ), scratch )
    if( /^[/~]/.test( specifier ) ) return true
    return specifier.split( `/` ).includes( `..` )
}

// What in a settings file would widen the overlay, and what it does
const SETTINGS_REFUSALS = [
    [ `sandbox.excludedCommands`, s => non_empty( s?.sandbox?.excludedCommands ), `runs commands outside the sandbox` ],
    [ `sandbox.filesystem.disabled`, s => s?.sandbox?.filesystem?.disabled === true, `turns filesystem enforcement off` ],
    [ `sandbox.filesystem.allowWrite`, s => non_empty( s?.sandbox?.filesystem?.allowWrite ), `widens sandboxed writes` ],
    [ `sandbox.filesystem.allowRead`, s => non_empty( s?.sandbox?.filesystem?.allowRead ), `re-opens denied reads (it outranks denyRead)` ],
    [ `permissions.additionalDirectories`, s => non_empty( s?.permissions?.additionalDirectories ), `adds writable working directories` ],
    [ `permissions.allow`, ( s, { scratch } ) => [ s?.permissions?.allow ].flat().some( rule => widening_write_rule( rule, scratch ) ), `grants file-tool writes outside the scratch dir (they become sandbox write grants)` ],
]

// Managed settings outrank --settings
const MANAGED_REFUSALS = [
    [ `sandbox.enabled`, s => s?.sandbox?.enabled === false, `turns the sandbox off` ],
    [ `sandbox.allowUnsandboxedCommands`, s => s?.sandbox?.allowUnsandboxedCommands === true, `lets commands leave the sandbox` ],
]

/**
 * Every managed settings file Claude loads from a policy dir:
 * managed-settings.json, then managed-settings.d/*.json (sorted, no dotfiles).
 * A `.json` path is taken as the file itself.
 */
const managed_files = ( dir, list ) => {
    if( dir.endsWith( `.json` ) ) return [ dir ]
    const drop_in = join( dir, `managed-settings.d` )
    const names = list( drop_in ).filter( name => name.endsWith( `.json` ) && !name.startsWith( `.` ) ).sort()
    return [ join( dir, `managed-settings.json` ), ...names.map( name => join( drop_in, name ) ) ]
}

/**
 * A Claude settings key that would undo the restricted overlay: the user's
 * settings.json, the scratch dir's project settings, and every managed
 * source (the policy dir, its drop-ins, CLAUDE_CODE_MANAGED_SETTINGS_PATH).
 * @param {Object} options
 * @param {string} options.scratch - Agent cwd (its .claude/ applies)
 * @param {Object} [options.env] - Launch environment
 * @param {Function} [options.read] - Path → parsed JSON or null
 * @param {Function} [options.list] - Dir → entry names
 * @param {string} [options.managed] - Managed policy dir
 * @returns {string|null} Refusal naming the file and key
 */
export const claude_settings_refusal = ( { scratch, env = process.env, read = read_json, list = list_dir, managed = MANAGED_DIR } ) => {

    const config = env.CLAUDE_CONFIG_DIR || join( env.HOME || homedir(), `.claude` )
    const managed_dirs = [ managed, env.CLAUDE_CODE_MANAGED_SETTINGS_PATH ].filter( dir => dir && isAbsolute( dir ) )
    const files = [
        ...managed_dirs.flatMap( dir => managed_files( dir, list ) ).map( path => [ path, [ ...MANAGED_REFUSALS, ...SETTINGS_REFUSALS ] ] ),
        [ join( config, `settings.json` ), SETTINGS_REFUSALS ],
        ...scratch ? [ `settings.json`, `settings.local.json` ].map( name => [ join( scratch, `.claude`, name ), SETTINGS_REFUSALS ] ) : [],
    ]

    for( const [ path, rules ] of files ) {
        const settings = read( path )
        if( !settings ) continue
        const hit = rules.find( ( [ , test ] ) => test( settings, { scratch } ) )
        if( hit ) return `${ path } sets ${ hit[ 0 ] }, which ${ hit[ 2 ] }; host --sandbox/--mudbox refuses it. Remove the key or use Docker (drop --host).`
    }

    return null

}

/**
 * The user's Codex config.toml, parsed; null when missing. Invalid TOML
 * throws line and column only: parser excerpts may contain secrets.
 */
const read_codex_config = path => {
    let raw
    try {
        raw = readFileSync( path, `utf8` )
    } catch ( error ) {
        if( error.code === `ENOENT` ) return null
        throw error
    }
    return parse_codex_config( raw )
}

/** Configured MCP servers that would start (`enabled = false` ones don't). */
const active_mcp_servers = config => Object.entries( config.mcp_servers || {} )
    .filter( ( [ , server ] ) => server?.enabled !== false )
    .map( ( [ name ] ) => name )

/**
 * A Codex config.toml setting that would undo the restricted profile:
 * - `sandbox_mode` (top level or the active profile) silently wins over
 *   `default_permissions`, like `-s` does (p3-spike Q6)
 * - an existing `[permissions.babysit]` would mix with the one babysit passes
 * - MCP servers: their tools run outside Codex's sandbox
 * A user `default_permissions` is fine: the launch's `-c` replaces it.
 * @param {Object} [options]
 * @param {Object} [options.env] - Launch environment (CODEX_HOME, HOME)
 * @param {Function} [options.read] - Path → parsed TOML or null
 * @returns {string|null} Refusal naming the file and key
 */
export const codex_config_refusal = ( { env = process.env, read = read_codex_config } = {} ) => {

    const path = join( host_codex_home( env ), `config.toml` )
    let config
    try {
        config = read( path )
    } catch ( error ) {
        return `${ path }: ${ error.message }`
    }
    if( !config ) return null

    const refuse = key => `${ path } sets ${ key }, which overrides babysit's Codex permission profile; host --sandbox/--mudbox refuses it. Remove the key or use Docker (drop --host).`
    if( config.permissions?.[ CODEX_PERMISSION_PROFILE ] !== undefined ) return refuse( `[permissions.${ CODEX_PERMISSION_PROFILE }]` )
    if( config.sandbox_mode !== undefined ) return refuse( `sandbox_mode` )
    const profile = typeof config.profile === `string` ? config.profile : null
    if( profile && config.profiles?.[ profile ]?.sandbox_mode !== undefined ) return refuse( `profiles.${ profile }.sandbox_mode` )

    const mcp = active_mcp_servers( config )
    if( mcp.length ) return `${ path } configures MCP servers (${ mcp.join( `, ` ) }), whose tools run outside Codex's sandbox; host --sandbox/--mudbox refuses them. Remove or disable them (enabled = false), or use Docker (drop --host).`

    return null

}

// Passthrough a restricted launch accepts: model and effort, nothing else
const CODEX_CONFIG_KEYS = /^\s*(?:model|model_reasoning_effort)\s*=/

const ALLOWED_PASSTHROUGH = {
    claude: { values: [ `--model`, `--effort` ], configs: [] },
    codex: { values: [ `-m`, `--model` ], configs: [ `-c`, `--config` ] },
}

/**
 * Restricted launches take an allowlist of passthrough args only: anything
 * else could widen the sandbox (`--add-dir`, `--settings`, `-s`, `--yolo`…).
 * @param {Object} options
 * @param {string} options.agent - Agent name
 * @param {string[]} [options.passthrough] - Args after `--`
 * @returns {string|null} Refusal naming the first disallowed arg
 */
export const restricted_passthrough_refusal = ( { agent, passthrough = [] } ) => {

    const allowed = ALLOWED_PASSTHROUGH[ agent ]
    const refuse = arg => `Host --sandbox/--mudbox only passes ${ agent } model and effort options through; refusing ${ JSON.stringify( arg ) }.`
    if( !allowed ) return passthrough.length ? refuse( passthrough[ 0 ] ) : null

    for( let index = 0; index < passthrough.length; index++ ) {

        const arg = passthrough[ index ]
        const equal = arg.indexOf( `=` )
        const [ name, attached ] = arg.startsWith( `--` ) && equal > 0 ? [ arg.slice( 0, equal ), arg.slice( equal + 1 ) ] : [ arg, undefined ]

        // `-mgpt-6` (Codex's attached short form)
        if( agent === `codex` && /^-m./.test( arg ) ) continue

        if( allowed.values.includes( name ) ) {
            if( attached === undefined && index + 1 >= passthrough.length ) return refuse( arg )
            if( attached === undefined ) index++
            continue
        }

        if( allowed.configs.includes( name ) ) {
            const value = attached ?? passthrough[ index + 1 ]
            if( !CODEX_CONFIG_KEYS.test( value || `` ) ) return refuse( `${ arg }${ attached === undefined && value ? ` ${ value }` : `` }` )
            if( attached === undefined ) index++
            continue
        }

        return refuse( arg )

    }

    return null

}

/** spawnSync, bounded; never throws. */
const run_probe = ( command, args, { env } = {} ) => {
    const result = spawnSync( command, args, { env, encoding: `utf8`, timeout: PROBE_TIMEOUT_MS, stdio: [ `ignore`, `pipe`, `pipe` ] } )
    return { status: result.status, stderr: result.stderr || result.error?.message || `` }
}

/**
 * The git work tree holding `dir` (its nearest existing ancestor: scratch
 * may not exist yet), or null. Never throws; no git, no answer.
 */
const scratch_repo = dir => {
    let probe = dir
    while( probe !== dirname( probe ) && !existsSync( probe ) ) probe = dirname( probe )
    const result = spawnSync( `git`, [ `-C`, probe, `rev-parse`, `--show-toplevel` ], { encoding: `utf8`, timeout: PROBE_TIMEOUT_MS, stdio: [ `ignore`, `pipe`, `ignore` ] } )
    return result.status === 0 ? result.stdout.trim() || null : null
}

const first_line = text => ( text || `` ).trim().split( `\n` ).find( Boolean ) || `no output`

/**
 * Whether a restricted host launch can run here, and in which unix-socket mode.
 * Fails closed: a wrong "filtered" would break every Bash call, never open one.
 *
 * - paths: the state root must sit
 *   outside the babysit dir (the agent can't read the latter) and outside any
 *   git work tree (both agents load project config from the repo root up:
 *   Codex `.codex/config.toml` MCP servers, Claude `.claude/settings*.json`
 *   read grants). Mudbox only: scratch and project must not nest
 * - Claude: settings refusals, bwrap + socat on PATH, a base bwrap sandbox,
 *   then a nested user namespace (apply-seccomp's need); without it unix
 *   sockets stay open (`allowAllUnixSockets`) and their dirs are denied
 * - Codex: config refusals, then `codex sandbox -P :workspace` itself
 *
 * @param {Object} options
 * @param {string|Object} options.agent - Agent name (or an adapter)
 * @param {Object} options.mode - Launch mode
 * @param {string} options.workspace - Project dir
 * @param {string} options.scratch - Agent cwd to be
 * @param {Object} options.launch_env - Launch environment
 * @param {Object} [seams] - `roots`, `babysit_dir`, `run`, `which`, `read_settings`, `read_codex`, `temp`, `repo` for tests
 * @returns {Promise<{ ok: boolean, error?: string, unix_sockets?: 'filtered'|'open' }>}
 */
export const restricted_readiness = async ( { agent, mode, workspace, scratch, launch_env = process.env }, {
    roots = HOST_ROOTS,
    babysit_dir = BABYSIT_DIR,
    run = run_probe,
    which = name => resolve_host_bin( name, launch_env.PATH || ``, { run_root: roots.run } ),
    read_settings = read_json,
    read_codex = read_codex_config,
    temp = () => mkdtempSync( join( tmpdir(), `babysit-sandbox-probe-` ) ),
    repo = scratch_repo,
} = {} ) => {

    const fail = error => ( { ok: false, error } )
    const name = agent?.name || agent

    if( !restricted_mode( mode ) ) return fail( `Not a host --sandbox/--mudbox launch.` )
    if( ![ `claude`, `codex` ].includes( name ) ) return fail( `${ name } has no OS sandbox on the host; --sandbox/--mudbox need Docker or Claude/Codex.` )

    // Path overlap: each would let the sandbox either reach the project or hide itself
    const state = [ roots.run, roots.scratch ].find( root => root && within( root, babysit_dir ) )
    if( state ) return fail( `The host state dir ${ state } lies inside the babysit dir ${ babysit_dir }, which restricted agents can't read. Set XDG_STATE_HOME elsewhere.` )
    // Mudbox only: a sandbox has no project attached
    if( restricted_mode( mode ) === `mudbox` && workspace && scratch && ( within( scratch, workspace ) || within( workspace, scratch ) ) ) {
        return fail( `The mudbox scratch dir ${ scratch } and the project ${ workspace } overlap; run from another directory.` )
    }
    const repo_root = scratch && repo( dirname( scratch ) )
    if( repo_root ) return fail( `The XDG state dir is inside a git repository (${ repo_root }); project config there would apply to the sandbox. Set XDG_STATE_HOME outside it.` )

    if( name === `codex` ) {
        const refusal = codex_config_refusal( { env: launch_env, read: read_codex } )
        if( refusal ) return fail( refusal )
        const codex = which( `codex` )
        if( !codex ) return fail( `codex not found on PATH.` )
        const dir = temp()
        try {
            const probe = run( codex, [ `sandbox`, `-P`, `:workspace`, `-C`, dir, `--`, `true` ], { env: launch_env } )
            if( probe.status !== 0 ) return fail( `Codex's sandbox does not work here (${ first_line( probe.stderr ) }). ${ USERNS_HINT }` )
        } finally {
            rmSync( dir, { recursive: true, force: true } )
        }
        return { ok: true }
    }

    const refusal = claude_settings_refusal( { scratch, env: launch_env, read: read_settings } )
    if( refusal ) return fail( refusal )

    const bwrap = which( `bwrap` )
    const missing = [ !bwrap && `bubblewrap`, !which( `socat` ) && `socat` ].filter( Boolean )
    if( missing.length ) return fail( `Claude's sandbox needs bubblewrap and socat (missing: ${ missing.join( `, ` ) }). Install: ${ INSTALL_HINT }` )

    const base = run( bwrap, [ ...BWRAP_BASE, `true` ], { env: launch_env } )
    if( base.status !== 0 ) return fail( `bwrap cannot create a sandbox here (${ first_line( base.stderr ) }). ${ USERNS_HINT }` )

    const nested = run( bwrap, [ ...BWRAP_BASE, `unshare`, `-Ur`, `true` ], { env: launch_env } )
    return { ok: true, unix_sockets: nested.status === 0 ? `filtered` : `open` }

}
