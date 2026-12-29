const $ = ( query, root = document ) => root.querySelector( query )

// ── The choices ─────────────────────────────────────────────────────

const DECISIONS = [
    {
        id: `control`, title: `1. What do you click to filter?`, today: true, look: {}, open: true,
        text: `The first two open the same list. The third has no list: the repositories are always on the page.`,
        why: `★ is what you described. It takes the least room, and shows a number when a filter is on, so you can see that cards are hidden.`,
        more: `The number on the icon is how many repositories you see. On a phone, the icon and the button sit beside the board's title, and the row of repositories scrolls sideways.`,
        options: [
            { id: `icon`, star: true, name: `Small filter icon`, pro: `Takes almost no room, right where you suggested`, con: `Shows how many repositories are on, not which`, info: `A round button with a funnel. Click it for the list, and click outside the list to close it.` },
            { id: `words`, name: `Button with words`, pro: `Says what you are looking at, such as “babysit + 1”`, con: `Wider, so the header gets busier even when you do not filter`, info: `It reads “All repositories” until you filter. Then it names the first one, and how many more.` },
            { id: `chips`, name: `Row of repositories`, pro: `One click to filter, with nothing to open`, con: `Always takes a line above the board, and more lines when you have many repositories`, info: `Every repository on the board is a button in a row above the columns. What a click does is question 2.` },
        ],
    },
    {
        id: `meaning`, title: `2. What does clicking a repository do?`, look: {}, open: true,
        text: `Say you only want to see babysit. Try that under both tabs.`,
        why: `★ takes one click to focus on one repository. With the other you untick all the rest first. In the row of repositories, a colored button counts as ticked.`,
        more: `They also differ when a thread starts in a repository that was not on the board before. With “Show only what I tick”, that thread stays hidden while your filter is on. With “Hide what I untick”, it appears.`,
        options: [
            { id: `only`, star: true, name: `Show only what I tick`, pro: `One click to focus on one repository`, con: `To hide one noisy repository, you tick all the others. And nothing ticked means you see everything, which may look odd at first`, info: `The list starts with nothing ticked, and you see everything. Tick babysit, and only babysit stays. Untick it, and everything is back.` },
            { id: `hide`, name: `Hide what I untick`, pro: `One click to hide a noisy repository, and new repositories always show up`, con: `To focus on one of six, you untick five`, info: `The list starts with everything ticked. Untick a repository to hide its cards.` },
        ],
    },
    {
        id: `hidden`, title: `3. What if a hidden thread needs you?`, look: { focus: true },
        text: `You filter on couchcaster and mentie. Meanwhile, five threads in other repositories need you. The preview shows that moment. On a computer the thread list on the left still shows them; on a phone the board is all you see.`,
        why: `★ keeps the board filtered, and still tells you that other threads wait.`,
        more: `The thread list shows everything that needs you, whatever you pick. With “Needs you is never filtered”, that column on the board also shows repositories you did not tick.`,
        options: [
            { id: `line`, star: true, name: `One line that says so`, pro: `You know how many wait, without their cards in your way`, con: `Adds a line under Needs you. Clicking it turns the filter off, so you tick again afterwards`, info: `The line sits under the cards in Needs you: “5 more need you in other repositories”. Click it to turn the filter off.` },
            { id: `always`, name: `Needs you is never filtered`, pro: `Every question stays on the board`, con: `You keep seeing cards from repositories you filtered out`, info: `The filter only works on Working and Idle.` },
            { id: `silent`, name: `Hide it`, pro: `The calmest board, with only what you picked`, con: `You can miss a question while the filter is on`, info: `The board only shows that a filter is on, not that a thread waits.` },
        ],
    },
]

const star_of = decision => decision.options.find( option => option.star ).id
const STARS = Object.fromEntries( DECISIONS.map( decision => [ decision.id, star_of( decision ) ] ) )
const answers = { picks: {}, comments: {}, general: `` }

// ── Previews ────────────────────────────────────────────────────────

const DEVICES = {
    desktop: { label: `Desktop`, width: 1440, height: 900, side: 368 },
    phone: { label: `Phone`, width: 390, height: 844, side: 0 },
}

// On a phone, start with the preview that fits
const stages = Object.fromEntries( DECISIONS.map( ( { id } ) => [ id, { device: innerWidth < 700 ? `phone` : `desktop`, show: STARS[ id ] } ] ) )

// What each frame last loaded
const painted = new Map()

/** The look one stage shows: the version on its tab, and your picks (or ★) for the other questions. */
const look_of = decision => {
    const { show } = stages[ decision.id ]
    if( show === `today` ) return { control: `none` }
    const look = { ...STARS, ...answers.picks, [ decision.id ]: show, open: Boolean( decision.open ) }
    // Question 3 starts with two repositories showing, however check marks work
    if( decision.look.focus ) look.ticked = [ `couchcaster`, `mentie` ]
    return look
}

/** One whole screen of the real app, frozen, with the working filter on it. */
const frame_html = ( device, look ) => {
    const { html, css } = SNAPSHOTS[ device ]
    return `<!DOCTYPE html><html lang="en" data-theme="${ document.documentElement.dataset.theme }"><head><meta name="viewport" content="width=device-width"><style>
        @font-face { font-family: 'Nunito Variable'; src: url(nunito.woff2); font-weight: 200 1000; }
        @font-face { font-family: 'Montserrat'; src: url(montserrat.woff2); font-weight: 100 900; }
        ${ css }
        </style><script src="look.js"><\/script></head><body><div id="root">${ html }</div><script>
        for( const type of [ 'click', 'submit', 'contextmenu', 'dragstart' ] ) addEventListener( type, event => event.preventDefault(), true )
        apply_look( ${ JSON.stringify( look ) } )
        <\/script></body></html>`
}

