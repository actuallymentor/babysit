// Draws the condensed host, reset time and "use it before it resets" options into the real app
// (fixture data), one picture per option, screen and theme.
// Run after a web build: node .notes/artifacts/usage-resets-shots.mjs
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
const OUT = new URL( './usage-resets/img/', import.meta.url ).pathname
const wait = ms => new Promise( done => setTimeout( done, ms ) )
mkdirSync( OUT, { recursive: true } )
const icon = name => renderToStaticMarkup( createElement( lucide[ name ], { strokeWidth: 1.5 } ) )
const HOURGLASS = icon( 'Hourglass' )

// ── Sample accounts ─────────────────────────────────────────────────

const HOUR = 3_600_000
const at = hours => new Date( Date.now() + hours * HOUR + 60_000 ).toISOString()
const limit = ( name, used_percent, hours ) => ( { name, used_percent, remaining_percent: null, used: null, limit: null, remaining: null, unit: null, unlimited: false, resets_at: at( hours ) } )

// name, account, 5-hour used, week used, hours to the week's reset
const ROWS = [
    { agent: 'claude', name: 'Claude', sub: 'work', five: 62, week: 71, hours: 74, label: '3d 2h' },
    { agent: 'claude', name: 'Claude', sub: 'personal', five: 18, week: 23, hours: 9, label: '9h', soon: true },
    { agent: 'codex', name: 'Codex', sub: '', five: null, week: 52, hours: 122, label: '5d 2h' },
    { agent: 'antigravity', name: 'Antigravity', sub: '', five: 2, week: 18, hours: 52, label: '2d 4h' },
]
const USAGE = {
    fetched_at: new Date( Date.now() - 120_000 ).toISOString(), stale: false,
    agents: ROWS.map( row => ( { agent: row.agent, account: row.sub || null, provider: row.agent, status: 'ok', message: null, limits: [ ...row.five === null ? [] : [ limit( 'five_hour', row.five, 2.2 ) ], limit( 'seven_day', row.week, row.hours ) ] } ) ),
}

// ── Host: three condensed looks ─────────────────────────────────────

const HOST = [
    { name: 'CPU', percent: 18, size: '16 cores' },
    { name: 'Memory', percent: 42, size: '26.8 GiB' },
    { name: 'Swap', percent: 0, size: '0 of 8 GiB' },
    { name: 'Disk', percent: 51, size: '219 GB free' },
]
const HOST_LOOKS = {
    rings: () => `<div class="ur-rings">${ HOST.map( ( { name, percent, size } ) => {
        const around = 2 * Math.PI * 26
        return `<div><svg viewBox="0 0 64 64" fill="none" stroke-width="5"><circle cx="32" cy="32" r="26" stroke="var(--line)"/>${ percent ? `<circle cx="32" cy="32" r="26" stroke="var(--primary)" stroke-dasharray="${ around * percent / 100 } ${ around }" stroke-linecap="round" transform="rotate(-90 32 32)"/>` : '' }<text x="32" y="36.5" text-anchor="middle">${ percent }%</text></svg><b${ name === 'Disk' ? ' class="ur-link"' : '' }>${ name }</b><small>${ size }</small></div>`
    } ).join( '' ) }</div>`,
    lines: () => `<div class="ur-lines">${ HOST.map( ( { name, percent, size } ) => `<div><span${ name === 'Disk' ? ' class="ur-link"' : '' }>${ name }</span><i><b style="width:${ percent }%"></b></i><strong>${ percent }%</strong><small>${ size }</small></div>` ).join( '' ) }</div>`,
    strip: () => `<div class="ur-strip">${ HOST.map( ( { name, percent } ) => `<span><span${ name === 'Disk' ? ' class="ur-link"' : '' }>${ name }</span> <b>${ percent }%</b></span>` ).join( '' ) }</div>`,
}

// ── Resets: two looks of their own; the third adds to the real rings ─

