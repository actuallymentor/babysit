// What the picks change on the real app's markup. Runs inside every preview, after paint.js.

const ICONS = {
    refresh: `<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>`,
    picture: `<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>`,
    close: `<path d="M18 6 6 18"/><path d="m6 6 12 12"/>`,
    pencil: `<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>`,
    info: `<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>`,
}
const icon = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ ICONS[ name ] }</svg>`

const LOOK_CSS = `
    [data-picture] { background: none !important; }

    /* The thread page in the app's own colors: no pink or green headers */
    .own-colors { --head: color-mix(in srgb, var(--accent) 16%, var(--background)); }

    /* On the picture, where it fades into the header */
    .redraw { align-items: center; background: var(--surface); border: 1px solid var(--line); border-radius: 50%; bottom: 0.5rem; box-shadow: 0 1px 4px rgb(0 0 0 / 18%); color: var(--text); cursor: pointer; display: flex; height: 2rem; justify-content: center; left: 6.75rem; padding: 0; position: absolute; width: 2rem; z-index: 3; }
    .redraw::before { content: ''; inset: -0.375rem; position: absolute; }
    .redraw svg { height: 1rem; width: 1rem; }

    .panel, .menu { background: var(--surface); border: 1px solid var(--line); border-radius: 0.875rem; box-shadow: 0 12px 40px rgb(0 0 0 / 22%); color: var(--text); }
    .panel { display: grid; font-size: 0.9375rem; gap: 0.875rem; line-height: 1.4; padding: 1rem; width: 21rem; }
    .panel * { box-sizing: border-box; margin: 0; }
    .panel header { align-items: center; display: flex; justify-content: space-between; }
    .panel h2 { font: 400 1.125rem/1.3 Montserrat, sans-serif; }
    .panel button { font: inherit; }
    .panel svg { flex-shrink: 0; height: 1rem; width: 1rem; }
    .panel .x { background: none; border: 0; color: var(--muted); cursor: pointer; height: 2.75rem; margin: -0.75rem; width: 2.75rem; }
    .panel img { box-shadow: 0 0 0 1px var(--line); border-radius: 0.75rem; display: block; width: 100%; }
    .panel small { color: var(--muted); font-size: 0.8125rem; }
    .panel .now { align-items: center; display: grid; gap: 1rem; grid-template-columns: 7rem 1fr; }
    .panel .now > div { display: grid; gap: 0.625rem; justify-items: start; }
    .panel .go { align-items: center; background: var(--primary); border: 0; border-radius: 99px; color: var(--on-primary); cursor: pointer; display: inline-flex; gap: 0.375rem; min-height: 2.25rem; padding: 0 0.875rem; white-space: nowrap; }
    .panel .go.quiet { background: none; box-shadow: inset 0 0 0 1px var(--border); color: var(--text); }
    .panel > .go { justify-self: start; }
    .panel .go:disabled { cursor: default; opacity: 0.6; }
    .panel .tiles { display: grid; gap: 0.625rem; grid-template-columns: repeat(4, 1fr); }
    .panel .tiles button, .panel .new button { background: none; border: 0; border-radius: 0.75rem; cursor: pointer; padding: 0; }
    .panel .tiles button:hover, .panel .new button:hover { box-shadow: 0 0 0 3px var(--accent); }
    .panel .new { display: grid; gap: 0.625rem; grid-template-columns: repeat(3, 1fr); }
    .panel .pair { display: grid; gap: 0.75rem; grid-template-columns: 1fr 1fr; }
    .panel .pair figure { display: grid; gap: 0.5rem; justify-items: center; }
    .panel button:focus-visible, .redraw:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .panel .wait { animation: sweep 1800ms linear infinite; aspect-ratio: 1; background: linear-gradient(100deg, var(--soft) 35%, var(--hover) 50%, var(--soft) 65%) 0 0 / 250% 100%; border-radius: 0.75rem; width: 100%; }
    @keyframes sweep { from { background-position: 125% 0; } to { background-position: -125% 0; } }
    @media (prefers-reduced-motion: reduce) { .panel .wait { animation: none; } }

    .veil { background: rgb(0 20 28 / 45%); display: grid; inset: 0; place-items: center; position: fixed; z-index: 50; }
    .veil.sheet { place-items: end stretch; }
    .veil.sheet .panel { border-radius: 1.125rem 1.125rem 0 0; padding: 1.25rem 1.25rem 2rem; width: 100%; }
    .float { left: 23.75rem; position: fixed; top: 5.5rem; z-index: 50; }

    .menu { display: grid; padding: 0.375rem; position: fixed; right: 1rem; top: 3.25rem; width: 14rem; z-index: 60; }
    .menu button { align-items: center; background: none; border: 0; border-radius: 0.5rem; color: inherit; cursor: pointer; display: flex; font: inherit; font-size: 0.9375rem; gap: 0.625rem; min-height: 2.5rem; padding: 0 0.625rem; text-align: left; }
    .menu button:hover, .menu [data-hit] { background: var(--hover); }
    .menu svg { color: var(--muted); height: 1rem; width: 1rem; }
