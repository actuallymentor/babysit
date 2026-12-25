import { existsSync, chmodSync, closeSync, mkdirSync, accessSync, openSync, readFileSync, renameSync, statSync, writeFileSync, lstatSync, rmSync, symlinkSync, constants as fs_constants } from 'fs'
import { basename, dirname, join } from 'path'
import { tmpdir, platform, arch, homedir } from 'os'
import { fileURLToPath } from 'url'
import { execFileSync, spawn } from 'child_process'
import { createInterface } from 'readline/promises'
import { promise_timeout } from 'mentie'

import pkg from '../../package.json' with { type: 'json' }

import { command_exists, run } from '../utils/exec.js'
import { AGENTS_DIR, BABYSIT_DIR } from '../utils/paths.js'
import { paint } from '../utils/color.js'
import { log } from '../utils/log.js'
import { read_babysit_config, write_babysit_config } from '../babysit/config.js'
import { is_newer_version, newer_version_available } from './version_check.js'
import { is_babysit_container } from '../utils/platform.js'
import { get_image_name } from '../docker/update.js'
import { SUPPORTED_AGENTS, get_agent } from '../agents/index.js'
import { build_update_strategies } from '../deps/agent_update.js'
import { forget_image_facts } from '../docker/facts.js'
import { resolve_dispatcher_service } from '../web_host/service.js'
import { git_reason, pull_checkout } from '../clone.js'
import { create_update_report, process_alive } from './update_status.js'

// Keep each remote operation bounded so a hung update cannot hold the user
// hostage indefinitely.
const STEP_TIMEOUT_MS = 15_000
const BINARY_DOWNLOAD_TIMEOUT_MS = 120_000
const DOCKER_PULL_TIMEOUT_MS = 120_000

// GitHub release source for compiled binaries (matches scripts/install.sh).
const GITHUB_REPO = `actuallymentor/babysit`
const RELEASES_LATEST_API = `https://api.github.com/repos/${ GITHUB_REPO }/releases/latest`

// User-local install dir — chosen so `babysit update` never needs sudo.
// Must stay in sync with scripts/install.sh's INSTALL_DIR.
const USER_INSTALL_DIR = join( homedir(), `.local`, `bin` )
const USER_INSTALL_PATH = join( USER_INSTALL_DIR, `babysit` )

// The source checkout this file runs from; none in a compiled binary, where it would resolve to /
const BABYSIT_REPO_ROOT = new URL( import.meta.url ).pathname.startsWith( `/$bunfs/` ) ? null : join( dirname( fileURLToPath( import.meta.url ) ), `..`, `..` )

// Automatic updates (on by default): a background `babysit update` at most hourly, started by
// any babysit command and by the web dispatcher's hourly housekeeping (so idle hosts update too)
export const AUTO_UPDATE_LOG = join( BABYSIT_DIR, `auto-update.log` )
const AUTO_UPDATE_STATE = join( BABYSIT_DIR, `auto-update.json` )
export const AUTO_UPDATE_INTERVAL_MS = 60 * 60_000
// Hourly runs append forever otherwise: past this the previous log moves to .old
const AUTO_UPDATE_LOG_MAX_BYTES = 1024 * 1024

// Held for the whole `babysit update`; older than this (or its pid gone) counts as abandoned
export const UPDATE_LOCK = join( BABYSIT_DIR, `update.lock` )
const UPDATE_LOCK_STALE_MS = 2 * 60 * 60_000

// Every step prints through this. `babysit update` swaps in its report, which also
// keeps what happened for the web (update_status.js)
let say = line => console.log( line )

/**
 * `babysit update` — the only update path. Refreshes:
 *   1. babysit itself (git pull for source checkouts, GitHub release download
 *      for compiled installs — see scripts/install.sh)
 *   2. ~/.agents (git pull, if it's a git repo; GitHub over https with the host's token when that fails)
 *   3. the docker image (docker pull)
 *   4. a running babysit web container (docker pull, Compose recreate on a new image)
 *   5. host-installed coding agent CLIs (claude / codex / opencode)
 *      using each agent's declared strategy chain — see deps/agent_update.js
 *
 * Steps run sequentially (not in parallel) so the output reads top-to-bottom,
 * narrating each one so the user can see what happened, what was skipped, and
 * what failed. Step result icons follow common CLI conventions: ✓ done,
 * → skipped, ✗ failed.
 *
 * Regular subcommands also start it hourly in the background (on by default,
 * `babysit update --auto` toggles it; see maybe_auto_update).
 *
 * @param {Object} [cmd] - Parsed command; `flags.auto` toggles automatic updates instead
 * @returns {Promise<void>}
 */
