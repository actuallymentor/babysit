import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { request as http_request } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { create_app } from '../server/app.js'
import { visible } from '../server/scope.js'

// ── Fixture ──────────────────────────────────────────────────────────

const ADA = `u_aaaaaaaaaaaa`
const BOB = `u_bbbbbbbbbbbb`
const ADA_SITE = `a`.repeat( 32 )
const ADMIN_SITE = `b`.repeat( 32 )
const ADA_CLOSED = `c105ed`.padEnd( 32, `0` )

const sha256 = value => createHash( `sha256` ).update( value ).digest( `hex` )

const write_json = ( path, value ) => {
    mkdirSync( dirname( path ), { recursive: true } )
    writeFileSync( path, JSON.stringify( value ) )
}

const colleague = ( id, name, overrides={} ) => ( {
    id, name, disabled: false, created_at: new Date().toISOString(),
    token_sha256: sha256( `${ name }-key` ), invite_sha256: null, invite_expires_at: null,
    git_name: name, git_email: `${ name.toLowerCase() }@example.com`,
    grants: { folders: [ `/repos/${ name.toLowerCase() }` ], devices: [], ports: false, env: false, rc_names: [], mounts: [ { name: `share`, writable: false } ], logins: [], session_cap: 4 },
    ...overrides,
} )

const session_document = ( session_id, owner, overrides={} ) => ( {
    actions: [ `read` ],
    activity: `idle`,
    agent: `claude`,
    attachment: `detached`,
    capabilities: [ `text`, `action`, `keys`, `queue` ],
    directory: `~/project`,
    epoch: `epoch-1`,
    name: session_id,
    protocol: 1,
    results: [],
    revision: 1,
    session_id,
    thread_id: `thread-${ session_id }`,
    updated_at: new Date().toISOString(),
    ...owner ? { owner } : {},
    ...overrides,
} )

const start_server = async ( config={} ) => {
    const fixture = mkdtempSync( join( tmpdir(), `babysit-web-users-` ) )
    const state_dir = join( fixture, `state` )
    const request_dir = join( fixture, `requests` )
    const access_file = join( fixture, `access.json` )
    const users_file = join( fixture, `users.json` )
    mkdirSync( state_dir )
    mkdirSync( request_dir )
    write_json( access_file, { protocol: 1, role: `write`, token_sha256: sha256( `admin-key` ) } )
    write_json( users_file, { protocol: 1, users: [ colleague( ADA, `Ada` ), colleague( BOB, `Bob` ) ] } )

    // One live session each: the admin's (no owner, from before multi-user), Ada's and Bob's
    write_json( join( state_dir, `admin-1.json` ), session_document( `admin-1` ) )
    write_json( join( state_dir, `ada-1.json` ), session_document( `ada-1`, ADA ) )
    write_json( join( state_dir, `bob-1.json` ), session_document( `bob-1`, BOB ) )

    const server = create_app( {
        access_file, allow_insecure_http: true, heartbeat_ttl_ms: 5_000, login_limit: 100, login_window_ms: 60_000,
        public_origin: null, request_dir, request_ttl_ms: 20_000, session_ttl_ms: 60_000, state_dir,
        static_dir: join( fixture, `static` ), trust_proxy: false, ...config,
    } )
    await new Promise( resolve => server.listen( 0, `127.0.0.1`, resolve ) )
    const origin = `http://127.0.0.1:${ server.address().port }`

    const call = async ( path, { body, cookie, method=`GET`, headers={} }={} ) => {
        const request_headers = { ...headers }
        if( body ) request_headers[ `Content-Type` ] = `application/json`
        if( cookie ) request_headers.Cookie = cookie
        if( method === `POST` ) request_headers.Origin = origin
        const response = await fetch( `${ origin }${ path }`, { body: body && JSON.stringify( body ), headers: request_headers, method, redirect: `manual` } )
        const text = await response.text()
        let parsed = null
        try {
            parsed = JSON.parse( text )
        } catch { /* artifact bodies are not JSON */ }
        return { body: parsed, text, headers: response.headers, status: response.status, cookie: response.headers.get( `set-cookie` )?.split( `;` )[ 0 ] }
    }

    const login = async token => {
        const response = await call( `/api/login`, { body: { token }, method: `POST` } )
        assert.equal( response.status, 200, `login with ${ token }` )
        return response.cookie
    }

    const users = mutate => {
        const document = JSON.parse( readFileSync( users_file, `utf8` ) )
        write_json( users_file, { ...document, users: mutate( document.users ) } )
    }

    return {
        call, fixture, login, origin, request_dir, server, state_dir, users, users_file,
        stop: () => {
            server.closeAllConnections()
            server.close()
            rmSync( fixture, { force: true, recursive: true } )
        },
    }
}

const request_files = request_dir => readdirSync( request_dir ).filter( name => name.endsWith( `.json` ) )
const read_request = ( request_dir, name ) => JSON.parse( readFileSync( join( request_dir, name ), `utf8` ) )

// Minimal SSE client: collects raw frames until closed
const open_stream = ( origin, cookie ) => new Promise( ( resolve, reject ) => {
    const url = new URL( `${ origin }/api/stream` )
    const request = http_request( { headers: { Cookie: cookie }, host: url.hostname, path: url.pathname, port: url.port }, response => {
        const frames = []
        let buffer = ``
        response.setEncoding( `utf8` )
        response.on( `data`, chunk => {
            buffer += chunk
            const parts = buffer.split( `\n\n` )
            buffer = parts.pop()
            frames.push( ...parts )
        } )

        const wait_for = async ( predicate, timeout=3_000 ) => {
            const started = Date.now()
            while( Date.now() - started < timeout ) {
                const found = frames.find( predicate )
                if( found ) return found
                await new Promise( resolve_wait => setTimeout( resolve_wait, 10 ) )
            }
            throw new Error( `Timed out waiting for frame. Got: ${ JSON.stringify( frames ).slice( 0, 500 ) }` )
        }

        resolve( { close: () => request.destroy(), frames, response, wait_for } )
    } )
    request.on( `error`, error => error.code === `ECONNRESET` || reject( error ) )
    request.end()
} )

