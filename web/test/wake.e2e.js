/**
 * Coming back to the app after a phone lock, through a connection that breaks the ways phones break it:
 * closed, silently dead, or not there yet. Real server, real browser, a TCP proxy in between.
 * Run: `npm run build --prefix web && node web/test/wake.e2e.js` (DIST=<dir> times another build, without failing on slowness;
 * ONLY=<words> runs the scenarios with that in their name; SHOTS=<dir> keeps screenshots)
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import puppeteer from 'puppeteer-core'
import { make_state } from '../dev/bench-state.js'
import { create_app } from '../server/app.js'

const chrome_path = process.env.CHROME_PATH || [ `/usr/bin/google-chrome`, `/usr/bin/chromium`, `/usr/local/bin/chromium` ].find( existsSync )
if( !chrome_path ) throw new Error( `Set CHROME_PATH to run the browser test` )

const SESSION = `20261220-120000-${ `0`.padStart( 12, `0` ) }`
const BEAT_MS = 1_000
const browser = await puppeteer.launch( { executablePath: chrome_path, headless: true, args: [ `--no-sandbox` ] } )
const shot = ( page, name ) => process.env.SHOTS && page.screenshot( { path: join( process.env.SHOTS, `${ name }.png` ) } )
const wait = ms => new Promise( done => setTimeout( done, ms ) )

/** A TCP proxy whose connections can be cut, or go dead without a word. */
const breakable_proxy = async port => {

    const pairs = new Set()
    // `stream`: `refuse` answers 503, `swallow` sends the headers and holds back the rest
    const proxy = { hanging: false, stream: null }
    const server = createServer( client => {
        const upstream = connect( port, `127.0.0.1` )
        const pair = { client, upstream, dead: proxy.hanging }
        pairs.add( pair )
        client.on( `data`, data => {
            if( pair.dead ) return
            if( !proxy.stream || !data.includes( `GET /api/stream` ) ) return upstream.write( data )
            client.write( proxy.stream === `refuse`
                ? `HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\n\r\n`
                : `HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n` )
        } )
        upstream.on( `data`, data => pair.dead || client.write( data ) )
        const end = () => {
            pairs.delete( pair )
            client.destroy()
            upstream.destroy()
        }
        for( const socket of [ client, upstream ] ) socket.on( `error`, end ).on( `close`, end )
    } )
    await new Promise( done => server.listen( 0, `127.0.0.1`, done ) )

    return Object.assign( proxy, {
        port: server.address().port,
        cut: () => pairs.forEach( ( { client, upstream } ) => {
            client.destroy()
            upstream.destroy()
        } ),
        silence: () => pairs.forEach( pair => pair.dead = true ),
        close: () => {
            proxy.cut()
            server.close()
        },
    } )

}

