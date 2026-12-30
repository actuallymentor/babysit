/**
 * Settings › Subscriptions against the dev fixture server, with real clicks at
 * desktop and phone size: reorder, pause, remove, each agent's sign-in, a
 * pasted token, and what the New thread and restart sheets offer.
 * Every case has its own server and browser context, so they run side by side.
 * Run: `npm run build --prefix web && node web/test/subscriptions.e2e.js` (SHOTS=dir keeps screenshots)
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import puppeteer from 'puppeteer-core'
import { start_fixture_server } from '../dev/fixture-server.js'

const chrome_path = process.env.CHROME_PATH || [ `/usr/bin/google-chrome`, `/usr/bin/chromium` ].find( existsSync )
if( !chrome_path ) throw new Error( `Set CHROME_PATH to run the browser test` )

const browser = await puppeteer.launch( { executablePath: chrome_path, headless: true, args: [ `--no-sandbox` ] } )

const DESKTOP = { width: 1280, height: 900 }
const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }

const row = ( agent, name, more = {} ) => ( { agent, name, default: name === `default`, paused: false, added_at: null, expires_at: null, removable: name !== `default`, ...more } )
const SUBSCRIPTIONS = [
    row( `claude`, `work`, { expires_at: `2027-10-01T12:00:00.000Z` } ), row( `claude`, `personal` ), row( `claude`, `default` ),
    row( `codex`, `default` ), row( `codex`, `main` ),
    row( `antigravity`, `default` ),
]

const wait = ms => new Promise( done => setTimeout( done, ms ) )
const shot = ( page, name ) => process.env.SHOTS && page.screenshot( { path: join( process.env.SHOTS, `${ name }.png` ) } )

// A live update can re-render the menu between the wait and the click (as in app.e2e.js)
const click_menu = async ( page, selector ) => {
    for( let attempt = 0; ; attempt++ ) {
        try {
            await page.waitForSelector( selector, { visible: true } )
            return await page.click( selector )
        } catch ( error ) {
            // A live update re-rendered the menu between the wait and the click: the item is back next frame
            if( attempt >= 2 || !/detached|not clickable|No element found/.test( error.message ) ) throw error
        }
    }
}

/** One case: its own server, signed in as the admin. */
const run_case = async ( name, viewport, run ) => {

    if( process.env.ONLY && !new RegExp( process.env.ONLY ).test( name ) ) return
    const fixture = await start_fixture_server( { static_dir: resolve( import.meta.dirname, `../dist` ) } )
    const context = await browser.createBrowserContext()
    const errors = []
    const started = Date.now()

    try {
        fixture.set_me( { role: `write`, user: { id: `admin`, name: `Admin`, admin: true, grants: null } } )
        fixture.set_fleet( { subscriptions: structuredClone( SUBSCRIPTIONS ), host_kinds: [ ...fixture.state.fleet.host_kinds, `subscription`, `signin` ] } )

        const page = await context.newPage()
        page.setDefaultTimeout( 30_000 )
        page.on( `pageerror`, error => errors.push( error.message ) )
        await page.setViewport( viewport )
        await page.goto( fixture.origin, { waitUntil: `load` } )
        await page.type( `input[name="access-key"]`, `fixture` )
        await page.click( `button[type="submit"]` )
        await page.waitForSelector( `[aria-label="Settings"], [aria-label="Menu"]` )

        const posted = async match => {
            const deadline = Date.now() + 8_000
            while( Date.now() < deadline ) {
                const found = fixture.requests.find( request => request.path === `/api/host` && match( request.body ) )
                if( found ) return found.body
                await wait( 30 )
            }
            throw new Error( `No matching request; saw ${ JSON.stringify( fixture.requests.filter( ( { method } ) => method === `POST` ).map( ( { body } ) => body ) ) }` )
        }
        const click_text = async ( selector, text ) => {
            const handle = await page.waitForFunction( ( css, wanted ) => [ ...document.querySelectorAll( css ) ].find( node => node.textContent.trim() === wanted && !node.disabled ), {}, selector, text )
            await handle.click()
        }
        const order = agent => page.$$eval( `[data-subscription^="${ agent }/"]`, nodes => nodes.map( node => node.dataset.subscription.split( `/` )[ 1 ] ) )
        const until = ( check, ...args ) => page.waitForFunction( check, {}, ...args )
        const until_order = ( agent, names ) => until( ( key, wanted ) => [ ...document.querySelectorAll( `[data-subscription^="${ key }/"]` ) ].map( node => node.dataset.subscription.split( `/` )[ 1 ] ).join() === wanted, agent, names.join() )
        const line_of = id => page.$eval( `[data-subscription="${ id }"] small`, node => node.textContent )
        // The way a person gets there: the gear, then the section
        const open_pane = async () => {
            if( !await page.$( `[aria-label="Settings"]` ) ) await page.click( `[aria-label="Menu"]` )
            await ( await page.waitForSelector( `[aria-label="Settings"]`, { visible: true } ) ).click()
            const section = await page.waitForSelector( `#settings nav button[aria-label*="Subscriptions"]`, { visible: true } )
            await section.click()
            await page.waitForSelector( `[data-subscription]` )
        }

        await run( { fixture, page, posted, click_text, order, until, until_order, line_of, open_pane } )
        assert.deepEqual( errors, [], `page errors` )
        console.log( `✓ ${ name } (${ Date.now() - started } ms)` )
    } catch ( error ) {
        const [ page ] = await context.pages()
        await page?.screenshot( { path: join( process.env.SHOTS || `/tmp`, `failed-${ name.replace( /\W+/g, `-` ) }.png` ) } ).catch( () => {} )
        error.message = `${ name }: ${ error.message }`
        throw error
    } finally {
        await context.close()
        await fixture.close()
    }

}

