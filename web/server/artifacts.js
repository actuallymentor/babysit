/**
 * Serving agent-made artifacts: `/a/<id>/…` (logged in) and `/p/<public_id>/…` (public links).
 *
 * THE ONE RULE: every response this module writes for agent content — every
 * status, HEAD, redirects, errors, stream failures — carries ONLY the
 * artifact header set (`artifact_headers`), never the app's `security_headers`.
 * The artifact CSP's `sandbox` gives agent pages an opaque origin; one
 * response without it would let an agent page script the app (which types
 * into every agent terminal).
 *
 * Four server-generated pages are the deliberate exceptions, and contain no
 * agent-controlled markup: the 401 login interstitial, the public shell, the
 * password page and the refresh before it (`knock_again`).
 * They go through `app_page` and nothing else does.
 *
 * Auth model (see .notes/ARTIFACTS_CONTRACT.md):
 * - An `--ask` page opened as its own tab 302s to the app (`/?artifact=<id>`): the
 *   trusted viewer around the same sandboxed frame, so its answers can be submitted.
 * - `/a/<id>/<path>` needs the session cookie (or a read-only Bearer key, which
 *   gets downloads only) and 302s to `/a/<id>/~<viewkey>/<path>`.
 * - Under a view key subresources load without a cookie (the sandboxed page
 *   sends none), but `.html` pages still need the cookie.
 * - View key = `<family>.<exp_base36>.<hmac_b64url>`, HMAC-SHA256 with a random
 *   per-process secret over `id|family|access_id|exp`. Logout (family revoked),
 *   token rotation (access id changes) and restarts (new secret) kill keys.
 * - Multi-user: the access id is the viewer's own, so a key names its viewer.
 *   Logged-in views (cookie or key) see only artifacts they own (admin: all);
 *   anyone else gets the same 404 as an unknown id. Public links stay public.
 *
 * Public links behind a password (`link.lock`, see .notes/PUBLIC_PASSWORDS.md):
 * - Opened by the unlock cookie the password page sets, or by any Babysit login.
 * - The sandboxed page sends no cookie, so its files load under a path key, as
 *   above: `/p/<public_id>/raw/~<key>/<path>`.
 * - Cookie and path key are HMACs keyed on the verifier: a new password ends
 *   both, a restart neither. They differ, so a key copied from a URL is no cookie.
 * - A path key is a bearer credential for this snapshot (≤12 h), and the page can
 *   read its own. The document rule only stops a pasted URL from opening for others.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { createGzip } from 'node:zlib'
import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { extname, join, resolve, sep } from 'node:path'
import { log } from 'mentie'
import { cookie_value, LoginLimiter } from './auth.js'
import { opens_lock } from './link_lock.js'
import { ARTIFACT_ID } from './protocol.js'
import { security_headers } from './headers.js'
import { visible } from './scope.js'

// Text that shrinks, and is big enough to be worth it
const PACKABLE = /^(text\/|application\/(json|javascript|xml)|image\/svg)/
const PACK_MIN_BYTES = 1_024


// ── Constants ────────────────────────────────────────────────────────

const VIEW_KEY_TTL_MS = 12 * 60 * 60_000

// `~<family>.<exp_base36>.<hmac>`: family is base64url (auth.js), hmac is a sha256 in base64url
const VIEW_KEY = /^~([A-Za-z0-9_-]{8,64})\.([0-9a-z]{1,10})\.([A-Za-z0-9_-]{43})$/

// Password-protected public links
const UNLOCK_COOKIE = `babysit_unlock`
const UNLOCK_TTL_MS = 12 * 60 * 60_000
const UNLOCK_TOKEN = /^([0-9a-z]{1,10})\.([A-Za-z0-9_-]{43})$/
const MAX_FORM_BYTES = 4_096
// Wrong guesses a minute: one visitor on one link, then everyone together on that link
const GUESSES = { visitor: 8, link: 30, window_ms: 60_000 }
// Each check costs ~32 MiB and a thread that file reads need too
const MAX_CHECKS = 2

// Inline types; everything else downloads. Only `.html` renders as a page:
// `.htm`/`.xhtml` and unknown types are attachments.
const INLINE_TYPES = {
    '.html': `text/html; charset=utf-8`,
    '.css': `text/css; charset=utf-8`,
    '.js': `text/javascript; charset=utf-8`,
    '.mjs': `text/javascript; charset=utf-8`,
    '.json': `application/json; charset=utf-8`,
    '.map': `application/json; charset=utf-8`,
    '.wasm': `application/wasm`,
    // SVG may script, but only inside the same CSP sandbox as any page
    '.svg': `image/svg+xml`,
    '.png': `image/png`,
    '.jpg': `image/jpeg`,
    '.jpeg': `image/jpeg`,
    '.gif': `image/gif`,
    '.webp': `image/webp`,
    '.avif': `image/avif`,
    '.ico': `image/x-icon`,
    '.woff': `font/woff`,
    '.woff2': `font/woff2`,
    '.ttf': `font/ttf`,
    '.otf': `font/otf`,
    '.mp4': `video/mp4`,
    '.webm': `video/webm`,
    '.mp3': `audio/mpeg`,
    '.wav': `audio/wav`,
    '.ogg': `audio/ogg`,
    '.txt': `text/plain; charset=utf-8`,
    '.md': `text/plain; charset=utf-8`,
    '.csv': `text/plain; charset=utf-8`,
}

// Attachment-only types that still deserve an honest Content-Type
const ATTACHMENT_TYPES = { '.pdf': `application/pdf` }

// Missing / wrong-kind paths: a 404, not a server error
const NOT_FOUND_CODES = new Set( [ `ENOENT`, `ENOTDIR`, `ELOOP`, `EISDIR`, `ENAMETOOLONG` ] )


// ── Helpers ──────────────────────────────────────────────────────────

const http_error = ( status_code, message ) => Object.assign( new Error( message ), { status_code } )

const escape_html = value => String( value ).replace( /[&<>"']/g, character => `&#${ character.charCodeAt( 0 ) };` )

// Only a plain scheme://host[:port] may reach the CSP; anything odd collapses to 'self'
const csp_origin = origin => {
    try {
        const parsed = new URL( origin )
        const safe = [ `http:`, `https:` ].includes( parsed.protocol ) && /^[A-Za-z0-9.:[\]-]+$/.test( parsed.host )
        return safe ? parsed.origin : `'self'`
    } catch {
        return `'self'`
    }
}

/**
 * The artifact header set — the only headers agent content ever gets.
 * @param {string} origin - Public or request origin, for the CSP tokens
 * @param {Object} [options]
 * @param {boolean} [options.cors] - ACAO * (view-key and public paths only)
 * @param {boolean} [options.robots] - X-Robots-Tag noindex (public paths)
 * @returns {Object} Headers
 */
