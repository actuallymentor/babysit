// What the picks change on the real app's markup. Runs inside every preview.

// Hues that stay clear of the status colors: no red, no gold (they mean trouble or "needs you")
const HUES = { babysit: 245, couchcaster: 340, dolist: 135, mentie: 295, airier: 180 }

const LOOK_CSS = `
    [data-repo] { --repo: oklch(58% var(--c, 0.13) var(--h)); --repo-text: oklch(44% var(--c, 0.11) var(--h)); }
    html[data-theme='dark'] [data-repo] { --repo: oklch(72% var(--c, 0.13) var(--h)); --repo-text: oklch(82% var(--c, 0.09) var(--h)); }
    [data-repo-pill]::before { background: var(--repo) !important; }

    /* The edge: on the card itself, so a group has one for all its agents */
    :is([data-mark='edge'], [data-mark='wash']) [data-card], [data-everywhere] [data-row] { overflow: hidden; position: relative; }
    :is([data-mark='edge'], [data-mark='wash']) [data-card]::after, [data-everywhere] [data-row]::after { background: var(--repo); content: ''; inset: 0 auto 0 0; pointer-events: none; position: absolute; width: 4px; z-index: 2; }
    [data-everywhere] [data-row]::after { border-radius: 2px; inset-block: 3px; width: 3px; }
    :is([data-mark='edge'], [data-mark='wash']) [data-card] [data-repo-pill] { color: var(--repo-text); font-weight: 600; }
    :is([data-mark='edge'], [data-mark='wash']) [data-card] [data-repo-pill]::before { content: none; }
    [data-mark='wash'] [data-card] { background: color-mix(in oklab, var(--repo) 11%, var(--surface)) !important; }
    [data-mark='wash'] [data-card] :is(header, [data-thread], a, div) { background-color: transparent !important; }

    [data-mark='label'] [data-card] [data-repo-pill] { background: color-mix(in oklab, var(--repo) 20%, var(--surface)); border-radius: 99px; color: var(--repo-text); font-weight: 600; justify-self: start; padding: 0 .5rem; }
    [data-mark='label'] [data-card] [data-repo-pill]::before { content: none; }

    /* One block per repository: its name once on top, a line down the side */
    .block { border-left: 3px solid var(--repo); border-radius: 2px; display: grid; gap: .5rem; padding-left: .625rem; }
    .block > h4 { color: var(--repo-text); display: flex; font: 600 .875rem/1.3 'Nunito Variable', sans-serif; gap: .375rem; margin: 0; }
    .block > h4 i { color: var(--muted); font-style: normal; font-weight: 400; }
    .block [data-repo-pill] { display: none !important; }
    .block [data-repo-pill] + *::before { content: none !important; }

    /* Beyond the board */
    [data-everywhere] [data-row] [data-repo-name] { color: var(--repo-text) !important; }
    [data-everywhere] header[data-repo] { border-top-color: var(--repo) !important; }
    [data-everywhere] header [data-folder] { color: var(--repo-text); font-weight: 600; }
    header[data-repo] { border-top-color: transparent; }

    /* Tap a name: only its repository */
    [data-out] { display: none !important; }
    [data-tap] :is([data-card] [data-repo-pill], .block > h4) { cursor: pointer; }
    [data-tap] [data-card] [data-repo-pill]:hover { text-decoration: underline; }
    .only { align-items: center; display: flex; font: 400 .9375rem/1.4 'Nunito Variable', sans-serif; gap: .375rem; grid-column: 1 / -1; margin: .25rem 0; }
    .only b { color: var(--repo-text); }
    .only button { background: none; border: 1px solid var(--border); border-radius: 99px; color: var(--text); cursor: pointer; font: inherit; margin-left: .5rem; min-height: 2rem; padding: 0 .75rem; }

    /* Point at a card: the rest of its repository stays, the others step back */
    [data-spot] :is([data-card], [data-row]) { transition: opacity 160ms ease; }
    [data-spot='on'] :is([data-card], [data-row]):not([data-lit]) { opacity: .3; }
    @media (prefers-reduced-motion: reduce) { [data-spot] :is([data-card], [data-row]) { transition: none; } }
`

const add_css = ( page, css ) => page.head.append( Object.assign( page.createElement( `style` ), { textContent: css } ) )

const board_of = page => page.querySelector( `[data-columns]` )

/**
 * Shows a frozen page with one way of telling repositories apart.
 * @param {Document} page
 * @param {Object} look
 * @param {string} look.mark - `today`, `dots`, `edge`, `wash`, `label` or `sections`
 * @param {string} [look.reach=`board`] - `board`, or `all`: thread list and thread page too
 * @param {string} [look.spot=`no`] - `yes`: pointing at a card dims other repositories; `tap`: its name shows only its own
 */
