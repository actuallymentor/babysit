import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { with_attachments } from '../../src/threads/attachments.js'
import { create_app } from '../server/app.js'
import { file_line, read_files, read_images, with_kept_files } from '../src/modules/images.js'

const ADA = `u_aaaaaaaaaaaa`
const [ ADMINS, ADAS, LINK, PAGE ] = [ `1`, `2`, `3`, `4` ].map( digit => digit.repeat( 12 ) )
const PNG = Buffer.from( [ 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3 ] )
const sha256 = value => createHash( `sha256` ).update( value ).digest( `hex` )

const start_server = async ( t, { role = `write` } = {} ) => {
    const fixture = mkdtempSync( join( tmpdir(), `babysit-web-images-` ) )
    const [ state_dir, access_file, users_file, request_dir ] = [ `state`, `access.json`, `users.json`, `requests` ].map( name => join( fixture, name ) )
    const write = ( path, content ) => {
        mkdirSync( dirname( path ), { recursive: true } )
        writeFileSync( path, content )
    }
    mkdirSync( request_dir )
    write( access_file, JSON.stringify( { protocol: 1, role, token_sha256: sha256( `admin-key` ) } ) )
    write( users_file, JSON.stringify( { protocol: 1, users: [ { id: ADA, name: `Ada`, disabled: false, created_at: new Date().toISOString(), token_sha256: sha256( `ada-key` ), invite_sha256: null, invite_expires_at: null, git_name: `Ada`, git_email: `ada@example.com`, grants: { folders: [], devices: [], ports: false, env: false, rc_names: [], mounts: [], logins: [], session_cap: 4 } } ] } ) )
    write( join( state_dir, `images`, `admin`, ADMINS ), PNG )
    write( join( state_dir, `images`, ADA, ADAS ), PNG )
    write( join( state_dir, `images`, `admin`, PAGE ), `<script>alert( 1 )</script>` )
    write( join( fixture, `secret.png` ), PNG )
    symlinkSync( join( fixture, `secret.png` ), join( state_dir, `images`, `admin`, LINK ) )

    const server = create_app( { access_file, users_file, allow_insecure_http: true, heartbeat_ttl_ms: 5_000, login_limit: 50, login_window_ms: 60_000, public_origin: null, request_dir, request_ttl_ms: 20_000, session_ttl_ms: 60_000, state_dir, static_dir: join( fixture, `static` ), trust_proxy: false } )
    await new Promise( done => server.listen( 0, `127.0.0.1`, done ) )
    t.after( () => {
        server.closeAllConnections()
        server.close()
        rmSync( fixture, { force: true, recursive: true } )
    } )
    const origin = `http://127.0.0.1:${ server.address().port }`
    const login = async token => ( await fetch( `${ origin }/api/login`, { body: JSON.stringify( { token } ), headers: { 'Content-Type': `application/json`, Origin: origin }, method: `POST` } ) ).headers.get( `set-cookie` )?.split( `;` )[ 0 ]
    const get = ( id, Cookie, { headers, ...options } = {} ) => fetch( `${ origin }/api/images/${ id }`, { ...options, headers: { ...Cookie && { Cookie }, ...headers } } )
    return { get, login }
}

test( `an image is served by its bytes, and once per browser`, async t => {
    const { get, login } = await start_server( t )
    const admin = await login( `admin-key` )

    const image = await get( ADMINS, admin )
    assert.equal( image.status, 200 )
    assert.equal( image.headers.get( `content-type` ), `image/png` )
    assert.equal( image.headers.get( `x-content-type-options` ), `nosniff` )
    assert.deepEqual( Buffer.from( await image.arrayBuffer() ), PNG )

    const again = await get( ADMINS, admin, { headers: { 'If-None-Match': image.headers.get( `etag` ) } } )
    assert.equal( again.status, 304 )
    const head = await get( ADMINS, admin, { method: `HEAD` } )
    assert.equal( head.headers.get( `content-length` ), String( PNG.length ) )

    // A page, a link out of the store, a path, nothing
    for( const id of [ PAGE, LINK, `..%2Fadmin%2F${ ADMINS }`, `5`.repeat( 12 ) ] ) assert.equal( ( await get( id, admin ) ).status, 404 )
} )

test( `images reach their own people only, a cached copy too`, async t => {
    const { get, login } = await start_server( t )
    const [ admin, ada ] = [ await login( `admin-key` ), await login( `ada-key` ) ]
    const status = async ( ...request ) => ( await get( ...request ) ).status

    assert.equal( await status( ADMINS ), 401 )
    assert.equal( await status( ADMINS, ada ), 404 )
    assert.equal( await status( ADMINS, ada, { headers: { 'If-None-Match': `"${ ADMINS }"` } } ), 404 )
    assert.equal( await status( ADAS, ada ), 200 )
    assert.equal( await status( ADAS, admin ), 200 )
} )

test( `a read-only login sees the images of the messages it reads`, async t => {
    const { get, login } = await start_server( t, { role: `read` } )
    assert.equal( ( await get( ADMINS, await login( `admin-key` ) ) ).status, 200 )
} )

test( `a waiting message gives up its files, and gets the same lines back`, () => {
    const hash = `0123456789ab`
    const files = [ `shot.png`, `notes (1).txt` ].map( ( name, at ) => ( { path: `/tmp/babysit-attachments/${ hash }/${ name }`, size: 1_024, image: !at } ) )
    const text = with_attachments( `Read these`, files )
    const read = read_files( text )
    assert.equal( read.text, `Read these` )
    assert.deepEqual( read.files.map( ( { name, preview } ) => [ name, preview ] ), [ [ `shot.png`, `/api/images/${ hash }` ], [ `notes (1).txt`, null ] ] )
    assert.equal( with_kept_files( read.text, read.files ), text )
    assert.deepEqual( read_files( `No files` ), { text: `No files`, files: [] } )
    // Someone's own words that only look like it stay words
    assert.equal( read_files( `See\n\n[Attached file: build log]` ).text, `See\n\n[Attached file: build log]` )
    // The estimate is never short of the real line
    read.files.forEach( ( { name, line } ) => assert.ok( file_line( name ).length >= line.length ) )
} )

test( `a message is taken apart as the host put it together`, () => {
    const file = ( name, image ) => ( { path: `/tmp/babysit-attachments/${ ADMINS }/${ name }`, size: 2_048, image } )
    const sent = with_attachments( `Look\n\nhere`, [ file( `a.png`, true ), file( `b.csv`, false ), file( `résumé.jpg`, true ) ] )
    assert.deepEqual( read_images( sent ), {
        text: `Look\n\nhere\n[Attached file: /tmp/babysit-attachments/${ ADMINS }/b.csv (2 KB)]`,
        images: [ { name: `a.png`, src: `/api/images/${ ADMINS }` }, { name: `résumé.jpg`, src: `/api/images/${ ADMINS }` } ],
    } )
    assert.deepEqual( read_images( with_attachments( `Two`, [ file( `a.png`, true ), file( `b.png`, true ) ] ) ).text, `Two` )

    // Talking about such a line is not sending one
    const quoted = `What is [Attached image: /tmp/babysit-attachments/${ ADMINS }/a.png] for?`
    assert.deepEqual( read_images( quoted ), { text: quoted, images: [] } )
    assert.deepEqual( read_images( undefined ), { text: undefined, images: [] } )
} )
