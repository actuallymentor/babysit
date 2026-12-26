/**
 * Voice messages in a real browser with a fake microphone. Each scenario has its own
 * server and browser profile, and they run at the same time.
 * Run: `npm run build --prefix web && node web/test/voice.e2e.js` (SHOTS=<dir> keeps screenshots)
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import puppeteer from 'puppeteer-core'
import { start_fixture_server } from '../dev/fixture-server.js'

const chrome_path = process.env.CHROME_PATH || [ `/usr/bin/google-chrome`, `/usr/bin/chromium`, `/usr/local/bin/chromium` ].find( existsSync )
if( !chrome_path ) throw new Error( `Set CHROME_PATH to run the browser test` )

const browser = await puppeteer.launch( { executablePath: chrome_path, headless: true, args: [ `--no-sandbox`, `--use-fake-device-for-media-stream`, `--use-fake-ui-for-media-stream`, `--autoplay-policy=no-user-gesture-required` ] } )
const wait = ms => new Promise( done => setTimeout( done, ms ) )
const MIC = `button[aria-label="Record a voice message"]`
const COMMAND = process.platform === `darwin` ? `Meta` : `Control`

const wait_until = async ( check, label, timeout = 8_000 ) => {
    const deadline = Date.now() + timeout
    while( !await check() ) {
        if( Date.now() > deadline ) throw new Error( `Timed out: ${ label }` )
        await wait( 50 )
    }
}
const shot = ( page, name ) => process.env.SHOTS && page.screenshot( { path: join( process.env.SHOTS, `${ name }.png` ) } )
const press = async ( page, label, scope = `body` ) => {
    const handle = await page.waitForFunction( ( scope, label ) => [ ...document.querySelectorAll( `${ scope } button` ) ].find( button => button.textContent.trim() === label && !button.disabled ), {}, scope, label )
    await handle.click()
}
const click = async ( page, selector ) => ( await page.waitForSelector( selector ) ).click()
const record = async ( page, ms = 1_800 ) => {
    await click( page, `${ MIC }:not([disabled])` )
    await page.waitForSelector( `[data-recording] canvas` )
    await wait( ms )
}
const has_text = ( page, text ) => page.waitForFunction( text => document.body.innerText.includes( text ), {}, text )

// What this browser still keeps
const stored = page => page.evaluate( () => new Promise( done => {
    indexedDB.open( `babysit-voice`, 1 ).onsuccess = ( { target: { result: db } } ) => {
        const transaction = db.transaction( [ `clips`, `chunks` ] )
        const [ clips, chunks ] = [ `clips`, `chunks` ].map( name => transaction.objectStore( name ).getAll() )
        transaction.oncomplete = () => {
            db.close()
            done( { clips: clips.result.map( ( { state, seconds } ) => ( { state, seconds } ) ), chunks: chunks.result.length } )
        }
    }
} ) )
const forgotten = page => wait_until( async () => {
    const { clips, chunks } = await stored( page )
    return !clips.length && !chunks
}, `the browser forgets the clip`, 20_000 )

/** One scenario's world: server, browser profile, and what it posted. */
const make_world = async () => {
    const fixture = await start_fixture_server( { static_dir: resolve( import.meta.dirname, `../dist` ) } )
    const context = await browser.createBrowserContext()
    const errors = []
    const session = fixture.state.sessions.find( entry => entry.agent === `claude` && !entry.question && entry.capabilities.includes( `queue` ) )
    const open = async ( path = `/t/${ session.thread_id }`, { width = 1280, height = 820, mobile = false, dark = false } = {} ) => {
        const page = await context.newPage()
        page.setDefaultTimeout( 10_000 )
        // CI runs every scenario on a few slow cores
        page.setDefaultNavigationTimeout( 30_000 )
        page.on( `pageerror`, error => errors.push( error.message ) )
        await page.setViewport( { width, height, isMobile: mobile, hasTouch: mobile } )
        await page.emulateMediaFeatures( [ { name: `prefers-color-scheme`, value: dark ? `dark` : `light` } ] )
        await page.goto( `${ fixture.origin }${ path }`, { waitUntil: `domcontentloaded` } )
        await page.waitForSelector( `input[name="access-key"], textarea, [data-thread]` )
        if( await page.$( `input[name="access-key"]` ) ) {
            await page.type( `input[name="access-key"]`, `fixture` )
            await page.click( `button[type="submit"]` )
            await page.waitForSelector( `input[name="access-key"]`, { hidden: true } )
            if( path === `/` ) await page.waitForSelector( `[data-thread]` )
        }
        return page
    }
    const sent = () => fixture.requests.filter( request => request.path === `/api/host` && request.body?.kind === `voice` ).map( request => request.body )
    return { fixture, open, errors, sent }
}

