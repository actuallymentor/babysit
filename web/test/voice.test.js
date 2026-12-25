import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { create_app } from '../server/app.js'
import { clock_of, read_spoken, spoken_words, with_mark } from '../src/modules/voice.js'
import { VOICE_MARK } from '../server/protocol.js'

const ADA = `u_aaaaaaaaaaaa`
const ADMINS = `v0123456789abcdef`
const ADAS = `vaaaaaaaaaaaaaaaa`
const sha256 = value => createHash( `sha256` ).update( value ).digest( `hex` )
const write = ( path, content ) => {
    mkdirSync( dirname( path ), { recursive: true } )
    writeFileSync( path, typeof content === `string` ? content : JSON.stringify( content ) )
}

const start_server = async ( { role = `write` } = {} ) => {
    const fixture = mkdtempSync( join( tmpdir(), `babysit-web-voice-` ) )
    const state_dir = join( fixture, `state` )
    const [ access_file, users_file, request_dir ] = [ `access.json`, `users.json`, `requests` ].map( name => join( fixture, name ) )
    mkdirSync( request_dir )
    write( access_file, { protocol: 1, role, token_sha256: sha256( `admin-key` ) } )
    write( users_file, { protocol: 1, users: [ { id: ADA, name: `Ada`, disabled: false, created_at: new Date().toISOString(), token_sha256: sha256( `ada-key` ), invite_sha256: null, invite_expires_at: null, git_name: `Ada`, git_email: `ada@example.com`, grants: { folders: [], devices: [], ports: false, env: false, rc_names: [], mounts: [], logins: [], session_cap: 4 } } ] } )
    write( join( state_dir, `voice`, `admin`, `${ ADMINS }.m4a` ), `0123456789` )
    write( join( state_dir, `voice`, ADA, `${ ADAS }.m4a` ), `ada` )
    write( join( fixture, `secret` ), `secret` )
    symlinkSync( join( fixture, `secret` ), join( state_dir, `voice`, `admin`, `v${ `b`.repeat( 16 ) }.m4a` ) )
    const clip = ( id, owner ) => ( { id, owner, thread_ids: [], seconds: 3, state: `waiting`, error: null, created_at: new Date().toISOString(), text: `[Voice message ${ id } 0:03]`, kind: `queue` } )
    write( join( state_dir, `host`, `voice.json` ), { protocol: 1, kind: `voice`, published_at: new Date().toISOString(), supported: true, ready: true, installing: false, done_bytes: 0, bytes: 1, error: null, clips: [ clip( ADMINS, `admin` ), clip( ADAS, ADA ) ] } )

    const server = create_app( { access_file, users_file, allow_insecure_http: true, heartbeat_ttl_ms: 5_000, login_limit: 50, login_window_ms: 60_000, public_origin: null, request_dir, request_ttl_ms: 20_000, session_ttl_ms: 60_000, state_dir, static_dir: join( fixture, `static` ), trust_proxy: false } )
    await new Promise( done => server.listen( 0, `127.0.0.1`, done ) )
    const origin = `http://127.0.0.1:${ server.address().port }`
    const login = async token => ( await fetch( `${ origin }/api/login`, { body: JSON.stringify( { token } ), headers: { 'Content-Type': `application/json`, Origin: origin }, method: `POST` } ) ).headers.get( `set-cookie` )?.split( `;` )[ 0 ]
    const get = ( path, Cookie, options = {} ) => fetch( `${ origin }${ path }`, { ...options, headers: { ...Cookie && { Cookie }, ...options.headers } } )
    get.origin = origin
    return { login, get, stop: () => {
        server.closeAllConnections()
        server.close()
        rmSync( fixture, { force: true, recursive: true } )
    } }
}

