import { createHash, randomUUID } from 'crypto'
import { spawnSync } from 'child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'fs'
import { homedir, totalmem } from 'os'
import { dirname, join } from 'path'
import { log } from '../utils/log.js'
import { get_image_name } from './update.js'
import { detect_dependency_volumes } from './volumes.js'
import { AGENTS_DIR } from '../utils/paths.js'
import { GIT_IDENTITY_NAMES } from '../utils/babysitrc.js'
import { LOOP_DEADLINE_CONTAINER_PATH, LOOP_DEADLINE_PATH } from '../statusline/render.js'
import { approves_prompts } from '../agents/approval_bypass.js'
import { get_extra_mounts } from '../agents/setup.js'
import { COMPLETION_HELPER_PATH } from '../agents/completion_capture.js'
import { normalise_port_mappings } from './ports.js'
import { dns_flags } from './dns.js'
import { DEVICE_KINDS } from '../devices/kinds.js'
import { REMOTE_KINDS } from '../remote/store.js'
import { docker_endpoint_key } from './facts.js'
import { TRANSCRIPTS_CONTAINER_ROOT, TRANSCRIPTS_ENV } from '../sessions/transcript_access.js'
import { is_admin } from '../users/store.js'

export const DEFAULT_DOCKER_SOCKET = `/var/run/docker.sock`
export const DEFAULT_BABYSIT_RC_PATH = join( homedir(), `.babysitrc` )
export const BABYSIT_RC_CONTAINER_PATH = `/home/node/.babysitrc`
export const BABYSIT_HOST_RC_ENV = `BABYSIT_HOST_BABYSITRC`
// ~/.babysitrc variables the session keeps out (comma list)
export const BABYSIT_RC_EXCLUDE_ENV = `BABYSIT_RC_EXCLUDE`

// One volume for every --adb session: devices authorise this key pair once.
export const ADB_KEYS_VOLUME = `babysit-adb`

// One volume for every --ios session: lockdown pair records are authorised once.
export const IOS_PAIRINGS_VOLUME = `babysit-ios`

// Container Claude's temp root: never the host's /tmp/claude-$UID (see run flags)
export const CONTAINER_CLAUDE_TMPDIR = `/tmp/babysit-agent`

export const WATCHTOWER_DISABLE_LABEL = `com.centurylinklabs.watchtower.enable=false`

/**
 * Extract a Unix socket path from a Docker host URI.
 * @param {string} docker_host - DOCKER_HOST-style URI
 * @returns {string|null} Local Unix socket path, or null for unsupported hosts
 */
export const docker_host_socket_path = ( docker_host = `` ) => {

    const value = String( docker_host || `` ).trim()
    if( !value.startsWith( `unix://` ) ) return null

    const socket_path = value.slice( `unix://`.length )
    return socket_path || null

}

/**
 * Host socket paths Babysit can mount into a Docker-outside-of-Docker session.
 * Docker Desktop for Mac may not create /var/run/docker.sock unless that
 * privileged symlink option is enabled, but the user-scoped socket still works.
 * @param {Object} [options]
 * @param {Object} [options.env=process.env] - Environment to inspect
 * @param {string} [options.home=homedir()] - Host home directory
 * @param {string} [options.platform=process.platform] - Host platform
 * @returns {string[]} Candidate Unix socket paths
 */
export const docker_socket_candidates = ( {
    env = process.env,
    home = homedir(),
    platform = process.platform,
} = {} ) => {

    const mac_socket_paths = platform === `darwin`
        ? [
            join( home, `.docker`, `run`, `docker.sock` ),
            join( home, `Library`, `Containers`, `com.docker.docker`, `Data`, `docker.sock` ),
        ]
        : []

    const candidates = [
        docker_host_socket_path( env.DOCKER_HOST ),
        DEFAULT_DOCKER_SOCKET,
        ...mac_socket_paths,
    ].filter( Boolean )

    return [ ...new Set( candidates ) ]

}

/**
 * Read the active Docker CLI context and return its Unix socket, when local.
 * @param {Object} [options]
 * @param {Function} [options.spawn_sync=spawnSync] - Test seam for process spawn
 * @returns {string|null} Local Unix socket path from the active Docker context
 */
export const docker_context_socket_path = ( { spawn_sync = spawnSync } = {} ) => {

    const result = spawn_sync( `docker`, [
        `context`,
        `inspect`,
        `--format`,
        `{{ .Endpoints.docker.Host }}`,
    ], {
        encoding: `utf8`,
        stdio: [ `ignore`, `pipe`, `ignore` ],
        timeout: 2_000,
    } )

    if( result.error || result.status !== 0 ) return null

    return docker_host_socket_path( result.stdout )

}

/**
 * Find a host Docker socket that can be bind-mounted into the agent container.
 * @param {Object} [options]
 * @param {Function} [options.exists=existsSync] - Test seam for file existence
 * @returns {string|null} Existing local Unix socket path
 */
export const resolve_docker_socket_path = ( options = {} ) => {

    const { exists = existsSync, env = process.env } = options

    const env_socket = docker_host_socket_path( env.DOCKER_HOST )
    if( env_socket && exists( env_socket ) ) return env_socket

    const context_socket = docker_context_socket_path( options )
    if( context_socket && exists( context_socket ) ) return context_socket

    const fallback_sockets = docker_socket_candidates( { ...options, env: {} } )
    const fallback_socket = fallback_sockets.find( socket_path => exists( socket_path ) )
    if( fallback_socket ) return fallback_socket

    return null

}

/**
 * Single-quote a value for safe inclusion in a `sh -c` command string.
 * Strings made up of POSIX-portable filename chars are passed through unquoted
 * so the rendered command stays readable in logs.
 * @param {string} value - The value to escape
 * @returns {string} Shell-safe representation
 */