const event_data = frame => JSON.parse( frame.split( `\n` ).find( line => line.startsWith( `data: ` ) ).slice( 6 ) )
const is_event = name => frame => frame.includes( `event: ${ name }\n` )
const sleep = ms => new Promise( resolve => setTimeout( resolve, ms ) )

// ── visible() ────────────────────────────────────────────────────────

test( `visible: admin sees all, colleagues their own, a missing owner is the admin's`, () => {
    const admin = { user: `admin`, admin: true }
    const ada = { user: ADA, admin: false }
    assert.equal( visible( admin, BOB ), true )
    assert.equal( visible( admin, undefined ), true )
    assert.equal( visible( ada, ADA ), true )
    assert.equal( visible( ada, BOB ), false )
    assert.equal( visible( ada, undefined ), false )
    assert.equal( visible( ada, `admin` ), false )
    assert.equal( visible( { admin: false }, undefined ), false, `no user never matches a missing owner` )
} )

// ── Identity, cookies, /api/me, /api/users ───────────────────────────

test( `colleagues log in with their own token; /api/me says who they are`, async () => {
    const env = await start_server()
    try {
        const admin = await env.login( `admin-key` )
        const ada = await env.login( `Ada-key` )

        const admin_me = await env.call( `/api/me`, { cookie: admin } )
        assert.deepEqual( admin_me.body, { role: `write`, user: { id: `admin`, name: `Admin`, admin: true, grants: null } } )

        const ada_me = await env.call( `/api/me`, { cookie: ada } )
        assert.equal( ada_me.body.role, `write` )
        assert.equal( ada_me.body.user.id, ADA )
        assert.equal( ada_me.body.user.name, `Ada` )
        assert.equal( ada_me.body.user.admin, false )
        assert.deepEqual( ada_me.body.user.grants.folders, [ `/repos/ada` ] )

        // Login replies carry the same user
        const reply = await env.call( `/api/login`, { body: { token: `Bob-key` }, method: `POST` } )
        assert.deepEqual( { role: reply.body.role, id: reply.body.user.id }, { role: `write`, id: BOB } )

        assert.equal( ( await env.call( `/api/login`, { body: { token: `nobody` }, method: `POST` } ) ).status, 401 )

        // A read-only admin token stays admin, view-only
        write_json( join( env.fixture, `access.json` ), { protocol: 1, role: `read`, token_sha256: sha256( `admin-key` ) } )
        const viewer = await env.login( `admin-key` )
        assert.deepEqual( ( await env.call( `/api/me`, { cookie: viewer } ) ).body.user.admin, true )
        assert.equal( ( await env.call( `/api/host`, { body: { kind: `rename`, thread_id: `t`, name: `x` }, cookie: viewer, method: `POST` } ) ).status, 403 )
    } finally {
        env.stop()
    }
} )

test( `disabled colleagues are refused, and their open cookies die`, async () => {
    const env = await start_server()
    try {
        const ada = await env.login( `Ada-key` )
        assert.equal( ( await env.call( `/api/me`, { cookie: ada } ) ).status, 200 )

        env.users( users => users.map( user => user.id === ADA ? { ...user, disabled: true } : user ) )
        assert.equal( ( await env.call( `/api/me`, { cookie: ada } ) ).status, 401 )
        assert.equal( ( await env.call( `/api/login`, { body: { token: `Ada-key` }, method: `POST` } ) ).status, 401 )

        // A colleague without a token yet (invited) cannot log in either
        env.users( users => users.map( user => user.id === BOB ? { ...user, token_sha256: null } : user ) )
        assert.equal( ( await env.call( `/api/login`, { body: { token: `Bob-key` }, method: `POST` } ) ).status, 401 )
    } finally {
        env.stop()
    }
} )

test( `rotating one person's token kills only their cookies`, async () => {
    const env = await start_server()
    try {
        const admin = await env.login( `admin-key` )
        const ada = await env.login( `Ada-key` )
        const bob = await env.login( `Bob-key` )

        env.users( users => users.map( user => user.id === ADA ? { ...user, token_sha256: sha256( `Ada-new` ) } : user ) )
        assert.equal( ( await env.call( `/api/me`, { cookie: ada } ) ).status, 401 )
        assert.equal( ( await env.call( `/api/me`, { cookie: bob } ) ).status, 200 )
        assert.equal( ( await env.call( `/api/me`, { cookie: admin } ) ).status, 200 )
        await env.login( `Ada-new` )

        // Rotating the admin's leaves colleagues logged in
        write_json( join( env.fixture, `access.json` ), { protocol: 1, role: `write`, token_sha256: sha256( `admin-new` ) } )
        assert.equal( ( await env.call( `/api/me`, { cookie: admin } ) ).status, 401 )
        assert.equal( ( await env.call( `/api/me`, { cookie: bob } ) ).status, 200 )

        // A cookie can't be re-pointed at another user: the payload is signed
        const [ payload, signature ] = decodeURIComponent( bob.split( `=` )[ 1 ] ).split( `.` )
        const forged = Buffer.from( JSON.stringify( { ...JSON.parse( Buffer.from( payload, `base64url` ) ), user: `admin` } ) ).toString( `base64url` )
        assert.equal( ( await env.call( `/api/me`, { cookie: `babysit_web_session=${ forged }.${ signature }` } ) ).status, 401 )
    } finally {
        env.stop()
    }
} )

test( `a broken users.json locks colleagues out, never the admin`, async () => {
    const env = await start_server()
    try {
        writeFileSync( env.users_file, `{ nope` )
        assert.equal( ( await env.call( `/api/login`, { body: { token: `Ada-key` }, method: `POST` } ) ).status, 401 )
        await env.login( `admin-key` )
    } finally {
        env.stop()
    }
} )