/** Real size, shrunk only when the page is narrower. On a narrow page the sidebar is left out to keep it readable. */
const fit = decision => {
    const root = $( `[data-stage='${ decision.id }']` )
    const { width, height, side } = DEVICES[ stages[ decision.id ].device ]
    const room = root.clientWidth
    const crop = room < 1000 ? side : 0
    const scale = Math.min( 1, room / ( width - crop ) )
    Object.assign( $( `.box`, root ).style, { height: `${ height * scale }px`, width: `${ ( width - crop ) * scale }px` } )
    Object.assign( $( `.device`, root ).style, { height: `${ height }px`, transform: `translateX(${ -crop * scale }px) scale(${ scale })`, width: `${ width }px` } )
    $( `[data-scale]`, root ).textContent = [ scale < 1 && `Shown at ${ Math.round( scale * 100 ) }% of its real size.`, crop && `The sidebar is left out to save space.` ].filter( Boolean ).join( ` ` )
}

/** Loads a preview only when it changed, so what you clicked in it stays. */
const paint = decision => {
    const { id } = decision
    const root = $( `[data-stage='${ id }']` )
    root.querySelectorAll( `[data-show], [data-device]` ).forEach( node => node.setAttribute( `aria-pressed`, [ stages[ id ].show, stages[ id ].device ].includes( node.dataset.show || node.dataset.device ) ) )
    const html = frame_html( stages[ id ].device, look_of( decision ) )
    if( painted.get( id ) !== html ) {
        painted.set( id, html )
        $( `iframe`, root ).srcdoc = html
    }
    fit( decision )
}

// ── Decisions ───────────────────────────────────────────────────────

const seg = ( kind, label, entries ) => `<div class="seg" role="group" aria-label="${ label }">${ entries.map( ( [ value, name ] ) => `<button type="button" data-${ kind }="${ value }">${ name }</button>` ).join( `` ) }</div>`

const option_html = option => `<div class="option" data-option="${ option.id }">
    <button class="pick" type="button" aria-pressed="false">
        <span class="name"><i><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="M20 6 9 17l-5-5"/></svg></i><span>${ option.star ? `<span class="star" title="Recommended">★</span> ` : `` }${ option.name }</span></span>
        <span class="pro">${ option.pro }</span><span class="con">${ option.con }</span>
    </button>
    <details><summary><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/></svg>What this means</summary><p>${ option.info }</p></details>
</div>`

$( `#decisions` ).innerHTML = DECISIONS.map( decision => `<section class="decision" data-decision="${ decision.id }">
    <h2>${ decision.title }</h2>
    <p>${ decision.text }</p>
    <p>${ decision.why }</p>
    <div class="stage" data-stage="${ decision.id }">
        <div class="bar">
            <b>Preview</b>
            ${ seg( `show`, `Version`, [ ...decision.today ? [ [ `today`, `Today` ] ] : [], ...decision.options.map( option => [ option.id, `${ option.star ? `★ ` : `` }${ option.name }` ] ) ] ) }
            ${ seg( `device`, `Device`, Object.entries( DEVICES ).map( ( [ key, { label } ] ) => [ key, label ] ) ) }
        </div>
        <div class="shots"><div class="box"><div class="device"><iframe title="Preview: ${ decision.title }"></iframe></div></div></div>
        <p class="mut" data-scale></p>
    </div>
    <h3>Your choice</h3>
    <div class="options">${ decision.options.map( option_html ).join( `` ) }</div>
    <details class="more"><summary>More background</summary><p>${ decision.more }</p></details>
    <label class="field">Comment<textarea data-comment="${ decision.id }" rows="2"></textarea></label>
</section>` ).join( `` )

const name_of = decision => decision.options.find( option => option.id === answers.picks[ decision.id ] )?.name

const repaint = () => {
    document.querySelectorAll( `.option` ).forEach( node => {
        const on = answers.picks[ node.closest( `[data-decision]` ).dataset.decision ] === node.dataset.option
        node.dataset.on = on
        $( `.pick`, node ).setAttribute( `aria-pressed`, on )
    } )
    $( `#summary` ).innerHTML = DECISIONS.map( decision => `<li>${ decision.title.replace( /^\d\. /, `` ) } <b>${ name_of( decision ) || `Not picked yet` }</b></li>` ).join( `` )
    DECISIONS.forEach( paint )
}

const save = () => parent.postMessage( { type: `babysit:save`, state: answers }, `*` )

/** Record a pick, and show it in that question's preview. */
const choose = ( id, option ) => {
    answers.picks[ id ] = option
    stages[ id ].show = option
}

// ── Events ──────────────────────────────────────────────────────────

document.addEventListener( `click`, event => {

    const id = event.target.closest( `[data-decision]` )?.dataset.decision
    const tab = event.target.closest( `[data-device], [data-show]` )
    if( tab ) {
        const [ kind, value ] = Object.entries( tab.dataset )[ 0 ]
        stages[ id ][ kind ] = value
        return paint( DECISIONS.find( decision => decision.id === id ) )
    }

    const pick = event.target.closest( `.pick` )
    if( !pick ) return
    choose( id, pick.parentNode.dataset.option )
    repaint()
    save()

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
    save()
} )

$( `#copy` ).addEventListener( `click`, async () => {
    const text = [ `Filter the board by repository`, ...DECISIONS.map( decision => `${ decision.title } ${ name_of( decision ) || `(not picked)` }${ answers.comments[ decision.id ] ? `. Comment: ${ answers.comments[ decision.id ] }` : `` }` ), answers.general && `Anything else: ${ answers.general }` ].filter( Boolean ).join( `\n` )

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
    repaint()
} )

addEventListener( `resize`, () => DECISIONS.forEach( fit ) )

repaint()
