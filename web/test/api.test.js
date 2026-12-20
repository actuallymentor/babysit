import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { create_app } from '../server/app.js'

const access_document = ( token, role=`write` ) => JSON.stringify( {
    protocol: 1,
    role,
    token_sha256: createHash( `sha256` ).update( token ).digest( `hex` ),
} )

const session_document = ( overrides={} ) => ( {
    actions: [ `read`, `shelve`, `freeze`, `unfreeze`, `restart`, `force_restart` ],
    activity: `idle`,
    agent: `codex`,
    attachment: `detached`,
    directory: `~/project`,
    epoch: `epoch-1`,
    last_message: `## Finished\n\n- one\n- two`,
    modifiers: [ `yolo` ],
    name: `ship-feature`,
    protocol: 1,
    raw_screen: `raw pane`,
    results: [],
    revision: 7,
    session_id: `session-1`,
    updated_at: new Date().toISOString(),
    ...overrides,
} )

const api_request = async ( origin, path, { body, cookie, method=`GET`, request_headers={}, request_origin=origin }={} ) => {
    const headers = { ...request_headers }
    if( body ) headers[ `Content-Type` ] = `application/json`
    if( cookie ) headers.Cookie = cookie
    if( method === `POST` ) headers.Origin = request_origin

    const response = await fetch( `${ origin }${ path }`, { body: body && JSON.stringify( body ), headers, method } )
    const response_body = await response.json()
    return { body: response_body, cookie: response.headers.get( `set-cookie` )?.split( `;` )[ 0 ], headers: response.headers, status: response.status }
}

