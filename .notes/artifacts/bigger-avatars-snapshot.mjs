// Regenerates bigger-avatars/snapshots.js: the real board (fixture server on :4318), frozen on a desktop and a phone.
// First run `node dev/fixture-server.js` in web/ (after a build), then this file.
// Restart the fixture before every run: it remembers + Loops and answered questions.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { picture_files, read_drawing } from '/workspace/src/web_host/picture_svg.js'
import puppeteer from '/workspace/web/node_modules/puppeteer-core/lib/puppeteer/puppeteer-core.js'

// Sample threads changed on the frozen page: one long title, and a fourth repository
const LONG_TITLE = `Write down how the message queue decides what to send next`
const pictures = new Map()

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

await login.close()

const freeze = async ( path, ready, width, height, touch ) => {
    // One at a time and in front: a tab in the background never draws its messages
    const page = await browser.newPage()
    await page.bringToFront()
    await page.setViewport( { width, height, hasTouch: touch, isMobile: touch } )
    await page.goto( url + path )
    await page.waitForSelector( ready )
    await new Promise( done => setTimeout( done, 1_500 ) )
    const shot = await page.evaluate( async long_title => {
        document.querySelectorAll( `[data-thread='th-dry'] strong` ).forEach( node => { node.textContent = long_title } )
        document.querySelectorAll( `[data-thread='th-done']` ).forEach( node => {
            const repo = node.querySelector( `[data-repo-pill]` ) || [ ...node.querySelectorAll( `span` ) ].find( span => span.textContent === `babysit` )
            if( repo ) repo.textContent = `mentie`
        } )

        // The page brings its own copies of the pictures. Addresses change in the copy only: the app drops an <img> that fails to load
        const pictures = []
        for( const image of document.querySelectorAll( `img[src^='/api/pictures/']` ) ) {
            const name = image.getAttribute( `src` ).split( `/` ).at( -1 )
            pictures.push( [ name, await ( await fetch( `/api/pictures/${ name }` ) ).text() ] )
        }
        document.querySelectorAll( `a, button, input, textarea` ).forEach( node => {
            node.removeAttribute( `href` )
            node.tabIndex = -1
        } )
        const root = document.querySelector( `#root` ).cloneNode( true )
        root.querySelectorAll( `img[src^='/api/pictures/']` ).forEach( image => image.setAttribute( `src`, image.getAttribute( `src` ).replace( `/api/`, `` ) ) )

        // A repository without a picture: its card has the plain status icon, as the app draws it on a group's idle row
        const bare = root.querySelector( `[data-columns] [data-thread='th-parked'] [data-avatar]` )
        const icon = root.querySelector( `[data-columns] [data-thread='th-grp-agy'] [data-state]` ).parentNode.cloneNode( true )
        icon.querySelector( `[data-agent]` ).replaceWith( bare.querySelector( `[data-agent]` ) )
        const repo = bare.parentNode.querySelector( `[data-repo-pill]` )
        repo.textContent = `airier`
        delete repo.dataset.plain
        bare.replaceWith( icon )
        const named = [ ...root.querySelectorAll( `[data-thread='th-parked']` ) ].map( node => node.closest( `section, ul` )?.parentNode ).filter( Boolean )
        named.flatMap( node => [ ...node.querySelectorAll( `*` ) ] ).filter( node => !node.children.length && !node.closest( `[data-columns], [data-thread]` ) && node.textContent === `couchcaster` ).forEach( node => { node.textContent = `airier` } )

        root.querySelector( `[data-columns] [data-thread='th-done'] [data-picture] img` ).setAttribute( `src`, `pictures/mentie.svg` )
        const css = [ ...document.styleSheets ].flatMap( sheet => [ ...sheet.cssRules ] ).filter( rule => !( rule instanceof CSSFontFaceRule ) ).map( rule => rule.cssText ).join( `\n` )
        return { html: root.outerHTML.replaceAll( `src="/icon.svg"`, `src="icon.svg"` ), css, pictures }
    }, LONG_TITLE )
    shot.pictures.forEach( ( [ name, svg ] ) => pictures.set( name, svg ) )
    return { html: shot.html, css: shot.css }
}

const board = `[data-columns] [data-thread]`
const desktop = [ 1440, 900, false ]
const phone = [ 390, 844, true ]
const shots = {
    board: { desktop: await freeze( ``, board, ...desktop ), phone: await freeze( ``, board, ...phone ) },
}

writeFileSync( new URL( `bigger-avatars/snapshots.js`, import.meta.url ), `window.SNAPSHOTS = ${ JSON.stringify( shots ).replaceAll( `</`, `<\\/` ) }\n` )
mkdirSync( new URL( `bigger-avatars/pictures/`, import.meta.url ), { recursive: true } )
const mentie = picture_files( read_drawing( readFileSync( `/workspace/web/dev/pictures/mentie.svg`, `utf8` ) ).svg )
pictures.set( `mentie.svg`, mentie.still )
pictures.forEach( ( svg, name ) => writeFileSync( new URL( `bigger-avatars/pictures/${ name }`, import.meta.url ), svg ) )
await browser.close()