export const shell_quote = ( value ) => {

    const str = String( value )

    if( str === `` ) return `''`

    // Alphanumerics + URL/path-safe punctuation — none of these are shell-special.
    if( /^[a-zA-Z0-9_=:./@%+,-]+$/.test( str ) ) return str

    // Wrap in single quotes; escape embedded single quotes by closing/reopening: 'foo'\''bar'
    return `'${ str.replace( /'/g, `'\\''` ) }'`

}

/**
 * Check whether the host Docker socket is available.
 * @param {string} [socket_path=resolve_docker_socket_path()] - Host Docker socket path
 * @returns {boolean} True when the socket path exists
 */
export const docker_socket_available = ( socket_path = resolve_docker_socket_path() ) => Boolean( socket_path && existsSync( socket_path ) )

/**
 * Resolve the executable prefix used for Docker CLI calls.
 * @param {Object} [options]
 * @param {Object} [options.env=process.env] - Environment to inspect
 * @returns {string[]} Docker command prefix, optionally routed through sudo
 */
export const docker_command_prefix = ( { env = process.env } = {} ) => env.BABYSIT_DOCKER_USE_SUDO === `1`
    ? [ `sudo`, `docker` ]
    : [ `docker` ]

/**
 * Check whether the Docker CLI can talk to the daemon before Babysit creates
 * a tmux session around `docker run`. `docker version` answers without the
 * daemon-wide locks that stall `docker info` for minutes on a busy host.
 * @param {Object} [options]
 * @param {Function} [options.spawn_sync=spawnSync] - Test seam for process spawn
 * @returns {{ available: boolean, reason?: string, id?: null, version?: string }} Docker daemon status
 */
export const docker_daemon_status = ( { spawn_sync = spawnSync } = {} ) => {

    const [ cmd, ...prefix_args ] = docker_command_prefix()
    let result

    try {
        result = spawn_sync( cmd, [
            ...prefix_args,
            `version`,
            `--format`,
            `{{.Server.Version}}`,
        ], {
            encoding: `utf8`,
            stdio: [ `ignore`, `pipe`, `pipe` ],
            timeout: 5_000,
        } )
    } catch ( error ) {
        return {
            available: false,
            reason: error.message,
        }
    }

    if( result.error ) {
        return {
            available: false,
            reason: result.error.message,
        }
    }

    if( result.status !== 0 ) {
        const diagnostic = ( result.stderr || result.stdout || `` ).trim()

        return {
            available: false,
            reason: diagnostic || `${ cmd } ${ prefix_args.concat( `version` ).join( ` ` ) } exited with code ${ result.status }`,
        }
    }

    // The daemon ID comes from the identity cache, not this probe
    return {
        available: true,
        id: null,
        version: String( result.stdout || `` ).trim(),
    }

}

/**
 * Map an in-container /workspace path back to the original daemon-host path.
 * Docker bind mounts are resolved by the daemon host, so nested Babysit runs
 * cannot use /workspace as a source path when talking to the host socket.
 * @param {string} workspace - Current process workspace
 * @returns {string} Host-visible source path for docker bind mounts
 */
export const resolve_workspace_mount_source = ( workspace ) => {

    const host_workspace = process.env.BABYSIT_HOST_WORKSPACE
    if( !host_workspace ) return workspace

    if( workspace === `/workspace` ) return host_workspace
    if( workspace.startsWith( `/workspace/` ) ) return join( host_workspace, workspace.slice( `/workspace/`.length ) )

    return workspace

}

/**
 * Add host Docker socket flags for Docker-outside-of-Docker.
 * @param {string[]} flags - Docker command argument list to mutate
 * @param {Object} options
 * @param {string} options.socket_path - Host Docker socket path
 * @param {string} options.workspace_source - Host-visible workspace path
 */
const add_docker_socket_flags = ( flags, { socket_path, workspace_source } ) => {

    if( !docker_socket_available( socket_path ) ) {
        throw new Error( `--docker requested, but ${ socket_path } is not available on the host.` )
    }

    flags.push( `-v`, `${ socket_path }:${ DEFAULT_DOCKER_SOCKET }` )
    flags.push( `-e`, `DOCKER_HOST=unix://${ DEFAULT_DOCKER_SOCKET }` )
    flags.push( `-e`, `BABYSIT_DOCKER=1` )
    flags.push( `-e`, `BABYSIT_HOST_WORKSPACE=${ workspace_source }` )

    try {
        const { gid } = statSync( socket_path )
        flags.push( `--group-add`, String( gid ) )
    } catch ( e ) {
        log.debug( `Could not stat ${ socket_path } for group-add: ${ e.message }` )
    }

}

/**
 * Add Android Debug Bridge flags: shared key volume and a host route.
 * Outbound bridge traffic already reaches LAN devices (5555, Wireless
 * debugging pair/connect ports); host-gateway adds the host side on Linux,
 * where Docker Desktop's host.docker.internal alias does not exist.
 * @param {string[]} flags - Docker command argument list to mutate
 */
const add_adb_flags = flags => {

    // Mounted outside the home so the uid-remap sweep never touches it. The
    // entrypoint mints the pair there once and copies it into ~/.android.
    flags.push( `-v`, `${ ADB_KEYS_VOLUME }:/opt/babysit-adb` )
    flags.push( `--add-host`, `host.docker.internal:host-gateway` )
    flags.push( `-e`, `BABYSIT_ADB=1` )

}

/**
 * Add the shared iOS pairing volume. Devices are reached over the LAN
 * (lockdown :62078, WebDriverAgent :8100); the entrypoint copies pair records
 * into ~/.pymobiledevice3 and relaunches recorded devices' WebDriverAgent.
 * @param {string[]} flags - Docker command argument list to mutate
 */
const add_ios_flags = flags => {

    flags.push( `-v`, `${ IOS_PAIRINGS_VOLUME }:/opt/babysit-ios` )
    flags.push( `-e`, `BABYSIT_IOS=1` )

}

