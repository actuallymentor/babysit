import { spawn } from 'child_process'
import { existsSync, mkdirSync, rmSync } from 'fs'
import { readdir, readFile } from 'fs/promises'
import { dirname, join } from 'path'

import { session_original_workspace } from '../sessions/store.js'
import { thread_id_of } from '../threads/identity.js'
import { ADMIN_ID, owner_of } from '../users/store.js'
import { CLONES_DIR } from '../utils/paths.js'
import { PRICES, PRICES_AT } from './prices.js'
import { USAGE_READER } from './reader.js'

/**
 * Usage statistics: written tokens per hour, model, repo and person, from the
 * transcript archive. The python reader keeps the index; this side tells it
 * which session belongs to which thread and names what comes back. A person's
 * usage is that of the threads they own (see src/users/store.js).
 *
 * Anything no thread claims stays "unlinked" (index -1), never spread over
 * the others: nested runs from before their launches were noted, mostly.
 */

const HOUR_MS = 60 * 60_000
export const KEEP_DAYS = 90

// A first pass over a big archive takes a minute or so; it goes on next time
const PASS_SECONDS = 120
const PASS_TIMEOUT_MS = 5 * 60_000

// The web server refuses documents over 2 MiB
const MAX_DOCUMENT_BYTES = 1_500_000
const OTHER = `Other`

const seconds_of = iso => Math.floor( Date.parse( iso ) / 1_000 )

// Colleagues' volumes end in their id (state_volume in src/docker/run.js)
const volume_owner = place => place.match( /^volumes\/.*-(u_[a-f0-9]{12})$/ )?.[1] || null

// Archive entries from before 2.60 name a clone's own folder, which is no repo
const repo_path = workspace => workspace && !workspace.startsWith( `${ CLONES_DIR }/` ) ? workspace : null

/**
 * Every launch the archive or the session store knows.
 * @param {string} archive - Archive root
 * @param {Object[]} sessions - Stored session records
 * @returns {Promise<Object[]>} `{ babysit_id, agent, thread_id, owner, started_at, workspace, natives, control_id, transcripts }`
 */
export const known_launches = async ( archive, sessions ) => {

    const stored = new Map( sessions.map( session => [ session.babysit_id, session ] ) )
    const directory = join( archive, `sessions` )
    const names = existsSync( directory ) ? ( await readdir( directory ) ).filter( name => name.endsWith( `.json` ) ) : []
    const entries = []
    // One at a time: the dispatcher keeps answering in between
    for( const name of names ) {
        try {
            const entry = JSON.parse( await readFile( join( directory, name ), `utf8` ) )
            if( entry?.babysit_id ) entries.push( entry )
        } catch {
            // Half-written or gone: the next pass has it
        }
    }

    // A launch not archived yet can already have replies in a shared volume
    const archived = new Set( entries.map( ( { babysit_id } ) => babysit_id ) )
    const waiting = sessions.filter( ( { babysit_id } ) => !archived.has( babysit_id ) ).map( ( { babysit_id, agent } ) => ( { babysit_id, agent } ) )

    const launches = [ ...entries, ...waiting ].map( entry => {
        // The live record wins; the archive entry outlives a pruned one
        const session = stored.get( entry.babysit_id )
        return {
            babysit_id: entry.babysit_id,
            agent: entry.agent,
            thread_id: session ? thread_id_of( session, id => stored.get( id ) || null ) : entry.thread_id || entry.babysit_id,
            // Entries from before 2.66 carry no owner; a colleague's volume does
            owner: session || entry.owner ? owner_of( session || entry ) : ( entry.transcripts || [] ).map( volume_owner ).find( Boolean ) || ADMIN_ID,
            started_at: session?.started_at || entry.started_at || null,
            workspace: session && session_original_workspace( session ) || entry.original_workspace || repo_path( entry.workspace ),
            natives: [ entry.agent_session_id, session?.agent_session_id ].filter( Boolean ),
            control_id: session?.control_id || entry.control_id || null,
            transcripts: entry.transcripts || [],
        }
    } )
    // Oldest first, whatever order the folder lists them in
    return launches.sort( ( a, b ) => String( a.started_at ).localeCompare( String( b.started_at ) ) )

}

/**
 * What the reader needs to know about the launches. Pure.
 * @param {Object[]} launches - From known_launches
 * @returns {{ places: Array[], threads: Object, started: Object }}
 */
export const reader_job = launches => {

    const places = new Map()
    const threads = {}
    const started = {}

    for( const { babysit_id, agent, thread_id, started_at, natives, control_id, transcripts, owner } of launches ) {
        // sandbox/<id>/… and host/<id>/… belong to one launch, volumes/… are shared
        for( const place of transcripts ) places.set( place, [ agent, place, place.startsWith( `volumes/` ) ? null : babysit_id, place.startsWith( `volumes/` ) ? volume_owner( place ) || ADMIN_ID : owner ] )
        const keys = [ `babysit:${ babysit_id }`, ...control_id ? [ `launch:${ control_id }` ] : [], ...natives.map( native => `${ agent }:${ native }` ) ]
        for( const key of keys ) {
            // A resumed conversation has several launches: the first one counts
            threads[ key ] ??= thread_id
            const second = seconds_of( started_at )
            if( second && !( started[ key ] <= second ) ) started[ key ] = second
        }
    }

    return { places: [ ...places.values() ], threads, started }

}