test( `/api/users: admin only, no hashes, invite state`, async () => {
    const env = await start_server()
    try {
        const expires = new Date( Date.now() + 86_400_000 ).toISOString()
        env.users( users => [ ...users, colleague( `u_cccccccccccc`, `Cy`, { token_sha256: null, invite_sha256: sha256( `inv` ), invite_expires_at: expires } ) ] )

        const admin = await env.login( `admin-key` )
        const list = await env.call( `/api/users`, { cookie: admin } )
        assert.equal( list.status, 200 )
        assert.deepEqual( list.body.users.map( user => [ user.id, user.invited, user.invite_expires_at ] ), [ [ ADA, false, null ], [ BOB, false, null ], [ `u_cccccccccccc`, true, expires ] ] )
        assert.deepEqual( Object.keys( list.body.users[ 0 ] ).sort(), [ `disabled`, `git_email`, `git_name`, `grants`, `id`, `invite_expires_at`, `invited`, `name` ] )
        assert.doesNotMatch( list.text, /sha256|[a-f0-9]{64}/ )

        const ada = await env.login( `Ada-key` )
        assert.equal( ( await env.call( `/api/users`, { cookie: ada } ) ).status, 403 )
    } finally {
        env.stop()
    }
} )

// ── Invites ──────────────────────────────────────────────────────────

// Plays the host: answers the first user_accept request it sees
const fake_host = ( env, answer ) => {
    let stopped = false
    const seen = []
    const loop = ( async () => {
        while( !stopped ) {
            for( const name of request_files( env.request_dir ) ) {
                const request = read_request( env.request_dir, name )
                if( request.kind !== `user_accept` ) continue
                unlinkSync( join( env.request_dir, name ) )
                seen.push( request )
                answer( request )
            }
            await sleep( 20 )
        }
    } )()
    return { seen, stop: async () => {
        stopped = true
        await loop
    } }
}

test( `invite: hashes go to the host, the new token logs in`, async () => {
    const env = await start_server()
    const expires = new Date( Date.now() + 86_400_000 ).toISOString()
    env.users( users => [ ...users, colleague( `u_cccccccccccc`, `Cy`, { token_sha256: null, invite_sha256: sha256( `the-invite` ), invite_expires_at: expires } ) ] )

    const host = fake_host( env, request => env.users( users => users.map( user => user.invite_sha256 === request.invite_sha256
        ? { ...user, token_sha256: request.token_sha256, invite_sha256: null, invite_expires_at: null }
        : user ) ) )
    try {
        const token = `a-fresh-browser-made-token`
        const accepted = await env.call( `/api/invite`, { body: { invite: `the-invite`, token }, method: `POST` } )
        assert.equal( accepted.status, 200 )
        assert.equal( accepted.body.role, `write` )
        assert.equal( accepted.body.user.id, `u_cccccccccccc` )
        assert.match( accepted.headers.get( `set-cookie` ), /HttpOnly; SameSite=Strict/ )

        // Only hashes, and no `user`: nobody was logged in
        const [ request ] = host.seen
        assert.deepEqual( Object.keys( request ).sort(), [ `invite_sha256`, `kind`, `protocol`, `request_id`, `token_sha256` ] )
        assert.equal( request.invite_sha256, sha256( `the-invite` ) )
        assert.equal( request.token_sha256, sha256( token ) )
        assert.doesNotMatch( JSON.stringify( request ), /the-invite|a-fresh/ )

        assert.equal( ( await env.call( `/api/me`, { cookie: accepted.cookie } ) ).body.user.id, `u_cccccccccccc` )
        await env.login( token )

        // Origin-checked like login
        const foreign = await fetch( `${ env.origin }/api/invite`, { body: JSON.stringify( { invite: `x`, token } ), headers: { 'Content-Type': `application/json`, Origin: `https://evil.example` }, method: `POST` } )
        assert.equal( foreign.status, 403 )
        assert.equal( ( await env.call( `/api/invite`, { body: { invite: `x`, token: `short` }, method: `POST` } ) ).status, 400 )
    } finally {
        await host.stop()
        env.stop()
    }
} )

test( `invite: the host's refusal comes back friendly; silence times out`, async () => {
    const env = await start_server( { invite_timeout_ms: 600 } )
    const host = fake_host( env, request => write_json( join( env.state_dir, `host`, `results.json` ), {
        protocol: 1, results: [ { request_id: request.request_id, kind: `user_accept`, state: `failed`, message: `This invite has expired; ask for a new one` } ],
    } ) )
    try {
        const refused = await env.call( `/api/invite`, { body: { invite: `old`, token: `another-browser-token` }, method: `POST` } )
        assert.equal( refused.status, 400 )
        assert.equal( refused.body.error, `This invite has expired; ask for a new one` )
        assert.equal( refused.cookie, undefined )
    } finally {
        await host.stop()
    }

    try {
        const silent = await env.call( `/api/invite`, { body: { invite: `old`, token: `another-browser-token` }, method: `POST` } )
        assert.equal( silent.status, 504 )
        assert.match( silent.body.error, /did not answer/ )
    } finally {
        env.stop()
    }
} )

test( `invite: shares the login rate limit`, async () => {
    const env = await start_server( { login_limit: 1, invite_timeout_ms: 50 } )
    try {
        await env.call( `/api/invite`, { body: { invite: `x`, token: `a-long-enough-token` }, method: `POST` } )
        assert.equal( ( await env.call( `/api/invite`, { body: { invite: `x`, token: `a-long-enough-token` }, method: `POST` } ) ).status, 429 )
    } finally {
        env.stop()
    }
} )

// ── Stamping ─────────────────────────────────────────────────────────

