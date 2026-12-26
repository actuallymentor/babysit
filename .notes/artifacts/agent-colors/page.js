const $ = ( query, root = document ) => root.querySelector( query )

// ── The choices ─────────────────────────────────────────────────────

const DECISIONS = [
    {
        id: `mark`, title: `1. How does a card show its agent?`, screens: [ `board` ], today: true, gallery: true,
        text: `The status icon stays as it is in every option. The thread list on the left changes along; question 2 asks whether it should.`,
        why: `★ is your own idea. You can spot an agent while you scan a column, and cards get no extra parts. If the colors turn out hard to tell apart, a logo can still be added later.`,
        more: `A card opened with its arrow already names the agent in words. Folded cards don't, and that is the gap this fills. The logos are the products' own, drawn in one color.`,
        options: [
            { id: `edge`, star: true, name: `Colored edge`, pro: `Easy to spot while you scan, and nothing is added to the card`, con: `Idle cards get a bright edge too, so busy ones stand out less. Blue and purple are the closest pair`, info: `Idle and snoozed cards have no edge today. If most of your threads run Claude, most edges are orange, often beside a yellow “needs you” icon.` },
            { id: `both`, name: `Colored edge and logo`, pro: `Also works when you don't see colors well, or forget which is which`, con: `Shows the agent twice, and titles get a little less room`, info: `The same edge, plus a 16px logo in the same color before the arrow. Rows in a group card get only the edge, because they already say the agent's name.` },
            { id: `logo`, name: `Logo only`, pro: `No edge at all, and the logos line up in a column`, con: `Stands out less than an edge while you scan, and titles get a little less room`, info: `The 16px logo before the arrow, without the colored edge. Rows in a group card only have the agent's name, as today.` },
            { id: `badge`, name: `Logo on the status icon`, pro: `Status and agent together, always in the same place`, con: `The logo is tiny and covers a corner of the status icon`, info: `A 13px logo on the lower right corner of the status icon, without the colored edge. Rows in a group card get it too.` },
            { id: `word`, name: `The agent's name`, pro: `Nothing to learn: it says “Claude”`, con: `You have to read each one, and it shortens titles in the thread list`, info: `The name follows the repository and the time in the same gray text, without the colored edge.` },
        ],
    },
    {
        id: `where`, title: `2. Does the thread list change too?`, screens: [ `board`, `list` ], today: true,
        text: `The thread list, left of the board on a desktop and a page of its own on a phone, has the same colored edges. They also show the status today. The preview uses your pick from question 1, or ★ until you pick.`,
        why: `★ is both. On a desktop the list and the board are side by side, so both should show the agent in the same way.`,
        more: `A group's heading in the list has a row of small dots, one per agent. They keep showing the status in both options, because you see nothing else of the group's status when its rows are out of view.`,
        options: [
            { id: `all`, star: true, name: `Board and thread list`, pro: `A thread looks the same in both places`, con: `The list loses its status colors at the edge, so only the icons show what needs you`, info: `Every row in the list gets the sign you pick in question 1. A logo stands at the end of the row, and a name before the repository.` },
            { id: `board`, name: `Board only`, pro: `The list keeps its status colors, and stays as you know it`, con: `Edges in the list still mean status. If the board has edges too, those mean something else`, info: `Nothing in the thread list changes.` },
        ],
    },
]

const star_of = decision => decision.options.find( option => option.star ).id
const STARS = Object.fromEntries( DECISIONS.map( decision => [ decision.id, star_of( decision ) ] ) )

const answers = { picks: {}, comments: {}, general: `` }
const look_now = () => ( { ...STARS, ...answers.picks } )

// ── Previews ────────────────────────────────────────────────────────

const DEVICES = {
    desktop: { label: `Desktop`, width: 1440, height: 900, side: 368 },
    phone: { label: `Phone`, width: 390, height: 844, side: 0 },
}
const SCREENS = { board: `Board`, list: `Thread list` }

/** One whole screen of the real app, frozen, with a look applied. Taps do nothing, scrolling works. */
const frame_html = ( screen, device, look, theme, first = [] ) => {
    const { html, css } = SNAPSHOTS[ screen ][ device ]
    return `<!DOCTYPE html><html lang="en" data-theme="${ theme }"><head><meta name="viewport" content="width=device-width"><style>
        @font-face { font-family: 'Nunito Variable'; src: url(nunito.woff2); font-weight: 200 1000; }
        @font-face { font-family: 'Montserrat'; src: url(montserrat.woff2); font-weight: 100 900; }
        ${ css }
        </style><script src="look.js"><\/script></head><body><div id="root">${ html }</div><script>
        for( const type of [ 'click', 'submit', 'contextmenu', 'dragstart' ] ) addEventListener( type, event => event.preventDefault(), true )
        apply_look( document, ${ JSON.stringify( look || null ) } )
        ${ first.map( id => `document.querySelector( "[data-columns] [data-group]" ).before( document.querySelector( "[data-columns] [data-thread='${ id }']" ) )` ).join( `;` ) }
        document.querySelectorAll( '[data-top]' ).forEach( node => { node.scrollTop = node.dataset.top } )
        <\/script></body></html>`
}

// On a phone, start with the preview that fits
const first_device = innerWidth < 700 ? `phone` : `desktop`

