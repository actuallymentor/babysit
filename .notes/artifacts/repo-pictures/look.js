// The options themselves: what each pick adds to the real app's markup. Runs inside every preview.

const REPOS = [ `babysit`, `couchcaster`, `dolist`, `mentie` ]

// How a second pose comes in: a blink is quick, a scene changes slowly (and the robot is awake half the time)
const SCENES = [ `babysit-painted`, `couchcaster-painted`, `dolist-painted` ]

// The color a thread takes from its picture: oklch chroma + hue.
// Never red or yellow, those mean trouble: a red picture gives plum
const TINTS = {
    painted: { babysit: `0.07 215`, couchcaster: `0.08 335`, dolist: `0.1 130`, mentie: `0.09 300` },
    mascot: { babysit: `0.08 195`, couchcaster: `0.1 335`, dolist: `0.13 142`, mentie: `0.13 290` },
    drawn: { babysit: `0.08 195`, couchcaster: `0.1 335`, dolist: `0.11 140`, mentie: `0.12 295` },
}

/** A repo's picture. `moving` false = the still. */
const picture = ( repo, art, moving, extra = `` ) => {
    const name = `${ repo }-${ art }`
    const frames = art === `drawn`
        ? `<img alt="" src="art/${ name }${ moving ? `` : `-still` }.svg">`
        : `<img alt="" src="art/${ name }.webp">${ moving ? `<img alt="" src="art/${ name }-2.webp">` : `` }`
    return `<span class="pic ${ extra }" aria-hidden="true" ${ moving ? `data-moving="${ SCENES.includes( name ) ? `scene` : `blink` }"` : `` } data-art="${ art }"><span>${ frames }</span></span>`
}

const PICTURE_CSS = `
    .pic { background: var(--soft); border-radius: 0.5625rem; display: block; flex-shrink: 0; overflow: hidden; position: relative; }
    .pic > span { display: block; height: 100%; width: 100%; }
    .pic img { display: block; height: 100%; inset: 0; object-fit: cover; position: absolute; width: 100%; }

    /* Paintings sway as a whole and change pose; drawings move by themselves */
    .pic[data-moving]:not([data-art='drawn']) > span { animation: sway 4.6s ease-in-out infinite alternate; }
    .pic[data-moving] img + img { animation: blink 4.1s linear infinite; }
    .pic[data-moving='scene'] img + img { animation: scene 6.4s ease-in-out infinite; }
    @keyframes sway { from { transform: scale(1.1) rotate(-3.5deg) translateY(1.5%); } to { transform: scale(1.1) rotate(3.5deg) translateY(-1.5%); } }
    /* Wide crops pan: tilted, their corners would show */
    .pic:is(.cover, .banner)[data-moving]:not([data-art='drawn']) > span { animation-name: pan; }
    @keyframes pan { from { transform: scale(1.12) translateX(-3%); } to { transform: scale(1.12) translateX(3%); } }
    @keyframes blink { 0%, 90% { opacity: 0; } 91.5%, 97% { opacity: 1; } 98.5%, 100% { opacity: 0; } }
    @keyframes scene { 0%, 25% { opacity: 0; } 50%, 75% { opacity: 1; } 100% { opacity: 0; } }
    @media (prefers-reduced-motion: reduce) { .pic * { animation: none !important; } .pic img + img { opacity: 0; } }
`

const BOARD_CSS = `
    /* The picture tells the repo apart, so the dot can go */
    .has-pic [data-repo-pill]::before { display: none !important; }

    /* A: profile picture, the status as a badge on its corner */
    .face { position: relative; }
    .face .pic { height: 2.25rem; width: 2.25rem; }
    .face > .badge { background: var(--surface); border-radius: 50%; bottom: -0.3125rem; box-shadow: 0 0 0 2px var(--surface); display: grid; height: 1.25rem; place-items: center; position: absolute; right: -0.375rem; width: 1.25rem; }
    .badge > * { height: 1.25rem !important; width: 1.25rem !important; }
    .badge svg { height: 0.8125rem !important; width: 0.8125rem !important; }
    .badge > svg { color: var(--muted); }
    /* This small, a pale tint is lost: the status color fills the badge */
    .badge > [data-state] { background: currentColor !important; }
    .badge > [data-state] svg { color: var(--surface); stroke-width: 2.25; }

    /* B: a thumbnail before the chevron, the status stays as it is */
    .right > .pic { height: 2.25rem; margin-left: 0.375rem; order: 1; width: 2.25rem; }
    .right > button:last-child, .right > :has([aria-haspopup]) { order: 2; }

    /* C: a cover on top */
    .cover { border-radius: 0.5625rem 0.5625rem 0 0; height: 4.5rem; width: 100%; }
    .cover img { object-position: 50% 42%; }
    [data-covered] { overflow: hidden; }
`

