import { log } from 'mentie'
import { constants, createGzip } from 'node:zlib'
import { chunks_of, encode, have_of } from './delta.js'
import { security_headers } from './headers.js'

const MAX_BUFFERED_BYTES = 1_048_576
const GOODBYE_MS = 30_000

const frame = ( event, data ) => `event: ${ event }\ndata: ${ JSON.stringify( data ) }\n\n`

// Semantic fingerprint of an overview excluding per-second `updated_at` heartbeats
// so idle monitor heartbeats do not broadcast no-op SSE `sessions` frames every second.
// What a grants edit changes: usage scope and the filtered host docs
const grants_signature = view => JSON.stringify( view.identity?.grants ?? null )

const accepts_gzip = request => /(^|[,\s])gzip\s*(,|$)/i.test( request.headers[ `accept-encoding` ] || `` )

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
 * With `?delta` (the app), `snapshot` leaves out `threads`, and the session frames
 * are deltas (delta.js) against the frame before: `{ delta: { body, check } }`.
 * `beat` frames, at the rhythm the snapshot names (`beat_ms`), keep proxies from idling the
 * connection out and tell the app it is alive: a page never sees comments, nor sockets that died.
 *
 * Multi-user: each client streams through its own scoped view (scope.js), so
 * snapshots, session lists and thread frames only ever name what that person
 * may see. Work is shared per viewer key, not across viewers.
 *
 * Every tick, before any frame, the view is rebuilt from the current access
 * files (`refresh`): a disabled or re-invited colleague's stream ends there,
 * and a grants edit applies to the open stream without a reconnect.
 */
export class StreamHub {

