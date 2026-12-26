// The options themselves: what each pick changes on the real app's markup. Runs inside every preview.

const LOOK_CSS = `
    [data-size] > [data-avatar], [data-size] > [data-avatar] > [data-picture] { transition: none; }

    /* Same place, larger: the badges keep their size, so they cover less */
    [data-size='medium'] > [data-avatar] > [data-picture] { height: 3rem !important; width: 3rem !important; }
    [data-size='large'] > [data-avatar] > [data-picture] { border-radius: 0.75rem; height: 4rem !important; width: 4rem !important; }
    [data-size='large'] { gap: 0.75rem !important; }
    :is([data-size='medium'], [data-size='large']) > [data-avatar] > :not([data-picture]) { bottom: -0.125rem !important; }
    [data-size='medium'] { gap: 0.625rem !important; }

    /* Up to the card's own edges, as tall as the card. The text brings the padding */
    :is([data-size='side'], [data-size='slim']) { align-self: stretch; padding-bottom: 0 !important; padding-left: 0 !important; padding-top: 0 !important; }
    :is([data-size='side'], [data-size='slim']) > :not([data-avatar]) { padding-bottom: 0.3125rem; padding-top: 0.3125rem; }
    :is([data-size='side'], [data-size='slim']) > [data-avatar] { align-self: stretch; min-height: 4rem; width: 4rem; }
    :is([data-size='side'], [data-size='slim']) > [data-avatar] > [data-picture] { border-radius: 0.5625rem 0 0 0.5625rem; height: 100% !important; inset: 0; position: absolute; width: 100% !important; }
    header:is([data-size='side'], [data-size='slim']) > [data-avatar] > [data-picture] { border-bottom-left-radius: 0; }
    [data-size='side'] { gap: 0.75rem !important; }
    [data-size='slim'] { gap: 0.625rem !important; }

    /* Badges inside the picture, off its edges */
    :is([data-size='side'], [data-size='slim']) > [data-avatar] > :last-child:not([data-picture], [data-agent]) { bottom: 0.25rem; right: 0.25rem; }
    :is([data-size='side'], [data-size='slim']) > [data-avatar] > [data-agent] { bottom: 0.3125rem !important; left: 0.3125rem !important; }

    /* The same, no taller than a card is today */
    [data-size='slim'] > [data-avatar] { min-height: 3.0625rem; width: 3.25rem; }
    [data-size='slim'] > [data-avatar] > :last-child:not([data-picture], [data-agent]) { bottom: 0.1875rem; right: 0.1875rem; }
    [data-size='slim'] > [data-avatar] > [data-agent] { bottom: 0.1875rem !important; left: 0.1875rem !important; }

    /* Off the picture, onto the line under the title */
    .shared { align-items: center; display: flex; gap: 0.375rem; }
    .moved { flex-shrink: 0; position: static !important; }
    svg.moved { box-shadow: none !important; height: 0.8125rem !important; width: 0.8125rem !important; }
    span.moved { box-shadow: none !important; height: 1.125rem !important; width: 1.125rem !important; }
`

/**
 * Turns today's frozen board into the picked look.
 * @param {Document} page
 * @param {{ size: string, badges: string }|null} look - null = today
 */
const apply_look = ( page, look ) => {

    if( !look ) return
    const style = page.createElement( `style` )
    style.textContent = LOOK_CSS
    page.head.append( style )

    for( const avatar of page.querySelectorAll( `[data-columns] [data-avatar]` ) ) {

        const line = avatar.parentNode
        line.dataset.size = look.size

        const agent = avatar.querySelector( `:scope > [data-agent]` )
        const status = avatar.querySelector( `:scope > :last-child` )

        // A group's heading has no agent, and its repository no line to share yet
        let where = line.querySelector( `[data-where]` )
        if( !where ) {
            const repo = line.querySelector( `[data-repo-pill]` )
            where = page.createElement( `span` )
            where.className = `shared`
            repo.before( where )
            where.append( repo )
        }

        if( look.badges !== `both` && agent ) {
            agent.classList.add( `moved` )
            where.prepend( agent )
        }
        if( look.badges === `none` ) {
            status.classList.add( `moved` )
            where.prepend( status )
        }
    }
}

/**
 * Leaves only the given cards on the page, in this order.
 * @param {Document} page
 * @param {string[]} ids - Thread ids
 */
const keep_cards = ( page, ids ) => {
    const cards = ids.map( id => page.querySelector( `[data-columns] [data-thread='${ id }']` ) )
    const column = cards[ 0 ].parentNode
    column.replaceChildren( ...cards )
    column.classList.add( `kept` )
    const style = page.createElement( `style` )
    style.textContent = `body * { visibility: hidden; } .kept, .kept * { visibility: visible; } .kept { background: var(--background); inset: 0; padding: 0.75rem !important; position: fixed !important; }`
    page.head.append( style )
}