test( `every request a colleague writes carries their user; the admin's carry none; bodies may not set one`, async () => {
    const env = await start_server()
    try {
        const ada = await env.login( `Ada-key` )
        const admin = await env.login( `admin-key` )

        const host = await env.call( `/api/host`, { body: { kind: `rename`, thread_id: `thread-ada-1`, name: `Mine` }, cookie: ada, method: `POST` } )
        assert.equal( host.status, 202 )
        assert.equal( read_request( env.request_dir, `host--${ host.body.request_id }.json` ).user, ADA )

        const admin_host = await env.call( `/api/host`, { body: { kind: `rename`, thread_id: `thread-ada-1`, name: `Theirs` }, cookie: admin, method: `POST` } )
        // Missing = admin: monitors and dispatchers from before multi-user refuse unknown keys
        assert.equal( Object.hasOwn( read_request( env.request_dir, `host--${ admin_host.body.request_id }.json` ), `user` ), false )
        const admin_message = await env.call( `/api/sessions/ada-1/messages`, { body: { text: `from the admin` }, cookie: admin, method: `POST` } )
        assert.equal( Object.hasOwn( read_request( env.request_dir, `ada-1--epoch-1--${ admin_message.body.request_id }.json` ), `user` ), false )

        const message = await env.call( `/api/sessions/ada-1/messages`, { body: { text: `hello` }, cookie: ada, method: `POST` } )
        assert.equal( message.status, 202 )
        assert.equal( read_request( env.request_dir, `ada-1--epoch-1--${ message.body.request_id }.json` ).user, ADA )

        const queued = await env.call( `/api/sessions/ada-1/queue`, { body: { op: `pause` }, cookie: ada, method: `POST` } )
        assert.equal( queued.status, 202 )
        assert.equal( read_request( env.request_dir, `ada-1--epoch-1--${ queued.body.request_id }.json` ).user, ADA )

        const before = request_files( env.request_dir ).length
        for( const [ path, body ] of [
            [ `/api/host`, { kind: `rename`, thread_id: `thread-ada-1`, name: `x`, user: `admin` } ],
            [ `/api/host`, { kind: `rename`, thread_id: `thread-ada-1`, name: `x`, user: ADA } ],
            [ `/api/sessions/ada-1/messages`, { text: `hi`, user: `admin` } ],
            [ `/api/sessions/ada-1/actions`, { action: `read`, user: `admin` } ],
        ] ) {
            const refused = await env.call( path, { body, cookie: ada, method: `POST` } )
            assert.equal( refused.status, 400, path )
            assert.match( refused.body.error, /sets the user/ )
        }
        assert.equal( request_files( env.request_dir ).length, before, `nothing written` )
    } finally {
        env.stop()
    }
} )

// ── Visibility ───────────────────────────────────────────────────────

const publish_host_docs = env => {
    const host = join( env.state_dir, `host` )
    write_json( join( host, `fleet.json` ), {
        protocol: 1, version: `1`,
        roots: [ `/repos` ],
        repos: [ { key: `ada-repo`, path: `/repos/ada/app`, name: `app` }, { key: `admin-repo`, path: `/repos/admin/tool`, name: `tool` }, { key: `adas-not`, path: `/repos/adamant/x`, name: `x` } ],
        presets: [ { id: `p1`, repo_key: `ada-repo`, label: `a` }, { id: `p2`, repo_key: `admin-repo`, label: `b` } ],
        history: [ { thread_id: `closed-ada`, owner: ADA }, { thread_id: `closed-admin` }, { thread_id: `closed-bob`, owner: BOB } ],
        recover: [ { id: `r1`, owner: ADA }, { id: `r2` } ],
        mounts: [ { name: `share` }, { name: `secret` } ],
        settings: [ { name: `ARTIFICIAL_ANALYSIS_API_KEY`, set: true, on_host: false } ],
        update: { state: `done`, started_at: 1, finished_at: 2, steps: [] },
    } )
    write_json( join( host, `asks.json` ), { protocol: 1, asks: [ { id: `k1`, owner: ADA }, { id: `k2` }, { id: `k3`, owner: BOB } ] } )
    write_json( join( host, `results.json` ), { protocol: 1, results: [ { request_id: `r-ada`, user: ADA }, { request_id: `r-admin` }, { request_id: `r-bob`, user: BOB } ] } )
    write_json( join( host, `system.json` ), { protocol: 1, cpu: 1 } )
    write_json( join( host, `prefs.json` ), { protocol: 1, notify: { who: `admin` } } )
    write_json( join( host, `prefs-${ ADA }.json` ), { protocol: 1, notify: { who: `ada` } } )
    for( const [ thread_id, owner ] of [ [ `closed-ada`, ADA ], [ `closed-admin`, undefined ], [ `thread-ada-1`, undefined ], [ `thread-bob-1`, BOB ] ] ) {
        write_json( join( env.state_dir, `threads`, `${ thread_id }.json` ), { protocol: 1, thread_id, entries: [], ...owner ? { owner } : {} } )
    }
}

test( `colleagues read only their own sessions, threads and host records`, async () => {
    const env = await start_server()
    try {
        publish_host_docs( env )
        const ada = await env.login( `Ada-key` )
        const admin = await env.login( `admin-key` )

        // Session list, status and detail
        const ada_list = await env.call( `/api/sessions`, { cookie: ada } )
        assert.deepEqual( ada_list.body.sessions.map( session => session.session_id ), [ `ada-1` ] )
        assert.equal( ada_list.body.sessions[ 0 ].owner, ADA )
        const admin_list = await env.call( `/api/sessions`, { cookie: admin } )
        assert.deepEqual( admin_list.body.sessions.map( session => [ session.session_id, session.owner ] ).sort(), [ [ `ada-1`, ADA ], [ `admin-1`, `admin` ], [ `bob-1`, BOB ] ] )
        assert.deepEqual( ( await env.call( `/api/status`, { cookie: ada } ) ).body.sessions.map( session => session.session_id ), [ `ada-1` ] )

        assert.equal( ( await env.call( `/api/sessions/ada-1`, { cookie: ada } ) ).status, 200 )
        assert.equal( ( await env.call( `/api/sessions/bob-1`, { cookie: ada } ) ).status, 404 )
        assert.equal( ( await env.call( `/api/sessions/admin-1`, { cookie: ada } ) ).status, 404 )
        assert.equal( ( await env.call( `/api/sessions/bob-1`, { cookie: admin } ) ).status, 200 )

        // Writes to someone else's session: as if it weren't there
        for( const path of [ `messages`, `queue`, `keys`, `actions`, `report` ] ) {
            assert.equal( ( await env.call( `/api/sessions/bob-1/${ path }`, { body: { text: `x` }, cookie: ada, method: `POST` } ) ).status, 404, path )
        }
        assert.equal( request_files( env.request_dir ).length, 0 )

        // Thread docs: by the doc's owner, else its live session's
        assert.equal( ( await env.call( `/api/threads/closed-ada`, { cookie: ada } ) ).status, 200 )
        assert.equal( ( await env.call( `/api/threads/thread-ada-1`, { cookie: ada } ) ).status, 200, `doc without owner, live session is Ada's` )
        assert.equal( ( await env.call( `/api/threads/closed-admin`, { cookie: ada } ) ).status, 404 )
        assert.equal( ( await env.call( `/api/threads/thread-bob-1`, { cookie: ada } ) ).status, 404 )
        assert.equal( ( await env.call( `/api/threads/thread-bob-1`, { cookie: admin } ) ).status, 200 )

        // Fleet: own history/recover, repos inside granted folders, granted mounts
        const fleet = ( await env.call( `/api/fleet`, { cookie: ada } ) ).body
        assert.deepEqual( fleet.history.map( entry => entry.thread_id ), [ `closed-ada` ] )
        assert.deepEqual( fleet.recover.map( entry => entry.id ), [ `r1` ] )
        assert.deepEqual( fleet.repos.map( repo => repo.key ), [ `ada-repo` ] )
        assert.deepEqual( fleet.presets.map( preset => preset.id ), [ `p1` ] )
        assert.deepEqual( fleet.mounts.map( mount => mount.name ), [ `share` ] )
        assert.deepEqual( fleet.roots, [ `/repos` ] )
        assert.deepEqual( fleet.settings, [], `Babysit settings are the admin's` )
        const admin_fleet = ( await env.call( `/api/fleet`, { cookie: admin } ) ).body
        assert.equal( admin_fleet.history.length, 3 )
        assert.equal( admin_fleet.settings.length, 1 )
        assert.equal( fleet.update, null, `so are updates of the host` )
        assert.equal( admin_fleet.update.state, `done` )

        // Asks by owner, results by requester
        assert.deepEqual( ( await env.call( `/api/asks`, { cookie: ada } ) ).body.asks.map( ask => ask.id ), [ `k1` ] )
        assert.deepEqual( ( await env.call( `/api/asks`, { cookie: admin } ) ).body.asks.map( ask => ask.id ), [ `k1`, `k2`, `k3` ] )
        assert.deepEqual( ( await env.call( `/api/results`, { cookie: ada } ) ).body.results.map( result => result.request_id ), [ `r-ada` ] )
        assert.deepEqual( ( await env.call( `/api/results`, { cookie: admin } ) ).body.results.length, 3 )

        // System is everyone's
        assert.equal( ( await env.call( `/api/system`, { cookie: ada } ) ).body.cpu, 1 )
    } finally {
        env.stop()
    }
} )

