/**
 * Derived views of the snapshot: thread rows, Needs-you ranking, sorting,
 * grouping and fork nesting. Pure functions plus one memoized selector.
 */
import { queued_title } from './launch_when.js'
import { apply_overrides, select_prefs, use_store } from './store.js'
import { normalize_session } from './data.js'
import { repo_hues } from './repos.js'
import { repo_label } from './sections.js'
import { compile_query, live_facts } from './query.js'
import { snooze_state } from './snooze.js'
import { owner_label, owner_of, visible_to } from './users.js'
import { old_version_of } from './versions.js'

// ── Vocabulary ──────────────────────────────────────────────────────

/** Needs-you reasons in rank order: snooze ended > question > ask > stuck > auth/limit > finished > queue dry. */
export const NEEDS = [ `woke`, `question`, `ask`, `stuck`, `auth`, `done`, `dry`, `turn` ]

export const NEEDS_LABELS = { woke: `Snooze ended`, question: `Waiting on your answer`, ask: `Asks you`, stuck: `Stuck`, auth: `Logged out or limit`, done: `Finished`, dry: `Queue ran dry`, turn: `Turn ended` }

// ── Per-session derivations ─────────────────────────────────────────

/**
 * A loop: the monitor's `loop` verdict (idle rule or repeat item). Monitors
 * before 2.18.2 publish none; the `loop` launch modifier stands in. Mirrors
 * `is_loop` in web/server/views.js.
 */
export const is_loop = session => typeof session?.loop === `boolean`
    ? session.loop
    : Boolean( session?.modifiers?.includes( `loop` ) )

// Needs a loop always escalates; finished turns and a dry queue are its routine
const LOOP_ESCALATES = [ `ask`, `stuck`, `auth` ]

/**
 * Whether a need reaches Needs you under the view toggles. Mirrors
 * `escalates` in web/server/views.js (the web image builds src/ alone, so
 * the client cannot import it): running loops escalate only ask/stuck/auth unless
 * `include_loops`. Parked (inactive) threads escalate like any other;
 * `include_quiet` outlived the Quiet drawer and is ignored.
 * @param {Object} session - Normalized session
 * @param {string|null} need - Need kind
 * @param {Object} [view] - Prefs view
 */
export const escalates = ( session, need, view = {} ) => {
    if( !need ) return false
    // A paused loop won't run again by itself: its needs escalate like any thread's
    if( is_loop( session ) && !session.queue?.paused && !view.include_loops ) return LOOP_ESCALATES.includes( need )
    return true
}

// The monitor's verdict, or one derived for servers that do not publish `needs`
const raw_need = ( session, asks ) => {
    if( session.needs ) return session.needs === `limit` ? `auth` : session.needs
    if( session.question ) return `question`
    if( asks.some( ask => ask.status === `open` && ask.thread_id === session.thread_id ) ) return `ask`
    if( session.status === `stuck` ) return `stuck`
    if( [ `auth`, `limit` ].includes( session.blocked ) ) return `auth`
    if( session.activity === `idle` && session.unread && !session.status ) return `done`
    return null
}

/**
 * Why a session needs the person, or null. Prefers the server's verdict and
 * derives one for servers that do not publish `needs` yet. Loops pass the
 * view toggles.
 * @param {Object} session - Normalized session
 * @param {Object[]} asks - Open asks
 * @param {Object} [view] - Prefs view (`include_loops`)
 */
export const needs_of = ( session, asks = [], view = {} ) => {
    const need = raw_need( session, asks )
    return escalates( session, need, view ) ? need : null
}

// A loop's routine (unread turns, a dry queue): never shown on its glyph
const LOOP_ROUTINE = [ `done`, `turn`, `dry` ]

/**
 * The one state a glyph shows: a needs reason outranks host status, then
 * observed activity. Loops show the same states (a question the Needs-you
 * toggles hide included) minus their routine; a loop at rest shows the loop glyph.
 */
