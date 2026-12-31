import { randomUUID } from 'crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'fs'
import { hostname } from 'os'
import { join } from 'path'

import { get_agent, has_accounts } from '../agents/index.js'
import { change_subscription, refuse_lookalike, save_subscription } from '../subscriptions/manage.js'
import { create_signins } from '../subscriptions/signin.js'
import { dismiss_ask, read_asks, redeliver_ask, respond_ask } from '../asks/store.js'
import { answers_pointer, mutate_artifact_index, read_artifact_index, remove_answers, remove_tree, write_answers } from '../artifacts/store.js'
import { create_sharing, date_text } from '../artifacts/share.js'
import { acquire_session_lock, lock_owner_is_stale, session_lock_held } from '../sessions/lock.js'
import { session_lock_key } from '../sessions/recovery.js'
import { generate_session_id, list_stored_sessions, load_session, session_original_workspace, session_runtime, update_session } from '../sessions/store.js'
import { list_sessions } from '../tmux/session.js'
import { claim_due_wakes, read_archived, schedule_wake, unarchive_thread } from '../threads/archive.js'
import { thread_id_of } from '../threads/identity.js'
import { read_thread_meta, thread_dir, update_thread_meta } from '../threads/journal.js'
import { apply_queue_op, edit_queue, mutate_queue, read_queue } from '../threads/queue.js'
import { ARTIFACTS_DIR, ASKS_DIR, THREADS_DIR, VOICE_DIR, WEB_HOST_DIR, WEB_PREFS_PATH } from '../utils/paths.js'
import { web_bridge_initialized } from '../web_bridge/bridge.js'
import { WEB_BRIDGE_DIR, web_bridge_paths } from '../web_bridge/paths.js'
import { LAUNCH_SWITCHES, PROTOCOL, RESTART_SWITCHES, queued_requests, validate_host_request } from '../web_bridge/protocol.js'
import { patch_prefs, read_prefs, set_notify_level } from './prefs.js'
import { begin_receipt, finish_receipt, note_receipt, read_receipt, recent_receipts } from './receipts.js'
import { authorize_workspace, NO_ROOTS_MESSAGE, read_web_roots } from './authorize.js'
import { build_catalog, resolve_preset_path } from './catalog.js'
import { safe_epoch } from './close_when_safe.js'
import { REPLACED_MESSAGE, assert_live_launch, is_attaching, load_exact, read_live_epoch, read_live_state } from './fence.js'
import { rename_thread, thread_launches } from './rename.js'
import { create_request_claimer, read_claimed_request } from './requests.js'
import { create_project } from './new_project.js'
import { claim_launch, queue_launch, read_launch_queue, remove_launch, settle_launch } from './launch_queue.js'
import { check_when, leaf_of, thread_state } from './launch_when.js'
import { closed_pulls, github_slug, open_pulls } from './pulls.js'
import { merge_branch_into_source, user_namespace } from './merge_branch.js'
import { list_claude_accounts } from '../cli/claude_accounts.js'
import { add_login, save_user_profile, set_user_disabled } from './users.js'
import { KIND_POLICY, assert_kind_allowed, launch_refusal } from '../users/grants.js'
import { USERS_DIR, prefs_path_for, user_accounts_path } from '../users/files.js'
import { count_running_launches, disable_effects } from '../users/sessions.js'
import { ADMIN_ID, accept_invite, find_user, is_admin, owner_of, read_users, users_path, write_users } from '../users/store.js'
import { change_prompt } from '../settings/prompt_catalog.js'
import { prompts_path } from '../settings/prompt_store.js'
import { SETTINGS, apply_settings, settings_path, write_setting } from '../settings/store.js'
import { log } from '../utils/log.js'
import { create_voice } from '../voice/service.js'
import { without_mark } from '../voice/store.js'
import { create_intake } from './intake.js'
import { assert_clone_allowed, workspace_kind } from '../utils/workspace_kind.js'

/**
 * The host dispatcher: claims `requests/host--<uuid>.json`, runs each once
 * (durable receipts: a repeated request id gets the stored outcome, a
 * `claimed` one is never re-run) and publishes `state/host/results.json`.
 *
 * Quick kinds run in-process (prefs, notify, ask, queue, rename, group, unarchive,
 * a scheduled-only wake, artifact, public_link). Artifact kinds republish
 * the artifacts doc at once, so the web sees a delete or a new link quickly. Lifecycle kinds run as owned children (`babysit
 * __web-op`, see op.js) that outlive the dispatcher; their outcome lands in a
 * host-only result file, so a dispatcher restart finishes the receipt from
 * that file instead of losing it. Archive = close + keep (an `archive` op);
 * a wake un-archives in-process, then resumes through the `resume` op.
 * Scheduled wakes (`archived.wake_at`) run from the tick, once each; so do
 * closes waiting for a green safe-to-close check (`close_when_safe`).
 *
 * Queued launches (launch_queue.js) run from the tick too: what each waits for
 * is judged by launch_when.js, and a due one is claimed under stored ids, then
 * launched through ordinary receipts, so a restart here resumes it, never repeats it.
 *
 * Multi-user: every request names its `user` (missing = admin). Before a
 * kind acts, the grant rules (src/users/grants.js) check it against the
 * record it acts on; a refusal is an ordinary failed receipt. Children learn
 * the requester from BABYSIT_WEB_USER (see spawn.js), which the op removes
 * from its environment before it starts anything.
 */

// Everything waiting, or the rest would expire while the first few store big files
const MAX_REQUESTS_PER_TICK = 64
const MAX_CHILDREN = 6
const CATALOG_TTL_MS = 60_000
const OP_FILE_TTL_MS = 7 * 24 * 60 * 60_000
// Scheduled wakes need minute precision, not a meta scan every second
const WAKE_SCAN_MS = 30_000
// Launches waiting to close: how often to look, and how long one that still had a doubt rests
const SAFE_CLOSE_SCAN_MS = 5_000
const SAFE_CLOSE_RETRY_MS = 5 * 60_000

// Queued launches: how often what they wait for is looked at (their own changes look at once)
const LAUNCH_SCAN_MS = 5_000
const PULLS_POLL_MS = 60_000
// A GitHub answer this fresh may start a launch; an older one is asked again first
const PULLS_START_MS = 15_000
// A claimed launch nobody watches (its dispatcher restarted) may still be coming up this long
const START_GRACE_MS = 5 * 60_000
const MAX_WAITING_SHOWN = 20
const MAX_PULLS_SHOWN = 100
// Operations that bring a thread up: until they end, their thread counts as open
const STARTING_KINDS = [ `launch`, `fork`, `resume`, `recover`, `restart`, `account`, `wake` ]

// Defined keys of a request, in list order
const pick = ( request, keys ) => Object.fromEntries( keys.filter( key => request[ key ] !== undefined ).map( key => [ key, request[ key ] ] ) )

const FENCED = [ `fork`, `close`, `restart`, `account`, `freeze`, `archive` ]
const LIFECYCLE = [ `launch`, `fork`, `close`, `restart`, `account`, `freeze`, `resume`, `recover`, `dismiss`, `archive`, `wake` ]

// A monitor rewrites its state every few seconds: an older one is gone
const LIVE_STATE_MS = 60_000

// How long a voice message waits for a launch that a restart left behind
const ADOPT_MS = 10 * 60_000

const INTERRUPTED_MESSAGE = `Interrupted by a dispatcher restart; check the result before retrying`
const NOT_STARTED_MESSAGE = `Interrupted by a dispatcher restart before it started; try again`

/** A request refused by a dispatcher rule; the message is safe to show. */
export class RefusedRequest extends Error {}

const refuse = message => {
    throw new RefusedRequest( message )
}

const first_line = error => String( error?.message || error || `Failed` ).split( `\n` )[0].slice( 0, 500 )

/**
 * A catalog rebuilt at most once a minute, or on demand when an id is unknown.
 * @param {Function} build - () => catalog
 * @param {Function} [now=Date.now] - Clock seam
 * @returns {Function} ({ fresh }) => catalog
 */
export const cached_catalog = ( build, now = Date.now ) => {
    let value = null
    let built_at = -Infinity
    return ( { fresh = false } = {} ) => {
        if( fresh || !value || now() - built_at > CATALOG_TTL_MS ) {
            value = build()
            built_at = now()
        }
        return value
    }
}

/**
 * Build a dispatcher. Every system touchpoint is a seam so tests run against
 * temp directories and fake children.
 * @param {Object} [options]
 * @returns {{ tick: Function, handle: Function, running: Map }}
 */