`

const NAMES = { babysit: `Owl`, 'babysit-1': `Pram`, 'babysit-2': `Lighthouse`, 'babysit-3': `Robot`, 'babysit-4': `Baby monitor` }

const add_css = ( page, css ) => page.head.append( Object.assign( page.createElement( `style` ), { textContent: css } ) )

/**
 * Fills every picture in a frozen page.
 * @param {Document} page
 * @param {{ style: string, scheme: string }} look
 * @param {string} [babysit=`babysit`] - Which of its drawings babysit shows
 */
const apply_look = ( page, { style, scheme }, babysit = `babysit` ) => {
    page.querySelectorAll( `[data-picture][data-repo]` ).forEach( frame => {
        const { repo } = frame.dataset
        const moving = `moving` in frame.dataset && !matchMedia( `(prefers-reduced-motion: reduce)` ).matches
        frame.querySelector( `img` ).src = picture( style, scheme, repo === `babysit` ? babysit : repo, moving )
    } )
    page.querySelectorAll( `[data-tinted]` ).forEach( node => {
        if( style === `today` ) return
        node.removeAttribute( `data-tinted` )
        node.classList.add( `own-colors` )
    } )
}

/** Leaves only the given cards on the page, in this order. */
const keep_cards = ( page, ids ) => {
    const cards = ids.map( id => page.querySelector( `[data-columns] [data-thread='${ id }']` ) )
    const column = cards[ 0 ].parentNode
    column.replaceChildren( ...cards )
    column.classList.add( `kept` )
    add_css( page, `body * { visibility: hidden; } .kept, .kept * { visibility: visible; } .kept { background: var(--background); inset: 0; overflow: hidden !important; padding: 0.75rem !important; position: fixed !important; }` )
}

/**
 * The picture panel, working: new pictures come from the samples, after a short wait.
 * @param {Element} root - Where it is drawn
 * @param {Object} options
 * @param {{ style: string, scheme: string }} options.look
 * @param {string} options.after - `use`, `choose` or `three`
 * @param {Function} [options.on_use] - Gets the drawing in use
 * @param {Function} [options.on_close] - Without it there is no ×
 * @param {boolean} [options.arrived] - Start with the new one there
 * @returns {{ draw: Function }}
 */
const picture_panel = ( root, { look, after, on_use = () => {}, on_close, arrived = false } ) => {

    const three = after === `three`
    const fresh = () => ( { current: `babysit`, earlier: three ? [ `babysit-1` ] : [ `babysit-1`, `babysit-2` ], pool: three ? [ `babysit-3`, `babysit-4`, `babysit-2` ] : [ `babysit-3`, `babysit-4` ], offered: [], busy: false } )
    let state = fresh()

    const image = key => `<img alt="${ NAMES[ key ] }" src="${ picture( look.style, look.scheme, key ) }">`
    const tile = ( key, act ) => `<button type="button" data-act="${ act }" data-key="${ key }" title="Use ${ NAMES[ key ] }">${ image( key ) }</button>`

    const top = () => {
        const { current, offered, busy, pool } = state
        if( busy && three ) return `<small>Drawing three pictures…</small><div class="new">${ `<div class="wait"></div>`.repeat( 3 ) }</div>`
        if( offered.length && three ) return `<b>Pick one of the three</b><div class="new">${ offered.map( key => tile( key, `take` ) ).join( `` ) }</div><button class="go quiet" type="button" data-act="keep">Keep the one I have</button>`
        if( offered.length ) return `<div class="pair"><figure>${ image( current ) }<button class="go quiet" type="button" data-act="keep">Keep this</button></figure><figure>${ image( offered[ 0 ] ) }<button class="go" type="button" data-act="take" data-key="${ offered[ 0 ] }">Use new one</button></figure></div>`
        const button = pool.length ? `<button class="go" type="button" data-act="draw" ${ busy ? `disabled` : `` }>${ icon( `refresh` ) }${ busy ? `Drawing…` : `New picture` }</button>` : `<button class="go quiet" type="button" data-act="reset">Start sample over</button>`
        return `<div class="now">${ busy ? `<div class="wait"></div>` : image( current ) }<div><small>${ busy ? `Takes about 15 seconds` : `In use on every babysit thread` }</small>${ button }</div></div>`
    }

    const paint = () => {
        root.innerHTML = `<section class="panel" aria-label="Repository picture"><header><h2>Picture of babysit</h2>${ on_close ? `<button class="x" type="button" data-act="close" aria-label="Close">${ icon( `close` ) }</button>` : `` }</header>
            ${ top() }
            <small>Earlier pictures: click one to use it again</small>
            <div class="tiles">${ state.earlier.map( key => tile( key, `back` ) ).join( `` ) }</div></section>`
    }

    const use = key => {
        const { current, earlier, offered } = state
        const shelf = [ current, ...offered, ...earlier ].filter( other => other !== key )
        state = { ...state, current: key, earlier: [ ...new Set( shelf ) ], offered: [] }
        on_use( key )
    }
    const arrive = () => {
        const [ ...next ] = state.pool.slice( 0, three ? 3 : 1 )
        state = { ...state, busy: false, pool: state.pool.slice( next.length ), offered: next }
        if( after === `use` ) use( next[ 0 ] )
        paint()
    }
    const draw = () => {
        if( state.busy || !state.pool.length ) return
        state.busy = true
        paint()
        setTimeout( arrive, 2_200 )
    }

    const acts = {
        draw,
        close: () => on_close(),
        keep: () => use( state.current ),
        take: key => use( key ),
        back: key => use( key ),
        reset: () => {
            state = fresh()
            on_use( state.current )
        },
    }
    root.addEventListener( `click`, event => {
        const button = event.target.closest( `[data-act]` )
        if( !button ) return
        const { act, key } = button.dataset
        if( state.busy && act !== `close` ) return
        acts[ act ]( key )
        if( act !== `close` && act !== `draw` ) paint()
    } )

    if( arrived ) arrive()
    else paint()
    return { draw }

}

/**
 * The thread page with the picked way to a new picture, working.
 * @param {Document} page
 * @param {Object} options - `{ look, where, after, phone }`; `where` is `today`, `button`, `quick` or `menu`
 */
const apply_refresh = ( page, { look, where, after, phone } ) => {

    // One panel for the whole visit: closed and opened again, it still knows what was drawn
    const box = page.createElement( `div` )
    const inner = page.createElement( `div` )
    box.className = phone ? `veil sheet` : where === `menu` ? `veil` : `float`
    box.append( inner )
    const shut = () => box.remove()
    const panel = where !== `today` && picture_panel( inner, { look, after, on_close: shut, on_use: key => apply_look( page, look, key ) } )

    let menu = null
    const open = ( { start = false } = {} ) => {
        menu?.remove()
        page.body.append( box )
        if( start ) panel.draw()
    }
    const open_menu = () => {
        if( menu?.isConnected ) return menu.remove()
        menu = page.createElement( `div` )
        menu.className = `menu`
        menu.innerHTML = `<button type="button">${ icon( `info` ) }Thread info…</button><button type="button">${ icon( `pencil` ) }Rename</button><button type="button" data-hit>${ icon( `picture` ) }${ where === `today` ? `New repo picture` : `Repo picture…` }</button>`
        menu.lastChild.addEventListener( `click`, () => {
            if( where !== `today` ) return open()
            menu.remove()
            // The new one takes the old one's place, and that is all
            setTimeout( () => page.querySelectorAll( `header [data-picture] img` ).forEach( image => { image.src = picture( `today`, null, `mentie` ) } ), 2_200 )
        } )
        page.body.append( menu )
    }

    const headers = [ ...page.querySelectorAll( `header` ) ].filter( header => header.querySelector( `[data-picture]` ) )
    headers.forEach( header => {
        header.querySelector( `[aria-haspopup='menu']:last-of-type` )?.addEventListener( `click`, open_menu )
        const shown = header.querySelector( `[data-picture]` )
        if( [ `today`, `menu` ].includes( where ) ) return
        if( phone ) {
            shown.style.cursor = `pointer`
            return shown.addEventListener( `click`, event => {
                event.stopPropagation()
                open()
            } )
        }
        const button = Object.assign( page.createElement( `button` ), { className: `redraw`, type: `button`, title: where === `quick` ? `New picture` : `Change picture`, innerHTML: icon( `refresh` ) } )
        button.addEventListener( `click`, () => box.isConnected && where === `button` ? shut() : open( { start: where === `quick` } ) )
        header.append( button )
    } )

    // Something to look at before the first click
    if( where === `today` ) return open_menu()
    if( where !== `quick` || phone ) open()

}
