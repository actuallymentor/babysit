import { AGENT_NAMES } from './format.js'
import { until_in, until_label } from './snooze.js'

/**
 * Launch later: the words and shapes of a queued launch. Pure (no store, no
 * DOM), so node tests can import it. The host judges the conditions
 * (src/web_host/launch_when.js); this only says what was picked and what it
 * waits for.
 *
 * A draft is what the panel edits:
 *   { kind: `threads`, all, everywhere, thread_ids, entry_ids }
 *   { kind: `pulls`, all, numbers }
 *   { kind: `at`, read, field }   read = ( now ) => epoch ms|null, field = what was typed; both from WhenField
 */

const MAX_NAMED = 24
const clip = text => text.length > MAX_NAMED ? `${ text.slice( 0, MAX_NAMED - 1 ).trimEnd() }…` : text

/** A fresh pick: every thread of the repo, every pull request, no time yet. */
export const draft_when = kind => ( {
    threads: { kind, all: true, everywhere: false, thread_ids: [], entry_ids: [] },
    pulls: { kind, all: true, numbers: [] },
    at: { kind, read: () => null },
} )[ kind ]

/** The draft behind a stored condition, for Edit. */
export const draft_of = when => {
    if( when.kind === `all_closed` ) return { ...draft_when( `threads` ), everywhere: when.scope === `everywhere` }
    if( when.kind === `threads` ) return { ...draft_when( `threads` ), all: false, thread_ids: when.thread_ids || [], entry_ids: when.entry_ids || [] }
    if( when.kind === `pulls` ) return { ...draft_when( `pulls` ), all: !when.numbers, numbers: when.numbers || [] }
    const at = Date.parse( when.at )
    return { kind: `at`, field: { picking: true, picked: at }, read: now => at > now ? at : null }
}

/**
 * What the host stores, or null while the draft is unfinished.
 * @param {Object} draft - Draft
 * @param {number} [now=Date.now()] - Epoch ms: `2h` counts from here
 */
export const when_of = ( draft, now = Date.now() ) => {
    if( draft.kind === `threads` ) {
        if( draft.all ) return { kind: `all_closed`, scope: draft.everywhere ? `everywhere` : `repo` }
        const { thread_ids, entry_ids } = draft
        if( !thread_ids.length && !entry_ids.length ) return null
        return { kind: `threads`, ...thread_ids.length && { thread_ids }, ...entry_ids.length && { entry_ids } }
    }
    if( draft.kind === `pulls` ) return draft.all ? { kind: `pulls`, numbers: null } : draft.numbers.length ? { kind: `pulls`, numbers: draft.numbers } : null
    const at = draft.read( now )
    return at ? { kind: `at`, at: new Date( at ).toISOString() } : null
}

/** Start now, through the queue (an edit): any time that is past on every clock. */
export const RIGHT_AWAY = { kind: `at`, at: new Date( 0 ).toISOString() }

/** What is still missing from a draft, in the footer's words. */
export const missing_from = draft => ( { threads: `Pick a thread to wait for`, pulls: `Pick a pull request to wait for`, at: `Pick a time` } )[ draft.kind ]

/**
 * The queued launch as it is now, for a Save from a sheet that opened earlier:
 * a queued thread it waited for has started since, so its id became thread ids.
 * That is the queue moving on, not somebody's edit. Anything else changed: null.
 * @param {Object} opened - The entry when the sheet opened
 * @param {Object} [live] - The entry now
 * @returns {Object|null}
 */
export const moved_on = ( opened, live ) => {
    const content = ( { state, launch, agents } ) => JSON.stringify( [ state, launch, agents ] )
    if( !live || content( live ) !== content( opened ) ) return null
    if( JSON.stringify( live.when ) === JSON.stringify( opened.when ) ) return live
    const left = live.when.entry_ids || []
    const was = opened.when.entry_ids || []
    const threads = live.when.thread_ids || []
    // Fewer entries without a new thread is somebody unticking one
    const swapped = live.when.kind === opened.when.kind && left.length < was.length && threads.length > ( opened.when.thread_ids || [] ).length && left.every( id => was.includes( id ) ) && ( opened.when.thread_ids || [] ).every( id => threads.includes( id ) )
    return swapped ? live : null
}

