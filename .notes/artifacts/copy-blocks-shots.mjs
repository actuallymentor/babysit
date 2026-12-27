// Draws the copy button options into the real app (fixture data) and saves one picture per
// option, screen and theme. Run after a web build: node .notes/artifacts/copy-blocks-shots.mjs
import { createRequire } from 'node:module'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { start_fixture_server } from '../../web/dev/fixture-server.js'

const load = createRequire( new URL( '../../web/', import.meta.url ) )
const puppeteer = load( 'puppeteer-core' )
const lucide = load( 'lucide-react' )
const { renderToStaticMarkup } = load( 'react-dom/server' )
const { createElement } = load( 'react' )
const OUT = new URL( './copy-blocks/img/', import.meta.url ).pathname
const wait = ms => new Promise( done => setTimeout( done, ms ) )
mkdirSync( OUT, { recursive: true } )

const ICONS = Object.fromEntries( [ 'Copy' ].map( name => [ name, renderToStaticMarkup( createElement( lucide[ name ], { strokeWidth: 1.5 } ) ) ] ) )

// One reply with every kind of block
const REPLY = `The login fix is ready. Run it on your side first:

\`\`\`sh
git checkout fix/login-jump
npm test
\`\`\`

What changed per screen:

| Screen | Before | Now |
|---|---|---|
| Login | Button jumps 24 px | Stays put |
| Reset password | Button jumps 18 px | Stays put |
| Sign up | No error text | Shows the error |

You can send this to the team:

> Hi all, the login button no longer moves when an error shows. Please try it on staging today and tell me if anything looks off.

All 128 tests pass.`

const CSS = `
.fx-wrap { margin: 0 0 1.15rem; } .fx-wrap > :is(table, blockquote) { margin: 0 !important; }
.fx-wrap blockquote > :last-child { margin-bottom: 0; }
/* The icon has a column of its own beside the block: it never covers text */
.fx-side { align-items: start; display: grid; gap: .5rem; grid-template-columns: minmax(0, max-content) auto; justify-content: start; position: relative; }
.fx-btn { align-items: center; background: var(--surface); border: 1px solid var(--line); border-radius: 999px; color: var(--muted); display: inline-flex; font-size: .8125rem; gap: .25rem; height: 1.75rem; justify-content: center; padding: 0 .625rem; }
.fx-btn svg { height: .875rem; width: .875rem; } .fx-icon { flex-shrink: 0; padding: 0; width: 1.75rem; }
.fx-hide { visibility: hidden; }
.fx-bar { display: flex; justify-content: flex-end; margin-bottom: .25rem; }
.fx-end { margin-top: .75rem; } .fx-row { align-items: flex-start !important; }
.fx-pointer { left: 12rem; position: absolute; top: 3.1rem; width: 1.25rem; z-index: 9; }
`

const VIEWS = { desk: { width: 1280, height: 1100, deviceScaleFactor: 1.5 }, phone: { width: 390, height: 1200, deviceScaleFactor: 2, isMobile: true, hasTouch: true } }

// What each picture has: buttons on blocks, their look, and where the reply's own button sits
const OPTIONS = {
    'now': {},
    'corner': { look: 'corner' },
    'hover': { look: 'hover' },
    'pill': { look: 'pill' },
    'corner-end': { look: 'corner', place: 'end' },
    'corner-head': { look: 'corner', place: 'head' },
    'hover-end': { look: 'hover', place: 'end' },
    'hover-head': { look: 'hover', place: 'head' },
    'pill-end': { look: 'pill', place: 'end' },
    'pill-head': { look: 'pill', place: 'head' },
    'end': { place: 'end' },
    'head': { place: 'head' },
}

/** In the page: put one option into the reply. The next option starts from a clean copy. */
const draw = ( { option: { look, place }, view, ICONS } ) => {

    // Drawn on a copy: React keeps updating its own card
    window.clean ||= [ ...document.querySelectorAll( '[data-weight=report]' ) ].find( node => node.querySelector( 'blockquote' ) ).cloneNode( true )
    document.querySelector( '.fx-card' )?.remove()
    const card = window.clean.cloneNode( true )
    card.classList.add( 'fx-card' )
    document.querySelector( '[aria-label=Timeline]' ).prepend( card )
    const message = card.querySelector( '[data-testid=markdown-message]' )
    const [ table, quote ] = [ 'table', 'blockquote' ].map( name => message.querySelector( name ) )
    const button = ( cls, label = '' ) => Object.assign( document.createElement( 'span' ), { className: `fx-btn ${ label ? '' : 'fx-icon' } ${ cls }`, innerHTML: ICONS.Copy + label } )

    // Tables and quotes get a frame that can hold a button
    if( look ) [ table, quote ].forEach( block => {
        const wrap = Object.assign( document.createElement( 'div' ), { className: 'fx-wrap' } )
        block.before( wrap )
        if( look === 'pill' ) {
            const bar = Object.assign( document.createElement( 'div' ), { className: 'fx-bar' } )
            bar.append( button( '', 'Copy' ) )
            wrap.append( bar )
        }
        wrap.append( block )
        if( look === 'pill' ) return
        wrap.classList.add( 'fx-side' )
        const shown = look === 'corner' || view === 'phone' || block === table
        wrap.append( button( shown ? '' : 'fx-hide' ) )
        if( look === 'hover' && view === 'desk' && block === table ) wrap.insertAdjacentHTML( 'beforeend', '<svg class="fx-pointer" viewBox="0 0 20 24"><path d="M3 2v17l4.5-4 3 7 3-1.3-3-6.7H17z" fill="#111" stroke="#fff" stroke-width="1.5"/></svg>' )
    } )

    if( place === 'end' ) message.after( button( 'fx-end', 'Copy reply' ) )
    if( place === 'head' ) {
        card.firstElementChild.classList.add( 'fx-row' )
        card.firstElementChild.append( button( '' ) )
    }

    card.scrollIntoView( { block: 'center', behavior: 'instant' } )
    const { x, y, width, height } = card.getBoundingClientRect()
    // The reply at its real size, with a little of the thread around it
    const side = view === 'phone' ? 0 : 40
    return { x: Math.floor( x - side ), y: Math.floor( y - 12 ), width: Math.ceil( width + side * 2 ), height: Math.ceil( height + 24 ) }

}