export const cmd_update = async ( { flags = {} } = {} ) => {

    if( flags.auto ) return configure_auto_update()

    console.log( `\nbabysit update — refreshing local install\n` )

    // One update at a time, manual or automatic: two would race on the binary, npm and Docker
    const release = claim_update_lock()
    if( !release ) return console.log( `Another babysit update is running (lock: ${ UPDATE_LOCK }); skipped.` )
    // Any run counts for the hourly schedule: no background one right after a manual one
    stamp_auto_update()

    const report = create_update_report()
    const { step } = report
    say = report.say

    try {
        // Only new code restarts the dispatcher: an hourly run that installed nothing (or failed) leaves it be
        const changed = await step( `babysit`, update_self )
        await step( `agents_repo`, update_agents_repo )
        await step( `image`, () => update_docker_image() )
        await step( `web`, () => update_web_container( run, { restart: changed === true } ) )
        await step( `clis`, update_host_agent_clis )
    } finally {
        report.finish()
        release()
    }

    console.log( `\nUpdate complete.\n` )

}

/**
 * Step 1 — update babysit itself. Two modes, picked automatically:
 *   - source checkout (.git in repo root)  → `git pull --ff-only`
 *   - compiled binary (bun-compiled)       → download latest GitHub release
 *
 * Both modes report what they did with the same `[1/5] babysit ...` header
 * so the output shape is consistent regardless of how babysit was installed.
 * @returns {Promise<boolean>} Whether new code was installed (only then the dispatcher restarts)
 */
const update_self = async () => {

    if( is_compiled_binary() ) return update_babysit_binary()
    if( BABYSIT_REPO_ROOT && existsSync( join( BABYSIT_REPO_ROOT, `.git` ) ) ) return update_babysit_source()

    // Neither a checkout nor a recognisable compiled binary — most likely a
    // node-installed copy run via `node src/index.js` from a non-git dir, or
    // an unusual install layout. We can't safely auto-update either, so
    // surface the situation rather than silently skipping.
    say( `[1/5] babysit` )
    say( `      ${ process.execPath }` )
    say( `      → skipped (not a git checkout and not a compiled binary — install method unknown)\n` )
    return false

}

const update_babysit_source = async () => {

    say( `[1/5] babysit source` )
    say( `      ${ BABYSIT_REPO_ROOT }` )

    // New code only when HEAD moved: an up-to-date pull restarts nothing
    const head = async () => ( await run( `git`, [ `-C`, BABYSIT_REPO_ROOT, `rev-parse`, `HEAD` ] ).catch( () => `` ) ).toString().trim()

    try {
        const before = await head()
        await promise_timeout(
            run( `git`, [ `-C`, BABYSIT_REPO_ROOT, `pull`, `--ff-only` ] ),
            STEP_TIMEOUT_MS
        )
        say( `      ✓ git pull --ff-only succeeded\n` )
        return before !== await head()
    } catch ( e ) {
        say( `      ✗ git pull failed: ${ e.message }\n` )
        return false
    }

}

/**
 * The version a babysit binary reports, or null (missing, broken, too slow).
 * @param {string} path - Binary
 * @returns {string|null}
 */
const installed_version = path => {
    try {
        return execFileSync( path, [ `--version` ], { encoding: `utf8`, timeout: 10_000, stdio: [ `ignore`, `pipe`, `ignore` ] } ).match( /(\d+\.\d+\.\d+)/ )?.[1] || null
    } catch {
        return null
    }
}

