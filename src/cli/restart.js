import { createInterface } from 'readline/promises'
import { close_session, select_each, snapshot_selector, use_launch_environment } from './recover.js'
import { best_ranked_account, refuse_unusable_account } from './claude_accounts.js'
import { order_active_sessions, stored_by_tmux } from './list.js'
import { cmd_resume } from './resume.js'
import { restart_from_menu } from './launcher.js'
import { assert_account_support, get_agent, has_accounts } from '../agents/index.js'
import { agent_activity } from '../babysit/activity.js'
import { observe_pane } from '../agents/screen_view.js'
import { capture_pane } from '../tmux/capture.js'
import { list_sessions } from '../tmux/session.js'
import { inspect_stored_sessions, load_session, session_original_workspace, session_runtime, session_workspace } from '../sessions/store.js'
import { get_image_name } from '../docker/update.js'
import { docker_command_prefix } from '../docker/run.js'
import { run } from '../utils/exec.js'
import { log } from '../utils/log.js'
import { require_transcripts, transcript_mounts } from '../sessions/transcript_access.js'
import { nested_launch, resolve_mounts } from '../mounts/store.js'
import { restart_grant_refusal } from './launch_owner.js'

/**
 * Id of the image a fresh launch would use, for the "updated or not" report.
 * @param {Object} [options]
 * @param {Function} [options.run_command] - Command runner seam
 * @returns {Promise<string|null>}
 */
export const local_image_id = async ( { run_command = run } = {} ) => {

    const [ command, ...prefix ] = docker_command_prefix()
    try {
        return String( await run_command( command, [ ...prefix, `image`, `inspect`, `--format`, `{{.Id}}`, get_image_name() ], {}, 15_000 ) ).trim() || null
    } catch {
        return null
    }

}

/**
 * Why a session cannot be restarted without losing something, or null. A
 * `hard` refusal stands even with --force.
 * @param {Object} session - Stored session
 * @returns {{ reason: string, hard: boolean }|null}
 */
const restart_refusal = session => {

    // Docker keeps the conversation in the container, host the work in its scratch dir: both go
    if( session.modifiers?.includes( `sandbox` ) ) return { hard: true, reason: session_runtime( session ) === `host`
        ? `Sandbox sessions keep their files only in a scratch dir that is wiped on relaunch; restarting would discard them.`
        : `Sandbox sessions keep their conversation only inside the container; restarting would discard it.` }
    if( session.agent_session_id ) return null
    // A shared host ~/.claude makes "latest" someone else's conversation, so host fails closed
    if( session_runtime( session ) === `host` ) return { hard: true, reason: `No native ${ session.agent } session id was captured; a host session resumes only by its native id, so it cannot be restarted.` }
    return { hard: false, reason: `No native ${ session.agent } session id was captured; resume would continue the workspace's latest conversation, which may be another one. Pass --force to accept that.` }

}

/**
 * Why a session cannot be restarted without losing something, or null.
 * @param {Object} session - Stored session
 * @returns {string|null}
 */
export const restart_blocker = session => restart_refusal( session )?.reason || null

// Quiet time that counts as "no turn running" on a screen without an idle control
const SETTLE_MS = 1_500

/**
 * Activity of a pane, falling back to stability where the agent has no idle control.
 * Claude Code 2.1.287+ dropped `? for shortcuts`: its idle footer is
 * `⏵⏵ <mode> on (shift+tab to cycle)`, while a running turn keeps a spinner whose
 * timer redraws every second. Two identical captures with that footer mean idle;
 * a dialog, connecting screen or any other unknown pane still reads as no control.
 * @param {string} target - tmux target
 * @param {string} agent - Native agent name
 * @param {Object} seams - capture, activity, sleep
 * @returns {Promise<string|null>} idle, waiting, running, or null when unknown
 */
const settled_activity = async ( target, agent, { capture, activity, sleep } ) => {

    // Read as the agent's rules do (OpenCode's sidebar cut), once per capture
    const look = async () => observe_pane( agent, await capture( target ) )
    const first = await look()
    const status = activity( first, agent )
    const settle = get_agent( agent )?.screen?.settle_footer
    if( status || !settle ) return status

    const footer = first.trimEnd().split( `\n` ).slice( -8 ).join( `\n` )
    if( !settle.test( footer ) ) return null

    await sleep( SETTLE_MS )
    return await look() === first ? `idle` : `running`

}

const short_id = id => String( id || `` ).replace( /^sha256:/, `` ).slice( 0, 12 ) || `unknown`

/**
 * Stored sessions behind every live, unarchived tmux session, in list order.
 * @param {Object} [options] - Injectable seams
 * @returns {Promise<Object[]>}
 */
export const unarchived_sessions = async ( { inspect_records = inspect_stored_sessions, sessions = list_sessions } = {} ) => {

    const stored = inspect_records().records.map( record => record.session )
    const by_tmux = stored_by_tmux( stored )

    // Exited fork parents only keep the tree whole; there is nothing to restart
    return order_active_sessions( await sessions( { strict: true } ), stored )
        .filter( tmux => !tmux.exited )
        .map( tmux => by_tmux.get( tmux.name ) )
        .filter( session => session && !session.archived_at )

}

