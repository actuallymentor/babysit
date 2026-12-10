/**
 * PWA update e2e: a new service worker reaches an open page, which reloads
 * itself at a quiet moment and comes back on the same thread, with the open
 * sheet, typed text, focus and caret intact. Needs `npm run build` first.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { appendFileSync, cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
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
    last_message: `Ready for the next step`,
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
    const page = await browser.newPage()
    const browser_errors = []
    page.on( `pageerror`, error => browser_errors.push( error.message ) )
    await page.setViewport( { height: 900, width: 1280 } )
    await page.goto( origin, { waitUntil: `networkidle2` } )

    // Sign in and wait for the first worker to own the page
    await page.type( `input[name="access-key"]`, `update-secret` )
    await page.click( `button[type="submit"]` )
    await page.waitForSelector( `[data-sidebar]` )
    await page.evaluate( async () => navigator.serviceWorker.ready )
    await page.reload( { waitUntil: `networkidle2` } )
    await page.waitForFunction( () => Boolean( navigator.serviceWorker.controller ) )

    // Half-written state: a composer draft on a thread, then the Labels sheet with a typed label
    await page.goto( `${ origin }/t/update-session`, { waitUntil: `networkidle2` } )
    await page.waitForSelector( COMPOSER )
    await page.type( COMPOSER, `half-written reply` )
    await page.click( `[aria-label="Thread actions"]` )
    if( await page.$( `[role="menu"] [data-group="Organise"]` ) ) await page.click( `[role="menu"] [data-group="Organise"]` )
    await page.waitForSelector( `[role="menu"] [data-item="labels"]` )
    await page.click( `[role="menu"] [data-item="labels"]` )
    await page.waitForSelector( LABEL )

    // Redeploy mid-typing: any byte change to sw.js is a new version
    appendFileSync( join( static_dir, `sw.js` ), `\n// next release\n` )
    await page.evaluate( () => window.old_shell = true )
    await page.evaluate( () => window.dispatchEvent( new Event( `babysit-live-open` ) ) )

    // Steady typing holds the swap off (the new worker installs within this time)
    await page.type( LABEL, `plan the migration`, { delay: 250 } )
    assert.equal( await page.evaluate( async () => Boolean( ( await navigator.serviceWorker.getRegistration() ).waiting ) ), true )
    assert.equal( await page.evaluate( () => window.old_shell ), true )
    await page.$eval( LABEL, field => field.setSelectionRange( 4, 9 ) )

    // The page reloads into the new worker by itself
    await page.waitForFunction( () => !window.old_shell, { polling: 200, timeout: 20_000 } )
    await page.waitForSelector( LABEL, { timeout: 10_000 } )

    // Same route, same sheet, same text, focus and caret
    assert.equal( new URL( page.url() ).pathname, `/t/update-session` )
    await page.waitForFunction( selector => document.querySelector( selector )?.value === `plan the migration`, { timeout: 5_000 }, LABEL )
    await page.waitForFunction( selector => document.activeElement === document.querySelector( selector ), { timeout: 5_000 }, LABEL )
    assert.deepEqual( await page.$eval( LABEL, field => [ field.selectionStart, field.selectionEnd ] ), [ 4, 9 ] )
    assert.equal( await page.$eval( COMPOSER, field => field.value ), `half-written reply` )

    // React state follows the restored value: the sheet sends what is shown
    await page.type( LABEL, `!` )
    assert.equal( await page.$eval( LABEL, field => field.value ), `plan!migration` )

    // The snapshot is single-use: a plain reload starts fresh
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
