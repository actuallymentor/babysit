// What the picks change on the real app's markup. Runs inside every preview, after paint.js.

const ICONS = {
    refresh: `<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>`,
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

    /* Header versions, on wide screens; a phone's is a small square already */
    @media (min-width: 48rem) {
        [data-top] > [data-picture] { box-shadow: 0 0 0 1px var(--line); mask-image: none !important; }
        [data-top] > [data-picture] img { object-position: 50% 50% !important; }
        [data-top='square'] { padding-left: 5.25rem !important; }
        [data-top='square'] > [data-picture] { border-radius: .75rem !important; height: 3.25rem !important; inset: 50% auto auto 1rem !important; transform: translateY(-50%); width: 3.25rem !important; }
        [data-top='square'] .redraw { bottom: auto; height: 1.375rem; left: 3.5rem; top: calc(50% + .6875rem); width: 1.375rem; }
        [data-top='square'] .redraw svg { height: .75rem; width: .75rem; }
        [data-top='edge'] { padding-left: 6rem !important; }
        [data-top='edge'] > [data-picture] { width: 5rem !important; }
        [data-top='edge'] .redraw { bottom: .25rem; height: 1.5rem; left: 3.25rem; width: 1.5rem; }
        [data-top='edge'] .redraw svg { height: .8125rem; width: .8125rem; }
        [data-top='none'] { padding-left: 1rem !important; }
    }
    [data-top] { background: var(--background) !important; border-top-color: transparent !important; }
    [data-top='none'] [data-picture] { display: none !important; }
`

const add_css = ( page, css ) => page.head.append( Object.assign( page.createElement( `style` ), { textContent: css } ) )

/**
 * Fills every picture in a frozen page.
 * @param {Document} page
 * @param {{ style: string, scheme: string }} look
 */
const apply_look = ( page, { style, scheme } ) => {
    page.querySelectorAll( `[data-picture][data-repo]` ).forEach( frame => {
        const { repo } = frame.dataset
        const moving = `moving` in frame.dataset && !matchMedia( `(prefers-reduced-motion: reduce)` ).matches
        frame.querySelector( `img` ).src = picture( style, scheme, repo, moving )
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
 * The top of a thread, without its color.
 * @param {Document} page
 * @param {string} version - `today`, `square`, `edge` or `none`
 */
const apply_header = ( page, version ) => {
    if( version === `today` ) return
    const headers = [ ...page.querySelectorAll( `header` ) ].filter( header => header.querySelector( `[data-picture]` ) )
    headers.forEach( header => {
        header.dataset.top = version
        // A phone has no room for the button: there the picture itself opens the panel
        if( version === `none` || !header.querySelector( `:scope > [data-picture]` ) || header.hasAttribute( `data-slim` ) ) return
        header.append( Object.assign( page.createElement( `button` ), { className: `redraw`, type: `button`, title: `Change picture`, innerHTML: icon( `refresh` ) } ) )
    } )
}
