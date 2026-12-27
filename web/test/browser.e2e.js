import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import puppeteer from 'puppeteer-core'
import { create_app } from '../server/app.js'

const chrome_path = process.env.CHROME_PATH || [ `/usr/bin/google-chrome`, `/usr/bin/chromium` ].find( path => {
    try {
        readFileSync( path )
        return true
    } catch {
        return false
    }
} )

if( !chrome_path ) throw new Error( `Set CHROME_PATH to run the browser test` )

const fixture = mkdtempSync( join( tmpdir(), `babysit-web-browser-` ) )
const state_dir = join( fixture, `state` )
const request_dir = join( fixture, `requests` )
const access_file = join( fixture, `access.json` )
const state_file = join( state_dir, `mobile-session.json` )
mkdirSync( state_dir )
mkdirSync( request_dir )
writeFileSync( access_file, JSON.stringify( {
    protocol: 1,
    role: `write`,
    token_sha256: createHash( `sha256` ).update( `mobile-secret` ).digest( `hex` ),
} ) )
writeFileSync( state_file, JSON.stringify( {
    actions: [ `read`, `shelve`, `freeze`, `unfreeze`, `restart`, `force_restart` ],
    activity: `idle`,
    agent: `codex`,
    attachment: `detached`,
    directory: `~/babysit`,
    epoch: `browser-epoch`,
    last_message: `## Ready\n\n- Built the bridge\n- Tested the app\n\n\`npm test\`\n\n\`\`\`js\nconst long_message = "${ `Readable code with horizontal scrolling. `.repeat( 8 ) }"\n\`\`\`\n\n| Screen | Now |\n|---|---:|\n| [Login](https://example.com/login) | **Stays put** |\n\n> Hi **all**, it is live.\n>\n> - [x] Done\n>\n> 3. Third\n>\n> \`\`\`sh\n> npm start\n> \`\`\`\n\n${ `A completed reply stays readable while you prepare the next instruction. `.repeat( 35 ) }\n\n![blocked](https://example.com/private.png)\n\n<script>window.evil = true</script>`,
    modifiers: [ `yolo` ],
    name: `Mobile release`,
    protocol: 1,
    raw_screen: `Planning the change\nRunning tools\nAn earlier reply\nReady`,
    results: [],
    revision: 3,
    session_id: `mobile-session`,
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
    static_dir: resolve( `dist` ),
    trust_proxy: false,
} )

await new Promise( resolve_listen => server.listen( 0, `127.0.0.1`, resolve_listen ) )
const origin = `http://127.0.0.1:${ server.address().port }`
const browser = await puppeteer.launch( { executablePath: chrome_path, headless: true } )

// Mimic the monitor heartbeat, including after slow browser startup. Leave deleted sessions gone.
const refresh_heartbeat = () => {
    if( !existsSync( state_file ) ) return
    const now = new Date()
    utimesSync( state_file, now, now )
}
refresh_heartbeat()
const heartbeat = setInterval( refresh_heartbeat, 1_000 )

// The menu reports "Restarting…" before its POST lands; poll for the queued file
const next_request = async () => {
    const deadline = Date.now() + 5_000
    while( Date.now() < deadline ) {
        const [ filename ] = readdirSync( request_dir ).filter( name => name.endsWith( `.json` ) && !name.startsWith( `host--` ) )
        if( filename ) return filename
        await new Promise( resolve_wait => setTimeout( resolve_wait, 50 ) )
    }
    throw new Error( `No bridge request was queued` )
}

try {
    await browser.defaultBrowserContext().overridePermissions( origin, [ `clipboard-read`, `clipboard-sanitized-write` ] )
    const page = await browser.newPage()
    const browser_errors = []
    page.on( `pageerror`, error => browser_errors.push( error.message ) )
    await page.setViewport( { deviceScaleFactor: 2, height: 844, isMobile: true, width: 390 } )
    await page.goto( origin, { waitUntil: `networkidle2` } )

    // Login: a wrong key stays on the form, the right one opens the app
    await page.type( `input[name="access-key"]`, `incorrect-secret` )
    await page.click( `button[type="submit"]` )
    await page.waitForSelector( `[role="alert"]` )
    await page.$eval( `input[name="access-key"]`, element => element.select() )
    await page.keyboard.press( `Backspace` )
    await page.type( `input[name="access-key"]`, `mobile-secret` )
    await page.click( `button[type="submit"]` )
    await page.waitForSelector( `nav[aria-label="Main"]`, { timeout: 10_000 } ).catch( async error => {
        throw new Error( `${ error.message }: ${ browser_errors.join( `; ` ) } ${ await page.$eval( `body`, element => element.innerText.slice( 0, 400 ) ) }` )
    } )

    // Phone Threads tab lists the real server's sessions, keyed by thread id (old monitors: session id)
    await page.click( `nav[aria-label="Main"] a[aria-label="Threads"]` )
    await page.waitForSelector( `[data-thread="mobile-session"]` )
    assert.match( await page.$eval( `main`, element => element.textContent ), /Mobile release/ )
    // Grouped by repo by default (the header names it); rows carry no launch flags
    assert.match( await page.$eval( `main`, element => element.textContent ), /babysit/ )
    assert.doesNotMatch( await page.$eval( `[data-thread="mobile-session"]`, element => element.textContent ), /yolo/ )

    // A vanished heartbeat drops the thread; it comes back with the state file
    const initial_state = readFileSync( state_file, `utf8` )
    unlinkSync( state_file )
    await page.waitForFunction( () => !document.querySelector( `[data-thread="mobile-session"]` ), { timeout: 10_000 } )
    writeFileSync( state_file, initial_state )
    await page.waitForSelector( `[data-thread="mobile-session"]`, { timeout: 10_000 } )

    // The gear opens Settings full screen on a phone, with a focus trap
    const open_settings = async () => {
        await page.click( `[aria-label="Settings"]` )
        await page.waitForFunction( () => {
            const dialog = document.querySelector( `#settings` )
            return dialog?.open && dialog.getAnimations().every( animation => animation.playState === `finished` )
        } )
    }
    await open_settings()
    const bounds = await page.$eval( `#settings`, element => {
        const { top, bottom, left, right } = element.getBoundingClientRect()
        return { top, bottom, left, right, height: innerHeight, width: innerWidth }
    } )
    assert.deepEqual( [ bounds.top, bounds.bottom, bounds.left, bounds.right ], [ 0, bounds.height, 0, bounds.width ] )
    assert.equal( await page.$eval( `#settings`, element => element.contains( document.activeElement ) ), true )
    await page.keyboard.press( `Escape` )
    await page.waitForFunction( () => !document.querySelector( `#settings` ) )
    assert.equal( await page.$eval( `[aria-label="Settings"]`, element => element === document.activeElement ), true )

    // Reading preferences follow the OS until overridden, then survive reloads
    await page.emulateMediaFeatures( [ { name: `prefers-color-scheme`, value: `dark` } ] )
    const dark_background = await page.$eval( `html`, element => getComputedStyle( element ).backgroundColor )
    await open_settings()
    await page.click( `[aria-label="Theme"] [role="radio"]:nth-child(2)` )
    await page.waitForFunction( background => getComputedStyle( document.documentElement ).backgroundColor !== background, {}, dark_background )
    const light_background = await page.$eval( `html`, element => getComputedStyle( element ).backgroundColor )
    const original_size = await page.$eval( `html`, element => parseFloat( getComputedStyle( element ).fontSize ) )
    await page.click( `[aria-label="Increase text size"]` )
    await page.reload( { waitUntil: `networkidle2` } )
    assert.equal( await page.$eval( `html`, element => getComputedStyle( element ).backgroundColor ), light_background )
    assert.ok( await page.$eval( `html`, element => parseFloat( getComputedStyle( element ).fontSize ) ) > original_size )
    await open_settings()
    await page.click( `[aria-label="Theme"] [role="radio"]:nth-child(1)` )
    await page.click( `[aria-label="Decrease text size"]` )
    await page.click( `[aria-label="Close settings"]` )

    // Thread page: sanitized markdown, copyable code, no page-wide horizontal scroll
    await page.goto( `${ origin }/t/mobile-session`, { waitUntil: `networkidle2` } )
    await page.waitForSelector( `[data-testid="markdown-message"] h2` )
    assert.equal( await page.$eval( `[data-testid="markdown-message"] h2`, element => element.textContent ), `Ready` )
    assert.equal( await page.$( `[data-testid="markdown-message"] img` ), null )
    assert.equal( await page.evaluate( () => window.evil ), undefined )
    assert.equal( await page.evaluate( () => document.documentElement.scrollWidth <= innerWidth ), true )
    await page.click( `[aria-label="Copy code"]` )
    assert.match( await page.evaluate( () => navigator.clipboard.readText() ), /const long_message/ )

    // Tables and quotes copy as Markdown and formatted at once; code in a quote keeps its own button
    const pasted = () => page.evaluate( async () => {
        const [ item ] = await navigator.clipboard.read()
        const read = async type => ( await item.getType( type ) ).text()
        return { text: await read( `text/plain` ), html: await read( `text/html` ) }
    } )
    await page.click( `[aria-label="Copy table"]` )
    await page.waitForSelector( `[data-copyable] .visually-hidden` )
    const table = await pasted()
    assert.equal( table.text, `| Screen | Now |\n|---|---:|\n| [Login](https://example.com/login) | **Stays put** |` )
    assert.match( table.html, /<table border="1".*<a href="https:\/\/example.com\/login">Login<\/a>.*<strong>Stays put<\/strong>/s )
    await page.waitForSelector( `[data-copyable] .visually-hidden`, { hidden: true, timeout: 5_000 } )
    await page.click( `[aria-label="Copy quote"]` )
    await page.waitForSelector( `[data-copyable] .visually-hidden` )
    const quote = await pasted()
    assert.equal( quote.text, `Hi **all**, it is live.\n\n- [x] Done\n\n3. Third\n\n\`\`\`sh\nnpm start\n\`\`\`` )
    assert.match( quote.html, /<strong>all<\/strong>.*npm start/s )
    assert.match( table.html, /<td style="text-align: ?right;?">/ )
    assert.match( quote.html, /<input(?=[^>]*type="checkbox")(?=[^>]*checked)/ )
    assert.match( quote.html, /<ol start="3">/ )
    assert.doesNotMatch( quote.html, /blockquote|class=|button|svg/ )
    assert.equal( await page.$$eval( `[data-testid="markdown-message"] blockquote button`, buttons => buttons.length ), 1 )

    // Old deep links land on the thread
    await page.goto( `${ origin }/sessions/mobile-session`, { waitUntil: `networkidle2` } )
    await page.waitForFunction( () => location.pathname === `/t/mobile-session` )

    // Send: the real server writes one bounded request file with the client's request id
    await page.waitForSelector( `textarea[aria-label="Message"]` )
    await page.type( `textarea[aria-label="Message"]`, `Ship it from mobile` )
    await page.click( `button[type="submit"]` )
    const request_filename = await next_request()
    const request = JSON.parse( readFileSync( join( request_dir, request_filename ), `utf8` ) )
    assert.equal( request.text, `Ship it from mobile`, JSON.stringify( request ) )
    assert.equal( request.session_id, `mobile-session` )
    assert.match( request.request_id, /^[0-9a-f-]{36}$/ )
    unlinkSync( join( request_dir, request_filename ) )
    await page.waitForFunction( () => document.querySelector( `textarea[aria-label="Message"]` ).value === `` )

    // Actions menu: monitor actions go out as action requests
    await page.click( `[aria-label="Thread actions"]` )
    // Session actions sit in a collapsible group
    await page.click( `[role="menu"] [data-group="Session"]` )
    await page.waitForSelector( `[role="menu"] [data-item="freeze"]` )
    await page.click( `[role="menu"] [data-item="freeze"]` )
    const action = JSON.parse( readFileSync( join( request_dir, await next_request() ), `utf8` ) )
    assert.equal( action.action, `freeze` )
    readdirSync( request_dir ).filter( name => name.endsWith( `.json` ) && !name.startsWith( `host--` ) ).forEach( name => unlinkSync( join( request_dir, name ) ) )

    // PWA bootstrap assets
    const manifest = await page.evaluate( async () => fetch( document.querySelector( `link[rel="manifest"]` ).href ).then( response => response.json() ) )
    assert.deepEqual( manifest.icons.map( icon => icon.sizes ), [ `192x192`, `512x512` ] )
    const worker_cache = await page.evaluate( async () => fetch( `/sw.js` ).then( response => response.headers.get( `cache-control` ) ) )
    assert.equal( worker_cache, `no-cache` )
    assert.equal( await page.evaluate( async () => Boolean( await navigator.serviceWorker.ready ) ), true )

    // Update app + log out (phone threads hide the top bar: go home first)
    await page.goto( origin, { waitUntil: `networkidle2` } )
    const open_account = async () => {
        await open_settings()
        await page.click( `nav[aria-label="Settings sections"] ::-p-text(Account)` )
        await page.waitForSelector( `[role="region"][aria-label="Account"]` )
    }
    await open_account()
    await Promise.all( [ page.waitForNavigation( { waitUntil: `networkidle2` } ), page.click( `button[title="Clear the app cache and reload"]` ) ] )
    // The reload keeps what was open: Settings is back on Account
    await page.waitForSelector( `[role="region"][aria-label="Account"]` )
    await page.locator( `::-p-text(Log out)` ).click()
    await page.waitForSelector( `input[name="access-key"]` )
    assert.equal( await page.evaluate( async () => ( await fetch( `/api/sessions` ) ).status ), 401 )
    assert.deepEqual( browser_errors, [] )
} finally {
    clearInterval( heartbeat )
    await browser.close()
    await new Promise( resolve_close => server.close( resolve_close ) )
    rmSync( fixture, { force: true, recursive: true } )
}