test( `authenticated bridge API`, async () => {
    const fixture = mkdtempSync( join( tmpdir(), `babysit-web-api-` ) )
    const state_dir = join( fixture, `state` )
    const request_dir = join( fixture, `requests` )
    const access_file = join( fixture, `access.json` )
    mkdirSync( state_dir )
    mkdirSync( request_dir )
    writeFileSync( access_file, access_document( `correct horse` ) )
    writeFileSync( join( state_dir, `session-1.json` ), JSON.stringify( session_document() ) )
    writeFileSync( join( state_dir, `stale.json` ), JSON.stringify( session_document( { epoch: `epoch-stale`, session_id: `stale` } ) ) )
    utimesSync( join( state_dir, `stale.json` ), new Date( 0 ), new Date( 0 ) )
    const orphan_request = join( request_dir, `old-session--old-epoch--123e4567-e89b-42d3-a456-426614174000.json` )
    const orphan_temporary = join( request_dir, `.babysit-web-123e4567-e89b-42d3-a456-426614174000.tmp` )
    writeFileSync( orphan_request, `{}` )
    writeFileSync( orphan_temporary, `{}` )
    writeFileSync( join( request_dir, `host-owned.txt` ), `keep` )
    utimesSync( orphan_request, new Date( 0 ), new Date( 0 ) )
    utimesSync( orphan_temporary, new Date( 0 ), new Date( 0 ) )

    const server = create_app( {
        access_file,
        allow_insecure_http: true,
        heartbeat_ttl_ms: 5_000,
        login_limit: 1,
        login_window_ms: 60_000,
        public_origin: null,
        request_dir,
        request_ttl_ms: 500,
        session_ttl_ms: 60_000,
        state_dir,
        static_dir: join( fixture, `static` ),
        trust_proxy: true,
    } )
    await new Promise( resolve_listen => server.listen( 0, `127.0.0.1`, resolve_listen ) )
    const origin = `http://127.0.0.1:${ server.address().port }`

    try {
        const anonymous = await api_request( origin, `/api/sessions` )
        assert.equal( anonymous.status, 401 )

        const foreign_origin = await api_request( origin, `/api/login`, { body: { token: `correct horse` }, method: `POST`, request_origin: `https://attacker.example` } )
        assert.equal( foreign_origin.status, 403 )

        const wrong_login = await api_request( origin, `/api/login`, {
            body: { token: `wrong` },
            method: `POST`,
            request_headers: { 'X-Forwarded-For': `198.51.100.1` },
        } )
        assert.equal( wrong_login.status, 401 )

        const limited_login = await api_request( origin, `/api/login`, {
            body: { token: `correct horse` },
            method: `POST`,
            request_headers: { 'X-Forwarded-For': `198.51.100.1` },
        } )
        assert.equal( limited_login.status, 429 )

        const login = await api_request( origin, `/api/login`, {
            body: { token: `correct horse` },
            method: `POST`,
            request_headers: { 'X-Forwarded-For': `198.51.100.2` },
        } )
        assert.equal( login.status, 200 )
        assert.equal( login.body.role, `write` )
        assert.match( login.headers.get( `set-cookie` ), /HttpOnly; SameSite=Strict/ )
        assert.doesNotMatch( login.headers.get( `set-cookie` ), /Secure/ )

        const list = await api_request( origin, `/api/sessions`, { cookie: login.cookie } )
        assert.equal( list.status, 200 )
        assert.equal( list.body.sessions.length, 1 )
        assert.equal( list.body.sessions[ 0 ].session_id, `session-1` )
        assert.equal( `last_message` in list.body.sessions[ 0 ], false )
        assert.match( list.headers.get( `content-security-policy` ), /frame-ancestors 'none'/ )
        assert.equal( list.headers.get( `cache-control` ), `no-store` )

        const detail = await api_request( origin, `/api/sessions/session-1`, { cookie: login.cookie } )
        assert.equal( detail.body.session.last_message, `## Finished\n\n- one\n- two` )
        assert.equal( detail.body.session.raw_screen, `raw pane` )

        writeFileSync( join( state_dir, `session-1.json` ), JSON.stringify( session_document( { activity: `waiting` } ) ) )
        const waiting_detail = await api_request( origin, `/api/sessions/session-1`, { cookie: login.cookie } )
        const waiting_list = await api_request( origin, `/api/sessions`, { cookie: login.cookie } )
        assert.equal( waiting_detail.body.session.activity, `waiting` )
        assert.equal( waiting_list.body.sessions[ 0 ].activity, `waiting` )
        assert.equal( waiting_detail.body.session.last_message, detail.body.session.last_message )

        writeFileSync( join( state_dir, `session-1.json` ), JSON.stringify( session_document( { activity: `unknown` } ) ) )
        const unknown_detail = await api_request( origin, `/api/sessions/session-1`, { cookie: login.cookie } )
        const unknown_list = await api_request( origin, `/api/sessions`, { cookie: login.cookie } )
        assert.equal( unknown_detail.body.session.activity, `unknown` )
        assert.equal( unknown_list.body.sessions[ 0 ].activity, `unknown` )

        writeFileSync( join( state_dir, `session-1.json` ), JSON.stringify( session_document( { last_message: `` } ) ) )
        const no_reply = await api_request( origin, `/api/sessions/session-1`, { cookie: login.cookie } )
        assert.equal( no_reply.body.session.last_message, `` )
        assert.equal( no_reply.body.session.raw_screen, `raw pane` )

        writeFileSync( join( state_dir, `session-1.json` ), JSON.stringify( session_document( { busy: true } ) ) )
        const busy_detail = await api_request( origin, `/api/sessions/session-1`, { cookie: login.cookie } )
        assert.equal( busy_detail.body.session.last_message, detail.body.session.last_message )
        // Monitors from before 1.63.0 still publish `busy`; it never refuses a person
        const sent = await api_request( origin, `/api/sessions/session-1/messages`, {
            body: { text: `Continue\ncarefully` },
            cookie: login.cookie,
            method: `POST`,
        } )
        assert.equal( sent.status, 202 )
        writeFileSync( join( state_dir, `session-1.json` ), JSON.stringify( session_document() ) )
        const queued = await api_request( origin, `/api/sessions/session-1`, { cookie: login.cookie } )
        assert.deepEqual( queued.body.pending, [ { request_id: sent.body.request_id, status: `pending` } ] )
        const request_filename = readdirSync( request_dir ).find( filename => filename.startsWith( `session-1--` ) )
        assert.match( request_filename, /^session-1--epoch-1--[a-f0-9-]+\.json$/ )
        assert.deepEqual( JSON.parse( readFileSync( join( request_dir, request_filename ), `utf8` ) ), {
            epoch: `epoch-1`,
            kind: `text`,
            protocol: 1,
            request_id: sent.body.request_id,
            session_id: `session-1`,
            text: `Continue\ncarefully`,
            user: `admin`,
        } )
        unlinkSync( join( request_dir, request_filename ) )
        writeFileSync( join( state_dir, `session-1.json` ), JSON.stringify( session_document( {
            results: [ { request_id: sent.body.request_id, status: `accepted`, message: `Delivered` } ],
        } ) ) )
        const delivered = await api_request( origin, `/api/sessions/session-1`, { cookie: login.cookie } )
        assert.deepEqual( delivered.body.pending, [ { request_id: sent.body.request_id, status: `accepted`, message: `Delivered` } ] )

        const unsupported = await api_request( origin, `/api/sessions/session-1/messages`, {
            body: { text: `hide\u202esecret` },
            cookie: login.cookie,
            method: `POST`,
        } )
        assert.equal( unsupported.status, 400 )

        const expiring = await api_request( origin, `/api/sessions/session-1/messages`, {
            body: { text: `Time out this request` },
            cookie: login.cookie,
            method: `POST`,
        } )
        assert.equal( expiring.status, 202 )
        await new Promise( resolve_wait => setTimeout( resolve_wait, 1_100 ) )
        assert.deepEqual( readdirSync( request_dir ), [ `host-owned.txt` ] )

        const queue_files = Array.from( { length: 63 }, ( _, index ) => join( request_dir, `queue-${ index }.tmp` ) )
        queue_files.forEach( path => writeFileSync( path, `{}` ) )
        const queue_full = await api_request( origin, `/api/sessions/session-1/messages`, {
            body: { text: `One too many` },
            cookie: login.cookie,
            method: `POST`,
        } )
        assert.equal( queue_full.status, 429 )
        queue_files.forEach( path => unlinkSync( path ) )

        const replacement = `${ access_file }.new`
        writeFileSync( replacement, access_document( `viewer key`, `read` ) )
        renameSync( replacement, access_file )

        const revoked = await api_request( origin, `/api/me`, { cookie: login.cookie } )
        assert.equal( revoked.status, 401 )

        const read_login = await api_request( origin, `/api/login`, {
            body: { token: `viewer key` },
            method: `POST`,
            request_headers: { 'X-Forwarded-For': `198.51.100.3` },
        } )
        const read_send = await api_request( origin, `/api/sessions/session-1/messages`, {
            body: { text: `Should fail` },
            cookie: read_login.cookie,
            method: `POST`,
        } )
        assert.equal( read_send.status, 403 )
    } finally {
        await new Promise( resolve_close => server.close( resolve_close ) )
        rmSync( fixture, { force: true, recursive: true } )
    }
} )