const update_babysit_binary = async () => {

    // Pick the install target. If the running binary lives somewhere
    // user-writable (the common case after install.sh moved to ~/.local/bin),
    // overwrite in place. Otherwise — typically a legacy /usr/local/bin
    // install from before the user-local switch — write the new binary to
    // ~/.local/bin/babysit instead and leave the old one alone. This keeps
    // `babysit update` strictly sudo-free; the user can manually `sudo rm`
    // the legacy copy at their leisure.
    const running = process.execPath
    const in_place = is_writable( running )
    const target = in_place ? running : USER_INSTALL_PATH
    const platform_tag = binary_platform_tag()

    say( `[1/5] babysit binary` )
    say( `      running: ${ running }` )
    if( !in_place ) say( `      target:  ${ target } (running binary lives in a non-user-writable dir)` )
    say( `      platform: ${ platform_tag }` )

    if( !platform_tag ) {
        say( `      → skipped (no published binary for ${ platform() }/${ arch() })\n` )
        return false
    }

    let release
    try {
        release = await promise_timeout( fetch_latest_release(), STEP_TIMEOUT_MS )
    } catch ( e ) {
        say( `      ✗ fetching release metadata failed: ${ e.message }\n` )
        return false
    }

    const latest_version = ( release.tag_name || `` ).replace( /^v/, `` )
    say( `      latest release: v${ latest_version || `?` } (current: v${ pkg.version })` )

    // Install only a strictly newer release: never a downgrade of a newer or dev build.
    // A legacy install migrates once: when the user-local copy exists, it is skipped too
    // (else the hourly run would re-download it and restart the dispatcher every hour)
    // (in place: the running version; a legacy install: the user-local copy's own version, since
    // the running legacy binary never changes and would otherwise re-download every hour)
    const installed = in_place ? pkg.version : installed_version( target )
    if( latest_version && installed && !is_newer_version( latest_version, installed ) ) {
        say( `      → skipped (already on latest)\n` )
        return false
    }

    const asset = ( release.assets || [] ).find( a => a.name === `babysit-${ platform_tag }` )
    if( !asset ) {
        say( `      ✗ no binary named babysit-${ platform_tag } in release v${ latest_version }\n` )
        return false
    }

    const tmpfile = join( tmpdir(), `babysit-update-${ Date.now() }` )
    try {
        await download_to_file( asset.browser_download_url, tmpfile )
        chmodSync( tmpfile, 0o755 )
    } catch ( e ) {
        say( `      ✗ download failed: ${ e.message }\n` )
        return false
    }

    try {
        // mkdirSync is a no-op when the dir already exists, and creates the
        // ~/.local/bin parent for users on a fresh account. recursive: true
        // matches the install.sh `mkdir -p`.
        mkdirSync( dirname( target ), { recursive: true } )
        await run( `mv`, [ tmpfile, target ] )
        link_short_name( target )
        say( `      ✓ installed v${ latest_version } to ${ target }\n` )
    } catch ( e ) {
        say( `      ✗ install failed: ${ e.message }` )
        say( `      (downloaded binary left at ${ tmpfile })\n` )
        return false
    }

    if( !in_place ) print_migration_notice( running, target )
    if( !is_on_path( USER_INSTALL_DIR ) ) print_path_warning()
    return true

}

/**
 * Print the one-time heads-up shown when we couldn't write the running
 * binary's location and instead wrote a fresh copy to ~/.local/bin.
 * Tells the user how to remove the legacy file manually (the only sudo
 * use in the whole flow, and it's optional).
 */
const print_migration_notice = ( old_path, new_path ) => {
    say( `      The previous binary at ${ old_path } was NOT modified.` )
    say( `      To remove the legacy copy (one-time, requires sudo):` )
    say( `` )
    say( `          sudo rm ${ old_path }` )
    say( `` )
    say( `      Make sure ${ dirname( new_path ) } comes before ${ dirname( old_path ) } on PATH,` )
    say( `      otherwise the legacy binary will keep shadowing the new one.\n` )
}

/**
 * `sit` is the short name for babysit: a symlink next to the binary. A different
 * program already called sit stays untouched.
 * @param {string} target - Installed babysit binary
 */
export const link_short_name = target => {

    const link = join( dirname( target ), `sit` )
    try {
        if( existsSync( link ) && !lstatSync( link ).isSymbolicLink() ) return
        rmSync( link, { force: true } )
        symlinkSync( basename( target ), link )
    } catch ( e ) {
        say( `      (could not link ${ link }: ${ e.message })` )
    }

}

const print_path_warning = () => {
    say( `      ⚠  ${ USER_INSTALL_DIR } is not on your PATH — the new binary won't be discoverable.` )
    say( `      Add this line to your shell rc (~/.bashrc, ~/.zshrc, etc.):` )
    say( `` )
    say( `          export PATH="$HOME/.local/bin:$PATH"` )
    say( `\n` )
}

