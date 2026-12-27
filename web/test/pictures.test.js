import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { create_app } from '../server/app.js'

const ADA = `u_aaaaaaaaaaaa`
const [ SHARED, PRIVATE, LINK, UNLISTED, EARLIER ] = [ `1`, `2`, `3`, `4`, `5` ].map( digit => digit.repeat( 12 ) )
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"></svg>`
const sha256 = value => createHash( `sha256` ).update( value ).digest( `hex` )

test( `a picture reaches whoever sees its repository, once, and can do nothing on its own`, async t => {

    const fixture = mkdtempSync( join( tmpdir(), `babysit-web-pictures-` ) )
    const [ state_dir, access_file, users_file, request_dir ] = [ `state`, `access.json`, `users.json`, `requests` ].map( name => join( fixture, name ) )
    const write = ( path, content ) => {
        mkdirSync( dirname( path ), { recursive: true } )
        writeFileSync( path, content )
    }
    mkdirSync( request_dir )
    write( access_file, JSON.stringify( { protocol: 1, role: `write`, token_sha256: sha256( `admin-key` ) } ) )
    write( users_file, JSON.stringify( { protocol: 1, users: [ { id: ADA, name: `Ada`, disabled: false, created_at: new Date().toISOString(), token_sha256: sha256( `ada-key` ), invite_sha256: null, invite_expires_at: null, git_name: `Ada`, git_email: `ada@example.com`, grants: { folders: [ `/dev/shared` ], devices: [], ports: false, env: false, rc_names: [], mounts: [], logins: [], session_cap: 4 } } ] } ) )
    write( join( fixture, `api-keys.json` ), JSON.stringify( { protocol: 1, keys: [ { name: `ci`, token_sha256: sha256( `api-key` ) } ] } ) )
    write( join( state_dir, `host`, `fleet.json` ), JSON.stringify( {
        protocol: 1, generated_at: new Date().toISOString(), roots: [ `/dev` ], repos: [ { key: `shared`, path: `/dev/shared`, name: `shared` }, { key: `private`, path: `/dev/private`, name: `private` } ],
        pictures: { shared: { id: SHARED, hue: 195, earlier: [ { id: EARLIER, subject: `An owl` } ] }, private: { id: PRIVATE, hue: 335 }, linked: { id: LINK, hue: 140 } },
    } ) )
    for( const id of [ SHARED, PRIVATE, UNLISTED, EARLIER ] ) write( join( state_dir, `pictures`, `${ id }.svg` ), SVG )
    write( join( state_dir, `pictures`, `${ SHARED }-still.svg` ), SVG )
    write( join( fixture, `secret.svg` ), SVG )
    symlinkSync( join( fixture, `secret.svg` ), join( state_dir, `pictures`, `${ LINK }.svg` ) )

    const server = create_app( { access_file, users_file, allow_insecure_http: true, heartbeat_ttl_ms: 5_000, login_limit: 50, login_window_ms: 60_000, public_origin: null, request_dir, request_ttl_ms: 20_000, session_ttl_ms: 60_000, state_dir, static_dir: join( fixture, `static` ), trust_proxy: false } )
    await new Promise( done => server.listen( 0, `127.0.0.1`, done ) )
    t.after( () => {
        server.closeAllConnections()
        server.close()
        rmSync( fixture, { force: true, recursive: true } )
    } )
    const origin = `http://127.0.0.1:${ server.address().port }`
    const login = async token => ( await fetch( `${ origin }/api/login`, { body: JSON.stringify( { token } ), headers: { 'Content-Type': `application/json`, Origin: origin }, method: `POST` } ) ).headers.get( `set-cookie` )?.split( `;` )[ 0 ]
    const get = ( name, Cookie, options = {} ) => fetch( `${ origin }/api/pictures/${ name }`, { ...options, headers: { ...Cookie && { Cookie } } } )
    const [ admin, ada ] = [ await login( `admin-key` ), await login( `ada-key` ) ]

    const picture = await get( `${ SHARED }.svg`, admin )
    assert.equal( picture.status, 200 )
    assert.equal( picture.headers.get( `content-type` ), `image/svg+xml` )
    assert.match( picture.headers.get( `content-security-policy` ), /default-src 'none'.*sandbox/ )
    assert.match( picture.headers.get( `cache-control` ), /private.*immutable/ )
    assert.equal( await picture.text(), SVG )
    assert.equal( ( await get( `${ SHARED }-still.svg`, admin, { method: `HEAD` } ) ).headers.get( `content-length` ), String( SVG.length ) )

    // Hers, someone else's, and nobody's
    const status = async ( ...request ) => ( await get( ...request ) ).status
    assert.equal( await status( `${ SHARED }.svg`, ada ), 200 )
    assert.equal( await status( `${ EARLIER }.svg`, ada ), 200 )
    assert.equal( await status( `${ PRIVATE }.svg`, ada ), 404 )
    assert.equal( await status( `${ PRIVATE }.svg`, admin ), 200 )
    assert.equal( await status( `${ SHARED }.svg` ), 401 )
    for( const name of [ `${ LINK }.svg`, `${ UNLISTED }.svg`, SHARED, `..%2Fhost%2Ffleet.json`, `${ SHARED }-still.svg.tmp` ] ) assert.equal( await status( name, admin ), 404 )

    // The README offers it to scripts too
    const by_key = await fetch( `${ origin }/api/pictures/${ SHARED }.svg`, { headers: { Authorization: `Bearer api-key` } } )
    assert.equal( by_key.status, 200 )
    assert.equal( await by_key.text(), SVG )

    // Her fleet names only the pictures of repositories she has
    const fleet = await ( await fetch( `${ origin }/api/fleet`, { headers: { Cookie: ada } } ) ).json()
    assert.deepEqual( Object.keys( fleet.pictures ), [ `shared` ] )

} )
