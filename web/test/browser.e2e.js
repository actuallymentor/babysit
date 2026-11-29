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
    last_message: `## Ready\n\n- Built the bridge\n- Tested the app\n\n\`npm test\`\n\n\`\`\`js\nconst long_message = "${ `Readable code with horizontal scrolling. `.repeat( 8 ) }"\n\`\`\`\n\n${ `A completed reply stays readable while you prepare the next instruction. `.repeat( 35 ) }\n\n![blocked](https://example.com/private.png)\n\n<script>window.evil = true</script>`,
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
        const [ filename ] = readdirSync( request_dir ).filter( name => name.endsWith( `.json` ) )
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

    await page.goto( origin, { waitUntil: `networkidle0` } )

    await page.type( `input[name="access-key"]`, `incorrect-secret` )
    await page.click( `button[type="submit"]` )
    await page.waitForSelector( `[role="alert"]` )
    assert.equal( await page.$( `a[href="/sessions/mobile-session"]` ), null )
    await page.click( `input[name="access-key"]` )
    await page.keyboard.down( `Control` )
    await page.keyboard.press( `KeyA` )
    await page.keyboard.up( `Control` )
    await page.keyboard.press( `Backspace` )
    await page.type( `input[name="access-key"]`, `mobile-secret` )
    await Promise.all( [ page.waitForSelector( `a[href="/sessions/mobile-session"]` ), page.click( `button[type="submit"]` ) ] )
    assert.match( await page.$eval( `main`, element => element.textContent ), /Mobile release/ )
    assert.match( await page.$eval( `main`, element => element.textContent ), /yolo/ )
    assert.match( await page.$eval( `main`, element => element.textContent ), /1 live session/ )

    const initial_state = readFileSync( state_file, `utf8` )
    unlinkSync( state_file )
    await page.waitForFunction( () => document.querySelector( `main` ).textContent.includes( `No live sessions.` ) )
    assert.match( await page.$eval( `main`, element => element.textContent ), /0 live sessions/ )
    writeFileSync( state_file, initial_state )
    await page.waitForSelector( `a[href="/sessions/mobile-session"]` )
    assert.match( await page.$eval( `main`, element => element.textContent ), /1 live session/ )

    // The hamburger opens a full-height side drawer, independent of header/content geometry.
    const open_menu = async () => {
        await page.click( `[aria-label="App menu"]` )
        await page.waitForFunction( () => {
            const drawer = document.querySelector( `#app-menu` )
            return drawer.open && drawer.getAnimations().every( animation => animation.playState === `finished` )
        } )
    }
    const assert_drawer_fits = async () => {
        const bounds = await page.$eval( `#app-menu`, element => {
            const { top, bottom, right, width } = element.getBoundingClientRect()
            return { top, bottom, right, width, viewport_height: innerHeight, viewport_width: innerWidth }
        } )
        assert.equal( bounds.top, 0 )
        assert.equal( bounds.bottom, bounds.viewport_height )
        assert.equal( bounds.right, bounds.viewport_width )
        assert.ok( bounds.width <= bounds.viewport_width )
    }
    await open_menu()
    await assert_drawer_fits()
    assert.equal( await page.$eval( `#app-menu`, element => element.contains( document.activeElement ) ), true )
    assert.equal( await page.$eval( `body`, element => element.style.overflow ), `hidden` )
    await page.keyboard.press( `Tab` )
    assert.equal( await page.$eval( `[aria-label="Theme"]`, element => element === document.activeElement ), true )
    await page.keyboard.down( `Shift` )
    await page.keyboard.press( `Tab` )
    await page.keyboard.up( `Shift` )
    assert.equal( await page.$eval( `[aria-label="Close menu"]`, element => element === document.activeElement ), true )
    // Native dialog may cycle through browser chrome, but never the underlying app.
    for( let step = 0; step < 12; step++ ) {
        await page.keyboard.press( `Tab` )
        assert.equal( await page.$eval( `#app-menu`, element => document.activeElement === document.body || element.contains( document.activeElement ) ), true )
    }
    await page.keyboard.press( `Escape` )
    await page.waitForFunction( () => !document.querySelector( `#app-menu` ).open )
    assert.equal( await page.$eval( `[aria-label="App menu"]`, element => element === document.activeElement ), true )
    assert.equal( await page.$eval( `body`, element => element.style.overflow ), `` )

    await open_menu()
    await page.mouse.click( 5, 400 )
    await page.waitForFunction( () => !document.querySelector( `#app-menu` ).open )
    // Switching mobile emulation reloads the page; wait for async authentication
    // to restore the app before interacting or reading its theme.
    await page.setViewport( { height: 900, width: 1440 } )
    await page.waitForSelector( `[aria-label="App menu"]`, { visible: true } )
    await open_menu()
    await assert_drawer_fits()
    await page.click( `[aria-label="Close menu"]` )
    await page.emulateMediaFeatures( [ { name: `prefers-reduced-motion`, value: `reduce` } ] )
    await open_menu()
    assert.equal( await page.$eval( `#app-menu`, element => getComputedStyle( element ).animationName ), `none` )
    await page.click( `[aria-label="Close menu"]` )
    await page.setViewport( { deviceScaleFactor: 2, height: 844, isMobile: true, width: 390 } )
    await page.waitForSelector( `[aria-label="App menu"]`, { visible: true } )

    // Reading preferences follow the OS until explicitly overridden, then survive reloads.
    await page.emulateMediaFeatures( [ { name: `prefers-color-scheme`, value: `dark` } ] )
    const dark_background = await page.$eval( `html`, element => getComputedStyle( element ).backgroundColor )
    await open_menu()
    await page.select( `[aria-label="Theme"]`, `light` )
    await page.waitForFunction( background => getComputedStyle( document.documentElement ).backgroundColor !== background, {}, dark_background )
    const light_background = await page.$eval( `html`, element => getComputedStyle( element ).backgroundColor )
    const original_size = await page.$eval( `html`, element => parseFloat( getComputedStyle( element ).fontSize ) )
    await page.click( `[aria-label="Increase text size"]` )
    assert.ok( await page.$eval( `html`, element => parseFloat( getComputedStyle( element ).fontSize ) ) > original_size )
    await page.reload( { waitUntil: `networkidle0` } )
    assert.equal( await page.$eval( `html`, element => getComputedStyle( element ).backgroundColor ), light_background )
    assert.ok( await page.$eval( `html`, element => parseFloat( getComputedStyle( element ).fontSize ) ) > original_size )
    await open_menu()
    await page.select( `[aria-label="Theme"]`, `dark` )
    await page.waitForFunction( background => getComputedStyle( document.documentElement ).backgroundColor === background, {}, dark_background )
    if( process.env.AUDIT_SCREENSHOTS ) await page.screenshot( { path: `/tmp/babysit-ui-dark.png`, fullPage: false } )
    await page.select( `[aria-label="Theme"]`, `system` )
    await page.emulateMediaFeatures( [ { name: `prefers-color-scheme`, value: `light` } ] )
    await page.waitForFunction( background => getComputedStyle( document.documentElement ).backgroundColor === background, {}, light_background )
    await page.click( `[aria-label="Decrease text size"]` )
    await page.click( `[aria-label="Close menu"]` )

    // Sessions tree under a repository banner; phone rows stay one line, usage waits for the session page
    assert.equal( await page.$eval( `main h2`, element => element.textContent.includes( `~/babysit` ) ), true )
    assert.ok( await page.$eval( `a[href="/sessions/mobile-session"]`, element => element.offsetHeight ) <= 48, `Phone rows stay condensed` )
    assert.equal( await page.$eval( `a[href="/sessions/mobile-session"]`, element => element.innerText.includes( `CPU` ) || element.innerText.includes( `pending` ) ), false )

    // Watch parity: newest opened first, an idle list below, task titles, a … menu per row
    const extra_state = ( session_id, fields ) => {
        const path = join( state_dir, `${ session_id }.json` )
        writeFileSync( path, JSON.stringify( { ...JSON.parse( readFileSync( state_file, `utf8` ) ), session_id, epoch: `${ session_id }-epoch`, ...fields } ) )
        return path
    }
    const now_s = Math.floor( Date.now() / 1_000 )
    const newer_path = extra_state( `newer-session`, { name: `Newer work`, activity: `running`, last_opened: now_s - 60, title: `Fix the parser` } )
    const parked_path = extra_state( `parked-session`, { name: `Parked work`, activity: `idle`, last_opened: now_s - 7_200, parked: true, unread: true } )
    await page.waitForSelector( `a[href="/sessions/parked-session"]` )

    const links = await page.$$eval( `main a[href^="/sessions/"]`, elements => elements.map( element => element.getAttribute( `href` ) ) )
    assert.deepEqual( links, [ `/sessions/newer-session`, `/sessions/mobile-session`, `/sessions/parked-session` ], `Newest opened first, idle list last` )
    assert.equal( await page.$eval( `#idle-heading`, element => element.textContent ), `Idle` )
    assert.match( await page.$eval( `a[href="/sessions/parked-session"]`, element => element.textContent ), /unread/ )

    assert.equal( ( await page.$eval( `main`, element => element.textContent ) ).includes( `Fix the parser` ), false )
    await page.click( `button[aria-pressed]` )
    await page.waitForFunction( () => document.querySelector( `main` ).textContent.includes( `Fix the parser` ) )
    await page.click( `button[aria-pressed]` )

    // Running: restart asks twice, then queues a host request; the host's answer surfaces
    await page.click( `[aria-label="Actions for Newer work"]` )
    await page.waitForSelector( `[role="menu"]` )
    const entries = await page.$$eval( `[role="menuitem"]`, elements => elements.map( element => element.textContent ) )
    assert.deepEqual( entries, [ `Open`, `Freeze`, `Restart` ] )
    await page.keyboard.press( `ArrowDown` )
    await page.keyboard.press( `ArrowDown` )
    await page.keyboard.press( `Enter` )
    await page.waitForFunction( () => document.querySelector( `[role="menu"]` )?.textContent.includes( `Restart anyway` ) )
    assert.equal( readdirSync( request_dir ).length, 0, `First press only arms the restart` )
    await page.keyboard.press( `Enter` )
    await page.waitForFunction( () => document.querySelector( `main` ).textContent.includes( `Restarting Newer work` ) )
    await page.waitForFunction( () => !document.querySelector( `[role="menu"]` ) )
    const restart_file = await next_request()
    const restart = JSON.parse( readFileSync( join( request_dir, restart_file ), `utf8` ) )
    assert.deepEqual( [ restart.kind, restart.action, restart.session_id ], [ `action`, `force_restart`, `newer-session` ], `Confirmed restart may cut off the turn` )
    unlinkSync( join( request_dir, restart_file ) )
    const newer = JSON.parse( readFileSync( newer_path, `utf8` ) )
    writeFileSync( newer_path, JSON.stringify( { ...newer, results: [ { request_id: restart.request_id, status: `failed`, message: `Session is locked`, completed_at: new Date().toISOString() } ] } ) )
    await page.waitForFunction( () => document.querySelector( `[role="alert"]` )?.textContent.includes( `Newer work: Session is locked` ) )

    // Idle-list rows keep their menu: mark read is offered only while unread
    await page.click( `[aria-label="Actions for Parked work"]` )
    const parked_entries = await page.$$eval( `[role="menuitem"]`, elements => elements.map( element => element.textContent ) )
    assert.deepEqual( parked_entries, [ `Open`, `Mark read`, `Freeze`, `Restart` ] )
    await page.keyboard.press( `Escape` )
    await page.waitForFunction( () => !document.querySelector( `[role="menu"]` ) )
    assert.equal( await page.evaluate( () => document.activeElement.getAttribute( `aria-label` ) ), `Actions for Parked work`, `Escape returns focus` )

    // Idle and listed: move to the idle list queues the exact request the host validates
    await page.click( `[aria-label="Actions for Mobile release"]` )
    await page.waitForSelector( `[role="menu"]` )
    assert.deepEqual( await page.$$eval( `[role="menuitem"]`, elements => elements.map( element => element.textContent ) ), [ `Open`, `Move to idle list`, `Freeze`, `Restart` ] )
    await page.$$eval( `[role="menuitem"]`, elements => elements.find( element => element.textContent === `Move to idle list` ).click() )
    await page.waitForFunction( () => document.querySelector( `main` ).textContent.includes( `Moving to the idle list Mobile release` ) )
    const shelve_file = await next_request()
    const shelve = JSON.parse( readFileSync( join( request_dir, shelve_file ), `utf8` ) )
    assert.deepEqual( Object.keys( shelve ).sort(), [ `action`, `epoch`, `kind`, `protocol`, `request_id`, `session_id` ] )
    assert.deepEqual( [ shelve.kind, shelve.action, shelve.session_id ], [ `action`, `shelve`, `mobile-session` ] )
    unlinkSync( join( request_dir, shelve_file ) )

    // A monitor from before web actions publishes no list: only Open, and why
    const legacy_path = extra_state( `legacy-session`, { name: `Legacy work`, actions: undefined, last_opened: now_s - 30 } )
    await page.waitForSelector( `a[href="/sessions/legacy-session"]` )
    await page.click( `[aria-label="Actions for Legacy work"]` )
    await page.waitForSelector( `[role="menu"]` )
    assert.deepEqual( await page.$$eval( `[role="menuitem"]`, elements => elements.map( element => element.textContent ) ), [ `Open` ] )
    assert.match( await page.$eval( `[role="menu"]`, element => element.textContent ), /older babysit/ )
    await page.keyboard.press( `Escape` )
    unlinkSync( legacy_path )
    await page.waitForFunction( () => !document.querySelector( `a[href="/sessions/legacy-session"]` ) )

    // A frozen session offers unfreeze and says so in its pill
    writeFileSync( parked_path, JSON.stringify( { ...JSON.parse( readFileSync( parked_path, `utf8` ) ), status: `frozen` } ) )
    await page.waitForFunction( () => document.querySelector( `a[href="/sessions/parked-session"]` ).textContent.includes( `Frozen` ) )
    await page.click( `[aria-label="Actions for Parked work"]` )
    assert.ok( ( await page.$$eval( `[role="menuitem"]`, elements => elements.map( element => element.textContent ) ) ).includes( `Unfreeze` ) )
    await page.keyboard.press( `Escape` )
    if( process.env.AUDIT_SCREENSHOTS ) await page.screenshot( { path: `/tmp/babysit-ui-watch-parity.png`, fullPage: true } )

    unlinkSync( newer_path )
    unlinkSync( parked_path )
    readdirSync( request_dir ).forEach( file => unlinkSync( join( request_dir, file ) ) )
    await page.waitForFunction( () => !document.querySelector( `a[href="/sessions/parked-session"]` ) )

    await Promise.all( [ page.waitForSelector( `[data-testid="markdown-message"]` ), page.click( `a[href="/sessions/mobile-session"]` ) ] )
    assert.match( await page.$eval( `main`, element => element.textContent ), /Container usage pending/ )
    assert.equal( await page.$eval( `[data-testid="markdown-message"] h2`, element => element.textContent ), `Ready` )
    assert.equal( await page.$$eval( `[data-testid="markdown-message"] li`, elements => elements.length ), 2 )
    assert.equal( await page.$$eval( `[data-testid="markdown-message"] img`, elements => elements.length ), 0 )
    assert.equal( await page.$$eval( `[data-testid="markdown-message"] script`, elements => elements.length ), 0 )
    assert.equal( await page.evaluate( () => window.evil ), undefined )
    assert.doesNotMatch( await page.$eval( `[aria-label="Latest message"]`, element => element.textContent ), /Planning the change|Running tools|An earlier reply/ )

    // Narrow screens, enlarged type, and user spacing overrides must preserve the page width.
    const assert_page_fits = async () => assert.equal( await page.evaluate( () => document.documentElement.scrollWidth <= innerWidth ), true )
    await assert_page_fits()
    await page.setViewport( { height: 900, width: 1440 } )
    await page.waitForSelector( `[data-testid="markdown-message"]` )
    if( process.env.AUDIT_SCREENSHOTS ) await page.screenshot( { path: `/tmp/babysit-ui-desktop.png`, fullPage: false } )
    await assert_page_fits()
    const desktop_font = await page.$eval( `body`, element => parseFloat( getComputedStyle( element ).fontSize ) )
    const prose_width = await page.$eval( `[data-testid="markdown-message"] p`, element => element.getBoundingClientRect().width )
    assert.ok( prose_width < 900, `Desktop prose should have a readable measure` )
    await page.setViewport( { height: 720, isMobile: true, width: 320 } )
    await page.waitForSelector( `[data-testid="markdown-message"]` )
    assert.ok( await page.$eval( `body`, element => parseFloat( getComputedStyle( element ).fontSize ) ) < desktop_font, `Flow text should adapt to viewport width` )
    await open_menu()
    for( let step = 0; step < 5; step++ ) await page.click( `[aria-label="Increase text size"]` )
    await assert_page_fits()
    await assert_drawer_fits()
    const spacing_override = await page.addStyleTag( { content: `* { letter-spacing: 0.12em !important; word-spacing: 0.16em !important; line-height: 1.5 !important; } p { margin-bottom: 2em !important; }` } )
    await assert_page_fits()
    await page.click( `[aria-label="Close menu"]` )
    await assert_page_fits()
    await spacing_override.evaluate( element => element.remove() )
    await open_menu()
    for( let step = 0; step < 5; step++ ) await page.click( `[aria-label="Decrease text size"]` )
    await page.click( `[aria-label="Close menu"]` )
    await page.setViewport( { deviceScaleFactor: 2, height: 844, isMobile: true, width: 390 } )

    await page.waitForSelector( `[data-testid="markdown-message"]` )
    if( process.env.AUDIT_SCREENSHOTS ) await page.screenshot( { path: `/tmp/babysit-ui-mobile.png`, fullPage: false } )
    await page.bringToFront()
    if( process.env.AUDIT_SCREENSHOTS ) {
        await open_menu()
        await page.select( `[aria-label="Theme"]`, `dark` )
        await page.click( `[aria-label="Close menu"]` )
        await page.screenshot( { path: `/tmp/babysit-ui-session-dark.png` } )
        await open_menu()
        await page.select( `[aria-label="Theme"]`, `system` )
        await page.click( `[aria-label="Close menu"]` )
    }
    await page.click( `[aria-label="Copy code"]` )
    await page.waitForFunction( () => /Copied|Copy failed/.test( document.querySelector( `[data-testid="markdown-message"]` ).textContent ) )
    assert.equal( await page.$eval( `[data-testid="markdown-message"] [role="status"]`, element => element.textContent ), `Copied` )
    assert.match( await page.evaluate( () => navigator.clipboard.readText() ), /^const long_message = / )
    await page.evaluate( () => window.scrollTo( 0, 0 ) )
    const reply_button = await page.waitForSelector( `button::-p-text(Reply)` )
    const reply_bounds = await reply_button.boundingBox()
    assert.ok( reply_bounds.y >= 0 && reply_bounds.y + reply_bounds.height <= 844, `Reply stays within the viewport` )
    await reply_button.click()
    assert.equal( await page.$eval( `textarea`, element => document.activeElement === element ), true )
    assert.ok( await page.$eval( `textarea`, element => element.getBoundingClientRect().top >= 0 && element.getBoundingClientRect().bottom <= innerHeight ) )
    assert.ok( await page.evaluate( () => Boolean( document.querySelector( `#reply` ).compareDocumentPosition( document.querySelector( `details` ) ) & Node.DOCUMENT_POSITION_FOLLOWING ) ) )
    assert.doesNotMatch( await page.$eval( `#reply`, element => element.textContent ), /16,384 bytes/ )

    assert.equal( await page.$eval( `details`, element => element.open ), false )
    await page.click( `summary` )
    assert.match( await page.$eval( `details pre`, element => element.innerText ), /Planning the change\nRunning tools\nAn earlier reply/ )
    await page.click( `summary` )

    const completed_state = JSON.parse( readFileSync( state_file, `utf8` ) )
    writeFileSync( state_file, JSON.stringify( { ...completed_state, activity: `waiting` } ) )
    await page.waitForFunction( () => document.body.textContent.includes( `Previous completed reply; agent is waiting for background tasks.` ) )
    assert.match( await page.$eval( `body`, element => element.textContent ), /Waiting/ )
    assert.equal( await page.$eval( `[data-testid="markdown-message"] h2`, element => element.textContent ), `Ready` )
    assert.equal( await page.$eval( `textarea`, element => element.disabled ), false )

    // A running agent warns without pausing the send
    writeFileSync( state_file, JSON.stringify( { ...completed_state, activity: `running` } ) )
    await page.waitForFunction( () => document.body.textContent.includes( `The agent is running` ) )
    await page.type( `textarea[aria-label="Message"]`, `Steer` )
    assert.equal( await page.$eval( `button[type="submit"]`, element => element.disabled ), false )
    assert.match( await page.$eval( `button[type="submit"]`, element => element.textContent ), /Interrupt/ )
    await page.$eval( `textarea[aria-label="Message"]`, element => element.select() )
    await page.keyboard.press( `Backspace` )

    // The legacy `busy` field from older monitors never locks the composer
    writeFileSync( state_file, JSON.stringify( { ...completed_state, activity: `idle`, busy: true, raw_screen: `Working on the next turn` } ) )
    await page.waitForFunction( () => !document.body.textContent.includes( `The agent is running` ) )
    await page.type( `textarea[aria-label="Message"]`, `Draft while the agent works` )
    assert.equal( await page.$eval( `button[type="submit"]`, element => element.disabled ), false )
    assert.match( await page.$eval( `button[type="submit"]`, element => element.textContent ), /Send/ )
    assert.equal( await page.$eval( `[data-testid="markdown-message"] h2`, element => element.textContent ), `Ready` )
    writeFileSync( state_file, JSON.stringify( { ...completed_state, last_message: `` } ) )
    await page.waitForFunction( () => document.body.textContent.includes( `No completed reply captured yet.` ) )
    assert.equal( await page.$( `[data-testid="markdown-message"]` ), null )
    assert.doesNotMatch( await page.$eval( `[aria-label="Latest message"]`, element => element.textContent ), /Planning the change|Running tools|An earlier reply/ )
    assert.equal( await page.$eval( `details`, element => element.open ), false )
    await page.click( `summary` )
    assert.match( await page.$eval( `details pre`, element => element.innerText ), /Planning the change/ )
    await page.click( `summary` )
    writeFileSync( state_file, JSON.stringify( completed_state ) )
    await page.waitForSelector( `[data-testid="markdown-message"]` )

    assert.equal( await page.$eval( `textarea`, element => element.value ), `Draft while the agent works` )
    await page.setOfflineMode( true )
    await page.waitForFunction( () => document.body.textContent.includes( `Connection interrupted` ) )
    assert.equal( await page.$eval( `textarea`, element => element.value ), `Draft while the agent works` )
    assert.equal( await page.$eval( `[data-testid="markdown-message"] h2`, element => element.textContent ), `Ready` )
    assert.equal( await page.$eval( `button[type="submit"]`, element => element.disabled ), true )
    await page.setOfflineMode( false )
    await page.waitForFunction( () => !document.body.textContent.includes( `Connection interrupted` ) && !document.querySelector( `button[type="submit"]` )?.disabled )

    // A connected network can still stall: the request deadline must release polling for recovery.
    await page.emulateNetworkConditions( { download: -1, upload: -1, latency: 15_000 } )
    await page.waitForFunction( () => document.body.textContent.includes( `Connection interrupted` ), { timeout: 20_000 } )
    assert.equal( await page.$eval( `textarea`, element => element.value ), `Draft while the agent works` )
    assert.equal( await page.$eval( `[data-testid="markdown-message"] h2`, element => element.textContent ), `Ready` )
    assert.equal( await page.$eval( `button[type="submit"]`, element => element.disabled ), true )
    await page.emulateNetworkConditions( null )
    await page.waitForFunction( () => !document.body.textContent.includes( `Connection interrupted` ) && !document.querySelector( `button[type="submit"]` )?.disabled )

    await page.click( `textarea` )
    await page.keyboard.down( `Control` )
    await page.keyboard.press( `KeyA` )
    await page.keyboard.up( `Control` )
    await page.keyboard.press( `Backspace` )

    writeFileSync( state_file, JSON.stringify( { ...completed_state, updated_at: new Date().toISOString() } ) )
    await page.type( `textarea[aria-label="Message"]`, `Ship it from mobile` )
    await page.click( `button[type="submit"]` )
    await page.waitForFunction( () => document.querySelector( `[aria-label="Recent sends"]` )?.textContent.includes( `Queued` ) )
    assert.match( await page.$eval( `[aria-label="Recent sends"]`, element => element.textContent ), /Ship it from mobile/ )

    const [ request_filename ] = readdirSync( request_dir )
    const request = JSON.parse( readFileSync( join( request_dir, request_filename ), `utf8` ) )
    assert.equal( request.text, `Ship it from mobile` )
    assert.equal( request.session_id, `mobile-session` )
    unlinkSync( join( request_dir, request_filename ) )
    writeFileSync( state_file, JSON.stringify( {
        ...completed_state,
        results: [ { request_id: request.request_id, status: `accepted` } ],
        updated_at: new Date().toISOString(),
    } ) )
    await page.waitForFunction( () => document.querySelector( `[aria-label="Recent sends"]` )?.textContent.includes( `Delivered to agent` ) )
    assert.match( await page.$eval( `[aria-label="Recent sends"]`, element => element.textContent ), /Ship it from mobile/ )

    await page.goto( `${ origin }/sessions/mobile-session`, { waitUntil: `networkidle0` } )
    assert.equal( await page.$eval( `h1`, element => element.textContent ), `Mobile release` )

    const manifest = await page.evaluate( async () => fetch( document.querySelector( `link[rel="manifest"]` ).href ).then( response => response.json() ) )
    assert.deepEqual( manifest.icons.map( icon => icon.sizes ), [ `192x192`, `512x512` ] )
    assert.equal( await page.$eval( `link[rel="apple-touch-icon"]`, element => new URL( element.href ).pathname ), `/icon-192.png` )
    const icon_type = await page.evaluate( async () => fetch( `/icon-192.png` ).then( response => response.headers.get( `content-type` ) ) )
    assert.equal( icon_type, `image/png` )
    const worker_cache = await page.evaluate( async () => fetch( `/sw.js` ).then( response => response.headers.get( `cache-control` ) ) )
    assert.equal( worker_cache, `no-cache` )
    assert.equal( await page.evaluate( async () => Boolean( await navigator.serviceWorker.ready ) ), true )

    unlinkSync( state_file )
    await page.waitForFunction( () => document.body.textContent.includes( `It may have ended or missed its heartbeat` ) )
    assert.equal( await page.$( `textarea` ), null )
    writeFileSync( state_file, JSON.stringify( { ...completed_state, updated_at: new Date().toISOString() } ) )
    await page.goto( `${ origin }/sessions/mobile-session`, { waitUntil: `networkidle0` } )
    await page.waitForSelector( `textarea` )

    assert.deepEqual( browser_errors, [] )
    await open_menu()
    await Promise.all( [ page.waitForNavigation( { waitUntil: `networkidle0` } ), page.click( `button[title="Clear the app cache and reload"]` ) ] )
    await page.waitForSelector( `textarea` )
    await open_menu()
    await page.locator( `::-p-text(Log out)` ).click()
    await page.waitForSelector( `input[name="access-key"]` )
    assert.equal( await page.$( `textarea` ), null )
    assert.equal( await page.$eval( `body`, element => element.style.overflow ), `` )
    await page.reload( { waitUntil: `networkidle0` } )
    await page.waitForSelector( `input[name="access-key"]` )
    assert.equal( await page.evaluate( async () => ( await fetch( `/api/sessions` ) ).status ), 401 )
    assert.deepEqual( browser_errors, [] )
} finally {
    clearInterval( heartbeat )
    await browser.close()
    await new Promise( resolve_close => server.close( resolve_close ) )
    rmSync( fixture, { force: true, recursive: true } )
}
