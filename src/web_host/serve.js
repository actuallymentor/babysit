import { spawn } from 'child_process'

import { resolve_checker_command } from '../cli/auth.js'
import { list_sessions } from '../tmux/session.js'
import { inspect_stored_sessions, list_stored_sessions } from '../sessions/store.js'
import { web_bridge_initialized } from '../web_bridge/bridge.js'
import { WEB_BRIDGE_DIR } from '../web_bridge/paths.js'
import { ACCOUNT_USAGE_IDLE_MS, refresh_account_usage } from '../web_bridge/account_usage.js'
import { log } from '../utils/log.js'
import { read_web_roots } from './authorize.js'
import { build_catalog } from './catalog.js'
import { cached_catalog, create_dispatcher } from './dispatcher.js'
import { read_babysitrc_groups } from '../utils/babysitrc.js'
import { read_mounts } from '../mounts/store.js'
import { published_prompts } from '../settings/prompt_catalog.js'
import { published_settings } from '../settings/store.js'
import { published_subscriptions } from '../subscriptions/manage.js'
import { DISK_HEALTH_LOG, disk_health_due } from '../disk_health.js'
import { create_disk_map } from './disk_map.js'
import { create_logos } from './logos.js'
import { create_publisher, retire_brief, retire_pictures } from './publisher.js'
import { collect_usage_stats } from '../usage_stats/collect.js'
import { current_prices } from '../usage_stats/live_prices.js'
import { prune_receipts } from './receipts.js'
import { sweep_orphans } from '../threads/files.js'
import { WEB_USER_ENV, detect_scope, spawn_owned } from './spawn.js'
import { create_skill_reader } from './skills.js'
import { AUTO_UPDATE_LOG, maybe_auto_update } from '../cli/update.js'
import { begin_update, read_update_status } from '../cli/update_status.js'
import { create_system_sampler } from './system.js'
import { codex_default_model, codex_models } from '../agents/codex_models.js'
import { get_agent } from '../agents/index.js'


// Group titles are free-form ~/.babysitrc comments: publish only short prose,
// never anything shaped like an assignment or a token
const safe_title = title => typeof title === `string` && title.length <= 60 && !/[=:]|\S{24,}/.test( title ) ? title : null

/**
 * `babysit web serve`: the dispatcher's foreground loop (the user service
 * runs this). Requests every second, published files every few seconds,
 * housekeeping (and the automatic `babysit update`) hourly. Never waits on a lifecycle child: they run in their
 * own scopes and report through result files.
 */

const TICK_MS = 1_000
const PUBLISH_MS = 3_000
const PRUNE_MS = 60 * 60_000
const UPDATE_CHECK_MS = 5 * 60_000
const LIMITS_CHECK_MS = 60_000
const ROOTS_TTL_MS = 5_000

const sleep = ms => new Promise( resolve => setTimeout( resolve, ms ) )

/**
 * Run a babysit command and parse its stdout as JSON, whatever the exit code
 * (`recover --dry-run --json` exits 1 when something is blocked).
 * @param {string[]} argv - Full command
 * @param {number} [timeout_ms=60000] - Kill after
 * @returns {Promise<*>}
 */
export const capture_json = ( argv, timeout_ms = 60_000 ) => new Promise( ( resolve, reject ) => {

    const [ command, ...args ] = argv
    const child = spawn( command, args, { stdio: [ `ignore`, `pipe`, `ignore` ] } )
    let output = ``
    const timer = setTimeout( () => child.kill( `SIGKILL` ), timeout_ms )
    child.stdout.on( `data`, chunk => output += chunk )
    child.on( `error`, reject )
    child.on( `close`, () => {
        clearTimeout( timer )
        try {
            resolve( JSON.parse( output.trim().split( `\n` ).at( -1 ) ) )
        } catch {
            reject( new Error( `No JSON output` ) )
        }
    } )

} )

/**
 * Run the dispatcher until a signal arrives.
 * @param {Object} [options]
 * @param {Function} [options.print=console.log] - Output
 * @param {string} [options.bridge_dir=WEB_BRIDGE_DIR] - Bridge root
 * @returns {Promise<void>}
 */