/**
 * Refusals that need no screen, so they can fail before any question is asked.
 * @param {Object} session - Stored session
 * @param {Object} flags - { force, account }
 */
const assert_restartable = ( session, { force = false, account = false } = {} ) => {

    // Checked before the close: a refused --account after it would strand the session
    if( account ) assert_account_support( session.agent, `${ session.babysit_id } is a ${ session.agent } session` )

    // Sandbox loss and host resume-latest are unconditional; the rest is the user's call with --force.
    const refusal = restart_refusal( session )
    if( refusal && ( !force || refusal.hard ) ) throw new Error( refusal.reason )

}

/**
 * Close and resume one stored session on the current image.
 * @param {Object} session - Stored session
 * @param {Object} flags - { force, detach, account, continue_prompt, modes, passthrough, web_user }
 * @param {Object} [options] - Injectable seams
 */
export const restart_session = async ( session, { force = false, detach = false, account = false, continue_prompt = false, modes = null, passthrough = null, batch = false, web_user = null }, {
    best_account = best_ranked_account,
    check_account = refuse_unusable_account,
    capture = capture_pane,
    activity = agent_activity,
    sleep = delay => new Promise( resolve => setTimeout( resolve, delay ) ),
    close = close_session,
    resume = cmd_resume,
    image_id = local_image_id,
    launch_environment = use_launch_environment,
    print = console.log,
    transcripts = transcript_mounts,
    // The same checks the relaunch makes, against the session's own workspace in its new mode
    mounts = ( names, session, sandbox ) => resolve_mounts( names, {
        nested: nested_launch(),
        workspaces: sandbox ? [] : [ session_workspace( session ), session.clone_path && session_original_workspace( session ) ],
    } ),
    grant_refusal = restart_grant_refusal,
} = {} ) => {

    assert_restartable( session, { force, account } )

    // A colleague's session restarts only as a launch their grants still allow.
    // Checked here, the one place every route passes (web, monitor action, CLI,
    // account auto-switch), while the session still runs: never close what can't return
    const refusal = await grant_refusal( session, { modes, actor: web_user || `admin` } )
    if( refusal ) throw new Error( refusal )

    // Newly adding transcripts with nothing to mount refuses here, while the session still runs
    if( modes?.read_transcripts && !session.modifiers?.includes( `read-transcripts` ) ) {
        if( session_runtime( session ) === `host` ) throw new Error( `--read-transcripts needs a container; a host-runtime session cannot take it` )
        require_transcripts( await transcripts() )
    }

    // Picked mounts must all bind; refused here, while the session still runs
    if( Array.isArray( modes?.mounts ) && session_runtime( session ) !== `host` ) mounts( modes.mounts, session, modes.sandbox ?? Boolean( session.modifiers?.includes( `sandbox` ) ) )

    // Slow Docker work first, so the pane check sits right before the close. Host has no image.
    const host = session_runtime( session ) === `host`
    const next_image = host ? null : await image_id()
    const updated = next_image && session.image_id && next_image !== session.image_id
    const image_note = host ? `host runtime` : next_image
        ? `image ${ short_id( next_image ) } (${ updated ? `updated from ${ short_id( session.image_id ) }` : `unchanged` })`
        : `image unknown`

    // No --account: a Claude session moves to the first ranked subscription with room
    // (among those its owner may use)
    if( account ) check_account( account, { owner: session.owner } )
    if( !account && has_accounts( session.agent ) ) account = await best_account( { owner: session.owner } )
    const account_note = account ? `, account ${ account }` : ``

    if( !force ) {
        // Only a recognised idle/waiting control counts. A quiet but unknown
        // screen (connecting, a dialog) is not evidence that no turn is running.
        const status = session.stuck_at ? `stuck` : await settled_activity( `=${ session.tmux_session }:`, session.agent, { capture, activity, sleep } )
        if( ![ `idle`, `waiting` ].includes( status ) ) {
            throw new Error( `Session ${ session.babysit_id } shows ${ status || `no idle control` }; restart it between turns, or pass --force.` )
        }
    }

    log.info( `Restarting ${ session.agent } session ${ session.babysit_id } on ${ image_note }${ account_note }` )

    // Close and resume under the launch's own credential profile, with the
    // agent arguments it was started with, so only the image and any
    // switches picked in the menu change.
    const restore_environment = launch_environment( session )
    try {
        await close( session, { reason: `restart` } )
        await resume( {
            verb: `resume`, agent: null, session_id: session.babysit_id,
            // --account switches the Claude subscription; --continue nudges the agent once it is back
            flags: { ...account && { account }, ...continue_prompt && { continue_prompt } },
            // Menu switches replace the stored ones, unchecked included
            ...modes && { modes },
            passthrough: passthrough ?? session.launch_spec?.args ?? [], detached: detach,
            // No terminal to prompt on (the web): launch prompts are answered by the sheet or refused
            ...batch && { batch: true },
            // The web op's user, so start.js knows who acts (the owner stays the record's)
            ...web_user && { web_user },
        } ).catch( error => {
            // Past the close the session is down; say so, and how to get it back
            throw Object.assign( new Error( `${ session.babysit_id } closed but did not resume (${ error.message }); run babysit resume ${ session.babysit_id }` ), { closed: true } )
        } )
    } finally {
        restore_environment()
    }

    print( `Restarted ${ session.babysit_id } on ${ image_note }${ account_note }.` )

}

