import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { request as http_request } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { create_app } from '../server/app.js'
import { clean_password, make_lock, opens_lock } from '../server/link_lock.js'

// Public links behind a password (.notes/PUBLIC_PASSWORDS.md), over real HTTP

const LOCKED = `a`.repeat( 32 )
const SECOND = `b`.repeat( 32 )
const OPEN = `c`.repeat( 32 )
const BROKEN = `d`.repeat( 32 )
const FILES_LINK = `e`.repeat( 32 )
const COLLEAGUE = `u_00000000000a`
const PASSWORD = `maple-river-stone-42`
const TITLE = `Quarterly numbers`

const SITE = {
    'index.html': `<h1>secret page</h1>`,
    'partial.html': `<p>secret partial</p>`,
    'sub/two.html': `<p>secret two</p>`,
    'style.css': `body{--secret:1}`,
    'logo.svg': `<svg xmlns="http://www.w3.org/2000/svg"/>`,
    'data.csv': `secret,1\n`,
}

const sha256 = value => createHash( `sha256` ).update( value ).digest( `hex` )
const write = ( path, content ) => {
    mkdirSync( dirname( path ), { recursive: true } )
    writeFileSync( path, content )
}

const start = async ( overrides = {} ) => {

    const root = mkdtempSync( join( tmpdir(), `babysit-link-password-` ) )
    const state_dir = join( root, `state` )
    const request_dir = join( root, `requests` )
    const access_file = join( root, `access.json` )
    mkdirSync( request_dir, { recursive: true } )
    writeFileSync( access_file, JSON.stringify( { protocol: 1, role: `write`, token_sha256: sha256( `key` ) } ) )
    writeFileSync( join( root, `api-keys.json` ), JSON.stringify( { protocol: 1, keys: [ { name: `ci`, token_sha256: sha256( `api-key` ) } ] } ) )
    writeFileSync( join( root, `users.json` ), JSON.stringify( { protocol: 1, users: [ { id: COLLEAGUE, name: `Ada`, status: `active`, token_sha256: sha256( `ada` ), grants: {} } ] } ) )

    for( const id of [ LOCKED, SECOND, OPEN, BROKEN, FILES_LINK ] ) for( const [ path, content ] of Object.entries( SITE ) ) write( join( state_dir, `public`, id, path ), content )

    const link = ( public_id, fields = {} ) => ( {
        public_id, artifact_id: `f`.repeat( 32 ), thread_id: `thread-1`, owner: `admin`, title: TITLE, kind: `site`, entry: `index.html`,
        files: Object.entries( SITE ).map( ( [ path, content ] ) => ( { path, size: content.length } ) ), bytes: 1, version: `0`.repeat( 64 ),
        created_at: new Date().toISOString(), expires_at: new Date( Date.now() + 60 * 60_000 ).toISOString(), ...fields,
    } )
    const publish = ( { open = [ link( OPEN ) ], locked } ) => {
        write( join( state_dir, `host`, `locked_links.json` ), JSON.stringify( { protocol: 1, kind: `locked_links`, links: locked } ) )
        write( join( state_dir, `host`, `artifacts.json` ), JSON.stringify( { protocol: 1, kind: `artifacts`, artifacts: [], public: open } ) )
    }
    const lock = await make_lock( PASSWORD )
    publish( { locked: [ link( LOCKED, { lock } ), link( SECOND, { lock: await make_lock( `another password` ) } ), link( BROKEN, { lock: `scrypt1:oops` } ), link( FILES_LINK, { lock, kind: `file`, entry: `data.csv` } ) ] } )

    const server = create_app( {
        access_file, allow_insecure_http: true, heartbeat_ttl_ms: 5_000, login_limit: 50, login_window_ms: 60_000,
        public_origin: null, request_dir, request_ttl_ms: 20_000, session_ttl_ms: 60 * 60_000, state_dir,
        static_dir: join( root, `static` ), trust_proxy: true, ...overrides,
    } )
    await new Promise( resolve => server.listen( 0, `127.0.0.1`, resolve ) )
    const { port } = server.address()
    const origin = `http://127.0.0.1:${ port }`

    const call = ( path, { headers = {}, method = `GET`, body } = {} ) => new Promise( ( resolve, reject ) => {
        const request = http_request( { headers, host: `127.0.0.1`, method, path, port }, response => {
            const chunks = []
            response.on( `data`, chunk => chunks.push( chunk ) )
            response.on( `end`, () => resolve( { body: Buffer.concat( chunks ).toString( `utf8` ), headers: response.headers, status: response.statusCode } ) )
        } )
        request.on( `error`, reject )
        request.end( body )
    } )
    const form = ( id, password, headers = {}, path = `/p/${ id }/` ) => call( path, { method: `POST`, body: new URLSearchParams( { password } ).toString(), headers: { 'Content-Type': `application/x-www-form-urlencoded`, ...headers } } )
    const cookie_of = response => response.headers[ `set-cookie` ][ 0 ].split( `;` )[ 0 ]
    const login = async ( token = `key` ) => cookie_of( await call( `/api/login`, { method: `POST`, body: JSON.stringify( { token } ), headers: { 'Content-Type': `application/json`, Origin: origin } } ) )

    return {
        call, cookie_of, form, link, lock, login, origin, publish, request_dir, root, state_dir,
        stop: () => {
            server.closeAllConnections()
            server.close()
            rmSync( root, { force: true, recursive: true } )
        },
    }
}

