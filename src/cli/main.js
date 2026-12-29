// JSON import attribute embeds at build time; runtime fs reads resolve to /$bunfs in compiled binaries
import pkg from '../../package.json' with { type: 'json' }

import { statSync } from 'fs'

import { wants_help } from './help_topics.js'
import { detect_mode } from '../utils/platform.js'
import { COMMANDS, command_named } from './registry.js'

const is_directory = path => {
    try {
        return statSync( path ).isDirectory()
    } catch {
        return false
    }
}

// Inline resume-listing predicate matching src/cli/resume.js so main.js doesn't
// eagerly import resume.js + start.js
const is_resume_listing = cmd => Boolean(
    cmd?.verb === `resume` && !cmd.agent && !cmd.session_id
)

// Registry `quiet`: machine-run (monitor, boot recovery, scripted `mode`) or
// self-updating verbs never start a background update
const QUIET_VERBS = new Set( COMMANDS.filter( command => command.quiet ).map( command => command.name ) )

// Registry `deps`: verbs that need a dep check before they run. `help` and
// `--version` are pure metadata reads, `__monitor` is a background daemon that
// inherits the foreground's already-checked environment, and `update` runs its
// own dep check inside `cmd_update`.
const DEP_CHECK_VERBS = new Set( COMMANDS.filter( command => command.deps ).map( command => command.name ) )

// In-session helpers (registry `context: container`) keep the container helper's
// argv and output; lazy-loaded with static specifiers for `bun build --compile`
const run_in_session = async ( word, rest ) => {
    if( word === `usage` ) {
        const { run_usage } = await import( './usage.js' )
        process.exitCode = await run_usage( rest )
        return
    }
    const effort_mod = await import( '../docker/assets/effort/command.mjs' )
    if( word === `model` ) {
        const [ { STAGED_AGENTS }, { would_launch_logged_in }, { get_agent } ] = await Promise.all( [
            import( '../docker/assets/effort/benchmark-providers.mjs' ),
            import( './auth.js' ),
            import( '../agents/index.js' ),
        ] )
        console.log( await effort_mod.run_model( rest, {
            host: detect_mode() === `host`,
            staged_logins: () => Object.fromEntries( STAGED_AGENTS.map( name => [ name, would_launch_logged_in( get_agent( name ) ) ] ) ),
        } ) )
        return
    }
    const map = {
        effort: effort_mod.run_effort,
        exit: effort_mod.run_exit,
        stuck: effort_mod.run_stuck,
        reset: effort_mod.run_reset,
        loop: effort_mod.run_loop,
        ask: effort_mod.run_ask,
        threads: effort_mod.run_threads,
        artifact: effort_mod.run_artifact,
    }
    console.log( await map[ word ]( rest ) )
}

// Commands that report through the exit code
const exit_code = loader => async cmd => {
    const run = await loader()
    process.exitCode = await run( cmd )
}