export const glyph_state = row => {

    const { session } = row
    if( row.pending ) return `starting`

    const loop = is_loop( session )
    // Loops show any need, escalated or not, except their routine.
    // A snoozed row keeps its real need on the glyph (`held`), shown muted
    const loop_need = row.needs || row.held || row.raw_need
    const need = loop ? LOOP_ROUTINE.includes( loop_need ) ? null : loop_need : row.needs || row.held
    if( need || session?.status ) return need || session.status

    if( !loop ) return session?.activity || `closed`
    return [ `running`, `waiting` ].includes( session.activity ) ? session.activity : `loop`

}

/** Board column for a row; snoozed threads rest in Idle whatever they are doing. */
export const column_of = row => row.snoozed ? `idle` : row.needs ? `needs` : row.session?.activity === `running` ? `running` : row.session?.activity === `waiting` ? `waiting` : `idle`

// `directory` is the host's last two path levels; `workspace` is only a hash
export const repo_name = session => repo_label( session.directory, session.workspace_kind )

/**
 * One name per thread. Launches get a slug (`thread-view-phone`); the agent
 * writes a human title. The title stands in for a slug-shaped name (lowercase
 * words joined by - or _), so a name you typed yourself ("Payments", "payments")
 * always wins. There is no "user-set" flag on the host, hence the shape test.
 * @param {string} name - Thread name
 * @param {string} [title] - The agent's human title
 * @returns {string}
 */
export const display_name = ( name, title ) => title && /^[a-z0-9]+(?:[-_][a-z0-9]+)+$/.test( name || `` ) ? title : name

// ── Rows ────────────────────────────────────────────────────────────

/**
 * One row per live thread, enriched with prefs (pins, labels, notify).
 * @param {Object[]} sessions - Normalized sessions (overrides applied)
 * @param {Object} prefs - Effective prefs
 * @param {Object[]} asks - All asks
 */
export const build_rows = ( sessions, prefs, asks, server_needs = null, now = Date.now() ) => sessions.map( session => {
    // The server ranks and honours notify levels; derive only for older servers.
    // Toggles re-apply locally so switching one off shows before the host echoes it.
    const server_need = server_needs && server_needs.get( session.session_id )
    // The server's `woke` hides the need under it: once cleared here, derive that need locally
    // until the next status snapshot, so a pending question never drops out of Needs you
    // The same goes for a snoozed thread, which the server leaves out of `needs` altogether
    const snooze = snooze_state( prefs, session.thread_id, now )
    const derived = !server_needs || server_need === `woke` || snooze ? needs_of( session, asks, prefs.view )
        : escalates( session, server_need, prefs.view ) ? server_need : null
    // Snooze applies locally too, so a snooze shows at once and wakes on time between snapshots.
    // The server badge reads the server's clock, this list the device's: a skewed device can
    // differ by its skew around the wake moment, which is fine
    const needs = snooze === `snoozed` ? null : snooze === `woke` ? `woke` : derived
    return {
        // Unfiltered by the Needs-you toggles: a loop's glyph still shows its question.
        // With a ranking server, asks are its call; the monitor's own facts still count
        // A server `woke` is not a need of the thread: once cleared here it must not linger on a loop's glyph
        raw_need: server_needs ? server_need && server_need !== `woke` ? server_need : raw_need( session, [] ) : raw_need( session, asks ),
        key: session.thread_id,
        thread_id: session.thread_id,
        session,
        name: session.name,
        title: display_name( session.name, session.title ),
        repo_key: session.repo_key,
        repo: repo_name( session ),
        needs,
        notify: prefs.notify[ session.thread_id ] || `needs`,
        // Snoozed: when it wakes (ms), or `kept` in Idle with no end (a string: row_signature is JSON, which has no Infinity); null when not snoozed or already woken
        snoozed: snooze === `snoozed` ? prefs.snooze[ session.thread_id ].until ?? `kept` : null,
        // What it would need without the snooze: shown muted while snoozed, in the tooltip once woken
        held: snooze ? derived : null,
        pinned: prefs.pins.includes( session.thread_id ),
        labels: prefs.labels[ session.thread_id ] || [],
        recent_at: session.last_activity_at || ( session.last_opened || 0 ) * 1_000,
        open_asks: asks.filter( ask => ask.status === `open` && ask.thread_id === session.thread_id ),
        // Runs an older Babysit than the host: `{ runs, host }`, filled in where the host's version is known
        old_version: null,
        // Parked = idle a day or shelved: shown in place, muted (the Quiet drawer is gone)
        inactive: Boolean( session.parked ),
        // Note to self: host prefs only, never sent to the agent
        note: prefs.notes?.[ session.thread_id ]?.text || ``,
    }
} )