// ── Cases ───────────────────────────────────────────────────────────

const manage = ( size, viewport ) => run_case( `${ size }: reorder, pause, remove`, viewport, async ( { fixture, page, posted, order, until, until_order, line_of, open_pane, click_text } ) => {

    await open_pane()
    assert.deepEqual( await order( `claude` ), [ `work`, `personal`, `default` ] )
    assert.match( await line_of( `claude/work` ), /^Used first · 38% left · Expires / )
    assert.equal( await line_of( `claude/personal` ), `77% left` )
    assert.equal( await page.$( `[aria-label="Remove This computer"]` ), null, `the computer's own login stays` )
    await shot( page, `${ size }-pane` )

    // Nothing sticks out sideways
    const wide = await page.$eval( `#settings [role="region"]`, node => node.scrollWidth - node.clientWidth )
    assert.ok( wide <= 0, `pane overflows by ${ wide }px` )

    // Down by the arrow, shown at once and kept once the host answers
    await page.click( `[aria-label="Move work down"]` )
    assert.deepEqual( ( await posted( body => body.kind === `subscription` && body.op === `order` ) ).names, [ `personal`, `work`, `default` ] )
    await until_order( `claude`, [ `personal`, `work`, `default` ] )
    assert.match( await line_of( `claude/personal` ), /^Used first/ )

    if( size === `desktop` ) {
        // By dragging the last row onto the first. Headless Chrome fires no dragover for
        // mouse moves: the drag's own events, a frame apart, as a browser sends them
        const fire = ( id, kind ) => page.evaluate( ( key, type ) => {
            document.querySelector( `[data-subscription="${ key }"]` ).dispatchEvent( new DragEvent( type, { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() } ) )
            return new Promise( done => requestAnimationFrame( () => requestAnimationFrame( done ) ) )
        }, id, kind )
        await fire( `claude/default`, `dragstart` )
        // Another agent's row takes nothing
        await fire( `codex/main`, `dragover` )
        await fire( `codex/main`, `drop` )
        await fire( `claude/default`, `dragstart` )
        for( const kind of [ `dragover`, `drop` ] ) await fire( `claude/personal`, kind )
        await fire( `claude/default`, `dragend` )
        await posted( body => body.op === `order` && body.names?.join() === `default,personal,work` )
        await until_order( `claude`, [ `default`, `personal`, `work` ] )
    }

    // Pause: the switch goes off, the next one is used first
    const [ first, second ] = await order( `claude` )
    await ( await page.$( `[data-subscription="claude/${ first }"] label` ) ).click()
    assert.deepEqual( ( ( { op, agent, name } ) => ( { op, agent, name } ) )( await posted( body => body.op === `pause` ) ), { op: `pause`, agent: `claude`, name: first } )
    await until( ( ...ids ) => /^Paused/.test( document.querySelector( `[data-subscription="claude/${ ids[ 0 ] }"] small` ).textContent ) && /^Used first/.test( document.querySelector( `[data-subscription="claude/${ ids[ 1 ] }"] small` ).textContent ), first, second )
    await shot( page, `${ size }-paused` )
    await ( await page.$( `[data-subscription="claude/${ first }"] label` ) ).click()
    await posted( body => body.op === `unpause` && body.name === first )

    // Running Codex threads can't move: it says who uses it and asks the host nothing
    await page.click( `[data-subscription="codex/main"] [aria-label="Remove main"]` )
    // Inside the window and on screen: it covers the toasts on a phone
    await until( () => {
        const alert = document.querySelector( `#settings [role="alert"]` )
        const { top, bottom } = alert?.getBoundingClientRect() || {}
        return /Used by \d+ running threads?: .*Close (it|them) first/.test( alert?.textContent ) && top >= 0 && bottom <= innerHeight
    } )
    assert.equal( await page.$( `[data-confirm]` ), null )
    assert.deepEqual( await order( `codex` ), [ `default`, `main` ] )
    await shot( page, `${ size }-remove-blocked` )

    // Claude's can: the confirm says what happens to them
    const rest = ( await order( `claude` ) ).filter( name => name !== `personal` )
    await page.click( `[data-subscription="claude/personal"] [aria-label="Remove personal"]` )
    await page.waitForSelector( `[data-confirm]` )
    assert.match( await page.$$eval( `dialog[open]`, dialogs => dialogs.at( -1 ).textContent ), /Remove Claude( Code)? personal\?/ )
    await shot( page, `${ size }-remove` )
    await click_text( `dialog button`, `Cancel` )
    assert.equal( ( await order( `claude` ) ).length, rest.length + 1 )
    await page.click( `[data-subscription="claude/personal"] [aria-label="Remove personal"]` )
    await ( await page.waitForSelector( `[data-confirm]` ) ).click()
    await posted( body => body.op === `remove` && body.name === `personal` )
    await until_order( `claude`, rest )

    // A refusal puts the list back
    fixture.state.refuse_subscription = `The host said no`
    await ( await page.$( `[data-subscription="claude/work"] label` ) ).click()
    await until( () => document.querySelector( `[data-subscription="claude/work"] small` ).textContent.startsWith( `Paused` ) )
    await until( () => document.body.textContent.includes( `The host said no` ) && !document.querySelector( `[data-subscription="claude/work"] small` ).textContent.startsWith( `Paused` ) )

} )

