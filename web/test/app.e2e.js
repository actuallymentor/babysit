/**
 * Thread app end-to-end against the dev fixture server (no host bridge):
 * triage, thread page, queue, asks, new thread, close confirm, keyboard,
 * capability gating, phone tabs + board, polling fallback.
 * Run: `npm run build --prefix web && node web/test/app.e2e.js`
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import puppeteer from 'puppeteer-core'
import { start_fixture_server } from '../dev/fixture-server.js'
import { opencode_screen } from '../../src/agents/screens/opencode.js'

const chrome_path = process.env.CHROME_PATH || [ `/usr/bin/google-chrome`, `/usr/bin/chromium` ].find( existsSync )
if( !chrome_path ) throw new Error( `Set CHROME_PATH to run the browser test` )

const fixture = await start_fixture_server( { static_dir: resolve( import.meta.dirname, `../dist` ) } )
const browser = await puppeteer.launch( { executablePath: chrome_path, headless: true, args: [ `--no-sandbox` ] } )
const errors = []

// A dead browser leaves the awaited call pending forever: fail instead of hanging
let finished = false
browser.on( `disconnected`, () => {
    if( finished ) return
    console.error( `Chrome exited mid-test (code ${ browser.process()?.exitCode }, signal ${ browser.process()?.signalCode })` )
    process.exit( 1 )
} )

// ── Helpers ─────────────────────────────────────────────────────────

// Phones: the opened thread header's name (the one-line header has it unexpanded)
const FULL_HEADER = `header h1 button[aria-expanded="true"]`

const wait = ms => new Promise( done => setTimeout( done, ms ) )

// The app's command key: ⌘ on Apple, Ctrl elsewhere (OTHER is the one it ignores)
const COMMAND = process.platform === `darwin` ? `Meta` : `Control`
const OTHER = COMMAND === `Meta` ? `Control` : `Meta`

// A file on disk for <input type=file>
const write_temp = ( name, bytes ) => {
    const path = join( mkdtempSync( join( tmpdir(), `babysit-e2e-` ) ), name )
    writeFileSync( path, bytes )
    return path
}

// Layout checks after a sheet opens or lifts: wait for the open dialog's own
// finite animations to end, not a fixed guess. Status pulses loop forever.
const animations_done = page => page.waitForFunction( () => document.querySelector( `dialog[open]` )
    .getAnimations( { subtree: true } )
    .every( animation => animation.playState !== `running` || animation.effect?.getTiming().iterations === Infinity ) )

/** Poll the fixture's recorded POSTs until one matches. */
const posted = async ( match, timeout = 20_000 ) => {
    const deadline = Date.now() + timeout
    while( Date.now() < deadline ) {
        const found = fixture.requests.find( request => request.method === `POST` && match( request ) )
        if( found ) return found
        await wait( 50 )
    }
    throw new Error( `No matching POST; saw ${ fixture.requests.map( request => `${ request.path } ${ JSON.stringify( request.body ) }` ).join( `\n` ) }` )
}

/** Poll a Node-side condition (fixture state) until true; throws with the label on timeout. */
const wait_until = async ( check, label, timeout = 20_000 ) => {
    const deadline = Date.now() + timeout
    while( !check() ) {
        if( Date.now() > deadline ) throw new Error( `Timed out: ${ label }` )
        await wait( 50 )
    }
}

const host_posts = kind => fixture.requests.filter( request => request.path === `/api/host` && request.body?.kind === kind )

const open_page = async ( { width = 1280, height = 820, mobile = false, init = null } = {} ) => {
    const page = await browser.newPage()
    page.on( `pageerror`, error => errors.push( error.message ) )

    // A live update can swap the element between finding and clicking it: that click never happened, so click again
    const click = page.click.bind( page )
    page.click = async ( selector, options ) => {
        for( let attempt = 0; ; attempt++ ) {
            try {
                return await click( selector, options )
            } catch ( error ) {
                if( attempt >= 2 || !/detached|No element found/.test( error.message ) ) throw error
                await page.waitForSelector( selector )
            }
        }
    }
    if( init ) await page.evaluateOnNewDocument( init )
    await page.setViewport( { width, height, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: 1 } )
    await page.goto( fixture.origin, { waitUntil: `networkidle2` } )
    if( await page.$( `input[name="access-key"]` ) ) {
        await page.type( `input[name="access-key"]`, `fixture` )
        await page.click( `button[type="submit"]` )
    }
    await page.waitForSelector( `[aria-label="Settings"]` )
    return page
}

const go = ( page, path ) => page.evaluate( target => {
    window.history.pushState( {}, ``, target )
    window.dispatchEvent( new PopStateEvent( `popstate` ) )
}, path )

// Leave the note field (it saves as you type), back to reading
const leave_note = () => page_ref.current.$eval( `section[aria-label="Note to self"] textarea[data-note]`, field => {
    field.focus()
    field.blur()
} )
const page_ref = {}

const text_of = ( page, selector = `body` ) => page.$eval( selector, element => element.textContent )

// How many elements keep sideways overscroll to themselves (should be none: see the callers)
const contained_x = page => page.$$eval( `main, main *`, elements => elements.filter( element => getComputedStyle( element ).overscrollBehaviorX !== `auto` ).length )

const click_text = async ( page, selector, text ) => {
    const handle = await page.waitForFunction( ( css, wanted ) => [ ...document.querySelectorAll( css ) ].find( element => element.textContent.trim().includes( wanted ) && !element.disabled ), {}, selector, text )
    await handle.click()
}

// Menus open a frame after the click that opens them: wait for the item first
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

// Right-click a card for its menu: a board re-render can swap the node mid-click, so try again
const context_menu = async ( page, selector ) => {
    for( let attempt = 0; ; attempt++ ) {
        try {
            // A retry after a node swap: the first click may have opened the menu already
            if( !attempt || !await page.$( `[role=menu]` ) ) {
                await page.waitForSelector( selector, { visible: true } )
                await page.click( selector, { button: `right` } )
            }
            return await page.waitForSelector( `[role=menu]`, { visible: true, timeout: 8_000 } )
        } catch ( error ) {
            // A card that moved under the pointer opens nothing: click again (a late menu is seen above, not clicked over)
            if( attempt >= 2 || !/detached|not clickable|No element found|Waiting for selector/.test( error.message ) ) throw error
        }
    }
}

// Open a menu and use an item as one move. On CI a card's menu has closed between finding its item and clicking it,
// cause unknown: open it once more, and say so in the log
const from_menu = async ( page, open, item, use = handle => handle.click() ) => {
    const pick = async () => use( await page.waitForSelector( `[role=menu] ${ item }`, { visible: true, timeout: 8_000 } ) )
    await open()
    try {
        return await pick()
    } catch ( error ) {
        const closed = !await page.$( `[role=menu]` )
        // Still open: only an item that was redrawn under the click is worth another try
        if( !closed && !/detached|not clickable/.test( error.message ) ) throw error
        if( closed ) {
            console.log( `⚠ the menu closed before ${ item } was used, opened again: ${ error.message }` )
            await open()
        }
        return pick()
    }
}

// Toasts from earlier steps lie over the middle of a thread's header, its note included
const clear_toasts = page => page.$$eval( `[aria-label="Dismiss"]`, buttons => buttons.forEach( button => button.click() ) )

// Where we're at lives in the thread page's ⋯ menu, ungrouped at the top
const open_where = async page => {
    await click_menu( page, `[aria-label="Thread actions"]` )
    await click_menu( page, `[role="menu"] [data-item="where"]` )
}

// ONLY=<regex> runs just the matching steps (debugging a flaky one)
const step = async ( name, run ) => {
    if( process.env.ONLY && !new RegExp( process.env.ONLY ).test( name ) ) return
    fixture.reset()
    const started = Date.now()
    await run()
    console.log( `✓ ${ name } (${ Date.now() - started } ms)` )
}

// ── Cases ───────────────────────────────────────────────────────────

try {

    const page = await open_page()
    page_ref.current = page

    await step( `triage: needs-you ranking, open, e marks read and moves on`, async () => {
        await go( page, `/` )
        await page.waitForFunction( () => document.title === `(7) Babysit` )
        const needs = await page.$$eval( `#needs-heading + ul [data-thread]`, items => items.map( item => item.dataset.thread ) )
        // A thread group moves as one: Claude asks, so Codex and Antigravity sit with it under its header
        assert.deepEqual( needs, [ `th-question`, `th-ask`, `th-grp-claude`, `th-grp-codex`, `th-grp-agy`, `th-stuck`, `th-limit`, `th-done`, `th-dry` ] )

        // Unread is only bold on screen: the row's accessible name says it out loud
        const label_of = thread => page.$eval( `#needs-heading + ul [data-thread="${ thread }"] a`, link => link.getAttribute( `aria-label` ) )
        assert.match( await label_of( `th-done` ), /^PWA cache busting, [^,]+, Unread, / )
        assert.doesNotMatch( await label_of( `th-dry` ), /Unread/ )

        await page.click( `[data-thread="th-done"] a` )
        await page.waitForSelector( `[aria-label="Timeline"]` )
        await page.keyboard.press( `e` )
        await posted( request => request.path === `/api/sessions/bs-done/actions` && request.body.action === `read` )
        await page.waitForFunction( () => location.pathname === `/t/th-question` )
        await page.waitForFunction( () => !document.querySelector( `#needs-heading + ul [data-thread="th-done"]` ) )
    } )

    await step( `thread page: slim header, latest card open and live, slim updates, where-we're-at modal, queue chip`, async () => {
        await go( page, `/t/th-run` )
        // The previous thread's timeline can still be up: wait for this one's title
        await page.waitForFunction( () => document.querySelector( `main` )?.textContent.includes( `Phone layout for thread view` ) )
        await page.waitForSelector( `[aria-label="Timeline"] [data-turn]` )
        const body = await text_of( page, `main` )
        for( const expected of [ `Phone layout for thread view`, `Claude is working. Your message goes into this turn.` ] ) assert.match( body, new RegExp( expected ) )

        // An x-axis overscroll contain anywhere in the page blocks pinch-zoom panning and swipe-back
        assert.equal( await contained_x( page ), 0, `overscroll-behavior-x must stay auto in the thread page` )

        // Header actions are fixed icon pills: no visible label, a native tooltip as the hint
        const pills = await page.$$eval( `header button[aria-label]`, buttons => buttons.map( button => ( { label: button.getAttribute( `aria-label` ), title: button.title, text: button.textContent.trim(), width: button.getBoundingClientRect().width } ) ) )
        assert.ok( !pills.some( pill => pill.label === `Where we're at` ), `Where we're at belongs in ⋯` )
        const terminal = pills.find( pill => pill.label === `Terminal` )
        assert.ok( terminal, `Terminal pill missing` )
        // Rename lives in ⋯ only, Close is always out
        assert.ok( !pills.some( pill => pill.label === `Rename thread` ) && pills.some( pill => pill.label === `Close` ), JSON.stringify( pills ) )
        // An outdated report pill keeps its "Outdated" badge
        for( const pill of pills.filter( pill => pill.label !== `Side chat (outdated)` ) ) {
            assert.ok( pill.title, `${ pill.label } has no tooltip` )
            assert.equal( pill.text, ``, `${ pill.label } shows a label` )
        }
        await page.hover( `header button[aria-label="Terminal"]` )
        assert.equal( await page.$eval( `header button[aria-label="Terminal"]`, button => button.getBoundingClientRect().width ), terminal.width, `pill grew on hover` )

        // ⋯ leads with Where we're at and no longer offers Terminal
        await click_menu( page, `[aria-label="Thread actions"]` )
        assert.equal( await page.$eval( `[role="menu"] [role="menuitem"]`, item => item.dataset.item ), `where` )
        assert.equal( await page.$( `[role="menu"] [data-item="keys"]` ), null )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `[role="menu"]` ) )

        // The latest card opens by default, every older one starts collapsed
        const toggles = await page.$$eval( `[data-turn] button[aria-expanded]`, buttons => buttons.map( button => button.getAttribute( `aria-expanded` ) ) )
        assert.ok( toggles.length >= 3 )
        assert.equal( toggles.at( -1 ), `true` )
        assert.ok( toggles.slice( 0, -1 ).every( state => state === `false` ) )
        assert.equal( ( await page.$$( `[data-turn] [data-testid="markdown-message"]` ) ).length, 1 )

        // Short untitled replies are slim rows; long or summarised ones are cards with a line count
        assert.equal( ( await page.$$( `[data-weight="update"]` ) ).length, 2 )
        assert.match( await text_of( page, `[aria-label="Timeline"]` ), /Queue executor landed with tests\s*9 lines/ )
        // One- and two-line replies carry no length chip: their size already says short
        assert.doesNotMatch( await text_of( page, `[aria-label="Timeline"]` ), /\b[12] lines?\b/ )
        await page.click( `[data-weight="update"] button` )
        await page.waitForSelector( `[data-weight="update"] button[aria-expanded="true"] ~ div [data-testid="markdown-message"]` )
        await page.click( `[data-weight="update"] button` )

        // A queue delivery is quoted as such, and folds into one divider line before its card
        assert.match( await text_of( page, `[aria-label="Timeline"]` ), /Queue: Run the full suite/ )
        assert.match( await text_of( page, `[aria-label="Timeline"]` ), /Queue sent "Run the full suite"/ )

        // The running turn is the latest card itself: working line with the plan step, no separate card
        const live = `[aria-label="Running turn"]`
        assert.equal( ( await page.$$( live ) ).length, 1 )
        assert.ok( await page.$( `${ live }[data-turn][data-live="true"]` ), `Live state merged into the latest card` )
        // A multi-step plan draws as a rail at the card's bottom: done, the current step with what's happening, pending
        assert.deepEqual( await page.$$eval( `${ live } [aria-label="Plan"] li`, items => items.map( item => item.dataset.status ) ), [ `done`, `active`, `pending` ] )
        assert.match( await text_of( page, `${ live } [aria-label="Plan"] li[data-status="active"]` ), /Current: Stacked board\s*Stacking the Board's columns/ )
        assert.ok( await page.$eval( live, card => card.lastElementChild.textContent.startsWith( `Working` ) ), `Working line closes the card` )
        assert.doesNotMatch( await text_of( page, live ), /Step 2 of 3/ )
        assert.doesNotMatch( await text_of( page, `[aria-label="Timeline"]` ), /is working…/ )

        // Its toggle still collapses and reopens it
        await page.click( `${ live } button[aria-expanded="true"]` )
        await page.waitForFunction( css => !document.querySelector( `${ css } [data-testid="markdown-message"]` ), {}, live )
        await page.click( `${ live } button[aria-expanded="false"]` )
        await page.waitForSelector( `${ live } [data-testid="markdown-message"]` )

        // The terminal button (with a tooltip) opens the terminal sheet without toggling the card
        assert.ok( await page.$( `${ live } [aria-label="Open terminal"][title="Open terminal"]` ) )
        await page.click( `${ live } [aria-label="Open terminal"]` )
        await page.waitForSelector( `pre[aria-label="Terminal output"]` )
        assert.equal( await page.$eval( `${ live } button[aria-expanded]`, button => button.getAttribute( `aria-expanded` ) ), `true` )
        // Typing live sends Esc to the agent: close the sheet with its button
        await page.click( `dialog[aria-label^="Terminal"] [aria-label="Close"]` )
        await page.waitForFunction( () => !document.querySelector( `pre[aria-label="Terminal output"]` ) )

        // Account, slug and tokens moved behind ⋯ → Organise → Thread info…
        assert.doesNotMatch( await text_of( page, `main header` ), /thread-view-phone/ )
        await click_menu( page, `[aria-label="Thread actions"]` )
        await page.click( `[role="menu"] [data-group="Organise"]` )
        await page.click( `[role="menu"] [data-item="info"]` )
        await page.waitForFunction( () => document.querySelector( `dialog[open]` )?.textContent.includes( `thread-view-phone` ) )
        await page.keyboard.press( `Escape` )

        // No side rail: ⋯ → Where we're at… opens it as a modal
        assert.equal( await page.$( `aside[aria-label="Where we're at"]` ), null )
        await open_where( page )
        await page.waitForSelector( `dialog[open][aria-label="Where we're at"] [aria-label="Plan"] li` )
        assert.match( await text_of( page, `dialog[open][aria-label="Where we're at"]` ), /Stacking the Board's columns[\s\S]*Updated (?:\w{3} \d{1,2},? )?\d{1,2}:\d{2}.* · 4m ago/ )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )
        // Queue is a chip that opens the list
        await page.waitForFunction( () => document.querySelector( `[aria-controls="queue-panel"]` )?.textContent.includes( `3 queued` ) )
        await page.click( `[aria-controls="queue-panel"]` )
        await page.waitForFunction( () => document.querySelectorAll( `[aria-label="Queued messages"] li` ).length === 3 )
        assert.match( await text_of( page, `[aria-label="Queued messages"]` ), /delivery uncertain/ )
        assert.ok( await page.$( `button::-p-text(Resend)` ) )
    } )

    await step( `thread search: from ⋯, hits newest first, a pick opens the collapsed card and lands on the match`, async () => {
        await go( page, `/t/th-run` )
        await page.waitForSelector( `[aria-label="Timeline"] [data-turn]` )

        await from_menu( page, () => click_menu( page, `[aria-label="Thread actions"]` ), `[data-item="search"]` )
        await page.waitForFunction( () => document.activeElement?.getAttribute( `aria-label` ) === `Search this thread` )
        await page.keyboard.type( `transitionEND` )
        const hit = await page.waitForSelector( `[aria-label="Search results"] button` )
        assert.equal( await hit.$eval( `mark`, mark => mark.textContent ), `transitionend` )

        // The card it lives in starts collapsed
        const key = await page.$$eval( `[data-turn]`, cards => cards.find( card => card.textContent.includes( `Full suite passed` ) ).dataset.node )
        assert.equal( await page.$eval( `[data-node="${ key }"] button[aria-expanded]`, button => button.getAttribute( `aria-expanded` ) ), `false` )

        await hit.click()
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )
        await page.waitForSelector( `[data-node="${ key }"][data-found] [data-testid="markdown-message"]` )

        // The match is marked and scrolled to the middle of the transcript
        await page.waitForFunction( () => CSS.highlights?.get( `thread-search` )?.size === 1 )
        await page.waitForFunction( () => {
            const range = [ ...CSS.highlights.get( `thread-search` ) ][ 0 ]
            const pane = document.querySelector( `[data-transcript]` ).getBoundingClientRect()
            const { top, bottom } = range.getBoundingClientRect()
            return top >= pane.top && bottom <= pane.bottom && Math.abs( ( top + bottom ) / 2 - ( pane.top + pane.bottom ) / 2 ) < pane.height / 4
        }, { timeout: 3_000 } )

        // A folded event lands in the opened list, not on the folded line's label
        await from_menu( page, () => click_menu( page, `[aria-label="Thread actions"]` ), `[data-item="search"]` )
        await page.waitForFunction( () => document.activeElement?.getAttribute( `aria-label` ) === `Search this thread` )
        await page.keyboard.type( `trust folder` )
        await ( await page.waitForSelector( `[aria-label="Search results"] button` ) ).click()
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )
        await page.waitForFunction( () => {
            const pane = document.querySelector( `[data-transcript]` ).getBoundingClientRect()
            const marks = [ ...CSS.highlights?.get( `thread-search` ) || [] ]
            const listed = marks.find( range => !range.startContainer.parentElement.closest( `button` ) )
            if( !listed ) return false
            const { top, bottom } = listed.getBoundingClientRect()
            return top >= pane.top && bottom <= pane.bottom
        }, { timeout: 3_000 } )

        // Enter takes the newest hit; nothing found says so
        await from_menu( page, () => click_menu( page, `[aria-label="Thread actions"]` ), `[data-item="search"]` )
        await page.waitForFunction( () => document.activeElement?.getAttribute( `aria-label` ) === `Search this thread` )
        await page.keyboard.type( `zzqq nothing` )
        await page.waitForFunction( () => /Nothing in this thread matches/.test( document.querySelector( `dialog[open]` )?.textContent ) )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )
    } )

    await step( `queue: add, reorder, remove, resolve uncertain`, async () => {
        await go( page, `/t/th-run` )
        await page.waitForFunction( () => document.querySelectorAll( `[aria-label="Queued messages"] li` ).length === 3 )
        await page.type( `textarea[aria-label="Message"]`, `Run lint after the e2e pass` )
        // Queue options sit on Send's ▾
        await page.click( `[aria-label="Queue options"]` )
        await click_text( page, `[role="menuitem"]`, `Queue for idle` )
        const add = await posted( request => request.path === `/api/sessions/bs-run/queue` && request.body.op === `add` )
        assert.equal( add.body.item.trigger, `idle` )
        assert.equal( add.body.item.text, `Run lint after the e2e pass` )
        assert.match( add.body.request_id, /^[0-9a-f-]{36}$/ )
        await page.waitForFunction( () => document.querySelectorAll( `[aria-label="Queued messages"] li` ).length === 4 )
        assert.equal( await page.$eval( `textarea[aria-label="Message"]`, element => element.value ), `` )

        await page.click( `[aria-label="Queued messages"] li:first-child [aria-label="Move down"]` )
        const move = await posted( request => request.body?.op === `move` )
        assert.equal( move.body.to, 1 )

        await page.click( `[aria-label="Queued messages"] li:last-child [aria-label="Remove"]` )
        await posted( request => request.body?.op === `remove` )
        await page.waitForFunction( () => document.querySelectorAll( `[aria-label="Queued messages"] li` ).length === 3 )

        await click_text( page, `button`, `Drop` )
        const ack = await posted( request => request.body?.op === `ack_uncertain` )
        assert.equal( ack.body.resolution, `drop` )
    } )

    await step( `attach file: image preview under the real CSP, any type, duplicates and recents skip the upload`, async () => {
        await go( page, `/t/th-run` )
        await page.waitForSelector( `form[aria-label="Composer"] [aria-label="Attach files"]` )
        const uploads = () => fixture.requests.filter( request => request.path === `/api/uploads` ).length
        const input = await page.$( `form[aria-label="Composer"] input[type="file"]` )
        const chip = name => page.waitForSelector( `[aria-label="Remove ${ name }"]` )
        const ready = name => page.waitForFunction( text => [ ...document.querySelectorAll( `form[aria-label="Composer"] [data-file]` ) ].some( tile => tile.dataset.file === text && tile.getAttribute( `aria-busy` ) === `false` ), {}, name )
        // 1×1 red PNG; the chip's preview is a blob: URL the CSP must allow
        const png = Buffer.from( `iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==`, `base64` )
        await input.uploadFile( write_temp( `preview.png`, png ) )
        await page.waitForFunction( () => {
            const image = document.querySelector( `form[aria-label="Composer"] img[src^="blob:"]` )
            return image?.complete && image.naturalWidth > 0
        }, { timeout: 5_000 } )
        await ready( `preview.png` )
        await page.click( `[aria-label="Remove preview.png"]` )
        await posted( request => request.path.endsWith( `/discard` ) )

        // Not an image: uploaded as is
        await input.uploadFile( write_temp( `data.csv`, `a,b` ) )
        await chip( `data.csv` )
        await ready( `data.csv` )
        assert.equal( uploads(), 2 )

        // The host stores these bytes already: attached without an upload, under this name
        await input.uploadFile( write_temp( `copy.txt`, `stored before` ) )
        await ready( `copy.txt` )
        assert.equal( uploads(), 2 )

        // Recents: a tick each, no upload, open until Done; the one attached already is ticked
        const ticks = () => page.$$eval( `[role="menuitemcheckbox"]`, rows => rows.map( row => [ row.dataset.recent, row.getAttribute( `aria-checked` ) ] ) )
        await page.click( `form[aria-label="Composer"] [aria-label="Recent files"]` )
        await page.waitForSelector( `[role="menuitemcheckbox"]` )
        assert.deepEqual( await ticks(), [ [ `quarterly-report.pdf`, `false` ], [ `notes.txt`, `true` ] ] )
        await page.click( `[data-recent="quarterly-report.pdf"]` )
        await chip( `quarterly-report.pdf` )
        await page.click( `[data-recent="notes.txt"]` )
        await page.waitForFunction( () => !document.querySelector( `[aria-label="Remove copy.txt"]` ) )
        await page.click( `[data-recent="notes.txt"]` )
        await chip( `notes.txt` )
        await click_text( page, `[role="menuitem"]`, `Done` )
        await page.waitForFunction( () => !document.querySelector( `[role="menu"]` ) )

        // The cap holds when more is picked at once than fits
        await page.type( `form[aria-label="Composer"] textarea`, `Read these` )
        const count = () => page.$$eval( `form[aria-label="Composer"] [data-file]`, tiles => tiles.length )
        await input.uploadFile( ...Array.from( { length: 18 }, ( _, at ) => write_temp( `more-${ at }.txt`, `more ${ at }` ) ) )
        await page.waitForFunction( () => document.body.textContent.includes( `Up to 20 files per message: 1 not added` ) )
        await page.waitForFunction( () => !document.querySelector( `form[aria-label="Composer"] [data-unsaved]` ) )
        assert.equal( await count(), 20 )
        for( let at = 0; at < 17; at++ ) await page.$eval( `[aria-label="Remove more-${ at }.txt"]`, button => button.click() )
        await page.waitForFunction( () => document.querySelectorAll( `form[aria-label="Composer"] [data-file]` ).length === 3 )
        await click_text( page, `button`, `Send` )
        const sent = await posted( request => request.body?.text === `Read these` )
        assert.deepEqual( sent.body.attachments.map( ( { name, id, sha256 } ) => [ name, Boolean( id ), Boolean( sha256 ) ] ), [ [ `data.csv`, true, false ], [ `quarterly-report.pdf`, false, true ], [ `notes.txt`, false, true ] ] )
        assert.equal( uploads(), 19 )
        await page.waitForFunction( () => !document.querySelector( `form[aria-label="Composer"] [aria-label^="Remove "]` ) )
    } )

    await step( `files: dropped and pasted ones attach, go with a queued message, and an edit keeps them`, async () => {
        fixture.reset()
        const page = await open_page()
        await go( page, `/t/th-run` )
        await page.waitForSelector( `form[aria-label="Composer"] [aria-label="Attach files"]` )
        const fire = ( type, names ) => page.evaluate( ( type, names ) => {
            const data = new DataTransfer()
            names.forEach( name => data.items.add( new File( [ name ], name, { type: `text/plain` } ) ) )
            const options = { bubbles: true, cancelable: true }
            const target = document.querySelector( `form[aria-label="Composer"] textarea` )
            target.dispatchEvent( type === `paste` ? new ClipboardEvent( type, { ...options, clipboardData: data } ) : new DragEvent( type, { ...options, dataTransfer: data } ) )
        }, type, names )
        await fire( `dragover`, [ `a.txt`, `b.txt` ] )
        await page.waitForFunction( () => document.querySelector( `[data-drop]` )?.textContent === `Drop 2 files to attach` )
        await fire( `drop`, [ `a.txt`, `b.txt` ] )
        await fire( `paste`, [ `c.txt` ] )
        await page.waitForFunction( () => document.querySelectorAll( `form[aria-label="Composer"] [data-file][aria-busy="false"]` ).length === 3 && !document.querySelector( `[data-drop]` ) )

        await page.type( `form[aria-label="Composer"] textarea`, `Queued with files` )
        // Refused by the host, a moment after the server took it: words and files are still there, and go again
        fixture.state.files_error = `a.txt is no longer on the server`
        await page.click( `[aria-label="Queue options"]` )
        await page.click( `[data-item="queue-idle"]` )
        await page.waitForFunction( () => document.body.textContent.includes( `a.txt is no longer on the server` ) )
        assert.equal( await page.$$eval( `form[aria-label="Composer"] [data-file]`, tiles => tiles.length ), 3 )
        assert.equal( await page.$eval( `form[aria-label="Composer"] textarea`, box => box.value ), `Queued with files` )
        fixture.state.files_error = null
        const refused = fixture.requests.splice( 0 ).find( request => request.body?.kind === `queue` )
        await page.click( `[aria-label="Queue options"]` )
        await page.click( `[data-item="queue-idle"]` )
        const added = await posted( request => request.path === `/api/host` && request.body.kind === `queue` )
        assert.notEqual( added.body.request_id, refused.body.request_id )
        assert.deepEqual( added.body.files.map( ( { name } ) => name ).sort(), [ `a.txt`, `b.txt`, `c.txt` ] )
        await page.waitForFunction( () => !document.querySelector( `form[aria-label="Composer"] [data-file]` ) )

        // In the queue: the words, the files by name, and an edit of the words alone
        const queued = () => fixture.state.sessions.find( ( { thread_id } ) => thread_id === `th-run` ).queue.items.find( ( { text } ) => text.includes( `with files` ) )
        while( !queued() ) await wait( 50 )
        if( !await page.$( `#queue-panel` ) ) await page.click( `[aria-controls="queue-panel"]` )
        await page.waitForFunction( () => document.querySelectorAll( `#queue-panel [data-file]` ).length === 3 )
        assert.equal( ( await text_of( page, `#queue-panel` ) ).includes( `babysit-attachments` ), false )
        const before = queued().text
        await page.evaluate( () => document.querySelector( `#queue-panel [data-file]` ).closest( `li` ).querySelector( `[aria-label^="Edit"]` ).click() )
        await page.waitForSelector( `#queue-panel textarea` )
        assert.equal( await page.$eval( `#queue-panel textarea`, box => box.value ), `Queued with files` )
        await page.focus( `#queue-panel textarea` )
        await page.keyboard.down( `Control` )
        await page.keyboard.press( `End` )
        await page.keyboard.up( `Control` )
        await page.keyboard.type( ` now` )
        await click_text( page, `#queue-panel button`, `Save` )
        const edited = await posted( request => request.body?.op === `update` )
        assert.equal( edited.body.item.text.trim(), before.replace( `with files`, `with files now` ).trim() )
        await page.close()
    } )

    await step( `files: New thread sends them to every agent, a scheduled one keeps them, host runtime refuses them, a fork takes them`, async () => {
        fixture.reset()
        const page = await open_page()
        const attach = async ( ...names ) => {
            const input = await page.waitForSelector( `dialog[open] input[type="file"]` )
            await input.uploadFile( ...names.map( name => write_temp( name, name ) ) )
            await page.waitForFunction( count => document.querySelectorAll( `dialog[open] [data-file][aria-busy="false"]` ).length === count, {}, names.length )
        }
        const names = request => request.body.files?.map( ( { name } ) => name )
        const launch_off = () => page.$eval( `dialog[open] button[type="submit"]`, button => button.disabled )

        await page.keyboard.press( `c` )
        await page.waitForSelector( `#first-message` )
        await attach( `one.txt`, `two.txt` )
        assert.equal( await launch_off(), true )
        await page.waitForFunction( () => document.querySelector( `dialog[open]` ).textContent.includes( `Say what to do with the files` ) )
        await page.type( `#first-message`, `Read both` )
        await click_text( page, `dialog[open] button`, `Agent` )
        await page.waitForFunction( () => !document.querySelector( `dialog[open] button[type="submit"]` ).disabled )
        // The host refuses: the sheet comes back with both files
        fixture.state.files_error = `one.txt is no longer on the server`
        await page.click( `dialog[open] button[type="submit"]` )
        await page.waitForFunction( () => document.body.textContent.includes( `one.txt is no longer on the server` ) )
        await page.waitForFunction( () => document.querySelectorAll( `dialog[open] [data-file]` ).length === 2 )
        fixture.state.files_error = null
        fixture.requests.splice( 0 )
        await page.waitForFunction( () => !document.querySelector( `dialog[open] button[type="submit"]` ).disabled )
        await page.click( `dialog[open] button[type="submit"]` )
        while( fixture.requests.filter( request => request.body?.kind === `launch` ).length < 2 ) await wait( 50 )
        await page.waitForFunction( () => !document.querySelector( `dialog` ) )
        const launches = fixture.requests.filter( request => request.body?.kind === `launch` )
        assert.equal( launches.length, 2 )
        launches.forEach( request => assert.deepEqual( names( request ), [ `one.txt`, `two.txt` ] ) )
        // Sent: the uploads are the host's, never thrown away
        assert.equal( fixture.requests.some( request => request.path.endsWith( `/discard` ) ), false )
        await page.close()

        // Scheduled: the entry names them until it starts. Opened again they are files, not text
        const later = await open_page()
        later.setDefaultTimeout( 10_000 )
        const attach_later = async name => {
            const count = await later.$$eval( `dialog[open] [data-file]`, tiles => tiles.length )
            const input = await later.waitForSelector( `dialog[open] input[type="file"]` )
            await input.uploadFile( write_temp( name, name ) )
            await later.waitForFunction( wanted => document.querySelectorAll( `dialog[open] [data-file][aria-busy="false"]` ).length === wanted, {}, count + 1 )
        }
        await go( later, `/` )
        await later.click( `[aria-label="New thread in babysit"]` )
        await later.waitForSelector( `#first-message` )
        await attach_later( `kept.txt` )
        await later.type( `#first-message`, `Read it later` )

        // Host runtime has no container to put them in: it says so and holds Launch
        const host_chip = () => later.$$eval( `dialog [role="group"] button`, buttons => buttons.find( button => button.textContent.trim() === `Host runtime` ).click() )
        await later.$eval( `dialog [aria-controls="launch-advanced"]`, button => button.click() )
        await host_chip()
        await later.waitForFunction( () => document.querySelector( `dialog[open]` ).textContent.includes( `Files can't go with Host runtime` ) && document.querySelector( `dialog[open] button[type="submit"]` ).disabled )
        assert.equal( await later.$( `dialog[open] [data-attach]` ), null )
        await host_chip()

        await later.click( `[aria-label="Launch options"]` )
        await click_menu( later, `[role="menu"] [data-item="all"]` )
        await later.click( `dialog[open] button[type="submit"]` )
        assert.deepEqual( names( await posted( request => request.body?.kind === `queue_launch` ) ), [ `kept.txt` ] )
        while( !fixture.state.launch_queue.length ) await wait( 50 )
        const stored = fixture.state.launch_queue[ 0 ].launch.message
        assert.match( stored, /^Read it later\s+\[Attached file: \/tmp\/babysit-attachments\/[0-9a-f]{12}\/kept\.txt/ )
        await later.waitForFunction( () => !document.querySelector( `dialog[open]` ) )
        await later.waitForSelector( `[data-sidebar] [data-queued]` )
        await later.$eval( `[data-sidebar] [data-queued] button`, button => button.click() )
        await later.waitForSelector( `dialog[open] [data-file="kept.txt"]` )
        assert.equal( await later.$eval( `#first-message`, box => box.value ), `Read it later` )
        await attach_later( `added.txt` )
        await later.waitForFunction( () => !document.querySelector( `dialog[open] button[type="submit"]` ).disabled )
        await later.click( `dialog[open] button[type="submit"]` )
        const changed_entry = await posted( request => request.body?.kind === `queue_launch` && request.body.replaces )
        assert.equal( changed_entry.body.launch.message.trim(), stored.trim() )
        assert.deepEqual( names( changed_entry ), [ `added.txt` ] )
        await later.waitForFunction( () => !document.querySelector( `dialog[open]` ) )

        // Fork
        await go( later, `/t/th-run` )
        await later.waitForSelector( `[aria-label="Timeline"]` )
        await click_menu( later, `[aria-label="Thread actions"]` )
        await click_text( later, `[role="menuitem"]`, `Session` )
        await click_text( later, `[role="menuitem"]`, `Fork…` )
        await later.waitForFunction( () => document.querySelector( `dialog[open]` )?.textContent.includes( `Fork of` ) )
        await attach_later( `fork.txt` )
        await later.type( `#first-message`, `Try this file` )
        await click_text( later, `dialog button[type="submit"]`, `Fork` )
        assert.deepEqual( names( await posted( request => request.body?.kind === `fork` ) ), [ `fork.txt` ] )
        await later.close()
    } )

    await step( `images: a message shows the pictures sent with it, on its way, in the conversation and whole on a tap`, async () => {
        // Its own page: the reload would close what later steps left open on the shared one
        const page = await open_page()
        await go( page, `/t/th-run` )
        const input = await page.waitForSelector( `form[aria-label="Composer"] input[type="file"]` )
        // Two real pictures, drawn here
        const [ red, blue ] = await page.evaluate( () => [ [ `crimson`, 640, 400 ], [ `royalblue`, 300, 600 ] ].map( ( [ color, width, height ] ) => {
            const canvas = Object.assign( document.createElement( `canvas` ), { width, height } )
            const painter = canvas.getContext( `2d` )
            painter.fillStyle = color
            painter.fillRect( 0, 0, width, height )
            painter.fillStyle = `white`
            painter.fillRect( width / 4, height / 4, width / 2, height / 2 )
            return canvas.toDataURL( `image/png` ).split( `,` )[ 1 ]
        } ) )
        await input.uploadFile( write_temp( `red.png`, Buffer.from( red, `base64` ) ), write_temp( `blue.png`, Buffer.from( blue, `base64` ) ) )
        await page.waitForFunction( () => document.querySelectorAll( `form[aria-label="Composer"] img[src^="blob:"]` ).length === 2 && !document.querySelector( `form[aria-label="Composer"] [data-unsaved]` ) )
        await page.type( `form[aria-label="Composer"] textarea`, `Compare these two` )

        // Before the answer to Send: this browser's own copies
        const shown = prefix => page.waitForFunction( prefix => {
            const images = [ ...document.querySelectorAll( `[aria-label="Timeline"] [data-images] img` ) ]
            return images.length === 2 && images.every( image => image.getAttribute( `src` ).startsWith( prefix ) && image.complete && image.naturalWidth > 0 )
        }, {}, prefix )
        const own_copies = shown( `blob:` )
        await click_text( page, `button`, `Send` )
        await own_copies
        // Then the host's, and still after a reload
        await shown( `/api/images/` )
        // Also when the host is a moment late with one
        let late = true
        await page.setRequestInterception( true )
        page.on( `request`, request => {
            const refused = late && request.url().includes( `/api/images/` )
            if( refused ) late = false
            return refused ? request.respond( { status: 404 } ) : request.continue()
        } )
        await page.reload( { waitUntil: `domcontentloaded` } )
        await shown( `/api/images/` )
        assert.equal( late, false )
        assert.equal( ( await text_of( page, `[aria-label="Timeline"]` ) ).includes( `/tmp/babysit-attachments` ), false )

        await page.click( `[aria-label="Open blue.png"]` )
        await page.waitForFunction( () => document.querySelector( `dialog[open] img[alt="blue.png"]` )?.naturalHeight === 600 )
        await animations_done( page )
        // Still there when the turn ends and the message moves to another card
        const { state } = fixture
        state.sessions.find( session => session.thread_id === `th-run` ).activity = `idle`
        fixture.touch_sessions()
        await page.waitForFunction( () => !document.querySelector( `[aria-label="Timeline"] [data-live]` ) )
        const { bottom, screen } = await page.$eval( `dialog[open] img`, image => ( { bottom: image.getBoundingClientRect().bottom, screen: innerHeight } ) )
        assert.ok( bottom <= screen, `the whole image fits: ends at ${ bottom } of ${ screen }` )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )
        await page.close()
    } )

    await step( `settings: file limits save in range, and cap the next upload`, async () => {
        await go( page, `/t/th-run` )
        await page.click( `[aria-label="Settings"]` )
        await click_text( page, `#settings nav button, #settings button`, `Files` )
        const field = await page.waitForSelector( `#settings label input` )
        const enter = async value => {
            await field.click( { count: 3 } )
            await field.type( value )
            await page.keyboard.press( `Enter` )
        }
        const patches = () => fixture.requests.filter( request => request.body?.patch?.files )

        await enter( `0` )
        await page.waitForSelector( `#settings input[aria-invalid="true"]` )
        assert.equal( patches().length, 0 )

        await enter( `1` )
        const saved = await posted( request => request.body?.patch?.files )
        assert.deepEqual( saved.body.patch, { files: { max_mb: 1 } } )
        await page.click( `[aria-label="Close settings"]` )

        const before = fixture.requests.filter( request => request.path === `/api/uploads` ).length
        const input = await page.$( `form[aria-label="Composer"] input[type="file"]` )
        await input.uploadFile( write_temp( `big.bin`, Buffer.alloc( 1_024 ** 2 + 1 ) ) )
        await page.waitForFunction( () => document.body.textContent.includes( `big.bin: larger than 1 MB` ) )
        assert.equal( fixture.requests.filter( request => request.path === `/api/uploads` ).length, before )
    } )

    await step( `queue: Send now turns an on-idle ask item into an immediate delivery`, async () => {
        await go( page, `/t/th-run` )
        await page.waitForFunction( () => [ ...document.querySelectorAll( `[aria-label="Queued messages"] li` ) ].some( li => li.textContent.includes( `from ask` ) ) )
        await page.evaluate( () => [ ...document.querySelectorAll( `[aria-label="Queued messages"] li` ) ].find( li => li.textContent.includes( `from ask` ) ).querySelector( `[aria-label="Send now"]` ).click() )
        const update = await posted( request => request.body?.op === `update` && request.body.item?.busy === `now` )
        assert.equal( update.body.item.trigger, `at` )
        assert.ok( Math.abs( Date.parse( update.body.item.at ) - Date.now() ) < 60_000 )
        // Now sending: badge shows it and the button is gone
        await page.waitForFunction( () => document.querySelector( `[aria-label="Queued messages"]` ).textContent.includes( `sending now` ) )
        const still = await page.evaluate( () => [ ...document.querySelectorAll( `[aria-label="Queued messages"] li` ) ].find( li => li.textContent.includes( `from ask` ) ).querySelector( `[aria-label="Send now"]` ) )
        assert.equal( still, null )
    } )

    await step( `attach file: leaving the thread frees its unsent uploads`, async () => {
        await go( page, `/t/th-run` )
        const input = await page.waitForSelector( `form[aria-label="Composer"] input[type="file"]` )
        await input.uploadFile( write_temp( `left.txt`, `left behind` ) )
        await page.waitForSelector( `form[aria-label="Composer"] [data-file="left.txt"][aria-busy="false"]` )
        await page.evaluate( () => document.querySelector( `a[href="/t/th-ask"]` ).click() )
        await posted( request => request.path.endsWith( `/discard` ) )
    } )

    await step( `loop countdown: ring + time on the row, Settings switch, wait field and Run now with its prompts`, async () => {
        await go( page, `/` )
        const row = `[data-thread="th-triage"]`
        await page.waitForSelector( `${ row } [data-ring]` )
        // 56 min left of an hour: minutes, rounded up
        assert.match( await text_of( page, `${ row } [data-loop-chip]` ), /^5[67]m$/ )
        assert.match( await page.$eval( `${ row } a`, link => link.title ), /Next loop in 5[56]m/ )
        // Waiting on background work: no countdown, as the monitor publishes none
        assert.equal( await page.$( `[data-thread="th-wait"] [data-ring]` ), null )

        // Settings › Lists: off hides ring and chip, synced as a view pref
        await page.click( `[aria-label="Settings"]` )
        await page.waitForFunction( () => document.querySelector( `#settings` )?.open )
        await page.click( `nav[aria-label="Settings sections"] ::-p-text(Lists)` )
        const toggle = async () => page.evaluate( () => [ ...document.querySelectorAll( `#settings label, #settings div` ) ].find( box => box.querySelector( `:scope > input[role="switch"]` ) && box.textContent.startsWith( `Loop countdown` ) ).querySelector( `input` ).click() )
        await toggle()
        await posted( request => request.body?.kind === `prefs` && request.body.patch?.view?.loop_countdown === false )
        await page.waitForFunction( css => !document.querySelector( css ), {}, `${ row } [data-ring]` )
        await toggle()
        await page.waitForSelector( `${ row } [data-loop-chip]` )
        await page.keyboard.press( `Escape` )

        // The chip opens its thread (a yaml rule loop has no queue item to show)
        await page.click( `${ row } [data-loop-chip]` )
        await page.waitForFunction( () => location.pathname === `/t/th-triage` )

        // A --loop thread: the chip asks for the queue; here we open it ourselves
        await go( page, `/t/th-wait` )
        await page.waitForSelector( `button[aria-controls="queue-panel"]` )
        await page.click( `button[aria-controls="queue-panel"]` )
        await page.waitForSelector( `#queue-panel [aria-label="Queued messages"]` )
        // Launch default as the placeholder (the monitor's loop_idle_s)
        assert.equal( await page.$eval( `#queue-panel input[type="number"]`, input => input.placeholder ), `5` )

        // After idle: minutes in, idle_s out
        await page.$eval( `#queue-panel input[type="number"]`, input => input.focus() )
        await page.keyboard.type( `2` )
        await page.keyboard.press( `Enter` )
        const wait = await posted( request => request.body?.op === `update` && request.body.item?.idle_s === 120 )
        assert.deepEqual( Object.keys( wait.body.item ).sort(), [ `id`, `idle_s` ] )

        // Run now: confirm shows exactly what will be typed, then the trigger op
        await page.click( `#queue-panel button[aria-label="Run loop now"]` )
        await page.waitForSelector( `dialog[open] [aria-label="Prompts to send"]` )
        assert.match( await text_of( page, `dialog[open] [aria-label="Prompts to send"]` ), /LoopContinue with LOOP\.md/ )
        await page.click( `dialog[open] [data-confirm]` )
        await posted( request => request.body?.op === `run_loop` )
        await page.waitForFunction( () => document.querySelector( `#queue-panel` )?.textContent.includes( `runs at next idle` ) )
        assert.equal( await page.$( `#queue-panel button[aria-label="Run loop now"]` ), null )
    } )

    await step( `move the loop's next run: thread menu → typed time, then the badge → Usual wait`, async () => {
        await go( page, `/t/th-wait` )
        // Thread menu: Move next loop run… opens the typed field (a pending Run now gives way)
        await page.waitForSelector( `[aria-label="Thread actions"]` )
        await page.click( `[aria-label="Thread actions"]` )
        await click_menu( page, `[role="menu"] [data-group="Organise"]` )
        await click_menu( page, `[role=menu] [data-item="loop-move"]` )
        await page.waitForSelector( `dialog[open] #loop-move-when` )
        // Focus lands in the field: type straight away. Past the week's reach: no Move
        await page.waitForFunction( () => document.activeElement?.id === `loop-move-when` )
        await page.keyboard.type( `2 weeks` )
        await page.waitForFunction( () => document.querySelector( `dialog[open] p[aria-live]` )?.textContent.includes( `A week ahead at most` ) )
        assert.ok( await page.$eval( `dialog[open] button[type="submit"]`, button => button.disabled ) )
        for( let left = `2 weeks`.length; left > 0; left-- ) await page.keyboard.press( `Backspace` )
        await page.type( `#loop-move-when`, `2h` )
        await page.waitForFunction( () => document.querySelector( `dialog[open] p[aria-live]` )?.textContent.includes( `Next run` ) )
        await page.keyboard.press( `Enter` )
        const moved = await posted( request => request.body?.op === `move_loop` && request.body.at )
        assert.ok( Math.abs( Date.parse( moved.body.at ) - Date.now() - 2 * 3_600_000 ) < 60_000, `2 hours from now` )

        // The queue badge counts down to it and opens the same field, with Usual wait
        if( !await page.$( `#queue-panel` ) ) await page.click( `button[aria-controls="queue-panel"]` )
        await page.waitForSelector( `#queue-panel [data-loop-next]` )
        await page.waitForFunction( () => /next in (1h|2h)/.test( document.querySelector( `#queue-panel [data-loop-next]` )?.textContent ) )
        await page.click( `#queue-panel [data-loop-next]` )
        await page.waitForSelector( `[role="dialog"] #loop-move-when` )
        await page.waitForFunction( () => document.activeElement?.id === `loop-move-when` )
        await page.evaluate( () => [ ...document.querySelectorAll( `[role="dialog"] button` ) ].find( button => button.textContent === `Usual wait` ).click() )
        await posted( request => request.body?.op === `move_loop` && request.body.at === null )
        assert.equal( await page.$( `[role="dialog"] #loop-move-when` ), null )
    } )

    await step( `composer history: ↑/↓ walk sent messages and restore the draft`, async () => {
        // Fresh composer: earlier steps' sends from this page would be recallable too
        await go( page, `/` )
        await page.waitForFunction( () => !document.querySelector( `textarea[aria-label="Message"]` ) )
        await go( page, `/t/th-run` )
        await page.waitForSelector( `[aria-label="Timeline"] li` )
        const box = `textarea[aria-label="Message"]`
        const value = () => page.$eval( box, element => element.value )
        await page.click( box )
        // Empty box: ↑ recalls the newest, again the older one
        await page.keyboard.press( `ArrowUp` )
        assert.equal( await value(), `Run the full suite` )
        await page.keyboard.press( `ArrowUp` )
        assert.equal( await value(), `Looks good, go ahead.` )
        await page.keyboard.press( `ArrowDown` )
        await page.keyboard.press( `ArrowDown` )
        assert.equal( await value(), `` )
        // A typed draft: ↑ only at the very start, ↓ at the end brings it back
        await page.type( box, `half typed` )
        await page.keyboard.press( `ArrowUp` )
        await page.keyboard.press( `ArrowUp` )
        assert.equal( await value(), `Run the full suite` )
        // The stored draft stays the typed one while a recalled message shows
        assert.equal( await page.evaluate( () => localStorage.getItem( `babysit-draft:th-run` ) ), `half typed` )
        await page.keyboard.press( `ArrowDown` )
        assert.equal( await value(), `half typed` )
        // Sending a recalled message brings the stashed draft back
        await page.keyboard.press( `ArrowUp` )
        await page.keyboard.press( `ArrowUp` )
        assert.equal( await value(), `Run the full suite` )
        await page.keyboard.press( `Enter` )
        await posted( request => request.path === `/api/sessions/bs-run/messages` && request.body.text === `Run the full suite` )
        await page.waitForFunction( selector => document.querySelector( selector ).value === `half typed`, {}, box )
        // A sent message becomes the newest entry
        await page.$eval( box, element => element.select() )
        await page.keyboard.press( `Backspace` )
        await page.type( box, `Ship it` )
        await page.keyboard.press( `Enter` )
        await posted( request => request.path === `/api/sessions/bs-run/messages` && request.body.text === `Ship it` )
        await page.waitForFunction( selector => document.querySelector( selector )?.value === ``, {}, box )
        await page.keyboard.press( `ArrowUp` )
        assert.equal( await value(), `Ship it` )
        await page.keyboard.press( `ArrowDown` )
    } )

    await step( `saved prompts: create, quicksend, a pick loads the pill without sending`, async () => {
        await go( page, `/t/th-run` )
        // No prompts yet: a labelled button opens the editor
        await page.waitForSelector( `[aria-label="Composer"] button[title="Saved prompts"]` )
        await page.click( `[aria-label="Composer"] button[title="Saved prompts"]` )
        await page.waitForSelector( `dialog[aria-label="Saved prompts"]` )
        for( const [ name, body ] of [ [ `Continue`, `Keep going` ], [ `Review`, `Review the diff` ] ] ) {
            await click_text( page, `dialog button`, `Add prompt` )
            await page.type( `dialog fieldset:last-of-type input`, name )
            await page.type( `dialog fieldset:last-of-type textarea`, body )
        }
        await click_text( page, `dialog button`, `Save` )
        const saved = await posted( request => request.body?.kind === `prefs` && request.body.patch.prompts )
        assert.deepEqual( saved.body.patch.prompts.map( prompt => prompt.name ), [ `Continue`, `Review` ] )
        assert.equal( saved.body.patch.last_prompt, saved.body.patch.prompts[0].id )

        // The pill sends the prompt it shows
        await page.waitForFunction( () => document.querySelector( `[aria-label="Composer"]` )?.textContent.includes( `Continue` ) )
        // A double click (both in one tick, before any re-render) sends once
        await page.evaluate( () => {
            const pill = [ ...document.querySelectorAll( `[aria-label="Composer"] button` ) ].find( button => button.textContent === `Continue` )
            pill.click()
            pill.click()
        } )
        await posted( request => request.path === `/api/sessions/bs-run/messages` && request.body.text === `Keep going` )
        await wait( 500 )
        assert.equal( fixture.requests.filter( request => request.path === `/api/sessions/bs-run/messages` && request.body?.text === `Keep going` ).length, 1 )
        await page.type( `textarea[aria-label="Message"]`, `My draft` )
        await page.click( `button[aria-label="Saved prompts"]` )
        await click_text( page, `[role="menuitem"]`, `Review` )
        await posted( request => request.body?.kind === `prefs` && request.body.patch.last_prompt === saved.body.patch.prompts[1].id )
        await page.waitForFunction( () => [ ...document.querySelectorAll( `[aria-label="Composer"] button` ) ].some( button => button.textContent === `Review` ) )
        // The ▾ only put it on the pill: nothing goes out until the pill is pressed
        const reviews = () => fixture.requests.filter( request => request.path === `/api/sessions/bs-run/messages` && request.body?.text === `Review the diff` ).length
        await wait( 500 )
        assert.equal( reviews(), 0 )
        // Another device moving the shared default doesn't swap a loaded pill. It renames
        // the prompt too: the new name on the pill proves the change has arrived
        const [ first, second ] = saved.body.patch.prompts
        fixture.remote_prefs( { last_prompt: first.id, prompts: [ first, { ...second, name: `Review it` } ] } )
        await page.waitForSelector( `[aria-label="Composer"] button[title="Send “Review it”"]` )
        await page.click( `[aria-label="Composer"] button[title="Send “Review it”"]` )
        await posted( request => request.path === `/api/sessions/bs-run/messages` && request.body.text === `Review the diff` )
        assert.equal( reviews(), 1 )
        // Each prompt in the list has its own send button: by keyboard → reaches it, ↑/↓ walk the prompts
        const continues = () => fixture.requests.filter( request => request.path === `/api/sessions/bs-run/messages` && request.body?.text === `Keep going` ).length
        const sent_before = continues()
        const focused = () => page.evaluate( () => document.activeElement.getAttribute( `aria-label` ) || document.activeElement.dataset.item )
        await page.waitForSelector( `button[aria-label="Saved prompts"]:not(:disabled)` )
        await page.click( `button[aria-label="Saved prompts"]` )
        await page.waitForFunction( id => document.activeElement?.dataset.item === id, {}, `prompt-${ first.id }` )
        await page.keyboard.press( `ArrowRight` )
        assert.equal( await focused(), `Send “Continue”` )
        await page.keyboard.press( `ArrowDown` )
        assert.equal( await focused(), `prompt-${ second.id }` )
        await page.keyboard.press( `ArrowRight` )
        await page.keyboard.press( `ArrowLeft` )
        assert.equal( await focused(), `prompt-${ second.id }` )
        await page.keyboard.press( `ArrowUp` )
        await page.keyboard.press( `ArrowRight` )
        await page.keyboard.press( `Enter` )
        await page.waitForFunction( () => !document.querySelector( `[role="menu"]` ) )
        // Focus stays on the ▾, not lost to the page and its shortcuts
        assert.equal( await focused(), `Saved prompts` )
        for( let tries = 0; continues() === sent_before && tries < 50; tries++ ) await wait( 100 )
        await wait( 300 )
        assert.equal( continues(), sent_before + 1 )
        assert.equal( await focused(), `Saved prompts` )

        // Sent from the list, it leaves the pill alone: the one it held by default, and one loaded on it
        await page.waitForSelector( `[aria-label="Composer"] button[title="Send “Review it”"]` )
        await page.click( `button[aria-label="Saved prompts"]` )
        await click_menu( page, `[role="menu"] [data-item="prompt-${ second.id }"]` )
        await page.waitForSelector( `[aria-label="Composer"] button[title="Send “Review it”"]` )
        await page.click( `button[aria-label="Saved prompts"]` )
        await click_menu( page, `[role="menu"] [aria-label="Send “Continue”"]` )
        for( let tries = 0; continues() === sent_before + 1 && tries < 50; tries++ ) await wait( 100 )
        await wait( 300 )
        assert.equal( continues(), sent_before + 2 )
        assert.ok( await page.$( `[aria-label="Composer"] button[title="Send “Review it”"]` ) )
        // The composer's own text is untouched
        assert.equal( await page.$eval( `textarea[aria-label="Message"]`, element => element.value ), `My draft` )
        await page.click( `textarea[aria-label="Message"]`, { count: 3 } )
        await page.keyboard.press( `Backspace` )
        // Out of the box, so the next step's shortcuts aren't typed into it
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => document.activeElement?.tagName !== `TEXTAREA` )
    } )

    await step( `finished plan: the latest card folds it into a chip that opens the rail`, async () => {
        await go( page, `/t/th-dry` )
        const done = await page.waitForFunction( () => [ ...document.querySelectorAll( `[data-turn] button` ) ].find( button => /^Plan done · 3 steps$/.test( button.textContent.trim() ) ) )
        assert.equal( await page.$( `[aria-label="Plan"]` ), null, `Rail stays folded` )
        await done.click()
        assert.deepEqual( await page.$$eval( `[aria-label="Plan"] li`, items => items.map( item => item.dataset.status ) ), [ `done`, `done`, `done` ] )
        assert.equal( await done.evaluate( button => button.getAttribute( `aria-expanded` ) ), `true` )
        // Status is spoken, not just drawn; the chip points at the rail it opens
        assert.match( await text_of( page, `[aria-label="Plan"] li` ), /^Done: README section/ )
        assert.equal( await done.evaluate( button => document.getElementById( button.getAttribute( `aria-controls` ) )?.getAttribute( `aria-label` ) ), `Plan` )
        await done.click()
        await page.waitForFunction( () => !document.querySelector( `[aria-label="Plan"]` ) )
    } )

    await step( `dormant queue: visible on the closed thread, edited through the dispatcher`, async () => {
        await go( page, `/t/th-closed-1` )
        await page.waitForSelector( `[aria-controls="queue-panel"]` )
        await page.click( `[aria-controls="queue-panel"]` )
        await page.waitForFunction( () => document.querySelector( `[aria-label="Queued messages"]` )?.textContent.includes( `Pick the meters back up tomorrow` ) )
        await page.click( `[aria-label="Queued messages"] li:first-child [aria-label="Remove"]` )
        const remove = await posted( request => request.path === `/api/host` && request.body?.kind === `queue` && request.body.op === `remove` )
        assert.equal( remove.body.thread_id, `th-closed-1` )
        assert.equal( remove.body.item_id, `q-dormant` )
        await page.waitForFunction( () => !document.querySelector( `[aria-label="Queued messages"] li` ) )
    } )

    await step( `side chat modal: opens unsent on the editable default, follow-up with context, kept when closed, Outdated after progress`, async () => {
        await go( page, `/t/th-ask` )
        const report_button = `button[aria-label^="Side chat"]`
        await page.waitForSelector( `[aria-label="Timeline"] [data-turn]` )
        // Where we're at: the current step holds the person's move in amber
        await open_where( page )
        await page.waitForSelector( `dialog[open] [role="note"]` )
        assert.match( await text_of( page, `dialog[open] [role="note"]` ), /compact or comfortable/ )

        // Its footer leads to the side chat, which opens as its own modal and asks nothing yet
        const before = fixture.requests.filter( request => request.path === `/api/sessions/bs-ask/report` ).length
        await click_text( page, `dialog[open] footer button`, `Side chat` )
        await page.waitForSelector( `dialog[open][aria-label="Side chat"]` )
        await wait( 300 )
        assert.equal( fixture.requests.filter( request => request.path === `/api/sessions/bs-ask/report` ).length, before )
        // The default question waits, focused and editable; sent as is it is a plain report
        assert.equal( await page.$eval( `[aria-label="Side chat question"]`, element => element.value ), `What's going on in this thread?` )
        assert.equal( await page.evaluate( () => document.activeElement?.getAttribute( `aria-label` ) ), `Side chat question` )
        // Selected, so typing replaces it
        assert.equal( await page.$eval( `[aria-label="Side chat question"]`, element => element.selectionEnd - element.selectionStart ), `What's going on in this thread?`.length )
        // A click into the already-focused opener places the caret (partial edits), then re-select for the next steps
        await page.click( `[aria-label="Side chat question"]` )
        assert.equal( await page.$eval( `[aria-label="Side chat question"]`, element => element.selectionEnd - element.selectionStart ), 0 )
        await page.$eval( `[aria-label="Side chat question"]`, element => element.select() )
        await page.click( `[aria-label="Send to side chat"]` )
        const first = await posted( request => request.path === `/api/sessions/bs-ask/report` )
        assert.equal( first.body.question, undefined )
        assert.match( first.body.request_id, /^[0-9a-f-]{36}$/ )
        await page.waitForSelector( `[aria-label="Suggested follow-ups"]`, { timeout: 8_000 } )
        const chat = await text_of( page, `[aria-label="Side chat messages"]` )
        for( const section of [ `Done`, `Happening now`, `Needs from you`, `Next`, `compact or comfortable` ] ) assert.match( chat, new RegExp( section ) )
        assert.match( await text_of( page, `dialog[open][aria-label="Side chat"]` ), /Opus 5\.5 · 14 s[\s\S]*Never sent to Claude in the session/ )

        // A suggested follow-up carries the question and the chat so far
        await click_text( page, `[aria-label="Suggested follow-ups"] button`, `Any risks?` )
        const follow = await posted( request => request.path === `/api/sessions/bs-ask/report` && request.body.question === `Any risks?` )
        assert.deepEqual( follow.body.context.map( entry => entry.role ), [ `user`, `assistant` ] )
        await page.waitForFunction( () => document.querySelector( `[aria-label="Side chat messages"]` ).textContent.includes( `390px` ), { timeout: 8_000 } )

        // A failed report says so and offers Retry
        await page.type( `[aria-label="Side chat question"]`, `Anything odd? [fail]` )
        await page.click( `[aria-label="Send to side chat"]` )
        await page.waitForSelector( `[aria-label="Side chat messages"] [role="alert"]`, { timeout: 8_000 } )
        assert.match( await text_of( page, `[aria-label="Side chat messages"] [role="alert"]` ), /timed out/ )

        // Closing keeps the chat: reopening asks nothing new
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )
        const asked = fixture.requests.filter( request => request.path === `/api/sessions/bs-ask/report` ).length
        await page.click( report_button )
        await page.waitForSelector( `dialog[open] [aria-label="Side chat messages"]` )
        assert.match( await text_of( page, `[aria-label="Side chat messages"]` ), /390px/ )
        await wait( 300 )
        assert.equal( fixture.requests.filter( request => request.path === `/api/sessions/bs-ask/report` ).length, asked )
        assert.equal( await page.$( `dialog[open] button[title^="The thread moved on"]` ), null )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )

        // A finished turn is real progress: the header icon and the modal say Outdated
        fixture.state.threads[ `th-ask` ].entries.push( { id: `outdated-1`, at: new Date().toISOString(), kind: `reply`, text: `Went with comfortable`, turn_id: `reply:outdated-1` } )
        fixture.touch_thread( `th-ask` )
        await page.waitForSelector( `button[aria-label="Side chat (outdated)"]`, { timeout: 8_000 } )
        assert.match( await text_of( page, `button[aria-label="Side chat (outdated)"]` ), /Outdated/ )
        await page.click( report_button )
        await click_text( page, `dialog[open] button`, `Outdated · New report` )
        const fresh = await posted( request => request.path === `/api/sessions/bs-ask/report` && request.body.question === undefined && request.body.request_id !== first.body.request_id )
        assert.equal( fresh.body.context?.length || 0, 0 )
        await page.waitForSelector( `[aria-label="Suggested follow-ups"]`, { timeout: 8_000 } )
        await page.waitForFunction( () => ![ ...document.querySelectorAll( `dialog[open] button` ) ].some( button => button.textContent.includes( `Outdated` ) ) )
        // The fresh report lands under the conversation; it doesn't wipe it
        assert.match( await text_of( page, `[aria-label="Side chat messages"]` ), /390px/ )

        // New chat clears the conversation and refills the default without asking
        const count = fixture.requests.filter( request => request.path === `/api/sessions/bs-ask/report` ).length
        await page.click( `dialog[open] button[aria-label="New chat"]` )
        await page.waitForFunction( () => !document.querySelector( `[aria-label="Side chat messages"]` ).textContent.trim() )
        assert.equal( await page.$eval( `[aria-label="Side chat question"]`, element => element.value ), `What's going on in this thread?` )
        assert.equal( fixture.requests.filter( request => request.path === `/api/sessions/bs-ask/report` ).length, count )
        await page.waitForFunction( () => document.activeElement?.getAttribute( `aria-label` ) === `Side chat question` )
        assert.equal( await page.$eval( `[aria-label="Side chat question"]`, element => element.selectionEnd - element.selectionStart ), `What's going on in this thread?`.length )

        // An edited opener is the question, with no chat context yet (typing replaces the selected default)
        await page.keyboard.type( `Is CI green?` )
        await page.click( `[aria-label="Send to side chat"]` )
        const opener = await posted( request => request.path === `/api/sessions/bs-ask/report` && request.body.question === `Is CI green?` )
        assert.equal( opener.body.context?.length || 0, 0 )
        await page.waitForSelector( `[aria-label="Suggested follow-ups"]`, { timeout: 8_000 } )
        await page.keyboard.press( `Escape` )
        await page.waitForSelector( `button[aria-label="Side chat"]` )

        // No report capability, no button (header or modal)
        await go( page, `/t/th-done` )
        await page.waitForSelector( `[aria-label="Timeline"] [data-turn]` )
        assert.equal( await page.$( report_button ), null )
        await open_where( page )
        await page.waitForSelector( `dialog[open][aria-label="Where we're at"]` )
        assert.doesNotMatch( await text_of( page, `dialog[open][aria-label="Where we're at"]` ), /Side chat/ )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )
    } )

    await step( `side chat: an opener cut off by a reload before the plain flag (2.41) retries as a plain report`, async () => {
        await go( page, `/t/th-ask` )
        await page.waitForSelector( `[aria-label="Timeline"] [data-turn]` )
        // What 2.41.1 kept for an ask an update reload cut off: the bubble, no answer, no flag
        await page.evaluate( () => sessionStorage.setItem( `babysit-keep:report:bs-ask`, JSON.stringify( [ { role: `user`, text: `What's going on in this thread?` } ] ) ) )
        await page.evaluate( () => sessionStorage.setItem( `babysit-keep:modal:th-ask`, JSON.stringify( `report` ) ) )
        // As an update reload leaves it (a plain reload starts fresh)
        await page.evaluate( () => sessionStorage.setItem( `babysit-resume`, JSON.stringify( { at: Date.now(), path: location.pathname, ui: {}, scroll: {}, focus: null } ) ) )
        await page.reload()
        await page.waitForSelector( `dialog[open][aria-label="Side chat"] [role="alert"]` )
        await click_text( page, `dialog[open] [role="alert"] button`, `Retry` )
        const retried = await posted( request => request.path === `/api/sessions/bs-ask/report` )
        assert.equal( retried.body.question, undefined )
        assert.deepEqual( retried.body.context || [], [] )
        await page.keyboard.press( `Escape` )
    } )

    await step( `side chat gear: edit the prompt, save to host prefs, reset to default`, async () => {
        await go( page, `/t/th-run` )
        await page.waitForSelector( `[aria-label="Timeline"] [data-turn]` )
        await page.click( `button[aria-label^="Side chat"]` )
        await page.waitForSelector( `dialog[open][aria-label="Side chat"]` )
        await page.click( `[aria-label="Send to side chat"]` )
        await page.waitForSelector( `[aria-label="Suggested follow-ups"]`, { timeout: 8_000 } )

        // The gear swaps the chat for the prompt editor, prefilled with the default
        await page.click( `dialog[open] button[aria-label="Edit side chat prompt"]` )
        await page.waitForSelector( `dialog[open][aria-label="Side chat prompt"] textarea` )
        const prompt = `dialog[open] textarea#report-prompt`
        assert.match( await page.$eval( prompt, element => element.value ), /^You brief a busy person/ )
        assert.match( await text_of( page, `dialog[open] form label` ), /Instructions · all threads\s*Default$/ )
        assert.equal( await page.$eval( `dialog[open] form button[type="submit"]`, element => element.disabled ), true )
        // bs-run's monitor reads custom prompts: no restart notice
        assert.doesNotMatch( await text_of( page, `dialog[open] form` ), /predates custom prompts/ )

        // A draft survives the gear and ✕; the badge keeps saying what reports use (Default)
        await page.$eval( prompt, element => element.select() )
        await page.keyboard.type( `Answer like a pirate.` )
        assert.match( await text_of( page, `dialog[open] form label` ), /Default/ )
        await page.click( `dialog[open] button[aria-label="Edit side chat prompt"]` )
        await page.waitForSelector( `dialog[open] [aria-label="Side chat messages"]` )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )
        await page.click( `button[aria-label^="Side chat"]` )
        await page.click( `dialog[open] button[aria-label="Edit side chat prompt"]` )
        await page.waitForFunction( css => document.querySelector( css )?.value === `Answer like a pirate.`, { timeout: 5_000 }, prompt )

        // Save: one host prefs patch, back on the chat, and the report is Outdated (new prompt)
        await page.click( `dialog[open] form button[type="submit"]` )
        await page.waitForSelector( `dialog[open][aria-label="Side chat"] [aria-label="Side chat messages"]` )
        const saved = await posted( request => request.path === `/api/host` && request.body?.kind === `prefs` && request.body.patch?.report_prompt === `Answer like a pirate.` )
        assert.deepEqual( Object.keys( saved.body.patch ), [ `report_prompt` ] )
        await page.waitForSelector( `dialog[open] button[title^="The thread moved on"]`, { timeout: 8_000 } )

        // Reopening shows the saved prompt; Reset + Save stores null (the default)
        await page.click( `dialog[open] button[aria-label="Edit side chat prompt"]` )
        await page.waitForFunction( css => document.querySelector( css )?.value === `Answer like a pirate.`, { timeout: 5_000 }, prompt )
        assert.match( await text_of( page, `dialog[open] form label` ), /Custom/ )
        await click_text( page, `dialog[open] form button`, `Reset to default` )
        assert.match( await page.$eval( prompt, element => element.value ), /^You brief a busy person/ )
        await page.click( `dialog[open] form button[type="submit"]` )
        await posted( request => request.path === `/api/host` && request.body?.kind === `prefs` && request.body.patch?.report_prompt === null )
        // Let the fake dispatcher apply both saves first: a remote write landing between
        // them is (correctly) overwritten by our later null, and the test would race it
        const settle_by = Date.now() + 5_000
        const pending_prefs = () => fixture.state.results.filter( result => result.kind === `prefs` && result.state === `claimed` )
        while( pending_prefs().length ) {
            if( Date.now() > settle_by ) throw new Error( `prefs saves never settled: ${ pending_prefs().map( result => result.request_id ).join( `, ` ) }` )
            await wait( 50 )
        }
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )

        // Another device saves while the editor is open: an untouched draft follows it
        await page.click( `button[aria-label^="Side chat"]` )
        await page.click( `dialog[open] button[aria-label="Edit side chat prompt"]` )
        await page.waitForFunction( css => /^You brief a busy person/.test( document.querySelector( css )?.value || `` ), { timeout: 5_000 }, prompt )
        fixture.remote_prefs( { report_prompt: `From the phone.` } )
        await page.waitForFunction( css => document.querySelector( css )?.value === `From the phone.`, { timeout: 8_000 }, prompt )
        assert.equal( await page.$eval( `dialog[open] form button[type="submit"]`, element => element.disabled ), true )
        await click_text( page, `dialog[open] form button`, `Cancel` )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )

        // An edited draft is kept when another device saves; a notice offers theirs
        await page.click( `button[aria-label^="Side chat"]` )
        await page.waitForSelector( `dialog[open] [aria-label="Side chat messages"]` )
        await page.type( `dialog[open] input[aria-label="Side chat question"]`, `half typed` )
        await page.click( `dialog[open] button[aria-label="Edit side chat prompt"]` )
        await page.waitForSelector( prompt )
        await page.$eval( prompt, element => element.select() )
        await page.keyboard.type( `Mine.` )
        fixture.remote_prefs( { report_prompt: `Theirs.` } )
        await page.waitForFunction( () => document.querySelector( `dialog[open] form` ).textContent.includes( `Changed on another device` ), { timeout: 8_000 } )
        assert.equal( await page.$eval( prompt, element => element.value ), `Mine.` )
        await click_text( page, `dialog[open] form button`, `use theirs` )
        await page.waitForFunction( css => document.querySelector( css )?.value === `Theirs.`, {}, prompt )
        // Cancel: back on the chat, the half-typed follow-up still there
        await click_text( page, `dialog[open] form button`, `Cancel` )
        assert.equal( await page.$eval( `dialog[open] input[aria-label="Side chat question"]`, element => element.value ), `half typed` )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )

        // An older monitor (bs-ask) says its reports keep the default until restarted
        await go( page, `/t/th-ask` )
        await page.waitForSelector( `[aria-label="Timeline"] [data-turn]` )
        await page.click( `button[aria-label^="Side chat"]` )
        await page.click( `dialog[open] button[aria-label="Edit side chat prompt"]` )
        await page.waitForSelector( `dialog[open] textarea#report-prompt` )
        assert.match( await text_of( page, `dialog[open] form` ), /predates custom prompts/ )
        // Cancel goes back to the chat; closing and reopening starts on the chat
        await click_text( page, `dialog[open] form button`, `Cancel` )
        await page.waitForSelector( `dialog[open] [aria-label="Side chat messages"]` )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )
    } )

    await step( `where we're at: Refresh spins until the new summary lands (desktop modal and phone sheet)`, async () => {
        await go( page, `/t/th-run` )
        const sheet = `dialog[open][aria-label="Where we're at"]`
        await page.waitForSelector( `[aria-label="Timeline"] [data-turn]` )
        await open_where( page )
        await page.waitForSelector( `${ sheet } [aria-label="Refresh summary"]` )
        assert.match( await page.$eval( `${ sheet } [aria-label="Refresh summary"]`, element => element.title ), /^Refresh now · updated 4m ago$/ )
        await page.click( `${ sheet } [aria-label="Refresh summary"]` )
        await posted( request => request.path === `/api/sessions/bs-run/actions` && request.body.action === `summarize` )
        await page.waitForSelector( `${ sheet } [aria-label="Refreshing summary"][disabled]` )
        await page.waitForFunction( css => document.querySelector( `${ css } footer p` )?.textContent === `Refreshing…` || document.querySelector( css )?.textContent.includes( `Refreshed at` ), {}, sheet )
        await page.waitForFunction( css => document.querySelector( css ).textContent.includes( `Refreshed at` ), { timeout: 8_000 }, sheet )
        await page.waitForSelector( `${ sheet } [aria-label="Refresh summary"]:not([disabled])` )
        await page.waitForFunction( css => /^Updated \d{1,2}:\d{2}.* · just now$/.test( document.querySelector( `${ css } footer p` )?.textContent || `` ), {}, sheet )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )

        // Phone: the same menu item opens a bottom sheet, no strip under the header
        const phone = await open_page( { width: 390, height: 844, mobile: true } )
        await go( phone, `/t/th-ask` )
        await phone.waitForSelector( `[aria-label="Timeline"] [data-turn]` )
        assert.equal( await phone.$( `section[aria-label="Where we're at"]` ), null )
        await open_where( phone )
        await phone.waitForSelector( `${ sheet } [aria-label="Refresh summary"]` )
        assert.match( await text_of( phone, `${ sheet } footer p` ), /6m ago/ )
        assert.equal( await phone.evaluate( () => document.documentElement.scrollWidth <= innerWidth ), true )
        await phone.click( `${ sheet } [aria-label="Refresh summary"]` )
        await posted( request => request.path === `/api/sessions/bs-ask/actions` && request.body.action === `summarize` )
        await phone.waitForFunction( css => document.querySelector( css ).textContent.includes( `Refreshed at` ), { timeout: 8_000 }, sheet )
        await phone.waitForFunction( css => /Updated \d{1,2}:\d{2}.* · just now/.test( document.querySelector( `${ css } footer p` )?.textContent || `` ), {}, sheet )
        await phone.close()
    } )

    await step( `loop: runs are numbered cards`, async () => {
        await go( page, `/t/th-wait` )
        // [data-turn] alone can still be the previous thread's: wait for this one's runs
        await page.waitForFunction( () => document.querySelector( `[aria-label="Timeline"]` )?.textContent.includes( `Run 1` ) )
        const timeline = await text_of( page, `[aria-label="Timeline"]` )
        for( const run of [ `Run 1`, `Run 2`, `Run 3`, `Loop: Continue with LOOP.md`, `Loop run sent` ] ) assert.match( timeline, new RegExp( run ) )
        // The fourth run replied `idle`: muted by default (host prefs), folded into one quiet line
        assert.doesNotMatch( timeline, /Run 4/ )
        // Your `continue` (muted) leaves the reply's card; the reply stays
        assert.match( timeline, /1 muted reply/ )
        assert.match( timeline, /React 20 still waits/ )
        assert.doesNotMatch( timeline, /You:\s*continue/ )
    } )

    await step( `muted: Test names the pattern; adding one folds replies already on screen`, async () => {
        await go( page, `/t/th-wait` )
        const timeline = `[aria-label="Timeline"]`
        await page.waitForFunction( css => document.querySelector( css )?.textContent.includes( `React 20 still waits` ), {}, timeline )

        await page.click( `[aria-label="Settings"]` )
        await page.waitForFunction( () => document.querySelector( `#settings` )?.open )
        await click_text( page, `#settings nav button`, `Muted` )
        const field = `#muted-test`
        const verdict = expected => page.waitForFunction( wanted => {
            const output = document.querySelector( `#settings output[data-verdict]` )
            return output && `${ output.dataset.verdict }: ${ output.textContent }` === wanted
        }, { timeout: 3_000 }, expected )
        const retype = async text => {
            await page.$eval( field, element => element.select() )
            await page.type( field, text )
        }

        // Saved patterns: the literal `idle`, not a sentence with idle in it
        await page.type( field, `idle` )
        await verdict( `match: Matches idle.` )
        await page.type( field, ` again` )
        await verdict( `none: No match.` )

        // A pattern being typed is tried too, also next to a saved match
        await page.type( `[aria-label="Mute replies and messages that say"]`, `/still waits/` )
        await retype( `Checked again: React 20 still waits on your call.` )
        await verdict( `match: Matches /still waits/ once you add it.` )
        await retype( `idle` )
        await verdict( `match: Matches idle; /still waits/ wouldn't.` )
        await retype( `nothing here` )
        await verdict( `none: No match; /still waits/ wouldn't either.` )
        await retype( `Checked again: React 20 still waits on your call.` )

        // Adding it folds the reply already in the open thread, no reload (th-wait already folds one `idle` run)
        await page.click( `#settings form button[type="submit"]` )
        await posted( request => request.body?.kind === `prefs` && request.body.patch?.muted?.includes( `/still waits/` ) )
        await verdict( `match: Matches /still waits/.` )
        await page.waitForFunction( css => !document.querySelector( css ).textContent.includes( `React 20 still waits` ), {}, timeline )
        assert.match( await text_of( page, timeline ), /2 muted replies/ )

        // Unmuting (once the save settles) brings it straight back
        const unmute = `#settings [aria-label="Unmute /still waits/"]:not([disabled])`
        await page.waitForSelector( unmute )
        await page.click( unmute )
        await posted( request => request.body?.kind === `prefs` && Array.isArray( request.body.patch?.muted ) && !request.body.patch.muted.includes( `/still waits/` ) )
        await page.waitForFunction( css => document.querySelector( css ).textContent.includes( `React 20 still waits` ), {}, timeline )
        // th-wait's own `idle` run stays folded: one muted reply, as before
        assert.match( await text_of( page, timeline ), /1 muted reply/ )
        await page.$eval( field, element => element.select() )
        await page.keyboard.press( `Backspace` )
        await page.waitForFunction( () => document.querySelector( `#settings output[data-verdict]` ).dataset.verdict === `` )
        await page.click( `[aria-label="Close settings"]` )
    } )

    await step( `ask: respond from the thread, delivered on idle`, async () => {
        await go( page, `/t/th-ask` )
        await page.waitForSelector( `[aria-label="Note from the agent"]` )
        // One ask, once: the card, no duplicate "Asked:" line in the stream
        assert.doesNotMatch( await text_of( page, `[aria-label="Timeline"]` ), /Asked:/ )
        assert.match( await text_of( page, `[aria-label="Note from the agent"]` ), /Claude asks/ )
        await click_text( page, `[aria-label="Note from the agent"] button`, `Respond` )
        await page.waitForSelector( `textarea[aria-label="Answer"]` )
        await page.type( `textarea[aria-label="Answer"]`, `Comfortable by default` )
        await click_text( page, `button`, `Answer on idle` )
        const answer = await posted( request => request.body?.kind === `ask` )
        assert.deepEqual( { ask_id: answer.body.ask_id, op: answer.body.op, text: answer.body.text, deliver: answer.body.deliver }, { ask_id: `ask-density`, op: `respond`, text: `Comfortable by default`, deliver: `idle` } )
        await page.waitForFunction( () => !document.querySelector( `[aria-label="Note from the agent"]` ) )
    } )

    // ── Artifacts ───────────────────────────────────────────────────

    const PAGE = `0a7e5d1c3b9f4e2d8c6a1b0f9e8d7c6b`
    const CSV = `c5f0a1b2c3d4e5f60718293a4b5c6d7e`
    const FOLDER = `f01de2a3b4c5d6e7f8091a2b3c4d5e6f`
    const PUBLIC = `9b8a7f6e5d4c3b2a1908f7e6d5c4b3a2`
    // Click inside a sandboxed page. Chrome moves it to a process of its own while it
    // loads, and a handle from before that never answers: look the frame up on each try
    const click_in_artifact = async ( tab, selector ) => {
        const deadline = Date.now() + 20_000
        while( Date.now() < deadline ) {
            const frame = tab.frames().find( candidate => candidate.url().includes( `/~` ) )
            const clicked = frame?.evaluate( css => {
                const button = document.querySelector( css )
                button?.click()
                return Boolean( button )
            }, selector ).catch( () => false )
            if( await Promise.race( [ clicked, wait( 1_000 ) ] ) ) return
            await wait( 50 )
        }
        throw new Error( `No ${ selector } in the artifact` )
    }
    const close_dialog = label => page.click( `dialog[open][aria-label="${ label }"] > header [aria-label="Close"]` )
    const no_dialog = label => page.waitForFunction( name => !document.querySelector( `dialog[open][aria-label="${ name }"]` ), {}, label )

    await step( `artifacts: stream card opens a sandboxed viewer; a saved pick submits exactly that`, async () => {
        await go( page, `/t/th-ask` )
        const card = `[aria-label="Timeline"] li[data-artifact="${ PAGE }"]`
        await page.waitForSelector( card )
        assert.match( await text_of( page, card ), /Density options.*Page · /s )
        assert.match( await page.$eval( `[aria-label="Timeline"] li[data-artifact="${ CSV }"] a[download]`, link => link.getAttribute( `href` ) ), new RegExp( `^/a/${ CSV }/usage\\.csv\\?download$` ) )
        // The ask made with the page offers it
        assert.match( await text_of( page, `[aria-label="Note from the agent"]` ), /Open page/ )

        // Open is a new tab by default (an answer page's is the viewer, whole-tab); Open here is the in-app viewer
        const tab = await page.$eval( `${ card } a[target="_blank"]`, link => [ link.textContent, link.getAttribute( `href` ), link.rel ] )
        assert.deepEqual( tab, [ `Open`, `/artifact/${ PAGE }`, `noopener` ] )
        const opened = new Promise( resolve => browser.once( `targetcreated`, resolve ) )
        await page.click( `${ card } a[target="_blank"]` )
        const target = await opened
        assert.match( target.url(), new RegExp( `/artifact/${ PAGE }$` ) )
        await ( await target.page() )?.close()
        assert.ok( !await page.$( `dialog[open][aria-label="Density options"]` ), `Open leaves the in-app viewer shut` )
        await page.click( `${ card } [aria-label="Open here"]` )
        const frame_element = await page.waitForSelector( `dialog[open][aria-label="Density options"] iframe` )
        const sandbox = await frame_element.evaluate( frame => frame.getAttribute( `sandbox` ) )
        assert.match( sandbox, /allow-scripts/ )
        assert.doesNotMatch( sandbox, /allow-same-origin/ )
        assert.equal( await frame_element.evaluate( frame => frame.getAttribute( `src` ) ), `/a/${ PAGE }/` )
        assert.match( await text_of( page, `dialog[open][aria-label="Density options"]` ), /Made by an AI agent · not reviewed by Babysit/ )

        // The page saves through postMessage; the viewer offers Submit with the exact JSON
        const deadline = Date.now() + 5_000
        let frame = null
        while( !frame && Date.now() < deadline ) {
            frame = page.frames().find( candidate => candidate.url().includes( `/a/${ PAGE }/~` ) )
            if( !frame ) await wait( 50 )
        }
        assert.ok( frame, `the artifact frame loaded` )
        await ( await frame.waitForSelector( `#pick-a` ) ).click()
        await page.waitForSelector( `[aria-label="Answers ready"]` )

        // A refused submit keeps the answers, ready for a retry
        const refuse = request => request.method() === `POST` && new URL( request.url() ).pathname === `/api/host`
            ? request.respond( { status: 400, contentType: `application/json`, body: JSON.stringify( { error: `Refused for the test` } ) } )
            : request.continue()
        await page.setRequestInterception( true )
        page.on( `request`, refuse )
        await page.click( `[data-submit]` )
        await page.click( `[data-confirm]` )
        await page.waitForFunction( () => /Refused for the test/.test( document.body.textContent ) )
        page.off( `request`, refuse )
        await page.setRequestInterception( false )
        await page.waitForSelector( `[aria-label="Answers ready"] [data-submit]` )

        await page.click( `[data-submit]` )
        assert.deepEqual( JSON.parse( await text_of( page, `[data-code]` ) ), { pick: `A` } )
        await page.click( `[data-confirm]` )
        const submit = await posted( request => request.body?.kind === `artifact` && request.body.op === `submit` )
        assert.deepEqual( { artifact_id: submit.body.artifact_id, payload: submit.body.payload }, { artifact_id: PAGE, payload: { pick: `A` } } )
        await page.waitForSelector( `[aria-label="Answers submitted"]` )

        // A new save after submitting offers Update answers, which resubmits
        await ( await frame.waitForSelector( `#pick-b` ) ).click()
        await page.waitForSelector( `[aria-label="Answers ready"] [data-submit]` )
        assert.match( await text_of( page, `[aria-label="Answers ready"] [data-submit]` ), /Update answers/ )
        await page.click( `[data-submit]` )
        await page.click( `[data-confirm]` )
        const update = await posted( request => request.body?.kind === `artifact` && request.body.op === `submit` && request.body.payload?.pick === `B` )
        assert.equal( update.body.artifact_id, PAGE )
        await page.waitForSelector( `[aria-label="Answers submitted"]` )
        await close_dialog( `Density options` )
        await no_dialog( `Density options` )
    } )

    await step( `artifacts: an answer page in its own tab submits too, from the CLI's link and a raw one`, async () => {
        const tab = await browser.newPage()
        tab.on( `pageerror`, error => errors.push( error.message ) )
        await tab.setViewport( { width: 1280, height: 820 } )

        // What `babysit artifact --ask` prints, then the raw address
        await tab.goto( `${ fixture.origin }/?artifact=${ PAGE }`, { waitUntil: `networkidle2` } )
        await tab.waitForSelector( `[data-own-tab] iframe` )
        assert.equal( new URL( tab.url() ).pathname, `/artifact/${ PAGE }` )
        // Capped: puppeteer sometimes never settles this one, past its own timeout too. The new document decides
        await tab.evaluate( () => window.previous_page = true )
        await Promise.race( [ tab.goto( `${ fixture.origin }/a/${ PAGE }/`, { waitUntil: `networkidle2` } ).catch( () => {} ), wait( 10_000 ) ] )
        await tab.waitForFunction( () => !window.previous_page && document.querySelector( `[data-own-tab] iframe` ) )

        // The whole tab is the viewer: its own address and title, no sidebar or sheet
        const frame_element = await tab.waitForSelector( `[data-own-tab] iframe` )
        assert.equal( new URL( tab.url() ).pathname, `/artifact/${ PAGE }` )
        await tab.waitForFunction( () => document.title === `Density options` )
        assert.equal( await tab.$( `[data-sidebar], dialog[open], [data-own-tab] [aria-label="New tab"]` ), null )
        assert.doesNotMatch( await frame_element.evaluate( frame => frame.getAttribute( `sandbox` ) ), /allow-same-origin/ )

        await click_in_artifact( tab, `#pick-b` )
        await tab.waitForSelector( `[aria-label="Answers ready"] [data-submit]` )

        // App shortcuts are off: ⌘B (the board) would leave the page and drop the answers
        await tab.focus( `[data-submit]` )
        await tab.keyboard.down( COMMAND )
        await tab.keyboard.press( `b` )
        await tab.keyboard.up( COMMAND )
        assert.equal( new URL( tab.url() ).pathname, `/artifact/${ PAGE }` )

        await tab.click( `[data-submit]` )
        assert.deepEqual( JSON.parse( await text_of( tab, `[data-code]` ) ), { pick: `B` } )
        assert.equal( host_posts( `artifact` ).length, 0, `nothing is sent before the confirm` )
        await tab.click( `[data-confirm]` )
        const submit = await posted( request => request.body?.kind === `artifact` && request.body.op === `submit` )
        assert.deepEqual( { artifact_id: submit.body.artifact_id, payload: submit.body.payload }, { artifact_id: PAGE, payload: { pick: `B` } } )
        await tab.waitForSelector( `[aria-label="Answers submitted"]` )

        // A reload keeps the page
        await tab.reload( { waitUntil: `networkidle2` } )
        await tab.waitForSelector( `[data-own-tab] iframe` )

        // Published after this browser's cached snapshot: "Opening…" until the host's list arrives, not "deleted"
        await tab.evaluateOnNewDocument( () => {
            // The sandboxed frame has no localStorage
            if( window !== window.top ) return
            for( const key of Object.keys( localStorage ) ) {
                const cached = localStorage.getItem( key )
                if( !cached.includes( `"artifacts":{` ) ) continue
                const snapshot = JSON.parse( cached )
                snapshot.artifacts.artifacts = []
                localStorage.setItem( key, JSON.stringify( snapshot ) )
                window.cache_emptied = true
            }
        } )
        let release = null
        const held = new Promise( resolve => release = resolve )
        const hold = request => new URL( request.url() ).pathname === `/api/artifacts` ? held.then( () => request.continue() ) : request.continue()
        await tab.setRequestInterception( true )
        tab.on( `request`, hold )
        await tab.reload( { waitUntil: `domcontentloaded` } )
        await tab.waitForFunction( () => window.cache_emptied && /Opening…/.test( document.querySelector( `main` )?.textContent ) )
        await wait( 500 )
        assert.doesNotMatch( await text_of( tab ), /was deleted/ )
        release()
        await tab.waitForSelector( `[data-own-tab] iframe` )
        tab.off( `request`, hold )
        await tab.setRequestInterception( false )

        // Really unknown: say so
        await tab.goto( `${ fixture.origin }/artifact/${ `0`.repeat( 32 ) }`, { waitUntil: `networkidle2` } )
        await tab.waitForFunction( () => /was deleted, or isn't published yet/.test( document.body.textContent ) )
        await tab.close()
        await page.bringToFront()
    } )

    await step( `artifacts: ⋯ lists the thread's artifacts, newest first; Delete confirms and posts`, async () => {
        await go( page, `/t/th-ask` )
        // Neither has an icon in the header: both live in ⋯
        assert.equal( await page.$( `header [aria-label^="Artifacts"], header [aria-label^="Search thread"]` ), null )
        await from_menu( page, () => click_menu( page, `[aria-label="Thread actions"]` ), `[data-item="artifacts"]` )
        await page.waitForSelector( `dialog[open][aria-label="Artifacts"] li[data-artifact]` )
        const rows = await page.$$eval( `dialog[open][aria-label="Artifacts"] li[data-artifact]`, items => items.map( item => [ item.dataset.artifact, item.querySelector( `[data-status]` )?.textContent || `` ] ) )
        assert.deepEqual( rows, [ [ PAGE, `Answers wanted` ], [ CSV, `Public` ], [ FOLDER, `` ] ] )
        const tab = await page.$eval( `dialog[open] li[data-artifact="${ PAGE }"] a[target="_blank"]`, link => [ link.textContent, link.getAttribute( `href` ), link.rel ] )
        assert.deepEqual( tab, [ `Open`, `/artifact/${ PAGE }`, `noopener` ] )
        // Only pages that want answers need the viewer around them
        assert.equal( await page.$eval( `dialog[open] li[data-artifact="${ FOLDER }"] a[target="_blank"]`, link => link.getAttribute( `href` ) ), `/a/${ FOLDER }/` )

        // Open is a new tab and leaves the viewer shut; Open here is the in-app viewer
        const opened = browser.waitForTarget( target => target.type() === `page` && target.url().endsWith( `/artifact/${ PAGE }` ), { timeout: 10_000 } )
        await page.click( `dialog[open] li[data-artifact="${ PAGE }"] a[target="_blank"]` )
        const opened_tab = await ( await opened ).page()
        await opened_tab.waitForSelector( `[data-own-tab] iframe` )
        await opened_tab.close()
        await page.bringToFront()
        assert.ok( !await page.$( `dialog[open][aria-label="Density options"]` ), `Open leaves the in-app viewer shut` )
        await page.click( `dialog[open] li[data-artifact="${ PAGE }"] [aria-label="Open here"]` )
        await page.waitForSelector( `dialog[open][aria-label="Density options"] iframe` )
        await close_dialog( `Density options` )
        await no_dialog( `Density options` )

        await page.click( `dialog[open] li[data-artifact="${ CSV }"] [aria-label="Delete"]` )
        await page.waitForSelector( `[data-confirm]` )
        await page.click( `[data-confirm]` )
        const deleted = await posted( request => request.body?.kind === `artifact` && request.body.op === `delete` )
        assert.equal( deleted.body.artifact_id, CSV )
        await page.waitForFunction( id => !document.querySelector( `dialog[open] li[data-artifact="${ id }"]` ), {}, CSV )
        // The stream keeps the record, muted
        await page.waitForSelector( `[aria-label="Timeline"] li[data-artifact="${ CSV }"][data-state="deleted"]` )
        await close_dialog( `Artifacts` )
        await no_dialog( `Artifacts` )
    } )

    await step( `artifacts: a folder without index.html lists every file with its own download`, async () => {
        await go( page, `/t/th-ask?artifact=${ FOLDER }` )
        await page.waitForSelector( `dialog[open][aria-label="Run logs"] [aria-label="Files"] li` )
        const files = await page.$$eval( `dialog[open][aria-label="Run logs"] [aria-label="Files"] li`, items => items.map( item => [ item.querySelector( `code` ).textContent, item.querySelector( `a[download]` ).getAttribute( `href` ) ] ) )
        assert.deepEqual( files, [
            [ `logs/run #1.txt`, `/a/${ FOLDER }/logs/run%20%231.txt?download` ],
            [ `logs/summary.txt`, `/a/${ FOLDER }/logs/summary.txt?download` ],
        ] )
        // Each link really serves that file
        const body = await page.evaluate( href => fetch( href ).then( response => response.text() ), files[ 0 ][ 1 ] )
        assert.equal( body, `run 1: ok\n` )
        await close_dialog( `Run logs` )
        await no_dialog( `Run logs` )
    } )

    await step( `artifacts: ?artifact= opens the viewer; Make public shows files, defaults to 7 days, posts the version`, async () => {
        await go( page, `/t/th-ask?artifact=${ PAGE }` )
        await page.waitForSelector( `dialog[open][aria-label="Density options"] iframe` )
        await page.click( `dialog[open][aria-label="Density options"] [aria-label="Make public"]` )
        await page.waitForSelector( `dialog[open][aria-label="Make public"]` )
        const dialog = await text_of( page, `dialog[open][aria-label="Make public"]` )
        assert.match( dialog, /Anyone with the link can view and download this/ )
        assert.match( dialog, /index\.html/ )
        assert.match( dialog, /1 file · / )
        assert.equal( await page.$eval( `dialog[open][aria-label="Make public"] [role="radio"][aria-checked="true"]`, radio => radio.textContent ), `7 days` )
        assert.match( await text_of( page, `[data-expires]` ), /^Until / )

        await page.click( `[data-make-public]` )
        const made = await posted( request => request.body?.kind === `artifact` && request.body.op === `publicize` )
        assert.deepEqual( { artifact_id: made.body.artifact_id, version: made.body.version, expiry: made.body.expiry }, { artifact_id: PAGE, version: fixture.state.artifacts.find( artifact => artifact.id === PAGE ).version, expiry: `7d` } )
        await page.waitForSelector( `dialog[open][aria-label="Public link"] [data-public-link]` )
        assert.match( await text_of( page, `[data-public-link]` ), new RegExp( `^${ fixture.origin }/p/[0-9a-f]{32}/$` ) )
        await close_dialog( `Public link` )
        await close_dialog( `Density options` )
        await no_dialog( `Density options` )
    } )

    await step( `artifacts: the stream card shares too — Make public on a private one, Public link once shared`, async () => {
        // The step above made the page public: private again
        fixture.state.public = fixture.state.public.filter( link => link.artifact_id !== PAGE )
        await go( page, `/t/th-ask` )
        const share_of = id => `[aria-label="Timeline"] li[data-artifact="${ id }"] [data-share]`

        // Private page: the same review dialog as the viewer's
        await page.waitForSelector( `${ share_of( PAGE ) }[aria-label="Make public"]` )
        await page.click( share_of( PAGE ) )
        await page.waitForSelector( `dialog[open][aria-label="Make public"]` )
        assert.match( await text_of( page, `dialog[open][aria-label="Make public"]` ), /index\.html/ )
        await close_dialog( `Make public` )
        await no_dialog( `Make public` )

        // Already public: the card opens the live link
        assert.equal( await page.$eval( share_of( CSV ), button => button.getAttribute( `aria-label` ) ), `Public link` )
        await page.click( share_of( CSV ) )
        await page.waitForSelector( `dialog[open][aria-label="Public link"] [data-public-link]` )
        await close_dialog( `Public link` )
        await no_dialog( `Public link` )
    } )

    await step( `artifacts: a link password — generated, posted, shown once, then replaced from Settings`, async () => {
        // The page's link from the steps above goes first: Make public again
        fixture.state.public = fixture.state.public.filter( link => link.artifact_id !== PAGE )
        await go( page, `/t/th-ask?artifact=${ PAGE }` )
        await page.waitForSelector( `dialog[open][aria-label="Density options"] [aria-label="Make public"]` )
        await page.click( `dialog[open][aria-label="Density options"] [aria-label="Make public"]` )
        const dialog = `dialog[open][aria-label="Make public"]`
        await page.waitForSelector( `${ dialog } [role="switch"]` )
        assert.equal( await page.$( `${ dialog } [data-link-password]` ), null )
        await page.evaluate( selector => document.querySelector( selector ).click(), `${ dialog } [role="switch"]` )
        await page.waitForSelector( `${ dialog } [data-link-password]` )
        const suggested = await page.$eval( `${ dialog } [data-link-password]`, input => input.value )
        assert.match( suggested, /^([a-z]+-){3}\d{2}$/ )
        assert.match( await text_of( page, dialog ), /Anyone with the link and the password/ )

        // Too short: no publishing
        const type_over = async text => {
            await page.$eval( `${ dialog } [data-link-password]`, input => input.select() )
            await page.type( `${ dialog } [data-link-password]`, text )
        }
        await type_over( `short` )
        assert.equal( await page.$eval( `[data-make-public]`, button => button.disabled ), true )
        await type_over( `correct horse battery` )
        await page.click( `[data-make-public]` )
        const made = await posted( request => request.body?.op === `publicize` && request.body.password )
        assert.equal( made.body.password, `correct horse battery` )
        await page.waitForSelector( `dialog[open][aria-label="Public link"] [data-shown-password]` )
        assert.equal( await text_of( page, `[data-shown-password]` ), `correct horse battery` )
        await page.waitForSelector( `[data-copy-both]` )
        await close_dialog( `Public link` )
        await close_dialog( `Density options` )
        await no_dialog( `Density options` )
        assert.doesNotMatch( await page.evaluate( () => JSON.stringify( { ...localStorage } ) ), /correct horse/ )

        // Reopened: the password is gone for good; the switch stays as it was left
        await page.click( `[aria-label="Timeline"] li[data-artifact="${ PAGE }"] [data-share]` )
        await page.waitForSelector( `dialog[open][aria-label="Public link"] [data-protect]` )
        assert.equal( await page.$( `[data-shown-password]` ), null )
        await close_dialog( `Public link` )
        await no_dialog( `Public link` )
        assert.equal( await page.evaluate( () => localStorage.getItem( `babysit-link-password` ) ), `1` )

        // The host takes it but its reply gets lost: the password still ends up on screen
        await page.evaluate( body => fetch( `/api/host`, { method: `POST`, headers: { 'Content-Type': `application/json` }, body } ), JSON.stringify( {
            protocol: 1, kind: `public_link`, op: `revoke`, public_id: fixture.state.public.find( candidate => candidate.artifact_id === PAGE ).public_id,
        } ) )
        await page.waitForSelector( `[aria-label="Timeline"] li[data-artifact="${ PAGE }"] [data-share][aria-label="Make public"]` )
        await page.click( `[aria-label="Timeline"] li[data-artifact="${ PAGE }"] [data-share]` )
        await page.waitForSelector( `${ dialog } [data-link-password]` )
        const lost = await page.$eval( `${ dialog } [data-link-password]`, input => input.value )
        await page.evaluate( () => {
            const real = window.fetch
            window.fetch = async ( path, options ) => {
                const reply = await real( path, options )
                if( path !== `/api/host` ) return reply
                window.fetch = real
                throw new TypeError( `Failed to fetch` )
            }
        } )
        await page.click( `[data-make-public]` )
        await page.waitForFunction( wanted => document.querySelector( `[data-shown-password]` )?.textContent === wanted, {}, lost )
        // Error toasts stay until dismissed: none may claim it failed
        assert.doesNotMatch( await text_of( page, `[role="status"][aria-live]` ), /Failed to fetch/ )
        await close_dialog( `Public link` )
        await no_dialog( `Public link` )

        const link = fixture.state.public.find( candidate => candidate.artifact_id === PAGE )
        await go( page, `/` )
        await page.click( `[aria-label="Settings"]` )
        await click_text( page, `#settings nav button`, `Public links` )
        const row = `#settings li[data-public="${ link.public_id }"]`
        await page.waitForSelector( row )
        assert.match( await text_of( page, row ), /Password · Created/ )
        await page.click( `${ row } [aria-label="Set new password"]` )
        await page.waitForSelector( `dialog[open][aria-label="Set new password"] [data-set-password]` )
        await page.focus( `[data-link-password]` )
        await page.keyboard.press( `Enter` )
        const changed = await posted( request => request.body?.op === `protect` )
        assert.equal( changed.body.public_id, link.public_id )
        await page.waitForSelector( `dialog[open][aria-label="Password set"] [data-shown-password]` )
        assert.equal( await text_of( page, `[data-shown-password]` ), changed.body.password )
        await close_dialog( `Password set` )
        await page.click( `[aria-label="Close settings"]` )
        fixture.state.public = fixture.state.public.filter( candidate => candidate !== link )
        await page.evaluate( () => localStorage.removeItem( `babysit-link-password` ) )
    } )

    await step( `settings: Public links lists live links; Revoke confirms and posts`, async () => {
        await go( page, `/` )
        await page.click( `[aria-label="Settings"]` )
        await click_text( page, `#settings nav button`, `Public links` )
        await page.waitForSelector( `#settings li[data-public="${ PUBLIC }"]` )
        assert.match( await text_of( page, `#settings li[data-public="${ PUBLIC }"]` ), /Token usage by repo.*Created .* ago · expires in 5d/s )
        await page.click( `#settings li[data-public="${ PUBLIC }"] [aria-label="Revoke"]` )
        await page.waitForSelector( `[data-confirm]` )
        await page.click( `[data-confirm]` )
        const revoked = await posted( request => request.body?.kind === `public_link` )
        assert.deepEqual( { public_id: revoked.body.public_id, op: revoked.body.op }, { public_id: PUBLIC, op: `revoke` } )
        await page.waitForFunction( () => /No public links/.test( document.querySelector( `#settings` ).textContent ) )
        await page.click( `[aria-label="Close settings"]` )
    } )

    await step( `new thread sheet opens on the repo search, Enter keeps the likely repo`, async () => {
        await go( page, `/` )
        await page.waitForSelector( `#needs-heading` )
        await page.keyboard.press( `c` )
        // Focus lands on the search with the most recent repo highlighted
        await page.waitForFunction( () => document.activeElement?.getAttribute( `aria-label` ) === `Search repos` )
        await page.waitForSelector( `dialog [role="option"][data-active="true"]` )
        const active = await page.$eval( `dialog [role="option"][data-active="true"] span`, node => node.textContent )
        assert.equal( active, `babysit` )
        // A search with no match: Tab stays put rather than falling back to the likely repo
        await page.keyboard.type( `zz-no-such-repo` )
        // Only "Create new project" is left (it never takes Tab or ⌘Enter on a no-match search)
        await page.waitForFunction( () => [ ...document.querySelectorAll( `dialog [role="option"]` ) ].every( node => node.textContent.startsWith( `Create new project` ) ) )
        await page.keyboard.press( `Tab` )
        assert.equal( await page.evaluate( () => document.activeElement?.getAttribute( `aria-label` ) ), `Search repos` )
        // ...and the launch shortcut does not launch in the hidden likely repo either
        await page.keyboard.down( COMMAND )
        await page.keyboard.press( `Enter` )
        await page.keyboard.up( COMMAND )
        await wait( 200 )
        assert.equal( host_posts( `launch` ).length, 0 )
        assert.ok( await page.$( `dialog[open] input[aria-label="Search repos"]` ) )
        await page.$eval( `dialog input[aria-label="Search repos"]`, input => input.select() )
        await page.keyboard.press( `Backspace` )
        await page.waitForSelector( `dialog [role="option"][data-active="true"]` )
        // Enter keeps it and moves on to the message
        await page.keyboard.press( `Enter` )
        await page.waitForSelector( `dialog [aria-label="Repo: babysit, change"]` )
        await page.waitForFunction( () => document.activeElement?.id === `first-message` )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )
    } )

    await step( `new thread sheet launches in place with the keyboard alone: Starting… row in sidebar and board, never navigates`, async () => {
        await go( page, `/` )
        await page.waitForSelector( `#needs-heading` )
        // The dispatcher takes a while: the thread must show before it answers
        // (5 s: under load the asserts below can take a while; the placeholders must still be up)
        fixture.set_host_delay( 5_000 )
        await page.keyboard.press( `c` )
        await page.waitForFunction( () => document.activeElement?.getAttribute( `aria-label` ) === `Search repos` )
        // The Advanced line stays in view without scrolling the sheet
        const options_box = await page.$eval( `dialog [aria-controls="launch-advanced"]`, button => [ button.getBoundingClientRect().bottom, button.closest( `dialog` ).getBoundingClientRect().bottom ] )
        assert.ok( options_box[ 0 ] <= options_box[ 1 ], `Advanced line is below the fold` )
        // Type to search, Tab takes the top match and moves to the message
        await page.keyboard.type( `couch` )
        await page.keyboard.press( `Tab` )
        await page.waitForSelector( `dialog [aria-label="Repo: couchcaster, change"]` )
        await page.waitForFunction( () => document.activeElement?.id === `first-message` )
        await page.keyboard.type( `Add retry logging` )
        // Name lives under Advanced; agent is the ▾ in the message bar
        await page.click( `dialog [aria-controls="launch-advanced"]` )
        await page.type( `#thread-name`, `retry-logs` )
        // By keyboard: focus lands on the checked agent, ↓ walks, Enter picks, focus returns to the trigger
        await page.focus( `dialog button[aria-label^="Agent"]` )
        await page.keyboard.press( `Enter` )
        await page.waitForFunction( () => document.activeElement?.getAttribute( `role` ) === `radio` && document.activeElement.textContent.includes( `Claude` ) )
        await page.keyboard.press( `ArrowDown` )
        await page.keyboard.press( `Enter` )
        await page.waitForFunction( () => document.querySelector( `dialog button[aria-label^="Agent"]` ).textContent.includes( `Codex` ) )
        assert.match( await page.evaluate( () => document.activeElement?.getAttribute( `aria-label` ) ), /^Agent/ )
        // ⌘S launches like the button
        await page.keyboard.down( `Meta` )
        await page.keyboard.press( `KeyS` )
        await page.keyboard.up( `Meta` )
        const launch = await posted( request => request.body?.kind === `launch` )
        assert.equal( launch.body.repo_key, `couchcaster` )
        assert.equal( launch.body.agent, `codex` )
        assert.equal( launch.body.message, `Add retry logging` )
        assert.equal( launch.body.name, `retry-logs` )
        assert.equal( launch.body.mode, `regular` )
        // Web launches work in a clone unless switched off
        assert.equal( launch.body.clone, true )
        assert.equal( launch.body.protocol, 1 )
        // The default DNS (Cloudflare malware-blocked) is the host's own: no key
        assert.equal( launch.body.dns, undefined )

        // The launch toast sits top-center, clear of the composer
        // (error toasts of earlier steps stay above it until dismissed)
        await page.waitForFunction( () => [ ...document.querySelectorAll( `[role="status"][aria-live] > div` ) ].some( node => node.textContent.includes( `Launching in couchcaster` ) ) )
        const toast_box = await page.$eval( `[role="status"][aria-live] > div`, node => {
            const { top, left, right } = node.getBoundingClientRect()
            return { top, center: ( left + right ) / 2 }
        } )
        assert.ok( toast_box.top < 40, `Toast is not at the top (top: ${ toast_box.top })` )
        assert.ok( Math.abs( toast_box.center - 640 ) < 2, `Toast is not centered (center: ${ toast_box.center })` )

        // Before the host answers: a Starting… row in the sidebar and a card on the board, no menu
        // Both at once: checked one after the other, the host could answer in between
        await page.waitForFunction( text => [ `aside`, `main` ].every( root => [ ...document.querySelectorAll( `${ root } [data-thread]` ) ]
            .some( node => node.textContent.includes( text ) && node.querySelector( `[data-state="starting"]` ) ) ), {}, `retry-logs` )
        assert.equal( fixture.state.results.find( result => result.request_id === launch.body.request_id )?.state, `claimed` )
        assert.equal( await page.evaluate( ( root, text ) => [ ...document.querySelectorAll( `${ root } [data-thread]` ) ].find( node => node.textContent.includes( text ) ).querySelector( `[aria-haspopup="menu"]` ), `aside`, `retry-logs` ), null )
        // A placeholder doesn't open
        await page.evaluate( () => [ ...document.querySelectorAll( `aside [data-thread]` ) ].find( node => node.textContent.includes( `retry-logs` ) ).querySelector( `a` ).click() )
        await wait( 200 )
        assert.equal( await page.evaluate( () => location.pathname ), `/` )

        // Once it lands the real thread takes the placeholder's place, and we stay put
        const deadline = Date.now() + 10_000
        let landed = null
        while( !( landed = fixture.state.results.find( result => result.request_id === launch.body.request_id && result.state === `done` ) ) && Date.now() < deadline ) await wait( 50 )
        const { thread_id } = landed.ref
        await page.waitForSelector( `aside [data-thread="${ thread_id }"]` )
        await page.waitForFunction( () => ![ ...document.querySelectorAll( `[data-state="starting"]` ) ].length )
        await wait( 800 )
        assert.equal( await page.evaluate( () => location.pathname ), `/` )
        assert.equal( await page.$$eval( `aside [data-thread="${ thread_id }"]`, nodes => nodes.length ), 1 )

        // Opening it: no card yet, a small live card holds the first prompt and the terminal button
        await page.click( `aside [data-thread="${ thread_id }"] a` )
        await page.waitForSelector( `[aria-label="Running turn"]:not([data-turn]) [aria-label="Open terminal"]` )
        assert.match( await text_of( page, `[aria-label="Running turn"]` ), /Working[\s\S]*You: Add retry logging/ )
    } )

    await step( `new thread sheet: workspace row pinned first, Clone hidden once picked, launches without clone, group label`, async () => {
        await go( page, `/` )
        await page.waitForSelector( `#needs-heading` )
        await page.keyboard.press( `c` )
        await page.waitForSelector( `dialog [role="option"]` )
        // First row, no section header above it; hint carries the repo count
        const first = await page.$eval( `dialog [role="listbox"] li:first-child`, node => ( { option: Boolean( node.querySelector( `[role="option"]` ) ), text: node.textContent } ) )
        assert.ok( first.option, `first list item is a row, not a header` )
        assert.match( first.text, /^dev\/home\/me\/devall 4 repos$/ )
        // Searching finds it like a repo (type only once the search owns the keyboard)
        await page.waitForFunction( () => document.activeElement?.getAttribute( `aria-label` ) === `Search repos` )
        await page.keyboard.type( `dev` )
        // Enter takes the HIGHLIGHTED row: wait until the highlight sits on the match
        await page.waitForFunction( () => document.querySelector( `dialog [role="option"][data-active="true"] span` )?.textContent === `dev` )
        await page.keyboard.press( `Enter` )
        await page.waitForSelector( `dialog [aria-label="Repo: dev, change"]` )
        // Switch chips: Clone is gone (not disabled), the others stay
        await page.waitForSelector( `dialog [aria-label="Switches"] button` )
        const switches = await page.$$eval( `dialog [aria-label="Switches"] button`, buttons => buttons.map( button => button.textContent.trim() ) )
        assert.ok( switches.some( text => /YOLO/.test( text ) ), `YOLO still offered: ${ switches }` )
        assert.ok( !switches.some( text => /Clone/.test( text ) ), `Clone is hidden: ${ switches }` )
        await page.type( `#first-message`, `Look across the repos` )
        await page.keyboard.down( COMMAND )
        await page.keyboard.press( `Enter` )
        await page.keyboard.up( COMMAND )
        const launch = await posted( request => request.body?.kind === `launch` && request.body.repo_key === `dev-workspace` )
        assert.equal( launch.body.clone, false )
        // The thread lands in its own group: "<name> · all repos"
        await page.waitForFunction( () => [ ...document.querySelectorAll( `aside` ) ].some( node => node.textContent.includes( `dev · all repos` ) ), { timeout: 8_000 } )
        // …and lands: the Starting… placeholder gives way to the real thread
        await page.waitForFunction( () => ![ ...document.querySelectorAll( `[data-state="starting"]` ) ].length, { timeout: 8_000 } )
        // The host's answer is in too: the next step's reset must not cut a launch short
        await wait_until( () => fixture.state.results.find( result => result.request_id === launch.body.request_id )?.state === `done`, `workspace launch answered` )
        await page.keyboard.press( `Escape` )
    } )

    await step( `new thread sheet: a repo's icon ticks several, each repo gets its own thread, unrelated to the others`, async () => {
        fixture.reset()
        await go( page, `/` )
        await page.waitForSelector( `#needs-heading` )
        await page.keyboard.press( `c` )
        await page.waitForFunction( () => document.activeElement?.getAttribute( `aria-label` ) === `Search repos` )
        const tick = name => page.click( `dialog [role="checkbox"][aria-label="Include ${ name }"]` )
        const has_clone = () => page.$$eval( `dialog [aria-label="Switches"] button`, buttons => buttons.some( button => /Clone/.test( button.textContent ) ) )
        const ticked = () => page.$$eval( `dialog #repo-list [role="checkbox"][aria-checked="true"]`, nodes => nodes.map( node => node.getAttribute( `aria-label` ).replace( `Include `, `` ) ).sort() )

        // The likely repo is ticked already. Unticked, it stays that way, and ticking goes on later
        await page.waitForSelector( `dialog [role="checkbox"]` )
        assert.deepEqual( await ticked(), [ `babysit` ] )
        await tick( `babysit` )
        await page.keyboard.press( `Enter` )
        await page.waitForFunction( () => document.activeElement?.id === `first-message` )
        assert.equal( await page.$eval( `dialog button[type="submit"]`, button => button.disabled ), true )
        await page.focus( `dialog input[aria-label="Search repos"]` )
        await tick( `babysit` )

        // An icon adds one, and the list and the search stay open
        await tick( `couchcaster` )
        await tick( `dolist` )
        assert.deepEqual( await ticked(), [ `babysit`, `couchcaster`, `dolist` ] )
        assert.equal( await page.evaluate( () => document.activeElement?.getAttribute( `aria-label` ) ), `Search repos` )
        assert.match( await text_of( page, `dialog button[type="submit"]` ), /Launch 3/ )

        // A folder of repos can't be cloned; the others still are
        await tick( `dev` )
        assert.ok( await has_clone() )
        await tick( `dev` )

        // A tap on the line itself picks just that one
        await page.evaluate( () => [ ...document.querySelectorAll( `dialog [role="option"]` ) ].find( node => node.textContent.startsWith( `dolist` ) ).click() )
        await page.waitForSelector( `dialog [aria-label="Repo: dolist, change"]` )
        assert.match( await text_of( page, `dialog button[type="submit"]` ), /^Launch$/ )

        // Keyboard: ⇧Enter ticks a search match, Enter keeps what is ticked and moves on
        await page.click( `dialog [aria-label="Repo: dolist, change"]` )
        await page.waitForFunction( () => document.activeElement?.getAttribute( `aria-label` ) === `Search repos` )
        await page.keyboard.type( `couch` )
        await page.waitForFunction( () => document.querySelector( `dialog [role="option"][data-active="true"] span` )?.textContent === `couchcaster` )
        await page.keyboard.down( `Shift` )
        await page.keyboard.press( `Enter` )
        await page.keyboard.up( `Shift` )
        await page.waitForSelector( `dialog [aria-label="Include couchcaster"][aria-checked="true"]` )
        // Unticked down to one, Enter keeps that one, not the highlighted row that was just let go
        await page.keyboard.down( `Shift` )
        await page.keyboard.press( `Enter` )
        await page.keyboard.up( `Shift` )
        await page.keyboard.press( `Enter` )
        await page.waitForSelector( `dialog [aria-label="Repo: dolist, change"]` )
        await page.click( `dialog [aria-label="Repo: dolist, change"]` )
        await tick( `couchcaster` )
        // A search that was only looked at adds nothing, and one without a match drops nothing
        await page.keyboard.type( `ment` )
        await page.waitForFunction( () => document.querySelector( `dialog [role="option"][data-active="true"] span` )?.textContent === `mentie` )
        await page.keyboard.type( `zz` )
        await page.waitForFunction( () => document.querySelector( `dialog [role="option"][data-active="true"]` )?.textContent.startsWith( `Create new project` ) )
        await page.keyboard.press( `Enter` )
        await page.waitForSelector( `dialog [aria-label="Repos: dolist, couchcaster, change"]` )
        await page.waitForFunction( () => document.activeElement?.id === `first-message` )

        // One agent: a thread per repo, and nothing that ties them together
        await page.keyboard.type( `Bump the dependencies` )
        await click_text( page, `dialog button[type="submit"]`, `Launch 2` )
        for( const key of [ `dolist`, `couchcaster` ] ) {
            const { body } = await posted( request => request.body?.kind === `queue_launch` && request.body.launch.repo_key === key && request.body.launch.message === `Bump the dependencies` )
            assert.deepEqual( [ body.agents, body.launch.group ], [ [ { agent: `claude` } ], undefined ] )
        }
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )
        // Landed, or the next reset strands their Starting… rows
        await page.waitForFunction( () => ![ ...document.querySelectorAll( `[data-state="starting"]` ) ].length, { timeout: 8_000 } )
    } )

    await step( `new thread sheet: several repos and agents make one group per repo; a lost answer is asked again, never launched twice`, async () => {
        fixture.reset()
        await go( page, `/` )
        await page.waitForSelector( `#needs-heading` )
        await page.keyboard.press( `c` )
        await page.waitForSelector( `dialog [role="checkbox"]` )
        for( const name of [ `couchcaster`, `dolist`, `mentie`, `airier` ] ) await page.click( `dialog [aria-label="Include ${ name }"]` )
        await click_text( page, `dialog button`, `Done` )
        // A pill drops its repo, and the focus stays in the form
        await page.click( `dialog [aria-label="Remove airier"]` )
        await page.waitForFunction( () => document.activeElement?.getAttribute( `aria-label` ) === `Repos: babysit, couchcaster, dolist, mentie, change` )
        await page.type( `#first-message`, `Check the licenses` )
        await page.click( `dialog button[aria-label="Add an agent"]` )
        // A file goes along to every repo, the retried one included
        const picker = await page.waitForSelector( `dialog[open] input[type="file"]` )
        await picker.uploadFile( write_temp( `rules.txt`, `rules` ) )
        const direct = host_posts( `launch` ).length

        // One answer gets lost: only that repo stays, and the retry is the same request
        const lost = []
        await page.setRequestInterception( true )
        const lose_one = request => {
            if( request.method() !== `POST` || !request.postData()?.includes( `Check the licenses` ) || !request.postData().includes( `"repo_key":"mentie"` ) ) return request.continue()
            lost.push( JSON.parse( request.postData() ).request_id )
            request.abort()
        }
        page.on( `request`, lose_one )
        await click_text( page, `dialog button[type="submit"]`, `Launch 8` )
        await page.waitForSelector( `dialog[open] [aria-label="Repo: mentie, change"]` )
        page.off( `request`, lose_one )
        await page.setRequestInterception( false )
        await page.waitForFunction( () => document.activeElement?.id === `first-message` )
        await click_text( page, `dialog button[type="submit"]`, `Launch 2` )
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )

        const entries = host_posts( `queue_launch` ).filter( ( { body } ) => body.launch.message === `Check the licenses` )
        assert.deepEqual( entries.map( ( { body } ) => body.launch.repo_key ).sort(), [ `babysit`, `couchcaster`, `dolist`, `mentie` ] )
        assert.equal( entries.find( ( { body } ) => body.launch.repo_key === `mentie` ).body.request_id, lost.at( -1 ) )
        assert.ok( entries.every( ( { body } ) => body.agents.length === 2 && Date.parse( body.when.at ) === 0 ) )
        assert.equal( new Set( entries.map( ( { body } ) => body.launch.group ) ).size, 4 )
        assert.ok( entries.every( ( { body } ) => body.files.length === 1 && body.files[ 0 ].name === `rules.txt` && body.files[ 0 ].id === entries[ 0 ].body.files[ 0 ].id ) )
        assert.equal( host_posts( `launch` ).length, direct )
        fixture.reset()
    } )

    await step( `new thread sheet: + Create new project names a folder, launches with project + root, no clone`, async () => {
        await go( page, `/` )
        await page.waitForSelector( `#needs-heading` )
        await page.keyboard.press( `c` )
        await page.waitForSelector( `dialog [role="option"]` )
        await page.waitForFunction( () => document.activeElement?.getAttribute( `aria-label` ) === `Search repos` )

        // The last row offers it, with the root it goes under
        const last = await page.$eval( `dialog [role="listbox"] li:last-child`, node => node.textContent )
        assert.match( last, /^Create new projectNew git repo in \/home\/me$/ )

        // Clicking the row turns the search into the name field, and refuses unusable names
        await page.evaluate( () => [ ...document.querySelectorAll( `dialog [role="option"]` ) ].find( node => node.textContent.startsWith( `Create new project` ) ).click() )
        await page.waitForFunction( () => document.activeElement?.getAttribute( `aria-label` ) === `New project name` )
        // ⌘Enter and Tab never fall back to the repo picked before: nothing is picked while naming,
        // so Launch is off too (a click on it can't hit the old repo)
        assert.equal( await page.$eval( `dialog button[type="submit"]`, button => button.disabled ), true )
        const before = host_posts( `launch` ).length
        await page.keyboard.down( COMMAND )
        await page.keyboard.press( `Enter` )
        await page.keyboard.up( COMMAND )
        await page.keyboard.press( `Tab` )
        await wait( 200 )
        assert.equal( host_posts( `launch` ).length, before )
        assert.equal( await page.evaluate( () => document.activeElement?.getAttribute( `aria-label` ) ), `New project name` )
        await page.keyboard.type( `bad name` )
        await page.waitForFunction( () => document.querySelector( `dialog [role="listbox"]` )?.textContent.includes( `Use letters, digits, dot, dash and underscore` ) )
        // A taken name says so (not "bad characters")
        await page.$eval( `dialog input[aria-label="New project name"]`, input => input.select() )
        await page.keyboard.type( `babysit` )
        await page.waitForFunction( () => document.querySelector( `dialog [role="listbox"]` )?.textContent.includes( `babysit already exists in /home/me` ) )
        // Escape goes back to the repo search, not out of the sheet
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => document.querySelector( `dialog input[aria-label="Search repos"]` ) )
        await page.$eval( `dialog input[aria-label="Search repos"]`, input => input.select() )
        await page.keyboard.press( `Backspace` )

        // Keyboard: a search that matches no repo, Enter on the create row carries it over as the name…
        await page.keyboard.type( `fresh-app` )
        await page.waitForFunction( () => document.querySelector( `dialog [role="option"][data-active="true"]` )?.textContent.startsWith( `Create new project` ) )
        await page.keyboard.press( `Enter` )
        await page.waitForFunction( () => document.activeElement?.getAttribute( `aria-label` ) === `New project name` && document.activeElement.value === `fresh-app` )
        // …and a second Enter picks where it goes
        await page.waitForFunction( () => document.querySelector( `dialog [role="option"][data-active="true"]` )?.textContent === `Create “fresh-app”/home/me/fresh-appnew git repo` )
        await page.keyboard.press( `Enter` )
        await page.waitForSelector( `dialog [aria-label="New project: fresh-app, change"]` )

        // Nothing to clone in an empty repo; the footer says where it goes
        const switches = await page.$$eval( `dialog [aria-label="Switches"] button`, buttons => buttons.map( button => button.textContent.trim() ) )
        assert.ok( !switches.some( text => /Clone/.test( text ) ), `Clone is hidden: ${ switches }` )
        await page.waitForFunction( () => document.querySelector( `dialog form` )?.textContent.includes( `New git repo at /home/me/fresh-app` ) )

        // Two agents: both land in the one new project (the second joins what the first made)
        await page.type( `#first-message`, `Scaffold a CLI` )
        await page.click( `dialog button[aria-label="Add an agent"]` )
        await click_text( page, `dialog button[type="submit"]`, `Launch 2` )
        const launch = await posted( request => request.body?.kind === `launch` && request.body.project === `fresh-app` && request.body.agent === `claude` )
        const second = await posted( request => request.body?.kind === `launch` && request.body.project === `fresh-app` && request.body.agent === `codex` )
        assert.equal( launch.body.root, `/home/me` )
        assert.equal( launch.body.repo_key, undefined )
        assert.equal( launch.body.clone, false )
        assert.ok( launch.body.group )
        assert.equal( second.body.group, launch.body.group )
        for( const request of [ launch, second ] ) {
            await wait_until( () => fixture.state.results.find( result => result.request_id === request.body.request_id )?.state === `done`, `new project launch answered` )
        }
        await page.waitForFunction( () => ![ ...document.querySelectorAll( `[data-state="starting"]` ) ].length, { timeout: 8_000 } )
    } )

    await step( `new thread sheet: DNS under Advanced, malware-blocked by default`, async () => {
        await go( page, `/` )
        await page.waitForSelector( `#needs-heading` )
        await page.keyboard.press( `c` )
        await page.waitForFunction( () => document.activeElement?.getAttribute( `aria-label` ) === `Search repos` )
        await page.click( `dialog [aria-controls="launch-advanced"]` )
        await page.waitForSelector( `dialog [aria-labelledby="dns-label"] [role="radio"]` )
        const checked = await page.$eval( `dialog [aria-labelledby="dns-label"] [aria-checked="true"]`, element => element.innerText )
        assert.match( checked, /CF Malware Blocked\s+1\.1\.1\.2, 1\.0\.0\.2/ )
        const labels = await page.$$eval( `dialog [aria-labelledby="dns-label"] [role="radio"] span`, elements => elements.map( element => element.textContent ) )
        assert.deepEqual( labels, [ `CF Malware Blocked`, `CF General`, `Host default`, `Google DNS` ] )
        await click_text( page, `dialog [aria-labelledby="dns-label"] [role="radio"]`, `Google DNS` )
        // A non-default pick shows in the Options summary
        await page.waitForFunction( () => document.querySelector( `dialog [aria-controls="launch-advanced"]` ).textContent.includes( `Google DNS` ) )
        await click_text( page, `dialog button`, `Launch` )
        const launch = await posted( request => request.body?.kind === `launch` && request.body.dns )
        assert.equal( launch.body.dns, `google` )
    } )

    // Switch chips in the open; Devices ▾ holds the kinds (its list's items are not chips)
    const switches = tab => tab.$$eval( `dialog [aria-label="Switches"] button:not([role^="menuitem"])`, buttons => buttons.map( button => button.textContent.trim() + ( button.getAttribute( `aria-pressed` ) === `true` ? `*` : `` ) ) )
    const press_chip = ( tab, label ) => tab.$$eval( `dialog [role="group"] button`, ( buttons, wanted ) => buttons.find( button => button.textContent.trim().replace( /\d\/4$/, `` ) === wanted ).click(), label )
    // A kind from Devices ▾ (opened first when shut); the list stays open while picking
    const pick_kind = async ( tab, label ) => {
        if( !await tab.$( `dialog[open] [role="menu"][aria-label="Devices"]` ) ) await press_chip( tab, `Devices` )
        await tab.waitForSelector( `dialog[open] [role="menu"][aria-label="Devices"]` )
        await tab.$$eval( `dialog[open] [role="menu"][aria-label="Devices"] button`, ( buttons, wanted ) => buttons.find( button => button.textContent.trim() === wanted ).click(), label )
    }

    await step( `new thread sheet: switch chips, Devices folds its kinds, Advanced carries AGENTS.md, transcripts, ports and env`, async () => {
        await go( page, `/` )
        await page.waitForSelector( `#needs-heading` )
        await page.keyboard.press( `c` )
        await page.waitForFunction( () => document.activeElement?.getAttribute( `aria-label` ) === `Search repos` )
        await page.keyboard.press( `Enter` )
        // Mode lives under Advanced: no Mode control up front while Regular
        // Named host mounts (fixture: nas, media) ride beside the switches; a tap toggles one
        assert.deepEqual( await switches( page ), [ `YOLO*`, `Clone*`, `Loop`, `Docker`, `Devices`, `nas`, `media` ] )
        await press_chip( page, `nas` )
        assert.deepEqual( ( await switches( page ) ).slice( 5 ), [ `nas*`, `media` ] )
        assert.match( await page.$eval( `dialog [aria-live="polite"]`, hint => hint.textContent ), /\/mnt\/nas · host folder from babysit mounts/ )
        await press_chip( page, `nas` )
        assert.equal( await page.$( `dialog [aria-label="Mode"]` ), null )

        // Devices ▾: two kinds count on the chip; all four read as Devices; All clears, All again picks every kind
        await pick_kind( page, `Android` )
        await pick_kind( page, `Mac` )
        assert.deepEqual( ( await switches( page ) ).slice( 4, 5 ), [ `Devices2/4*` ] )
        await pick_kind( page, `iOS` )
        await pick_kind( page, `Windows` )
        assert.deepEqual( ( await switches( page ) ).slice( 4, 5 ), [ `Devices*` ] )
        await pick_kind( page, `All devices` )
        assert.deepEqual( ( await switches( page ) ).slice( 4, 5 ), [ `Devices` ] )
        await pick_kind( page, `All devices` )
        // Escape folds the list, not the sheet
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog [role="menu"][aria-label="Devices"]` ) )
        assert.ok( await page.$( `dialog[open]` ) )
        // The hint line names the chip last touched
        assert.match( await text_of( page, `dialog [aria-live="polite"]` ), /Devices · Pick device kinds/ )

        // Advanced: Mode, AGENTS.md chip, a port (bad one refused inline), env group off
        await page.$eval( `dialog [aria-controls="launch-advanced"]`, button => button.click() )
        // A mode other than Regular shows up front as a chip and in the Advanced summary
        await click_text( page, `dialog [aria-label="Mode"] [role="radio"]`, `Mudbox` )
        assert.deepEqual( ( await switches( page ) )[ 0 ], `Mudbox*` )
        assert.match( await text_of( page, `dialog [aria-controls="launch-advanced"]` ), /Mudbox/ )
        await click_text( page, `dialog [aria-label="Mode"] [role="radio"]`, `Regular` )
        assert.deepEqual( ( await switches( page ) )[ 0 ], `YOLO*` )
        await press_chip( page, `No host AGENTS.md` )
        // Ignoring host setup drops ~/.babysitrc too: no env chips; back on for the env pick
        assert.equal( await page.$( `dialog #env-label` ), null )
        await press_chip( page, `No host AGENTS.md` )
        await press_chip( page, `Read transcripts` )
        assert.match( await text_of( page, `dialog [aria-live="polite"]` ), /Read transcripts · Past threads, local and archive/ )
        await page.type( `dialog [aria-label="Add port"]`, `70000` )
        await page.keyboard.press( `Enter` )
        await page.waitForFunction( () => document.querySelector( `dialog [role="alert"]` )?.textContent.includes( `1–65535` ) )
        await page.$eval( `dialog [aria-label="Add port"]`, input => input.select() )
        await page.keyboard.type( `8080:80` )
        // Enter adds the port; it never launches
        await page.keyboard.press( `Enter` )
        await page.waitForFunction( () => document.querySelector( `dialog [aria-label="Remove port 8080:80"]` ) )
        assert.equal( host_posts( `launch` ).filter( request => request.body.ports ).length, 0 )
        await press_chip( page, `Cloudflare` )
        assert.match( await text_of( page, `dialog [aria-controls="launch-advanced"]` ), /Read transcripts · ports 8080:80 · 2 env excluded/ )

        // Host runtime turns off what a container brings
        await press_chip( page, `Host runtime` )
        // Disabled chips stay tappable and say why in the hint line
        await press_chip( page, `Docker` )
        assert.match( await text_of( page, `dialog [aria-live="polite"]` ), /Docker · Not with Host runtime/ )
        assert.equal( await page.$eval( `dialog [aria-label="Switches"] button[aria-disabled="true"]`, button => button.textContent.trim() ), `Docker` )
        await press_chip( page, `Host runtime` )

        await click_text( page, `dialog button`, `Launch` )
        const launch = await posted( request => request.body?.kind === `launch` && request.body.ports )
        assert.deepEqual( launch.body.ports, [ `8080:80` ] )
        assert.deepEqual( launch.body.env_exclude, [ `CF_API_TOKEN`, `STRIPE_SECRET_KEY` ] )
        assert.equal( launch.body.adb, true )
        assert.equal( launch.body.windows, true )
        assert.equal( launch.body.ignore_host_agents_md, false )
        assert.equal( launch.body.read_transcripts, true )
        assert.equal( launch.body.host, false )
    } )

    await step( `thread groups: + Agent launches one group with per-agent model; sidebar and board cluster it; one member leaves`, async () => {
        await go( page, `/` )
        await page.waitForSelector( `#needs-heading` )
        // The seeded group: a sidebar header with its agents nested, one board card holding their cards
        await page.waitForSelector( `aside li[data-group] ul li[data-thread]` )
        assert.equal( await page.$$eval( `main [role="group"][data-group] [data-member]`, cards => cards.length ), 3 )

        await page.keyboard.press( `c` )
        await page.waitForFunction( () => document.activeElement?.getAttribute( `aria-label` ) === `Search repos` )
        await page.keyboard.press( `Enter` )
        await page.type( `#first-message`, `Audit the CI config` )
        await page.click( `dialog button[aria-label="Add an agent"]` )
        // Model and effort show on the pill only once changed
        await page.click( `dialog button[aria-label="Agent: Claude"]` )
        await page.type( `dialog input[id^="model-"]`, `sonnet` )
        // Effort clicked straight from the open model list: the list folding must not move it
        await page.waitForSelector( `dialog [role="dialog"] [role="listbox"]` )
        await click_text( page, `dialog [role="dialog"] [aria-label="Effort"] [role="radio"]`, `high` )
        await page.keyboard.press( `Escape` )
        await page.waitForSelector( `dialog button[aria-label="Agent: Claude, sonnet · high"]` )
        assert.match( await text_of( page, `dialog button[type="submit"]` ), /Launch 2/ )
        await click_text( page, `dialog button[type="submit"]`, `Launch 2` )

        const claude = await posted( request => request.body?.kind === `launch` && request.body.message === `Audit the CI config` && request.body.agent === `claude` )
        const codex = await posted( request => request.body?.kind === `launch` && request.body.message === `Audit the CI config` && request.body.agent === `codex` )
        assert.ok( claude.body.group )
        assert.equal( codex.body.group, claude.body.group )
        assert.equal( claude.body.model, `sonnet` )
        assert.equal( claude.body.effort, `high` )
        assert.equal( codex.body.model, undefined )
        const { group } = claude.body
        await page.waitForFunction( id => document.querySelectorAll( `aside li[data-group="${ id }"] ul li[data-thread]` ).length === 2, { timeout: 8_000 }, group )
        await page.waitForFunction( id => document.querySelectorAll( `main [role="group"][data-group="${ id }"] [data-member]` ).length === 2, { timeout: 8_000 }, group )

        // Remove one member: the group of two dissolves into plain threads, nothing else changes.
        // Once launched: a Starting… row offers no menu
        await page.waitForFunction( id => {
            const rows = [ ...document.querySelectorAll( `aside li[data-group="${ id }"] ul li[data-thread]` ) ]
            return rows.length === 2 && rows.every( row => row.querySelector( `[data-thread-menu]` ) )
        }, { timeout: 8_000 }, group )
        // By selector, not handle: rows re-render as the launches settle
        const thread_id = await page.$eval( `aside li[data-group="${ group }"] ul li[data-thread]`, node => node.dataset.thread )
        // The ⋯ shows on hover; clicked directly (the sidebar may have it scrolled under the fold)
        await page.$eval( `aside li[data-thread="${ thread_id }"] [data-thread-menu] [aria-haspopup="menu"]`, button => button.click() )
        await click_text( page, `[role="menuitem"]`, `Organise` )
        await click_text( page, `[role="menuitem"]`, `Remove from group` )
        const removal = await posted( request => request.body?.kind === `group` && request.body.thread_id === thread_id )
        assert.equal( removal.body.group, undefined )
        await page.waitForFunction( id => !document.querySelector( `aside li[data-group="${ id }"]` ), { timeout: 8_000 }, group )
        // The seeded group is untouched
        assert.equal( await page.$$eval( `main [role="group"][data-group] [data-member]`, cards => cards.length ), 3 )

        // A search that hides the needy member (Claude asks) leaves its calm sibling where it lives: Threads
        await page.keyboard.press( `/` )
        await page.waitForFunction( () => document.activeElement?.matches( `[data-search]` ) )
        await page.keyboard.type( `agent:codex` )
        await page.waitForSelector( `section[aria-labelledby="threads-heading"] [data-thread="th-grp-codex"]` )
        assert.equal( await page.$( `#needs-heading + ul [data-thread="th-grp-codex"]` ), null )
        await page.click( `[data-search]`, { clickCount: 3 } )
        await page.keyboard.press( `Backspace` )
        await page.keyboard.press( `Escape` )
        await page.waitForSelector( `#needs-heading + ul [data-thread="th-grp-codex"]` )
    } )

    await step( `restart opens a sheet prefilled with the session; Enter restarts with the picks`, async () => {
        await go( page, `/t/th-question` )
        await page.waitForSelector( `[aria-label="Timeline"]` )
        await page.keyboard.down( COMMAND )
        await page.keyboard.press( `k` )
        await page.keyboard.up( COMMAND )
        await page.keyboard.type( `Restart` )
        // Offered once the host's data is in, a moment after a fresh load
        await page.waitForFunction( () => document.querySelector( `#palette-results [aria-selected="true"]` )?.textContent.startsWith( `Restart: ` ) )
        await page.keyboard.press( `Enter` )
        await page.waitForSelector( `dialog[open] [aria-label="Switches"]` )
        assert.match( await text_of( page, `dialog[open] h2` ), /Restart · Pick a database/ )
        // Clone and runtime are fixed: no Clone chip, no Sandbox
        assert.deepEqual( await switches( page ), [ `YOLO*`, `Loop`, `Docker`, `Devices`, `nas`, `media` ] )
        await page.$eval( `dialog[open] [aria-controls="launch-advanced"]`, button => button.click() )
        assert.doesNotMatch( await text_of( page, `dialog[open] [aria-label="Mode"]` ), /Sandbox/ )
        await page.waitForFunction( () => document.activeElement?.textContent.trim() === `Restart` )

        await press_chip( page, `Docker` )
        await pick_kind( page, `Mac` )
        await page.keyboard.press( `Escape` )
        await page.$eval( `dialog[open] input[role="switch"]`, input => input.click() )
        await page.$eval( `dialog[open] button[type="submit"]`, button => button.focus() )
        await page.keyboard.press( `Enter` )
        const restart = await posted( request => request.body?.kind === `restart` && request.body.mac )
        assert.equal( restart.body.babysit_id, `bs-question` )
        assert.equal( restart.body.docker, true )
        assert.equal( restart.body.yolo, true )
        assert.equal( restart.body.adb, false )
        assert.equal( restart.body.continue, true )
        // Known launch facts go back as they were; clone, host and untouched env never travel
        assert.deepEqual( restart.body.ports, [] )
        assert.equal( restart.body.dns, `cf-malware` )
        assert.equal( `env_exclude` in restart.body, false )
        assert.equal( `clone` in restart.body, false )
        assert.equal( `host` in restart.body, false )
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )
    } )

    await step( `restart on a sandbox thread explains and offers a new thread instead`, async () => {
        await go( page, `/t/th-limit` )
        // The previous thread's timeline can still be up: wait for this one's title
        await page.waitForFunction( () => document.querySelector( `main` )?.textContent.includes( `Paginate the tasks API` ) )
        await page.keyboard.down( COMMAND )
        await page.keyboard.press( `k` )
        await page.keyboard.up( COMMAND )
        await page.keyboard.type( `Restart` )
        // Offered once the host's data is in, a moment after a fresh load
        await page.waitForFunction( () => document.querySelector( `#palette-results [aria-selected="true"]` )?.textContent.startsWith( `Restart: ` ) )
        await page.keyboard.press( `Enter` )
        await page.waitForFunction( () => document.querySelector( `dialog[open]` )?.textContent.includes( `keep no conversation` ) )
        assert.equal( await page.$( `dialog[open] [aria-label="Switches"]` ), null )
        await click_text( page, `dialog[open] button`, `New thread here` )
        await page.waitForSelector( `dialog [aria-label="Repo: dolist, change"]` )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )
    } )

    await step( `new thread sheet: saved prompts track separately from threads, fill the message, never launch; Name and Preset under Advanced`, async () => {
        await go( page, `/` )
        await page.waitForSelector( `#needs-heading` )
        fixture.remote_prefs( { prompts: [ { id: `p-review`, name: `Review`, body: `Review the diff` }, { id: `p-continue`, name: `Continue`, body: `Keep going` } ], last_prompt: `p-review`, last_launch_prompt: `p-review` } )
        const launches = host_posts( `launch` ).length
        await page.keyboard.press( `c` )
        await page.waitForFunction( () => document.activeElement?.getAttribute( `aria-label` ) === `Search repos` )
        await page.keyboard.press( `Enter` )
        await page.waitForFunction( () => document.activeElement?.id === `first-message` )
        await page.keyboard.type( `Context` )
        // The pill holds the last used new-thread prompt; the ▾ lists them all plus Edit prompts…
        await page.waitForFunction( () => document.querySelector( `dialog button[title^="Use"]` )?.textContent === `Review` )
        await page.click( `dialog button[aria-label="Saved prompts"]` )
        await page.waitForSelector( `dialog [role="menu"][aria-label="Saved prompts"]` )
        assert.match( await text_of( page, `dialog [role="menu"][aria-label="Saved prompts"]` ), /Edit prompts/ )
        await click_text( page, `dialog [role="menu"] [role="menuitem"]`, `Continue` )
        // Appended below what was typed, focus back in the box
        await page.waitForFunction( () => document.querySelector( `#first-message` ).value === `Context\n\nKeep going` )
        await page.waitForFunction( () => document.activeElement?.id === `first-message` )
        await posted( request => request.body?.kind === `prefs` && request.body.patch.last_launch_prompt === `p-continue` && !( `last_prompt` in request.body.patch ) )
        // The pill now holds that prompt; tapping it appends it again
        await click_text( page, `dialog button[title^="Use"]`, `Continue` )
        await page.waitForFunction( () => document.querySelector( `#first-message` ).value === `Context\n\nKeep going\n\nKeep going` )
        await wait( 200 )
        assert.equal( host_posts( `launch` ).length, launches )
        // Escape with a menu open closes the menu only: the sheet and its text stay
        await page.click( `dialog button[aria-label^="Agent"]` )
        await page.waitForSelector( `dialog [role="dialog"][aria-label="Claude settings"]` )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog [role="dialog"]` ) )
        await wait( 200 )
        assert.ok( await page.$( `dialog[open]` ) )
        assert.match( await page.$eval( `#first-message`, box => box.value ), /^Context/ )
        // Name and Preset only show inside Advanced
        assert.equal( await page.$( `#thread-name` ), null )
        assert.equal( await page.$( `dialog button[title="Presets"]` ), null )
        await page.click( `dialog [aria-controls="launch-advanced"]` )
        await page.waitForSelector( `#thread-name` )
        await page.waitForSelector( `dialog button[title="Presets"]` )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )

        // A running thread's composer keeps its own last_prompt (`Review`), unaffected by New thread (`Continue`)
        await go( page, `/t/th-run` )
        await page.waitForSelector( `[aria-label="Composer"]` )
        await page.waitForFunction( () => [ ...document.querySelectorAll( `[aria-label="Composer"] button` ) ].some( button => button.textContent === `Review` ) )
        // Sending a prompt in the thread updates `last_prompt`, leaving New thread's pill on `Continue`
        await page.evaluate( () => [ ...document.querySelectorAll( `[aria-label="Composer"] button` ) ].find( button => button.textContent === `Review` ).click() )
        await posted( request => request.body?.kind === `prefs` && request.body.patch.last_prompt === `p-review` && !( `last_launch_prompt` in request.body.patch ) )
        await page.keyboard.press( `c` )
        await page.waitForFunction( () => document.querySelector( `dialog button[title^="Use"]` )?.textContent === `Continue` )
        await page.click( `dialog button[aria-label="Close"]` )
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )
    } )

    await step( `new thread sheet: model and effort pickers follow the agent, validate, and ride the launch request`, async () => {
        await go( page, `/` )
        await page.waitForSelector( `#needs-heading` )
        await page.keyboard.press( `c` )
        await page.waitForFunction( () => document.activeElement?.getAttribute( `aria-label` ) === `Search repos` )
        await page.keyboard.press( `Enter` )
        await page.waitForFunction( () => document.activeElement?.id === `first-message` )

        // Roomier desktop dialog: wider than the old 38rem (608px) so model + effort sit on one line
        const box = await page.$eval( `dialog[open]`, dialog => {
            const rect = dialog.getBoundingClientRect()
            return { width: Math.round( rect.width ), overflow: dialog.scrollWidth > dialog.clientWidth }
        } )
        assert.ok( box.width >= 680, `Expected wider new thread dialog (>= 680px), got ${ box.width }px` )
        assert.equal( box.overflow, false )

        // Model and effort live in the agent pill's panel
        const MODEL = `dialog [role="dialog"] input[id^="model-"]`
        const LIST = `dialog [role="dialog"] [role="listbox"]`
        const open_panel = async name => {
            await page.click( `dialog button[aria-label^="Agent: ${ name }"]` )
            await page.waitForSelector( MODEL )
        }
        const pick_agent = async name => {
            await click_text( page, `dialog [role="dialog"] [aria-label="Agent"] [role="radio"]`, name )
            await page.waitForFunction( () => !document.querySelector( `dialog [role="dialog"] input[id^="model-"]` ) )
        }

        // Default Claude: suggestions always in view inside the panel; typing filters them; Escape in the box folds the panel, never the sheet
        await open_panel( `Claude` )
        // The default is named, never a bare "default"
        assert.equal( await page.$eval( MODEL, input => input.placeholder ), `Claude default · opus` )
        await page.waitForSelector( LIST )
        await page.type( MODEL, `son` )
        await page.waitForFunction( list => [ ...document.querySelectorAll( `${ list } [role="option"]` ) ].every( option => /son|default/i.test( option.textContent ) ), {}, LIST )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog [role="dialog"]` ) )
        assert.ok( await page.$( `dialog[open]` ) )
        await open_panel( `Claude, son` )
        await page.$eval( MODEL, input => input.select() )
        await page.keyboard.press( `Backspace` )
        await click_text( page, `${ LIST } [role="option"]`, `sonnet` )
        assert.equal( await page.$eval( MODEL, input => input.value ), `sonnet` )
        // Bare Enter in the model box never submits the form
        const launches_before = host_posts( `launch` ).length
        await page.keyboard.press( `Enter` )
        await wait( 150 )
        assert.equal( host_posts( `launch` ).length, launches_before )
        assert.ok( await page.$( `dialog[open]` ) )
        await click_text( page, `dialog [role="dialog"] [aria-label="Effort"] [role="radio"]`, `high` )
        assert.equal( await page.$eval( `dialog [role="dialog"] [aria-label="Effort"] [aria-checked="true"]`, button => button.textContent ), `high` )

        // Escape with the list closed folds the panel and hands focus back to the pill
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog [role="dialog"]` ) )
        assert.match( await page.evaluate( () => document.activeElement?.getAttribute( `aria-label` ) || `` ), /^Agent: Claude/ )
        assert.ok( await page.$( `dialog[open]` ) )
        // Tab out of an open panel folds it
        await open_panel( `Claude` )
        await page.focus( `#first-message` )
        await page.waitForFunction( () => !document.querySelector( `dialog [role="dialog"]` ) )
        // ↑/↓ walk only the agents, never into the Effort levels
        await page.click( `dialog button[aria-label^="Agent: Claude"]` )
        await page.waitForFunction( () => document.activeElement?.getAttribute( `role` ) === `radio` )
        for( let step = 0; step < 6; step++ ) await page.keyboard.press( `ArrowDown` )
        assert.ok( await page.evaluate( () => Boolean( document.activeElement?.closest( `[aria-label="Agent"]` ) ) ) )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog [role="dialog"]` ) )

        // Switching agent to OpenCode resets model and hides Effort
        await open_panel( `Claude` )
        await pick_agent( `OpenCode` )
        await page.waitForSelector( `dialog button[aria-label="Agent: OpenCode"]` )
        await open_panel( `OpenCode` )
        assert.equal( await page.$eval( MODEL, input => input.value ), `` )
        assert.equal( await page.$eval( MODEL, input => input.placeholder ), `OpenCode default` )
        assert.equal( await page.$( `dialog [role="dialog"] [aria-label="Effort"]` ), null )

        // Switching to Codex shows Codex suggestions & effort levels; invalid model blocks Launch
        await pick_agent( `Codex` )
        await open_panel( `Codex` )
        // Codex's own default by name (the host publishes it); the default level likewise
        assert.equal( await page.$eval( MODEL, input => input.placeholder ), `Codex default · gpt-6.3-astra` )
        // The default row follows the default; the same slug below pins it
        const codex_rows = await page.$$eval( `${ LIST } [role="option"]`, options => options.map( option => option.textContent.trim() ) )
        assert.deepEqual( codex_rows.slice( 0, 3 ), [ `Codex default · gpt-6.3-astra`, `gpt-6.3-astra`, `gpt-6.2-sol` ] )
        await page.type( MODEL, `gpt-6.3-astra` )
        await page.waitForFunction( list => document.querySelector( `${ list } [aria-selected="true"]` )?.textContent.trim() === `gpt-6.3-astra`, {}, LIST )
        // A slug search finds the pinnable row first, never the default row that names it
        await page.$eval( MODEL, input => input.select() )
        await page.keyboard.type( `astra` )
        await page.waitForFunction( list => document.querySelector( `${ list } [role="option"]` )?.textContent.trim() === `gpt-6.3-astra`, {}, LIST )
        await page.$eval( MODEL, input => input.select() )
        await page.keyboard.press( `Backspace` )
        assert.equal( await page.$eval( `dialog [role="dialog"] [aria-label="Effort"] [aria-checked="true"]`, button => button.textContent ), `medium (default)` )
        assert.equal( await page.$$eval( `dialog [role="dialog"] [aria-label="Effort"] [role="radio"]`, buttons => buttons.filter( button => button.textContent === `Default` ).length ), 0 )
        await page.type( MODEL, `--yolo` )
        await page.waitForFunction( () => document.querySelector( `dialog button[type="submit"]` ).disabled )
        await page.$eval( MODEL, input => input.select() )
        await page.keyboard.type( `gpt-6.2-astra` )
        await page.keyboard.press( `Enter` )
        await click_text( page, `dialog [role="dialog"] [aria-label="Effort"] [role="radio"]`, `xhigh` )
        await page.keyboard.press( `Escape` )
        await page.waitForSelector( `dialog button[aria-label="Agent: Codex, gpt-6.2-astra · xhigh"]` )
        await page.waitForFunction( () => !document.querySelector( `dialog button[type="submit"]` ).disabled )
        await click_text( page, `dialog button[type="submit"]`, `Launch` )

        const sent = await posted( request => request.body?.kind === `launch` && request.body.model === `gpt-6.2-astra` )
        assert.equal( sent.body.agent, `codex` )
        assert.equal( sent.body.model, `gpt-6.2-astra` )
        assert.equal( sent.body.effort, `xhigh` )
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )

        // Older dispatcher without launch_model hides model and effort
        fixture.set_fleet( { host_features: [ `prompts`, `sections`, `loop_countdown`, `muted`, `launch_options` ] } )
        // Landing mid-sheet, it would close the panel opened below
        await wait( 300 )
        await page.keyboard.press( `c` )
        await page.waitForSelector( `dialog[open]` )
        await page.keyboard.press( `Enter` )
        await page.waitForFunction( () => document.activeElement?.id === `first-message` )
        await page.click( `dialog button[aria-label="Agent: Claude"]` )
        await page.waitForSelector( `dialog [role="dialog"] [aria-label="Agent"]` )
        assert.equal( await page.$( `dialog input[id^="model-"]` ), null )
        assert.equal( await page.$( `dialog [aria-label="Effort"]` ), null )
        await page.keyboard.press( `Escape` )
        await page.click( `dialog button[aria-label="Close"]` )
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )
        fixture.set_fleet( { host_features: [ `prompts`, `sections`, `loop_countdown`, `muted`, `launch_options`, `launch_model`, `launch_prompt`, `long_notes`, `snooze`, `groups` ] } )
    } )

    await step( `new thread on a phone: agent beside the repo, one line in the message box, switches swipe`, async () => {
        fixture.remote_prefs( { prompts: [ { id: `p-review`, name: `Review`, body: `Review the diff` }, { id: `p-continue`, name: `Continue`, body: `Keep going` } ], last_prompt: `p-review`, last_launch_prompt: `p-review` } )
        const phone = await open_page( { width: 360, height: 688, mobile: true } )
        await phone.keyboard.press( `c` )
        await phone.waitForSelector( `dialog[open] #repo-list` )
        await animations_done( phone )

        // A raw tap on Agent while the repo list is open: the list folds, the panel opens, the sheet stays
        const spot = await phone.$eval( `dialog button[aria-label^="Agent: Claude"]`, button => {
            const { x, y, width, height } = button.getBoundingClientRect()
            return { x: x + width / 2, y: y + height / 2 }
        } )
        await phone.touchscreen.tap( spot.x, spot.y )
        await phone.waitForSelector( `dialog [aria-label="Claude settings"]` )
        assert.equal( await phone.$( `#repo-list` ), null )

        // With the panel open, a raw tap on a switch below it still flips that switch
        await phone.$eval( `dialog [aria-label="Switches"]`, switches => switches.scrollIntoView( { block: `center` } ) )
        const loop = await phone.$$eval( `dialog [aria-label="Switches"] button`, chips => {
            const { x, y, width, height } = chips.find( chip => chip.textContent === `Loop` ).getBoundingClientRect()
            return { x: x + width / 2, y: y + height / 2 }
        } )
        await phone.touchscreen.tap( loop.x, loop.y )
        await phone.waitForFunction( () => [ ...document.querySelectorAll( `dialog [aria-label="Switches"] [aria-pressed="true"]` ) ].some( chip => chip.textContent === `Loop` ) )
        await phone.waitForFunction( () => !document.querySelector( `dialog [role="dialog"]` ) )

        // So does a slow press, as a finger or a mouse makes it: the panel folds only on release
        await phone.tap( `dialog button[aria-label^="Agent: Claude"]` )
        await phone.waitForSelector( `dialog [aria-label="Claude settings"]` )
        await phone.$eval( `dialog [aria-label="Saved prompts"]`, button => button.scrollIntoView( { block: `center` } ) )
        const zap = await phone.$eval( `dialog [aria-label="Saved prompts"]`, button => {
            const { x, y, width, height } = button.getBoundingClientRect()
            return { x: x + width / 2, y: y + height / 2 }
        } )
        await phone.mouse.move( zap.x, zap.y )
        await phone.mouse.down()
        await wait( 150 )
        await phone.mouse.up()
        await phone.waitForSelector( `dialog [role="menu"][aria-label="Saved prompts"]` )
        await phone.keyboard.press( `Escape` )

        // Repo and agent share a line; the switches keep to one and scroll; nothing sticks out
        const layout = await phone.evaluate( () => {
            const top = selector => Math.round( document.querySelector( selector ).getBoundingClientRect().top )
            const switches = document.querySelector( `dialog [aria-label="Switches"]` )
            const dialog = document.querySelector( `dialog[open]` )
            return {
                apart: Math.abs( top( `dialog [aria-label^="Repo: "]` ) - top( `dialog [aria-label="Agents"] button` ) ),
                lines: new Set( [ ...switches.querySelectorAll( `button` ) ].map( chip => Math.round( chip.getBoundingClientRect().top / 8 ) ) ).size,
                swipes: switches.scrollWidth > switches.clientWidth,
                sideways: dialog.scrollWidth - dialog.clientWidth,
            }
        } )
        assert.ok( layout.apart <= 2, `repo and agent on one line: ${ JSON.stringify( layout ) }` )
        assert.deepEqual( { lines: layout.lines, swipes: layout.swipes, sideways: layout.sideways }, { lines: 1, swipes: true, sideways: 0 } )

        // Devices opens outside the scroller, so its whole list shows
        const devices = await phone.waitForFunction( () => [ ...document.querySelectorAll( `dialog [aria-label="Switches"] button` ) ].find( chip => chip.textContent === `Devices` ) )
        await devices.tap()
        await phone.waitForSelector( `dialog [role="menu"][aria-label="Devices"]` )
        await wait( 200 )
        const last = await phone.$$eval( `dialog [aria-label="Devices"] button`, items => {
            const item = items.at( -1 )
            const { x, y, width, height } = item.getBoundingClientRect()
            return item.contains( document.elementFromPoint( x + width / 2, y + height / 2 ) )
        } )
        assert.ok( last, `the last device can be tapped` )
        await phone.keyboard.press( `Escape` )

        // ⚡ lists the saved prompts, a long list clear of the header; one fills the message
        fixture.remote_prefs( { prompts: [ { id: `p-review`, name: `Review`, body: `Review the diff` }, ...Array.from( { length: 8 }, ( _, index ) => ( { id: `p-${ index }`, name: `Prompt ${ index }`, body: `Do ${ index }` } ) ) ] } )
        await wait( 300 )
        await phone.tap( `dialog button[aria-label="Saved prompts"]` )
        await phone.waitForFunction( () => document.querySelectorAll( `dialog [role="menu"] button` ).length === 10 )
        await phone.$eval( `dialog [role="menu"]`, menu => {
            menu.scrollTop = 0
        } )
        assert.ok( await phone.$eval( `dialog [role="menu"] button`, first => {
            const { x, y, width } = first.getBoundingClientRect()
            return first.contains( document.elementFromPoint( x + width / 2, y + 4 ) )
        } ), `the first prompt is not behind the header` )
        await click_text( phone, `dialog [role="menu"] button`, `Review` )
        await phone.waitForFunction( () => document.querySelector( `#first-message` ).value === `Review the diff` )

        // Turning the phone keeps a half-typed search
        await phone.tap( `dialog button[aria-label^="Repo: "]` )
        await phone.type( `dialog input[role="combobox"][type="search"]`, `couch` )
        await phone.setViewport( { width: 800, height: 688, isMobile: true, hasTouch: true, deviceScaleFactor: 1 } )
        await phone.waitForSelector( `dialog button[aria-label="Add an agent"]` )
        assert.equal( await phone.$eval( `dialog input[role="combobox"][type="search"]`, input => input.value ), `couch` )
        await phone.setViewport( { width: 360, height: 688, isMobile: true, hasTouch: true, deviceScaleFactor: 1 } )
        await phone.waitForSelector( `dialog button[aria-label^="Agent: Claude"]` )
        await phone.keyboard.press( `Escape` )

        // Backdrop taps still close
        await phone.touchscreen.tap( 180, 20 )
        await phone.waitForFunction( () => !document.querySelector( `dialog[open]` ) )
        await phone.close()
    } )

    await step( `new thread on a phone: several agents behind one field, their settings and model list stay reachable`, async () => {
        const phone = await open_page( { width: 390, height: 780, mobile: true } )
        await phone.keyboard.press( `c` )
        await phone.waitForSelector( `dialog[open]` )
        await phone.keyboard.press( `Enter` )
        await phone.waitForFunction( () => document.activeElement?.id === `first-message` )
        await phone.tap( `dialog button[aria-label^="Agent: Claude"]` )
        // The added agent unfolds at the top of the sheet; scrolled back to, Claude's row unfolds in its place
        await phone.tap( `dialog button[aria-label="Add an agent"]` )
        await phone.waitForSelector( `dialog button[aria-label^="Agent: Codex"][aria-expanded="true"]` )
        await wait( 100 )
        await phone.$eval( `dialog button[aria-label^="Agent: Claude"]`, row => row.scrollIntoView( { block: `center` } ) )
        await phone.tap( `dialog button[aria-label^="Agent: Claude"]` )
        await phone.waitForSelector( `dialog button[aria-label^="Agent: Claude"][aria-expanded="true"]` )
        assert.equal( await phone.$$eval( `dialog button[data-agent][aria-expanded="true"]`, rows => rows.length ), 1 )
        await phone.focus( `dialog [role="dialog"] input[id^="model-"]` )
        await phone.waitForSelector( `dialog [role="dialog"] [role="listbox"]` )
        await wait( 300 )
        // Input and every option sit inside the sheet's visible area
        const reach = await phone.evaluate( () => {
            const scroller = document.querySelector( `dialog[open] [role="dialog"]` ).closest( `dialog` ).getBoundingClientRect()
            const box = el => el.getBoundingClientRect()
            const input = box( document.querySelector( `dialog [role="dialog"] input[id^="model-"]` ) )
            const options = [ ...document.querySelectorAll( `dialog [role="dialog"] [role="option"]` ) ]
            return { input_top: input.top, top: scroller.top, options: options.length }
        } )
        assert.ok( reach.input_top >= reach.top, `model input above the sheet: ${ JSON.stringify( reach ) }` )
        // Typing filters with the suggestions still showing; a raw touch tap on Effort (no scroll-into-view first) lands where aimed
        await phone.type( `dialog [role="dialog"] input[id^="model-"]`, `son` )
        await phone.waitForFunction( () => [ ...document.querySelectorAll( `dialog [role="dialog"] [role="option"]` ) ].some( option => option.textContent.trim() === `sonnet` ) )
        const target = await phone.$$eval( `dialog [role="dialog"] [aria-label="Effort"] [role="radio"]`, radios => {
            const rect = radios.find( radio => radio.textContent === `high` ).getBoundingClientRect()
            return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
        } )
        await phone.touchscreen.tap( target.x, target.y )
        await phone.waitForFunction( () => document.querySelector( `dialog [role="dialog"] [aria-label="Effort"] [aria-checked="true"]` )?.textContent === `high` )
        assert.equal( await phone.$eval( `dialog [role="dialog"] input[id^="model-"]`, input => input.value ), `son` )
        // No match keeps the list's box (nothing below moves); clearing brings the suggestions back
        const effort_y = async () => phone.$eval( `dialog [role="dialog"] [aria-label="Effort"]`, node => Math.round( node.getBoundingClientRect().y ) )
        const before = await effort_y()
        await phone.type( `dialog [role="dialog"] input[id^="model-"]`, `zz` )
        await phone.waitForFunction( () => !document.querySelector( `dialog [role="dialog"] [role="option"]` ) )
        assert.equal( await effort_y(), before )
        await phone.$eval( `dialog [role="dialog"] input[id^="model-"]`, input => input.select() )
        await phone.keyboard.press( `Backspace` )
        await phone.waitForSelector( `dialog [role="dialog"] [role="option"]` )
        const last = await phone.$$eval( `dialog [role="dialog"] [role="option"]`, options => options.at( -1 ).textContent.trim() )
        await phone.$$eval( `dialog [role="dialog"] [role="option"]`, options => options.at( -1 ).scrollIntoView( { block: `nearest` } ) )
        const options = await phone.$$( `dialog [role="dialog"] [role="option"]` )
        await options.at( -1 ).click()
        assert.equal( await phone.$eval( `dialog [role="dialog"] input[id^="model-"]`, input => input.value ), last )
        // The field sums them up; Escape folds the panel, not the sheet
        await phone.keyboard.press( `Escape` )
        await phone.waitForFunction( () => !document.querySelector( `dialog [role="dialog"]` ) )
        assert.equal( await text_of( phone, `dialog button[aria-label="Agents: Claude +1 (Codex)"]` ), `Claude +1` )
        // Dropping one leaves the other, straight on its settings; its panel stays open
        await phone.tap( `dialog button[aria-label="Agents: Claude +1 (Codex)"]` )
        await phone.tap( `dialog button[aria-label="Remove Claude"]` )
        await phone.waitForSelector( `dialog [aria-label="Codex settings"] [role="radio"][aria-checked="true"]` )
        await phone.keyboard.press( `Escape` )
        assert.equal( await text_of( phone, `dialog button[aria-label="Agent: Codex"]` ), `Codex` )
        await phone.close()
    } )

    await step( `restart on an older dispatcher (no launch_options) restarts at once, no sheet`, async () => {
        fixture.set_fleet( { host_features: [ `prompts`, `sections`, `loop_countdown`, `muted` ] } )
        await go( page, `/t/th-question` )
        await page.waitForSelector( `[aria-label="Timeline"]` )
        const before = host_posts( `restart` ).length
        await page.keyboard.down( COMMAND )
        await page.keyboard.press( `k` )
        await page.keyboard.up( COMMAND )
        await page.keyboard.type( `Restart` )
        // Offered once the host's data is in, a moment after a fresh load
        await page.waitForFunction( () => document.querySelector( `#palette-results [aria-selected="true"]` )?.textContent.startsWith( `Restart: ` ) )
        await page.keyboard.press( `Enter` )
        const sent = await posted( request => request.body?.kind === `restart` && !( `mode` in request.body ) )
        assert.equal( host_posts( `restart` ).length, before + 1 )
        assert.equal( await page.$( `dialog[open] [aria-label="Switches"]` ), null )
        assert.deepEqual( Object.keys( sent.body ).filter( key => ![ `protocol`, `request_id`, `created_at` ].includes( key ) ).sort(), [ `babysit_id`, `epoch`, `kind` ] )
        fixture.set_fleet( { host_features: [ `prompts`, `sections`, `loop_countdown`, `muted`, `launch_options`, `launch_model`, `launch_prompt`, `long_notes`, `snooze`, `groups` ] } )
    } )

    await step( `an open ⋯ menu closes when a shortcut opens the new-thread sheet: Escape then closes the sheet`, async () => {
        await go( page, `/t/th-run` )
        await page.waitForSelector( `[aria-label="Thread actions"]` )
        await click_menu( page, `[aria-label="Thread actions"]` )
        await page.waitForFunction( () => document.activeElement?.closest( `[role="menu"]` ) )
        await page.keyboard.press( `c` )
        await page.waitForSelector( `dialog[open]` )
        await page.waitForFunction( () => !document.querySelector( `body > [role="menu"]` ) )
        // Enter keeps the repo (the search's own Escape shuts its list); Escape from the message closes the sheet.
        // The likely repo is highlighted once the fleet is in: Enter before that keeps nothing
        await page.waitForSelector( `dialog [role="option"][data-active="true"]` )
        await page.keyboard.press( `Enter` )
        await page.waitForFunction( () => document.activeElement?.id === `first-message` )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )
        // Focus returns to the ⋯ trigger, not the menu item that unmounted
        await page.waitForFunction( () => document.activeElement?.getAttribute( `aria-label` ) === `Thread actions` )
    } )

    await step( `new thread sheet: a long repo name truncates, never widens the sheet (desktop and phone)`, async () => {
        for( const viewport of [ { width: 1280, height: 860 }, { width: 375, height: 760, mobile: true } ] ) {
            const tab = await open_page( viewport )
            await tab.waitForSelector( `[data-thread]` )
            await tab.keyboard.press( `c` )
            await tab.waitForFunction( () => document.activeElement?.getAttribute( `aria-label` ) === `Search repos` )
            await tab.keyboard.type( `observability` )
            await tab.waitForSelector( `#repo-list [role="option"]` )
            const fits = () => tab.$eval( `dialog[open]`, dialog => dialog.scrollWidth <= dialog.clientWidth )
            assert.equal( await fits(), true, `repo list overflows at ${ viewport.width }px` )
            await tab.keyboard.press( `Enter` )
            await tab.waitForSelector( `dialog[open] [aria-label^="Repo: platform-observability"]` )
            assert.equal( await fits(), true, `picked repo overflows at ${ viewport.width }px` )
            // On a phone the name itself is cut with an ellipsis, inside the chip
            if( viewport.mobile ) assert.equal( await tab.$eval( `dialog[open] [aria-label^="Repo: platform-observability"] span`, name => name.scrollWidth > name.clientWidth ), true )
            await tab.close()
        }
    } )

    await step( `sidebar: a long group title truncates, never widens the list; stacked board cards keep their height`, async () => {
        // A group is titled after its first prompt, so it can be 80 characters long
        fixture.state.sessions.filter( session => session.group ).forEach( session => {
            session.first_message = `Find bugs in this repository and then verify the whole recovery flow end to end`
        } )
        for( const [ width, height, path ] of [ [ 360, 740, `/threads` ], [ 812, 325, `/` ], [ 1280, 820, `/` ] ] ) {
            const tab = await open_page( { width, height, mobile: width < 1000 } )
            await go( tab, path )
            await tab.waitForSelector( `[data-group]` )
            const wide = await tab.$$eval( `[data-thread], [data-group]`, rows => rows.filter( row => {
                // A board column may itself be off screen: its cards answer to the column
                const list = row.closest( `section` )
                const edge = list.closest( `[data-columns]` ) ? list : list.parentElement
                return row.getBoundingClientRect().right > edge.getBoundingClientRect().right + 1
            } ).length )
            assert.equal( wide, 0, `sidebar rows overflow at ${ width }px` )
            // Short landscape phone: the columns stack and scroll, never squash
            if( width === 812 ) assert.ok( await tab.$eval( `section[aria-label="Needs you"]`, column => column.scrollHeight <= column.clientHeight + 1 ), `board column squashed` )
            await tab.close()
        }
    } )

    await step( `/ menu: lists the thread's skills, filters, picks without sending, in the agent's own syntax`, async () => {
        const tab = await open_page()
        const box = `textarea[aria-label="Message"]`
        const value = () => tab.$eval( box, field => field.value )
        const names = () => tab.$$eval( `#slash-menu [role="option"]`, rows => rows.map( row => row.dataset.skill ) )
        const type = async text => {
            await tab.$eval( box, field => field.select() )
            await tab.keyboard.press( `Backspace` )
            await tab.type( box, text )
        }
        const sent = () => fixture.requests.filter( request => request.path.endsWith( `/messages` ) ).length

        await go( tab, `/t/th-run` )
        await tab.waitForSelector( box )
        await type( `/` )
        await tab.waitForSelector( `#slash-menu` )
        assert.deepEqual( await names(), [ `changelog`, `council`, `housekeeping`, `release`, `test` ] )

        // As wide as the message box and above it
        const [ menu, form ] = await tab.evaluate( () => [ `#slash-menu`, `form[aria-label="Composer"]` ].map( selector => document.querySelector( selector ).getBoundingClientRect().toJSON() ) )
        assert.ok( Math.abs( menu.width - form.width ) <= 2 && menu.bottom <= form.top, JSON.stringify( { menu, form } ) )

        // Arrows wrap, Enter picks and leaves room for more words; nothing is sent
        await tab.keyboard.press( `ArrowUp` )
        await tab.keyboard.press( `Enter` )
        assert.equal( await value(), `/test ` )
        assert.equal( await tab.$( `#slash-menu` ), null )

        // Holding Enter picks once and never goes on to send
        await type( `/te` )
        await tab.keyboard.down( `Enter` )
        await tab.keyboard.down( `Enter` )
        await tab.keyboard.up( `Enter` )
        assert.equal( await value(), `/test ` )
        await wait( 200 )
        assert.equal( sent(), 0 )

        // Escape closes the menu only; other /commands never open it
        await type( `/co` )
        assert.deepEqual( await names(), [ `council` ] )
        await tab.keyboard.press( `Escape` )
        assert.equal( await tab.$( `#slash-menu` ), null )
        assert.equal( await value(), `/co` )
        await type( `/compact` )
        assert.equal( await tab.$( `#slash-menu` ), null )

        // Only contained in a skill's name: Enter sends the typed command, Tab still picks
        await type( `/log` )
        assert.deepEqual( await names(), [ `changelog` ] )
        await tab.keyboard.press( `Enter` )
        await posted( request => request.body.text === `/log` )
        fixture.requests.length = 0
        await type( `/log` )
        await tab.keyboard.press( `Tab` )
        assert.equal( await value(), `/changelog ` )

        // A click picks too, and the caret stays in the box
        await type( `/` )
        await tab.click( `[data-skill="council"]` )
        assert.equal( await value(), `/council ` )
        assert.equal( await tab.evaluate( selector => document.activeElement === document.querySelector( selector ), box ), true )
        assert.equal( sent(), 0 )

        // Typed out in full: Enter sends, no second press
        await type( `/council` )
        await tab.keyboard.press( `Enter` )
        await posted( request => request.body.text === `/council` )
        // Leaving before the box clears keeps the draft for the next page on this thread
        await tab.waitForFunction( selector => document.querySelector( selector )?.value === ``, {}, box )

        // Codex calls skills with $
        await go( tab, `/t/th-grp-codex` )
        await tab.waitForFunction( () => document.querySelector( `textarea[aria-label="Message"]` )?.placeholder.includes( `Message` ) )
        await wait( 200 )
        await type( `/cou` )
        await tab.waitForSelector( `#slash-menu` )
        await tab.keyboard.press( `Tab` )
        assert.equal( await value(), `$council ` )

        // An older host publishes none: no menu
        fixture.set_fleet( { skills: undefined } )
        await wait( 300 )
        await type( `/` )
        assert.equal( await tab.$( `#slash-menu` ), null )
        await tab.close()
    } )

    await step( `phone: / menu fits, the thread title has its own line, Settings shows every section`, async () => {
        const phone = await open_page( { width: 360, height: 740, mobile: true } )
        await go( phone, `/t/th-ask` )
        // Collapsed until its name is tapped
        await phone.waitForSelector( `[data-slim]` )
        const spots = () => phone.evaluate( () => [ `[aria-label="Back to threads"] svg`, `[aria-label="Close"] svg`, `[aria-label="Thread actions"] svg` ].map( spot => [ ...document.querySelectorAll( `header ${ spot }` ) ].find( icon => icon.checkVisibility( { visibilityProperty: true } ) ).getBoundingClientRect() ).map( ( { x, y } ) => [ Math.round( x ), Math.round( y ) ] ) )
        const small = await spots()
        await phone.tap( `[data-slim] h1 button` )
        await phone.waitForSelector( FULL_HEADER, { visible: true } )
        // Back, Close and ⋯ stay where they were
        assert.deepEqual( await spots(), small )
        const line = await phone.evaluate( () => {
            const box = selector => document.querySelector( selector ).getBoundingClientRect()
            return { title: box( `header h1` ).toJSON(), back: box( `[aria-label="Back to threads"]` ).toJSON(), first: box( `header:not( [data-slim] ) div:has( > [aria-label="Close"] ) button` ).toJSON(), wide: document.documentElement.scrollWidth }
        } )
        assert.ok( line.title.top >= line.back.bottom - 8 && line.title.width > 300, JSON.stringify( line ) )
        // Every action shares Back's line
        const tops = await phone.$$eval( `header:not( [data-slim] ) div:has( > [aria-label="Close"] ) button`, buttons => buttons.map( button => Math.round( button.getBoundingClientRect().top ) ) )
        assert.ok( Math.max( ...tops ) - Math.min( ...tops ) < 12, JSON.stringify( tops ) )
        assert.ok( line.first.left >= line.back.right && line.wide <= 360, JSON.stringify( line ) )
        // and sit in one evenly spaced group
        const lefts = await phone.$$eval( `header:not( [data-slim] ) div:has( > [aria-label="Close"] ) button`, buttons => buttons.map( button => Math.round( button.getBoundingClientRect().left ) ) )
        const steps = lefts.slice( 1 ).map( ( left, index ) => left - lefts[ index ] )
        assert.ok( steps.length >= 2 && Math.max( ...steps ) - Math.min( ...steps ) <= 1, JSON.stringify( lefts ) )

        // The opened header takes focus a frame later: typing before that goes to the page, where / is search
        await phone.waitForFunction( () => document.activeElement?.matches( `header` ) )
        await phone.type( `textarea[aria-label="Message"]`, `/` )
        await phone.waitForSelector( `#slash-menu` )
        const menu = await phone.$eval( `#slash-menu`, list => ( { left: list.getBoundingClientRect().left, right: list.getBoundingClientRect().right, top: list.getBoundingClientRect().top, inner: list.scrollWidth <= list.clientWidth } ) )
        assert.ok( menu.left >= 0 && menu.right <= 360 && menu.top >= 0 && menu.inner, JSON.stringify( menu ) )
        await phone.tap( `[data-skill="test"]` )
        assert.equal( await phone.$eval( `textarea[aria-label="Message"]`, field => field.value ), `/test ` )

        await go( phone, `/threads` )
        await phone.waitForSelector( `[aria-label="Settings"]` )
        await phone.click( `[aria-label="Settings"]` )
        await phone.waitForSelector( `nav[aria-label="Settings sections"]` )
        const nav = await phone.$eval( `nav[aria-label="Settings sections"]`, bar => ( { fits: bar.scrollWidth <= bar.clientWidth, cut: [ ...bar.querySelectorAll( `button` ) ].filter( button => button.scrollWidth > button.clientWidth || button.getBoundingClientRect().right > innerWidth ).length } ) )
        assert.deepEqual( nav, { fits: true, cut: 0 } )
        await phone.close()
    } )

    await step( `new thread sheet: wider, every repo on one line, the list ends inside the sheet`, async () => {
        for( const height of [ 900, 620 ] ) {
            const tab = await open_page( { width: 1280, height } )
            await tab.keyboard.press( `c` )
            await tab.waitForSelector( `#repo-list [role="option"]` )
            await animations_done( tab )
            const sheet = await tab.evaluate( () => {
                const dialog = document.querySelector( `dialog[open]` )
                const list = document.querySelector( `#repo-list` )
                return {
                    width: dialog.offsetWidth,
                    rows: [ ...list.querySelectorAll( `[role="option"]` ) ].map( row => row.offsetHeight ),
                    inside: list.getBoundingClientRect().bottom <= dialog.getBoundingClientRect().bottom,
                }
            } )
            assert.equal( sheet.width, 864 )
            assert.ok( sheet.rows.every( row => row === 32 ), JSON.stringify( sheet ) )
            // Every repo plus "Create new project"
            assert.equal( sheet.rows.length, fixture.state.fleet.repos.length + 1 )
            assert.equal( sheet.inside, true, `list leaves the sheet at ${ height }px` )
            await tab.close()
        }
    } )

    await step( `launching from a thread stays on that thread`, async () => {
        await go( page, `/t/th-done` )
        await page.waitForSelector( `[aria-label="Timeline"]` )
        await page.keyboard.press( `c` )
        await page.waitForFunction( () => document.activeElement?.getAttribute( `aria-label` ) === `Search repos` )
        // Enter keeps the thread's repo and moves to the message
        await page.keyboard.press( `Enter` )
        await page.waitForFunction( () => document.activeElement?.id === `first-message` )
        await page.keyboard.type( `Background work` )
        await click_text( page, `dialog button`, `Launch` )
        const sent = await posted( request => request.body?.kind === `launch` && request.body.message === `Background work` )
        const deadline = Date.now() + 5_000
        while( !fixture.state.results.some( result => result.request_id === sent.body.request_id && result.state === `done` ) && Date.now() < deadline ) await wait( 50 )
        // Give the client time to receive the result and (wrongly) follow it
        await wait( 800 )
        assert.equal( await page.evaluate( () => location.pathname ), `/t/th-done` )
    } )

    await step( `new since you left: divider at the last-read point, jump pill to the newest`, async () => {
        // Last visit ended between the 1st and 2nd turn of th-done (fixture entries are 10 min apart).
        // Seeded once per tab: a reload must find what the visit itself remembered
        const reader = await open_page( { init: () => {
            try {
                if( sessionStorage.getItem( `seeded` ) ) return
                localStorage.setItem( `babysit-read:th-done`, String( Date.now() - 77 * 60_000 ) )
                sessionStorage.setItem( `seeded`, `1` )
            } catch { /* about:blank has no storage */ }
        } } )
        const divider_of = () => reader.waitForFunction( () => [ ...document.querySelectorAll( `[aria-label="Timeline"] li` ) ].find( item => item.textContent === `New since you left` ) )
        const pill_of = () => reader.waitForFunction( () => [ ...document.querySelectorAll( `button` ) ].find( button => /^\d+ new$/.test( button.textContent.trim() ) ) )
        const pill_gone = () => reader.waitForFunction( () => ![ ...document.querySelectorAll( `button` ) ].some( button => /^\d+ new$/.test( button.textContent.trim() ) ) )
        const has_divider = () => reader.evaluate( () => [ ...document.querySelectorAll( `[aria-label="Timeline"] li` ) ].some( item => item.textContent === `New since you left` ) )
        // The thread's scroller: the Timeline's column sits right inside it
        const scroller = `main [aria-label="Timeline"]`
        const box = ( selector_or_handle ) => typeof selector_or_handle === `string`
            ? reader.$eval( selector_or_handle, element => element.parentElement.parentElement.getBoundingClientRect().toJSON() )
            : selector_or_handle.evaluate( element => element.getBoundingClientRect().toJSON() )

        await go( reader, `/t/th-done` )
        await reader.waitForSelector( `[aria-label="Timeline"] [data-turn]` )
        const divider = await divider_of()
        // It sits right before the first unseen card, and the view landed on it instead of pinning to the bottom
        assert.match( await divider.evaluate( item => item.nextElementSibling.textContent ), /Finished the first step/ )
        const scroll_box = await box( scroller )
        const divider_box = await box( divider )
        assert.ok( divider_box.top >= scroll_box.top - 1 && divider_box.top < scroll_box.top + 160, `landed on the divider: ${ divider_box.top } vs ${ scroll_box.top }` )

        // The pill sits centered right above the composer, clear of the stream's text
        // Landing counts everything new, like the divider: only your scrolling counts it down
        const pill = await pill_of()
        assert.equal( await pill.evaluate( button => button.textContent.trim() ), `6 new` )
        const pill_box = await box( pill )
        const composer_box = await reader.$eval( `main textarea`, element => element.closest( `form` )?.getBoundingClientRect().toJSON() || element.getBoundingClientRect().toJSON() )
        assert.ok( pill_box.top >= scroll_box.bottom - 1, `pill below the stream: ${ pill_box.top } vs ${ scroll_box.bottom }` )
        assert.ok( pill_box.bottom <= composer_box.top + 1, `pill above the composer` )
        assert.ok( Math.abs( pill_box.left + pill_box.width / 2 - ( composer_box.left + composer_box.width / 2 ) ) < 4, `pill centered on the composer` )

        // Scrolling down yourself to the end retires the pill; the divider holds still while you read
        await reader.$eval( scroller, element => {
            const scroll = element.parentElement.parentElement
            scroll.scrollTop = scroll.scrollHeight
        } )
        await pill_gone()
        assert.ok( await has_divider() )
        // Read now: the visit remembered the newest entry
        assert.ok( await reader.evaluate( () => Number( localStorage.getItem( `babysit-read:th-done` ) ) > Date.now() - 30 * 60_000 ) )

        // A reload is a new visit: everything was read, so no divider and no pill
        await reader.reload( { waitUntil: `networkidle2` } )
        await reader.waitForSelector( `[aria-label="Timeline"] [data-turn]` )
        await wait( 300 )
        assert.equal( await has_divider(), false )
        await pill_gone()

        // New turns land between visits: the next reload marks exactly those
        const thread = fixture.state.threads[ `th-done` ]
        const later = Date.now() + 60_000
        thread.entries.push(
            { id: `late-1`, at: new Date( later ).toISOString(), kind: `tldr`, text: `Late turn one`, meta: { turn_end: true } },
            // Long enough (and open, as the latest) that the end of the stream starts out of view
            { id: `late-2`, at: new Date( later + 60_000 ).toISOString(), kind: `reply`, text: Array.from( { length: 40 }, ( _, index ) => `Late line ${ index + 1 }.` ).join( `\n\n` ) },
        )
        await reader.reload( { waitUntil: `networkidle2` } )
        const fresh = await divider_of()
        assert.match( await fresh.evaluate( item => item.nextElementSibling.textContent ), /Late turn one/ )
        assert.equal( await ( await pill_of() ).evaluate( button => button.textContent.trim() ), `2 new` )
        await ( await pill_of() ).click()
        await pill_gone()
        await reader.close()
    } )

    await step( `new since you left on a phone: the pill counts down as you scroll, and retires at the end`, async () => {
        const reader = await open_page( { width: 390, height: 760, mobile: true, init: () => {
            try {
                if( sessionStorage.getItem( `seeded` ) ) return
                localStorage.setItem( `babysit-read:th-done`, String( Date.now() - 77 * 60_000 ) )
                sessionStorage.setItem( `seeded`, `1` )
            } catch { /* about:blank has no storage */ }
        } } )
        const count = () => reader.evaluate( () => {
            const pill = [ ...document.querySelectorAll( `button` ) ].find( button => /^\d+ new$/.test( button.textContent.trim() ) )
            return pill ? Number( pill.textContent.trim().split( ` ` )[ 0 ] ) : 0
        } )
        // Real input: only the reader's own scrolling counts the pill down
        const scroll_by = async delta => {
            await reader.mouse.move( 195, 300 )
            await reader.mouse.wheel( { deltaY: delta } )
        }

        await go( reader, `/t/th-done` )
        await reader.waitForFunction( () => [ ...document.querySelectorAll( `button` ) ].some( button => /^\d+ new$/.test( button.textContent.trim() ) ) )
        const counts = [ await count() ]
        assert.equal( counts[ 0 ], 6, `landing counts all 6, like the divider` )

        // The header lies over the stream: the divider lands below it, not under it
        const [ divider, header ] = await reader.evaluate( () => [
            document.evaluate( `//*[text()='New since you left']`, document ).iterateNext().getBoundingClientRect().top,
            document.querySelector( `main header:not( [data-away] )` ).getBoundingClientRect().bottom,
        ] )
        assert.ok( divider >= header, `divider at ${ divider }, header ends at ${ header }` )

        // Layout settling never counts it down: only scrolling does
        await wait( 400 )
        assert.equal( await count(), 6 )

        // Scroll down a little at a time: the count only goes down, then the end retires it
        for( let step = 0; step < 20 && counts.at( -1 ) > 0; step++ ) {
            await scroll_by( 120 )
            await wait( 120 )
            counts.push( await count() )
        }
        assert.ok( counts.every( ( value, index ) => !index || value <= counts[ index - 1 ] ), `never counts up: ${ counts }` )
        assert.ok( new Set( counts ).size > 2, `counted down on the way: ${ counts }` )
        assert.equal( counts.at( -1 ), 0, `gone at the end: ${ counts }` )

        // Scrolling back up never brings it back: it was read
        await scroll_by( -400 )
        await wait( 200 )
        assert.equal( await count(), 0 )
        await reader.close()
    } )

    // ── New since you left: when a read counts, what the visit settles ──

    const shots = process.env.SHOTS_DIR
    const shot = ( tab, name ) => shots ? tab.screenshot( { path: `${ shots }/${ name }.png` } ) : null

    // A tab on th-done with a remembered reading position, and probes into its stream
    const reader_at = async mark => {
        const tab = await open_page()
        await tab.evaluate( at => localStorage.setItem( `babysit-read:th-done`, String( at ) ), mark )
        const scroll_of = () => tab.$eval( `main [aria-label="Timeline"]`, list => list.parentElement.parentElement )
        return {
            tab,
            stored: () => tab.evaluate( () => Number( localStorage.getItem( `babysit-read:th-done` ) ) ),
            divider: () => tab.evaluate( () => [ ...document.querySelectorAll( `[aria-label="Timeline"] li` ) ].find( item => item.textContent === `New since you left` )?.nextElementSibling?.textContent ?? null ),
            pill: () => tab.evaluate( () => [ ...document.querySelectorAll( `button` ) ].find( button => /^\d+ new$/.test( button.textContent.trim() ) )?.textContent.trim() ?? null ),
            // How far the divider sits below the top of the thread's scroller
            landing: () => tab.evaluate( () => {
                const list = document.querySelector( `main [aria-label="Timeline"]` )
                const divider = [ ...list.querySelectorAll( `li` ) ].find( item => item.textContent === `New since you left` )
                return divider.getBoundingClientRect().top - list.parentElement.parentElement.getBoundingClientRect().top
            } ),
            scroll_top: () => tab.$eval( `main [aria-label="Timeline"]`, list => list.parentElement.parentElement.scrollTop ),
            scroll_to: where => tab.$eval( `main [aria-label="Timeline"]`, ( list, to ) => {
                const scroll = list.parentElement.parentElement
                scroll.scrollTop = to === `end` ? scroll.scrollHeight : to
            }, where ),
            scroll_of,
        }
    }
    const landed_on_divider = reader => reader.tab.waitForFunction( () => [ ...document.querySelectorAll( `[aria-label="Timeline"] li` ) ].some( item => item.textContent === `New since you left` ) )

    await step( `new since you left: leaving right after landing keeps the rest unseen`, async () => {
        const mark = Date.now() - 77 * 60_000
        const reader = await reader_at( mark )

        await go( reader.tab, `/t/th-done` )
        await landed_on_divider( reader )
        const offset = await reader.landing()
        assert.ok( offset >= -1 && offset < 160, `landed on the divider: ${ offset }` )
        await shot( reader.tab, `unseen-landed` )

        // Leave without scrolling to the end: the landing itself read nothing
        await wait( 400 )
        await go( reader.tab, `/` )
        await reader.tab.waitForSelector( `#needs-heading + ul [data-thread]` )
        assert.equal( await reader.stored(), mark )

        // The next visit (from the cached copy, refetched) marks the same cards again
        await go( reader.tab, `/t/th-done` )
        await landed_on_divider( reader )
        assert.match( await reader.divider(), /Finished the first step/ )
        await reader.tab.waitForFunction( () => [ ...document.querySelectorAll( `button` ) ].some( button => button.textContent.trim() === `6 new` ) )

        // Reaching the end is what reads them
        await reader.scroll_to( `end` )
        await reader.tab.waitForFunction( at => Number( localStorage.getItem( `babysit-read:th-done` ) ) > at, {}, mark )
        await reader.tab.close()
    } )

    await step( `new since you left: live arrivals mid-visit never land or scroll`, async () => {
        // Everything was read last visit
        const mark = Date.now()
        const reader = await reader_at( mark )
        await go( reader.tab, `/t/th-done` )
        await reader.tab.waitForSelector( `[aria-label="Timeline"] [data-turn]` )
        await wait( 300 )

        // Scroll up to read something older
        await reader.scroll_to( 0 )
        await wait( 200 )
        const top = await reader.scroll_top()

        // Two turns land while you read: once enough to draw a divider and land on it
        const thread = fixture.state.threads[ `th-done` ]
        const later = Date.now() + 1_000
        thread.entries.push(
            { id: `live-1`, at: new Date( later ).toISOString(), kind: `reply`, text: `Live turn one`, turn_id: `reply:live-1` },
            { id: `live-2`, at: new Date( later + 1_000 ).toISOString(), kind: `reply`, text: `Live turn two`, turn_id: `reply:live-2` },
        )
        fixture.touch_thread( `th-done` )
        await reader.tab.waitForFunction( () => document.querySelector( `main [aria-label="Timeline"]` ).textContent.includes( `Live turn two` ), { timeout: 8_000 } )
        await wait( 300 )

        assert.equal( await reader.divider(), null, `no divider for live arrivals` )
        assert.equal( await reader.pill(), null, `no jump pill for live arrivals` )
        assert.ok( Math.abs( await reader.scroll_top() - top ) < 2, `scroll held still` )
        // Not read yet: they arrived out of view
        assert.equal( await reader.stored(), mark )
        await shot( reader.tab, `unseen-live-arrival` )

        // Reading down to them is what records them
        await reader.scroll_to( `end` )
        await reader.tab.waitForFunction( at => Number( localStorage.getItem( `babysit-read:th-done` ) ) >= at, {}, later + 1_000 )

        // Sitting at the end, a new turn is read as it renders (no scroll, so no observer change)
        thread.entries.push( { id: `live-3`, at: new Date( later + 2_000 ).toISOString(), kind: `reply`, text: `Live turn three`, turn_id: `reply:live-3` } )
        fixture.touch_thread( `th-done` )
        await reader.tab.waitForFunction( at => Number( localStorage.getItem( `babysit-read:th-done` ) ) >= at, { timeout: 8_000 }, later + 2_000 )
        await reader.tab.close()
    } )

    await step( `new since you left: more unseen than one page still lands on the divider`, async () => {
        // Forty turns since the last visit: the first one sits beyond the 30-card window
        const thread = fixture.state.threads[ `th-done` ]
        const mark = Date.now()
        thread.entries.push( ...Array.from( { length: 40 }, ( _, index ) => ( {
            id: `bulk-${ index }`, at: new Date( mark + ( index + 1 ) * 1_000 ).toISOString(), kind: `reply`, text: `Bulk turn ${ index + 1 }.`, turn_id: `reply:bulk-${ index }`,
        } ) ) )

        const reader = await reader_at( mark )
        await go( reader.tab, `/t/th-done` )
        await landed_on_divider( reader )
        assert.match( await reader.divider(), /Bulk turn 1\./ )
        const offset = await reader.landing()
        assert.ok( offset >= -1 && offset < 160, `landed on the divider: ${ offset }` )
        assert.equal( await reader.pill(), `40 new` )
        // Older cards still wait behind the button
        assert.ok( await reader.tab.$$eval( `main button`, buttons => buttons.some( button => button.textContent === `Show older entries` ) ) )
        await shot( reader.tab, `unseen-beyond-window` )
        await reader.tab.close()
    } )

    await step( `new since you left: a first unseen card past the window's cap lands at its top`, async () => {
        // 250 turns since the last visit: the window stretches to 200 cards, not all the way back
        const thread = fixture.state.threads[ `th-done` ]
        const mark = Date.now()
        thread.entries.push( ...Array.from( { length: 250 }, ( _, index ) => ( {
            id: `flood-${ index }`, at: new Date( mark + ( index + 1 ) * 1_000 ).toISOString(), kind: `reply`, text: `Flood turn ${ index + 1 }.`, turn_id: `reply:flood-${ index }`,
        } ) ) )

        const reader = await reader_at( mark )
        await go( reader.tab, `/t/th-done` )
        await reader.tab.waitForFunction( () => [ ...document.querySelectorAll( `button` ) ].some( button => button.textContent.trim() === `250 new` ) )
        assert.equal( await reader.divider(), null, `the divider stays behind Show older entries` )
        assert.equal( await reader.tab.$$eval( `main [data-turn]`, cards => cards.length ), 200 )

        // Landed at the window's top, the oldest card it shows
        const offset = await reader.tab.evaluate( () => {
            const list = document.querySelector( `main [aria-label="Timeline"]` )
            return list.getBoundingClientRect().top - list.parentElement.parentElement.getBoundingClientRect().top
        } )
        assert.ok( offset >= -1 && offset < 160, `landed at the window's top: ${ offset }` )
        assert.match( await reader.tab.$eval( `main [data-turn]`, card => card.textContent ), /Flood turn 51\./ )
        await reader.tab.close()
    } )

    await step( `fork: thread menu opens a prefilled sheet; model and effort ride the fork request`, async () => {
        await go( page, `/t/th-run` )
        await page.waitForSelector( `[aria-label="Timeline"]` )
        // The running thread re-renders its header as it streams: wait for a settled trigger
        await click_menu( page, `[aria-label="Thread actions"]` )
        await click_text( page, `[role="menuitem"]`, `Session` )
        await click_text( page, `[role="menuitem"]`, `Fork…` )
        await page.waitForFunction( () => document.querySelector( `dialog[open]` )?.textContent.includes( `Fork of` ) )

        // Starts as the parent: its agent, its model and effort unless changed; no repo picker, no clone switch
        assert.equal( await page.$( `dialog input[aria-label="Search repos"]` ), null )
        assert.equal( await page.$eval( `#fork-model`, input => input.value ), `` )
        assert.equal( await page.$eval( `#fork-model`, input => input.placeholder ), `Same as parent's launch` )
        assert.ok( await page.$( `dialog button[aria-label="Agent: Claude"]` ) )
        assert.equal( await page.$$eval( `dialog [aria-label="Switches"] button`, buttons => buttons.some( button => button.textContent.includes( `Clone` ) ) ), false )
        assert.equal( await page.$eval( `dialog [aria-label="Effort"] [aria-checked="true"]`, button => button.textContent ), `Parent's launch` )
        assert.match( await text_of( page, `dialog` ), /History and a copy of its files/ )
        // Advanced starts on the parent's account
        assert.match( await text_of( page, `dialog [aria-controls="launch-advanced"]` ), /work/ )
        await page.waitForFunction( () => document.activeElement?.id === `first-message` )

        // Another agent: a summary of the chat, its own defaults; a bad id blocks the button
        await page.click( `dialog button[aria-label="Agent: Claude"]` )
        await click_text( page, `dialog [role="menuitemradio"]`, `Codex` )
        assert.match( await text_of( page, `dialog` ), /Summary only \(another agent\) and a copy of its files/ )
        assert.equal( await page.$eval( `#fork-model`, input => input.placeholder ), `Codex default · gpt-6.3-astra` )
        // Codex suggestions come from the host's catalog, newest first
        const toggle = `dialog button[aria-label="Model suggestions"]`
        await page.click( toggle )
        await page.waitForSelector( `#fork-model-list [role="option"]` )
        const listed = await page.$$eval( `#fork-model-list [role="option"]`, options => options.map( option => option.textContent.trim() ) )
        assert.deepEqual( listed.filter( label => label.startsWith( `gpt-` ) ), [ `gpt-6.3-astra`, `gpt-6.2-sol`, `gpt-6.1-terra` ] )
        await page.click( toggle )
        await page.waitForFunction( () => !document.querySelector( `#fork-model-list` ) )
        assert.equal( await page.$eval( `dialog [aria-label="Effort"] [aria-checked="true"]`, button => button.textContent ), `medium (default)` )
        await page.type( `#fork-model`, `--yolo` )
        await page.waitForFunction( () => document.querySelector( `dialog button[type="submit"]` ).disabled )
        await page.$eval( `#fork-model`, input => input.select() )
        await page.keyboard.type( `gpt-6.1-mini` )
        await click_text( page, `dialog [aria-label="Effort"] [role="radio"]`, `high` )
        await page.type( `#first-message`, `Try it on Codex` )
        await click_text( page, `dialog button[type="submit"]`, `Fork` )

        const fork = await posted( request => request.body?.kind === `fork` )
        assert.equal( fork.body.babysit_id, `bs-run` )
        assert.ok( fork.body.epoch )
        assert.equal( fork.body.agent, `codex` )
        assert.equal( fork.body.model, `gpt-6.1-mini` )
        assert.equal( fork.body.effort, `high` )
        assert.equal( fork.body.message, `Try it on Codex` )
        assert.equal( fork.body.yolo, true )
        assert.equal( fork.body.repo_key, undefined )
        assert.equal( fork.body.clone, undefined )
        // The parent's resolver, explicit (the fixture's launch: cf-malware)
        assert.equal( fork.body.dns, `cf-malware` )
        assert.equal( fork.body.mode, `regular` )
        assert.equal( fork.body.account, undefined )

        // The fork lands as its own thread, nested under its parent
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )
        const deadline = Date.now() + 10_000
        let landed = null
        while( !( landed = fixture.state.results.find( result => result.request_id === fork.body.request_id && result.state === `done` ) ) && Date.now() < deadline ) await wait( 50 )
        assert.ok( landed, `fork never landed` )
        assert.equal( fixture.state.sessions.find( session => session.thread_id === landed.ref.thread_id )?.forked_from, `th-run` )
        await page.waitForSelector( `aside [data-thread="${ landed.ref.thread_id }"]` )
        assert.equal( await page.$( `[data-thread="pending-${ fork.body.request_id }"]` ), null )

        // An older dispatcher without the kind: no Fork… item
        fixture.set_fleet( { host_kinds: [ `launch`, `close` ] } )
        await wait( 1_500 )
        await click_menu( page, `[aria-label="Thread actions"]` )
        await click_text( page, `[role="menuitem"]`, `Session` )
        await wait( 100 )
        assert.equal( await page.evaluate( () => [ ...document.querySelectorAll( `[role="menuitem"]` ) ].some( item => item.textContent.includes( `Fork` ) ) ), false )
        await page.keyboard.press( `Escape` )
        fixture.set_fleet( { host_kinds: [ `launch`, `fork`, `close`, `resume`, `recover`, `dismiss`, `restart`, `freeze`, `archive`, `wake`, `unarchive`, `rename`, `prefs`, `notify`, `ask`, `queue`, `account`, `artifact`, `public_link` ] } )
        await wait( 1_500 )
    } )

    await step( `close always confirms (thread menu)`, async () => {
        const open_close = async () => {
            await click_menu( page, `[aria-label="Thread actions"]` )
            await click_text( page, `[role="menuitem"]`, `Close` )
        }
        await go( page, `/t/th-done` )
        await page.waitForSelector( `[aria-label="Timeline"]` )
        await open_close()
        await page.waitForSelector( `dialog[open] [data-confirm]` )
        await click_text( page, `dialog[open] button`, `Cancel` )
        await wait( 200 )
        assert.equal( host_posts( `close` ).length, 0 )

        // The confirm button opens focused: Enter closes
        await open_close()
        await page.waitForSelector( `dialog[open] [data-confirm]` )
        await page.waitForFunction( () => document.activeElement?.hasAttribute( `data-confirm` ) )
        await page.keyboard.press( `Enter` )
        const close = await posted( request => request.body?.kind === `close` )
        assert.equal( close.body.babysit_id, `bs-done` )
        assert.ok( close.body.epoch )
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )

        // Same focus from the header's red Close (Escape cancels; later steps need th-run live)
        await go( page, `/t/th-run` )
        await page.waitForSelector( `[aria-label="Timeline"]` )
        await page.click( `header button[aria-label="Close"]` )
        await page.waitForSelector( `dialog[open] [data-confirm]` )
        await page.waitForFunction( () => document.activeElement?.hasAttribute( `data-confirm` ) )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )
        assert.equal( host_posts( `close` ).filter( request => request.body.babysit_id === `bs-run` ).length, 0 )
    } )

    await step( `a closed thread hands over to the board: your own Close at once, one from elsewhere when it is final`, async () => {
        const at_board = () => page.waitForFunction( () => location.pathname === `/` && document.querySelector( `main section[aria-label="Working"]` ), { timeout: 5_000 } )
        const open = async thread => {
            await go( page, `/t/${ thread }` )
            // The previous thread can still be up: wait for this one's name
            const { title, name } = [ ...fixture.state.sessions, ...fixture.state.fleet.history ].find( entry => entry.thread_id === thread )
            await page.waitForFunction( ( ...names ) => names.some( wanted => wanted && document.querySelector( `main header h1` )?.textContent.includes( wanted ) ), {}, title, name )
            await page.waitForSelector( `[aria-label="Timeline"]` )
        }
        const confirm_close = async () => {
            await page.click( `main header button[aria-label="Close"]` )
            await page.waitForSelector( `dialog[open] [data-confirm]` )
            await animations_done( page )
            await page.click( `dialog[open] [data-confirm]` )
        }

        // At once: the host has not even started, the card is still there and dimmed
        fixture.set_host_delay( 3_000 )
        await open( `th-dry` )
        await confirm_close()
        await at_board()
        assert.ok( fixture.state.sessions.some( session => session.thread_id === `th-dry` ), `forwarded only after the host closed it` )
        await page.waitForSelector( `main [data-thread="th-dry"][data-leaving]` )
        await page.waitForFunction( () => !document.querySelector( `main [data-thread="th-dry"]` ), { timeout: 10_000 } )
        fixture.set_host_delay( 300 )

        // Close, then straight on to another thread: the close landing later leaves you there
        fixture.set_host_delay( 500 )
        await open( `th-parked` )
        await confirm_close()
        await page.waitForFunction( () => location.pathname === `/` )
        await go( page, `/t/th-run` )
        const deadline = Date.now() + 10_000
        while( fixture.state.sessions.some( session => session.thread_id === `th-parked` ) && Date.now() < deadline ) await wait( 50 )
        assert.ok( fixture.state.fleet.history.some( thread => thread.thread_id === `th-parked` ), `the host never closed it` )
        await wait( 800 )
        assert.equal( await page.evaluate( () => location.pathname ), `/t/th-run` )
        fixture.set_host_delay( 300 )

        // Opened on purpose afterwards: it stays, to read or resume
        await open( `th-dry` )
        await wait( 500 )
        assert.equal( await page.evaluate( () => location.pathname ), `/t/th-dry` )

        // A restart passes through history: the page waits for the next launch
        await open( `th-run` )
        const session = fixture.end_session( `th-run`, { closed: false } )
        await page.waitForFunction( () => !document.querySelector( `main header button[aria-label="Close"]` ) )
        await wait( 500 )
        assert.equal( await page.evaluate( () => location.pathname ), `/t/th-run` )
        fixture.state.fleet.history.shift()
        fixture.state.sessions.push( session )
        fixture.set_fleet( {} )
        fixture.touch_sessions()
        await page.waitForSelector( `main header button[aria-label="Close"]` )

        // Closed from elsewhere mid-message: what is being written stays in front of you
        await page.type( `main textarea`, `Half a thought` )
        fixture.end_session( `th-run` )
        await page.waitForFunction( () => !document.querySelector( `main header button[aria-label="Close"]` ) )
        await wait( 500 )
        assert.equal( await page.evaluate( () => location.pathname ), `/t/th-run` )
        await page.click( `main textarea`, { count: 3 } )
        await page.keyboard.press( `Backspace` )

        // The same with only a file attached: leaving would drop it
        await open( `th-done` )
        const input = await page.$( `main form[aria-label="Composer"] input[type="file"]` )
        await input.uploadFile( write_temp( `kept.txt`, `keep me` ) )
        await page.waitForFunction( () => document.querySelector( `main form[aria-label="Composer"]` ).textContent.includes( `kept.txt` ) )
        fixture.end_session( `th-done` )
        await page.waitForFunction( () => !document.querySelector( `main header button[aria-label="Close"]` ) )
        await wait( 500 )
        assert.equal( await page.evaluate( () => location.pathname ), `/t/th-done` )

        // Closed from elsewhere, nothing being written: the board
        await open( `th-triage` )
        fixture.end_session( `th-triage` )
        await at_board()
    } )

    await step( `safe to close: the header Close and its ⋯ item wear the verdict, the dialog leads with it; older monitors keep red`, async () => {
        const css = name => page.evaluate( variable => {
            const probe = document.createElement( `span` )
            probe.style.color = `var(${ variable })`
            document.body.append( probe )
            const { color } = getComputedStyle( probe )
            probe.remove()
            return color
        }, name )
        const close_button = () => page.$eval( `main header button[aria-label="Close"]`, button => ( { color: getComputedStyle( button ).color, tone: button.dataset.closeCheck || null, title: button.title } ) )
        const open = async thread => {
            await go( page, `/t/${ thread }` )
            // The previous thread's header can still be up: wait for this one's title
            const { title } = fixture.state.sessions.find( session => session.thread_id === thread )
            await page.waitForFunction( wanted => document.querySelector( `main header h1` )?.textContent.includes( wanted ), {}, title )
            await page.waitForSelector( `main header button[aria-label="Close"]` )
        }

        // Safe: green, the tooltip says so
        await open( `th-done` )
        assert.deepEqual( await close_button(), { color: await css( `--success` ), tone: `safe`, title: `Close · Safe to close` } )

        // Unsure: amber with the reason
        await open( `th-triage` )
        assert.deepEqual( await close_button(), { color: await css( `--warning-text` ), tone: `unsure`, title: `Close · Unsure · A loop is set and stops when closed` } )

        // Would lose work: pink, and the dialog lists what (plus Archive for a clone)
        await open( `th-dry` )
        assert.equal( ( await close_button() ).tone, `unsafe` )
        assert.equal( ( await close_button() ).color, await css( `--danger` ) )
        await page.click( `main header button[aria-label="Close"]` )
        await page.waitForSelector( `dialog[open] [data-close-check="unsafe"]` )
        if( process.env.SHOTS ) await page.screenshot( { path: `${ process.env.SHOTS }/close-unsafe.png` } )
        const box = await text_of( page, `dialog[open] [data-close-check]` )
        assert.match( box, /Would lose work3 files not committed2 commits not pushedArchive instead keeps the clone/ )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )

        // Its ⋯ menu's Close… carries the same verdict and opens the same dialog
        await click_menu( page, `main header [aria-label="Thread actions"]` )
        assert.equal( await page.$eval( `[role="menu"] [data-item="close"]`, item => item.dataset.tone ), `unsafe` )
        await page.click( `[role="menu"] [data-item="close"]` )
        await page.waitForSelector( `dialog[open] [data-close-check="unsafe"]` )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )

        // A monitor that predates the check: red as before, no verdict in the dialog
        await open( `th-parked` )
        assert.deepEqual( await close_button(), { color: await css( `--danger` ), tone: null, title: `Close` } )
        await page.click( `main header button[aria-label="Close"]` )
        await page.waitForSelector( `dialog[open] [data-confirm]` )
        assert.equal( await page.$( `dialog[open] [data-close-check]` ), null )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )
    } )

    await step( `close when safe: Cancel · When safe · Close now, a badge while it waits, Keep open takes it back; older hosts just close`, async () => {
        const buttons = () => page.$$eval( `dialog[open] button:not([aria-label])`, found => found.map( button => button.textContent ) )
        const open_close = async () => {
            await page.click( `main header button[aria-label="Close"]` )
            await page.waitForSelector( `dialog[open] [data-confirm]` )
            await animations_done( page )
        }
        const closed = () => page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )
        const marks = () => host_posts( `close_when_safe` ).map( ( { body: { babysit_id, on } } ) => ( { babysit_id, on } ) )
        const closes = host_posts( `close` ).length

        // A busy thread: now stays the focused default, waiting is one click away
        await go( page, `/t/th-run` )
        await page.waitForSelector( `[aria-label="Timeline"]` )
        await open_close()
        assert.deepEqual( await buttons(), [ `Cancel`, `When safe`, `Close now` ] )
        await page.waitForFunction( () => document.activeElement?.hasAttribute( `data-confirm` ) )

        // A dropdown at the button: the mouse barely moves, also after the window changes size
        const travel = () => page.evaluate( () => {
            const [ from, to ] = [ `main header button[aria-label="Close"]`, `dialog[open] [data-confirm]` ].map( selector => document.querySelector( selector ).getBoundingClientRect() )
            const middle = box => [ box.left + box.width / 2, box.top + box.height / 2 ]
            const [ [ x1, y1 ], [ x2, y2 ] ] = [ from, to ].map( middle )
            return { below: to.top >= from.bottom, distance: Math.hypot( x2 - x1, y2 - y1 ) }
        } )
        const near = ( { below, distance } ) => assert.ok( below && distance < 100, `Close now is ${ Math.round( distance ) }px away` )
        near( await travel() )
        const viewport = page.viewport()
        // The short one: it scrolls rather than cover the button, so a double click stays harmless
        for( const size of [ { width: 900, height: 220 }, { width: 900, height: 700 } ] ) {
            await page.setViewport( size )
            await wait( 200 )
            near( await travel() )
        }
        if( process.env.SHOTS ) await page.screenshot( { path: `${ process.env.SHOTS }/close-narrow.png` } )
        await page.setViewport( viewport )

        // To the phone layout and back, which replaces the button: still up by the header
        await page.setViewport( { width: 400, height: 700 } )
        await page.waitForSelector( `dialog[open] header` )
        await page.setViewport( viewport )
        await page.waitForFunction( () => !document.querySelector( `dialog[open] header` ) )
        near( await travel() )

        // Leaving the page leaves the question too: it is about a thread you no longer see
        await go( page, `/t/th-done` )
        await closed()
        await go( page, `/t/th-run` )
        await page.waitForSelector( `main header button[aria-label="Close"]` )
        await open_close()

        // A click beside it closes it, and does nothing else
        await page.mouse.click( 500, 600 )
        await closed()
        assert.equal( host_posts( `close` ).length, closes )
        await open_close()
        if( process.env.SHOTS ) await page.screenshot( { path: `${ process.env.SHOTS }/close-desktop.png` } )
        await page.click( `dialog[open] [data-confirm-other]` )
        await closed()
        await page.waitForSelector( `main header [data-close-when-safe]` )
        await posted( request => request.body?.kind === `close_when_safe` )
        assert.deepEqual( marks(), [ { babysit_id: `bs-run`, on: true } ] )

        // The host's own word, not only the click: it survives a reload, on the board card too
        await go( page, `/t/th-run` )
        await page.waitForSelector( `main header [data-close-when-safe]` )
        await go( page, `/board` )
        await page.waitForSelector( `main [data-thread="th-run"] [data-close-when-safe]` )

        // Again: take it back
        await go( page, `/t/th-run` )
        await page.waitForSelector( `main header [data-close-when-safe]` )
        await open_close()
        assert.deepEqual( await buttons(), [ `Cancel`, `Keep open`, `Close now` ] )
        await page.click( `dialog[open] [data-confirm-other]` )
        await closed()
        await page.waitForFunction( () => !document.querySelector( `main header [data-close-when-safe]` ) )
        await posted( request => request.body?.kind === `close_when_safe` && request.body.on === false )
        assert.equal( host_posts( `close` ).length, closes )

        // Three buttons still fit a phone, on one line
        await page.setViewport( { width: 360, height: 740 } )
        await go( page, `/t/th-run` )
        await page.waitForSelector( `[aria-label="Timeline"]` )
        // The "Stays open" toast covers the phone header until dismissed
        await page.waitForSelector( `[aria-label="Dismiss"]` )
        await page.$$eval( `[aria-label="Dismiss"]`, toasts => toasts.forEach( button => button.click() ) )
        await page.waitForFunction( () => !document.querySelector( `[aria-label="Dismiss"]` ) )
        await click_menu( page, `main header [aria-label="Thread actions"]` )
        await click_menu( page, `[role="menu"] [data-item="close"]` )
        await page.waitForSelector( `dialog[open] [data-confirm-other]` )
        await animations_done( page )
        const tops = await page.$$eval( `dialog[open] button:not([aria-label])`, found => found.map( button => Math.round( button.getBoundingClientRect().top ) ) )
        assert.equal( new Set( tops ).size, 1, `buttons wrapped: ${ tops }` )
        if( process.env.SHOTS ) await page.screenshot( { path: `${ process.env.SHOTS }/close-phone.png` } )
        await page.keyboard.press( `Escape` )
        await closed()
        await page.setViewport( { width: 1280, height: 820 } )

        // A monitor that predates it: the plain yes/no
        await go( page, `/t/th-parked` )
        await page.waitForSelector( `[aria-label="Timeline"]` )
        await open_close()
        assert.deepEqual( await buttons(), [ `Cancel`, `Close` ] )
        await page.keyboard.press( `Escape` )
        await closed()
    } )

    await step( `keyboard: j/k cursor, Enter opens, ? help, ⌘K palette, ⌘B board`, async () => {
        await go( page, `/` )
        await page.waitForSelector( `#needs-heading + ul [data-thread]` )
        await page.focus( `body` )
        await page.keyboard.press( `j` )
        await page.keyboard.press( `j` )
        await page.keyboard.press( `k` )
        await page.keyboard.press( `Enter` )
        await page.waitForFunction( () => location.pathname.startsWith( `/t/` ) )

        await page.keyboard.press( `?` )
        await page.waitForSelector( `dialog[open][aria-label="Keyboard shortcuts"]` )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )

        await page.keyboard.down( COMMAND )
        await page.keyboard.press( `KeyK` )
        await page.keyboard.up( COMMAND )
        await page.waitForSelector( `dialog[open][aria-label="Command palette"] input` )
        await page.type( `dialog[open] input`, `go to board` )
        await page.keyboard.press( `Enter` )
        await page.waitForFunction( () => location.pathname === `/` && document.querySelector( `main section[aria-label="Working"]` ) )
        // Three columns: running and waiting share Working
        assert.deepEqual( await page.$$eval( `main section[aria-label]`, sections => sections.map( section => section.getAttribute( `aria-label` ) ) ), [ `Needs you`, `Working`, `Idle` ] )
        // The Loops chip lives in the sidebar only; the board header has New thread
        assert.equal( await page.$( `main header button::-p-text(Brief)` ), null )
        assert.equal( await page.$( `main button::-p-text(Loops)` ), null )
        assert.ok( await page.$( `section[aria-labelledby="needs-heading"] button::-p-text(Loops)` ) )
        // Density is gone: no palette command
        await page.keyboard.down( COMMAND )
        await page.keyboard.press( `KeyK` )
        await page.keyboard.up( COMMAND )
        await page.waitForSelector( `dialog[open] input` )
        await page.type( `dialog[open] input`, `density` )
        assert.doesNotMatch( await text_of( page, `dialog[open]` ), /Density/ )
        // The brief is gone: no palette command either
        await page.click( `dialog[open] input`, { count: 3 } )
        await page.type( `dialog[open] input`, `brief` )
        assert.doesNotMatch( await text_of( page, `dialog[open]` ), /Open brief/i )
        await page.keyboard.press( `Escape` )

        // ⌘B on Apple, Ctrl+B elsewhere goes to the board, even from the composer. The
        // other modifier is text editing (emacs back-char on Mac) and must leave the page alone
        await go( page, `/t/th-done` )
        await page.waitForSelector( `[aria-label="Timeline"]` )
        await page.focus( `main textarea` )
        await page.keyboard.down( OTHER )
        await page.keyboard.press( `KeyB` )
        await page.keyboard.up( OTHER )
        await wait( 200 )
        assert.equal( await page.evaluate( () => location.pathname ), `/t/th-done` )
        for( const modifier of [ COMMAND ] ) {
            await go( page, `/t/th-done` )
            await page.waitForFunction( () => location.pathname === `/t/th-done` )
            // Works mid-typing too
            await page.waitForSelector( `main textarea` )
            await page.focus( `main textarea` )
            await page.keyboard.down( modifier )
            await page.keyboard.press( `KeyB` )
            await page.keyboard.up( modifier )
            await page.waitForFunction( () => location.pathname === `/` )
        }
    } )

    await step( `board: cards are compact, ⌄ unfolds the ask, the whole summary and the note in place (phone and desktop)`, async () => {
        fixture.reset()
        fixture.remote_prefs( { notes: { 'th-ask': { text: `Ask about tablets too`, at: new Date().toISOString() } } } )
        const { summary } = fixture.state.sessions.find( session => session.thread_id === `th-ask` )

        for( const view of [ { width: 390, height: 844, mobile: true }, { width: 1280, height: 820 } ] ) {

            const at = `${ view.width }px`
            const tab = await open_page( view )
            const card = `main section[aria-label="Needs you"] [data-thread="th-ask"]`
            const press = selector => view.mobile ? tab.tap( selector ) : tab.click( selector )
            await tab.waitForSelector( `${ card } [data-note-mark]` )
            const height = () => tab.$eval( card, node => node.offsetHeight )
            assert.ok( await height() <= 66, `card is ${ await height() }px, ${ at }` )
            assert.doesNotMatch( await text_of( tab, card ), /Should compact density/ )

            // Unfolds where it is, in words, uncut; the thread stays closed
            await press( `${ card } [aria-label^="Details of"]` )
            await tab.waitForSelector( `${ card } [data-details]` )
            assert.equal( await tab.evaluate( () => location.pathname ), `/`, at )
            const details = await text_of( tab, `${ card } [data-details]` )
            for( const said of [ `Asks you`, `Claude`, `Should compact density`, summary, `Ask about tablets too` ] ) assert.ok( details.includes( said ), `details lack "${ said }", ${ at }` )
            assert.equal( await tab.$eval( `${ card } [data-summary]`, node => node.scrollHeight <= node.clientHeight + 1 ), true, `summary cut, ${ at }` )

            // And folds again
            await press( `${ card } [aria-label^="Details of"][aria-expanded="true"]` )
            await tab.waitForFunction( selector => !document.querySelector( selector ), {}, `${ card } [data-details]` )

            // A group's ⌄ gives every agent its whole text, an asking one its summary too
            const agent_text = `main [data-group] [data-thread="th-grp-claude"] p`
            const cut = () => tab.$eval( agent_text, node => node.scrollHeight > node.clientHeight + 1 )
            await press( `main [data-group] > header [aria-label^="Details of"]` )
            await tab.waitForSelector( `main [data-group] > header [aria-expanded="true"][aria-label^="Details of"]` )
            assert.equal( await cut(), false, `agent text cut, ${ at }` )
            await tab.waitForSelector( `main [data-group] [data-thread="th-grp-claude"] [data-summary]` )

            // The details open the thread, like the line does
            await press( `${ card } [aria-label^="Details of"]` )
            await tab.waitForSelector( `${ card } [data-summary]` )
            await press( `${ card } [data-summary]` )
            await tab.waitForFunction( () => location.pathname === `/t/th-ask` )
            await tab.close()

        }
        fixture.reset()
    } )

    await step( `a card shows its project's logo with the state on its corner; the thread list keeps its status icons`, async () => {
        await go( page, `/` )
        const all = `[data-thread="th-run"], [data-thread="th-stuck"], [data-thread="th-dry"], [data-thread="th-grp-agy"]`
        await page.waitForFunction( query => document.querySelectorAll( query ).length === 8, {}, all )

        // Each of the four agents, once in the list and once on the board
        const marks = await page.$$eval( all, nodes => nodes.map( node => [ node.dataset.thread, node.querySelector( `a svg[data-agent]` )?.dataset.agent ].join( ` ` ) ).sort() )
        assert.deepEqual( marks, [ `th-dry opencode`, `th-grp-agy antigravity`, `th-run claude`, `th-stuck codex` ].flatMap( mark => [ mark, mark ] ) )

        // A card says the agent in words too, for screen readers and as the icon's tooltip
        const card = `[data-columns] [data-thread="th-stuck"] a [data-state]`
        assert.deepEqual( await page.$eval( card, icon => [ icon.title, icon.textContent ] ), [ `Stuck · Codex`, `Stuck · Codex` ] )

        // In the list the agent's logo sits on the icon's right corner
        const boxes = ( place, ...queries ) => page.$eval( `${ place } [data-thread="th-stuck"]`, ( frame, queries ) => queries.map( query => frame.querySelector( query ).getBoundingClientRect().toJSON() ), queries )
        const on_corner = ( mark, below ) => mark.left > below.left && mark.right > below.right && mark.bottom > below.bottom
        const [ mark, icon ] = await boxes( `[data-sidebar]`, `svg[data-agent]`, `a [data-state]` )
        assert.ok( mark.width === 13 && on_corner( mark, icon ), `agent on the lower right corner of the status icon` )
        assert.equal( await page.$( `[data-sidebar] [data-logo]` ), null )

        // On a card the state sits on the project's logo, and the agent before the project's name
        await page.waitForSelector( `[data-columns] [data-thread="th-stuck"] [data-logo] img` )
        const [ logo, state, agent, repo ] = await boxes( `[data-columns]`, `[data-logo]`, `[data-logo] [data-state]`, `svg[data-agent]`, `[data-repo-pill]` )
        assert.ok( logo.width === 30 && logo.height === 30 && state.width === 16 && on_corner( state, logo ), JSON.stringify( { logo, state } ) )
        assert.ok( agent.left > logo.right && agent.right < repo.left && Math.abs( agent.top + agent.height / 2 - repo.top - repo.height / 2 ) < 3, JSON.stringify( { agent, repo } ) )

        // One that fills its square is shown as it is, a white one gets a dark tile, and a project without one its letter
        const tile_of = id => page.$eval( `[data-columns] [data-thread="${ id }"] [data-logo]`, logo => [ logo.dataset.tile || null, Boolean( logo.querySelector( `img` )?.naturalWidth ), logo.querySelector( `:scope > span[aria-hidden]` )?.textContent || null ] )
        await page.waitForSelector( `[data-columns] [data-thread="th-run"] [data-logo] img` )
        assert.deepEqual( await tile_of( `th-run` ), [ null, true, null ] )
        assert.deepEqual( await tile_of( `th-stuck` ), [ `dark`, true, null ] )
        assert.deepEqual( await tile_of( `th-limit` ), [ `letter`, false, `D` ] )

        // One that could not load is there once the connection is back
        await page.setRequestInterception( true )
        const cut_off = request => request.url().includes( `/api/logos/` ) ? request.abort() : request.continue()
        page.on( `request`, cut_off )
        await page.reload( { waitUntil: `domcontentloaded` } )
        await page.waitForFunction( () => document.querySelector( `[data-columns] [data-thread="th-run"] [data-logo]` )?.dataset.tile === `letter` )
        page.off( `request`, cut_off )
        await page.setRequestInterception( false )
        await page.evaluate( () => window.dispatchEvent( new Event( `online` ) ) )
        await page.waitForSelector( `[data-columns] [data-thread="th-run"] [data-logo] img` )

        // A group: the logo once, on top
        await page.waitForSelector( `[data-columns] [data-group] > header [data-logo] img` )
        assert.equal( await page.$$eval( `[data-columns] [data-group] [data-logo]`, logos => logos.length ), 1 )

        // All of the card's head opens the thread, up to its edges: the icon, the gap beside it and above the title
        const dead = await page.$eval( `[data-columns] [data-thread="th-stuck"]`, card => {
            const { left, top, bottom } = card.getBoundingClientRect()
            const spots = { edge: [ 3, 20 ], icon: [ 24, 24 ], gap: [ 41, 24 ], above: [ 120, 3 ], below: [ 120, bottom - top - 3 ] }
            return Object.keys( spots ).filter( spot => !document.elementFromPoint( left + spots[ spot ][ 0 ], top + spots[ spot ][ 1 ] )?.closest( `a[href="/t/th-stuck"]` ) )
        } )
        assert.deepEqual( dead, [] )
    } )

    await step( `Project logo…: not this image, the letter, an own image, found again; Settings turns them all off`, async () => {

        fixture.reset()
        await go( page, `/` )
        const card = `[data-columns] [data-thread="th-stuck"]`
        const open = async frame => {
            await page.waitForSelector( `${ frame } [aria-haspopup="menu"]` )
            await page.$eval( `${ frame } [aria-haspopup="menu"]`, button => button.click() )
        }
        const source = async words => page.waitForFunction( words => document.querySelector( `[data-logo-source]` )?.textContent.includes( words ), {}, words )
        const press = async ( label, op ) => {
            await click_text( page, `dialog button`, label )
            return posted( request => request.body?.kind === `logo` && request.body.op === op )
        }
        const letter = () => page.waitForSelector( `${ card } [data-tile="letter"]` )
        const image = () => page.waitForSelector( `${ card } [data-logo] img` )

        await image()
        await open( `${ card } [data-thread-menu]` )
        await click_text( page, `[role="menuitem"]`, `Project logo…` )
        await source( `Found in the repository` )
        const { repo_key, logo } = ( await press( `Not this image`, `ignore` ) ).body
        assert.deepEqual( [ repo_key, /^[a-f0-9]{12}$/.test( logo ) ], [ `couchcaster`, true ] )
        await source( `No logo found` )
        await letter()
        await press( `Try all images again`, `find` )
        await source( `Found in the repository` )
        await image()
        await press( `Use the letter`, `letter` )
        await source( `The first letter` )
        await letter()

        // An SVG without a size, then plain noise: whatever it is, a small PNG goes to the host
        const input = await page.$( `dialog input[type="file"]` )
        const noise = Buffer.alloc( 54 + 200 * 200 * 3 )
        noise.write( `BM` )
        for( const [ at, value ] of [ [ 2, noise.length ], [ 10, 54 ], [ 14, 40 ], [ 18, 200 ], [ 22, 200 ], [ 34, noise.length - 54 ] ] ) noise.writeUInt32LE( value, at )
        noise.writeUInt16LE( 1, 26 )
        noise.writeUInt16LE( 24, 28 )
        for( let at = 54; at < noise.length; at++ ) noise[ at ] = at * at * 31 % 251
        const uploads = () => fixture.requests.filter( request => request.body?.kind === `logo` && request.body.op === `upload` ).map( request => request.body.png )
        for( const [ name, bytes ] of [ [ `mine.svg`, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 90 30"><circle cx="45" cy="15" r="15" fill="#c33"/></svg>` ], [ `noise.bmp`, noise ] ] ) {
            const before = uploads().length
            const shown = await page.$eval( `${ card } [data-logo]`, logo => logo.dataset.logo )
            await input.uploadFile( write_temp( name, bytes ) )
            // The second takes the first one's place: asked
            if( before ) await click_text( page, `dialog button`, `Replace` )
            await source( `Your own image` )
            await page.waitForFunction( ( css, shown ) => {
                const logo = document.querySelector( `${ css } [data-logo]` )
                return logo.querySelector( `img` )?.naturalWidth === 96 && logo.dataset.logo !== shown
            }, {}, card, shown )
            assert.equal( uploads().length, before + 1 )
        }
        assert.ok( uploads().every( png => png.startsWith( `iVBORw0KGgo` ) && png.length <= 28_000 ) )

        // Babysit has the only copy: asked first
        await click_text( page, `dialog button`, `Find in repository` )
        await page.waitForFunction( () => document.body.textContent.includes( `Remove your image?` ) )
        await click_text( page, `dialog button`, `Cancel` )
        await source( `Your own image` )

        // Not an image: said so, and what was there stays
        await input.uploadFile( write_temp( `notes.png`, `just text` ) )
        await page.waitForFunction( () => document.body.textContent.includes( `this browser can't show that file` ) )
        assert.equal( uploads().length, 2 )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )

        // A group has it too
        await open( `[data-columns] [data-group] > header` )
        await click_text( page, `[role="menuitem"]`, `Project logo…` )
        await page.waitForSelector( `[data-logo-source]` )
        await page.keyboard.press( `Escape` )

        // Off for everything: letters, and nothing left to change on a card
        const toggle = async () => {
            await page.click( `[aria-label="Settings"]` )
            await page.waitForFunction( () => document.querySelector( `#settings` )?.open )
            await page.click( `nav[aria-label="Settings sections"] ::-p-text(Lists)` )
            await page.evaluate( () => [ ...document.querySelectorAll( `#settings label` ) ].find( row => row.textContent.startsWith( `Project logos` ) ).querySelector( `input` ).click() )
        }
        await toggle()
        await posted( request => request.body?.kind === `logo` && request.body.op === `off` )
        await letter()
        await page.keyboard.press( `Escape` )
        await open( `${ card } [data-thread-menu]` )
        await page.waitForSelector( `[role="menuitem"][data-item="labels"]` )
        assert.equal( await page.$( `[role="menuitem"][data-item="logo"]` ), null )
        await page.keyboard.press( `Escape` )
        await toggle()
        await image()
        await page.keyboard.press( `Escape` )

        // The last page of an older version is still cached: menus and Settings open before its fleet is there
        await page.waitForFunction( () => localStorage.getItem( `babysit-snapshot` ) )
        const { identifier } = await page.evaluateOnNewDocument( () => {
            const cached = JSON.parse( localStorage.getItem( `babysit-snapshot` ) )
            delete cached.fleet.logo_control
            localStorage.setItem( `babysit-snapshot`, JSON.stringify( cached ) )
        } )
        const failures = []
        const failed = error => failures.push( error.message )
        page.on( `pageerror`, failed )
        await page.setRequestInterception( true )
        const no_api = request => request.url().includes( `/api/fleet` ) ? request.abort() : request.continue()
        page.on( `request`, no_api )
        await page.reload( { waitUntil: `domcontentloaded` } )
        await page.waitForSelector( `[data-columns] [data-group]` )
        page.off( `request`, no_api )
        page.off( `pageerror`, failed )
        await page.setRequestInterception( false )
        assert.deepEqual( failures, [] )
        await page.removeScriptToEvaluateOnNewDocument( identifier )
        fixture.reset()
        await page.reload( { waitUntil: `domcontentloaded` } )
        await image()

    } )

    await step( `board: titles show in full, on as many lines as they need; the repo and time always start right under them`, async () => {

        fixture.reset()
        const long = `Investigate why the nightly dependency loop keeps reopening pull requests that were already merged and closed by hand`
        fixture.state.sessions.forEach( session => {
            if( session.thread_id === `th-ask` ) session.title = long
            if( session.group ) session.first_message = long
        } )
        // One card snoozed: in a column its wake time (the longest there is: Tomorrow 11:53 PM) shares the repo's line
        fixture.remote_prefs( { snooze: { 'th-done': { until: new Date( new Date().setHours( 47, 53, 0, 0 ) ).toISOString(), at: new Date().toISOString() } } } )

        for( const [ width, height ] of [ [ 390, 844 ], [ 700, 900 ], [ 1280, 820 ], [ 1440, 900 ], [ 1800, 1000 ] ] ) {

            const at = `${ width }px`
            const tab = await open_page( { width, height, mobile: width < 1000 } )
            await tab.waitForSelector( `main [data-group]` )

            const cards = await tab.$$eval( `main section > [data-thread], main [data-group] > header`, nodes => nodes.map( node => {
                const title = node.querySelector( `strong` )
                const range = document.createRange()
                range.selectNodeContents( title )
                const [ text, box, meta, card ] = [ range, title, node.querySelector( `[data-meta], [data-repo-pill]` ), node ].map( part => part.getBoundingClientRect() )
                return {
                    title: title.textContent,
                    lines: Math.round( text.height / parseFloat( getComputedStyle( title ).lineHeight ) ),
                    cut: title.scrollWidth > title.clientWidth + 1 || title.scrollHeight > title.clientHeight + 1 || text.right > card.right || box.bottom > card.bottom,
                    // Right under the title, starting where it starts
                    placed: meta.top >= box.bottom - 1 && meta.top <= box.bottom + 3 && Math.abs( meta.left - box.left ) <= 1,
                }
            } ) )
            assert.deepEqual( cards.filter( card => card.cut ), [], `cut titles, ${ at }` )
            assert.deepEqual( cards.filter( card => !card.placed ), [], `repo and time not under the title, ${ at }` )
            const long_ones = cards.filter( card => card.title === long )
            assert.ok( long_ones.length === 2 && long_ones.every( card => card.lines >= 2 ), `a thread's and a group's long title: ${ JSON.stringify( long_ones ) }, ${ at }` )
            const short = cards.find( card => card.title === `Pick a database` )
            assert.ok( short?.lines === 1, `short card ${ JSON.stringify( short ) }, ${ at }` )

            // ⋯ opens on the last line: its dots stay below a long title
            if( width >= 1000 ) {
                const card = `main section > [data-thread="th-ask"]`
                await tab.hover( `${ card } a` )
                await wait( 250 )
                const [ dots, title ] = await tab.$eval( card, node => [ `[data-thread-menu] svg`, `strong` ].map( part => node.querySelector( part ).getBoundingClientRect().toJSON() ) )
                assert.ok( dots.top >= title.bottom - 2, `⋯ covers the title: ${ dots.top } < ${ title.bottom }, ${ at }` )
                // On a snoozed one it stays inside the card, clear of the wake time
                await tab.hover( `main section > [data-thread="th-done"] a` )
                await wait( 250 )
                const snoozed = await tab.$eval( `main section > [data-thread="th-done"]`, node => {
                    const [ card, menu, chip ] = [ node, ...[ `[data-thread-menu] svg`, `[data-snooze]` ].map( part => node.querySelector( part ) ) ].map( part => part.getBoundingClientRect() )
                    const apart = menu.bottom <= chip.top + 1 || menu.right <= chip.left + 1
                    const repo = node.querySelector( `[data-repo-pill]` ).getBoundingClientRect()
                    const clear = repo.right <= chip.left + 1 || repo.bottom <= chip.top + 1
                    // The repo's name shows in full
                    const pill = node.querySelector( `[data-repo-pill]` )
                    return { inside: menu.top >= card.top && menu.bottom <= card.bottom && chip.bottom < card.bottom, apart, clear, whole: pill.scrollWidth <= pill.clientWidth }
                } )
                // Beside the wake time the card still opens the thread
                assert.ok( await tab.$eval( `main section > [data-thread="th-done"]`, node => {
                    const [ chip, fold ] = [ `[data-snooze] button`, `[aria-expanded]:not([aria-haspopup])` ].map( part => node.querySelector( part ).getBoundingClientRect() )
                    // Wide cards have it beside the title, against the arrow
                    if( fold.left - chip.right < 20 ) return true
                    return Boolean( document.elementFromPoint( chip.right + 10, chip.top + chip.height / 2 )?.closest( `a[href="/t/th-done"]` ) )
                } ), `dead spot beside the wake time, ${ at }` )
                assert.deepEqual( snoozed, { inside: true, apart: true, clear: true, whole: true }, at )
            }
            await tab.close()

        }
        fixture.reset()
    } )

    await step( `board: columns stay 320px wide and scroll sideways where they do not fit; phones stack them`, async () => {

        // [ width, height, scrolls sideways, stacked ]
        const views = [ [ 1440, 900, false, false ], [ 1180, 820, true, false ], [ 820, 1180, true, false ], [ 844, 390, false, true ], [ 390, 844, false, true ], [ 1280, 450, true, false ] ]
        for( const [ width, height, scrolls, stacks ] of views ) {

            const at = `${ width }x${ height }`
            const tab = await open_page( { width, height, mobile: width < 1280 } )
            await tab.waitForSelector( `main section[aria-label="Idle"] [data-thread]` )
            const board = () => tab.$eval( `main [data-columns]`, columns => {
                const boxes = [ ...columns.children ].map( column => column.getBoundingClientRect() )
                return {
                    narrowest: Math.min( ...boxes.map( box => box.width ) ),
                    stacked: boxes[ 0 ].bottom <= boxes[ 1 ].top,
                    scrolls: columns.scrollWidth > columns.clientWidth + 1,
                    idle_shown: boxes[ 2 ].right <= innerWidth + 1,
                    heading: Math.round( document.querySelector( `main h1` ).getBoundingClientRect().left ),
                }
            } )

            const before = await board()
            assert.equal( before.stacked, stacks, `stacked, ${ at }` )
            assert.equal( before.scrolls, scrolls, `sideways, ${ at }` )
            assert.equal( before.idle_shown, !scrolls, `Idle in view, ${ at }` )
            // Containing it kills Mac swipe-back, also where the columns fit
            assert.equal( await contained_x( tab ), 0, `overscroll-behavior-x must stay auto on the board, ${ at }` )
            if( !stacks ) assert.ok( before.narrowest >= 320, `column is ${ before.narrowest }px, ${ at }` )

            if( scrolls ) {

                // At their narrowest the columns still show whole titles
                const cut = await tab.$$eval( `main section > [data-thread] strong`, titles => titles.filter( title => title.scrollWidth > title.clientWidth + 1 ).map( title => title.textContent ) )
                assert.deepEqual( cut, [], `cut titles, ${ at }` )

                // Sideways over a card, a finger or a wheel brings Idle into view; no thread or menu opens
                const card = await ( await tab.$( `main section[aria-label="Needs you"] [data-thread]` ) ).boundingBox()
                const [ x, y ] = [ card.x + card.width - 20, card.y + 20 ]
                const swipe = async () => {
                    await tab.touchscreen.touchStart( x, y )
                    for( let moved = 20; moved <= 240; moved += 20 ) await tab.touchscreen.touchMove( x - moved, y )
                    await tab.touchscreen.touchEnd()
                    await wait( 300 )
                }
                if( width < 1280 ) for( let swipes = 0; swipes < 3; swipes++ ) await swipe()
                else {
                    await tab.mouse.move( x, y )
                    await tab.mouse.wheel( { deltaX: 2_000 } )
                }
                await tab.waitForFunction( () => document.querySelector( `main section[aria-label="Idle"]` ).getBoundingClientRect().right <= innerWidth )
                assert.equal( await tab.evaluate( () => location.pathname + document.querySelectorAll( `dialog[open]` ).length ), `/0`, `the gesture opened something, ${ at }` )
                assert.equal( ( await board() ).heading, before.heading, `heading moved, ${ at }` )

            }
            await tab.close()

        }
    } )

    await step( `board: a card dragged onto Idle stays there until you take it out`, async () => {
        await go( page, `/` )
        await page.waitForSelector( `main section[aria-label="Needs you"] [data-thread="th-question"]` )

        // Headless Chrome fires no dragover for CDP mouse moves: dispatch the
        // drag's own events with one DataTransfer per gesture, as the browser would
        // (dragstart in its own call: a browser renders a frame before the first dragover).
        // Returns, per event, whether the page cancelled it (dragover must, for a drop to happen)
        const drag = ( id, kinds, payload = id ) => page.evaluate( ( thread, events, data ) => {
            window.__drag ??= new DataTransfer()
            const card = document.querySelector( `main [data-thread="${ thread }"] a` )
            const idle = document.querySelector( `main section[aria-label="Idle"] h2` )
            return events.map( kind => {
                // A tampered payload: the same type, another thread
                if( kind === `drop` && data !== thread ) window.__drag.setData( `application/x-babysit-thread`, data )
                const target = kind === `dragstart` || kind === `dragend` ? card : idle
                const event = new DragEvent( kind, { bubbles: true, cancelable: true, dataTransfer: window.__drag } )
                target.dispatchEvent( event )
                if( kind === `dragend` || kind === `drop` ) delete window.__drag
                return event.defaultPrevented
            } )
        }, id, kinds, payload )
        const drop_state = () => page.$eval( `main section[aria-label="Idle"]`, column => column.dataset.drop ?? null )
        const idle_heading = () => text_of( page, `main section[aria-label="Idle"] h2` )
        const snoozes = () => host_posts( `prefs` ).filter( request => request.body.patch?.snooze )

        // A card already in Idle can't be put there again: the column never arms
        await drag( `th-parked`, [ `dragstart` ] )
        assert.deepEqual( await drag( `th-parked`, [ `dragover` ] ), [ false ] )
        assert.equal( await drop_state(), null )
        await drag( `th-parked`, [ `dragend` ] )

        // Picked up, Idle says what a drop does; over it, it accepts the card
        await drag( `th-question`, [ `dragstart` ] )
        await page.waitForFunction( () => document.querySelector( `main section[aria-label="Idle"]` ).dataset.drop === `ready` )
        assert.match( await idle_heading(), /Idle · drop to keep here/i )
        assert.deepEqual( await drag( `th-question`, [ `dragover` ] ), [ true ] )
        await page.waitForFunction( () => document.querySelector( `main section[aria-label="Idle"]` ).dataset.drop === `over` )

        // Let go anywhere else (or Escape): nothing snoozed, Idle back to its count
        await drag( `th-question`, [ `dragend` ] )
        await page.waitForFunction( () => !document.querySelector( `main section[aria-label="Idle"]` ).dataset.drop )
        assert.match( await idle_heading(), /Idle · \d+/ )

        // A payload that isn't the card picked up here (another tab's card) is
        // refused, yet still cancelled so the dropped link never navigates
        await drag( `th-question`, [ `dragstart` ] )
        assert.deepEqual( await drag( `th-question`, [ `dragover`, `drop`, `dragend` ], `th-ask` ), [ true, true, false ] )

        // Dropped: no end time, and the card rests in Idle (the only snooze: the refused one sent nothing)
        await drag( `th-question`, [ `dragstart` ] )
        assert.deepEqual( await drag( `th-question`, [ `dragover`, `drop` ] ), [ true, true ] )
        const saved = await posted( request => request.body?.kind === `prefs` && request.body.patch?.snooze?.[ `th-question` ] )
        assert.deepEqual( saved.body.patch.snooze[ `th-question` ], { until: null } )
        await page.waitForSelector( `main section[aria-label="Idle"] [data-thread="th-question"]` )
        assert.equal( await page.$( `main section[aria-label="Needs you"] [data-thread="th-question"]` ), null )
        // The card moved columns mid-gesture: its dragend is lost, yet Idle disarms
        await page.waitForFunction( () => !document.querySelector( `main section[aria-label="Idle"]` ).dataset.drop )
        assert.equal( snoozes().length, 1 )

        // The host's copy says so too: still there after a reload, with its age instead of a wake time
        await go( page, `/` )
        const kept = await page.waitForSelector( `main section[aria-label="Idle"] [data-thread="th-question"]` )
        assert.equal( await kept.$( `[data-snooze]` ), null )
        assert.ok( await kept.$( `time` ) )

        // A card that changes column mid-drag (Working → Needs you as its agent asks)
        // fires its dragend on a detached node: Idle disarms anyway
        await drag( `th-run`, [ `dragstart` ] )
        await page.waitForFunction( () => document.querySelector( `main section[aria-label="Idle"]` ).dataset.drop === `ready` )
        fixture.show_question( `bs-run`, readFileSync( new URL( `../../tests/fixtures/claude/ask-user-question-preview-2.1.333.txt`, import.meta.url ), `utf8` ) )
        await page.waitForSelector( `main section[aria-label="Needs you"] [data-thread="th-run"]` )
        await page.waitForFunction( () => !document.querySelector( `main section[aria-label="Idle"]` ).dataset.drop )
        await page.evaluate( () => delete window.__drag )
        fixture.reset()
        await page.waitForSelector( `main section[aria-label="Working"] [data-thread="th-run"]` )

        // Working cards go too
        await drag( `th-run`, [ `dragstart` ] )
        assert.deepEqual( await drag( `th-run`, [ `dragover`, `drop` ] ), [ true, true ] )
        await posted( request => request.body?.kind === `prefs` && request.body.patch?.snooze?.[ `th-run` ] )
        await page.waitForSelector( `main section[aria-label="Idle"] [data-thread="th-run"]` )

        // Its menu takes it out again
        await page.hover( `main [data-thread="th-run"]` )
        await click_menu( page, `main [data-thread="th-run"] [data-thread-menu] button` )
        await click_menu( page, `[role="menu"] [data-item="unkeep"]` )
        await page.waitForSelector( `main section[aria-label="Working"] [data-thread="th-run"]` )
        assert.equal( snoozes().at( -1 ).body.patch.snooze[ `th-run` ], null )

        // Kept in Idle, then closed: resuming it takes it out
        fixture.remote_prefs( { snooze: { 'th-closed-1': { until: null } } } )
        await go( page, `/t/th-closed-1` )
        // The drop's toast lies over the button
        await page.waitForSelector( `[aria-label="Timeline"]` )
        await clear_toasts( page )
        await page.waitForFunction( () => !document.querySelector( `[aria-label="Dismiss"]` ) )
        await click_text( page, `main button`, `Resume` )
        const resumed = await posted( request => request.body?.kind === `prefs` && request.body.patch?.snooze && `th-closed-1` in request.body.patch.snooze )
        assert.equal( resumed.body.patch.snooze[ `th-closed-1` ], null )
    } )

    await step( `board: the funnel shows only ticked repositories, says what needs you elsewhere, and is remembered (desktop and phone)`, async () => {
        for( const phone of [ false, true ] ) {

            const tab = await open_page( phone ? { width: 390, height: 844, mobile: true } : {} )
            const cards = () => tab.$$eval( `[data-columns] [data-repo-name]`, nodes => [ ...new Set( nodes.map( node => node.dataset.repoName ) ) ].sort() )
            const wait_cards = names => tab.waitForFunction( wanted => [ ...new Set( [ ...document.querySelectorAll( `[data-columns] [data-repo-name]` ) ].map( node => node.dataset.repoName ) ) ].sort().join() === wanted, {}, names.join() )
            await go( tab, `/` )
            await tab.waitForSelector( `[data-columns] [data-thread]` )
            const everything = await cards()
            assert.ok( everything.length >= 3, `the fixture has several repositories: ${ everything }` )
            const total = await tab.$eval( `main header p`, node => node.textContent )

            // The list stays open while you tick
            await tab.click( `[data-repo-filter]` )
            await tab.waitForSelector( `[role="dialog"][aria-label^="Filter by repository"]`, { visible: true } )
            const tick = name => click_text( tab, `[role="dialog"] label`, name )
            await tick( `couchcaster` )
            await wait_cards( [ `couchcaster` ] )
            await tick( `dolist` )
            await wait_cards( [ `couchcaster`, `dolist` ] )
            assert.equal( await tab.$eval( `[data-repo-filter]`, node => node.textContent ), `2` )
            await tick( `dolist` )
            await wait_cards( [ `couchcaster` ] )
            assert.match( await tab.$eval( `main header p`, node => node.textContent ), /^2 need you · \d+ shown$/ )
            assert.equal( await tab.evaluate( () => document.documentElement.scrollWidth <= innerWidth ), true )

            // Kept after a reload; the line counts the rest and clears the filter. The list on the left stays whole
            await tab.keyboard.press( `Escape` )
            await go( tab, `/` )
            await wait_cards( [ `couchcaster` ] )
            assert.match( await tab.$eval( `[data-missed]`, node => node.textContent ), /^\d+ more need you in other repositories/ )
            if( !phone ) assert.ok( await tab.$( `aside [data-thread="th-question"]` ) )

            // A long list scrolls behind the line, which stays in view
            const in_view = () => tab.$eval( `[data-missed]`, node => {
                const { bottom } = node.getBoundingClientRect()
                return bottom <= node.closest( `section` ).getBoundingClientRect().bottom + 1
            } )
            if( !phone ) {
                await tab.setViewport( { width: 1280, height: 280 } )
                assert.ok( await tab.$eval( `[data-missed]`, node => node.closest( `section` ).scrollHeight > node.closest( `section` ).clientHeight ), `the column scrolls` )
                assert.ok( await in_view(), `the line stays in view` )
                await tab.setViewport( { width: 1280, height: 820 } )
            }

            await tab.click( `[data-missed]` )
            await wait_cards( everything )
            assert.equal( await tab.$( `[data-missed]` ), null )
            assert.equal( await tab.$eval( `main header p`, node => node.textContent ), total )
            await tab.close()

        }
    } )

    await step( `prefs: view toggles are host requests`, async () => {
        await go( page, `/` )
        // Grouped by default; the toggle lives in the View options popover
        await page.waitForSelector( `[aria-label="New thread in babysit"]` )
        await page.click( `[aria-label="Threads view options"]` )
        await click_text( page, `[role="dialog"][aria-label="Threads view options"] label`, `Group by repo` )
        const prefs = await posted( request => request.body?.kind === `prefs` && request.body.patch.view )
        assert.equal( prefs.body.patch.view.group_repo, false )
        await page.waitForFunction( () => !document.querySelector( `[aria-label="New thread in babysit"]` ) )

        // One line per row: glyph, title, then the repo once groups stop saying it
        const row = () => page.$eval( `section[aria-labelledby="threads-heading"] [data-thread="th-run"] a`, link => ( {
            text: link.textContent, tooltip: link.title, label: link.getAttribute( `aria-label` ), height: link.getBoundingClientRect().height, times: link.querySelectorAll( `time` ).length,
        } ) )
        await page.waitForFunction( () => document.querySelector( `[data-thread="th-run"] a` )?.textContent.endsWith( `babysit` ) )
        const flat = await row()
        assert.equal( flat.times, 0 )
        assert.ok( flat.height <= 44, `one line, got ${ flat.height }px` )
        assert.match( flat.tooltip, /babysit · Claude/ )
        assert.equal( flat.label, flat.tooltip.replaceAll( ` · `, `, ` ) )

        // The quick toggle beside the Threads heading flips it back in one click
        await page.keyboard.press( `Escape` )
        assert.equal( await page.$eval( `button[aria-label="Group Threads by repo"]`, button => button.getAttribute( `aria-pressed` ) ), `false` )
        await page.click( `button[aria-label="Group Threads by repo"]` )
        await page.waitForFunction( () => document.querySelector( `[aria-label="New thread in babysit"]` ) )
        const grouped = await row()
        assert.ok( !grouped.text.endsWith( `babysit` ), `grouped rows drop the repo: ${ grouped.text }` )
        assert.match( grouped.tooltip, /babysit/ )
        await posted( request => request.body?.kind === `prefs` && request.body.patch.view?.group_repo === true )
        await page.waitForSelector( `[aria-label="New thread in babysit"]` )

        // The group's "+" already picked the repo: the sheet starts on its chip, typing the message
        await page.$eval( `[aria-label="New thread in babysit"]`, button => button.click() )
        await page.waitForSelector( `dialog [aria-label="Repo: babysit, change"]` )
        await page.waitForFunction( () => document.activeElement?.id === `first-message` )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )
    } )

    await step( `sections: an older dispatcher (no sections feature) keeps section defaults, Threads keeps its view`, async () => {
        await go( page, `/` )
        fixture.set_fleet( { host_features: [ `prompts` ] } )
        // Each section re-renders by itself: wait for both, not one and then look
        await page.waitForFunction( () => !document.querySelector( `button[aria-label="Group Loops by repo"], button[aria-label="Group Archive by repo"]` ) )
        // Threads writes `view`, which every host takes; Select stays in every View menu
        await page.waitForSelector( `button[aria-label="Group Threads by repo"]` )
        await page.$eval( `button[aria-label="Loops view options"]`, button => button.click() )
        const panel = await text_of( page, `[role="dialog"][aria-label="Loops view options"]` )
        assert.doesNotMatch( panel, /Sort|Group by repo/ )
        assert.match( panel, /Select threads/ )
        await page.keyboard.press( `Escape` )
        // Its view validator predates loop_countdown: view patches leave the key out
        await page.$eval( `button[aria-label="Group Threads by repo"]`, button => button.click() )
        const { view } = ( await posted( request => request.body?.kind === `prefs` && request.body.patch.view ) ).body.patch
        assert.equal( `loop_countdown` in view, false )
        await page.$eval( `button[aria-label="Group Threads by repo"]`, button => button.click() )
        await posted( request => request.body?.kind === `prefs` && request.body.patch.view?.group_repo === true )
    } )

    await step( `sections: Loops and Archive sort and group on their own`, async () => {
        await page.keyboard.press( `Escape` )
        await go( page, `/` )
        await page.waitForSelector( `#loops-heading` )
        // DOM clicks: the low sidebar sections may sit below the scroller's fold
        const press = async selector => {
            await page.waitForSelector( selector )
            await page.$eval( selector, element => element.click() )
        }
        const pick_sort = label => page.$$eval( `[role="dialog"][aria-label="Loops view options"] [role="radio"]`, ( radios, wanted ) => radios.find( radio => radio.textContent === wanted ).click(), label )
        const loop_groups = () => page.$$eval( `section[aria-labelledby="loops-heading"] h3`, headers => headers.map( header => header.textContent ) )

        // Loops group by repo out of the box; the one-click toggle sends only `sections`
        assert.ok( ( await loop_groups() ).length > 0, `loops grouped by default` )
        await press( `button[aria-label="Group Loops by repo"]` )
        const { patch } = ( await posted( request => request.body?.kind === `prefs` && request.body.patch.sections ) ).body
        assert.equal( patch.view, undefined )
        assert.deepEqual( patch.sections, { loops: { group_repo: false } } )
        await page.waitForFunction( () => !document.querySelector( `section[aria-labelledby="loops-heading"] h3` ) )

        // The Loops View menu offers its own sorts
        await press( `button[aria-label="Loops view options"]` )
        const sorts = await page.$$eval( `[role="dialog"][aria-label="Loops view options"] [role="radio"]`, radios => radios.map( radio => radio.textContent ) )
        assert.deepEqual( sorts, [ `Next run`, `Recent`, `State` ] )
        await pick_sort( `Recent` )
        await posted( request => request.body?.patch?.sections?.loops?.sort === `recent` )
        await page.keyboard.press( `Escape` )

        // A repo group folds (per device) and takes its rows out of j/k reach. Fold
        // the group that holds th-run: an earlier launch may still show a second babysit group
        const run_group = `section[aria-labelledby="threads-heading"] div:has(> ul [data-thread="th-run"])`
        const run_shown = () => page.$( `section[aria-labelledby="threads-heading"] [data-thread="th-run"]` )
        // Read in one page tick: a re-render between lookup and read would detach a handle
        const group_id = await ( await page.waitForFunction( css => {
            const group = document.querySelector( css )
            return group?.parentElement ? [ ...group.parentElement.children ].indexOf( group ) + 1 : false
        }, {}, run_group ) ).jsonValue() - 1
        await page.waitForFunction( css => {
            const button = document.querySelector( `${ css } h3 button[aria-label$=" babysit"]` )
            button?.click()
            return Boolean( button )
        }, {}, run_group )
        await page.waitForFunction( () => !document.querySelector( `section[aria-labelledby="threads-heading"] [data-thread="th-run"]` ) )
        // Searching sets folds aside, so a hit never hides; clearing brings the fold back
        await page.keyboard.press( `/` )
        await page.waitForFunction( () => document.activeElement?.matches( `[data-search]` ) )
        await page.keyboard.type( `repo:babysit` )
        await page.waitForSelector( `section[aria-labelledby="threads-heading"] [data-thread="th-run"]` )
        // Escape in the field clears the query and closes search
        await page.focus( `[data-search]` )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `section[aria-labelledby="threads-heading"] [data-thread="th-run"]` ) )
        const folded_header = `section[aria-labelledby="threads-heading"] details > div:nth-child(${ group_id + 1 }) h3 [aria-label="Unfold babysit"]`
        await press( folded_header )
        await page.waitForSelector( run_group )
        assert.ok( await run_shown() )

        // Search tokens filter every section
        await page.keyboard.press( `/` )
        await page.waitForFunction( () => document.activeElement?.matches( `[data-search]` ) )
        await page.keyboard.type( `repo:zzz-nothing` )
        await page.waitForFunction( () => !document.querySelector( `#loops-heading` ) )
        await page.click( `[data-search]`, { clickCount: 3 } )
        await page.keyboard.press( `Backspace` )
        await page.keyboard.press( `Escape` )
        await page.waitForSelector( `#loops-heading` )

        // Back to defaults for the steps after
        await press( `button[aria-label="Group Loops by repo"]` )
        await press( `button[aria-label="Loops view options"]` )
        await pick_sort( `Next run` )
        await page.keyboard.press( `Escape` )
        await posted( request => request.body?.patch?.sections?.loops?.sort === `next` )
    } )

    await step( `loops: own section, routine runs stay out of Needs you until + Loops`, async () => {
        // The View popover from the step before covers the Needs you corner
        await page.keyboard.press( `Escape` )
        await go( page, `/` )
        await page.waitForSelector( `#loops-heading` )
        const loops = await page.$$eval( `section[aria-labelledby="loops-heading"] [data-thread]`, items => items.map( item => item.dataset.thread ) )
        assert.deepEqual( loops.sort(), [ `th-triage`, `th-wait` ] )
        // Loops leave the repo groups
        assert.equal( await page.$( `section[aria-labelledby="threads-heading"] [data-thread="th-wait"]` ), null )
        // Loops glyph their live state like threads (th-wait waits on background work); at rest, unread or not, the loop glyph
        const loop_state = thread => page.$eval( `section[aria-labelledby="loops-heading"] li[data-thread="${ thread }"]`, item => item.dataset.state )
        assert.equal( await loop_state( `th-wait` ), `waiting` )
        assert.equal( await loop_state( `th-triage` ), `loop` )
        // Near midnight the next run is tomorrow and gains a date ("next Dec 3 12:01 AM")
        assert.match( await text_of( page, `section[aria-labelledby="loops-heading"]` ), /next (?:\w{3} \d{1,2} )?\d{1,2}:\d{2}/ )

        // Needs you, Threads and Loops fold; the Loops icon matches the other headings
        for( const id of [ `needs-heading`, `threads-heading`, `loops-heading` ] ) {
            // Near the heading's start: its corner tools sit over the right half (more so with a scrollbar)
            await page.click( `#${ id }`, { offset: { x: 24, y: 12 } } )
            assert.equal( await page.$eval( `#${ id }`, summary => summary.parentElement.open ), false, `${ id } folds` )
            await page.click( `#${ id }`, { offset: { x: 24, y: 12 } } )
            assert.equal( await page.$eval( `#${ id }`, summary => summary.parentElement.open ), true, `${ id } unfolds` )
        }
        assert.equal( await page.$eval( `#loops-heading svg`, icon => Math.round( icon.getBoundingClientRect().width ) ), 14 )

        // th-triage finished a run (needs: done): routine for a loop
        assert.equal( await page.$( `#needs-heading + ul [data-thread="th-triage"]` ), null )
        await page.click( `section[aria-labelledby="needs-heading"] button::-p-text(Loops)` )
        const prefs = await posted( request => request.body?.kind === `prefs` && request.body.patch.view?.include_loops === true )
        assert.equal( prefs.body.patch.view.include_quiet, false )
        await page.waitForSelector( `#needs-heading + ul [data-thread="th-triage"]` )
        assert.equal( await page.$eval( `section[aria-labelledby="needs-heading"] button::-p-text(Loops)`, button => button.getAttribute( `aria-pressed` ) ), `true` )

        // The board (desktop home) follows the same toggle
        assert.ok( await page.$( `main section[aria-label="Needs you"] ::-p-text(Inbox triage)` ) )
        await page.click( `section[aria-labelledby="needs-heading"] button::-p-text(Loops)` )
        await page.waitForFunction( () => !document.querySelector( `#needs-heading + ul [data-thread="th-triage"]` ) )
        assert.equal( await page.$( `main ::-p-text(Inbox triage)` ), null )

        // Quiet is gone: no chip, and the parked thread stays in its repo group, muted with a hollow glyph
        assert.equal( await page.$( `button::-p-text(Quiet)` ), null )
        assert.equal( await page.$( `summary::-p-text(Quiet)` ), null )
        assert.ok( await page.$( `section[aria-labelledby="threads-heading"] li[data-inactive][data-thread="th-parked"]` ) )
        assert.equal( await page.$eval( `[data-thread="th-parked"] strong`, title => getComputedStyle( title ).fontWeight ), `500` )
    } )

    await step( `sidebar: search hides behind the magnifier, sections remember folding, rail lists sections only`, async () => {
        await go( page, `/` )
        // No field until asked; / opens and focuses it; the query filters the list
        assert.equal( await page.$( `[data-search]` ), null )
        await page.keyboard.press( `/` )
        await page.waitForFunction( () => document.activeElement?.matches( `[data-search]` ) )
        await page.keyboard.type( `spike` )
        await page.waitForFunction( () => [ ...document.querySelectorAll( `section[aria-labelledby="threads-heading"] li[data-thread]` ) ].every( row => row.dataset.thread === `th-parked` ) )
        assert.ok( await page.$( `section[aria-labelledby="threads-heading"] [data-thread="th-parked"]` ) )
        // Escape clears and closes it
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `[data-search]` ) )
        assert.ok( await page.$( `[aria-label="Search threads (/)"]` ) )

        // A folded section stays folded after a reload
        await page.click( `#threads-heading` )
        // <details> reports the fold a moment later: a reload before that would lose it
        await page.waitForFunction( () => JSON.parse( localStorage.getItem( `babysit.sections` ) || `{}` ).threads === false )
        await go( page, `/` )
        await page.waitForSelector( `#threads-heading` )
        assert.equal( await page.$eval( `#threads-heading`, summary => summary.parentElement.open ), false )
        await page.click( `#threads-heading` )

        // Rail: section icons, no thread rows; a section opens as a flyout, never the sidebar
        await page.click( `[aria-label="Collapse sidebar"]` )
        await posted( request => request.body?.kind === `prefs` && request.body.patch.view?.rail === true )
        await page.waitForSelector( `nav[aria-label="Sections"]` )
        assert.equal( await page.$( `aside [data-thread]` ), null )
        await page.click( `nav[aria-label="Sections"] button[aria-label="Threads"]` )
        await page.waitForSelector( `#rail-flyout [data-thread]` )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `#rail-flyout` ) )
        assert.ok( await page.$( `nav[aria-label="Sections"]` ), `rail stays collapsed` )
        await page.click( `[aria-label="Expand sidebar"]` )
        await posted( request => request.body?.kind === `prefs` && request.body.patch.view?.rail === false )
    } )

    await step( `archive: drawer with sizes, archived thread banner, wake and close for good`, async () => {
        // The banner scrolls with the conversation, which may still be landing: a click by
        // position then hits nothing (seen on slow runners), so press the button itself
        const press_banner = async text => {
            const button = await page.waitForFunction( wanted => [ ...document.querySelectorAll( `[aria-label="Archived thread"] button` ) ].find( element => element.textContent.includes( wanted ) && !element.disabled ), {}, text )
            await button.evaluate( element => element.click() )
        }
        await go( page, `/` )
        await click_text( page, `summary`, `Archive` )
        assert.match( await text_of( page, `summary::-p-text(Archive)` ), /Archive · 4 · 2 GB/ )
        const archived = () => page.$$eval( `details[open] li[data-state="archived"]`, items => items.map( item => item.dataset.thread ) )
        // Grouped by repo out of the box (newest archived first inside); rows drop the repo the header says
        assert.deepEqual( await archived(), [ `th-arch-1`, `th-arch-3`, `th-arch-2`, `th-arch-4` ] )
        assert.match( await text_of( page, `[data-thread="th-arch-1"]` ), /Wakes .*1 queued · 640 MB/ )
        assert.doesNotMatch( await text_of( page, `[data-thread="th-arch-1"]` ), /couchcaster/ )
        // Flat: one list, repo back on the row
        const order_is = ids => page.waitForFunction( wanted => [ ...document.querySelectorAll( `details[open] li[data-state="archived"]` ) ].map( item => item.dataset.thread ).join() === wanted, {}, ids.join() )
        await page.click( `button[aria-label="Group Archive by repo"]` )
        await posted( request => request.body?.patch?.sections?.archive?.group_repo === false )
        await order_is( [ `th-arch-1`, `th-arch-2`, `th-arch-3`, `th-arch-4` ] )
        await page.waitForFunction( () => document.querySelector( `[data-thread="th-arch-1"]` )?.textContent.includes( `couchcaster` ) )
        await page.click( `button[aria-label="Group Archive by repo"]` )
        await posted( request => request.body?.patch?.sections?.archive?.group_repo === true )
        await order_is( [ `th-arch-1`, `th-arch-3`, `th-arch-2`, `th-arch-4` ] )
        // History holds only plain closed threads
        assert.match( await text_of( page, `summary::-p-text(History)` ), /History · 4/ )

        await page.click( `[data-thread="th-arch-1"] a` )
        await page.waitForSelector( `[aria-label="Archived thread"]` )
        const banner = await text_of( page, `[aria-label="Archived thread"]` )
        assert.match( banner, /Archived 9 days ago\. Nothing is running\./ )
        assert.match( banner, /Kept: clone \(640 MB\), transcript, 1 queued message \(paused\), pins and labels\./ )
        assert.equal( await page.$( `main ::-p-text(This thread is closed)` ), null )

        // Change wake date: only wake_at, nothing launches
        await press_banner( `Change wake date` )
        // datetime-local typing is locale-bound: set it the way React hears it
        await page.waitForSelector( `#wake-at` )
        await page.$eval( `#wake-at`, input => {
            Object.getOwnPropertyDescriptor( HTMLInputElement.prototype, `value` ).set.call( input, `2030-01-01T09:00` )
            input.dispatchEvent( new Event( `input`, { bubbles: true } ) )
        } )
        await press_banner( `Save wake date` )
        const schedule = await posted( request => request.body?.kind === `wake` )
        assert.equal( schedule.body.thread_id, `th-arch-1` )
        assert.match( schedule.body.wake_at, /^2030-01-01T/ )
        assert.equal( schedule.body.text, undefined )

        // Close for good confirms, then unarchives
        await press_banner( `Close for good` )
        await page.waitForSelector( `dialog[open] [data-confirm]` )
        await page.click( `dialog[open] [data-confirm]` )
        await posted( request => request.body?.kind === `unarchive` && request.body.thread_id === `th-arch-1` )
        await page.waitForFunction( () => !document.querySelector( `[aria-label="Archived thread"]` ) )

        // Wake and send… wakes with a first message
        await go( page, `/t/th-arch-2` )
        await press_banner( `Wake and send` )
        await page.waitForSelector( `#wake-text` )
        await page.type( `#wake-text`, `Pick it back up` )
        await page.$eval( `[aria-label="Archived thread"] form button[type="submit"]`, button => button.click() )
        const woken = await posted( request => request.body?.kind === `wake` && request.body.thread_id === `th-arch-2` )
        assert.equal( woken.body.text, `Pick it back up` )
        await page.waitForSelector( `section[aria-labelledby="threads-heading"] [data-thread="th-arch-2"]` )
    } )

    await step( `recover: blocked rows can't recover, any row can be dismissed`, async () => {
        await go( page, `/` )
        const summary = await page.waitForSelector( `summary::-p-text(Recover)` )
        assert.match( await text_of( page, `summary::-p-text(Recover)` ), /Recover · 2/ )
        if( !await summary.evaluate( element => element.parentElement.open ) ) await summary.click()

        // Blocked: Recover disabled with the reason shown, Dismiss still works
        const row_of = async name => ( await page.waitForSelector( `li span::-p-text(${ name })` ) ).evaluateHandle( element => element.closest( `li` ) )
        const row = await row_of( `stale-session` )
        assert.match( await row.evaluate( element => element.textContent ), /Docker daemon differs/ )
        assert.equal( await row.$eval( `button[aria-label="Recover stale-session"]`, button => button.disabled ), true )
        await ( await row.$( `button[aria-label="Dismiss stale-session"]` ) ).click()
        assert.equal( ( await posted( request => request.body?.kind === `dismiss` ) ).body.babysit_id, `bs-stale` )
        await page.waitForFunction( () => !document.body.textContent.includes( `stale-session` ) )
        assert.match( await text_of( page, `summary::-p-text(Recover)` ), /Recover · 1/ )

        // Recoverable row keeps an enabled Recover beside its Dismiss
        const other = await row_of( `crashed-session` )
        assert.equal( await other.$eval( `button[aria-label^="Recover "]`, button => button.disabled ), false )
        assert.ok( await other.$( `button[aria-label="Dismiss crashed-session"]` ) )
    } )

    await step( `archive confirm says what is kept`, async () => {
        await go( page, `/t/th-run` )
        await page.waitForSelector( `[aria-label="Thread actions"]` )
        await click_menu( page, `[aria-label="Thread actions"]` )
        await click_text( page, `[role="menuitem"]`, `Archive` )
        await page.waitForSelector( `dialog[open] [data-confirm]` )
        assert.match( await text_of( page, `dialog[open]` ), /Closes the session and frees its memory\. Keeps the clone, transcript, queue, pins and labels; wake it any time\./ )
        await click_text( page, `dialog[open] button`, `Cancel` )
    } )

    await step( `archive takes a note to self; the thread shows it as a post-it`, async () => {
        await go( page, `/t/th-wait` )
        await click_menu( page, `[aria-label="Thread actions"]` )
        await click_text( page, `[role="menuitem"]`, `Archive` )
        await page.waitForSelector( `dialog[open] textarea[data-note]` )
        await page.type( `dialog[open] textarea[data-note]`, `flip DNS, then delete the old worker` )
        await page.keyboard.down( `Control` )
        await page.keyboard.press( `Enter` )
        await page.keyboard.up( `Control` )
        const prefs = await posted( request => request.body?.kind === `prefs` && request.body.patch.notes?.[ `th-wait` ] )
        assert.equal( prefs.body.patch.notes[ `th-wait` ].text, `flip DNS, then delete the old worker` )
        await posted( request => request.body?.kind === `archive` && request.body.babysit_id )

        // Archiving closes it, so the board takes over; opened again, the post-it is there
        await page.waitForFunction( () => location.pathname === `/` )
        await page.waitForSelector( `main section[aria-label="Working"]` )
        // Counted out (2 loops before): opened any earlier it is still live, and closing sends you off again
        await page.waitForFunction( () => /· 1 loop\b/.test( document.querySelector( `main` ).innerText ) )
        await go( page, `/t/th-wait` )
        await page.waitForSelector( `section[aria-label="Note to self"]` )
        assert.match( await text_of( page, `section[aria-label="Note to self"]` ), /flip DNS, then delete the old worker/ )

        // Clear deletes it
        await click_text( page, `section[aria-label="Note to self"] button`, `Clear` )
        await posted( request => request.body?.kind === `prefs` && request.body.patch.notes?.[ `th-wait` ] === null )
        await page.waitForFunction( () => !document.querySelector( `section[aria-label="Note to self"]` ) )
    } )

    await step( `⋯ → Add note… opens the editor`, async () => {
        await go( page, `/t/th-stuck` )
        await page.waitForSelector( `[aria-label="Thread actions"]` )
        await click_menu( page, `[aria-label="Thread actions"]` )
        await page.click( `[role="menu"] [data-group="Organise"]` )
        await click_text( page, `[role="menuitem"]`, `Add note` )
        await page.waitForSelector( `section[aria-label="Note to self"] textarea[data-note]` )
        await page.type( `section[aria-label="Note to self"] textarea[data-note]`, `check the deploy` )

        // No Save, Cancel or Edit: a pause in typing saves
        assert.equal( await page.$$eval( `section[aria-label="Note to self"] button`, buttons => buttons.some( button => /^(Save|Cancel|Edit)$/.test( button.textContent.trim() ) ) ), false )
        await posted( request => request.body?.kind === `prefs` && request.body.patch.notes?.[ `th-stuck` ]?.text === `check the deploy` )

        // Leaving the field goes back to reading; clicking the text types in it again
        await leave_note()
        await page.waitForFunction( () => document.querySelector( `section[aria-label="Note to self"] p` )?.textContent === `check the deploy` )
        await clear_toasts( page )
        await page.click( `section[aria-label="Note to self"] p` )
        await page.waitForSelector( `section[aria-label="Note to self"] textarea[data-note]` )
        await page.waitForFunction( () => document.activeElement?.matches( `textarea[data-note]` ) )
        await page.keyboard.press( `End` )
        await page.keyboard.type( ` twice` )
        await posted( request => request.body?.kind === `prefs` && request.body.patch.notes?.[ `th-stuck` ]?.text === `check the deploy twice` )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => document.querySelector( `section[aria-label="Note to self"] p` )?.textContent === `check the deploy twice` )
    } )

    await step( `header note icon and n open the editor; saved note lights the icon, clamps to two lines, links, sidebar mark + hover peek`, async () => {
        await go( page, `/t/th-done` )
        await page.waitForSelector( `header button[aria-label="Add note (n)"]` )
        await page.click( `header button[aria-label="Add note (n)"]` )
        await page.waitForSelector( `section[aria-label="Note to self"] textarea[data-note]` )
        const long = `Swipe threshold felt too twitchy on iPhone mini. Try 80px before shipping. Ask about icon sizes and whether the deck should wrap. Spec: https://example.com/swipe-spec. `.repeat( 3 ).trim()
        await page.$eval( `section[aria-label="Note to self"] textarea[data-note]`, ( field, value ) => {
            Object.getOwnPropertyDescriptor( HTMLTextAreaElement.prototype, `value` ).set.call( field, value )
            field.dispatchEvent( new Event( `input`, { bubbles: true } ) )
        }, long )
        await posted( request => request.body?.kind === `prefs` && request.body.patch.notes?.[ `th-done` ]?.text === long )
        await page.$eval( `section[aria-label="Note to self"] textarea[data-note]`, field => field.blur() )
        // The icon turns into "Edit note", the note shows two lines with Show all, and links click through
        await page.waitForSelector( `header button[aria-label="Edit note (n)"]` )
        await page.waitForSelector( `section[aria-label="Note to self"] p[data-clamped]` )
        assert.ok( await page.$( `section[aria-label="Note to self"] a[href="https://example.com/swipe-spec"]` ) )
        await clear_toasts( page )
        await click_text( page, `section[aria-label="Note to self"] button`, `Show all` )
        await page.waitForFunction( () => !document.querySelector( `section[aria-label="Note to self"] p[data-clamped]` ) )
        await click_text( page, `section[aria-label="Note to self"] button`, `Show less` )
        await page.waitForSelector( `section[aria-label="Note to self"] p[data-clamped]` )

        // Keyboard focus on a link hidden by the clamp expands the note
        // A real Tab from Clear (focus-visible), not a scripted focus
        await page.focus( `section[aria-label="Note to self"] [title="Delete the note"]` )
        await page.keyboard.press( `Tab` )
        assert.equal( await page.evaluate( () => document.activeElement?.getAttribute( `href` ) ), `https://example.com/swipe-spec` )
        await page.waitForFunction( () => !document.querySelector( `section[aria-label="Note to self"] p[data-clamped]` ) )
        await click_text( page, `section[aria-label="Note to self"] button`, `Show less` )

        // Sidebar rows carry a note mark. The open thread's row shows no peek (its post-it is on screen)
        await page.waitForSelector( `[data-sidebar] [data-thread="th-done"] [data-note-mark]` )
        await page.hover( `[data-sidebar] [data-thread="th-done"] strong` )
        await new Promise( resolve => setTimeout( resolve, 600 ) )
        assert.equal( await page.$( `[data-note-peek]` ), null )

        // Another row's peek: title, facts and the note, standing in for the tooltip; scrolling hides it
        await page.hover( `[data-sidebar] [data-thread="th-stuck"] strong` )
        await page.waitForFunction( () => document.querySelector( `[data-note-peek]` )?.textContent.includes( `check the deploy` ) )
        assert.match( await text_of( page, `[data-note-peek]` ), /Fix cast session sync drift/ )
        await page.$eval( `[data-sidebar]`, sidebar => sidebar.dispatchEvent( new Event( `scroll` ) ) )
        await page.waitForFunction( () => !document.querySelector( `[data-note-peek]` ) )
        await page.mouse.move( 900, 600 )

        // n opens the editor on the open thread (outside a field)
        await page.evaluate( () => document.activeElement?.blur() )
        await page.keyboard.press( `n` )
        await page.waitForSelector( `section[aria-label="Note to self"] textarea[data-note]` )
        assert.equal( await page.$eval( `section[aria-label="Note to self"] textarea[data-note]`, field => field.value ), long )
        await leave_note()
    } )

    await step( `notes on a host without long_notes cap at 500 (editor and archive dialog)`, async () => {
        fixture.set_fleet( { host_features: [ `prompts`, `sections` ] } )
        await go( page, `/t/th-run` )
        await page.waitForSelector( `header button[aria-label="Add note (n)"]` )
        await page.waitForFunction( () => !document.querySelector( `[data-note-sticky]` ) )
        await page.click( `header button[aria-label="Add note (n)"]` )
        await page.waitForSelector( `section[aria-label="Note to self"] textarea[data-note]` )
        assert.equal( await page.$eval( `section[aria-label="Note to self"] textarea[data-note]`, field => field.maxLength ), 500 )
        await leave_note()
        await page.waitForFunction( () => !document.querySelector( `[data-note-sticky]` ) )
        fixture.set_fleet( { host_features: [ `prompts`, `sections`, `long_notes` ] } )
        await page.click( `header button[aria-label="Add note (n)"]` )
        await page.waitForFunction( () => document.querySelector( `section[aria-label="Note to self"] textarea[data-note]` )?.maxLength === 2_000 )
        await leave_note()
    } )

    await step( `note: emptying it only deletes once you leave the field; Clear closes it`, async () => {
        // Its own note: steps reset the fixture, so nothing from earlier steps is relied on
        await page.goto( `${ fixture.origin }/t/th-stuck`, { waitUntil: `networkidle2` } )
        await page.waitForSelector( `[aria-label="Thread actions"]` )
        await click_menu( page, `[aria-label="Thread actions"]` )
        await page.click( `[role="menu"] [data-group="Organise"]` )
        await click_text( page, `[role="menuitem"]`, `Add note` )
        await page.waitForSelector( `section[aria-label="Note to self"] textarea[data-note]` )
        await page.click( `section[aria-label="Note to self"] textarea[data-note]` )
        await page.keyboard.type( `ship the fix` )
        await posted( request => request.body?.kind === `prefs` && request.body.patch.notes?.[ `th-stuck` ]?.text === `ship the fix` )

        // Select all, delete, wait past the save pause: no delete, the post-it stays
        await page.keyboard.down( `Control` )
        await page.keyboard.press( `a` )
        await page.keyboard.up( `Control` )
        await page.keyboard.press( `Backspace` )
        const before = fixture.requests.length
        await wait( 900 )
        const deleted = () => fixture.requests.slice( before ).some( request => request.body?.kind === `prefs` && request.body.patch.notes?.[ `th-stuck` ] === null )
        assert.ok( !deleted() )
        assert.ok( await page.$( `section[aria-label="Note to self"]` ) )

        // Typing it back is no change at all: nothing to send
        await page.keyboard.type( `ship the fix` )
        await wait( 900 )
        assert.ok( !fixture.requests.slice( before ).some( request => request.body?.kind === `prefs` && `th-stuck` in ( request.body.patch.notes || {} ) ) )

        // Clear mid-edit: one delete, the post-it closes and lets go of focus
        await click_text( page, `section[aria-label="Note to self"] button`, `Clear` )
        await posted( request => request.body?.kind === `prefs` && request.body.patch.notes?.[ `th-stuck` ] === null )
        await page.waitForFunction( () => !document.querySelector( `section[aria-label="Note to self"]` ) )
        assert.equal( fixture.requests.slice( before ).filter( request => request.body?.kind === `prefs` ).length, 1 )
    } )

    await step( `note: leaving the thread before the save pause still saves it`, async () => {
        await go( page, `/t/th-stuck` )
        await page.waitForSelector( `[aria-label="Thread actions"]` )
        await click_menu( page, `[aria-label="Thread actions"]` )
        await page.click( `[role="menu"] [data-group="Organise"]` )
        await click_text( page, `[role="menuitem"]`, `Add note` )
        await page.waitForSelector( `section[aria-label="Note to self"] textarea[data-note]` )
        await page.click( `section[aria-label="Note to self"] textarea[data-note]` )
        await page.keyboard.type( `rotate the keys` )
        // Straight away, well inside the 600 ms pause
        await go( page, `/t/th-run` )
        await posted( request => request.body?.kind === `prefs` && request.body.patch.notes?.[ `th-stuck` ]?.text === `rotate the keys` )
    } )

    await step( `thread reading column: wider by default, drag to resize, remembered, reset icon`, async () => {
        await page.evaluate( () => localStorage.removeItem( `babysit-reading-width` ) )
        await go( page, `/t/th-run` )
        await page.waitForSelector( `[aria-label="Resize reading width"]` )
        await page.waitForSelector( `[aria-label="Timeline"]` )
        const body_width = () => page.$eval( `[aria-label="Timeline"]`, list => list.parentElement.getBoundingClientRect().width )
        const root = await page.evaluate( () => parseFloat( getComputedStyle( document.documentElement ).fontSize ) )
        const initial = await body_width()
        assert.equal( await page.$( `[aria-label="Reset reading width"]` ), null )

        // Drag the right edge 80px in: both edges move, so the column shrinks ~160px (whole rem steps)
        const edge = await page.$$eval( `[aria-label="Resize reading width"]`, edges => edges.map( edge => {
            const box = edge.getBoundingClientRect()
            return { x: box.left + box.width / 2, y: box.top + 40 }
        } ) )
        const right = edge[ 1 ]
        await page.mouse.move( right.x, right.y )
        await page.mouse.down()
        await page.mouse.move( right.x - 80, right.y, { steps: 5 } )
        await page.mouse.up()
        await page.evaluate( () => new Promise( done => requestAnimationFrame( () => requestAnimationFrame( done ) ) ) )
        const narrowed = await body_width()
        assert.ok( initial - narrowed > 160 - 2 * root && initial - narrowed < 160 + 2 * root, `narrowed ${ initial } → ${ narrowed }` )
        assert.ok( await page.$( `[aria-label="Reset reading width"]` ) )

        // Arrow keys nudge from the width on screen: → on the right grip widens by 2rem
        await page.focus( `[aria-label="Resize reading width"][data-side="right"]` )
        await page.keyboard.press( `ArrowRight` )
        await page.evaluate( () => new Promise( done => requestAnimationFrame( () => requestAnimationFrame( done ) ) ) )
        assert.ok( Math.abs( await body_width() - narrowed - 2 * root ) <= 1 )
        await page.keyboard.press( `ArrowLeft` )
        await page.evaluate( () => new Promise( done => requestAnimationFrame( () => requestAnimationFrame( done ) ) ) )

        // Remembered across reloads
        await page.reload()
        await page.waitForSelector( `[aria-label="Reset reading width"]` )
        const reloaded = await body_width()
        assert.ok( Math.abs( reloaded - narrowed ) <= 1, `reloaded ${ reloaded } vs ${ narrowed }, initial ${ initial }` )

        // Reset returns to the default
        await page.click( `[aria-label="Reset reading width"]` )
        await page.waitForFunction( () => !document.querySelector( `[aria-label="Reset reading width"]` ) )
        assert.ok( Math.abs( await body_width() - initial ) <= 1 )
    } )

    await step( `thread header: note + red close instead of ⓘ, pin and archive; menu leads with where we're at, nests groups, archive/close up front`, async () => {
        await go( page, `/t/th-ask` )
        await page.waitForSelector( `[aria-label="Timeline"]` )
        const header = await page.$$eval( `header button`, buttons => buttons.map( button => button.getAttribute( `aria-label` ) ) )
        assert.ok( header.includes( `Add note (n)` ) && header.includes( `Close` ) )
        assert.ok( !header.includes( `Archive` ) )
        assert.ok( !header.includes( `Pin` ) && !header.includes( `Unpin` ) )
        assert.equal( await page.$( `main header [aria-label="Thread info"]` ), null )
        // Agent and model in words, effort as a mono chip; no monogram ring
        assert.equal( await text_of( page, `main header [data-agent]` ), `Claude Opushigh` )
        assert.equal( await page.$eval( `main header [data-agent] code`, chip => chip.textContent ), `high` )
        assert.equal( await page.$( `main header [role="img"][aria-label="Claude"]` ), null )
        // Close wears its safe-to-close color: th-ask is not checked yet (muted), never the note's
        const colors = await page.evaluate( () => {
            const button = label => [ ...document.querySelectorAll( `header button` ) ].find( element => element.getAttribute( `aria-label` ) === label )
            const probe = document.createElement( `span` )
            probe.style.color = `var(--muted)`
            document.body.append( probe )
            const muted = getComputedStyle( probe ).color
            probe.remove()
            return { muted, close: getComputedStyle( button( `Close` ) ).color, tone: button( `Close` ).dataset.closeCheck, note: getComputedStyle( button( `Add note (n)` ) ).color }
        } )
        assert.equal( colors.close, colors.muted )
        assert.equal( colors.tone, `unchecked` )
        await click_menu( page, `[aria-label="Thread actions"]` )
        const top = await page.$$eval( `[role="menu"] > [role="menuitem"]`, items => items.map( item => item.dataset.item || item.dataset.group ) )
        // th-ask published artifacts: their list sits up front, right after where we're at
        assert.deepEqual( top, [ `where`, `search`, `artifacts`, `Organise`, `Session`, `archive`, `close` ] )
        await page.click( `[role="menu"] [data-group="Organise"]` )
        await page.waitForSelector( `[role="menu"] [data-item="pin"]` )
        assert.ok( await page.$( `[role="menu"] [data-item="read"]` ) )

        // Thread info carries why it sits in Needs you (moved out of the terminal)
        await page.click( `[role="menu"] [data-item="info"]` )
        await page.waitForSelector( `dialog[open] [aria-label="Triage facts"] li` )
        assert.match( await text_of( page, `dialog[open]` ), /Why it's here[\s\S]*Recent tool calls/ )
        await page.keyboard.press( `Escape` )
    } )

    await step( `old version: an arrow on cards, rows and group members; in the thread it opens Restart`, async () => {
        const session_of = id => fixture.state.sessions.find( ( { thread_id } ) => thread_id === id )
        session_of( `th-grp-codex` ).versions.babysit = `2.8.1`
        fixture.touch_sessions()
        await go( page, `/` )
        await page.waitForSelector( `[data-columns] [data-thread="th-parked"] [data-old-version]` )

        // Only the threads behind the host, in the list and on the board; one mark each
        const marked = await page.$$eval( `[data-thread]:has([data-old-version])`, nodes => nodes.map( node => `${ node.dataset.thread } ${ node.querySelectorAll( `[data-old-version]` ).length }` ).sort() )
        assert.deepEqual( marked, [ `th-grp-codex 1`, `th-grp-codex 1`, `th-parked 1`, `th-parked 1` ] )
        assert.match( await page.$eval( `[data-columns] [data-thread="th-parked"] [data-old-version]`, node => node.title ), /runs Babysit 2\.7\.3, the server has 2\.9\.0/ )
        assert.match( await page.$eval( `li[data-thread="th-parked"] a`, node => node.getAttribute( `aria-label` ) ), /Old version: runs Babysit 2\.7\.3/ )

        // In the thread it is a button: the Restart window, and nothing restarts until you say so
        await go( page, `/t/th-parked` )
        await page.waitForSelector( `main header button[data-old-version]` )
        await page.click( `main header button[data-old-version]` )
        await page.waitForSelector( `dialog[open]` )
        assert.match( await text_of( page, `dialog[open] h2` ), /Restart · Host mode spike/ )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )

        // Up to date: no marker
        await go( page, `/t/th-run` )
        await page.waitForSelector( `main header [data-agent]` )
        assert.equal( await page.$( `main header [data-old-version]` ), null )
    } )

    await step( `capability gating: old monitor shows restart notices`, async () => {
        await go( page, `/t/th-parked` )
        await page.waitForSelector( `[aria-label="Timeline"]` )
        assert.match( await text_of( page, `main` ), /Restart session to enable/ )
        assert.equal( await page.$( `[aria-label="Attach image"]` ), null )
        // The terminal still opens to read: near-fullscreen, the screen fills it, keys folded
        await page.click( `header button[aria-label="Terminal"]` )
        await page.waitForSelector( `dialog[open] pre[aria-label="Terminal output"]` )
        const layout = await page.$eval( `dialog[open]`, dialog => ( {
            title: dialog.querySelector( `h2` ).textContent,
            width: dialog.getBoundingClientRect().width / innerWidth,
            height: dialog.getBoundingClientRect().height / innerHeight,
            screen: dialog.querySelector( `pre` ).getBoundingClientRect().height / innerHeight,
        } ) )
        assert.match( layout.title, /^Terminal · / )
        assert.ok( layout.width > 0.9 && layout.height > 0.9, JSON.stringify( layout ) )
        assert.ok( layout.screen > 0.7, `screen fills the sheet: ${ JSON.stringify( layout ) }` )
        assert.equal( await page.$( `#terminal-keys` ), null )
        assert.equal( await page.$( `dialog[open] h3::-p-text(Why it's here)` ), null )

        // Keys opens the tray; its pad says why it is off
        await page.click( `dialog[open] button[aria-label="Keys"]` )
        await page.waitForFunction( () => document.querySelector( `dialog[open]` )?.textContent.includes( `Restart session to enable keys` ) )
        assert.equal( await page.$eval( `dialog[open] button[aria-label="Send enter"]`, element => element.disabled ), true )
        await page.keyboard.press( `Escape` )

        // The tray choice is remembered on this device; fold it again
        await page.click( `header button[aria-label="Terminal"]` )
        await page.waitForSelector( `#terminal-keys` )
        await page.click( `dialog[open] button[aria-label="Keys"]` )
        await page.waitForFunction( () => !document.querySelector( `#terminal-keys` ) )
        await page.keyboard.press( `Escape` )
    } )

    await page.close()

    await step( `touch board: holding a card opens its menu, ⌄ is a full touch target; Terminal opens in place`, async () => {
        const tablet = await open_page( { width: 1024, height: 768, mobile: true } )
        assert.equal( await tablet.evaluate( () => matchMedia( `(pointer: coarse)` ).matches ), true )
        await tablet.waitForSelector( `main [data-thread="th-run"] [aria-expanded]` )
        const card = await tablet.$eval( `main [data-thread="th-run"]`, wrap => {
            const fold = wrap.querySelector( `[aria-label^="Details of"]` )
            const face = fold.getBoundingClientRect()
            const reach = getComputedStyle( fold, `::before` )
            return {
                dots: wrap.querySelector( `[aria-haspopup="menu"]` ).checkVisibility( { opacityProperty: true } ),
                clear: wrap.querySelector( `time` ).getBoundingClientRect().right <= face.left,
                roomy: Math.min( parseFloat( reach.width ), parseFloat( reach.height ) ) >= 44,
            }
        } )
        assert.deepEqual( card, { dots: false, clear: true, roomy: true } )

        // A real hold (iPhones fire no contextmenu) → Terminal… opens the viewer without leaving the board
        // Its column may be off screen: scroll there first, since scrolling cancels a hold
        await tablet.$eval( `main [data-thread="th-run"]`, card => card.scrollIntoView( { block: `center`, behavior: `instant` } ) )
        await wait( 200 )
        const held = await ( await tablet.$( `main [data-thread="th-run"] a` ) ).boundingBox()
        await tablet.touchscreen.touchStart( held.x + 60, held.y + held.height / 2 )
        await tablet.waitForSelector( `dialog[open] [data-item="keys"]`, { visible: true } )
        await tablet.touchscreen.touchEnd()
        await wait( 700 )
        await tablet.click( `dialog[open] [data-item="keys"]` )
        await tablet.waitForSelector( `dialog[open] pre[aria-label="Terminal output"]` )
        assert.equal( await tablet.evaluate( () => location.pathname ), `/` )
        await tablet.close()
    } )

    await step( `responsive: long names stay inside the sidebar, flyout, board and header (phone, tablet, desktop, large text)`, async () => {

        const long = `Investigate the intermittent reconnect failure in the multi-tenant observability pipeline`
        const slug = `platform-observability-pipeline-multi-tenant-experiments`
        const seed_long_names = () => {
            fixture.state.sessions.forEach( session => Object.assign( session, { title: long, directory: `northwind/${ slug }` } ) )
            fixture.state.fleet.history.forEach( thread => Object.assign( thread, { name: slug, directory: `northwind/${ slug }` } ) )
            fixture.state.fleet.recover.forEach( candidate => Object.assign( candidate, { name: slug } ) )
        }

        // What sticks out sideways of its pane (the collapse handle straddles the border on purpose),
        // stacked board columns squashed below their cards, and a document that scrolls behind the app.
        // A board that scrolls sideways has columns past its edge: their content answers to the column
        const spills = tab => tab.evaluate( () => {
            const panes = [ ...document.querySelectorAll( `[data-sidebar], main, #rail-flyout` ) ]
            const outside = panes.flatMap( pane => {
                const { left, right } = pane.getBoundingClientRect()
                return [ ...pane.querySelectorAll( `li, summary, summary ~ *, h1, h2, h3, header, section, button, a` ) ]
                    .filter( node => !node.closest( `[title$="sidebar"], pre, table` ) && node.checkVisibility() )
                    .filter( node => pane.id === `rail-flyout` || !node.closest( `#rail-flyout` ) )
                    .filter( node => {
                        const box = node.getBoundingClientRect()
                        const board = node.closest( `[data-columns]` )
                        const edge = board?.scrollWidth > board?.clientWidth + 1 ? node.closest( `[data-columns] > section` ).getBoundingClientRect() : { left, right }
                        return box.width > 1 && ( box.right > edge.right + 1 || box.left < edge.left - 1 )
                    } )
                    .map( node => `${ node.tagName } "${ node.textContent.slice( 0, 30 ) }"` )
            } )
            const squashed = [ ...document.querySelectorAll( `main section` ) ]
                .filter( node => getComputedStyle( node ).overflowY === `visible` && node.scrollHeight > node.clientHeight + 12 )
                .map( node => `squashed ${ node.textContent.slice( 0, 30 ) }` )
            // Scrollers hide a spill from the document: ask them, and the tables, directly
            const sideways = [ ...document.querySelectorAll( `[data-sidebar] > div, main, main table:not([data-transcript] *), main > *, main section[aria-label], [data-transcript], [role="dialog"][aria-label$="view options"]` ) ]
                .filter( node => node.checkVisibility() && ( node.scrollWidth > node.clientWidth + 1 || node.tagName === `TABLE` && node.offsetWidth > node.parentElement.clientWidth + 1 ) )
                .map( node => `sideways ${ node.tagName } ${ node.scrollWidth }>${ node.clientWidth } "${ node.textContent.slice( 0, 30 ) }"` )
            const { scrollWidth, scrollHeight } = document.documentElement
            const document_scrolls = scrollWidth > innerWidth || scrollHeight > innerHeight ? [ `document ${ scrollWidth }x${ scrollHeight }` ] : []
            return [ ...outside, ...squashed, ...sideways, ...document_scrolls ]
        } )

        const sizes = [ [ 320, 568 ], [ 390, 844 ], [ 768, 1024 ], [ 820, 1180 ], [ 1024, 768 ], [ 1280, 820 ], [ 768, 1024, 130 ], [ 768, 1024, 150 ], [ 1024, 768, 150 ], [ 1280, 820, 150 ], [ 390, 844, 150 ], [ 320, 568, 150 ] ]
        for( const [ width, height, text_size = 100 ] of sizes ) {

            const at = `${ width }x${ height } at ${ text_size }%`
            seed_long_names()
            // Not on about:blank or in the sandboxed artifact frame: storage throws there
            const init = `if( self.origin !== 'null' ) localStorage.setItem( 'babysit-reading-preferences', '${ JSON.stringify( { theme: `light`, text_size } ) }' )
                if( self.origin !== 'null' ) localStorage.setItem( 'babysit.sections', '${ JSON.stringify( { archive: true, history: true } ) }' )
                // A phone's empty message box has a microphone where Send goes
                if( self.origin !== 'null' ) localStorage.setItem( 'babysit-draft:th-ask', 'half typed' )`
            const tab = await open_page( { width, height, mobile: width < 1280, init } )
            const wide = width >= 768

            // Every sidebar section open: on the board, or as the phone's Threads tab
            if( !wide ) await go( tab, `/threads` )
            await tab.waitForSelector( `summary::-p-text(History)` )
            await tab.waitForSelector( `[data-thread="th-run"]` )
            assert.deepEqual( await spills( tab ), [], `list, ${ at }` )

            // A heading never runs under its corner tools
            const covered = await tab.$$eval( `section > details > summary`, summaries => summaries.filter( summary => {
                const tools = summary.parentElement.nextElementSibling?.getBoundingClientRect()
                // All but the chevron; elements measure as drawn, so an ellipsis counts as cut
                const parts = [ ...summary.childNodes ].slice( 0, -1 ).map( node => {
                    const range = document.createRange()
                    range.selectNode( node )
                    return ( node.nodeType === Node.TEXT_NODE ? range : node ).getBoundingClientRect()
                } )
                return tools && parts.some( part => part.right > tools.left + 1 && part.bottom > tools.top + 8 )
            } ).map( summary => summary.textContent ) )
            assert.deepEqual( covered, [], `headings, ${ at }` )

            // The section's view panel opens whole
            await tab.click( `[aria-label="Threads view options"]` )
            const panel = await tab.$eval( `[role="dialog"][aria-label="Threads view options"]`, node => {
                const { left, right } = node.getBoundingClientRect()
                const pane = ( node.closest( `[data-sidebar]` ) || document.documentElement ).getBoundingClientRect()
                return left >= pane.left && right <= pane.right
            } )
            assert.equal( panel, true, `view panel, ${ at }` )
            await tab.keyboard.press( `Escape` )

            // Three sort orders, the widest panel: whole, between the list's header and footer
            await tab.click( `[aria-label="Archive view options"]` )
            await tab.waitForSelector( `[role="dialog"][aria-label="Archive view options"]` )
            const clipped = await tab.$eval( `[role="dialog"][aria-label="Archive view options"]`, node => {
                const { top, bottom } = node.getBoundingClientRect()
                const pane = node.closest( `[data-list-scroll], main` ).getBoundingClientRect()
                return top < pane.top - 1 || bottom > pane.bottom + 1
            } )
            assert.equal( clipped, false, `archive panel clipped, ${ at }` )
            assert.deepEqual( await spills( tab ), [], `archive panel, ${ at }` )
            await tab.keyboard.press( `Escape` )

            // Tools never cover the first row
            const under = await tab.$$eval( `section > details[open]`, all => all.filter( details => {
                const tools = details.nextElementSibling?.getBoundingClientRect()
                const summary = details.querySelector( `summary` ).getBoundingClientRect()
                return tools && tools.bottom > summary.bottom + 1
            } ).map( details => details.textContent.slice( 0, 30 ) ) )
            assert.deepEqual( under, [], `tools over rows, ${ at }` )

            // The thread's title keeps a readable width beside its actions
            await go( tab, `/t/th-ask` )
            await tab.waitForSelector( `[aria-label="Thread actions"]` )
            await tab.waitForSelector( `[data-transcript] li button h3` )
            assert.deepEqual( await spills( tab ), [], `thread, ${ at }` )
            // (its words, not the chevron beside them)
            const title_width = await tab.$$eval( `h1`, nodes => nodes.map( node => node.querySelector( `button > span` ) || node ).find( node => node.checkVisibility() ).getBoundingClientRect().width )
            assert.ok( title_width >= 72, `title is ${ title_width }px, ${ at }` )

            // Reply titles too: beside a sidebar the length and time drop under them
            const heading = await tab.$$eval( `[data-transcript] li button h3`, nodes => Math.min( ...nodes.map( node => node.getBoundingClientRect().width ) ) )
            assert.ok( heading >= 5 * 0.16 * text_size, `reply title is ${ heading }px, ${ at }` )

            // Send shows, or a real wheel brings it (scrollIntoView would also move boxes a finger cannot)
            const header = await ( await tab.$( `main header:not( [data-away] )` ) ).boundingBox()
            await tab.mouse.move( header.x + 5, header.y + 5 )
            await tab.mouse.wheel( { deltaY: 600 } )
            await wait( 150 )
            const send = await tab.$eval( `main form button[type="submit"]`, node => {
                const { top, bottom, left, right } = node.getBoundingClientRect()
                return node.contains( document.elementFromPoint( ( left + right ) / 2, ( top + bottom ) / 2 ) )
            } )
            assert.equal( send, true, `Send on screen, ${ at }` )
            await tab.mouse.wheel( { deltaY: -600 } )
            await wait( 150 )

            // Close is pinned: out at every width and text size, the phone's one-line header included
            const pinned = await tab.$$eval( `main header [aria-label="Close"]`, nodes => nodes.filter( node => node.checkVisibility() ).map( node => node.getBoundingClientRect() ).map( ( { left, right } ) => left >= 0 && right <= innerWidth ) )
            assert.deepEqual( pinned, [ true ], `Close, ${ at }` )
            await tab.click( `[aria-label="Thread actions"]` )
            await tab.waitForSelector( `[role="menu"]`, { visible: true, timeout: 10_000 } ).catch( error => assert.fail( `⋯, ${ at }: ${ error.message }` ) )
            const menu = await tab.$eval( `[role="menu"]`, node => {
                const { left, right } = node.getBoundingClientRect()
                return { inside: left >= 0 && right <= innerWidth, items: [ ...node.querySelectorAll( `[data-item]` ) ].map( item => item.dataset.item ) }
            } )
            assert.equal( menu.inside, true, `⋯ menu on screen, ${ at }` )
            // Search and Artifacts have no icon in the header, so ⋯ must have them
            assert.ok( [ `search`, `artifacts`, `close` ].every( item => menu.items.includes( item ) ), `⋯ has ${ menu.items }, ${ at }` )
            await tab.click( `[role="menu"] [data-item="search"]` )
            await tab.waitForSelector( `dialog[open] input`, { visible: true } )
            await tab.keyboard.press( `Escape` )

            // An open queue: the message keeps its width beside its tools
            await go( tab, `/t/th-run` )
            await tab.waitForSelector( `[aria-controls="queue-panel"]` )
            await tab.click( `[aria-controls="queue-panel"]` )
            await tab.waitForSelector( `#queue-panel li p` )
            assert.deepEqual( await spills( tab ), [], `queue, ${ at }` )
            const message = await tab.$$eval( `#queue-panel li p`, nodes => Math.min( ...nodes.map( node => node.getBoundingClientRect().width ) ) )
            assert.ok( message >= 5 * 0.16 * text_size, `queued message is ${ message }px, ${ at }` )

            // The Usage tables fit the page beside the sidebar, not the window, and names stay readable
            await go( tab, `/usage` )
            await tab.waitForSelector( `main li time` )
            await tab.waitForSelector( `main table .name span` )
            assert.deepEqual( await spills( tab ), [], `usage, ${ at }` )
            const name_width = await tab.$eval( `main table .name span`, node => node.getBoundingClientRect().width )
            assert.ok( name_width >= 30, `ranking name is ${ name_width }px, ${ at }` )

            // The board, stacked or in columns: nothing sticks out, and its last card can be reached
            await go( tab, `/` )
            await tab.waitForSelector( `main section [data-thread]` )
            assert.equal( await tab.evaluate( () => parseFloat( getComputedStyle( document.documentElement ).fontSize ) ), 16 * text_size / 100, `text size, ${ at }` )
            assert.deepEqual( await spills( tab ), [], `board, ${ at }` )
            const main_box = await ( await tab.$( `main` ) ).boundingBox()
            await tab.mouse.move( main_box.x + main_box.width / 2, main_box.y + main_box.height / 2 )
            await tab.mouse.wheel( { deltaY: 20_000 } )
            await wait( 150 )
            const last_reached = await tab.$$eval( `main section`, sections => {
                // In columns each one scrolls: look at the one under the mouse
                const { left, width } = document.querySelector( `main` ).getBoundingClientRect()
                const columns = sections[ 0 ].getBoundingClientRect().top === sections.at( -1 ).getBoundingClientRect().top
                const under = sections.find( section => section.getBoundingClientRect().right >= left + width / 2 )
                const card = [ ...( columns ? under : sections.at( -1 ) ).querySelectorAll( `[data-thread]` ) ].at( -1 )
                return card.getBoundingClientRect().bottom <= document.querySelector( `main` ).getBoundingClientRect().bottom + 1
            } )
            assert.equal( last_reached, true, `board scrolls to its end, ${ at }` )

            await tab.close()

        }

        // An admin with colleagues also has a name by the brand, an All users toggle and owners on rows and cards; the server is busy
        fixture.set_me( { role: `write`, user: { id: `admin`, name: `Alexandria Montgomery`, admin: true, grants: null } } )
        fixture.set_users( [ { id: `u_0123456789ab`, name: `Bartholomew Featherstonehaugh`, disabled: false, invited: false, grants: {} } ] )
        fixture.state.sessions.forEach( session => Object.assign( session, { title: long, owner: `u_0123456789ab`, ready_to_merge: true } ) )
        // A note on every row as well: the most a row can hold
        fixture.remote_prefs( { notes: Object.fromEntries( fixture.state.sessions.map( session => [ session.thread_id, `Check the reconnect first` ] ) ) } )
        fixture.set_system( { cpu: { percent: 94, cores: 16, load_avg: [ 11.2, 9.4, 7.1 ] } } )
        for( const text_size of [ 100, 150 ] ) {

            const at = `admin at ${ text_size }%`
            const init = `if( self.origin !== 'null' ) localStorage.setItem( 'babysit-reading-preferences', '{"theme":"light","text_size":${ text_size }}' )`
            const admin = await open_page( { width: 768, height: 1024, mobile: true, init } )
            await admin.waitForSelector( `[data-chips="users"]` )
            await admin.waitForSelector( `[data-sidebar] [data-row-link] [data-owner]` )
            await admin.waitForSelector( `main section [data-owner]` )
            assert.deepEqual( await spills( admin ), [], at )
            const titles = await admin.$$eval( `[data-sidebar] [data-row-link] strong`, nodes => Math.min( ...nodes.map( node => node.getBoundingClientRect().width ) ) )
            assert.ok( titles >= 32, `row title is ${ titles }px, ${ at }` )
            // A card's line, marks and all, stays clear of its ⌄, and its title stays readable
            const lines = await admin.$$eval( `main section > [data-thread]`, cards => cards.map( card => {
                const fold = card.querySelector( `[aria-label^="Details of"]` ).getBoundingClientRect()
                const parts = [ ...card.querySelectorAll( `a > div > strong, [data-meta] > *` ) ].map( part => part.getBoundingClientRect() )
                return { under: parts.some( part => part.right > fold.left + 1 ), title: card.querySelector( `strong` ).getBoundingClientRect().width }
            } ) )
            assert.ok( lines.length && lines.every( ( { under, title } ) => !under && title >= 48 ), `card lines ${ JSON.stringify( lines ) }, ${ at }` )
            const foot = await admin.$$eval( `[data-sidebar] [aria-label="Usage statistics"], [data-sidebar] [data-server-load], [data-sidebar] [aria-label^="Settings"]`, nodes => nodes.map( node => {
                const { top, bottom } = node.getBoundingClientRect()
                return Math.round( ( top + bottom ) / 2 )
            } ) )
            assert.ok( foot.length === 3 && Math.max( ...foot ) - Math.min( ...foot ) <= 2, `footer tools share a line: ${ foot }, ${ at }` )
            const usage = await admin.$eval( `[data-sidebar] button[aria-label*="open usage"] > span`, node => node.getBoundingClientRect().width )
            assert.ok( usage >= 32, `usage name is ${ usage }px, ${ at }` )
            await admin.click( `[aria-label="Threads view options"]` )
            await admin.waitForSelector( `[role="dialog"][aria-label="Threads view options"]` )
            assert.deepEqual( await spills( admin ), [], `view panel, ${ at }` )
            if( text_size === 100 ) assert.equal( await admin.$eval( `[data-sidebar] a[title="Board"] > span`, brand => brand.scrollWidth <= brand.clientWidth + 1 ), true, `brand` )
            await admin.close()

        }
        fixture.set_me( { role: `write` } )
        fixture.set_users( [] )

        // Collapsed rail: its flyout holds the same rows
        fixture.remote_prefs( { view: { ...fixture.state.prefs.view, rail: true } } )
        const tab = await open_page( { width: 820, height: 1180, mobile: true } )
        await tab.click( `[data-rail] [aria-label="Threads"]` )
        await tab.waitForSelector( `#rail-flyout [data-thread]` )
        assert.deepEqual( await spills( tab ), [], `rail flyout` )
        // Later steps start from default storage
        await tab.evaluate( () => localStorage.removeItem( `babysit.sections` ) )
        await tab.evaluate( () => localStorage.removeItem( `babysit-reading-preferences` ) )
        await tab.evaluate( () => localStorage.removeItem( `babysit-draft:th-ask` ) )
        await tab.close()

    } )

    await step( `phone: tabs, stacked board, thread stack, long-press, no swipe`, async () => {
        const phone = await open_page( { width: 390, height: 844, mobile: true } )
        assert.equal( await phone.evaluate( () => document.documentElement.scrollWidth <= innerWidth ), true )

        // Home is the whole board: the three columns stacked, Needs you first, scrolling as one page
        await phone.waitForSelector( `section[aria-label="Needs you"] [data-thread="th-question"]` )
        const columns = await phone.$$eval( `main section[aria-label]`, sections => sections.map( section => {
            const { top, bottom } = section.getBoundingClientRect()
            return { name: section.getAttribute( `aria-label` ), top, bottom, clipped: section.scrollHeight > section.clientHeight + 1 }
        } ) )
        assert.deepEqual( columns.map( ( { name } ) => name ), [ `Needs you`, `Working`, `Idle` ] )
        assert.ok( columns.every( ( { top, clipped }, index ) => !clipped && ( !index || top >= columns[ index - 1 ].bottom ) ), JSON.stringify( columns ) )
        await phone.waitForSelector( `section[aria-label="Working"] [data-thread="th-run"]` )
        await shot( phone, `phone-board` )

        // Holding a card (Android fires contextmenu mid-hold) opens its menu; lifting neither opens the thread nor closes the menu
        const held = await ( await phone.$( `section[aria-label="Needs you"] [data-thread="th-question"] a` ) ).boundingBox()
        await phone.touchscreen.touchStart( held.x + 60, held.y + held.height / 2 )
        await phone.$eval( `section[aria-label="Needs you"] [data-thread="th-question"] a`, card => card.dispatchEvent( new PointerEvent( `contextmenu`, { bubbles: true, cancelable: true, pointerType: `touch` } ) ) )
        await phone.waitForSelector( `dialog[open] [data-item="read"]`, { visible: true } )
        await phone.touchscreen.touchEnd()
        await wait( 700 )
        assert.equal( await phone.evaluate( () => location.pathname ), `/` )
        assert.ok( await phone.$( `dialog[open] [data-item="read"]` ), `the card's menu survives the release` )
        await phone.click( `dialog[open] [data-item="read"]` )
        await posted( request => request.path === `/api/sessions/bs-question/actions` && request.body.action === `read` )

        await phone.click( `nav[aria-label="Main"] a[aria-label="Threads"]` )
        // The board has this thread too: wait for the list's row
        await phone.waitForSelector( `[data-thread="th-run"] [data-row-link]` )

        // Tabs share one scroller: each opens at its top, whatever the last one was scrolled to
        await phone.$eval( `main`, main => {
            main.scrollTop = 100
        } )
        assert.ok( await phone.$eval( `main`, main => main.scrollTop ) > 0, `Threads scrolled` )
        await phone.click( `nav[aria-label="Main"] a[aria-label="Board"]` )
        await phone.waitForSelector( `section[aria-label="Needs you"]` )
        assert.equal( await phone.$eval( `main`, main => main.scrollTop ), 0 )
        await phone.click( `nav[aria-label="Main"] a[aria-label="Threads"]` )
        await phone.waitForSelector( `[data-thread="th-run"] [data-row-link]` )
        assert.equal( await phone.evaluate( () => document.documentElement.scrollWidth <= innerWidth ), true )

        // Dragging sideways over a row does nothing: no action, no menu, no navigation
        const box = await ( await phone.$( `[data-thread="th-dry"] a` ) ).boundingBox()
        const y = box.y + box.height / 2
        const before = fixture.requests.filter( request => request.path === `/api/sessions/bs-dry/actions` ).length
        await phone.touchscreen.touchStart( box.x + 20, y )
        for( let x = 40; x <= 220; x += 30 ) await phone.touchscreen.touchMove( box.x + x, y )
        await wait( 700 )
        await phone.touchscreen.touchEnd()
        assert.equal( fixture.requests.filter( request => request.path === `/api/sessions/bs-dry/actions` ).length, before )
        assert.equal( await phone.$( `dialog[open]` ), null )
        assert.equal( await phone.evaluate( () => location.pathname ), `/threads` )

        // Long-press = menu sheet, labels before acting
        const run = await ( await phone.$( `[data-thread="th-run"] a` ) ).boundingBox()
        await phone.evaluate( () => {
            window.release_clicks = 0
            window.addEventListener( `click`, event => window.release_clicks += event.detail, true )
        } )
        await phone.touchscreen.touchStart( run.x + 40, run.y + 20 )
        await phone.waitForSelector( `dialog[open] [role="menu"]` )
        await animations_done( phone )
        const labels = await ( await phone.$( `dialog[open] [data-item="labels"]` ) ).boundingBox()
        await phone.touchscreen.touchEnd()
        // Lifting the finger fires a click over the open menu: it presses nothing
        await phone.waitForFunction( () => window.release_clicks === 1 )
        assert.ok( await phone.$( `dialog[open] [role="menu"]` ), `the menu survives the release` )
        const items = await phone.$$eval( `dialog[open] [role="menuitem"]`, elements => elements.map( element => element.dataset.item ) )
        assert.ok( items.indexOf( `labels` ) < items.indexOf( `restart` ) )
        // A tap right after the release is the user's own
        await phone.touchscreen.tap( labels.x + labels.width / 2, labels.y + labels.height / 2 )
        await phone.waitForFunction( () => document.querySelector( `dialog[open]` ) && !document.querySelector( `dialog[open] [role="menu"]` ), { timeout: 3_000 } )
        await phone.keyboard.press( `Escape` )
        await phone.waitForFunction( () => !document.querySelector( `dialog[open]` ) )

        // Thread stack with back
        await phone.click( `[data-thread="th-run"] a` )
        await phone.waitForSelector( `[aria-label="Back to threads"]` )
        assert.equal( await phone.$( `nav[aria-label="Main"]` ), null )
        // Where we're at (⋯) and the report (header icon) open bottom sheets
        assert.equal( await phone.$( `aside[aria-label="Where we're at"]` ), null )
        await open_where( phone )
        await phone.waitForSelector( `dialog[open] [aria-label="Plan"] li` )
        await click_text( phone, `dialog[open] footer button`, `Side chat` )
        await phone.click( `dialog[open] [aria-label="Send to side chat"]` )
        await phone.waitForSelector( `dialog[open] [aria-label="Suggested follow-ups"]`, { timeout: 8_000 } )
        assert.equal( await phone.evaluate( () => document.documentElement.scrollWidth <= innerWidth ), true )
        await phone.keyboard.press( `Escape` )
        await phone.waitForFunction( () => !document.querySelector( `dialog[open]` ) )
        await phone.click( `[data-slim] [aria-label="Back to threads"]` )
        await phone.waitForSelector( `nav[aria-label="Main"]` )
        await phone.close()
    } )

    await step( `question: options answer with digits, multi toggles, terminal types live`, async () => {
        const tab = await open_page()
        const card = `[aria-label="Question from the agent"]`
        const option = key => tab.waitForFunction( ( css, wanted ) => [ ...document.querySelectorAll( `${ css } button` ) ].find( button => button.querySelector( `kbd` )?.textContent.trim() === wanted && !button.disabled ), {}, card, key )
        const keys_sent = () => fixture.requests.filter( request => request.path === `/api/sessions/bs-question/keys` ).map( request => request.body.keys )

        await go( tab, `/t/th-question` )
        await tab.waitForSelector( card )
        assert.match( await text_of( tab, card ), /Which database should we use\?[\s\S]*Postgres[\s\S]*Relational, mature/ )

        // Single choice: one digit answers, the pane moves to the multi-select tab
        await ( await option( `2` ) ).click()
        await tab.waitForFunction( css => document.querySelector( css )?.textContent.includes( `Which features do you want?` ), { timeout: 8_000 }, card )
        await ( await option( `1` ) ).click()
        await tab.waitForSelector( `${ card } button[aria-pressed="true"]`, { timeout: 8_000 } )
        await click_text( tab, `${ card } button`, `Next question` )
        await tab.waitForFunction( css => document.querySelector( css )?.textContent.includes( `Review your answers` ), { timeout: 8_000 }, card )
        await ( await option( `1` ) ).click()
        await tab.waitForFunction( css => !document.querySelector( css ), { timeout: 8_000 }, card )
        assert.deepEqual( keys_sent(), [ [ `2` ], [ `1` ], [ `right` ], [ `1` ] ] )
        // Card answers name the dialog they were meant for
        assert.ok( fixture.requests.filter( request => request.path === `/api/sessions/bs-question/keys` ).every( request => /^[0-9a-f]{8}$/.test( request.body.expect ) ) )

        // The header's Terminal pill opens it typing live; Esc goes to the agent, not the dialog
        await tab.click( `header button[aria-label="Terminal"]` )
        await tab.waitForSelector( `pre[aria-label="Terminal output"][data-live="true"]` )
        assert.ok( await tab.$( `#terminal-keys input[aria-label="Text to type"]` ), `typing live shows the keys` )
        await tab.keyboard.type( `ok` )
        await tab.keyboard.press( `Escape` )
        await posted( request => request.path === `/api/sessions/bs-question/keys` && request.body.keys.includes( `esc` ) )
        assert.ok( await tab.$( `pre[aria-label="Terminal output"]` ), `Esc stayed in the terminal` )
        assert.deepEqual( keys_sent().slice( 4 ).flat(), [ `o`, `k`, `esc` ] )

        // The tray is part of typing live: a keypad press sends its key, typing stays on, the tray stays
        await tab.click( `#terminal-keys button[aria-label="Send down"]` )
        await posted( request => request.path === `/api/sessions/bs-question/keys` && request.body.keys.includes( `down` ) )
        assert.ok( await tab.$( `#terminal-keys` ), `the tray stayed` )
        assert.ok( await tab.$( `pre[aria-label="Terminal output"][data-live="true"]` ), `still typing live` )
        await shot( tab, `terminal-live-keypad` )
        // Focus never left the screen, so the next keystroke still goes to the agent
        await tab.keyboard.type( `y` )
        await posted( request => request.path === `/api/sessions/bs-question/keys` && request.body.keys.includes( `y` ) )

        // Moving into the text field keeps live typing too; only leaving the sheet ends it
        await tab.click( `#terminal-keys input[aria-label="Text to type"]` )
        await wait( 100 )
        assert.ok( await tab.$( `pre[aria-label="Terminal output"][data-live="true"]` ), `text field kept live typing` )
        await tab.click( `pre[aria-label="Terminal output"]` )

        // Keys while typing live is one clear move: live typing ends and the tray folds away
        await tab.click( `dialog[open] button[aria-label="Keys"]` )
        await tab.waitForFunction( () => !document.querySelector( `#terminal-keys` ) )
        assert.equal( await tab.$eval( `dialog[open] button[aria-label="Keys"]`, button => button.getAttribute( `aria-expanded` ) ), `false` )
        assert.equal( await tab.$eval( `dialog[open] button[aria-label="Type into terminal"]`, button => button.getAttribute( `aria-pressed` ) ), `false` )
        assert.ok( await tab.$( `pre[aria-label="Terminal output"][data-live="false"]` ) )
        await tab.close()
    } )

    await step( `question: preview picks press Enter, every multi-select moves on, Confirm submits, editing locks`, async () => {
        const tab = await open_page()
        const card = `[aria-label="Question from the agent"]`
        const pane = path => readFileSync( new URL( `../../tests/fixtures/${ path }`, import.meta.url ), `utf8` )
        const keys_sent = () => fixture.requests.filter( request => request.path === `/api/sessions/bs-question/keys` ).map( request => request.body.keys )
        const sent = async count => {
            const deadline = Date.now() + 5_000
            while( keys_sent().length < count && Date.now() < deadline ) await wait( 50 )
            assert.equal( keys_sent().length, count )
        }
        const option = key => tab.waitForFunction( ( css, wanted ) => [ ...document.querySelectorAll( `${ css } button` ) ].find( button => button.querySelector( `kbd` )?.textContent.trim() === wanted && !button.disabled ), {}, card, key )
        const shows = text => tab.waitForFunction( ( css, wanted ) => document.querySelector( css )?.textContent.includes( wanted ), { timeout: 8_000 }, card, text )

        // Claude preview: the digit only moves the cursor there, so Enter follows
        fixture.show_question( `bs-question`, pane( `claude/ask-user-question-preview-2.1.333.txt` ) )
        await go( tab, `/t/th-question` )
        await shows( `Which layout?` )
        await ( await option( `2` ) ).click()
        await sent( 1 )

        // OpenCode, one multi-select question: a single tab, still a way on (Tab)
        fixture.show_question( `bs-question`, opencode_screen.view( pane( `opencode/question-single-multi-sidebar-1.19.6.txt` ) ), `opencode` )
        await shows( `Which toppings?` )
        await click_text( tab, `${ card } button`, `Review and submit` )
        await sent( 2 )

        // OpenCode's Confirm tab: no numbered rows; Enter submits
        fixture.show_question( `bs-question`, opencode_screen.view( pane( `opencode/question-confirm-sidebar-1.19.6.txt` ) ), `opencode` )
        await shows( `Toppings: Cheese, Basil` )
        await ( await option( `⏎` ) ).click()
        await sent( 3 )
        assert.deepEqual( keys_sent(), [ [ `2`, `enter` ], [ `tab` ], [ `enter` ] ] )

        // Claude's text field focused: option buttons locked, the terminal answers
        fixture.show_question( `bs-question`, pane( `claude/ask-user-question-editing-2.1.333.txt` ) )
        await shows( `waiting for your typed answer` )
        assert.equal( await tab.$$eval( `${ card } button:has(kbd)`, buttons => buttons.length > 0 && buttons.every( button => button.disabled ) ), true )
        await tab.close()
    } )

    // ── Phone thread: room to read and type (2.69.0) ────────────────────

    const MESSAGE = `textarea[aria-label="Message"]`
    const box_mode = tab => tab.$eval( `form[aria-label="Composer"]`, form => form.dataset.mode )
    const in_mode = ( tab, mode ) => tab.waitForFunction( wanted => document.querySelector( `form[aria-label="Composer"]` )?.dataset.mode === wanted, {}, mode )
    const phone_thread = async ( thread, options = {} ) => {
        const tab = await open_page( { width: 390, height: 844, mobile: true, ...options } )
        // Tabs share storage: an earlier step's draft would sit in the box
        await tab.evaluate( () => Object.keys( localStorage ).filter( key => /draft/i.test( key ) ).forEach( key => localStorage.removeItem( key ) ) )
        await go( tab, `/t/${ thread }` )
        await tab.waitForSelector( `[aria-label="Timeline"] li` )
        await wait( 300 )
        return tab
    }
    // A finger drag over the stream; `by` > 0 reads on, < 0 reads back
    const swipe = async ( tab, by ) => {
        await tab.touchscreen.touchStart( 200, 420 )
        for( let moved = 1; moved <= 6; moved++ ) await tab.touchscreen.touchMove( 200, 420 - by * moved / 6 )
        // Held still before lifting, or it coasts on, sometimes all the way to the top
        for( let held = 0; held < 4; held++ ) {
            await wait( 40 )
            await tab.touchscreen.touchMove( 200, 420 - by + held % 2 )
        }
        await tab.touchscreen.touchEnd()
        await wait( 250 )
    }

    await step( `phone: the thread header is one line until its name is tapped, without moving the text`, async () => {
        const phone = await phone_thread( `th-done` )
        const top = () => phone.$eval( `[data-transcript]`, pane => pane.scrollTop )
        const folded = () => phone.waitForSelector( FULL_HEADER, { hidden: true } )
        const open = async () => {
            await phone.tap( `[data-slim] h1 button` )
            await phone.waitForSelector( FULL_HEADER, { visible: true } )
        }

        // Opens as one line
        await phone.waitForSelector( `[data-slim]` )
        await folded()
        const slim = await phone.$eval( `[data-slim]`, bar => ( { height: bar.offsetHeight, name: bar.querySelector( `h1` ).textContent, state: Boolean( bar.querySelector( `[data-state]` ) ) } ) )
        assert.ok( slim.height <= 46 && slim.name && slim.state, JSON.stringify( slim ) )
        await shot( phone, `phone-reading` )

        // Reading back leaves it alone, the very top included
        await swipe( phone, -150 )
        assert.ok( await phone.$( `[data-slim]` ) )
        await phone.$eval( `[data-transcript]`, pane => pane.scrollTop = 0 )
        await wait( 300 )
        const gap = await phone.evaluate( () => document.querySelector( `[data-transcript] > div > *` ).getBoundingClientRect().top - document.querySelector( `[data-slim]` ).getBoundingClientRect().bottom )
        assert.ok( gap >= 8 && gap <= 24, `gap under the header: ${ gap }` )

        // A tap on the name opens it over the text, another closes it
        await phone.$eval( `[data-transcript]`, pane => pane.scrollTop = 200 )
        await wait( 100 )
        const before = await top()
        await open()
        await shot( phone, `phone-header-open` )
        assert.equal( await top(), before, `opening the header moved the text` )
        await phone.tap( `header h1 button[aria-expanded="true"]` )
        await folded()
        // Focus follows a frame later, more on a slow machine
        await phone.waitForFunction( () => document.activeElement.closest( `[data-slim]` ) )
        assert.equal( await top(), before, `closing the header moved the text` )

        // Touching the conversation closes it too
        await open()
        await swipe( phone, 60 )
        await folded()

        // Close is one tap away in the small header, and asks first
        await phone.tap( `[data-slim] [aria-label="Close"]` )
        await phone.waitForSelector( `dialog[open]` )
        await phone.keyboard.press( `Escape` )
        await phone.waitForFunction( () => !document.querySelector( `dialog[open]` ) )
        await folded()

        // Rename from the small header's own menu happens in the full one
        await phone.tap( `[data-slim] [aria-label="Thread actions"]` )
        await click_menu( phone, `[role="menu"] [data-group="Organise"]` )
        await click_menu( phone, `[role="menu"] [data-item="rename"]` )
        await phone.waitForFunction( () => document.activeElement?.getAttribute( `aria-label` ) === `Thread name` )
        // The tap that ends the edit still reaches its button, and the header stays open
        await phone.tap( `header:not( [data-slim] ) [aria-label="Terminal"]` )
        await phone.waitForSelector( `dialog[open][aria-label^="Terminal"]` )
        await phone.click( `dialog[open][aria-label^="Terminal"] [aria-label="Close"]` )
        await phone.waitForFunction( () => !document.querySelector( `dialog[open]` ) )
        await phone.tap( `header h1 button[aria-expanded="true"]` )
        await folded()

        // Large text: the icons wrap inside their group, ending at the right edge
        await phone.evaluate( () => document.documentElement.style.fontSize = `200%` )
        await open()
        const rows = await phone.$$eval( `header:not( [data-slim] ) div:has( > [aria-label="Close"] ) button`, buttons => Object.values( Object.groupBy( buttons.map( button => button.getBoundingClientRect() ), ( { top } ) => Math.round( top ) ) ).map( row => Math.round( row.at( -1 ).right ) ) )
        assert.ok( rows.length > 1 && rows.every( right => right === rows[ 0 ] && right <= 390 ), JSON.stringify( rows ) )
        await shot( phone, `phone-header-large` )
        // Closed again, the smallest phone still has room for some of the name
        await phone.tap( `header h1 button[aria-expanded="true"]` )
        await folded()
        await phone.setViewport( { width: 320, height: 640, isMobile: true, hasTouch: true, deviceScaleFactor: 1 } )
        const name_width = await phone.$eval( `[data-slim] h1 span`, name => name.getBoundingClientRect().width )
        assert.ok( name_width >= 48, `name is ${ name_width }px` )
        await shot( phone, `phone-slim-large` )
        await phone.close()
    } )

    await step( `phone: the message box is one row, opens for typing, and fills the screen on request`, async () => {
        const phone = await phone_thread( `th-run` )
        const height = () => phone.$eval( `form[aria-label="Composer"]`, form => form.offsetHeight )
        assert.equal( await box_mode( phone ), `rest` )
        assert.ok( await height() <= 52, `resting height ${ await height() }` )
        await shot( phone, `phone-rest` )

        // The queue chip works without opening the box
        await phone.tap( `form[aria-label="Composer"] [aria-controls="queue-panel"]` )
        await phone.waitForSelector( `#queue-panel` )
        assert.equal( await box_mode( phone ), `rest` )
        await phone.tap( `[aria-label="Close queue"]` )

        // Typing: tools on one row, an open header folds, caret in the same field throughout
        await phone.tap( `[data-slim] h1 button` )
        await phone.waitForSelector( FULL_HEADER, { visible: true } )
        await phone.tap( MESSAGE )
        await in_mode( phone, `open` )
        await phone.$eval( MESSAGE, field => field.dataset.same = `yes` )
        await phone.waitForSelector( `[data-slim]` )
        await phone.type( MESSAGE, `Check the retry path` )
        const tools = await phone.$$eval( `form[aria-label="Composer"] button`, buttons => buttons.map( button => Math.round( button.getBoundingClientRect().top + button.offsetHeight / 2 ) ) )
        assert.ok( Math.max( ...tools ) - Math.min( ...tools ) <= 3, `one row of tools: ${ tools }` )
        await shot( phone, `phone-typing` )

        await phone.tap( `[aria-label="Write on the full screen"]` )
        await in_mode( phone, `full` )
        const full = await phone.$eval( `form[aria-label="Composer"]`, form => ( { ...form.getBoundingClientRect().toJSON(), focused: document.activeElement === form.querySelector( `textarea` ), same: form.querySelector( `textarea` ).dataset.same } ) )
        assert.deepEqual( [ full.top, full.height, full.width, full.focused, full.same ], [ 0, 844, 390, true, `yes` ] )
        await phone.keyboard.type( ` on wifi` )
        for( let line = 0; line < 5; line++ ) {
            await phone.keyboard.down( `Shift` )
            await phone.keyboard.press( `Enter` )
            await phone.keyboard.up( `Shift` )
            await phone.keyboard.type( `line` )
        }
        await wait( 400 )
        await shot( phone, `phone-full` )
        // Nothing behind the full screen can be reached
        assert.deepEqual( await phone.$$eval( `[data-slim], [data-transcript]`, parts => parts.map( part => part.inert ) ), [ true, true ] )
        await phone.keyboard.press( `Escape` )
        // Back exactly at the latest reply, though the stream was taller meanwhile
        await wait( 150 )
        const below = await phone.$eval( `[data-transcript]`, pane => pane.scrollHeight - pane.scrollTop - pane.clientHeight )
        assert.ok( below <= 2, `${ below }px short of the latest reply` )
        await wait( 500 ) // past the box's settle time: it must stay open, caret included
        assert.equal( await box_mode( phone ), `open` )
        assert.equal( await phone.evaluate( () => document.activeElement?.getAttribute( `aria-label` ) ), `Message` )
        // The queue opens over the thread, never hidden behind the full screen
        await phone.tap( `[aria-label="Write on the full screen"]` )
        await in_mode( phone, `full` )
        await phone.tap( `form[aria-label="Composer"] [aria-controls="queue-panel"]` )
        await phone.waitForSelector( `#queue-panel` )
        await in_mode( phone, `open` )
        await phone.tap( `[aria-label="Close queue"]` )

        // Leaving it: one row again, the draft still there and still sendable
        const draft = `Check the retry path on wifi${ `\nline`.repeat( 5 ) }`
        await phone.touchscreen.tap( 200, 300 )
        await phone.evaluate( () => document.activeElement?.blur() )
        await in_mode( phone, `rest` )
        assert.equal( await phone.$eval( MESSAGE, field => field.value ), draft )
        assert.ok( await height() <= 52 )
        await phone.tap( `form[aria-label="Composer"] [data-send] button` )
        await posted( request => request.path.endsWith( `/messages` ) && request.body?.text === draft )
        await phone.waitForFunction( css => document.querySelector( css ).value === ``, {}, MESSAGE )
        await phone.close()
    } )

    await step( `phone: a saved prompt lands in the message box, and only Send sends it`, async () => {
        fixture.state.prefs.prompts = [ { id: `p1`, name: `Ship it`, body: `Run the tests, then ship.` } ]
        const phone = await phone_thread( `th-run` )
        // At rest ⚡ sits in the left corner: its menu still opens on screen
        await phone.tap( `form[aria-label="Composer"] [aria-label="Saved prompts"]` )
        await phone.waitForSelector( `[role="menu"] [data-item="prompt-p1"]`, { visible: true } )
        // iOS slides the page back as the keyboard leaves: the menu follows, it doesn't close
        await phone.evaluate( () => document.dispatchEvent( new Event( `scroll` ) ) )
        await wait( 100 )
        const menu = await phone.$eval( `[role="menu"]`, list => list.getBoundingClientRect().toJSON() )
        assert.ok( menu.left >= 0 && menu.right <= 390, JSON.stringify( menu ) )
        await phone.keyboard.press( `Escape` )
        await phone.tap( MESSAGE )
        await phone.type( MESSAGE, `First this.` )
        await phone.tap( `form[aria-label="Composer"] [aria-label="Saved prompts"]` )
        await click_menu( phone, `[role="menu"] [data-item="prompt-p1"]` )
        await phone.waitForFunction( css => document.querySelector( css ).value === `First this.\n\nRun the tests, then ship.`, {}, MESSAGE )
        // By its words: the message of the step before may arrive again, its tab closed before the answer (the outbox, same request id)
        assert.equal( fixture.requests.filter( request => request.path.endsWith( `/messages` ) && request.body?.text?.includes( `then ship` ) ).length, 0 )
        await phone.close()
    } )

    await step( `phone: the button beside a saved prompt sends it in one tap, whatever is in the box`, async () => {
        const long_name = `Check every open pull request and tell me which ones can go`
        fixture.state.prefs.prompts = [ { id: `p1`, name: `Ship it`, body: `One tap: ship.` }, { id: `p2`, name: long_name, body: `One tap: check.` } ]
        const phone = await phone_thread( `th-run` )
        const sent = text => fixture.requests.filter( request => request.path.endsWith( `/messages` ) && request.body?.text === text ).length
        const open_prompts = async name => {
            await phone.tap( `form[aria-label="Composer"] [aria-label="Saved prompts"]` )
            await phone.waitForSelector( `[role="menu"] [aria-label="Send “${ name }”"]`, { visible: true } )
        }

        // Thumb-sized, on screen and beside its prompt, also when a long name wraps
        await open_prompts( `Ship it` )
        const targets = await phone.$$eval( `[role="menu"] [data-side]`, buttons => buttons.map( button => {
            const { width, height, right, left } = button.getBoundingClientRect()
            return { width, height, right, gap: left - button.previousElementSibling.getBoundingClientRect().right }
        } ) )
        assert.equal( targets.length, 2 )
        targets.forEach( ( { width, height, right, gap } ) => assert.ok( width >= 44 && height >= 44 && right <= 390 && gap >= 0, JSON.stringify( targets ) ) )
        if( process.env.SHOTS ) await phone.screenshot( { path: `${ process.env.SHOTS }/prompts-phone.png` } )

        // At rest: it goes out, nothing lands in the box and the box stays one row
        await phone.tap( `[role="menu"] [aria-label="Send “Ship it”"]` )
        await posted( request => request.path.endsWith( `/messages` ) && request.body?.text === `One tap: ship.` )
        await phone.waitForFunction( () => !document.querySelector( `[role="menu"]` ) )
        await wait( 500 )
        assert.equal( sent( `One tap: ship.` ), 1 )
        assert.equal( await phone.$eval( MESSAGE, field => field.value ), `` )
        assert.equal( await box_mode( phone ), `rest` )

        // Mid-draft: the prompt goes alone, the draft stays
        await phone.tap( MESSAGE )
        await phone.type( MESSAGE, `First this.` )
        await open_prompts( long_name )
        await phone.tap( `[role="menu"] [aria-label="Send “${ long_name }”"]` )
        await posted( request => request.path.endsWith( `/messages` ) && request.body?.text === `One tap: check.` )
        assert.equal( await phone.$eval( MESSAGE, field => field.value ), `First this.` )
        assert.equal( sent( `First this.` ), 0 )
        // …and the keyboard stays up for the rest of it
        await phone.keyboard.type( ` Then that.` )
        assert.equal( await phone.$eval( MESSAGE, field => field.value ), `First this. Then that.` )
        await phone.close()

        // Archived: the same tap wakes the thread with it, and the host's answer says so
        const archived = await open_page( { width: 390, height: 844, mobile: true } )
        await go( archived, `/t/th-arch-4` )
        await archived.waitForSelector( `form[aria-label="Composer"] [aria-label="Saved prompts"]` )
        await archived.tap( `form[aria-label="Composer"] [aria-label="Saved prompts"]` )
        await archived.waitForSelector( `[role="menu"] [aria-label="Wake and send “Ship it”"]`, { visible: true } )
        await archived.tap( `[role="menu"] [aria-label="Wake and send “Ship it”"]` )
        await archived.waitForFunction( () => /Sending “Ship it”…/.test( document.body.textContent ) )
        await posted( request => request.body?.kind === `wake` && request.body.thread_id === `th-arch-4` && request.body.text === `One tap: ship.` )
        await archived.waitForFunction( () => /Woke old-auth-refactor/.test( document.body.textContent ) )
        await archived.close()
    } )

    await step( `phone: a prompt picked at rest opens the box; a photo survives the box resting; the header stays small at the top`, async () => {
        fixture.state.prefs.prompts = [ { id: `p1`, name: `Ship it`, body: `Run the tests, then ship.` } ]
        const phone = await phone_thread( `th-run` )
        await phone.tap( MESSAGE )
        await phone.type( MESSAGE, `First this.` )
        await phone.evaluate( () => document.activeElement.blur() )
        await in_mode( phone, `rest` )
        await phone.tap( `form[aria-label="Composer"] [aria-label="Saved prompts"]` )
        await click_menu( phone, `[role="menu"] [data-item="prompt-p1"]` )
        await wait( 500 )
        assert.equal( await box_mode( phone ), `open`, `all of it shows before Send` )
        const shown = await phone.$eval( MESSAGE, field => field.scrollHeight <= field.clientHeight + 1 )
        assert.ok( shown, `the whole draft is visible` )
        assert.equal( await phone.evaluate( () => document.activeElement?.getAttribute( `aria-label` ) ), `Saved prompts`, `focus stays in the box` )

        // iOS: Attach takes focus off the box, it rests while the photo picker is up, then the photo lands
        const picker = await phone.$( `form[aria-label="Composer"] input[type="file"]` )
        await phone.touchscreen.tap( 200, 250 )
        await phone.evaluate( () => document.activeElement?.blur() )
        await in_mode( phone, `rest` )
        // ⚡ kept the focus after its pick: a tap on the thread still rests the box
        await phone.tap( `form[aria-label="Composer"] [aria-label="Saved prompts"]` )
        await click_menu( phone, `[role="menu"] [data-item="prompt-p1"]` )
        await phone.keyboard.press( `Escape` )
        await in_mode( phone, `open` )
        await phone.focus( `form[aria-label="Composer"] [aria-label="Saved prompts"]` )
        await phone.touchscreen.tap( 200, 250 )
        await in_mode( phone, `rest` )
        await picker.uploadFile( write_temp( `photo.png`, Buffer.from( `iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==`, `base64` ) ) )
        await phone.waitForSelector( `[aria-label="Remove photo.png"]` )
        await in_mode( phone, `open` )

        // Done typing at the top: the header stays one line
        await phone.tap( `[aria-label="Remove photo.png"]` )
        await phone.$eval( `[data-transcript]`, pane => pane.scrollTop = 0 )
        await phone.tap( MESSAGE )
        await phone.waitForSelector( `[data-slim]` )
        await phone.evaluate( () => document.activeElement.blur() )
        await in_mode( phone, `rest` )
        assert.ok( await phone.$( `[data-slim]` ) )
        await phone.close()
    } )

    await step( `phone: behind the full-screen box replies stay unread and a queue edit stays open`, async () => {
        const phone = await phone_thread( `th-run` )
        const stored = () => phone.evaluate( () => Number( localStorage.getItem( `babysit-read:th-run` ) ) )

        // A queue edit, not saved yet
        await phone.tap( `form[aria-label="Composer"] [aria-controls="queue-panel"]` )
        await phone.waitForSelector( `#queue-panel` )
        await phone.evaluate( () => document.querySelector( `#queue-panel [aria-label^="Edit"]` ).click() )
        await phone.waitForSelector( `#queue-panel textarea` )
        await phone.type( `#queue-panel textarea`, ` unsaved words` )

        // A reply lands while the box covers the thread
        await phone.tap( MESSAGE )
        await phone.tap( `[aria-label="Write on the full screen"]` )
        await in_mode( phone, `full` )
        const later = Date.now() + 1_000
        fixture.state.threads[ `th-run` ].entries.push( { id: `behind-1`, at: new Date( later ).toISOString(), kind: `reply`, text: `Landed behind the box`, turn_id: `reply:behind-1` } )
        fixture.touch_thread( `th-run` )
        await phone.waitForFunction( () => document.querySelector( `main [aria-label="Timeline"]` ).textContent.includes( `Landed behind the box` ), { timeout: 8_000 } )
        await wait( 400 )
        assert.ok( await stored() < later, `not read while covered` )

        await phone.tap( `form[aria-label="Composer"] [aria-controls="queue-panel"]` )
        await in_mode( phone, `open` )
        await phone.waitForSelector( `#queue-panel textarea`, { visible: true } )
        assert.match( await phone.$eval( `#queue-panel textarea`, field => field.value ), /unsaved words/ )
        await phone.tap( `[aria-label="Close queue"]` )
        await phone.$eval( `[data-transcript]`, pane => pane.scrollTop = pane.scrollHeight )
        await phone.waitForFunction( at => Number( localStorage.getItem( `babysit-read:th-run` ) ) >= at, {}, later )

        // An update reload in full screen: still full, and the stream still starts below the header
        await phone.tap( MESSAGE )
        await phone.tap( `[aria-label="Write on the full screen"]` )
        await in_mode( phone, `full` )
        await phone.evaluate( () => sessionStorage.setItem( `babysit-resume`, JSON.stringify( { at: Date.now(), path: location.pathname, ui: {}, scroll: {}, focus: null } ) ) )
        await phone.reload()
        await in_mode( phone, `full` )
        await phone.waitForSelector( `[data-transcript]` )
        await phone.waitForFunction( () => parseInt( getComputedStyle( document.querySelector( `[data-transcript]` ) ).scrollPaddingTop ) >= 44 )
        await phone.close()
    } )

    await step( `phone: cards run to both screen edges, nothing scrolls sideways`, async () => {
        for( const thread of [ `th-run`, `th-ask`, `th-question`, `th-done` ] ) {
            const phone = await phone_thread( thread )
            const cards = await phone.$$eval( `[aria-label="Timeline"] > li:has(article), section[aria-label="Note from the agent"], [role="group"][aria-label="Question from the agent"]`, boxes => boxes.map( box => box.getBoundingClientRect() ).map( ( { left, right } ) => [ left, right ] ) )
            assert.ok( cards.length && cards.every( ( [ left, right ] ) => left === 0 && right === 390 ), `${ thread }: ${ JSON.stringify( cards ) }` )
            // The stream fills everything above the message box
            assert.ok( await phone.evaluate( () => document.querySelector( `[data-transcript]` ).clientHeight + document.querySelector( `form[aria-label="Composer"]` ).parentElement.offsetHeight >= innerHeight - 1 ), thread )
            assert.equal( await phone.$eval( `[data-transcript]`, pane => pane.scrollWidth <= pane.clientWidth ), true, thread )
            await shot( phone, `phone-cards-${ thread }` )
            await phone.close()
        }
    } )

    await step( `phone: an overlaid keyboard (iOS) leaves the thread above it, a pinch-zoom does not`, async () => {
        const phone = await phone_thread( `th-run`, { init: () => {
            const viewport = new EventTarget()
            Object.assign( viewport, { height: innerHeight, offsetTop: 0, scale: 1 } )
            Object.defineProperty( window, `visualViewport`, { value: viewport } )
            window.__viewport = patch => {
                Object.assign( viewport, patch )
                viewport.dispatchEvent( new Event( `resize` ) )
            }
        } } )
        const place = () => phone.evaluate( () => [ document.querySelector( `[data-slim]` )?.getBoundingClientRect().top, Math.round( document.querySelector( `form[aria-label="Composer"]` ).getBoundingClientRect().bottom ) ] )
        await phone.tap( MESSAGE )
        await phone.evaluate( () => window.__viewport( { height: 508, offsetTop: 200 } ) )
        await wait( 100 )
        const [ top, bottom ] = await place()
        // Visible is 200…708: header at its top, box right at its bottom
        assert.ok( top === 200 && bottom <= 708 && bottom >= 690, JSON.stringify( [ top, bottom ] ) )
        // Little room, an open queue and a long message: the queue gives way, Send stays in view
        await phone.evaluate( () => window.__viewport( { height: 360, offsetTop: 200 } ) )
        await phone.tap( `form[aria-label="Composer"] [aria-controls="queue-panel"]` )
        await phone.waitForSelector( `#queue-panel` )
        await phone.focus( MESSAGE )
        for( let line = 0; line < 8; line++ ) {
            await phone.keyboard.type( `line` )
            await phone.keyboard.down( `Shift` )
            await phone.keyboard.press( `Enter` )
            await phone.keyboard.up( `Shift` )
        }
        await wait( 100 )
        const [ , send_bottom ] = await place()
        assert.ok( send_bottom <= 560, `box ends at ${ send_bottom }, the keyboard starts at 560` )
        await phone.evaluate( () => window.__viewport( { height: 422, offsetTop: 0, scale: 2 } ) )
        assert.equal( await phone.evaluate( () => document.documentElement.style.getPropertyValue( `--screen` ) ), `` )
        await phone.close()
    } )

    await step( `phone: files come from the paperclip menu, and never push Send under the keyboard (large text too)`, async () => {
        for( const [ width, text_size ] of [ [ 390, 100 ], [ 320, 150 ] ] ) {
            fixture.reset()
            const phone = await phone_thread( `th-run`, { width, init: () => {
                const viewport = new EventTarget()
                Object.assign( viewport, { height: innerHeight, offsetTop: 0, scale: 1 } )
                Object.defineProperty( window, `visualViewport`, { value: viewport } )
                window.__viewport = patch => {
                    Object.assign( viewport, patch )
                    viewport.dispatchEvent( new Event( `resize` ) )
                }
            } } )
            await phone.evaluate( size => document.documentElement.style.fontSize = `${ size }%`, text_size )
            // The stand-in is made before the page has a height
            await phone.evaluate( () => window.__viewport( { height: innerHeight } ) )
            await phone.tap( MESSAGE )
            await in_mode( phone, `open` )

            // A recent file from the paperclip, then three uploads with long names
            await phone.tap( `form[aria-label="Composer"] [aria-label="Recent files"]` )
            await phone.waitForSelector( `[role="menuitemcheckbox"]` )
            await phone.tap( `[role="menuitemcheckbox"]` )
            await click_text( phone, `[role="menuitem"]`, `Done` )
            await phone.waitForSelector( `form[aria-label="Composer"] [aria-label^="Remove "]` )
            const picker = await phone.$( `form[aria-label="Composer"] input[type="file"]` )
            await picker.uploadFile( ...[ 1, 2, 3 ].map( number => write_temp( `a-really-long-quarterly-report-name-${ number }.csv`, Buffer.from( `row ${ number }` ) ) ) )
            await phone.waitForFunction( () => {
                const box = document.querySelector( `form[aria-label="Composer"]` )
                return box.querySelectorAll( `[aria-label^="Remove "]` ).length === 4 && !box.querySelector( `[data-unsaved]` )
            } )

            await phone.evaluate( () => window.__viewport( { height: 360, offsetTop: 200 } ) )
            await phone.focus( MESSAGE )
            for( let line = 0; line < 8; line++ ) {
                await phone.keyboard.type( `line` )
                await phone.keyboard.down( `Shift` )
                await phone.keyboard.press( `Enter` )
                await phone.keyboard.up( `Shift` )
            }
            await wait( 100 )
            const { send, text, header } = await phone.evaluate( () => ( {
                send: document.querySelector( `form[aria-label="Composer"] button[type="submit"]` ).getBoundingClientRect().bottom,
                text: document.querySelector( `form[aria-label="Composer"] textarea` ).clientHeight,
                header: document.querySelector( `[data-slim]` ).getBoundingClientRect().top,
            } ) )
            await shot( phone, `phone-files-${ width }` )
            assert.ok( send <= 560 && text >= 40 && header === 200, `${ width }px: Send ends at ${ send } (keyboard at 560), text ${ text }px, header at ${ header }` )
            await phone.close()
        }
    } )

    await step( `phone: new thread repo list stays inside the sheet (keyboard up)`, async () => {
        // 360 px tall ≈ a phone with the soft keyboard open
        const phone = await open_page( { width: 375, height: 360, mobile: true } )
        await phone.keyboard.press( `c` )
        // The sheet opens on the repo search
        await phone.waitForFunction( () => document.activeElement?.getAttribute( `aria-label` ) === `Search repos` )
        await phone.keyboard.type( `e` )
        await phone.waitForSelector( `#repo-list` )
        await animations_done( phone )
        const measure = () => phone.evaluate( () => {
            const dialog = document.querySelector( `dialog[open]` )
            const list = document.querySelector( `#repo-list` ).getBoundingClientRect()
            const footer = dialog.querySelector( `button[type="submit"]` ).parentElement.getBoundingClientRect()
            return { flows: getComputedStyle( document.querySelector( `#repo-list` ) ).position === `static`, above_footer: list.bottom <= footer.top, no_hscroll: dialog.scrollWidth <= dialog.clientWidth }
        } )
        // Slow CI runners are still mid rise-animation / scroll-into-view after a fixed 600 ms: wait for the layout to settle
        let fit = await measure()
        for( const deadline = Date.now() + 3_000; !fit.above_footer && Date.now() < deadline; fit = await measure() ) await wait( 100 )
        assert.deepEqual( fit, { flows: true, above_footer: true, no_hscroll: true } )

        // Arrow keys keep the active repo visible inside the short list
        for( let presses = 0; presses < 4; presses++ ) await phone.keyboard.press( `ArrowDown` )
        const visible = await phone.evaluate( () => {
            const list = document.querySelector( `#repo-list` ).getBoundingClientRect()
            const item = document.querySelector( `#repo-list [data-active="true"]` ).getBoundingClientRect()
            return item.top >= list.top - 1 && item.bottom <= list.bottom + 1
        } )
        assert.equal( visible, true )
        await phone.close()
    } )

    await step( `phone: Fork's agent menu fits, a tap past Devices lands, Settings survives a turn`, async () => {
        const phone = await phone_thread( `th-run`, { width: 360, height: 688 } )
        // Fork: every agent in the menu is on screen
        await click_menu( phone, `[aria-label="Thread actions"]` )
        await click_text( phone, `[role="menuitem"]`, `Session` )
        await click_text( phone, `[role="menuitem"]`, `Fork…` )
        await phone.waitForSelector( `dialog[open] button[aria-label="Agent: Claude"]` )
        await animations_done( phone )
        await phone.click( `dialog[open] button[aria-label="Agent: Claude"]` )
        const menu = await phone.$eval( `dialog[open] [role="menu"][aria-label="Agent"]`, node => {
            const { left, right } = node.getBoundingClientRect()
            return { left, right, width: innerWidth }
        } )
        assert.ok( menu.left >= 0 && menu.right <= menu.width, `agent menu off screen: ${ JSON.stringify( menu ) }` )
        await phone.close()

        // New thread: with Devices open, a tap on Loop reaches Loop
        const sheet = await open_page( { width: 360, height: 688, mobile: true } )
        await sheet.keyboard.press( `c` )
        await sheet.waitForSelector( `dialog[open] [aria-label="Switches"]` )
        await animations_done( sheet )
        const chip = label => sheet.evaluateHandle( wanted => [ ...document.querySelectorAll( `dialog[open] [aria-label="Switches"] button` ) ].find( button => button.textContent.trim().startsWith( wanted ) ), label )
        await ( await chip( `Devices` ) ).click()
        await sheet.waitForSelector( `dialog[open] [role="menu"][aria-label="Devices"]` )
        await wait( 200 )
        const loop = await chip( `Loop` )
        const spot = await loop.evaluate( node => {
            node.scrollIntoView( { block: `nearest`, inline: `center` } )
            const { x, y, width, height } = node.getBoundingClientRect()
            return { x: x + width / 2, y: y + height / 2 }
        } )
        await sheet.touchscreen.touchStart( spot.x, spot.y )
        await wait( 100 )
        await sheet.touchscreen.touchEnd()
        await sheet.waitForFunction( () => !document.querySelector( `dialog[open] [role="menu"][aria-label="Devices"]` ) )
        assert.equal( await loop.evaluate( node => node.getAttribute( `aria-pressed` ) || node.getAttribute( `aria-checked` ) ), `true`, `the tap missed Loop` )
        await sheet.close()

        // Settings keeps its very dialog when the phone turns past the breakpoint
        const turned = await open_page( { width: 390, height: 844, mobile: true } )
        await turned.click( `[aria-label="Settings"]` )
        await turned.waitForSelector( `dialog[open]` )
        await turned.$eval( `dialog[open]`, dialog => dialog.dataset.same = `yes` )
        await turned.setViewport( { width: 844, height: 390, isMobile: true, hasTouch: true, deviceScaleFactor: 1 } )
        await wait( 300 )
        assert.equal( await turned.$eval( `dialog[open]`, dialog => dialog.dataset.same ), `yes`, `Settings was rebuilt` )
        await turned.close()
    } )

    await step( `phone: sheet lifts above an overlaid keyboard, not above a pinch-zoom`, async () => {
        // iOS-style keyboard: the layout viewport keeps its height, the visual viewport shrinks
        const fake_viewport = () => {
            const viewport = new EventTarget()
            Object.assign( viewport, { height: innerHeight, offsetTop: 0, scale: 1 } )
            Object.defineProperty( window, `visualViewport`, { value: viewport } )
            window.__viewport = ( patch ) => {
                Object.assign( viewport, patch )
                viewport.dispatchEvent( new Event( `resize` ) )
            }
        }
        const phone = await open_page( { width: 375, height: 667, mobile: true, init: fake_viewport } )
        await phone.keyboard.press( `c` )
        await phone.waitForSelector( `dialog[open]` )
        const lift = () => phone.$eval( `dialog[open]`, dialog => [ dialog.style.getPropertyValue( `--keyboard` ), Math.round( innerHeight - dialog.getBoundingClientRect().bottom ) ] )

        // Keyboard up and the page panned 100 px: the sheet stays inside what is visible
        await phone.evaluate( () => window.__viewport( { height: 667 - 300 - 100, offsetTop: 100 } ) )
        await phone.waitForFunction( () => document.querySelector( `dialog[open]` ).style.getPropertyValue( `--keyboard` ) === `300px` )
        await animations_done( phone ) // the sheet's rise animation
        const panned = await phone.$eval( `dialog[open]`, dialog => dialog.getBoundingClientRect().top )
        assert.ok( panned >= 100, `sheet top ${ panned } hides above the visible area` )

        await phone.evaluate( () => window.__viewport( { height: 667 - 300, offsetTop: 0 } ) )
        await phone.waitForFunction( () => document.querySelector( `dialog[open]` ).style.getPropertyValue( `--keyboard` ) === `300px` )
        await animations_done( phone ) // the sheet's rise animation
        assert.deepEqual( await lift(), [ `300px`, 300 ] )

        await phone.evaluate( () => window.__viewport( { height: 667 / 2, scale: 2 } ) )
        await phone.waitForFunction( () => document.querySelector( `dialog[open]` ).style.getPropertyValue( `--keyboard` ) === `0px` )
        await phone.close()
    } )

    await step( `polling fallback when the stream is refused`, async () => {
        fixture.set_sse( false )
        const fallback = await open_page()
        await fallback.waitForSelector( `#needs-heading + ul [data-thread="th-ask"]` )
        // Rows show the human title, so rename that
        fixture.state.sessions.find( session => session.session_id === `bs-dry` ).title = `Queue docs renamed`
        await fallback.waitForFunction( () => document.body.textContent.includes( `Queue docs renamed` ), { timeout: 8_000 } )
        fixture.set_sse( true )
        await fallback.close()
    } )

    await step( `snooze: right-click → Snooze… → typed time → Idle with a chip, chip unsnoozes, wakes on top, opening clears`, async () => {
        const page = await open_page( { width: 1400 } )
        await go( page, `/` )
        await page.waitForSelector( `[aria-label="Needs you"] [data-thread="th-question"]` )

        // Right-click a board card → Snooze… → a typed hour (no presets: the field is the menu)
        await from_menu( page, () => context_menu( page, `[aria-label="Needs you"] [data-thread="th-question"]` ), `[data-item="snooze"]` )
        await page.waitForSelector( `#snooze-when` )
        await page.type( `#snooze-when`, `1h` )
        await page.keyboard.press( `Enter` )
        const set = await posted( request => request.body?.kind === `prefs` && request.body.patch?.snooze?.[ `th-question` ] )
        const until = Date.parse( set.body.patch.snooze[ `th-question` ].until )
        assert.ok( Math.abs( until - Date.now() - 3_600_000 ) < 60_000, `1 hour from now` )
        await page.waitForSelector( `[aria-label="Idle"] [data-thread="th-question"] [data-snooze] button` )
        assert.ok( !await page.$( `#needs-heading + ul [data-thread="th-question"]` ), `left the sidebar's Needs you` )

        // Right-clicking a snoozed card still opens the full thread menu, not the chip's
        await from_menu( page, () => context_menu( page, `[aria-label="Idle"] [data-thread="th-question"]` ), `[data-item="snooze"]`, () => {} )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `[role=menu]` ) )

        // The chip opens the same choices with Unsnooze on top
        await from_menu( page, () => page.click( `[aria-label="Idle"] [data-thread="th-question"] [data-snooze] button` ), `[data-item="unsnooze"]` )
        await page.waitForSelector( `[aria-label="Needs you"] [data-thread="th-question"]` )

        // Typed text reads back live, Enter snoozes
        await from_menu( page, () => context_menu( page, `[aria-label="Needs you"] [data-thread="th-question"]` ), `[data-item="snooze"]` )
        await page.waitForSelector( `#snooze-when` )
        await page.type( `#snooze-when`, `3h` )
        await page.waitForFunction( () => document.querySelector( `dialog[open] p[aria-live]` )?.textContent.includes( `in 3h` ) )
        await page.keyboard.press( `Enter` )
        await page.waitForSelector( `[aria-label="Idle"] [data-thread="th-question"]` )
        // The fake dispatcher answers late: let it store the 3h snooze before time "passes"
        await wait_until( () => Date.parse( fixture.state.prefs.snooze?.[ `th-question` ]?.until ) > Date.now() + 2 * 3_600_000, `host stores the 3h snooze` )

        // Time passes on the host: it wakes in Needs you as "Snooze ended", on top of its repo's cards
        fixture.remote_prefs( { snooze: { 'th-question': { until: new Date( Date.now() - 1_000 ).toISOString() } } } )
        await page.waitForFunction( () => document.querySelector( `[aria-label="Needs you"] [data-thread]` )?.dataset.thread === `th-question` && document.querySelector( `[aria-label="Needs you"] [data-thread] [data-state="woke"]` ) )
        assert.ok( !await page.$( `[aria-label="Idle"] [data-thread="th-question"]` ), `out of Idle once awake` )

        // Opening it retires the reminder
        await go( page, `/t/th-question` )
        await posted( request => request.body?.kind === `prefs` && request.body.patch?.snooze?.[ `th-question` ] === null )
        await wait_until( () => !Object.keys( fixture.state.prefs.snooze ).length, `opening clears the woken snooze` )

        // The device's own timer wakes them, one after the other, with no push from the host
        const soon = offset => ( { until: new Date( Date.now() + offset ).toISOString() } )
        fixture.remote_prefs( { snooze: { 'th-ask': soon( 2_000 ), 'th-stuck': soon( 4_000 ) } } )
        await go( page, `/` )
        await page.waitForSelector( `[aria-label="Idle"] [data-thread="th-stuck"]` )
        // Offline: no SSE, no polling, no new snapshot. Only the device's wake timer can move them
        await page.setOfflineMode( true )
        const woke = thread => page.waitForSelector( `[aria-label="Needs you"] [data-thread="${ thread }"] [data-state="woke"]`, { timeout: 8_000 } )
        await woke( `th-ask` )
        await woke( `th-stuck` )
        await page.setOfflineMode( false )
        await page.close()
    } )

    await step( `usage and server share one card: pointing at a ring says its limits, Disk opens what fills it`, async () => {
        const page = await open_page( { width: 1400 } )
        await go( page, `/` )

        await ( await page.waitForSelector( `[data-usage-line]` ) ).hover()
        await page.waitForSelector( `[data-server-load-popover] [data-usage-rings]` )
        assert.equal( ( await page.$$( `[data-server-load-popover] [data-usage-rings] > button` ) ).length, 3 )
        const key = () => page.$eval( `[data-server-load-popover] [data-usage-key]`, el => el.textContent )
        const height = () => page.$eval( `[data-server-load-popover]`, el => el.offsetHeight )
        assert.match( await key(), /^Outer ring: week/ )
        const before = await height()
        await page.hover( `[data-usage-rings] > button[aria-label^="Claude work"]` )
        await page.waitForFunction( () => document.querySelector( `[data-usage-key]` ).textContent.startsWith( `Claude work` ) )
        assert.match( await key(), /^Claude work 5 hours 62%, resets in 1h \d+m · Week 41%, resets in \d+d/ )
        assert.equal( await height(), before, `the card moved under the pointer` )

        // Keyboard: Tab goes from the pill into the card, and the window replaces the card
        await page.keyboard.press( `Escape` )
        await page.mouse.move( 900, 400 )
        await page.waitForFunction( () => !document.querySelector( `[data-server-load-popover]` ) )
        await page.focus( `[data-usage-line]` )
        await page.keyboard.press( `Tab` )
        await page.waitForSelector( `[data-server-load-popover]` )
        await page.keyboard.press( `Tab` )
        const focused = () => page.evaluate( () => document.activeElement.getAttribute( `aria-label` ) )
        assert.match( await focused(), /^Claude work/ )
        for( let tabs = 0; tabs < 6 && !/^Disk/.test( await focused() ); tabs++ ) await page.keyboard.press( `Tab` )
        assert.match( await focused(), /^Disk 51%/ )
        await page.keyboard.press( `Enter` )
        await page.waitForSelector( `dialog[open] [data-disk-block="docker"]` )
        assert.equal( await page.$( `[data-server-load-popover]` ), null )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )
        assert.equal( await page.$( `[data-server-load-popover]` ), null )
        await page.close()
    } )

    await step( `a week about to reset with much left: hourglass on its ring, a bar on the board, New thread on that subscription`, async () => {
        const { usage, fleet } = fixture.state
        const hours = count => new Date( Date.now() + count * 3_600_000 + 60_000 ).toISOString()
        fixture.state.usage = { ...usage, agents: usage.agents.map( entry => entry.account !== `personal` ? entry : { ...entry, limits: entry.limits.map( limit => limit.name === `seven_day` ? { ...limit, resets_at: hours( 9 ) } : limit ) } ) }

        const page = await open_page( { width: 1400 } )
        await go( page, `/` )
        const bar = await page.waitForSelector( `[data-reset-bar]` )
        assert.match( await bar.evaluate( el => el.textContent ), /^Claude personal resets in 9h with 77% of its week left/ )
        // The bar has a row of its own: the columns start under it
        assert.ok( await page.evaluate( () => document.querySelector( `[data-columns]` ).getBoundingClientRect().top >= document.querySelector( `[data-reset-bar]` ).getBoundingClientRect().bottom ) )

        await page.hover( `[data-usage-line]` )
        await page.waitForSelector( `[data-server-load-popover] [data-soon]` )
        assert.deepEqual( await page.$$eval( `[data-server-load-popover] [data-soon]`, all => all.map( el => el.textContent ) ), [ `resets in 9h` ] )
        await page.keyboard.press( `Escape` )
        await page.mouse.move( 900, 400 )

        await ( await page.waitForSelector( `[data-reset-bar] [aria-label="Start a thread"]` ) ).click()
        await page.waitForSelector( `dialog[open] [data-use-up]` )
        assert.match( await page.$eval( `[data-use-up]`, el => el.textContent ), /^Runs on Claude personal: 77% of its week left, resets in 9h/ )
        await page.focus( `#first-message` )
        await page.keyboard.type( `Use it up` )
        const before = fixture.requests.length
        await page.keyboard.down( `Control` )
        await page.keyboard.press( `Enter` )
        await page.keyboard.up( `Control` )
        await wait_until( () => fixture.requests.slice( before ).some( ( { body } ) => body?.kind === `launch` && body.account === `personal` && body.agent === `claude` ), `launches on the subscription about to reset` )

        // Closed stays closed, also after a reload
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )
        await go( page, `/` )
        await ( await page.waitForSelector( `[data-reset-bar] [aria-label="Close until the next reset"]` ) ).click()
        await page.waitForFunction( () => !document.querySelector( `[data-reset-bar]` ) )
        await page.reload()
        await page.waitForSelector( `[data-columns]` )
        assert.equal( await page.$( `[data-reset-bar]` ), null )
        await page.close()
        Object.assign( fixture.state, { usage, fleet } )
    } )

    await step( `disk window: blocks by size, zoom in and back, what prune clears; an old map is measured again and follows along`, async () => {
        const asked = () => fixture.requests.filter( ( { body } ) => body?.kind === `measure_disk` ).length
        const calm = fixture.state.system
        const full = { ...calm, disk: { ...calm.disk, percent: 84 } }
        const seeded = fixture.state.disk_map
        fixture.set_system( full )
        const page = await open_page( { width: 1400 } )
        await go( page, `/` )

        // The pill warns about the disk: a click goes straight there
        await page.waitForFunction( () => document.querySelector( `[data-server-load]` )?.textContent.trim() === `Disk 84%` )
        await page.click( `[data-server-load]` )
        await page.waitForSelector( `dialog[open] [data-disk-block="docker"]` )
        const text = () => page.$eval( `dialog[open]`, el => el.innerText )
        assert.match( await text(), /402 GB used[^]*78 GB free of 480 GB[^]*Measured 4m ago[^]*Up to 101 GB can go/ )
        assert.equal( asked(), 0, `a fresh map was measured again` )

        // Blocks fill the map: none overlap, none stick out, areas follow the sizes
        const fits = () => page.$$eval( `[data-disk-map] > *`, blocks => {
            const map = blocks[ 0 ].parentElement.getBoundingClientRect()
            const boxes = blocks.map( block => block.getBoundingClientRect() )
            const outside = boxes.filter( box => box.left < map.left - 1 || box.right > map.right + 1 || box.top < map.top - 1 || box.bottom > map.bottom + 1 ).length
            const overlaps = boxes.filter( ( one, index ) => boxes.slice( index + 1 ).some( two => one.left < two.right - 1 && two.left < one.right - 1 && one.top < two.bottom - 1 && two.top < one.bottom - 1 ) ).length
            return { outside, overlaps, count: boxes.length }
        } )
        assert.deepEqual( await fits(), { outside: 0, overlaps: 0, count: 7 } )
        // A name stands above what is in its block, never across it
        const covered = await page.$$eval( `[data-disk-label] + span`, inners => inners.filter( inner => inner.previousElementSibling.getBoundingClientRect().bottom > inner.getBoundingClientRect().top + 1 ).length )
        assert.equal( covered, 0, `block names lie over their folders` )
        assert.equal( await page.$eval( `[data-disk-small]`, el => el.textContent ), `Babysit data 9 GBNot measured 9 GB` )

        // Two levels in, then back up by the trail; small ones have their names there
        await page.click( `[data-disk-block="clones"]` )
        await page.waitForSelector( `[data-disk-block="~/.babysit/clones/copy-1"]` )
        assert.match( await text(), /Thread copies\s*96 GB[^]*copy-table-buttons\s*14 GB/ )
        await page.click( `[data-disk-block="~/.babysit/clones/copy-1"]` )
        await page.waitForSelector( `[data-disk-block="~/.babysit/clones/copy-1/node_modules"]` )
        assert.deepEqual( await fits(), { outside: 0, overlaps: 0, count: 2 } )
        await page.click( `nav[aria-label="Folder"] button:nth-of-type(1)` )
        await page.waitForSelector( `[data-disk-block="docker"]` )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )

        // Over an hour old: opening it measures, the old map stays, the new one lands by itself
        fixture.state.disk_map = { ...seeded, measured_at: new Date( Date.now() - 2 * 3_600_000 ).toISOString() }
        await page.click( `[data-server-load]` )
        await page.waitForFunction( () => document.querySelector( `dialog[open]` )?.innerText.includes( `Measuring…` ) )
        assert.equal( asked(), 1 )
        assert.ok( await page.$( `[data-disk-block="docker"]` ) )
        // The host takes the request a moment after it is sent
        for( let tries = 0; !fixture.state.disk_map.measuring && tries < 40; tries++ ) await new Promise( resolve => setTimeout( resolve, 50 ) )
        assert.ok( fixture.state.disk_map.measuring )
        const [ disk ] = seeded.disks
        fixture.state.disk_map = { ...seeded, measured_at: new Date().toISOString(), disks: [ { ...disk, used_bytes: 300 * 1024 ** 3 } ] }
        await page.waitForFunction( () => /300 GB used[^]*Measured (just now|\d+s ago)/.test( document.querySelector( `dialog[open]` ).innerText ), { timeout: 8_000 } )
        await page.close()

        // Phone: from Settings, and it fits the screen
        fixture.state.disk_map = seeded
        const phone = await open_page( { width: 390, height: 844 } )
        await go( phone, `/` )
        await phone.click( `[aria-label^="Settings"]` )
        await phone.waitForSelector( `dialog#settings[open]` )
        await ( await phone.waitForSelector( `dialog#settings ::-p-text(System)` ) ).click()
        await ( await phone.waitForSelector( `dialog#settings [data-host-rings] > button[aria-label^="Disk"]` ) ).click()
        await phone.waitForSelector( `[data-disk-map]` )
        const sideways = await phone.$eval( `[data-disk-map]`, el => el.closest( `dialog` ).scrollWidth - el.closest( `dialog` ).clientWidth )
        assert.ok( sideways <= 0, `the disk window scrolls sideways` )
        await phone.close()
        fixture.set_system( calm )
    } )

    await step( `sidebar server load: quiet OK pill when calm, hover popover details, live hot pill, rail micro-bars, click to System`, async () => {
        const page = await open_page( { width: 1400 } )
        await go( page, `/` )

        // Calm default: quiet single-line OK pill in sidebar footer
        await page.waitForSelector( `[data-server-load]` )
        assert.equal( await page.$eval( `[data-server-load]`, el => el.textContent.trim() ), `OK` )
        assert.equal( await page.$eval( `[data-server-load]`, el => el.dataset.level ), `calm` )

        // Hover reveals upward popover with whole-host CPU, RAM, Swap, Disk and heavy threads
        await page.hover( `[data-server-load]` )
        await page.waitForSelector( `[data-server-load-popover]` )
        const pop_text = await page.$eval( `[data-server-load-popover]`, el => el.textContent )
        assert.ok( pop_text.includes( `chonki` ) && pop_text.includes( `Swap` ) && pop_text.includes( `Disk` ) && pop_text.includes( `42%` ) && pop_text.includes( `62%` ), `popover details: ${ pop_text }` )
        // Fits without scrolling either way: the hover bridge outside the card must not add scroll room
        const overflow = await page.$$eval( `[data-server-load-popover], [data-server-load-popover] *`, nodes => nodes
            .filter( node => /auto|scroll/.test( getComputedStyle( node ).overflowX + getComputedStyle( node ).overflowY ) )
            .filter( node => node.scrollHeight > node.clientHeight || node.scrollWidth > node.clientWidth ).length )
        assert.equal( overflow, 0, `server load card scrolls` )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `[data-server-load-popover]` ) )

        // Collapsed rail stays clean while calm (auto-hide)
        await page.click( `[aria-label="Collapse sidebar"]` )
        await page.waitForSelector( `[data-rail]` )
        assert.equal( await page.$( `[data-server-load-rail]` ), null )

        // Server heats up over SSE: rail shows 3 vertical micro-bars, expanded sidebar shows CPU 94%
        fixture.set_system( {
            cpu: { percent: 94, cores: 16, load_avg: [ 11.2, 9.4, 7.1 ] },
            memory: { used_bytes: Math.round( 58.2 * 1024 ** 3 ), total_bytes: 64 * 1024 ** 3, percent: 91 },
            swap: { used_bytes: Math.round( 5.1 * 1024 ** 3 ), total_bytes: 8 * 1024 ** 3, percent: 64 },
            disk: { path: `~/.babysit/clones`, used_bytes: 427e9, total_bytes: 480e9, free_bytes: 53e9, percent: 89, clones_bytes: 94e9, build_cache_bytes: 138e9 },
        } )
        await page.waitForSelector( `[data-server-load-rail][data-level="critical"]` )

        // Expand sidebar again: pill names the hottest metric, popover link opens Settings → System
        // (the handle rides the sidebar's edge: a click while it still slides misses it)
        await page.waitForFunction( () => document.querySelector( `[data-sidebar]` ).parentElement.getAnimations().length === 0 )
        await page.click( `[aria-label="Expand sidebar"]` )
        await page.waitForFunction( () => document.querySelector( `[data-server-load]` )?.textContent.trim() === `CPU 94%` )
        assert.equal( await page.$eval( `[data-server-load]`, el => el.dataset.level ), `critical` )
        await page.waitForFunction( () => document.querySelector( `[data-sidebar]` ).parentElement.getAnimations().length === 0 )
        await page.hover( `[data-server-load]` )
        await page.waitForSelector( `[data-server-load-popover]` )
        await page.click( `[data-server-load]` )
        await page.waitForSelector( `dialog#settings[open]` )
        const sys_text = await page.$eval( `dialog#settings`, el => el.textContent )
        assert.ok( sys_text.includes( `Host · chonki` ) && sys_text.includes( `94%` ) && sys_text.includes( `Disk` ) && sys_text.includes( `Swap` ) && sys_text.includes( `64%` ), `Settings → System shows whole-host stats: ${ sys_text }` )
        // A ring says the rest once tapped
        await page.click( `[data-host-rings] > button[aria-label^="CPU"]` )
        assert.match( await page.$eval( `[data-host-facts]`, el => el.textContent ), /^CPU Load .*Heaviest threads: / )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog#settings[open]` ) )
        // Closing Settings returns focus to the pill without spontaneously reopening the popover
        assert.equal( await page.$( `[data-server-load-popover]` ), null )

        // Phone top bar shows the quiet alert dot and accessible description when loaded
        await page.setViewport( { width: 390, height: 844 } )
        await page.waitForSelector( `[data-phone-load-dot]` )
        assert.ok( ( await page.$eval( `#phone-load-status`, el => el.textContent ) ).includes( `CPU 94%` ) )

        // Older host without /api/system: indicator disappears cleanly
        fixture.set_system( null )
        await page.waitForFunction( () => !document.querySelector( `[data-phone-load-dot]` ) )
        await page.close()
    } )

    await step( `new thread: the picked repo says how its main compares to the remote, and ⟳ pulls it`, async () => {
        // Steps before this one leave an older dispatcher's features behind
        fixture.reset()
        const page = await open_page()
        const { key } = fixture.state.fleet.repos.find( ( { name } ) => name === `babysit` )
        const says = text => page.waitForFunction( wanted => document.querySelector( `[data-remote-status] [role="status"]` )?.textContent.includes( wanted ), {}, text )
        const syncs = () => fixture.requests.filter( ( { body } ) => body?.kind === `repo_sync` ).map( ( { body } ) => Boolean( body.pull ) )
        const refresh = `[aria-label="Pull from the remote"]`

        // Looking never pulls; the button does
        fixture.state.remotes[ key ] = { remote: true, branch: `main`, on: `main`, ahead: 0, behind: 12 }
        await go( page, `/` )
        const before = syncs().length
        await page.click( `[aria-label="New thread in babysit"]` )
        await says( `main is 12 commits behind` )
        await page.click( refresh )
        await says( `main is up to date` )
        assert.deepEqual( syncs().slice( before ), [ false, true ] )

        // Refused: still behind, with the reason
        fixture.state.remotes[ key ] = { remote: true, branch: `main`, on: `main`, ahead: 2, behind: 3, problem: `merge it by hand` }
        await page.click( refresh )
        await says( `main is 3 commits behind, 2 ahead. Not pulled: merge it by hand` )
        fixture.state.remotes[ key ] = `Permission denied (publickey)`
        await page.click( refresh )
        await says( `Pull failed: Permission denied (publickey)` )

        // No repo picked: nothing to say
        await page.click( `[aria-label="Clear repo"]` )
        await page.waitForFunction( () => !document.querySelector( `[data-remote-status]` ) )
        fixture.reset()
        await page.close()
    } )

    await step( `settings: Update runs the host's update and shows its steps, failures included`, async () => {
        fixture.reset()
        const page = await open_page()
        const panel = `#settings [data-host-update]`
        const says = text => page.waitForFunction( ( where, wanted ) => document.querySelector( `${ where } [role="status"]` )?.textContent.includes( wanted ), {}, panel, text )
        const steps = () => page.$$eval( `${ panel } li`, rows => rows.map( row => [ row.dataset.state, row.textContent ] ) )
        const move = change => fixture.set_fleet( { update: { ...fixture.state.fleet.update, ...change } } )

        await go( page, `/` )
        await page.click( `[aria-label="Settings"]` )
        await click_text( page, `#settings nav button`, `System` )
        await says( `Docker image, this web app` )

        // One press, one request; no second one while it runs
        await page.click( `${ panel } button` )
        await says( `Updating Babysit (1 of 5)` )
        assert.equal( fixture.requests.filter( ( { body } ) => body?.kind === `update` ).length, 1 )
        assert.equal( await page.$eval( `${ panel } button`, button => button.disabled ), true )
        assert.equal( ( await steps() ).length, 5 )

        // The web app itself restarts halfway: a fresh page picks up where the host is
        const ran = fixture.state.fleet.update.steps.map( step => ( { ...step, state: `done` } ) )
        move( { steps: ran.map( step => step.id === `clis` ? { ...step, state: `running` } : step ) } )
        await page.reload()
        await page.waitForSelector( `[aria-label="Settings"]` )
        await page.click( `[aria-label="Settings"]` )
        await click_text( page, `#settings nav button`, `System` )
        await says( `Updating Agent CLIs (5 of 5)` )

        // Over: only what failed stays, with the reason
        move( { state: `done`, finished_at: Date.now(), steps: ran.map( step => step.id === `agents_repo` ? { ...step, state: `failed`, detail: `git pull failed: Permission denied (publickey)` } : step ) } )
        await says( `Updated just now, but 1 of 5 steps failed` )
        assert.deepEqual( await steps(), [ [ `failed`, `~/.agentsgit pull failed: Permission denied (publickey)` ] ] )

        // One that never starts says so, and can be pressed again
        fixture.state.update_error = `The update did not start`
        await page.click( `${ panel } button` )
        await page.waitForFunction( () => document.body.textContent.includes( `Update: The update did not start` ) )
        await page.waitForFunction( where => !document.querySelector( `${ where } button` ).disabled, {}, panel )

        // An older dispatcher has no such button
        fixture.set_fleet( { host_kinds: fixture.state.fleet.host_kinds.filter( kind => kind !== `update` ) } )
        await page.waitForFunction( where => !document.querySelector( where ), {}, panel )
        fixture.reset()
        await page.close()
    } )

    await step( `launch queue: ▾ queues instead of launching, rows wait, start, edit and leave`, async () => {
        const page = await open_page()
        const open_sheet = async () => {
            await go( page, `/` )
            await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )
            await page.click( `[aria-label="New thread in babysit"]` )
            await page.waitForSelector( `#first-message` )
            await animations_done( page )
        }
        const pick = async item => {
            await page.click( `[aria-label="Launch options"]` )
            await click_menu( page, `[role="menu"] [data-item="${ item }"]` )
        }
        const main_button = () => page.$eval( `dialog[open] button[type="submit"]`, button => button.textContent.trim() )
        const queued_post = async match => ( await posted( request => request.body?.kind === `queue_launch` && match( request.body ) ) ).body
        const queued = title => page.waitForFunction( wanted => [ ...document.querySelectorAll( `[data-sidebar] [data-queued]` ) ].find( row => row.textContent.includes( wanted ) ), {}, title )

        // One press for "all threads are closed": the repo's own, and the button says what it does
        await open_sheet()
        assert.equal( await main_button(), `Launch` )
        await page.type( `#first-message`, `Write the release notes` )
        await page.click( `[aria-label="Launch options"]` )
        // Says closed, not running: an idle thread still holds the queue
        assert.match( await text_of( page, `[role="menu"] [data-item="all"]` ), /When all threads are closed/ )
        await click_menu( page, `[role="menu"] [data-item="all"]` )
        assert.equal( await main_button(), `Queue` )
        // One pill: ▾ sits against the button, on the same line
        const [ main, arrow ] = await page.$$eval( `dialog[open] button[type="submit"], [aria-label="Launch options"]`, buttons => buttons.map( button => button.getBoundingClientRect().toJSON() ) )
        assert.ok( Math.abs( main.top - arrow.top ) < 1 && Math.abs( main.right - arrow.left ) < 2 && Math.abs( main.height - arrow.height ) < 1, `split button: ${ JSON.stringify( { main, arrow } ) }` )
        // Its panel: this repo's threads only, the queue's default ticked
        await page.click( `[aria-label="Launch options"]` )
        const panel = `[role="dialog"][aria-label="After threads close"]`
        await page.waitForSelector( panel )
        assert.match( await text_of( page, `${ panel } [aria-checked="true"]` ), /All threads in babysit/ )
        const here = await page.$$eval( `${ panel } li`, rows => rows.length )
        await page.click( `${ panel } input[role="switch"]` )
        await page.waitForFunction( ( css, before ) => document.querySelectorAll( css ).length > before, {}, `${ panel } li`, here )
        await page.click( `${ panel } input[role="switch"]` )
        // Escape closes the panel, never the sheet with the message in it
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( css => !document.querySelector( css ), {}, panel )
        assert.ok( await page.$( `#first-message` ) )
        await page.focus( `#first-message` )
        await page.keyboard.down( COMMAND )
        await page.keyboard.press( `Enter` )
        await page.keyboard.up( COMMAND )
        const first = await queued_post( () => true )
        assert.deepEqual( first.when, { kind: `all_closed`, scope: `repo` } )
        assert.equal( first.launch.message, `Write the release notes` )
        assert.equal( host_posts( `launch` ).length, 0 )
        await queued( `Write the release notes` )
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )
        // On the board it rests in Idle, dashed, and a full column keeps its heading
        assert.ok( await page.$$eval( `main section > h2`, headings => headings.every( heading => heading.getBoundingClientRect().height > 24 ) ) )
        await page.waitForSelector( `[aria-label="Idle"] [data-queued]` )

        // A queued thread can be waited for, and shows as queued
        await open_sheet()
        await page.type( `#first-message`, `Then tweet about it` )
        await pick( `threads` )
        await page.waitForSelector( panel )
        await click_text( page, `${ panel } li button`, `Write the release notes` )
        assert.match( await page.$eval( `${ panel } li [aria-checked="true"]`, row => row.textContent ), /Queued/ )
        await page.click( `dialog[open] button[type="submit"]` )
        const second = await queued_post( body => body.launch.message === `Then tweet about it` )
        assert.deepEqual( second.when, { kind: `threads`, entry_ids: [ fixture.state.launch_queue[ 0 ].id ] } )
        await queued( `After Write the release notes` )

        // Pull requests: picked ones, from the host's answer
        await open_sheet()
        await page.type( `#first-message`, `Merge follow-up` )
        await pick( `pulls` )
        await click_text( page, `[aria-label="Pull requests to wait for"] button`, `#94` )
        await page.click( `dialog[open] button[type="submit"]` )
        assert.deepEqual( ( await queued_post( body => body.launch.message === `Merge follow-up` ) ).when, { kind: `pulls`, numbers: [ 94 ] } )
        await queued( `After #94` )

        // A time: nothing to send until it reads as one; Enter in the field queues
        await open_sheet()
        await page.type( `#first-message`, `Nightly check` )
        await pick( `at` )
        await page.waitForSelector( `#launch-when` )
        assert.ok( await page.$eval( `dialog[open] button[type="submit"]`, button => button.disabled ) )
        await page.type( `#launch-when`, `2h` )
        await page.waitForFunction( () => !document.querySelector( `dialog[open] button[type="submit"]` ).disabled )
        // Closed and opened again, the panel still shows the time it will use
        await page.keyboard.press( `Escape` )
        await page.click( `[aria-label="Launch options"]` )
        await page.waitForFunction( () => document.querySelector( `#launch-when` )?.value === `2h` )
        await page.focus( `#launch-when` )
        await page.keyboard.press( `Enter` )
        const timed = await queued_post( body => body.launch.message === `Nightly check` )
        assert.ok( Math.abs( Date.parse( timed.when.at ) - Date.now() - 7_200_000 ) < 60_000 )

        // Edit: the sheet comes back as it was, and saves in place
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )
        await ( await queued( `Merge follow-up` ) ).asElement().$( `button` ).then( button => button.click() )
        await page.waitForSelector( `#first-message` )
        assert.equal( await page.$eval( `#first-message`, box => box.value ), `Merge follow-up` )
        assert.equal( await main_button(), `Save` )
        await animations_done( page )
        await page.type( `#first-message`, ` now` )
        await page.click( `dialog[open] button[type="submit"]` )
        const edited = await queued_post( body => body.replaces )
        assert.deepEqual( edited.when, { kind: `pulls`, numbers: [ 94 ] } )
        assert.equal( edited.rev, 1 )
        assert.deepEqual( edited.launch, { ...edited.launch, repo_key: `babysit`, mode: `regular`, yolo: true, clone: true } )
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )
        await wait_until( () => fixture.state.launch_queue.length === 4, `an edit adds nothing` )

        // Launch now, and Remove (which asks)
        const act = async ( title, item ) => {
            await ( await queued( title ) ).asElement().$( `[aria-haspopup="menu"]` ).then( button => button.click() )
            await click_menu( page, `[role="menu"] [data-item="${ item }"]` )
        }
        await act( `Nightly check`, `run` )
        await wait_until( () => fixture.state.sessions.some( session => session.first_message === `Nightly check` ), `it launched` )
        await act( `now`, `remove` )
        await click_text( page, `dialog[open] button`, `Remove` )
        await wait_until( () => fixture.state.launch_queue.length === 2, `it left the queue` )

        // The last thread of the repo closes: the first in line starts, the second waits for it
        const others = fixture.state.sessions.filter( session => session.repo_key === `babysit` && !session.modifiers.includes( `loop` ) )
        for( const session of others ) await page.evaluate( body => fetch( `/api/host`, { method: `POST`, headers: { 'Content-Type': `application/json` }, body: JSON.stringify( body ) } ), { protocol: 1, kind: `close`, babysit_id: session.babysit_id, epoch: session.epoch } )
        await wait_until( () => fixture.state.sessions.some( session => session.first_message === `Write the release notes` ), `the queue moved` )
        await wait_until( () => fixture.state.launch_queue.length === 1 && fixture.state.launch_queue[ 0 ].when.thread_ids?.length === 1, `the next one waits for the thread it became` )
        await page.close()
    } )

    await step( `launch queue: a failed one needs you; phone fits; older hosts keep the plain button`, async () => {
        fixture.state.launch_queue = [ { id: `q-failed`, owner: `admin`, state: `failed`, when: { kind: `all_closed`, scope: `repo` }, launch: { repo_key: `babysit`, message: `Rebuild the image, then check that every agent still starts from it` }, agents: [ { agent: `claude` } ], repo: { key: `babysit`, name: `babysit`, path: `/home/me/babysit` }, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), error: `No image` } ]
        const phone = await open_page( { width: 390, height: 844, mobile: true } )
        await phone.waitForFunction( () => document.title === `(8) Babysit` )
        await phone.waitForSelector( `[aria-label="Needs you"] [data-queued="q-failed"][data-state="failed"]` )
        assert.match( await text_of( phone, `[data-queued="q-failed"]` ), /No image/ )
        assert.ok( await phone.$eval( `main [data-queued="q-failed"] strong`, title => title.scrollWidth <= title.clientWidth + 1 && title.clientHeight > 30 && title.clientWidth > 200 ), `its whole title shows, over the room beside its icon` )
        // The gap beside its icon is part of the button too
        assert.ok( await phone.$eval( `main [data-queued="q-failed"]`, card => {
            const { left, top, height } = card.getBoundingClientRect()
            return [ 30, 70 ].every( x => document.elementFromPoint( left + x, top + height / 2 )?.closest( `button[aria-label^="Edit queued"]` ) )
        } ), `the whole card opens the editor` )

        await phone.evaluate( () => document.querySelector( `[aria-label^="New"]` ).click() )
        await phone.waitForSelector( `[aria-label="Launch options"]` )
        await animations_done( phone )
        await phone.click( `[aria-label="Launch options"]` )
        const box = await phone.waitForSelector( `[role="menu"][aria-label="Launch options"]` ).then( menu => menu.boundingBox() )
        assert.ok( box.x >= 0 && box.x + box.width <= 390 && box.y >= 0, `the menu stays on screen: ${ JSON.stringify( box ) }` )
        await phone.close()

        fixture.set_fleet( { host_features: fixture.state.fleet.host_features.filter( feature => feature !== `launch_queue` ) } )
        const old = await open_page()
        await old.click( `[aria-label="New thread in babysit"]` )
        await old.waitForSelector( `dialog[open] button[type="submit"]` )
        assert.equal( await old.$( `[aria-label="Launch options"]` ), null )
        await old.close()
    } )

    await step( `usage: an open page follows the host's count and prices without a tap`, async () => {
        const count = ( tokens, dollars ) => {
            const hour = Math.floor( Date.now() / 3_600_000 )
            fixture.state.usage_stats = { ...fixture.state.usage_stats, generated_at: new Date().toISOString(), rows: [ [ hour, 0, 0, 0, tokens, dollars ] ] }
        }
        count( 1_000, 4.2 )
        // The page's five minutes pass in half a second
        const page = await open_page( { init: () => {
            const { setInterval: real } = window
            window.setInterval = ( run, ms, ...rest ) => real( run, ms === 300_000 ? 500 : ms, ...rest )
        } } )
        await go( page, `/usage` )
        await page.waitForFunction( () => document.querySelector( `main` ).innerText.includes( `$4.20` ) )
        count( 2_000, 8.4 )
        await page.waitForFunction( () => document.querySelector( `main` ).innerText.includes( `$8.40` ), { timeout: 5_000 } )
        await page.close()

        // Coming back to the tab counts too, long before the timer
        const back = await open_page()
        await go( back, `/usage` )
        await back.waitForFunction( () => document.querySelector( `main` ).innerText.includes( `$8.40` ) )
        count( 3_000, 12.6 )
        await back.evaluate( () => document.dispatchEvent( new Event( `visibilitychange` ) ) )
        await back.waitForFunction( () => document.querySelector( `main` ).innerText.includes( `$12.60` ), { timeout: 5_000 } )
        await back.close()
    } )

    await step( `usage: refresh has the host count again at current prices; thousands keep a decimal`, async () => {
        const hour = Math.floor( Date.now() / 3_600_000 )
        const page = await open_page()
        const costs = dollars => ( { rows: [ [ hour, 0, 0, 0, 1_000, dollars ] ] } )
        const says = text => page.waitForFunction( wanted => document.querySelector( `main` ).innerText.includes( wanted ), { timeout: 5_000 }, text )
        const asked = () => fixture.requests.filter( ( { body } ) => body?.kind === `count_usage` ).length
        const REFRESH = `[aria-label="Refresh usage"]`
        const idle = () => page.waitForSelector( `${ REFRESH }:not(:disabled)` )
        fixture.state.usage_stats = { ...fixture.state.usage_stats, ...costs( 13_000 ) }

        await go( page, `/usage` )
        await says( `$13.0K` )
        assert.equal( asked(), 0, `opening the page counts nothing` )

        // Only a new count knows this price
        fixture.state.usage_recount = costs( 13_500 )
        await page.click( REFRESH )
        await says( `Counting…` )
        await says( `$13.5K` )
        await idle()
        assert.equal( asked(), 1 )

        // A count that fails says so and keeps the numbers
        fixture.state.usage_error = `No python3`
        await page.click( REFRESH )
        await says( `Could not refresh usage: No python3` )
        await idle()
        await says( `$13.5K` )

        // An older host cannot count on request: the button reads what it has
        fixture.set_fleet( { host_kinds: fixture.state.fleet.host_kinds.filter( kind => kind !== `count_usage` ) } )
        fixture.state.usage_stats = { ...fixture.state.usage_stats, ...costs( 14_200 ) }
        await wait( 300 )
        await page.click( REFRESH )
        await says( `$14.2K` )
        assert.equal( asked(), 2 )
        fixture.reset()
        await page.close()
    } )

    await step( `slow line: sent messages, new threads and closes show before the server answers, and come back when refused`, async () => {

        const page = await open_page()
        page_ref.current = page
        // Every write waits until the test lets it through (or refuses it)
        const held = []
        const hold = request => request.method() === `POST` ? held.push( request ) : request.continue()
        const answer = async refuse => {
            const until = Date.now() + 5_000
            while( !held.length && Date.now() < until ) await wait( 20 )
            const request = held.shift()
            assert.ok( request, `no write to answer` )
            if( refuse ) await request.respond( { status: 400, contentType: `application/json`, body: JSON.stringify( { error: refuse } ) } )
            else await request.continue()
        }
        const COMPOSER = `textarea[aria-label="Message"]`
        const box = () => page.$eval( COMPOSER, field => field.value )
        const in_stream = text => page.waitForFunction( wanted => document.querySelector( `[data-transcript]` ).textContent.includes( wanted ), { timeout: 3_000 }, text )

        await go( page, `/t/th-done` )
        await page.waitForSelector( `[aria-label="Timeline"]` )
        await page.waitForSelector( COMPOSER )
        await wait( 500 )
        await page.setRequestInterception( true )
        page.on( `request`, hold )
        try {

            // The message is in the stream and out of the box while its request waits
            await page.type( COMPOSER, `Straight into the stream` )
            await click_text( page, `form button[type="submit"]`, `Send` )
            await in_stream( `Straight into the stream` )
            assert.equal( await box(), `` )
            // Refused: out of the stream and back in the box, ahead of what was typed since
            await page.type( COMPOSER, `And one more` )
            while( !held.some( request => request.url().endsWith( `/messages` ) ) ) await answer()
            await answer( `Refused for the test` )
            await page.waitForFunction( css => document.querySelector( css ).value === `Straight into the stream\n\nAnd one more`, { timeout: 3_000 }, COMPOSER )
            await page.waitForFunction( () => !document.querySelector( `[data-transcript]` ).textContent.includes( `Straight into the stream` ), { timeout: 3_000 } )

            // Sent for real, it stays through the server's own word for it
            await click_text( page, `form button[type="submit"]`, `Send` )
            await in_stream( `And one more` )
            while( !held.some( request => request.url().endsWith( `/messages` ) ) ) await answer()
            await answer()
            await posted( request => request.path.endsWith( `/messages` ) )
            await wait( 1_000 )
            await in_stream( `And one more` )

            // The next message needn't wait for the one before it, and never overtakes it
            const waiting = () => held.filter( request => request.url().endsWith( `/messages` ) )
            for( const text of [ `Quick one`, `Quick two` ] ) {
                await page.type( COMPOSER, text )
                await click_text( page, `form button[type="submit"]`, `Send` )
                await in_stream( text )
            }
            while( !waiting().length ) await answer()
            await wait( 300 )
            assert.deepEqual( waiting().map( request => JSON.parse( request.postData() ).text ), [ `Quick one` ] )
            const arrived = () => fixture.requests.map( request => request.body?.text ).filter( text => /^Quick/.test( text ) )
            while( arrived().length < 2 ) {
                if( held.length ) await answer()
                else await wait( 50 )
            }
            assert.deepEqual( arrived(), [ `Quick one`, `Quick two` ] )

            // Not lost with the page: it waits in the outbox until the server has it
            await page.type( COMPOSER, `Survives the page` )
            await click_text( page, `form button[type="submit"]`, `Send` )
            await in_stream( `Survives the page` )
            assert.match( await page.evaluate( () => localStorage.getItem( `babysit-outbox` ) ), /Survives the page/ )
            assert.equal( await page.$( `::-p-text(queued action)` ), null, `not called queued while it is simply on its way` )
            await page.evaluate( () => localStorage.setItem( `babysit-outbox`, JSON.stringify( [ ...JSON.parse( localStorage.getItem( `babysit-outbox` ) ), { path: `/api/host`, body: { request_id: `other-tab` }, label: `From another tab` } ] ) ) )
            while( !held.some( request => request.url().endsWith( `/messages` ) ) ) await answer()
            held.splice( 0 ).forEach( request => request.continue() )
            await page.waitForFunction( () => !/Survives/.test( localStorage.getItem( `babysit-outbox` ) ), { timeout: 5_000 } )
            // What another tab parked there meanwhile is still there
            assert.match( await page.evaluate( () => localStorage.getItem( `babysit-outbox` ) ), /From another tab/ )
            await page.evaluate( () => localStorage.setItem( `babysit-outbox`, `[]` ) )

            // Launch: the sheet is gone and the row there; a refusal brings the sheet back as it was
            held.splice( 0 ).forEach( request => request.continue() )
            await go( page, `/` )
            await page.keyboard.press( `Escape` )
            await page.evaluate( () => document.activeElement?.blur() )
            await page.keyboard.press( `c` )
            await page.waitForSelector( `dialog[open] #first-message` )
            await page.type( `#first-message`, `Start without waiting` )
            await page.keyboard.down( `Meta` )
            await page.keyboard.press( `KeyS` )
            await page.keyboard.up( `Meta` )
            await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) && document.body.innerText.includes( `Start without waiting` ), { timeout: 3_000 } )
            // Another one can be started meanwhile
            await page.keyboard.press( `c` )
            await page.waitForFunction( () => [ ...document.querySelectorAll( `dialog[open] #first-message` ) ].some( field => !field.value ), { timeout: 3_000 } )
            await page.click( `dialog[open] [aria-label="Close"]` )
            await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )
            while( !held.some( request => /"launch"/.test( request.postData() ) ) ) await answer()
            held.splice( 0, held.findIndex( request => /"launch"/.test( request.postData() ) ) ).forEach( request => request.continue() )
            await answer( `No room for the test` )
            await page.waitForSelector( `dialog[open] #first-message`, { timeout: 3_000 } )
            assert.equal( await page.$eval( `#first-message`, field => field.value ), `Start without waiting` )
            await page.click( `dialog[open] [aria-label="Close"]` )

            // Close: its row fades at once, and is back to normal when the host won't
            held.splice( 0 ).forEach( request => request.continue() )
            const closing = `[data-thread="th-done"][data-leaving]`
            await go( page, `/t/th-done` )
            await page.click( `header [aria-label="Close"]` )
            await page.waitForSelector( `dialog[open] [data-confirm]` )
            await page.click( `dialog[open] [data-confirm]` )
            await page.waitForSelector( closing, { timeout: 3_000 } )
            while( !held.some( request => /"close"/.test( request.postData() ) ) ) await answer()
            held.splice( 0, held.findIndex( request => /"close"/.test( request.postData() ) ) ).forEach( request => request.continue() )
            await answer( `Kept for the test` )
            await page.waitForFunction( css => !document.querySelector( css ), { timeout: 3_000 }, closing )

        } finally {
            page.off( `request`, hold )
            held.forEach( request => request.continue().catch( () => {} ) )
            await page.setRequestInterception( false )
            await page.close()
        }

    } )

    await step( `a repo has one color on the board, in the list and on its threads; pointing at one fades the others`, async () => {

        fixture.reset()
        const page = await open_page( { width: 1440, height: 900 } )
        page_ref.current = page
        await go( page, `/` )
        await page.waitForSelector( `[data-columns] [data-group]` )

        // One hue per repo, wherever it shows, and no two repos with the same
        const marked = await page.$$eval( `[data-repo-name]`, nodes => nodes.map( node => [ node.dataset.repoName, node.style.getPropertyValue( `--hue` ), Boolean( node.closest( `[data-columns]` ) ) ] ) )
        const hues = new Map( marked.map( ( [ repo, hue ] ) => [ repo, hue ] ) )
        assert.ok( marked.every( ( [ repo, hue ] ) => hue && hues.get( repo ) === hue ), JSON.stringify( marked ) )
        assert.equal( new Set( hues.values() ).size, hues.size )
        assert.ok( marked.some( ( [ , , board ] ) => board ) && marked.some( ( [ , , board ] ) => !board ), `board and list` )
        // A group is one thing: its agents carry no edge of their own
        assert.equal( await page.$$eval( `[data-group] [data-repo-name]`, found => found.length ), 0 )

        // The card: an edge, and a tint of the same color; two repos differ
        const look = id => page.$eval( `[data-columns] [data-thread="${ id }"]`, card => [ getComputedStyle( card, `::after` ).backgroundImage, getComputedStyle( card ).backgroundColor ] )
        const [ own, other ] = [ await look( `th-run` ), await look( `th-stuck` ) ]
        assert.match( own[ 0 ], /linear-gradient/ )
        assert.ok( own[ 0 ] !== other[ 0 ] && own[ 1 ] !== other[ 1 ], JSON.stringify( { own, other } ) )

        // Pointing at a card: its repo stays, on the board and in the list; the rest steps back
        const settled = ( repo, faded ) => page.waitForFunction( ( repo, faded ) => [ ...document.querySelectorAll( `[data-repo-name]` ) ]
            .every( node => getComputedStyle( node ).opacity === ( faded && node.dataset.repoName !== repo ? `0.3` : `1` ) ), { timeout: 5_000 }, repo, faded )
        await settled( ``, false )
        await page.hover( `[data-columns] [data-thread="th-stuck"] a` )
        await settled( `couchcaster`, true )
        await page.hover( `[data-sidebar] [data-thread="th-run"] a` )
        await settled( `babysit`, true )
        await page.hover( `h1` )
        await settled( ``, false )

        // Its thread: the line on top and the folder's name
        await go( page, `/t/th-done` )
        await page.waitForSelector( `header [data-folder]` )
        const line = () => page.$eval( `header:has([data-folder])`, header => [ getComputedStyle( header ).borderTopColor, getComputedStyle( header.querySelector( `[data-folder]` ) ).color, header.parentNode.parentNode.style.getPropertyValue( `--hue` ) ] )
        const babysit = await line()
        assert.equal( babysit[ 2 ], hues.get( `babysit` ) )
        await go( page, `/t/th-stuck` )
        await page.waitForFunction( before => getComputedStyle( document.querySelector( `header:has([data-folder])` ) ).borderTopColor !== before, { timeout: 5_000 }, babysit[ 0 ] )
        await page.close()

        // A finger points at nothing: nothing fades on a phone
        const phone = await open_page( { width: 390, height: 780, mobile: true } )
        await go( phone, `/` )
        const box = await ( await phone.waitForSelector( `[data-columns] [data-thread="th-stuck"]` ) ).boundingBox()
        await phone.touchscreen.touchStart( box.x + 100, box.y + 10 )
        await wait( 200 )
        assert.equal( await phone.$( `[data-spotlight]` ), null )
        await phone.touchscreen.touchEnd()
        await phone.close()

    } )

    await step( `a launch that waited for the connection and is refused gives its words back`, async () => {

        const page = await open_page()
        page_ref.current = page
        const refuse = request => request.method() === `POST` && /Waited offline/.test( request.postData() )
            ? request.respond( { status: 400, contentType: `application/json`, body: JSON.stringify( { error: `Repo is gone` } ) } )
            : request.continue()
        await page.evaluate( () => localStorage.setItem( `babysit-outbox`, JSON.stringify( [ { path: `/api/host`, body: { kind: `launch`, request_id: `r-waited`, agent: `claude`, repo_key: `gone`, message: `Waited offline for this` }, label: `Launch Claude` }, { path: `/api/host`, body: { kind: `fork`, request_id: `r-fork`, message: `Waited offline too` }, label: `Fork` } ] ) ) )
        await page.setRequestInterception( true )
        page.on( `request`, refuse )
        try {
            await page.reload( { waitUntil: `domcontentloaded` } )
            await page.waitForSelector( `dialog[open] #first-message`, { timeout: 5_000 } )
            assert.equal( await page.$eval( `#first-message`, field => field.value ), `Waited offline for this` )
            // A fork has no sheet to come back to by itself: the toast has its words
            await page.waitForSelector( `::-p-text(Waited offline too)`, { timeout: 3_000 } )
            await page.waitForFunction( () => localStorage.getItem( `babysit-outbox` ) === `[]`, { timeout: 3_000 } )
        } finally {
            page.off( `request`, refuse )
            await page.setRequestInterception( false )
            await page.close()
        }

    } )

    // Late: a rename replaces the name earlier steps look for
    await step( `desktop: ⋯ → Rename edits the name in the header, Enter saves it`, async () => {
        const tab = await open_page()
        await go( tab, `/t/th-run` )
        await click_menu( tab, `main header [aria-label="Thread actions"]` )
        await click_menu( tab, `[role="menu"] [data-group="Organise"]` )
        await click_menu( tab, `[role="menu"] [data-item="rename"]` )
        await tab.waitForFunction( () => document.activeElement?.getAttribute( `aria-label` ) === `Thread name` )
        await tab.$eval( `[aria-label="Thread name"]`, field => field.select() )
        await tab.keyboard.type( `A new name` )
        await tab.keyboard.press( `Enter` )
        await tab.waitForFunction( () => document.querySelector( `main header h1` )?.textContent === `A new name` )
        await tab.close()
    } )

    await step( `a thread opened by its address shows, on a slow phone too`, async () => {
        const page = await open_page()
        const device = await page.createCDPSession()
        for( const rate of [ 1, 1, 1, 1, 4, 4, 4, 4 ] ) {
            await device.send( `Emulation.setCPUThrottlingRate`, { rate } )
            await page.goto( `${ fixture.origin }/t/th-done`, { waitUntil: `domcontentloaded` } )
            await page.waitForSelector( `[data-transcript]`, { timeout: 8_000 } )
        }
        await page.close()
    } )

    assert.deepEqual( errors, [] )
    console.log( `app e2e: all passed` )

} finally {
    finished = true
    await browser.close()
    await fixture.close()
}
