// The working filter, laid over the frozen board. Runs inside each preview.
// `look`: control (icon | words | chips | none), meaning (only | hide), hidden (line | always | silent), open, ticked

const STYLE = `
    .f-anchor { position: relative; }
    .f-btn { align-items: center; background: var(--surface); border: 1px solid var(--border); border-radius: 999px; color: var(--muted); cursor: pointer; display: inline-flex; font: inherit; font-size: .8125rem; gap: .375rem; justify-content: center; min-height: 2rem; padding: 0 .75rem; white-space: nowrap; }
    .f-btn svg { flex-shrink: 0; height: .875rem; width: .875rem; }
    .f-btn:hover { background: var(--hover); }
    .f-btn[data-on='true'] { background: var(--soft); border-color: var(--primary); color: var(--text); font-weight: 600; }
    .f-btn[data-on='true'] svg { color: var(--primary); }
    .f-icon { min-width: 2rem; padding: 0 .5rem; }
    .f-icon svg { height: 1rem; width: 1rem; }
    .f-menu { background: var(--surface); border: 1px solid var(--line); border-radius: .75rem; box-shadow: 0 8px 24px rgb(0 0 0 / 16%); display: grid; min-width: 15rem; padding: .25rem; position: absolute; right: 0; top: calc(100% + 4px); z-index: 70; }
    .f-row { align-items: center; background: none; border: 0; border-radius: .5rem; color: var(--text); cursor: pointer; display: flex; font: inherit; font-size: .9375rem; gap: .625rem; min-height: 2.75rem; padding: 0 .75rem; text-align: left; width: 100%; }
    .f-row:hover { background: var(--hover); }
    .f-row small { color: var(--muted); font-size: .8125rem; font-variant-numeric: tabular-nums; margin-left: auto; padding-left: 1rem; }
    .f-box { align-items: center; border: 1.5px solid var(--border); border-radius: .3rem; display: inline-flex; flex-shrink: 0; height: 1.125rem; justify-content: center; width: 1.125rem; }
    .f-box svg { color: var(--on-primary); height: .8rem; opacity: 0; width: .8rem; }
    [data-on='true'] > .f-box { background: var(--primary); border-color: var(--primary); }
    [data-on='true'] > .f-box svg { opacity: 1; }
    .f-dot { background: oklch(60% .13 var(--hue)); border-radius: 99px; flex-shrink: 0; height: .5rem; width: .5rem; }
    .f-all { border-radius: 0 0 .5rem .5rem; border-top: 1px solid var(--line); color: var(--primary); }
    .f-chips { display: flex; flex: 1 0 100%; flex-wrap: wrap; gap: .5rem; }
    .f-line { background: none; border: 1px dashed var(--border); border-radius: .5rem; color: var(--muted); cursor: pointer; font: inherit; font-size: .875rem; min-height: 2.75rem; padding: .375rem .75rem; text-align: left; width: 100%; }
    .f-line b { color: var(--primary); font-weight: 600; }
    .f-line:hover { background: var(--hover); }
    [hidden] { display: none !important; }
    @media (max-width: 47.99rem) {
        main header { justify-content: space-between; }
        .f-chips { flex-wrap: nowrap; margin: 0 -.75rem; overflow-x: auto; padding: 0 .75rem; }
        .f-chips .f-btn { flex-shrink: 0; min-height: 2.5rem; }
        .f-icon { min-height: 2.5rem; min-width: 2.5rem; }
        .f-words { min-height: 2.5rem; }
    }
`