/**
 * Add a remote machine kind's marker (BABYSIT_MAC, BABYSIT_WINDOWS). Its
 * secrets are never flags: they are uploaded into a tmpfs-backed directory
 * (see src/remote/store.js), so they live only in memory and vanish with the
 * container.
 * @param {Object} kind - A REMOTE_KINDS profile
 * @returns {( flags: string[] ) => void} Adds to the Docker argument list
 */
const remote_flags = kind => flags => {

    flags.push( `-e`, `BABYSIT_${ kind.name.toUpperCase() }=1` )
    flags.push( `--tmpfs`, `${ kind.container_dir }:rw,mode=0700,size=1m` )

}

/**
 * Whether the daemon shares this machine's /dev: the default context, or a
 * plain local socket. Docker Desktop's VM and remote hosts have their own
 * devices, and a `--device` path they lack fails the whole launch.
 * @param {string} [endpoint=docker_endpoint_key()] - Active daemon endpoint
 * @returns {boolean}
 */
export const daemon_shares_devices = ( endpoint = docker_endpoint_key() ) => endpoint === `context:default`
    || endpoint.startsWith( `host:unix://` ) && !endpoint.includes( `/.docker/desktop/` )

// The nodes Mesa, ROCm and XRT open (by-path/ and other entries are not devices)
const GPU_NODES = { '/dev/dri': /^(card|renderD)\d+$/, '/dev/accel': /^accel\d+$/ }

/**
 * Host GPU device nodes to pass through: AMD's compute node (ROCm/HIP), each
 * DRM node (Vulkan/VA-API on AMD and Intel) and each accel node (NPUs, e.g.
 * AMD XDNA). NVIDIA needs the container toolkit's `--gpus` instead, so it is
 * not covered here.
 * @param {Object} [options]
 * @param {Function} [options.exists=existsSync] - Test seam for file existence
 * @param {Function} [options.list=readdirSync] - Test seam for directory listing
 * @param {Function} [options.stat=statSync] - Test seam for device ownership
 * @param {string} [options.endpoint] - Test seam for the daemon endpoint
 * @returns {{ devices: string[], gids: number[] }} Nodes to pass, and the groups that may open them
 */
export const host_gpu_devices = ( { exists = existsSync, list = readdirSync, stat = statSync, endpoint } = {} ) => {

    const none = { devices: [], gids: [] }
    if( process.platform !== `linux` || !daemon_shares_devices( endpoint ) ) return none

    // An unreadable or missing directory reads as no nodes, never a failed launch
    const nodes_in = ( dir, pattern ) => {
        try {
            return list( dir ).filter( name => pattern.test( name ) ).map( name => `${ dir }/${ name }` )
        } catch {
            return []
        }
    }

    // Each node individually: a directory would hand over whatever the daemon finds in it
    const candidates = [
        `/dev/kfd`,
        ...Object.entries( GPU_NODES ).flatMap( ( [ dir, pattern ] ) => nodes_in( dir, pattern ) ),
    ]

    // A node that cannot be stat'ed is gone, and Docker would refuse the launch over it.
    // The groups (render, video) differ per host, so they travel as numeric gids.
    const nodes = candidates.flatMap( path => {
        try {
            return [ { path, gid: stat( path ).gid } ]
        } catch ( e ) {
            if( exists( path ) ) log.debug( `Could not stat ${ path }: ${ e.message }` )
            return []
        }
    } )

    // root's group would grant nothing a device node needs
    const gids = [ ...new Set( nodes.map( node => node.gid ) ) ].filter( gid => gid !== 0 )
    return { devices: nodes.map( node => node.path ), gids }

}

/**
 * Give the container the host GPU: device nodes plus their owning groups, so
 * the `node` user can open them without host group names existing in the image.
 * @param {string[]} flags - Docker command argument list to mutate
 * @param {Object} [options]
 * @param {boolean} [options.npu_memlock=false] - Lift the memlock limit for NPU runtimes
 * @param {Object} [options.probe] - host_gpu_devices test seams
 */
const add_gpu_flags = ( flags, { npu_memlock = false, probe } = {} ) => {

    const { devices, gids } = host_gpu_devices( probe )
    if( !devices.length ) return

    for( const device of devices ) flags.push( `--device`, device )
    for( const gid of gids ) flags.push( `--group-add`, String( gid ) )
    flags.push( `-e`, `BABYSIT_GPU=1` )

    if( !devices.some( device => device.startsWith( `/dev/accel/` ) ) ) return
    flags.push( `-e`, `BABYSIT_NPU=1` )

    // NPU runtimes (XRT) pin their buffers. Opt-in: rootless Docker cannot
    // raise the limit and would refuse every launch, NPU work or not.
    if( npu_memlock ) flags.push( `--ulimit`, `memlock=-1:-1` )

}

// Docker flags per device kind (names match DEVICE_KINDS)
const DEVICE_DOCKER_FLAGS = {
    adb: add_adb_flags,
    ios: add_ios_flags,
    mac: remote_flags( REMOTE_KINDS.mac ),
    windows: remote_flags( REMOTE_KINDS.windows ),
}

const get_docker_run_prefix = () => [ ...docker_command_prefix(), `run` ]

/**
 * Resolve the host's timezone: an explicit TZ wins (the runtime caches its
 * zone at first use), else the IANA zone behind /etc/localtime.
 * @returns {string|null} Zone name (e.g. Europe/Amsterdam), or null when unknown
 */
export const get_host_timezone = () => {

    if( process.env.TZ ) return process.env.TZ

    try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || null
    } catch {
        return null
    }

}

/**
 * Build a stable Docker volume name for agent state scoped to a workspace.
 * @param {string} agent_name - Agent adapter name
 * @param {string} label - State label, e.g. sessions/sqlite/tmp
 * @param {string} workspace - Current workspace path
 * @returns {string} Docker volume name
 */