test( `invite links in results: only the write-role admin's browser login sees them`, async () => {
    const env = await start_server()
    try {
        const invite = { request_id: `r-invite`, kind: `user_save`, state: `done`, ref: { id: ADA, invite_url_path: `/invite#secret` } }
        const signin = { request_id: `r-signin`, kind: `signin`, state: `done`, ref: { id: `0123456789abcdef`, url: `https://auth.openai.com/codex/device`, code: `AAAA-BBBBB`, needs_code: false } }
        write_json( join( env.state_dir, `host`, `results.json` ), { protocol: 1, results: [ invite, { request_id: `r-plain`, state: `done` }, signin ] } )
        const ref_of = ( response, id = `r-invite` ) => response.body.results.find( result => result.request_id === id ).ref

        const admin = await env.login( `admin-key` )
        assert.equal( ref_of( await env.call( `/api/results`, { cookie: admin } ) ).invite_url_path, `/invite#secret` )

        // API keys see as the admin does, minus the invite
        write_json( join( env.fixture, `api-keys.json` ), { protocol: 1, keys: [ { name: `grafana`, token_sha256: sha256( `bsk_one` ) } ] } )
        const keyed = await env.call( `/api/results`, { headers: { Authorization: `Bearer bsk_one` } } )
        assert.deepEqual( ref_of( keyed ), { id: ADA } )
        assert.equal( keyed.body.results.length, 3 )
        // Nor a sign-in's link and code
        assert.deepEqual( ref_of( keyed, `r-signin` ), { id: `0123456789abcdef` } )
        assert.equal( ref_of( await env.call( `/api/results`, { cookie: admin } ), `r-signin` ).code, `AAAA-BBBBB` )

        // The read-only admin role likewise
        write_json( join( env.fixture, `access.json` ), { protocol: 1, role: `read`, token_sha256: sha256( `admin-key` ) } )
        const viewer = await env.login( `admin-key` )
        assert.deepEqual( ref_of( await env.call( `/api/results`, { cookie: viewer } ) ), { id: ADA } )
        // Another version than the write admin's, so a browser holding that one lets go of it
        const viewer_stream = await open_stream( env.origin, viewer )
        const snapshot = await viewer_stream.wait_for( is_event( `snapshot` ) )
        viewer_stream.close()
        assert.match( event_data( snapshot ).host.results, /no-invites/ )
        assert.doesNotMatch( ( await env.call( `/api/results`, { cookie: viewer } ) ).text, /secret/ )
    } finally {
        env.stop()
    }
} )

test( `account usage: colleagues see only the logins they were granted`, async () => {
    const env = await start_server()
    try {
        env.users( users => users.map( user => user.id === ADA ? { ...user, grants: { ...user.grants, logins: [ `work`, `codex` ] } } : user ) )
        write_json( join( env.state_dir, `account-usage.json` ), { protocol: 1, kind: `account_usage`, fetched_at: new Date().toISOString(), agents: [
            { agent: `claude`, account: `default`, status: `ok`, limits: [] },
            { agent: `claude`, account: `work`, status: `ok`, limits: [] },
            { agent: `codex`, status: `ok`, limits: [] },
            { agent: `opencode`, status: `ok`, limits: [] },
        ] } )
        const accounts = response => response.body.usage.agents.map( entry => `${ entry.agent }:${ entry.account }` )

        const admin = await env.login( `admin-key` )
        const ada = await env.login( `Ada-key` )
        const bob = await env.login( `Bob-key` )
        assert.deepEqual( accounts( await env.call( `/api/sessions`, { cookie: admin } ) ), [ `claude:default`, `claude:work`, `codex:null`, `opencode:null` ] )
        assert.deepEqual( accounts( await env.call( `/api/sessions`, { cookie: ada } ) ), [ `claude:work`, `codex:null` ] )
        assert.deepEqual( accounts( await env.call( `/api/status`, { cookie: bob } ) ), [] )

        // A lone, unnamed Claude account is `default`
        write_json( join( env.state_dir, `account-usage.json` ), { protocol: 1, kind: `account_usage`, fetched_at: new Date().toISOString(), agents: [ { agent: `claude`, status: `ok`, limits: [] } ] } )
        env.users( users => users.map( user => user.id === BOB ? { ...user, grants: { ...user.grants, logins: [ `default` ] } } : user ) )
        assert.equal( ( await env.call( `/api/sessions`, { cookie: bob } ) ).body.usage.agents.length, 1 )
        assert.equal( ( await env.call( `/api/sessions`, { cookie: ada } ) ).body.usage.agents.length, 0 )
    } finally {
        env.stop()
    }
} )

