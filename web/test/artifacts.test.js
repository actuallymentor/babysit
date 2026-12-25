import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { request as http_request } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { create_app } from '../server/app.js'

// ── Fixture ──────────────────────────────────────────────────────────

const SITE = `a`.repeat( 32 )
const CLOSED = `b`.repeat( 32 )
const OTHER = `c`.repeat( 32 )
const ASK = `5`.repeat( 32 )
const PUBLIC_SITE = `d`.repeat( 32 )
const PUBLIC_EXPIRED = `e`.repeat( 32 )
const PUBLIC_FILES = `f`.repeat( 32 )

const sha256 = value => createHash( `sha256` ).update( value ).digest( `hex` )
const access_document = ( token, role=`write` ) => JSON.stringify( { protocol: 1, role, token_sha256: sha256( token ) } )

const SITE_FILES = {
    'index.html': `<h1>site</h1>`,
    'style.css': `body{}`,
    'app.js': `console.log(1)`,
    'sub/index.html': `<p>sub</p>`,
    'data.csv': `a,b\n1,2\n`,
    'notes.md': `# notes`,
    'report.pdf': `%PDF-1.4`,
    'page.htm': `<p>htm</p>`,
    'logo.svg': `<svg xmlns="http://www.w3.org/2000/svg"/>`,
    'blob': `raw bytes`,
    'thing.xyz': `unknown`,
    'digits.txt': `0123456789`,
    'empty.txt': ``,
    'naïve file.txt': `unicode`,
    'locked.txt': `nope`,
}

const write = ( path, content ) => {
    mkdirSync( dirname( path ), { recursive: true } )
    writeFileSync( path, content )
}

const listing = files => Object.entries( files ).map( ( [ path, content ] ) => ( { path, size: Buffer.byteLength( content ) } ) )

const artifact_entry = ( id, overrides={} ) => ( {
    id, thread_id: `thread-1`, babysit_id: `session-1`, agent: `claude`, title: `Report`, kind: `site`, entry: `index.html`,
    files: listing( SITE_FILES ), bytes: 1, version: `0`.repeat( 64 ), created_at: new Date().toISOString(),
    ask_id: null, answers: `none`, serving: true, public_id: null, ...overrides,
} )

