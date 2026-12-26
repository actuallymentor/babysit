// Draws the attachment options into the real app (fixture data) and saves one picture per
// option, screen and theme. Run after a web build: node .notes/artifacts/attach-files-shots.mjs
import { createRequire } from 'node:module'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { start_fixture_server } from '../../web/dev/fixture-server.js'

const puppeteer = createRequire( new URL( '../../web/', import.meta.url ) )( 'puppeteer-core' )
const lucide = createRequire( new URL( '../../web/', import.meta.url ) )( 'lucide-react' )
const { renderToStaticMarkup } = createRequire( new URL( '../../web/', import.meta.url ) )( 'react-dom/server' )
const { createElement } = createRequire( new URL( '../../web/', import.meta.url ) )( 'react' )
const OUT = new URL( './attach-files/img/', import.meta.url ).pathname
const only = process.argv[ 2 ]
const wait = ms => new Promise( done => setTimeout( done, ms ) )

const ICONS = Object.fromEntries( [ 'Paperclip', 'File', 'X', 'Plus', 'Check', 'Upload', 'ChevronDown', 'Folder', 'Image', 'Camera' ].map( name => [ name, renderToStaticMarkup( createElement( lucide[ name ], { strokeWidth: 1.5 } ) ) ] ) )

const CSS = `
.fx-chips { display: flex; flex-wrap: wrap; gap: .5rem; } .fx-in-new { padding: .5rem .5rem 0 !important; }
.fx-chips > * { flex: none; margin: 0 !important; } @media (max-width: 48rem) { .fx-chips:has(> .line) { flex-wrap: nowrap; overflow: hidden; } } button[aria-controls='queue-panel'] { display: none !important; }
.fx-chips > span { align-items: center; border: 1px solid var(--line); border-radius: .5rem; display: inline-flex; font-size: .75rem; gap: .375rem; padding: .125rem .125rem .125rem .25rem; }
.fx-chips > span > svg { color: var(--muted); height: 1rem; margin-left: .25rem; width: 1rem; } .fx-chips img { border-radius: .25rem; height: 2rem; object-fit: cover; width: 2rem; }
.fx-x { display: grid; height: 2rem; place-items: center; width: 2rem; } .fx-x svg { height: 1rem; width: 1rem; }
.fx-tiles { display: flex !important; gap: .5rem !important; overflow: hidden; align-items: flex-start !important; } .fx-tiles > * { flex: none; margin: 0 !important; position: relative; width: 4.25rem; }
.fx-tiles .pic { align-items: center; background: var(--hover); border: 1px solid var(--line); border-radius: .5rem; color: var(--muted); display: flex; flex-direction: column; font-size: .75rem; font-weight: 600; height: 3.5rem; justify-content: center; overflow: hidden; }
.fx-tiles .pic svg { height: 1.125rem; width: 1.125rem; } .fx-tiles .pic img { height: 100%; object-fit: cover; object-position: top; width: 100%; }
.fx-tiles small { display: block; font-size: .75rem; line-height: 1.4; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); text-align: center; }
.fx-tiles i { background: var(--surface); border: 1px solid var(--line); border-radius: 50%; display: grid; height: 1.25rem; place-items: center; position: absolute; right: .125rem; top: .125rem; width: 1.25rem; } .fx-tiles i svg { height: .75rem; width: .75rem; }
.fx-hold { display: inline-flex; flex: none; height: 2rem; position: relative; } .fx-hold:empty, .fx-hold:has(> .fx-menu:only-child) { margin-right: -.5rem; width: 0; }
.fx-more { align-self: center; background: var(--hover); border-radius: 99px; display: grid; height: 2rem; place-items: center; width: 1.5rem; } .fx-more svg { height: 1rem; width: 1rem; } .fx-after { margin-left: -.5rem; }
.fx-pill { align-items: center; border: 1px solid var(--border); border-radius: 99px; display: inline-flex; font-size: .9375rem; font-weight: 600; gap: .375rem; height: 2rem; padding: 0 .75rem; white-space: nowrap; } .fx-pill svg { height: 1rem; width: 1rem; }
.fx-menu { background: var(--surface); border: 1px solid var(--line); border-radius: .75rem; bottom: calc(100% + .5rem); box-shadow: 0 10px 28px rgb(0 0 0 / 22%); color: var(--text); display: grid; padding: .375rem; position: absolute; width: 17rem; z-index: 40; text-align: left; }
.fx-menu > div { align-items: center; border-radius: .5rem; display: flex; font-size: 1rem; font-weight: 400; gap: .625rem; min-height: 2.75rem; padding: 0 .625rem; } .fx-menu > div > span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fx-menu small { color: var(--muted); font-size: .75rem; } .fx-menu > b { color: var(--muted); font-size: .75rem; font-weight: 600; letter-spacing: .04em; padding: .5rem .625rem .125rem; } .fx-menu svg, .fx-menu img { color: var(--muted); height: 1rem; width: 1rem; } .fx-menu img { border-radius: .2rem; height: 1.75rem; width: 1.75rem; object-fit: cover; }
.fx-menu em { border: 1.5px solid var(--border); border-radius: .25rem; display: grid; height: 1.125rem; place-items: center; width: 1.125rem; } .fx-menu em.on { background: var(--primary); border-color: var(--primary); } .fx-menu em.on svg { color: var(--surface); height: .75rem; stroke-width: 3; width: .75rem; }
.fx-os { background: rgb(0 0 0 / 28%); display: grid; font-family: system-ui, sans-serif; inset: 0; place-items: center; position: fixed; z-index: 99; color: var(--text); } .fx-os > div { background: var(--surface); border-radius: .75rem; box-shadow: 0 20px 60px rgb(0 0 0 / 40%); overflow: hidden; width: 40rem; max-width: 92%; }
.fx-os header { border-bottom: 1px solid var(--line); font-weight: 600; padding: .75rem 1rem; } .fx-os p { align-items: center; display: flex; gap: .75rem; margin: 0; padding: .625rem 1rem; } .fx-os p span { flex: 1; } .fx-os p.on { background: var(--primary); color: var(--surface); } .fx-os footer { border-top: 1px solid var(--line); display: flex; gap: .5rem; justify-content: flex-end; padding: .75rem 1rem; } .fx-os svg { height: 1.125rem; width: 1.125rem; }
.fx-os.phone { grid-template-columns: 100%; place-items: end center; } .fx-os.phone > div { margin-bottom: 1rem; } .fx-os.phone p { min-height: 3.25rem; border-bottom: 1px solid var(--line); }
.fx-drop { align-items: center; background: color-mix(in srgb, var(--surface) 88%, var(--accent)); border: 2px dashed var(--primary); border-radius: .5rem; color: var(--primary); display: flex !important; font-weight: 600; gap: .5rem; inset: 0; justify-content: center; position: absolute; z-index: 30; margin: 0 !important; } .fx-drop svg { margin: 0 !important; height: 1.25rem; width: 1.25rem; }
`