const sign_in = ( size, viewport ) => run_case( `${ size }: sign in to Codex, Antigravity and Claude, paste a token`, viewport, async ( { fixture, page, posted, click_text, until, until_order, open_pane } ) => {

    const NAME = `dialog input[placeholder="work"]`
    const open_sheet = async ( agent, name ) => {
        await click_text( `#settings button`, `Add subscription` )
        await page.waitForSelector( NAME )
        if( agent !== `Claude` ) await click_text( `[role="radio"]`, agent )
        await page.type( NAME, name )
    }
    const stored = () => page.evaluate( () => JSON.stringify( [ { ...localStorage }, { ...sessionStorage } ] ) )
    await open_pane()

    // A name the host would refuse never leaves
    await open_sheet( `Codex`, `default` )
    await until( () => document.querySelector( `dialog [role="alert"]` )?.textContent.includes( `own login` ) )
    assert.equal( await page.$eval( `dialog form button[type="submit"]`, button => button.disabled ), true )

    // Codex: link and code, then it finishes by itself
    await page.click( NAME, { count: 3 } )
    await page.type( NAME, `team` )
    await shot( page, `${ size }-add` )
    await click_text( `dialog button`, `Sign in` )
    await page.waitForSelector( `dialog input[aria-label="Code"]` )
    assert.equal( await page.$eval( `dialog input[aria-label="Code"]`, input => input.value ), `ABCD-12345` )
    assert.equal( await page.$eval( `dialog a[target="_blank"]`, link => link.href ), `https://example.com/sign-in` )
    await shot( page, `${ size }-codex` )
    await posted( body => body.kind === `signin` && body.op === `check` )
    // Long enough for the offline cache to be written
    await wait( 2_500 )
    assert.ok( !( await stored() ).includes( `ABCD-12345` ), `the code stays out of the browser's storage` )
    fixture.state.signin.done = true
    await until_order( `codex`, [ `default`, `main`, `team` ] )
    await until( () => !document.querySelector( `dialog input[placeholder="work"], dialog input[aria-label="Code"]` ) )

    // Antigravity: a wrong code goes back to the form, the right one adds it
    await open_sheet( `Antigravity`, `lab` )
    for( const code of [ `bad-code`, `good-code` ] ) {
        await click_text( `dialog button`, `Sign in` )
        const field = await page.waitForFunction( () => [ ...document.querySelectorAll( `dialog label` ) ].find( label => label.textContent.startsWith( `Code from the page` ) )?.querySelector( `input` ) )
        await field.type( code )
        await shot( page, `${ size }-antigravity` )
        await click_text( `dialog button`, `Finish` )
        if( code === `bad-code` ) await until( () => document.querySelector( `dialog [role="alert"]` )?.textContent.includes( `refused` ) )
    }
    await until_order( `antigravity`, [ `default`, `lab` ] )

    // Claude, closed halfway: the host is told, Settings stays open
    await open_sheet( `Claude`, `extra` )
    await click_text( `dialog button`, `Sign in` )
    await page.waitForSelector( `dialog a[target="_blank"]` )
    const { id } = fixture.state.signin
    await page.keyboard.press( `Escape` )
    await posted( body => body.op === `cancel` && body.id === id )
    assert.ok( await page.$( `#settings[open]` ), `Settings stays` )

    // Closed before the link came: cancelled once it does
    fixture.set_host_delay( 1_200 )
    await open_sheet( `Claude`, `extra` )
    await click_text( `dialog button`, `Sign in` )
    await until( () => document.querySelector( `dialog [role="status"]` )?.textContent.includes( `can take a minute` ) )
    await page.keyboard.press( `Escape` )
    await until( () => !document.querySelector( `dialog input[placeholder="work"]` ) )
    await wait( 1_500 )
    await posted( body => body.op === `cancel` && body.id !== id )
    fixture.set_host_delay( 50 )

    // Claude all the way
    await open_sheet( `Claude`, `extra` )
    await click_text( `dialog button`, `Sign in` )
    const field = await page.waitForFunction( () => [ ...document.querySelectorAll( `dialog label` ) ].find( label => label.textContent.startsWith( `Code from the page` ) )?.querySelector( `input` ) )
    await field.type( `good-code` )
    await page.keyboard.press( `Enter` )
    await until_order( `claude`, [ `work`, `personal`, `default`, `extra` ] )

    // Claude by token
    await open_sheet( `Claude`, `pasted` )
    await click_text( `dialog button`, `Paste a token instead` )
    await page.type( `dialog input[type="password"]`, `sk-ant-oat01-fixture` )
    await shot( page, `${ size }-token` )
    await click_text( `dialog button`, `Add` )
    assert.equal( ( await posted( body => body.kind === `login_add` ) ).token, `sk-ant-oat01-fixture` )
    await until_order( `claude`, [ `work`, `personal`, `default`, `extra`, `pasted` ] )
    await wait( 2_500 )
    const kept = await stored()
    assert.ok( ![ `sk-ant-oat01-fixture`, `good-code`, `example.com/sign-in` ].some( secret => kept.includes( secret ) ), `nothing of a sign-in is stored` )

} )