/** One scenario's world: server, breakable connection, signed-in phone page. */
const make_world = async () => {

    const root = mkdtempSync( join( tmpdir(), `babysit-wake-` ) )
    const [ state_dir, request_dir ] = [ `state`, `requests` ].map( name => join( root, name ) )
    const access_file = join( root, `access.json` )
    mkdirSync( state_dir )
    mkdirSync( request_dir )
    make_state( state_dir )
    writeFileSync( access_file, JSON.stringify( { protocol: 1, role: `write`, token_sha256: createHash( `sha256` ).update( `wake-secret` ).digest( `hex` ) } ) )

    const server = create_app( {
        access_file, state_dir, request_dir, static_dir: resolve( process.env.DIST || join( import.meta.dirname, `../dist` ) ),
        allow_insecure_http: true, public_origin: null, trust_proxy: false, stream_heartbeat_ms: BEAT_MS, stream_max_clients: 3,
        heartbeat_ttl_ms: 60_000, login_limit: 100, login_window_ms: 60_000, request_ttl_ms: 20_000, session_ttl_ms: 3_600_000,
    } )
    await new Promise( done => server.listen( 0, `127.0.0.1`, done ) )
    const proxy = await breakable_proxy( server.address().port )

    // The monitor's part: keep the session alive, and change something to look for
    const session_file = join( state_dir, `${ SESSION }.json` )
    const alive = setInterval( () => utimesSync( session_file, new Date(), new Date() ), 1_000 )
    let revision = 1
    let clock_from = 0
    const rename = name => {
        writeFileSync( `${ session_file }.new`, JSON.stringify( { ...JSON.parse( readFileSync( session_file, `utf8` ) ), name, title: name, revision: ++revision } ) )
        renameSync( `${ session_file }.new`, session_file )
    }

    // The agent says something in the open conversation
    const say = text => {
        const thread_file = join( state_dir, `threads`, `${ SESSION }.json` )
        const thread = JSON.parse( readFileSync( thread_file, `utf8` ) )
        const last = thread.entries.at( -1 )
        thread.entries.push( { ...last, id: `said-${ text }`, kind: `reply`, text, at: new Date().toISOString(), turn_id: `turn-${ text }` } )
        writeFileSync( `${ thread_file }.new`, JSON.stringify( thread ) )
        renameSync( `${ thread_file }.new`, thread_file )
    }

    const context = await browser.createBrowserContext()
    const page = await context.newPage()
    const errors = []
    page.on( `pageerror`, error => errors.push( error.message ) )
    await page.setViewport( { width: 390, height: 844, isMobile: true, hasTouch: true } )
    await page.goto( `http://localhost:${ proxy.port }/`, { waitUntil: `domcontentloaded` } )
    await page.waitForSelector( `input[name="access-key"]` )
    await page.type( `input[name="access-key"]`, `wake-secret` )
    await page.click( `button[type="submit"]` )
    await page.waitForSelector( `[data-thread="${ SESSION }"]` )
    // Settled: the stream runs, nothing is on its way
    await wait( 2_500 )

    // Every text the bar shows, with its time
    await page.evaluate( () => {
        window.bar = []
        const look = () => {
            const [ text = `` ] = document.body.innerText.match( /(Offline|Reconnecting)[^\n]*/ ) || []
            if( text !== ( window.bar.at( -1 )?.text ?? `` ) ) window.bar.push( { text, at: Date.now() } )
        }
        new MutationObserver( look ).observe( document.body, { childList: true, subtree: true, characterData: true } )
    } )

    const cdp = await page.createCDPSession()
    const set_visibility = value => page.evaluate( value => {
        Object.defineProperty( document, `visibilityState`, { configurable: true, get: () => value } )
        document.dispatchEvent( new Event( `visibilitychange` ) )
    }, value )

    return {
        page, proxy, rename, say, errors, server,
        bar: () => page.evaluate( () => window.bar ),
        // A locked phone runs nothing at all
        lock: async ( ms, { just_before = () => {} } = {} ) => {
            await set_visibility( `hidden` )
            await just_before()
            await cdp.send( `Page.setWebLifecycleState`, { state: `frozen` } )
            await wait( ms )
        },
        unlock: async () => {
            clock_from = Date.now()
            await cdp.send( `Page.setWebLifecycleState`, { state: `active` } )
            await set_visibility( `visible` )
        },
        /** How long until the new name is on screen. */
        shows: async ( name, limit ) => {
            const started = clock_from || Date.now()
            clock_from = 0
            await page.waitForFunction( name => document.body.innerText.includes( name ), { polling: 20, timeout: 25_000 }, name )
            const ms = Date.now() - started
            console.log( `  ${ name }: ${ ms } ms` )
            if( !process.env.DIST ) assert.ok( ms < limit, `${ name } took ${ ms } ms of at most ${ limit }` )
        },
        close: async () => {
            clearInterval( alive )
            await context.close()
            proxy.close()
            server.close()
            server.closeAllConnections()
            rmSync( root, { recursive: true, force: true } )
        },
    }

}

