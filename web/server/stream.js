import { log } from 'mentie'
import { security_headers } from './headers.js'

const MAX_BUFFERED_BYTES = 1_048_576

const frame = ( event, data ) => `event: ${ event }\ndata: ${ JSON.stringify( data ) }\n\n`

// Semantic fingerprint of an overview excluding per-second `updated_at` heartbeats
// so idle monitor heartbeats do not broadcast no-op SSE `sessions` frames every second.
const overview_signature = overview => JSON.stringify( {
    sessions: ( overview.sessions || [] ).map( s => ( { ...s, updated_at: null } ) ),
    usage: overview.usage,
    views: overview.views,
} )

/**
 * Server-sent events over timer polling (no fs.watch: bind mounts and Docker
 * Desktop drop inotify events). One shared poll serves every client and
 * compares cheap file markers; documents are parsed only when a marker moved.
 *
 * Events:
 *   snapshot     { sessions, usage, views, host: {name: marker}, threads: {id: marker}, generated_at }
 *   sessions     { sessions, usage, views }    session files, usage or prefs changed
 *   host         { changed: {name: marker} }   fleet/prefs/asks/results moved: refetch them
 *   thread:<id>  { thread_id, marker }         a thread doc moved (live or dormant): refetch it
 * Comment frames (`: heartbeat`) keep proxies from idling the connection out.
 */
export class StreamHub {

    constructor( bridge, { heartbeat_ms = 25_000, max_clients = 16, tick_ms = 1_000 } = {} ) {
        this.bridge = bridge
        this.clients = new Set()
        this.heartbeat_ms = heartbeat_ms
        this.max_clients = max_clients
        this.tick_ms = tick_ms
        this.timer = null
    }

    get size() {
        return this.clients.size
    }

    /**
     * Take over one authenticated request as an event stream.
     * @param {import('node:http').IncomingMessage} request - Incoming request
     * @param {import('node:http').ServerResponse} response - Response to stream into
     * @param {Function} [still_valid] - Re-checked every heartbeat period; false ends the stream (rotated key, logout)
     * @returns {boolean} False when the stream cap refused it (caller sends the 503)
     */
    add( request, response, still_valid = () => true ) {
        if( this.clients.size >= this.max_clients ) return false

        request.socket.setTimeout( 0 )
        request.socket.setNoDelay( true )
        response.writeHead( 200, {
            ...security_headers,
            'Cache-Control': `no-store`,
            Connection: `keep-alive`,
            'Content-Type': `text/event-stream; charset=utf-8`,
            'X-Accel-Buffering': `no`,
        } )

        const overview = this.bridge.overview()
        const sig = overview_signature( overview )

        const client = {
            checked_at: Date.now(),
            last_write: Date.now(),
            response,
            sent: { host: this.bridge.host_markers(), sessions: this.bridge.sessions_marker(), sessions_sig: sig, threads: this.thread_markers() },
            still_valid,
        }
        this.clients.add( client )

        const close = () => this.remove( client )
        request.on( `close`, close )
        response.on( `close`, close )
        response.on( `error`, close )

        this.write( client, `retry: 3000\n\n` )
        this.write( client, frame( `snapshot`, { ...overview, generated_at: new Date().toISOString(), host: client.sent.host, threads: client.sent.threads } ) )
        this.start()

        return true
    }

    remove( client ) {
        if( !this.clients.delete( client ) ) return

        if( !client.response.writableEnded ) client.response.end()
        if( !this.clients.size ) this.stop()
    }

    /** Drop every client (shutdown, tests). */
    close() {
        for( const client of [ ...this.clients ] ) this.remove( client )
    }

    start() {
        if( this.timer ) return

        this.timer = setInterval( () => this.tick(), this.tick_ms )
        this.timer.unref()
    }

    stop() {
        clearInterval( this.timer )
        this.timer = null
    }

    write( client, chunk ) {
        // A client that stopped reading must not grow our memory without bound
        if( client.response.writableLength > MAX_BUFFERED_BYTES ) {
            client.response.destroy()
            return this.remove( client )
        }

        client.last_write = Date.now()
        client.response.write( chunk )
    }

    // Every published thread doc: a dormant thread's queue edits must refresh its open panel too
    thread_markers() {
        return this.bridge.thread_markers()
    }

    tick() {
        if( !this.clients.size ) return this.stop()

        try {
            const now = Date.now()
            const marker = this.bridge.sessions_marker()
            const host = this.bridge.host_markers()
            const clients = [ ...this.clients ]

            // Parsed at most once per tick, however many clients are behind.
            // Suppress broadcasts when only `updated_at` heartbeat timestamps moved.
            let overview = null
            let sig = null
            let sessions_frame = null
            if( clients.some( client => client.sent.sessions !== marker ) ) {
                overview = this.bridge.overview()
                sig = overview_signature( overview )
                if( clients.some( client => client.sent.sessions_sig !== sig ) ) {
                    sessions_frame = frame( `sessions`, overview )
                }
            }
            const threads = this.thread_markers()

            for( const client of clients ) {
                let wrote = false

                if( client.sent.sessions !== marker ) {
                    client.sent.sessions = marker
                    if( client.sent.sessions_sig !== sig ) {
                        client.sent.sessions_sig = sig
                        this.write( client, sessions_frame )
                        wrote = true
                    }
                }

                const changed = Object.fromEntries( Object.entries( host ).filter( ( [ name, value ] ) => client.sent.host[ name ] !== value ) )
                if( Object.keys( changed ).length ) {
                    client.sent.host = host
                    this.write( client, frame( `host`, { changed } ) )
                    wrote = true
                }

                for( const [ thread_id, thread_marker ] of Object.entries( threads ) ) {
                    if( ( client.sent.threads[ thread_id ] ?? null ) === thread_marker ) continue
                    client.sent.threads[ thread_id ] = thread_marker
                    this.write( client, frame( `thread:${ thread_id }`, { marker: thread_marker, thread_id } ) )
                    wrote = true
                }

                // Credentials are re-checked on a slow beat so rotation ends open streams
                if( now - client.checked_at >= this.heartbeat_ms ) {
                    client.checked_at = now
                    if( !client.still_valid() ) {
                        this.remove( client )
                        continue
                    }
                }

                if( !wrote && now - client.last_write >= this.heartbeat_ms ) this.write( client, `: heartbeat\n\n` )
            }
        } catch ( error ) {
            // A broken read must not kill the poll; the next tick retries
            log.warn( `Stream tick failed:`, error.message )
        }
    }

}