const who = row => `<span class="ur-who"><b>${ row.name }</b>${ row.sub ? ` ${ row.sub }` : '' }</span>`
const by_reset = [ ...ROWS ].sort( ( one, two ) => one.hours - two.hours )
const RESET_LOOKS = {
    timeline: () => `<div class="ur-time"><div class="ur-axis"><span></span><p><em>Now</em><em data-short="2d">2 days</em><em data-short="4d">4 days</em><em data-short="6d">6 days</em></p><span></span></div>${ by_reset.map( row => `<div>${ who( row ) }<p><i class="${ row.soon ? 'ur-hot' : '' }" style="min-width:.5rem;width:${ row.hours / 168 * 100 }%"></i></p><small class="${ row.soon ? 'ur-hot-text' : '' }">${ 100 - row.week }% left, ${ row.label }${ row.soon ? HOURGLASS : '' }</small></div>` ).join( '' ) }</div>`,
    list: () => `<div class="ur-list">${ by_reset.map( row => `<div>${ who( row ) }<i><b class="${ row.soon ? 'ur-hot' : '' }" style="width:${ 100 - row.week }%"></b></i><strong>${ 100 - row.week }% left</strong><small class="${ row.soon ? 'ur-hot-text' : '' }">${ row.soon ? HOURGLASS : '' }${ row.label }</small></div>` ).join( '' ) }</div>`,
}

const CSS = `
.ur-host > .ur-rings { display: grid; gap: .25rem; grid-template-columns: repeat(4, minmax(0, 1fr)); padding: .75rem .5rem; }
.ur-rings > div { display: grid; font-size: .8125rem; justify-items: center; line-height: 1.3; text-align: center; } .ur-rings svg { height: 4rem; margin-bottom: .25rem; width: 4rem; }
.ur-rings text { fill: var(--text); font: 700 14px 'Nunito Variable', system-ui, sans-serif; } .ur-rings b { font-weight: 600; } .ur-rings small { color: var(--muted); font-size: .8125rem; }
.ur-host > .ur-lines { display: grid; font-size: .875rem; gap: 0 2rem; grid-template-columns: 1fr 1fr; padding: .5rem 1rem; }
.ur-lines > div { align-items: center; display: grid; gap: .5rem; grid-template-columns: 3.5rem 1fr 2.25rem 6.5rem; min-height: 1.875rem; } .ur-lines strong { font-weight: 600; text-align: right; } .ur-lines small { color: var(--muted); font-size: .8125rem; white-space: nowrap; }
.ur-lines i, .ur-list i { background: var(--soft); border-radius: 9px; height: 6px; overflow: hidden; } .ur-lines i b, .ur-list i b { background: var(--primary); border-radius: 9px; display: block; height: 100%; }
.ur-host > .ur-strip { display: flex !important; font-size: .875rem; justify-content: space-between; padding: .625rem 1rem; } .ur-strip span { color: var(--muted); } .ur-strip b { color: var(--text); font-weight: 600; }
[data-server-load-popover] [data-usage-rings] { pointer-events: none; }
.ur-link { color: var(--primary) !important; font-weight: 600; }
.ur-who { color: var(--muted); min-width: 0; } .ur-who b { color: var(--text); font-weight: 600; }
.ur-hot-text { align-items: center; color: var(--primary) !important; display: inline-flex; font-weight: 700; gap: .2rem; } .ur-hot-text svg { height: .8125rem; width: .8125rem; }
.ur-time, .ur-list { display: grid; font-size: .8125rem; padding: .5rem 1rem; }
.ur-time > div { align-items: center; display: grid; gap: .75rem; grid-template-columns: 8.25rem 1fr 7.25rem; min-height: 2rem; } .ur-time p { align-items: center; display: flex; margin: 0; min-width: 0; } .ur-time p i { background: color-mix(in srgb, var(--primary) 35%, var(--surface)); border-radius: 9px; flex-shrink: 0; height: 8px; } .ur-time p i.ur-hot { background: var(--primary); } .ur-time small { color: var(--muted); font-size: .8125rem; white-space: nowrap; }
.ur-time .ur-axis { min-height: 1.25rem; } .ur-axis em { color: var(--muted); flex: 0 0 28.57%; white-space: nowrap; font-size: .75rem; font-style: normal; } .ur-axis em:last-child { flex-shrink: 1; }
.ur-list > div { align-items: center; display: grid; gap: .75rem; grid-template-columns: 8.25rem 1fr 4rem 4rem; min-height: 2rem; } .ur-list > div + div { border-top: 1px solid var(--line); } .ur-list strong { font-weight: 600; text-align: right; white-space: nowrap; } .ur-list small { color: var(--muted); font-size: .8125rem; justify-content: flex-end; text-align: right; }
.ur-under { color: var(--muted); display: inline-flex !important; font-size: .8125rem; justify-content: center; } .ur-under.ur-hot-text { background: var(--soft); border-radius: 99px; justify-self: center; padding: 0 .4rem; white-space: nowrap; }
.ur-chip { align-items: center; background: var(--soft); border: 1px solid color-mix(in srgb, var(--primary) 40%, var(--line)); border-radius: 99px; color: var(--primary); display: inline-flex; font-size: .8125rem; font-weight: 600; gap: .35rem; min-height: 2.25rem; padding: 0 .875rem; white-space: nowrap; } .ur-chip svg { height: 1rem; width: 1rem; }
.ur-banner { align-items: center; background: var(--soft); border-radius: .75rem; color: var(--text); display: flex; font-size: .9375rem; flex-shrink: 0; gap: .625rem; margin: .5rem 0 1rem; min-height: 2.75rem; padding: .625rem 1rem; } .ur-banner svg { color: var(--primary); flex-shrink: 0; height: 1.125rem; width: 1.125rem; } .ur-banner b { font-weight: 600; } .ur-banner a { color: var(--primary); font-weight: 600; margin-left: auto; text-decoration: underline; white-space: nowrap; } .ur-banner > svg:last-child { color: var(--muted); }
.ur-foot { align-items: center; color: var(--primary); display: flex; flex: 1 1 11rem; font-size: .75rem; font-weight: 600; gap: .3rem; min-width: 0; padding: 0 .5rem; white-space: nowrap; } .ur-foot svg { flex-shrink: 0; height: .9375rem; width: .9375rem; }
.ur-note { align-items: center; background: var(--soft); border-radius: .5rem; display: flex; font-size: .875rem; gap: .5rem; margin: 0; padding: .5rem .75rem; } .ur-note svg { color: var(--primary); flex-shrink: 0; height: 1rem; width: 1rem; }
@media (max-width: 47.99rem) {
    .ur-host > .ur-lines { grid-template-columns: 1fr; } .ur-host > .ur-strip { padding: .625rem .75rem; font-size: .8125rem; } .ur-rings small { font-size: .75rem; }
    .ur-time, .ur-list { padding: .5rem .75rem; } .ur-time > div { gap: .5rem; grid-template-columns: 4.75rem 1fr 6.5rem; } .ur-axis em { font-size: .6875rem; } .ur-axis em:not(:first-child) { font-size: 0; } .ur-axis em:not(:first-child)::after { content: attr(data-short); font-size: .6875rem; } .ur-time .ur-who b, .ur-list .ur-who b { display: block; } .ur-list > div { gap: .5rem; grid-template-columns: 6rem 1fr 3.75rem 3.5rem; } .ur-list > div, .ur-time > div { min-height: 2.5rem; } .ur-time .ur-axis { min-height: 1.25rem; }
}
`