const scenarios = {

    'connections closed while locked': async ( { proxy, rename, lock, unlock, shows, bar } ) => {
        await lock( 7_000 )
        proxy.cut()
        rename( `closed-while-locked` )
        await unlock()
        await shows( `closed-while-locked`, 1_500 )
        if( !process.env.DIST ) assert.deepEqual( await bar(), [], `back this quickly, nothing says Offline` )
        // The stream is live again, not just one refresh
        rename( `and-live-again` )
        await shows( `and-live-again`, 2_500 )
    },

    'connections silently dead after a lock': async ( { proxy, rename, lock, unlock, shows } ) => {
        await lock( 7_000 )
        proxy.silence()
        rename( `dead-after-lock` )
        await unlock()
        await shows( `dead-after-lock`, 1_500 )
        rename( `dead-then-live` )
        await shows( `dead-then-live`, 2_500 )
    },

    'network not ready at unlock': async ( { proxy, rename, lock, unlock, shows } ) => {
        await lock( 7_000 )
        proxy.silence()
        proxy.hanging = true
        rename( `late-network` )
        await unlock()
        // What was opened in this second stays dead for good
        await wait( 1_000 )
        proxy.hanging = false
        await shows( `late-network`, 5_000 )
        rename( `late-then-live` )
        await shows( `late-then-live`, 2_500 )
    },

    'connection lost in the pocket, just before the freeze': async ( { proxy, rename, lock, unlock, shows, bar } ) => {
        await lock( 8_000, { just_before: async () => {
            proxy.hanging = true
            proxy.cut()
            await wait( 500 )
        } } )
        proxy.hanging = false
        rename( `lost-in-pocket` )
        await unlock()
        await shows( `lost-in-pocket`, 1_500 )
        await wait( 1_500 )
        if( !process.env.DIST ) assert.deepEqual( await bar(), [], `the time in the pocket doesn't count` )
    },

    'open conversation, network late at unlock': async ( { page, proxy, say, lock, unlock, shows } ) => {
        await page.goto( new URL( `/t/${ SESSION }`, page.url() ).href, { waitUntil: `domcontentloaded` } )
        await wait( 2_500 )
        say( `spoken-before` )
        await shows( `spoken-before`, 3_000 )
        await lock( 6_000 )
        proxy.silence()
        proxy.hanging = true
        say( `spoken-while-locked` )
        await unlock()
        await wait( 3_500 )
        proxy.hanging = false
        await shows( `spoken-while-locked`, 8_000 )
    },

    'connection dies without a word while reading': async ( { proxy, rename, shows } ) => {
        proxy.silence()
        rename( `died-while-reading` )
        await shows( `died-while-reading`, 10_000 )
    },

    'says Reconnecting first, Offline later, and recovers': async ( { page, proxy, rename, shows, bar } ) => {
        proxy.hanging = true
        proxy.cut()
        await page.waitForFunction( () => window.bar.length, { timeout: 15_000 } )
        await shot( page, `reconnecting` )
        await page.waitForFunction( () => window.bar.some( ( { text } ) => text.startsWith( `Offline` ) ), { timeout: 15_000 } )
        await shot( page, `offline` )
        const texts = ( await bar() ).map( ( { text } ) => text ).filter( Boolean )
        if( !process.env.DIST ) assert.match( texts[ 0 ], /^Reconnecting/ )
        proxy.hanging = false
        proxy.cut()
        rename( `back-online` )
        await shows( `back-online`, 8_000 )
        await page.waitForFunction( () => !/Offline|Reconnecting/.test( document.body.innerText ), { timeout: 5_000 } )
    },

    'polls quietly when the stream is refused': async ( { proxy, rename, shows, bar } ) => {
        proxy.stream = `refuse`
        proxy.cut()
        rename( `refused-stream` )
        await shows( `refused-stream`, 4_000 )
        const said = ( await bar() ).length
        await wait( 10_000 )
        rename( `still-polling` )
        await shows( `still-polling`, 4_000 )
        if( !process.env.DIST ) assert.equal( ( await bar() ).length, said, `no flicker while polling works` )
    },

    'polls when a proxy holds the stream back': async ( { proxy, rename, shows } ) => {
        proxy.stream = `swallow`
        proxy.cut()
        rename( `swallowed-stream` )
        await shows( `swallowed-stream`, 5_000 )
        rename( `polling-on` )
        await shows( `polling-on`, 4_000 )
    },

    'locking again and again leaves no streams behind': async ( { proxy, rename, lock, unlock, shows } ) => {
        // More often than the server allows streams at once
        for( const round of [ 1, 2, 3, 4 ] ) {
            await lock( 6_000 )
            proxy.silence()
            rename( `round-${ round }` )
            await unlock()
            await shows( `round-${ round }`, 1_500 )
        }
    },

}

const outcomes = await Promise.all( Object.entries( scenarios ).filter( ( [ name ] ) => name.includes( process.env.ONLY || `` ) ).map( async ( [ name, run ] ) => {
    const world = await make_world()
    const error = await Promise.race( [
        run( world ).then( () => assert.deepEqual( world.errors, [] ) ),
        wait( 55_000 ).then( () => Promise.reject( new Error( `Took over 55 seconds` ) ) ),
    ] ).then( () => null, failure => failure )
    console.log( `${ error ? `✖` : `✔` } ${ name }${ error ? `\n${ error.stack }` : `` }` )
    await world.close().catch( () => {} )
    return !error
} ) )
browser.process()?.kill( `SIGKILL` )
process.exit( outcomes.every( Boolean ) ? 0 : 1 )