/** In the page: where the drawn reply is now, as `draw` reports it. */
const where = () => Math.floor( ( document.querySelector( '.fx-card' )?.getBoundingClientRect().y ?? -999 ) - 12 )

const fixture = await start_fixture_server( { static_dir: new URL( '../../web/dist', import.meta.url ).pathname } )
const { thread_id } = fixture.state.sessions.find( session => session.name === 'thread-view-phone' )

// Swap the sample reply, wherever the fixture keeps this thread
let swapped = 0
const swap = ( node, seen = new Set() ) => {
    if( !node || typeof node !== 'object' || seen.has( node ) ) return
    seen.add( node )
    if( node.kind === 'reply' && node.text?.startsWith( '## Queue executor' ) && ++swapped ) node.text = REPLY
    if( node.kind === 'tldr' && node.text?.startsWith( 'Queue executor landed' ) ) node.text = 'Login button stays put when an error shows'
    for( const child of node instanceof Map ? node.values() : Object.values( node ) ) swap( child, seen )
}
swap( fixture.state )
if( !swapped ) throw new Error( 'sample reply not found' )

const browser = await puppeteer.launch( { executablePath: '/usr/bin/google-chrome', headless: true, args: [ '--no-sandbox' ] } )
const tmp = mkdtempSync( join( process.env.SCRATCH || '/tmp', 'shots-' ) )

const capture = async ( view, size, theme ) => {

    const page = await ( await browser.createBrowserContext() ).newPage()
    page.on( 'pageerror', error => console.log( 'page error', error.message ) )
    await page.setViewport( size )
    await page.emulateMediaFeatures( [ { name: 'prefers-color-scheme', value: theme } ] )
    await page.goto( `${ fixture.origin }/t/${ thread_id }` )
    await page.waitForSelector( 'input[name="access-key"]' )
    await page.type( 'input[name="access-key"]', 'x' )
    await page.click( 'button[type=submit]' )
    await page.waitForSelector( '[data-weight=report]' )
    await wait( 1500 )

    // Open the sample reply
    await page.evaluate( () => {
        const head = [ ...document.querySelectorAll( '[data-weight=report] button[aria-expanded]' ) ].find( node => node.textContent.includes( 'Login button stays put' ) )
        if( head.ariaExpanded !== 'true' ) head.click()
    } )
    await page.waitForSelector( '[data-weight=report] blockquote' )
    await page.addStyleTag( { content: CSS } )
    await wait( 600 )

    const saving = []
    for( const [ name, option ] of Object.entries( OPTIONS ) ) {
        const png = join( tmp, `${ view }-${ theme }-${ name }.png` )
        // The app may scroll at any moment: only keep a picture with the reply still in place after it
        let clip, tries = 0
        do {
            if( ++tries > 10 ) throw new Error( `${ view } ${ name }: the reply keeps moving` )
            clip = await page.evaluate( draw, { option, view, ICONS } )
            await wait( 80 )
            const placed = await page.evaluate( where )
            await page.screenshot( { path: png, clip } )
            if( placed === clip.y && await page.evaluate( where ) === clip.y ) break
        } while( true )
        saving.push( promisify( execFile )( 'convert', [ png, '-quality', '82', join( OUT, `${ view }-${ name }-${ theme }.webp` ) ] ) )
        if( theme === 'light' ) console.log( view, name, JSON.stringify( clip ) )
    }
    await Promise.all( saving )
}

await Promise.all( Object.entries( VIEWS ).flatMap( ( [ view, size ] ) => [ 'light', 'dark' ].map( theme => capture( view, size, theme ) ) ) )

rmSync( tmp, { recursive: true } )
await browser.close()
await fixture.close()
process.exit()