test( `prefs: colleagues get prefs-<id>.json, the admin prefs.json`, async () => {
    const env = await start_server()
    try {
        publish_host_docs( env )
        const ada = await env.login( `Ada-key` )
        const bob = await env.login( `Bob-key` )
        const admin = await env.login( `admin-key` )

        assert.equal( ( await env.call( `/api/prefs`, { cookie: ada } ) ).body.notify.who, `ada` )
        assert.equal( ( await env.call( `/api/prefs`, { cookie: admin } ) ).body.notify.who, `admin` )
        // Not published yet for Bob: never the admin's instead
        assert.equal( ( await env.call( `/api/prefs`, { cookie: bob } ) ).status, 404 )

        // Views use the viewer's prefs: Ada mutes her thread, the admin's list is untouched
        write_json( join( env.state_dir, `ada-1.json` ), session_document( `ada-1`, ADA, { needs: `stuck` } ) )
        assert.equal( ( await env.call( `/api/sessions`, { cookie: ada } ) ).body.views.badge, 1 )
        write_json( join( env.state_dir, `host`, `prefs-${ ADA }.json` ), { protocol: 1, notify: { 'thread-ada-1': `mute` } } )
        assert.equal( ( await env.call( `/api/sessions`, { cookie: ada } ) ).body.views.badge, 0 )
        assert.equal( ( await env.call( `/api/sessions`, { cookie: admin } ) ).body.views.badge, 1 )
    } finally {
        env.stop()
    }
} )

test( `stream: snapshots and frames only name what the viewer may see`, async () => {
    const env = await start_server( { stream_heartbeat_ms: 150, stream_tick_ms: 25 } )
    try {
        publish_host_docs( env )
        const ada = await env.login( `Ada-key` )
        const admin = await env.login( `admin-key` )

        const ada_stream = await open_stream( env.origin, ada )
        const admin_stream = await open_stream( env.origin, admin )

        const snapshot = event_data( await ada_stream.wait_for( is_event( `snapshot` ) ) )
        assert.deepEqual( snapshot.sessions.map( session => session.session_id ), [ `ada-1` ] )
        assert.deepEqual( Object.keys( snapshot.threads ).sort(), [ `closed-ada`, `thread-ada-1` ] )
        const admin_snapshot = event_data( await admin_stream.wait_for( is_event( `snapshot` ) ) )
        assert.equal( admin_snapshot.sessions.length, 3 )
        assert.equal( Object.keys( admin_snapshot.threads ).length, 4 )

        // Bob's session and thread move: the admin hears, Ada doesn't
        write_json( join( env.state_dir, `bob-1.json` ), session_document( `bob-1`, BOB, { needs: `stuck`, revision: 2 } ) )
        write_json( join( env.state_dir, `threads`, `thread-bob-1.json` ), { protocol: 1, thread_id: `thread-bob-1`, owner: BOB, entries: [ { id: `e1` } ] } )
        await admin_stream.wait_for( is_event( `thread:thread-bob-1` ) )
        const admin_sessions = event_data( await admin_stream.wait_for( is_event( `sessions` ) ) )
        assert.ok( admin_sessions.sessions.some( session => session.session_id === `bob-1` && session.needs === `stuck` ) )

        // Ada's own thread still reaches her
        write_json( join( env.state_dir, `threads`, `closed-ada.json` ), { protocol: 1, thread_id: `closed-ada`, owner: ADA, entries: [ { id: `e1` } ] } )
        await ada_stream.wait_for( is_event( `thread:closed-ada` ) )
        write_json( join( env.state_dir, `ada-1.json` ), session_document( `ada-1`, ADA, { needs: `done`, revision: 2 } ) )
        await ada_stream.wait_for( frame => is_event( `sessions` )( frame ) && event_data( frame ).sessions[ 0 ]?.needs === `done` )
        await sleep( 100 )

        assert.equal( ada_stream.frames.filter( is_event( `thread:thread-bob-1` ) ).length, 0 )
        for( const frame of ada_stream.frames.filter( is_event( `sessions` ) ) ) {
            assert.deepEqual( event_data( frame ).sessions.map( session => session.session_id ), [ `ada-1` ] )
        }
        assert.doesNotMatch( ada_stream.frames.join( `\n` ), /bob-1|closed-admin|admin-1/ )

        // Ada's prefs move only her stream's prefs marker
        write_json( join( env.state_dir, `host`, `prefs-${ ADA }.json` ), { protocol: 1, notify: { who: `ada2` } } )
        const changed = event_data( await ada_stream.wait_for( frame => is_event( `host` )( frame ) && `prefs` in event_data( frame ).changed ) )
        assert.ok( changed.changed.prefs )

        ada_stream.close()
        admin_stream.close()
    } finally {
        env.stop()
    }
} )

test( `stream: disabling a colleague ends their open stream`, async () => {
    const env = await start_server( { stream_heartbeat_ms: 50, stream_tick_ms: 20 } )
    try {
        const ada = await env.login( `Ada-key` )
        const stream = await open_stream( env.origin, ada )
        await stream.wait_for( is_event( `snapshot` ) )
        const ended = new Promise( resolve => stream.response.on( `end`, resolve ) )
        env.users( users => users.map( user => user.id === ADA ? { ...user, disabled: true } : user ) )
        await ended
    } finally {
        env.stop()
    }
} )

