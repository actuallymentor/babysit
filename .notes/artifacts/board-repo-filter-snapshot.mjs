// Regenerates board-repo-filter/snapshots.js: the real board, frozen on a desktop and a phone, with six repositories on it.
// Needs a web build (`npm run build` in web/); starts its own fixture server.
import { writeFileSync } from 'node:fs'
import puppeteer from '/workspace/web/node_modules/puppeteer-core/lib/puppeteer/puppeteer-core.js'
import { start_fixture_server } from '/workspace/web/dev/fixture-server.js'

const fixture = await start_fixture_server( { static_dir: `/workspace/web/dist` } )

// The fixtures have three repositories on the board; a filter needs more to be judged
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

const freeze = async ( width, height, touch ) => {
    const page = await browser.newPage()
    await page.bringToFront()
    await page.setViewport( { width, height, hasTouch: touch, isMobile: touch } )
    await page.goto( url )
    await page.waitForSelector( `[data-columns] [data-thread]` )
    await new Promise( done => setTimeout( done, 2_000 ) )
    return page.evaluate( () => {

        const root = document.querySelector( `#root` ).cloneNode( true )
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
        return { html: root.outerHTML.replaceAll( `src="/icon.svg"`, `src="icon.svg"` ), css }
    } )
}

const shots = { desktop: await freeze( 1440, 900, false ), phone: await freeze( 390, 844, true ) }
writeFileSync( new URL( `board-repo-filter/snapshots.js`, import.meta.url ), `window.SNAPSHOTS = ${ JSON.stringify( shots ).replaceAll( `</`, `<\\/` ) }\n` )

// What look.js can hold on to
const page = await browser.newPage()
await page.setContent( `<div>${ shots.desktop.html }</div>` )
console.log( await page.evaluate( () => ( {
    header: document.querySelector( `main header` )?.outerHTML.slice( 0, 1_800 ),
    columns: [ ...document.querySelectorAll( `[data-columns] > section` ) ].map( section => [ ...section.children ].map( node => `${ node.tagName } ${ JSON.stringify( { ...node.dataset } ) } ${ node.getAttribute( `style` ) || `` } ${ node.textContent.slice( 0, 60 ) }` ) ),
} ) ) )
await browser.close()
process.exit()