const rank = row => NEEDS.indexOf( row.needs )

// A need derived here (just unsnoozed) isn't in the server's order yet: after it, not above it
const server_place = ( order, row ) => {
    const place = order.indexOf( row.session.session_id )
    return place < 0 ? order.length : place
}

const woke_first = ( first, second ) => Number( second.needs === `woke` ) - Number( first.needs === `woke` )

/**
 * Rows that need the person, ranked; muted threads stay out (a woken snooze
 * comes back anyway: it is a reminder you set). With the server's ranked list
 * the server's order wins, behind woken snoozes.
 */
export const rank_needs = ( rows, order = null ) => rows
    .filter( row => row.needs && ( row.notify !== `mute` || row.needs === `woke` ) )
    .sort( ( first, second ) => woke_first( first, second ) || ( order
        ? server_place( order, first ) - server_place( order, second ) || rank( first ) - rank( second ) || second.recent_at - first.recent_at
        : rank( first ) - rank( second ) || second.recent_at - first.recent_at ) )

const STATE_ORDER = [ `needs`, `running`, `waiting`, `idle` ]

/**
 * The part of a row's sort place that recency never overrides: pins first,
 * then (State sort) the column. Calm ordering settles recency inside a tier.
 * @param {string} sort - `recent` or `state`
 * @returns {Function} Row → number, lower first
 */
export const row_tier = sort => row => ( row.pinned ? 0 : 10 ) + ( sort === `state` ? STATE_ORDER.indexOf( column_of( row ) ) : 0 )

/**
 * Sort rows: pins first, then Recent (activity time) or State (column order).
 * @param {Object[]} rows - Thread rows
 * @param {string} sort - `recent` or `state`
 */
export const sort_rows = ( rows, sort ) => [ ...rows ].sort( ( first, second ) => {
    if( first.pinned !== second.pinned ) return first.pinned ? -1 : 1
    if( sort === `state` ) {
        const by_state = STATE_ORDER.indexOf( column_of( first ) ) - STATE_ORDER.indexOf( column_of( second ) )
        if( by_state ) return by_state
    }
    return second.recent_at - first.recent_at || first.name.localeCompare( second.name )
} )

const NESTED_ROW_CACHE = new WeakMap()

const row_with_depth = ( row, depth ) => {
    if( row.depth === depth ) return row
    let by_depth = NESTED_ROW_CACHE.get( row )
    if( !by_depth ) {
        by_depth = new Map()
        NESTED_ROW_CACHE.set( row, by_depth )
    }
    let wrapped = by_depth.get( depth )
    if( !wrapped ) {
        wrapped = { ...row, depth }
        by_depth.set( depth, wrapped )
    }
    return wrapped
}

/**
 * Nest forks under their parent when the parent is in the same list.
 * Returns a flat list with a `depth` per row, parents before children.
 * Preserves row object identity per `(row, depth)` so React.memo(ThreadRow) holds.
 */