const with_server = ( run, overrides ) => async () => {
    const server = await start( overrides )
    try {
        await run( server )
    } finally {
        server.stop()
    }
}

const framed = { 'Sec-Fetch-Dest': `iframe` }
const as_document = { 'Sec-Fetch-Dest': `document` }
const as_fetch = { 'Sec-Fetch-Dest': `empty` }


test( `locks: same password in any spelling, never two equal hashes`, async () => {
    const lock = await make_lock( ` cafe\u0301 au lait ` )
    assert.match( lock, /^scrypt1:[0-9a-f]{32}:[0-9a-f]{64}$/ )
    assert.notEqual( lock, await make_lock( `café au lait` ) )
    assert.equal( await opens_lock( `caf\u00e9 au lait`, lock ), true )
    assert.equal( await opens_lock( `cafe au lait`, lock ), false )
    assert.equal( await opens_lock( `caf\u00e9 au lait`, `scrypt1:broken` ), false )
    for( const bad of [ `short`, `x`.repeat( 129 ), `line\nbreak-long`, null, 12345678 ] ) assert.equal( clean_password( bad ), null )
} )

test( `without a password: nothing of the link leaks, on any path`, with_server( async ( { call } ) => {

    const page = await call( `/p/${ LOCKED }/` )
    assert.equal( page.status, 401 )
    assert.match( page.body, /password protected/ )
    assert.match( page.headers[ `content-security-policy` ], /default-src 'none'.*form-action 'self'; frame-ancestors 'none'/ )
    assert.equal( page.headers[ `x-robots-tag` ], `noindex, nofollow` )

    const paths = [ ``, `raw`, `raw/`, `raw/data.csv`, `raw/data.csv?download`, `raw/index.html`, `raw/sub/two.html`, `raw/~`, `raw/~x/data.csv`, `raw/~zz.${ `A`.repeat( 43 ) }/data.csv`, `raw/nope.txt` ]
    for( const path of paths ) for( const method of [ `GET`, `HEAD` ] ) for( const headers of [ {}, framed, as_document, as_fetch, { Range: `bytes=0-3` }, { Authorization: `Bearer api-key` } ] ) {
        const answer = await call( `/p/${ LOCKED }/${ path }`, { headers, method } )
        const label = `${ method } ${ path } ${ JSON.stringify( headers ) } → ${ answer.status }`
        assert.ok( [ 301, 302, 401 ].includes( answer.status ), label )
        assert.doesNotMatch( answer.body + JSON.stringify( answer.headers ), /secret|Quarterly|two\.html"/, label )
    }

    // Documents go to the form; a frame, where the form can't show, says so
    assert.equal( ( await call( `/p/${ LOCKED }/raw/index.html`, { headers: as_document } ) ).headers.location, `/p/${ LOCKED }/` )
    assert.match( ( await call( `/p/${ LOCKED }/raw/index.html`, { headers: framed } ) ).body, /Reload the page/ )
} ) )

test( `the right password opens page, files and downloads; the cookie is scoped to its link`, with_server( async ( { call, cookie_of, form } ) => {

    const wrong = await form( LOCKED, `maple-river-stone-43` )
    assert.equal( wrong.status, 401 )
    assert.match( wrong.body, /role="alert">That password/ )
    assert.equal( wrong.headers[ `set-cookie` ], undefined )

    const opened = await form( LOCKED, `  ${ PASSWORD } ` )
    assert.equal( opened.status, 303 )
    assert.equal( opened.headers.location, `./` )
    const [ set_cookie ] = opened.headers[ `set-cookie` ]
    assert.match( set_cookie, new RegExp( `Path=/p/${ LOCKED }/; HttpOnly; SameSite=Lax; Max-Age=(\\d+)$` ) )
    // Never past the link's own hour
    assert.ok( Number( set_cookie.match( /Max-Age=(\d+)/ )[ 1 ] ) <= 3_600 )

    const Cookie = cookie_of( opened )
    const shell = await call( `/p/${ LOCKED }/`, { headers: { Cookie } } )
    assert.equal( shell.status, 200 )
    assert.match( shell.body, /Quarterly numbers/ )

    // The page moves under a path key; its cookieless files load from there
    const entry = await call( `/p/${ LOCKED }/raw/index.html`, { headers: { Cookie, ...framed } } )
    assert.equal( entry.status, 302 )
    const base = entry.headers.location.replace( `index.html`, `` )
    assert.match( base, new RegExp( `^/p/${ LOCKED }/raw/~[0-9a-z]+\\.[\\w-]{43}/$` ) )
    const page = await call( entry.headers.location, { headers: { Cookie, ...framed } } )
    assert.equal( page.status, 200 )
    assert.match( page.headers[ `content-security-policy` ], /^sandbox / )
    assert.equal( ( await call( `${ base }style.css`, { headers: { 'Sec-Fetch-Dest': `style` } } ) ).status, 200 )
    assert.equal( ( await call( `${ base }logo.svg`, { headers: { 'Sec-Fetch-Dest': `image` } } ) ).status, 200 )
    assert.equal( ( await call( `${ base }partial.html`, { headers: as_fetch } ) ).headers[ `access-control-allow-origin` ], `*` )
    assert.equal( ( await call( `${ base }nope.txt`, { headers: as_fetch } ) ).status, 404 )

    // A link clicked inside the sandbox brings no cookie: only our own frame may show it
    const second = await call( `${ base }sub/two.html`, { headers: framed } )
    assert.equal( second.status, 200 )
    assert.match( second.headers[ `content-security-policy` ], /frame-ancestors http/ )
    // The same address pasted into someone else's browser: the form
    assert.equal( ( await call( `${ base }sub/two.html`, { headers: as_document } ) ).headers.location, `/p/${ LOCKED }/` )

    const download = await call( `/p/${ LOCKED }/raw/data.csv?download`, { headers: { Cookie } } )
    assert.equal( download.body, SITE[ 'data.csv' ] )
    assert.match( download.headers[ `content-disposition` ], /^attachment/ )

    // Neither the cookie nor the path key works elsewhere, or as the other
    const token = Cookie.split( `=` )[ 1 ]
    const path_key = base.match( /~([^/]+)/ )[ 1 ]
    assert.equal( ( await call( `/p/${ SECOND }/`, { headers: { Cookie } } ) ).status, 401 )
    assert.equal( ( await call( `/p/${ SECOND }/raw/~${ path_key }/data.csv` ) ).status, 302 )
    assert.equal( ( await call( `/p/${ LOCKED }/`, { headers: { Cookie: `babysit_unlock=${ path_key }` } } ) ).status, 401 )
    assert.equal( ( await call( `/p/${ LOCKED }/raw/~${ token }/data.csv`, { headers: as_fetch } ) ).status, 401 )
    // …nor with its end date pushed out
    const later = `${ ( parseInt( token.split( `.` )[ 0 ], 36 ) + 600 ).toString( 36 ) }.${ token.split( `.` )[ 1 ] }`
    assert.equal( ( await call( `/p/${ LOCKED }/`, { headers: { Cookie: `babysit_unlock=${ later }` } } ) ).status, 401 )

    // A file link: the shell lists downloads
    const files = await form( FILES_LINK, PASSWORD )
    assert.match( ( await call( `/p/${ FILES_LINK }/`, { headers: { Cookie: cookie_of( files ) } } ) ).body, /raw\/data\.csv\?download/ )
} ) )

test( `anyone logged in to Babysit skips the form, also from another site`, with_server( async ( { call, login } ) => {
    for( const token of [ `key`, `ada` ] ) {
        const Cookie = await login( token )
        assert.equal( ( await call( `/p/${ LOCKED }/`, { headers: { Cookie } } ) ).status, 200, token )
        assert.equal( ( await call( `/p/${ LOCKED }/raw/data.csv`, { headers: { Cookie } } ) ).status, 200, token )
        const again = await call( `/p/${ LOCKED }/?again`, { headers: { Cookie } } )
        assert.deepEqual( [ again.status, again.headers.location ], [ 303, `./` ] )
        const raw = await call( `/p/${ LOCKED }/raw/sub/two.html?x=1&again`, { headers: { Cookie } } )
        assert.deepEqual( [ raw.status, raw.headers.location ], [ 303, `/p/${ LOCKED }/raw/sub/two.html?x=1` ] )
    }

    // Cross-site: the browser held the login cookie back; one refresh brings it, never two
    const cross = { 'Sec-Fetch-Site': `cross-site` }
    const knock = await call( `/p/${ LOCKED }/`, { headers: cross } )
    assert.match( knock.body, /http-equiv="refresh" content="0;url=\?again"/ )
    assert.doesNotMatch( ( await call( `/p/${ LOCKED }/?again`, { headers: cross } ) ).body, /http-equiv="refresh"/ )
} ) )

test( `a new password, revoking and expiry end every unlock; an open link that gets one closes`, with_server( async ( { call, cookie_of, form, link, publish } ) => {
    const Cookie = cookie_of( await form( LOCKED, PASSWORD ) )
    const { location } = ( await call( `/p/${ LOCKED }/raw/data.csv`, { headers: { Cookie } } ) ).status === 200 && ( await call( `/p/${ LOCKED }/raw/index.html`, { headers: { Cookie } } ) ).headers
    const css = location.replace( `index.html`, `style.css` )
    assert.equal( ( await call( css, { headers: as_fetch } ) ).status, 200 )
    assert.equal( ( await call( `/p/${ OPEN }/raw/data.csv` ) ).status, 200 )

    // OPEN still in the open list: the moment between the publisher's two writes
    const lock = await make_lock( `brand new password` )
    publish( { open: [ link( OPEN ) ], locked: [ link( LOCKED, { lock } ), link( OPEN, { lock } ) ] } )
    assert.equal( ( await call( `/p/${ LOCKED }/`, { headers: { Cookie } } ) ).status, 401 )
    assert.equal( ( await call( css, { headers: as_fetch } ) ).status, 401 )
    assert.equal( ( await call( `/p/${ OPEN }/raw/data.csv`, { headers: as_fetch } ) ).status, 401 )
    assert.equal( ( await form( LOCKED, `brand new password` ) ).status, 303 )

    publish( { open: [], locked: [ link( OPEN, { lock, expires_at: new Date( Date.now() - 1 ).toISOString() } ) ] } )
    for( const id of [ LOCKED, OPEN ] ) {
        assert.equal( ( await call( `/p/${ id }/` ) ).status, 404 )
        assert.equal( ( await form( id, `brand new password` ) ).status, 404 )
    }
} ) )

test( `a link with a broken lock is no link, never an open one`, with_server( async ( { call, link, publish, lock, state_dir } ) => {
    assert.equal( ( await call( `/p/${ BROKEN }/` ) ).status, 404 )
    assert.equal( ( await call( `/p/${ BROKEN }/raw/data.csv` ) ).status, 404 )
    // Nor does an unreadable file open anything
    publish( { open: [ link( LOCKED ) ], locked: [ link( LOCKED, { lock } ) ] } )
    write( join( state_dir, `host`, `locked_links.json` ), `{` )
    assert.equal( ( await call( `/p/${ LOCKED }/` ) ).status, 404 )
    assert.equal( ( await call( `/p/${ LOCKED }/raw/data.csv` ) ).status, 404 )
    publish( { open: [ link( BROKEN, { locked: true } ) ], locked: [ link( LOCKED, { lock } ) ] } )
    assert.equal( ( await call( `/p/${ BROKEN }/raw/data.csv` ) ).status, 404 )
} ) )

test( `the form only takes our own form, on a locked link`, with_server( async ( { call, form } ) => {
    assert.equal( ( await form( OPEN, PASSWORD ) ).status, 405 )
    assert.equal( ( await form( LOCKED, PASSWORD, {}, `/p/${ LOCKED }/raw/index.html` ) ).status, 405 )
    assert.equal( ( await form( LOCKED, PASSWORD, {}, `/a/${ LOCKED }/` ) ).status, 405 )
    assert.equal( ( await form( `9`.repeat( 32 ), PASSWORD ) ).status, 404 )
    assert.equal( ( await call( `/p/${ LOCKED }/`, { method: `PUT` } ) ).status, 405 )
    for( const site of [ `cross-site`, `same-site` ] ) assert.equal( ( await form( LOCKED, PASSWORD, { 'Sec-Fetch-Site': site } ) ).status, 403 )
    assert.equal( ( await form( LOCKED, PASSWORD, { Origin: `https://evil.example` } ) ).status, 403 )
    assert.equal( ( await form( LOCKED, PASSWORD, { Origin: `null` } ) ).status, 303 )
    // As Chrome sends it: our pages send no referrer, so the Origin is null
    assert.equal( ( await form( LOCKED, PASSWORD, { 'Sec-Fetch-Site': `same-origin`, Origin: `null` } ) ).status, 303 )
    assert.equal( ( await form( LOCKED, `x`.repeat( 100_000 ) ) ).status, 413 )
    assert.equal( ( await form( LOCKED, PASSWORD, { 'Content-Type': `application/json` } ) ).status, 415 )
    // The longest password there can be still fits
    assert.equal( ( await form( LOCKED, `界`.repeat( 128 ) ) ).status, 401 )
} ) )

test( `guessing is limited per visitor and per link; right answers don't count`, with_server( async ( { form } ) => {
    const from = address => ( { 'X-Forwarded-For': address } )
    for( let round = 0; round < 10; round++ ) assert.equal( ( await form( LOCKED, PASSWORD, from( `10.0.0.1` ) ) ).status, 303 )
    for( let round = 0; round < 8; round++ ) assert.equal( ( await form( LOCKED, `wrong guess`, from( `10.0.0.1` ) ) ).status, 401 )
    const blocked = await form( LOCKED, PASSWORD, from( `10.0.0.1` ) )
    assert.deepEqual( [ blocked.status, blocked.headers[ `retry-after` ] ], [ 429, `60` ] )
    assert.match( blocked.body, /Wait a minute/ )

    // Others, and the same visitor elsewhere, go on
    assert.equal( ( await form( LOCKED, PASSWORD, from( `10.0.0.2` ) ) ).status, 303 )
    assert.equal( ( await form( SECOND, `another password`, from( `10.0.0.1` ) ) ).status, 303 )

    // Many addresses together: 30 wrong ones on this link, 8 of them above
    for( let round = 0; round < 22; round++ ) assert.equal( ( await form( LOCKED, `wrong guess`, from( `10.0.1.${ round }` ) ) ).status, 401 )
    assert.equal( ( await form( LOCKED, PASSWORD, from( `10.0.2.1` ) ) ).status, 429 )

    // At most two checks at once
    const burst = await Promise.all( Array.from( { length: 6 }, ( _, index ) => form( SECOND, `another password`, from( `10.0.3.${ index }` ) ) ) )
    const statuses = burst.map( ( { status } ) => status )
    assert.ok( statuses.includes( 303 ) && statuses.every( status => [ 303, 503 ].includes( status ) ), statuses.join() )
} ) )

test( `no API answer holds a verifier; each reader sees only their own links`, with_server( async ( { call, login, link, lock, publish } ) => {
    publish( { locked: [ link( LOCKED, { lock } ), link( SECOND, { lock, owner: COLLEAGUE } ) ] } )
    const readers = { admin: { Cookie: await login() }, colleague: { Cookie: await login( `ada` ) }, api_key: { Authorization: `Bearer api-key` } }
    for( const [ name, headers ] of Object.entries( readers ) ) {
        const { body } = await call( `/api/artifacts`, { headers } )
        assert.doesNotMatch( body, /scrypt1|"lock"/, name )
        const links = JSON.parse( body ).public.map( ( { public_id, locked } ) => [ public_id, locked ] )
        const expected = { admin: [ [ OPEN, undefined ], [ LOCKED, true ], [ SECOND, true ] ], colleague: [ [ SECOND, true ] ] }
        assert.deepEqual( links, expected[ name ] || expected.admin, name )
        for( const path of [ `/api/locked_links`, `/api/status`, `/api/fleet` ] ) assert.doesNotMatch( ( await call( path, { headers } ) ).body, /scrypt1/, path )
    }
} ) )

test( `Make public with a password: only the verifier is spooled`, with_server( async ( { call, login, origin, request_dir, root } ) => {
    const Cookie = await login()
    const post = body => call( `/api/host`, { method: `POST`, body: JSON.stringify( { protocol: 1, ...body } ), headers: { 'Content-Type': `application/json`, Cookie, Origin: origin } } )
    const publicize = { kind: `artifact`, op: `publicize`, artifact_id: LOCKED, version: `0`.repeat( 64 ), expiry: `7d` }

    assert.equal( ( await post( { ...publicize, password: `sentinel-password-1` } ) ).status, 202 )
    assert.equal( ( await post( { kind: `public_link`, op: `protect`, public_id: LOCKED, password: `sentinel-password-2` } ) ).status, 202 )
    const spooled = readdirSync( request_dir ).filter( name => name.startsWith( `host--` ) ).map( name => JSON.parse( readFileSync( join( request_dir, name ), `utf8` ) ) )
    assert.equal( spooled.length, 2 )
    for( const request of spooled ) assert.match( request.lock, /^scrypt1:/ )
    const files = readdirSync( root, { recursive: true, withFileTypes: true } ).filter( entry => entry.isFile() )
    for( const file of files ) assert.doesNotMatch( readFileSync( join( file.parentPath, file.name ), `utf8` ), /sentinel-password/, file.name )

    // Too short, a ready-made lock, no password at all, or one where none belongs
    assert.equal( ( await post( { ...publicize, password: `short` } ) ).status, 400 )
    assert.equal( ( await post( { ...publicize, lock: spooled[ 0 ].lock } ) ).status, 400 )
    assert.equal( ( await post( { kind: `public_link`, op: `protect`, public_id: LOCKED } ) ).status, 400 )
    assert.equal( ( await post( { kind: `public_link`, op: `revoke`, public_id: LOCKED, password: `sentinel-password-3` } ) ).status, 400 )
} ) )

test( `a new password counts at once, also when file time and size stay the same`, with_server( async ( { call, form, link, state_dir } ) => {
    const path = join( state_dir, `host`, `locked_links.json` )
    const frozen = new Date( `2026-12-01T00:00:00.000Z` )
    const expires = new Date( Date.now() + 86_400_000 ).toISOString()
    // The publisher renames a fresh file into place: same time and size, other inode
    const rotate = async password => {
        const links = [ link( LOCKED, { lock: await make_lock( password ), created_at: frozen.toISOString(), expires_at: expires } ) ]
        writeFileSync( `${ path }.next`, JSON.stringify( { protocol: 1, kind: `locked_links`, links } ) )
        utimesSync( `${ path }.next`, frozen, frozen )
        renameSync( `${ path }.next`, path )
    }
    await rotate( `first password` )
    assert.equal( ( await form( LOCKED, `first password` ) ).status, 303 )
    await rotate( `other password` )
    assert.equal( ( await form( LOCKED, `first password` ) ).status, 401 )
    assert.equal( ( await form( LOCKED, `other password` ) ).status, 303 )
    assert.equal( ( await call( `/p/${ LOCKED }/` ) ).status, 401 )
} ) )

test( `https: the cookie is Secure; plain http without the flag says so instead of looping`, async () => {
    const secure = await start( { allow_insecure_http: false } )
    try {
        assert.match( ( await secure.form( LOCKED, PASSWORD, { 'X-Forwarded-Proto': `https` } ) ).headers[ `set-cookie` ][ 0 ], /; Secure$/ )
        const plain = await secure.form( LOCKED, PASSWORD )
        assert.equal( plain.status, 400 )
        // An https public origin doesn't make a visitor's http request safe
        const proxied = await start( { allow_insecure_http: false, public_origin: new URL( `https://babysit.example` ) } )
        // …but a browser that sends Sec-Fetch-* is on https, whatever an inner proxy says of its own hop
        for( const [ headers, field ] of [
            [ { 'X-Forwarded-Proto': `http` }, false ], [ { 'X-Forwarded-Proto': `https` }, true ],
            [ { 'X-Forwarded-Proto': `http`, 'Sec-Fetch-Site': `none` }, true ],
        ] ) {
            const { body } = await proxied.call( `/p/${ LOCKED }/`, { headers } )
            assert.equal( body.includes( `<input` ), field, JSON.stringify( headers ) )
        }
        // Login goes by its Origin, as before
        const login = await proxied.call( `/api/login`, { method: `POST`, body: JSON.stringify( { token: `key` } ), headers: { 'Content-Type': `application/json`, Origin: `https://babysit.example`, Host: `babysit.example`, 'X-Forwarded-Proto': `http` } } )
        assert.equal( login.status, 200, login.body )
        proxied.stop()

        // No field to type a password into, before or after sending one
        for( const page of [ plain, await secure.call( `/p/${ LOCKED }/` ) ] ) {
            assert.match( page.body, /only work over https/ )
            assert.doesNotMatch( page.body, /<input/ )
        }
    } finally {
        secure.stop()
    }
} )
