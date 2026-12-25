/**
 * PWA update e2e: a new service worker reaches open pages, which reload
 * themselves at a natural break (hidden, or a route change then quiet) and
 * come back with the open sheet, typed text, focus and caret intact, even
 * under a streaming DOM. A second tab keeps typing through another tab's
 * swap and follows later. Needs `npm run build` first.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { appendFileSync, cpSync, existsSync, mkdtempSync, mkdirSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import puppeteer from 'puppeteer-core'
import { create_app } from '../server/app.js'

const chrome_path = process.env.CHROME_PATH || [ `/usr/bin/google-chrome`, `/usr/bin/chromium` ].find( existsSync )
if( !chrome_path ) throw new Error( `Set CHROME_PATH to run the browser test` )

// ── Fixture: one live session, served from a copy of dist we can "redeploy" ──

const fixture = mkdtempSync( join( tmpdir(), `babysit-web-update-` ) )
const static_dir = join( fixture, `static` )
const state_dir = join( fixture, `state` )
const request_dir = join( fixture, `requests` )
const access_file = join( fixture, `access.json` )
const state_file = join( state_dir, `update-session.json` )
mkdirSync( state_dir )
mkdirSync( request_dir )
cpSync( resolve( `dist` ), static_dir, { recursive: true } )

// Tabs keep running their loaded bundle under a newer worker until a break (pwa.js):
// that is only safe once the page holds every part of the app (later.jsx fetch_rest)
const chunks = readdirSync( join( static_dir, `assets` ) ).filter( name => name.endsWith( `.js` ) )
const holds_every_part = page => page.waitForFunction( names => {
    const fetched = performance.getEntriesByType( `resource` ).map( ( { name } ) => name.split( `/` ).at( -1 ) )
    return names.every( name => fetched.includes( name ) )
}, { polling: 100, timeout: 10_000 }, chunks )

writeFileSync( access_file, JSON.stringify( {
    protocol: 1,
    role: `write`,
    token_sha256: createHash( `sha256` ).update( `update-secret` ).digest( `hex` ),
} ) )
writeFileSync( state_file, JSON.stringify( {
    actions: [ `read` ],
    activity: `idle`,
    agent: `codex`,
    attachment: `detached`,
    directory: `~/babysit`,
    epoch: `update-epoch`,
    last_message: `## Ready\n\n${ `A long reply worth scrolling back through while an update lands. `.repeat( 120 ) }`,
    modifiers: [],
    name: `Update check`,
    protocol: 1,
    raw_screen: `Ready`,
    results: [],
    revision: 1,
    session_id: `update-session`,
    updated_at: new Date().toISOString(),
} ) )

const server = create_app( {
    access_file,
    allow_insecure_http: true,
    heartbeat_ttl_ms: 30_000,
    login_limit: 20,
    login_window_ms: 60_000,
    public_origin: null,
    request_dir,
    request_ttl_ms: 20_000,
    session_ttl_ms: 120_000,
    state_dir,
    static_dir,
    trust_proxy: false,
} )

await new Promise( resolve_listen => server.listen( 0, `127.0.0.1`, resolve_listen ) )
const origin = `http://127.0.0.1:${ server.address().port }`
const browser = await puppeteer.launch( { executablePath: chrome_path, headless: true } )
const heartbeat = setInterval( () => utimesSync( state_file, new Date(), new Date() ), 1_000 )

const COMPOSER = `textarea[aria-label="Message"]`
const LABEL = `input[aria-label="New label"]`

try {
    const browser_errors = []
    const open_page = async () => {
        const page = await browser.newPage()
        page.on( `pageerror`, error => browser_errors.push( error.message ) )
        await page.setViewport( { height: 900, width: 1280 } )
        return page
    }

    // Only the front tab is visible here; set visibility outright to drive each path
    const set_visibility = ( page, state ) => page.evaluate( value => {
        Object.defineProperty( document, `visibilityState`, { configurable: true, get: () => value } )
        document.dispatchEvent( new Event( `visibilitychange` ) )
    }, state )
    const hide = page => set_visibility( page, `hidden` )

    // Redeploy: any byte change to sw.js is a new version; the live-stream reconnect looks for it.
    // The new worker takes over at once (every listed tab hears it); reloads wait for a break.
    let release = 0
    const redeploy = async ( page, ...pages ) => {
        const all = [ page, ...pages ]
        await Promise.all( all.map( tab => tab.evaluate( () => navigator.serviceWorker.addEventListener( `controllerchange`, () => window.taken_over = true ) ) ) )
        appendFileSync( join( static_dir, `sw.js` ), `\n// release ${ ++release }\n` )
        // The first goes through the app's own check (live-stream reconnect); later ones
        // land inside its 30 s gap between checks, so they ask the worker directly
        if( release === 1 ) await page.evaluate( () => window.dispatchEvent( new Event( `babysit-live-open` ) ) )
        else await page.evaluate( () => navigator.serviceWorker.getRegistration().then( registration => registration.update() ) )
        await Promise.all( all.map( tab => tab.waitForFunction( () => window.taken_over || !window.old_shell, { polling: 200, timeout: 10_000 } ) ) )
    }
    const mark_old = page => page.evaluate( () => window.old_shell = true )
    const reloaded = page => page.waitForFunction( () => !window.old_shell, { polling: 200, timeout: 20_000 } )
    const still_old = async page => assert.equal( await page.evaluate( () => window.old_shell ), true )
    // ⋯ → item, opening the Organise group when the menu nests it
    const thread_action = async ( tab, item ) => {
        await tab.click( `[aria-label="Thread actions"]` )
        if( await tab.$( `[role="menu"] [data-group="Organise"]` ) ) await tab.click( `[role="menu"] [data-group="Organise"]` )
        await tab.waitForSelector( `[role="menu"] [data-item="${ item }"]` )
        await tab.click( `[role="menu"] [data-item="${ item }"]` )
    }
    const pause = ms => new Promise( resolve_pause => setTimeout( resolve_pause, ms ) )

    const page = await open_page()
    await page.goto( origin, { waitUntil: `networkidle2` } )

    // Sign in; the first worker claims this very page (no reload), which must still hear later updates
    await page.type( `input[name="access-key"]`, `update-secret` )
    await page.click( `button[type="submit"]` )
    await page.waitForSelector( `[data-sidebar]` )
    await holds_every_part( page )
    await page.waitForFunction( () => Boolean( navigator.serviceWorker.controller ), { polling: 100, timeout: 10_000 } )

    // The restore must hold up under a streaming timeline: churn the DOM every 50 ms from the next load on
    await page.evaluateOnNewDocument( () => setInterval( () => {
        const tick = document.createElement( `i` )
        document.body?.append( tick )
        setTimeout( () => tick.remove(), 40 )
    }, 50 ) )

    // ── 1. Hidden swap keeps route, sheet, text, focus and caret ──

    await page.goto( `${ origin }/t/update-session`, { waitUntil: `networkidle2` } )
    await page.waitForSelector( COMPOSER )
    await page.type( COMPOSER, `half-written reply` )
    await thread_action( page, `labels` )
    await page.waitForSelector( LABEL )
    await page.type( LABEL, `plan the migration` )
    await page.$eval( LABEL, field => field.setSelectionRange( 4, 9 ) )

    // Read back up the transcript (the label sheet stays open over it)
    const THREAD = `[data-transcript]`
    const scrollable = await page.$eval( THREAD, pane => {
        pane.scrollTop = 0
        return pane.scrollHeight - pane.clientHeight
    } )
    assert.ok( scrollable > 200, `the fixture thread must be long enough to scroll (${ scrollable } px)` )

    // A visible page with no natural break (reading, a pause in typing) is never swapped under the person
    await mark_old( page )
    await redeploy( page )
    await pause( 3_000 )
    await still_old( page )

    // Backgrounded: it swaps at once
    await hide( page )
    await reloaded( page )
    await page.waitForSelector( LABEL, { timeout: 10_000 } )
    assert.equal( new URL( page.url() ).pathname, `/t/update-session` )
    await page.waitForFunction( selector => document.querySelector( selector )?.value === `plan the migration`, { timeout: 5_000 }, LABEL )
    await page.waitForFunction( selector => document.activeElement === document.querySelector( selector ), { timeout: 5_000 }, LABEL )
    assert.deepEqual( await page.$eval( LABEL, field => [ field.selectionStart, field.selectionEnd ] ), [ 4, 9 ] )
    assert.equal( await page.$eval( COMPOSER, field => field.value ), `half-written reply` )

    // Still reading where they were, not yanked to the latest reply
    await page.waitForFunction( selector => document.querySelector( selector )?.scrollTop < 50, { polling: 100, timeout: 5_000 }, THREAD )
    await pause( 1_500 )
    assert.ok( await page.$eval( THREAD, pane => pane.scrollTop ) < 50, `the transcript must stay where it was read` )

    // React state follows the restored value: typing edits what is shown
    await page.type( LABEL, `!` )
    assert.equal( await page.$eval( LABEL, field => field.value ), `plan!migration` )
    await page.keyboard.press( `Escape` )
    await page.waitForFunction( selector => !document.querySelector( selector ), {}, LABEL )

    // ── 1b. A half-written note and an open thread dialog (component state) come back too ──

    // A note still being typed (it saves as you type; leaving the field ends the edit)
    const NOTE = `textarea[aria-label="Note to self"]`
    await thread_action( page, `note` )
    await page.waitForSelector( NOTE )
    await page.type( NOTE, `check the flaky test` )
    await mark_old( page )
    await redeploy( page )
    await hide( page )
    await reloaded( page )
    await page.waitForFunction( selector => document.querySelector( selector )?.value === `check the flaky test`, { polling: 100, timeout: 5_000 }, NOTE )
    await set_visibility( page, `visible` )
    await page.bringToFront()

    // An open thread dialog, on the next update
    await thread_action( page, `info` )
    await page.waitForSelector( `dialog[open][aria-label="Thread info"], dialog[open] h2` )
    await mark_old( page )
    await redeploy( page )
    await hide( page )
    await reloaded( page )
    await page.waitForFunction( () => [ ...document.querySelectorAll( `dialog[open]` ) ].some( dialog => dialog.textContent.includes( `Thread info` ) ), { polling: 100, timeout: 5_000 } )
    await set_visibility( page, `visible` )
    await page.bringToFront()
    await page.keyboard.press( `Escape` )
    await page.keyboard.press( `Escape` )

    // ── 2. A second tab types through the first tab's swap, then follows with its text ──

    const other = await open_page()
    await other.goto( `${ origin }/t/update-session`, { waitUntil: `networkidle2` } )
    await other.waitForSelector( COMPOSER )
    await other.$eval( COMPOSER, field => field.select() )
    await other.keyboard.press( `Backspace` )
    await page.bringToFront()
    await page.goto( origin, { waitUntil: `networkidle2` } )
    // Both on screen, like two windows side by side
    await set_visibility( other, `visible` )
    await mark_old( page )
    await mark_old( other )
    await redeploy( page, other )

    // First tab: moving to another page is the break; the reload rides on that navigation
    const typing = other.type( COMPOSER, `typed through the update`, { delay: 200 } )
    typing.catch( () => undefined )
    await page.click( `[data-sidebar] [data-thread="update-session"]` )
    await reloaded( page )
    assert.equal( new URL( page.url() ).pathname, `/t/update-session` )

    // The other tab now runs under the new worker but keeps its old page while typing
    await typing
    await still_old( other )
    assert.equal( await other.$eval( COMPOSER, field => field.value ), `typed through the update` )

    // Once it is backgrounded it follows, text intact
    await hide( other )
    await reloaded( other )
    await other.waitForFunction( selector => document.querySelector( selector )?.value === `typed through the update`, { polling: 100, timeout: 5_000 }, COMPOSER )
    // Its text comes from the per-thread draft; focus still comes back from the snapshot
    await other.waitForFunction( selector => document.activeElement === document.querySelector( selector ), { polling: 100, timeout: 5_000 }, COMPOSER )

    // A restored draft is the person's once they act: Send clears it for good
    const send = await other.evaluateHandle( selector => document.querySelector( selector ).closest( `form` ).querySelector( `button[type="submit"]` ), COMPOSER )
    await other.bringToFront()
    await send.click()
    await pause( 1_500 )
    assert.equal( await other.$eval( COMPOSER, field => field.value ), `` )
    await other.close()

    // The snapshot is single-use: a plain reload starts fresh
    await page.click( `[aria-label="Thread actions"]` )
    await page.keyboard.press( `Escape` )
    await page.reload( { waitUntil: `networkidle2` } )
    await page.waitForSelector( COMPOSER )
    assert.equal( await page.$( LABEL ), null )
    assert.deepEqual( browser_errors, [] )
    console.log( `update e2e: ok` )
} finally {
    clearInterval( heartbeat )
    await browser.close()
    await new Promise( resolve_close => server.close( resolve_close ) )
    rmSync( fixture, { force: true, recursive: true } )
}