export const nest_forks = rows => {
    const ids = new Set( rows.map( row => row.thread_id ) )
    const children = new Map()
    rows.forEach( row => {
        const parent = row.session?.forked_from
        if( parent && ids.has( parent ) && parent !== row.thread_id ) children.set( parent, [ ...children.get( parent ) || [], row ] )
    } )
    const nested = new Set( [ ...children.values() ].flat().map( row => row.thread_id ) )
    const walk = ( row, depth ) => [ row_with_depth( row, depth ), ...( children.get( row.thread_id ) || [] ).flatMap( child => walk( child, depth + 1 ) ) ]
    return rows.filter( row => !nested.has( row.thread_id ) ).flatMap( row => walk( row, 0 ) )
}

// ── Thread groups ───────────────────────────────────────────────────

/** A row's thread group id (one prompt launched in several agents), or null. */
export const group_of = row => row?.session?.group || null

/**
 * Cluster thread-group members at the place of the first one: each item is
 * a row, or `{ key, group, rows }` when two or more members share the list.
 * A lone member (its siblings closed or elsewhere) stays a plain row.
 * @param {Object[]} rows - Ordered rows
 * @returns {Object[]} Rows and group items, in order
 */
export const cluster_groups = rows => {
    const members = new Map()
    rows.forEach( row => {
        const id = group_of( row )
        if( !id ) return
        if( !members.has( id ) ) members.set( id, [] )
        members.get( id ).push( row )
    } )
    const placed = new Set()
    return rows.flatMap( row => {
        const id = group_of( row )
        if( !id || members.get( id ).length < 2 ) return [ row ]
        if( placed.has( id ) ) return []
        placed.add( id )
        return [ { key: `group:${ id }`, group: id, rows: members.get( id ) } ]
    } )
}

/**
 * Cards per column, with thread groups as one card: it sits in the column of
 * its most urgent agent (Needs you, then Working, then Idle), at the place of
 * that column's first member, holding every member. A group with one member
 * left on the board is a plain card.
 * @param {Object} columns - Column → rows
 * @param {string[]} order - Columns, most urgent first
 * @returns {Object} Column → items (rows, or `{ key, group, rows }`)
 */
export const board_items = ( columns, order ) => {

    // Every member once, in column order; the first column a group shows up in is its home
    const members = new Map()
    const home = new Map()
    order.forEach( column => columns[ column ].forEach( row => {
        const id = group_of( row )
        if( !id ) return
        if( !home.has( id ) ) home.set( id, column )
        const list = members.get( id ) || []
        if( !list.some( member => member.thread_id === row.thread_id ) ) members.set( id, [ ...list, row ] )
    } ) )
    const grouped = id => id && members.get( id ).length > 1

    return Object.fromEntries( order.map( column => {
        const placed = new Set()
        const items = columns[ column ].flatMap( row => {
            const id = group_of( row )
            if( !grouped( id ) ) return [ row ]
            if( home.get( id ) !== column || placed.has( id ) ) return []
            placed.add( id )
            return [ { key: `group:${ id }`, group: id, rows: members.get( id ) } ]
        } )
        return [ column, items ]
    } ) )

}

/** Items back to rows: what j/k walk and what counts. */
export const flat_items = items => items.flatMap( item => item.group ? item.rows : [ item ] )

/**
 * A group's live members, from every row (the board and menus act on all of them).
 * @param {Object[]} rows - Every live row
 * @param {string} id - Group id
 */
export const group_members = ( rows, id ) => rows.filter( row => group_of( row ) === id )

/**
 * The words a group goes by: its first member's prompt, else its title.
 * @param {Object[]} members - Member rows
 * @param {number} [max] - Longest prompt shown; the board has room for more
 */
export const group_title = ( members, max = 80 ) => {
    // Members title themselves apart and reorder as they work: the shared prompt stays put
    const prompt = members.find( row => row.session?.first_message )?.session.first_message.trim().split( `\n` )[ 0 ]
    if( prompt?.length > max ) return `${ prompt.slice( 0, max - 1 ).trimEnd() }…`
    return prompt || members[ 0 ]?.title || members[ 0 ]?.name || `Group`
}