test( `read-only API keys`, async () => {
    const fixture = mkdtempSync( join( tmpdir(), `babysit-web-keys-` ) )
    const state_dir = join( fixture, `state` )
    const request_dir = join( fixture, `requests` )
    mkdirSync( state_dir )
    mkdirSync( request_dir )
    writeFileSync( join( fixture, `access.json` ), access_document( `correct horse` ) )
    writeFileSync( join( state_dir, `session-1.json` ), JSON.stringify( session_document() ) )

    const server = create_app( {
        access_file: join( fixture, `access.json` ),
        allow_insecure_http: true,
        heartbeat_ttl_ms: 5_000,
        login_limit: 8,
        login_window_ms: 60_000,
        public_origin: null,
        request_dir,
        request_ttl_ms: 500,
        session_ttl_ms: 60_000,
        state_dir,
        static_dir: join( fixture, `static` ),
        trust_proxy: false,
    } )
    await new Promise( resolve_listen => server.listen( 0, `127.0.0.1`, resolve_listen ) )
    const origin = `http://127.0.0.1:${ server.address().port }`
    const bearer = key => ( { request_headers: { Authorization: `Bearer ${ key }` } } )

    try {
        // No key file yet: every key is refused
        assert.equal( ( await api_request( origin, `/api/status`, bearer( `bsk_one` ) ) ).status, 401 )

        // Keys apply without a restart
        writeFileSync( join( fixture, `api-keys.json` ), JSON.stringify( { protocol: 1, keys: [
            { name: `grafana`, token_sha256: createHash( `sha256` ).update( `bsk_one` ).digest( `hex` ) },
        ] } ) )

        const status = await api_request( origin, `/api/status`, bearer( `bsk_one` ) )
        assert.equal( status.status, 200 )
        assert.equal( status.body.sessions.length, 1 )
        assert.equal( status.cookie, undefined )
        assert.deepEqual( ( await api_request( origin, `/api/me`, bearer( `bsk_one` ) ) ).body, { role: `read`, user: { id: `admin`, name: `Admin`, admin: true, grants: null } } )
        assert.equal( ( await api_request( origin, `/api/sessions/session-1`, bearer( `bsk_one` ) ) ).status, 200 )
        assert.equal( ( await api_request( origin, `/api/status`, bearer( `bsk_two` ) ) ).status, 401 )

        // The browser access token is not an API key
        assert.equal( ( await api_request( origin, `/api/status`, bearer( `correct horse` ) ) ).status, 401 )

        // Read-only: no messages, even with a matching origin
        const write = await api_request( origin, `/api/sessions/session-1/messages`, { ...bearer( `bsk_one` ), body: { text: `hi` }, method: `POST` } )
        assert.equal( write.status, 403 )
        assert.deepEqual( readdirSync( request_dir ), [] )
    } finally {
        await new Promise( resolve_close => server.close( resolve_close ) )
        rmSync( fixture, { force: true, recursive: true } )
    }
} )