test( `a recording plays in parts, as phones ask for it`, async t => {
    const { get, login, stop } = await start_server()
    t.after( stop )
    const admin = await login( `admin-key` )

    const whole = await get( `/api/voice/${ ADMINS }`, admin )
    assert.equal( whole.status, 200 )
    assert.equal( whole.headers.get( `content-type` ), `audio/mp4` )
    assert.equal( whole.headers.get( `cache-control` ), `no-store` )
    assert.equal( await whole.text(), `0123456789` )

    const part = await get( `/api/voice/${ ADMINS }`, admin, { headers: { Range: `bytes=0-1` } } )
    assert.equal( part.status, 206 )
    assert.equal( part.headers.get( `content-range` ), `bytes 0-1/10` )
    assert.equal( await part.text(), `01` )

    assert.equal( ( await get( `/api/voice/${ ADMINS }`, admin, { headers: { Range: `bytes=50-` } } ) ).status, 416 )
    const head = await get( `/api/voice/${ ADMINS }`, admin, { method: `HEAD` } )
    assert.equal( head.headers.get( `content-length` ), `10` )
} )

test( `recordings reach their own people only`, async t => {
    const { get, login, stop } = await start_server()
    t.after( stop )
    const [ admin, ada ] = [ await login( `admin-key` ), await login( `ada-key` ) ]
    const status = async ( id, cookie ) => ( await get( `/api/voice/${ id }`, cookie ) ).status

    assert.equal( await status( ADMINS ), 401 )
    assert.equal( await status( ADMINS, ada ), 404 )
    assert.equal( await status( ADAS, ada ), 200 )
    assert.equal( await status( ADAS, admin ), 200 )
    // Links and paths out of the store
    for( const id of [ `v${ `b`.repeat( 16 ) }`, `v${ `c`.repeat( 16 ) }`, `..%2Fadmin%2F${ ADMINS }` ] ) assert.equal( await status( id, admin ), 404 )

    const clips = async cookie => ( await ( await get( `/api/voice`, cookie ) ).json() ).clips.map( ( { id } ) => id )
    assert.deepEqual( await clips( ada ), [ ADAS ] )
    assert.deepEqual( await clips( admin ), [ ADMINS, ADAS ] )
} )

test( `a read-only login hears nothing`, async t => {
    const { get, login, stop } = await start_server( { role: `read` } )
    t.after( stop )
    assert.notEqual( ( await get( `/api/voice/${ ADMINS }`, await login( `admin-key` ) ) ).status, 200 )
} )

test( `a recording is refused when another tab changed the login`, async t => {
    const { get, login, stop } = await start_server()
    t.after( stop )
    const ada = await login( `ada-key` )
    const post = body => get( `/api/host`, ada, { method: `POST`, body: JSON.stringify( { protocol: 1, kind: `voice_clip`, id: ADAS, op: `retry`, ...body } ), headers: { 'Content-Type': `application/json`, Origin: get.origin } } )
    assert.equal( ( await post( { signed_in_as: `admin` } ) ).status, 409 )
    assert.equal( ( await post( { signed_in_as: ADA } ) ).status, 202 )
} )

test( `a message with a recording reads as its words`, () => {
    const clip = { id: ADMINS, seconds: 67 }
    assert.equal( with_mark( ` Look: `, clip ), `Look:\n\n[Voice message ${ ADMINS } 1:07]` )
    // The host finds the mark the browser writes
    assert.equal( with_mark( ``, clip ).match( VOICE_MARK )[ 1 ], ADMINS )
    assert.equal( clock_of( 600 ), `10:00` )

    const sent = `Look:\n\n[Voice message ${ ADMINS } 1:07, transcribed]\nfix it\nnow`
    assert.deepEqual( read_spoken( sent ), { id: ADMINS, length: `1:07`, silent: false, typed: `Look:`, transcript: `fix it\nnow` } )
    assert.equal( read_spoken( `${ sent }\n\n[Recording of the voice message: /home/node/x.m4a]` ).transcript, `fix it\nnow` )
    assert.equal( spoken_words( sent ), `Look:\n\nfix it\nnow` )
    assert.equal( spoken_words( `[Voice message ${ ADMINS } 1:07, no speech heard]` ), `Voice message 1:07` )
    assert.equal( spoken_words( `plain` ), `plain` )
    assert.equal( read_spoken( undefined ), null )
} )