const launches = () => run_case( `desktop: New thread offers unpaused ones in order, restart only for Claude`, DESKTOP, async ( { fixture, page, posted, click_text } ) => {

    const accounts = () => page.$$eval( `dialog [aria-labelledby="account-label"] [role="radio"]`, nodes => nodes.map( node => `${ node.querySelector( `span` ).textContent }${ node.getAttribute( `aria-checked` ) === `true` ? `*` : `` }` ) )
    fixture.set_fleet( { subscriptions: [ row( `claude`, `spare`, { paused: true } ), ...structuredClone( SUBSCRIPTIONS ) ] } )
    await wait( 300 )

    // The top one, though another has more left
    await page.keyboard.press( `c` )
    await page.waitForSelector( `dialog [role="option"]` )
    await page.keyboard.press( `Enter` )
    await ( await page.waitForSelector( `dialog button[aria-controls="launch-advanced"]`, { visible: true } ) ).click()
    await page.waitForSelector( `#launch-advanced [aria-labelledby="account-label"]` )
    assert.deepEqual( await accounts(), [ `work*`, `personal`, `This computer` ] )
    await shot( page, `desktop-new-thread` )

    // An override goes out by its name
    await click_text( `dialog [aria-labelledby="account-label"] [role="radio"] > span`, `This computer` )
    await page.type( `#first-message`, `Hello` )
    await page.keyboard.down( `Control` )
    await page.keyboard.press( `Enter` )
    await page.keyboard.up( `Control` )
    assert.equal( ( await posted( body => body.kind === `launch` ) ).account, `default` )

    // Restart: a Claude thread can move, a Codex one stays where its conversation is
    for( const [ agent, offered ] of [ [ `claude`, true ], [ `codex`, false ] ] ) {
        const { thread_id } = fixture.state.sessions.find( session => session.agent === agent && ![ `sandbox`, `host` ].some( name => session.modifiers.includes( name ) ) )
        await page.goto( `${ fixture.origin }/t/${ thread_id }`, { waitUntil: `load` } )
        await page.waitForSelector( `[aria-label="Timeline"]` )
        await click_menu( page, `[aria-label="Thread actions"]` )
        await click_menu( page, `[role="menu"] [data-group="Session"]` )
        await click_menu( page, `[role="menu"] [data-item="restart"]` )
        await page.waitForSelector( `dialog[open] [aria-label="Switches"]` )
        await page.$eval( `dialog[open] [aria-controls="launch-advanced"]`, button => button.click() )
        await page.waitForSelector( `#launch-advanced` )
        assert.equal( ( await accounts() ).length > 0, offered, agent )
    }

} )

// A colleague, and a host that ranks nothing, keep the paste form
const others = () => run_case( `desktop: hosts without ranking keep Logins`, DESKTOP, async ( { fixture, page } ) => {
    fixture.set_fleet( { subscriptions: undefined } )
    await wait( 300 )
    await page.click( `[aria-label="Settings"]` )
    await ( await page.waitForSelector( `#settings nav button[aria-label="Logins"]` ) ).click()
    await page.waitForSelector( `#settings input[placeholder="sk-ant-oat01-…"]` )
    assert.equal( await page.$( `[data-subscription]` ), null )
} )

try {
    const outcomes = await Promise.allSettled( [ manage( `desktop`, DESKTOP ), manage( `phone`, PHONE ), sign_in( `desktop`, DESKTOP ), sign_in( `phone`, PHONE ), launches(), others() ] )
    const failed = outcomes.filter( ( { status } ) => status === `rejected` )
    failed.forEach( ( { reason } ) => console.error( `✗ ${ reason.stack }` ) )
    if( failed.length ) process.exitCode = 1
} finally {
    await browser.close()
}