/**
 * Asks whether the restarted agents get a continue prompt. Only a terminal can
 * answer; anything else (the account switcher, scripts) gets no.
 * @param {Object} [io] - input/output streams
 * @returns {Promise<boolean>}
 */
const ask_continue = async ( { input = process.stdin, output = process.stdout } = {} ) => {

    if( !input.isTTY ) return false

    const prompt = createInterface( { input, output } )
    try {
        return /^y(es)?$/i.test( ( await prompt.question( `Do you want to send a continue command after restart? y/N ` ) ).trim() )
    } finally {
        prompt.close()
    }

}

/**
 * The launch menu, prefilled with the session, for a terminal; anything else
 * (watch, scripts) restarts with the session's switches unchanged.
 * @param {Object} session - Stored session
 * @param {Object} flags - Restart flags; --account prefills the menu
 * @returns {Promise<Object|null|undefined>} Choice, null when cancelled, undefined without a menu
 */
const choose_launch = ( session, { account }, { input = process.stdin, output = process.stdout } = {} ) =>
    input.isTTY && output.isTTY ? restart_from_menu( session, { account } ) : undefined

/**
 * Restart running sessions on the current image without losing the
 * conversation: close each gracefully (monitor stops, credentials flush back to
 * the host, container removed), then resume it by its native agent id.
 * A single restart in a terminal first opens the launch menu, prefilled with
 * the session's switches, so Docker or device access can be added or dropped.
 * The agent must show an idle or waiting control; `--force` overrides.
 * Several selectors or `all` restart detached, skipping refusals; there
 * `--account` applies to the Claude sessions only.
 * @param {Object} cmd - Parsed command { session_id, session_ids, flags: { force, detach, continue_prompt, no_continue, account } }
 * @param {Object} [options] - Injectable seams
 */
export const cmd_restart = async ( cmd, { select = null, select_all = unarchived_sessions, load = load_session, ask = ask_continue, choose = choose_launch, ...seams } = {} ) => {

    const selectors = cmd.session_ids || [ cmd.session_id ]
    const batch = selectors.length > 1 || selectors[0] === `all`
    const print = seams.print || console.log

    // Numbers shift as sessions close: resolve every selector before touching any
    const sessions = selectors[0] === `all` ? await select_all() : await select_each( selectors, select || await snapshot_selector() )
    if( !sessions.length ) return print( `No unarchived sessions to restart.` )

    // A single session that would refuse anyway fails before the question
    const flags = { ...cmd.flags }
    if( !batch ) assert_restartable( sessions[0], flags )

    // One session: confirm or change its switches; a batch keeps each one's own
    if( !batch ) {
        const chosen = await choose( sessions[0], flags )
        if( chosen === null ) return print( `Restart cancelled.` )
        if( chosen ) Object.assign( flags, chosen )
    }

    // Asked once, for the whole batch; the pane check stays right before each close
    // --no-continue (the web dispatcher, scripts) settles it without asking
    if( !flags.continue_prompt && !flags.no_continue ) flags.continue_prompt = await ask()

    if( !batch ) return restart_session( sessions[0], flags, seams )

    // One refusal (busy, sandbox) must not strand the rest, but a failed
    // resume might be the image, so stop before closing more sessions.
    // Attaching to many sessions makes no sense: the batch is always detached.
    // Memoize slow batch-invariant lookups (local image id & Claude headroom)
    // lazily so they run at most once across all sessions in the batch.
    const memo_once = fn => {
        let cached = null
        return () => cached ??= Promise.resolve().then( fn )
    }
    // One headroom reading per owner: colleagues pick among their own accounts
    const memo_by_owner = fn => {
        const cached = new Map()
        return ( { owner } = {} ) => {
            const key = owner || `admin`
            if( !cached.has( key ) ) cached.set( key, Promise.resolve().then( () => fn( { owner } ) ) )
            return cached.get( key )
        }
    }
    const batch_seams = {
        ...seams,
        image_id: memo_once( seams.image_id || local_image_id ),
        best_account: memo_by_owner( seams.best_account || best_ranked_account ),
    }

    const failed = []
    for( const session of sessions ) {
        try {
            // Reload: earlier restarts take minutes and stuck flags move meanwhile
            const latest = load( session.babysit_id ) || session

            // A batch mixes agents: --account moves its Claude sessions and leaves the rest be
            const account = has_accounts( latest.agent ) && flags.account
            await restart_session( latest, { ...flags, account, detach: true }, batch_seams )
        } catch ( error ) {
            if( error.closed ) throw error
            failed.push( session.babysit_id )
            print( `Skipped ${ session.babysit_id }: ${ error.message }` )
        }
    }

    if( failed.length ) throw new Error( `${ failed.length } of ${ sessions.length } sessions not restarted: ${ failed.join( `, ` ) }` )

}