export const artifact_headers = ( origin, { cors=false, robots=false, framed_only=false }={} ) => {
    const self = csp_origin( origin )
    const policy = [
        `sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads`,
        `default-src ${ self } data: blob:`,
        `script-src ${ self } 'unsafe-inline' 'unsafe-eval' blob: https:`,
        `style-src ${ self } 'unsafe-inline' https:`,
        `img-src ${ self } data: blob: https:`,
        `font-src ${ self } data: https:`,
        `media-src ${ self } data: blob: https:`,
        `connect-src ${ self } https:`,
        `frame-src ${ self } data: blob:`,
        `base-uri 'none'`,
        // Key-only pages (no cookie): only Babysit itself may frame them
        ...framed_only ? [ `frame-ancestors ${ self }` ] : [],
    ].join( `; ` )

    return {
        'Content-Security-Policy': policy,
        'X-Content-Type-Options': `nosniff`,
        'Referrer-Policy': `no-referrer`,
        'Cache-Control': `no-store`,
        'Cross-Origin-Resource-Policy': `cross-origin`,
        ...cors && { 'Access-Control-Allow-Origin': `*` },
        ...robots && { 'X-Robots-Tag': `noindex, nofollow` },
    }
}

/** Is this (raw or normalised) path under /a or /p? */
export const artifact_prefixed = path => [ `/a`, `/p` ].includes( path ) || path.startsWith( `/a/` ) || path.startsWith( `/p/` )

// The undecoded path of a request target (origin-form, or absolute-form via a proxy)
const raw_path = target => {
    if( typeof target !== `string` ) return null
    if( target.startsWith( `/` ) ) return target.split( `?` )[ 0 ]
    try {
        return new URL( target ).pathname
    } catch {
        return null
    }
}

/** Does this raw request target belong to the artifact handler? Never throws. */
export const is_artifact_target = target => {
    const path = raw_path( target )
    return path !== null && artifact_prefixed( path )
}

const raw_query = target => {
    const index = target.indexOf( `?` )
    return index === -1 ? `` : target.slice( index )
}

/**
 * Decode raw path segments strictly. Throws 400 on bad encoding, 404 on
 * anything that could step outside the store. A trailing `/` means directory.
 * @param {string[]} raw_segments - Undecoded segments
 * @returns {{ path: string, directory: boolean }} Relative path ('' = root)
 */
const decode_segments = raw_segments => {
    const directory = raw_segments.length === 0 || raw_segments.at( -1 ) === ``
    const parts = directory ? raw_segments.slice( 0, -1 ) : raw_segments

    const decoded = parts.map( segment => {
        try {
            return decodeURIComponent( segment )
        } catch {
            throw http_error( 400, `Bad request` )
        }
    } )

    const unsafe = segment => segment === `` || segment === `.` || segment === `..` || /[/\\\0]/.test( segment )
    if( decoded.some( unsafe ) ) throw http_error( 404, `Not found` )

    return { directory, path: decoded.join( `/` ) }
}

// Re-encode a relative path for a Location header / link
const encode_path = path => path.split( `/` ).map( encodeURIComponent ).join( `/` )

// The cookie-gated URL for a decoded target (re-encoded, so always a safe same-site path)
const gate_url = ( id, { directory, path }, query ) => `/a/${ id }/${ encode_path( path ) }${ directory && path ? `/` : `` }${ query }`

// The served file: directories map to their index.html
const file_path = ( { directory, path } ) => {
    if( !directory ) return path
    return path ? `${ path }/index.html` : `index.html`
}

// ASCII fallback + RFC 5987 UTF-8 name
const content_disposition = path => {
    const name = path.split( `/` ).at( -1 ) || `download`
    const ascii = name.replace( /[^A-Za-z0-9._ -]/g, `_` ) || `download`
    return `attachment; filename="${ ascii }"; filename*=UTF-8''${ encodeURIComponent( name ) }`
}

/**
 * Content-Type + disposition for one file.
 * @returns {{ type: string, attachment: boolean, page: boolean }}
 */
const file_type = ( path, force_download ) => {
    const extension = extname( path ).toLowerCase()
    const inline = INLINE_TYPES[ extension ]
    const attachment = force_download || !inline
    const type = inline || ATTACHMENT_TYPES[ extension ] || `application/octet-stream`

    // A "page" is an HTML document rendered in place: those always need the cookie
    // SVG is a scriptable document too: same cookie / framed-only gate as HTML
    return { attachment, page: [ `.html`, `.svg` ].includes( extension ) && !attachment, type }
}

/**
 * One `Range` header against a size: null = serve whole, `unsatisfiable`, or {start,end}.
 * Multiple ranges are ignored (whole file), which RFC 9110 allows.
 */