    constructor( bridge, { heartbeat_ms = 15_000, max_clients = 16, tick_ms = 1_000 } = {} ) {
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
     * @param {Object} view - The viewer's scoped bridge (scope.js)
     * @param {Function} [refresh] - Every tick: the viewer's current view, or null to end the stream (rotated key, logout, disabled)
     * @param {Object} [options]
     * @param {boolean} [options.delta=false] - Session frames as deltas
     * @param {string|null} [options.tab=null] - The page asking: its new stream replaces its last, which may be dead without us knowing
     * @returns {boolean} False when the stream cap refused it (caller sends the 503)
     */
    add( request, response, view, refresh = () => view, { delta = false, tab = null } = {} ) {
        if( tab ) for( const client of [ ...this.clients ] ) if( client.tab === tab && client.view.key === view.key ) this.remove( client )
        if( this.clients.size >= this.max_clients ) return false

        request.socket.setTimeout( 0 )
        request.socket.setNoDelay( true )
        const packed = accepts_gzip( request )
        response.writeHead( 200, {
            ...security_headers,
            ...packed && { 'Content-Encoding': `gzip`, Vary: `Accept-Encoding` },
            'Cache-Control': `no-store`,
            Connection: `keep-alive`,
            'Content-Type': `text/event-stream; charset=utf-8`,
            'X-Accel-Buffering': `no`,
        } )

        const overview = view.overview()
        const sig = overview_signature( overview )

        // One compressor for the whole stream, out after every frame: it sees how a frame resembles the last
        const out = packed ? createGzip( { flush: constants.Z_SYNC_FLUSH } ) : response
        if( packed ) out.on( `error`, () => response.destroy() ).pipe( response )

        const client = {
            delta,
            out,
            // What the app holds of the session list
            held: [],
            grants: grants_signature( view ),
            last_beat: Date.now(),
            refresh,
            response,
            sent: { host: view.host_markers(), sessions: view.sessions_marker(), sessions_sig: sig, threads: view.thread_markers() },
            tab,
            view,
        }
        this.clients.add( client )

        const close = () => this.remove( client )
        request.on( `close`, close )
        response.on( `close`, close )
        response.on( `error`, close )
        // Ending is not enough: a compressor with nobody reading never finishes, nor frees its memory
        if( packed ) response.on( `close`, () => out.destroy() )

        // A beat first: on a slow line it says "I am here" long before the snapshot is in, and when to
        // expect the next: a line that dies in between is noticed too
        this.write( client, `retry: 3000\n\n${ frame( `beat`, { beat_ms: this.heartbeat_ms } ) }` )
        const facts = { generated_at: new Date().toISOString(), host: client.sent.host, beat_ms: this.heartbeat_ms }
        this.write( client, frame( `snapshot`, delta
            ? { ...facts, ...this.sessions_for( client, { overview } ) }
            : { ...overview, ...facts, threads: client.sent.threads } ) )
        this.start()

        return true
    }

    remove( client ) {
        if( !this.clients.delete( client ) ) return

        if( !client.out.writableEnded ) client.out.end()
        // Someone who stopped reading gets no forever to take the last bytes
        client.response.socket?.setTimeout( GOODBYE_MS )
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

    /** The session list as this client gets it; `known` caches the chunks for the next one. */
    sessions_for( client, known ) {
        if( !client.delta ) return known.overview
        known.chunks ||= chunks_of( known.overview )
        const delta = encode( known.overview, have_of( client.held ), known.chunks )
        client.held = delta ? known.chunks : []
        return delta ? { delta } : known.overview
    }

    write( client, chunk ) {
        // A client that stopped reading must not grow our memory without bound
        // Uncompressed, `out` is the response itself: count it once
        const packing = client.out === client.response ? 0 : client.out.writableLength
        if( client.response.writableLength + packing > MAX_BUFFERED_BYTES ) {
            client.response.destroy()
            return this.remove( client )
        }

        client.out.write( chunk )
    }

    tick() {
        if( !this.clients.size ) return this.stop()

        try {
            const now = Date.now()
            const clients = [ ...this.clients ]

            // Raw markers once per tick; each viewer then scopes them
            const files = this.bridge.session_files_marker()
            const host_base = this.bridge.host_markers()
            // Every published thread doc: a dormant thread's queue edits must refresh its open panel too
            const threads_base = this.bridge.thread_markers()

            // Per viewer key, computed on first use: overviews are parsed at most once
            // per viewer per tick, however many of their clients are behind
            const viewers = new Map()
            const viewer_of = client => {
                const { key } = client.view
                if( !viewers.has( key ) ) {
                    const { view } = client
                    viewers.set( key, {
                        view,
                        marker: view.sessions_marker( files ),
                        host: view.host_markers( host_base ),
                        threads: view.thread_markers( threads_base ),
                        overview: undefined,
                    } )
                }
                return viewers.get( key )
            }

            // Suppress broadcasts when only `updated_at` heartbeat timestamps moved
            const sessions_of = viewer => {
                if( viewer.overview === undefined ) {
                    viewer.overview = viewer.view.overview()
                    viewer.sig = overview_signature( viewer.overview )
                    viewer.frame = frame( `sessions`, viewer.overview )
                }
                return viewer
            }

            for( const client of clients ) {

                // Who this is right now, before anything is sent: gone ends the stream
                const view = client.refresh()
                if( !view ) {
                    this.remove( client )
                    continue
                }
                client.view = view

                // Grants moved: resend what they shape (usage via sessions, every host doc)
                const grants = grants_signature( view )
                if( grants !== client.grants ) {
                    client.grants = grants
                    client.sent.sessions = null
                    client.sent.host = {}
                }

                const viewer = viewer_of( client )
                const { marker, host, threads } = viewer

                if( client.sent.sessions !== marker ) {
                    client.sent.sessions = marker
                    const { sig, frame: sessions_frame } = sessions_of( viewer )
                    if( client.sent.sessions_sig !== sig ) {
                        client.sent.sessions_sig = sig
                        this.write( client, client.delta ? frame( `sessions`, this.sessions_for( client, viewer ) ) : sessions_frame )
                    }
                }

                const changed = Object.fromEntries( Object.entries( host ).filter( ( [ name, value ] ) => client.sent.host[ name ] !== value ) )
                if( Object.keys( changed ).length ) {
                    client.sent.host = host
                    this.write( client, frame( `host`, { changed } ) )
                }

                for( const [ thread_id, thread_marker ] of Object.entries( threads ) ) {
                    if( ( client.sent.threads[ thread_id ] ?? null ) === thread_marker ) continue
                    client.sent.threads[ thread_id ] = thread_marker
                    this.write( client, frame( `thread:${ thread_id }`, { marker: thread_marker, thread_id } ) )
                }

                // Whatever else went out: the app may not listen to it (another thread's frame)
                if( now - client.last_beat >= this.heartbeat_ms ) {
                    client.last_beat = now
                    this.write( client, frame( `beat`, {} ) )
                }
            }
        } catch ( error ) {
            // A broken read must not kill the poll; the next tick retries
            log.warn( `Stream tick failed:`, error.message )
        }
    }

}
