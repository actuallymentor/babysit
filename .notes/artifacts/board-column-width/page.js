const $ = ( query, root = document ) => root.querySelector( query )

// ── The choices ─────────────────────────────────────────────────────

const DECISIONS = [
    {
        id: `width`, title: `1. How narrow may a column get?`, devices: [ `landscape`, `desktop` ],
        text: `This is the width where columns stop shrinking and the board starts to scroll sideways.`,
        why: `★ is 320px. None of the sample titles is cut off on a tablet, and you swipe about half as far as with 360px.`,
        more: `The swipe distances are for a 1180px wide tablet with the sidebar open. Hide the sidebar and all three columns fit at 320px. The width grows along with the text size you set in the app.`,
        options: [
            { id: `280`, name: `280px`, pro: `Shortest swipe: 31px. A 1280px laptop does not scroll`, con: `Columns are only 10px wider than today, and 1 of 10 titles is still cut off`, info: `Repo and time stay below the title, as on a sideways tablet today.` },
            { id: `320`, star: true, name: `320px`, pro: `No titles cut off on a tablet (today 3 of 10), because repo and time stay below the title`, con: `You swipe 151px to see all of Idle, and a 1280px laptop scrolls by 77px`, info: `This needs a small change to the card, or repo and time would move beside the title at this width and cut off 7 of 10 titles. A 1440px desktop looks exactly as it does now: its columns are 336px wide, with everything on one line.` },
            { id: `360`, name: `360px`, pro: `Shorter cards: repo and time sit beside the title`, con: `4 of 10 titles are cut off by the repo and time beside them, you swipe 271px, and even a 1440px desktop scrolls`, info: `On the desktop the last 72px of Idle fall off the edge while the sidebar is open.` },
        ],
    },
    {
        id: `upright`, title: `2. What should an upright tablet show?`, devices: [ `tablet` ],
        text: `Held upright with the sidebar open, a tablet shows no columns today. Needs you, Working and Idle sit under each other in one long page. With the sidebar hidden it already shows three columns, so this choice is about the open sidebar.`,
        why: `★ is “Columns, swipe sideways”. You asked for sideways scrolling on tablets, and this gives you the same board whichever way you hold it.`,
        more: `An 820px tablet has 532px for the board while the sidebar is open. Hide the sidebar and the columns scroll sideways whatever you pick here. You can snooze a thread by dragging its card onto Idle. When Idle is off screen, the card's menu does the same.`,
        options: [
            { id: `scroll`, star: true, name: `Columns, swipe sideways`, pro: `Same board both ways, and Working is one swipe away however long Needs you gets`, con: `Only Needs you is fully in view. You see part of Working and nothing of Idle until you swipe`, info: `Needs you is the first column, so what waits for you is on screen right away.` },
            { id: `stack`, name: `Keep the stack, as today`, pro: `Wide cards, and a short board fits on one screen without swiping`, con: `With many threads, Working and Idle end up far down the page`, info: `Only boards wider than 736px get the scrolling columns, such as a sideways tablet.` },
        ],
    },
]

const star_of = decision => decision.options.find( option => option.star ).id
const STARS = Object.fromEntries( DECISIONS.map( decision => [ decision.id, star_of( decision ) ] ) )

const answers = { picks: {}, comments: {}, general: `` }
const look_now = () => ( { ...STARS, ...answers.picks } )

// ── Previews ────────────────────────────────────────────────────────

const DEVICES = {
    landscape: { label: `Tablet, sideways`, width: 1180, height: 820, side: 307 },
    tablet: { label: `Tablet, upright`, width: 820, height: 1180, side: 288 },
    desktop: { label: `Desktop`, width: 1440, height: 900, side: 368 },
}

// 320px columns keep the title on its own line: their cards must count as narrow
const card_css = ( css, look ) => look?.width === `320` ? css.replaceAll( `thread-card (max-width: 17rem)`, `thread-card (max-width: 18.5rem)` ) : css

/** The CSS this change would add; null keeps today's board. */
const board_css = ( device, look ) => !look || device === `tablet` && look.upright === `stack` ? `` : `
    [data-fit] { container-name: none !important; }
    [data-cols] {
        grid-template-columns: repeat(3, minmax(${ look.width / 16 }rem, 1fr)) !important;
        margin: 0 -1rem;
        overflow-x: auto;
        padding: 0 1rem;
    }`

