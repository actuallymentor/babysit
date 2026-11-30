import { closeSync, existsSync, lstatSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync, fsyncSync } from 'node:fs'
import { basename, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { HOST_REQUEST_FILE, IDENTIFIER, PROTOCOL, ProtocolError, host_request_name, monitor_request_name, validate_host_request, validate_monitor_request } from './protocol.js'
import { log } from 'mentie'

const BRIDGE_TOKEN_PATTERN = /^[A-Za-z0-9-]+$/
const REQUEST_FILE_PATTERN = /^[A-Za-z0-9-]+--[A-Za-z0-9-]+--[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.json$/
const TEMPORARY_FILE_PATTERN = /^\.babysit-web-[0-9a-f-]+\.tmp$/
const MAX_STATE_BYTES = 1_048_576
// Thread documents are capped at 1 MiB of entries plus their envelope
const MAX_PUBLISHED_BYTES = 2 * 1_048_576
const MAX_MESSAGE_BYTES = 16_384
const MAX_QUEUED_REQUESTS = 64
const ACCOUNT_USAGE_FILE = `account-usage.json`
// Monitors refresh every 5 minutes; older figures are flagged, a day-old file is dropped.
const ACCOUNT_USAGE_STALE_MS = 15 * 60_000
const ACCOUNT_USAGE_MAX_AGE_MS = 24 * 60 * 60_000
const USAGE_STATUSES = [ `ok`, `unavailable`, `unauthenticated`, `error` ]
// `babysit watch` shortcuts the host monitor runs on request: space, e, f, r, rr
const ACTIONS = [ `read`, `shelve`, `freeze`, `unfreeze`, `restart`, `force_restart` ]
const OUTDATED_MONITOR = `This session runs an older babysit that cannot take web actions. Restart it on the host to enable them.`

const finite = value => typeof value === `number` && Number.isFinite( value ) ? value : null
const short_text = value => typeof value === `string` ? value.slice( 0, 200 ) : null
const amount = value => finite( value ) ?? short_text( value )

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
    agent: state.agent,
    attachment: state.attachment,
    container: state.container,
    directory: state.directory,
    workspace: state.workspace,
    epoch: state.epoch,
    modifiers: state.modifiers,
    name: state.name,
    revision: state.revision,
    session_id: state.session_id,
    updated_at: state.updated_at,
} )

const normalize_state = parsed => {
    if( parsed.protocol !== 1 || !BRIDGE_TOKEN_PATTERN.test( parsed.session_id ) || !BRIDGE_TOKEN_PATTERN.test( parsed.epoch ) ) return null

    return {
        activity: [ `idle`, `running`, `waiting` ].includes( parsed.activity ) ? parsed.activity : `unknown`,
        // Monitors before 2.8.0 publish no list: they know no actions
        actions: Array.isArray( parsed.actions ) ? ACTIONS.filter( action => parsed.actions.includes( action ) ) : [],
        agent: typeof parsed.agent === `string` ? parsed.agent : `agent`,
        attachment: [ `attached`, `detached`, `unknown` ].includes( parsed.attachment ) ? parsed.attachment : `unknown`,
        container: normalize_container( parsed.container ),
        directory: typeof parsed.directory === `string` ? parsed.directory : ``,
        workspace: typeof parsed.workspace === `string` ? parsed.workspace : ``,
        epoch: parsed.epoch,
        last_message: typeof parsed.last_message === `string` ? parsed.last_message : ``,
        // Epoch seconds of the last human attach; null for sessions nobody opened
        last_opened: finite( parsed.last_opened ),
        parked: parsed.parked === true,
        status: [ `frozen`, `stuck` ].includes( parsed.status ) ? parsed.status : null,
        title: short_text( parsed.title ),
        unread: parsed.unread === true,
        modifiers: Array.isArray( parsed.modifiers ) ? parsed.modifiers.filter( value => typeof value === `string` ).slice( 0, 12 ) : [],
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
                    status: [ `accepted`, `rejected`, `failed` ].includes( result.status ) ? result.status : `failed`,
                } ) )
            : [],
        revision: Number.isSafeInteger( parsed.revision ) ? parsed.revision : 0,
        session_id: parsed.session_id,
        updated_at: typeof parsed.updated_at === `string` ? parsed.updated_at : null,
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

/** Reads fresh host-authored session snapshots from the bridge. */
export class BridgeStore {

    constructor( { heartbeat_ttl_ms, request_dir, request_ttl_ms, state_dir } ) {
        this.heartbeat_ttl_ms = heartbeat_ttl_ms
        this.request_dir = request_dir
        this.request_ttl_ms = request_ttl_ms
        this.state_dir = state_dir
        this.pending = new Map()
        this.cleanup_timer = setInterval( () => {
            try {
                this.cleanup_pending()
            } catch ( error ) {
                log.warn( `Could not clean stale bridge requests:`, error.message )
            }
        }, Math.min( request_ttl_ms, 5_000 ) )
        this.cleanup_timer.unref()
    }

    read_state_file( filename ) {
        const path = join( this.state_dir, filename )
        const details = lstatSync( path )
        if( !details.isFile() || details.size > MAX_STATE_BYTES || Date.now() - details.mtimeMs > this.heartbeat_ttl_ms ) return null

        return normalize_state( JSON.parse( readFileSync( path, `utf8` ) ) )
    }