test( `production proxy and HTTP cookie policy`, async () => {
    const fixture = mkdtempSync( join( tmpdir(), `babysit-web-proxy-` ) )
    const state_dir = join( fixture, `state` )
    const request_dir = join( fixture, `requests` )
    const access_file = join( fixture, `access.json` )
    mkdirSync( state_dir )
    mkdirSync( request_dir )
    writeFileSync( access_file, access_document( `proxy key` ) )

    const server = create_app( {
        access_file,
        allow_insecure_http: false,
        heartbeat_ttl_ms: 5_000,
        login_limit: 8,
        login_window_ms: 60_000,
        public_origin: null,
        request_dir,
        request_ttl_ms: 20_000,
        session_ttl_ms: 60_000,
        state_dir,
        static_dir: join( fixture, `static` ),
        trust_proxy: true,
    } )
    await new Promise( resolve_listen => server.listen( 0, `127.0.0.1`, resolve_listen ) )
    const origin = `http://127.0.0.1:${ server.address().port }`

    try {
        const plain_http = await api_request( origin, `/api/login`, { body: { token: `proxy key` }, method: `POST` } )
        assert.equal( plain_http.status, 400 )
        assert.match( plain_http.body.error, /HTTPS is required/ )

        const proxied_https = await api_request( origin, `/api/login`, {
            body: { token: `proxy key` },
            method: `POST`,
            request_headers: {
                'X-Forwarded-For': `198.51.100.4`,
                'X-Forwarded-Host': `babysit.example.com`,
                'X-Forwarded-Proto': `https`,
            },
            request_origin: `https://babysit.example.com`,
        } )
        assert.equal( proxied_https.status, 200 )
        assert.match( proxied_https.headers.get( `set-cookie` ), /Secure/ )
    } finally {
        await new Promise( resolve_close => server.close( resolve_close ) )
        rmSync( fixture, { force: true, recursive: true } )
    }
} )