export const build_agent_state_volume_name = ( agent_name, label, workspace ) => {

    const workspace_source = resolve_workspace_mount_source( workspace )
    const path_hash = createHash( `sha256` ).update( workspace_source ).digest( `hex` ).slice( 0, 12 )

    return `babysit-${ agent_name }-${ label }-${ path_hash }`

}

/**
 * The one name for an agent state volume, whoever owns the session. The admin
 * keeps today's names exactly; a colleague's volumes carry their id, so their
 * Claude history, plans and todos (and every other agent's state) stay theirs.
 * @param {Object} agent - Agent adapter
 * @param {string|undefined} owner - Session owner (missing = admin)
 * @param {{ name?: string, label?: string }} volume - A fixed global `name`, or a workspace-scoped `label`
 * @param {string} workspace - Session workspace (scopes `label` volumes)
 * @returns {string} Docker volume name
 */
export const state_volume = ( agent, owner, { name, label }, workspace ) => {

    const base = name || build_agent_state_volume_name( agent.name, label, workspace )
    return is_admin( owner ) ? base : `${ base }-${ owner }`

}

/**
 * Persistent agent-local state needed for native resume commands. Every
 * host-side reader (fork, handoff, archive, transcripts, ingest) resolves the
 * volumes through here with the record's owner.
 * @param {Object} agent - Agent adapter
 * @param {string} workspace - Current workspace path
 * @param {Object} [mode] - Mode config
 * @param {string} [owner] - Session owner (missing = admin)
 * @param {string} [login] - The subscription the session runs on (`session.logins`). An agent that keeps its
 *   login inside its state gets a volume per added login, or threads in one folder would overwrite each other's
 * @returns {{ source: string, target: string }[]} Docker volume mounts
 */
export const get_agent_state_mounts = ( agent, workspace, mode = {}, owner, login ) => {

    // Sandbox mode is deliberately ephemeral: no host workspace, no persistent
    // agent transcript volumes. This preserves the existing Claude behavior and
    // keeps sandbox resumes from leaking local state across isolated runs.
    if( mode.sandbox ) return []

    const own_volume = target => login && login !== `default` && agent.container_paths.creds?.startsWith( `${ target }/` )

    // A fixed `name` is global (Claude); a `label` is scoped to the workspace
    return ( agent.state?.volumes || [] ).map( volume => ( {
        // The owner stays last in the name: usage_stats reads it from there
        source: state_volume( agent, owner, own_volume( volume.target ) ? { label: `${ volume.label }-login-${ login }` } : volume, workspace ),
        target: volume.target,
    } ) )

}

/**
 * Decide whether the shared ~/.agents/AGENTS.md file needs a dedicated bind.
 * Some agent config mounts, currently Codex's whole CODEX_HOME tmpdir, seed
 * the globals file internally to avoid Docker nested-bind failures.
 * @param {Object} agent - Agent adapter
 * @param {Object[]} extra_mounts - Per-agent extra mount descriptors
 * @param {boolean} user_globals_exists - Whether ~/.agents/AGENTS.md exists
 * @returns {boolean}
 */
export const should_mount_user_globals = ( agent = {}, extra_mounts = [], user_globals_exists = false ) => {

    const user_globals_supplied = extra_mounts.some( m => m.provides_user_globals )

    return Boolean( user_globals_exists && agent.container_paths?.user_globals_file && !user_globals_supplied )

}

/**
 * Pre-create file targets for nested bind mounts inside whole-directory
 * config mounts. Docker Desktop cannot create the mountpoint itself once the
 * parent is already backed by a host tmpdir.
 * @param {Object[]} extra_mounts - Per-agent extra mount descriptors
 * @param {string} target_path - Container file path for a later bind mount
 * @returns {boolean} True when a nested mountpoint was prepared
 */
export const prepare_nested_file_mountpoint = ( extra_mounts = [], target_path ) => {

    const parent_mount = extra_mounts.find( m => target_path.startsWith( `${ m.container }/` ) )
    if( !parent_mount ) return false

    const relative_target = target_path.slice( parent_mount.container.length + 1 )
    const mountpoint = join( parent_mount.host, relative_target )

    mkdirSync( dirname( mountpoint ), { recursive: true } )
    if( !existsSync( mountpoint ) ) writeFileSync( mountpoint, `` )
    chmodSync( mountpoint, 0o666 )

    return true

}