export const parse_range = ( header, size ) => {
    const match = typeof header === `string` && header.match( /^bytes=(\d*)-(\d*)$/ )
    if( !match || match[ 1 ] === `` && match[ 2 ] === `` ) return null

    if( match[ 1 ] === `` ) {
        const suffix = Number( match[ 2 ] )
        if( suffix === 0 || size === 0 ) return `unsatisfiable`
        return { end: size - 1, start: Math.max( 0, size - suffix ) }
    }

    const start = Number( match[ 1 ] )
    const end = match[ 2 ] === `` ? size - 1 : Math.min( Number( match[ 2 ] ), size - 1 )
    if( start >= size || start > end ) return `unsatisfiable`
    return { end, start }
}

// Navigations (and plain clients) get the interstitial; fetch()/img/script get a bare 401
const is_document_request = request => {
    const destination = request.headers[ `sec-fetch-dest` ]
    return !destination || [ `document`, `iframe`, `frame`, `embed`, `object` ].includes( destination )
}

const valid_listing = files => Array.isArray( files ) && files.every( file => typeof file?.path === `string` )

const format_expiry = iso => new Date( iso ).toISOString().replace( `T`, ` ` ).slice( 0, 16 ) + ` UTC`


// ── Handler ──────────────────────────────────────────────────────────

/**
 * Builds the `/a/` + `/p/` request handler.
 * @param {Object} options
 * @param {Object} options.access - AccessStore
 * @param {Object} options.api_keys - ApiKeyStore
 * @param {Object} options.bridge - BridgeStore (host_file + host_marker)
 * @param {Object} options.sessions - SessionStore
 * @param {Function} options.origin_of - request => origin (app.js request_origin)
 * @param {Function} options.session_of - request => verified cookie session or null
 * @param {Function} options.bearer_of - request => bearer token or null
 * @param {string} options.state_dir - Bridge state dir
 * @param {Function} options.client_of - request => client address, for guess limits
 * @param {Function} options.secure_cookie - request => whether cookies carry `Secure`
 * @param {Function} options.lacks_https - request => `Secure` cookies would be lost
 * @returns {{ handle: Function, mint: Function, not_found: Function }}
 */
