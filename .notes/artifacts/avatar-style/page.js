const $ = ( query, root = document ) => root.querySelector( query )

// ── The choices ─────────────────────────────────────────────────────

const DECISIONS = [
    {
        id: `style`, title: `1. Which drawing style?`, kind: `cards`, today: true,
        text: `The same six subjects in each new style, so you compare the style and not the idea. Large on top, then as they look on the board.`,
        why: `★ is the easiest to recognize when small: solid shapes, one clear subject, and room for a bit of character.`,
        more: `The AI gets strict instructions for the picked style, and Babysit checks the result as it does today. Which subject fits a repository is still up to the AI, based on its README. The samples use the colors you pick in question 2, or ★ until you pick.`,
        options: [
            { id: `paper`, star: true, name: `Cut paper`, pro: `Clear at every size, and the closest to today's friendly pictures`, con: `The least strict style, so small differences between pictures stay visible`, info: `Flat shapes with rounded corners and one darker layer for depth, on a soft circle. No outlines.` },
            { id: `line`, name: `Line icons`, pro: `The calmest, and it matches the icons in the rest of the app`, con: `Reads as a button icon more than a picture, with less personality`, info: `Thick lines of one width, with one small part filled in.` },
            { id: `blocks`, name: `Geometric blocks`, pro: `The most distinctive, like a set of posters`, con: `Abstract: some subjects take a moment to recognize`, info: `Only circles, squares and triangles on a fixed grid.` },
            { id: `buddy`, name: `One mascot`, pro: `The most alike: the same character everywhere, in different colors, holding something that fits the project`, con: `Harder to tell apart: only the prop differs, and the status icon covers part of it`, info: `Babysit supplies the character, so its shape and face are the same in every picture. Its color changes, and the AI only draws what it holds and wears.` },
        ],
    },
    {
        id: `scheme`, title: `2. How should the pictures use our colors?`, kind: `cards`,
        text: `All three use only our own colors: deep blue, teal, coral, gold and near-white, plus darker or lighter shades of them. The samples use the style you pick in question 1, or ★ until you pick.`,
        why: `★ looks like one family with the app, while neighbouring repositories still get clearly different pictures.`,
        more: `On the status icons, gold means a thread needs you and coral means it hit a limit. Large areas of those colors can look like a warning, so ★ keeps them out of the backgrounds. Colors can be changed later without drawing anything again.`,
        options: [
            { id: `blues`, star: true, name: `Blue backgrounds, colorful subjects`, pro: `Calm, and still easy to tell apart`, con: `From the seventh repository on, color combinations repeat. The subject then tells them apart`, info: `Backgrounds are deep blue, teal, slate blue or pale blue. Subjects are blue, white, gold or coral.` },
            { id: `one`, name: `The same deep blue everywhere`, pro: `The most uniform`, con: `You have to look at the subject, because color no longer helps you find a repository`, info: `Every picture has a deep blue background and a teal subject, with small coral and gold details.` },
            { id: `all`, name: `Coral and gold backgrounds too`, pro: `The easiest to tell apart, and the liveliest`, con: `Coral and gold also mean “hit a limit” and “needs you” on the status icons`, info: `Backgrounds are deep blue, coral, teal, gold, slate blue or pale blue. From the seventh repository on they repeat.` },
        ],
    },
    {
        id: `where`, title: `3. Where do you ask for a new picture?`, kind: `thread`,
        text: `This is a babysit thread, and it works: draw a new picture, or click an earlier one. Drawing is sped up here; the real thing takes about 15 seconds, or up to 40 on some logins.`,
        why: `★ keeps the refresh button in plain sight, and shows your earlier pictures before anything is drawn.`,
        more: `In every option, the ⋯ menu of a card on the board opens the same panel. On a phone the header has no room for a button, so in the first two options you tap the picture itself, and the panel opens before anything is drawn.`,
        options: [
            { id: `button`, star: true, tab: `Opens a panel`, name: `A button on the picture, opens a panel`, pro: `Easy to find, and new and earlier pictures are in one place`, con: `A new picture takes two clicks`, info: `The ↻ button sits on the picture in the thread's header. The panel has “New picture” and your earlier ones.` },
            { id: `quick`, tab: `Draws at once`, name: `A button that draws right away`, pro: `One click for a new picture`, con: `A click by accident draws a picture and uses some of your AI limit. On a phone it works like ★`, info: `The same ↻ button, but it starts drawing at once. The panel opens to show the progress and your earlier pictures.` },
            { id: `menu`, tab: `⋯ menu`, name: `Only in the ⋯ menu`, pro: `Nothing extra on the page`, con: `Hard to find, as it is today`, info: `⋯ → “Repo picture…” opens the same panel in the middle of the screen.` },
        ],
    },
    {
        id: `after`, title: `4. What happens when a new picture is ready?`, kind: `panel`,
        text: `Each panel shows the moment after you asked for a new picture. You can click in them.`,
        why: `★ is the fewest clicks, and nothing is lost: the old picture is one click away.`,
        more: `Whatever you pick, a picture you do not use moves to the earlier pictures. Other people see a change on their own board right away.`,
        options: [
            { id: `use`, star: true, name: `Use it right away`, pro: `Nothing more to click`, con: `If you like the old one better, you have to switch back`, info: `The new picture replaces the old one everywhere. The old one becomes the first of the earlier pictures.` },
            { id: `choose`, name: `Show both, then choose`, pro: `The board only changes when you say so`, con: `One more click every time`, info: `Old and new appear side by side. The board keeps the old one until you choose.` },
            { id: `three`, name: `Draw three, then choose`, pro: `More chance of one you like`, con: `Uses three times as much of your AI limit, and takes longer`, info: `Three different subjects in one go. The ones you do not pick stay under the earlier pictures.` },
        ],
    },
    {
        id: `who`, title: `5. Who may change a repository's picture?`, kind: `plain`,
        text: `Today only you, the admin, can. Everyone who works in a repository sees the same picture, so a change by one person shows up for all of them.`,
        why: `★ follows your request that “people” can make new ones. A mistake is easy to undo, because earlier pictures are kept.`,
        more: `A picture is drawn with the AI login of a running thread. When a colleague asks for one, it would use the login of their own running thread, never yours. Without a running thread they can still go back to an earlier picture. Threads in sandbox mode still never send anything to an AI for this.`,
        options: [
            { id: `everyone`, star: true, name: `Everyone who can use the repository`, pro: `Nobody has to ask you`, con: `Colleagues can change a picture you liked`, info: `This covers both drawing a new picture and going back to an earlier one.` },
            { id: `admin`, name: `Only you`, pro: `Pictures change only when you want it`, con: `Colleagues do not get the button`, info: `The same as today, with the new panel.` },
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

const drawing_look = ( { style, scheme } ) => ( { style, scheme } )
const js = JSON.stringify

// On a phone, start with the preview that fits
const first_device = innerWidth < 700 ? `phone` : `desktop`

const stage = { device: first_device, show: `after` }
const try_out = { device: first_device, where: STARS.where }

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
    const look = stage.show === `today` ? { style: `today` } : drawing_look( look_now() )
    load( $( `#board iframe` ), frame_html( `board`, stage.device, `apply_look( document, ${ js( look ) } )` ) )
    fit_stage( $( `#board` ), stage.device )
}

/** A thread where the way to a new picture works. */
const paint_thread = () => {
    const root = $( `#thread` )
    root.querySelectorAll( `.seg button` ).forEach( node => node.setAttribute( `aria-pressed`, [ try_out.where, try_out.device ].includes( node.dataset.where || node.dataset.tryDevice ) ) )
    const { where, device } = try_out
    const phone = device === `phone`
    const look = where === `today` ? { style: `today` } : drawing_look( look_now() )
    load( $( `iframe`, root ), frame_html( `thread`, device, `apply_look( document, ${ js( look ) } ); apply_refresh( document, ${ js( { look, where, after: look_now().after, phone } ) } )` ) )
    $( `[data-hint]`, root ).textContent = {
        today: `Today: ⋯ → “New repo picture” draws at once. The new one appears after a moment, and the old picture is gone.`,
        button: phone ? `Tap the small picture at the top to open the panel again.` : `Close the panel, then press ↻ on the picture to open it again.`,
        quick: phone ? `Tap the small picture at the top to open the panel again.` : `Press ↻ on the picture, left of the title.`,
        menu: `Close the panel, then find it again under ⋯ at the top right.`,
    }[ where ]
    fit_stage( root, device )
}

// ── Decisions ───────────────────────────────────────────────────────

// One card per repository, the same in every version
const CARDS = [ `th-ask`, `th-stuck`, `th-limit`, `th-done`, `th-dry`, `th-parked` ]
const SAMPLE = { width: 312, gap: 16 }
const TALL = { cards: 468, panel: 420 }

const versions_of = ( { options, today } ) => [ ...today ? [ { id: `today`, name: `Today` } ] : [], ...options ]
const has_gallery = ( { kind } ) => kind in TALL
const calm = matchMedia( `(prefers-reduced-motion: reduce)` ).matches

/** Loads a preview only when it changed, so nothing flashes or scrolls back without a reason. */
const load = ( frame, html ) => {
    if( painted.get( frame ) === html ) return
    painted.set( frame, html )
    frame.srcdoc = html
}

const paint_galleries = () => DECISIONS.filter( has_gallery ).forEach( decision => {
    const { id, kind } = decision
    document.querySelectorAll( `[data-gallery='${ id }'] figure` ).forEach( ( figure, index ) => {
        const look = drawing_look( { ...look_now(), [ id ]: versions_of( decision )[ index ].id } )
        const frame = $( `iframe`, figure )
        if( kind === `panel` ) return load( frame, frame_html( `thread`, `phone`, `document.body.innerHTML = '<div></div>'; add_css( document, 'body { overflow: hidden } .panel { border-radius: 0; border: 0; box-shadow: none; width: auto; min-height: 100vh; align-content: start }' ); picture_panel( document.body.firstChild, ${ js( { look, after: decision.options[ index ].id, arrived: true } ) } )` ) )
        load( frame, frame_html( `board`, `phone`, `apply_look( document, ${ js( look ) } ); keep_cards( document, ${ js( CARDS ) } )` ) )
        figure.querySelectorAll( `.big img` ).forEach( ( image, at ) => {
            const src = picture( look.style, look.scheme, REPOS[ at ], !calm )
            if( image.src !== src ) image.src = src
        } )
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

const gallery_html = decision => `<div class="gallery" data-kind="${ decision.kind }" data-gallery="${ decision.id }" style="--tall: ${ TALL[ decision.kind ] }px" role="group" aria-label="All versions" tabindex="0">${ versions_of( decision ).map( version => `<figure>
        ${ decision.kind === `cards` ? `<div class="big">${ REPOS.map( repo => `<img alt="${ repo }">` ).join( `` ) }</div>` : `` }
        <div class="sample"><iframe title="${ version.name }: sample" width="${ SAMPLE.width }" height="${ TALL[ decision.kind ] }"></iframe></div>
        ${ version.id === `today` ? `<p class="now">Today</p>` : option_html( version ) }
    </figure>` ).join( `` ) }</div>
    <p class="mut" data-scale></p>`

const thread_html = decision => `<div class="stage" id="thread">
        <div class="bar">
            ${ seg( `where`, `Version`, [ [ `today`, `Today` ], ...decision.options.map( ( { id, tab, star } ) => [ id, `${ star ? `★ ` : `` }${ tab }` ] ) ] ) }
            ${ seg( `try-device`, `Device`, Object.entries( DEVICES ).map( ( [ key, { label } ] ) => [ key, label ] ) ) }
        </div>
        <p data-hint></p>
        ${ shot_html( `A thread where you can try it` ) }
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

$( `#artists` ).innerHTML = [ [ `paper`, `Claude` ], [ `codex`, `Codex` ], [ `gemini`, `Gemini` ] ].map( ( [ style, name ] ) => `<figure><div>${ [ `babysit`, `mentie` ].map( key => `<img alt="" src="${ picture( style, `blues`, key ) }">` ).join( `` ) }</div><figcaption>${ name }</figcaption></figure>` ).join( `` )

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
    if( id === `where` ) try_out.where = option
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

    const trial = event.target.closest( `[data-where], [data-try-device]` )
    if( trial ) {
        if( trial.dataset.where ) try_out.where = trial.dataset.where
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
    const text = [ `One look for the thread pictures`, ...DECISIONS.map( decision => `${ decision.title } ${ name_of( decision ) || `(not picked)` }${ answers.comments[ decision.id ] ? `. Comment: ${ answers.comments[ decision.id ] }` : `` }` ), answers.general && `Anything else: ${ answers.general }` ].filter( Boolean ).join( `\n` )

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