    sessions() {
        const states = readdirSync( this.state_dir, { withFileTypes: true } )
            .filter( entry => entry.isFile() && entry.name.endsWith( `.json` ) && entry.name !== ACCOUNT_USAGE_FILE )
            .flatMap( entry => {
                try {
                    const state = this.read_state_file( entry.name )
                    return state ? [ state ] : []
                } catch {
                    return []
                }
            } )

        // Latest opened first, as `babysit watch` lists them; never-opened ones sink
        return states.sort( ( first, second ) => ( second.last_opened || 0 ) - ( first.last_opened || 0 )
            || first.name.localeCompare( second.name ) )
    }

    summaries() {
        return this.sessions().map( state_summary )
    }

    account_usage() {
        try {
            const path = join( this.state_dir, ACCOUNT_USAGE_FILE )
            const details = lstatSync( path )
            const age_ms = Date.now() - details.mtimeMs
            if( !details.isFile() || details.size > MAX_STATE_BYTES || age_ms > ACCOUNT_USAGE_MAX_AGE_MS ) return null

            return normalize_account_usage( JSON.parse( readFileSync( path, `utf8` ) ), age_ms )
        } catch {
            return null
        }
    }

    status() {
        const sessions = this.summaries()

        return {
            containers: container_totals( sessions ),
            generated_at: new Date().toISOString(),
            sessions,
            usage: this.account_usage(),
        }
    }

    session( session_id ) {
        if( !BRIDGE_TOKEN_PATTERN.test( session_id ) ) return null
        return this.sessions().find( state => state.session_id === session_id ) || null
    }

    send( { session, text } ) {
        return this.queue( session, { kind: `text`, text: valid_message( text ) } )
    }

    /**
     * Ask the host monitor to run one `babysit watch` shortcut.
     * @param {Object} options
     * @param {Object} options.session - Normalized session state
     * @param {string} options.action - One of ACTIONS
     * @returns {{ request_id: string, status: string }}
     */
    act( { session, action } ) {
        if( !ACTIONS.includes( action ) ) throw Object.assign( new Error( `Unknown action` ), { status_code: 400 } )
        if( !session.actions.includes( action ) ) throw Object.assign( new Error( OUTDATED_MONITOR ), { status_code: 409 } )
        return this.queue( session, { kind: `action`, action } )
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
        const queued = readdirSync( this.request_dir, { withFileTypes: true } ).filter( entry => entry.isFile() ).length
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
     * @returns {{ request_id: string, status: string }}
     */
    queue( session, body, { request_id = randomUUID() } = {} ) {
        this.ensure_capacity()

        const payload = { epoch: session.epoch, protocol: PROTOCOL, request_id, session_id: session.session_id, ...body }
        try {
            validate_monitor_request( payload )
        } catch ( error ) {
            if( error instanceof ProtocolError ) throw Object.assign( error, { status_code: 400 } )
            throw error
        }

        const filename = monitor_request_name( session.session_id, session.epoch, request_id )
        this.write_request( filename, payload )

        this.pending.set( request_id, {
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
     * @returns {{ request_id: string, status: string }}
     */
    host_request( body, { request_id = randomUUID() } = {} ) {
        this.ensure_capacity()

        const payload = { protocol: PROTOCOL, request_id, ...body }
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
     * Read a global host file: fleet, prefs, asks, brief or results.
     * @param {string} name - File name without extension
     * @returns {Object|null} Document
     */
    host_file( name ) {
        if( ![ `fleet`, `prefs`, `asks`, `brief`, `results` ].includes( name ) ) return null
        return this.read_published( join( this.state_dir, `host`, `${ name }.json` ) )
    }

    read_published( path ) {
        try {
            const details = lstatSync( path )
            if( !details.isFile() || details.size > MAX_PUBLISHED_BYTES ) return null
            const parsed = JSON.parse( readFileSync( path, `utf8` ) )
            return parsed?.protocol === PROTOCOL ? parsed : null
        } catch {
            return null
        }
    }

    pending_for( state ) {
        this.cleanup_pending()
        const results = new Map( state.results.map( result => [ result.request_id, result ] ) )

        return [ ...this.pending.values() ]
            .filter( request => request.session_id === state.session_id )
            .map( request => {
                const result = results.get( request.request_id )
                if( result ) request.status = result.status

                if( request.status === `pending` && !existsSync( request.request_path ) ) request.status = `claimed`

                return {
                    message: result?.message,
                    request_id: request.request_id,
                    status: request.status,
                }
            } )
    }

    cleanup_pending() {
        const now = Date.now()

        this.pending.forEach( ( request, request_id ) => {
            if( request.status === `pending` && !existsSync( request.request_path ) ) request.status = `claimed`

            if( request.status === `pending` && now - request.created_at > this.request_ttl_ms ) {
                try {
                    if( basename( request.request_path ) === request.filename ) unlinkSync( request.request_path )
                } catch ( error ) {
                    if( error.code !== `ENOENT` ) log.warn( `Could not remove timed-out bridge request:`, error.message )
                }
                request.status = `timed_out`
            }

            if( request.status !== `pending` && now - request.created_at > 120_000 ) this.pending.delete( request_id )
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

export { ACTIONS, MAX_MESSAGE_BYTES }
