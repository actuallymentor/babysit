/**
 * How the app feels on a bad connection. Real server, real Chrome, and between
 * them a TCP proxy that lets 50 KB/s through (all connections together) with
 * 300 ms round trips. Prints times and bytes per scenario. Not shipped.
 *
 * Run: `npm run bench:slow --prefix web` after a build
 *   --app DIR     web folder to measure (default: this one), to compare versions
 *   --state DIR   a copy of a bridge state folder (default: made-up threads)
 *   --kbps N --rtt MS --runs N --json
 */
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import puppeteer from 'puppeteer-core'
import { make_state } from './bench-state.js'

const { values: flags } = parseArgs( { options: {
    app: { type: `string`, default: resolve( import.meta.dirname, `..` ) },
    state: { type: `string` },
    kbps: { type: `string`, default: `50` },
    rtt: { type: `string`, default: `300` },
    runs: { type: `string`, default: `1` },
    json: { type: `boolean`, default: false },
} } )
const BYTES_PER_MS = Number( flags.kbps ) * 1_024 / 1_000
const ONE_WAY_MS = Number( flags.rtt ) / 2

const sleep = ms => new Promise( done => setTimeout( done, ms ) )

// ── The bad connection ──────────────────────────────────────────────

/** Forward TCP to `port`, slowly. One pipe each way, shared by every connection like a phone's radio. */
const slow_proxy = async port => {

    const bytes = { down: 0, up: 0 }
    const make_pipe = direction => {
        let free_at = 0
        const pipe = ( from, to ) => from.on( `data`, chunk => {
            // Small pieces, or one big file would block a tiny answer behind it
            from.pause()
            from.sending = true
            const pieces = []
            for( let at = 0; at < chunk.length; at += 1_460 ) pieces.push( chunk.subarray( at, at + 1_460 ) )
            const next = () => {
                const piece = pieces.shift()
                if( !piece ) {
                    from.sending = false
                    return from.resume()
                }
                const now = Date.now()
                free_at = Math.max( free_at, now ) + piece.length / BYTES_PER_MS
                bytes[ direction ] += piece.length
                setTimeout( () => to.writable && to.write( piece ), free_at - now + ONE_WAY_MS )
                setTimeout( next, free_at - now )
            }
            next()
        } )
        // Hang up on the other side once all that was sent has arrived
        pipe.close = ( from, to ) => from.sending
            ? setTimeout( () => pipe.close( from, to ), 20 )
            : setTimeout( () => to.end(), Math.max( free_at - Date.now(), 0 ) + ONE_WAY_MS + 10 )
        return pipe
    }
    const [ down, up ] = [ make_pipe( `down` ), make_pipe( `up` ) ]

    const server = createServer( client => {
        const upstream = connect( port, `127.0.0.1` )
        up( client, upstream )
        down( upstream, client )
        for( const [ socket, other, pipe ] of [ [ client, upstream, up ], [ upstream, client, down ] ] ) {
            socket.setNoDelay( true )
            socket.on( `error`, () => other.destroy() )
            socket.on( `close`, () => pipe.close( socket, other ) )
        }
    } )
    await new Promise( done => server.listen( 0, `127.0.0.1`, done ) )
    return { bytes, port: server.address().port, close: () => server.close() }

}

// ── The server, on a private copy of the state ──────────────────────

const root = mkdtempSync( join( tmpdir(), `babysit-slow-` ) )
const state_dir = join( root, `state` )
mkdirSync( join( root, `requests` ) )
if( flags.state ) cpSync( flags.state, state_dir, { recursive: true } )
else make_state( state_dir )
writeFileSync( join( root, `access.json` ), JSON.stringify( { protocol: 1, role: `write`, token_sha256: createHash( `sha256` ).update( `bench` ).digest( `hex` ) } ) )

const { create_app } = await import( pathToFileURL( join( resolve( flags.app ), `server/app.js` ) ) )
const server = create_app( {
    access_file: join( root, `access.json` ), request_dir: join( root, `requests` ), state_dir, static_dir: join( resolve( flags.app ), `dist` ),
    allow_insecure_http: true, public_origin: null, trust_proxy: false,
    heartbeat_ttl_ms: 60_000, login_limit: 1_000, login_window_ms: 60_000, request_ttl_ms: 20_000, session_ttl_ms: 3_600_000,
} )
await new Promise( done => server.listen( 0, `127.0.0.1`, done ) )
const proxy = await slow_proxy( server.address().port )
const origin = `http://localhost:${ proxy.port }`