/**
 * Group rows per repo, keeping each group's internal order; groups ordered by
 * their first row. No Object.groupBy: iOS 16 lacks it.
 */
export const group_rows = rows => {
    const groups = new Map()
    rows.forEach( row => {
        const group = groups.get( row.repo_key ) || { key: row.repo_key, name: row.repo, workspace: row.session.workspace_kind === `workspace`, rows: [] }
        group.rows.push( row )
        groups.set( row.repo_key, group )
    } )
    return [ ...groups.values() ]
}

/**
 * Search over name, title, repo, labels and preview, plus `repo:` `agent:`
 * `label:` `is:` tokens (see modules/query.js): a live-row predicate,
 * compiled once per query.
 */
export const row_matcher = query => {
    const test = compile_query( query )
    return row => test( { ...live_facts( row ), loop: is_loop( row.session ) } )
}

/** One-off `row_matcher` (the palette, small lists). */
export const matches = ( row, query ) => row_matcher( query )( row )

// ── Optimistic launches ─────────────────────────────────────────────

/**
 * Rows for launches still on their way (store.launch): a stand-in session
 * that renders like any live thread, marked `pending` so it never opens and
 * offers no actions. It sorts as just now and sits in the Running column.
 * @param {Object[]} launches - Store entries `{ request_id, at, thread_id, fields, directory, title, repo_key?, forked_from? }`
 * @param {Object} prefs - Effective prefs
 * @param {Object[]} [repos] - The fleet's repos: a folder of repos says so in its name
 * @returns {Object[]} Thread rows
 */
const pending_rows = ( launches, prefs, repos = [] ) => launches.map( entry => {
    const { fields } = entry
    const session = {
        ...normalize_session( {
            session_id: `pending-${ entry.request_id }`,
            thread_id: entry.thread_id || `pending-${ entry.request_id }`,
            name: fields.name || entry.title,
            agent: fields.agent,
            directory: entry.directory,
            // A fork names no repo: the placeholder carries its parent's, and nests under it
            repo_key: fields.repo_key || entry.repo_key,
            workspace_kind: repos.find( repo => repo.key === ( fields.repo_key || entry.repo_key ) )?.kind,
            forked_from: entry.forked_from,
            // A group launch clusters with its siblings while still starting
            group: fields.group,
            // Its prompt too: "Add an agent" on a group still starting reuses it
            ...fields.group && fields.message && { first_message: fields.message },
            activity: `running`,
            loop: Boolean( fields.loop ),
            modifiers: [ `yolo`, `clone`, `loop`, `docker` ].filter( flag => fields[ flag ] ),
            preview: fields.message || ``,
            last_activity_at: new Date( entry.at ).toISOString(),
        } ),
        pending: true,
    }
    return { ...build_rows( [ session ], prefs, [] )[ 0 ], title: fields.name || entry.title, pending: true, needs: null }
} )

// ── Memoized model ──────────────────────────────────────────────────

let memo = { inputs: [], model: null, row_cache: new Map() }

// Strip moving heartbeat timestamp so unchanged rows keep object identity
// across active SSE ticks, letting React.memo(ThreadRow) skip untouched rows.
const row_signature = row => JSON.stringify(
    row.session ? { ...row, session: { ...row.session, updated_at: null } } : row
)

