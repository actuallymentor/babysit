const $ = ( query, root = document ) => root.querySelector( query )

// ── The choices ─────────────────────────────────────────────────────

const DECISIONS = [
    {
        id: `mark`, title: `1. What does the marker look like?`, today: true, screens: [ `board`, `thread` ],
        text: `Each choice shows on the board's cards, in the thread list and in the open thread. Switch between Board and Open thread to see both.`,
        why: `★ stays small when many threads have it, and leaves the titles whole. You learn the sign once, and the open thread says it in words.`,
        more: `The board already uses yellow and red for threads that need you, so the marker uses the app's blue-green. An old version is no emergency. Pointing at a marker shows the thread's version and the server's version. On a phone, open the thread and tap its name to see the words.`,
        options: [
            { id: `icon`, star: true, name: `Small arrow`, pro: `Tiny, and in the same place on every card`, con: `You have to learn what the arrow means, and it does not say how old the version is`, info: `An arrow in a circle, after the time on a card, after the agent's name in a group, and after the title in the thread list. In the open thread it says “Old version” beside the arrow.` },
            { id: `version`, name: `Version number`, pro: `Shows which version each thread runs`, con: `More to read, and you must know the newest number to judge it`, info: `The version in gray, such as v2.82. Threads on the newest version show nothing.` },
            { id: `dot`, name: `Dot on the picture`, pro: `Takes no room in the text, and is easy to spot`, con: `Dots often mean “unread”, so its meaning is less clear`, info: `A small dot on the corner of the project logo. In the thread list it sits on the status icon.` },
            { id: `word`, name: `Label with words`, pro: `Clear without learning a sign`, con: `The largest one, and it leaves less room for titles in the thread list`, info: `A small label that says “Old version”.` },
        ],
    },
    {
        id: `when`, title: `2. When is a thread old enough for a marker?`, screens: [ `board` ],
        text: `Babysit gets a few new versions on most days. A running thread keeps the version it started with until you restart it. In the preview the server has 2.85.0.`,
        why: `★ is what you asked for, and it is simple: a marker means a restart gives you something newer. The price is that right after an update nearly every open thread has one.`,
        more: `“The server” is the computer that runs your threads. The marker compares with the version installed there, not with the newest one on GitHub, because that is what a restart gives you. “Three” counts the middle number: 2.82 is three behind 2.85.`,
        options: [
            { id: `any`, star: true, name: `Any older version`, pro: `Simple rule: a marker means the server has something newer`, con: `Many markers after each update`, info: `In the preview, 2.84.0 already gets a marker because the server has 2.85.0.` },
            { id: `three`, name: `Three or more versions behind`, pro: `Few markers, only on threads that are really behind`, con: `A thread without a marker can still miss your latest update`, info: `In the preview, 2.84.0 and 2.83.1 get no marker. 2.82.0 and older do. Small fixes (2.85.0 to 2.85.1) do not count.` },
        ],
    },
    {
        id: `tap`, title: `3. What happens when you click the marker in an open thread?`, screens: [ `thread` ],
        text: `This is only about the open thread. On the board and in the thread list, a click opens the thread, as it does now.`,
        why: `★ puts the fix where you see the problem. Nothing restarts until you confirm in that window.`,
        more: `This is the same window as ⋯ → Restart. It warns you when the thread is still working, because a restart cuts off what it is doing.`,
        options: [
            { id: `restart`, star: true, name: `Open the Restart window`, pro: `Two clicks to update a thread`, con: `You see a window with more options than you need for this`, info: `The window that exists today, with the thread's own settings filled in.` },
            { id: `info`, name: `Only explain`, pro: `Nothing to press by accident`, con: `You restart through the ⋯ menu yourself`, info: `A short note with both versions and what to do about it.` },
        ],
    },
]

const star_of = decision => decision.options.find( option => option.star ).id
const STARS = Object.fromEntries( DECISIONS.map( decision => [ decision.id, star_of( decision ) ] ) )
const answers = { picks: {}, comments: {}, general: `` }

// ── Previews ────────────────────────────────────────────────────────

const SCREENS = { board: `Board`, thread: `Open thread` }
const DEVICES = {
    desktop: { label: `Desktop`, width: 1440, height: 900, side: 368 },
    phone: { label: `Phone`, width: 390, height: 844, side: 0 },
}

// On a phone, start with the preview that fits
const stages = Object.fromEntries( DECISIONS.map( ( { id, screens } ) => [ id, { device: innerWidth < 700 ? `phone` : `desktop`, screen: screens[ 0 ], show: STARS[ id ] } ] ) )

// What each frame last loaded
const painted = new Map()

/** The look one stage shows: the version on its tab, and your picks (or ★) for the other questions. */
const look_of = decision => {
    const { show } = stages[ decision.id ]
    if( show === `today` ) return { mark: `none` }
    // Question 1 shows every sample marker, however few your answer to 2 would leave
    const look = { ...STARS, ...answers.picks, ...decision.id !== `when` && { when: `any` }, [ decision.id ]: show }
    return { ...look, tip: decision.id === `tap` && show === `info` }
}

/** The frozen screen a stage shows: question 3 shows what the click opens. */
const screen_of = ( { id } ) => id === `tap` && stages[ id ].show === `restart` ? `restart` : stages[ id ].screen

/** One whole screen of the real app, frozen, with the marker on it. */
const frame_html = ( screen, device, look ) => {
    const { html, css } = SNAPSHOTS[ screen ][ device ]
    return `<!DOCTYPE html><html lang="en" data-theme="${ document.documentElement.dataset.theme }"><head><meta name="viewport" content="width=device-width"><style>
        @font-face { font-family: 'Nunito Variable'; src: url(nunito.woff2); font-weight: 200 1000; }
        @font-face { font-family: 'Montserrat'; src: url(montserrat.woff2); font-weight: 100 900; }
        ${ css }
        </style><script src="look.js"><\/script></head><body>${ html }<script>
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
    $( `[data-scale]`, root ).textContent = [ scale < 1 && `Shown at ${ Math.round( scale * 100 ) }% of its real size.`, crop && `The sidebar is left out to save space.`, stages[ decision.id ].device === `phone` && screen_of( decision ) === `thread` && `This is the thread after you tap its name. Before that, a phone shows only the name, without the marker.` ].filter( Boolean ).join( ` ` )
}

/** Loads a preview only when it changed. */
const paint = decision => {
    const { id } = decision
    const root = $( `[data-stage='${ id }']` )
    root.querySelectorAll( `[data-show], [data-device], [data-screen]` ).forEach( node => {
        const [ kind, value ] = Object.entries( node.dataset )[ 0 ]
        node.setAttribute( `aria-pressed`, stages[ id ][ kind ] === value )
    } )
    const html = frame_html( screen_of( decision ), stages[ id ].device, look_of( decision ) )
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
            ${ decision.screens.length > 1 ? seg( `screen`, `Screen`, decision.screens.map( screen => [ screen, SCREENS[ screen ] ] ) ) : `` }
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
    const tab = event.target.closest( `[data-device], [data-show], [data-screen]` )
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
    const text = [ `Marker for threads on an old Babysit version`, ...DECISIONS.map( decision => `${ decision.title } ${ name_of( decision ) || `(not picked)` }${ answers.comments[ decision.id ] ? `. Comment: ${ answers.comments[ decision.id ] }` : `` }` ), answers.general && `Anything else: ${ answers.general }` ].filter( Boolean ).join( `\n` )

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