// Monitors rewrite their session file every second or two; so do we, or the server calls them gone
const session_files = readdirSync( state_dir ).filter( name => /^[0-9a-z].*\.json$/.test( name ) && name !== `account-usage.json` ).map( name => join( state_dir, name ) )
const read = path => JSON.parse( readFileSync( path, `utf8` ) )
const write = ( path, body ) => {
    writeFileSync( `${ path }.tmp`, JSON.stringify( body ) )
    renameSync( `${ path }.tmp`, path )
}
const beat = () => {
    const now = new Date()
    session_files.forEach( path => utimesSync( path, now, now ) )
    if( existsSync( join( state_dir, `host/system.json` ) ) ) utimesSync( join( state_dir, `host/system.json` ), now, now )
}
beat()
const heart = setInterval( beat, 2_000 )

// ── What gets opened: the biggest thread with a live session, or simply the biggest ──

const live_ids = new Set( session_files.map( path => read( path ).thread_id ) )
const by_size = readdirSync( join( state_dir, `threads` ) ).filter( name => name.endsWith( `.json` ) )
    .map( name => ( { id: name.slice( 0, -5 ), path: join( state_dir, `threads`, name ), size: statSync( join( state_dir, `threads`, name ) ).size } ) )
    .sort( ( one, two ) => two.size - one.size )
const big = by_size.find( ( { id } ) => live_ids.has( id ) ) || by_size[ 0 ]
const big_session = session_files.find( path => read( path ).thread_id === big.id )

// ── Scenarios ───────────────────────────────────────────────────────

const browser = await puppeteer.launch( { executablePath: process.env.CHROME_PATH || [ `/usr/bin/google-chrome`, `/usr/bin/chromium` ].find( existsSync ), headless: true, args: [ `--no-sandbox` ] } )
const results = {}

/** Time one thing and count its bytes; `settle` also waits for the line to go quiet and counts the rest. */
const measure = async ( name, act, { settle = true } = {} ) => {
    const before = { ...proxy.bytes }
    const started = performance.now()
    await act()
    const ms = Math.round( performance.now() - started )
    const shown = proxy.bytes.down - before.down
    // Capped: a busy version may never go quiet
    if( settle ) for( let last = -1, left = 4; last !== proxy.bytes.down && left; left-- ) {
        last = proxy.bytes.down
        await sleep( 1_000 )
    }
    if( process.env.VERBOSE ) console.error( name, ms )
    ;( results[ name ] ||= [] ).push( { ms, shown, down: proxy.bytes.down - before.down, up: proxy.bytes.up - before.up } )
}

const ROWS = `[data-thread]`
const shown = ( page, text ) => page.waitForFunction( wanted => document.querySelector( `main` )?.textContent.includes( wanted ), { timeout: 60_000, polling: 50 }, text )
const go = ( page, path ) => page.evaluate( target => {
    window.history.pushState( {}, ``, target )
    window.dispatchEvent( new PopStateEvent( `popstate` ) )
}, path )

// The last reply's first words, as the page shows them (no markdown)
const add_entry = text => {
    const doc = read( big.path )
    const at = new Date().toISOString()
    doc.entries = [ ...doc.entries.slice( doc.entries.length >= 500 ? 1 : 0 ), { id: createHash( `sha1` ).update( text ).digest( `hex` ).slice( 0, 16 ), at, kind: `reply`, text } ]
    write( big.path, { ...doc, updated_at: at } )
}
const move_session = change => {
    const state = read( big_session )
    write( big_session, { ...state, ...change, revision: ( state.revision || 0 ) + 1, updated_at: new Date().toISOString() } )
}