/** Tick or untick one value of a list. */
export const toggled = ( list, value ) => list.includes( value ) ? list.filter( item => item !== value ) : [ ...list, value ]

/**
 * A condition as a chip says it: `After Billing`, `After 2 threads`, `When all closed`, `After #94`, `Fri 14:00`.
 * @param {Object} when - Stored condition
 * @param {Object} [context]
 * @param {Function} [context.name_of] - ( `thread`|`entry`, id ) => name|null
 * @param {number} [context.now]
 * @returns {string}
 */
export const when_label = ( when, { name_of = () => null, now = Date.now() } = {} ) => {
    if( when.kind === `all_closed` ) return when.scope === `everywhere` ? `When all closed in every repo` : `When all closed`
    if( when.kind === `at` ) return when.at === RIGHT_AWAY.at ? `Right away` : until_label( Date.parse( when.at ), now )
    if( when.kind === `pulls` ) {
        if( !when.numbers ) return `When no PRs are open`
        return when.numbers.length < 3 ? `After ${ when.numbers.map( number => `#${ number }` ).join( `, ` ) }` : `After ${ when.numbers.length } PRs`
    }
    const picked = [ ...( when.thread_ids || [] ).map( id => [ `thread`, id ] ), ...( when.entry_ids || [] ).map( id => [ `entry`, id ] ) ]
    // What it waited for was removed; the line under it says so
    if( !picked.length ) return `Nothing to wait for`
    const name = picked.length === 1 && name_of( ...picked[ 0 ] )
    return name ? `After ${ clip( name ) }` : `After ${ picked.length } ${ picked.length === 1 ? `thread` : `threads` }`
}

const agent_words = agents => agents.length > 1 ? `${ agents.length } agents` : AGENT_NAMES[ agents[ 0 ]?.agent ] || agents[ 0 ]?.agent || `thread`

/** A queued launch's title: its name, else its first words. */
export const queued_title = ( { launch, agents } ) => launch.name
    || String( launch.message || `` ).trim().split( `\n` )[ 0 ].slice( 0, 80 )
    || `New ${ agent_words( agents ) } thread`

// Threads that count as open although nobody sees them run: what settles each
const STATE_WORDS = {
    crashed: `crashed; recover or dismiss it`,
    restarting: `did not come back from a restart; resume or dismiss it`,
}

/**
 * The one line under a queued launch: what holds it right now.
 * @param {Object} entry - Normalized entry
 * @param {Object} [context] - `{ name_of, now }`, as for when_label
 * @returns {string}
 */
export const waiting_line = ( entry, { name_of = () => null, now = Date.now() } = {} ) => {
    if( entry.state === `failed` ) return entry.error || `It did not start`
    if( entry.state === `launching` ) return `Starting…`
    if( entry.note ) return entry.note
    const [ first ] = entry.waiting_on
    if( !first ) return `Starting soon`
    if( first.kind === `at` ) return `Starts ${ until_in( Date.parse( first.at ), now ) }`
    // One that needs a hand says so first: nothing else will move the line
    const stuck = entry.waiting_on.find( blocker => STATE_WORDS[ blocker.state ] )
    const said = blocker => blocker.kind === `pull` ? `#${ blocker.number } ${ blocker.title }`
        : name_of( blocker.kind, blocker.thread_id || blocker.id ) || blocker.name || ( blocker.kind === `entry` ? `a queued thread` : `a thread` )
    if( stuck ) return `${ said( stuck ) } ${ STATE_WORDS[ stuck.state ] }`
    const more = entry.waiting_count - 1
    return `Waiting for ${ said( first ) }${ more > 0 ? ` and ${ more } more` : `` }`
}