/**
 * Run the reader at low priority.
 * @param {Object} job - See USAGE_READER
 * @param {Object} [options] - `{ signal }` to stop it, `{ spawn_fn, timeout_ms }` seams
 * @returns {Promise<{ rows: Array[], complete: boolean, errors: string[] }>}
 */
export const run_reader = ( job, { signal, spawn_fn = spawn, timeout_ms = PASS_TIMEOUT_MS } = {} ) => new Promise( ( resolve, reject ) => {

    mkdirSync( dirname( job.index ), { recursive: true, mode: 0o700 } )
    // Conversation databases are copied before reading: a killed pass leaves its copy for the next to clear
    const copies = `${ job.index }-copies`
    rmSync( copies, { recursive: true, force: true } )
    mkdirSync( copies, { mode: 0o700 } )
    const child = spawn_fn( `nice`, [ `-n`, `15`, `python3`, `-I`, `-c`, USAGE_READER ], { stdio: [ `pipe`, `pipe`, `pipe` ], signal, env: { ...process.env, TMPDIR: copies } } )
    const timer = setTimeout( () => child.kill( `SIGKILL` ), timeout_ms )
    const output = []
    let problem = ``

    child.stdout.on( `data`, chunk => output.push( chunk ) )
    child.stderr.on( `data`, chunk => problem = `${ problem }${ chunk }`.slice( -500 ) )
    child.on( `error`, error => {
        clearTimeout( timer )
        reject( error )
    } )
    child.on( `close`, code => {
        clearTimeout( timer )
        if( code !== 0 ) return reject( new Error( problem.trim().split( `\n` ).at( -1 ) || `Usage reader stopped (${ code })` ) )
        try {
            resolve( JSON.parse( Buffer.concat( output ).toString( `utf8` ) ) )
        } catch ( error ) {
            reject( error )
        }
    } )
    // An early exit closes stdin first; `close` reports it
    child.stdin.on( `error`, () => {} )
    child.stdin.end( JSON.stringify( job ) )

} )

// Folder names, longer where repos share one: `app` and `app` → `work/app`, `home/app`
const repo_labels = paths => {
    // Every ending of a path, shortest first, and how many paths share it
    const endings = path => path.split( `/` ).filter( Boolean ).map( ( _, index, parts ) => parts.slice( -index - 1 ).join( `/` ) )
    const uses = new Map()
    for( const ending of paths.flatMap( endings ) ) uses.set( ending, ( uses.get( ending ) || 0 ) + 1 )
    return new Map( paths.map( path => [ path, endings( path ).find( ending => uses.get( ending ) === 1 ) || path ] ) )
}

// The people file lists colleagues; one removed from it by hand still owns old threads
const known_people = ( people, launches ) => {
    const ids = new Set( people.map( ( { id } ) => id ) )
    const gone = [ ...new Set( launches.map( ( { owner } ) => owner ) ) ].filter( id => !ids.has( id ) )
    return [ ...people.map( ( { id, name } ) => ( { id, name } ) ), ...gone.map( id => ( { id, name: `Former user` } ) ) ]
}

/**
 * Name the reader's rows and pack them for the web. Pure.
 * @param {Object} options
 * @param {Array[]} options.rows - Reader rows
 * @param {Object[]} options.launches - From known_launches
 * @param {Object[]} options.people - Everyone known: `{ id, name }`, the admin first
 * @param {number} [options.max_bytes] - Size limit; the smallest repos fold into Other above it
 * @returns {{ models: string[], repos: string[], people: Object[], rows: Array[], counted_from?: number }} `counted_from`: first full hour, only when older ones did not fit
 */