const stages = {
    ...Object.fromEntries( DECISIONS.map( decision => [ decision.id, { screen: decision.screens.at( -1 ), device: first_device, show: star_of( decision ) } ] ) ),
}

// What each stage last drew
const painted = {}

const paint_stage = id => {

    const root = $( `[data-stage='${ id }']` )
    const stage = stages[ id ]
    // A desktop shows the thread list beside the board: one screen for both
    const screen = SNAPSHOTS[ stage.screen ][ stage.device ] ? stage.screen : `board`
    const decision = DECISIONS.find( entry => entry.id === id )
    const { width, height, side } = DEVICES[ stage.device ]

    const look = look_now()
    const today = { id: `today`, name: `Today` }
    const views = [ ...decision.today ? [ today ] : [], ...decision.options.map( option => ( { id: option.id, name: `${ option.star ? `★ ` : `` }${ option.name }`, look: { ...look, [ id ]: option.id, touch: stage.device === `phone` } } ) ) ]
    const current = views.find( view => view.id === stage.show ) || views[ 0 ]
    const seg = ( kind, label, entries, active ) => entries.length < 2 ? `` : `<div class="seg" role="group" aria-label="${ label }">${ entries.map( ( [ value, name ] ) => `<button type="button" data-${ kind }="${ value }" aria-pressed="${ value === active }">${ name }</button>` ).join( `` ) }</div>`
    const { screens } = decision

    // Real size, shrunk only when the page is narrower. On a phone the sidebar is left out to keep it readable
    const room = root.clientWidth
    const crop = room < 700 && id !== `where` ? side : 0
    const scale = Math.min( 1, room / ( width - crop ) )

    // Nothing changed: leave the preview where you scrolled it to
    const html = frame_html( screen, stage.device, current.look, document.documentElement.dataset.theme )
    const key = [ current.id, room, html ].join()
    if( painted[ id ] === key ) return
    painted[ id ] = key

    const notes = [ scale < 1 && `Shown at ${ Math.round( scale * 100 ) }% of its real size.`, crop && `The sidebar is left out to save space.` ].filter( Boolean ).join( ` ` )

    root.innerHTML = `<div class="bar">
        ${ seg( `show`, `Version`, views.map( view => [ view.id, view.name ] ), current.id ) }
        ${ stage.device === `phone` ? seg( `screen`, `Screen`, screens.map( key => [ key, SCREENS[ key ] ] ), screen ) : `` }
        ${ seg( `device`, `Device`, Object.entries( DEVICES ).map( ( [ key, { label } ] ) => [ key, label ] ), stage.device ) }
    </div>
    <div class="shots"><div class="box" style="height:${ height * scale }px;overflow:hidden;width:${ ( width - crop ) * scale }px">
        <div class="device" style="height:${ height }px;transform:translateX(${ -crop * scale }px) scale(${ scale });width:${ width }px"><iframe title="Preview: ${ current.name }, ${ SCREENS[ screen ] }, ${ DEVICES[ stage.device ].label }"></iframe></div>
    </div></div>${ notes && `<p class="mut">${ notes }</p>` }`
    $( `iframe`, root ).srcdoc = html
}

const paint_all = () => Object.keys( stages ).forEach( paint_stage )

// ── Decisions ───────────────────────────────────────────────────────

// Every version side by side at real size: the top of the board on a phone
// One card per agent on top, so every color is in view
const ONE_EACH = [ `th-stuck`, `th-done`, `th-dry` ]
const GALLERY = { width: 390, height: 560 }
const gallery_html = () => `<div class="gallery"></div>`
const paint_gallery = () => {
    const { theme } = document.documentElement.dataset
    const { options } = DECISIONS[ 0 ]
    $( `.gallery` ).innerHTML = [ { name: `Today` }, ...options ].map( ( { id, name, star } ) => `<figure><figcaption><b>${ star ? `★ ` : `` }${ name }</b></figcaption><iframe title="${ name }, top of the board" width="${ GALLERY.width }" height="${ GALLERY.height }"></iframe></figure>` ).join( `` )
    document.querySelectorAll( `.gallery iframe` ).forEach( ( frame, index ) => { frame.srcdoc = frame_html( `board`, `phone`, index ? { mark: options[ index - 1 ].id, where: `all`, touch: true } : null, theme, ONE_EACH ) } )
}

// Which color is whose, on both themes
document.head.append( Object.assign( document.createElement( `style` ), { textContent: AGENT_CSS } ) )
$( `#legend` ).innerHTML = Object.entries( AGENT_NAMES ).map( ( [ agent, name ] ) => `<li data-agent="${ agent }">${ logo( agent ) }${ name }</li>` ).join( `` )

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
    ${ decision.gallery ? gallery_html() : `` }
    <div class="options">${ decision.options.map( option_html ).join( `` ) }</div>
    <p class="mut">Click an option above to choose it. The buttons below only switch the preview.</p>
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

    const tab = event.target.closest( `[data-device], [data-show], [data-screen]` )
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
    const text = [ `Agent colors on cards`, ...DECISIONS.map( decision => `${ decision.title } ${ name_of( decision ) || `(not picked)` }${ answers.comments[ decision.id ] ? `. Comment: ${ answers.comments[ decision.id ] }` : `` }` ), answers.general && `Anything else: ${ answers.general }` ].filter( Boolean ).join( `\n` )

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
    paint_gallery()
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
paint_gallery()
paint_all()