/** One whole screen of the real app, frozen. Taps do nothing, scrolling works. */
const frame_html = ( device, look, theme ) => {
    const { html, css } = SNAPSHOTS[ device ]
    return `<!DOCTYPE html><html lang="en" data-theme="${ theme }"><head><meta name="viewport" content="width=device-width"><style>
        @font-face { font-family: 'Nunito Variable'; src: url(nunito.woff2); font-weight: 200 1000; }
        @font-face { font-family: 'Montserrat Variable'; src: url(montserrat.woff2); font-weight: 100 900; }
        ${ card_css( css, look ) }
        ${ board_css( device, look ) }
        </style></head><body>${ html }<script>
        for( const type of [ 'click', 'submit', 'contextmenu', 'dragstart' ] ) addEventListener( type, event => event.preventDefault(), true )
        document.querySelector( '[data-cols]' ).tabIndex = 0
        <\/script></body></html>`
}

const stages = {
    overview: { device: `landscape`, show: `after` },
    ...Object.fromEntries( DECISIONS.map( decision => [ decision.id, { device: decision.devices[ 0 ], show: star_of( decision ) } ] ) ),
}

// What each stage last drew
const painted = {}

const paint_stage = id => {

    const root = $( `[data-stage='${ id }']` )
    const stage = stages[ id ]
    const decision = DECISIONS.find( entry => entry.id === id )
    const { width, height, side } = DEVICES[ stage.device ]

    // Keeping the stack is today's board, so choice 2 needs no Today of its own
    const look = look_now()
    const views = [
        ...id === `upright` ? [] : [ { id: `today`, name: `Today` } ],
        ...decision
            ? decision.options.map( option => ( { id: option.id, name: `${ option.star ? `★ ` : `` }${ option.name }`, look: { ...look, [ id ]: option.id } } ) )
            : [ { id: `after`, name: `After`, look } ],
    ]
    const current = views.find( view => view.id === stage.show ) || views[ 0 ]

    const seg = ( kind, label, entries, active ) => entries.length < 2 ? `` : `<div class="seg" role="group" aria-label="${ label }">${ entries.map( ( [ value, name ] ) => `<button type="button" data-${ kind }="${ value }" aria-pressed="${ value === active }">${ name }</button>` ).join( `` ) }</div>`
    const devices = decision?.devices || Object.keys( DEVICES )

    // Real size, shrunk only when the page is narrower. On a phone the sidebar is left out to keep the board readable
    const room = root.clientWidth
    const crop = room < 700 ? side : 0
    const scale = Math.min( 1, room / ( width - crop ) )

    // Nothing changed: leave the preview where you scrolled it to
    const html = frame_html( stage.device, current.look, document.documentElement.dataset.theme )
    const key = [ current.id, room, html ].join()
    if( painted[ id ] === key ) return
    painted[ id ] = key

    const notes = [ scale < 1 && `Shown at ${ Math.round( scale * 100 ) }% of its real size.`, crop && `The sidebar is left out to save space.` ].filter( Boolean ).join( ` ` )

    root.innerHTML = `<div class="bar">
        <span class="mut">Preview</span>
        ${ seg( `show`, `Version`, views.map( view => [ view.id, view.name ] ), current.id ) }
        ${ seg( `device`, `Device`, devices.map( key => [ key, DEVICES[ key ].label ] ), stage.device ) }
    </div>
    <div class="shots"><div class="box" style="height:${ height * scale }px;overflow:hidden;width:${ ( width - crop ) * scale }px">
        <div class="device" style="height:${ height }px;transform:translateX(${ -crop * scale }px) scale(${ scale });width:${ width }px"><iframe title="Board preview: ${ current.name }, ${ DEVICES[ stage.device ].label }"></iframe></div>
    </div></div>${ notes && `<p class="mut">${ notes }</p>` }`
    $( `iframe`, root ).srcdoc = html
}

const paint_all = () => Object.keys( stages ).forEach( paint_stage )

// ── Decisions ───────────────────────────────────────────────────────

const option_html = option => `<div class="option" data-option="${ option.id }">
    <button class="pick" type="button" aria-pressed="false">
        <span class="name"><i><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="M20 6 9 17l-5-5"/></svg></i><span>${ option.star ? `<span class="star" title="Recommended">★</span> ` : `` }${ option.name }</span></span>
        <span class="pro">${ option.pro }</span><span class="con">${ option.con }</span>
    </button>
    <details><summary><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/></svg>What this means</summary><p>${ option.info }</p></details>
</div>`