/**
 * Step 2 — `git pull` the user's `~/.agents` directory if it's a git repo.
 * Used by users who keep their per-agent prompts/skills under version control.
 *
 * When the plain pull fails (no ssh key in a background run, port 22 blocked), the
 * hardened one tries again, and asks GitHub over https with the host's token
 * (GH_TOKEN, GITHUB_TOKEN or `gh`). Never the plain pull with the token: agents
 * can write this repo's git config, and that must not get to see it.
 * @param {Object} [options]
 * @param {string} [options.dir] - The repository
 * @param {string} [options.clones_dir] - Clone root (pull lock)
 */
export const update_agents_repo = async ( { dir = AGENTS_DIR, clones_dir } = {} ) => {

    const has_git = existsSync( join( dir, `.git` ) )

    say( `[2/5] ~/.agents (per-agent prompts and skills)` )
    say( `      ${ dir }` )

    if( !has_git ) {
        say( `      → skipped (no git repo at ~/.agents)\n` )
        return
    }

    try {
        // The run's own timeout: a pull that hangs is gone before the next one starts
        await run( `git`, [ `-C`, dir, `pull`, `--ff-only` ], {}, STEP_TIMEOUT_MS )
        return say( `      ✓ git pull --ff-only succeeded\n` )
    } catch ( e ) {
        log.debug( `Plain pull of ${ dir } failed: ${ e.message }` )
    }

    try {
        const pulled = pull_checkout( dir, { clones_dir } )
        say( `      ✓ ${ pulled || `already up to date` }\n` )
    } catch ( e ) {
        say( `      ✗ git pull failed: ${ e.reason ? git_reason( e ) : e.message }\n` )
    }

}

/**
 * Step 3 — pull the latest published babysit container image from Docker Hub.
 * This is what changes most often (rebuilt on every release of babysit).
 * @param {Function} [run_command] - Command runner
 * @returns {Promise<void>}
 */
export const update_docker_image = async ( run_command = run ) => {

    const image = get_image_name()

    say( `[3/5] docker image` )
    say( `      ${ image }` )

    // Missing images are normal on first install. Metadata failures must not
    // prevent a pull or turn a successful download into a reported failure.
    const inspect_image = async () => {
        try {
            const output = await run_command( `docker`, [ `image`, `inspect`, image ], {}, STEP_TIMEOUT_MS )
            return JSON.parse( output )[0]
        } catch {
            return null
        }
    }

    const previous = await inspect_image()

    try {
        // Set the subprocess deadline itself; an outer promise cannot extend it.
        await run_command( `docker`, [ `pull`, image ], {}, DOCKER_PULL_TIMEOUT_MS )
    } catch ( e ) {
        say( `      ✗ docker pull failed: ${ e.message }\n` )
        return
    }

    // Launches fall back to remembered image facts while the daemon stalls; a pull makes them stale
    forget_image_facts( image )

    const current = await inspect_image()
    if( !current?.Id ) {
        say( `      ✓ docker pull succeeded (image version unavailable)\n` )
        return
    }

    const version = current.Config?.Labels?.[ `org.opencontainers.image.version` ]
    const release = version && version !== `unknown` ? `v${ version.replace( /^v/, `` ) }` : `version unavailable`
    const status = previous?.Id === current.Id ? `already up to date` : `downloaded image`
    say( `      ✓ ${ status }: ${ release }\n` )

}

// `babysit web init` and examples/compose.web.yml run this image; `:local` is built, not pulled
const WEB_IMAGE_PATTERN = /^(docker\.io\/)?actuallymentor\/babysit-web(?!:local$)([:@]|$)/

/**
 * Find running web containers by the image reference they were started from.
 * The Image column of `docker ps` turns into a bare ID once the tag moves, so read Config.Image.
 * @param {Function} run_command - Command runner
 * @returns {Promise<Object[]>} docker inspect records
 */
const find_web_containers = async run_command => {

    const ids = ( await run_command( `docker`, [ `ps`, `-q` ], {}, STEP_TIMEOUT_MS ) ).split( /\s+/ ).filter( Boolean )
    if( !ids.length ) return []

    const containers = JSON.parse( await run_command( `docker`, [ `inspect`, ...ids ], {}, STEP_TIMEOUT_MS ) )
    return containers.filter( ( { Config } ) => WEB_IMAGE_PATTERN.test( Config.Image ) )

}

