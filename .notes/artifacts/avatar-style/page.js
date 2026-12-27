const $ = ( query, root = document ) => root.querySelector( query )

// ── The choices ─────────────────────────────────────────────────────

const DECISIONS = [
    {
        id: `mark`, title: `1. How should a card show its repository?`, kind: `cards`,
        text: `Every version is the board without pictures. The state icon with the agent's logo stays on the left, where it was.`,
        why: `★ is your idea. The edge is the first thing your eye meets when you run down a column, and it adds no new object to the card.`,
        more: `Before the pictures, the left edge showed the thread's state, such as gold for “needs you”. That repeated the state icon, so it was taken out. Here the same edge says which repository it is, which nothing else on the card shows at a glance. The colors avoid red and gold, because on the state icons those mean trouble. About seven colors are easy to tell apart, so from the eighth repository on they repeat. That is why the name always stays next to the color.`,
        options: [
            { id: `edge`, star: true, name: `Colored left edge and name`, pro: `You see runs of one color down the column, and the card itself stays white`, con: `From about the eighth repository on, colors repeat and you need the name`, info: `A 4-pixel edge in the repository's color, and the name in the same color instead of a gray name with a dot. A group of agents gets one edge.` },
            { id: `sections`, name: `One block per repository`, pro: `The clearest: the name shows once, and its threads sit together`, con: `In “Needs you” the most urgent thread is no longer always next: a block keeps its less urgent ones with it`, info: `Cards of one repository are placed under one heading with a colored line. The blocks are in the order of their first card.` },
            { id: `label`, name: `Colored name label`, pro: `Quiet, and color and name are one thing`, con: `Small, and further into the card than an edge, so harder to skim`, info: `Only the name gets a soft colored background. No edge.` },
            { id: `wash`, name: `Edge and tinted card`, pro: `You can spot a repository from across the room`, con: `Busier: large areas of color compete with the state icons`, info: `The colored edge, plus a light tint of that color over the whole card.` },
            { id: `dots`, name: `Only take the pictures away`, pro: `The calmest`, con: `A small dot is easy to miss, so you read names to tell repositories apart`, info: `Exactly as it was before the pictures: a gray name with a small colored dot.` },
        ],
    },
    {
        id: `reach`, title: `2. Where else should the color show?`, kind: `thread`,
        text: `The thread list on the left and the page of a thread can use the same color.`,
        why: `★ makes the color mean one thing everywhere: you learn it once. In the thread it is one thin line, not the colored header you disliked.`,
        more: `The thin line on top of a thread was there before the pictures too, in the agent's color. The agent already shows as a logo, so the line can say which repository you are in. On a phone the list and the board are separate pages, and both get the edge.`,
        options: [
            { id: `all`, star: true, tab: `Everywhere`, name: `The list and the thread page too`, pro: `The same color wherever a thread shows up`, con: `A little more color on the page`, info: `Rows in the list get the same left edge. A thread gets a thin line on top, and its folder name in the color.` },
            { id: `board`, tab: `Only the board`, name: `Only on the board`, pro: `List and thread stay fully neutral`, con: `In the list you still have to read the names`, info: `The list keeps its gray names, and the thread has no colored line.` },
        ],
    },
    {
        id: `spot`, title: `3. How do you see all threads of one repository at once?`, kind: `plain`,
        text: `Color helps you find them; this would show only them. Try it on the big board below: it works with the option you pick here, or ★.`,
        why: `★ adds nothing to look at until you use it. It works on a phone, and it still works when two repositories share a color.`,
        more: `The list on the left stays complete. A line above the board says what you are looking at, so nobody thinks threads have gone missing.`,
        options: [
            { id: `tap`, star: true, name: `Tap a repository's name to show only its threads`, pro: `One tap, on phone and computer, across all columns`, con: `Nothing on the card says that the name can be tapped`, info: `Tap the colored name on a card. The board shows only that repository, with a “Show all” button on top.` },
            { id: `yes`, name: `Point at a card and the others fade`, pro: `No click needed`, con: `The board flickers as the mouse moves over it, and it only works on a computer`, info: `Cards and list rows of other repositories turn mostly transparent for as long as you point.` },
            { id: `no`, name: `Neither`, pro: `The simplest`, con: `You follow the color yourself`, info: `Cards react as they do now.` },
        ],
    },
    {
        id: `pictures`, title: `4. What happens to the pictures?`, kind: `plain`,
        text: `They are live now, for everyone who uses this Babysit.`,
        why: `★ is the simplest: less to maintain, and no README goes to an AI for a picture any more.`,
        more: `The picture panel with ↻ and earlier pictures from your previous answers was built but never released. With ★ it goes too. The code stays in the project's history if you ever want it back.`,
        options: [
            { id: `remove`, star: true, name: `Take them out completely`, pro: `Nothing left to maintain, and no AI use for drawings`, con: `Bringing them back later is work`, info: `Pictures, the AI that draws them and their settings are removed.` },
            { id: `off`, name: `Off, with a switch in Settings`, pro: `Anyone who likes them can turn them on`, con: `Two versions of every card to keep working`, info: `Off for everyone at first. The block pictures in one style and the ↻ panel would come with it.` },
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
        </style><script src="look.js"><\/script></head><body>${ html }<script>
        for( const type of [ 'click', 'submit', 'contextmenu', 'dragstart' ] ) addEventListener( type, event => event.preventDefault(), true )
        add_css( document, LOOK_CSS )
        ${ run }
        <\/script></body></html>`
}

const js = JSON.stringify

// On a phone, start with the preview that fits
const first_device = innerWidth < 700 ? `phone` : `desktop`

// `show`: the version of the big board; a pick moves it along
const stage = { device: first_device, show: STARS.mark }
const try_out = { device: first_device, reach: STARS.reach }

// What each frame last loaded
const painted = new Map()

const seg = ( kind, label, entries ) => `<div class="seg" role="group" aria-label="${ label }">${ entries.map( ( [ value, name ] ) => `<button type="button" data-${ kind }="${ value }">${ name }</button>` ).join( `` ) }</div>`

const shot_html = title => `<div class="shots"><div class="box"><div class="device"><iframe title="${ title }"></iframe></div></div></div>
<p class="mut" data-size-note></p>`

$( `#board` ).innerHTML = `<div class="bar">
    ${ seg( `show`, `Version`, [ [ `today`, `Now, with pictures` ], ...DECISIONS[ 0 ].options.map( ( { id, star, name } ) => [ id, `${ star ? `★ ` : `` }${ name }` ] ) ] ) }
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

/** The whole board in one version, with the other picks so far (★ where nothing is picked). */
const paint_board = () => {
    document.querySelectorAll( `#board .seg button` ).forEach( node => node.setAttribute( `aria-pressed`, [ stage.show, stage.device ].includes( node.dataset.show || node.dataset.device ) ) )
    load( $( `#board iframe` ), frame_html( stage.show === `today` ? `today` : `board`, stage.device, `apply_look( document, ${ js( { ...look_now(), mark: stage.show } ) } )` ) )
    fit_stage( $( `#board` ), stage.device )
}

/** A thread and the list beside it, with and without the color. */
const paint_thread = () => {
    const root = $( `#thread` )
    root.querySelectorAll( `.seg button` ).forEach( node => node.setAttribute( `aria-pressed`, [ try_out.reach, try_out.device ].includes( node.dataset.reach || node.dataset.tryDevice ) ) )
    load( $( `iframe`, root ), frame_html( `thread`, try_out.device, `apply_look( document, ${ js( { ...look_now(), reach: try_out.reach } ) } )` ) )
    fit_stage( root, try_out.device )
}

// ── Decisions ───────────────────────────────────────────────────────

const SAMPLE = { width: 312, gap: 16 }
const TALL = { cards: 640 }

const versions_of = ( { id, options } ) => [ ...id === `mark` ? [ { id: `today`, name: `Now, with pictures`, now: true } ] : [], ...options ]
const has_gallery = ( { kind } ) => kind in TALL

/** Loads a preview only when it changed, so nothing flashes or scrolls back without a reason. */
const load = ( frame, html ) => {
    if( painted.get( frame ) === html ) return
    painted.set( frame, html )
    frame.srcdoc = html
}

const paint_galleries = () => DECISIONS.filter( has_gallery ).forEach( decision => {
    const { id } = decision
    document.querySelectorAll( `[data-gallery='${ id }'] figure` ).forEach( ( figure, index ) => {
        const { id: version } = versions_of( decision )[ index ]
        load( $( `iframe`, figure ), frame_html( version === `today` ? `today` : `board`, `phone`, `apply_look( document, ${ js( { mark: version } ) } ); keep_cards( document )` ) )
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
        <div class="sample"><iframe title="${ version.name }: sample" width="${ SAMPLE.width }" height="${ TALL[ decision.kind ] }"></iframe></div>
        ${ version.now ? `<p class="now">${ version.name }</p>` : option_html( version ) }
    </figure>` ).join( `` ) }</div>
    <p class="mut" data-scale></p>`

const thread_html = decision => `<div class="stage" id="thread">
        <div class="bar">
            ${ seg( `reach`, `Version`, [ ...decision.options.map( ( { id, tab, star } ) => [ id, `${ star ? `★ ` : `` }${ tab }` ] ) ] ) }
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
    if( id === `mark` ) stage.show = option
    if( id === `reach` ) try_out.reach = option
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

    const trial = event.target.closest( `button[data-reach], [data-try-device]` )
    if( trial ) {
        if( trial.dataset.reach ) try_out.reach = trial.dataset.reach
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
    const text = [ `Repository colors instead of pictures`, ...DECISIONS.map( decision => `${ decision.title } ${ name_of( decision ) || `(not picked)` }${ answers.comments[ decision.id ] ? `. Comment: ${ answers.comments[ decision.id ] }` : `` }` ), answers.general && `Anything else: ${ answers.general }` ].filter( Boolean ).join( `\n` )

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