test( `sessions survive restarts, renew on use, and die with logout or token rotation`, async () => {
    const fixture = mkdtempSync( join( tmpdir(), `babysit-web-session-` ) )
    const access_file = join( fixture, `access.json` )
    mkdirSync( join( fixture, `state` ) )
    mkdirSync( join( fixture, `requests` ) )
    writeFileSync( access_file, access_document( `persistent key` ) )

    const config = {
        access_file,
        allow_insecure_http: true,
        heartbeat_ttl_ms: 5_000,
        login_limit: 8,
        login_window_ms: 60_000,
        public_origin: null,
        request_dir: join( fixture, `requests` ),
        request_ttl_ms: 500,
        session_ttl_ms: 60_000,
        state_dir: join( fixture, `state` ),
        static_dir: join( fixture, `static` ),
        trust_proxy: false,
    }
    const start = async ( overrides={} ) => {
        const server = create_app( { ...config, ...overrides } )
        await new Promise( resolve_listen => server.listen( 0, `127.0.0.1`, resolve_listen ) )
        return { origin: `http://127.0.0.1:${ server.address().port }`, server }
    }
    const stop = ( { server } ) => new Promise( resolve_close => server.close( resolve_close ) )

    try {
        // Log in, then restart the server: the signed cookie still works
        const first = await start()
        const login = await api_request( first.origin, `/api/login`, { body: { token: `persistent key` }, method: `POST` } )
        assert.equal( login.status, 200 )
        await stop( first )

        const second = await start()
        const me = await api_request( second.origin, `/api/me`, { cookie: login.cookie } )
        assert.equal( me.status, 200 )
        assert.equal( me.body.role, `write` )
        assert.equal( me.cookie, undefined )

        // A tampered payload or signature is rejected
        const [ name, value ] = login.cookie.split( `=` )
        const [ payload, signature ] = decodeURIComponent( value ).split( `.` )
        const forged_payload = Buffer.from( JSON.stringify( { expires_at: Date.now() + 1e9, family: `x`, role: `write` } ) ).toString( `base64url` )
        const forged = await api_request( second.origin, `/api/me`, { cookie: `${ name }=${ forged_payload }.${ signature }` } )
        assert.equal( forged.status, 401 )
        const bad_signature = await api_request( second.origin, `/api/me`, { cookie: `${ name }=${ payload }.${ signature.slice( 0, -2 ) }AA` } )
        assert.equal( bad_signature.status, 401 )
        await stop( second )

        // Past half its lifetime, /api/me reissues a fresh cookie
        const short = await start( { session_ttl_ms: 1_000 } )
        const short_login = await api_request( short.origin, `/api/login`, { body: { token: `persistent key` }, method: `POST` } )
        await new Promise( resolve_wait => setTimeout( resolve_wait, 600 ) )
        const renewed = await api_request( short.origin, `/api/me`, { cookie: short_login.cookie } )
        assert.equal( renewed.status, 200 )
        assert.ok( renewed.cookie && renewed.cookie !== short_login.cookie )
        await new Promise( resolve_wait => setTimeout( resolve_wait, 500 ) )
        assert.equal( ( await api_request( short.origin, `/api/me`, { cookie: short_login.cookie } ) ).status, 401 )
        assert.equal( ( await api_request( short.origin, `/api/me`, { cookie: renewed.cookie } ) ).status, 200 )
        await stop( short )

        // Logout from a renewed cookie also revokes the cookie it replaced
        const family = await start( { session_ttl_ms: 1_000 } )
        const original = await api_request( family.origin, `/api/login`, { body: { token: `persistent key` }, method: `POST` } )
        await new Promise( resolve_wait => setTimeout( resolve_wait, 600 ) )
        const successor = await api_request( family.origin, `/api/sessions`, { cookie: original.cookie } )
        assert.ok( successor.cookie && successor.cookie !== original.cookie )
        assert.equal( ( await api_request( family.origin, `/api/logout`, { body: {}, cookie: successor.cookie, method: `POST` } ) ).status, 200 )
        assert.equal( ( await api_request( family.origin, `/api/me`, { cookie: original.cookie } ) ).status, 401 )
        assert.equal( ( await api_request( family.origin, `/api/me`, { cookie: successor.cookie } ) ).status, 401 )
        await stop( family )

        // Logout revokes the cookie; rotating the token invalidates the rest
        const third = await start()
        const kept = await api_request( third.origin, `/api/login`, { body: { token: `persistent key` }, method: `POST` } )
        const dropped = await api_request( third.origin, `/api/login`, { body: { token: `persistent key` }, method: `POST` } )
        assert.equal( ( await api_request( third.origin, `/api/logout`, { body: {}, cookie: dropped.cookie, method: `POST` } ) ).status, 200 )
        assert.equal( ( await api_request( third.origin, `/api/me`, { cookie: dropped.cookie } ) ).status, 401 )
        assert.equal( ( await api_request( third.origin, `/api/me`, { cookie: kept.cookie } ) ).status, 200 )

        writeFileSync( access_file, access_document( `rotated key` ) )
        assert.equal( ( await api_request( third.origin, `/api/me`, { cookie: kept.cookie } ) ).status, 401 )
        await stop( third )
    } finally {
        rmSync( fixture, { force: true, recursive: true } )
    }
} )