/**
 * Recreate a container through the Compose project that started it, found via its labels.
 * @param {Object} container - docker inspect record
 * @param {Function} run_command - Command runner
 * @returns {Promise<boolean>} False when Compose does not manage this container
 */
const recreate_web_container = async ( { Config, Mounts = [], NetworkSettings = {} }, run_command ) => {

    const { Image: image, Labels: labels = {}, Env: container_env = [], User: user = `` } = Config
    const project = labels[ `com.docker.compose.project` ]
    const service = labels[ `com.docker.compose.service` ]
    const config_files = labels[ `com.docker.compose.project.config_files` ]
    const working_dir = labels[ `com.docker.compose.project.working_dir` ]
    const env_files = labels[ `com.docker.compose.project.environment_file` ]

    if( !project || !service || !config_files || !working_dir ) return false

    // The documented compose file reads variables that were only in the shell that started it.
    // Recover them from the container, so a fresh shell cannot fall back to the wrong tag, bridge or network.
    const [ uid, gid ] = user.split( `:` )
    const [ , tag ] = image.match( /:([^:/]+)$/ ) || []
    const access_mount = Mounts.find( ( { Destination } ) => Destination === `/bridge/access` )

    // The documented compose file joins one network; with several, nothing says which is the proxy
    const networks = Object.keys( NetworkSettings.Networks || {} )
    const proxy_network = networks.length === 1 ? networks[0] : undefined

    const web_env = container_env.filter( entry => entry.startsWith( `BABYSIT_WEB_` ) ).map( entry => entry.split( /=(.*)/s ) )
    const started_env = [
        ...web_env,
        [ `BABYSIT_WEB_UID`, uid ],
        [ `BABYSIT_WEB_GID`, gid ],
        [ `BABYSIT_WEB_TAG`, tag ],
        [ `BABYSIT_WEB_BRIDGE_DIR`, access_mount && dirname( access_mount.Source ) ],
        [ `BABYSIT_WEB_PROXY_NETWORK`, proxy_network ],
    ].filter( ( [ , value ] ) => value )

    const files = config_files.split( `,` ).flatMap( file => [ `-f`, file ] )
    const environment_files = env_files ? env_files.split( `,` ).flatMap( file => [ `--env-file`, file ] ) : []
    const args = [ `compose`, `-p`, project, `--project-directory`, working_dir, ...files, ...environment_files, `up`, `-d`, `--no-deps`, service ]

    // Set values still win, as they would in the shell
    const env = { ...Object.fromEntries( started_env ), ...process.env }
    await run_command( `docker`, args, { env }, DOCKER_PULL_TIMEOUT_MS )
    return true

}

/**
 * Pull one web container's image and move the container onto it when the image changed.
 * @param {Object} container - docker inspect record
 * @param {Function} run_command - Command runner
 * @returns {Promise<void>}
 */
const refresh_web_container = async ( container, run_command ) => {

    const { Name: name, Image: running_id, Config: { Image: image } } = container
    say( `      ${ name.replace( /^\//, `` ) } (${ image })` )

    try {

        await run_command( `docker`, [ `pull`, image ], {}, DOCKER_PULL_TIMEOUT_MS )
        const [ { Id: pulled_id } ] = JSON.parse( await run_command( `docker`, [ `image`, `inspect`, image ], {}, STEP_TIMEOUT_MS ) )

        if( pulled_id === running_id ) return say( `      ✓ already up to date` )

        const recreated = await recreate_web_container( container, run_command )
        say( recreated
            ? `      ✓ restarted on the new image`
            : `      → pulled, not started by Compose: recreate it by hand to use the new image` )

    } catch ( e ) {
        say( `      ✗ web update failed: ${ e.message }` )
    }

}

/**
 * Step 4 — pull the image of each running babysit web container and restart it
 * when that image changed. Stopped containers stay stopped.
 * @param {Function} [run_command] - Command runner
 * @param {Object} [options]
 * @param {boolean} [options.restart=true] - Restart the host dispatcher afterwards (only a new binary needs it)
 * @returns {Promise<void>}
 */
export const update_web_container = async ( run_command = run, { restart = true } = {} ) => {

    say( `[4/5] babysit web` )

    try {

        const containers = await find_web_containers( run_command )
        if( !containers.length ) say( `      → skipped (no running babysit web container)` )
        for( const container of containers ) await refresh_web_container( container, run_command )

    } catch ( e ) {
        say( `      ✗ listing containers failed: ${ e.message }` )
    }

    if( restart ) await restart_web_dispatcher( { run_command } )

    say( `` )

}