const apply_look = ( page, { mark, reach = `board`, spot = `no` } ) => {

    if( mark === `today` ) return
    const root = page.documentElement
    root.dataset.mark = mark
    if( spot === `tap` ) root.dataset.tap = ``
    if( reach === `all` ) root.dataset.everywhere = ``

    page.querySelectorAll( `header` ).forEach( header => {
        if( !header.querySelector( `h1` ) || !page.querySelector( `[data-transcript]` ) ) return
        header.dataset.repo = `babysit`
        const folder = [ ...header.querySelectorAll( `span` ) ].find( span => /^me\//.test( span.textContent ) )
        if( folder ) folder.dataset.folder = ``
    } )
    page.querySelectorAll( `[data-repo]` ).forEach( node => {
        const { repo } = node.dataset
        node.style.setProperty( `--h`, HUES[ repo ] )
        if( node.matches( `header` ) ) return
        if( node.parentNode.closest( `[data-group]` ) ) return
        node.dataset[ node.closest( `[data-columns]` ) ? `card` : `row` ] = ``
    } )

    // Blocks keep the column's own order: a repository comes where its first card was
    if( mark === `sections` ) for( const column of new Set( [ ...page.querySelectorAll( `[data-card]` ) ].map( card => card.parentNode ) ) ) {
        const blocks = new Map()
        for( const card of [ ...column.querySelectorAll( `:scope > [data-card]` ) ] ) {
            const { repo } = card.dataset
            if( !blocks.has( repo ) ) {
                const block = page.createElement( `div` )
                block.className = `block`
                block.style.cssText = card.style.cssText
                block.dataset.repo = repo
                card.before( block )
                blocks.set( repo, block )
            }
            blocks.get( repo ).append( card )
        }
        blocks.forEach( ( block, repo ) => {
            const count = block.children.length
            block.insertAdjacentHTML( `afterbegin`, `<h4>${ repo } <i>${ count }</i></h4>` )
        } )
    }

    if( spot === `tap` && page.querySelector( `[data-card]` ) ) {
        const all = [ ...page.querySelectorAll( `[data-card], .block` ) ]
        const counts = [ ...board_of( page ).querySelectorAll( `*` ) ].filter( node => !node.children.length && /^[\w ]+· \d+$/.test( node.textContent ) ).map( node => ( { node, text: node.textContent } ) )
        const bar = Object.assign( page.createElement( `p` ), { className: `only` } )
        const only = repo => {
            all.forEach( node => node.toggleAttribute( `data-out`, Boolean( repo ) && node.dataset.repo !== repo ) )
            bar.remove()
            counts.forEach( ( { node, text } ) => {
                let column = node
                while( !column.querySelector( `[data-card]` ) ) column = column.parentNode
                node.textContent = repo ? text.replace( /\d+$/, column.querySelectorAll( `[data-card]:not([data-out])` ).length ) : text
            } )
            if( !repo ) return
            bar.innerHTML = `Only <b>${ repo }</b><button type="button">Show all</button>`
            bar.dataset.repo = repo
            bar.style.setProperty( `--h`, HUES[ repo ] )
            page.querySelector( `h1` ).parentNode.append( bar )
        }
        page.addEventListener( `click`, event => {
            if( event.target.closest( `.only button` ) ) return only()
            const name = event.target.closest( `[data-card] [data-repo-pill], .block > h4` )
            if( name ) only( name.closest( `[data-repo]` ).dataset.repo )
        } )
    }

    if( spot === `yes` ) {
        root.dataset.spot = ``
        const all = [ ...page.querySelectorAll( `[data-card], [data-row]` ) ]
        const light = repo => {
            root.dataset.spot = repo ? `on` : ``
            all.forEach( node => node.toggleAttribute( `data-lit`, node.dataset.repo === repo ) )
        }
        page.addEventListener( `pointerover`, event => light( event.target.closest( `[data-card], [data-row]` )?.dataset.repo ) )
        root.addEventListener( `pointerleave`, () => light() )
    }

}

/** Leaves only the board's cards on the page. */
const keep_cards = page => {
    const first = page.querySelector( `[data-columns] .block, [data-columns] [data-thread], [data-columns] [data-group]` )
    const column = first.parentNode
    column.classList.add( `kept` )
    add_css( page, `body * { visibility: hidden; } .kept, .kept * { visibility: visible; } .kept { background: var(--background); inset: 0; overflow: hidden !important; padding: 0.75rem !important; position: fixed !important; }` )
}