const VIEWS = { desk: { width: 1280, height: 800, deviceScaleFactor: 1.5 }, phone: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true } }

const fixture = await start_fixture_server( { static_dir: new URL( '../../web/dist', import.meta.url ).pathname } )
fixture.state.usage = USAGE
const browser = await puppeteer.launch( { executablePath: '/usr/bin/google-chrome', headless: true, args: [ '--no-sandbox' ] } )
const tmp = mkdtempSync( join( process.env.SCRATCH || '/tmp', 'shots-' ) )

// Adds the reset time under every real ring; runs in the page
const label_rings = ( rows, hourglass ) => document.querySelectorAll( '[data-usage-rings]' ).forEach( box => [ ...box.children ].forEach( ( ring, index ) => {
    const row = rows[ index ]
    ring.insertAdjacentHTML( 'beforeend', row.soon ? `<span class="ur-under ur-hot-text">${ hourglass }resets in ${ row.label }</span>` : `<span class="ur-under">resets in ${ row.label }</span>` )
    const key = box.parentElement.querySelector( '[data-usage-key]' )
    key.textContent = 'Outer ring: week. Inner ring: 5 hours. The number is the fuller one, the reset is the week’s.'
} ) )

const capture = async ( view, theme ) => {

    const page = await ( await browser.createBrowserContext() ).newPage()
    page.on( 'pageerror', error => console.log( 'page error', error.message ) )
    await page.setViewport( VIEWS[ view ] )
    await page.emulateMediaFeatures( [ { name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: 'reduce' } ] )
    await page.goto( fixture.origin )
    await page.waitForSelector( 'input[name="access-key"]' )
    await page.type( 'input[name="access-key"]', 'x' )
    await page.click( 'button[type=submit]' )

    const desk = view === 'desk'
    const save = async name => {
        const png = join( tmp, `${ view }-${ theme }-${ name }.png` )
        await page.screenshot( { path: png } )
        await promisify( execFile )( 'convert', [ png, '-quality', '80', join( OUT, `${ view }-${ name }-${ theme }.webp` ) ] )
    }
    const fresh = async () => {
        await page.goto( fixture.origin )
        await page.waitForSelector( '[data-thread]' )
        await page.mouse.move( 1270, 5 )
        await wait( 2_500 )
        await page.addStyleTag( { content: CSS } )
    }

    // ── The cue on the board ────────────────────────────────────────
    const cue = name => page.evaluate( ( name, desk, hourglass, cross ) => {
        const new_button = [ ...document.querySelectorAll( 'main button, main a, header button' ) ].find( node => node.textContent.trim() === 'New thread' )
        const board = [ ...document.querySelectorAll( 'h1' ) ].find( node => node.textContent.trim().startsWith( 'Board' ) )
        const gear = [ ...document.querySelectorAll( '[aria-label^="Settings"]' ) ].find( node => node.offsetParent )
        const chip = `<span class="ur-chip">${ hourglass }Claude personal: 77% left, resets in 9h</span>`
        if( name === 'foot' && desk ) {
            const line = document.querySelector( '[data-usage-line]' )
            line.style.display = 'none'
            line.insertAdjacentHTML( 'beforebegin', `<span class="ur-foot">${ hourglass }Claude personal resets in 9h</span>` )
        }
        if( [ 'foot', 'chip' ].includes( name ) && !desk ) gear.parentElement.insertAdjacentHTML( 'afterbegin', `<span class="ur-chip" style="min-height:2rem;padding:0 .625rem">${ hourglass }Claude resets in 9h</span>` )
        if( name === 'chip' && desk ) new_button.insertAdjacentHTML( 'beforebegin', chip )
        if( name === 'banner' ) {
            let head = board
            while( head.parentElement.offsetHeight < 200 ) head = head.parentElement
            // The page's own grid has no row for a bar
            if( desk ) head.parentElement.style.gridTemplateRows = 'auto auto minmax(0, 1fr)'
            head.insertAdjacentHTML( 'afterend', `<div class="ur-banner">${ hourglass }<span><b>Claude personal</b> resets in 9h with 77% of its week left</span><a>${ desk ? 'Start a thread' : 'Start' }</a>${ cross }</div>` )
        }
    }, name, desk, HOURGLASS, icon( 'X' ) )
    for( const name of [ 'now', 'foot', 'chip', 'banner' ] ) {
        await fresh()
        if( name !== 'now' ) await cue( name )
        await save( `cue-${ name }` )
    }

    // ── What a tap on it does ───────────────────────────────────────
    const open_card = async () => {
        await page.hover( '[data-usage-line]' )
        await page.waitForSelector( '[data-server-load-popover]' )
        await wait( 400 )
        await page.evaluate( () => document.activeElement?.blur() )
    }
    for( const name of [ 'now', 'new', 'queue' ] ) {
        await fresh()
        await page.evaluate( () => [ ...document.querySelectorAll( 'button, a' ) ].find( node => node.offsetParent && /^New thread/.test( node.textContent.trim() || node.getAttribute( 'aria-label' ) || '' ) ).click() )
        await page.waitForSelector( 'dialog[open] textarea' )
        await wait( 900 )
        // A picked repo closes the list, as a person would do it
        await page.keyboard.press( 'Enter' )
        await page.evaluate( () => document.querySelector( 'dialog[open] textarea' ).focus() )
        await wait( 500 )
        if( name !== 'now' ) await page.evaluate( ( name, hourglass ) => {
            const area = document.querySelector( 'dialog[open] textarea' )
            let box = area
            while( box.parentElement.offsetWidth - box.offsetWidth < 4 && !box.parentElement.matches( 'form' ) && box.parentElement.children.length < 3 ) box = box.parentElement
            if( name === 'queue' ) return document.querySelector( 'dialog[open] [data-arrow]' ).click()
            box.insertAdjacentHTML( 'beforebegin', `<p class="ur-note">${ hourglass }<span>Runs on <b>Claude personal</b>: 77% of its week left, resets in 9h</span></p>` )
            const advanced = [ ...document.querySelectorAll( 'dialog[open] *' ) ].filter( node => !node.children.length ).find( node => node.textContent.includes( 'Account auto' ) )
            advanced.textContent = advanced.textContent.replace( 'Account auto', 'Account personal' )
        }, name, HOURGLASS )
        if( name === 'queue' ) {
            await page.waitForSelector( '[data-item="at"]' )
            await page.evaluate( hourglass => {
                const last = document.querySelector( '[data-item="at"]' )
                const extra = last.cloneNode( true )
                extra.querySelector( 'svg' ).outerHTML = hourglass
                extra.querySelector( 'span' ).textContent = 'When a subscription is about to reset'
                extra.style.background = 'var(--soft)'
                last.after( extra )
            }, HOURGLASS )
            await wait( 300 )
        }
        await save( `tap-${ name }` )
    }
    if( desk ) {
        await fresh()
        await open_card()
        await save( 'hover-now' )
        await page.evaluate( label_rings, ROWS, HOURGLASS )
        await save( 'hover-labels' )
        for( const [ look, make ] of Object.entries( RESET_LOOKS ) ) {
            await page.evaluate( html => {
                const rings = document.querySelector( '[data-server-load-popover] [data-usage-rings]' )
                document.querySelector( '.ur-swap' )?.remove()
                rings.style.display = 'none'
                rings.parentElement.querySelector( '[data-usage-key]' ).style.display = 'none'
                rings.insertAdjacentHTML( 'beforebegin', `<div class="ur-swap" style="margin:0 -.875rem">${ html }</div>` )
            }, make() )
            await save( `hover-${ look }` )
        }
    }

    // ── Settings → System ───────────────────────────────────────────
    await fresh()
    if( desk ) await page.click( '[data-usage-line]' )
    else {
        await page.click( '[aria-label^="Settings"]' )
        await wait( 700 )
        await ( await page.$( 'dialog[open] ::-p-text(System)' ) )?.click()
    }
    await page.waitForSelector( '#usage-heading' )
    await wait( 900 )
    const scroll = id => page.evaluate( id => document.querySelector( id ).scrollIntoView( { block: 'start', behavior: 'instant' } ), id )
    await scroll( '#host-heading' )
    await save( 'system-now' )
    const swap_host = html => page.evaluate( html => {
        const section = document.querySelector( '#host-heading' ).closest( 'section' )
        const stats = section.querySelector( 'dl' )
        const before = section.offsetHeight
        section.querySelector( '.ur-host' )?.remove()
        const copy = document.createElement( 'div' )
        copy.className = `${ stats.className } ur-host`
        Object.assign( copy.style, { display: 'block', padding: 0 } )
        copy.innerHTML = html
        stats.style.display = 'none'
        ;[ ...section.querySelectorAll( ':scope > p' ) ].forEach( node => node.style.display = 'none' )
        stats.after( copy )
        document.querySelector( '#host-heading' ).scrollIntoView( { block: 'start', behavior: 'instant' } )
        return [ before, section.offsetHeight ]
    }, html )
    for( const [ look, make ] of Object.entries( HOST_LOOKS ) ) {
        const heights = await swap_host( make() )
        if( theme === 'light' ) console.log( view, 'host', look, heights )
        await save( `system-${ look }` )
    }
    // The reset pictures sit under the recommended host
    await swap_host( HOST_LOOKS.rings() )
    await scroll( '#usage-heading' )
    await save( 'resets-now' )
    for( const [ look, make ] of Object.entries( RESET_LOOKS ) ) {
        await page.evaluate( html => {
            const rings = document.querySelector( 'dialog[open] [data-usage-rings]' )
            document.querySelector( 'dialog[open] .ur-swap' )?.remove()
            rings.style.display = 'none'
            rings.parentElement.querySelector( '[data-usage-key]' ).style.display = 'none'
            rings.insertAdjacentHTML( 'beforebegin', `<div class="ur-swap" style="margin:0 -1rem">${ html }</div>` )
        }, make() )
        await save( `resets-${ look }` )
    }
    await page.evaluate( () => {
        document.querySelector( 'dialog[open] .ur-swap' ).remove()
        document.querySelectorAll( 'dialog[open] :is([data-usage-rings], [data-usage-key])' ).forEach( node => node.style.display = '' )
    } )
    await page.evaluate( label_rings, ROWS, HOURGLASS )
    await save( 'resets-labels' )
}

await Promise.all( Object.keys( VIEWS ).flatMap( view => [ 'light', 'dark' ].map( theme => capture( view, theme ) ) ) )

rmSync( tmp, { recursive: true } )
await browser.close()
await fixture.close()
process.exit()