test( `status aggregates containers and account usage`, async () => {
    const fixture = mkdtempSync( join( tmpdir(), `babysit-web-status-` ) )
    const state_dir = join( fixture, `state` )
    const request_dir = join( fixture, `requests` )
    const access_file = join( fixture, `access.json` )
    mkdirSync( state_dir )
    mkdirSync( request_dir )
    writeFileSync( access_file, access_document( `status key` ) )

    const container = ( cpu_percent, memory_bytes ) => ( { cpu_percent, host_cpus: 8, host_memory_bytes: 16_000, memory_bytes, sampled_at: new Date().toISOString() } )
    writeFileSync( join( state_dir, `one.json` ), JSON.stringify( session_document( { container: container( 10, 1_000 ), epoch: `e1`, session_id: `one` } ) ) )
    writeFileSync( join( state_dir, `two.json` ), JSON.stringify( session_document( { container: container( 5.5, 500 ), epoch: `e2`, session_id: `two` } ) ) )
    writeFileSync( join( state_dir, `three.json` ), JSON.stringify( session_document( { container: { cpu_percent: `hot` }, epoch: `e3`, session_id: `three` } ) ) )
    // No host core count: memory counts, CPU stays out of the host-share total
    writeFileSync( join( state_dir, `four.json` ), JSON.stringify( session_document( { container: { ...container( null, 250 ), host_cpus: null }, epoch: `e4`, session_id: `four` } ) ) )
    writeFileSync( join( state_dir, `account-usage.json` ), JSON.stringify( {
        agents: [
            { account: `work`, agent: `claude`, limits: [ { name: `session / 5h`, resets_at: `2026-10-13T15:00:00Z`, token: `x`, used_percent: 42 } ], provider: `anthropic`, status: `ok` },
            { account: `default`, agent: `claude`, limits: [ { name: `session / 5h`, used_percent: 7 } ], provider: `anthropic`, status: `ok` },
        ],
        fetched_at: `2026-10-13T12:00:00Z`,
        kind: `account_usage`,
        protocol: 1,
    } ) )

    const server = create_app( {
        access_file,
        allow_insecure_http: true,
        heartbeat_ttl_ms: 5_000,
        login_limit: 5,
        login_window_ms: 60_000,
        public_origin: null,
        request_dir,
        request_ttl_ms: 500,
        session_ttl_ms: 60_000,
        state_dir,
        static_dir: join( fixture, `static` ),
        trust_proxy: false,
    } )
    await new Promise( resolve_listen => server.listen( 0, `127.0.0.1`, resolve_listen ) )
    const origin = `http://127.0.0.1:${ server.address().port }`

    try {
        assert.equal( ( await api_request( origin, `/api/status` ) ).status, 401 )

        const login = await api_request( origin, `/api/login`, { body: { token: `status key` }, method: `POST` } )
        const status = await api_request( origin, `/api/status`, { cookie: login.cookie } )
        assert.equal( status.status, 200 )
        assert.deepEqual( status.body.sessions.map( session => session.session_id ).sort(), [ `four`, `one`, `three`, `two` ] )
        assert.equal( status.body.sessions.find( session => session.session_id === `three` ).container, null )
        assert.deepEqual( status.body.containers, { cpu_percent: 15.5, host_cpus: 8, host_memory_bytes: 16_000, memory_bytes: 1_750, sampled: 3, sessions: 4 } )
        assert.equal( status.body.usage.stale, false )
        assert.equal( status.body.usage.agents[ 0 ].limits[ 0 ].used_percent, 42 )
        assert.equal( `token` in status.body.usage.agents[ 0 ].limits[ 0 ], false )
        assert.deepEqual( status.body.usage.agents.map( agent => agent.account ), [ `work`, `default` ] )
        assert.ok( Date.parse( status.body.generated_at ) )

        // A day-old usage file is dropped; sessions still report
        utimesSync( join( state_dir, `account-usage.json` ), new Date( 0 ), new Date( 0 ) )
        assert.equal( ( await api_request( origin, `/api/status`, { cookie: login.cookie } ) ).body.usage, null )
    } finally {
        await new Promise( resolve_close => server.close( resolve_close ) )
        rmSync( fixture, { force: true, recursive: true } )
    }
} )

