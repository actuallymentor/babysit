/**
 * The one module that knows the server's wire shapes. Everything else in the
 * app reads the normalized objects below, so a server shape tweak stays here.
 */
import { api } from './api.js'
import { forget_document, held_document, read_document } from './held.js'
import { normalize_question } from './question.js'
import { SECTION_IDS, normalize_section } from './sections.js'
import { MODEL_ID } from './launch_options.js'
import { normalize_disk_map } from './disk_map.js'
import { normalize_prompts } from './bundled_prompts.js'
import { normalize_recent, normalize_usage_stats } from './usage_stats.js'

// Host cap on one message (src/web_bridge/protocol.js MAX_TEXT_BYTES): composer and launch
export const MAX_TEXT_BYTES = 16_384
// Web server cap on one /api request body (server/app.js)
export const MAX_REQUEST_BYTES = 30_000
// Control and text-direction characters the host refuses in a message
export const UNSAFE_TEXT = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u

// Uploaded file limits until the host publishes its own (protocol FILE_LIMITS fallbacks)
const DEFAULT_FILE_LIMITS = { max_mb: 100, keep_days: 30, store_gb: 5 }
const FILE_SHA256 = /^[0-9a-f]{64}$/

// ── Small helpers ───────────────────────────────────────────────────

const text = value => typeof value === `string` ? value : ``
const list = value => Array.isArray( value ) ? value : []
const object = value => value && typeof value === `object` && !Array.isArray( value ) ? value : {}
const time = value => {
    // OpenCode journals epoch milliseconds; the rest write ISO strings
    const parsed = typeof value === `number` ? value : Date.parse( value )
    return Number.isFinite( parsed ) ? parsed : null
}

/** Client operation id, reused verbatim on retry so hosts can dedupe. */
export const new_request_id = () => crypto.randomUUID()

// ── Normalizers ─────────────────────────────────────────────────────

/** Queue item as the UI reads it. */
export const normalize_queue_item = item => ( {
    id: text( item?.id ),
    text: text( item?.text ),
    trigger: [ `idle`, `at`, `repeat` ].includes( item?.trigger ) ? item.trigger : `idle`,
    at: item?.at || null,
    busy: [ `interrupt`, `now` ].includes( item?.busy ) ? item.busy : `wait`,
    state: [ `pending`, `sending`, `delivered`, `uncertain` ].includes( item?.state ) ? item.state : `pending`,
    source: text( item?.source ) || `web`,
    // `thread` items carry `meta.from_thread` (the sending thread)
    meta: object( item?.meta ),
    // The loop's own wait after idle (null: the launch default) and a pending Run now
    idle_s: item?.trigger === `repeat` && Number.isInteger( item?.idle_s ) ? item.idle_s : null,
    run_now: item?.trigger === `repeat` && item?.run_now === true,
    // The loop's next run, moved to a chosen time (null: its usual wait)
    next_at: item?.trigger === `repeat` && Number.isFinite( Date.parse( item?.next_at ) ) ? item.next_at : null,
    // Next === step of a multi-step item (0 = the first)
    segment: Number.isInteger( item?.segment ) && item.segment > 0 ? item.segment : 0,
} )

/** Plan steps: `{ text, status: pending|active|done }`, `done` kept as a shortcut. */
const normalize_plan = plan => list( plan ).map( step => {
    const status = [ `pending`, `active`, `done` ].includes( step?.status ) ? step.status : step?.done === true ? `done` : `pending`
    return { text: text( step?.text ?? step ), status, done: status === `done` }
} )

/**
 * Structured "where we're at" (round 5): one sentence each, `needs` empty
 * when nothing is needed. null on old monitors: the UI falls back to `summary`.
 */
export const normalize_where = raw => {
    const where = object( raw )
    const fields = { now: text( where.now ).trim(), needs: text( where.needs ).trim(), next: text( where.next ).trim() }
    if( !fields.now && !fields.needs && !fields.next ) return null
    return { ...fields, at: time( where.at ) }
}

/** Latest status report the monitor published: `{ request_id, status, sections?, answer?, prompt?, model, ms, at, error? }`. */
export const normalize_report = raw => {
    if( !raw || typeof raw !== `object` || !text( raw.request_id ) ) return null
    const sections = raw.sections && typeof raw.sections === `object` ? object( raw.sections ) : null
    return {
        request_id: text( raw.request_id ),
        status: [ `pending`, `done`, `failed` ].includes( raw.status ) ? raw.status : `pending`,
        sections: sections ? { done: text( sections.done ), now: text( sections.now ), needs: text( sections.needs ), next: text( sections.next ) } : null,
        answer: text( raw.answer ),
        // The instructions the monitor wrote it with; null from older monitors
        prompt: typeof raw.prompt === `string` ? raw.prompt : null,
        model: text( raw.model ),
        ms: Number.isFinite( raw.ms ) ? raw.ms : null,
        at: time( raw.at ),
        error: text( raw.error ),
    }
}