const TEXT = 'The login button jumps down when the error shows. Fix it, and match the design notes.'
const VIEWS = { desk: { width: 1280, height: 820, deviceScaleFactor: 1.5 }, phone: { width: 390, height: 760, deviceScaleFactor: 2, isMobile: true, hasTouch: true } }
// Which options each screen is drawn with. "now" is today, untouched where nothing exists yet
const OPTIONS = [ 'now', 'chips', 'tiles', 'fold', 'tick', 'direct', 'split', 'nowmenu', 'drop' ]

/** In the page: put one option into the message box. Returns the box's height. */
const draw = ( { option, place, view, ICONS } ) => {

    document.querySelectorAll( '.fx' ).forEach( node => node.remove() )
    const box = place === 'new' ? document.querySelector( '#first-message' ).parentElement : document.querySelector( 'form[aria-label=Composer]' )
    box.style.position = 'relative'
    const make = ( cls, html ) => Object.assign( document.createElement( 'div' ), { className: `fx ${ cls }`, innerHTML: html } )
    const login = jump => `data:image/svg+xml,${ encodeURIComponent( `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 72 56"><rect width="72" height="56" fill="#dfeaf0"/><rect x="12" y="6" width="48" height="46" rx="3" fill="#fff"/><rect x="17" y="12" width="24" height="4" fill="#1a1a2e"/><rect x="17" y="20" width="38" height="6" fill="#e6e9ed"/>${ jump ? '<rect x="17" y="29" width="30" height="3" fill="#c0392b"/>' : '' }<rect x="17" y="${ jump ? 41 : 31 }" width="38" height="7" rx="3" fill="#376675"/></svg>` ) }`
    const files = [ [ 'login-before.png', login( 0 ) ], [ 'login-after.png', login( 1 ) ], [ 'design-notes.pdf' ], [ 'server.log' ], [ 'orders.csv' ] ]
    const some = option === 'now' ? files.slice( 0, 4 ) : files
    const img = src => `<img alt="" src="${ src }">`

    const chips = list => make( 'fx-chips', list.map( ( [ name, src ] ) => `<span class="${ option === 'chips' ? 'line' : '' }">${ src ? img( src ) : ICONS.File }<span>${ name }</span><span class="fx-x">${ ICONS.X }</span></span>` ).join( '' ) )
    const tiles = list => make( 'fx-tiles', list.map( ( [ name, src ] ) => `<div><div class="pic">${ src ? img( src ) : `${ ICONS.File }${ name.split( '.' ).at( -1 ).toUpperCase() }` }</div><small>${ name }</small><i>${ ICONS.X }</i></div>` ).join( '' ) )

    // The paperclip: a thread has one already, New thread gets it beside the microphone
    const mic = box.querySelector( 'button[aria-label="Record a voice message"]' )
    const real = place === 'msg' && box.querySelector( 'button[aria-label="Attach file"]' )
    const hold = make( 'fx-hold', '' )
    if( place === 'new' && option !== 'now' && option !== 'nowmenu' ) {
        const clip = mic.cloneNode( true )
        clip.innerHTML = ICONS.Paperclip
        hold.append( clip )
        mic.before( hold )
        if( view === 'phone' ) { hold.style.marginLeft = 'auto'; mic.style.marginLeft = '0' }
    } else if( real ) real.parentElement.before( hold )
    if( real ) real.parentElement.style.display = option.startsWith( 'fold' ) ? 'none' : ''
    if( option.startsWith( 'fold' ) ) hold.innerHTML = `<span class="fx-pill">${ ICONS.Paperclip }${ view === 'phone' && place === 'msg' ? 5 : `5 files${ ICONS.ChevronDown }` }</span>`

    // Split: the paperclip goes to the device, a narrow ▾ beside it opens the recent files
    if( option === 'split' ) {
        const more = Object.assign( document.createElement( 'span' ), { className: 'fx-more', innerHTML: ICONS.ChevronDown } )
        if( real ) hold.classList.add( 'fx-after' )
        if( real ) real.parentElement.after( hold )
        hold.append( more )
    }

    // Files above the text
    const list = [ 'now', 'chips' ].includes( option ) ? place === 'new' && option === 'now' ? null : chips( some )
        : option === 'tiles' || option === 'drop' ? tiles( option === 'drop' ? files.slice( 0, 2 ) : files )
            : [ 'tick', 'split' ].includes( option ) ? tiles( [ files[ 0 ], files[ 2 ], files[ 3 ] ] )
                : option === 'direct' ? tiles( files.slice( 0, 1 ) )
                    : option === 'nowmenu' && place === 'msg' ? chips( files.slice( 0, 1 ) ) : null
    if( list ) {
        if( place === 'new' ) list.classList.add( 'fx-in-new' )
        box.querySelector( 'textarea' ).before( list )
    }
    if( place === 'new' && document.querySelector( '#first-message' ) ) document.querySelector( '#first-message' ).style.minHeight = ''

    // Menus hang from the paperclip
    const row = ( [ name, src ], size, on ) => `<div>${ on === undefined ? '' : `<em class="${ on ? 'on' : '' }">${ on ? ICONS.Check : '' }</em>` }${ src ? img( src ) : ICONS.File }<span>${ name }</span><small>${ size }</small></div>`
    const menus = {
        fold: () => files.map( ( [ name, src ] ) => `<div>${ src ? img( src ) : ICONS.File }<span>${ name }</span>${ ICONS.X }</div>` ).join( '' ) + `<div style="border-top:1px solid var(--line);border-radius:0">${ ICONS.Plus }<span>Add files</span></div>`,
        tick: () => `<div>${ ICONS.Upload }<span>Upload files…</span></div><b>RECENT</b>${ row( files[ 2 ], '2.3 MB', true ) }${ row( files[ 3 ], '48 KB', true ) }${ row( files[ 4 ], '310 KB', false ) }${ row( [ 'logo.svg' ], '6 KB', false ) }<div style="border-top:1px solid var(--line);border-radius:0;color:var(--primary);font-weight:600;justify-content:center">Done</div>`,
        split: () => menus.tick().replace( /^<div>.*?<\/div>/, '' ),
        nowmenu: () => place === 'msg' ? `<div>${ ICONS.Upload }<span>Upload a file…</span></div><b>RECENT</b>${ row( files[ 2 ], '2.3 MB' ) }${ row( files[ 3 ], '48 KB' ) }${ row( files[ 4 ], '310 KB' ) }` : '',
    }
    const html = menus[ option ]?.()
    if( html ) {
        const menu = make( 'fx-menu', html )
        hold.append( menu )
        // Kept inside the window, as the app's own menus are
        const { left } = hold.getBoundingClientRect()
        menu.style.left = `${ Math.min( 0, innerWidth - 16 - 272 - left ) }px`
    }

    if( option === 'direct' ) ( document.querySelector( 'dialog[open]' ) || document.body ).append( view === 'phone'
        ? make( 'fx-os phone', `<div><p>${ ICONS.Image }<span>Photo Library</span></p><p>${ ICONS.Camera }<span>Take Photo or Video</span></p><p>${ ICONS.Folder }<span>Choose Files</span></p></div>` )
        : make( 'fx-os', `<div><header>Open files</header>${ [ 'design-notes.pdf', 'login-after.png', 'login-before.png', 'orders.csv', 'server.log' ].map( ( name, at ) => `<p class="${ [ 0, 1, 4 ].includes( at ) ? 'on' : '' }">${ ICONS.File }<span>${ name }</span></p>` ).join( '' ) }<footer><span class="fx-pill">Cancel</span><span class="fx-pill">Open 3 files</span></footer></div>` ) )
    if( option === 'drop' ) box.append( make( 'fx-drop', `${ ICONS.Paperclip }Drop 3 files to attach` ) )

    if( place === 'new' && view === 'phone' ) box.scrollIntoView( { block: 'center', behavior: 'instant' } )
    return Math.round( box.getBoundingClientRect().height )

}

