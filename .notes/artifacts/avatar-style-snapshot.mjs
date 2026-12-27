// Regenerates avatar-style/snapshots.js: the real board and one thread, frozen on a desktop and a phone, as they are
// without pictures. Needs a web build (`npm run build` in web/); starts its own fixture server.
import { readFileSync, writeFileSync } from 'node:fs'
import puppeteer from '/workspace/web/node_modules/puppeteer-core/lib/puppeteer/puppeteer-core.js'
import { start_fixture_server } from '/workspace/web/dev/fixture-server.js'

const fixture = await start_fixture_server( { static_dir: `/workspace/web/dist` } )
fixture.state.fleet.pictures = {}

// The fixtures have three repositories on the board; telling them apart needs more to be judged
const MOVED = {
    'th-done': [ `mentie`, `Cache answers for a day` ],
    'th-dry': [ `airier`, `Explain the spacing rules` ],
}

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
            // Listed under its repository's heading: it stays there
            if( !label ) return
            label.textContent = repo
            const name = node.querySelector( `strong` ) || [ ...node.querySelectorAll( `span` ) ].find( span => !span.children.length && span.textContent.length > 12 )
            if( name ) name.textContent = title
        } )

        // Every card and row says whose it is; look.js colors it
        root.querySelectorAll( `[data-thread], [data-group]` ).forEach( node => {
            const known = [ `babysit`, `couchcaster`, `dolist`, `mentie`, `airier`, `notes-site` ]
            const label = [ ...node.querySelectorAll( `[data-repo-pill], span, small` ) ].find( span => !span.children.length && known.includes( span.textContent ) )
            // In the list some have no name of their own: the heading above them has it
            let around = node.parentNode
            const heading = () => [ ...around.querySelectorAll( `span, h3, h4, button, strong` ) ].find( part => known.includes( part.textContent.trim() ) )
            while( !label && around !== root && !heading() ) around = around.parentNode
            node.dataset.repo = label?.textContent || node.parentNode.closest( `[data-group]` )?.dataset.repo || heading()?.textContent.trim() || `babysit`
            if( label ) label.dataset.repoName = ``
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
    thread: { desktop: await freeze( `t/th-run`, `header h1`, ...desktop ), phone: await freeze( `t/th-run`, `header h1`, ...phone ) },
}
// `today`: the board with pictures, frozen before they went
const { today } = JSON.parse( readFileSync( new URL( `avatar-style/snapshots.js`, import.meta.url ), `utf8` ).replace( /^window\.SNAPSHOTS = /, `` ) )
writeFileSync( new URL( `avatar-style/snapshots.js`, import.meta.url ), `window.SNAPSHOTS = ${ JSON.stringify( { ...shots, today } ).replaceAll( `</`, `<\\/` ) }\n` )
for( const [ kind, sizes ] of Object.entries( shots ) ) for( const [ size, { html } ] of Object.entries( sizes ) ) console.log( kind, size, html.length, [ ...html.matchAll( /data-repo="([^"]*)"/g ) ].map( match => match[ 1 ] ).join( ` ` ) )
await browser.close()
process.exit( 0 )
