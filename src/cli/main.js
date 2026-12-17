// Host commands share the container's ~/.babysitrc setup (API keys)
import '../boot_babysitrc.js'

// JSON import attribute embeds at build time; runtime fs reads resolve to /$bunfs in compiled binaries
import pkg from '../../package.json' with { type: 'json' }

import { statSync } from 'fs'

import { log } from '../utils/log.js'
import { parse_args } from './parse.js'
import { show_help } from './help.js'
import { wants_help } from './help_topics.js'
import { launch_from_menu } from './launcher.js'
import { cmd_launch_dir } from './compose.js'
import { save_launch_defaults } from '../babysit/launch_defaults.js'
import { cmd_start } from './start.js'
import { cmd_list } from './list.js'
import { cmd_watch, watch_after_detach } from './watch.js'
import { cmd_freeze } from './freeze.js'
import { cmd_fork } from './fork.js'
import { cmd_init } from './init.js'
import { cmd_audit } from './audit.js'
import { cmd_clean } from './clean.js'
import { cmd_archive } from './archive.js'
import { cmd_open } from './open.js'
import { cmd_queue } from './queue.js'
import { cmd_share } from './share.js'
import { cmd_resume, is_resume_listing } from './resume.js'
import { cmd_recover, cmd_close, cmd_recovery_shutdown } from './recover.js'
import { cmd_reboot_notice } from '../sessions/reboot_notice.js'
import { cmd_restart } from './restart.js'
import { cmd_recover_init } from './recover_init.js'
import { cmd_monitor } from './monitor.js'
import { cmd_update, maybe_auto_update } from './update.js'
import { cmd_config } from './config.js'
import { cmd_doctor } from './doctor.js'
import { cmd_auth, would_launch_logged_in } from './auth.js'
import { cmd_prune } from './prune.js'
import { cmd_web } from './web.js'
import { cmd_rename } from './rename.js'
import { cmd_web_op } from '../web_host/op.js'
import { cmd_mac, cmd_windows } from './remote.js'
import { check_dependencies, runtime_hint } from '../deps/check.js'
import { time_phase_sync } from '../utils/timing.js'
import { detect_mode } from '../utils/platform.js'
import { STAGED_AGENTS } from '../docker/assets/effort/benchmark-providers.mjs'
import { run_effort, run_model, run_exit, run_stuck, run_loop, run_reset, run_ask, run_threads, run_artifact } from '../docker/assets/effort/command.mjs'
import { run_usage } from './usage.js'
import { get_agent } from '../agents/index.js'
import { cmd_shell_init } from './shell_init.js'
import { COMMANDS, command_named } from './registry.js'

const is_directory = path => {
    try {
        return statSync( path ).isDirectory()
    } catch {
        return false
    }
}

// Registry `quiet`: machine-run (monitor, boot recovery, scripted `mode`) or
// self-updating verbs never start a background update
const QUIET_VERBS = new Set( COMMANDS.filter( command => command.quiet ).map( command => command.name ) )

// Registry `deps`: verbs that need a dep check before they run. `help` and
// `--version` are pure metadata reads, `__monitor` is a background daemon that
// inherits the foreground's already-checked environment, and `update` runs its
// own dep check inside `cmd_update`.
const DEP_CHECK_VERBS = new Set( COMMANDS.filter( command => command.deps ).map( command => command.name ) )

// In-session helpers (registry `context: container`) keep the container helper's
// argv and output; usage alone returns an exit code
const IN_SESSION = {
    effort: run_effort,
    // Host shells answer "what would a container get?" with the launcher's own staging check
    model: args => run_model( args, {
        host: detect_mode() === `host`,
        staged_logins: () => Object.fromEntries( STAGED_AGENTS.map( name => [ name, would_launch_logged_in( get_agent( name ) ) ] ) ),
    } ),
    exit: run_exit, stuck: run_stuck, reset: run_reset, loop: run_loop, ask: run_ask, threads: run_threads, artifact: run_artifact,
}

// Commands that report through the exit code
const exit_code = run => async cmd => {
    process.exitCode = await run( cmd )
}

