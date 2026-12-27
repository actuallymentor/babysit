const $ = ( query, root = document ) => root.querySelector( query )

// ── The choices ─────────────────────────────────────────────────────

const DECISIONS = [
    {
        id: `style`, title: `1. Which mix of blocks and mascot?`, kind: `cards`, today: true,
        text: `Each version uses the blocks you picked and gives them a mascot's face. The same six repositories are drawn in each, on the deep blue you picked. Large on top, then as they look on the board.`,
        why: `★ keeps the poster look you picked and has the most character. The head fills the picture, so it is also the easiest to recognize when small.`,
        more: `The eyes are the same in every picture. Babysit gives the AI the exact shapes for them, so they cannot drift. In the first two, Babysit supplies the whole mascot too, and the AI only draws the object. The AI picks a subject that fits the repository from its README.`,
        options: [
            { id: `heads`, star: true, name: `Block heads`, pro: `The most character, and every repository gets its own`, con: `The subject is a hint, such as a bottle's cap as a hat, not a literal picture`, info: `An object that fits the project becomes a head. For this one I already let the AI choose the objects itself, as it would for you: a baby bottle for babysit, a couch for couchcaster, a pocket tool for mentie.` },
            { id: `alive`, name: `Objects with eyes`, pro: `The clearest subject: the television is a television, with a face`, con: `The faces sit in different places, so they line up less neatly in a column`, info: `The object itself is the mascot: your geometric blocks plus one pair of eyes.` },
            { id: `peeker`, name: `Mascot peeking up`, pro: `The most alike: the same big face everywhere, with the object on its head`, con: `The object gets less than half of the picture, and the status icon covers a corner of the face`, info: `One mascot, seen from close by at the bottom edge. Only what it balances changes.` },
            { id: `holder`, name: `Mascot holding something`, pro: `The most like the mascot you saw before, now in blocks`, con: `The smallest details, so the hardest to tell apart on the board`, info: `One mascot, seen whole, with the object in front of its belly.` },
            { id: `tiles`, name: `Abstract tiles`, pro: `The most abstract: a pattern of nine tiles that happens to look back at you`, con: `You learn which one is which; the subject is hard to guess`, info: `Nine tiles with one or two shapes each. Two of them always hold the eyes.` },
        ],
    },
    {
        id: `header`, title: `2. How should the top of a thread look?`, kind: `thread`,
        text: `You wrote that the colored header looks cartoonish. The color goes in every version below: the header gets the normal page background, and buttons and links go back to our own blue. What is left to choose is how the picture sits in it.`,
        why: `★ is the calmest that still shows the picture, and it gives the ↻ button you picked a clear place.`,
        more: `On a phone the header already shows the picture as a small square, so there only the color changes. Pressing ↻, or the small picture on a phone, opens the panel with “New picture” and the earlier ones.`,
        options: [
            { id: `square`, star: true, tab: `Small square`, name: `A small square beside the title`, pro: `Clean, and the same shape as on a phone`, con: `The picture is smaller than today`, info: `A 52-pixel picture with rounded corners, left of the title, with ↻ on its corner.` },
            { id: `edge`, tab: `Edge to edge`, name: `A sharp block against the left edge`, pro: `Bigger, and it matches the cards on the board`, con: `A dark block in the corner of a light page draws more attention`, info: `The picture fills the height of the header, without the fade.` },
            { id: `none`, tab: `No picture`, name: `No picture in the header`, pro: `The plainest`, con: `The ↻ button has no place: changing a picture is then only in the ⋯ menu`, info: `Pictures stay on the board. On a phone the small square goes as well.` },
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

/**
 * One whole screen of the real app, frozen, with a look applied.
 * @param {string} screen - `board` or `thread`
 * @param {string} device
 * @param {string} run - Script that applies the look
 */
const frame_html = ( screen, device, run ) => {
    const { html, css } = SNAPSHOTS[ screen ][ device ]
    return `<!DOCTYPE html><html lang="en" data-theme="${ document.documentElement.dataset.theme }"><head><meta name="viewport" content="width=device-width"><style>
        @font-face { font-family: 'Nunito Variable'; src: url(nunito.woff2); font-weight: 200 1000; }
        @font-face { font-family: 'Montserrat'; src: url(montserrat.woff2); font-weight: 100 900; }
        ${ css }
        </style><script src="drawings.js"><\/script><script src="paint.js"><\/script><script src="look.js"><\/script></head><body>${ html }<script>
        for( const type of [ 'click', 'submit', 'contextmenu', 'dragstart' ] ) addEventListener( type, event => event.preventDefault(), true )
        add_css( document, LOOK_CSS )
        ${ run }
        <\/script></body></html>`
}

const drawing_look = ( { style } ) => ( { style, scheme: `one` } )
const js = JSON.stringify

// On a phone, start with the preview that fits
const first_device = innerWidth < 700 ? `phone` : `desktop`

const stage = { device: first_device, show: `after` }
const try_out = { device: first_device, header: STARS.header }

// What each frame last loaded
const painted = new Map()

const seg = ( kind, label, entries ) => `<div class="seg" role="group" aria-label="${ label }">${ entries.map( ( [ value, name ] ) => `<button type="button" data-${ kind }="${ value }">${ name }</button>` ).join( `` ) }</div>`

const shot_html = title => `<div class="shots"><div class="box"><div class="device"><iframe title="${ title }"></iframe></div></div></div>
<p class="mut" data-size-note></p>`

$( `#board` ).innerHTML = `<div class="bar">
    ${ seg( `show`, `Version`, [ [ `today`, `Today` ], [ `after`, `With your choices` ] ] ) }
    ${ seg( `device`, `Device`, Object.entries( DEVICES ).map( ( [ key, { label } ] ) => [ key, label ] ) ) }
</div>
${ shot_html( `Preview of the whole board` ) }`

/** Real size, shrunk only when the page is narrower. On a phone the sidebar is left out to keep it readable. */
const fit_stage = ( root, device ) => {
    const { width, height, side } = DEVICES[ device ]
    const room = root.clientWidth
    const crop = room < 700 ? side : 0
    const scale = Math.min( 1, room / ( width - crop ) )
    Object.assign( $( `.box`, root ).style, { height: `${ height * scale }px`, overflow: `hidden`, width: `${ ( width - crop ) * scale }px` } )
    Object.assign( $( `.device`, root ).style, { height: `${ height }px`, transform: `translateX(${ -crop * scale }px) scale(${ scale })`, width: `${ width }px` } )
    $( `[data-size-note]`, root ).textContent = [ scale < 1 && `Shown at ${ Math.round( scale * 100 ) }% of its real size.`, crop && `The sidebar is left out to save space.` ].filter( Boolean ).join( ` ` )
}

/** The whole board, today or with the picks so far (★ where nothing is picked). */
const paint_board = () => {
    document.querySelectorAll( `#board .seg button` ).forEach( node => node.setAttribute( `aria-pressed`, [ stage.show, stage.device ].includes( node.dataset.show || node.dataset.device ) ) )
    const look = stage.show === `today` ? { style: `today` } : { ...drawing_look( look_now() ), header: look_now().header }
    load( $( `#board iframe` ), frame_html( `board`, stage.device, `apply_look( document, ${ js( look ) } )` ) )
    fit_stage( $( `#board` ), stage.device )
}

/** A thread with each header. */
const paint_thread = () => {
    const root = $( `#thread` )
    root.querySelectorAll( `.seg button` ).forEach( node => node.setAttribute( `aria-pressed`, [ try_out.header, try_out.device ].includes( node.dataset.header || node.dataset.tryDevice ) ) )
    const { header, device } = try_out
    const look = header === `today` ? { style: `today` } : drawing_look( look_now() )
    load( $( `iframe`, root ), frame_html( `thread`, device, `apply_look( document, ${ js( look ) } ); apply_header( document, ${ js( header ) } )` ) )
    fit_stage( root, device )
}

// ── Decisions ───────────────────────────────────────────────────────

// One card per repository, the same in every version
const CARDS = [ `th-ask`, `th-stuck`, `th-limit`, `th-done`, `th-dry`, `th-parked` ]
const SAMPLE = { width: 312, gap: 16 }
const TALL = { cards: 468 }

const versions_of = ( { options, today } ) => [ ...today ? [ { id: `blocks`, name: `What you picked: blocks without a face`, now: true } ] : [], ...options ]
const has_gallery = ( { kind } ) => kind in TALL
const calm = matchMedia( `(prefers-reduced-motion: reduce)` ).matches

/** Loads a preview only when it changed, so nothing flashes or scrolls back without a reason. */
const load = ( frame, html ) => {
    if( painted.get( frame ) === html ) return
    painted.set( frame, html )
    frame.srcdoc = html
}

const paint_galleries = () => DECISIONS.filter( has_gallery ).forEach( decision => {
    const { id } = decision
    document.querySelectorAll( `[data-gallery='${ id }'] figure` ).forEach( ( figure, index ) => {
        const look = drawing_look( { ...look_now(), [ id ]: versions_of( decision )[ index ].id } )
        const frame = $( `iframe`, figure )
        load( frame, frame_html( `board`, `phone`, `apply_look( document, ${ js( look ) } ); keep_cards( document, ${ js( CARDS ) } )` ) )
        figure.querySelectorAll( `.big img` ).forEach( ( image, at ) => {
            const src = picture( look.style, look.scheme, REPOS[ at ], !calm )
            if( image.src !== src ) image.src = src
        } )
    } )
} )

// One row: a little smaller when the window is, and a row to swipe on a phone
const fit_galleries = () => document.querySelectorAll( `[data-gallery]` ).forEach( root => {
    // Three beside each other: small enough to compare, large enough to see
    const count = 3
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

const gallery_html = decision => `<div class="gallery" data-kind="${ decision.kind }" data-gallery="${ decision.id }" style="--tall: ${ TALL[ decision.kind ] }px" role="group" aria-label="All versions" tabindex="0">${ versions_of( decision ).map( version => `<figure>
        ${ decision.kind === `cards` ? `<div class="big">${ REPOS.map( repo => `<img alt="${ repo }">` ).join( `` ) }</div>` : `` }
        <div class="sample"><iframe title="${ version.name }: sample" width="${ SAMPLE.width }" height="${ TALL[ decision.kind ] }"></iframe></div>
        ${ version.now ? `<p class="now">${ version.name }</p>` : option_html( version ) }
    </figure>` ).join( `` ) }</div>
    <p class="mut" data-scale></p>`

const thread_html = decision => `<div class="stage" id="thread">
        <div class="bar">
            ${ seg( `header`, `Version`, [ [ `today`, `Today` ], ...decision.options.map( ( { id, tab, star } ) => [ id, `${ star ? `★ ` : `` }${ tab }` ] ) ] ) }
            ${ seg( `try-device`, `Device`, Object.entries( DEVICES ).map( ( [ key, { label } ] ) => [ key, label ] ) ) }
        </div>
        ${ shot_html( `Preview of a thread` ) }
    </div>
    ${ choices_html( decision ) }`

const choices_html = decision => `<div class="choices">${ decision.options.map( option_html ).join( `` ) }</div>`

$( `#decisions` ).innerHTML = DECISIONS.map( decision => `<section class="decision" id="d-${ decision.id }" data-decision="${ decision.id }">
    <h2>${ decision.title }</h2>
    <p>${ decision.text }</p>
    <p>${ decision.why }</p>
    ${ has_gallery( decision ) ? gallery_html( decision ) : decision.kind === `thread` ? thread_html( decision ) : choices_html( decision ) }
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
    if( id === `header` ) try_out.header = option
}

const repaint = () => {
    paint_picks()
    paint_galleries()
    paint_thread()
    paint_board()
    save()
}

// ── Events ──────────────────────────────────────────────────────────

document.addEventListener( `click`, event => {

    const trial = event.target.closest( `button[data-header], [data-try-device]` )
    if( trial ) {
        if( trial.dataset.header ) try_out.header = trial.dataset.header
        else try_out.device = trial.dataset.tryDevice
        paint_thread()
        return
    }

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
    const text = [ `The thread pictures, round 2`, ...DECISIONS.map( decision => `${ decision.title } ${ name_of( decision ) || `(not picked)` }${ answers.comments[ decision.id ] ? `. Comment: ${ answers.comments[ decision.id ] }` : `` }` ), answers.general && `Anything else: ${ answers.general }` ].filter( Boolean ).join( `\n` )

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
    paint_thread()
    paint_board()
} )

addEventListener( `resize`, () => {
    fit_galleries()
    fit_stage( $( `#thread` ), try_out.device )
    fit_stage( $( `#board` ), stage.device )
} )

paint_picks()
fit_galleries()
paint_galleries()
paint_thread()
paint_board()