const svg = path => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ path }</svg>`
const FUNNEL = svg( `<path d="M10 20a1 1 0 0 0 .553.895l2 1A1 1 0 0 0 14 21v-7a2 2 0 0 1 .517-1.341L21.74 4.67A1 1 0 0 0 21 3H3a1 1 0 0 0-.742 1.67l7.225 7.989A2 2 0 0 1 10 14z"/>` )
const DOWN = svg( `<path d="m6 9 6 6 6-6"/>` )
const CHECK = svg( `<path d="M20 6 9 17l-5-5"/>` )

function apply_look( look ) {

    if( look.control === `none` ) return
    document.head.append( Object.assign( document.createElement( `style` ), { textContent: STYLE } ) )

    // ── The board as frozen ─────────────────────────────────────────

    const header = document.querySelector( `[data-columns]` ).parentNode.querySelector( `header` )
    const counts = header.querySelector( `p` )
    const today = counts.textContent
    const columns = [ ...document.querySelectorAll( `[data-columns] > section` ) ].map( section => {
        const heading = section.querySelector( `h2` )
        const cards = [ ...section.children ].filter( node => node.dataset.repoName )
        return { section, heading, cards, title: heading.textContent.split( ` · ` )[ 0 ], needs: section.getAttribute( `aria-label` ) === `Needs you` }
    } )
    const threads_in = card => card.dataset.group ? card.querySelectorAll( `[data-member]` ).length || 1 : 1

    // Repositories on the board, by name
    const repos = new Map()
    columns.flatMap( column => column.cards ).forEach( card => {
        const name = card.dataset.repoName
        const repo = repos.get( name ) || { name, hue: card.style.getPropertyValue( `--hue` ), threads: 0 }
        repo.threads += threads_in( card )
        repos.set( name, repo )
    } )
    const names = [ ...repos.keys() ].sort()

    // ── State ───────────────────────────────────────────────────────

    const only = look.meaning === `only`
    // What has a check mark. Showing only the ticked: none means everything
    let ticked = new Set( look.ticked || ( only ? [] : names ) )
    let open = Boolean( look.open )
    const filtering = () => only ? ticked.size > 0 : ticked.size < names.length
    const shown = name => only ? !ticked.size || ticked.has( name ) : ticked.has( name )
    const reset = () => {
        ticked = new Set( only ? [] : names )
    }

    // ── Drawing ─────────────────────────────────────────────────────

    const place = document.createElement( `div` )
    if( look.control === `chips` ) {
        place.className = `f-chips`
        header.append( place )
    } else {
        place.className = `f-anchor`
        const actions = header.querySelector( `.actions` )
        if( actions ) actions.prepend( place )
        else header.append( place )
    }
    const line = Object.assign( document.createElement( `button` ), { className: `f-line`, type: `button` } )
    line.dataset.f = `all`
    columns.find( column => column.needs ).section.append( line )

    const words = () => {
        const list = names.filter( shown )
        if( !filtering() ) return `All repositories`
        if( !list.length ) return `No repositories`
        return list.length === 1 ? list[ 0 ] : `${ list[ 0 ] } + ${ list.length - 1 }`
    }

    const draw = () => {

        const on = filtering()
        const count = names.filter( shown ).length
        const row = name => `<button type="button" class="f-row" role="menuitemcheckbox" aria-checked="${ ticked.has( name ) }" data-f="${ name }" data-on="${ ticked.has( name ) }"><span class="f-box">${ CHECK }</span><span class="f-dot" style="--hue:${ repos.get( name ).hue }"></span>${ name }<small>${ repos.get( name ).threads }</small></button>`
        const menu = open ? `<div class="f-menu" role="menu" aria-label="Repositories">${ names.map( row ).join( `` ) }${ on ? `<button type="button" class="f-row f-all" data-f="all">Show all repositories</button>` : `` }</div>` : ``
        place.innerHTML = {
            icon: `<button type="button" class="f-btn f-icon" data-f="open" data-on="${ on }" aria-expanded="${ open }" aria-label="Filter by repository" title="Filter by repository">${ FUNNEL }${ on ? count : `` }</button>${ menu }`,
            words: `<button type="button" class="f-btn f-words" data-f="open" data-on="${ on }" aria-expanded="${ open }">${ words() }${ DOWN }</button>${ menu }`,
            chips: names.map( name => `<button type="button" class="f-btn" data-f="${ name }" data-on="${ ticked.has( name ) }" aria-pressed="${ ticked.has( name ) }"><span class="f-dot" style="--hue:${ repos.get( name ).hue }"></span>${ name }</button>` ).join( `` ) + ( on ? `<button type="button" class="f-btn" data-f="all">Show all</button>` : `` ),
        }[ look.control ]

        // Cards, and the space where the next repository starts
        let needs = 0
        let missed = 0
        let live = 0
        columns.forEach( column => {
            let total = 0
            let before = null
            let gap = null
            for( const node of column.section.children ) {
                if( node === column.heading || node === line ) continue
                if( !node.dataset.repoName ) {
                    gap = node
                    gap.hidden = true
                    continue
                }
                const visible = shown( node.dataset.repoName ) || column.needs && look.hidden === `always`
                node.hidden = !visible
                if( !visible ) {
                    if( column.needs ) missed++
                    continue
                }
                if( gap && before && before !== node.dataset.repoName ) gap.hidden = false
                gap = null
                before = node.dataset.repoName
                live += threads_in( node )
                total += column.needs ? 1 : threads_in( node )
            }
            if( column.needs ) needs = total
            column.heading.textContent = `${ column.title } · ${ total }`
        } )
        counts.textContent = on ? `${ needs } ${ needs === 1 ? `needs` : `need` } you · ${ live } shown` : today
        line.hidden = !( look.hidden === `line` && missed )
        line.innerHTML = `${ missed } more ${ missed === 1 ? `needs` : `need` } you in other repositories. <b>Show all</b>`

    }

    // ── Clicks: ours work, the frozen app's do nothing ──────────────

    addEventListener( `click`, event => {
        event.preventDefault()
        event.stopPropagation()
        const action = event.target.closest?.( `[data-f]` )?.dataset.f
        if( action === `open` ) open = !open
        else if( action === `all` ) {
            reset()
            open = false
        } else if( action ) ticked[ ticked.has( action ) ? `delete` : `add` ]( action )
        else if( !event.target.closest?.( `.f-menu` ) ) open = false
        draw()
    }, true )

    draw()

}