export const create_dispatcher = ( {
    bridge_dir = WEB_BRIDGE_DIR,
    host_root = WEB_HOST_DIR,
    asks_root = ASKS_DIR,
    threads_root = THREADS_DIR,
    artifacts_root = ARTIFACTS_DIR,
    prefs_path = WEB_PREFS_PATH,
    now = Date.now,
    roots = () => read_web_roots().roots,
    sessions = () => list_stored_sessions(),
    load = id => load_session( id ),
    update = ( id, fields ) => update_session( id, fields ),
    live_tmux = async () => new Set( ( await list_sessions() ).map( session => session.name ) ),
    catalog = cached_catalog( () => build_catalog( { roots: roots(), sessions: sessions() } ), now ),
    run_op = async () => null,
    generate_id = generate_session_id,
    rename = ( thread_id, name ) => rename_thread( thread_id, name ),
    lock = key => acquire_session_lock( key ),
    make_project = ( target, options ) => create_project( target, options ),
    initialized = () => web_bridge_initialized( bridge_dir ),
    publish_results = () => {},
    publish_artifacts = async () => {},
    // A full publish pass: the Settings pane shows a saved setting with its receipt
    publish_fleet = async () => {},
    // Multi-user seams: users.json, colleagues' own files, host login registry, merge-back, grant guards
    users_file = users_path( bridge_dir ),
    users_lock_dir = null,
    users_root = USERS_DIR,
    accounts_path = null,
    merge = merge_branch_into_source,
    guarded = undefined,
    // Claude logins a colleague may pick: their own plus the host's they hold a grant for
    colleague_accounts = null,
    // Babysit settings (src/settings/store.js); `settings_env` gets each change, so children see it
    settings_file = settings_path(),
    settings_env = process.env,
    // The admin's own versions of Babysit's bundled prompts (src/settings/prompt_store.js)
    prompts_file = prompts_path(),
    // Queued launches. `thread_facts` must throw, or say `problem`, rather than leave a thread out
    thread_facts = async () => ( { records: sessions(), live: await live_tmux(), problem: null } ),
    publish_launch_queue = () => {},
    // Voice messages: the store, the speech engine (null = this host's own) and what the web shows
    voice_root = VOICE_DIR,
    voice_engine = undefined,
    // Files that come with a message (undefined = this host's store)
    files_root = undefined,
    publish_voice = () => {},
    slug_of = github_slug,
    list_pulls = open_pulls,
    confirm_closed = closed_pulls,
    // A repo's default branch against its remote (repo_sync.js): `{ path, pull }` → status
    sync_repo = async () => refuse( `Not available` ),
    // Runs `babysit update` on its own; resolves once it is under way
    start_update = async () => refuse( `Not available` ),
    // Counts usage again at new prices; resolves once the web can read it
    recount_usage = async () => refuse( `Not available` ),
    measure_disk = () => refuse( `Not available` ),
    // Applies what the admin wants with a project's logo (logos.js); returns what to say
    change_logo = () => refuse( `Not available` ),
    // Subscriptions: reorder, pause, remove, and the sign-ins under way
    change_subscriptions = change_subscription,
    signins: given_signins = null,
    // A first launch holds its own lock; resuming, restarting or waking one holds the session's
    launch_locked = ( babysit_id, record = null ) => session_lock_held( `launch:${ babysit_id }` ) || Boolean( record ) && session_lock_held( session_lock_key( record ) ),
} = {} ) => {

    const ops_dir = join( host_root, `ops` )
    const running = new Map()
    let wakes_scanned_at = -Infinity
    let safe_closes_scanned_at = -Infinity
    // Launch → when its close when safe was last tried, and the try that runs now
    const safe_closes_tried = new Map()
    let safe_close_id = null
    const receipt_options = { root: host_root, now }
    const fence = { load, bridge_dir }
    let claimer = null

    const op_paths = request_id => ( {
        result: join( ops_dir, `${ request_id }.result.json` ),
        log_path: join( ops_dir, `${ request_id }.log` ),
    } )

    // ── Lookups ─────────────────────────────────────────────────────

    const authorized = path => authorize_workspace( path, { roots: roots() } )

    const find_repo = key => catalog().repo( key ) || catalog( { fresh: true } ).repo( key )
        || refuse( `Unknown repository; refresh the folder list` )

    const find_preset = id => catalog().preset( id ) || catalog( { fresh: true } ).preset( id )
        || refuse( `Unknown preset; refresh the preset list` )

    // "Create new project": a fresh git repo under one root (src/web_host/new_project.js).
    // The protocol already refused presets and clone for it. A launch group's later agents,
    // and a retry of the rest of a group, join the project the group's first agent made
    const new_project = ( { root, project, group } ) => {
        let path
        try {
            path = make_project( { root, name: project, group: group || null }, { roots: roots() } )
        } catch ( error ) {
            refuse( error.message )
        }
        // The next fleet publish lists it, not a minute later
        catalog( { fresh: true } )
        return { key: null, path }
    }

    const latest_launch = thread_id => thread_launches( thread_id, sessions() )[0] || refuse( `No session belongs to that thread` )

    const known_thread = thread_id => thread_launches( thread_id, sessions() ).length || existsSync( thread_dir( thread_id, threads_root ) )

    // Clear every archive mark: thread meta (queue restored) and launch records (prune protection)
    const unarchive = ( thread_id, { resume_queue = false } = {} ) => {
        const was = unarchive_thread( thread_id, { root: threads_root, resume_queue } )
        const marked = thread_launches( thread_id, sessions() ).filter( launch => launch.archived_at )
        marked.forEach( launch => update( launch.babysit_id, { archived_at: null } ) )
        return was || marked.length > 0
    }

    // The person's first words for a woken thread go out before anything else queued.
    // The item id derives from the request, so a repeated wake queues them once
    const queue_first = ( thread_id, text, id = `wake-${ randomUUID() }` ) => mutate_queue( thread_id, queue => {
        if( ( queue.items || [] ).some( item => item.id === id ) ) return queue
        apply_queue_op( queue, { op: `add`, item: { id, text, trigger: `idle` } }, { source: `web`, now } )
        // First, but after an earlier message that is waking the same thread
        const added = queue.items.pop()
        const ahead = queue.items.findLastIndex( item => item.id.startsWith( `wake-` ) && item.state === `pending` ) + 1
        queue.items.splice( ahead, 0, added )
        return queue
    }, { root: threads_root } )

    const is_archived = thread_id => read_archived( thread_id, { root: threads_root } ) || thread_launches( thread_id, sessions() ).some( launch => launch.archived_at )

    /**
     * Wake a thread now: un-archive, un-pause, optional first message, resume.
     * Authorization comes first, so a refused wake leaves the thread archived.
     * @param {string} thread_id - Thread
     * @param {string} [text] - First queue item
     * @returns {Promise<Object>} Outcome (an op unless the thread is running)
     */
    const wake_now = async ( thread_id, text, request_id ) => {
        // A late or repeated wake must not un-pause a live thread's queue the person paused
        if( !is_archived( thread_id ) ) refuse( `That thread is not archived` )
        const latest = latest_launch( thread_id )
        const running_now = latest.tmux_session && ( await live_tmux() ).has( latest.tmux_session )
        if( !running_now ) authorized( session_original_workspace( latest ) )
        if( text ) queue_first( thread_id, text, `wake-${ request_id || randomUUID() }` )
        const ref = { thread_id, babysit_id: latest.babysit_id }
        // `babysit archive` keeps a session running: waking it only lifts the marks
        if( running_now ) {
            unarchive( thread_id, { resume_queue: true } )
            return { message: `Un-archived; it was still running`, ref }
        }
        // The marks stay until the resumed runtime starts (it clears them): a
        // resume that fails leaves the thread archived and its clone protected
        mutate_queue( thread_id, queue => ( { ...queue, paused: false } ), { root: threads_root } )
        return { op: { kind: `resume`, babysit_id: latest.babysit_id }, message: `Waking…`, ref }
    }

    const find_ask = ask_id => {
        if( !existsSync( asks_root ) ) refuse( `Ask not found` )
        for( const name of readdirSync( asks_root ).filter( file => file.endsWith( `.json` ) ) ) {
            const repo_key = name.slice( 0, -`.json`.length )
            const ask = read_asks( repo_key, { root: asks_root } ).asks?.find( entry => entry.id === ask_id )
            if( ask ) return { repo_key, ask }
        }
        return refuse( `Ask not found` )
    }

    const ask_repo = ask_id => find_ask( ask_id ).repo_key

    // ── Artifacts ───────────────────────────────────────────────────

    const artifact_store = { root: artifacts_root }
    const bridge_paths = web_bridge_paths( bridge_dir )
    const find_artifact = id => read_artifact_index( artifact_store ).artifacts.find( artifact => artifact.id === id ) || refuse( `That artifact no longer exists` )

    const close_ask = artifact => {
        if( !artifact.ask_id || !artifact.repo_key ) return
        try {
            dismiss_ask( artifact.repo_key, artifact.ask_id, { root: asks_root, now } )
        } catch {
            // Already answered or dismissed
        }
    }

    /**
     * Submit: store the frozen payload, then answer the page's ask with the
     * fixed pointer, so the existing ask pipeline types it on idle. A
     * resubmit overwrites the answers and re-delivers unless one is pending.
     */
    const submit_artifact = request => {
        const artifact = find_artifact( request.artifact_id )
        if( !artifact.ask_id ) refuse( `That artifact does not collect answers` )
        write_answers( artifact.id, { status: `submitted`, payload: request.payload, submitted_at: new Date( now() ).toISOString() }, artifact_store )
        const pointer = answers_pointer( artifact.id )
        const ask = read_asks( artifact.repo_key, { root: asks_root } ).asks?.find( entry => entry.id === artifact.ask_id )
        if( ask?.status === `open` ) respond_ask( artifact.repo_key, artifact.ask_id, pointer, { deliver: `idle`, root: asks_root, now } )
        else if( ask ) redeliver_ask( artifact.repo_key, artifact.ask_id, pointer, { deliver: `idle`, root: asks_root, now } )
        return { message: `Answers sent`, ref: { artifact_id: artifact.id } }
    }

    // Delete: index first (the web stops serving), then files, answers and ask. Public links stay
    // Deleting is withdrawing: its public link goes too (republishing keeps
    // the old link, which stays listed under Settings → Public links)
    const delete_artifact = request => {
        let removed = null
        let links = []
        mutate_artifact_index( document => {
            removed = document.artifacts.find( artifact => artifact.id === request.artifact_id ) || null
            document.artifacts = document.artifacts.filter( artifact => artifact !== removed )
            links = removed ? document.public.filter( link => link.artifact_id === removed.id ) : []
            document.public = document.public.filter( link => !links.includes( link ) )
        }, artifact_store )
        if( !removed ) refuse( `That artifact no longer exists` )
        links.forEach( link => remove_tree( bridge_paths.public, link.public_id ) )
        remove_tree( bridge_paths.artifacts, removed.id )
        remove_answers( removed.id, artifact_store )
        close_ask( removed )
        return { message: `Deleted`, ref: { artifact_id: removed.id } }
    }

    // Make public / revoke: shared with `babysit share` (src/artifacts/share.js)
    const sharing = create_sharing( { artifacts_root, bridge_dir, threads_root, now } )

    const publicize_artifact = async request => {
        const { link } = await sharing.publicize( request )
        return { message: `Public until ${ date_text( link.expires_at ) }`, ref: { artifact_id: link.artifact_id, public_id: link.public_id } }
    }

    const revoke_public = request => {
        const removed = sharing.revoke( request.public_id )
        return { message: `Link revoked`, ref: { public_id: removed.public_id } }
    }

    const protect_public = request => {
        const link = sharing.protect( request )
        return { message: `Password set`, ref: { public_id: link.public_id } }
    }

    // The web should not wait a publish pass for what it just asked
    // `must`: the outcome is only true once this holds (a new password in the published file)
    const then_publish = async ( outcome, { must = () => true } = {} ) => {
        try {
            await publish_artifacts()
        } catch ( error ) {
            log.debug( `Artifacts doc not republished: ${ error.message }` )
        }
        if( !must() ) refuse( `The new password is saved but not in force yet. Keep it: it takes over once the web catches up, unless someone set another one` )
        return outcome
    }

    // ── Who may do what (src/users/grants.js) ───────────────────────

    const users_store = { path: users_file, ...users_lock_dir && { lock_dir: users_lock_dir } }
    const prefs_of = user => prefs_path_for( user, { admin_path: prefs_path, root: users_root } )

    const real_or_null = path => {
        try {
            return realpathSync( path )
        } catch {
            return null
        }
    }

    // The colleague behind a request, or null for the admin. An unknown or
    // disabled colleague is refused whatever the kind
    const requester = request => {
        if( is_admin( request.user ) ) return null
        const user = find_user( request.user, users_store )
        if( !user ) refuse( `Unknown account; sign in again` )
        if( user.disabled ) refuse( `This account is disabled` )
        return user
    }

    // A thread's owner: its latest launch, else the owner its meta was born with
    // (a web launch writes it before the first launch record exists)
    const thread_owner = thread_id => {
        const [ latest ] = thread_launches( thread_id, sessions() )
        if( latest ) return latest
        const meta = existsSync( thread_dir( thread_id, threads_root ) ) ? read_thread_meta( thread_id, { root: threads_root } ) : {}
        return meta.owner ? { owner: meta.owner } : null
    }

    // Asks and artifacts carry their owner since multi-user; older ones fall back to their thread
    const ask_target = ask_id => {
        const { ask } = find_ask( ask_id )
        return ask.owner ? ask : load_exact( ask.babysit_id, load ) || thread_owner( ask.thread_id )
    }

    const artifact_target = artifact => artifact.owner ? artifact : thread_owner( artifact.thread_id )

    const link_target = public_id => {
        const index = read_artifact_index( artifact_store )
        const link = index.public.find( entry => entry.public_id === public_id )
        const artifact = link && index.artifacts.find( entry => entry.id === link.artifact_id )
        return artifact ? artifact_target( artifact ) : link ? thread_owner( link.thread_id ) : null
    }

    /**
     * The record an `owner` kind acts on, so its owner can be compared.
     * @param {Object} request - Validated host request
     * @returns {Object|null}
     */
    const target_of = request => {
        if( request.babysit_id ) return load_exact( request.babysit_id, load )
        if( request.thread_id ) return thread_owner( request.thread_id )
        if( request.kind === `ask` ) return ask_target( request.ask_id )
        if( request.kind === `artifact` ) {
            const artifact = read_artifact_index( artifact_store ).artifacts.find( entry => entry.id === request.artifact_id )
            return artifact ? artifact_target( artifact ) : null
        }
        if( request.kind === `public_link` ) return link_target( request.public_id )
        if( request.kind === `queued_launch` ) return queued_entry( request.id )
        if( request.kind === `voice_clip` ) return voice.clip( request.id )
        return null
    }

    /**
     * Check a request against the grant rules before anything is written.
     * @param {Object} request - Validated host request
     * @returns {Object|null} The colleague asking, or null for the admin
     */
    const authorize = request => {
        if( KIND_POLICY[ request.kind ] === `public` ) return null
        const user = requester( request )
        const target = user && KIND_POLICY[ request.kind ] === `owner` ? target_of( request ) : null
        assert_kind_allowed( request.user, request.kind, target )
        return user
    }


    const intake = create_intake( { bridge_dir, files_root, limits: () => read_prefs( { path: prefs_path } ).files, now } )

    // Files are copied into the thread's container right before the message is typed:
    // refused here when there is no container, or its monitor is from before that
    const refuse_files = request => {
        const thread_id = request.kind === `ask` ? find_ask( request.ask_id ).ask.thread_id : request.thread_id
        const launch = request.kind === `fork` ? load_exact( request.babysit_id, load ) : thread_id && thread_launches( thread_id, sessions() )[ 0 ]
        if( !launch ) return
        if( session_runtime( launch ) === `host` ) refuse( `A thread on the host runtime cannot take files` )
        if( request.kind === `fork` ) return
        const state = read_live_state( launch.babysit_id, { bridge_dir } )
        const live = state && Date.now() - Date.parse( state.updated_at ) < LIVE_STATE_MS
        if( live && !state.capabilities?.includes( `many_files` ) ) refuse( `Restart this thread to send it files this way` )
    }

    /** A request, or a voice message with its requests, once its files are stored and named in the text. */
    const with_files = async request => {
        const sends = request.sends || [ request ]
        sends.forEach( refuse_files )
        const user = request.user || ADMIN_ID
        // Only the admin writes for someone else: in their thread, or in a queued launch of theirs
        const target = user === ADMIN_ID && ( sends[ 0 ].replaces ? queued_entry( sends[ 0 ].replaces ) : target_of( sends[ 0 ] ) )
        return intake( request, { user, owner: target ? owner_of( target ) : user } )
    }

    /**
     * An early, friendly refusal for a colleague's launch or fork,
     * from what the request says. The real check runs in start.js on the
     * fully resolved launch, right before Docker.
     * @param {Object} user - The colleague
     * @param {Object} request - Launch or fork request
     * @param {string} workspace - Original workspace
     * @param {Object} [options] - `{ count }`: apply the session cap (new launches only)
     */
    const refuse_powers = async ( user, request, workspace, { count = false } = {} ) => {
        const message = launch_refusal( user, {
            mode: pick( request, LAUNCH_SWITCHES ),
            ports: request.ports || [],
            // Bound read-only unless the grant is writable, so only the name can be refused here
            mounts: ( request.mounts || [] ).map( name => ( { name, readonly: true } ) ),
            workspace_real: real_or_null( workspace ),
            roots: roots().map( real_or_null ).filter( Boolean ),
            // Counted exactly as start.js counts it (src/users/sessions.js)
            live_sessions: count ? await count_running_launches( user.id, { sessions, live_tmux } ) : 0,
        } )
        if( message ) refuse( message )
    }

    const accounts_of = colleague_accounts || ( user => list_claude_accounts( {
        owner: user.id,
        find: () => user,
        user_path: user_accounts_path( user.id, users_root ),
        ...accounts_path && { path: accounts_path },
    } ).map( account => account.name ) )

    // A colleague picks only Claude logins they hold, checked before anything closes
    const refuse_account = ( user, account, agent = `claude` ) => {
        if( user && account && agent !== `claude` ) refuse( `Only the admin picks a ${ agent } login` )
        if( user && account && !accounts_of( user ).includes( account ) ) refuse( `No grant for the ${ account } login` )
    }

    // Threads whose own conversation runs on that login; nested calls don't hold it
    const refuse_in_use = async ( { agent, name } ) => {
        const live = await live_tmux()
        const { length } = sessions().filter( session => session.agent === agent && live.has( session.tmux_session ) && session.logins?.[ agent ] === name )
        if( length ) refuse( `${ length } running ${ length === 1 ? `thread uses` : `threads use` } ${ name }. Close ${ length === 1 ? `it` : `them` } first, or pause ${ name }` )
    }

    const signins = given_signins || create_signins( { allow: refuse_lookalike, save: async ( agent, name, login ) => {
        // Again: a thread may have started on it while the provider's page was open
        if( agent === `antigravity` ) await refuse_in_use( { agent, name } )
        save_subscription( agent, name, login )
        // Kept already: a failing publish is the next pass's to repeat
        await Promise.resolve().then( publish_fleet ).catch( error => log.debug( `Fleet not republished after a sign-in: ${ error.message }` ) )
    } } )

    /**
     * A disabled colleague's work stops (src/users/sessions.js, shared with
     * `babysit web user disable`): queues paused, wakes cleared, and every
     * running launch frozen through the usual freeze op. A launch whose
     * monitor has not published an epoch yet is fenced on that null epoch.
     * @param {string} id - Colleague
     * @returns {Promise<Object[]>} Freeze ops to run
     */
    const disable_ops = async id => ( await disable_effects( id, { sessions, load: other => load_exact( other, load ), live_tmux, threads_root } ) )
        .map( session => ( { kind: `freeze`, babysit_id: session.babysit_id, epoch: read_live_epoch( session.babysit_id, { bridge_dir } ), unfreeze: false } ) )

    /**
     * Everything a launch must pass, with nothing written: run when it starts,
     * and already when it is queued, so a queued launch is refused while its
     * sheet is still open.
     * @param {Object|null} user - The colleague, or null for the admin
     * @param {Object} request - Launch fields
     * @param {Object} repo - `{ key, path }`
     * @param {Object} [options] - `{ count }`: apply the colleague's session cap
     * @returns {Promise<{ workspace: string, config_path: string|null }>}
     */
    const check_launch = async ( user, request, repo, { count = false } = {} ) => {

        const workspace = authorized( repo.path )
        if( user ) await refuse_powers( user, request, workspace, { count } )
        refuse_account( user, request.account, request.agent )

        // Live, never the catalog's cached kind: the folder may have gained or lost repos
        if( request.clone ) {
            try {
                assert_clone_allowed( workspace_kind( workspace ) )
            } catch ( error ) {
                refuse( error.message )
            }
        }

        if( !request.preset_id ) return { workspace, config_path: null }
        const preset = find_preset( request.preset_id )
        if( preset.repo_key !== repo.key ) refuse( `That preset belongs to another repository` )
        return { workspace, config_path: resolve_preset_path( preset, repo, roots() ) }

    }

    // Who may launch at all, and only the admin into a new project
    const refuse_place = ( user, request ) => {
        if( !roots().length ) refuse( NO_ROOTS_MESSAGE )
        if( request.project && user ) refuse( `Only the admin can create new projects` )
    }

    // ── Queued launches (launch_queue.js, launch_when.js) ───────────

    const queue_store = { root: host_root }
    // `owner/repo` → the last answer from GitHub; asked in the background, never awaited by the tick
    const polls = new Map()
    const jobs = new Set()
    let launches_scanned_at = -Infinity
    // Claims a dispatcher before this one left open; null until first asked
    let left_behind = null
    const scan_launches_soon = () => launches_scanned_at = -Infinity

    const queued_entry = id => read_launch_queue( queue_store ).find( entry => entry.id === id ) || null

    const in_background = work => {
        const job = work.finally( () => jobs.delete( job ) )
        jobs.add( job )
        return job
    }

    const poll_pulls = slug => {
        const last = polls.get( slug )
        if( last?.busy ) return last.busy
        const started_at = now()
        const busy = in_background( list_pulls( slug ).then(
            async pulls => {
                const listed_at = now()
                // Picked ones with none left in the list: ask about each, one doubt never holds the others
                const open = new Set( pulls.map( ( { number } ) => number ) )
                const picked = read_launch_queue( queue_store )
                    .filter( entry => entry.state === `waiting` && entry.slug === slug && entry.when.numbers && !entry.when.numbers.some( number => open.has( number ) ) )
                    .flatMap( entry => entry.when.numbers )
                const { closed, doubts } = await confirm_closed( slug, [ ...new Set( picked ) ] )
                polls.set( slug, { started_at, listed_at, confirmed_at: now(), pulls, closed, doubts } )
            }
        ).catch(
            // The last list stays to show what it was waiting for; `error` keeps it from proving anything
            error => polls.set( slug, { started_at, pulls: last?.pulls || null, error: first_line( error ) } )
        ).then( () => {
            scan_launches_soon()
            return polls.get( slug )
        } ) )
        polls.set( slug, { ...last, busy } )
        return busy
    }

    // GitHub answers through the host's login: a colleague needs the grant that hands it out
    const refuse_github = ( user, repo ) => {
        if( user && user.grants.env !== true ) refuse( `Pull requests need the host environment grant` )
        return repo || refuse( `A new project has no pull requests yet` )
    }

    // The same grants, for as long as the launch waits: taken back, nothing is asked or shown
    const may_see_pulls = async entry => {
        if( is_admin( entry.owner ) ) return true
        const user = find_user( entry.owner, users_store )
        if( !user || user.disabled || user.grants.env !== true ) return false
        return refuse_powers( user, {}, entry.repo.path ).then( () => true, () => false )
    }

    /**
     * Queue a launch (or edit a queued one): checked now as it will be when it starts.
     * @param {Object|null} user - The colleague, or null for the admin
     * @param {Object} request - `queue_launch` request
     * @returns {Promise<Object>} Outcome
     */
    const queue_later = async ( user, request ) => {

        const { when, launch, agents, replaces, rev } = request
        const was = replaces && ( queued_entry( replaces ) || refuse( `That queued thread is gone; it may have started already` ) )
        if( was && user && was.owner !== user.id ) refuse( `That belongs to someone else` )
        // The admin edits a colleague's launch under that colleague's grants: it starts as theirs
        const owner = was ? was.owner : user?.id || ADMIN_ID
        const runner = is_admin( owner ) ? null : find_user( owner, users_store ) || refuse( `Unknown account` )

        refuse_place( runner, launch )
        // A new project is only made when it starts: an empty folder nobody uses yet helps no one
        const repo = launch.project ? null : find_repo( launch.repo_key )
        if( launch.project ) {
            if( !roots().includes( launch.root ) ) refuse( `That folder is not a launch root; refresh the folder list` )
            // A failed start may have made it already; whether it is really its own is checked when it starts
            const maybe_made = was && was.launch.project === launch.project && was.launch.root === launch.root
            if( existsSync( join( launch.root, launch.project ) ) && !maybe_made ) refuse( `${ launch.project } already exists in ${ launch.root }` )
            if( when.kind === `all_closed` && when.scope === `repo` ) refuse( `A new project has no threads to wait for` )
        } else {
            for( const fields of queued_requests( request ) ) await check_launch( runner, fields, repo )
        }
        if( runner && agents.length > runner.grants.session_cap ) refuse( `That is more than your limit of ${ runner.grants.session_cap } running sessions` )

        // Only what the one it belongs to may see, also when the admin edits it: it shows them the names
        const mine = record => Boolean( record ) && ( !runner || owner_of( record ) === runner.id )
        for( const id of when.thread_ids || [] ) if( !mine( thread_owner( id ) ) ) refuse( `Unknown thread` )
        for( const id of when.entry_ids || [] ) if( !mine( queued_entry( id ) ) ) refuse( `A queued thread you picked is gone; it may have started already` )
        // Written off as failed, but it came up after all (maybe finished since), or is still at it: an edit would start a second one
        const alive = ( { babysit_id } ) => babysit_id && ( [ `active`, `exited` ].includes( load_exact( babysit_id, load )?.status ) || launch_locked( babysit_id ) )
        if( was?.state === `failed` && was.agents.some( alive ) ) refuse( `It started after all, or still is starting; choose Launch now to settle it, or remove it here` )
        const repo_workspace = repo && ( real_or_null( repo.path ) || refuse( `${ repo.path } is gone` ) )
        const slug = when.kind === `pulls` ? await slug_of( refuse_github( runner, repo ).path ) : null

        const entry = queue_launch( {
            owner, when, launch, agents, slug,
            repo: repo && { key: repo.key, name: repo.name, path: repo.path, workspace: repo_workspace },
        }, { replaces, rev, asked_by: request.request_id, ...queue_store, now } )
        scan_launches_soon()
        return { message: was ? `Queue updated` : `Queued`, ref: { queued_id: entry.id } }

    }

    // The threads that are open now, with what a condition needs to know about each
    const open_threads = ( records, live ) => {

        const by_id = new Map( records.map( session => [ session.babysit_id, session ] ) )
        const load_record = id => by_id.get( id ) || null
        const threads = new Map()
        for( const session of records ) {
            const thread_id = thread_id_of( session, load_record )
            threads.set( thread_id, [ ...threads.get( thread_id ) || [], session ] )
        }

        // Operations under way: watched ones, and claims a dispatcher that restarted left behind
        // (only a restart leaves any, so they are looked up once)
        left_behind ||= recent_receipts( { limit: Infinity, root: host_root } ).filter( receipt => receipt.state === `claimed` ).map( receipt => receipt.request_id )
        left_behind = left_behind.filter( id => read_receipt( id, { root: host_root } )?.state === `claimed` )
        const receipts = [ ...new Set( [ ...left_behind, ...running.keys() ] ) ].map( id => read_receipt( id, { root: host_root } ) )
        const starting = new Map()
        for( const receipt of receipts ) {
            if( receipt?.state !== `claimed` || !STARTING_KINDS.includes( receipt.kind ) ) continue
            const { thread_id, babysit_id } = receipt.ref || {}
            // Copying a big clone takes as long as it takes: its launch lock says it is still at it
            const record = load_record( babysit_id )
            const under_way = running.has( receipt.request_id ) || now() - Date.parse( receipt.claimed_at ) <= START_GRACE_MS || babysit_id && launch_locked( babysit_id, record )
            if( !under_way ) continue
            const id = thread_id || record && thread_id_of( record, load_record ) || babysit_id || receipt.request_id
            starting.set( id, receipt )
        }

        const real = new Map()
        const real_path = path => {
            if( path && !real.has( path ) ) real.set( path, real_or_null( path ) || path )
            return real.get( path ) || null
        }

        const open = [ ...new Set( [ ...threads.keys(), ...starting.keys() ] ) ].flatMap( thread_id => {
            const launches = threads.get( thread_id ) || []
            const receipt = starting.get( thread_id )
            const state = thread_state( launches, { live, starting: Boolean( receipt ), load: load_record } )
            if( !state ) return []
            const latest = leaf_of( launches )
            return [ {
                thread_id, state, babysit_id: latest?.babysit_id || null,
                name: latest?.name || null,
                owner: latest ? owner_of( latest ) : receipt?.owner || receipt?.user || ADMIN_ID,
                workspace: real_path( latest ? session_original_workspace( latest ) : receipt?.workspace ),
                modifiers: latest?.modifiers || [],
            } ]
        } )
        // Another machine's records do not tell whether a thread is closed
        const known = new Set( [ ...starting.keys(), ...[ ...threads ].filter( ( [ , launches ] ) => launches.some( session => !session.host || session.host === hostname() ) ).map( ( [ id ] ) => id ) ] )
        return { threads: open, known }

    }

    // The web's own idea of a loop: --loop, an idle rule (the monitor says), or a repeat in its queue
    const is_loop = thread => {
        // Its monitor knows best: --loop can be switched off since
        const live = read_live_state( thread.babysit_id, { bridge_dir } )?.loop
        if( typeof live === `boolean` ) return live
        return thread.modifiers.includes( `loop` ) || ( read_queue( thread.thread_id, { root: threads_root } ).items || [] ).some( item => item.trigger === `repeat` )
    }

    /**
     * How one agent of a claimed entry stands. The receipt is the truth; without
     * one it never ran, and with a claim nobody watches the launch record decides.
     * @returns {'run'|'wait'|{ thread_id: string }|{ error: string }}
     */
    const agent_outcome = ( { babysit_id, request_id } ) => {

        const receipt = read_receipt( request_id, { root: host_root } )
        if( running.has( request_id ) ) return `wait`
        if( receipt?.state === `done` ) return { thread_id: receipt.ref?.thread_id || babysit_id }

        // It came up although its operation could not say so
        const record = load_exact( babysit_id, load )
        if( [ `active`, `exited` ].includes( record?.status ) ) {
            if( receipt ) finish_receipt( request_id, { status: `done`, message: `Started`, ref: { babysit_id, thread_id: babysit_id } }, receipt_options )
            return { thread_id: babysit_id }
        }
        if( receipt?.state === `failed` ) return { error: receipt.message || `It did not start` }

        // No receipt, or no child yet: the ids are stored, so running it now cannot run it twice
        if( !receipt || !existsSync( op_paths( request_id ).log_path ) ) return `run`

        const booting = record?.status === `preparing` && record.launch_owner && !lock_owner_is_stale( record.launch_owner ) || launch_locked( babysit_id )
        if( booting || !record && now() - Date.parse( receipt.claimed_at ) < START_GRACE_MS ) return `wait`
        // No launch lock held, nothing recorded, and long enough ago: that child is gone
        const message = `Could not confirm it started`
        finish_receipt( request_id, { status: `failed`, message }, receipt_options )
        return { error: message }

    }

    // Start what a claimed entry still has to start, and settle it once every agent has an outcome
    const advance_launch = async entry => {

        const requests = queued_requests( entry )
        const outcomes = []
        for( const [ index, agent ] of entry.agents.entries() ) {
            const outcome = agent_outcome( agent )
            outcomes.push( outcome )
            if( outcome !== `run` || running.size >= MAX_CHILDREN ) continue
            const { babysit_id, request_id } = agent
            const request = { protocol: PROTOCOL, request_id, kind: `launch`, ...requests[ index ], ...!is_admin( entry.owner ) && { user: entry.owner } }
            begin_receipt( request_id, request, receipt_options )
            results_dirty = true
            await run_request( request_id, request, { babysit_id, queued_id: entry.id } )
            outcomes[ index ] = agent_outcome( agent )
        }
        if( outcomes.every( outcome => typeof outcome === `object` ) ) settle_launch( entry.id, outcomes, queue_store )

    }

    // An agent keeps its launch id until a launch under it is known to have failed: one that
    // turns out to have come up late is then found again, never started twice
    const fresh_ids = live => ( { babysit_id } ) => {
        const record = babysit_id && load_exact( babysit_id, load )
        const failed = record && ( record.status === `failed` || record.status === `preparing` && lock_owner_is_stale( record.launch_owner ) ) && !live.has( record.tmux_session )
        return { babysit_id: babysit_id && !failed ? babysit_id : generate_id(), request_id: randomUUID() }
    }

    // Nothing is awaited between a caller's last look and the claim: `live` comes in with it
    const start_queued = ( id, { live, ...options } ) => advance_launch( claim_launch( id, { identify: fresh_ids( live ), ...options, ...queue_store } ) )

    // Slots for all of its agents, so a group comes up together
    const has_room = entry => running.size + entry.agents.length <= MAX_CHILDREN

    // A colleague at their session cap: their launch waits its turn instead of failing
    const cap_note = async entry => {
        const user = is_admin( entry.owner ) ? null : find_user( entry.owner, users_store )
        if( !user ) return null
        // Its other launches on their way up may have no record yet: they take their slots too
        const starting = read_launch_queue( queue_store ).filter( other => other.state === `launching` && other.owner === entry.owner )
        const running_now = await count_running_launches( user.id, { sessions, live_tmux } ) + starting.flatMap( ( { agents } ) => agents ).filter( agent => !load_exact( agent.babysit_id, load ) ).length
        return running_now + entry.agents.length > user.grants.session_cap ? `Waiting for one of your ${ user.grants.session_cap } running sessions to close` : null
    }

    /** One look at the queue: settle, start what is due, publish what the rest waits for. */
    const run_launch_queue = async () => {

        if( now() - launches_scanned_at < LAUNCH_SCAN_MS ) return
        launches_scanned_at = now()

        for( const entry of read_launch_queue( queue_store ) ) if( entry.state === `launching` ) await advance_launch( entry )
        const queued = read_launch_queue( queue_store )
        if( !queued.length ) return publish_launch_queue( { entries: [] } )

        // Pull requests are asked for first, so an answer is on its way
        const unseen = new Set()
        for( const entry of queued ) {
            const { state, when, slug, updated_at } = entry
            if( state !== `waiting` || when.kind !== `pulls` ) continue
            if( !await may_see_pulls( entry ) ) {
                unseen.add( entry.id )
                continue
            }
            const poll = polls.get( slug )
            if( !poll || !poll.busy && ( now() - poll.started_at >= PULLS_POLL_MS || poll.started_at < Date.parse( updated_at ) ) ) poll_pulls( slug )
        }

        // Whatever cannot be read holds thread conditions back, and says so
        const look = async () => {
            try {
                const { records, live, problem } = await thread_facts()
                return { ...open_threads( records, live ), problem }
            } catch ( error ) {
                return { threads: [], known: new Set(), problem: `Threads could not be checked: ${ first_line( error ) }` }
            }
        }
        const about_threads = ( { when } ) => [ `threads`, `all_closed` ].includes( when.kind )
        let facts = queued.some( entry => entry.state === `waiting` && about_threads( entry ) ) ? await look() : null
        const loops = new Map()
        const is_loop_now = thread => {
            if( !loops.has( thread.thread_id ) ) loops.set( thread.thread_id, is_loop( thread ) )
            return loops.get( thread.thread_id )
        }
        const judge = entry => unseen.has( entry.id )
            ? { ready: false, waiting_on: [], note: `Pull requests need the host environment grant and access to the repo` }
            : check_when( entry, { ...facts, entries: read_launch_queue( queue_store ), is_loop: is_loop_now, polls, now: now() } )

        // "No more threads" goes last and oldest first: every launch started before it counts,
        // so a line of these runs one at a time
        const waiting = queued.filter( entry => entry.state === `waiting` )
        const in_turn = [ ...waiting.filter( entry => entry.when.kind !== `all_closed` ), ...waiting.filter( entry => entry.when.kind === `all_closed` ) ]
        const verdicts = new Map()
        // Whose turn it is, when it has no room yet: the ones behind it in that line stay behind
        const next_up = []
        const same_line = ( one, other ) => one.owner === other.owner
            && ( [ one, other ].some( entry => entry.when.scope === `everywhere` ) || one.repo?.workspace === other.repo?.workspace )
        for( const entry of in_turn ) {
            // One entry that cannot be judged never holds up the rest
            let verdict
            try {
                verdict = judge( entry )
            } catch ( error ) {
                verdict = { ready: false, waiting_on: [], note: `Could not be checked: ${ first_line( error ) }` }
            }
            verdicts.set( entry.id, verdict )
            if( !verdict.ready ) continue
            const in_line = entry.when.kind === `all_closed`
            if( in_line && next_up.some( other => same_line( entry, other ) ) ) {
                verdict.note = `Waiting for the one queued before it`
                continue
            }
            verdict.note = await cap_note( entry ) || ( has_room( entry ) ? null : `Waiting for other launches to finish starting` )
            // The repo may point elsewhere since: then the answer was about another one
            if( !verdict.note && entry.when.kind === `pulls` ) {
                const slug = await slug_of( entry.repo.path ).catch( () => null )
                if( !slug ) verdict.note = `The repo's origin could not be read`
                else if( slug !== entry.slug ) verdict.note = `The repo's origin is no longer ${ entry.slug }; edit it to wait for the new one`
            }
            if( verdict.note ) {
                if( in_line ) next_up.push( entry )
                continue
            }

            // Everything above took time, and earlier entries may have started: one last look, right before it starts
            const live = await live_tmux().catch( () => null )
            if( !live ) {
                verdict.note = `Running threads could not be checked`
                continue
            }
            if( about_threads( entry ) ) facts = await look()
            verdict = judge( entry )
            const poll = polls.get( entry.slug )
            if( verdict.ready && entry.when.kind === `pulls` && ( poll.busy || now() - ( entry.when.numbers ? poll.confirmed_at : poll.listed_at ) > PULLS_START_MS ) ) {
                verdict = { ...verdict, ready: false, note: `Checking GitHub` }
                poll_pulls( entry.slug )
            }
            verdicts.set( entry.id, verdict )
            if( !verdict.ready ) continue
            try {
                await start_queued( entry.id, { rev: entry.rev, live } )
            } catch ( error ) {
                // Edited or removed since it was read: the next look decides
                log.debug( `Queued launch ${ entry.id } not started: ${ error.message }` )
            }
        }

        publish_launch_queue( { entries: read_launch_queue( queue_store ).map( entry => public_entry( entry, verdicts.get( entry.id ) ) ) } )

    }

    // What the web sees: everything Edit needs, and what holds it. Never launch ids or host paths beyond the repo's
    const public_entry = ( { id, rev, owner, state, when, launch, agents, repo, created_at, launched, error }, { waiting_on = [], note = null } = {} ) => ( {
        id, rev, owner, state, when, launch, created_at,
        agents: agents.map( agent => pick( agent, [ `agent`, `model`, `effort` ] ) ),
        repo: repo && pick( repo, [ `key`, `name`, `path` ] ),
        launched: launched.length,
        waiting_on: waiting_on.slice( 0, MAX_WAITING_SHOWN ).map( blocker => pick( blocker, [ `kind`, `thread_id`, `id`, `name`, `state`, `number`, `title`, `at` ] ) ),
        waiting_count: waiting_on.length,
        note, error: error || null,
    } )

    // ── Kinds ───────────────────────────────────────────────────────

    /**
     * Turn one validated request into an outcome, or an op for a child.
     * @param {Object} request - Validated host request
     * @param {Object} [options]
     * @param {string|null} [options.babysit_id] - Launch id a queued launch already holds
     * @param {string|null} [options.queued_id] - That queued launch: its retries know the project folder it made
     * @returns {Promise<{ message: string, ref?: Object } | { op: Object, message: string, ref?: Object } | { job: Promise, message: string }>}
     */
    const handle = async ( request, { babysit_id: claimed_id = null, queued_id = null } = {} ) => {

        const user = authorize( request )
        const target = { babysit_id: request.babysit_id, epoch: request.epoch }
        if( FENCED.includes( request.kind ) ) assert_live_launch( target, fence )
        // Once its files are stored and named in its text, it is a request like any other
        if( request.files && request.kind !== `voice` ) {
            const { request: complete, hand_over } = await with_files( request )
            const outcome = await handle( complete, { babysit_id: claimed_id, queued_id } )
            hand_over()
            return outcome
        }

        switch ( request.kind ) {

        case `launch`: {
            // Before new_project(): a refused colleague must not leave a folder behind
            refuse_place( user, request )
            const repo = request.project ? new_project( { ...request, group: queued_id || request.group } ) : find_repo( request.repo_key )
            const { workspace, config_path } = await check_launch( user, request, repo, { count: true } )

            // The new thread's id is its first launch id: chosen here, so the
            // first message can wait in its queue before the agent is up
            const babysit_id = claimed_id || generate_id()
            // Its item id follows the launch: a queued launch picked up again queues the words once
            if( request.message ) queue_first( babysit_id, request.message, `launch-${ babysit_id }` )
            voice.link( request.message, babysit_id, request.user )

            // An unnamed thread is titled from exactly this text, never from the transcript
            // (which can surface Babysit's own launch prompt as the "first" user turn).
            // A multi-agent submit: every thread of it carries the same group id, and the
            // prompt even when named (the group's "Add an agent" reuses it, files included; the titler
            // never titles a named thread)
            const meta = {
                ...request.message && ( !request.name || request.group ) ? { first_message: without_mark( request.message ) } : {},
                ...request.group ? { group: request.group } : {},
                // Who owns the thread until its first launch record says so
                ...user ? { owner: user.id } : {},
            }
            if( Object.keys( meta ).length ) update_thread_meta( babysit_id, meta, { root: threads_root } )

            const flags = pick( request, [ `agent`, `mode`, ...LAUNCH_SWITCHES, `ports`, `env_exclude`, `mounts`, `name`, `account`, `dns`, `model`, `effort` ] )
            return {
                op: { kind: `launch`, workspace, babysit_id, ...flags, ...config_path ? { config_path } : {} },
                message: `Starting ${ request.name || request.agent }…`,
                ref: { babysit_id, thread_id: babysit_id },
            }
        }

        case `fork`: {
            // A live thread copied: its history (native fork or handoff) and its files
            // (a clone snapshot in regular mode), launched with the options picked here.
            // Every refusal lands here, before anything is written
            const parent = load_exact( request.babysit_id, load ) || refuse( `Session not found` )
            const workspace = authorized( session_original_workspace( parent ) )
            // The parent's restricted mode is only the default: launch may pick regular as well
            if( user ) await refuse_powers( user, request, workspace, { count: true } )
            refuse_account( user, request.account )
            const parent_mode = [ `sandbox`, `mudbox` ].find( name => parent.modifiers?.includes( name ) )
            const mode = request.mode || parent_mode || `regular`

            // Without its own conversation id a handoff would read the newest transcript
            // in a shared store, possibly another thread's
            if( !parent.agent_session_id ) refuse( `That thread has no conversation id yet; try again after its first turn` )
            if( request.name && /^\d+$/.test( request.name.trim() ) ) refuse( `A name cannot be only digits` )
            if( request.account && !has_accounts( request.agent ) ) refuse( `${ request.agent } sessions have no subscription accounts` )

            // Host conversations fork in place: same agent and account, regular mode
            const host = session_runtime( parent ) === `host`
            if( host ) {
                if( request.agent !== parent.agent ) refuse( `A host thread forks with its own agent (${ parent.agent })` )
                if( parent_mode || mode !== `regular` ) refuse( `Host sandbox and mudbox threads cannot be forked` )
                // A host fork never hands off: without the agent's own fork there is nothing to copy
                if( !get_agent( parent.agent )?.flags?.fork ) refuse( `${ parent.agent } host threads cannot be forked` )
                if( request.docker || request.dns || request.account ) refuse( `Docker, DNS and account settings do not apply to host threads` )
            }
            const clone = !host && mode === `regular`
            // A clone thread read-only (Mudbox) would run from inside ~/.babysit/clones, outside every
            // web root: the fork could never be restarted, moved or forked from the web again
            if( !host && ( parent.clone_id || parent.modifiers?.includes( `clone` ) ) && mode === `mudbox` ) refuse( `A clone thread forks as Regular (a fresh copy) or Sandbox` )
            // Live, as on launch: a clone of a folder of repos would copy every repo and drop their git
            if( clone ) {
                try {
                    assert_clone_allowed( workspace_kind( workspace ) )
                } catch {
                    refuse( `A folder of repos cannot be copied; fork it as Mudbox` )
                }
            }

            // The id is chosen here, like launch. The first message rides the fork's
            // launch prompt (after the handoff, never behind it), handed over in a
            // host-only file: argv is world-readable
            const babysit_id = generate_id()
            let message_path = null
            if( request.message ) {
                mkdirSync( ops_dir, { recursive: true, mode: 0o700 } )
                message_path = join( ops_dir, `${ request.request_id }.message.txt` )
                writeFileSync( message_path, request.message, { mode: 0o600 } )
                // No first_message meta: a fork is always named (fork_name), so nothing titles from it,
                // and a fork the child refuses would leave a thread record behind
            }

            const flags = Object.fromEntries( [ `agent`, `yolo`, `loop`, `docker`, `name`, `account`, `dns`, `model`, `effort` ].filter( key => request[ key ] !== undefined ).map( key => [ key, request[ key ] ] ) )
            return {
                op: { kind: `fork`, parent_id: parent.babysit_id, parent_epoch: request.epoch, babysit_id, mode, clone, ...flags, ...message_path && { message_path } },
                message: `Forking ${ parent.name || parent.babysit_id }…`,
                ref: { babysit_id, thread_id: babysit_id },
            }
        }

        case `close`:
            return { op: { kind: `close`, ...target }, message: `Closing…`, ref: target }

        case `close_when_safe`: {
            // Record only, so it works however busy the host is; the tick does the closing
            const { babysit_id, on } = request
            const marked = load_exact( babysit_id, load ) && update( babysit_id, record => record.superseded_by || record.expected_open === false ? null : { close_when_safe: on } )
            if( !marked ) refuse( REPLACED_MESSAGE )
            safe_closes_tried.delete( babysit_id )
            return { message: on ? `Closes when safe` : `Stays open`, ref: { babysit_id } }
        }

        case `restart`:
        case `account`: {
            const session = load_exact( request.babysit_id, load )
            // The grant check of the restarted launch runs in the op child, in
            // restart_session (src/cli/restart.js), before it closes anything
            authorized( session_original_workspace( session ) )
            refuse_account( user, request.account )
            if( request.kind === `account` && !has_accounts( session.agent ) ) refuse( `${ session.agent } sessions have no subscription accounts` )
            // The monitor's own guard never sees this path. Forcing it is an explicit choice
            if( !request.force && is_attaching( request.babysit_id, { bridge_dir } ) ) refuse( `Files are still being attached; try again when they are in` )
            // Options picked in the restart sheet; absent keys keep the session's own
            const options = request.kind === `restart` ? pick( request, [ `mode`, ...RESTART_SWITCHES, `ports`, `env_exclude`, `mounts`, `dns` ] ) : {}
            return {
                op: {
                    kind: `restart`, ...target,
                    ...request.force ? { force: true } : {},
                    ...request.account ? { account: request.account } : {},
                    ...request.continue ? { continue: true } : {},
                    ...Object.keys( options ).length ? { options } : {},
                },
                message: request.kind === `account` ? `Moving to ${ request.account }…` : `Restarting…`,
                ref: target,
            }
        }

        case `freeze`:
            return { op: { kind: `freeze`, ...target, unfreeze: Boolean( request.unfreeze ) }, message: request.unfreeze ? `Unfreezing…` : `Freezing…`, ref: target }

        case `archive`: {
            // Close + keep: the child marks, pauses and closes under the lifecycle lock
            const thread_id = thread_id_of( load_exact( request.babysit_id, load ), load )
            return { op: { kind: `archive`, ...target, thread_id }, message: `Archiving…`, ref: { ...target, thread_id } }
        }

        case `wake`: {
            if( !known_thread( request.thread_id ) ) refuse( `Unknown thread` )
            const ref = { thread_id: request.thread_id }
            // Words mean wake now (contract); a time or null without words only schedules
            const schedule = request.text === undefined && ( typeof request.wake_at === `string` || request.wake_at === null )
            if( !schedule ) return wake_now( request.thread_id, request.text, request.request_id )
            // `babysit archive` marks launches only: promote that mark so it can carry a schedule
            const legacy = !read_archived( request.thread_id, { root: threads_root } ) && thread_launches( request.thread_id, sessions() ).find( launch => launch.archived_at )
            if( legacy ) update_thread_meta( request.thread_id, meta => ( { ...meta, archived: { at: legacy.archived_at, wake_at: null, queue_paused: false } } ), { root: threads_root } )
            if( !schedule_wake( request.thread_id, request.wake_at, { root: threads_root } ) ) refuse( `That thread is not archived` )
            return { message: request.wake_at ? `Wakes at ${ new Date( Date.parse( request.wake_at ) ).toISOString() }` : `Scheduled wake cleared`, ref }
        }

        case `unarchive`: {
            if( !known_thread( request.thread_id ) ) refuse( `Unknown thread` )
            if( !unarchive( request.thread_id ) ) refuse( `That thread is not archived` )
            return { message: `Moved to History`, ref: { thread_id: request.thread_id } }
        }

        case `rename`: {
            const { babysit_id, name } = await rename( request.thread_id, request.name )
            return { message: `Renamed to ${ name }`, ref: { thread_id: request.thread_id, babysit_id } }
        }

        case `group`: {
            // Metadata only, like rename: no lifecycle, so closed threads regroup too
            const { thread_id, group } = request
            if( !known_thread( thread_id ) ) refuse( `Unknown thread` )
            // Ungrouping removes the key: one thread leaves, the rest stay grouped
            update_thread_meta( thread_id, ( { group: _left, ...meta } ) => group ? { ...meta, group } : meta, { root: threads_root } )
            return { message: group ? `Grouped` : `Ungrouped`, ref: { thread_id } }
        }

        case `resume`: {
            const latest = latest_launch( request.thread_id )
            if( latest.tmux_session && ( await live_tmux() ).has( latest.tmux_session ) ) refuse( `That thread is already running` )
            authorized( session_original_workspace( latest ) )
            return { op: { kind: `resume`, babysit_id: latest.babysit_id }, message: `Resuming…`, ref: { thread_id: request.thread_id, babysit_id: latest.babysit_id } }
        }

        case `recover`: {
            const session = load_exact( request.babysit_id, load ) || refuse( `Session not found` )
            authorized( session_original_workspace( session ) )
            return { op: { kind: `recover`, babysit_id: session.babysit_id }, message: `Recovering…`, ref: { babysit_id: session.babysit_id } }
        }

        case `dismiss`: {
            // A Recover row given up on; a running session is closed, not dismissed
            const session = load_exact( request.babysit_id, load ) || refuse( `Session not found` )
            if( session.tmux_session && ( await live_tmux() ).has( session.tmux_session ) ) refuse( `That session is still running; close it instead` )
            return { op: { kind: `dismiss`, babysit_id: session.babysit_id }, message: `Dismissing…`, ref: { babysit_id: session.babysit_id } }
        }

        // Each person's own prefs: the admin's legacy file, a colleague's under ~/.babysit/users/<id>
        case `prefs`:
            // One store for everybody: its limits are the admin's
            if( request.patch.files && !is_admin( request.user ) ) refuse( `Only the admin can change file limits` )
            patch_prefs( request.patch, { path: prefs_of( request.user ) } )
            return { message: `Saved` }

        case `notify`:
            set_notify_level( request.thread_id, request.level, { path: prefs_of( request.user ) } )
            return { message: `Saved`, ref: { thread_id: request.thread_id } }

        case `ask`: {
            // Record only: a live monitor in the repo claims and delivers the answer
            const repo_key = ask_repo( request.ask_id )
            if( request.op === `respond` ) respond_ask( repo_key, request.ask_id, request.text, { deliver: request.deliver || `idle`, root: asks_root, now } )
            else dismiss_ask( repo_key, request.ask_id, { root: asks_root, now } )
            return { message: request.op === `respond` ? `Answer saved` : `Dismissed`, ref: { ask_id: request.ask_id } }
        }

        case `queue`: {
            // Never create a queue for a thread nobody knows
            if( !known_thread( request.thread_id ) ) refuse( `Unknown thread` )
            const body = Object.fromEntries( [ `op`, `item`, `item_id`, `to`, `resolution`, `at` ].filter( key => request[ key ] !== undefined ).map( key => [ key, request[ key ] ] ) )
            edit_queue( request.thread_id, body, { source: `web`, now, root: threads_root, asks_root } )
            return { message: `Queue updated`, ref: { thread_id: request.thread_id } }
        }

        case `artifact`: {
            const run = { submit: submit_artifact, delete: delete_artifact, publicize: publicize_artifact }[ request.op ]
            if( !run ) refuse( `Unsupported artifact operation` )
            return then_publish( await run( request ) )
        }

        case `public_link`:
            return request.op === `protect` ? then_publish( protect_public( request ), { must: () => sharing.in_force( request.public_id, request.lock ) } ) : then_publish( revoke_public( request ) )

            // ── Multi-user kinds ────────────────────────────────────────

        case `user_accept`: {
            // The browser made the token; only its hash arrives. The web waits for users.json to show it
            const accepted = accept_invite( request.invite_sha256, request.token_sha256, { now, ...users_store } )
            return { message: `Welcome, ${ accepted.name }`, ref: { id: accepted.id } }
        }

        case `user_save`: {
            const { user: saved, was, invite } = save_user_profile( request.profile, { invite: request.invite === true, roots: roots(), guarded, store: users_store, now } )
            const freeze_ops = saved.disabled && was && !was.disabled ? await disable_ops( saved.id ) : []
            return {
                message: was ? `Saved ${ saved.name }` : `Invited ${ saved.name }`,
                // The plaintext invite rides only here: results are admin-only on the web
                ref: { id: saved.id, ...invite && { invite_url_path: `/invite#${ invite }` } },
                side_ops: freeze_ops,
            }
        }

        case `user_disable`: {
            const { user: changed } = set_user_disabled( request.id, request.disabled, users_store )
            const freeze_ops = request.disabled ? await disable_ops( changed.id ) : []
            const frozen = freeze_ops.length ? `; freezing ${ freeze_ops.length } running session${ freeze_ops.length === 1 ? `` : `s` }` : ``
            return { message: request.disabled ? `Disabled ${ changed.name }${ frozen }` : `Enabled ${ changed.name }`, ref: { id: changed.id }, side_ops: freeze_ops }
        }

        case `ready`: {
            const session = load_exact( request.babysit_id, load ) || refuse( `Session not found` )
            if( !session.clone_path ) refuse( `Only a clone thread can be marked ready to merge` )
            // The fleet and the monitor state publish it from the record
            update( session.babysit_id, { ready_to_merge: request.ready } )
            return { message: request.ready ? `Marked ready to merge` : `No longer marked ready to merge`, ref: { babysit_id: session.babysit_id } }
        }

        case `merge_branch`: {
            const session = load_exact( request.babysit_id, load ) || refuse( `Session not found` )
            if( !session.clone_path || !existsSync( session.clone_path ) ) refuse( `That thread has no clone to merge from` )
            const source = authorized( session_original_workspace( session ) )
            // users/<name>-<id tail>/: same-named colleagues never collide; the admin keeps users/admin/
            const owner = owner_of( session )
            const namespace = user_namespace( owner, find_user( owner, users_store ) )
            const fetched = await merge( { clone: session.clone_path, source, namespace } )
            return { message: `Fetched ${ fetched.branch } into ${ fetched.ref } (${ fetched.commit })`, ref: { babysit_id: session.babysit_id, ref: fetched.ref, branch: fetched.ref.replace( /^refs\/heads\//, `` ) } }
        }

        case `login_add`: {
            // Never echo the token: not in the message, the ref, or a log line
            const added = add_login( request.user, request, { host_path: accounts_path, users_root } )
            if( added.host ) await Promise.resolve().then( publish_fleet ).catch( error => log.debug( `Fleet not republished after a login: ${ error.message }` ) )
            return { message: added.host ? `Added host login ${ added.name }` : `Added your login ${ added.name }` }
        }

        case `setting`: {
            // Never echo the value: not in the message, the ref, or a log line
            const { label } = SETTINGS[ request.name ]
            write_setting( request.name, request.value || null, { path: settings_file } )
            apply_settings( settings_env, { path: settings_file } )
            try {
                await publish_fleet()
            } catch ( error ) {
                log.debug( `Fleet not republished after a setting: ${ error.message }` )
            }
            return { message: request.value ? `Saved ${ label }; new sessions get it` : `Cleared ${ label }; new sessions fall back to ~/.babysitrc` }
        }

        case `prompt`: {
            const message = change_prompt( request.key, request.value, { path: prompts_file } )
            // Before the receipt, so a panel opened next reads the new text
            await Promise.resolve().then( publish_fleet ).catch( error => log.debug( `Prompts not republished: ${ error.message }` ) )
            return { message }
        }

        // ── Queued launches ─────────────────────────────────────────

        case `queue_launch`:
            return queue_later( user, request )

        case `queued_launch`: {
            const entry = queued_entry( request.id ) || refuse( `That queued thread is gone; it may have started already` )
            if( request.op === `run` && !has_room( entry ) ) refuse( `Too many operations are running; try again shortly` )
            const { rev } = request
            scan_launches_soon()
            if( request.op === `run` ) {
                const full = await cap_note( entry )
                if( full ) refuse( full )
                await start_queued( entry.id, { from: [ `waiting`, `failed` ], rev, live: await live_tmux() } )
                const now_failed = queued_entry( entry.id )
                if( now_failed?.state === `failed` ) refuse( now_failed.error )
            } else remove_launch( entry.id, { rev, ...queue_store } )
            return { message: request.op === `run` ? `Starting…` : `Removed from the queue`, ref: { queued_id: entry.id } }
        }

        case `pulls`: {
            const repo = refuse_github( user, find_repo( request.repo_key ) )
            const workspace = authorized( repo.path )
            if( user ) await refuse_powers( user, {}, workspace )
            const slug = await slug_of( repo.path )
            return { message: `Asking GitHub…`, job: poll_pulls( slug ).then( ( { pulls, error } ) => {
                if( error ) refuse( error )
                return { message: `${ pulls.length } open`, ref: { slug, total: pulls.length, pulls: pulls.slice( 0, MAX_PULLS_SHOWN ) } }
            } ) }
        }

        case `repo_sync`: {
            const repo = find_repo( request.repo_key )
            if( repo.kind === `workspace` ) refuse( `A folder of repos has no branch of its own` )
            const path = authorized( repo.path )
            const pull = request.pull === true
            return { message: pull ? `Pulling…` : `Checking the remote…`, job: sync_repo( { path, pull } ).then( status => ( { message: `Checked`, ref: status } ) ) }
        }

        // ── Voice messages ──────────────────────────────────────────

        case `voice`: {
            // Refused now, not after minutes of transcribing (each is checked again when it runs)
            for( const send of request.sends ) authorize( { ...send, user: request.user } )
            const threads = request.sends.map( send => send.kind === `ask` ? find_ask( send.ask_id ).ask.thread_id : send.thread_id )
            await voice.take( request, [ ...new Set( threads.filter( Boolean ) ) ], request.files && with_files )
            return { message: `Transcribing…`, ref: { clip_id: request.clip.id } }
        }

        case `voice_clip`:
            if( request.op === `retry` ) voice.retry( request.id )
            else voice.remove( request.id )
            return { message: request.op === `retry` ? `Trying again…` : `Recording deleted` }

        case `voice_setup`:
            voice.setup()
            return { message: `Downloading the speech model…` }

        case `update`:
            return { message: `Starting the update…`, job: start_update().then( message => ( { message } ) ) }

        case `count_usage`:
            return { message: `Counting…`, job: recount_usage().then( () => ( { message: `Counted` } ) ) }

        // Minutes on a big disk: the document tells how far it is
        case `measure_disk`:
            measure_disk()
            return { message: `Measuring…` }

        case `logo`: {
            let message
            try {
                message = change_logo( request )
            } catch ( error ) {
                refuse( error.message )
            }
            // Kept already: a failing publish is the next pass's to repeat
            await Promise.resolve().then( publish_fleet ).catch( error => log.debug( `Fleet not republished after a logo change: ${ error.message }` ) )
            return { message }
        }

        case `subscription`: {
            // Running Codex and Antigravity threads can't move to another login. Claude's can
            if( request.op === `remove` && request.agent !== `claude` ) await refuse_in_use( request )
            const message = change_subscriptions( request )
            // A later subscription with this name is not the one these colleagues were given
            if( request.op === `remove` && request.agent === `claude` && read_users( users_store ).some( user => user.grants.logins.includes( request.name ) ) ) {
                write_users( users => users.map( user => ( { ...user, grants: { ...user.grants, logins: user.grants.logins.filter( login => login !== request.name ) } } ) ), users_store )
            }
            // Kept already: a failing publish is the next pass's to repeat
            await Promise.resolve().then( publish_fleet ).catch( error => log.debug( `Fleet not republished after a subscription change: ${ error.message }` ) )
            return { message }
        }

        case `signin`:
            // The link and its code go in the receipt; the pasted code and the login never do
            // Google's login file doesn't say whose it is, so it can't be swapped under a running thread
            if( request.op === `start` && request.agent === `antigravity` ) await refuse_in_use( request )
            if( request.op === `start` ) return { message: `Asking for a sign-in link…`, job: signins.start( request ).then( ref => ( { message: `Open the link to sign in`, ref } ) ) }
            if( request.op === `code` ) return { message: `Signing in…`, job: signins.code( request ) }
            if( request.op === `cancel` ) signins.cancel( request )
            return request.op === `check` ? { message: `Checking…`, job: signins.settled( request ).then( ref => ( { message: `Checked`, ref } ) ) } : { message: `Sign-in cancelled` }

        default:
            return refuse( `Unsupported request kind` )

        }

    }

    // ── Children ────────────────────────────────────────────────────

    /**
     * Finish a receipt from the child's result file. Without one, only an
     * exited child settles it (failed, with the last log line as the reason).
     * @param {string} request_id - Request
     * @param {Object} [exit] - `{ code }` once the child exited
     * @returns {boolean} Whether the receipt was settled
     */
    const settle = ( request_id, exit = null ) => {
        const { result, log_path } = op_paths( request_id )
        let outcome = null
        try {
            outcome = JSON.parse( readFileSync( result, `utf8` ) )
        } catch {
            outcome = null
        }
        if( !outcome && !exit ) return false

        if( read_receipt( request_id, { root: host_root } )?.state === `claimed` ) {
            finish_receipt( request_id, outcome || { status: `failed`, message: last_log_line( log_path ) || `Operation exited with code ${ exit.code }` }, receipt_options )
        }
        rmSync( result, { force: true } )
        return true
    }

    // Results a previous dispatcher's children wrote while nobody watched
    let results_dirty = true
    let results_published_at = -Infinity
    const RESULTS_REFRESH_MS = 30_000

    const adopt_results = () => {
        if( !existsSync( ops_dir ) ) return
        for( const name of readdirSync( ops_dir ) ) {
            const request_id = name.endsWith( `.result.json` ) && name.slice( 0, -`.result.json`.length )
            if( request_id && !running.has( request_id ) && settle( request_id ) ) results_dirty = true
        }
    }

    const start_child = ( request_id, op, user = ADMIN_ID ) => {
        mkdirSync( ops_dir, { recursive: true, mode: 0o700 } )
        const { result, log_path } = op_paths( request_id )
        results_dirty = true
        const exit = Promise.resolve()
            .then( () => run_op( { ...op, result }, { log_path, user: is_admin( user ) ? ADMIN_ID : user } ) )
            .catch( error => {
                log.debug( `Web op ${ request_id } failed to start: ${ error.message }` )
                return null
            } )
            .then( code => {
                // A fork's first message is read by its child; one that never ran leaves it behind
                if( op.message_path ) rmSync( op.message_path, { force: true } )
                settle( request_id, { code } )
                running.delete( request_id )
                results_dirty = true
                // A thread came up or went away: queued launches may be next
                scan_launches_soon()
            } )
        running.set( request_id, exit )
    }

    // ── Requests ────────────────────────────────────────────────────

    // The receipt is claimed: turn the request into an outcome or a child
    const run_request = async ( request_id, request, options ) => {
        try {
            if( running.size >= MAX_CHILDREN && LIFECYCLE.includes( request.kind ) ) {
                refuse( `Too many operations are running; try again shortly` )
            }
            const outcome = await handle( request, options )
            if( outcome.job ) {
                // Slow (GitHub, or a repo pull, which locks for itself): the tick goes on, the receipt follows
                in_background( outcome.job.then(
                    ( { message, ref } ) => finish_receipt( request_id, { status: `done`, message, ref }, receipt_options ),
                    error => finish_receipt( request_id, { status: `failed`, message: first_line( error ) }, receipt_options )
                ).then( () => results_dirty = true ) )
            } else if( outcome.op ) {
                // Progress first, so the web shows the claim before the child reports
                note_receipt( request_id, {
                    message: outcome.message, ref: outcome.ref,
                    // Where a thread is coming up, before it has a record of its own
                    workspace: outcome.op.workspace || session_original_workspace( load_exact( outcome.op.parent_id || outcome.op.babysit_id, load ) ),
                    // A fork belongs to its parent's owner, whoever asked for it
                    ...outcome.op.kind === `fork` && { owner: owner_of( load_exact( outcome.op.parent_id, load ) ) },
                }, receipt_options )
                start_child( request_id, outcome.op, request.user )
            } else {
                finish_receipt( request_id, { status: `done`, message: outcome.message, ref: outcome.ref }, receipt_options )
            }
            // Follow-up ops without receipts of their own (a disabled colleague's freezes)
            for( const [ index, op ] of ( outcome.side_ops || [] ).entries() ) start_child( `${ request_id }-${ index }`, op, request.user )
        } catch ( error ) {
            finish_receipt( request_id, { status: `failed`, message: first_line( error ) }, receipt_options )
        }
    }

    // A voice message's own requests, once its transcript is in. The receipt makes each run
    // once, also when the dispatcher restarts halfway
    const voice = create_voice( {
        root: voice_root, bridge_dir, threads_root, now,
        ...voice_engine && { engine: voice_engine },
        submit: async asked => {
            const { request_id, thread_id, text, user } = asked
            // Two in a row to an archived thread: the first one woke it, the second is just a message
            const awake = asked.kind === `wake` && known_thread( thread_id ) && !is_archived( thread_id )
            const request = awake ? { protocol: asked.protocol, request_id, kind: `queue`, ...user && { user }, thread_id, op: `add`, item: { id: `wake-${ request_id }`, text, trigger: `idle` } } : asked
            const { fresh } = begin_receipt( request_id, request, receipt_options )
            if( fresh ) await run_request( request_id, request )
            results_dirty = true
            const receipt = () => read_receipt( request_id, { root: host_root } )
            // Everything else is in the thread's queue by now, also when a restart lost the answer: safe there
            if( request.kind !== `launch` ) {
                const queued = existsSync( op_paths( request_id ).log_path )
                    || read_launch_queue( queue_store ).some( entry => entry.asked_by === request_id )
                    || thread_id && ( read_queue( thread_id, { root: threads_root } ).items || [] ).some( ( { id } ) => [ `wake-${ request_id }`, request.item?.id ].includes( id ) )
                return { settled: receipt().state === `claimed` && !fresh ? { state: queued ? `done` : `failed`, message: INTERRUPTED_MESSAGE } : receipt() }
            }
            // Started before a dispatcher restart: that child goes on, and adopt_results hears it finish
            const outcome = async () => {
                await running.get( request_id )
                const started = fresh || existsSync( op_paths( request_id ).log_path )
                while( started && receipt().state === `claimed` && Date.now() - Date.parse( receipt().claimed_at ) < ADOPT_MS ) await new Promise( done => setTimeout( done, 1_000 ) )
                return receipt().state === `claimed` ? { state: `failed`, message: started ? INTERRUPTED_MESSAGE : NOT_STARTED_MESSAGE } : receipt()
            }
            return { settled: outcome() }
        },
    } )

    const process_claim = async ( { request_id, path }, claimed_at = now() ) => {

        let request
        try {
            request = validate_host_request( read_claimed_request( path, claimed_at ) )
            if( request.request_id !== request_id ) refuse( `Request id does not match its file` )
        } catch ( error ) {
            // Still answer, so the client sees why; never overwrite a real receipt
            if( begin_receipt( request_id, { kind: request?.kind || `invalid` }, receipt_options ).fresh ) {
                finish_receipt( request_id, { status: `failed`, message: first_line( error ) }, receipt_options )
                results_dirty = true
            }
            return
        }

        // A retry of a request we already took: the stored outcome stands
        if( !begin_receipt( request_id, request, receipt_options ).fresh ) return

        results_dirty = true
        await run_request( request_id, request )
        results_dirty = true

    }

    /**
     * Scheduled wakes: each due thread is claimed (wake_at cleared) before it
     * runs, and runs under its own receipt so the web sees the outcome. A
     * crash in between leaves the thread archived, never woken twice.
     */
    const run_due_wakes = async () => {
        if( now() - wakes_scanned_at < WAKE_SCAN_MS ) return
        // Full: a claimed wake would be refused and lost; leave it scheduled for the next scan
        if( running.size >= MAX_CHILDREN ) return
        wakes_scanned_at = now()
        for( const thread_id of claim_due_wakes( { root: threads_root, now, limit: MAX_CHILDREN - running.size } ) ) {
            // Runs as the thread's owner, so a disabled colleague's wake is refused like their requests
            const owner = owner_of( thread_owner( thread_id ) )
            const request = { protocol: PROTOCOL, request_id: randomUUID(), kind: `wake`, thread_id, ...!is_admin( owner ) && { user: owner } }
            if( begin_receipt( request.request_id, request, receipt_options ).fresh ) {
                results_dirty = true
                await run_request( request.request_id, request )
                results_dirty = true
            }
        }
    }

    /**
     * Marked launches whose check just went green. The child re-checks
     * everything and may well leave one open, so there is no receipt: the web
     * would list a result nobody asked for every few minutes. One at a time:
     * a whole group turning green must not take the slots people's requests need.
     */
    const run_safe_closes = () => {
        if( now() - safe_closes_scanned_at < SAFE_CLOSE_SCAN_MS || running.has( safe_close_id ) || running.size >= MAX_CHILDREN ) return
        safe_closes_scanned_at = now()
        const waiting = sessions().filter( session => session.close_when_safe && !session.superseded_by && session.expected_open !== false )
        for( const { babysit_id, ...session } of waiting ) {
            if( now() - ( safe_closes_tried.get( babysit_id ) ?? -Infinity ) < SAFE_CLOSE_RETRY_MS ) continue
            const epoch = safe_epoch( babysit_id, { bridge_dir, now } )
            if( !epoch ) continue
            safe_closes_tried.set( babysit_id, now() )
            // As its owner: a disabled colleague's thread stays as it is, like their requests
            const user = owner_of( session )
            try {
                authorize( { kind: `close_when_safe`, babysit_id, user } )
            } catch ( error ) {
                log.debug( `Close when safe refused for ${ babysit_id }: ${ error.message }` )
                continue
            }
            safe_close_id = randomUUID()
            return start_child( safe_close_id, { kind: `close_when_safe`, babysit_id, epoch }, user )
        }
    }

    /**
     * Startup: settle claims a previous dispatcher died holding. A receipt
     * means the operation began, so its outcome stands and nothing re-runs:
     * a quick kind still `claimed` died mid-run (uncertain), a lifecycle kind
     * with neither result nor log never reached its child. No receipt means
     * nothing ran yet, so the request is processed normally (expired ones
     * get a failed receipt from the age check).
     */
    const reconcile_inflight = async () => {
        for( const claim of claimer.stranded() ) {
            try {
                const receipt = read_receipt( claim.request_id, { root: host_root } )
                if( !receipt ) {
                    await process_claim( claim )
                } else if( receipt.state === `claimed` && !running.has( claim.request_id ) ) {
                    const { result, log_path } = op_paths( claim.request_id )
                    // Queued, and only the answer was lost: say so, or it would be queued twice
                    const queued = receipt.kind === `queue_launch` && read_launch_queue( queue_store ).find( entry => entry.asked_by === claim.request_id )
                    if( queued ) {
                        finish_receipt( claim.request_id, { status: `done`, message: `Queued`, ref: { queued_id: queued.id } }, receipt_options )
                        results_dirty = true
                    } else if( !LIFECYCLE.includes( receipt.kind ) ) {
                        finish_receipt( claim.request_id, { status: `failed`, message: INTERRUPTED_MESSAGE }, receipt_options )
                        results_dirty = true
                    } else if( !existsSync( result ) && !existsSync( log_path ) ) {
                        rmSync( join( ops_dir, `${ claim.request_id }.message.txt` ), { force: true } )
                        finish_receipt( claim.request_id, { status: `failed`, message: NOT_STARTED_MESSAGE }, receipt_options )
                        results_dirty = true
                    }
                }
            } finally {
                claimer.release( claim.path )
            }
        }
    }

    return {

        running,
        handle,
        // Questions to GitHub still out (tests await them)
        jobs,
        voice,

        /**
         * One pass: adopt orphaned results, claim a bounded batch, publish results.
         * @returns {Promise<number>} Requests processed
         */
        async tick() {

            adopt_results()
            if( !initialized() ) return 0

            if( !claimer ) {
                claimer = create_request_claimer( { bridge_dir } )
                await reconcile_inflight()
            }
            const claimed = claimer.claim( MAX_REQUESTS_PER_TICK )
            // Taken in time counts: storing the files of the first may take longer than a request lives
            const claimed_at = now()
            for( const claim of claimed ) {
                try {
                    await process_claim( claim, claimed_at )
                } finally {
                    claimer.release( claim.path )
                }
            }

            // One unreadable thread must not stall result publishing every tick
            try {
                await run_due_wakes()
            } catch ( error ) {
                log.info( `Scheduled wakes skipped: ${ error.message }` )
            }
            try {
                run_safe_closes()
            } catch ( error ) {
                log.info( `Closes when safe skipped: ${ error.message }` )
            }
            try {
                await run_launch_queue()
            } catch ( error ) {
                log.info( `Queued launches skipped: ${ error.message }` )
            }
            try {
                voice.tick()
                publish_voice( voice.document() )
            } catch ( error ) {
                log.info( `Voice messages skipped: ${ error.message }` )
            }

            // Rebuild results only when receipts/children changed (or on periodic refresh),
            // avoiding 50+ receipt stat/read/parse calls every idle 1s tick.
            const now_ms = now()
            if( results_dirty || now_ms - results_published_at >= RESULTS_REFRESH_MS ) {
                publish_results( results_body( host_root, running ) )
                results_dirty = false
                results_published_at = now_ms
            }
            return claimed.length

        },

        /** Prune op logs older than the receipts they explain. */
        prune() {
            // A queued launch names its recording in its first message
            const queued = JSON.stringify( read_launch_queue( queue_store ) )
            voice.sweep( id => queued.includes( id ) )
            if( !existsSync( ops_dir ) ) return
            for( const name of readdirSync( ops_dir ) ) {
                const path = join( ops_dir, name )
                try {
                    if( now() - statSync( path ).mtimeMs > OP_FILE_TTL_MS ) rmSync( path, { force: true } )
                } catch {
                    // Raced with another prune
                }
            }
        },

        close() {
            claimer?.close()
        },

    }

}

// For whoever just asked: past that a pull request list only weighs the document down, and a sign-in link is dead
const PUBLISHED_MS = { pulls: 60_000, signin: 15 * 60_000 }
const public_ref = ( { kind, ref, finished_at } ) => {
    if( !PUBLISHED_MS[ kind ] || !ref ) return ref || null
    return Date.now() - Date.parse( finished_at ) < PUBLISHED_MS[ kind ] ? ref : null
}

/**
 * The published results document (receipts are the truth; this is a convenience).
 * @param {string} host_root - Store root
 * @param {Map} running - Children this process watches
 * @returns {Object}
 */
export const results_body = ( host_root, running = new Map() ) => ( {
    results: recent_receipts( { root: host_root } ).map( receipt => ( {
        request_id: receipt.request_id,
        kind: receipt.kind,
        // Who asked (missing = admin); the web shows each person their own
        user: receipt.user || ADMIN_ID,
        state: receipt.state,
        message: receipt.message || null,
        ref: public_ref( receipt ),
        claimed_at: receipt.claimed_at || null,
        finished_at: receipt.finished_at || null,
        // Claimed with no watcher: a child from before a dispatcher restart, or lost
        ...receipt.state === `claimed` ? { watched: running.has( receipt.request_id ) } : {},
    } ) ),
} )

const last_log_line = path => {
    try {
        const lines = readFileSync( path, `utf8` ).replace( /\x1b\[[\d;]*[A-Za-z]/g, `` ).trim().split( `\n` ).filter( line => !/^\s+at\s/.test( line ) )
        return lines.at( -1 )?.slice( 0, 500 ) || null
    } catch {
        return null
    }
}
