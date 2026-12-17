import { readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { basename, dirname, extname, join, resolve, sep } from 'node:path'
import { brotliCompressSync, constants as zlib_constants, gzipSync } from 'node:zlib'
import { log } from 'mentie'
import { AccessStore, ApiKeyStore, cookie_value, LoginLimiter, SessionStore } from './auth.js'
import { artifact_prefixed, create_artifact_handler, is_artifact_target } from './artifacts.js'
import { BridgeStore } from './bridge.js'
import { REQUEST_ID, ATTACHMENT_MAX_BYTES } from './protocol.js'
import { StreamHub } from './stream.js'
import { security_headers } from './headers.js'

const COOKIE_NAME = `babysit_web_session`
const JSON_CONTENT_TYPE = `application/json; charset=utf-8`
const COMPRESS_MIN_BYTES = 1_024
const STATIC_RACY_WINDOW_MS = 50
const COMPRESSIBLE_EXTENSIONS = new Set( [ `.css`, `.html`, `.js`, `.json`, `.svg`, `.webmanifest` ] )
const MIME_TYPES = {
    '.css': `text/css; charset=utf-8`,
    '.html': `text/html; charset=utf-8`,
    '.js': `text/javascript; charset=utf-8`,
    '.json': JSON_CONTENT_TYPE,
    '.png': `image/png`,
    '.svg': `image/svg+xml`,
    '.webmanifest': `application/manifest+json`,
    '.woff2': `font/woff2`,
}
const MUTABLE_STATIC_FILES = new Set( [ `sw.js`, `manifest.webmanifest`, `icon.svg`, `icon-192.png`, `icon-512.png` ] )

// In-memory cache for static assets keyed by path, validated by `(ino, size, mtimeNs)`.
// Pre-compresses compressible assets lazily (brotli q6 / gzip level 6) and emits ETags.
const STATIC_CACHE = new Map()

const accepts_encoding = ( request, name ) => {
    const header = request?.headers?.[ `accept-encoding` ]
    if( typeof header !== `string` ) return false
    for( const part of header.split( `,` ) ) {
        const [ token, ...params ] = part.trim().toLowerCase().split( `;` )
        if( token.trim() !== name ) continue
        const q_param = params.find( p => p.trim().startsWith( `q=` ) )
        if( q_param && Number.parseFloat( q_param.trim().slice( 2 ) ) === 0 ) return false
        return true
    }
    return false
}

const etag_matches = ( header, etag ) => {
    if( typeof header !== `string` ) return false
    const strip_weak = tag => tag.trim().replace( /^W\//, `` )
    const target = strip_weak( etag )
    return header.split( `,` ).some( candidate => {
        const cleaned = candidate.trim()
        return cleaned === `*` || strip_weak( cleaned ) === target
    } )
}

// WeakMap caches serialized + gzipped buffers per immutable cached bridge object
// (host_file / thread) so repeated GETs skip both JSON.stringify and gzipSync.
const JSON_BUFFER_CACHE = new WeakMap()

const json = ( response, status_code, body, headers={}, request=null, { cacheable = false } = {} ) => {
    let entry = cacheable && body && typeof body === `object` ? JSON_BUFFER_CACHE.get( body ) : null
    if( !entry ) {
        entry = { raw: Buffer.from( JSON.stringify( body ) ), gz: null }
        if( cacheable && body && typeof body === `object` ) JSON_BUFFER_CACHE.set( body, entry )
    }
    const use_gzip = entry.raw.length >= COMPRESS_MIN_BYTES && accepts_encoding( request, `gzip` )
    if( use_gzip && !entry.gz ) entry.gz = gzipSync( entry.raw, { level: 4 } )
    const payload = use_gzip ? entry.gz : entry.raw
    response.writeHead( status_code, {
        ...security_headers,
        'Cache-Control': `no-store`,
        'Content-Type': JSON_CONTENT_TYPE,
        'Content-Length': payload.length,
        ...use_gzip ? { 'Content-Encoding': `gzip`, Vary: `Accept-Encoding` } : {},
        ...headers,
    } )
    response.end( payload )
}

const text = ( response, status_code, body ) => {
    response.writeHead( status_code, { ...security_headers, 'Cache-Control': `no-store`, 'Content-Type': `text/plain; charset=utf-8` } )
    response.end( body )
}

const request_body = ( request, maximum_bytes=17_408 ) => new Promise( ( resolve_body, reject_body ) => {
    const chunks = []
    let bytes = 0

    request.on( `data`, chunk => {
        bytes += chunk.length
        if( bytes <= maximum_bytes ) chunks.push( chunk )
    } )
    request.on( `end`, () => {
        if( bytes > maximum_bytes ) return reject_body( Object.assign( new Error( `Request body is too large` ), { status_code: 413 } ) )

        try {
            resolve_body( JSON.parse( Buffer.concat( chunks ).toString( `utf8` ) || `{}` ) )
        } catch {
            reject_body( Object.assign( new Error( `Request body must be valid JSON` ), { status_code: 400 } ) )
        }
    } )
    request.on( `error`, reject_body )
} )

// Raw (image) bodies: capped separately from JSON, and refused up front when declared too big
const raw_body = ( request, maximum_bytes ) => new Promise( ( resolve_body, reject_body ) => {
    const too_large = () => Object.assign( new Error( `Request body is too large` ), { status_code: 413 } )
    if( Number( request.headers[ `content-length` ] ) > maximum_bytes ) return reject_body( too_large() )

    const chunks = []
    let bytes = 0

    request.on( `data`, chunk => {
        bytes += chunk.length
        if( bytes <= maximum_bytes ) chunks.push( chunk )
    } )
    request.on( `end`, () => bytes > maximum_bytes ? reject_body( too_large() ) : resolve_body( Buffer.concat( chunks ) ) )
    request.on( `error`, reject_body )
} )

const forwarded_value = ( request, name ) => request.headers[ name ]?.split( `,` )[ 0 ]?.trim()

const request_origin = ( request, config ) => {
    if( config.public_origin ) return config.public_origin.origin

    const protocol = config.trust_proxy ? forwarded_value( request, `x-forwarded-proto` ) : null
    const host = config.trust_proxy ? forwarded_value( request, `x-forwarded-host` ) : null
    return `${ protocol || `http` }://${ host || request.headers.host }`
}

const valid_unsafe_origin = ( request, config ) => {
    const { origin } = request.headers
    if( !origin || origin !== request_origin( request, config ) ) return false

    if( !config.public_origin ) return true

    const host = config.trust_proxy ? forwarded_value( request, `x-forwarded-host` ) || request.headers.host : request.headers.host
    return host === config.public_origin.host
}

const secure_cookie = ( _, config ) => !config.allow_insecure_http

const client_address = ( request, config ) => {
    const forwarded_addresses = config.trust_proxy ? request.headers[ `x-forwarded-for` ]?.split( `,` ) : null
    return forwarded_addresses?.at( -1 )?.trim() || request.socket.remoteAddress || `unknown`
}

// SameSite=Strict is load-bearing for artifacts: the cookie is the only thing
// that opens an artifact page (/a/), and Strict keeps a cross-site link or
// embed from carrying it. Never relax this to Lax.
const session_cookie = ( token, request, config ) => [
    `${ COOKIE_NAME }=${ encodeURIComponent( token ) }`,
    `Path=/`,
    `HttpOnly`,
    `SameSite=Strict`,
    `Max-Age=${ Math.floor( config.session_ttl_ms / 1_000 ) }`,
    secure_cookie( request, config ) ? `Secure` : null,
].filter( Boolean ).join( `; ` )

const clear_cookie = ( request, config ) => [
    `${ COOKIE_NAME }=`,
    `Path=/`,
    `HttpOnly`,
    `SameSite=Strict`,
    `Max-Age=0`,
    secure_cookie( request, config ) ? `Secure` : null,
].filter( Boolean ).join( `; ` )

// The signature is keyed on the current access token, so a rotated token
// fails verification here without any explicit invalidation step.
const authenticated_session = ( request, sessions, access ) => sessions.get(
    cookie_value( request.headers.cookie, COOKIE_NAME ),
    access.current_access_id()
)

const static_path = ( pathname, static_dir ) => {
    const requested_path = pathname === `/` ? `index.html` : decodeURIComponent( pathname.slice( 1 ) )
    const path = resolve( static_dir, requested_path )
    return path.startsWith( `${ static_dir }${ sep }` ) ? path : null
}

const read_static_asset = asset_path => {
    let details
    try {
        details = statSync( asset_path, { bigint: true } )
    } catch {
        return null
    }
    if( !details.isFile() ) return null
    const key = `${ details.ino }:${ details.size }:${ details.mtimeNs }`
    const mtime_ms = Number( details.mtimeNs / 1_000_000n )
    const cached = STATIC_CACHE.get( asset_path )
    if( cached && cached.key === key ) return cached

    let raw
    try {
        raw = readFileSync( asset_path )
    } catch {
        STATIC_CACHE.delete( asset_path )
        return null
    }
    const entry = {
        key,
        // Weak ETag is valid across content-coding variants (RFC 9110 §8.8.3.3)
        etag: `W/"${ details.size }-${ details.mtimeNs }"`,
        raw,
        br: null,
        gz: null,
    }
    // Gate cache insertion on the racy-mtime window for all static files (incl. index.html / sw.js)
    if( Date.now() - mtime_ms > STATIC_RACY_WINDOW_MS ) {
        if( STATIC_CACHE.size >= 128 ) STATIC_CACHE.clear()
        STATIC_CACHE.set( asset_path, entry )
    } else {
        STATIC_CACHE.delete( asset_path )
    }
    return entry
}

const serve_static = ( request, response, pathname, config ) => {
    const requested_path = static_path( pathname, config.static_dir )
    let asset_path = requested_path
    let asset = requested_path ? read_static_asset( requested_path ) : null
    if( !asset ) {
        asset_path = resolve( config.static_dir, `index.html` )
        asset = read_static_asset( asset_path )
    }
    if( !asset ) return text( response, 404, `Not found` )

    const extension = extname( asset_path )
    const is_html = extension === `.html`
    const is_mutable = MUTABLE_STATIC_FILES.has( basename( asset_path ) )

    const compressible = COMPRESSIBLE_EXTENSIONS.has( extension ) && asset.raw.length >= COMPRESS_MIN_BYTES
    const base_headers = {
        ...security_headers,
        'Cache-Control': is_html ? `no-store` : is_mutable ? `no-cache` : `public, max-age=31536000, immutable`,
        'Content-Type': MIME_TYPES[ extension ] || `application/octet-stream`,
        ...!is_html ? { ETag: asset.etag } : {},
        ...compressible ? { Vary: `Accept-Encoding` } : {},
    }

    if( !is_html && etag_matches( request.headers[ `if-none-match` ], asset.etag ) ) {
        response.writeHead( 304, base_headers )
        return response.end()
    }

    let payload = asset.raw
    let encoding = null
    if( compressible ) {
        if( accepts_encoding( request, `br` ) ) {
            asset.br ||= brotliCompressSync( asset.raw, { params: { [ zlib_constants.BROTLI_PARAM_QUALITY ]: 6 } } )
            payload = asset.br
            encoding = `br`
        } else if( accepts_encoding( request, `gzip` ) ) {
            asset.gz ||= gzipSync( asset.raw, { level: 6 } )
            payload = asset.gz
            encoding = `gzip`
        }
    }

    response.writeHead( 200, {
        ...base_headers,
        'Content-Length': payload.length,
        ...encoding ? { 'Content-Encoding': encoding } : {},
    } )
    if( request.method === `HEAD` ) return response.end()
    response.end( payload )
}

const HOST_DOCUMENTS = { '/api/asks': `asks`, '/api/fleet': `fleet`, '/api/prefs': `prefs`, '/api/results': `results`, '/api/artifacts': `artifacts`, '/api/system': `system` }
const SESSION_ID = `([A-Za-z0-9-]+)`

/** GET endpoints, shared by browser sessions and API keys. */
const read_route = ( request, response, pathname, identity, { bridge, hub, revalidate } ) => {

    if( pathname === `/api/me` ) return json( response, 200, { role: identity.role }, {}, request )
    if( pathname === `/api/sessions` ) return json( response, 200, bridge.overview(), {}, request )
    if( pathname === `/api/status` ) return json( response, 200, bridge.status(), {}, request )

    if( pathname === `/api/stream` ) {
        if( hub.add( request, response, revalidate ) ) return
        return json( response, 503, { error: `Too many open streams` }, { 'Retry-After': `5` }, request )
    }

    // Host-published documents; absent until a dispatcher has published them
    if( HOST_DOCUMENTS[ pathname ] ) {
        const document = bridge.host_file( HOST_DOCUMENTS[ pathname ] )
        return document ? json( response, 200, document, {}, request, { cacheable: true } ) : json( response, 404, { error: `Not published yet` }, {}, request )
    }

    const thread_match = pathname.match( /^\/api\/threads\/([A-Za-z0-9-]+)$/ )
    if( thread_match ) {
        const thread = bridge.thread( thread_match[ 1 ] )
        return thread ? json( response, 200, thread, {}, request, { cacheable: true } ) : json( response, 404, { error: `Thread is unavailable` }, {}, request )
    }

    const session_match = pathname.match( new RegExp( `^/api/sessions/${ SESSION_ID }$` ) )
    if( session_match ) {
        const state = bridge.session( session_match[ 1 ] )
        if( !state ) return json( response, 404, { error: `Session is unavailable or stale` }, {}, request )
        // A report is the owner's side chat: read-only keys don't get its text
        const visible = identity.role === `write` ? state : ( ( { report, ...rest } ) => rest )( state )
        return json( response, 200, { pending: bridge.pending_for( state ), session: visible }, {}, request )
    }

    return json( response, 404, { error: `Not found` }, {}, request )

}

/**
 * POST endpoints for write keys. Each maps one body onto one bridge request;
 * `request_id` is the client's operation id, validated here and reused on retry.
 */
const write_route = async ( request, response, pathname, bridge ) => {

    const client_request_id = body => {
        if( body.request_id === undefined ) return undefined
        if( typeof body.request_id !== `string` || !REQUEST_ID.test( body.request_id ) ) throw Object.assign( new Error( `Invalid request id` ), { status_code: 400 } )
        return body.request_id
    }

    if( pathname === `/api/uploads` ) {
        // Cap = one image; bodies larger than that never buffer in full
        const bytes = await raw_body( request, ATTACHMENT_MAX_BYTES )
        return json( response, 201, bridge.store_upload( bytes, request.headers[ `content-type` ] || `` ) )
    }

    if( pathname === `/api/host` ) {
        const full_body = await request_body( request )
        const request_id = client_request_id( full_body )
        const { request_id: _, ...body } = full_body
        return json( response, 202, bridge.host_request( body, { request_id } ) )
    }

    const match = pathname.match( new RegExp( `^/api/sessions/${ SESSION_ID }/(messages|queue|keys|actions|report)$` ) )
    if( !match ) return json( response, 404, { error: `Not found` } )

    const state = bridge.session( match[ 1 ] )
    if( !state ) return json( response, 404, { error: `Session is unavailable or stale` } )

    const body = await request_body( request )
    const request_id = client_request_id( body )

    if( match[ 2 ] === `messages` ) return json( response, 202, bridge.send( { attachments: body.attachments, request_id, session: state, text: body.text } ) )
    if( match[ 2 ] === `keys` ) return json( response, 202, bridge.send_keys( { keys: body.keys, expect: body.expect, request_id, session: state } ) )
    if( match[ 2 ] === `queue` ) return json( response, 202, bridge.queue_op( { operation: body, request_id, session: state } ) )
    if( match[ 2 ] === `report` ) return json( response, 202, bridge.report( { context: body.context, question: body.question, request_id, session: state } ) )

    return json( response, 202, bridge.act( { action: body.action, request_id, session: state } ) )

}

// `Authorization: Bearer <key>` — null when the header carries no bearer token
const bearer_token = request => request.headers.authorization?.match( /^Bearer\s+(\S+)$/i )?.[ 1 ] || null

const api_route = async ( request, response, pathname, stores, config ) => {
    const { access, api_keys, bridge, hub, limiter, sessions } = stores

    // API keys: stateless and read-only, so no cookie, renewal or origin check
    const bearer = bearer_token( request )
    if( bearer ) {
        if( !api_keys.authenticate( bearer ) ) return json( response, 401, { error: `Invalid API key` } )
        if( request.method !== `GET` ) return json( response, 403, { error: `API keys are read-only` } )
        return read_route( request, response, pathname, { role: `read` }, { bridge, hub, revalidate: () => api_keys.authenticate( bearer ) } )
    }

    if( request.method === `POST` && !valid_unsafe_origin( request, config ) ) return json( response, 403, { error: `Origin is not allowed` } )

    if( request.method === `POST` && pathname === `/api/login` ) {
        if( !limiter.consume( client_address( request, config ) ) ) return json( response, 429, { error: `Too many login attempts. Try again shortly.` } )

        const body = await request_body( request )
        const identity = access.authenticate( typeof body.token === `string` ? body.token : `` )
        if( !identity ) return json( response, 401, { error: `Invalid access key` } )
        if( secure_cookie( request, config ) && new URL( request_origin( request, config ) ).protocol !== `https:` ) {
            return json( response, 400, { error: `HTTPS is required. Set BABYSIT_WEB_ALLOW_INSECURE_HTTP=1 only for local development.` } )
        }

        const token = sessions.create( identity )
        return json( response, 200, { role: identity.role }, { 'Set-Cookie': session_cookie( token, request, config ) } )
    }

    const identity = authenticated_session( request, sessions, access )
    if( !identity ) return json( response, 401, { error: `Authentication required` } )

    // Sliding expiry: any authenticated call past half-life carries a fresh
    // cookie, so an open (polling) app never lapses. Logout's own clearing
    // Set-Cookie, passed to writeHead, takes precedence over this one.
    if( sessions.needs_renewal( identity ) ) response.setHeader( `Set-Cookie`, session_cookie( sessions.create( identity ), request, config ) )

    if( request.method === `POST` && pathname === `/api/logout` ) {
        sessions.delete( identity )
        return json( response, 200, { ok: true }, { 'Set-Cookie': clear_cookie( request, config ) } )
    }

    if( request.method === `GET` ) {
        return read_route( request, response, pathname, identity, { bridge, hub, revalidate: () => !!authenticated_session( request, sessions, access ) } )
    }

    if( request.method === `POST` ) {
        if( identity.role !== `write` ) return json( response, 403, { error: `This access key is read-only` } )
        return write_route( request, response, pathname, bridge )
    }

    return json( response, 404, { error: `Not found` } )
}

/**
 * Creates the production HTTP server with injectable configuration for tests.
 * @param {Object} config - Validated server configuration
 * @returns {import('node:http').Server} HTTP server
 */
export const create_app = config => {
    const bridge = new BridgeStore( config )
    const stores = {
        access: new AccessStore( config.access_file ),
        api_keys: new ApiKeyStore( config.api_keys_file || join( dirname( config.access_file ), `api-keys.json` ) ),
        bridge,
        hub: new StreamHub( bridge, { heartbeat_ms: config.stream_heartbeat_ms, max_clients: config.stream_max_clients, tick_ms: config.stream_tick_ms } ),
        limiter: new LoginLimiter( { limit: config.login_limit, window_ms: config.login_window_ms } ),
        sessions: new SessionStore( config.session_ttl_ms ),
    }
    stores.artifacts = create_artifact_handler( {
        access: stores.access,
        api_keys: stores.api_keys,
        bearer_of: bearer_token,
        bridge,
        origin_of: request => request_origin( request, config ),
        session_of: request => authenticated_session( request, stores.sessions, stores.access ),
        sessions: stores.sessions,
        state_dir: config.state_dir,
    } )

    const server = createServer( async ( request, response ) => {

        // Artifacts first, outside the app's try: agent content must never
        // meet security_headers or the app catch-all below. The handler has
        // its own catch that only answers with artifact headers.
        if( is_artifact_target( request.url ) ) return stores.artifacts.handle( request, response ).catch( () => response.destroy() )

        try {
            const url = new URL( request.url, `http://localhost` )

            // Dot-segment tricks (`/x/../a/…`) normalise into /a/ here: still no app headers
            if( artifact_prefixed( url.pathname ) ) return stores.artifacts.not_found( request, response )

            if( url.pathname === `/healthz` ) return text( response, 200, `ok\n` )
            if( url.pathname.startsWith( `/api/` ) ) return await api_route( request, response, url.pathname, stores, config )
            if( ![ `GET`, `HEAD` ].includes( request.method ) ) return text( response, 405, `Method not allowed` )
            return serve_static( request, response, url.pathname, config )
        } catch ( error ) {
            const status_code = error.status_code || 500
            if( status_code === 500 ) log.error( `Request failed:`, error )
            return json( response, status_code, { error: status_code === 500 ? `Internal server error` : error.message } )
        }
    } )

    // Open event streams would hold close() forever: end them first
    const close = server.close.bind( server )
    server.close = callback => {
        stores.hub.close()
        return close( callback )
    }

    return server
}
