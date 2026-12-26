// Regenerates avatar-style/snapshots.js: the real board and one thread (fixture server on :4318), frozen on a desktop and a phone.
// First run `node dev/fixture-server.js` in web/ (after a build), then this file. Every picture gets `data-repo`; look.js fills it.
import { writeFileSync } from 'node:fs'
import puppeteer from '/workspace/web/node_modules/puppeteer-core/lib/puppeteer/puppeteer-core.js'

// The fixtures have pictures for three repositories; a set needs more to be judged
const MOVED = {
    'th-done': [ `mentie`, `Cache answers for a day` ],
    'th-dry': [ `airier`, `Explain the spacing rules` ],
    'th-parked': [ `notes-site`, `Host mode spike` ],
    'th-frozen': [ `mentie`, `Retry failed requests` ],
}

const url = `http://127.0.0.1:4318/`
const browser = await puppeteer.launch( { executablePath: `/usr/local/bin/chromium`, args: [ `--no-sandbox` ] } )
const login = await browser.newPage()
await login.goto( url )
await login.waitForSelector( `input[name="access-key"], [data-thread]` )
if( await login.$( `input[name="access-key"]` ) ) {
    await login.type( `input[name="access-key"]`, `fixture` )
    await login.keyboard.press( `Enter` )
}
await login.waitForSelector( `[data-thread]` )

const freeze = async ( path, ready, width, height, touch ) => {
    const page = await browser.newPage()
    await page.bringToFront()
    await page.setViewport( { width, height, hasTouch: touch, isMobile: touch } )
    await page.goto( url + path )
    await page.waitForSelector( ready )
    await new Promise( done => setTimeout( done, 2_000 ) )
    return page.evaluate( moved => {
        document.querySelectorAll( `a, button, input, textarea` ).forEach( node => {
            node.removeAttribute( `href` )
            node.tabIndex = -1
        } )
        const root = document.querySelector( `#root` ).cloneNode( true )

        for( const [ id, [ repo, title ] ] of Object.entries( moved ) ) root.querySelectorAll( `[data-thread='${ id }']` ).forEach( node => {
            const label = node.querySelector( `[data-repo-pill]` ) || [ ...node.querySelectorAll( `span, small` ) ].find( span => !span.children.length && [ `babysit`, `couchcaster` ].includes( span.textContent ) )
            if( label ) label.textContent = repo
            const name = node.querySelector( `strong` ) || [ ...node.querySelectorAll( `span` ) ].find( span => !span.children.length && span.textContent.length > 12 )
            if( name ) name.textContent = title
        } )

        root.querySelectorAll( `[data-picture]` ).forEach( picture => {
            const card = picture.closest( `[data-thread], article, section` )
            const label = card?.querySelector( `[data-repo-pill]` )
            picture.dataset.repo = label?.textContent || `babysit`
            picture.innerHTML = `<img alt="">`
        } )
        const css = [ ...document.styleSheets ].flatMap( sheet => [ ...sheet.cssRules ] ).filter( rule => !( rule instanceof CSSFontFaceRule ) ).map( rule => rule.cssText ).join( `\n` )
        return { html: root.outerHTML.replaceAll( `src="/icon.svg"`, `src="icon.svg"` ), css }
    }, MOVED )
}

const desktop = [ 1440, 900, false ]
const phone = [ 390, 844, true ]
const board = `[data-columns] [data-thread]`
const shots = {
    board: { desktop: await freeze( ``, board, ...desktop ), phone: await freeze( ``, board, ...phone ) },
    thread: { desktop: await freeze( `t/th-run`, `[data-pictured]`, ...desktop ), phone: await freeze( `t/th-run`, `[data-picture]`, ...phone ) },
}
writeFileSync( new URL( `avatar-style/snapshots.js`, import.meta.url ), `window.SNAPSHOTS = ${ JSON.stringify( shots ).replaceAll( `</`, `<\\/` ) }\n` )
for( const [ kind, sizes ] of Object.entries( shots ) ) for( const [ size, { html } ] of Object.entries( sizes ) ) console.log( kind, size, html.length, [ ...html.matchAll( /data-repo="([^"]*)"/g ) ].map( match => match[ 1 ] ).join( ` ` ) )
await browser.close()
