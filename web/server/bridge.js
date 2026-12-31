import { closeSync, createWriteStream, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync, fsyncSync } from 'node:fs'
import { basename, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
// ACTIONS: monitor actions (watch shortcuts + summarize), one list shared with the monitor
import { ACTIONS, HOST_REQUEST_FILE, IDENTIFIER, LEGACY_IMAGE_MAX_BYTES, LEGACY_MAX_ATTACHMENTS, LINK_LOCK, MAX_ATTACHMENTS, MAX_MOUNTS, MAX_TEXT_BYTES, MOUNT_NAME, PROTOCOL, ProtocolError, REQUEST_ID, UPLOAD_FILE, UPLOAD_MAX_FILES, UPLOAD_TTL_MS, file_limits, host_request_name, is_attachment, is_key, monitor_request_name, normalize_question, setting_label, validate_host_request, validate_monitor_request } from './protocol.js'
import { log } from 'mentie'
import { compute_views } from './views.js'
import { scope_host_document } from './scope.js'

const BRIDGE_TOKEN_PATTERN = /^[A-Za-z0-9-]+$/
const REQUEST_FILE_PATTERN = /^[A-Za-z0-9-]+--[A-Za-z0-9-]+--[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.json$/
const TEMPORARY_FILE_PATTERN = /^\.babysit-web-[0-9a-f-]+\.tmp$/
const MAX_STATE_BYTES = 1_048_576
// Thread documents are capped at 1 MiB of entries plus their envelope
const MAX_PUBLISHED_BYTES = 2 * 1_048_576
// state/host/artifacts.json: up to ARTIFACT_MAX_FILES paths per artifact
const MAX_ARTIFACTS_INDEX_BYTES = 16 * 1_048_576
const MAX_MESSAGE_BYTES = 16_384

// Published files already warned about for size (cleared once a file fits again)
const oversized_warned = new Set()
const MAX_QUEUED_REQUESTS = 64
// Thread docs the SSE hub watches: live ones plus the dispatcher's closed history (≤ 200)
const MAX_THREAD_DOCS = 1_000
const ACCOUNT_USAGE_FILE = `account-usage.json`
// Monitors refresh every 5 minutes; older figures are flagged, a day-old file is dropped.
const ACCOUNT_USAGE_STALE_MS = 15 * 60_000
const ACCOUNT_USAGE_MAX_AGE_MS = 24 * 60 * 60_000
// Whole-host system metrics refresh at least every minute; drop if dispatcher died for > 10 min
const SYSTEM_MAX_AGE_MS = 10 * 60_000
const USAGE_STATUSES = [ `ok`, `unavailable`, `unauthenticated`, `error` ]
const OUTDATED_MONITOR = `This session runs an older babysit that cannot take web actions. Restart it on the host to enable them.`

const HOST_FILES = [ `fleet`, `prefs`, `asks`, `results`, `artifacts`, `system`, `files`, `launch_queue`, `voice` ]
// Read when a page asks, never announced on the stream: only the Usage page, the disk window and Settings › Prompts need them
const QUIET_FILES = [ `usage_stats`, `recent_threads`, `disk_map`, `prompts` ]
// A colleague's own prefs (the admin keeps prefs.json)
const USER_PREFS_FILE = /^prefs-u_[a-f0-9]{12}$/
const OWNER = /^(admin|u_[a-f0-9]{12})$/
const BLOCKED_REASONS = [ `dialog`, `auth`, `limit`, `continuation`, `background`, `unknown` ]
const NEEDS = [ `question`, `ask`, `stuck`, `auth`, `done`, `dry` ]
// Keys every monitor since the key pad accepts; anything else needs `typing`
/**
 * Launch facts a monitor publishes for the restart sheet.
 * @param {*} raw - Published `launch`
 * @returns {{ clone: boolean, ports: string[]|null, dns: string|null, env_exclude: string[]|null, env_known: string[]|null, mounts: string[]|null }|null}
 */
const normalize_launch = raw => {
    if( !raw || typeof raw !== `object` ) return null
    // Whole or unknown (null): a filtered or truncated list would replace the real one on restart
    const strings = ( value, max, pattern ) => Array.isArray( value ) && value.length <= max && value.every( item => typeof item === `string` && pattern.test( item ) ) ? value : null
    return {
        clone: raw.clone === true,
        ports: strings( raw.ports, 32, /^\d{1,5}:\d{1,5}$/ ),
        dns: typeof raw.dns === `string` && /^[a-z-]{1,20}$/.test( raw.dns ) ? raw.dns : null,
        env_exclude: strings( raw.env_exclude, 256, /^[A-Za-z_][A-Za-z0-9_]{0,127}$/ ),
        env_known: strings( raw.env_known, 512, /^[A-Za-z_][A-Za-z0-9_]{0,127}$/ ),
        mounts: strings( raw.mounts, MAX_MOUNTS, MOUNT_NAME ),
    }
}

const LEGACY_KEYS = [ `esc`, `enter`, `up`, `down`, `tab`, `ctrl_c` ]
const QUEUE_ITEM_STATES = [ `pending`, `sending`, `delivered`, `uncertain` ]
const PLAN_STATUSES = [ `pending`, `active`, `done` ]
const UPLOADS_DIR = `uploads`
// Host-readable note of this app's public origin. Request scanners match
// strict filename patterns, so this file is never taken for a request.
const ORIGIN_FILE = `origin.json`
// Magic bytes decide whether an upload is an image; anything else is spooled as `.bin`
export const IMAGE_SIGNATURES = [
    { extension: `png`, mime: `image/png`, matches: bytes => bytes.subarray( 0, 8 ).equals( Buffer.from( [ 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a ] ) ) },
    { extension: `jpg`, mime: `image/jpeg`, matches: bytes => bytes.subarray( 0, 3 ).equals( Buffer.from( [ 0xff, 0xd8, 0xff ] ) ) },
    { extension: `webp`, mime: `image/webp`, matches: bytes => bytes.subarray( 0, 4 ).toString( `latin1` ) === `RIFF` && bytes.subarray( 8, 12 ).toString( `latin1` ) === `WEBP` },
    { extension: `gif`, mime: `image/gif`, matches: bytes => [ `GIF87a`, `GIF89a` ].includes( bytes.subarray( 0, 6 ).toString( `latin1` ) ) },
]

// A request is dropped two minutes after it settled, however long that took; one still copying files is kept until they must be in
const ATTACHING_MS = 3 * 60 * 60_000
// How long an oversized upload may keep sending before it is cut off
const OVERFLOW_DRAIN_MS = 30_000

const settle = ( request, status ) => Object.assign( request, { attaching: false, settled_at: Date.now(), status } )

const forgettable = ( { status, attaching, created_at, settled_at = created_at }, now ) => status !== `pending` && now - settled_at > ( attaching ? ATTACHING_MS : 120_000 )

const http_error = ( message, status_code ) => Object.assign( new Error( message ), { status_code } )
const restart_notice = what => `Restart this session to enable ${ what }`

const finite = value => typeof value === `number` && Number.isFinite( value ) ? value : null
const short_text = value => typeof value === `string` ? value.slice( 0, 200 ) : null

// Cut at a UTF-8 byte cap without splitting a character (lone surrogates are dropped)
const bounded_text = ( value, max_bytes ) => {
    const bytes = Buffer.from( value, `utf8` )
    if( bytes.length <= max_bytes ) return value
    return bytes.subarray( 0, max_bytes ).toString( `utf8` ).replace( /\uFFFD$/u, `` )
}
const amount = value => finite( value ) ?? short_text( value )
const iso_time = value => typeof value === `string` && value.length <= 40 && Number.isFinite( Date.parse( value ) ) ? value : null
const label = value => typeof value === `string` && /^[\w./:@ -]{1,64}$/.test( value ) ? value : null

const normalize_container = container => {
    if( !container || finite( container.memory_bytes ) === null ) return null

    return {
        cpu_percent: finite( container.cpu_percent ),
        host_cpus: finite( container.host_cpus ),
        host_memory_bytes: finite( container.host_memory_bytes ),
        memory_bytes: container.memory_bytes,
        sampled_at: short_text( container.sampled_at ),
    }
}

const normalize_limit = limit => ( {
    limit: amount( limit?.limit ),
    name: short_text( limit?.name ) || `limit`,
    remaining: amount( limit?.remaining ),
    remaining_percent: finite( limit?.remaining_percent ),
    resets_at: short_text( limit?.resets_at ),
    unit: short_text( limit?.unit ),
    unlimited: limit?.unlimited === true,
    used: amount( limit?.used ),
    used_percent: finite( limit?.used_percent ),
} )

const identifier = value => typeof value === `string` && IDENTIFIER.test( value ) ? value : null
const enum_or_null = ( value, list ) => list.includes( value ) ? value : null

// A thread's display name, from the host handler but still another agent's text:
// no controls, bidi, zero-width or tag characters, at most 60 characters
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u{e0000}-\u{e007f}]/gu
const sender_name = value => typeof value === `string` ? [ ...value.replace( INVISIBLE, `` ).trim() ].slice( 0, 60 ).join( `` ) || null : null

// `babysit threads send` items name their sender: id (all) and name (2.35.1+)
const thread_meta = item => {
    if( item.source !== `thread` ) return {}
    const meta = { from_thread: identifier( item.meta?.from_thread ), from_name: sender_name( item.meta?.from_name ) }
    for( const key of Object.keys( meta ) ) if( !meta[ key ] ) delete meta[ key ]
    return Object.keys( meta ).length ? { meta } : {}
}

// Old monitors omit every thread-era field, so each normalizer accepts anything
const normalize_queue = queue => {
    const items = Array.isArray( queue?.items ) ? queue.items : []

    return {
        paused: queue?.paused === true,
        next_at: iso_time( queue?.next_at ),
        // The loop's countdown: when it types next (null while it can't) and its wait
        loop_at: iso_time( queue?.loop_at ),
        // (a yaml rule may wait longer than the web's 24h edit cap)
        loop_idle_s: Number.isSafeInteger( queue?.loop_idle_s ) && queue.loop_idle_s > 0 ? queue.loop_idle_s : null,
        items: items.filter( item => identifier( item?.id ) && typeof item.text === `string` ).slice( 0, 50 ).map( item => ( {
            at: short_text( item.at ),
            busy: [ `wait`, `interrupt` ].includes( item.busy ) ? item.busy : `wait`,
            id: item.id,
            source: short_text( item.source ),
            state: QUEUE_ITEM_STATES.includes( item.state ) ? item.state : `pending`,
            // The full item: the queue panel edits it, so a cut here would truncate on save.
            // Same cap the protocol accepts for queue text; previews shorten on their own.
            text: bounded_text( item.text, MAX_TEXT_BYTES ),
            trigger: [ `idle`, `at`, `repeat` ].includes( item.trigger ) ? item.trigger : `idle`,
            // `babysit threads send`: the sending thread, for the "from …" chip
            ...thread_meta( item ),
            ...item.trigger === `repeat` && Number.isInteger( item.idle_s ) && item.idle_s > 0 && item.idle_s <= 86_400 ? { idle_s: item.idle_s } : {},
            ...item.trigger === `repeat` && item.run_now === true ? { run_now: true } : {},
            // The loop's next run, moved to a time of your choosing
            ...item.trigger === `repeat` && iso_time( item.next_at ) ? { next_at: iso_time( item.next_at ) } : {},
            // The next === step, so Run now can preview the right one
            ...Number.isSafeInteger( item.segment ) && item.segment > 0 ? { segment: item.segment } : {},
        } ) ),
    }
}

// Plan entries are plain strings or `{ text, status | done }`
const normalize_plan = plan => Array.isArray( plan )
    ? plan.slice( 0, 50 ).flatMap( entry => {
        const text = typeof entry === `string` ? entry : entry?.text ?? entry?.title
        if( typeof text !== `string` || !text.trim() ) return []

        const status = PLAN_STATUSES.includes( entry?.status ) ? entry.status : entry?.done === true ? `done` : `pending`
        return [ { status, text: text.slice( 0, 300 ) } ]
    } )
    : []

// Structured "where we're at"; monitors before round 5 publish only `summary`
const normalize_where = where => where && typeof where === `object` && !Array.isArray( where ) && [ `now`, `needs`, `next` ].some( key => typeof where[ key ] === `string` && where[ key ] )
    ? {
        at: iso_time( where.at ),
        needs: typeof where.needs === `string` ? where.needs.slice( 0, 400 ) : ``,
        next: typeof where.next === `string` ? where.next.slice( 0, 400 ) : ``,
        now: typeof where.now === `string` ? where.now.slice( 0, 400 ) : ``,
    }
    : null

const REPORT_STATUSES = [ `pending`, `done`, `failed` ]
const report_text = ( value, max ) => typeof value === `string` ? value.replace( /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, `` ).slice( 0, max ) : ``

// The latest status report a monitor answered (one per launch, in memory there)
const normalize_report = report => {
    if( !report || typeof report !== `object` || typeof report.request_id !== `string` || !REQUEST_ID.test( report.request_id ) ) return null

    const sections = report.sections && typeof report.sections === `object` && !Array.isArray( report.sections )
        ? Object.fromEntries( [ `done`, `now`, `needs`, `next` ].map( key => [ key, report_text( report.sections[ key ], 2_000 ) ] ) )
        : null
    return {
        at: iso_time( report.at ),
        model: label( report.model ) || `unknown`,
        ms: finite( report.ms ) ?? 0,
        request_id: report.request_id,
        status: enum_or_null( report.status, REPORT_STATUSES ) || `failed`,
        ...sections ? { sections } : {},
        ...typeof report.answer === `string` ? { answer: report_text( report.answer, 10_000 ) } : {},
        ...typeof report.error === `string` ? { error: report_text( report.error, 300 ) } : {},
        // The instructions it was written with (2.33.2+ monitors)
        ...typeof report.prompt === `string` ? { prompt: report_text( report.prompt, 4_000 ) } : {},
    }
}

// Safe to close? (2.60.0 monitors): the verdict and its short reasons, null while busy
const CLOSE_VERDICTS = [ `safe`, `unsure`, `unsafe` ]
const normalize_close_check = check => {
    if( !check || typeof check !== `object` || !CLOSE_VERDICTS.includes( check.verdict ) ) return null
    // Clean first, then drop what's left empty or repeated: no blank or duplicate bullets
    const cleaned = Array.isArray( check.reasons ) ? check.reasons.map( reason => report_text( reason, 1_000 ).replace( /\s+/g, ` ` ).trim().slice( 0, 120 ) ).filter( Boolean ) : []
    const reasons = [ ...new Set( cleaned ) ].slice( 0, 6 )
    return { verdict: check.verdict, reasons, at: iso_time( check.at ) }
}

// Free-form numeric counters (tokens, active_ms, …): keep the finite ones
const normalize_stats = stats => stats && typeof stats === `object` && !Array.isArray( stats )
    ? Object.fromEntries( Object.entries( stats ).filter( ( [ key, value ] ) => IDENTIFIER.test( key ) && finite( value ) !== null ).slice( 0, 24 ) )
    : {}

const normalize_versions = versions => versions && typeof versions === `object` && !Array.isArray( versions )
    ? Object.fromEntries( Object.entries( versions ).filter( ( [ key, value ] ) => IDENTIFIER.test( key ) && typeof value === `string` ).slice( 0, 16 ).map( ( [ key, value ] ) => [ key, value.slice( 0, 64 ) ] ) )
    : {}

const normalize_account_usage = ( parsed, age_ms ) => {
    if( parsed?.protocol !== 1 || parsed.kind !== `account_usage` || !Array.isArray( parsed.agents ) ) return null

    return {
        agents: parsed.agents.slice( 0, 16 ).map( agent => ( {
            account: short_text( agent?.account ),
            agent: short_text( agent?.agent ) || `agent`,
            limits: Array.isArray( agent?.limits ) ? agent.limits.slice( 0, 12 ).map( normalize_limit ) : [],
            message: short_text( agent?.message ),
            provider: short_text( agent?.provider ),
            status: USAGE_STATUSES.includes( agent?.status ) ? agent.status : `error`,
        } ) ),
        fetched_at: short_text( parsed.fetched_at ),
        stale: age_ms > ACCOUNT_USAGE_STALE_MS,
    }
}

/**
 * Sum container samples into one host-relative total.
 * @param {Object[]} sessions - Normalized sessions
 * @returns {Object} Container totals
 */
const container_totals = sessions => {
    const samples = sessions.map( session => session.container ).filter( Boolean )
    const cpu_samples = samples.filter( sample => sample.cpu_percent !== null )

    return {
        cpu_percent: cpu_samples.length ? cpu_samples.reduce( ( total, sample ) => total + sample.cpu_percent, 0 ) : null,
        host_cpus: Math.max( 0, ...samples.map( sample => sample.host_cpus || 0 ) ) || null,
        host_memory_bytes: Math.max( 0, ...samples.map( sample => sample.host_memory_bytes || 0 ) ) || null,
        memory_bytes: samples.length ? samples.reduce( ( total, sample ) => total + sample.memory_bytes, 0 ) : null,
        sampled: samples.length,
        sessions: sessions.length,
    }
}

const state_summary = state => ( {
    activity: state.activity,
    actions: state.actions,
    last_opened: state.last_opened,
    parked: state.parked,
    status: state.status,
    title: state.title,
    unread: state.unread,
    // Thread-era fields; the full queue and plan live on /api/sessions/:id
    babysit_id: state.babysit_id,
    blocked: state.blocked,
    capabilities: state.capabilities,
    needs: state.needs,
    question: state.question,
    loop: state.loop,
    // `repeat`: a loop item to move (row menu); `moved_to`: its chosen next run, if any
    queue: { count: state.queue.items.length, paused: state.queue.paused, next_at: state.queue.next_at, loop_at: state.queue.loop_at, loop_idle_s: state.queue.loop_idle_s, uncertain: state.queue.items.filter( item => item.state === `uncertain` ).length, repeat: state.queue.items.some( item => item.trigger === `repeat` && item.state === `pending` ), moved_to: state.queue.items.find( item => item.trigger === `repeat` )?.next_at || null },
    ready: state.ready,
    repo_key: state.repo_key,
    forked_from: state.forked_from,
    group: state.group,
    // Up to 16 KiB: list rows carry it only for grouped threads ("Add an agent" reuses it)
    first_message: state.group ? state.first_message : null,
    workspace_kind: state.workspace_kind,
    model: state.model,
    effort: state.effort,
    account: state.account,
    preview: state.preview,
    started_at: state.started_at,
    last_activity_at: state.last_activity_at,
    stats: state.stats,
    summary: state.summary,
    where: state.where,
    summary_at: state.summary_at,
    close_check: state.close_check,
    thread_id: state.thread_id,
    versions: state.versions,
    agent: state.agent,
    attachment: state.attachment,
    container: state.container,
    directory: state.directory,
    workspace: state.workspace,
    epoch: state.epoch,
    modifiers: state.modifiers,
    launch: state.launch,
    name: state.name,
    revision: state.revision,
    session_id: state.session_id,
    updated_at: state.updated_at,
    owner: state.owner,
    ready_to_merge: state.ready_to_merge,
    close_when_safe: state.close_when_safe,
} )

const normalize_state = parsed => {
    if( parsed.protocol !== 1 || !BRIDGE_TOKEN_PATTERN.test( parsed.session_id ) || !BRIDGE_TOKEN_PATTERN.test( parsed.epoch ) ) return null

    return {
        // Messages wait for a file copy (2.60.0 monitors)
        attaching: parsed.attaching === true,
        activity: [ `idle`, `running`, `waiting` ].includes( parsed.activity ) ? parsed.activity : `unknown`,
        // Monitors before 2.8.0 publish no list: they know no actions
        actions: Array.isArray( parsed.actions ) ? ACTIONS.filter( action => parsed.actions.includes( action ) ) : [],
        agent: typeof parsed.agent === `string` ? parsed.agent : `agent`,
        babysit_id: identifier( parsed.babysit_id ),
        blocked: enum_or_null( parsed.blocked, BLOCKED_REASONS ),
        capabilities: Array.isArray( parsed.capabilities ) ? [ ...new Set( parsed.capabilities.filter( value => typeof value === `string` && /^[a-z_]{1,32}$/.test( value ) ) ) ].slice( 0, 32 ) : [],
        needs: enum_or_null( parsed.needs, NEEDS ),
        // A numbered-choice dialog on screen (2.20.0 monitors)
        question: normalize_question( parsed.question ),
        // The monitor's own verdict (idle rule or repeat item); null from monitors before 2.18.2
        loop: typeof parsed.loop === `boolean` ? parsed.loop : null,
        plan: normalize_plan( parsed.plan ),
        // When the plan last changed (2.36.0 monitors): a finished plan shows only on its own turn
        plan_at: typeof parsed.plan_at === `string` ? parsed.plan_at.slice( 0, 40 ) : null,
        queue: normalize_queue( parsed.queue ),
        ready: typeof parsed.ready === `boolean` ? parsed.ready : null,
        stats: normalize_stats( parsed.stats ),
        summary: typeof parsed.summary === `string` && parsed.summary ? parsed.summary.slice( 0, 1_000 ) : null,
        where: normalize_where( parsed.where ),
        summary_at: typeof parsed.summary_at === `string` ? parsed.summary_at.slice( 0, 40 ) : null,
        report: normalize_report( parsed.report ),
        close_check: normalize_close_check( parsed.close_check ),
        thread_id: identifier( parsed.thread_id ),
        versions: normalize_versions( parsed.versions ),
        attachment: [ `attached`, `detached`, `unknown` ].includes( parsed.attachment ) ? parsed.attachment : `unknown`,
        container: normalize_container( parsed.container ),
        directory: typeof parsed.directory === `string` ? parsed.directory : ``,
        workspace: typeof parsed.workspace === `string` ? parsed.workspace : ``,
        // Row facts; monitors before the threads UI omit them
        repo_key: identifier( parsed.repo_key ) || identifier( parsed.workspace ),
        forked_from: identifier( parsed.forked_from ),
        // Thread group (multi-agent launch); null when ungrouped or from older monitors
        group: identifier( parsed.group ),
        // The person's launch prompt (thread meta); the group's "Add an agent" reuses it
        first_message: typeof parsed.first_message === `string` && parsed.first_message ? bounded_text( parsed.first_message, MAX_TEXT_BYTES ) : null,
        workspace_kind: [ `repo`, `workspace`, `folder` ].includes( parsed.workspace_kind ) ? parsed.workspace_kind : `folder`,
        // Live labels may carry parentheses (`Opus (1M context)`): the host's own validator
        model: setting_label( parsed.model ),
        effort: setting_label( parsed.effort ),
        account: label( parsed.account ),
        preview: short_text( parsed.preview ),
        started_at: iso_time( parsed.started_at ),
        last_activity_at: iso_time( parsed.last_activity_at ),
        epoch: parsed.epoch,
        last_message: typeof parsed.last_message === `string` ? parsed.last_message : ``,
        // Epoch seconds of the last human attach; null for sessions nobody opened
        last_opened: finite( parsed.last_opened ),
        parked: parsed.parked === true,
        status: [ `frozen`, `stuck` ].includes( parsed.status ) ? parsed.status : null,
        title: short_text( parsed.title ),
        unread: parsed.unread === true,
        modifiers: Array.isArray( parsed.modifiers ) ? parsed.modifiers.filter( value => typeof value === `string` ).slice( 0, 12 ) : [],
        // Restart-sheet prefill; null from monitors before 2.38.0
        launch: normalize_launch( parsed.launch ),
        name: typeof parsed.name === `string` ? parsed.name : parsed.session_id,
        protocol: 1,
        raw_screen: typeof parsed.raw_screen === `string` ? parsed.raw_screen : ``,
        results: Array.isArray( parsed.results )
            ? parsed.results
                .filter( result => result && typeof result.request_id === `string` )
                .slice( -20 )
                .map( result => ( {
                    completed_at: typeof result.completed_at === `string` ? result.completed_at : null,
                    message: typeof result.message === `string` ? result.message : null,
                    request_id: result.request_id,
                    status: [ `accepted`, `rejected`, `failed`, `uncertain` ].includes( result.status ) ? result.status : `failed`,
                } ) )
            : [],
        revision: Number.isSafeInteger( parsed.revision ) ? parsed.revision : 0,
        session_id: parsed.session_id,
        updated_at: typeof parsed.updated_at === `string` ? parsed.updated_at : null,
        // Who launched it (multi-user); missing means the admin
        owner: typeof parsed.owner === `string` && OWNER.test( parsed.owner ) ? parsed.owner : `admin`,
        // A colleague's clone flagged ready for the admin to merge
        ready_to_merge: parsed.ready_to_merge === true,
        close_when_safe: parsed.close_when_safe === true,
    }
}

const valid_message = text => {
    if( typeof text !== `string` ) throw Object.assign( new Error( `Message must be text` ), { status_code: 400 } )

    const normalized = text.replace( /\r\n?/g, `\n` )
    if( normalized.trim().length === 0 ) throw Object.assign( new Error( `Message cannot be empty` ), { status_code: 400 } )
    if( Buffer.byteLength( normalized, `utf8` ) > MAX_MESSAGE_BYTES ) throw Object.assign( new Error( `Message exceeds 16 KiB` ), { status_code: 413 } )
    if( /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test( normalized ) ) throw Object.assign( new Error( `Message contains unsupported control characters` ), { status_code: 400 } )

    return normalized
}

// Safety window for stat-keyed caches: only trust a matching `(ino, size, mtimeNs)`
// once mtime is strictly older than this window so back-to-back in-place writes in
// the same kernel timestamp tick never serve stale data.
const RACY_MTIME_WINDOW_MS = 50
const stat_key = details => `${ details.ino }:${ details.size }:${ details.mtimeNs }`
const stat_mtime_ms = details => Number( details.mtimeNs / 1_000_000n )

/** Reads fresh host-authored session snapshots from the bridge. */
export class BridgeStore {

    constructor( { heartbeat_ttl_ms, request_dir, request_ttl_ms, state_dir } ) {
        this.heartbeat_ttl_ms = heartbeat_ttl_ms
        this.request_dir = request_dir
        this.request_ttl_ms = request_ttl_ms
        this.state_dir = state_dir
        this.pending = new Map()
        // Uploads arriving now: id → reserved bytes
        this.receiving = new Map()
        this.state_cache = new Map()
        this.published_cache = new Map()
        // Parsed artifacts doc → the copy with locked links merged in (see host_file)
        this.merged_cache = new WeakMap()
        // Parsed host doc → per-colleague filtered copies (see scoped_host_file)
        this.scoped_cache = new WeakMap()
        this.usage_cache = null
        this.cleanup_timer = setInterval( () => {
            try {
                this.cleanup_pending()
                this.sweep_uploads()
            } catch ( error ) {
                log.warn( `Could not clean stale bridge requests:`, error.message )
            }
        }, Math.min( request_ttl_ms, 5_000 ) )
        this.cleanup_timer.unref()
    }

    read_state_entry( filename, now_ms = Date.now() ) {
        const path = join( this.state_dir, filename )
        const details = lstatSync( path, { bigint: true } )
        const mtime_ms = stat_mtime_ms( details )
        if( !details.isFile() || Number( details.size ) > MAX_STATE_BYTES || now_ms - mtime_ms > this.heartbeat_ttl_ms ) {
            this.state_cache.delete( filename )
            return null
        }

        const key = stat_key( details )
        const cached = this.state_cache.get( filename )
        // Only entries cached after the 50ms racy-mtime window enter state_cache,
        // preventing same-tick in-place test writes from poisoning future reads.
        if( cached && cached.key === key ) return cached

        const state = normalize_state( JSON.parse( readFileSync( path, `utf8` ) ) )
        if( !state ) {
            this.state_cache.delete( filename )
            return null
        }
        const entry = { key, state, summary: state_summary( state ) }
        if( now_ms - mtime_ms > RACY_MTIME_WINDOW_MS ) this.state_cache.set( filename, entry )
        else this.state_cache.delete( filename )
        return entry
    }

    read_state_file( filename ) {
        return this.read_state_entry( filename )?.state ?? null
    }

    session_entries() {
        const now_ms = Date.now()
        const seen = new Set()
        const entries = readdirSync( this.state_dir, { withFileTypes: true } )
            .filter( entry => entry.isFile() && entry.name.endsWith( `.json` ) && entry.name !== ACCOUNT_USAGE_FILE )
            .flatMap( entry => {
                seen.add( entry.name )
                try {
                    const loaded = this.read_state_entry( entry.name, now_ms )
                    return loaded ? [ loaded ] : []
                } catch {
                    this.state_cache.delete( entry.name )
                    return []
                }
            } )

        for( const name of this.state_cache.keys() ) {
            if( !seen.has( name ) ) this.state_cache.delete( name )
        }

        // Latest opened first, as `babysit watch` lists them; never-opened ones sink
        return entries.sort( ( first, second ) => ( second.state.last_opened || 0 ) - ( first.state.last_opened || 0 )
            || first.state.name.localeCompare( second.state.name ) )
    }

    sessions() {
        return this.session_entries().map( entry => entry.state )
    }

    summaries() {
        return this.session_entries().map( entry => entry.summary )
    }

    account_usage() {
        try {
            const path = join( this.state_dir, ACCOUNT_USAGE_FILE )
            const details = lstatSync( path, { bigint: true } )
            const now_ms = Date.now()
            const mtime_ms = stat_mtime_ms( details )
            const age_ms = now_ms - mtime_ms
            if( !details.isFile() || Number( details.size ) > MAX_STATE_BYTES || age_ms > ACCOUNT_USAGE_MAX_AGE_MS ) {
                this.usage_cache = null
                return null
            }

            const key = stat_key( details )
            if( this.usage_cache && this.usage_cache.key === key ) {
                return normalize_account_usage( this.usage_cache.raw, age_ms )
            }
            const raw = JSON.parse( readFileSync( path, `utf8` ) )
            if( now_ms - mtime_ms > RACY_MTIME_WINDOW_MS ) this.usage_cache = { key, raw }
            else this.usage_cache = null
            return normalize_account_usage( raw, age_ms )
        } catch {
            this.usage_cache = null
            return null
        }
    }

    /** Session list + usage + the views derived from them (needs-you, badge, cost share). */
    overview() {
        const sessions = this.summaries()
        const usage = this.account_usage()

        return { sessions, usage, views: compute_views( sessions, usage, this.host_file( `prefs` ) ) }
    }

    status( overview = this.overview() ) {
        const { sessions, usage, views } = overview

        return {
            containers: container_totals( sessions ),
            generated_at: new Date().toISOString(),
            sessions,
            usage,
            views,
        }
    }

    session( session_id ) {
        if( !BRIDGE_TOKEN_PATTERN.test( session_id ) ) return null
        // O(1) direct lookup: state files are named `<session_id>.json`
        try {
            const direct = this.read_state_file( `${ session_id }.json` )
            if( direct?.session_id === session_id ) return direct
        } catch { /* fall through to full scan if filename differs from session_id */ }
        return this.sessions().find( state => state.session_id === session_id ) || null
    }

    /**
     * Queue a message. Attachments are fresh uploads (`{ id, name }`, still in
     * the spool) or files the host stores (`{ sha256, name }`). Monitors without
     * `files` get bare upload ids, small images only.
     * @param {Object} options
     * @param {Object} options.session - Normalized session state
     * @param {string} options.text - Message text
     * @param {(Object|string)[]} [options.attachments] - See protocol is_attachment; ids from `receive_upload`
     * @param {string} [options.request_id] - Client operation id, reused on retry
     * @returns {{ request_id: string, status: string }}
     */
    send( { session, text, attachments, request_id, user, stored } ) {
        const body = { kind: `text`, text: valid_message( text ) }

        // A retry after a lost answer: the monitor may have taken its uploads already
        const known = this.pending.get( request_id )
        // A timed-out one never reached the monitor, so that one is sent again
        if( known?.session_id === session.session_id && known.status !== `timed_out` ) return { request_id, status: known.status }

        if( attachments !== undefined ) {
            if( !Array.isArray( attachments ) || !attachments.every( is_attachment ) ) throw http_error( `Invalid attachments`, 400 )
            if( attachments.length ) {
                this.require_capability( session, `attachments` )
                if( attachments.length > LEGACY_MAX_ATTACHMENTS && !session.capabilities.includes( `many_files` ) ) throw http_error( restart_notice( `more than ${ LEGACY_MAX_ATTACHMENTS } files per message` ), 409 )
                body.attachments = attachments.map( attachment => this.checked_attachment( session, attachment, stored ) )
            }
        }

        return this.queue( session, body, { request_id, user } )
    }

    /**
     * One attachment as this session's monitor takes it. Refuses what is already
     * gone, so the person hears it now and not after the message left the composer.
     * @param {Object} session - Normalized session state
     * @param {Object|string} attachment - See protocol is_attachment
     * @param {Object[]} [stored] - Stored files this person may reuse
     * @returns {Object|string}
     */
    checked_attachment( session, attachment, stored = [] ) {
        const files = session.capabilities.includes( `files` )

        if( attachment.sha256 ) {
            if( !files ) throw http_error( restart_notice( `file attachments` ), 409 )
            if( !stored.some( file => file.sha256 === attachment.sha256 ) ) throw http_error( `${ attachment.name } is no longer stored. Attach it again.`, 400 )
            return attachment
        }

        const id = attachment.id || attachment
        const upload = this.upload( id )
        if( !upload ) throw http_error( `Attachment expired or unknown. Attach it again.`, 400 )
        if( files ) return attachment
        if( upload.name.endsWith( `.bin` ) || upload.size > LEGACY_IMAGE_MAX_BYTES ) throw http_error( restart_notice( `files and images over 5 MB` ), 409 )
        return id
    }

    /**
     * Reject a request kind the session's monitor never advertised. Monitors
     * keep their old code until restarted, so the web must not guess.
     * @param {Object} session - Normalized session state
     * @param {string} capability - Capability name, e.g. `keys`
     */
    require_capability( session, capability ) {
        const what = { queue: `the message queue`, keys: `key presses`, typing: `typing into the terminal`, report: `status reports`, loop_move: `moving the loop's next run` }[ capability ] || `attachments`
        if( !session.capabilities.includes( capability ) ) throw http_error( restart_notice( what ), 409 )
    }

    /**
     * Send up to 32 keys to the launch pane: named keys, or single characters
     * typed literally (those need the monitor's `typing` capability).
     * @param {Object} options
     * @param {Object} options.session - Normalized session state
     * @param {string[]} options.keys - Key names per protocol KEYS
     * @param {string} [options.expect] - Question fingerprint; the monitor refuses a changed pane
     * @param {string} [options.request_id] - Client operation id
     */
    send_keys( { session, keys, expect, request_id, user } ) {
        this.require_capability( session, `keys` )
        // Malformed keys get their 400 from the protocol check, not a 409
        if( Array.isArray( keys ) && keys.every( is_key ) && keys.some( key => !LEGACY_KEYS.includes( key ) ) ) this.require_capability( session, `typing` )
        // `expect`: the question fingerprint an answer was meant for
        return this.queue( session, { kind: `keys`, keys, ...expect !== undefined && { expect } }, { request_id, user } )
    }

    /**
     * Run one queue operation on a live launch.
     * @param {Object} options
     * @param {Object} options.session - Normalized session state
     * @param {Object} options.operation - `{ op, item?, item_id?, to?, resolution?, at? }`
     * @param {string} [options.request_id] - Client operation id
     */
    queue_op( { session, operation, request_id, user } ) {
        this.require_capability( session, `queue` )
        const { op, item, item_id, to, resolution, at } = operation || {}
        // Moving the loop's next run needs a monitor that knows next_at
        if( op === `move_loop` ) this.require_capability( session, `loop_move` )
        const fields = Object.fromEntries( Object.entries( { op, item, item_id, to, resolution, at } ).filter( ( [ , value ] ) => value !== undefined ) )

        return this.queue( session, { kind: `queue`, ...fields }, { request_id, user } )
    }

    /**
     * Ask the live launch's monitor for a status report (its workhorse model
     * answers in the background; the outcome lands in state `report`).
     * @param {Object} options
     * @param {Object} options.session - Normalized session state
     * @param {string} [options.question] - The person's question (≤ 2000 chars)
     * @param {Object[]} [options.context] - Earlier `{ role, text }` side-chat turns (≤ 8)
     * @param {string} [options.request_id] - Client operation id
     */
    report( { session, question, context, request_id, user } ) {
        this.require_capability( session, `report` )
        const fields = Object.fromEntries( Object.entries( { question, context } ).filter( ( [ , value ] ) => value !== undefined ) )

        return this.queue( session, { kind: `report`, ...fields }, { request_id, user } )
    }

    /**
     * Ask the host monitor to run one `babysit watch` shortcut.
     * @param {Object} options
     * @param {Object} options.session - Normalized session state
     * @param {string} options.action - One of ACTIONS
     * @param {string} [options.request_id] - Client operation id, reused on retry
     * @returns {{ request_id: string, status: string }}
     */
    act( { session, action, request_id, user } ) {
        if( !ACTIONS.includes( action ) ) throw Object.assign( new Error( `Unknown action` ), { status_code: 400 } )
        if( !session.actions.includes( action ) ) throw Object.assign( new Error( OUTDATED_MONITOR ), { status_code: 409 } )
        return this.queue( session, { kind: `action`, action }, { request_id, user } )
    }

    /**
     * Write one bounded request file atomically. Reusing a client operation id
     * that is already queued is a no-op, so retries cannot double-submit.
     * @param {string} filename - Final request file name
     * @param {Object} payload - Validated request
     */
    write_request( filename, payload ) {
        const request_path = join( this.request_dir, filename )
        if( existsSync( request_path ) ) return

        const temporary_path = join( this.request_dir, `.babysit-web-${ payload.request_id }.tmp` )
        let descriptor
        try {
            descriptor = openSync( temporary_path, `wx`, 0o600 )
            writeFileSync( descriptor, `${ JSON.stringify( payload ) }\n` )
            fsyncSync( descriptor )
            closeSync( descriptor )
            descriptor = null
            renameSync( temporary_path, request_path )
        } finally {
            if( descriptor !== null && descriptor !== undefined ) closeSync( descriptor )
            if( existsSync( temporary_path ) ) unlinkSync( temporary_path )
        }
    }

    ensure_capacity() {
        this.cleanup_pending()
        // Every file counts against the cap; the uploads spool is a directory
        const queued = readdirSync( this.request_dir, { withFileTypes: true } ).filter( entry => entry.isFile() && entry.name !== ORIGIN_FILE ).length
        if( queued >= MAX_QUEUED_REQUESTS ) {
            throw Object.assign( new Error( `Message queue is full. Try again shortly.` ), { status_code: 429 } )
        }
    }

    /**
     * Queue a request for one live launch's monitor.
     * @param {Object} session - Normalized session state
     * @param {Object} body - `{ kind, ... }` per protocol.validate_monitor_request
     * @param {Object} [options]
     * @param {string} [options.request_id] - Client operation id, reused on retry
     * @param {string} [options.user] - A colleague requester, from the login (never a body); absent = admin
     * @returns {{ request_id: string, status: string }}
     */
    queue( session, body, { request_id = randomUUID(), user } = {} ) {
        this.ensure_capacity()

        // `user` last: the identity wins over anything a body carried
        const payload = { epoch: session.epoch, protocol: PROTOCOL, request_id, session_id: session.session_id, ...body, ...user && { user } }
        try {
            validate_monitor_request( payload )
        } catch ( error ) {
            if( error instanceof ProtocolError ) throw Object.assign( error, { status_code: 400 } )
            throw error
        }

        const filename = monitor_request_name( session.session_id, session.epoch, request_id )
        this.write_request( filename, payload )

        this.pending.set( request_id, {
            // A message behind a file copy waits as long as the copy does
            attaching: Boolean( body.attachments?.length ) || body.kind === `text` && ( session.attaching || [ ...this.pending.values() ].some( other => other.session_id === session.session_id && other.attaching ) ),
            epoch: session.epoch,
            uploads: ( body.attachments || [] ).map( attachment => attachment.id || attachment ).filter( id => typeof id === `string` ),
            created_at: Date.now(),
            filename,
            request_path: join( this.request_dir, filename ),
            request_id,
            session_id: session.session_id,
            status: `pending`,
        } )

        return { request_id, status: `pending` }
    }

    /**
     * Queue a request for the host dispatcher.
     * @param {Object} body - `{ kind, ... }` per protocol.validate_host_request
     * @param {Object} [options]
     * @param {string} [options.request_id] - Client operation id, reused on retry
     * @param {string} [options.user] - A colleague requester, from the login (never a body); absent = admin (or nobody yet, for `user_accept`)
     * @returns {{ request_id: string, status: string }}
     */
    host_request( body, { request_id = randomUUID(), user } = {} ) {
        this.ensure_capacity()

        const payload = { protocol: PROTOCOL, request_id, ...body, ...user && { user } }
        try {
            validate_host_request( payload )
        } catch ( error ) {
            if( error instanceof ProtocolError ) throw Object.assign( error, { status_code: 400 } )
            throw error
        }

        this.write_request( host_request_name( request_id ), payload )
        return { request_id, status: `pending` }
    }

    /**
     * Read a published thread document (live or closed).
     * @param {string} thread_id - Thread id
     * @returns {Object|null} Thread document
     */
    thread( thread_id ) {
        if( !IDENTIFIER.test( thread_id ) ) return null
        return this.read_published( join( this.state_dir, `threads`, `${ thread_id }.json` ) )
    }

    /**
     * Read a global host file: fleet, prefs, asks, results, artifacts, system or files.
     * @param {string} name - File name without extension
     * @returns {Object|null} Document
     */
    host_file( name ) {
        if( !HOST_FILES.includes( name ) && !QUIET_FILES.includes( name ) && !USER_PREFS_FILE.test( name ) ) return null

        const path = join( this.state_dir, `host`, `${ name }.json` )
        if( name === `system` ) {
            try {
                if( Date.now() - lstatSync( path ).mtimeMs > SYSTEM_MAX_AGE_MS ) return null
            } catch {
                return null
            }
        }

        // The artifacts index lists every file of every artifact, so it gets more room
        if( name === `artifacts` ) return this.with_locked_links( this.read_published( path, MAX_ARTIFACTS_INDEX_BYTES ) )
        return this.read_published( path )
    }

    /**
     * Everything in locked_links.json, broken locks included: none of these may count as open.
     * @returns {Object[]|null} Null when the file is there but unreadable: then nobody knows
     */
    locked_entries() {
        const path = join( this.state_dir, `host`, `locked_links.json` )
        const document = this.read_published( path, MAX_ARTIFACTS_INDEX_BYTES )
        if( Array.isArray( document?.links ) ) return document.links.filter( link => typeof link?.public_id === `string` )
        return existsSync( path ) ? null : []
    }

    /**
     * Public links behind a password, WITH their verifiers: for the `/p/`
     * handler only. Not a HOST_FILES name, so no route can return it.
     * @returns {Object[]} Links whose `lock` is valid; a broken one is no link at all
     */
    locked_links( entries = this.locked_entries() ) {
        return ( entries || [] ).filter( link => typeof link.lock === `string` && LINK_LOCK.test( link.lock ) )
    }

    /**
     * The artifacts document as everyone reads it: locked links listed with the
     * open ones as `locked: true`, without their verifier. A link in both is locked.
     */
    with_locked_links( document ) {
        const entries = document ? this.locked_entries() : []
        // Any open link could be one of the unreadable locked ones: none until the next good file
        if( !entries ) return { ...document, public: [] }
        if( !entries.length ) return document
        const links = this.locked_links( entries )

        // Same content, same object: app.js caches its JSON by identity
        const key = entries.map( link => `${ link.public_id }|${ link.lock }|${ link.expires_at }|${ link.owner }` ).join( `\n` )
        const cached = this.merged_cache.get( document )
        if( cached?.key === key ) return cached.merged

        // Broken locks count too: a link in both files must not fall back to its open entry
        const ids = new Set( entries.map( link => link.public_id ) )
        const open = ( Array.isArray( document.public ) ? document.public : [] ).filter( link => !ids.has( link?.public_id ) )
        const listed = links.map( ( { lock: _, ...link } ) => ( { ...link, locked: true } ) )
        const link_of = new Map( links.map( link => [ link.artifact_id, link.public_id ] ) )
        const artifacts = ( document.artifacts || [] ).map( artifact => link_of.has( artifact?.id ) ? { ...artifact, public_id: link_of.get( artifact.id ) } : artifact )
        const merged = { ...document, artifacts, public: [ ...open, ...listed ] }
        this.merged_cache.set( document, { key, merged } )
        return merged
    }

    /**
     * A host document filtered for one colleague, cached per parsed document
     * (so app.js's JSON buffer cache keeps working) and per user + grants.
     * @param {string} name - Host file name
     * @param {Object} document - From host_file
     * @param {Object} identity - Colleague identity (or an invite-blind admin, results only)
     * @returns {Object}
     */
    scoped_host_file( name, document, identity ) {
        let per_user = this.scoped_cache.get( document )
        if( !per_user ) this.scoped_cache.set( document, per_user = new Map() )

        const key = `${ identity.user }|${ JSON.stringify( identity.grants || null ) }`
        if( !per_user.has( key ) ) per_user.set( key, scope_host_document( name, document, identity ) )
        return per_user.get( key )
    }

    // ── Change markers (cheap polling for the SSE hub) ───────────────

    /**
     * `mtime:size:inode` of one file, null when absent. The inode is what moves on a
     * same-size rewrite within one clock tick, such as a new link password.
     */
    file_marker( path ) {
        try {
            const details = lstatSync( path )
            return `${ details.mtimeMs }:${ details.size }:${ details.ino }`
        } catch {
            return null
        }
    }

    /** Fresh session files + usage + prefs: anything that changes the session list or its views. */
    sessions_marker() {
        return `${ this.session_files_marker() }|prefs@${ this.host_marker( `prefs` ) }`
    }

    /** Fresh session files + usage, without prefs (each viewer adds their own). */
    session_files_marker() {
        let files = []
        try {
            files = readdirSync( this.state_dir, { withFileTypes: true } )
                .filter( entry => entry.isFile() && entry.name.endsWith( `.json` ) )
                .flatMap( entry => {
                    const marker = this.file_marker( join( this.state_dir, entry.name ) )
                    const mtime = Number.parseFloat( marker )
                    // Stale files drop out of the list, so staleness must move the marker too
                    return marker && ( entry.name === ACCOUNT_USAGE_FILE || Date.now() - mtime <= this.heartbeat_ttl_ms ) ? [ `${ entry.name }@${ marker }` ] : []
                } )
        } catch { /* no state dir yet: empty list */ }

        return files.sort().join( `|` )
    }

    host_marker( name ) {
        const path = join( this.state_dir, `host`, `${ name }.json` )
        const marker = this.file_marker( path )
        // Locked links live in their own file but are part of the artifacts doc
        if( name === `artifacts` && marker ) return `${ marker }|${ this.file_marker( join( this.state_dir, `host`, `locked_links.json` ) ) }`
        if( name === `system` && marker && Date.now() - Number.parseFloat( marker ) > SYSTEM_MAX_AGE_MS ) return null
        return marker
    }

    host_markers() {
        return Object.fromEntries( HOST_FILES.map( name => [ name, this.host_marker( name ) ] ) )
    }

    thread_marker( thread_id ) {
        return IDENTIFIER.test( thread_id ) ? this.file_marker( join( this.state_dir, `threads`, `${ thread_id }.json` ) ) : null
    }

    /**
     * Every published thread doc, live or dormant (the dispatcher republishes
     * a closed thread's doc when its queue moves), as `{ thread_id: marker }`.
     * @returns {Object<string, string>}
     */
    thread_markers() {
        let names = []
        try {
            names = readdirSync( join( this.state_dir, `threads` ) ).filter( name => name.endsWith( `.json` ) ).slice( 0, MAX_THREAD_DOCS )
        } catch { /* no thread docs yet */ }

        return Object.fromEntries( names.flatMap( name => {
            const thread_id = name.slice( 0, -`.json`.length )
            const marker = IDENTIFIER.test( thread_id ) ? this.thread_marker( thread_id ) : null
            return marker ? [ [ thread_id, marker ] ] : []
        } ) )
    }

    // ── Attachment uploads ───────────────────────────────────────────

    get uploads_dir() {
        return join( this.request_dir, UPLOADS_DIR )
    }

    /** Spool files `[ { name, path, size, mtime } ]`, tolerating a missing dir and racing claims. */
    upload_files() {
        let entries = []
        try {
            entries = readdirSync( this.uploads_dir, { withFileTypes: true } )
        } catch {
            return []
        }

        return entries.filter( entry => entry.isFile() ).flatMap( entry => {
            try {
                const path = join( this.uploads_dir, entry.name )
                const details = lstatSync( path )
                return [ { name: entry.name, path, size: details.size, mtime: details.mtimeMs } ]
            } catch {
                return []
            }
        } )
    }

    /** Spool file of an upload id, or null when expired, claimed or never there. */
    upload( id ) {
        return this.upload_files().find( file => UPLOAD_FILE.exec( file.name )?.[ 1 ] === id ) || null
    }

    /** Delete an upload its person removed again, so it stops counting toward the quota. */
    discard_upload( id ) {
        const upload = this.upload( id )
        if( upload ) rmSync( upload.path, { force: true } )
        return { id }
    }

    /**
     * Stream one file into the spool, never holding it in memory. Atomic: a
     * monitor never sees a partial file. The size limit is the host's setting
     * (prefs `files.max_mb`); the spool holds one full message of files that big.
     * @param {import('node:http').IncomingMessage} request - Raw file body
     * @returns {Promise<{ id: string, bytes: number, type: string }>}
     */
    async receive_upload( request ) {
        const { max_mb } = file_limits( this.host_file( `prefs` )?.files )
        const maximum_bytes = max_mb * 1_048_576
        const too_large = () => http_error( `File is larger than ${ max_mb } MB`, 413 )

        // Without a declared length, reserve the most it can be
        const declared = request.headers[ `content-length` ]
        const reserved = declared === undefined ? maximum_bytes : Number( declared )
        if( !reserved ) throw http_error( `File is empty`, 400 )
        if( reserved > maximum_bytes ) throw too_large()

        // Uploads still arriving count at their full size, or parallel ones would overshoot
        this.sweep_uploads()
        const waiting = this.upload_files().filter( file => UPLOAD_FILE.test( file.name ) ).map( file => file.size )
        const pending = [ ...waiting, ...this.receiving.values() ]
        if( pending.length >= UPLOAD_MAX_FILES ) throw http_error( `Too many pending uploads. Send or wait a moment.`, 429 )
        if( pending.reduce( ( total, size ) => total + size, reserved ) > maximum_bytes * MAX_ATTACHMENTS ) throw http_error( `Pending uploads are too large. Send or wait a moment.`, 413 )

        const id = randomUUID()
        let cut_off = null
        const temporary_path = join( this.uploads_dir, `.tmp-${ id }` )
        let bytes = 0
        let head = Buffer.alloc( 0 )
        const measure = new Transform( { transform( chunk, _, done ) {
            bytes += chunk.length
            // Read on but keep nothing: failing here would cut the connection before the answer.
            // Not for long, though: the bytes on disk hold a place other uploads need
            if( bytes > maximum_bytes ) {
                cut_off ||= setTimeout( () => request.destroy(), OVERFLOW_DRAIN_MS )
                return done()
            }
            if( head.length < 12 ) head = Buffer.concat( [ head, chunk.subarray( 0, 12 ) ] )
            done( null, chunk )
        } } )

        this.receiving.set( id, reserved )
        try {
            mkdirSync( this.uploads_dir, { recursive: true, mode: 0o700 } )
            await pipeline( request, measure, createWriteStream( temporary_path, { flags: `wx`, mode: 0o600 } ) )
            if( !bytes ) throw http_error( `File is empty`, 400 )
            if( bytes > maximum_bytes ) throw too_large()
            const image = IMAGE_SIGNATURES.find( signature => signature.matches( head ) )
            renameSync( temporary_path, join( this.uploads_dir, `${ id }.${ image?.extension || `bin` }` ) )
            return { bytes, id, type: image?.mime || `application/octet-stream` }
        } catch ( error ) {
            // The person left or cancelled: nothing went wrong here
            if( error.code === `ERR_STREAM_PREMATURE_CLOSE` || error.code === `ECONNRESET` ) throw http_error( `Upload interrupted`, 400 )
            throw error
        } finally {
            clearTimeout( cut_off )
            this.receiving.delete( id )
            rmSync( temporary_path, { force: true } )
        }
    }

    /** Drop spool files past their TTL (and stray temporaries). A monitor may claim one meanwhile, so a missing file is normal. */
    sweep_uploads() {
        const now = Date.now()

        for( const file of this.upload_files() ) {
            if( now - file.mtime <= UPLOAD_TTL_MS ) continue
            try {
                unlinkSync( file.path )
            } catch ( error ) {
                if( error.code !== `ENOENT` ) log.warn( `Could not remove expired upload:`, error.message )
            }
        }
    }

    read_published( path, maximum_bytes=MAX_PUBLISHED_BYTES ) {
        try {
            const details = lstatSync( path, { bigint: true } )
            const size = Number( details.size )
            if( !details.isFile() || size <= maximum_bytes ) oversized_warned.delete( path )
            if( !details.isFile() ) {
                this.published_cache.delete( path )
                return null
            }
            if( size > maximum_bytes ) {
                // Read on every poll: say it once per file, again only after it was fine in between
                if( !oversized_warned.has( path ) ) log.warn( `Ignoring ${ basename( path ) }: ${ size } bytes is over the ${ maximum_bytes }-byte cap` )
                oversized_warned.add( path )
                this.published_cache.delete( path )
                return null
            }
            const key = stat_key( details )
            const mtime_ms = stat_mtime_ms( details )
            const cached = this.published_cache.get( path )
            if( cached && cached.key === key ) return cached.parsed

            const parsed = JSON.parse( readFileSync( path, `utf8` ) )
            const valid = parsed?.protocol === PROTOCOL ? parsed : null
            if( Date.now() - mtime_ms > RACY_MTIME_WINDOW_MS ) {
                if( this.published_cache.size >= 256 ) this.published_cache.clear()
                this.published_cache.set( path, { key, parsed: valid } )
            } else {
                this.published_cache.delete( path )
            }
            return valid
        } catch {
            // Gone or unreadable: a later oversize is news again
            oversized_warned.delete( path )
            this.published_cache.delete( path )
            return null
        }
    }

    /** Withdraw a request no monitor took, and free its uploads. */
    time_out( request ) {
        try {
            if( basename( request.request_path ) === request.filename ) unlinkSync( request.request_path )
        } catch ( error ) {
            // Taken this very moment: its uploads are the monitor's now
            if( error.code === `ENOENT` ) {
                request.status = `claimed`
                return
            }
            log.warn( `Could not remove timed-out bridge request:`, error.message )
        }
        request.uploads.forEach( id => this.discard_upload( id ) )
        settle( request, `timed_out` )
    }

    pending_for( state ) {
        // Update only this session's tracked requests here; full request_dir
        // orphan sweeps run on cleanup_timer and ensure_capacity.
        const now = Date.now()
        const results = new Map( state.results.map( result => [ result.request_id, result ] ) )
        const matching = []

        this.pending.forEach( ( request, request_id ) => {
            if( request.session_id !== state.session_id ) return
            const result = results.get( request.request_id )
            if( result ) request.status = result.status
            if( result ) {
                const attaching = result.message === `Attaching…`
                if( request.attaching && !attaching ) request.settled_at = now
                request.attaching = attaching
            }

            // The monitor that took it is gone (restarted), or done with every copy and its answer
            // was pushed out by newer ones: nobody can say how it went
            const unfinished = request.status === `claimed` || request.attaching && request.status === `accepted`
            const done_copying = request.attaching && request.status === `accepted` && state.capabilities.includes( `files` ) && !state.attaching
            if( unfinished && !result && ( request.epoch !== state.epoch || done_copying ) ) settle( request, `uncertain` )

            if( request.status === `pending` && !existsSync( request.request_path ) ) request.status = `claimed`
            if( request.status === `pending` && now - request.created_at > this.request_ttl_ms ) this.time_out( request )
            if( forgettable( request, now ) ) {
                this.pending.delete( request_id )
                return
            }

            matching.push( {
                // The monitor keeps its last 20 results only: a long copy may outlive its own
                message: result?.message ?? ( request.attaching ? `Attaching…` : undefined ),
                request_id: request.request_id,
                status: request.status,
            } )
        } )

        return matching
    }

    cleanup_pending() {
        const now = Date.now()

        this.pending.forEach( ( request, request_id ) => {
            if( request.status === `pending` && !existsSync( request.request_path ) ) request.status = `claimed`

            if( request.status === `pending` && now - request.created_at > this.request_ttl_ms ) this.time_out( request )

            if( forgettable( request, now ) ) this.pending.delete( request_id )
        } )

        // Requests this server queued expire above by created_at. Their mtime is
        // written before fsync, so a slow disk would make it look older than it is.
        const tracked = new Set( [ ...this.pending.values() ].map( request => request.filename ) )

        readdirSync( this.request_dir, { withFileTypes: true } )
            .filter( entry => entry.isFile() && !tracked.has( entry.name ) )
            .filter( entry => REQUEST_FILE_PATTERN.test( entry.name ) || HOST_REQUEST_FILE.test( entry.name ) || TEMPORARY_FILE_PATTERN.test( entry.name ) )
            .forEach( entry => {
                const path = join( this.request_dir, entry.name )
                try {
                    // The host monitor may claim this file between readdir and
                    // lstat. Treat either missing-file race as normal delivery.
                    const age_ms = now - lstatSync( path ).mtimeMs
                    if( age_ms <= this.request_ttl_ms ) return
                    unlinkSync( path )
                } catch ( error ) {
                    if( error.code !== `ENOENT` ) log.warn( `Could not remove orphaned bridge request:`, error.message )
                }
            } )
    }
}

/**
 * Publish the public origin into the writable requests mount for the host.
 * No origin (unset, or shutting down) → remove the note, so the host falls
 * back to a relative link instead of a domain this app no longer serves.
 * Never throws: without a note the host simply prints relative links.
 * @param {string} request_dir - Requests mount (host reads it too)
 * @param {string|null|undefined} origin - e.g. `https://babysit.example.com`
 * @returns {boolean} True when the note now holds `origin` (or is gone, for none)
 */
export const announce_origin = ( request_dir, origin ) => {
    let temporary = null
    try {
        const path = join( request_dir, ORIGIN_FILE )
        if( !origin ) {
            rmSync( path, { force: true } )
            return true
        }

        // Write then rename: the host never reads a half-written note. The temp
        // name matches the orphan sweep, so a crashed write gets cleaned up.
        const candidate = join( request_dir, `.babysit-web-${ randomUUID() }.tmp` )
        writeFileSync( candidate, `${ JSON.stringify( { origin } ) }\n`, { mode: 0o600, flag: `wx` } )
        temporary = candidate
        renameSync( temporary, path )
        temporary = null
        return true
    } catch ( error ) {
        log.warn( `Could not update the public origin note for the host:`, error.message )
        try {
            if( temporary ) rmSync( temporary, { force: true } )
        } catch {
            // The sweep removes it later
        }
        return false
    }
}

export { ACTIONS, HOST_FILES, MAX_MESSAGE_BYTES, ORIGIN_FILE }