const scenarios = {

    'sends in one tap, and plays it back from the server': async ( { open, sent } ) => {
        const page = await open()
        await record( page, 2_300 )
        await shot( page, `recording` )
        assert.ok( ( await stored( page ) ).chunks >= 2, `sound is saved while it records` )
        await press( page, `Send`, `[data-recording]` )
        await page.waitForSelector( `[data-voice="waiting"]` )
        await shot( page, `transcribing` )
        await has_text( page, `Make the login button blue` )
        assert.match( sent()[ 0 ].sends[ 0 ].item.text, /^\[Voice message v[0-9a-f]{16} 0:0[23]\]$/ )
        await forgotten( page )
        await shot( page, `sent` )
        await click( page, `button[aria-label="Play voice message"]` )
        await page.waitForSelector( `button[aria-label="Pause"]` )
        // Delete takes the sound, not the words
        await click( page, `button[aria-label="Delete recording"]` )
        await press( page, `Delete`, `dialog[open]` )
        await has_text( page, `Recording deleted` )
    },

    'stops into the box: listen, add words, send with the keyboard': async ( { open, sent } ) => {
        const page = await open()
        await record( page )
        await press( page, `Stop`, `[data-recording]` )
        await page.waitForSelector( `[data-voice-held]` )
        await page.type( `textarea`, `About the header:` )
        await click( page, `[data-voice-held] button[aria-label="Play voice message"]` )
        await page.waitForSelector( `[data-voice-held] button[aria-label="Pause"]` )
        await shot( page, `held` )
        await page.focus( `textarea` )
        await page.keyboard.down( COMMAND )
        await page.keyboard.press( `Enter` )
        await page.keyboard.up( COMMAND )
        await wait_until( () => sent().length, `typed text goes with the clip` )
        assert.match( sent()[ 0 ].sends[ 0 ].item.text, /^About the header:\n\n\[Voice message / )
        await page.waitForFunction( () => !document.querySelector( `textarea` ).value )
        await has_text( page, `Make the login button blue` )

        // Discard leaves nothing
        await forgotten( page )
        await record( page, 1_200 )
        await click( page, `button[aria-label="Discard recording"]` )
        await page.waitForSelector( `[data-recording]`, { hidden: true } )
        await forgotten( page )
    },

    'never lets a stale tab touch a clip that another one sent': async ( { open, sent, fixture } ) => {
        const page = await open()
        await record( page )
        await press( page, `Stop`, `[data-recording]` )
        await page.waitForSelector( `[data-voice-held]` )
        const stale = await open()
        await stale.waitForSelector( `[data-voice-held]` )

        await page.bringToFront()
        await page.setOfflineMode( true )
        await press( page, `Send` )
        await page.waitForSelector( `[data-voice="sending"]` )
        await stale.evaluate( () => document.querySelector( `[data-voice-held] button[aria-label="Remove voice message"]` ).click() )
        // Read directly: a background tab draws no frames, and waitForSelector counts on them
        await wait_until( () => stale.evaluate( () => !document.querySelector( `[data-voice-held]` ) ), `the stale tab lets go` )
        assert.equal( ( await stored( page ) ).clips[ 0 ].state, `sending` )

        await page.setOfflineMode( false )
        await wait_until( () => sent().length === 1, `sent`, 20_000 )
        await forgotten( page )
        assert.equal( fixture.requests.find( ( { body } ) => body?.kind === `voice` ).body.signed_in_as, `admin` )
    },

    'survives a page that dies mid-recording, then sends once back online': async ( { open, sent } ) => {
        const page = await open()
        await record( page, 3_300 )
        // Not a close: nothing in the page gets to run. A crashed page never answers either
        const client = await page.createCDPSession()
        const crashed = new Promise( done => page.once( `error`, done ) )
        client.send( `Page.crash` ).catch( () => {} )
        await crashed

        const after = await open()
        await after.waitForSelector( `[data-voice-held]` )
        await has_text( after, `Recovered` )
        const [ { state, seconds } ] = ( await stored( after ) ).clips
        assert.equal( state, `held` )
        assert.ok( seconds >= 2, `lost at most the last second: ${ seconds }` )
        await shot( after, `recovered` )

        await after.setOfflineMode( true )
        await press( after, `Send` )
        await after.waitForSelector( `[data-voice="sending"]` )
        await shot( after, `offline` )
        await wait( 500 )
        assert.equal( sent().length, 0 )

        // A second one, regretted while still offline
        await record( after )
        await press( after, `Send`, `[data-recording]` )
        await after.waitForFunction( () => document.querySelectorAll( `[data-voice="sending"]` ).length === 2 )
        await after.evaluate( () => [ ...[ ...document.querySelectorAll( `[data-voice="sending"]` ) ].at( -1 ).querySelectorAll( `button` ) ].find( button => button.textContent === `Cancel` ).click() )
        await after.waitForFunction( () => document.querySelectorAll( `[data-voice="sending"]` ).length === 1 )

        await after.setOfflineMode( false )
        await wait_until( () => sent().length === 1, `sent once back online`, 20_000 )
        await forgotten( after )
        assert.equal( sent().length, 1 )
    },

    'offers Retry when the server could not transcribe it': async ( { open, fixture } ) => {
        const page = await open()
        fixture.state.voice_answer = new Error( `The recording can't be read` )
        await record( page )
        await press( page, `Send`, `[data-recording]` )
        await page.waitForSelector( `[data-voice="failed"]` )
        await shot( page, `failed` )
        fixture.state.voice_answer = `Second try worked.`
        await press( page, `Retry` )
        await has_text( page, `Second try worked.` )

        // Leaving the thread mid-recording keeps what was said
        await forgotten( page )
        await record( page )
        await page.evaluate( () => {
            history.pushState( {}, ``, `/` )
            dispatchEvent( new PopStateEvent( `popstate` ) )
        } )
        await wait_until( async () => ( await stored( page ) ).clips[ 0 ]?.state === `held`, `kept when leaving` )
        const back = await open()
        await click( back, `button[aria-label="Remove voice message"]` )
        await forgotten( back )
    },

    'starts a thread by voice': async ( { open, fixture, sent } ) => {
        const page = await open( `/` )
        await page.keyboard.press( `c` )
        await page.waitForSelector( `dialog [role="option"][data-active="true"]` )
        await page.keyboard.press( `Enter` )
        await page.waitForFunction( () => document.activeElement?.id === `first-message` )
        await click( page, `dialog ${ MIC }` )
        await page.waitForSelector( `dialog [data-recording] canvas` )
        await wait( 1_500 )
        await shot( page, `new-thread` )
        const before = fixture.state.sessions.length
        await click( page, `dialog button[type="submit"]` )
        await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )
        await wait_until( () => fixture.state.sessions.length > before, `the thread starts once transcribed` )
        assert.equal( sent()[ 0 ].sends[ 0 ].kind, `launch` )
    },

    'keeps a launch on its way out of the next New thread, until it fails': async ( { open, fixture, sent } ) => {
        const page = await open( `/` )
        const open_sheet = async () => {
            await page.keyboard.press( `c` )
            await page.waitForSelector( `dialog #first-message` )
        }
        const launch_spoken = async () => {
            await open_sheet()
            await page.waitForSelector( `dialog [role="option"][data-active="true"]` )
            await page.keyboard.press( `Enter` )
            await page.waitForFunction( () => document.activeElement?.id === `first-message` )
            const before = sent().length
            await record( page, 1_500 )
            await click( page, `dialog button[type="submit"]` )
            await page.waitForFunction( () => !document.querySelector( `dialog[open]` ) )
            await wait_until( () => sent().length > before, `the host has the recording` )
        }
        const shows_voice = () => page.$eval( `dialog[open]`, sheet => Boolean( sheet.querySelector( `[data-voice], [data-voice-held], [data-recording]` ) ) )

        // Still being transcribed, then starting with its transcript: neither is this thread's message
        fixture.state.voice_ms = 60_000
        await launch_spoken()
        await open_sheet()
        await wait( 500 )
        await shot( page, `next-new-thread` )
        assert.equal( await shows_voice(), false, `no recording of the thread before` )
        const [ clip ] = fixture.state.voice.clips
        Object.assign( clip, { state: `sending`, text: `${ clip.text }\nMake the login button blue` } )
        fixture.touch_voice()
        await wait( 500 )
        assert.equal( await shows_voice(), false, `nor its transcript` )

        // Held up for minutes: its Starting… row is gone, so it shows up here
        const { created_at } = clip
        clip.created_at = new Date( Date.now() - 6 * 60_000 ).toISOString()
        fixture.touch_voice()
        await page.waitForSelector( `dialog [data-voice="sending"]` )
        clip.created_at = created_at

        // Failed: there is no thread to retry it in, so it is offered here
        Object.assign( clip, { state: `failed`, error: `No speech heard` } )
        fixture.touch_voice()
        await page.waitForSelector( `dialog [data-voice="failed"]` )
        await shot( page, `next-new-thread-failed` )
    },

    'asks the admin once to download the model': async ( { open, fixture } ) => {
        fixture.state.voice.ready = false
        const page = await open( undefined, { dark: true } )
        await click( page, MIC )
        await has_text( page, `Set up voice messages?` )
        await shot( page, `setup` )
        await press( page, `Download`, `dialog[open]` )
        await wait_until( () => fixture.state.voice.ready, `installed` )
        await wait( 300 )
        await record( page )
        await shot( page, `recording-dark` )
    },

    'fits a phone': async ( { open, fixture } ) => {
        const page = await open( undefined, { width: 390, height: 844, mobile: true } )
        await page.waitForSelector( MIC )
        await wait( 400 )
        await shot( page, `phone-rest` )
        await page.tap( MIC )
        await page.waitForSelector( `[data-recording] canvas` )
        await wait( 1_500 )
        await shot( page, `phone-recording` )
        assert.ok( await page.evaluate( () => document.documentElement.scrollWidth <= innerWidth ), `nothing sticks out` )
        await press( page, `Stop`, `[data-recording]` )
        await page.waitForSelector( `[data-voice-held]` )
        await wait( 400 )
        await shot( page, `phone-held` )

        // New thread, with a saved prompt: its buttons, the recorder and the clip each keep to one line
        fixture.remote_prefs( { prompts: [ { id: `p-long`, name: `monstermerge`, body: `Merge all` } ], last_prompt: `p-long`, last_launch_prompt: `p-long` } )
        await click( page, `button[aria-label="Remove voice message"]` )
        await page.goto( new URL( `/`, page.url() ).href, { waitUntil: `domcontentloaded` } )
        await page.waitForSelector( `[data-thread]` )
        await page.keyboard.press( `c` )
        await page.waitForSelector( `dialog ${ MIC }` )
        await page.waitForSelector( `dialog [aria-label="Saved prompts"]` )
        await wait( 700 )
        const box = () => page.$eval( `#first-message`, field => field.parentElement.offsetHeight )
        const at_rest = await box()
        await shot( page, `phone-new-thread` )
        await page.tap( `dialog ${ MIC }` )
        await page.waitForSelector( `dialog [data-recording] canvas` )
        await wait( 1_200 )
        assert.equal( await box(), at_rest, `recording keeps the box as it was` )
        await press( page, `Stop`, `dialog [data-recording]` )
        await page.waitForSelector( `dialog [data-voice-held]` )
        assert.equal( await box(), at_rest, `so does the clip` )
        await shot( page, `phone-new-thread-held` )
    },

}

const outcomes = await Promise.all( Object.entries( scenarios ).map( async ( [ name, run ] ) => {
    const world = await make_world()
    // A minute at most: a hung page must not hang the rest
    const error = await Promise.race( [ run( world ).then( () => assert.deepEqual( world.errors, [] ) ), wait( 60_000 ).then( () => Promise.reject( new Error( `Took over a minute` ) ) ) ] ).then( () => null, failure => failure )
    console.log( `${ error ? `✖` : `✔` } ${ name }${ error ? `\n${ error.stack }` : `` }` )
    return !error
} ) )
// A crashed page can keep Chrome from closing nicely
browser.process()?.kill( `SIGKILL` )
process.exit( outcomes.every( Boolean ) ? 0 : 1 )