/**
 * The host dispatcher is a long-running service on the babysit binary: without
 * a restart it keeps serving the old code after an update (old protocol
 * validators reject new web requests, old lifecycle ops run). Restart it only
 * when `babysit web init` installed it; never install it here.
 * @param {Object} [options] - Seams
 * @param {Function} [options.run_command=run]
 * @param {Object|null} [options.service] - From resolve_dispatcher_service
 * @param {number} [options.uid] - launchd user id
 */
export const restart_web_dispatcher = async ( { run_command = run, service = resolve_dispatcher_service(), uid = process.getuid?.() } = {} ) => {

    if( !service?.installed ) return

    try {
        if( service.kind === `systemd` ) await run_command( `systemctl`, [ `--user`, `try-restart`, service.label ] )
        else await run_command( `launchctl`, [ `kickstart`, `-k`, `gui/${ uid }/${ service.label }` ] )
        say( `      ✓ web dispatcher restarted on the new version` )
    } catch ( e ) {
        const hint = service.kind === `systemd` ? `systemctl --user restart ${ service.label }` : `babysit web init`
        say( `      ✗ web dispatcher restart failed (${ e.message }); run: ${ hint }` )
    }

}

// Per-agent host CLI upgrade is network-bound (npm registry, brew bottle
// download, agent self-update endpoint). Generous ceiling — a stuck `claude
// update` shouldn't gate the next agent.
const AGENT_UPDATE_TIMEOUT_MS = 60_000

/**
 * Step 5 — upgrade each supported coding agent CLI on the host
 * (claude / codex / opencode). Per-agent narration: skip cleanly
 * when the binary isn't on PATH, otherwise try the registered strategies in
 * order (self_update → npm → brew, gated by realpath detection so an
 * npm-installed agent never accidentally triggers brew). The docker image
 * carries its own pinned copies, so failures here are non-fatal.
 */
const update_host_agent_clis = async () => {

    say( `[5/5] host coding agent CLIs` )

    for( const name of SUPPORTED_AGENTS ) {

        const agent = get_agent( name )

        if( !command_exists( agent.bin ) ) {
            say( `      ${ name }: → not installed on host, skipping` )
            continue
        }

        const strategies = build_update_strategies( agent )
        if( strategies.length === 0 ) {
            say( `      ${ name }: → no update strategies registered, skipping` )
            continue
        }

        let succeeded = false
        let last_error = null

        for( const strategy of strategies ) {

            if( strategy.detect && !strategy.detect() ) continue

            try {
                await promise_timeout(
                    run( strategy.cmd, strategy.args ),
                    AGENT_UPDATE_TIMEOUT_MS
                )
                say( `      ${ name }: ✓ updated via ${ strategy.name }` )
                succeeded = true
                break
            } catch ( e ) {
                last_error = e
            }

        }

        if( !succeeded ) {
            const detail = last_error ? `: ${ last_error.message }` : ` (no matching strategy)`
            say( `      ${ name }: ✗ all strategies failed${ detail }` )
        }

    }

    say( `` )

}

// --- automatic updates -----------------------------------------------------

/**
 * Ask Y/n; an empty answer means yes.
 * @param {string} question - Prompt text
 * @returns {Promise<boolean>}
 */
const ask_yes = async question => {
    const prompt = createInterface( { input: process.stdin, output: process.stdout } )
    try {
        return /^(y(es)?)?$/i.test( ( await prompt.question( question ) ).trim() )
    } finally {
        prompt.close()
    }
}

/**
 * `babysit update --auto` — ask, then store the answer in ~/.babysit/config.json.
 * @param {Object} [deps]
 * @param {Function} [deps.ask] - Y/n prompt seam
 * @param {Function} [deps.write_config] - Config writer seam
 * @returns {Promise<boolean>} Whether automatic updates are now on
 */
export const configure_auto_update = async ( { ask = ask_yes, write_config = write_babysit_config } = {} ) => {

    const enabled = await ask( `Enable automatic updates? Y/n ` )
    write_config( { auto_update: enabled } )

    console.log( enabled
        ? `Automatic updates on: babysit update runs hourly in the background (log: ${ AUTO_UPDATE_LOG }).`
        : `Automatic updates off. Run babysit update to update by hand.` )
    return enabled

}