const start_server = async () => {
    const fixture = mkdtempSync( join( tmpdir(), `babysit-web-artifacts-` ) )
    const state_dir = join( fixture, `state` )
    const request_dir = join( fixture, `requests` )
    const access_file = join( fixture, `access.json` )
    mkdirSync( state_dir )
    mkdirSync( request_dir )
    writeFileSync( access_file, access_document( `key` ) )
    writeFileSync( join( fixture, `api-keys.json` ), JSON.stringify( { protocol: 1, keys: [ { name: `ci`, token_sha256: sha256( `api-key` ) } ] } ) )

    // Private store: the site, plus traps
    for( const [ path, content ] of Object.entries( SITE_FILES ) ) write( join( state_dir, `artifacts`, SITE, path ), content )
    write( join( fixture, `outside.txt` ), `secret outside the store` )
    symlinkSync( join( fixture, `outside.txt` ), join( state_dir, `artifacts`, SITE, `link.txt` ) )
    mkdirSync( join( state_dir, `artifacts`, SITE, `dir.txt` ) )
    write( join( state_dir, `artifacts`, OTHER, `index.html` ), `<p>other</p>` )
    for( const path of [ `index.html`, `more.html` ] ) write( join( state_dir, `artifacts`, ASK, path ), `<p>ask</p>` )
    write( join( state_dir, `artifacts`, CLOSED, `index.html` ), `<p>closed</p>` )

    // Public snapshots
    write( join( state_dir, `public`, PUBLIC_SITE, `index.html` ), `<p>public</p>` )
    write( join( state_dir, `public`, PUBLIC_FILES, `data.csv` ), `x,y` )
    write( join( state_dir, `public`, PUBLIC_EXPIRED, `index.html` ), `<p>expired</p>` )

    const future = new Date( Date.now() + 60 * 60_000 ).toISOString()
    const site_files = [ ...listing( SITE_FILES ), { path: `link.txt`, size: 1 }, { path: `dir.txt`, size: 0 }, { path: `missing.txt`, size: 1 } ]
    write( join( state_dir, `host`, `artifacts.json` ), JSON.stringify( {
        protocol: 1, kind: `artifacts`, published_at: new Date().toISOString(),
        artifacts: [
            artifact_entry( SITE, { files: site_files } ),
            artifact_entry( OTHER, { files: listing( { 'index.html': `x` } ) } ),
            artifact_entry( ASK, { files: listing( { 'index.html': `x`, 'more.html': `x` } ), ask_id: `ask-1`, answers: `waiting` } ),
            artifact_entry( CLOSED, { files: listing( { 'index.html': `x` } ), serving: false } ),
        ],
        public: [
            { public_id: PUBLIC_SITE, artifact_id: SITE, thread_id: `thread-1`, title: `<script>alert(1)</script> & "co"`, kind: `site`, entry: `index.html`, files: listing( { 'index.html': `x` } ), bytes: 1, version: `0`.repeat( 64 ), created_at: future, expires_at: future },
            { public_id: PUBLIC_FILES, artifact_id: SITE, thread_id: `thread-1`, title: `Data`, kind: `file`, entry: `data.csv`, files: listing( { 'data.csv': `x,y` } ), bytes: 1, version: `0`.repeat( 64 ), created_at: future, expires_at: future },
            { public_id: PUBLIC_EXPIRED, artifact_id: SITE, thread_id: `thread-1`, title: `Old`, kind: `site`, entry: `index.html`, files: listing( { 'index.html': `x` } ), bytes: 1, version: `0`.repeat( 64 ), created_at: future, expires_at: new Date( Date.now() - 1_000 ).toISOString() },
        ],
    } ) )

    const server = create_app( {
        access_file, allow_insecure_http: true, heartbeat_ttl_ms: 5_000, login_limit: 50, login_window_ms: 60_000,
        public_origin: null, request_dir, request_ttl_ms: 20_000, session_ttl_ms: 60 * 60_000, state_dir,
        static_dir: join( fixture, `static` ), trust_proxy: false,
    } )
    await new Promise( resolve => server.listen( 0, `127.0.0.1`, resolve ) )
    const origin = `http://127.0.0.1:${ server.address().port }`

    // Raw HTTP: path sent verbatim (no dot-segment normalising), no redirects followed, no implicit Sec-Fetch headers
    const get = ( path, { headers={}, method=`GET` }={} ) => new Promise( ( resolve, reject ) => {
        const request = http_request( { headers, host: `127.0.0.1`, method, path, port: server.address().port }, response => {
            const chunks = []
            response.on( `data`, chunk => chunks.push( chunk ) )
            response.on( `end`, () => resolve( { body: Buffer.concat( chunks ).toString( `utf8` ), headers: response.headers, status: response.statusCode } ) )
            response.on( `error`, reject )
        } )
        request.on( `error`, reject )
        request.end()
    } )

    const login = async () => {
        const response = await fetch( `${ origin }/api/login`, { body: JSON.stringify( { token: `key` } ), headers: { 'Content-Type': `application/json`, Origin: origin }, method: `POST` } )
        return response.headers.get( `set-cookie` )
    }

    return {
        access_file, fixture, get, login, origin, state_dir,
        stop: () => {
            server.closeAllConnections()
            server.close()
            chmodSync( join( state_dir, `artifacts`, SITE, `locked.txt` ), 0o600 )
            rmSync( fixture, { force: true, recursive: true } )
        },
    }
}

