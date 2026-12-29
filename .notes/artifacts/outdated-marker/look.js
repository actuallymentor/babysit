// The marker, laid over the frozen app. Runs inside each preview.
// `look`: mark (icon | version | dot | word | none), when (any | three), tap (restart | info), tip

// What the sample threads run; the server has LATEST
const LATEST = `2.85.0`
const RUNS = {
    'th-ask': `2.83.1`, 'th-grp-claude': `2.84.0`, 'th-grp-codex': `2.84.0`, 'th-grp-agy': `2.84.0`, 'th-stuck': `2.79.0`,
    'th-done': `2.84.0`, 'th-dry': `2.81.1`, 'th-run': `2.82.0`, 'th-frozen': `2.72.0`, 'th-parked': `2.76.0`, 'th-wait': `2.84.0`,
}

const STYLE = `
    .o-mark { align-items: center; color: var(--primary); display: inline-flex; flex-shrink: 0; font-size: .75rem; font-weight: 400; gap: .25rem; line-height: 1.25; white-space: nowrap; }
    .o-mark svg { flex-shrink: 0; height: .875rem; width: .875rem; }
    .o-version { color: var(--muted); font-variant-numeric: tabular-nums; }
    [data-where] .o-version::before { content: '·'; margin-right: .125rem; }
    .o-word { background: var(--soft); border-radius: 99px; color: var(--primary); font-weight: 600; padding: .0625rem .5rem; }
    p .o-mark { margin: 0 .125rem 0 .25rem; vertical-align: -.125em; }
    p .o-version, p .o-word { vertical-align: baseline; }
    .o-dot { background: var(--accent); border-radius: 99px; box-shadow: 0 0 0 2px var(--behind, var(--surface)); height: .625rem; position: absolute; right: -.1875rem; top: -.1875rem; width: .625rem; z-index: 1; }
    :root[data-theme='light'] .o-dot { background: var(--primary); }
    .o-dot[data-inline] { box-shadow: none; position: static; }
    .o-head { background: none; border: 0; border-radius: .375rem; color: var(--primary); cursor: pointer; font: inherit; gap: .3rem; padding: 0; position: relative; }
    .o-head u { text-decoration-color: color-mix(in srgb, currentColor 45%, transparent); text-underline-offset: 3px; }
    .o-tip { background: var(--surface); border: 1px solid var(--line); border-radius: .625rem; box-shadow: 0 8px 24px rgb(0 0 0 / 18%); color: var(--text); font-size: .875rem; left: 0; line-height: 1.45; padding: .625rem .75rem; position: absolute; text-align: left; top: calc(100% + 8px); white-space: normal; width: min(17rem, 80vw); z-index: 70; }
`

const ARROW = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="m16 12-4-4-4 4"/><path d="M12 16V8"/></svg>`

const parts = version => version.split( `.` ).map( Number )

/** Old enough to be marked? */
const is_old = ( version, when ) => {
    if( !version || version === LATEST ) return false
    const [ [ major, minor ], [ latest_major, latest_minor ] ] = [ parts( version ), parts( LATEST ) ]
    return when === `any` || major < latest_major || latest_minor - minor >= 3
}

const node_of = html => {
    const holder = document.createElement( `template` )
    holder.innerHTML = html
    return holder.content.firstElementChild
}

const says = version => `Runs Babysit ${ version }. The server has ${ LATEST }. Restart the thread to update it.`

// On a card, a group's row and a line in the thread list
const small_mark = ( mark, version ) => node_of( {
    icon: `<span class="o-mark" title="${ says( version ) }">${ ARROW }</span>`,
    version: `<span class="o-mark o-version" title="${ says( version ) }">v${ version.replace( /\.0$/, `` ) }</span>`,
    word: `<span class="o-mark o-word" title="${ says( version ) }">Old version</span>`,
    dot: `<span class="o-dot" title="${ says( version ) }"></span>`,
}[ mark ] )

// In the open thread there is room for words
const head_mark = ( mark, version ) => ( {
    icon: `${ ARROW }<u>Old version</u>`,
    version: `<u>Babysit ${ version }</u>`,
    word: `<span class="o-mark o-word">Old version</span>`,
    dot: `<span class="o-dot" data-inline></span><u>Old version</u>`,
}[ mark ] )

const mark_threads = ( { mark, when } ) => document.querySelectorAll( `[data-thread]` ).forEach( node => {

    const version = RUNS[ node.dataset.thread ]
    if( !is_old( version, when ) ) return
    const badge = small_mark( mark, version )

    // The dot sits on the corner of the picture: the logo on a card, the state elsewhere
    if( mark === `dot` ) {
        const spot = node.querySelector( `[data-logo]` ) || node.querySelector( `[data-state]:not( li )` )
        if( getComputedStyle( spot ).position === `static` ) spot.style.position = `relative`
        spot.style.overflow = `visible`
        return spot.append( badge )
    }

    const where = node.querySelector( `[data-where]` )
    if( where ) return where.append( badge )
    node.querySelector( `strong` ).after( badge )

} )

const mark_header = ( { mark, when, tip } ) => {
    const meta = document.querySelector( `[data-folder]` )?.parentNode
    const version = RUNS[ `th-run` ]
    if( !meta || !is_old( version, when ) ) return
    const item = node_of( `<span><button class="o-mark o-head" type="button" tabindex="-1">${ head_mark( mark, version ) }</button></span>` )
    if( tip ) item.firstChild.append( node_of( `<span class="o-tip">${ says( version ) }</span>` ) )
    meta.append( item )
}

window.apply_look = look => {

    document.head.append( node_of( `<style>${ STYLE }</style>` ) )

    // A frozen window has lost its place above the page: open it again
    const dialog = document.querySelector( `dialog[open]` )
    if( dialog ) {
        dialog.removeAttribute( `open` )
        dialog.showModal()
        document.activeElement?.blur()
    }

    if( look.mark === `none` ) return
    mark_threads( look )
    mark_header( look )

}
