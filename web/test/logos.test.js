import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { create_app } from '../server/app.js'
import { normalize_fleet } from '../src/modules/data.js'
import { MAX_LOGO_CHARACTERS, MAX_REQUEST_BYTES } from '../server/protocol.js'
import { scope_host_document } from '../server/scope.js'
import { measure_logo } from '../src/modules/logos.js'

const ADA = `u_aaaaaaaaaaaa`
const [ HERS, OTHER, LINK, UNLISTED ] = [ `1`, `2`, `3`, `4` ].map( digit => digit.repeat( 12 ) )
const SVG = `<svg xmlns="http://www.w3.org/2000/svg"><script>alert( 1 )</script></svg>`
const PNG = Buffer.from( [ 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3 ] )
const sha256 = value => createHash( `sha256` ).update( value ).digest( `hex` )

test( `a logo reaches whoever sees its repository, and can run nothing`, async t => {

    const fixture = mkdtempSync( join( tmpdir(), `babysit-web-logos-` ) )
    const [ state_dir, access_file, users_file, request_dir ] = [ `state`, `access.json`, `users.json`, `requests` ].map( name => join( fixture, name ) )
    const write = ( path, content ) => {
        mkdirSync( dirname( path ), { recursive: true } )
        writeFileSync( path, content )
    }
    mkdirSync( request_dir )
    write( access_file, JSON.stringify( { protocol: 1, role: `write`, token_sha256: sha256( `admin-key` ) } ) )
    write( users_file, JSON.stringify( { protocol: 1, users: [ { id: ADA, name: `Ada`, disabled: false, created_at: new Date().toISOString(), token_sha256: sha256( `ada-key` ), invite_sha256: null, invite_expires_at: null, git_name: `Ada`, git_email: `ada@example.com`, grants: { folders: [ `/code/hers` ], devices: [], ports: false, env: false, rc_names: [], mounts: [], logins: [], session_cap: 4 } } ] } ) )
    write( join( state_dir, `host`, `fleet.json` ), JSON.stringify( {
        protocol: 1, published_at: new Date().toISOString(),
        repos: [ { key: `hers`, name: `hers`, path: `/code/hers` }, { key: `other`, name: `other`, path: `/code/other` } ],
        logos: { hers: HERS, other: OTHER, link: LINK },
        logo_control: { on: true, sources: { hers: { file: `logo.svg` }, other: { own: true } } },
    } ) )
    write( join( state_dir, `logos`, HERS ), SVG )
    write( join( state_dir, `logos`, OTHER ), PNG )
    write( join( state_dir, `logos`, UNLISTED ), PNG )
    write( join( fixture, `secret` ), PNG )
    symlinkSync( join( fixture, `secret` ), join( state_dir, `logos`, LINK ) )

    const server = create_app( { access_file, users_file, allow_insecure_http: true, heartbeat_ttl_ms: 5_000, login_limit: 50, login_window_ms: 60_000, public_origin: null, request_dir, request_ttl_ms: 20_000, session_ttl_ms: 60_000, state_dir, static_dir: join( fixture, `static` ), trust_proxy: false } )
    await new Promise( done => server.listen( 0, `127.0.0.1`, done ) )
    t.after( () => {
        server.closeAllConnections()
        server.close()
        rmSync( fixture, { force: true, recursive: true } )
    } )
    const origin = `http://127.0.0.1:${ server.address().port }`
    const login = async token => ( await fetch( `${ origin }/api/login`, { body: JSON.stringify( { token } ), headers: { 'Content-Type': `application/json`, Origin: origin }, method: `POST` } ) ).headers.get( `set-cookie` )?.split( `;` )[ 0 ]
    const get = ( id, Cookie, options = {} ) => fetch( `${ origin }/api/logos/${ id }`, { ...options, headers: { ...Cookie && { Cookie }, ...options.headers } } )
    const [ admin, ada ] = [ await login( `admin-key` ), await login( `ada-key` ) ]

    // An SVG with a script in it stays an image: no script, no request, also opened by itself
    const svg = await get( HERS, admin )
    assert.equal( svg.status, 200 )
    assert.equal( svg.headers.get( `content-type` ), `image/svg+xml` )
    assert.match( svg.headers.get( `content-security-policy` ), /^default-src 'none';.*sandbox$/ )
    assert.equal( svg.headers.get( `cache-control` ), `private, no-cache` )
    assert.equal( await svg.text(), SVG )

    const again = { headers: { 'If-None-Match': svg.headers.get( `etag` ) } }
    assert.equal( ( await get( HERS, admin, again ) ).status, 304 )
    assert.equal( ( await get( OTHER, ada, again ) ).status, 404 )

    // The type is what the bytes say
    const png = await get( OTHER, admin, { method: `HEAD` } )
    assert.deepEqual( [ png.status, png.headers.get( `content-type` ), png.headers.get( `content-length` ) ], [ 200, `image/png`, String( PNG.length ) ] )

    // A colleague: only her own folders' repositories
    assert.equal( ( await get( HERS, ada ) ).status, 200 )
    assert.equal( ( await get( OTHER, ada ) ).status, 404 )

    // A link out of the store, one nobody lists, a path, nobody signed in
    for( const id of [ LINK, UNLISTED, `..%2F..%2Fsecret`, `x` ] ) assert.equal( ( await get( id, admin ) ).status, 404, id )
    assert.equal( ( await get( HERS ) ).status, 401 )

    // The largest upload there can be reaches the host whole
    const upload = { protocol: 1, request_id: `00000000-0000-4000-8000-000000000001`, kind: `logo`, op: `upload`, repo_key: `hers`, png: `iVBORw0KGgo${ `A`.repeat( MAX_LOGO_CHARACTERS - 11 ) }` }
    const sent = await fetch( `${ origin }/api/host`, { method: `POST`, body: JSON.stringify( upload ), headers: { 'Content-Type': `application/json`, Cookie: admin, Origin: origin } } )
    assert.equal( sent.status, 202, await sent.text() )
    const [ filed ] = readdirSync( request_dir, { recursive: true } ).filter( name => name.endsWith( `.json` ) )
    const raw = readFileSync( join( request_dir, filed ) )
    assert.ok( raw.length <= MAX_REQUEST_BYTES )
    assert.equal( JSON.parse( raw ).png, upload.png )

} )