export const pack_usage = ( { rows, launches, people, max_bytes = MAX_DOCUMENT_BYTES } ) => {

    // A thread's launches share a repo, but an old clone's entry may not know it
    const workspace_of = new Map( launches.filter( ( { workspace } ) => workspace ).map( ( { thread_id, workspace } ) => [ thread_id, workspace ] ) )
    const owners = new Map( launches.map( ( { thread_id, owner } ) => [ thread_id, owner ] ) )
    // A volume belongs to one person whatever its files claim, so nothing in it can
    // count for someone else, and work without a thread still has a person
    const person_of = ( place, thread_id ) => place.startsWith( `volumes/` ) ? volume_owner( place ) || ADMIN_ID : owners.get( thread_id ) || ADMIN_ID
    const everyone = known_people( people, launches )

    // Codex, OpenCode and Antigravity volumes hold one workspace, so even an unclaimed run
    // has a repo. Claude's volume is shared by every workspace and never says which
    const scoped = launches.filter( ( { agent, workspace } ) => agent !== `claude` && workspace )
    const place_workspaces = Map.groupBy( scoped.flatMap( ( { transcripts, workspace } ) => transcripts.map( place => ( { place, workspace } ) ) ), ( { place } ) => place )
    const only_workspace = place => {
        const found = new Set( ( place_workspaces.get( place ) || [] ).map( ( { workspace } ) => workspace ) )
        return found.size === 1 ? [ ...found ][0] : null
    }

    const labels = repo_labels( [ ...new Set( launches.map( ( { workspace } ) => workspace ).filter( Boolean ) ) ] )
    const named = rows.map( ( [ hour, claimed, place, model, tokens, dollars = null ] ) => {
        const person = person_of( place, claimed )
        const thread_id = claimed && owners.get( claimed ) === person ? claimed : null
        return { hour, model, tokens, dollars, person, repo: labels.get( thread_id && workspace_of.get( thread_id ) || only_workspace( place ) ) || null }
    } )

    const pack = kept => {

        const models = []
        const repos = []
        const index = ( list, value ) => {
            if( value === null ) return -1
            const at = list.indexOf( value )
            return at >= 0 ? at : list.push( value ) - 1
        }

        const sums = new Map()
        for( const { hour, model, repo, person, tokens, dollars } of named ) {
            const shown = repo && kept && !kept.has( repo ) ? OTHER : repo
            const key = [ hour, index( models, model ), index( repos, shown ), everyone.findIndex( ( { id } ) => id === person ) ].join( `,` )
            // One model per key, so its rows all have a price or none has
            const [ written, cost ] = sums.get( key ) || [ 0, null ]
            sums.set( key, [ written + tokens, dollars === null ? cost : cost + dollars ] )
        }
        const packed = [ ...sums ].map( ( [ key, [ tokens, cost ] ] ) => [ ...key.split( `,` ).map( Number ), tokens, cost === null ? null : Number( cost.toFixed( 6 ) ) ] ).sort( ( a, b ) => a[0] - b[0] )
        return { models, repos, people: everyone, rows: packed }

    }

    const size_of = body => Buffer.byteLength( JSON.stringify( body ) )
    // Keep the biggest repos, half as many each round, until it fits
    let document = pack( null )
    const by_size = [ ...Map.groupBy( named.filter( ( { repo } ) => repo ), ( { repo } ) => repo ) ]
        .map( ( [ repo, list ] ) => [ repo, list.reduce( ( sum, { tokens } ) => sum + tokens, 0 ) ] )
        .sort( ( a, b ) => b[1] - a[1] )
        .map( ( [ repo ] ) => repo )
    for( let keep = Math.floor( by_size.length / 2 ); keep >= 1 && size_of( document ) > max_bytes; keep = Math.floor( keep / 2 ) ) document = pack( new Set( by_size.slice( 0, keep ) ) )
    // Still too big: the oldest hours go, and the page says from when it counts
    while( document.rows.length && size_of( document ) > max_bytes ) {
        // Whole hours only: half an hour's rows would read as a quiet one
        const counted_from = document.rows[ Math.floor( document.rows.length / 10 ) ][0] + 1
        document = { ...document, counted_from, rows: document.rows.filter( ( [ hour ] ) => hour >= counted_from ) }
    }
    return document

}

const built_in_prices = async () => ( { prices: PRICES, prices_at: PRICES_AT } )

/**
 * One full pass: bring the index up to date and build the web's document.
 * @param {Object} options
 * @param {string|null} options.archive - Transcript archive root, null when archiving is off
 * @param {string} options.index - Index file
 * @param {Object[]} options.sessions - Stored session records
 * @param {Object[]} options.people - `{ id, name }`, the admin first
 * @param {Function} [options.load_prices] - `{ signal, fresh }` → `{ prices, prices_at }`, see current_prices; the built-in list without it
 * @param {boolean} [options.fresh=false] - Someone asked for this count: look up the prices again too
 * @param {AbortSignal} [options.signal] - Stops the reader
 * @param {Function} [options.now=Date.now] - Clock seam
 * @param {Function} [options.read=run_reader] - Reader seam
 * @returns {Promise<{ document: Object, errors: string[] }>}
 */
export const collect_usage_stats = async ( { archive, index, sessions, people, load_prices = built_in_prices, fresh = false, signal, now = Date.now, read = run_reader } ) => {

    const since = Math.floor( ( now() - KEEP_DAYS * 24 * HOUR_MS ) / HOUR_MS )
    const base = { generated_at: new Date( now() ).toISOString(), since, prices_at: PRICES_AT }
    if( !archive || !existsSync( archive ) ) return { document: { ...base, status: `archive_off`, models: [], repos: [], people: [], rows: [] }, errors: [] }

    const { prices, prices_at } = await load_prices( { signal, fresh } )
    const launches = await known_launches( archive, sessions )
    const { rows, complete, errors } = await read( { archive, index, since, seconds: PASS_SECONDS, prices, ...reader_job( launches ) }, { signal } )
    return { document: { ...base, prices_at, status: complete ? `ok` : `building`, ...pack_usage( { rows, launches, people } ) }, errors }

}
