import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { request as http_request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { create_app } from '../server/app.js'
import { MAX_ATTACHMENTS, UPLOAD_MAX_FILES } from '../server/protocol.js'
import { badge_count, compute_views, cost_shares, need_for, needs_you } from '../server/views.js'

const PNG = Buffer.concat( [ Buffer.from( [ 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a ] ), Buffer.alloc( 32 ) ] )
const JPEG = Buffer.concat( [ Buffer.from( [ 0xff, 0xd8, 0xff, 0xe0 ] ), Buffer.alloc( 32 ) ] )
const WEBP = Buffer.concat( [ Buffer.from( `RIFF` ), Buffer.alloc( 4 ), Buffer.from( `WEBP` ), Buffer.alloc( 16 ) ] )
const GIF = Buffer.concat( [ Buffer.from( `GIF89a` ), Buffer.alloc( 16 ) ] )

const sha256 = value => createHash( `sha256` ).update( value ).digest( `hex` )
const access_document = ( token, role=`write` ) => JSON.stringify( { protocol: 1, role, token_sha256: sha256( token ) } )

const session_document = ( overrides={} ) => ( {
    actions: [ `read` ],
    activity: `idle`,
    agent: `claude`,
    attachment: `detached`,
    capabilities: [ `text`, `action`, `keys`, `queue`, `attachments`, `queue_now` ],
    directory: `~/project`,
    epoch: `epoch-1`,
    name: `ship-feature`,
    protocol: 1,
    results: [],
    revision: 1,
    session_id: `session-1`,
    thread_id: `thread-1`,
    updated_at: new Date().toISOString(),
    ...overrides,
} )

const write_json = ( path, value ) => {
    mkdirSync( join( path, `..` ), { recursive: true } )
    writeFileSync( path, JSON.stringify( value ) )
}

// Server + fixture dirs; `stop()` closes open streams too
const start_server = async ( { role=`write`, config={} }={} ) => {
    const fixture = mkdtempSync( join( tmpdir(), `babysit-web-threads-` ) )
    const state_dir = join( fixture, `state` )
    const request_dir = join( fixture, `requests` )
    const access_file = join( fixture, `access.json` )
    mkdirSync( state_dir )
    mkdirSync( request_dir )
    writeFileSync( access_file, access_document( `key`, role ) )
    write_json( join( state_dir, `session-1.json` ), session_document() )

    const server = create_app( {
        access_file, allow_insecure_http: true, heartbeat_ttl_ms: 5_000, login_limit: 50, login_window_ms: 60_000,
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
        const response = await fetch( `${ origin }${ path }`, { body: body && JSON.stringify( body ), headers: request_headers, method } )
        return { body: await response.json(), headers: response.headers, status: response.status }
    }

    const login = async () => {
        const response = await fetch( `${ origin }/api/login`, { body: JSON.stringify( { token: `key` } ), headers: { 'Content-Type': `application/json`, Origin: origin }, method: `POST` } )
        return response.headers.get( `set-cookie` ).split( `;` )[ 0 ]
    }

    return {
        call, fixture, login, origin, request_dir, server, state_dir,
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
const open_stream = ( origin, { cookie, headers={}, query=`` }={} ) => new Promise( ( resolve, reject ) => {
    const url = new URL( `${ origin }/api/stream${ query }` )
    const request = http_request( { headers: { ... cookie ? { Cookie: cookie } : {} , ...headers }, host: url.hostname, path: `${ url.pathname }${ url.search }`, port: url.port }, response => {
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

// ── State normalization ─────────────────────────────────────────────

test( `live model labels with parentheses reach the session summary; junk does not`, async () => {
    const env = await start_server()
    try {
        const cookie = await env.login()
        write_json( join( env.state_dir, `session-1.json` ), session_document( { babysit_id: `bs-1`, model: `Opus (1M context)`, effort: `x<script>` } ) )
        const { body } = await env.call( `/api/sessions`, { cookie } )
        const [ summary ] = body.sessions
        assert.deepEqual( [ summary.model, summary.effort ], [ `Opus (1M context)`, null ] )
    } finally {
        await env.stop()
    }
} )

test( `thread-era state fields are normalized and old monitors get safe defaults`, async () => {
    const env = await start_server()
    try {
        const cookie = await env.login()
        write_json( join( env.state_dir, `session-1.json` ), session_document( {
            babysit_id: `bs-1`, blocked: `auth`, needs: `ask`, ready: true,
            capabilities: [ `keys`, `keys`, 12, `Bad Cap`, `queue` ],
            queue: { paused: true, items: [ { id: `q1`, text: `go`, trigger: `at`, at: `2026-01-01T00:00:00Z`, state: `uncertain` }, { id: `bad id`, text: `x` }, `junk` ] },
            summary: `where we are`, plan: [ `one`, { text: `two`, done: true }, { text: 5 } ],
            stats: { tokens: 10, bad: `x`, 'a b': 1 }, versions: { babysit: `2.9.0`, junk: 4 },
            workspace: `0123456789abcdef`, forked_from: `thread-0`, model: `opus`, effort: `high`, account: `work`,
            preview: `p`.repeat( 300 ), started_at: `2026-11-30T09:00:00.000Z`, last_activity_at: `not a time`,
        } ) )
        const { body } = await env.call( `/api/sessions`, { cookie } )
        const [ summary ] = body.sessions
        assert.equal( summary.thread_id, `thread-1` )
        assert.equal( summary.babysit_id, `bs-1` )
        assert.deepEqual( summary.capabilities, [ `keys`, `queue` ] )
        assert.equal( summary.needs, `ask` )
        assert.equal( summary.blocked, `auth` )
        assert.equal( summary.ready, true )
        assert.deepEqual( summary.queue, { count: 1, paused: true, next_at: null, loop_at: null, loop_idle_s: null, uncertain: 1, repeat: false, moved_to: null } )
        // Row facts: repo_key falls back to the workspace hash, junk times drop
        assert.deepEqual( [ summary.repo_key, summary.forked_from, summary.model, summary.effort, summary.account ], [ `0123456789abcdef`, `thread-0`, `opus`, `high`, `work` ] )
        assert.equal( summary.preview.length, 200 )
        assert.deepEqual( [ summary.started_at, summary.last_activity_at ], [ `2026-11-30T09:00:00.000Z`, null ] )
        assert.deepEqual( summary.stats, { tokens: 10 } )
        assert.deepEqual( summary.versions, { babysit: `2.9.0` } )
        assert.equal( body.views.badge, 1 )

        const detail = await env.call( `/api/sessions/session-1`, { cookie } )
        assert.equal( detail.body.session.queue.items.length, 1 )
        assert.deepEqual( detail.body.session.plan, [ { status: `pending`, text: `one` }, { status: `done`, text: `two` } ] )

        // Old monitor: none of the fields exist, and hostile types are ignored
        write_json( join( env.state_dir, `session-1.json` ), session_document( { thread_id: undefined, capabilities: undefined, queue: `x`, loop: `yes`, needs: { a: 1 }, ready: `yes`, stats: [ 1 ], plan: `x`, summary: 5, blocked: `nope` } ) )
        const old = ( await env.call( `/api/sessions`, { cookie } ) ).body.sessions[ 0 ]
        assert.deepEqual( [ old.thread_id, old.needs, old.ready, old.blocked, old.summary, old.capabilities ], [ null, null, null, null, null, [] ] )
        assert.equal( old.loop, null, `monitors before 2.18.2 publish no loop verdict` )
        assert.deepEqual( old.queue, { count: 0, paused: false, next_at: null, loop_at: null, loop_idle_s: null, uncertain: 0, repeat: false, moved_to: null } )
        assert.deepEqual( [ old.model, old.preview, old.repo_key ], [ null, null, null ] )
        assert.deepEqual( old.stats, {} )
    } finally {
        env.stop()
    }
} )

// ── Read endpoints ──────────────────────────────────────────────────

test( `published documents: cookie and bearer read, 404 until published, auth required`, async () => {
    const env = await start_server()
    try {
        const cookie = await env.login()
        const paths = [ `/api/fleet`, `/api/asks`, `/api/prefs`, `/api/results`, `/api/system`, `/api/threads/thread-1` ]
        writeFileSync( join( env.fixture, `api-keys.json` ), JSON.stringify( { protocol: 1, keys: [ { name: `grafana`, token_sha256: sha256( `bsk_one` ) } ] } ) )
        const bearer = { headers: { Authorization: `Bearer bsk_one` } }

        for( const path of paths ) assert.equal( ( await env.call( path ) ).status, 401, `${ path } needs auth` )
        for( const path of paths ) assert.equal( ( await env.call( path, { cookie } ) ).status, 404, `${ path } unpublished` )

        for( const name of [ `fleet`, `asks`, `prefs`, `results`, `system` ] ) write_json( join( env.state_dir, `host`, `${ name }.json` ), { name, protocol: 1 } )
        // The brief is retired: a stale copy on disk is never served
        write_json( join( env.state_dir, `host`, `brief.json` ), { name: `brief`, protocol: 1 } )
        assert.equal( ( await env.call( `/api/brief`, { cookie } ) ).status, 404 )
        assert.equal( ( await env.call( `/api/brief`, bearer ) ).status, 404 )
        write_json( join( env.state_dir, `threads`, `thread-1.json` ), { entries: [], protocol: 1, thread_id: `thread-1` } )
        // Wrong protocol is never served
        write_json( join( env.state_dir, `threads`, `thread-2.json` ), { protocol: 9 } )

        for( const path of paths ) {
            const { body, status } = await env.call( path, { cookie } )
            assert.equal( status, 200, path )
            assert.equal( body.protocol, 1 )
            assert.equal( ( await env.call( path, bearer ) ).status, 200, `${ path } with a read key` )
        }
        assert.equal( ( await env.call( `/api/threads/thread-2`, { cookie } ) ).status, 404 )
        assert.equal( ( await env.call( `/api/threads/..%2Fx`, { cookie } ) ).status, 404 )
        assert.equal( ( await env.call( `/api/fleet`, { headers: { Authorization: `Bearer nope` } } ) ).status, 401 )
    } finally {
        env.stop()
    }
} )

// ── Write endpoints ─────────────────────────────────────────────────

test( `POST /api/host validates, honours a client request id, and needs write + origin`, async () => {
    const env = await start_server()
    try {
        const cookie = await env.login()
        const request_id = randomUUID()
        const body = { kind: `rename`, name: `Fresh`, request_id, thread_id: `thread-1` }

        const first = await env.call( `/api/host`, { body, cookie, method: `POST` } )
        assert.equal( first.status, 202 )
        assert.equal( first.body.request_id, request_id )
        // Retry with the same operation id never double-submits
        const retry = await env.call( `/api/host`, { body, cookie, method: `POST` } )
        assert.equal( retry.status, 202 )
        assert.deepEqual( request_files( env.request_dir ), [ `host--${ request_id }.json` ] )
        assert.deepEqual( read_request( env.request_dir, `host--${ request_id }.json` ), { kind: `rename`, name: `Fresh`, protocol: 1, request_id, thread_id: `thread-1` } )

        const generated = await env.call( `/api/host`, { body: { kind: `notify`, level: `mute`, thread_id: `thread-1` }, cookie, method: `POST` } )
        assert.equal( generated.status, 202 )
        assert.match( generated.body.request_id, /^[0-9a-f-]{36}$/ )

        assert.equal( ( await env.call( `/api/host`, { body: { kind: `rename`, name: `x`, request_id: `nope`, thread_id: `t` }, cookie, method: `POST` } ) ).status, 400 )
        assert.equal( ( await env.call( `/api/host`, { body: { kind: `bogus` }, cookie, method: `POST` } ) ).status, 400 )
        assert.equal( ( await env.call( `/api/host`, { body: { kind: `rename`, name: `x`, thread_id: `t`, extra: 1 }, cookie, method: `POST` } ) ).status, 400 )

        const foreign = await fetch( `${ env.origin }/api/host`, { body: JSON.stringify( body ), headers: { 'Content-Type': `application/json`, Cookie: cookie, Origin: `http://evil.example` }, method: `POST` } )
        assert.equal( foreign.status, 403 )
        assert.equal( ( await env.call( `/api/host`, { body, method: `POST` } ) ).status, 401 )
    } finally {
        env.stop()
    }
} )

test( `read-only keys cannot post to any new endpoint`, async () => {
    const env = await start_server( { role: `read` } )
    try {
        const cookie = await env.login()
        for( const path of [ `/api/host`, `/api/uploads`, `/api/sessions/session-1/queue`, `/api/sessions/session-1/keys`, `/api/sessions/session-1/messages` ] ) {
            assert.equal( ( await env.call( path, { body: { kind: `notify` }, cookie, method: `POST` } ) ).status, 403, path )
        }
        assert.equal( request_files( env.request_dir ).length, 0 )
    } finally {
        env.stop()
    }
} )

test( `actions keep the client request id, so a retry writes one request`, async () => {
    const env = await start_server()
    try {
        const cookie = await env.login()
        const request_id = randomUUID()
        for( let attempt = 0; attempt < 2; attempt += 1 ) {
            const acted = await env.call( `/api/sessions/session-1/actions`, { body: { action: `read`, request_id }, cookie, method: `POST` } )
            assert.equal( acted.status, 202 )
            assert.equal( acted.body.request_id, request_id )
        }
        assert.deepEqual( request_files( env.request_dir ), [ `session-1--epoch-1--${ request_id }.json` ] )
        assert.equal( read_request( env.request_dir, `session-1--epoch-1--${ request_id }.json` ).action, `read` )
    } finally {
        env.stop()
    }
} )

test( `queue, keys and messages: shapes, client request ids and capability 409s`, async () => {
    const env = await start_server()
    try {
        const cookie = await env.login()
        const post = ( path, body ) => env.call( `/api/sessions/session-1/${ path }`, { body, cookie, method: `POST` } )

        const queue_id = randomUUID()
        const queued = await post( `queue`, { item: { id: `i1`, text: `later`, trigger: `idle` }, op: `add`, request_id: queue_id } )
        assert.equal( queued.status, 202 )
        assert.deepEqual( read_request( env.request_dir, `session-1--epoch-1--${ queue_id }.json` ), {
            epoch: `epoch-1`, item: { id: `i1`, text: `later`, trigger: `idle` }, kind: `queue`, op: `add`, protocol: 1, request_id: queue_id, session_id: `session-1`,
        } )

        const keys = await post( `keys`, { keys: [ `esc`, `enter` ] } )
        assert.equal( keys.status, 202 )
        assert.deepEqual( read_request( env.request_dir, `session-1--epoch-1--${ keys.body.request_id }.json` ).keys, [ `esc`, `enter` ] )

        assert.equal( ( await post( `keys`, { keys: [ `rm -rf` ] } ) ).status, 400 )
        // Characters and the wider pad need `typing`, which this monitor lacks
        const typed = await post( `keys`, { keys: [ `1` ] } )
        assert.equal( typed.status, 409 )
        assert.match( typed.body.error, /typing into the terminal/ )
        write_json( join( env.state_dir, `session-1.json` ), session_document( { capabilities: [ `text`, `action`, `keys`, `typing`, `queue`, `attachments` ] } ) )
        const answered = await post( `keys`, { keys: [ `2`, `left`, `h`, `i` ] } )
        assert.equal( answered.status, 202 )
        assert.deepEqual( read_request( env.request_dir, `session-1--epoch-1--${ answered.body.request_id }.json` ).keys, [ `2`, `left`, `h`, `i` ] )
        assert.equal( ( await post( `keys`, { keys: [ `\n` ] } ) ).status, 400 )
        write_json( join( env.state_dir, `session-1.json` ), session_document() )
        assert.equal( ( await post( `queue`, { op: `explode` } ) ).status, 400 )
        assert.equal( ( await post( `queue`, { op: `clear`, request_id: `bad` } ) ).status, 400 )

        // Attachments: upload, reference, and the file must still exist
        const uploaded = await fetch( `${ env.origin }/api/uploads`, { body: PNG, headers: { 'Content-Type': `image/png`, Cookie: cookie, Origin: env.origin }, method: `POST` } )
        const { id } = await uploaded.json()
        const message_id = randomUUID()
        const sent = await post( `messages`, { attachments: [ id ], request_id: message_id, text: `look` } )
        assert.equal( sent.status, 202 )
        assert.deepEqual( read_request( env.request_dir, `session-1--epoch-1--${ message_id }.json` ).attachments, [ id ] )
        assert.equal( ( await post( `messages`, { attachments: [ randomUUID() ], text: `look` } ) ).status, 400 )
        assert.equal( ( await post( `messages`, { attachments: `x`, text: `look` } ) ).status, 400 )

        // This monitor predates `files`: images go as bare ids, anything else needs a restart
        const upload = body => fetch( `${ env.origin }/api/uploads`, { body, headers: { Cookie: cookie, Origin: env.origin }, method: `POST` } ).then( response => response.json() )
        const [ image, pdf ] = [ await upload( PNG ), await upload( `%PDF` ) ]
        const legacy_id = randomUUID()
        assert.equal( ( await post( `messages`, { attachments: [ { id: image.id, name: `a.png` } ], request_id: legacy_id, text: `look` } ) ).status, 202 )
        assert.deepEqual( read_request( env.request_dir, `session-1--epoch-1--${ legacy_id }.json` ).attachments, [ image.id ] )
        assert.equal( ( await post( `messages`, { attachments: [ { id: pdf.id, name: `a.pdf` } ], text: `look` } ) ).status, 409 )

        // One with `files` gets names, and stored files by hash
        const sha256 = `a`.repeat( 64 )
        write_json( join( env.state_dir, `session-1.json` ), session_document( { capabilities: [ `text`, `keys`, `queue`, `attachments`, `files` ] } ) )
        mkdirSync( join( env.state_dir, `host` ), { recursive: true } )
        write_json( join( env.state_dir, `host`, `files.json` ), { protocol: 1, files: [ { sha256, name: `b.csv`, size: 3, used_at: new Date().toISOString() } ] } )
        const files_id = randomUUID()
        const attachments = [ { id: pdf.id, name: `a.pdf` }, { sha256, name: `b.csv` } ]
        assert.equal( ( await post( `messages`, { attachments, request_id: files_id, text: `look` } ) ).status, 202 )
        assert.deepEqual( read_request( env.request_dir, `session-1--epoch-1--${ files_id }.json` ).attachments, attachments )
        for( const bad of [ { sha256: `b`.repeat( 64 ), name: `gone` }, { sha256: `../x`, name: `x` }, { id: pdf.id }, { id: pdf.id, name: `a\u202eb` }, { id: pdf.id, name: `x`, path: `/etc` } ] ) {
            assert.equal( ( await post( `messages`, { attachments: [ bad ], text: `look` } ) ).status, 400, JSON.stringify( bad ) )
        }
        // A full-length message still fits with four long names
        const full = await post( `messages`, { attachments: Array( 4 ).fill( { sha256, name: `x`.repeat( 255 ) } ), text: `y`.repeat( 16_384 ) } )
        assert.equal( full.status, 202 )
        assert.equal( ( await post( `messages`, { attachments: [], text: `plain` } ) ).status, 202 )

        // An older monitor lists neither keys, queue nor attachments
        write_json( join( env.state_dir, `session-1.json` ), session_document( { capabilities: [ `text`, `action` ] } ) )
        const before = readdirSync( env.request_dir ).length
        const no_queue = await post( `queue`, { op: `clear` } )
        assert.equal( no_queue.status, 409 )
        assert.match( no_queue.body.error, /^Restart this session to enable/ )
        assert.equal( ( await post( `keys`, { keys: [ `esc` ] } ) ).status, 409 )
        assert.equal( ( await post( `messages`, { attachments: [ id ], text: `look` } ) ).status, 409 )
        assert.equal( readdirSync( env.request_dir ).length, before, `nothing queued when refused` )

        // Plain text keeps working for monitors that predate capabilities
        write_json( join( env.state_dir, `session-1.json` ), session_document( { capabilities: undefined } ) )
        assert.equal( ( await post( `messages`, { text: `hi` } ) ).status, 202 )

        assert.equal( ( await env.call( `/api/sessions/nope/queue`, { body: { op: `clear` }, cookie, method: `POST` } ) ).status, 404 )
    } finally {
        env.stop()
    }
} )

test( `status report: write-only POST, shapes, capability 409, where + report normalized`, async () => {
    const env = await start_server()
    try {
        const cookie = await env.login()
        const post = body => env.call( `/api/sessions/session-1/report`, { body, cookie, method: `POST` } )

        // Old monitor: no `report` capability, nothing queued
        const refused = await post( {} )
        assert.equal( refused.status, 409 )
        assert.match( refused.body.error, /status reports/ )
        assert.equal( readdirSync( env.request_dir ).filter( name => name.endsWith( `.json` ) ).length, 0 )

        const report_id = randomUUID()
        const at = new Date().toISOString()
        write_json( join( env.state_dir, `session-1.json` ), session_document( {
            capabilities: [ `text`, `action`, `keys`, `queue`, `report` ],
            where: { now: `Testing`, needs: ``, next: `Ship`, at, junk: 1 },
            report: { request_id: report_id, status: `done`, model: `claude-opus-5-5`, ms: 4200, at, sections: { done: `Built it\u0007`, now: `Testing`, needs: ``, next: `Ship`, extra: `x` }, secret: `no` },
        } ) )

        const first = await post( { request_id: report_id } )
        assert.equal( first.status, 202 )
        assert.deepEqual( read_request( env.request_dir, `session-1--epoch-1--${ report_id }.json` ), { epoch: `epoch-1`, kind: `report`, protocol: 1, request_id: report_id, session_id: `session-1` } )

        const context = [ { role: `user`, text: `Status?` }, { role: `assistant`, text: `Testing` } ]
        const follow = await post( { question: `What is left?`, context } )
        assert.equal( follow.status, 202 )
        assert.deepEqual( read_request( env.request_dir, `session-1--epoch-1--${ follow.body.request_id }.json` ), {
            context, epoch: `epoch-1`, kind: `report`, protocol: 1, question: `What is left?`, request_id: follow.body.request_id, session_id: `session-1`,
        } )

        assert.equal( ( await post( { question: `x`.repeat( 2_001 ) } ) ).status, 400 )
        assert.equal( ( await post( { context: [ { role: `system`, text: `x` } ] } ) ).status, 400 )
        assert.equal( ( await post( { context: `x` } ) ).status, 400 )
        // Same body cap as messages
        assert.equal( ( await post( { context: [ { role: `user`, text: `x`.repeat( 8_000 ) }, { role: `assistant`, text: `y`.repeat( 8_000 ) }, { role: `user`, text: `z`.repeat( 8_000 ) } ] } ) ).status, 413 )

        const { body } = await env.call( `/api/sessions/session-1`, { cookie } )
        assert.deepEqual( body.session.where, { at, needs: ``, next: `Ship`, now: `Testing` } )
        assert.deepEqual( body.session.report, { at, model: `claude-opus-5-5`, ms: 4200, request_id: report_id, sections: { done: `Built it`, needs: ``, next: `Ship`, now: `Testing` }, status: `done` } )
        const summary = ( await env.call( `/api/sessions`, { cookie } ) ).body.sessions[ 0 ]
        assert.deepEqual( summary.where, body.session.where )

        // Old monitors: no where, no report
        write_json( join( env.state_dir, `session-1.json` ), session_document( { where: `x`, report: { request_id: `nope` } } ) )
        const old = ( await env.call( `/api/sessions/session-1`, { cookie } ) ).body.session
        assert.deepEqual( [ old.where, old.report ], [ null, null ] )
    } finally {
        env.stop()
    }
} )

test( `read-only keys cannot ask for a status report`, async () => {
    const env = await start_server( { role: `read` } )
    try {
        const cookie = await env.login()
        assert.equal( ( await env.call( `/api/sessions/session-1/report`, { body: {}, cookie, method: `POST` } ) ).status, 403 )
    } finally {
        env.stop()
    }
} )

// ── Uploads ─────────────────────────────────────────────────────────

test( `uploads: any file, image detection, atomic spool, quota, expiry sweep`, async () => {
    const env = await start_server()
    try {
        const cookie = await env.login()
        const upload = body => fetch( `${ env.origin }/api/uploads`, { body, headers: { Cookie: cookie, Origin: env.origin }, method: `POST` } )
        const uploads_dir = join( env.request_dir, `uploads` )

        assert.equal( existsSync( uploads_dir ), false, `spool is created lazily` )

        // The bytes decide, whatever a client claims
        const pdf = Buffer.from( `%PDF-1.7 not an image` )
        for( const [ bytes, type, extension ] of [ [ PNG, `image/png`, `png` ], [ JPEG, `image/jpeg`, `jpg` ], [ WEBP, `image/webp`, `webp` ], [ GIF, `image/gif`, `gif` ], [ pdf, `application/octet-stream`, `bin` ] ] ) {
            const response = await upload( bytes )
            assert.equal( response.status, 201, type )
            const body = await response.json()
            assert.match( body.id, /^[0-9a-f-]{36}$/ )
            assert.deepEqual( body, { id: body.id, bytes: bytes.length, type } )
            assert.deepEqual( readFileSync( join( uploads_dir, `${ body.id }.${ extension }` ) ), bytes )
        }
        assert.equal( statSync( uploads_dir ).mode & 0o777, 0o700 )
        assert.deepEqual( readdirSync( uploads_dir ).filter( name => name.startsWith( `.` ) ), [], `no temporaries left` )
        assert.equal( ( await upload( Buffer.alloc( 0 ) ) ).status, 400 )

        // Three full messages may wait (5 stored above)
        for( let index = 5; index < UPLOAD_MAX_FILES; index++ ) assert.equal( ( await upload( PNG ) ).status, 201 )
        assert.equal( ( await upload( PNG ) ).status, 429 )

        // Expired files are swept and free the quota
        for( const name of readdirSync( uploads_dir ) ) utimesSync( join( uploads_dir, name ), new Date( 0 ), new Date( 0 ) )
        assert.equal( ( await upload( PNG ) ).status, 201 )
        assert.equal( readdirSync( uploads_dir ).length, 1 )

        // JSON bodies still cap: at a full message with 20 named files
        const big_json = await env.call( `/api/host`, { body: { kind: `rename`, name: `x`.repeat( 31_000 ), thread_id: `t` }, cookie, method: `POST` } )
        assert.equal( big_json.status, 413 )
    } finally {
        env.stop()
    }
} )

test( `uploads: the host's size limit applies, declared or not, and parallel uploads share the quota`, async () => {
    const env = await start_server()
    try {
        const cookie = await env.login()
        const headers = { Cookie: cookie, Origin: env.origin }
        const upload = ( body, options ) => fetch( `${ env.origin }/api/uploads`, { body, headers, method: `POST`, ...options } )
        const uploads_dir = join( env.request_dir, `uploads` )
        const MB = 1_024 ** 2

        // Default 100 MB: more than the old 5 MB cap goes through
        assert.equal( ( await upload( Buffer.alloc( 6 * MB ) ) ).status, 201 )
        for( const name of readdirSync( uploads_dir ) ) rmSync( join( uploads_dir, name ) )

        mkdirSync( join( env.state_dir, `host` ), { recursive: true } )
        write_json( join( env.state_dir, `host`, `prefs.json` ), { protocol: 1, files: { max_mb: 1 } } )
        const refused = await upload( Buffer.alloc( MB + 1 ) )
        assert.equal( refused.status, 413 )
        assert.deepEqual( await refused.json(), { error: `File is larger than 1 MB` } )

        // Chunked (no length): still told why, nothing left behind
        const chunks = new ReadableStream( { start( controller ) {
            for( let index = 0; index < 3; index++ ) controller.enqueue( new Uint8Array( MB / 2 ) )
            controller.enqueue( new Uint8Array( 1 ) )
            controller.close()
        } } )
        const cut = await upload( chunks, { duplex: `half` } )
        assert.equal( cut.status, 413 )
        assert.deepEqual( await cut.json(), { error: `File is larger than 1 MB` } )
        assert.deepEqual( readdirSync( uploads_dir ), [] )

        // Room for one full message however many start at once
        const statuses = await Promise.all( Array.from( { length: MAX_ATTACHMENTS + 2 }, () => upload( Buffer.alloc( MB ) ).then( response => response.status ) ) )
        assert.equal( statuses.filter( code => code === 201 ).length, MAX_ATTACHMENTS, statuses.join() )
        assert.equal( statuses.filter( code => code === 413 ).length, 2, statuses.join() )

        // Removing one makes room again; discarding twice is fine
        const [ name ] = readdirSync( uploads_dir )
        const discard = () => fetch( `${ env.origin }/api/uploads/${ name.slice( 0, 36 ) }/discard`, { headers, method: `POST` } ).then( response => response.status )
        assert.deepEqual( [ await discard(), await discard() ], [ 200, 200 ] )
        assert.equal( existsSync( join( uploads_dir, name ) ), false )
        assert.equal( ( await upload( Buffer.alloc( MB ) ) ).status, 201 )
    } finally {
        env.stop()
    }
} )

// ── SSE ─────────────────────────────────────────────────────────────

test( `stream: beats keep coming while other frames go out`, async () => {
    const env = await start_server( { config: { stream_heartbeat_ms: 150, stream_tick_ms: 25 } } )
    try {
        const stream = await open_stream( env.origin, { cookie: await env.login() } )
        // A thread the app isn't showing: its frames reach the page, but no listener
        let revision = 0
        const busy = setInterval( () => write_json( join( env.state_dir, `threads`, `thread-1.json` ), { entries: Array.from( { length: ++revision }, ( _, id ) => ( { id } ) ), protocol: 1, thread_id: `thread-1` } ), 30 )
        await new Promise( done => setTimeout( done, 1_000 ) )
        clearInterval( busy )
        assert.ok( stream.frames.filter( is_event( `thread:thread-1` ) ).length > 10 )
        assert.ok( stream.frames.filter( is_event( `beat` ) ).length >= 4 )
        stream.close()
    } finally {
        env.stop()
    }
} )

test( `stream: a page's new stream replaces its last one, and nobody else's`, async () => {
    const env = await start_server( { config: { stream_max_clients: 2, stream_tick_ms: 25 } } )
    try {
        const cookie = await env.login()
        const [ mine, other ] = await Promise.all( [ `mine`, `other` ].map( tab => open_stream( env.origin, { cookie, query: `?tab=${ tab }` } ) ) )
        let other_ended = false
        other.response.on( `end`, () => other_ended = true )
        const ended = new Promise( done => mine.response.on( `end`, done ) )

        // At the cap already: it takes the place of the old one
        const again = await open_stream( env.origin, { cookie, query: `?tab=mine` } )
        assert.equal( again.response.statusCode, 200 )
        await ended
        assert.equal( other_ended, false )
        assert.equal( ( await fetch( `${ env.origin }/api/stream?tab=third`, { headers: { Cookie: cookie } } ) ).status, 503 )
        for( const stream of [ again, other ] ) stream.close()
    } finally {
        env.stop()
    }
} )

test( `stream: auth, headers, snapshot, change events, heartbeat`, async () => {
    const env = await start_server( { config: { stream_heartbeat_ms: 150, stream_tick_ms: 25 } } )
    try {
        const cookie = await env.login()
        assert.equal( ( await fetch( `${ env.origin }/api/stream` ) ).status, 401 )

        write_json( join( env.state_dir, `host`, `fleet.json` ), { protocol: 1, version: 1 } )
        write_json( join( env.state_dir, `threads`, `thread-1.json` ), { entries: [], protocol: 1, thread_id: `thread-1` } )

        const stream = await open_stream( env.origin, { cookie } )
        assert.equal( stream.response.statusCode, 200 )
        assert.match( stream.response.headers[ `content-type` ], /^text\/event-stream/ )
        assert.equal( stream.response.headers[ `cache-control` ], `no-store` )
        assert.equal( stream.response.headers[ `x-accel-buffering` ], `no` )
        assert.equal( stream.response.headers[ `x-content-type-options` ], `nosniff` )
        assert.match( stream.response.headers[ `content-security-policy` ], /connect-src 'self'/ )

        const snapshot = event_data( await stream.wait_for( is_event( `snapshot` ) ) )
        assert.ok( stream.frames.findIndex( is_event( `beat` ) ) < stream.frames.findIndex( is_event( `snapshot` ) ), `says it is there before anything big` )
        assert.equal( event_data( stream.frames.find( is_event( `beat` ) ) ).beat_ms, 150, `and when to expect the next` )
        assert.equal( snapshot.sessions[ 0 ].session_id, `session-1` )
        assert.ok( snapshot.views )
        assert.ok( snapshot.host.fleet )
        assert.equal( snapshot.host.prefs, null )
        assert.ok( snapshot.threads[ `thread-1` ] )

        // Nothing changed: heartbeats only
        assert.equal( snapshot.beat_ms, 150 )
        await stream.wait_for( is_event( `beat` ) )
        assert.equal( stream.frames.filter( is_event( `sessions` ) ).length, 0 )
        assert.equal( stream.frames.filter( is_event( `host` ) ).length, 0 )

        // Session change
        write_json( join( env.state_dir, `session-1.json` ), session_document( { needs: `stuck`, revision: 2 } ) )
        const sessions = event_data( await stream.wait_for( is_event( `sessions` ) ) )
        assert.equal( sessions.sessions[ 0 ].needs, `stuck` )
        assert.equal( sessions.views.needs[ 0 ].need, `stuck` )

        // Host file change
        write_json( join( env.state_dir, `host`, `asks.json` ), { protocol: 1 } )
        const host = event_data( await stream.wait_for( is_event( `host` ) ) )
        assert.deepEqual( Object.keys( host.changed ), [ `asks` ] )

        // Thread doc change
        write_json( join( env.state_dir, `threads`, `thread-1.json` ), { entries: [ { id: `e1` } ], protocol: 1, thread_id: `thread-1` } )
        const thread = event_data( await stream.wait_for( is_event( `thread:thread-1` ) ) )
        assert.equal( thread.thread_id, `thread-1` )

        // Prefs move the ranking: muting the thread drops it from needs
        write_json( join( env.state_dir, `host`, `prefs.json` ), { notify: { 'thread-1': `mute` }, protocol: 1 } )
        const muted = event_data( await stream.wait_for( frame => is_event( `sessions` )( frame ) && event_data( frame ).views.badge === 0 ) )
        assert.deepEqual( muted.views.needs, [] )

        stream.close()
    } finally {
        env.stop()
    }
} )

test( `stream: a dormant thread's doc (no live session) still emits thread:<id>`, async () => {
    const env = await start_server( { config: { stream_heartbeat_ms: 150, stream_tick_ms: 25 } } )
    try {
        const cookie = await env.login()
        // Closed thread: only the dispatcher's published doc, no session file
        write_json( join( env.state_dir, `threads`, `dormant-1.json` ), { entries: [], protocol: 1, queue: { items: [] }, thread_id: `dormant-1` } )
        const stream = await open_stream( env.origin, { cookie } )
        const snapshot = event_data( await stream.wait_for( is_event( `snapshot` ) ) )
        assert.ok( snapshot.threads[ `dormant-1` ] )

        // A dormant queue edit republishes the doc
        write_json( join( env.state_dir, `threads`, `dormant-1.json` ), { entries: [], protocol: 1, queue: { items: [ { id: `q1`, text: `later` } ] }, thread_id: `dormant-1` } )
        const thread = event_data( await stream.wait_for( is_event( `thread:dormant-1` ) ) )
        assert.equal( thread.thread_id, `dormant-1` )
        stream.close()
    } finally {
        env.stop()
    }
} )

test( `stream: read keys can stream, the cap answers 503, closed slots free up`, async () => {
    const env = await start_server( { config: { stream_max_clients: 2, stream_tick_ms: 25 } } )
    try {
        const cookie = await env.login()
        writeFileSync( join( env.fixture, `api-keys.json` ), JSON.stringify( { protocol: 1, keys: [ { name: `k`, token_sha256: sha256( `bsk_one` ) } ] } ) )

        const first = await open_stream( env.origin, { cookie } )
        const second = await open_stream( env.origin, { headers: { Authorization: `Bearer bsk_one` } } )
        await first.wait_for( is_event( `snapshot` ) )
        await second.wait_for( is_event( `snapshot` ) )

        const refused = await fetch( `${ env.origin }/api/stream`, { headers: { Cookie: cookie } } )
        assert.equal( refused.status, 503 )

        first.close()
        const started = Date.now()
        let admitted
        while( Date.now() - started < 2_000 ) {
            const attempt = await open_stream( env.origin, { cookie } )
            if( attempt.response.statusCode === 200 ) {
                admitted = attempt
                break
            }
            attempt.close()
            await new Promise( resolve => setTimeout( resolve, 25 ) )
        }
        assert.ok( admitted, `a freed slot admits a new stream` )
        await admitted.wait_for( is_event( `snapshot` ) )
        admitted.close()
        second.close()
    } finally {
        env.stop()
    }
} )

test( `stream: rotating the access key ends open streams`, async () => {
    const env = await start_server( { config: { stream_heartbeat_ms: 60, stream_tick_ms: 20 } } )
    try {
        const cookie = await env.login()
        const stream = await open_stream( env.origin, { cookie } )
        await stream.wait_for( is_event( `snapshot` ) )

        const closed = new Promise( resolve => stream.response.on( `close`, resolve ) )
        writeFileSync( join( env.fixture, `access.json` ), access_document( `rotated` ) )
        const timeout = new Promise( ( _, reject ) => setTimeout( () => reject( new Error( `stream stayed open` ) ), 2_000 ) )
        await Promise.race( [ closed, timeout ] )
    } finally {
        env.stop()
    }
} )

// ── Views ───────────────────────────────────────────────────────────

const summary = ( overrides={} ) => ( { activity: `idle`, agent: `claude`, name: `n`, session_id: `s`, thread_id: `t`, unread: false, updated_at: `2026-01-01T00:00:00Z`, ...overrides } )

test( `needs-you ranks ask > stuck > auth > done > dry, newest first within a rank`, () => {
    const sessions = [
        summary( { needs: `dry`, session_id: `dry`, thread_id: `dry` } ),
        summary( { needs: `done`, session_id: `done`, thread_id: `done` } ),
        summary( { needs: `auth`, session_id: `auth`, thread_id: `auth` } ),
        summary( { needs: `stuck`, session_id: `stuck`, thread_id: `stuck` } ),
        summary( { needs: `ask`, session_id: `ask-old`, thread_id: `ask-old` } ),
        summary( { needs: `ask`, session_id: `ask-new`, thread_id: `ask-new`, updated_at: `2026-02-01T00:00:00Z` } ),
        summary( { needs: null, session_id: `quiet`, thread_id: `quiet` } ),
    ]

    assert.deepEqual( needs_you( sessions ).map( entry => entry.session_id ), [ `ask-new`, `ask-old`, `stuck`, `auth`, `done`, `dry` ] )
    assert.equal( badge_count( needs_you( sessions ) ), 6 )
    assert.deepEqual( needs_you( [] ), [] )
} )

test( `notify levels: mute hides, turn adds finished unread turns, default is needs`, () => {
    const finished = summary( { thread_id: `a`, unread: true } )
    const asking = summary( { needs: `ask`, thread_id: `b` } )
    const busy = summary( { activity: `running`, thread_id: `c`, unread: true } )

    assert.equal( need_for( finished, {} ), null, `default level ignores a plain finished turn` )
    assert.equal( need_for( finished, { notify: { a: `turn` } } ), `turn` )
    assert.equal( need_for( busy, { notify: { c: `turn` } } ), null, `a running thread has not finished a turn` )
    assert.equal( need_for( asking, { notify: { b: `mute` } } ), null )
    assert.equal( need_for( asking, { notify: { b: `bogus` } } ), `ask`, `unknown level falls back to needs` )

    const ranked = needs_you( [ finished, asking ], { notify: { a: `turn` } } )
    assert.deepEqual( ranked.map( entry => entry.need ), [ `ask`, `turn` ] )

    // Sessions from old monitors have no thread_id: the session id stands in
    assert.equal( need_for( summary( { needs: `ask`, session_id: `legacy`, thread_id: null } ), { notify: { legacy: `mute` } } ), null )
} )

test( `loops reach needs-you only for ask, stuck and auth unless view.include_loops`, () => {
    const loop = need => summary( { modifiers: [ `yolo`, `loop` ], needs: need, session_id: need, thread_id: need } )

    for( const need of [ `ask`, `stuck`, `auth` ] ) assert.equal( need_for( loop( need ), {} ), need, `${ need } always escalates` )
    for( const need of [ `done`, `dry` ] ) assert.equal( need_for( loop( need ), {} ), null, `${ need } is a loop's routine` )
    assert.equal( need_for( loop( `done` ), { view: { include_loops: true } } ), `done` )

    // A finished unread turn under notify=turn is routine for a loop too
    const turn = summary( { modifiers: [ `loop` ], thread_id: `turn`, unread: true } )
    assert.equal( need_for( turn, { notify: { turn: `turn` } } ), null )
    assert.equal( need_for( turn, { notify: { turn: `turn` }, view: { include_loops: true } } ), `turn` )

    // The monitor's verdict wins: a yaml idle-rule loop has no modifier, a stale modifier no loop
    assert.equal( need_for( summary( { loop: true, needs: `done` } ), {} ), null )
    assert.equal( need_for( summary( { loop: false, modifiers: [ `loop` ], needs: `done` } ), {} ), `done` )

    // A paused loop won't run again: its finished turn is the person's to act on
    assert.equal( need_for( summary( { modifiers: [ `loop` ], needs: `done`, queue: { paused: true } } ), {} ), `done` )

    // Mute still wins over the toggle; plain threads ignore it
    assert.equal( need_for( loop( `ask` ), { notify: { ask: `mute` }, view: { include_loops: true } } ), null )
    assert.equal( need_for( summary( { needs: `done` } ), {} ), `done` )

    const ranked = needs_you( [ loop( `done` ), loop( `stuck` ), summary( { needs: `dry`, session_id: `plain`, thread_id: `plain` } ) ], {} )
    assert.deepEqual( ranked.map( entry => entry.session_id ), [ `stuck`, `plain` ] )
} )

test( `parked (inactive) threads escalate like any thread; parked loops keep the loop rule`, () => {
    const parked = summary( { needs: `ask`, parked: true, thread_id: `parked` } )
    assert.equal( need_for( parked, {} ), `ask` )

    const parked_loop = summary( { modifiers: [ `loop` ], needs: `done`, parked: true, thread_id: `parked-loop` } )
    assert.equal( need_for( parked_loop, {} ), null )
    assert.equal( need_for( parked_loop, { view: { include_loops: true } } ), `done` )
} )

test( `cost share: thread tokens over agent tokens times the window used percent`, () => {
    const usage = { agents: [
        { agent: `claude`, limits: [ { used_percent: 20 }, { used_percent: 40 } ], status: `ok` },
        { agent: `codex`, limits: [ { used_percent: 90 } ], status: `error` },
    ] }
    const sessions = [
        summary( { stats: { tokens: 300 }, thread_id: `a` } ),
        summary( { stats: { input_tokens: 50, output_tokens: 50 }, thread_id: `b` } ),
        summary( { stats: { tokens: 600 }, thread_id: `a`, session_id: `a-2` } ),
        summary( { agent: `codex`, stats: { tokens: 10 }, thread_id: `c` } ),
        summary( { stats: {}, thread_id: `d` } ),
        summary( { stats: undefined, thread_id: `e`, agent: `opencode` } ),
    ]
    const cost = cost_shares( sessions, usage )

    // a counts once at its biggest launch: 600 of 700 claude tokens, window 40 %
    assert.equal( cost.a.tokens, 600 )
    assert.ok( Math.abs( cost.a.share - 600 / 700 ) < 1e-9 )
    assert.ok( Math.abs( cost.a.percent -  600 / 700  * 40 ) < 1e-9 )
    assert.equal( cost.b.tokens, 100 )
    assert.equal( cost.d.tokens, 0 )

    // A failing usage fetch and an all-zero agent degrade to null, never NaN
    assert.equal( cost.c.share, 1 )
    assert.equal( cost.c.percent, null )
    assert.equal( cost.e.share, null )
    assert.equal( cost.e.percent, null )

    assert.deepEqual( cost_shares( [ summary() ], null ), { t: { percent: null, share: null, tokens: 0 } } )
    assert.deepEqual( cost_shares( [], undefined ), {} )
    assert.deepEqual( Object.keys( compute_views( sessions, usage, {} ) ).sort(), [ `badge`, `cost`, `needs` ] )
} )
