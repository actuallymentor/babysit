const $ = ( query, root = document ) => root.querySelector( query )

// ── The choices ─────────────────────────────────────────────────────

const DECISIONS = [
    {
        id: `size`, title: `1. How big should the picture be?`, today: true,
        why: `★ makes the picture nearly twice as wide, and uses the empty margin around it. Cards get a little taller: about 8 with a short title fit where 10 do today.`,
        more: `Today the picture is 36px wide, and a card with a one-line title is 51px tall. The card counts are for such titles. On a full-side picture the small icons move inside its corners, because it has no margin to stick out into.`,
        options: [
            { id: `side`, star: true, name: `Full side, taller card`, pro: `As wide as “Large square”, on a shorter card and with more room for the title`, con: `About 8 cards fit instead of 10. With a three-line title, about a third of the picture's width is cut off`, info: `64px wide and as tall as the card, right up to its edges. A card with a one-line title grows 15px.` },
            { id: `slim`, name: `Full side, same card height`, pro: `Twice the area of today, and just as many cards on a screen`, con: `Cropped the most on long titles, and narrower than ★`, info: `52px wide and as tall as the card, right up to its edges. Cards with a one-line title stay 51px tall.` },
            { id: `medium`, name: `Medium square`, pro: `Never cropped, and titles keep nearly all their room`, con: `The smallest change. You may still find it small`, info: `48px, in the same place as today. A card with a one-line title grows 9px, so 8 or 9 cards fit instead of 10.` },
            { id: `large`, name: `Large square`, pro: `Never cropped, with rounded corners like a profile picture`, con: `About 7 cards fit instead of 10, and long titles wrap soonest`, info: `64px, in the same place as today. A card with a one-line title grows 25px.` },
        ],
    },
    {
        id: `badges`, title: `2. What sits on top of the picture?`,
        text: `Two small icons cover its lower corners: the agent's logo on the left, the thread's status on the right. These samples use the size you pick in question 1, or ★ until you pick.`,
        why: `★ gives the picture one corner back, and keeps the status where you already look for it.`,
        more: `Icons under the title take room from a long repository name, which is cut off first. In a group card, the stack icon on the picture counts as its status. Once you pick here, the samples in question 1 follow.`,
        options: [
            { id: `status`, star: true, name: `Only the status`, pro: `More of the picture shows, and the status stays easy to spot`, con: `The logo gets a new place, before the repository's name`, info: `The agent's logo moves to the line under the title, in the same color and size.` },
            { id: `both`, name: `Both on the picture`, pro: `Both stay in the same corners as today`, con: `Covers the most of the picture`, info: `The icons keep their size, so on a larger picture they cover a smaller part of it than today.` },
            { id: `none`, name: `Both under the title`, pro: `No icon covers the picture`, con: `The status joins the small text, so it is harder to spot while you scan`, info: `Status and logo both move to the line under the title.` },
        ],
    },
]

const star_of = decision => decision.options.find( option => option.star ).id
const STARS = Object.fromEntries( DECISIONS.map( decision => [ decision.id, star_of( decision ) ] ) )

const answers = { picks: {}, comments: {}, general: `` }
// Question 1 is only about size: the badges stay as today there until you pick
const look_now = id => ( { ...STARS, ...id === `size` && { badges: `both` }, ...answers.picks } )

// ── Previews ────────────────────────────────────────────────────────

const DEVICES = {
    desktop: { label: `Desktop`, width: 1440, height: 900, side: 368 },
    phone: { label: `Phone`, width: 390, height: 844, side: 0 },
}

/** One whole screen of the real app, frozen, with a look applied. Taps do nothing, scrolling works. */
const frame_html = ( device, look, theme, only = null ) => {
    const { html, css } = SNAPSHOTS.board[ device ]
    return `<!DOCTYPE html><html lang="en" data-theme="${ theme }"><head><meta name="viewport" content="width=device-width"><style>
        @font-face { font-family: 'Nunito Variable'; src: url(nunito.woff2); font-weight: 200 1000; }
        @font-face { font-family: 'Montserrat'; src: url(montserrat.woff2); font-weight: 100 900; }
        ${ css }
        </style><script src="look.js"><\/script></head><body><div id="root">${ html }</div><script>
        for( const type of [ 'click', 'submit', 'contextmenu', 'dragstart' ] ) addEventListener( type, event => event.preventDefault(), true )
        apply_look( document, ${ JSON.stringify( look || null ) } )
        ${ only ? `keep_cards( document, ${ JSON.stringify( only ) } )` : `` }
        <\/script></body></html>`
}

// On a phone, start with the preview that fits
const first_device = innerWidth < 700 ? `phone` : `desktop`

const stage = { device: first_device, show: `after` }

// What each frame last loaded
const painted = new Map()

const seg = ( kind, label, entries ) => `<div class="seg" role="group" aria-label="${ label }">${ entries.map( ( [ value, name ] ) => `<button type="button" data-${ kind }="${ value }">${ name }</button>` ).join( `` ) }</div>`

$( `#board` ).innerHTML = `<div class="bar">
    ${ seg( `show`, `Version`, [ [ `today`, `Today` ], [ `after`, `With your choices` ] ] ) }
    ${ seg( `device`, `Device`, Object.entries( DEVICES ).map( ( [ key, { label } ] ) => [ key, label ] ) ) }
</div>
<div class="shots"><div class="box"><div class="device"><iframe title="Preview of the whole board"></iframe></div></div></div>
<p class="mut"></p>`