const fixture = await start_fixture_server( { static_dir: new URL( '../../web/dist', import.meta.url ).pathname } )
const browser = await puppeteer.launch( { executablePath: '/usr/bin/google-chrome', headless: true, args: [ '--no-sandbox' ] } )
const tmp = mkdtempSync( join( process.env.SCRATCH || '/tmp', 'shots-' ) )
const thread = fixture.state.sessions.find( session => session.name === 'thread-view-phone' ).thread_id

const capture = async ( view, size, theme ) => {

    const page = await ( await browser.createBrowserContext() ).newPage()
    page.on( 'pageerror', error => console.log( 'page error', error.message ) )
    await page.setViewport( size )
    await page.emulateMediaFeatures( [ { name: 'prefers-color-scheme', value: theme } ] )
    await page.goto( `${ fixture.origin }/t/${ thread }` )
    await page.type( await page.waitForSelector( 'input[name="access-key"]' ) && 'input[name="access-key"]', 'x' )
    await page.click( 'button[type=submit]' )

    const saving = []
    for( const place of [ 'msg', 'new' ] ) {
        const field = place === 'msg' ? 'form[aria-label=Composer] textarea' : '#first-message'
        if( place === 'new' ) {
            await page.goto( `${ fixture.origin }/` )
            await wait( 1200 )
            await page.evaluate( () => [ ...document.querySelectorAll( 'button, a' ) ].find( node => /New thread/.test( node.textContent + node.ariaLabel ) && node.offsetParent ).click() )
        }
        await page.waitForSelector( field )
        await wait( 1200 )
        // Pick the repo, so its open list doesn't cover the message
        if( place === 'new' ) {
            await page.evaluate( () => [ ...document.querySelectorAll( 'dialog[open] [role=option]' ) ].find( node => /babysit/.test( node.textContent ) ).click() )
            await wait( 500 )
        }
        if( view === 'phone' ) await page.$eval( field, node => node.scrollIntoView( { block: 'center' } ) )
        await page.focus( field )
        await page.type( field, TEXT )
        await page.addStyleTag( { content: `${ CSS } * { caret-color: transparent !important; }` } )
        await wait( 600 )
        for( const option of OPTIONS ) {
            if( only && only !== option || option === 'drop' && view === 'phone' ) continue
            const height = await page.evaluate( draw, { option, place, view, ICONS } )
            await wait( 80 )
            const png = join( tmp, `${ view }-${ theme }-${ place }-${ option }.png` )
            await page.screenshot( { path: png } )
            saving.push( promisify( execFile )( 'convert', [ png, '-quality', '80', join( OUT, `${ place }-${ view }-${ option }-${ theme }.webp` ) ] ) )
            if( theme === 'light' ) console.log( place, view, option, height )
        }
    }
    await Promise.all( saving )
}

await Promise.all( Object.entries( VIEWS ).flatMap( ( [ view, size ] ) => [ 'light', 'dark' ].map( theme => capture( view, size, theme ) ) ) )

rmSync( tmp, { recursive: true } )
await browser.close()
await fixture.close()
process.exit()