// One lazy handler per host command (static string specifiers keep bun --compile bundling intact)
const HANDLERS = {
    start: async cmd => ( await import( './start.js' ) ).cmd_start( cmd ),
    launch_dir: async cmd => ( await import( './compose.js' ) ).cmd_launch_dir( cmd ),
    recover: async cmd => {
        if( cmd.recover_verb === `init` ) return ( await import( './recover_init.js' ) ).cmd_recover_init( cmd )
        if( cmd.flags.shutdown ) return ( await import( './recover.js' ) ).cmd_recovery_shutdown()
        if( cmd.flags.notify ) return ( await import( '../sessions/reboot_notice.js' ) ).cmd_reboot_notice()
        return ( await import( './recover.js' ) ).cmd_recover( cmd )
    },
    freeze: exit_code( () => import( './freeze.js' ).then( m => m.cmd_freeze ) ),
    unfreeze: exit_code( () => import( './freeze.js' ).then( m => m.cmd_freeze ) ),
    archive: exit_code( () => import( './archive.js' ).then( m => m.cmd_archive ) ),
    rename: async cmd => ( await import( './rename.js' ) ).cmd_rename( cmd ),
    close: async cmd => ( await import( './recover.js' ) ).cmd_close( cmd ),
    restart: async cmd => ( await import( './restart.js' ) ).cmd_restart( cmd ),
    // `babysit <agent> resume <id>` arrives with agent set — go to cmd_start
    // `babysit resume <id>` arrives with agent: null — needs cmd_resume to look up the stored session
    resume: async cmd => cmd.agent
        ? ( await import( './start.js' ) ).cmd_start( cmd )
        : ( await import( './resume.js' ) ).cmd_resume( cmd ),
    list: async cmd => ( await import( './list.js' ) ).cmd_list( cmd ),
    fork: async cmd => ( await import( './fork.js' ) ).cmd_fork( cmd ),
    watch: async cmd => ( await import( './watch.js' ) ).cmd_watch( cmd ),
    init: async cmd => ( await import( './init.js' ) ).cmd_init( cmd ),
    audit: exit_code( () => import( './audit.js' ).then( m => m.cmd_audit ) ),
    clean: exit_code( () => import( './clean.js' ).then( m => m.cmd_clean ) ),
    open: async cmd => ( await import( './open.js' ) ).cmd_open( cmd ),
    queue: exit_code( () => import( './queue.js' ).then( m => m.cmd_queue ) ),
    share: exit_code( () => import( './share.js' ).then( m => m.cmd_share ) ),
    update: async cmd => ( await import( './update.js' ) ).cmd_update( cmd ),
    config: async cmd => ( await import( './config.js' ) ).cmd_config( cmd ),
    'shell-init': async cmd => ( await import( './shell_init.js' ) ).cmd_shell_init( cmd ),
    mode: () => console.log( detect_mode() ),
    prune: async cmd => ( await import( './prune.js' ) ).cmd_prune( cmd ),
    // Only babysit web user reports through an exit code
    web: async cmd => {
        const code = await ( await import( './web.js' ) ).cmd_web( cmd )
        if( Number.isInteger( code ) ) process.exitCode = code
    },
    mounts: exit_code( () => import( './mounts.js' ).then( m => m.cmd_mounts ) ),
    mac: exit_code( () => import( './remote.js' ).then( m => m.cmd_mac ) ),
    windows: exit_code( () => import( './remote.js' ).then( m => m.cmd_windows ) ),
    doctor: async cmd => ( await import( './doctor.js' ) ).cmd_doctor( cmd ),
    auth: exit_code( () => import( './auth.js' ).then( m => m.cmd_auth ) ),
    __monitor: async cmd => ( await import( './monitor.js' ) ).cmd_monitor( cmd ),
}

/**
 * Main entry point
 */