/** Real size, shrunk only when the page is narrower. On a phone the sidebar is left out to keep it readable. */
const fit_board = () => {
    const root = $( `#board` )
    const { width, height, side } = DEVICES[ stage.device ]
    const room = root.clientWidth
    const crop = room < 700 ? side : 0
    const scale = Math.min( 1, room / ( width - crop ) )
    Object.assign( $( `.box`, root ).style, { height: `${ height * scale }px`, overflow: `hidden`, width: `${ ( width - crop ) * scale }px` } )
    Object.assign( $( `.device`, root ).style, { height: `${ height }px`, transform: `translateX(${ -crop * scale }px) scale(${ scale })`, width: `${ width }px` } )
    $( `.mut`, root ).textContent = [ scale < 1 && `Shown at ${ Math.round( scale * 100 ) }% of its real size.`, crop && `The sidebar is left out to save space.` ].filter( Boolean ).join( ` ` )
}

/** The whole board, today or with the picks so far (★ where nothing is picked). */
const paint_board = () => {
    document.querySelectorAll( `#board .seg button` ).forEach( node => node.setAttribute( `aria-pressed`, [ stage.show, stage.device ].includes( node.dataset.show || node.dataset.device ) ) )
    load( $( `#board iframe` ), frame_html( stage.device, stage.show === `today` ? null : look_now(), document.documentElement.dataset.theme ) )
    fit_board()
}

// ── Decisions ───────────────────────────────────────────────────────

// The same five cards in every version, side by side: a short and a long title, and one repository without a picture
const CARDS = [ `th-ask`, `th-dry`, `th-limit`, `th-done`, `th-parked` ]
const SAMPLE = { width: 312, height: 442, gap: 16 }

const versions_of = ( { options, today } ) => [ ...today ? [ { id: `today`, name: `Today` } ] : [], ...options ]

/** Loads a preview only when it changed, so nothing flashes or scrolls back without a reason. */
const load = ( frame, html ) => {
    if( painted.get( frame ) === html ) return
    painted.set( frame, html )
    frame.srcdoc = html
}

const paint_galleries = () => DECISIONS.forEach( decision => {
    const { id } = decision
    document.querySelectorAll( `[data-gallery='${ id }'] iframe` ).forEach( ( frame, index ) => {
        const version = versions_of( decision )[ index ]
        const look = version.id === `today` ? null : { ...look_now( id ), [ id ]: version.id }
        load( frame, frame_html( `phone`, look, document.documentElement.dataset.theme, CARDS ) )
    } )
} )

// One row: a little smaller when the window is, and a row to swipe on a phone
const fit_galleries = () => document.querySelectorAll( `[data-gallery]` ).forEach( root => {
    const count = root.children.length
    const room = root.clientWidth
    const swipe = innerWidth <= 960
    const zoom = swipe ? 0.8 : Math.min( 1, ( room - 2 - SAMPLE.gap * ( count - 1 ) ) / ( SAMPLE.width * count ) )
    root.style.setProperty( `--zoom`, zoom )
    root.nextElementSibling.textContent = [ zoom < 1 && `Shown at ${ Math.round( zoom * 100 ) }% of its real size.`, swipe && `Swipe to see every version.` ].filter( Boolean ).join( ` ` )
} )

const option_html = option => `<div class="option" data-option="${ option.id }">
    <button class="pick" type="button" aria-pressed="false">
        <span class="name"><i><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="M20 6 9 17l-5-5"/></svg></i><span>${ option.star ? `<span class="star" title="Recommended">★</span> ` : `` }${ option.name }</span></span>
        <span class="pro">${ option.pro }</span><span class="con">${ option.con }</span>
    </button>
    <details><summary><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/></svg>What this means</summary><p>${ option.info }</p></details>
</div>`

$( `#decisions` ).innerHTML = DECISIONS.map( decision => `<section class="decision" id="d-${ decision.id }" data-decision="${ decision.id }">
    <h2>${ decision.title }</h2>
    ${ decision.text ? `<p>${ decision.text }</p>` : `` }
    <p>${ decision.why }</p>
    <div class="gallery" data-gallery="${ decision.id }" role="group" aria-label="All versions" tabindex="0">${ versions_of( decision ).map( version => `<figure>
        <div class="sample"><iframe title="${ version.name }: five sample cards" width="${ SAMPLE.width }" height="${ SAMPLE.height }"></iframe></div>
        ${ version.id === `today` ? `<p class="now">Today</p>` : option_html( version ) }
    </figure>` ).join( `` ) }</div>
    <p class="mut" data-scale></p>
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
    stage.show = `after`
}

const repaint = () => {
    paint_picks()
    paint_galleries()
    paint_board()
    save()
}

// ── Events ──────────────────────────────────────────────────────────

document.addEventListener( `click`, event => {

    const tab = event.target.closest( `[data-device], [data-show]` )
    if( tab ) {
        const [ kind, value ] = Object.entries( tab.dataset )[ 0 ]
        stage[ kind ] = value
        paint_board()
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
    const text = [ `Bigger pictures on board cards`, ...DECISIONS.map( decision => `${ decision.title } ${ name_of( decision ) || `(not picked)` }${ answers.comments[ decision.id ] ? `. Comment: ${ answers.comments[ decision.id ] }` : `` }` ), answers.general && `Anything else: ${ answers.general }` ].filter( Boolean ).join( `\n` )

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
    paint_galleries()
    paint_board()
} )

addEventListener( `resize`, () => {
    fit_galleries()
    fit_board()
} )

paint_picks()
paint_galleries()
paint_board()
fit_galleries()