const first_line = markdown => text( markdown ).split( `\n` ).map( line => line.replace( /^[#>*\-\s`]+/, `` ).trim() ).find( Boolean ) || ``

// Safe to close? (2.60.0 monitors): `{ verdict, reasons, at }`, null while busy or unchecked
const CLOSE_VERDICTS = [ `safe`, `unsure`, `unsafe` ]
const normalize_close_check = raw => raw && typeof raw === `object` && CLOSE_VERDICTS.includes( raw.verdict )
    // Same limits as the server: at most 6 distinct one-line reasons of 120 characters
    ? { verdict: raw.verdict, reasons: [ ...new Set( list( raw.reasons ).filter( reason => typeof reason === `string` ).map( reason => reason.replace( new RegExp( UNSAFE_TEXT, `gu` ), `` ).replace( /\s+/g, ` ` ).trim().slice( 0, 120 ) ).filter( Boolean ) ) ].slice( 0, 6 ), at: time( raw.at ) }
    : null

/**
 * One live session (a launch of a thread). Old monitors miss most fields; the
 * defaults keep every panel renderable.
 * @param {Object} raw - Session from `/api/status` or `/api/sessions/:id`
 * @returns {Object} Normalized session
 */
export const normalize_session = raw => {

    const session_id = text( raw?.session_id )
    const queue = object( raw?.queue )

    return {
        session_id,
        babysit_id: text( raw?.babysit_id ) || session_id,
        thread_id: text( raw?.thread_id ) || session_id,
        forked_from: text( raw?.forked_from ) || null,
        // Thread group: launched together (one prompt, several agents), shown clustered
        group: text( raw?.group ) || null,
        // The launch prompt: a group's "Add an agent" starts the next one on it
        first_message: text( raw?.first_message ),
        epoch: text( raw?.epoch ),
        name: text( raw?.name ) || session_id,
        title: text( raw?.title ),
        agent: text( raw?.agent ) || `agent`,
        model: text( raw?.model || raw?.stats?.model ),
        effort: text( raw?.effort || raw?.stats?.effort ),
        account: text( raw?.account ),
        modifiers: list( raw?.modifiers ).filter( value => typeof value === `string` ),
        // Restart-sheet prefill (ports, dns, env_exclude); null from monitors before 2.38.0
        launch: raw?.launch && typeof raw.launch === `object` ? {
            clone: raw.launch.clone === true,
            ports: Array.isArray( raw.launch.ports ) ? raw.launch.ports.filter( port => typeof port === `string` ) : null,
            dns: text( raw.launch.dns ) || null,
            env_exclude: Array.isArray( raw.launch.env_exclude ) ? raw.launch.env_exclude.filter( key => typeof key === `string` ) : null,
            env_known: Array.isArray( raw.launch.env_known ) ? raw.launch.env_known.filter( key => typeof key === `string` ) : null,
            // Named host mounts it binds; null from monitors before 2.61 (unknown, kept as launched)
            mounts: Array.isArray( raw.launch.mounts ) ? raw.launch.mounts.filter( name => typeof name === `string` ) : null,
        } : null,
        directory: text( raw?.directory ),
        // `workspace` is the repo hash (= repo_key), never a path; `directory` is the label
        workspace: text( raw?.workspace ),
        repo_key: text( raw?.repo_key ) || text( raw?.workspace ),
        // repo | workspace | folder; older monitors omit it
        workspace_kind: text( raw?.workspace_kind ) || `folder`,
        activity: [ `idle`, `running`, `waiting` ].includes( raw?.activity ) ? raw.activity : `unknown`,
        status: [ `frozen`, `stuck` ].includes( raw?.status ) ? raw.status : null,
        blocked: text( raw?.blocked ) || null,
        needs: text( raw?.needs ) || null,
        question: normalize_question( raw?.question ),
        // null = a monitor before 2.18.2; is_loop falls back to the modifier
        loop: typeof raw?.loop === `boolean` ? raw.loop : null,
        ready: raw?.ready === true,
        // Multi-user: who launched it (missing = the admin), and a colleague's clone flagged ready to merge
        owner: text( raw?.owner ) || `admin`,
        ready_to_merge: raw?.ready_to_merge === true,
        // Waiting to close itself once the safe-to-close check says so (2.70+)
        close_when_safe: raw?.close_when_safe === true,
        unread: raw?.unread === true,
        parked: raw?.parked === true,
        last_opened: Number.isFinite( raw?.last_opened ) ? raw.last_opened : null,
        last_activity_at: time( raw?.last_activity_at ),
        started_at: time( raw?.started_at ),
        updated_at: raw?.updated_at || null,
        attachment: text( raw?.attachment ) || `unknown`,
        container: raw?.container || null,
        actions: list( raw?.actions ),
        // Empty for old monitors that publish no capabilities at all
        capabilities: list( raw?.capabilities ),
        last_message: text( raw?.last_message ),
        preview: text( raw?.preview ) || first_line( raw?.summary ) || first_line( raw?.last_message ) || text( raw?.title ),
        raw_screen: text( raw?.raw_screen ),
        summary: text( raw?.summary ),
        plan: normalize_plan( raw?.plan ),
        plan_at: time( raw?.plan_at ),
        where: normalize_where( raw?.where ),
        summary_at: time( raw?.summary_at ),
        report: normalize_report( raw?.report ),
        // Safe to close? null while busy, unchecked, or from monitors before 2.60.0
        close_check: normalize_close_check( raw?.close_check ),
        stats: object( raw?.stats ),
        versions: object( raw?.versions ),
        // Summaries carry counts only; /api/sessions/:id carries the items
        queue: {
            paused: queue.paused === true,
            next_at: queue.next_at || null,
            // The loop's next run (null while running, paused or blocked) and its wait
            loop_at: Number.isFinite( Date.parse( queue.loop_at ) ) ? queue.loop_at : null,
            loop_idle_s: Number.isInteger( queue.loop_idle_s ) && queue.loop_idle_s > 0 ? queue.loop_idle_s : null,
            items: list( queue.items ).map( normalize_queue_item ),
            // A loop item to move, and its moved time (summaries; detail derives both from items)
            // Only a pending loop moves: the host refuses one that's sending or unsure
            repeat: queue.repeat === true || list( queue.items ).some( item => item?.trigger === `repeat` && item.state === `pending` ),
            moved_to: [ queue.moved_to, list( queue.items ).find( item => item?.trigger === `repeat` )?.next_at ].find( value => Number.isFinite( Date.parse( value ) ) ) || null,
            count: Number.isFinite( queue.count ) ? queue.count : list( queue.items ).length,
            uncertain: Number.isFinite( queue.uncertain ) ? queue.uncertain : list( queue.items ).filter( item => item?.state === `uncertain` ).length,
            detailed: Array.isArray( queue.items ),
        },
        results: list( raw?.results ),
        revision: Number.isFinite( raw?.revision ) ? raw.revision : 0,
        live: true,
    }

}

/**
 * `/api/status` or an SSE `sessions` frame: sessions, usage, container totals
 * and the server's views (ranked Needs-you list, badge, cost shares).
 */
export const normalize_status = raw => {
    const views = object( raw?.views )
    return {
        generated_at: raw?.generated_at || null,
        sessions: list( raw?.sessions ).map( normalize_session ).filter( session => session.session_id ),
        containers: raw?.containers || null,
        usage: raw?.usage || null,
        // null when the server predates views: the client derives needs itself
        needs: Array.isArray( views.needs ) ? views.needs.map( entry => ( { session_id: text( entry.session_id ), thread_id: text( entry.thread_id ), need: text( entry.need ) } ) ) : null,
        cost: object( views.cost ),
    }
}

/** Thread document: entries come back oldest first, whatever the wire order. */
export const normalize_thread = raw => ( {
    thread_id: text( raw?.thread_id ),
    launches: list( raw?.launches ),
    name: text( raw?.name ),
    summary: text( raw?.summary ),
    plan: normalize_plan( raw?.plan ),
    plan_at: time( raw?.plan_at ),
    where: normalize_where( raw?.where ),
    stats: object( raw?.stats ),
    entries: list( raw?.entries )
        .map( entry => ( {
            id: text( entry?.id ), at: time( entry?.at ), kind: text( entry?.kind ), text: text( entry?.text ),
            // The host pairs a TL;DR with its reply through a top-level turn_id
            meta: { ...object( entry?.meta ), ...entry?.turn_id ? { turn_id: text( entry.turn_id ) } : {} },
        } ) )
        .sort( ( first, second ) => ( first.at || 0 ) - ( second.at || 0 ) ),
    truncated: raw?.truncated === true,
    // Only the newest entries so far (load_thread)
    partial: raw?.partial === true,
    // Host tool records are `{ name, target }`
    tools: list( raw?.tools ).map( tool => ( { name: text( tool?.name ), summary: text( tool?.summary || tool?.target ), at: time( tool?.at ) } ) ),
    // Dormant threads only (the dispatcher publishes the host queue); live ones use their session
    queue: raw?.queue ? {
        rev: Number.isFinite( raw.queue.rev ) ? raw.queue.rev : 0,
        paused: raw.queue.paused === true,
        items: list( raw.queue.items ).map( normalize_queue_item ),
    } : null,
    updated_at: raw?.updated_at || null,
} )

/** Archived threads (kept clone, wake triggers): `archived` null for plain closed ones. */
const normalize_archived = thread => ( {
    archived: thread.archived ? { at: time( thread.archived.at ), wake_at: time( thread.archived.wake_at ) } : null,
    disk_bytes: Number.isFinite( thread.disk_bytes ) ? thread.disk_bytes : null,
} )

/** Skill rows for the composer's / menu: `{ name, description, agents }`. */
const normalize_skills = rows => list( rows ).filter( skill => typeof skill?.name === `string` ).map( skill => ( {
    name: skill.name,
    description: text( skill.description ),
    agents: list( skill.agents ),
} ) )

/** fleet.json: allowed roots, repos, presets, closed threads, recoverables. */
export const normalize_fleet = raw => raw ? {
    version: text( raw.version ),
    // Host request kinds this dispatcher runs (absent on dispatchers before 2.18: no wake/unarchive)
    host_kinds: list( raw.host_kinds ).filter( kind => typeof kind === `string` ),
    // Prefs features (2.34+: `prompts`); older dispatchers reject unknown prefs keys
    host_features: list( raw.host_features ).filter( feature => typeof feature === `string` ),
    // Repo key → its logo (modules/logos.js); absent before 2.84
    logos: Object.fromEntries( Object.entries( raw.logos || {} ).filter( ( [ , id ] ) => /^[a-f0-9]{12}$/.test( id ) ) ),
    // For the admin: whether they are on, and where each came from. `on` null: can't be changed here
    logo_control: { on: typeof raw.logo_control?.on === `boolean` ? raw.logo_control.on : null, sources: raw.logo_control?.sources || {} },
    // ~/.babysitrc groups (names only) for the env chips; 2.38+ with `launch_options`
    env_groups: list( raw.env_groups ).filter( group => Array.isArray( group?.keys ) ).map( group => ( {
        title: text( group.title ) || null,
        keys: group.keys.filter( key => typeof key === `string` ),
        default: group.default !== false,
    } ) ),
    // Named host mounts (2.61+, `mounts` feature): `{ name, target, readonly }`, never host paths
    mounts: list( raw.mounts ).filter( mount => typeof mount?.name === `string` ).map( mount => ( {
        name: mount.name,
        target: text( mount.target ) || null,
        readonly: mount.readonly === true,
    } ) ),
    // Babysit settings (2.63+, `setting` kind): set or not, never a value
    settings: list( raw.settings ).filter( setting => typeof setting?.name === `string` ).map( setting => ( {
        name: setting.name,
        label: text( setting.label ) || setting.name,
        hint: text( setting.hint ),
        set: setting.set === true,
        on_host: setting.on_host === true,
    } ) ),
    // Ranked logins per agent (`subscription` kind), for the admin; null on hosts and for people without them
    subscriptions: Array.isArray( raw.subscriptions ) ? raw.subscriptions.filter( entry => typeof entry?.agent === `string` && typeof entry.name === `string` ).map( entry => ( {
        agent: entry.agent,
        name: entry.name,
        paused: entry.paused === true,
        removable: entry.removable === true,
        expires_at: time( entry.expires_at ),
    } ) ) : null,
    // The last `babysit update` (2.76+, `update` kind); null for colleagues, and before the first one
    update: raw.update ? {
        state: text( raw.update.state ),
        started_at: time( raw.update.started_at ),
        finished_at: time( raw.update.finished_at ),
        steps: list( raw.update.steps ).map( step => ( { id: text( step?.id ), label: text( step?.label ), state: text( step?.state ), detail: text( step?.detail ) } ) ),
    } : null,
    // Skills (2.64+): the user's own, plus each repo's by repo key
    skills: {
        user: normalize_skills( raw.skills?.user ),
        repos: Object.fromEntries( Object.entries( object( raw.skills?.repos ) ).map( ( [ key, rows ] ) => [ key, normalize_skills( rows ) ] ) ),
    },
    // Model suggestions per agent (2.50+): Codex's own catalog, newest first
    models: Object.fromEntries( Object.entries( object( raw.models ) )
        .map( ( [ agent, slugs ] ) => [ agent, [ ...new Set( list( slugs ).filter( slug => typeof slug === `string` && MODEL_ID.test( slug ) ) ) ] ] ) ),
    // What "default" runs per agent (2.50.2+): `{ codex: { model, isolated_model, effort } }`;
    // isolated_model is for launches without host preferences. Unknown values are left out
    defaults: Object.fromEntries( Object.entries( object( raw.defaults ) ).map( ( [ agent, entry ] ) => [ agent, Object.fromEntries(
        [ `model`, `isolated_model`, `effort` ].map( key => [ key, object( entry )[ key ] ] ).filter( ( [ , value ] ) => typeof value === `string` && MODEL_ID.test( value ) ),
    ) ] ) ),
    roots: list( raw.roots ),
    repos: list( raw.repos ).map( repo => ( { key: text( repo.key ), path: text( repo.path ), name: text( repo.name ) || text( repo.path ), recent_at: time( repo.recent_at ), kind: repo.kind === `workspace` ? `workspace` : `repo`, repo_count: Number.isFinite( repo.repo_count ) ? repo.repo_count : 0 } ) ),
    presets: list( raw.presets ),
    history: list( raw.history ).map( thread => ( {
        ...thread,
        closed_at: time( thread.closed_at ),
        // Ended for good (hosts before 2.81 don't say): a restart passes through history too
        closed: thread.closed === true,
        ...normalize_archived( thread ),
        queue: {
            count: Number.isFinite( thread.queue?.count ) ? thread.queue.count : 0,
            paused: thread.queue?.paused === true,
            uncertain: Number.isFinite( thread.queue?.uncertain ) ? thread.queue.uncertain : 0,
        },
    } ) ),
    recover: list( raw.recover ),
} : null

// Artifact and public link ids: 128-bit random hex (never reused)
const HEX_ID = /^[0-9a-f]{32}$/
const hex_id = value => typeof value === `string` && HEX_ID.test( value ) ? value : null
const bytes = value => Number.isFinite( value ) && value >= 0 ? value : 0

/** Asks (Babysit-owned HUMAN notes) across every repo; `artifact_id` when the ask is a page to answer. */
export const normalize_asks = raw => list( raw?.asks ?? raw ).map( ask => ( {
    ...ask,
    id: text( ask.id ),
    text: text( ask.text ),
    status: [ `open`, `resolved`, `dismissed` ].includes( ask.status ) ? ask.status : `open`,
    created_at: time( ask.created_at ),
    artifact_id: hex_id( ask.artifact_id ),
} ) )

// A published file tree: `{ path, size }`, malformed rows dropped
const normalize_files = files => list( files )
    .filter( file => text( file?.path ) && Number.isFinite( file?.size ) )
    .map( file => ( { path: file.path, size: bytes( file.size ) } ) )

/**
 * artifacts.json: what agents published (newest first) and the live public
 * links. Titles are agent text: render as text only. Malformed entries drop.
 */
export const normalize_artifacts = raw => ( {
    artifacts: list( raw?.artifacts ).filter( item => hex_id( item?.id ) && text( item?.thread_id ) ).map( item => ( {
        id: item.id,
        thread_id: item.thread_id,
        babysit_id: text( item.babysit_id ),
        agent: text( item.agent ),
        title: text( item.title ).trim() || `Untitled`,
        kind: [ `page`, `site`, `file` ].includes( item.kind ) ? item.kind : `file`,
        entry: text( item.entry ),
        files: normalize_files( item.files ),
        bytes: bytes( item.bytes ),
        version: text( item.version ),
        created_at: time( item.created_at ),
        ask_id: text( item.ask_id ) || null,
        answers: [ `waiting`, `submitted` ].includes( item.answers ) ? item.answers : `none`,
        // Fail closed: only a thread the host says is live or archived serves its artifacts
        serving: item.serving === true,
        public_id: hex_id( item.public_id ),
    } ) ),
    public: list( raw?.public ).filter( link => hex_id( link?.public_id ) && hex_id( link?.artifact_id ) ).map( link => ( {
        public_id: link.public_id,
        artifact_id: link.artifact_id,
        thread_id: text( link.thread_id ),
        title: text( link.title ).trim() || `Untitled`,
        kind: [ `page`, `site`, `file` ].includes( link.kind ) ? link.kind : `file`,
        entry: text( link.entry ),
        files: normalize_files( link.files ),
        bytes: bytes( link.bytes ),
        version: text( link.version ),
        created_at: time( link.created_at ),
        expires_at: time( link.expires_at ),
        // Behind a password (the companion keeps its hash to itself)
        locked: link.locked === true,
    } ) ),
} )

/** Synced view preferences; defaults for anything the host has not stored yet. */
export const normalize_prefs = raw => {
    const view = object( raw?.view )
    return {
        rev: raw?.rev || 0,
        pins: list( raw?.pins ),
        labels: object( raw?.labels ),
        label_colors: object( raw?.label_colors ),
        // Notes to self, thread_id → { text, at (ms) }; never sent to an agent
        notes: Object.fromEntries( Object.entries( object( raw?.notes ) )
            .filter( ( [ , note ] ) => text( note?.text ).trim() )
            .map( ( [ thread_id, note ] ) => [ thread_id, { text: note.text, at: typeof note.at === `number` ? note.at : time( note.at ) } ] ) ),
        view: {
            sort: view.sort === `state` ? `state` : `recent`,
            group_repo: view.group_repo !== false,
            rail: view.rail === true,
            board: view.board === true,
            // Needs-you toggles: loops escalate only ask/stuck/auth, quiet threads stay out
            include_loops: view.include_loops === true,
            include_quiet: view.include_quiet === true,
            // Sidebar ring + time to a loop's next run; on unless switched off
            loop_countdown: view.loop_countdown !== false,
        },
        // Per-section sort and grouping; Threads keeps view.sort / view.group_repo
        sections: Object.fromEntries( SECTION_IDS.map( id => [ id, normalize_section( id, object( raw?.sections )[ id ] ) ] ) ),
        notify: object( raw?.notify ),
        // Snoozes, thread_id → { until (ms, null = no end) }; past `until` = woken until opened (modules/snooze.js)
        snooze: Object.fromEntries( Object.entries( object( raw?.snooze ) )
            .map( ( [ thread_id, entry ] ) => [ thread_id, { until: entry?.until === null ? null : typeof entry?.until === `number` ? entry.until : time( entry?.until ) } ] )
            .filter( ( [ thread_id, entry ] ) => raw.snooze[ thread_id ]?.until === null || Number.isFinite( entry.until ) ) ),
        // Custom status report instructions; null = the default (report_prompt.js)
        report_prompt: typeof raw?.report_prompt === `string` && raw.report_prompt.trim() ? raw.report_prompt : null,
        // Saved prompts for the composer's quicksend (`last_prompt`) and New thread (`last_launch_prompt`)
        prompts: list( raw?.prompts ).filter( prompt => prompt?.id && prompt?.body ).map( ( { id, name, body } ) => ( { id: text( id ), name: text( name ) || `Untitled`, body: text( body ) } ) ),
        last_prompt: text( raw?.last_prompt ) || null,
        last_launch_prompt: text( raw?.last_launch_prompt ) || null,
        // Muted reply patterns. The host fills in its default (`idle`); hosts before 2.35 send none and mute nothing
        muted: list( raw?.muted ).filter( pattern => typeof pattern === `string` && pattern.trim() ),
        // Uploaded files: largest upload (MB), days kept since last use, store size (GB)
        files: { ...DEFAULT_FILE_LIMITS, ...object( raw?.files ) },
    }
}

/** files.json: uploaded files the host still stores, last used first. */
export const normalize_stored_files = raw => list( raw?.files )
    .filter( file => FILE_SHA256.test( file?.sha256 ) && text( file.name ) && file.size > 0 )
    .map( ( { sha256, name, size, used_at } ) => ( { sha256, name, size, used_at: time( used_at ) } ) )

export const normalize_results = raw => list( raw?.results ?? raw )

/** launch_queue.json: launches waiting for their moment, oldest first (`launch_queue` host feature). */
export const normalize_launch_queue = raw => list( raw?.entries )
    .filter( entry => typeof entry?.id === `string` && typeof entry.when?.kind === `string` && list( entry.agents ).length )
    .map( entry => ( {
        id: entry.id,
        // The version an edit is made from
        rev: Number( entry.rev ) || 0,
        owner: entry.owner,
        state: [ `launching`, `failed` ].includes( entry.state ) ? entry.state : `waiting`,
        when: entry.when,
        launch: object( entry.launch ),
        agents: entry.agents,
        // Null for a new project: its folder is made when it starts
        repo: entry.repo?.key ? entry.repo : null,
        created_at: time( entry.created_at ),
        waiting_on: list( entry.waiting_on ),
        waiting_count: Number( entry.waiting_count ) || 0,
        note: text( entry.note ),
        error: text( entry.error ),
    } ) )

/** voice.json: whether the host can transcribe, and the voice messages that have not gone out yet. */
export const normalize_voice = raw => raw && {
    supported: raw.supported === true,
    ready: raw.ready === true,
    installing: raw.installing === true,
    done_bytes: Number( raw.done_bytes ) || 0,
    bytes: Number( raw.bytes ) || 0,
    error: text( raw.error ),
    clips: list( raw.clips ).map( clip => ( { ...clip, thread_ids: list( clip.thread_ids ), created_at: time( clip.created_at ), text: text( clip.text ), error: text( clip.error ) } ) ),
}

const finite_number = value => typeof value === `number` && Number.isFinite( value ) ? value : null
const non_negative = value => typeof value === `number` && Number.isFinite( value ) && value >= 0 ? value : null
const percent_value = value => {
    const num = finite_number( value )
    return num === null ? null : Math.min( 100, Math.max( 0, num ) )
}
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u{e0000}-\u{e007f}]/gu
const clean_hostname = value => typeof value === `string` ? value.replace( INVISIBLE, `` ).trim().slice( 0, 64 ) || null : null
const valid_iso = value => typeof value === `string` && value.length <= 40 && Number.isFinite( Date.parse( value ) ) ? value : null

/**
 * system.json: whole-host CPU, memory, swap and disk usage published by the
 * host dispatcher. Returns null when absent or lacking all valid metric groups.
 * @param {Object|null} raw - Document from `/api/system`
 * @returns {Object|null}
 */
export const normalize_system = raw => {
    if( !raw || typeof raw !== `object` || Array.isArray( raw ) ) return null

    const raw_cpu = object( raw.cpu )
    const load_avg = Array.isArray( raw_cpu.load_avg ) && raw_cpu.load_avg.length >= 3 && raw_cpu.load_avg.slice( 0, 3 ).every( value => non_negative( value ) !== null )
        ? raw_cpu.load_avg.slice( 0, 3 )
        : null
    const cores = non_negative( raw_cpu.cores ) > 0 ? Math.floor( raw_cpu.cores ) : null
    const cpu = percent_value( raw_cpu.percent ) !== null || cores !== null || load_avg
        ? { percent: percent_value( raw_cpu.percent ), cores, load_avg }
        : null

    const raw_memory = object( raw.memory )
    const mem_used = non_negative( raw_memory.used_bytes )
    const mem_pct = percent_value( raw_memory.percent )
    const memory = non_negative( raw_memory.total_bytes ) > 0 && ( mem_used !== null || mem_pct !== null )
        ? {
            used_bytes: mem_used ?? Math.round( mem_pct / 100 * raw_memory.total_bytes ),
            total_bytes: raw_memory.total_bytes,
            percent: mem_pct ?? percent_value( Math.round( mem_used / raw_memory.total_bytes * 100 ) ),
        }
        : null

    const raw_swap = object( raw.swap )
    const swap_used = non_negative( raw_swap.used_bytes )
    const swap_pct = percent_value( raw_swap.percent )
    const swap = non_negative( raw_swap.total_bytes ) > 0 && ( swap_used !== null || swap_pct !== null )
        ? {
            used_bytes: swap_used ?? Math.round( swap_pct / 100 * raw_swap.total_bytes ),
            total_bytes: raw_swap.total_bytes,
            percent: swap_pct ?? percent_value( Math.round( swap_used / raw_swap.total_bytes * 100 ) ),
        }
        : null

    const raw_disk = object( raw.disk )
    const disk_used = non_negative( raw_disk.used_bytes )
    const disk_free = non_negative( raw_disk.free_bytes )
    const disk_pct = percent_value( raw_disk.percent )
    const disk = non_negative( raw_disk.total_bytes ) > 0 && ( disk_used !== null || disk_free !== null || disk_pct !== null )
        ? ( () => {
            const used = disk_used ?? ( disk_free !== null ? Math.max( 0, raw_disk.total_bytes - disk_free ) : Math.round( disk_pct / 100 * raw_disk.total_bytes ) )
            const free = disk_free ?? Math.max( 0, raw_disk.total_bytes - used )
            return {
                used_bytes: used,
                total_bytes: raw_disk.total_bytes,
                free_bytes: free,
                percent: disk_pct ?? percent_value( Math.round( used / raw_disk.total_bytes * 100 ) ),
                clones_bytes: non_negative( raw_disk.clones_bytes ),
                build_cache_bytes: non_negative( raw_disk.build_cache_bytes ),
            }
        } )()
        : null

    if( !cpu && !memory && !disk ) return null

    return {
        hostname: clean_hostname( raw.hostname ),
        sampled_at: valid_iso( raw.sampled_at ) || valid_iso( raw.published_at ),
        cpu,
        memory,
        swap,
        disk,
    }
}

// ── Reads ───────────────────────────────────────────────────────────

// Host files answer 404 until the dispatcher publishes them: that is "none"
const optional = async ( path, normalize ) => {
    try {
        return normalize( await read_document( path ) )
    } catch ( error ) {
        if( error.status_code === 404 ) return normalize( null )
        throw error
    }
}

export const HOST_FILES = {
    fleet: [ `/api/fleet`, normalize_fleet ],
    asks: [ `/api/asks`, normalize_asks ],
    prefs: [ `/api/prefs`, normalize_prefs ],
    results: [ `/api/results`, normalize_results ],
    artifacts: [ `/api/artifacts`, normalize_artifacts ],
    system: [ `/api/system`, normalize_system ],
    files: [ `/api/files`, normalize_stored_files ],
    launch_queue: [ `/api/launch-queue`, normalize_launch_queue ],
    voice: [ `/api/voice`, normalize_voice ],
}

// Which load of host files each document on screen came from
let host_rounds = 0
const host_landed = {}

const fetch_host_files = async names => {
    const round = ++host_rounds
    const known = names.filter( name => HOST_FILES[ name ] )
    const values = await Promise.all( known.map( name => optional( ...HOST_FILES[ name ] ) ) )
    return { round, files: known.map( ( name, index ) => [ name, values[ index ] ] ) }
}

// Two changes in a row: the first, slower answer must not land over the newer one.
// Called right before the documents go on screen, never while something is still loading
const land_host_files = ( { round, files } ) => {
    const current = files.filter( ( [ name ] ) => !( host_landed[ name ] > round ) )
    current.forEach( ( [ name ] ) => host_landed[ name ] = round )
    return Object.fromEntries( current )
}

/**
 * Fetch some host files in parallel.
 * @param {string[]} names - Keys of HOST_FILES
 * @returns {Promise<Object>} `{ name: normalized }`, without what a newer load already brought
 */
export const load_host_files = async names => land_host_files( await fetch_host_files( names ) )

/**
 * Host files the server says are not there (any more): their empty selves, nothing to fetch.
 * @param {string[]} names - Keys of HOST_FILES
 */
export const empty_host_files = names => land_host_files( { round: ++host_rounds, files: names.filter( name => HOST_FILES[ name ] ).map( name => [ name, HOST_FILES[ name ][ 1 ]( null ) ] ) } )

/** What fills the disk; null before the first measurement, on older hosts and for colleagues. */
export const load_disk_map = () => optional( `/api/disk-map`, normalize_disk_map )

/** Babysit's bundled prompts for Settings › Prompts; null on older hosts and for colleagues. */
export const load_prompts = () => optional( `/api/prompts`, normalize_prompts )

/** Usage statistics, or null while the host has not published them. Big and slow-moving, so never part of the snapshot. */
export const load_usage_stats = () => optional( `/api/usage-stats`, normalize_usage_stats )

/** The newest threads and whose they are; null on hosts that don't publish them (before 2.66). */
export const load_recent_threads = () => optional( `/api/recent-threads`, normalize_recent )

/** Every top-level resource in one parallel round, the polling fallback for SSE. */
export const load_snapshot = async () => {
    const [ status, host ] = await Promise.all( [ read_document( `/api/status` ).then( normalize_status ), fetch_host_files( Object.keys( HOST_FILES ) ) ] )
    return { status, ...land_host_files( host ) }
}

const thread_path = thread_id => `/api/threads/${ encodeURIComponent( thread_id ) }`

/** This browser's own copy of a thread, or null: something to read while load_thread asks the server. */
export const held_thread = async thread_id => {
    const held = await held_document( thread_path( thread_id ) )
    return held && normalize_thread( held )
}

/** Drop this browser's copy. */
export const forget_thread = thread_id => forget_document( thread_path( thread_id ) )

/**
 * Fetch a thread: its newest entries (`partial` when there are more), or all of it.
 * @param {string} thread_id - Thread
 * @param {Object} [options]
 * @param {Function} [options.whole] - Whether someone wants the older entries too
 * @param {number} [options.since] - Last read (epoch ms): everything newer comes along
 */
export const load_thread = async ( thread_id, { whole = () => false, since = null } = {} ) => normalize_thread( await read_document( thread_path( thread_id ), held => {
    if( whole() ) return ``
    return `?${ new URLSearchParams( { newest: ``, ...since && { since }, ...held?.entries?.[ 0 ]?.id && { from: held.entries[ 0 ].id } } ) }`
} ) )

/** Full session detail: queue items, plan, last reply, terminal, pending sends. */
export const load_session = async session_id => {
    const { session, pending } = await read_document( `/api/sessions/${ encodeURIComponent( session_id ) }` )
    return { session: normalize_session( session ), pending: list( pending ) }
}

/**
 * Wait for the monitor's verdict on one request: the session detail lists
 * each recent request with its status, and the monitor publishes its own results. `submit` only means the request was filed.
 * @param {string} session_id - Session
 * @param {string} request_id - Request to watch
 * @param {Object} [options] - `{ timeout_ms, every_ms }`
 * @returns {Promise<{ status: string, message?: string }>} `unknown` on timeout
 */
export const await_request = async ( session_id, request_id, { timeout_ms = 20_000, every_ms = 700 } = {} ) => {
    const deadline = Date.now() + timeout_ms
    while( Date.now() < deadline ) {
        try {
            const { session, pending } = await load_session( session_id )
            // The server's own list, then the monitor's (it survives a web server restart)
            const hit = [ ...pending, ...session.results ].find( entry => entry.request_id === request_id && ![ `pending`, `claimed` ].includes( entry.status ) )
            if( hit ) return hit
        } catch { /* A blip: keep asking until the deadline */ }
        await new Promise( resolve => setTimeout( resolve, every_ms ) )
    }
    return { status: `unknown` }
}

// ── Writes ──────────────────────────────────────────────────────────
// Each write is a plain `{ path, body }` operation so the offline outbox can
// persist it and replay it later with the same request_id.

const post = ( path, body ) => ( { path, body: { ...body, request_id: body.request_id || new_request_id() } } )

/** Dispatcher request: launch, close, resume, rename, prefs, ask, … */
export const host_op = ( kind, fields ) => post( `/api/host`, { protocol: 1, kind, ...fields } )

/** Lifecycle identity every launch-fenced host kind needs. */
export const launch_ref = session => ( { babysit_id: session.babysit_id, epoch: session.epoch } )

export const message_op = ( session, text, attachments ) => post( `/api/sessions/${ session.session_id }/messages`, attachments?.length ? { text, attachments } : { text } )

export const queue_op = ( session, body ) => post( `/api/sessions/${ session.session_id }/queue`, body )

export const keys_op = ( session, keys, expect ) => post( `/api/sessions/${ session.session_id }/keys`, expect ? { keys, expect } : { keys } )

export const action_op = ( session, action ) => post( `/api/sessions/${ session.session_id }/actions`, { action } )

// The server caps a request body at 17 KB: keep the newest turns that fit in ~12 KB.
// Bytes, not characters: CJK and emoji take up to four bytes each in the JSON body
const CONTEXT_BUDGET = 12_000
const utf8 = new TextEncoder()
const fit_context = context => {
    const kept = []
    let used = 0
    for( const { role, text: said } of [ ...context ].reverse().slice( 0, 8 ) ) {
        const room = CONTEXT_BUDGET - used
        if( room < 200 ) break
        let clipped = said.slice( 0, 8_000 )
        while( utf8.encode( clipped ).length > room ) clipped = clipped.slice( 0, Math.floor( clipped.length * 0.8 ) )
        kept.unshift( { role, text: clipped } )
        used += utf8.encode( clipped ).length
    }
    return kept
}

/**
 * Side chat request to the session's workhorse model, never typed into the
 * pane. No question = a plain status report (sections); any question = an answer.
 * @param {Object} session - Normalized session
 * @param {Object} [fields] - `{ question?, context?: [{ role, text }] }`
 */
export const report_op = ( session, { question, context } = {} ) => post( `/api/sessions/${ session.session_id }/report`, {
    ...question ? { question: question.slice( 0, 2_000 ) } : {},
    ...context?.length ? { context: fit_context( context ) } : {},
} )


/**
 * Wait for the monitor's report on one request: it publishes the latest
 * report on the session state and bumps its revision.
 * @param {string} session_id - Session
 * @param {string} request_id - Report request to watch
 * @param {Object} [options] - `{ timeout_ms, every_ms, signal }`
 * @returns {Promise<Object>} The settled report; `{ status: 'failed' }` on timeout or abort
 */
export const await_report = async ( session_id, request_id, { timeout_ms = 120_000, every_ms = 1_000, signal } = {} ) => {
    const deadline = Date.now() + timeout_ms
    while( Date.now() < deadline && !signal?.aborted ) {
        try {
            const { session, pending } = await load_session( session_id )
            const { report } = session
            if( report?.request_id === request_id && report.status !== `pending` ) return report
            // Refused before it started (another tab's report is running): say so now
            const refused = [ ...pending, ...session.results ].find( entry => entry.request_id === request_id && [ `rejected`, `failed` ].includes( entry.status ) )
            if( refused ) return { request_id, status: `failed`, error: refused.message || `The monitor refused the report` }
        } catch { /* A blip: keep asking until the deadline */ }
        await new Promise( resolve => setTimeout( resolve, every_ms ) )
    }
    return { request_id, status: `failed`, error: signal?.aborted ? `Cancelled` : `No report after ${ Math.round( timeout_ms / 1_000 ) } s` }
}

/** Run a write operation now (the outbox wraps this with retries). */
export const send_op = ( { path, body } ) => api( path, { body: JSON.stringify( body ), method: `POST` } )

// Hashing reads the whole file into memory: past this, uploading again is the safer choice
const MAX_HASH_BYTES = 256 * 1_024 ** 2

/**
 * A stored copy of this exact file, so it need not be uploaded again. Only
 * hashed when a stored file has the same size; never fails, it just finds nothing.
 * @param {File} file - Picked file
 * @param {Object[]} stored - From normalize_stored_files
 * @returns {Promise<Object|null>} The stored file
 */
export const find_stored = async ( file, stored ) => {
    const same_size = stored.filter( ( { size } ) => size === file.size )
    // crypto.subtle only exists on https and localhost
    if( !same_size.length || file.size > MAX_HASH_BYTES || !globalThis.crypto?.subtle ) return null
    try {
        const digest = await crypto.subtle.digest( `SHA-256`, await file.arrayBuffer() )
        const sha256 = [ ...new Uint8Array( digest ) ].map( byte => byte.toString( 16 ).padStart( 2, `0` ) ).join( `` )
        return same_size.find( candidate => candidate.sha256 === sha256 ) || null
    } catch {
        return null
    }
}

/**
 * Upload one file to the attachment spool.
 * @param {File} file - Any file within the host's size limit
 * @param {AbortSignal} [signal] - Cancels the upload
 * @returns {Promise<string>} Attachment id to send with a message
 */
export const upload_file = async ( file, signal ) => {
    const response = await fetch( `/api/uploads`, { body: file, credentials: `same-origin`, headers: { 'Content-Type': file.type || `application/octet-stream` }, method: `POST`, signal } )
    const body = await response.json().catch( () => ( {} ) )
    // A reverse proxy with a lower limit answers 413 itself, without our message
    if( !response.ok ) throw Object.assign( new Error( body.error || ( response.status === 413 ? `Your proxy refuses files this large` : `Upload failed` ) ), { status_code: response.status } )
    return body.id
}

/** Free an upload that won't be sent after all. Best effort: the server expires it within the hour anyway. */
export const discard_upload = id => api( `/api/uploads/${ id }/discard`, { method: `POST` } ).catch( () => {} )

// ── Capabilities ────────────────────────────────────────────────────

/**
 * Whether the session's monitor accepts a request kind. Old monitors publish
 * no capabilities: only plain text and their published actions work there.
 * @param {Object} session - Normalized session
 * @param {string} kind - `queue`, `keys`, `attachments`, …
 */
export const can = ( session, kind ) => {
    if( !session?.live ) return kind === `queue`
    if( kind === `text` ) return true
    if( !session.capabilities ) return false
    return session.capabilities.includes( kind )
}

export const can_act = ( session, action ) => session?.live && session.actions.includes( action )