/**
 * Take the cross-process update lock (exclusive create), clearing an abandoned one.
 * @param {Object} [deps]
 * @param {string} [deps.path] - Lock file
 * @param {Function} [deps.now] - () => epoch ms
 * @param {Function} [deps.alive] - (pid) => whether that process still runs
 * @returns {Function|null} Release function, or null while another update holds it
 */
export const claim_update_lock = ( {
    path = UPDATE_LOCK,
    now = Date.now,
    alive = process_alive,
} = {} ) => {

    mkdirSync( dirname( path ), { recursive: true } )
    const stamp = JSON.stringify( { pid: process.pid, at: now() } )
    const take = () => {
        writeFileSync( path, stamp, { flag: `wx` } )
        // Release only our own lock: a stale-cleared one may belong to a newer run by now
        return () => {
            if( read_json( path )?.pid === process.pid ) rmSync( path, { force: true } )
        }
    }

    try {
        return take()
    } catch ( error ) {
        if( error.code !== `EEXIST` ) throw error
    }

    // Unreadable or empty (a claimer mid-write) counts as held until it is old
    const held = read_json( path )
    let age = Infinity
    try {
        age = now() - statSync( path ).mtimeMs
    } catch {
        // Gone meanwhile: try to take it below
    }
    const live = held ? alive( held.pid ) && now() - held.at < UPDATE_LOCK_STALE_MS : age < UPDATE_LOCK_STALE_MS
    if( live ) return null

    // Take over by renaming it away: atomic, so of two claimers that both saw it abandoned
    // only one moves it, and nobody ever deletes a lock someone else just took
    try {
        renameSync( path, `${ path }.${ process.pid }.stale` )
        rmSync( `${ path }.${ process.pid }.stale`, { force: true } )
    } catch {
        return null
    }
    try {
        return take()
    } catch {
        return null
    }

}

/**
 * Keep the automatic update log bounded: one previous generation in `.old`.
 * @param {string} [path] - Log file
 */
const trim_update_log = ( path = AUTO_UPDATE_LOG ) => {
    try {
        if( statSync( path ).size > AUTO_UPDATE_LOG_MAX_BYTES ) renameSync( path, `${ path }.old` )
    } catch {
        // No log yet: nothing to trim
    }
}

/**
 * Record an update start for the hourly schedule.
 * @param {Object} [options]
 * @param {string} [options.state_path] - Record file
 * @param {number} [options.now] - Epoch ms
 */
const stamp_auto_update = ( { state_path = AUTO_UPDATE_STATE, now = Date.now() } = {} ) => {
    mkdirSync( dirname( state_path ), { recursive: true } )
    writeFileSync( state_path, JSON.stringify( { started_at: now } ) )
}

const read_json = path => {
    try {
        return JSON.parse( readFileSync( path, `utf8` ) )
    } catch {
        return null
    }
}

/**
 * Run `babysit update` detached, output appended to the auto-update log.
 * @returns {void}
 */
const spawn_background_update = () => {

    mkdirSync( dirname( AUTO_UPDATE_LOG ), { recursive: true } )
    const output = openSync( AUTO_UPDATE_LOG, `a` )

    // Same re-spawn rule as the monitor daemon: compiled binaries take the verb directly
    const args = is_compiled_binary() ? [ `update` ] : [ process.argv[1], `update` ]
    try {
        const child = spawn( process.execPath, args, { detached: true, stdio: [ `ignore`, output, output ] } )
        child.on( `error`, error => log.debug( `Background update failed to start: ${ error.message }` ) )
        child.unref()
    } finally {
        // The child holds its own copy
        closeSync( output )
    }

}

/**
 * With automatic updates on (the default), start one background `babysit update`
 * when the last one started an hour or more ago: it refreshes babysit, ~/.agents,
 * the image and the host agent CLIs, which ship more often than babysit does.
 * Never waits on the network, and runs only from an installed (compiled) binary
 * on the host: not inside an agent container (the host owns updates), and not
 * from a source checkout (no surprise `git pull`, no updates from test runs). Announced only when a newer babysit release is known (cached lookup).
 * @param {Object} [deps]
 * @param {Function} [deps.read_config] - Host config reader
 * @param {Function} [deps.version_check] - Cached newer-release lookup
 * @param {Function} [deps.start_update] - Background update launcher
 * @param {Function} [deps.in_container] - Whether this runs inside an agent container
 * @param {Function} [deps.compiled] - Whether this is the installed compiled binary
 * @param {string} [deps.state_path] - Last attempt record
 * @param {number} [deps.now] - Epoch milliseconds
 * @param {boolean} [deps.quiet=false] - Never print (the dispatcher's own runs)
 * @returns {boolean} Whether an update started
 */