/**
 * Build the full `docker run` command argv for launching a coding agent.
 * @param {Object} options
 * @param {Object} options.agent - Agent adapter
 * @param {string} options.workspace - Host working directory
 * @param {string|null} [options.original_workspace=null] - Original host working directory for clone mode
 * @param {Object} options.mode - Mode config { yolo, sandbox, mudbox, clone }
 * @param {string[]} options.agent_args - Extra args to pass to the agent CLI
 * @param {Object} options.creds_mounts - Credential mount specs from credentials module
 * @param {Object} options.config - babysit.yaml config section
 * @param {Object} [options.extra_env={}] - Extra environment variables
 * @param {string[]} [options.modifiers=[]] - Active mode modifiers (yolo, mudbox, sandbox, loop) for the statusline
 * @param {string[]} [options.ports=[]] - Port publish mappings, either PORT or HOSTPORT:CONTAINERPORT
 * @param {string} [options.docker_socket_path=DEFAULT_DOCKER_SOCKET] - Host Docker socket path for --docker
 * @param {boolean} [options.interactive=true] - Whether to allocate stdin + TTY
 * @param {boolean} [options.mount_workspace=true] - Whether to bind-mount the host workspace
 * @param {boolean} [options.include_agents_dir=true] - Whether to mount the shared ~/.agents directory
 * @param {boolean} [options.include_babysit_rc=true] - Whether to mount ~/.babysitrc when present and host context is enabled
 * @param {boolean} [options.include_user_globals=true] - Whether to mount ~/.agents/AGENTS.md into the agent home
 * @param {boolean} [options.include_host_agent_context] - Whether to copy or mount host agent preferences
 * @param {boolean} [options.include_loop_deadline=true] - Whether to mount the statusline loop deadline file
 * @param {boolean} [options.include_agent_state=true] - Whether to mount persistent native resume state
 * @param {Object[]|null} [options.extra_mounts=null] - Precomputed agent config mounts
 * @param {{ source: string, target: string }[]} [options.transcript_mounts=[]] - --read-transcripts archives, mounted read-only
 * @param {{ source: string, target: string, readonly: boolean }[]} [options.host_mounts=[]] - Named host mounts (babysit mounts), resolved
 * @param {boolean} [options.auth_probe=false] - Build an auth-only agent config profile
 * @param {string|null} [options.container_name=null] - Stable launch-scoped container name
 * @param {string|null} [options.exit_sentinel=null] - Per-session exit marker token
 * @param {boolean} [options.bootstrap_gate=false] - Hold the entrypoint until credentials are uploaded
 * @param {string} [options.babysit_rc_path=DEFAULT_BABYSIT_RC_PATH] - Host rc file path to source inside the container
 * @param {string[]|null} [options.agent_command=null] - Full command to run inside the image
 * @param {Object} [options.agent_context={}] - Injectable host context for dynamic agent defaults
 * @param {string} [options.chrome_seccomp_profile_path] - Materialized Chrome seccomp profile
 * @param {Object} [options.gpu_probe] - host_gpu_devices test seams
 * @param {string|null} [options.state_login=null] - The launched agent's subscription (get_agent_state_mounts)
 * @param {Object|null} [options.colleague=null] - A colleague's launch profile `{ id, git }` (src/cli/launch_owner.js)
 *   (src/users): ~/.agents read-only, no host agent preferences, their git identity and state volumes
 * @param {boolean} [options.readonly_original=false] - Mount the clone's /original read-only
 * @returns {string[]} Docker argv
 */