$( `#decisions` ).innerHTML = DECISIONS.map( decision => `<section class="decision" id="d-${ decision.id }" data-decision="${ decision.id }">
    <h2>${ decision.title }</h2>
    <p>${ decision.text }</p>
    <p>${ decision.why }</p>
    <div class="options">${ decision.options.map( option_html ).join( `` ) }</div>
    <div class="stage" data-stage="${ decision.id }"></div>
    <details class="more"><summary>More background</summary><p>${ decision.more }</p></details>
    <label class="field">Comment<textarea data-comment="${ decision.id }" rows="2"></textarea></label>
</section>` ).join( `` )

const name_of = decision => decision.options.find( option => option.id === answers.picks[ decision.id ] )?.name

const paint_picks = () => {
    document.querySelectorAll( `.option` ).forEach( node => {
        const on = answers.picks[ node.closest( `[data-decision]` ).dataset.decision ] === node.dataset.option
        node.dataset.on = on
        $( `.pick`, node ).setAttribute( `aria-pressed`, on )
    } )
    $( `#summary` ).innerHTML = DECISIONS.map( decision => `<li>${ decision.title.replace( /^\d\. /, `` ) } <b>${ name_of( decision ) || `Not picked yet` }</b></li>` ).join( `` )
}

const save = () => parent.postMessage( { type: `babysit:save`, state: answers }, `*` )

const choose = ( id, option ) => {
    answers.picks[ id ] = option
    stages[ id ].show = option
}

const repaint = () => {
    paint_picks()
    paint_all()
    save()
}

// ── Events ──────────────────────────────────────────────────────────

document.addEventListener( `click`, event => {

    const tab = event.target.closest( `[data-device], [data-show]` )
    if( tab ) {
        const { stage } = tab.closest( `[data-stage]` ).dataset
        const [ kind, value ] = Object.entries( tab.dataset )[ 0 ]
        stages[ stage ][ kind ] = value
        paint_stage( stage )
        $( `[data-stage='${ stage }'] [data-${ kind }='${ value }']` )?.focus( { preventScroll: true } )
        return
    }

    const pick = event.target.closest( `.pick` )
    if( !pick ) return
    choose( pick.closest( `[data-decision]` ).dataset.decision, pick.parentNode.dataset.option )
    repaint()
} )

document.addEventListener( `input`, event => {
    const { comment } = event.target.dataset
    if( comment ) answers.comments[ comment ] = event.target.value
    else answers.general = event.target.value
    save()
} )

$( `#stars` ).addEventListener( `click`, () => {
    DECISIONS.filter( decision => !answers.picks[ decision.id ] ).forEach( decision => choose( decision.id, star_of( decision ) ) )
    repaint()
} )

$( `#copy` ).addEventListener( `click`, async () => {
    const text = [ `Board column width`, ...DECISIONS.map( decision => `${ decision.title } ${ name_of( decision ) || `(not picked)` }${ answers.comments[ decision.id ] ? `. Comment: ${ answers.comments[ decision.id ] }` : `` }` ), answers.general && `Anything else: ${ answers.general }` ].filter( Boolean ).join( `\n` )

    // The sandboxed page may not reach the clipboard: fall back to a selectable box
    const copied = await navigator.clipboard?.writeText( text ).then( () => true, () => false )
    if( !copied ) {
        $( `#finish textarea[readonly]` )?.remove()
        const area = Object.assign( document.createElement( `textarea` ), { value: text, rows: 8, readOnly: true } )
        $( `#status` ).before( area )
        area.select()
    }
    $( `#status` ).textContent = copied || document.execCommand( `copy` ) ? `Copied. Still press Submit in Babysit to send your choices.` : `Select the text above and copy it.`
} )

// ── Theme, size, first paint ────────────────────────────────────────

const set_theme = theme => {
    document.documentElement.dataset.theme = theme
    $( `#theme` ).textContent = theme === `dark` ? `Light colors` : `Dark colors`
}
set_theme( matchMedia( `(prefers-color-scheme: dark)` ).matches ? `dark` : `light` )
$( `#theme` ).addEventListener( `click`, () => {
    set_theme( document.documentElement.dataset.theme === `dark` ? `light` : `dark` )
    paint_all()
} )

let width = innerWidth
addEventListener( `resize`, () => {
    // Phones fire resize while the address bar moves: only a new width matters
    if( innerWidth === width ) return
    width = innerWidth
    paint_all()
} )

paint_picks()
paint_all()