// The thread takes the picture's color for its header, buttons and running marks. Warnings and errors keep theirs
const THREAD_CSS = `
    main[data-tinted] {
        --accent: oklch(72% var(--tint)); --primary: oklch(43% var(--tint)); --halo: oklch(72% var(--tint) / 30%);
        --soft: oklch(94% calc(var(--c) * 0.24) var(--h)); --head: oklch(95.5% calc(var(--c) * 0.24) var(--h)); --room: oklch(97% calc(var(--c) * 0.2) var(--h));
    }
    [data-theme='dark'] main[data-tinted] {
        --accent: oklch(78% var(--tint)); --primary: oklch(82% var(--tint)); --soft: oklch(38% calc(var(--c) * 0.6) var(--h));
        --head: oklch(31% calc(var(--c) * 0.65) var(--h)); --room: oklch(25% calc(var(--c) * 0.45) var(--h));
    }
    main[data-tinted] header { border-top-color: var(--accent) !important; }

    main header:has(> .pic) { position: relative; }
    main header > .pic.small { height: 2.75rem; left: 1rem; position: absolute; top: calc(50% - 1.375rem); width: 2.75rem; }
    main header:has(> .pic.small) { padding-left: 4.5rem !important; }

    main header > .pic.banner { background: none; border-radius: 0; inset: 0 auto 0 0; mask-image: linear-gradient(90deg, #000 45%, transparent); -webkit-mask-image: linear-gradient(90deg, #000 45%, transparent); position: absolute; width: 10rem; }
    main header > .pic.banner img { object-position: 50% 42%; }
    /* Its face sits high: keep it in a wide crop */
    .pic:is(.cover, .banner) img[src*='babysit-painted'] { object-position: 50% 24% !important; }
    main header:has(> .pic.banner) { background: var(--head) !important; padding-left: 10rem !important; }
    main header > :not(.pic) { position: relative; }

    .room { inset: 0; opacity: 0.15; position: absolute !important; pointer-events: none; border-radius: 0 !important; background: none !important; }
    .room > span { filter: blur(14px) saturate(1.1); transform: scale(1.1); }
    main[data-room] { background: var(--room); position: relative; }
    main[data-room] > :not(.pic) { position: relative; }

    /* Phones: the one-line bar that stays while you read. A square between the back arrow and the title */
    [data-bar] .pic.bar { border-radius: 0.4375rem; height: 1.75rem; margin-right: 0.25rem; width: 1.75rem; }
    main[data-tinted] [data-bar] { background: var(--head) !important; }
    [data-theme='dark'] main[data-room] { --surface: oklch(29% calc(var(--c) * 0.5) var(--h)); --line: oklch(40% calc(var(--c) * 0.5) var(--h)); }
    /* The composer floats on the picture instead of on a block of page color */
    main[data-room] :has(> form) { background: none !important; }
`

/**
 * Turns today's frozen screen into the picked look.
 * @param {Document} page
 * @param {{ art: string, card: string, thread: string, motion: string }|null} look - null = today
 */
const apply_look = ( page, look ) => {

    if( !look ) return
    const style = page.createElement( `style` )
    style.textContent = PICTURE_CSS + BOARD_CSS + THREAD_CSS
    page.head.append( style )

    const make = ( repo, working, extra ) => {
        const box = page.createElement( `template` )
        // Behind a whole thread it never moves, whatever the pick
        const moving = extra !== `room` && ( look.motion === `always` || look.motion === `working` && working )
        box.innerHTML = picture( repo, look.art, moving, extra )
        return box.content.firstChild
    }

    // Board: lone cards, then group headers (a group works while one of its agents does)
    const cards = [ ...page.querySelectorAll( `[data-columns] [data-thread]:not([data-member]), [data-columns] [data-group]` ) ]
    for( const card of cards ) {

        const repo = card.querySelector( `[data-repo-pill]` )?.textContent
        if( !REPOS.includes( repo ) ) continue
        const group = card.hasAttribute( `data-group` )
        const head = card.firstElementChild
        const working = Boolean( card.querySelector( `[data-state='running']` ) )
        card.classList.add( `has-pic` )

        if( look.card === `avatar` ) {
            const status = group ? head.querySelector( `svg` ) : head.querySelector( `[data-state]` )
            const face = page.createElement( `span` )
            face.className = `face`
            status.replaceWith( face )
            const badge = page.createElement( `span` )
            badge.className = `badge`
            badge.append( status )
            face.append( make( repo, working ), badge )
        }
        if( look.card === `right` ) {
            head.classList.add( `right` )
            head.append( make( repo, working ) )
            head.append( head.querySelector( `button[aria-label^='Details']` ) )
        }
        if( look.card === `cover` ) {
            card.toggleAttribute( `data-covered`, true )
            card.prepend( make( repo, working, `cover` ) )
        }
    }

    // Thread: whose it is stands in its header
    if( !page.querySelector( `[data-transcript]` ) ) return
    const main = page.querySelector( `[data-transcript]` ).closest( `main` )
    const repo = REPOS.find( name => main.textContent.includes( `me/${ name }` ) )
    const working = Boolean( main.querySelector( `header [data-state='running']` ) ) || main.querySelector( `header` ).textContent.includes( `Running` )

    // A phone keeps a one-line bar on screen, a desktop its whole header
    const [ full, bar ] = [ `h1[title]`, `header:not([data-away])` ].map( query => main.querySelector( query )?.closest( `header` ) )
    if( full.hasAttribute( `data-away` ) ) {
        bar.toggleAttribute( `data-bar`, true )
        bar.querySelector( `a` ).after( make( repo, working, `bar` ) )
    } else full.append( make( repo, working, look.thread === `small` ? `small` : `banner` ) )
    if( look.thread === `small` ) return

    const [ chroma, hue ] = TINTS[ look.art ][ repo ].split( ` ` )
    main.toggleAttribute( `data-tinted`, true )
    main.style.cssText = `--tint: ${ chroma } ${ hue }; --c: ${ chroma }; --h: ${ hue }`
    if( look.thread === `room` ) {
        main.toggleAttribute( `data-room`, true )
        main.prepend( make( repo, false, `room` ) )
    }
}