export const create_artifact_handler = ( { access, api_keys, bearer_of, bridge, client_of, lacks_https, origin_of, secure_cookie, session_of, sessions, state_dir } ) => {

    // Random per process: a restart invalidates every view key
    const secret = randomBytes( 32 )

    // Parsed index, re-read only when the file's marker moves
    let cache = { index: null, marker: null }


    // ── Index ────────────────────────────────────────────────────────

    /** Lookup maps from state/host/artifacts.json; null (fail closed) when missing or invalid. */
    const read_index = () => {
        const marker = bridge.host_marker( `artifacts` )
        if( marker && marker === cache.marker ) return cache.index

        const document = marker ? bridge.host_file( `artifacts` ) : null
        const locks = new Map( document ? bridge.locked_links().map( link => [ link.public_id, link.lock ] ) : [] )
        const index = document && Array.isArray( document.artifacts ) ? {
            artifacts: new Map( document.artifacts
                .filter( artifact => ARTIFACT_ID.test( artifact?.id ) && valid_listing( artifact.files ) && typeof artifact.entry === `string` )
                .map( artifact => [ artifact.id, { ...artifact, paths: new Set( artifact.files.map( file => file.path ) ) } ] ) ),
            public: new Map( ( Array.isArray( document.public ) ? document.public : [] )
                .filter( link => ARTIFACT_ID.test( link?.public_id ) && valid_listing( link.files ) && typeof link.entry === `string` && Number.isFinite( Date.parse( link.expires_at ) ) )
                // Marked locked but no verifier: no link, never an open one
                .filter( link => !link.locked || locks.has( link.public_id ) )
                .map( link => [ link.public_id, { ...link, lock: locks.get( link.public_id ) || null, paths: new Set( link.files.map( file => file.path ) ) } ] ) ),
        } : null

        cache = { index, marker }
        return index
    }


    // ── View keys ────────────────────────────────────────────────────

    const signature = ( id, family, access_id, exp ) => createHmac( `sha256`, secret ).update( `${ id }|${ family }|${ access_id }|${ exp }` ).digest( `base64url` )

    /**
     * Mint a view key for one artifact and one verified cookie session.
     * Never outlives the session, so the in-memory revocation list (kept
     * for the session TTL) always covers a key's whole life.
     * @param {string} id - Artifact id
     * @param {Object} session - Verified session (access_id, family, expires_at)
     * @returns {string} `<family>.<exp_base36>.<hmac>`
     */
    const mint = ( id, session ) => {
        const exp = Math.floor( Math.min( Date.now() + VIEW_KEY_TTL_MS, session.expires_at ) / 1_000 )
        return `${ session.family }.${ exp.toString( 36 ) }.${ signature( id, session.family, session.access_id, exp ) }`
    }

    /**
     * Verify a `~<viewkey>` segment for this artifact id.
     * @returns {Object|null} The viewer's identity, or null
     */
    const verify = ( id, segment ) => {
        const match = segment.match( VIEW_KEY )
        if( !match ) return null

        const [ , family, exp_base36, supplied ] = match
        const exp = parseInt( exp_base36, 36 )
        const now = Date.now()
        if( !Number.isSafeInteger( exp ) || exp * 1_000 <= now || exp * 1_000 > now + VIEW_KEY_TTL_MS + 60_000 ) return null
        if( sessions.family_revoked( family ) ) return null

        // Current access ids only: rotating or disabling a login kills its keys.
        // A handful of people at most, so trying each is cheap.
        const given = Buffer.from( supplied )
        return access.identities().find( identity => {
            const expected = Buffer.from( signature( id, family, identity.access_id, exp ) )
            return given.length === expected.length && timingSafeEqual( given, expected )
        } ) || null
    }


    // ── Responses ────────────────────────────────────────────────────

    // Artifact-header text response (all statuses incl. redirects)
    const send = ( request, response, status_code, body, headers ) => {
        response.writeHead( status_code, { ...headers, 'Content-Type': `text/plain; charset=utf-8` } )
        response.end( request.method === `HEAD` ? undefined : body )
    }

    const not_allowed = ( response, headers ) => {
        response.writeHead( 405, { ...headers, Allow: `GET, HEAD`, 'Content-Type': `text/plain; charset=utf-8` } )
        response.end( `Method not allowed` )
    }

    const redirect = ( request, response, status_code, location, headers ) => {
        response.writeHead( status_code, { ...headers, Location: location, 'Content-Type': `text/plain; charset=utf-8` } )
        response.end()
    }

    /**
     * EXCEPTION to the one rule: a server-generated page with the normal app
     * headers. Only the 401 interstitial, the public shell, the password page and
     * its refresh (`knock_again`) use it, and none contains agent markup (titles are escaped text).
     */
    const app_page = ( request, response, status_code, html, csp ) => {
        response.writeHead( status_code, {
            ...security_headers,
            ...csp && { 'Content-Security-Policy': csp },
            'Cache-Control': `no-store`,
            'Content-Type': `text/html; charset=utf-8`,
        } )
        response.end( request.method === `HEAD` ? undefined : html )
    }

    const page_style = `body{font:16px/1.5 system-ui,sans-serif;margin:0;color:#1d2a30;background:#fafbfc}main{max-width:28rem;margin:18vh auto;padding:0 1.5rem}a{color:#286477;font-weight:600;margin-right:1.25rem}`

    /** 401 for a document without a session: no agent text at all. */
    const interstitial = ( request, response, continue_url ) => app_page( request, response, 401, `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Log in to Babysit</title><style>${ page_style }</style></head>
<body><main><h1>Log in to Babysit to view this</h1>
<p>This page was made by an agent in Babysit. Only a browser logged in to Babysit can open it.</p>
<p><a href="${ escape_html( continue_url ) }">Continue</a><a href="/">Open Babysit</a></p></main></body></html>
` )

    /** Public link shell: static, escaped text, no JS, frames only same-origin raw files. */
    const public_shell = ( request, response, link ) => {
        const shell_csp = `default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`
        const raw = path => `raw/${ encode_path( path ) }`
        const title = escape_html( link.title || `Untitled` )
        const viewable = link.kind !== `file`

        const body = viewable
            ? `<iframe src="${ escape_html( raw( link.entry ) ) }" title="${ title }" sandbox="allow-scripts allow-forms allow-popups allow-modals allow-downloads"></iframe>`
            : `<ul>${ link.files.map( file => `<li><a href="${ escape_html( raw( file.path ) ) }?download">${ escape_html( file.path ) }</a></li>` ).join( `` ) }</ul>`

        const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex, nofollow">
<title>${ title }</title>
<style>html,body{height:100%;margin:0}body{display:flex;flex-direction:column;font:14px/1.4 system-ui,sans-serif;color:#1d2a30;background:#fafbfc}
header{display:flex;flex-wrap:wrap;gap:.25rem .75rem;align-items:baseline;padding:.5rem 1rem;border-bottom:1px solid #dde3e6}
header strong{font-size:15px}header span{color:#5b6b72}a{color:#286477;font-weight:600}
iframe{flex:1;border:0;width:100%;background:#fff}ul{padding:1rem 2.5rem}</style></head>
<body><header><strong>${ title }</strong><span>Shared via Babysit · made by an AI agent · view only · expires ${ escape_html( format_expiry( link.expires_at ) ) }</span>
${ viewable ? `<a href="${ escape_html( raw( link.entry ) ) }" rel="noopener noreferrer" target="_blank">Open raw</a>` : `` }</header>
${ body }
</body></html>
`
        response.setHeader( `X-Robots-Tag`, `noindex, nofollow` )
        return app_page( request, response, 200, html, shell_csp )
    }

    /**
     * Stream one file from a store root. Opens and checks before any header
     * is written; ENOENT-ish → 404. Everything else bubbles to the 500 path.
     */
    const serve_file = async ( request, response, { root, listed, relative, download, headers } ) => {
        if( !listed.has( relative ) ) throw http_error( 404, `Not found` )

        const full = resolve( root, relative )
        if( !full.startsWith( `${ root }${ sep }` ) ) throw http_error( 404, `Not found` )

        // Containment: the real path must equal the lexical one, so no
        // component (dir or file) is a symlink, and it stays under the root.
        let handle
        try {
            const real_root = await realpath( root )
            const real = await realpath( full )
            if( real !== resolve( real_root, relative ) ) throw http_error( 404, `Not found` )

            // NOFOLLOW closes the swap window; NONBLOCK keeps a FIFO from hanging open()
            handle = await open( full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK )
            const details = await handle.stat()
            if( !details.isFile() ) throw http_error( 404, `Not found` )

            const { attachment, type } = file_type( relative, download )
            const { size } = details
            const range = parse_range( request.headers.range, size )
            const base = {
                ...headers,
                'Accept-Ranges': `bytes`,
                'Content-Type': type,
                ...attachment && { 'Content-Disposition': content_disposition( relative ) },
            }

            if( range === `unsatisfiable` ) {
                await handle.close()
                response.writeHead( 416, { ...base, 'Content-Range': `bytes */${ size }`, 'Content-Type': `text/plain; charset=utf-8` } )
                return response.end()
            }

            const { start, end } = range || { end: size - 1, start: 0 }
            const length = size === 0 ? 0 : end - start + 1
            // A page's text, whole: a fifth of the size. Never a part of a file (a seek counts plain bytes) or a download (its size shows progress)
            const packable = !attachment && size >= PACK_MIN_BYTES && PACKABLE.test( type )
            const packed = packable && !range && request.method === `GET` && /(^|[,\s])gzip\s*(,|$)/i.test( request.headers[ `accept-encoding` ] || `` )
            response.writeHead( range ? 206 : 200, {
                ...base,
                ...packable && { Vary: [ base.Vary, `Accept-Encoding` ].filter( Boolean ).join( `, ` ) },
                ...packed ? { 'Content-Encoding': `gzip` } : { 'Content-Length': length },
                ...range && { 'Content-Range': `bytes ${ start }-${ end }/${ size }` },
            } )

            if( request.method === `HEAD` || length === 0 ) {
                await handle.close()
                return response.end()
            }

            // Headers are out: a read failure can only abort the connection
            const stream = handle.createReadStream( { end, start } )
            handle = null
            stream.on( `error`, error => {
                log.warn( `Artifact stream failed:`, error.message )
                response.destroy()
            } )
            const gzip = packed ? createGzip().on( `error`, () => response.destroy() ) : null
            response.on( `close`, () => {
                stream.destroy()
                gzip?.destroy()
            } )
            if( gzip ) stream.pipe( gzip ).pipe( response )
            else stream.pipe( response )
        } catch ( error ) {
            await handle?.close().catch( () => undefined )
            if( NOT_FOUND_CODES.has( error.code ) ) throw http_error( 404, `Not found` )
            throw error
        }
    }


    // ── /a/<id>/… ────────────────────────────────────────────────────

    const artifact_route = async ( request, response, segments, query, origin ) => {
        const [ id, ...rest ] = segments
        const plain = artifact_headers( origin )
        if( !ARTIFACT_ID.test( id || `` ) ) return send( request, response, 404, `Not found`, plain )

        // `/a/<id>` → `/a/<id>/` (relative to /a/)
        if( rest.length === 0 ) return redirect( request, response, 301, `./${ id }/${ query }`, plain )

        const artifact = read_index()?.artifacts.get( id )
        const session = session_of( request )

        // Who asks comes before what is there: until a login, view key or API key
        // proves it may see this artifact, every answer is the one an unknown id gets.
        const missing = headers => send( request, response, 404, `Not found`, headers )
        const closed = headers => send( request, response, 410, `This thread is closed. Resume it to view.`, headers )

        // A login decides for the whole request: someone else's copied view key
        // opens nothing for it, pages, files and downloads alike
        if( session && !( artifact && visible( session, artifact.owner ) ) ) return missing( plain )

        const root = join( state_dir, `artifacts`, id )
        const download = new URLSearchParams( query ).has( `download` )

        // Top-level, an answer page has no viewer to post its answers to: send the
        // tab to the app's viewer, which frames `/a/<id>/` (`Sec-Fetch-Dest: iframe`).
        // Browsers send no Sec-Fetch-* over plain HTTP: there the page stays as is.
        // `/?artifact=` and not `/artifact/`: an app cached before that route knows it too
        const viewer_tab = `/?artifact=${ id }`
        const own_tab = request.headers[ `sec-fetch-dest` ] === `document`
        const needs_viewer = path => Boolean( artifact.ask_id ) && own_tab && !download && path === artifact.entry

        // ── /a/<id>/~<viewkey>/<path> ──
        if( rest[ 0 ].startsWith( `~` ) ) {
            const keyed = artifact_headers( origin, { cors: true } )
            const target = decode_segments( rest.slice( 1 ) )
            const relative = file_path( target )
            const { page: document_type } = file_type( relative, download )
            // SVG only scripts as a document: as <img> or CSS url() it is an
            // image, which the sandboxed page loads with no cookie
            const page = document_type && ( !/\.svg$/i.test( relative ) || is_document_request( request ) )
            const back = gate_url( id, target, query )

            const viewer = verify( id, rest[ 0 ] )
            if( !viewer ) {
                // Pages re-authenticate by cookie; subresources just fail
                return page ? redirect( request, response, 302, back, keyed ) : send( request, response, 401, `View key expired`, keyed )
            }
            // Keys are minted only for visible artifacts; this re-checks after a delete or an owner change
            if( !artifact || !visible( viewer, artifact.owner ) ) return missing( keyed )
            if( artifact.serving !== true ) return closed( keyed )

            // A key alone never opens a page as a top-level document: a copied
            // URL needs a login too. Inside a frame it may: a link clicked in
            // the sandboxed page is a cross-site navigation (opaque origin), so
            // the Strict cookie never rides along and multi-page sites would
            // break. Those are pinned with frame-ancestors to Babysit's origin,
            // so a leaked key can't be framed by another site either.
            if( page ) {
                // Reloading an old tab, or the frame opened in a new one
                if( session && needs_viewer( relative ) ) return redirect( request, response, 302, viewer_tab, keyed )
                if( !session ) {
                    const framed = [ `iframe`, `frame` ].includes( request.headers[ `sec-fetch-dest` ] )
                    if( !framed ) return redirect( request, response, 302, back, keyed )
                    return serve_file( request, response, { download, headers: artifact_headers( origin, { cors: true, framed_only: true } ), listed: artifact.paths, relative, root } )
                }
            }

            return serve_file( request, response, { download, headers: keyed, listed: artifact.paths, relative, root } )
        }

        // ── /a/<id>/<path>: cookie (or Bearer) gate ──
        const target = decode_segments( rest )

        if( session ) {
            if( artifact.serving !== true ) return closed( plain )

            if( needs_viewer( target.path || artifact.entry ) ) return redirect( request, response, 302, viewer_tab, plain )

            // Bare `/a/<id>/` opens the entry; a deeper `dir/` keeps its slash (→ dir/index.html)
            const destination = target.path === ``
                ? encode_path( artifact.entry )
                : `${ encode_path( target.path ) }${ target.directory ? `/` : `` }`
            return redirect( request, response, 302, `/a/${ id }/~${ mint( id, session ) }/${ destination }${ query }`, plain )
        }

        // Read-only API keys: files only, always as downloads (no page rendering)
        const bearer = bearer_of( request )
        if( bearer ) {
            if( !api_keys.authenticate( bearer ) ) return send( request, response, 401, `Invalid API key`, plain )
            if( !artifact ) return missing( plain )
            if( artifact.serving !== true ) return closed( plain )
            const relative = target.path === `` && target.directory ? artifact.entry : file_path( target )
            return serve_file( request, response, { download: true, headers: plain, listed: artifact.paths, relative, root } )
        }

        if( is_document_request( request ) ) {
            return interstitial( request, response, gate_url( id, target, query ) )
        }
        return send( request, response, 401, `Authentication required`, plain )
    }


    // ── Password-protected public links ──────────────────────────────

    const visitor_guesses = new LoginLimiter( { limit: GUESSES.visitor, window_ms: GUESSES.window_ms } )
    // Its own map: rotating addresses can't push a link's count out
    const link_guesses = new LoginLimiter( { limit: GUESSES.link, window_ms: GUESSES.window_ms } )
    let checking = 0

    // `purpose`: `cookie` or `path`. `exp` in seconds
    const unlock_token = ( link, purpose, exp ) => `${ exp.toString( 36 ) }.${ createHmac( `sha256`, link.lock ).update( `babysit-link|${ purpose }|${ link.public_id }|${ exp }` ).digest( `base64url` ) }`

    /** When a cookie or path key stops working (epoch ms), or null when it doesn't work now. */
    const token_until = ( link, purpose, token ) => {
        const match = typeof token === `string` && token.match( UNLOCK_TOKEN )
        if( !match ) return null
        const exp = parseInt( match[ 1 ], 36 )
        const now = Date.now()
        if( exp * 1_000 <= now || exp * 1_000 > now + UNLOCK_TTL_MS + 60_000 ) return null
        const expected = Buffer.from( unlock_token( link, purpose, exp ) )
        const given = Buffer.from( token )
        return given.length === expected.length && timingSafeEqual( given, expected ) ? exp * 1_000 : null
    }

    /** Until when this browser may see a locked link (epoch ms), or null: a Babysit login, or the unlock cookie. */
    const unlocked_until = ( request, link ) => {
        const session = session_of( request )
        if( session ) return Math.min( Date.now() + UNLOCK_TTL_MS, session.expires_at, Date.parse( link.expires_at ) )
        return token_until( link, `cookie`, cookie_value( request.headers.cookie, UNLOCK_COOKIE ) )
    }

    const gate_csp = `default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`

    /**
     * The password page. Says nothing about what is behind it: titles leak too.
     * `one-time-code` keeps password managers from offering, or overwriting, the
     * Babysit login saved for this same origin.
     */
    const password_page = ( request, response, { status_code = 401, problem = `` } = {} ) => {
        response.setHeader( `X-Robots-Tag`, `noindex, nofollow` )
        if( status_code === 429 ) response.setHeader( `Retry-After`, `60` )
        if( status_code === 503 ) response.setHeader( `Retry-After`, `1` )
        // No form over http: checking after the POST would be after the password went out in the clear
        const secure = !lacks_https( request )
        return app_page( request, response, status_code, `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex, nofollow"><meta name="color-scheme" content="light dark">
<title>Password protected</title>
<style>:root{--page:#fafbfc;--field:#fff;--text:#1a1a2e;--muted:#5b6b72;--line:#8b989e;--link:#286477;--bad:#a3341f}
@media(prefers-color-scheme:dark){:root{--page:#002b36;--field:#073642;--text:#e6ecf0;--muted:#aab6c1;--line:#7c909a;--link:#7ec0d0;--bad:#ff9d85}}
*{box-sizing:border-box}body{font:16px/1.5 system-ui,sans-serif;margin:0;color:var(--text);background:var(--page)}
main{max-width:24rem;margin:0 auto;padding:18vh 1.5rem 2rem}h1{font-size:1.625rem;font-weight:400;line-height:1.25;margin:0 0 1.5rem}
label{display:block;font-weight:600;margin-bottom:.375rem}form div{display:flex;flex-wrap:wrap;gap:.5rem}
input,button{font:inherit;min-height:2.75rem;border-radius:.5rem}input{flex:1 1 12rem;min-width:0;padding:0 .75rem;color:inherit;background:var(--field);border:1px solid var(--line)}
button{border:0;padding:0 1.5rem;font-weight:600;color:#fff;background:#376675;cursor:pointer}:focus-visible{outline:3px solid #7ec0d0;outline-offset:2px}
[role=alert]{color:var(--bad);margin:.5rem 0 0}small{display:block;color:var(--muted);font-size:.875rem;margin-top:2rem}a{color:var(--link);font-weight:600}</style></head>
<body><main><h1>This page is password protected</h1>
${ secure ? `<form method="post" action="./"><label for="password">Password</label>
<div><input id="password" name="password" type="password" autocomplete="one-time-code" autocapitalize="none" spellcheck="false" required autofocus${ problem ? ` aria-describedby="problem" aria-invalid="true"` : `` }><button>Open</button></div>
${ problem ? `<p id="problem" role="alert">${ escape_html( problem ) }</p>` : `` }</form>` : `<p role="alert">Passwords only work over https. Open this link with https:// in front.</p>` }
<small>Logged in to Babysit? <a href="./?again">Continue</a>, or <a href="/" target="_blank" rel="noopener">log in</a> first.</small></main></body></html>
`, gate_csp )
    }

    /**
     * A click from another site never carries the Strict login cookie, so a
     * logged-in person would meet the password page. One refresh from our own
     * page is a same-site request, which does carry it. Same address plus `again`.
     */
    const knock_again = ( request, response, query ) => {
        const again = escape_html( `${ query || `?` }${ query.length > 1 ? `&` : `` }again` )
        response.setHeader( `X-Robots-Tag`, `noindex, nofollow` )
        return app_page( request, response, 401, `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="color-scheme" content="light dark"><meta http-equiv="refresh" content="0;url=${ again }"><title>Opening…</title></head>
<body><a href="${ again }">Continue</a></body></html>
`, gate_csp )
    }

    // Once: a login that is still missing after the refresh isn't there
    const may_knock = ( request, query ) => request.headers[ `sec-fetch-site` ] === `cross-site` && !new URLSearchParams( query ).has( `again` )

    /** The submitted form's password, capped; throws an http_error. */
    const read_password = async request => {
        if( !/^application\/x-www-form-urlencoded\b/i.test( request.headers[ `content-type` ] || `` ) ) throw http_error( 415, `Unsupported form` )
        if( Number( request.headers[ `content-length` ] ) > MAX_FORM_BYTES ) throw http_error( 413, `Too large` )
        const chunks = []
        let bytes = 0
        try {
            for await ( const chunk of request ) {
                // Read a little past the cap, or stopping would cut the reply off too. A flood is just dropped
                bytes += chunk.length
                if( bytes > MAX_FORM_BYTES * 16 ) request.destroy()
                if( bytes <= MAX_FORM_BYTES ) chunks.push( chunk )
            }
        } catch {
            // Hung up halfway, or dropped above: the visitor's doing, not an error of ours to log
            throw http_error( 400, `Incomplete form` )
        }
        if( bytes > MAX_FORM_BYTES ) throw http_error( 413, `Too large` )
        return new URLSearchParams( Buffer.concat( chunks ).toString( `utf8` ) ).get( `password` ) || ``
    }

    /** POST /p/<public_id>/: check the password, set the unlock cookie. */
    const unlock = async ( request, response, link, headers ) => {

        // Other sites, and sandboxed agent pages, may not guess or use up the limits.
        // `Origin` is only the fallback: this form's own is `null`, since our pages send no referrer
        const { origin: from, 'sec-fetch-site': site } = request.headers
        const foreign = site ? ![ `same-origin`, `none` ].includes( site ) : from && from !== `null` && from !== origin_of( request )
        if( foreign ) return send( request, response, 403, `Copy this address into a new tab to enter the password.`, headers )

        // The cookie would be dropped and the form would just come back
        if( lacks_https( request ) ) return password_page( request, response, { status_code: 400 } )

        const password = await read_password( request )

        const visitor = `${ client_of( request ) }|${ link.public_id }`
        const too_many = () => password_page( request, response, { status_code: 429, problem: `Too many tries. Wait a minute, then try again.` } )
        // Other people's checks are not this visitor's tries
        if( checking >= MAX_CHECKS ) return password_page( request, response, { status_code: 503, problem: `Busy for a moment. Try again.` } )
        if( !visitor_guesses.consume( visitor ) ) return too_many()
        if( !link_guesses.consume( link.public_id ) ) {
            visitor_guesses.refund( visitor )
            return too_many()
        }

        checking += 1
        const opened = await opens_lock( password, link.lock ).finally( () => checking -= 1 )
        if( !opened ) return password_page( request, response, { problem: `That password doesn't match. Try again.` } )

        visitor_guesses.refund( visitor )
        link_guesses.refund( link.public_id )

        const exp = Math.floor( Math.min( Date.now() + UNLOCK_TTL_MS, Date.parse( link.expires_at ) ) / 1_000 )
        const cookie = [
            `${ UNLOCK_COOKIE }=${ unlock_token( link, `cookie`, exp ) }`,
            // Lax, unlike the login cookie: it opens one read-only page, also from a link in a chat
            `Path=/p/${ link.public_id }/`, `HttpOnly`, `SameSite=Lax`,
            `Max-Age=${ Math.max( 0, exp - Math.floor( Date.now() / 1_000 ) ) }`,
            secure_cookie( request ) ? `Secure` : null,
        ].filter( Boolean ).join( `; ` )
        return redirect( request, response, 303, `./`, { ...headers, 'Set-Cookie': cookie } )
    }

    /** `/p/<public_id>/raw/…` of a locked link: the same split as `/a/`, cookie for documents, path key for the rest. */
    const locked_raw = ( request, response, link, segments, query, { headers, origin } ) => {
        const base = `/p/${ link.public_id }/`
        // By shape, so expired keys count and a folder that starts with `~` doesn't
        const key = segments[ 0 ]?.startsWith( `~` ) && UNLOCK_TOKEN.test( segments[ 0 ].slice( 1 ) ) ? segments[ 0 ].slice( 1 ) : null
        const target = decode_segments( key === null ? segments : segments.slice( 1 ) )
        const relative = target.path === `` ? link.entry : file_path( target )
        const download = new URLSearchParams( query ).has( `download` )
        const { page } = file_type( relative, download )
        // Whole seconds, as keys carry them: a key for the last split second would be born expired and loop
        const ends = Math.floor( unlocked_until( request, link ) / 1_000 ) * 1_000
        const until = ends > Date.now() ? ends : null

        const framed = [ `iframe`, `frame` ].includes( request.headers[ `sec-fetch-dest` ] )
        const serve = ( options = { cors: true } ) => serve_file( request, response, {
            download, headers: artifact_headers( origin, { ...options, robots: true } ), listed: link.paths, relative, root: join( state_dir, `public`, link.public_id ),
        } )
        const refuse = () => {
            // In a frame the password page refuses to show: say what to do instead
            if( framed ) return send( request, response, 401, `Locked again. Reload the page to enter the password.`, headers )
            // A link from one page of the site to the next, opened raw: stay on that address
            if( is_document_request( request ) ) return may_knock( request, query ) ? knock_again( request, response, query ) : redirect( request, response, 302, base, headers )
            return send( request, response, 401, `Password required`, headers )
        }
        // knock_again did its work: off the address, so the next click may knock again
        if( until && new URLSearchParams( query ).has( `again` ) ) {
            const others = query.slice( 1 ).split( `&` ).filter( part => part !== `again` ).join( `&` )
            return redirect( request, response, 303, `${ base }raw/${ segments.join( `/` ) }${ others && `?${ others }` }`, headers )
        }

        const with_key = () => redirect( request, response, 302, `${ base }raw/~${ unlock_token( link, `path`, Math.floor( until / 1_000 ) ) }/${ encode_path( relative ) }${ query }`, headers )

        if( key === null ) {
            if( !until ) return refuse()
            // A page loads its files relative to itself: it needs the key in its address
            return page ? with_key() : serve( {} )
        }

        if( !token_until( link, `path`, key ) ) return until ? with_key() : refuse()

        // As under /a/: a link clicked inside the sandboxed page brings no cookie, so a
        // frame may show it, but only ours. fetch() and <img> load no document at all
        if( page && is_document_request( request ) && !until ) return framed ? serve( { cors: true, framed_only: true } ) : refuse()
        return serve()
    }


    // ── /p/<public_id>/… ─────────────────────────────────────────────

    const public_route = async ( request, response, segments, query, origin ) => {
        const [ public_id, ...rest ] = segments
        const headers = artifact_headers( origin, { cors: true, robots: true } )
        if( !ARTIFACT_ID.test( public_id || `` ) ) return send( request, response, 404, `Not found`, headers )

        if( rest.length === 0 ) return redirect( request, response, 301, `./${ public_id }/${ query }`, headers )

        // Expiry is checked here on every request; the publisher prunes later
        const link = read_index()?.public.get( public_id )
        if( !link || Date.parse( link.expires_at ) <= Date.now() ) return send( request, response, 404, `Not found`, headers )

        const at_shell = rest.length === 1 && rest[ 0 ] === ``
        if( request.method === `POST` ) return link.lock && at_shell ? unlock( request, response, link, headers ) : not_allowed( response, headers )

        if( at_shell && link.lock ) {
            const open = unlocked_until( request, link )
            if( !open ) return may_knock( request, query ) ? knock_again( request, response, query ) : password_page( request, response )
            const again = new URLSearchParams( query ).has( `again` )
            // The clean address is the one people copy
            if( again ) return redirect( request, response, 303, `./`, headers )
        }

        // `/p/<pid>/` → shell (app-like headers, no agent markup)
        if( at_shell ) return public_shell( request, response, link )

        if( rest[ 0 ] !== `raw` ) return send( request, response, 404, `Not found`, headers )
        // `raw` without its slash would resolve the page's relative URLs one level up
        if( rest.length === 1 ) return redirect( request, response, 301, `./raw/${ query }`, headers )

        if( link.lock ) return locked_raw( request, response, link, rest.slice( 1 ), query, { headers, origin } )

        const target = decode_segments( rest.slice( 1 ) )
        const relative = target.path === `` && target.directory ? link.entry : file_path( target )
        const download = new URLSearchParams( query ).has( `download` )
        return serve_file( request, response, { download, headers, listed: link.paths, relative, root: join( state_dir, `public`, public_id ) } )
    }


    // ── Entry ────────────────────────────────────────────────────────

    /** 404 with artifact headers, for artifact-looking paths that reach the app router. */
    const not_found = ( request, response ) => send( request, response, 404, `Not found`, artifact_headers( origin_of( request ) ) )

    /**
     * Handle one `/a/` or `/p/` request. Never throws: its own catch only
     * ever answers with artifact headers, or drops the connection.
     */
    const handle = async ( request, response ) => {
        let origin = `'self'`
        try {
            origin = origin_of( request )
            const path = raw_path( request.url )
            const query = raw_query( request.url )
            const headers = artifact_headers( origin )

            const [ , scope, ...segments ] = path.split( `/` )
            // The one POST: a locked public link's password form (public_route checks it is one)
            const form = request.method === `POST` && scope === `p`
            if( !form && ![ `GET`, `HEAD` ].includes( request.method ) ) return not_allowed( response, headers )

            if( segments.length === 0 ) return send( request, response, 404, `Not found`, headers )
            if( scope === `a` ) return await artifact_route( request, response, segments, query, origin )
            return await public_route( request, response, segments, query, origin )
        } catch ( error ) {
            const status_code = error.status_code || 500
            if( status_code === 500 ) log.error( `Artifact request failed:`, error )

            // Mid-stream failures can't change status: drop the connection
            if( response.headersSent ) return response.destroy()

            // Fresh artifact headers only; anything set earlier (e.g. the shell's) is dropped
            for( const name of response.getHeaderNames() ) response.removeHeader( name )
            const message = status_code === 500 ? `Internal server error` : error.message
            try {
                return send( request, response, status_code, message, artifact_headers( origin ) )
            } catch {
                return response.destroy()
            }
        }
    }

    return { handle, mint, not_found }
}