test( `session actions queue watch shortcuts for write keys only`, async () => {
    const fixture = mkdtempSync( join( tmpdir(), `babysit-web-actions-` ) )
    const state_dir = join( fixture, `state` )
    const request_dir = join( fixture, `requests` )
    const access_file = join( fixture, `access.json` )
    mkdirSync( state_dir )
    mkdirSync( request_dir )
    writeFileSync( access_file, access_document( `writer` ) )
    writeFileSync( join( state_dir, `session-1.json` ), JSON.stringify( session_document() ) )

    const server = create_app( {
        access_file, allow_insecure_http: true, heartbeat_ttl_ms: 5_000, login_limit: 5, login_window_ms: 60_000,
        public_origin: null, request_dir, request_ttl_ms: 20_000, session_ttl_ms: 60_000, state_dir,
        static_dir: join( fixture, `static` ), trust_proxy: false,
    } )
    await new Promise( resolve => server.listen( 0, `127.0.0.1`, resolve ) )
    const origin = `http://127.0.0.1:${ server.address().port }`

    try {
        const { cookie } = await api_request( origin, `/api/login`, { body: { token: `writer` }, method: `POST` } )

        const unknown = await api_request( origin, `/api/sessions/session-1/actions`, { body: { action: `delete` }, cookie, method: `POST` } )
        assert.equal( unknown.status, 400 )

        const queued = await api_request( origin, `/api/sessions/session-1/actions`, { body: { action: `restart` }, cookie, method: `POST` } )
        assert.equal( queued.status, 202 )
        const [ file ] = readdirSync( request_dir )
        assert.deepEqual( JSON.parse( readFileSync( join( request_dir, file ), `utf8` ) ), {
            action: `restart`, epoch: `epoch-1`, kind: `action`, protocol: 1, request_id: queued.body.request_id, session_id: `session-1`, user: `admin`,
        } )

        // A monitor from before web actions would reject the request as a schema error
        writeFileSync( join( state_dir, `session-1.json` ), JSON.stringify( session_document( { actions: undefined } ) ) )
        const outdated = await api_request( origin, `/api/sessions/session-1/actions`, { body: { action: `shelve` }, cookie, method: `POST` } )
        assert.equal( outdated.status, 409 )
        assert.match( outdated.body.error, /older babysit/ )
        assert.equal( readdirSync( request_dir ).length, 1, `Nothing queued for an outdated monitor` )
        writeFileSync( join( state_dir, `session-1.json` ), JSON.stringify( session_document() ) )

        const stale = await api_request( origin, `/api/sessions/nope/actions`, { body: { action: `read` }, cookie, method: `POST` } )
        assert.equal( stale.status, 404 )

        // A read-only key sees sessions but cannot act on them
        writeFileSync( access_file, access_document( `reader`, `read` ) )
        const { cookie: read_cookie } = await api_request( origin, `/api/login`, { body: { token: `reader` }, method: `POST` } )
        const refused = await api_request( origin, `/api/sessions/session-1/actions`, { body: { action: `read` }, cookie: read_cookie, method: `POST` } )
        assert.equal( refused.status, 403 )
    } finally {
        server.close()
        rmSync( fixture, { recursive: true, force: true } )
    }
} )