export const build_docker_command_args = ( options ) => {

    const {
        agent,
        workspace,
        original_workspace = null,
        mode = {},
        agent_args = [],
        creds_mounts = [],
        config = {},
        extra_env = {},
        modifiers = [],
        ports = [],
        interactive = true,
        mount_workspace = true,
        include_agents_dir = true,
        include_babysit_rc = true,
        include_user_globals = true,
        include_host_agent_context = !mode.ignore_host_agents_md,
        include_loop_deadline = true,
        include_agent_state = true,
        extra_mounts: supplied_extra_mounts = null,
        transcript_mounts = [],
        host_mounts = [],
        auth_probe = false,
        completion_capture = null,
        container_name = null,
        exit_sentinel = randomUUID(),
        bootstrap_gate = false,
        babysit_rc_path = DEFAULT_BABYSIT_RC_PATH,
        agent_command = null,
        agent_context = {},
        chrome_seccomp_profile_path = null,
        gpu_probe,
        colleague = null,
        state_login = null,
        readonly_original = false,
    } = options

    // ~/.babysitrc variables this session keeps out; auth probes carry none
    const env_exclude = mode.env_exclude || []

    // A colleague keeps ~/.agents (read-only) but never gets the host's own
    // agent preferences (settings, .claude.json, config.toml, opencode routes)
    const include_host_preferences = include_host_agent_context && !colleague

    if( !chrome_seccomp_profile_path ) {
        throw new Error( `Docker argv requires a materialized Chrome seccomp profile` )
    }

    const flags = []
    const workspace_source = resolve_workspace_mount_source( workspace )
    const docker_socket_path = mode.docker
        ? options.docker_socket_path || DEFAULT_DOCKER_SOCKET
        : null

    // Base docker run flags
    // Chrome must create nested PID/network/user namespaces for its renderer
    // sandbox. Babysit's profile retains Docker's syscall allowlist and opens
    // only clone/unshare, avoiding both seccomp=unconfined and CAP_SYS_ADMIN.
    flags.push(
        ...get_docker_run_prefix(),
        `--rm`,
        `--init`,
        `--shm-size=1g`,
        `--security-opt`,
        `seccomp=${ chrome_seccomp_profile_path }`
    )

    // Agents idle for hours, and swapped-out memory then pages back in on the
    // first keystroke (measured: 34 s). A limit of host RAM with zero swap
    // allowance keeps the agent resident without capping it below the host.
    // Linux only: on macOS totalmem() is the Mac, not Docker Desktop's VM.
    if( process.platform === `linux` ) {
        const memory_limit = `${ Math.floor( totalmem() / 1_048_576 ) }m`
        flags.push( `--memory=${ memory_limit }`, `--memory-swap=${ memory_limit }` )
    }
    if( interactive ) flags.push( `-it` )
    flags.push( `--name`, container_name || `babysit-${ agent.name }-${ randomUUID() }` )
    // Agent sessions are stateful, interactive workloads. An unattended image
    // refresh terminates their tmux panes and cannot restore that supervision
    // when it recreates the containers, so keep Watchtower from replacing them.
    flags.push( `--label`, WATCHTOWER_DISABLE_LABEL )

    // The in-container entrypoint emits an early exit marker only for the
    // interactive agent. Headless auth probes retain ordinary exec/exit.
    if( interactive ) {
        flags.push( `-e`, `BABYSIT_SUPERVISED_SESSION=1` )
        flags.push( `-e`, `BABYSIT_EXIT_SENTINEL=${ exit_sentinel }` )
        // Hold the entrypoint until the launcher has uploaded credentials into
        // the running container and released the gate (see launch.js).
        if( bootstrap_gate ) flags.push( `-e`, `BABYSIT_BOOTSTRAP_WAIT=1` )
    }

    if( process.env.BABYSIT_E2E_RUN_ID ) {
        flags.push( `--label`, `babysit.e2e_run=${ process.env.BABYSIT_E2E_RUN_ID }` )
    }

    // Resolver preset (cf-malware unless the launch picked another; host adds nothing)
    flags.push( ...dns_flags( mode.dns ) )

    for( const port of normalise_port_mappings( ports ) ) {
        flags.push( `-p`, port )
    }

    // Workspace mount (mode-dependent)
    if( !mount_workspace ) {
        log.debug( `Workspace mount disabled for docker command` )
    } else if( mode.sandbox ) {
        // Sandbox: no workspace mount — ephemeral
        log.debug( `Sandbox mode: workspace not mounted` )
    } else if( mode.mudbox ) {
        // Mudbox: read-only
        flags.push( `-v`, `${ workspace_source }:/workspace:ro` )
    } else {
        // Default / yolo: read-write
        flags.push( `-v`, `${ workspace_source }:/workspace` )
    }

    if( mount_workspace && mode.clone && original_workspace ) {
        const original_workspace_source = resolve_workspace_mount_source( original_workspace )
        flags.push( `-v`, `${ original_workspace_source }:/original${ readonly_original ? `:ro` : `` }` )
    }

    // --read-transcripts: the kernel enforces read-only, whatever the agent tries
    for( const { source, target } of transcript_mounts ) {
        flags.push( `-v`, `${ resolve_workspace_mount_source( source ) }:${ target }:ro` )
    }
    if( transcript_mounts.length ) flags.push( `-e`, `${ TRANSCRIPTS_ENV }=${ TRANSCRIPTS_CONTAINER_ROOT }` )
    // The archives are the launcher's, 0700: without a workspace bind the entrypoint has no other owner to match
    if( ( transcript_mounts.length || host_mounts.length ) && process.getuid ) flags.push( `-e`, `BABYSIT_HOST_UID=${ process.getuid() }`, `-e`, `BABYSIT_HOST_GID=${ process.getgid() }` )

    // Named host mounts (babysit mounts): host paths as checked, never remapped.
    // --mount, not -v: a source that vanished fails the start instead of Docker
    // creating it as root
    for( const { source, target, readonly } of host_mounts ) {
        flags.push( `--mount`, `type=bind,source=${ source },target=${ target }${ readonly ? `,readonly` : `` }` )
    }

    // Mount ~/.agents read-write so agents can persist memories, skills, and
    // other state back to the host. The host directory is often owned by a uid
    // that doesn't match the container's `node` user (1000), which would block
    // reads through DAC. Sidestep that by adding the host directory's gid as a
    // supplementary group on the container user — group perms on the bind mount
    // then grant access, and SGID (when set on the host dir) keeps files the
    // agent writes back inheriting the host group so the host user can still
    // edit them. Per-file read-only is preserved via host file perms.
    // A colleague reads the shared ~/.agents but never writes it back.
    if( include_host_agent_context && include_agents_dir && existsSync( AGENTS_DIR ) ) {
        flags.push( `-v`, `${ resolve_workspace_mount_source( AGENTS_DIR ) }:/home/node/.agents${ colleague ? `:ro` : `` }` )
        try {
            const { gid } = statSync( AGENTS_DIR )
            flags.push( `--group-add`, String( gid ) )
        } catch ( e ) {
            log.debug( `Could not stat ${ AGENTS_DIR } for group-add: ${ e.message }` )
        }
    }

    // Optional host env bootstrap. The entrypoint sources this as the node
    // user just before launching the selected agent, so users can keep tokens
    // and tool-specific exports in one host-local file without baking them
    // into babysit.yaml or the Docker image. The host path env lets nested
    // Docker-outside-of-Docker sessions remount the same host file even though
    // the inner client only sees it at /home/node/.babysitrc.
    const carried_babysit_rc_source = process.env[ BABYSIT_HOST_RC_ENV ]
    const babysit_rc_source = carried_babysit_rc_source || babysit_rc_path
    const babysit_rc_exists = babysit_rc_source && (
        carried_babysit_rc_source === babysit_rc_source
        || existsSync( babysit_rc_source )
    )

    if( include_host_agent_context && include_babysit_rc && babysit_rc_exists ) {
        const mount_source = resolve_workspace_mount_source( babysit_rc_source )
        flags.push( `-v`, `${ mount_source }:${ BABYSIT_RC_CONTAINER_PATH }:ro` )
        flags.push( `-e`, `${ BABYSIT_HOST_RC_ENV }=${ mount_source }` )
    }

    // Names only: the entrypoint unsets them right after sourcing the rc. The
    // launch also uploads a filtered rc copy, so this covers a hand-edited rc.
    // A colleague's git identity is set below and in their rc: never unset it
    const rc_exclude = colleague ? env_exclude.filter( key => !GIT_IDENTITY_NAMES.includes( key ) ) : env_exclude
    if( rc_exclude.length ) flags.push( `-e`, `${ BABYSIT_RC_EXCLUDE_ENV }=${ rc_exclude.join( `,` ) }` )

    // Dependency volume isolation (unless disabled in config)
    if( mount_workspace && config.isolate_dependencies !== false && !mode.sandbox ) {

        const dep_volumes = detect_dependency_volumes( workspace )

        for( const vol of dep_volumes ) {
            flags.push( `-v`, `${ vol.volume_name }:${ vol.container_path }` )
            flags.push( `-e`, `${ vol.env_key }=1` )
        }

    }

    // Concurrent auth probes share these volumes. Skip image copy-up so first
    // launch cannot race while Docker populates the same cache directory.
    flags.push( `-v`, `babysit-npm-cache:/home/node/.npm:nocopy` )
    flags.push( `-v`, `babysit-npm-global:/home/node/.npm-global:nocopy` )
    flags.push( `-v`, `babysit-uv-cache:/home/node/.cache:nocopy` )

    // Mode environment
    if( mode.yolo ) flags.push( `-e`, `AGENT_AUTONOMY_MODE=yolo` )
    else if( mode.sandbox ) flags.push( `-e`, `AGENT_AUTONOMY_MODE=sandbox` )
    else if( mode.mudbox ) flags.push( `-e`, `AGENT_AUTONOMY_MODE=mudbox` )

    if( mode.docker ) add_docker_socket_flags( flags, { socket_path: docker_socket_path, workspace_source } )
    DEVICE_KINDS.filter( kind => mode[ kind.name ] ).forEach( kind => DEVICE_DOCKER_FLAGS[ kind.name ]( flags ) )

    // Host GPU, whenever there is one; auth probes have no use for it
    if( config.gpu !== false && !auth_probe ) add_gpu_flags( flags, { npu_memlock: config.npu_memlock, probe: gpu_probe } )

    for( const key of [ `BABYSIT_E2E_RUN_ID`, `BABYSIT_E2E_SIBLING_IMAGE`, `BABYSIT_DOCKER_IMAGE` ] ) {
        if( process.env[ key ] ) flags.push( `-e`, `${ key }=${ process.env[ key ] }` )
    }

    // Modifiers shown in the statusline (defaults to "babysit" if no flags)
    const modifier_label = modifiers.length ? modifiers.join( `·` ) : `babysit`
    flags.push( `-e`, `BABYSIT_MODIFIERS=${ modifier_label }` )

    // Pin the agent's home/config directory inside the container. Each agent
    // exposes its own env var (CODEX_HOME, CLAUDE_CONFIG_DIR, OPENCODE_CONFIG_DIR).
    // Setting it explicitly gives babysit a single source of truth for where
    // the agent reads global instructions and credentials from — and stops a
    // stray host-side value from redirecting the agent to a path we never mount.
    if( agent.home?.env_var && agent.home?.dir ) {
        flags.push( `-e`, `${ agent.home.env_var }=${ agent.home.dir }` )
    }

    // Per-agent extra config mounts. Mount these before credential and
    // user-global files so a whole-dir mount (Codex needs this for atomic
    // config.toml persists) can act as the base config home, then narrower
    // file mounts layer into it.
    const extra_mounts = supplied_extra_mounts || get_extra_mounts( agent.name )( {
        yolo: mode.yolo,
        include_host_preferences,
        // Colleagues skip host preferences but still read the shared AGENTS.md
        include_user_globals: include_host_agent_context,
        auth_probe,
        completion_capture,
        approve_prompts: approves_prompts( mode.yolo, config ),
        workspace,
    } )
    for( const m of extra_mounts ) {
        if( m.type === `copy` || m.type === `seed_file` ) continue

        const target = m.ro ? `${ m.container }:ro` : m.container
        flags.push( `-v`, `${ resolve_workspace_mount_source( m.host ) }:${ target }` )
    }

    // Agent-native resume state. Claude already needed this for projects/plans/
    // todos; Codex and OpenCode also store local transcripts/session
    // indexes outside auth files, so fresh containers need persistent volumes
    // here or `resume --last` / `--session <id>` starts from an empty install.
    if( include_agent_state ) {
        for( const m of get_agent_state_mounts( agent, workspace, mode, colleague?.id, state_login ) ) {
            flags.push( `-v`, `${ m.source }:${ m.target }` )
        }
    }

    // Credential mounts
    if( creds_mounts ) {
        for( const mount of creds_mounts ) {
            if( mount.type === `volume` ) {
                prepare_nested_file_mountpoint( extra_mounts, mount.target )
                const target = mount.ro ? `${ mount.target }:ro` : mount.target
                flags.push( `-v`, `${ resolve_workspace_mount_source( mount.source ) }:${ target }` )
            } else if( mount.type === `env_file` ) {
                // Docker's client reads env files locally before contacting the
                // daemon, so these work in nested Docker without host remapping.
                flags.push( `--env-file`, mount.source )
            } else if( mount.type === `copy` ) {
                // prepare_docker_launch uploads private files through the
                // Docker API before this container starts. They are not flags.
                continue
            } else if( [ `synced_file`, `secret_env`, `copy_tree` ].includes( mount.type ) ) {
                // Attached files, staged credential files and secret environment bootstraps are
                // materialized before container start, never in Docker metadata.
                continue
            } else if( mount.type === `env` ) {
                flags.push( `-e`, `${ mount.key }=${ mount.value }` )
            }
        }
    }

    // Host timezone. The image ships tzdata but defaults to UTC, so pass the
    // host's zone through TZ. An env var works where mounting /etc/localtime
    // cannot (Docker Desktop VMs on macOS/Windows).
    const host_timezone = get_host_timezone()
    if( host_timezone ) flags.push( `-e`, `TZ=${ host_timezone }` )

    // Claude's temp root, off the host's uid-wide /tmp/claude-$UID. Agents
    // with the Docker socket bind-mount scratchpad paths; the daemon resolves
    // them on the host and creates the missing ones as root, which locks
    // every host Claude out of /tmp/claude-1000 (uid 0, refuses to start)
    flags.push( `-e`, `CLAUDE_CODE_TMPDIR=${ CONTAINER_CLAUDE_TMPDIR }` )

    // Git identity from host (override defaults in Dockerfile); a colleague
    // commits as themselves (their record, or a host value granted to them)
    const git_vars = GIT_IDENTITY_NAMES
    const git_identity = colleague
        ? key => colleague.git?.[ key ]
        : key => env_exclude.includes( key ) ? null : process.env[ key ]
    for( const key of git_vars ) {
        if( git_identity( key ) ) flags.push( `-e`, `${ key }=${ git_identity( key ) }` )
    }

    // Bind-mount the user's cross-agent globals into each agent's native
    // discovery path (read-only). The agent loads it through its own
    // AGENTS.md / CLAUDE.md mechanism — no babysit-specific
    // configuration needed inside the container. Conditional on the host
    // file existing so a missing ~/.agents/AGENTS.md leaves the agent in
    // its vanilla state.
    const user_agents_md = join( AGENTS_DIR, `AGENTS.md` )
    if( include_host_agent_context
        && include_user_globals
        && should_mount_user_globals( agent, extra_mounts, existsSync( user_agents_md ) ) ) {
        prepare_nested_file_mountpoint( extra_mounts, agent.container_paths.user_globals_file )
        flags.push( `-v`, `${ resolve_workspace_mount_source( user_agents_md ) }:${ agent.container_paths.user_globals_file }:ro` )
    }

    // Loop deadline — bind-mount so the in-container statusline can read host-written countdowns
    if( include_loop_deadline ) {
        flags.push( `-v`, `${ resolve_workspace_mount_source( LOOP_DEADLINE_PATH ) }:${ LOOP_DEADLINE_CONTAINER_PATH }:ro` )
    }

    // Extra environment variables from agent adapter
    for( const [ key, value ] of Object.entries( extra_env ) ) {
        flags.push( `-e`, `${ key }=${ value }` )
    }

    if( completion_capture && !auth_probe ) {
        flags.push( `-e`, `BABYSIT_COMPLETION_LAUNCH_ID=${ completion_capture.launch_id }` )
        flags.push( `-e`, `BABYSIT_COMPLETION_FILE=${ completion_capture.file }` )
        flags.push( `-e`, `BABYSIT_CONTROL_ID=${ completion_capture.launch_id }` )
        flags.push( `-e`, `BABYSIT_CONTROL_AGENT=${ agent.name }` )
        if( !mode.sandbox ) flags.push( `-e`, `BABYSIT_RECOVERY_IDENTITY=1` )
    }

    // Docker image
    flags.push( get_image_name() )

    // Agent command with flags
    const agent_cmd = agent_command || build_agent_command( agent, mode, agent_args, {
        ...agent_context,
        workspace,
        include_host_preferences,
    } )
    if( completion_capture && !auth_probe ) {
        // exec preserves the root PID, letting hooks reject nested CLI runs.
        flags.push( `python3`, COMPLETION_HELPER_PATH, `launch`, agent.name, ...agent_cmd )
    } else {
        flags.push( ...agent_cmd )
    }

    return flags

}