for( let run = 0; run < Number( flags.runs ); run++ ) {

    const marker = name => `Bench ${ name } ${ run }-${ Date.now().toString( 36 ) }`
    const context = await browser.createBrowserContext()
    const page = await context.newPage()
    await page.setViewport( { width: 1_280, height: 800 } )

    // A login cookie without going through the slow line
    const login = await fetch( `http://127.0.0.1:${ server.address().port }/api/login`, { method: `POST`, headers: { 'Content-Type': `application/json`, Origin: `http://127.0.0.1:${ server.address().port }` }, body: JSON.stringify( { token: `bench` } ) } )
    const [ name, value ] = login.headers.get( `set-cookie` ).split( `;` )[ 0 ].split( `=` )
    await context.setCookie( { name, value: value, domain: `localhost`, path: `/`, httpOnly: true, sameSite: `Strict` } )

    await measure( `first visit: threads on screen`, async () => {
        await page.goto( origin, { waitUntil: `domcontentloaded`, timeout: 60_000 } )
        await page.waitForSelector( ROWS, { timeout: 60_000 } )
    } )

    const last = marker( `last` )
    add_entry( last )
    await sleep( 2_500 )
    await measure( `open a big thread: last reply`, async () => {
        await go( page, `/t/${ big.id }` )
        await shown( page, last )
    } )

    const news = marker( `news` )
    await measure( `new reply in the open thread`, async () => {
        add_entry( news )
        await shown( page, news )
    } )

    if( big_session ) await measure( `a session changes state`, async () => {
        move_session( { activity: run % 2 ? `idle` : `running` } )
        await sleep( 1_200 )
    } )

    // A working agent: a publish every 3 s, while the person watches
    const quiet = marker( `busy` )
    await measure( `10 s watching a busy agent`, async () => {
        for( let turn = 0; turn < 3; turn++ ) {
            add_entry( `${ quiet } step ${ turn }` )
            if( big_session ) move_session( { preview: `Working on step ${ turn }`, last_activity_at: new Date().toISOString() } )
            await sleep( 3_000 )
        }
        await shown( page, `${ quiet } step 2` )
    } )

    // From Enter to the message in the conversation
    if( big_session ) {
        const said = marker( `said` )
        await page.type( `form textarea`, said )
        await measure( `send a message: in the thread`, async () => {
            await page.keyboard.press( `Enter` )
            await page.waitForFunction( wanted => document.querySelector( `[data-transcript]` ).textContent.includes( wanted ), { timeout: 60_000, polling: 20 }, said )
        } )
    }

    await go( page, `/` )
    await page.waitForSelector( ROWS )
    await sleep( 3_000 )
    await measure( `reload: threads on screen`, async () => {
        await page.reload( { waitUntil: `domcontentloaded`, timeout: 60_000 } )
        await page.waitForSelector( ROWS, { timeout: 60_000 } )
    } )

    const again = marker( `again` )
    add_entry( again )
    await sleep( 2_500 )
    await go( page, `/t/${ big.id }` )
    await shown( page, again )
    await sleep( 4_000 )
    await measure( `reload on a big thread: last reply`, async () => {
        await page.reload( { waitUntil: `domcontentloaded`, timeout: 60_000 } )
        await shown( page, again )
    } )

    await context.close()

}

// ── Report: medians ─────────────────────────────────────────────────

const median = numbers => numbers.sort( ( one, two ) => one - two )[ Math.floor( numbers.length / 2 ) ]
const summary = Object.fromEntries( Object.entries( results ).map( ( [ name, runs ] ) => [ name, Object.fromEntries( [ `ms`, `shown`, `down`, `up` ].map( key => [ key, median( runs.map( run => run[ key ] ) ) ] ) ) ] ) )
if( flags.json ) console.log( JSON.stringify( summary, null, 2 ) )
else {
    const kb = value => `${ ( value / 1_024 ).toFixed( 1 ) } KB`.padStart( 10 )
    console.log( `${ `${ flags.kbps } KB/s, ${ flags.rtt } ms round trip`.padEnd( 40 ) }    time     until shown     total ↓          ↑` )
    for( const [ name, { ms, shown: until, down, up } ] of Object.entries( summary ) ) console.log( `${ name.padEnd( 40 ) }${ `${ ms } ms`.padStart( 9 ) }  ${ kb( until ) }  ${ kb( down ) } ${ kb( up ) }` )
}

clearInterval( heart )
await browser.close()
server.close()
proxy.close()
rmSync( root, { recursive: true, force: true } )
process.exit( 0 )