test( `stream: a disabled or re-invited colleague's stream ends on the next tick, not the heartbeat`, async () => {
    // A heartbeat far beyond the test: only the per-tick check can end these
    const env = await start_server( { stream_heartbeat_ms: 60_000, stream_tick_ms: 20 } )
    try {
        const ada = await env.login( `Ada-key` )
        const bob = await env.login( `Bob-key` )
        const ada_stream = await open_stream( env.origin, ada )
        const bob_stream = await open_stream( env.origin, bob )
        await ada_stream.wait_for( is_event( `snapshot` ) )
        await bob_stream.wait_for( is_event( `snapshot` ) )
        const ada_ended = new Promise( resolve => ada_stream.response.on( `end`, resolve ) )
        const bob_ended = new Promise( resolve => bob_stream.response.on( `end`, resolve ) )

        // Disabled, and re-invited (the host nulls the old key hash)
        env.users( users => users.map( user => user.id === ADA ? { ...user, disabled: true } : user.id === BOB ? { ...user, token_sha256: null, invite_sha256: sha256( `fresh` ) } : user ) )
        // Something to send: neither may get it
        write_json( join( env.state_dir, `ada-1.json` ), session_document( `ada-1`, ADA, { needs: `done`, revision: 2 } ) )
        write_json( join( env.state_dir, `bob-1.json` ), session_document( `bob-1`, BOB, { needs: `done`, revision: 2 } ) )

        await Promise.race( [ Promise.all( [ ada_ended, bob_ended ] ), sleep( 1_000 ).then( () => assert.fail( `streams stayed open` ) ) ] )
        assert.equal( ada_stream.frames.filter( is_event( `sessions` ) ).length, 0 )
        assert.equal( bob_stream.frames.filter( is_event( `sessions` ) ).length, 0 )
    } finally {
        env.stop()
    }
} )

test( `stream: a grants edit applies to an open stream without reconnecting`, async () => {
    const env = await start_server( { stream_heartbeat_ms: 60_000, stream_tick_ms: 20 } )
    try {
        write_json( join( env.state_dir, `account-usage.json` ), { protocol: 1, kind: `account_usage`, fetched_at: new Date().toISOString(), agents: [
            { agent: `claude`, account: `work`, status: `ok`, limits: [] },
        ] } )
        const ada = await env.login( `Ada-key` )
        const stream = await open_stream( env.origin, ada )
        const snapshot = event_data( await stream.wait_for( is_event( `snapshot` ) ) )
        assert.equal( snapshot.usage.agents.length, 0, `no logins granted yet` )

        // The admin grants the work login: usage and every scoped host doc refresh
        env.users( users => users.map( user => user.id === ADA ? { ...user, grants: { ...user.grants, logins: [ `work` ] } } : user ) )
        const sessions = event_data( await stream.wait_for( is_event( `sessions` ) ) )
        assert.deepEqual( sessions.usage.agents.map( entry => entry.account ), [ `work` ] )
        const host = event_data( await stream.wait_for( is_event( `host` ) ) )
        assert.ok( `prefs` in host.changed )

        // And taken away again
        env.users( users => users.map( user => user.id === ADA ? { ...user, grants: { ...user.grants, logins: [] } } : user ) )
        await stream.wait_for( frame => is_event( `sessions` )( frame ) && event_data( frame ).usage.agents.length === 0 )
        stream.close()
    } finally {
        env.stop()
    }
} )

// ── Artifacts ────────────────────────────────────────────────────────

test( `artifacts: logged-in views follow ownership; the index is filtered too`, async () => {
    const env = await start_server()
    try {
        const entry = ( id, owner ) => ( {
            id, thread_id: `thread-1`, babysit_id: `session-1`, agent: `claude`, title: `Page`, kind: `site`, entry: `index.html`,
            files: [ { path: `index.html`, size: 4 } ], bytes: 4, version: `0`.repeat( 64 ), created_at: new Date().toISOString(),
            ask_id: null, answers: `none`, serving: true, public_id: null, ...owner ? { owner } : {},
        } )
        for( const id of [ ADA_SITE, ADMIN_SITE ] ) write_json( join( env.state_dir, `artifacts`, id, `index.html` ), `page` )
        write_json( join( env.state_dir, `public`, `d`.repeat( 32 ), `index.html` ), `page` )
        write_json( join( env.state_dir, `host`, `artifacts.json` ), {
            protocol: 1, kind: `artifacts`, published_at: new Date().toISOString(),
            artifacts: [ { ...entry( ADA_SITE, ADA ), ask_id: `ask-1`, answers: `waiting` }, entry( ADMIN_SITE ), { ...entry( ADA_CLOSED, ADA ), serving: false } ],
            public: [ { public_id: `d`.repeat( 32 ), artifact_id: ADMIN_SITE, thread_id: `thread-1`, title: `P`, kind: `site`, entry: `index.html`, files: [ { path: `index.html`, size: 4 } ], bytes: 4, version: `0`.repeat( 64 ), created_at: new Date().toISOString(), expires_at: new Date( Date.now() + 3_600_000 ).toISOString() } ],
        } )
        const ada = await env.login( `Ada-key` )
        const bob = await env.login( `Bob-key` )
        const admin = await env.login( `admin-key` )

        const index = ( await env.call( `/api/artifacts`, { cookie: ada } ) ).body
        assert.deepEqual( index.artifacts.map( artifact => artifact.id ), [ ADA_SITE, ADA_CLOSED ] )
        assert.deepEqual( index.public, [] )
        assert.equal( ( await env.call( `/api/artifacts`, { cookie: admin } ) ).body.artifacts.length, 3 )

        // Own artifact: the cookie gate mints a key that opens the page
        const gate = await env.call( `/a/${ ADA_SITE }/`, { cookie: ada } )
        assert.equal( gate.status, 302 )
        const page = await env.call( gate.headers.get( `location` ), { cookie: ada } )
        assert.equal( page.status, 200 )

        // Someone else's: same 404 as an unknown id; the admin sees both
        assert.equal( ( await env.call( `/a/${ ADMIN_SITE }/`, { cookie: ada } ) ).status, 404 )
        assert.equal( ( await env.call( `/a/${ ADA_SITE }/`, { cookie: bob } ) ).status, 404 )
        assert.equal( ( await env.call( `/a/${ ADA_SITE }/`, { cookie: admin } ) ).status, 302 )

        // Ada's view key opens her page only for logins that may see it: Bob's
        // cookie gets the same 404 as a missing page, the admin's opens it
        const [ , , , key ] = gate.headers.get( `location` ).split( `/` )
        assert.equal( ( await env.call( gate.headers.get( `location` ), { cookie: bob } ) ).status, 404 )
        assert.equal( ( await env.call( gate.headers.get( `location` ), { cookie: admin } ) ).status, 200 )

        // Her answer page as its own tab: the viewer for who may see it, by link or key; for Bob still missing
        const own_tab = { 'Sec-Fetch-Dest': `document` }
        for( const path of [ `/a/${ ADA_SITE }/`, gate.headers.get( `location` ) ] ) {
            for( const cookie of [ ada, admin ] ) assert.equal( ( await env.call( path, { cookie, headers: own_tab } ) ).headers.get( `location` ), `/?artifact=${ ADA_SITE }` )
            const missing = await env.call( path, { cookie: bob, headers: own_tab } )
            assert.equal( missing.status, 404 )
            assert.equal( missing.headers.get( `location` ), null )
        }

        // Ada's view key doesn't open the admin's artifact, nor does it work after she's disabled
        assert.equal( ( await env.call( `/a/${ ADMIN_SITE }/${ key }/index.html`, { cookie: ada } ) ).status, 404, `wrong id: as if it weren't there` )

        // Live, closed and made up all look the same to Bob and to anyone logged out,
        // at the gate, under a bad key and as a download. Only its owner hears "closed"
        const answer = async ( id, path, options ) => {
            const { status, headers, text } = await env.call( `/a/${ id }/${ path }`, options )
            return { status, location: headers.get( `location` )?.replaceAll( id, `ID` ) || null, text: text.replaceAll( id, `ID` ) }
        }
        for( const cookie of [ bob, undefined ] ) for( const path of [ ``, `index.html`, `index.html?download`, `x.css`, `~x/index.html`, `~x/x.css` ] ) for( const headers of [ {}, own_tab, { 'Sec-Fetch-Dest': `style` } ] ) {
            const unknown = await answer( `0`.repeat( 32 ), path, { cookie, headers } )
            for( const id of [ ADA_SITE, ADA_CLOSED ] ) assert.deepEqual( await answer( id, path, { cookie, headers } ), unknown, `${ cookie ? `Bob` : `logged out` }: ${ path }` )
        }
        assert.equal( ( await env.call( `/a/${ ADA_CLOSED }/`, { cookie: ada } ) ).status, 410 )

        // Her copied, valid key gives Bob no download either
        for( const file of [ `index.html?download`, `x.css` ] ) assert.equal( ( await env.call( `/a/${ ADA_SITE }/${ key }/${ file }`, { cookie: bob } ) ).status, 404 )
        assert.equal( ( await env.call( `/a/${ ADA_SITE }/${ key }/index.html?download`, { cookie: ada } ) ).status, 200 )

        env.users( users => users.map( user => user.id === ADA ? { ...user, disabled: true } : user ) )
        assert.equal( ( await env.call( `/a/${ ADA_SITE }/${ key }/index.html` ) ).status, 302 )

        // Public links stay public
        assert.equal( ( await env.call( `/p/${ `d`.repeat( 32 ) }/raw/index.html` ) ).status, 200 )
    } finally {
        env.stop()
    }
} )