// The artifact header set, and none of the app's security_headers
const assert_artifact_headers = ( response, label ) => {
    const csp = response.headers[ `content-security-policy` ] || ``
    assert.match( csp, /^sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads;/, `${ label }: sandbox CSP` )
    assert.doesNotMatch( csp, /frame-ancestors/, `${ label }: no frame-ancestors` )
    assert.equal( response.headers[ `x-frame-options` ], undefined, `${ label }: no X-Frame-Options` )
    assert.equal( response.headers[ `cross-origin-opener-policy` ], undefined, `${ label }: no COOP` )
    assert.equal( response.headers[ `x-content-type-options` ], `nosniff`, `${ label }: nosniff` )
    assert.equal( response.headers[ `referrer-policy` ], `no-referrer`, `${ label }: no-referrer` )
    assert.equal( response.headers[ `cache-control` ], `no-store`, `${ label }: no-store` )
}

const assert_app_headers = ( response, label ) => {
    assert.equal( response.headers[ `x-frame-options` ], `DENY`, `${ label }: X-Frame-Options` )
    assert.match( response.headers[ `content-security-policy` ], /frame-ancestors 'none'/, `${ label }: frame-ancestors` )
    assert.doesNotMatch( response.headers[ `content-security-policy` ], /sandbox/, `${ label }: not sandboxed` )
}

const cookie_header = set_cookie => set_cookie.split( `;` )[ 0 ]

// Log in and follow `/a/<id>/<path>` to its view-key URL
const view_url = async ( server, cookie, path=`` ) => {
    const response = await server.get( `/a/${ SITE }/${ path }`, { headers: { Cookie: cookie } } )
    assert.equal( response.status, 302 )
    return response.headers.location
}


// ── Tests ────────────────────────────────────────────────────────────

test( `every /a/ and /p/raw status carries only the artifact header set`, async () => {
    const server = await start_server()
    const cookie = cookie_header( await server.login() )
    chmodSync( join( server.state_dir, `artifacts`, SITE, `locked.txt` ), 0 )

    try {
        const keyed = ( await view_url( server, cookie ) ).replace( /index\.html$/, `` )
        const subresource = { 'Sec-Fetch-Dest': `script` }

        const cases = [
            [ `/a/${ SITE }`, {}, 301 ],
            [ `/a/${ SITE }/`, { headers: { Cookie: cookie } }, 302 ],
            [ `${ keyed }index.html`, { headers: { Cookie: cookie } }, 200 ],
            [ `${ keyed }index.html`, { headers: { Cookie: cookie }, method: `HEAD` }, 200 ],
            [ `${ keyed }digits.txt`, { headers: { Range: `bytes=2-4` } }, 206 ],
            [ `${ keyed }digits.txt`, { headers: { Range: `bytes=50-` } }, 416 ],
            [ `/a/${ SITE }/style.css`, { headers: subresource }, 401 ],
            [ `/a/${ SITE }/~zz.zz.zz/style.css`, {}, 401 ],
            [ `/a/${ SITE }/~zz.zz.zz/index.html`, {}, 302 ],
            [ `/a/${ `9`.repeat( 32 ) }/`, { headers: { Cookie: cookie } }, 404 ],
            [ `/a/not-an-id/`, {}, 404 ],
            [ `/a`, {}, 404 ],
            [ `/a/${ CLOSED }/`, { headers: { Cookie: cookie } }, 410 ],
            [ `${ keyed }%E0%A4%A`, {}, 400 ],
            [ `${ keyed }locked.txt`, {}, 500 ],
            [ `/x/../a/${ SITE }/`, {}, 404 ],
            [ `/p/${ PUBLIC_SITE }/raw/index.html`, {}, 200 ],
            [ `/p/${ PUBLIC_SITE }`, {}, 301 ],
            [ `/p/${ PUBLIC_EXPIRED }/raw/index.html`, {}, 404 ],
            [ `/p/${ PUBLIC_SITE }/raw/nope.html`, {}, 404 ],
        ]

        for( const [ path, options, status ] of cases ) {
            const response = await server.get( path, options )
            assert.equal( response.status, status, `${ path } → ${ status }` )
            assert_artifact_headers( response, `${ options.method || `GET` } ${ path } ${ status }` )
        }

        // Non-GET → 405, still artifact headers
        for( const path of [ `/a/${ SITE }/index.html`, `/p/${ PUBLIC_SITE }/raw/index.html` ] ) {
            const response = await server.get( path, { method: `POST` } )
            assert.equal( response.status, 405 )
            assert_artifact_headers( response, `POST ${ path }` )
        }
    } finally {
        server.stop()
    }
} )

