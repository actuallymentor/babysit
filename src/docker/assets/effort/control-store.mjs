import { randomBytes } from 'node:crypto'
import { constants, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { join } from 'node:path'

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
export const CONTROL_TIMEOUT_MS = 60_000
const MAX_BYTES = 128 * 1_024
// Operations the host monitor applies; `ask` carries a separate `text` payload,
// `settings` reports a switch the agent made itself (Codex RPC, OpenCode metadata),
// `threads` lists, reads or messages the other threads of a workspace session,
// `artifact` carries a `path` (+ optional title in `text`, `ask`/`plain` in `value`)
export const CONTROL_OPERATIONS = [ `model`, `effort`, `exit`, `stuck`, `loop`, `reset`, `ask`, `settings`, `threads`, `artifact`, `artifact_answers` ]
export const MAX_ASK_CHARACTERS = 4_000

// `threads` value: op, optional id prefix, optional byte cursor (`read:ab12cd34@4096`)
export const THREADS_VALUE = /^(list|list-all|read|send)(:[0-9a-f-]{4,64})?(@[0-9]{1,15})?$/

/**
 * What to tell the agent when a message it sent was never confirmed: it may be
 * queued already, so point at where to check instead of inviting a resend.
 * @param {string} operation - `ask` or `threads`
 * @returns {string}
 */
export const unconfirmed_message = operation => operation === `ask`
    ? `No confirmation (the note may already be filed): do not ask again unless your person says it never arrived`
    : `No confirmation (the message may already be queued): run babysit threads before sending again`

// A message request that ran out of time may still have landed: never say it failed plainly
const expired_message = record => carries_text( record.operation, record.value )
    ? unconfirmed_message( record.operation )
    // A slow copy can finish after its record expired: never invite a duplicate publish
    : record.operation === `artifact` ? `No confirmation (it may already be published): check the thread's Artifacts before publishing again`
        : `Timed out awaiting confirmation. Inspect the current setting before retrying.`

/**
 * Whether a request may (and must) carry `text`: `ask` always, `threads` only
 * for `send`. The one rule shared by the store, the bridge and the CLI.
 * @param {string} operation - Control operation
 * @param {string} [value] - Control value
 * @returns {boolean}
 */
export const carries_text = ( operation, value ) => operation === `ask` || operation === `threads` && typeof value === `string` && value.startsWith( `send:` )

/**
 * Whether a `threads` value is well formed: list takes no id or cursor,
 * read needs an id (cursor optional), send needs an id and no cursor.
 * @param {string} value - Control value
 * @returns {boolean}
 */
export const valid_threads_value = value => {
    const match = typeof value === `string` && value.match( THREADS_VALUE )
    if( !match ) return false
    const [ , op, id, cursor ] = match
    if( op.startsWith( `list` ) ) return !id && !cursor
    if( op === `send` ) return Boolean( id ) && !cursor
    return Boolean( id )
}
export const MAX_ARTIFACT_TITLE = 200
export const MAX_ARTIFACT_PATH = 4_096
const CONTROL_CHARACTERS = /[\x00-\x1f\x7f-\x9f]/

/**
 * The artifact operations' payload rules, shared by this store and the host
 * bridge: `artifact` needs an absolute `path`, may carry a one-line title in
 * `text`, and says `ask` or `plain` in `value`; `artifact_answers` may name
 * an artifact id in `value`. Nothing else may carry a path.
 * @param {Object} record - Control request
 * @returns {string|null} Why it is invalid, or null
 */
export const artifact_payload_error = record => {
    if( record.operation === `artifact` !== ( record.path !== undefined ) ) return `Only artifact carries a path`
    if( record.operation === `artifact` ) {
        const { path, text, value } = record
        if( typeof path !== `string` || !path.startsWith( `/` ) || path.length > MAX_ARTIFACT_PATH || CONTROL_CHARACTERS.test( path ) ) return `Artifact path must be absolute, at most ${ MAX_ARTIFACT_PATH } characters, without control characters`
        if( text !== undefined && ( typeof text !== `string` || !text.trim() || text.length > MAX_ARTIFACT_TITLE || CONTROL_CHARACTERS.test( text ) ) ) return `Artifact title must be one line of 1-${ MAX_ARTIFACT_TITLE } characters`
        if( ![ `ask`, `plain` ].includes( value ) ) return `Invalid artifact mode`
    }
    if( record.operation === `artifact_answers` && record.value !== undefined && !/^[0-9a-f]{32}$/.test( record.value ) ) return `Invalid artifact id`
    return null
}
// A reported `{ model?, effort? }`: the live values the web header shows
export const valid_settings = settings => Boolean( settings ) && typeof settings === `object` && !Array.isArray( settings )
    && Object.keys( settings ).length > 0
    && Object.entries( settings ).every( ( [ name, value ] ) => [ `model`, `effort` ].includes( name ) && typeof value === `string` && /^[^\x00-\x1f\x7f-\x9f]{1,160}$/.test( value ) )
const valid_text = text => typeof text === `string` && text.trim().length > 0 && text.length <= MAX_ASK_CHARACTERS && !/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test( text )
const control_directory = env => join( env.BABYSIT_CONTROL_TEST_ROOT || `/tmp`, `.babysit-control-${ env.BABYSIT_CONTROL_ID }` )

/** Read bounded regular records only; control files are writable by the agent. */
const read_record = path => {
    const fd = openSync( path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK )
    try {
        const stat = fstatSync( fd )
        if( !stat.isFile() || stat.size > MAX_BYTES ) throw new Error( `Invalid control record` )
        const buffer = Buffer.alloc( MAX_BYTES + 1 )
        const length = readSync( fd, buffer, 0, buffer.length, 0 )
        if( length > MAX_BYTES ) throw new Error( `Control record too large` )
        return JSON.parse( buffer.subarray( 0, length ).toString( `utf8` ) )
    } finally {
        closeSync( fd )
    }
}

/**
 * Atomic replace that never follows a planted link: the agent can write into
 * the control dir (shared /tmp on a host), so a predictable temp name could
 * point the unsandboxed monitor's write anywhere. Fresh random name, O_EXCL.
 * @param {string} destination - Final path
 * @param {string} content - File content
 */
const replace_file = ( destination, content ) => {
    const temporary = `${ destination }.${ randomBytes( 8 ).toString( `hex` ) }.tmp`
    const fd = openSync( temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600 )
    try {
        writeSync( fd, content )
    } finally {
        closeSync( fd )
    }
    renameSync( temporary, destination )
}

/** Native OpenCode selection precedes its next user-message model record. */
export const read_control_selection = ( { session_id, after = 0 }, env = process.env ) => {
    if( !UUID.test( env.BABYSIT_CONTROL_ID || `` ) || !session_id ) return null
    try {
        const record = read_record( join( control_directory( env ), `selection.json` ) )
        return record.launch_id === env.BABYSIT_CONTROL_ID && record.session_id === session_id && record.completed_at > after ? record.target : null
    } catch {
        return null
    }
}

/** Container-local queue, accessed by the host through Docker's API. */
export function control_store( input, env = process.env ) {
    const launch_id = env.BABYSIT_CONTROL_ID
    if( !UUID.test( launch_id || `` ) || input.launch_id !== launch_id ) throw new Error( `Control launch is unavailable or stale; start a new managed session.` )
    const directory = control_directory( env )
    mkdirSync( directory, { recursive: true, mode: 0o700 } )
    // Shared /tmp on a host: never follow a planted dir or use a foreign one
    const status = lstatSync( directory )
    if( !status.isDirectory() || status.uid !== process.getuid() || status.mode & 0o077 ) throw new Error( `Unsafe control directory` )
    const file = id => {
        if( !UUID.test( id || `` ) ) throw new Error( `Invalid control request id` )
        return join( directory, `${ id }.json` )
    }
    const write = record => {
        replace_file( file( record.id ), JSON.stringify( record ) )
        return record
    }
    if( input.action === `enqueue` ) {
        if( !CONTROL_OPERATIONS.includes( input.operation ) ) throw new Error( `Invalid control operation` )
        if( input.value !== undefined && ( typeof input.value !== `string` || !/^[^\x00-\x1f\x7f-\x9f]{1,160}$/.test( input.value ) ) ) throw new Error( `Invalid control value` )
        if( input.operation === `threads` && !valid_threads_value( input.value ) ) throw new Error( `Invalid threads request` )
        // `artifact` may carry its title in `text` (its own rules below)
        if( input.operation !== `artifact` && carries_text( input.operation, input.value ) !== ( input.text !== undefined ) ) throw new Error( `Only ask and threads send carry text` )
        if( input.operation !== `artifact` && input.text !== undefined && !valid_text( input.text ) ) throw new Error( `Text must be 1-${ MAX_ASK_CHARACTERS } characters without control characters` )
        const artifact_error = artifact_payload_error( input )
        if( artifact_error ) throw new Error( artifact_error )
        if(  input.operation === `settings`  !== ( input.settings !== undefined ) ) throw new Error( `Only settings carries settings` )
        if( input.settings !== undefined && !valid_settings( input.settings ) ) throw new Error( `Invalid settings report` )
        const record = {
            id: input.id, launch_id, operation: input.operation, value: input.value, text: input.text, settings: input.settings, path: input.path,
            target: input.target, session_id: input.session_id, created_at: Date.now(), expires_at: Date.now() + CONTROL_TIMEOUT_MS,
            status: `pending`, message: `Waiting for a safe terminal state.`,
        }
        if( Buffer.byteLength( JSON.stringify( record ) ) > MAX_BYTES ) throw new Error( `Control request too large` )
        // Exclusive publication prevents a retry from replacing a prior result.
        writeFileSync( file( record.id ), JSON.stringify( record ), { flag: `wx`, mode: 0o600 } )
        return record
    }
    if( input.action === `status` ) {
        const record = read_record( file( input.id ) )
        if( record.launch_id !== launch_id ) throw new Error( `Stale control request` )
        if( [ `pending`, `processing` ].includes( record.status ) && record.expires_at <= Date.now() ) return write( { ...record, status: `failed`, message: record.status === `pending`
            ? `Timed out waiting for a safe terminal state; no change applied.`
            : expired_message( record ) } )
        return record
    }
    if( input.action === `result` ) {
        const record = read_record( file( input.id ) )
        if( ![ `pending`, `applied`, `failed` ].includes( input.status ) ) throw new Error( `Invalid control result` )
        if( [ `applied`, `failed` ].includes( record.status ) ) return record
        if( record.expires_at <= Date.now() ) return write( { ...record, status: `failed`, message: expired_message( record ) } )
        const result = { ...record, status: input.status, message: String( input.message ).slice( 0, 32_768 ), completed_at: Date.now() }
        if( input.status === `applied` && record.operation === `model` && record.target && record.session_id ) {
            replace_file( join( directory, `selection.json` ), JSON.stringify( result ) )
        }
        return write( result )
    }
    if( input.action === `take` ) {
        // Submission order matters when a model change precedes an effort change.
        // Completed results must not hide new work behind a fixed scan cutoff.
        const records = readdirSync( directory ).filter( entry => UUID.test( entry.slice( 0, -5 ) ) && entry.endsWith( `.json` ) ).flatMap( entry => {
            try {
                return [ read_record( join( directory, entry ) ) ]
            } catch {
                return []
            }
        } ).sort( ( a, b ) => a.created_at - b.created_at )
        const finished = records.filter( record => [ `applied`, `failed` ].includes( record.status ) )
        finished.slice( 0, Math.max( 0, finished.length - 100 ) ).forEach( record => rmSync( file( record.id ), { force: true } ) )
        for( const record of records ) {
            if( record.launch_id !== launch_id || record.status !== `pending` ) continue
            if( !CONTROL_OPERATIONS.includes( record.operation ) || !Number.isFinite( record.created_at ) ) continue
            const expires_at = Math.min( record.expires_at, record.created_at + CONTROL_TIMEOUT_MS )
            if( !Number.isFinite( expires_at ) || expires_at <= Date.now() ) {
                write( { ...record, status: `failed`, message: `Timed out waiting for a safe terminal state; no change applied.` } )
                continue
            }
            return { ...write( { ...record, expires_at, status: `processing` } ), remaining_ms: expires_at - Date.now() }
        }
        return null
    }
    throw new Error( `Unknown control store operation` )
}