// ── Uploaded files ───────────────────────────────────────────────────

test( `uploaded files: everyone sees and re-sends only their own, the admin included`, async () => {
    const env = await start_server()
    try {
        const file = ( letter, owner ) => ( { sha256: letter.repeat( 64 ), name: `${ letter }.pdf`, size: 1, used_at: new Date().toISOString(), owner } )
        write_json( join( env.state_dir, `host`, `files.json` ), { protocol: 1, files: [ file( `a`, ADA ), file( `b`, BOB ), file( `c`, `admin` ) ] } )
        for( const [ session_id, owner ] of [ [ `admin-1` ], [ `ada-1`, ADA ] ] ) write_json( join( env.state_dir, `${ session_id }.json` ), session_document( session_id, owner, { capabilities: [ `text`, `attachments`, `files` ] } ) )

        const people = [ [ `Ada-key`, `ada-1`, `a` ], [ `admin-key`, `admin-1`, `c` ] ]
        for( const [ key, session_id, own ] of people ) {
            const cookie = await env.login( key )
            const { body } = await env.call( `/api/files`, { cookie } )
            assert.deepEqual( body.files.map( ( { name } ) => name ), [ `${ own }.pdf` ] )
            const send = letter => env.call( `/api/sessions/${ session_id }/messages`, { body: { text: `x`, attachments: [ { sha256: letter.repeat( 64 ), name: `x.pdf` } ] }, cookie, method: `POST` } )
            assert.equal( ( await send( `b` ) ).status, 400 )
            assert.equal( ( await send( own ) ).status, 202 )
        }
        // Someone else's new file moves nothing on Ada's stream
        const ada_stream = await open_stream( env.origin, await env.login( `Ada-key` ) )
        const marker = event_data( await ada_stream.wait_for( is_event( `snapshot` ) ) ).host.files
        ada_stream.close()
        write_json( join( env.state_dir, `host`, `files.json` ), { protocol: 1, files: [ file( `d`, BOB ), file( `a`, ADA ) ].map( entry => ( { ...entry, used_at: `2026-12-24T00:00:00.000Z` } ) ) } )
        const read_marker = async () => {
            const stream = await open_stream( env.origin, await env.login( `Ada-key` ) )
            const { host } = event_data( await stream.wait_for( is_event( `snapshot` ) ) )
            stream.close()
            return host.files
        }
        const mine = await read_marker()
        assert.notEqual( mine, marker, `her own row changed` )
        write_json( join( env.state_dir, `host`, `files.json` ), { protocol: 1, files: [ file( `e`, BOB ), file( `d`, BOB ), file( `a`, ADA ) ].map( entry => ( { ...entry, used_at: `2026-12-24T00:00:00.000Z` } ) ) } )
        assert.equal( await read_marker(), mine )

        // The host learns who sends, so it checks the owner too
        const requests = request_files( env.request_dir ).map( name => read_request( env.request_dir, name ) )
        assert.deepEqual( requests.map( ( { session_id, user = null } ) => [ session_id, user ] ).sort(), [ [ `ada-1`, ADA ], [ `admin-1`, null ] ] )
    } finally {
        env.stop()
    }
} )
