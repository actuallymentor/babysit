// Regenerates repo-pictures/snapshots.js: the real board and a real thread (fixture server on :4318), frozen on a desktop and a phone.
// First run `node dev/fixture-server.js` in web/ (after a build), then this file.
// Restart the fixture before every run: it remembers + Loops and answered questions.
import { writeFileSync } from 'node:fs'
import puppeteer from '/workspace/web/node_modules/puppeteer-core/lib/puppeteer/puppeteer-core.js'

const url = `http://127.0.0.1:4318/`
const browser = await puppeteer.launch( { executablePath: `/usr/local/bin/chromium`, args: [ `--no-sandbox` ] } )

const login = await browser.newPage()
await login.setViewport( { width: 1440, height: 900 } )
await login.goto( url )
await login.waitForSelector( `input[name="access-key"], [data-thread]` )
if( await login.$( `input[name="access-key"]` ) ) {
    await login.type( `input[name="access-key"]`, `fixture` )
    await login.keyboard.press( `Enter` )
}
await login.waitForSelector( `[data-thread]` )

// + Loops brings a fourth repo onto the board
await login.evaluate( () => [ ...document.querySelectorAll( `button` ) ].find( node => node.textContent.trim() === `Loops` && node.getAttribute( `aria-pressed` ) !== `true` )?.click() )
await new Promise( done => setTimeout( done, 1_000 ) )
await login.close()

const freeze = async ( path, ready, width, height, touch ) => {
    // One at a time and in front: a tab in the background never draws its messages
    const page = await browser.newPage()
    await page.bringToFront()
    await page.setViewport( { width, height, hasTouch: touch, isMobile: touch } )
    await page.goto( url + path )
    await page.waitForSelector( ready )
    // A thread draws its messages after its frame: never freeze the placeholders
    if( path ) await page.waitForFunction( () => document.querySelector( `[data-transcript]` ).innerText.includes( `Working` ), { polling: 200, timeout: 8_000 } )
    await new Promise( done => setTimeout( done, 1_500 ) )
    return page.evaluate( () => {
        document.querySelectorAll( `a, button, input, textarea` ).forEach( node => {
            node.removeAttribute( `href` )
            node.tabIndex = -1
        } )
        // Where each scroller stood: markup alone forgets it
        document.querySelectorAll( `*` ).forEach( node => node.scrollTop && ( node.dataset.top = node.scrollTop ) )
        const css = [ ...document.styleSheets ].flatMap( sheet => [ ...sheet.cssRules ] ).filter( rule => !( rule instanceof CSSFontFaceRule ) ).map( rule => rule.cssText ).join( `\n` )
        return { html: document.querySelector( `#root` ).outerHTML.replaceAll( `src="/icon.svg"`, `src="icon.svg"` ), css }
    } )
}

const board = `[data-columns] [data-thread]`
const thread = `[data-transcript]`
const desktop = [ 1440, 900, false ]
const phone = [ 390, 844, true ]
const shots = {}
for( const [ name, path, ready ] of [ [ `board`, ``, board ], [ `thread`, `t/th-run`, thread ], [ `cast`, `t/th-stuck`, thread ] ] )
    shots[ name ] = { desktop: await freeze( path, ready, ...desktop ), phone: await freeze( path, ready, ...phone ) }

writeFileSync( new URL( `repo-pictures/snapshots.js`, import.meta.url ), `window.SNAPSHOTS = ${ JSON.stringify( shots ).replaceAll( `</`, `<\\/` ) }\n` )
await browser.close()