const select_model = state => {

    const inputs = [ state.snapshot, state.prefs_patch, state.overrides, state.launches, state.wake_tick, state.me, state.all_users, state.users ]
    if( memo.model && inputs.every( ( input, index ) => input === memo.inputs[ index ] ) ) return memo.model

    const snapshot = state.snapshot || {}
    const prefs = select_prefs( state )
    const asks = snapshot.asks || []
    const fleet = snapshot.fleet || null
    // Multi-user: the admin's "All users" off keeps only their own threads (colleagues get only theirs from the server)
    const visible = visible_to( state.me, state.all_users )
    // Every live session, unfiltered: the admin console counts colleagues' whatever the toggle says
    const all_sessions = apply_overrides( snapshot.status?.sessions || [], state.overrides )
    const sessions = all_sessions.filter( visible )
    const server_needs = snapshot.status?.needs
    // Optimistic overrides (mark read, shelve) clear a need before the server agrees
    const needs_map = server_needs && new Map( server_needs
        .filter( entry => !( state.overrides[ entry.session_id ]?.until > Date.now() && state.overrides[ entry.session_id ].needs === null ) )
        .map( entry => [ entry.session_id, entry.need ] ) )
    const raw_rows = [
        ...build_rows( sessions, prefs, asks, needs_map ).map( row => ( {
            ...row,
            old_version: old_version_of( row.session, fleet ),
            // The admin's view of a colleague's thread: their name on a pill (null = yours)
            owner_name: owner_label( state.me, owner_of( row.session ), state.users ),
        } ) ),
        // Launches on their way show in place right away (the sheet never navigates)
        ...pending_rows( state.launches || [], prefs, fleet?.repos ),
    ]
    const next_row_cache = new Map()
    const rows = raw_rows.map( row => {
        const sig = row_signature( row )
        const prev = memo.row_cache.get( row.thread_id )
        const stable = prev && prev.sig === sig ? prev.row : row
        next_row_cache.set( row.thread_id, { sig, row: stable } )
        return stable
    } )

    const history = ( fleet?.history || [] ).filter( visible )

    // Named as its threads will be, so it has their color: a folder of repos says so in its name
    const queued_repo = ( { repo, launch } ) => repo ? repo_label( repo.name, fleet?.repos?.find( known => known.key === repo.key )?.kind ) : launch.project || ``
    const queued = ( snapshot.launch_queue || [] ).filter( visible ).map( entry => ( { ...entry, repo_name: queued_repo( entry ), title: queued_title( entry ), owner_name: owner_label( state.me, owner_of( entry ), state.users ) } ) )

    const model = {
        // Who is signed in (null before /api/me), and the colleagues the admin knows
        me: state.me,
        users: state.users,
        prefs,
        asks,
        fleet,
        usage: snapshot.status?.usage || null,
        containers: snapshot.status?.containers || null,
        system: snapshot.system || null,
        results: snapshot.results || [],
        sessions,
        all_sessions,
        rows,
        needs: rank_needs( rows, server_needs && server_needs.map( entry => entry.session_id ) ),
        cost: snapshot.status?.cost || {},
        // Repo name → hue: no two repos on screen share one while the palette lasts, queued launches included
        hues: repo_hues( [ ...rows.map( row => row.repo ), ...queued.map( entry => entry.repo_name ) ] ),
        // Every live thread; parked ones stay in place and render inactive
        active: rows,
        // Loops live in their own sidebar section, out of the repo groups
        loops: rows.filter( row => is_loop( row.session ) ),
        // Board columns: loops only when toggled in
        board: rows.filter( row => prefs.view.include_loops || !is_loop( row.session ) ),
        // Every closed thread (the thread view looks archived ones up here too)
        history,
        // Archived: closed with the clone kept and a wake trigger
        archive: history.filter( thread => thread.archived ),
        // Interrupted sessions the host can bring back (reboot, crash)
        recover: ( fleet?.recover || [] ).filter( visible ),
        // Launches waiting for their moment, and the ones that could not start: those need you
        queued,
        queued_failed: queued.filter( entry => entry.state === `failed` ),
        // Agent-published pages and files (newest first), and the live public links
        artifacts: snapshot.artifacts?.artifacts || [],
        public_links: snapshot.artifacts?.public || [],
    }

    memo = { inputs, model, row_cache: next_row_cache }
    return model

}

/** Everything that needs you, as badges count it: threads, and queued launches that could not start. */
export const needs_count = model => model.needs.length + model.queued_failed.length

/** The derived app model; re-renders when the snapshot, prefs or overrides change. */
export const use_model = () => use_store( select_model )

export { select_model }
