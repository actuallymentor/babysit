const $ = ( query, root = document ) => root.querySelector( query )

// ── The choices ─────────────────────────────────────────────────────

const DECISIONS = [
    {
        id: `art`, title: `1. What should the pictures look like?`, screens: [ `board`, `cast`, `thread` ], gallery: true,
        text: `All three styles were made for the same four sample repositories: babysit looks after AI agents, couchcaster sends video to a TV, dolist is a to-do app and mentie sorts your inbox.`,
        why: `★ is the painted scene. Each repository gets its own subject and mood, which also gives a thread the most to work with as a theme. The mascots are even easier to recognize when small, but they are louder.`,
        more: `Each sample was made from one sentence about the repository. The real thing would read the README, so it can be more specific.`,
        options: [
            { id: `painted`, star: true, name: `Painted scene`, pro: `Rich and warm, with a different subject and mood for every repository`, con: `Movement is simple: the picture sways and switches between two poses. Needs your Codex login`, info: `The image generator in your Codex login makes it in about two minutes: one picture, then a second pose of the same picture. Without that login, a repository gets a flat drawing.` },
            { id: `mascot`, name: `Animal mascot`, pro: `Closest to a profile picture. A face is the easiest thing to recognize when small`, con: `Bright and playful, so a full board gets busy. Needs your Codex login`, info: `Made the same way as the painted scenes, in about two minutes. The second pose is a blink. Without a Codex login, a repository gets a flat drawing.` },
            { id: `drawn`, name: `Flat drawing`, pro: `Parts of the drawing move on their own, such as the moon and the pencil.`, con: `Simpler and less charming, and the quality varies more from one repository to the next`, info: `Claude writes the drawing as code in about 20 seconds, so it needs no image generator.` },
        ],
    },
    {
        id: `card`, title: `2. Where does the picture go on a board card?`, screens: [ `board` ], today: true,
        text: `You recently chose compact cards. The first two options stay close to that, the third gives it up for more picture.`,
        why: `★ is the profile picture. All pictures line up on the left, so you can run your eye down a column and see what belongs together. Cards stay as tall as they are now. The thread list on the far left of the screen does not change.`,
        more: `A group of agents on one task gets one picture, in its heading. Its agents keep their own status icons. The colored edge on the left of a card stays in every option, because it tells you what needs you.`,
        options: [
            { id: `avatar`, star: true, name: `Profile picture on the left`, pro: `Easiest to scan, and cards keep their height`, con: `The status icon gets smaller. It becomes a colored badge on the picture's corner, like the online dot in a chat app`, info: `The picture is 36px square. The colored dot in front of the repository's name goes away, because the picture does its job.` },
            { id: `right`, name: `Thumbnail on the right`, pro: `The status icon stays exactly as it is today`, con: `Titles get less room, so some wrap onto a second line. The picture is not the first thing you see`, info: `The same 36px square, placed before the arrow that unfolds the card.` },
            { id: `cover`, name: `Cover on top`, pro: `The most atmosphere: the board looks like a wall of artwork`, con: `Every card more than doubles in height, so fewer than half as many fit on a screen`, info: `The picture is cropped to a wide strip, like the cover image of an article.` },
        ],
    },
    {
        id: `thread`, title: `3. How far does the picture go inside a thread?`, screens: [ `cast`, `thread` ], today: true,
        text: `This is about the theme of an open thread. Switch between the two sample threads to see how different two repositories feel. Red and yellow are reserved for errors and for threads that need you, so couchcaster's thread takes the plum from its red and orange picture.`,
        why: `★ is the colored header. You always see which repository you are in, and the conversation itself stays calm.`,
        more: `The color replaces today's blue-green on buttons, links, small marks and the glow around the current message. Yellow for “needs you”, red for errors and green for done stay. On a phone, the picture is a small square beside the back arrow in every option, because that one-line bar is all you see of the header while you read.`,
        options: [
            { id: `small`, name: `Small picture by the title`, pro: `The quietest. Nothing else changes`, con: `Hardly a theme: every thread still looks the same`, info: `The same square picture as on the board, 44px large.` },
            { id: `banner`, star: true, name: `Colored header`, pro: `The picture flows into the header, and highlights and buttons take its color`, con: `The title moves to the right, away from the edge it shares with the Board heading`, info: `The header keeps its height. The color is taken from the picture and adjusted, so text stays readable in light and dark.` },
            { id: `room`, name: `The whole thread`, pro: `Stepping into another repository feels like entering another room`, con: `Long reads get more tiring with color all around, and short updates have no card, so they sit right on the picture`, info: `Everything from “Colored header”, plus a tinted background with the picture blurred behind the messages. That large background never moves.` },
        ],
    },
    {
        id: `motion`, title: `4. When do the pictures move?`, screens: [ `board`, `thread` ],
        text: `In the board preview, watch “Phone layout for thread view” under Working, and the group “Find bugs in this repository”. Agents are working in both.`,
        why: `★ is only while an agent works. Movement then tells you something: a moving picture is a busy thread, and the rest of the board stays still.`,
        more: `Pictures that are off screen or in a background tab would stop moving, to save battery. The status icon still says in words and shape what a thread is doing, so you never depend on movement alone.`,
        options: [
            { id: `working`, star: true, name: `While its agent works`, pro: `A moving picture is a busy thread`, con: `On a quiet day, nothing moves at all`, info: `A group moves while at least one of its agents works.` },
            { id: `always`, name: `Always`, pro: `The liveliest board`, con: `Ten or more pictures move at once and pull at your attention. Movement no longer tells you anything`, info: `Also the pictures of threads that wait for you or rest.` },
            { id: `never`, name: `Never`, pro: `The calmest. One picture per repository is enough`, con: `Loses the living, animated feel you described`, info: `Every repository keeps its first picture and gets no second pose.` },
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
const SCREENS = { board: `Board`, cast: `Thread in couchcaster`, thread: `Thread in babysit` }

/** One whole screen of the real app, frozen, with a look applied. Taps do nothing, scrolling works. */
const frame_html = ( screen, device, look, theme ) => {
    const { html, css } = SNAPSHOTS[ screen ][ device ]
    return `<!DOCTYPE html><html lang="en" data-theme="${ theme }"><head><meta name="viewport" content="width=device-width"><style>
        @font-face { font-family: 'Nunito Variable'; src: url(nunito.woff2); font-weight: 200 1000; }
        @font-face { font-family: 'Montserrat'; src: url(montserrat.woff2); font-weight: 100 900; }
        ${ css }
        </style><script src="look.js"><\/script></head><body><div id="root">${ html }</div><script>
        for( const type of [ 'click', 'submit', 'contextmenu', 'dragstart' ] ) addEventListener( type, event => event.preventDefault(), true )
        apply_look( document, ${ JSON.stringify( look || null ) } )
        document.querySelectorAll( '[data-top]' ).forEach( node => { node.scrollTop = node.dataset.top } )
        <\/script></body></html>`
}

// On a phone, start with the preview that fits
const first_device = innerWidth < 700 ? `phone` : `desktop`

const stages = {
    overview: { screen: `board`, device: first_device, show: `after` },
    ...Object.fromEntries( DECISIONS.map( decision => [ decision.id, { screen: decision.screens[ 0 ], device: first_device, show: star_of( decision ) } ] ) ),
}

// What each stage last drew
const painted = {}

const paint_stage = id => {

    const root = $( `[data-stage='${ id }']` )
    const stage = stages[ id ]
    const decision = DECISIONS.find( entry => entry.id === id )
    const { width, height, side } = DEVICES[ stage.device ]

    const look = look_now()
    const today = { id: `today`, name: `Today` }
    const views = decision
        ? [ ...decision.today ? [ today ] : [], ...decision.options.map( option => ( { id: option.id, name: `${ option.star ? `★ ` : `` }${ option.name }`, look: { ...look, [ id ]: option.id } } ) ) ]
        : [ today, { id: `after`, name: `After`, look } ]
    const current = views.find( view => view.id === stage.show ) || views[ 0 ]
    const seg = ( kind, label, entries, active ) => entries.length < 2 ? `` : `<div class="seg" role="group" aria-label="${ label }">${ entries.map( ( [ value, name ] ) => `<button type="button" data-${ kind }="${ value }" aria-pressed="${ value === active }">${ name }</button>` ).join( `` ) }</div>`
    const screens = decision?.screens || Object.keys( SCREENS )

    // Real size, shrunk only when the page is narrower. On a phone the sidebar is left out to keep it readable
    const room = root.clientWidth
    const crop = room < 700 ? side : 0
    const scale = Math.min( 1, room / ( width - crop ) )

    // Nothing changed: leave the preview where you scrolled it to
    const html = frame_html( stage.screen, stage.device, current.look, document.documentElement.dataset.theme )
    const key = [ current.id, room, html ].join()
    if( painted[ id ] === key ) return
    painted[ id ] = key

    const notes = [ scale < 1 && `Shown at ${ Math.round( scale * 100 ) }% of its real size.`, crop && `The sidebar is left out to save space.` ].filter( Boolean ).join( ` ` )

    root.innerHTML = `<div class="bar">
        ${ seg( `show`, `Version`, views.map( view => [ view.id, view.name ] ), current.id ) }
        ${ seg( `screen`, `Screen`, screens.map( key => [ key, SCREENS[ key ] ] ), stage.screen ) }
        ${ seg( `device`, `Device`, Object.entries( DEVICES ).map( ( [ key, { label } ] ) => [ key, label ] ), stage.device ) }
    </div>
    <div class="shots"><div class="box" style="height:${ height * scale }px;overflow:hidden;width:${ ( width - crop ) * scale }px">
        <div class="device" style="height:${ height }px;transform:translateX(${ -crop * scale }px) scale(${ scale });width:${ width }px"><iframe title="Preview: ${ current.name }, ${ SCREENS[ stage.screen ] }, ${ DEVICES[ stage.device ].label }"></iframe></div>
    </div></div>${ notes && `<p class="mut">${ notes }</p>` }`
    $( `iframe`, root ).srcdoc = html
}

const paint_all = () => Object.keys( stages ).forEach( paint_stage )

// ── Decisions ───────────────────────────────────────────────────────

// The three styles side by side: large, and at the size of a board card
const gallery_html = decision => `<div class="gallery">${ decision.options.map( option => `<figure>
    <figcaption><b>${ option.name }</b></figcaption>
    <div>${ REPOS.map( repo => `<span class="sample">${ picture( repo, option.id, true ) }<span>${ picture( repo, option.id, false, `tiny` ) }<small>${ repo }</small></span></span>` ).join( `` ) }</div>
</figure>` ).join( `` ) }</div>`
document.head.append( Object.assign( document.createElement( `style` ), { textContent: PICTURE_CSS } ) )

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
    ${ decision.gallery ? gallery_html( decision ) : `` }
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
    const text = [ `Repository pictures`, ...DECISIONS.map( decision => `${ decision.title } ${ name_of( decision ) || `(not picked)` }${ answers.comments[ decision.id ] ? `. Comment: ${ answers.comments[ decision.id ] }` : `` }` ), answers.general && `Anything else: ${ answers.general }` ].filter( Boolean ).join( `\n` )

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