export const maybe_auto_update = ( {
    read_config = read_babysit_config,
    version_check = newer_version_available,
    start_update = spawn_background_update,
    in_container = is_babysit_container,
    compiled = is_compiled_binary,
    state_path = AUTO_UPDATE_STATE,
    now = Date.now(),
    quiet = false,
} = {} ) => {

    if( !compiled() || in_container() || !read_config().auto_update ) return false

    // One per hour, whoever asks: the record is shared by every command and the dispatcher.
    // A stamp in the future (the clock stepped back) counts as stale. Overlap is the lock's job
    const last = read_json( state_path )
    const since = now - ( last?.started_at ?? -Infinity )
    if( since >= 0 && since < AUTO_UPDATE_INTERVAL_MS ) return false

    try {
        stamp_auto_update( { state_path, now } )
        trim_update_log()
        start_update()
    } catch ( error ) {
        log.debug( `Automatic update did not start: ${ error.message }` )
        return false
    }

    const { latest } = quiet ? {} : version_check()
    if( latest ) console.error( paint( `Updating babysit to v${ latest } in the background (log: ${ AUTO_UPDATE_LOG })`, `dim` ) )
    return true

}

// --- helpers ---------------------------------------------------------------

/**
 * Detect whether the current process is the bun-compiled babysit binary.
 * Same heuristic as src/cli/start.js#spawn_monitor_daemon: bun sets
 * argv[1] to a synthetic `/$bunfs/...` path; node sets it to the .js entry.
 * @returns {boolean}
 */
export const is_compiled_binary = () => {
    const argv1 = process.argv[1] || ``
    return argv1.startsWith( `/$bunfs` ) || argv1 === ``
}

/**
 * Map the running platform/arch onto the release-asset suffix used by
 * scripts/install.sh and the .github/workflows release pipeline. Returns
 * null for unsupported combinations so the caller can skip cleanly.
 * @returns {string|null}
 */
export const binary_platform_tag = () => {

    const os_map = { darwin: `darwin`, linux: `linux` }
    const arch_map = { x64: `x64`, arm64: `arm64` }

    const os = os_map[ platform() ]
    const cpu = arch_map[ arch() ]
    if( !os || !cpu ) return null
    return `${ os }-${ cpu }`

}

/** @returns {Promise<{ tag_name: string, assets: { name: string, browser_download_url: string }[] }>} */
const fetch_latest_release = async () => {

    const response = await fetch( RELEASES_LATEST_API, {
        headers: {
            accept: `application/vnd.github+json`,
            'user-agent': `babysit-updater`,
        },
    } )

    if( !response.ok ) {
        throw new Error( `GitHub API returned ${ response.status } ${ response.statusText }` )
    }

    return await response.json()

}

/**
 * Stream a URL into a file via curl. We shell out instead of piping the
 * fetch body through Node so a network stall hits curl's own connect/read
 * timeouts (and so progress goes through the kernel rather than the JS
 * heap for ~50 MB binaries).
 */
const download_to_file = ( url, dest ) =>
    run( `curl`, [ `-fsSL`, `-o`, dest, url ], {}, BINARY_DOWNLOAD_TIMEOUT_MS )

/**
 * Writability check for the install target — both the file (so we can
 * overwrite it) and its containing directory (so we can `mv` over it,
 * which on POSIX is unlink + create). Defaults to false on error so the
 * migration branch fires — wrong-direction conservatism.
 */
const is_writable = ( path ) => {
    try {
        accessSync( path, fs_constants.W_OK )
        accessSync( dirname( path ), fs_constants.W_OK )
        return true
    } catch {
        return false
    }
}

/**
 * Plain string check — does the given directory appear in $PATH? Used to
 * warn when a fresh `~/.local/bin` install wouldn't be discoverable.
 */
export const is_on_path = ( dir ) => {
    const sep = platform() === `win32` ? `;` : `:`
    return ( process.env.PATH || `` ).split( sep ).includes( dir )
}