test( `the fleet's logos: only what can be a file's name; none on an older host`, () => {
    assert.deepEqual( normalize_fleet( { logos: { a: HERS, b: `../x`, c: null } } ).logos, { a: HERS } )
    assert.deepEqual( normalize_fleet( {} ).logos, {} )

    // Whether they can be changed: not on an older host, not when its config file turned them off, never by a colleague
    assert.deepEqual( normalize_fleet( {} ).logo_control, { on: null, sources: {} } )
    assert.equal( normalize_fleet( { logo_control: {} } ).logo_control.on, null )
    const logo_control = { on: false, sources: { a: { file: `logo.svg` } } }
    assert.deepEqual( normalize_fleet( { logo_control } ).logo_control, logo_control )
    assert.deepEqual( scope_host_document( `fleet`, { logo_control }, { user: ADA, grants: {} } ).logo_control, {} )
} )

test( `a logo's empty border goes, and one that would vanish on its card gets a tile`, () => {

    // A 20 × 20 picture with a filled part, in one color
    const picture = ( inside, [ red, green, blue, alpha = 255 ] ) => {
        const pixels = new Uint8ClampedArray( 20 * 20 * 4 )
        for( let at = 0; at < 400; at++ ) if( inside( at % 20, Math.floor( at / 20 ) ) ) pixels.set( [ red, green, blue, alpha ], at * 4 )
        return measure_logo( pixels, 20 )
    }
    const [ white, black ] = [ [ 255, 255, 255 ], [ 0, 0, 0 ] ]

    // Fills its square, wherever that is: shown as it is
    assert.deepEqual( picture( () => true, white ), { box: { left: 0, top: 0, side: 20 }, tile: null } )
    assert.deepEqual( picture( ( x, y ) => x >= 5 && x < 15 && y >= 2 && y < 12, black ), { box: { left: 5, top: 2, side: 10 }, tile: null } )
    // Wide: centered in a square, on a tile it shows on
    assert.deepEqual( picture( ( x, y ) => y >= 8 && y < 12, black ), { box: { left: 0, top: 0, side: 20 }, tile: `light` } )
    assert.equal( picture( ( x, y ) => y >= 8 && y < 12, white ).tile, `dark` )
    assert.equal( picture( ( x, y ) => y >= 8 && y < 12, [ 255, 255, 255, 100 ] ).tile, `dark` )
    // Nothing on it
    assert.deepEqual( picture( () => false, black ), { box: null, tile: null } )

} )
