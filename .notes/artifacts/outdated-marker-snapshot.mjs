// Regenerates outdated-marker/snapshots.js: the real board and an open thread, frozen on a desktop and a phone.
// Needs a web build (`npm run build` in web/); starts its own fixture server.
import { writeFileSync } from 'node:fs'
import puppeteer from '/workspace/web/node_modules/puppeteer-core/lib/puppeteer/puppeteer-core.js'
import { start_fixture_server } from '/workspace/web/dev/fixture-server.js'

const fixture = await start_fixture_server( { static_dir: `/workspace/web/dist` } )

// The fixtures have three repositories on the board; more look like a real day
const MOVED = {
    'th-done': [ `mentie`, `Cache answers for a day` ],
    'th-dry': [ `airier`, `Explain the spacing rules` ],
    'th-frozen': [ `notes-site`, `Pricing page copy` ],
}
fixture.state.sessions.forEach( session => {
    const [ repo, title ] = MOVED[ session.thread_id ] || []
    if( repo ) Object.assign( session, { title, repo_key: repo, workspace: repo, directory: `me/${ repo }` } )
} )

// An admin with a colleague: the header has its All users button
fixture.set_me( { role: `write`, user: { id: `admin`, name: `Mentor`, admin: true, grants: null } } )
fixture.set_users( [ { id: `u_0123456789ab`, name: `Ada`, disabled: false, invited: false, grants: {} } ] )

const url = `${ fixture.origin }/`

/** A signed-in browser of its own per screen, so all are frozen at the same time (a tab in the background would stall). */
const sign_in = async () => {
    const browser = await puppeteer.launch( { executablePath: `/usr/local/bin/chromium`, args: [ `--no-sandbox` ] } )
    const login = await browser.newPage()
    await login.goto( url )
    await login.waitForSelector( `input[name="access-key"], [data-thread]` )
    if( await login.$( `input[name="access-key"]` ) ) {
        await login.type( `input[name="access-key"]`, `fixture` )
        await login.keyboard.press( `Enter` )
    }
    await login.waitForSelector( `[data-thread]` )
    await login.close()
    return browser
}

const THREAD = `th-run`

const freeze = async ( width, height, touch, path = ``, restart = false ) => {
    const browser = await sign_in()
    const page = await browser.newPage()
    await page.setViewport( { width, height, hasTouch: touch, isMobile: touch } )
    await page.goto( `${ url }${ path }` )
    await page.waitForSelector( path ? `[data-transcript]` : `[data-columns] [data-thread]` )
    await new Promise( done => setTimeout( done, 2_000 ) )

    // Phones: a tap on the name opens the full header
    if( path && touch ) {
        await page.tap( `[data-slim] h1 button` )
        await new Promise( done => setTimeout( done, 600 ) )
    }
    // The real Restart window, as ⋯ → Restart opens it
    if( restart ) {
        const press = pattern => page.evaluate( source => {
            const seen = [ ...document.querySelectorAll( `[role^="menuitem"], [role="menu"] button, dialog button, [role="dialog"] button` ) ].filter( node => node.offsetParent )
            const target = seen.find( node => new RegExp( source ).test( node.textContent.trim() ) )
            target?.click()
            return target ? `pressed ${ target.textContent }` : seen.map( node => node.textContent )
        }, pattern )
        await page.evaluate( () => [ ...document.querySelectorAll( `main [aria-label="Thread actions"]` ) ].filter( node => node.offsetParent ).at( -1 ).click() )
        await new Promise( done => setTimeout( done, 500 ) )
        if( Array.isArray( await press( `^Restart` ) ) ) {
            console.log( await press( `^Session` ) )
            await new Promise( done => setTimeout( done, 400 ) )
            console.log( await press( `^Restart` ) )
        }
        await new Promise( done => setTimeout( done, 1_200 ) )
        await page.screenshot( { path: `${ process.env.SHOTS || `/tmp` }/restart-${ width }.png` } )
    }

    const frozen = await page.evaluate( () => {

        // The whole body: windows open outside #root. A dialog's own layer is lost when frozen, so it says it is open
        const root = document.body.cloneNode( true )
        root.querySelectorAll( `script, iframe` ).forEach( node => node.remove() )
        root.querySelectorAll( `a, button, input, textarea` ).forEach( node => {
            node.removeAttribute( `href` )
            node.tabIndex = -1
        } )

        // Logos travel inside the page: drawn over, as the page's own rules refuse to fetch them
        const drawn = [ ...document.querySelectorAll( `[data-logo] img` ) ].map( image => {
            const canvas = Object.assign( document.createElement( `canvas` ), { width: 96, height: 96 } )
            const { naturalWidth: width, naturalHeight: height } = image
            const scale = 96 / Math.max( width || 96, height || 96 )
            const [ wide, high ] = [ ( width || 96 ) * scale, ( height || 96 ) * scale ]
            canvas.getContext( `2d` ).drawImage( image, ( 96 - wide ) / 2, ( 96 - high ) / 2, wide, high )
            return canvas.toDataURL()
        } )
        root.querySelectorAll( `[data-logo] img` ).forEach( ( image, index ) => image.setAttribute( `src`, drawn[ index ] ) )

        const css = [ ...document.styleSheets ].flatMap( sheet => [ ...sheet.cssRules ] ).filter( rule => !( rule instanceof CSSFontFaceRule ) ).map( rule => rule.cssText ).join( `\n` )
        return { html: root.innerHTML.replaceAll( `src="/icon.svg"`, `src="icon.svg"` ), css }
    } )
    await browser.close()
    return frozen
}

const DESKTOP = [ 1440, 900, false ]
const PHONE = [ 390, 844, true ]
const thread = `t/${ THREAD }`
const [ board_desktop, board_phone, thread_desktop, thread_phone, restart_desktop, restart_phone ] = await Promise.all( [
    freeze( ...DESKTOP ), freeze( ...PHONE ),
    freeze( ...DESKTOP, thread ), freeze( ...PHONE, thread ),
    freeze( ...DESKTOP, thread, true ), freeze( ...PHONE, thread, true ),
] )
const shots = {
    board: { desktop: board_desktop, phone: board_phone },
    thread: { desktop: thread_desktop, phone: thread_phone },
    restart: { desktop: restart_desktop, phone: restart_phone },
}
writeFileSync( new URL( `outdated-marker/snapshots.js`, import.meta.url ), `window.SNAPSHOTS = ${ JSON.stringify( shots ).replaceAll( `</`, `<\\/` ) }\n` )
process.exit()