/**
 * Build the shell-quoted `docker run` command string for launching a coding agent.
 * @param {Object} options - Docker command options
 * @returns {string} The full docker run command string
 */
export const build_docker_command = ( options ) => {

    // The result is consumed by `sh -c` (see tmux/session.js create_session),
    // so each argument needs proper shell-quoting — passthrough args and env
    // values can contain spaces, `$`, etc.
    return build_docker_command_args( options ).map( shell_quote ).join( ` ` )

}

/**
 * Build the coding agent command with all flags
 * @param {Object} agent - Agent adapter
 * @param {Object} mode - Mode flags
 * @param {string[]} agent_args - Extra args for the agent
 * @param {Object} [options] - Host context for dynamic defaults; host restricted
 *   launches add `restricted`, `scratch`, `control_dir`, `deny`
 * @returns {string[]} Command parts
 */
export const build_agent_command = ( agent, mode, agent_args, options = {} ) => {

    const parts = [ agent.bin ]

    // Host --sandbox/--mudbox: the agent's own sandbox, never a bypass flag.
    // Docker never sets `restricted`; Claude has no such flag (its overlay
    // holds under its yolo bypass) and falls through.
    if( options.restricted && agent.flags.restricted ) {
        parts.push( ...agent.flags.restricted( mode, options ) )
    } else if( mode.yolo && agent.flags.skip_permissions ) {
        const flag = agent.flags.skip_permissions()
        if( Array.isArray( flag ) ) parts.push( ...flag )
        else parts.push( flag )
    } else if( agent.flags.bypass_sandbox ) {
        const flag = agent.flags.bypass_sandbox()
        if( Array.isArray( flag ) ) parts.push( ...flag )
        else parts.push( flag )
    }

    // Native CLIs may reject repeated model or effort flags. Keep an explicit selection
    // intact instead of relying on a later flag overriding Babysit's default.
    const { value_options, model_short, model_short_attached } = agent.options || {}
    let explicit_model = false
    let explicit_effort = false
    for( let index = 0; index < agent_args.length; index++ ) {
        const argument = agent_args[ index ]
        if( argument === `--` ) break
        const [ name, ...rest ] = argument.split( `=` )
        if( name === `--model`
            || model_short && name === model_short
            || model_short_attached && argument.startsWith( model_short )
        ) explicit_model = true
        if( name === `--effort` ) explicit_effort = true
        if( value_options?.has( argument ) ) {
            index++
            continue
        }
        if( agent.name === `codex` && ( name === `-c` || name === `--config` ) ) {
            const value = rest.length ? rest.join( `=` ) : agent_args[ index + 1 ]
            if( /^\s*model_reasoning_effort\s*=/.test( value || `` ) ) explicit_effort = true
            if( !rest.length ) index++
        }
    }
    const default_model = explicit_model ? null : typeof agent.defaults?.model === `function`
        ? agent.defaults.model( { ...options, agent_args, mode } )
        : agent.defaults?.model
    if( default_model && agent.flags.model ) {
        const flag = agent.flags.model( default_model )
        if( Array.isArray( flag ) ) parts.push( ...flag )
        else parts.push( flag )
    }

    if( !explicit_effort && agent.defaults?.effort && agent.flags.effort ) {
        const flag = agent.flags.effort( agent.defaults.effort )
        if( Array.isArray( flag ) ) parts.push( ...flag )
        else parts.push( flag )
    }

    // Per-agent extra CLI args — typically headless / trust-skip flags that
    // can't be set declaratively via state files when the native CLI exposes no state-file equivalent.
    // Pushed before passthrough so user overrides win on conflicting flags.
    if( agent.extra_args ) {
        const extra = agent.extra_args( mode )
        if( Array.isArray( extra ) && extra.length ) parts.push( ...extra )
    }

    // Passthrough args (unknown flags go to the agent CLI)
    if( agent_args.length ) parts.push( ...agent_args )

    return parts

}