test( `the interstitial and public shell are the only app-header pages`, async () => {
    const server = await start_server()

    try {
        // A document without a session: interstitial, app headers, no agent text
        const interstitial = await server.get( `/a/${ SITE }/sub/?x=1`, { headers: { 'Sec-Fetch-Dest': `document` } } )
        assert.equal( interstitial.status, 401 )
        assert_app_headers( interstitial, `interstitial` )
        assert.match( interstitial.body, /Log in to Babysit to view this/ )
        assert.match( interstitial.body, new RegExp( `href="/a/${ SITE }/sub/\\?x=1">Continue` ) )
        assert.match( interstitial.body, /href="\/">Open Babysit/ )
        assert.doesNotMatch( interstitial.body, /Report/ )

        // The shell: escaped title, framed raw entry, no scripts
        const shell = await server.get( `/p/${ PUBLIC_SITE }/` )
        assert.equal( shell.status, 200 )
        assert.equal( shell.headers[ `x-frame-options` ], `DENY` )
        assert.match( shell.headers[ `content-security-policy` ], /default-src 'none'/ )
        assert.match( shell.headers[ `content-security-policy` ], /frame-src 'self'/ )
        assert.match( shell.headers[ `content-security-policy` ], /frame-ancestors 'none'/ )
        assert.doesNotMatch( shell.headers[ `content-security-policy` ], /sandbox|script-src/ )
        assert.equal( shell.headers[ `x-robots-tag` ], `noindex, nofollow` )
        assert.doesNotMatch( shell.body, /<script/ )
        assert.match( shell.body, /&#60;script&#62;alert\(1\)&#60;\/script&#62; &#38; &#34;co&#34;/ )
        assert.match( shell.body, /<iframe src="raw\/index.html"[^>]* sandbox="allow-scripts allow-forms allow-popups allow-modals allow-downloads">/ )
        assert.match( shell.body, /Shared via Babysit · made by an AI agent · view only · expires / )
        assert.match( shell.body, /Open raw/ )

        // File kinds: a download list instead of a frame
        const files = await server.get( `/p/${ PUBLIC_FILES }/` )
        assert.doesNotMatch( files.body, /<iframe/ )
        assert.match( files.body, /href="raw\/data.csv\?download"/ )

        // Expired / unknown public ids: 404 with artifact headers
        const expired = await server.get( `/p/${ PUBLIC_EXPIRED }/` )
        assert.equal( expired.status, 404 )
        assert_artifact_headers( expired, `expired shell` )
    } finally {
        server.stop()
    }
} )

test( `view keys: valid, tampered, expired, wrong id, logout, rotation`, async () => {
    const server = await start_server()
    const set_cookie = await server.login()
    const cookie = cookie_header( set_cookie )

    try {
        // Cookie on the bare id → entry under a fresh key
        const location = await view_url( server, cookie )
        assert.match( location, new RegExp( `^/a/${ SITE }/~[A-Za-z0-9_-]+\\.[0-9a-z]+\\.[A-Za-z0-9_-]{43}/index\\.html$` ) )
        const base = location.replace( /index\.html$/, `` )
        const [ , , , key ] = base.split( `/` )

        // Paths and queries carry over; directories keep their slash
        assert.equal( ( await server.get( `/a/${ SITE }/sub/?download`, { headers: { Cookie: cookie } } ) ).headers.location, `/a/${ SITE }/${ key }/sub/?download` )

        // Non-HTML with a key needs no cookie, and allows any origin
        const css = await server.get( `${ base }style.css` )
        assert.equal( css.status, 200 )
        assert.equal( css.body, `body{}` )
        assert.equal( css.headers[ `access-control-allow-origin` ], `*` )

        // HTML with a key still needs the cookie: no cookie → back to the gate
        const page_without_cookie = await server.get( `${ base }index.html` )
        assert.equal( page_without_cookie.status, 302 )
        assert.equal( page_without_cookie.headers.location, `/a/${ SITE }/index.html` )

        // …except inside a frame (a link clicked in the sandboxed page sends no
        // Strict cookie): served, but only Babysit's origin may frame it
        const framed = await server.get( `${ base }index.html`, { headers: { 'Sec-Fetch-Dest': `iframe` } } )
        assert.equal( framed.status, 200 )
        assert.match( framed.headers[ `content-security-policy` ], /^sandbox .*; frame-ancestors http:\/\/127\.0\.0\.1:\d+$/ )
        assert.equal( ( await server.get( `${ base }index.html`, { headers: { 'Sec-Fetch-Dest': `document` } } ) ).status, 302 )

        // SVG is a scriptable document: a key alone doesn't open it top-level either
        assert.equal( ( await server.get( `${ base }logo.svg`, { headers: { 'Sec-Fetch-Dest': `document` } } ) ).status, 302 )
        assert.equal( ( await server.get( `${ base }logo.svg`, { headers: { Cookie: cookie } } ) ).status, 200 )
        // …but as an image inside the page (no cookie from the sandbox) it loads with the key
        assert.equal( ( await server.get( `${ base }logo.svg`, { headers: { 'Sec-Fetch-Dest': `image` } } ) ).status, 200 )
        const page = await server.get( `${ base }index.html`, { headers: { Cookie: cookie } } )
        assert.equal( page.status, 200 )
        assert.equal( page.body, SITE_FILES[ `index.html` ] )
        const directory = await server.get( `${ base }sub/`, { headers: { Cookie: cookie } } )
        assert.equal( directory.body, SITE_FILES[ `sub/index.html` ] )

        // Tampered signature, expiry or family
        const [ family, exp, signature ] = key.slice( 1 ).split( `.` )
        const flip = value => value.slice( 0, -2 ) + ( value.at( -2 ) === `A` ? `B` : `A` ) + value.at( -1 )
        for( const bad of [ `~${ family }.${ exp }.${ flip( signature ) }`, `~${ family }.${ ( parseInt( exp, 36 ) + 1 ).toString( 36 ) }.${ signature }`, `~${ flip( family ) }.${ exp }.${ signature }` ] ) {
            assert.equal( ( await server.get( `/a/${ SITE }/${ bad }/style.css` ) ).status, 401, bad )
        }

        // Expired: a past exp can't verify (and can't be re-signed without the secret)
        assert.equal( ( await server.get( `/a/${ SITE }/~${ family }.${ ( Math.floor( Date.now() / 1_000 ) - 10 ).toString( 36 ) }.${ signature }/style.css` ) ).status, 401 )

        // Bound to one artifact
        assert.equal( ( await server.get( `/a/${ OTHER }/${ key }/index.html` ) ).status, 302 )
        assert.equal( ( await server.get( `/a/${ OTHER }/${ key }/x.css` ) ).status, 401 )

        // Token rotation kills keys (and the session)
        writeFileSync( server.access_file, access_document( `rotated` ) )
        assert.equal( ( await server.get( `${ base }style.css` ) ).status, 401 )
        writeFileSync( server.access_file, access_document( `key` ) )
        assert.equal( ( await server.get( `${ base }style.css` ) ).status, 200 )

        // Logout revokes the family: the key dies with the cookie
        const logout = await fetch( `${ server.origin }/api/logout`, { headers: { Cookie: cookie, Origin: server.origin }, method: `POST` } )
        assert.equal( logout.status, 200 )
        assert.equal( ( await server.get( `${ base }style.css` ) ).status, 401 )
    } finally {
        server.stop()
    }
} )

test( `an answer page opened as its own tab goes to the app's viewer`, async () => {
    const server = await start_server()
    const Cookie = cookie_header( await server.login() )
    const open = ( path, destination, headers = { Cookie } ) => server.get( path, { headers: { ...headers, ...destination && { 'Sec-Fetch-Dest': destination } } } )

    try {
        // Top-level, by its link or its entry: the viewer, still under artifact headers
        for( const path of [ `/a/${ ASK }/`, `/a/${ ASK }/index.html` ] ) {
            const tab = await open( path, `document` )
            assert.equal( tab.status, 302 )
            assert.equal( tab.headers.location, `/?artifact=${ ASK }` )
            assert_artifact_headers( tab, path )
        }

        // The viewer's frame gets the page itself (no loop); so do browsers without Sec-Fetch-*
        for( const destination of [ `iframe`, null ] ) assert.match( ( await open( `/a/${ ASK }/`, destination ) ).headers.location, /^\/a\/5{32}\/~.*\/index\.html$/ )

        // Its view-key address (an old tab reloaded, the frame opened in a new tab) goes there too, once logged in
        const { location: keyed } = ( await open( `/a/${ ASK }/`, `iframe` ) ).headers
        assert.equal( ( await open( keyed, `document` ) ).headers.location, `/?artifact=${ ASK }` )
        assert.equal( ( await open( keyed, `iframe` ) ).status, 200 )
        assert.equal( ( await open( keyed, `document`, {} ) ).headers.location, `/a/${ ASK }/index.html` )

        // Downloads, deeper pages and pages without answers open as before
        assert.match( ( await open( `/a/${ ASK }/index.html?download`, `document` ) ).headers.location, /\/~.*\?download$/ )
        assert.match( ( await open( `/a/${ ASK }/more.html`, `document` ) ).headers.location, /\/~.*\/more\.html$/ )
        assert.match( ( await open( `/a/${ SITE }/`, `document` ) ).headers.location, /\/~.*\/index\.html$/ )

        // Logged out: the login page first, nothing about the artifact
        assert.equal( ( await open( `/a/${ ASK }/`, `document`, {} ) ).status, 401 )
    } finally {
        server.stop()
    }
} )

test( `Bearer read keys download files, never render pages`, async () => {
    const server = await start_server()

    try {
        const csv = await server.get( `/a/${ SITE }/data.csv`, { headers: { Authorization: `Bearer api-key` } } )
        assert.equal( csv.status, 200 )
        assert.equal( csv.body, SITE_FILES[ `data.csv` ] )
        assert.match( csv.headers[ `content-disposition` ], /^attachment; filename="data.csv"/ )
        assert_artifact_headers( csv, `bearer csv` )

        const page = await server.get( `/a/${ SITE }/index.html`, { headers: { Authorization: `Bearer api-key` } } )
        assert.match( page.headers[ `content-disposition` ], /^attachment/ )

        const invalid = await server.get( `/a/${ SITE }/data.csv`, { headers: { Authorization: `Bearer nope` } } )
        assert.equal( invalid.status, 401 )
        assert_artifact_headers( invalid, `bad bearer` )
    } finally {
        server.stop()
    }
} )

test( `path containment: traversal, encoded separators and symlinks`, async () => {
    const server = await start_server()
    const cookie = cookie_header( await server.login() )

    try {
        const base = ( await view_url( server, cookie ) ).replace( /index\.html$/, `` )
        const attempts = [
            `${ base }../../../outside.txt`,
            `${ base }%2e%2e/%2e%2e/outside.txt`,
            `${ base }sub%2f..%2f..%2foutside.txt`,
            `${ base }sub%5cindex.html`,
            `${ base }%00`,
            `${ base }./style.css`,
            `${ base }sub//index.html`,
            `${ base }link.txt`,
            `${ base }dir.txt`,
            `${ base }missing.txt`,
            `${ base }unlisted.txt`,
        ]
        for( const path of attempts ) {
            const response = await server.get( path, { headers: { Cookie: cookie } } )
            assert.ok( [ 302, 400, 404 ].includes( response.status ), `${ path } → ${ response.status }` )
            assert.doesNotMatch( response.body, /secret outside/ )
            assert_artifact_headers( response, path )
        }

        // Plain symlink + listed directory specifically 404
        assert.equal( ( await server.get( `${ base }link.txt` ) ).status, 404 )
        assert.equal( ( await server.get( `${ base }dir.txt` ) ).status, 404 )
        assert.equal( ( await server.get( `${ base }%2e%2e/outside.txt` ) ).status, 404 )
    } finally {
        server.stop()
    }
} )

test( `MIME types, attachments, ranges and HEAD`, async () => {
    const server = await start_server()
    const cookie = cookie_header( await server.login() )

    try {
        const base = ( await view_url( server, cookie ) ).replace( /index\.html$/, `` )
        const expect = async ( path, type, disposition ) => {
            const response = await server.get( `${ base }${ path }`, { headers: { Cookie: cookie } } )
            assert.equal( response.status, 200, path )
            assert.equal( response.headers[ `content-type` ], type, `${ path } type` )
            if( disposition ) assert.match( response.headers[ `content-disposition` ] || ``, disposition, `${ path } disposition` )
            else assert.equal( response.headers[ `content-disposition` ], undefined, `${ path } inline` )
            return response
        }

        await expect( `index.html`, `text/html; charset=utf-8` )
        await expect( `style.css`, `text/css; charset=utf-8` )
        await expect( `app.js`, `text/javascript; charset=utf-8` )
        await expect( `data.csv`, `text/plain; charset=utf-8` )
        await expect( `notes.md`, `text/plain; charset=utf-8` )
        await expect( `report.pdf`, `application/pdf`, /^attachment; filename="report.pdf"/ )
        await expect( `page.htm`, `application/octet-stream`, /^attachment; filename="page.htm"/ )
        await expect( `blob`, `application/octet-stream`, /^attachment; filename="blob"/ )
        await expect( `thing.xyz`, `application/octet-stream`, /^attachment/ )
        await expect( `style.css?download`, `text/css; charset=utf-8`, /^attachment; filename="style.css"/ )
        await expect( `na%C3%AFve%20file.txt?download`, `text/plain; charset=utf-8`, /filename="na_ve file.txt"; filename\*=UTF-8''na%C3%AFve%20file.txt/ )

        // ?download on HTML: attachment, so the key alone is enough
        const html_download = await server.get( `${ base }index.html?download` )
        assert.equal( html_download.status, 200 )
        assert.match( html_download.headers[ `content-disposition` ], /^attachment/ )

        // Text travels packed, but never a part of a file or a download: their sizes are the file's own
        const long = `long line `.repeat( 400 )
        writeFileSync( join( server.state_dir, `artifacts`, SITE, `notes.md` ), long )
        const packed = { 'Accept-Encoding': `gzip` }
        const whole = await fetch( `${ server.origin }${ base }notes.md`, { headers: packed } )
        assert.equal( whole.headers.get( `content-encoding` ), `gzip` )
        assert.match( whole.headers.get( `vary` ), /Accept-Encoding/ )
        assert.equal( await whole.text(), long )
        const part = await server.get( `${ base }notes.md`, { headers: { ...packed, Range: `bytes=0-8` } } )
        assert.deepEqual( [ part.status, part.headers[ `content-encoding` ], part.body ], [ 206, undefined, `long line` ] )
        const plain = await server.get( `${ base }notes.md` )
        assert.deepEqual( [ plain.headers[ `content-encoding` ], plain.body ], [ undefined, long ] )

        // Ranges
        const middle = await server.get( `${ base }digits.txt`, { headers: { Range: `bytes=2-4` } } )
        assert.equal( middle.status, 206 )
        assert.equal( middle.body, `234` )
        assert.equal( middle.headers[ `content-range` ], `bytes 2-4/10` )
        const suffix = await server.get( `${ base }digits.txt`, { headers: { Range: `bytes=-3` } } )
        assert.equal( suffix.body, `789` )
        const open_ended = await server.get( `${ base }digits.txt`, { headers: { Range: `bytes=7-` } } )
        assert.equal( open_ended.body, `789` )
        const unsatisfiable = await server.get( `${ base }digits.txt`, { headers: { Range: `bytes=10-` } } )
        assert.equal( unsatisfiable.status, 416 )
        assert.equal( unsatisfiable.headers[ `content-range` ], `bytes */10` )
        const multiple = await server.get( `${ base }digits.txt`, { headers: { Range: `bytes=0-1,3-4` } } )
        assert.equal( multiple.status, 200 )
        assert.equal( multiple.body, `0123456789` )

        // HEAD: headers, length, no body; empty files are fine
        const head = await server.get( `${ base }digits.txt`, { method: `HEAD` } )
        assert.equal( head.status, 200 )
        assert.equal( head.headers[ `content-length` ], `10` )
        assert.equal( head.body, `` )
        const empty = await server.get( `${ base }empty.txt` )
        assert.equal( empty.status, 200 )
        assert.equal( empty.body, `` )
    } finally {
        server.stop()
    }
} )

test( `public raw files: no auth, noindex, CORS, query download`, async () => {
    const server = await start_server()

    try {
        const raw = await server.get( `/p/${ PUBLIC_SITE }/raw/index.html` )
        assert.equal( raw.status, 200 )
        assert.equal( raw.body, `<p>public</p>` )
        assert.equal( raw.headers[ `x-robots-tag` ], `noindex, nofollow` )
        assert.equal( raw.headers[ `access-control-allow-origin` ], `*` )
        assert_artifact_headers( raw, `public raw` )

        const entry = await server.get( `/p/${ PUBLIC_SITE }/raw/` )
        assert.equal( entry.body, `<p>public</p>` )
        const bare = await server.get( `/p/${ PUBLIC_SITE }/raw` )
        assert.equal( bare.status, 301 )
        assert.equal( bare.headers.location, `./raw/` )
        assert_artifact_headers( bare, `public raw redirect` )

        const download = await server.get( `/p/${ PUBLIC_FILES }/raw/data.csv?download` )
        assert.match( download.headers[ `content-disposition` ], /^attachment; filename="data.csv"/ )

        // A public id isn't a private one, and vice versa
        assert.equal( ( await server.get( `/p/${ SITE }/raw/index.html` ) ).status, 404 )
        assert.equal( ( await server.get( `/p/${ PUBLIC_SITE }/other` ) ).status, 404 )
    } finally {
        server.stop()
    }
} )

test( `a missing or invalid index fails closed`, async () => {
    const server = await start_server()
    const cookie = cookie_header( await server.login() )

    try {
        const base = ( await view_url( server, cookie ) ).replace( /index\.html$/, `` )
        writeFileSync( join( server.state_dir, `host`, `artifacts.json` ), `{ not json` )
        const response = await server.get( `${ base }style.css` )
        assert.equal( response.status, 404 )
        assert_artifact_headers( response, `invalid index` )

        rmSync( join( server.state_dir, `host`, `artifacts.json` ) )
        assert.equal( ( await server.get( `/p/${ PUBLIC_SITE }/raw/index.html` ) ).status, 404 )
    } finally {
        server.stop()
    }
} )

test( `the session cookie is SameSite=Strict (artifact auth depends on it)`, async () => {
    const server = await start_server()

    try {
        const set_cookie = await server.login()
        assert.match( set_cookie, /; SameSite=Strict(;|$)/ )
        assert.match( set_cookie, /; HttpOnly(;|$)/ )
    } finally {
        server.stop()
    }
} )

test( `/api/artifacts serves the host index`, async () => {
    const server = await start_server()
    const cookie = cookie_header( await server.login() )

    try {
        const response = await fetch( `${ server.origin }/api/artifacts`, { headers: { Cookie: cookie } } )
        assert.equal( response.status, 200 )
        const document = await response.json()
        assert.equal( document.artifacts.length, 4 )
    } finally {
        server.stop()
    }
} )