// One handler per host command the parser returns
const HANDLERS = {
    start: cmd_start,
    launch_dir: cmd_launch_dir,
    recover: cmd => {
        if( cmd.recover_verb === `init` ) return cmd_recover_init( cmd )
        if( cmd.flags.shutdown ) return cmd_recovery_shutdown()
        if( cmd.flags.notify ) return cmd_reboot_notice()
        return cmd_recover( cmd )
    },
    freeze: exit_code( cmd_freeze ),
    unfreeze: exit_code( cmd_freeze ),
    archive: exit_code( cmd_archive ),
    rename: cmd_rename,
    close: cmd_close,
    restart: cmd_restart,
    // `babysit <agent> resume <id>` arrives with agent set — go to cmd_start
    // `babysit resume <id>` arrives with agent: null — needs cmd_resume to look up the stored session
    resume: cmd => cmd.agent ? cmd_start( cmd ) : cmd_resume( cmd ),
    list: cmd_list,
    fork: cmd_fork,
    watch: cmd_watch,
    init: cmd_init,
    audit: exit_code( cmd_audit ),
    clean: exit_code( cmd_clean ),
    open: cmd_open,
    queue: exit_code( cmd_queue ),
    share: exit_code( cmd_share ),
    update: cmd_update,
    config: cmd_config,
    'shell-init': cmd_shell_init,
    mode: () => console.log( detect_mode() ),
    prune: cmd_prune,
    web: cmd_web,
    mac: exit_code( cmd_mac ),
    windows: exit_code( cmd_windows ),
    doctor: cmd_doctor,
    auth: exit_code( cmd_auth ),
    __monitor: cmd_monitor,
}

/**
 * Main entry point
 */
const main = async () => {

    // `<command> [sub] --help` and `help <command>` print that command's page
    // before any command-specific parsing can reject or run it
    if( wants_help( process.argv.slice( 2 ) ) ) {
        show_help( process.argv.slice( 2 ) )
        return
    }

    // Keep the container helper and full CLI's syntax identical for in-session commands
    const [ word, ...rest ] = process.argv.slice( 2 )
    if( command_named( word )?.context === `container` ) {
        if( word === `usage` ) process.exitCode = await run_usage( rest )
        else console.log( await IN_SESSION[ word ]( rest ) )
        return
    }

    // The web dispatcher's lifecycle child: one JSON operation, never parsed as flags
    if( word === `__web-op` ) {
        process.exitCode = await cmd_web_op( rest )
        return
    }

    let cmd = parse_args( process.argv.slice( 2 ) )

    // --version
    if( cmd.flags.version ) {
        console.log( `babysit v${ pkg.version }` )
        process.exit( 0 )
    }

    // Explicit help
    if( cmd.flags.help || cmd.verb === `help` ) {
        show_help()
        process.exit( 0 )
    }

    // `--config DIR/` starts every yaml in DIR; launch flags live in the files.
    // `babysit audit --config DIR/` reads the same files without starting anything.
    if( cmd.verb !== `audit` && cmd.verb !== `clean` && cmd.flags.config && is_directory( cmd.flags.config ) ) {
        if( cmd.verb !== `launch` || cmd.flags.name || cmd.flags.ports?.length || typeof cmd.flags.log === `string` || cmd.flags.env_exclude ) {
            throw new Error( `babysit --config DIR/ takes no agent, name, or flags besides --yes; declare them in each yaml's launch: section` )
        }
        cmd = { ...cmd, verb: `launch_dir` }
    }

    if( cmd.verb === `launch` ) {
        cmd = await launch_from_menu( { name: cmd.flags.name || ``, config: cmd.flags.config, flags: cmd.flags } )
        if( !cmd ) return
        try {
            // A fork's toggles come from its parent; they are no launch default
            if( cmd.verb !== `fork` ) save_launch_defaults( cmd )
        } catch ( error ) {
            log.warn( `Could not save launch defaults: ${ error.message }` )
        }
    }

    // Pre-flight: dep check only. Self-update is no longer implicit — users
    // run `babysit update` when they want to refresh the repo, docker image,
    // and host agent CLIs. Auto-pulling on every command was surprising and
    // slowed session start, especially on flaky networks.
    // Runtime-neutral (tmux, git) unless the verb drives Docker or `--host` is
    // typed: list/watch/open and host resumes work on a Docker-less box, and
    // `start` checks the runtime it resolves. Reading the durable session
    // registry is a local filesystem operation, so bare `babysit resume` skips it.
    if( DEP_CHECK_VERBS.has( cmd.verb ) && !is_resume_listing( cmd ) ) {
        const runtime = runtime_hint( cmd )
        if( !time_phase_sync( `dependencies`, () => check_dependencies( { runtime, agent: cmd.agent } ) ) ) {
            log.error( `Missing dependencies. Install them and try again.` )
            process.exit( 1 )
        }
        // What passed here, so start does not probe it twice
        cmd = { ...cmd, preflight: { runtime, agent: cmd.agent || null } }
    }

    // Opt-in (`babysit update --auto`): a known newer release installs in the background
    if( !QUIET_VERBS.has( cmd.verb ) ) maybe_auto_update()

    // Dispatch to subcommand
    const handler = HANDLERS[ cmd.verb ]
    if( handler ) await handler( cmd )
    else show_help()

    // Detaching (ctrl+b d) or closing a session opened here lands on the interactive watch list
    const watched = cmd.verb === `watch` || await watch_after_detach()

    // Watch leaves usage refreshes in flight; they must not hold the shell or the wrapper's attach
    if( watched ) process.exit( process.exitCode ?? 0 )

}

// Run
main().catch( e => {
    log.error( e.message )
    process.exit( 1 )
} )
