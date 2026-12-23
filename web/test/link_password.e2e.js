/*
 * Public links behind a password, in a real browser against the real companion:
 * what cookies and headers Chrome sends is the part the HTTP tests can only assume.
 * `localhost` is another site than `127.0.0.1`, so it plays the chat a link is clicked in.
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import puppeteer from 'puppeteer-core'
import { create_app } from '../server/app.js'
import { make_lock } from '../server/link_lock.js'

const chrome_path = process.env.CHROME_PATH || [ `/usr/bin/google-chrome`, `/usr/bin/chromium`, `/usr/local/bin/chromium` ].find( existsSync )
if( !chrome_path ) throw new Error( `Set CHROME_PATH to run the browser test` )

const LINK = `a`.repeat( 32 )
const PASSWORD = `maple-river-stone-42`
const SITE = {
    'index.html': `<link rel="stylesheet" href="style.css"><h1>One</h1><p></p><a href="sub/two.html">two</a><script>fetch( 'part.html' ).then( reply => reply.text() ).then( text => document.querySelector( 'p' ).textContent = text )</script>`,
    'part.html': `partial`,
    'style.css': `h1 { color: rgb(1, 2, 3) }`,
    'sub/two.html': `<h1>Two</h1>`,
}

// ── A companion with one locked link ────────────────────────────────

const root = mkdtempSync( join( tmpdir(), `babysit-link-password-` ) )
const state_dir = join( root, `state` )
const request_dir = join( root, `requests` )
const access_file = join( root, `access.json` )
mkdirSync( request_dir )
const write = ( path, content ) => {
    mkdirSync( dirname( path ), { recursive: true } )
    writeFileSync( path, content )
}

const publish = async password => write( join( state_dir, `host`, `locked_links.json` ), JSON.stringify( { protocol: 1, kind: `locked_links`, links: [ {
    public_id: LINK, artifact_id: LINK, thread_id: `t`, title: `Secret title`, kind: `page`, entry: `index.html`, bytes: 1, version: `0`.repeat( 64 ),
    files: Object.keys( SITE ).map( path => ( { path, size: SITE[ path ].length } ) ),
    created_at: new Date().toISOString(), expires_at: new Date( Date.now() + 86_400_000 ).toISOString(), lock: await make_lock( password ),
} ] } ) )

for( const [ path, content ] of Object.entries( SITE ) ) write( join( state_dir, `public`, LINK, path ), content )
write( join( state_dir, `host`, `artifacts.json` ), JSON.stringify( { protocol: 1, kind: `artifacts`, artifacts: [], public: [] } ) )
write( access_file, JSON.stringify( { protocol: 1, role: `write`, token_sha256: createHash( `sha256` ).update( `key` ).digest( `hex` ) } ) )
await publish( PASSWORD )

const listen = server => new Promise( done => server.listen( 0, `127.0.0.1`, () => done( server.address().port ) ) )
const app = create_app( {
    access_file, allow_insecure_http: true, heartbeat_ttl_ms: 30_000, login_limit: 20, login_window_ms: 60_000, public_origin: null,
    request_dir, request_ttl_ms: 20_000, session_ttl_ms: 120_000, state_dir, static_dir: resolve( `dist` ), trust_proxy: false,
} )
const origin = `http://127.0.0.1:${ await listen( app ) }`
const link = `${ origin }/p/${ LINK }/`
const chat = createServer( ( _, response ) => response.writeHead( 200, { 'Content-Type': `text/html` } ).end( `<a href="${ link }">go</a>` ) )
const chat_url = `http://localhost:${ await listen( chat ) }/`

const browser = await puppeteer.launch( { executablePath: chrome_path, headless: true } )
const heading = async ( page, text ) => page.waitForFunction( wanted => document.querySelector( `h1` )?.textContent === wanted, {}, text )
const inner = async page => ( await ( await page.waitForSelector( `iframe` ) ).contentFrame() )

try {

    // A visitor from a chat: a page that gives nothing away, a wrong try, then the site
    const visitor = await ( await browser.createBrowserContext() ).newPage()
    const enter = async password => {
        await visitor.type( `#password`, password )
        await visitor.keyboard.press( `Enter` )
    }
    await visitor.goto( chat_url )
    await visitor.click( `a` )
    await visitor.waitForSelector( `#password` )
    assert.doesNotMatch( await visitor.content(), /Secret title/ )
    await enter( `not the password` )
    await visitor.waitForSelector( `[role="alert"]` )
    await enter( PASSWORD )
    const frame = await inner( visitor )
    assert.equal( visitor.url(), link )

    // The sandboxed site loads its style and data, and links to its next page
    await frame.waitForFunction( () => document.querySelector( `p` )?.textContent === `partial` )
    assert.equal( await frame.$eval( `h1`, node => getComputedStyle( node ).color ), `rgb(1, 2, 3)` )
    await frame.click( `a` )
    await heading( await inner( visitor ), `Two` )
    const copied = visitor.frames()[ 1 ].url()

    // An address copied out of the frame asks someone else for the password
    const stranger = await ( await browser.createBrowserContext() ).newPage()
    await stranger.goto( copied )
    await stranger.waitForSelector( `#password` )

    // Logged in, clicking the same link in a chat: straight in, on the clean address
    const member = await ( await browser.createBrowserContext() ).newPage()
    await member.goto( origin )
    await member.waitForSelector( `input[name="access-key"]` )
    await member.type( `input[name="access-key"]`, `key` )
    await member.keyboard.press( `Enter` )
    await member.waitForFunction( () => !document.querySelector( `input[name="access-key"]` ) )
    await member.goto( chat_url )
    await member.click( `a` )
    await heading( await inner( member ), `One` )
    assert.equal( member.url(), link )

    // …and from page to page when opened raw, where links leave a sandbox
    await member.goto( `${ link }raw/index.html` )
    await member.click( `a` )
    await heading( member, `Two` )

    // A new password locks the visitor out; the old one is worthless
    await publish( `another-password-1` )
    await visitor.reload()
    await visitor.waitForSelector( `#password` )
    await enter( PASSWORD )
    await visitor.waitForSelector( `[role="alert"]` )
    await enter( `another-password-1` )
    await inner( visitor )

    console.log( `PASS: password page, sandboxed site, logged-in click-through, raw pages, new password` )

} finally {
    await browser.close()
    await Promise.all( [ app, chat ].map( server => new Promise( done => {
        server.close( done )
        server.closeAllConnections()
    } ) ) )
    rmSync( root, { recursive: true, force: true } )
}