const main = async () => {

    // `<command> [sub] --help` and `help <command>` print that command's page
    // before any command-specific parsing or ~/.babysitrc sourcing runs
    if( wants_help( process.argv.slice( 2 ) ) ) {
        const { show_help } = await import( './help.js' )
        show_help( process.argv.slice( 2 ) )
        return
    }

    // Host commands share the container's ~/.babysitrc setup (API keys, BABYSIT_DEBUG).
    // Import log.js AFTER boot_babysitrc so BABYSIT_DEBUG/LOG_LEVEL from ~/.babysitrc take effect.
    await import( '../boot_babysitrc.js' )
    const { log } = await import( '../utils/log.js' )

    // Keep the container helper and full CLI's syntax identical for in-session commands
    const [ word, ...rest ] = process.argv.slice( 2 )
    if( command_named( word )?.context === `container` ) {
        await run_in_session( word, rest )
        return
    }

    // The web dispatcher's lifecycle child: one JSON operation, never parsed as flags
    if( word === `__web-op` ) {
        const { cmd_web_op } = await import( '../web_host/op.js' )
        process.exitCode = await cmd_web_op( rest )
        return
    }

    // Its look at (or pull of) a repo's remote, for the New thread sheet
    if( word === `__repo-sync` ) {
        const { cmd_repo_sync } = await import( '../web_host/repo_sync.js' )
        process.exitCode = cmd_repo_sync( rest )
        return
    }

    // Its look at what fills the disk
    if( word === `__disk-map` ) {
        const { cmd_disk_map } = await import( '../disk_map.js' )
        process.exitCode = await cmd_disk_map()
        return
    }

    // Its hourly measurement of the clones and the build cache
    if( word === `__disk-health` ) {
        const { cmd_disk_health } = await import( '../disk_health.js' )
        process.exitCode = await cmd_disk_health()
        return
    }

    const { parse_args } = await import( './parse.js' )
    let cmd = parse_args( process.argv.slice( 2 ) )

    // --version
    if( cmd.flags.version ) {
        console.log( `babysit v${ pkg.version }` )
        process.exit( 0 )
    }

    // Explicit help
    if( cmd.flags.help || cmd.verb === `help` ) {
        const { show_help } = await import( './help.js' )
        show_help()
        process.exit( 0 )
    }

    // `--config DIR/` starts every yaml in DIR; launch flags live in the files.
    // `babysit audit --config DIR/` reads the same files without starting anything.
    if( cmd.verb !== `audit` && cmd.verb !== `clean` && cmd.flags.config && is_directory( cmd.flags.config ) ) {
        if( cmd.verb !== `launch` || cmd.flags.name || cmd.flags.ports?.length || typeof cmd.flags.log === `string` || cmd.flags.env_exclude || cmd.flags.mounts ) {
            throw new Error( `babysit --config DIR/ takes no agent, name, or flags besides --yes; declare them in each yaml's launch: section` )
        }
        cmd = { ...cmd, verb: `launch_dir` }
    }

    if( cmd.verb === `launch` ) {
        const { launch_from_menu } = await import( './launcher.js' )
        cmd = await launch_from_menu( { name: cmd.flags.name || ``, config: cmd.flags.config, flags: cmd.flags } )
        if( !cmd ) return
        try {
            // A fork's toggles come from its parent; they are no launch default
            if( cmd.verb !== `fork` ) {
                const { save_launch_defaults } = await import( '../babysit/launch_defaults.js' )
                save_launch_defaults( cmd )
            }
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
        const [ { check_dependencies, runtime_hint }, { time_phase_sync } ] = await Promise.all( [
            import( '../deps/check.js' ),
            import( '../utils/timing.js' ),
        ] )
        const runtime = runtime_hint( cmd )
        if( !time_phase_sync( `dependencies`, () => check_dependencies( { runtime, agent: cmd.agent } ) ) ) {
            log.error( `Missing dependencies. Install them and try again.` )
            process.exit( 1 )
        }
        // What passed here, so start does not probe it twice
        cmd = { ...cmd, preflight: { runtime, agent: cmd.agent || null } }
    }

    // On by default (`babysit update --auto` toggles it): at most hourly, a background babysit update
    if( !QUIET_VERBS.has( cmd.verb ) ) {
        const { maybe_auto_update } = await import( './update.js' )
        maybe_auto_update()
    }

    // Dispatch to subcommand
    const handler = HANDLERS[ cmd.verb ]
    if( handler ) await handler( cmd )
    else {
        const { show_help } = await import( './help.js' )
        show_help()
    }

    // Detaching (ctrl+b d) or closing a session opened here lands on the interactive watch list.
    // Check lightweight exit-notice / attach counters before importing watch.js.
    let watched = cmd.verb === `watch`
    if( !watched ) {
        const { take_exit_notice, watch_follows } = await import( './exit_notice.js' )
        const { foreground_attach_count } = await import( '../tmux/session.js' )
        if( watch_follows() && foreground_attach_count() ) {
            const { watch_after_detach } = await import( './watch.js' )
            watched = await watch_after_detach()
        } else {
            const held = take_exit_notice()
            if( held ) console.log( `\n${ held }\n` )
        }
    }

    // Watch leaves usage refreshes in flight; they must not hold the shell or the wrapper's attach
    if( watched ) process.exit( process.exitCode ?? 0 )

}

// Run
main().catch( async e => {
    const { log } = await import( '../utils/log.js' )
    log.error( e.message )
    process.exit( 1 )
} )
