// Regenerates snapshots.js: the real board (fixture server on :4318), frozen at three screen sizes.
// First run `node dev/fixture-server.js` in web/ (after a build), then this file.
import { writeFileSync } from 'node:fs'
import puppeteer from '/workspace/web/node_modules/puppeteer-core/lib/puppeteer/puppeteer-core.js'

const url = `http://127.0.0.1:4318/`
const board = `section[aria-label="Needs you"][class] ~ section[aria-label="Idle"]`
const browser = await puppeteer.launch( { executablePath: `/usr/local/bin/chromium`, args: [ `--no-sandbox` ] } )

const login = await browser.newPage()
await login.goto( url )
await login.waitForSelector( `input[name="access-key"], ${ board }` )
if( await login.$( `input[name="access-key"]` ) ) {
    await login.type( `input[name="access-key"]`, `fixture` )
    await login.keyboard.press( `Enter` )
}
await login.waitForFunction( () => !document.querySelector( `input[name="access-key"]` ) )
await login.close()

const freeze = async ( width, height, touch ) => {
    const page = await browser.newPage()
    await page.setViewport( { width, height, hasTouch: touch, isMobile: touch } )
    await page.goto( url )
    await page.waitForSelector( board )
    return page.evaluate( () => {
        // Name the three boxes the options restyle
        const cols = [ ...document.querySelectorAll( `section[aria-label="Idle"]` ) ].at( -1 ).parentNode
        cols.dataset.cols = cols.parentNode.dataset.page = cols.parentNode.parentNode.dataset.fit = ``
        // Only the board scroller takes focus in a preview
        document.querySelectorAll( `a, button, input, textarea` ).forEach( node => {
            node.removeAttribute( `href` )
            node.tabIndex = -1
        } )
        const css = [ ...document.styleSheets ].flatMap( sheet => [ ...sheet.cssRules ] ).filter( rule => !( rule instanceof CSSFontFaceRule ) ).map( rule => rule.cssText ).join( `\n` )
        const { attributes } = document.documentElement
        return { html: document.querySelector( `#root` ).outerHTML.replaceAll( `src="/icon.svg"`, `src="icon.svg"` ), css, root: [ ...attributes ].map( ( { name, value } ) => `${ name }="${ value }"` ).join( ` ` ) }
    } )
}

const shots = await Promise.all( [ freeze( 820, 1180, true ), freeze( 1180, 820, true ), freeze( 1440, 900, false ) ] )
const [ tablet, landscape, desktop ] = shots
writeFileSync( new URL( `board-column-width/snapshots.js`, import.meta.url ), `window.SNAPSHOTS = ${ JSON.stringify( { tablet, landscape, desktop } ).replaceAll( `</`, `<\\/` ) }\n` )
console.log( shots.map( shot => [ shot.html.length, shot.css.length, shot.root ] ) )
await browser.close()
