import { readFileSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { basename, dirname, extname, join, resolve, sep } from 'node:path'
import { brotliCompressSync, brotliDecompressSync, constants as zlib_constants, gzipSync } from 'node:zlib'
import { log } from 'mentie'
import { AccessStore, ApiKeyStore, cookie_value, LoginLimiter, public_user, SessionStore } from './auth.js'
import { artifact_prefixed, create_artifact_handler, is_artifact_target } from './artifacts.js'
import { BridgeStore } from './bridge.js'
import { chunks_of, encode } from './delta.js'
import { make_lock, PASSWORD_LENGTH } from './link_lock.js'
import { REQUEST_ID } from './protocol.js'
import { scope } from './scope.js'
import { newest } from './newest.js'
import { StreamHub } from './stream.js'
import { serve_picture } from './pictures.js'
import { serve_image } from './images.js'
import { serve_recording } from './voice.js'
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

// Per immutable cached bridge object (host_file / thread): serialized and compressed
// buffers, and its delta chunks, so repeated GETs skip all of that work.
const JSON_BUFFER_CACHE = new WeakMap()
const CHUNK_CACHE = new WeakMap()

// Fast and still a fifth smaller than gzip
const JSON_BROTLI = { params: { [ zlib_constants.BROTLI_PARAM_QUALITY ]: 4 } }
const HAVE = /^[0-9a-z]*$/

const chunks_for = ( body, cacheable ) => {
    if( !cacheable ) return chunks_of( body )
    if( !CHUNK_CACHE.has( body ) ) CHUNK_CACHE.set( body, chunks_of( body ) )
    return CHUNK_CACHE.get( body )
}

const json = ( response, status_code, body, headers={}, request=null, { cacheable = false } = {} ) => {

    // The app lists what it holds of this document (`X-Have`): send references for that (delta.js)
    const have = status_code === 200 ? request?.headers?.[ `x-have` ] : undefined
    const delta = have && HAVE.test( have ) ? encode( body, have, chunks_for( body, cacheable ) ) : null
    if( delta ) return json( response, status_code, delta.body, { ...headers, 'X-Delta': delta.check }, { headers: { 'accept-encoding': request.headers[ `accept-encoding` ] } } )

    let entry = cacheable && body && typeof body === `object` ? JSON_BUFFER_CACHE.get( body ) : null
    if( !entry ) {
        entry = { raw: Buffer.from( JSON.stringify( body ) ) }
        if( cacheable && body && typeof body === `object` ) JSON_BUFFER_CACHE.set( body, entry )
    }
    const encoding = entry.raw.length < COMPRESS_MIN_BYTES ? null : [ `br`, `gzip` ].find( name => accepts_encoding( request, name ) )
    if( encoding ) entry[ encoding ] ||= encoding === `br` ? brotliCompressSync( entry.raw, JSON_BROTLI ) : gzipSync( entry.raw, { level: 4 } )
    const payload = encoding ? entry[ encoding ] : entry.raw
    response.writeHead( status_code, {
        ...security_headers,
        'Cache-Control': `no-store`,
        'Content-Type': JSON_CONTENT_TYPE,
        'Content-Length': payload.length,
        ...encoding ? { 'Content-Encoding': encoding, Vary: `Accept-Encoding` } : {},
        ...headers,
    } )
    response.end( payload )

}

const text = ( response, status_code, body ) => {
    response.writeHead( status_code, { ...security_headers, 'Cache-Control': `no-store`, 'Content-Type': `text/plain; charset=utf-8` } )
    response.end( body )
}

const BODY_TIMEOUT_MS = 60_000

// A full-length message plus the names of its files, under the host's MAX_REQUEST_BYTES
const MAX_MESSAGE_BODY = 30_000
const request_body = ( request, maximum_bytes=17_408 ) => new Promise( ( resolve_body, reject_body ) => {
    const chunks = []
    let bytes = 0

    // Only file uploads get the server's long request timeout
    const timer = setTimeout( () => {
        reject_body( Object.assign( new Error( `Request took too long` ), { status_code: 408 } ) )
        request.destroy()
    }, BODY_TIMEOUT_MS )
    request.on( `close`, () => clearTimeout( timer ) )

    request.on( `data`, chunk => {
        bytes += chunk.length
        if( bytes <= maximum_bytes ) chunks.push( chunk )
    } )
    request.on( `end`, () => {
        clearTimeout( timer )
        if( bytes > maximum_bytes ) return reject_body( Object.assign( new Error( `Request body is too large` ), { status_code: 413 } ) )

        try {
            resolve_body( JSON.parse( Buffer.concat( chunks ).toString( `utf8` ) || `{}` ) )
        } catch {
            reject_body( Object.assign( new Error( `Request body must be valid JSON` ), { status_code: 400 } ) )
        }
    } )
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

// Secure cookies would never come back over plain HTTP
const lacks_https = ( request, config ) => secure_cookie( request, config ) && !/^https:/i.test( request_origin( request, config ) )

// Stricter, for the public password form only (login checks its Origin): with an https public
// origin a proxy may still pass on http visitors. Browsers send Sec-Fetch-* over https alone,
// which clears an inner proxy that says `http` about its own hop behind a tunnel
const visitor_lacks_https = ( request, config ) => lacks_https( request, config ) || Boolean(
    secure_cookie( request, config ) && !request.headers[ `sec-fetch-site` ]
    && forwarded_value( request, `x-forwarded-proto` )?.toLowerCase() === `http`
)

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

// The signature is keyed on that person's current token, so a rotated token
// (or a disabled colleague) fails verification here without any explicit
// invalidation step, and only for them.
const authenticated_session = ( request, sessions, access ) => sessions.get(
    cookie_value( request.headers.cookie, COOKIE_NAME ),
    user => access.identity( user )
)

// Who is logged in, as the app sees it (`/api/me`, login and invite replies)
const me = identity => ( { id: identity.user, name: identity.name, admin: identity.admin, grants: identity.admin ? null : identity.grants } )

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

// The build leaves a `.br` beside big files: slower to make than a request can wait for, a tenth smaller
const prebuilt_brotli = ( asset_path, { raw } ) => {
    try {
        const packed = readFileSync( `${ asset_path }.br` )
        return brotliDecompressSync( packed ).equals( raw ) ? packed : null
    } catch {
        return null
    }
}

const serve_static = ( request, response, pathname, config ) => {
    const requested_path = static_path( pathname, config.static_dir )
    let asset_path = requested_path
    let asset = requested_path ? read_static_asset( requested_path ) : null
    // A part of an older version: gone, not the app's page (later.jsx loads the new version then)
    if( !asset && pathname.startsWith( `/assets/` ) ) return text( response, 404, `Not found` )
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
            asset.br ||= prebuilt_brotli( asset_path, asset ) || brotliCompressSync( asset.raw, { params: { [ zlib_constants.BROTLI_PARAM_QUALITY ]: 6 } } )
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

const HOST_DOCUMENTS = { '/api/asks': `asks`, '/api/fleet': `fleet`, '/api/prefs': `prefs`, '/api/results': `results`, '/api/artifacts': `artifacts`, '/api/system': `system`, '/api/files': `files`, '/api/usage-stats': `usage_stats`, '/api/recent-threads': `recent_threads`, '/api/launch-queue': `launch_queue`, '/api/voice': `voice` }
const SESSION_ID = `([A-Za-z0-9-]+)`

/**
 * GET endpoints, shared by browser sessions and API keys. `view` is the
 * identity's scoped bridge (scope.js): every read here is already filtered.
 */
const read_route = ( request, response, pathname, identity, { access, query, view, hub, revalidate } ) => {

    if( pathname === `/api/me` ) return json( response, 200, { role: identity.role, user: me( identity ) }, {}, request )
    if( pathname === `/api/sessions` ) return json( response, 200, view.overview(), {}, request )
    if( pathname === `/api/status` ) return json( response, 200, view.status(), {}, request )

    // Colleagues for the admin console; never a hash
    if( pathname === `/api/users` ) {
        if( !identity.admin ) return json( response, 403, { error: `Only the admin can list users` }, {}, request )
        return json( response, 200, { users: access.colleagues().map( public_user ) }, {}, request )
    }

    if( pathname === `/api/stream` ) {
        if( hub.add( request, response, view, revalidate, { delta: query.has( `delta` ) } ) ) return
        return json( response, 503, { error: `Too many open streams` }, { 'Retry-After': `5` }, request )
    }

    // Host-published documents; absent until a dispatcher has published them
    if( HOST_DOCUMENTS[ pathname ] ) {
        const document = view.host_file( HOST_DOCUMENTS[ pathname ] )
        return document ? json( response, 200, document, {}, request, { cacheable: true } ) : json( response, 404, { error: `Not published yet` }, {}, request )
    }

    const thread_match = pathname.match( /^\/api\/threads\/([A-Za-z0-9-]+)$/ )
    if( thread_match ) {
        // `?newest`: only the last entries, older ones when someone asks for them
        const whole = view.thread( thread_match[ 1 ] )
        const thread = whole && query.has( `newest` ) ? newest( whole, { from: query.get( `from` ), since: Number( query.get( `since` ) ) } ) : whole
        return thread ? json( response, 200, thread, {}, request, { cacheable: thread === whole } ) : json( response, 404, { error: `Thread is unavailable` }, {}, request )
    }

    const session_match = pathname.match( new RegExp( `^/api/sessions/${ SESSION_ID }$` ) )
    if( session_match ) {
        const state = view.session( session_match[ 1 ] )
        if( !state ) return json( response, 404, { error: `Session is unavailable or stale` }, {}, request )
        // A report is the owner's side chat: read-only keys don't get its text
        const shown = identity.role === `write` ? state : ( ( { report, ...rest } ) => rest )( state )
        return json( response, 200, { pending: view.pending_for( state ), session: shown }, {}, request )
    }

    return json( response, 404, { error: `Not found` }, {}, request )

}

// `user` is stamped from the login; a body naming one is a bug or a forgery
const without_user = body => {
    if( body && Object.hasOwn( body, `user` ) ) throw Object.assign( new Error( `The server sets the user; remove it from the request` ), { status_code: 400 } )
    return body
}

/**
 * A public link's password becomes its verifier here: the plaintext never
 * reaches the request spool, so no file on the host ever holds it.
 */
const with_lock = async ( { password, ...body } ) => {
    if( Object.hasOwn( body, `lock` ) ) throw Object.assign( new Error( `Send a password; the server hashes it` ), { status_code: 400 } )
    if( password === undefined ) return body
    // Slow on purpose, so only for the two requests that take one
    if( ![ `artifact publicize`, `public_link protect` ].includes( `${ body.kind } ${ body.op }` ) ) throw Object.assign( new Error( `This request takes no password` ), { status_code: 400 } )
    const lock = await make_lock( password )
    if( !lock ) throw Object.assign( new Error( `A password has ${ PASSWORD_LENGTH.min } to ${ PASSWORD_LENGTH.max } characters` ), { status_code: 400 } )
    return { ...body, lock }
}

/**
 * POST endpoints for write keys. Each maps one body onto one bridge request;
 * `request_id` is the client's operation id, validated here and reused on retry.
 * `view` stamps `user` on every request and only finds sessions this person can see.
 */
const write_route = async ( request, response, pathname, view, identity ) => {

    const client_request_id = body => {
        if( body.request_id === undefined ) return undefined
        if( typeof body.request_id !== `string` || !REQUEST_ID.test( body.request_id ) ) throw Object.assign( new Error( `Invalid request id` ), { status_code: 400 } )
        return body.request_id
    }

    if( pathname === `/api/uploads` ) {
        return json( response, 201, await view.receive_upload( request ) )
    }

    const discarded = pathname.match( /^\/api\/uploads\/([0-9a-f-]{36})\/discard$/ )
    if( discarded ) return json( response, 200, view.discard_upload( discarded[ 1 ] ) )

    if( pathname === `/api/host` ) {
        const full_body = without_user( await request_body( request, MAX_MESSAGE_BODY ) )
        const request_id = client_request_id( full_body )
        const { request_id: _, signed_in_as, ...body } = full_body
        // Another tab changed the login: a recording made before that is not this person's
        if( signed_in_as !== undefined && signed_in_as !== identity.user ) return json( response, 409, { error: `Signed in as someone else` } )
        return json( response, 202, view.host_request( await with_lock( body ), { request_id } ) )
    }

    const match = pathname.match( new RegExp( `^/api/sessions/${ SESSION_ID }/(messages|queue|keys|actions|report)$` ) )
    if( !match ) return json( response, 404, { error: `Not found` } )

    // Someone else's session is simply not there
    const state = view.session( match[ 1 ] )
    if( !state ) return json( response, 404, { error: `Session is unavailable or stale` } )

    const body = without_user( await request_body( request, [ `messages`, `queue` ].includes( match[ 2 ] ) ? MAX_MESSAGE_BODY : undefined ) )
    const request_id = client_request_id( body )

    if( match[ 2 ] === `messages` ) return json( response, 202, view.send( { attachments: body.attachments, request_id, session: state, text: body.text } ) )
    if( match[ 2 ] === `keys` ) return json( response, 202, view.send_keys( { keys: body.keys, expect: body.expect, request_id, session: state } ) )
    if( match[ 2 ] === `queue` ) return json( response, 202, view.queue_op( { operation: body, request_id, session: state } ) )
    if( match[ 2 ] === `report` ) return json( response, 202, view.report( { context: body.context, question: body.question, request_id, session: state } ) )

    return json( response, 202, view.act( { action: body.action, request_id, session: state } ) )

}

const sha256_hex = value => createHash( `sha256` ).update( value ).digest( `hex` )
const http_error = ( message, status_code ) => Object.assign( new Error( message ), { status_code } )
const sleep = ms => new Promise( resolve_sleep => setTimeout( resolve_sleep, ms ) )

/**
 * Turn an invite link into a login. The browser made the colleague's token
 * and sends it with the invite; only their hashes go to the host, which
 * checks the invite (expiry, reuse) and writes the token hash to users.json.
 * We watch users.json for it, and the host's result for a refusal.
 * @param {Object} body - `{ invite, token }`
 * @param {Object} stores - `{ access, bridge, timeout_ms }`
 * @returns {Promise<Object>} The colleague's identity
 */
const accept_invite = async ( { invite, token } = {}, { access, bridge, timeout_ms = 10_000 } ) => {

    if( typeof invite !== `string` || !invite || invite.length > 256 ) throw http_error( `This invite link is incomplete. Open it again from the message you got.`, 400 )
    if( typeof token !== `string` || token.length < 16 || token.length > 256 ) throw http_error( `Invalid access key`, 400 )

    const token_sha256 = sha256_hex( token )
    // No `user`: nobody is logged in yet (the host allows user_accept without one)
    const { request_id } = bridge.host_request( { kind: `user_accept`, invite_sha256: sha256_hex( invite ), token_sha256 } )

    const deadline = Date.now() + timeout_ms
    while( Date.now() < deadline ) {
        const identity = access.identity_for_hash( token_sha256 )
        if( identity ) return identity

        // The host refused (expired, used, disabled): its message is meant for people
        const result = bridge.host_file( `results` )?.results?.find( entry => entry?.request_id === request_id )
        if( result?.state === `failed` ) throw http_error( result.message || `This invite could not be accepted`, 400 )

        await sleep( 200 )
    }

    throw http_error( `Babysit did not answer in time. Try the invite link again in a moment.`, 504 )

}

// `Authorization: Bearer <key>` — null when the header carries no bearer token
const bearer_token = request => request.headers.authorization?.match( /^Bearer\s+(\S+)$/i )?.[ 1 ] || null

// A repository's picture, for whoever sees that repository; nothing for any other path
const picture_route = async ( request, response, pathname, { view, state_dir } ) => {
    const [ , name ] = [ `GET`, `HEAD` ].includes( request.method ) && pathname.match( /^\/api\/pictures\/([^/]+)$/ ) || []
    if( !name ) return false
    const found = await serve_picture( request, response, { name, state_dir, pictures: view.host_file( `fleet` )?.pictures } )
    if( !found ) json( response, 404, { error: `This picture was replaced` } )
    return true
}

const api_route = async ( request, response, { pathname, searchParams: query }, stores, config ) => {
    const { access, api_keys, bridge, hub, limiter, sessions } = stores

    // API keys: stateless and read-only, so no cookie, renewal or origin check
    const bearer = bearer_token( request )
    if( bearer ) {
        const key_identity = api_keys.authenticate( bearer )
        if( !key_identity ) return json( response, 401, { error: `Invalid API key` } )
        if( request.method !== `GET` ) return json( response, 403, { error: `API keys are read-only` } )
        const key_view = scope( bridge, key_identity )
        if( await picture_route( request, response, pathname, { view: key_view, state_dir: bridge.state_dir } ) ) return
        // Streams re-read the key every tick: a removed key ends them
        const revalidate = () => {
            const current = api_keys.authenticate( bearer )
            return current ? scope( bridge, current ) : null
        }
        return read_route( request, response, pathname, key_identity, { access, query, view: key_view, hub, revalidate } )
    }

    if( request.method === `POST` && !valid_unsafe_origin( request, config ) ) return json( response, 403, { error: `Origin is not allowed` } )

    const needs_https = () => lacks_https( request, config )
    const https_required = () => json( response, 400, { error: `HTTPS is required. Set BABYSIT_WEB_ALLOW_INSECURE_HTTP=1 only for local development.` } )
    const log_in = identity => json( response, 200, { role: identity.role, user: me( identity ) }, { 'Set-Cookie': session_cookie( sessions.create( identity ), request, config ) } )

    // Any valid token: the admin's or a colleague's
    if( request.method === `POST` && pathname === `/api/login` ) {
        if( !limiter.consume( client_address( request, config ) ) ) return json( response, 429, { error: `Too many login attempts. Try again shortly.` } )

        const body = await request_body( request )
        const identity = access.authenticate( typeof body.token === `string` ? body.token : `` )
        if( !identity ) return json( response, 401, { error: `Invalid access key` } )
        return needs_https() ? https_required() : log_in( identity )
    }

    // Accept an invite: no cookie yet, so it shares the login rate limit
    if( request.method === `POST` && pathname === `/api/invite` ) {
        if( !limiter.consume( client_address( request, config ) ) ) return json( response, 429, { error: `Too many attempts. Try again shortly.` } )
        if( needs_https() ) return https_required()

        const body = await request_body( request )
        const identity = await accept_invite( body, { access, bridge, timeout_ms: config.invite_timeout_ms } )
        return log_in( identity )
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

    // Everything past here sees the bridge only through this person's view
    const view = scope( bridge, identity )

    // Somebody's voice: not for read-only logins or API keys
    const recording = [ `GET`, `HEAD` ].includes( request.method ) && identity.role === `write` && pathname.match( /^\/api\/voice\/([^/]+)$/ )
    if( recording ) {
        const found = await serve_recording( request, response, { id: recording[ 1 ], state_dir: bridge.state_dir, plays: view.sees } )
        return found || json( response, 404, { error: `This recording is deleted` } )
    }

    // Part of a message, so whoever reads the message may see it, also on a read-only login
    const image = [ `GET`, `HEAD` ].includes( request.method ) && pathname.match( /^\/api\/images\/([^/]+)$/ )
    if( image ) {
        const found = await serve_image( request, response, { id: image[ 1 ], state_dir: bridge.state_dir, sees: view.sees } )
        return found || json( response, 404, { error: `This image is no longer stored` } )
    }

    if( await picture_route( request, response, pathname, { view, state_dir: bridge.state_dir } ) ) return

    if( request.method === `GET` ) {
        // Streams rebuild this person's view from the current access files every
        // tick: rotated, disabled or re-invited ends theirs, a grants edit applies live
        const revalidate = () => {
            const current = authenticated_session( request, sessions, access )
            return current?.user === identity.user ? scope( bridge, current ) : null
        }
        return read_route( request, response, pathname, identity, { access, query, view, hub, revalidate } )
    }

    if( request.method === `POST` ) {
        if( identity.role !== `write` ) return json( response, 403, { error: `This access key is read-only` } )
        return write_route( request, response, pathname, view, identity )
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
        client_of: request => client_address( request, config ),
        lacks_https: request => visitor_lacks_https( request, config ),
        origin_of: request => request_origin( request, config ),
        session_of: request => authenticated_session( request, stores.sessions, stores.access ),
        secure_cookie: request => secure_cookie( request, config ),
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
            if( url.pathname.startsWith( `/api/` ) ) return await api_route( request, response, url, stores, config )
            if( ![ `GET`, `HEAD` ].includes( request.method ) ) return text( response, 405, `Method not allowed` )
            return serve_static( request, response, url.pathname, config )
        } catch ( error ) {
            const status_code = error.status_code || 500
            if( status_code === 500 ) log.error( `Request failed:`, error )
            return json( response, status_code, { error: status_code === 500 ? `Internal server error` : error.message } )
        }
    } )

    // Node's default (5 min per request) would cut off a big file on a slow connection
    server.requestTimeout = 30 * 60_000
    // Node's 5 s makes nearly every tap open a new connection, a round trip extra. Longer than
    // the minute proxies keep theirs, so they never send into one that just closed
    server.keepAliveTimeout = 75_000

    // Open event streams would hold close() forever: end them first
    const close = server.close.bind( server )
    server.close = callback => {
        stores.hub.close()
        return close( callback )
    }

    return server
}