export const serve_dispatcher = async ( { print = console.log, bridge_dir = WEB_BRIDGE_DIR } = {} ) => {

    const command = resolve_checker_command()
    const scope = await detect_scope()

    // Its own scope: the update restarts this service after new code, which must not kill the update
    const run_update = () => spawn_owned( [ ...command, `update` ], { scope, log_path: AUTO_UPDATE_LOG } )

    // The clone and build cache sizes on the Machine card. A process of its own, after everyone
    // else: it can take minutes, and stopping this service must not wait for it
    let disk_check = null
    const run_disk_check = () => disk_check ??= spawn_owned( [ `nice`, `-n`, `19`, ...command, `__disk-health` ], { scope, log_path: DISK_HEALTH_LOG } )
        .then( code => code !== 0 && log.warn( `Measuring clones and build cache ended with ${ code ?? `no exit code (not started or killed)` }; see ${ DISK_HEALTH_LOG }` ) )
        .catch( error => log.warn( `Measuring clones and build cache did not start: ${ error.message }` ) )
        .finally( () => disk_check = null )

    // The roots file is read at most every few seconds, so edits apply quickly
    let roots_cache = { at: -Infinity, value: [] }
    const roots = () => {
        if( Date.now() - roots_cache.at > ROOTS_TTL_MS ) {
            const { roots: value, problems } = read_web_roots()
            problems.forEach( problem => log.warn( problem ) )
            roots_cache = { at: Date.now(), value }
        }
        return roots_cache.value
    }
    const sessions = () => list_stored_sessions()
    const live_tmux = async () => new Set( ( await list_sessions() ).map( session => session.name ) )
    const catalog = cached_catalog( () => build_catalog( { roots: roots(), sessions: sessions() } ) )

    retire_brief( bridge_dir )
    retire_pictures( { bridge_dir } )
    const logos = create_logos( { bridge_dir, on_change: () => publisher.publish_all() } )
    const publisher = create_publisher( {
        bridge_dir, roots, sessions, live_tmux, catalog, logos,
        // Named host mounts for the launch chips: name, container path, read-only; never host paths
        mounts: () => read_mounts().mounts.map( ( { name, target, readonly } ) => ( { name, target, readonly } ) ),
        env_groups: () => read_babysitrc_groups().map( ( { title, keys, default: on } ) => ( { title: safe_title( title ), keys, default: on } ) ),
        settings: () => published_settings(),
        prompts: () => published_prompts(),
        subscriptions: published_subscriptions,
        models: () => ( { codex: codex_models() } ),
        skills: create_skill_reader(),
        // What "default" runs per agent, so pickers can name it: `isolated_model` for launches
        // without host preferences. Agents that pick their own (Antigravity, OpenCode) are left out
        // Claude's is Babysit's own `--model opus`, isolated or not; a function default is dropped
        defaults: () => {
            const claude = get_agent( `claude` ).defaults
            return {
                claude: { model: claude.model, isolated_model: claude.model, effort: claude.effort },
                codex: { model: codex_default_model(), isolated_model: codex_default_model( { isolated: true } ), effort: get_agent( `codex` ).defaults.effort },
            }
        },
        update_status: read_update_status,
        recover_candidates: () => capture_json( [ ...command, `recover`, `--dry-run`, `--json` ] ),
        sample_system: create_system_sampler(),
        collect_usage: options => collect_usage_stats( { ...options, load_prices: current_prices } ),
    } )
    const disk_map = create_disk_map( { bridge_dir, argv: [ ...command, `__disk-map` ] } )
    const dispatcher = create_dispatcher( {
        bridge_dir, roots, sessions, live_tmux, catalog,
        // The requester rides the environment, never the op JSON: the op takes it once (take_web_user)
        run_op: ( op, { log_path, user } ) => spawn_owned( [ ...command, `__web-op`, JSON.stringify( op ) ], { scope, log_path, env: { [ WEB_USER_ENV ]: user } } ),
        // It bounds its own network calls; this far-off limit is for a stuck disk, not to cut a pull short
        sync_repo: async options => {
            const { status, error } = await capture_json( [ ...command, `__repo-sync`, JSON.stringify( options ) ], 10 * 60_000 )
            if( error ) throw new Error( error )
            return status
        },
        start_update: () => begin_update( { launch: run_update } ),
        recount_usage: () => publisher.recount_usage(),
        measure_disk: () => disk_map.start(),
        change_logo: request => logos.change( request ),
        publish_results: body => publisher.publish_results( body ),
        publish_artifacts: () => publisher.publish_artifacts(),
        publish_fleet: () => publisher.publish_all(),
        // Queued launches: a record or tmux that cannot be read is a reason to wait, never a closed thread
        thread_facts: async () => {
            // Terminals first: a launch writes its record before its terminal, so one that starts
            // between the two reads is in the records
            const live = new Set( ( await list_sessions( { strict: true } ) ).map( session => session.name ) )
            const { records, invalid_files } = inspect_stored_sessions()
            return {
                records: records.map( ( { session } ) => session ),
                live,
                problem: invalid_files.length ? `A session record on the host cannot be read (babysit recover --dry-run names it)` : null,
            }
        },
        publish_launch_queue: body => publisher.publish_launch_queue( body ),
        publish_voice: body => publisher.publish_voice( body ),
    } )

    let stopping = false
    const stop = () => stopping = true
    process.on( `SIGTERM`, stop )
    process.on( `SIGINT`, stop )

    print( `Babysit web dispatcher running (${ scope ? `children in their own systemd scopes` : `detached children` }; roots: ${ roots().join( `, ` ) || `none, web launches off` }).` )

    let published_at = -Infinity
    let pruned_at = -Infinity
    let update_checked_at = -Infinity
    let limits_checked_at = -Infinity
    let waiting_notice = false

    try {
        while( !stopping ) {

            try {
                if( !web_bridge_initialized( bridge_dir ) ) {
                    if( !waiting_notice ) print( `Waiting for babysit web init…` )
                    waiting_notice = true
                } else {
                    waiting_notice = false
                    await dispatcher.tick()
                    if( Date.now() - published_at >= PUBLISH_MS ) {
                        published_at = Date.now()
                        await publisher.publish_all()
                    }
                    // Account limits when no thread's monitor reads them; never waited for
                    if( Date.now() - limits_checked_at >= LIMITS_CHECK_MS ) {
                        limits_checked_at = Date.now()
                        refresh_account_usage( { directory: bridge_dir, max_age_ms: ACCOUNT_USAGE_IDLE_MS } )
                            .catch( error => log.debug( `Account limits not read: ${ error.message }` ) )
                    }
                }
                if( Date.now() - pruned_at >= PRUNE_MS ) {
                    pruned_at = Date.now()
                    prune_receipts()
                    dispatcher.prune()
                    // Last: a store that can't be written must not hold up the others
                    sweep_orphans()
                }
                // Hourly `babysit update` on an idle host too: asked every few minutes (the shared
                // record keeps it hourly, whoever starts it)
                if( Date.now() - update_checked_at >= UPDATE_CHECK_MS ) {
                    update_checked_at = Date.now()
                    // Its shared record keeps this one hourly too, whoever measures
                    if( disk_health_due() ) run_disk_check()
                    maybe_auto_update( { quiet: true, start_update: () => {
                        run_update()
                            .then( code => code !== 0 && log.warn( `Automatic babysit update ended with ${ code ?? `no exit code (not started or killed)` }; see ${ AUTO_UPDATE_LOG }` ) )
                            .catch( error => log.warn( `Automatic babysit update did not start: ${ error.message }` ) )
                    } } )
                }
            } catch ( error ) {
                // One bad pass must not stop the service; systemd would restart it anyway
                log.warn( `Web dispatcher pass failed: ${ error.message }` )
            }

            await sleep( TICK_MS )

        }
    } finally {
        process.off( `SIGTERM`, stop )
        process.off( `SIGINT`, stop )
        dispatcher.close()
        publisher.close()
        disk_map.close()
        logos.close()
    }

    print( `Babysit web dispatcher stopped; running operations continue on their own.` )

}
