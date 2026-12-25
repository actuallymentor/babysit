const $ = ( query, root = document ) => root.querySelector( query )

// ── The choices ─────────────────────────────────────────────────────

const DECISIONS = [
    {
        id: `card`, title: `1. What should a card look like?`, devices: [ `phone`, `tablet`, `landscape`, `desktop` ],
        text: `Today most cards have four rows: status, title, text and repo. A thread that is asleep takes as much room as one that is waiting for you.`,
        why: `★ is “Size follows urgency”. On the board you mainly want to see who needs you and what they ask. Those cards keep two lines of text, and everything else shrinks.`,
        more: `In every compact version the status icons, stripe colors and repo colors stay the ones you know. When built, every ⋯ and one-line card gets a tap area of at least 44px. Titles use 15px instead of 16px. Text on the recommended Needs you cards stays 14px, the other text goes to 13px. Badges you rarely see are not in these samples: another person's name, Ready to merge and Closing would go in front of the text, or beside the title on one-line cards.`,
        options: [
            { id: `urgent`, star: true, name: `Size follows urgency`, pro: `Two lines of the question, without opening the thread`, con: `No agent letter, most statuses are only an icon, and so are notes on Working and Idle cards`, info: `Needs you: title, repo and two lines of text (three where columns sit side by side), plus your note if there is one. Trouble is still named in words: Stuck, Logged out or limit hit, Queue ran dry. Working: title and one line of text. Idle: one line, no text. Working and Idle show a note as an icon, and you read it by opening the thread. In a narrow column the repo and time move to a second line. The status icon is the same one the sidebar uses. The agent (C for Claude) is only shown inside groups.` },
            { id: `two`, name: `Two lines for every card`, pro: `Even rhythm, easy to scan`, con: `Questions are cut off after a few words, and a note is only an icon`, info: `First line: status icon, title and time. Second line: repo and the start of the text. The status is an icon only, the same one the sidebar uses. The agent is only shown inside groups.` },
            { id: `line`, name: `One line for every card`, pro: `Fits the most threads`, con: `You see that a thread asks something, but not what. A note is only an icon`, info: `This is close to a sidebar row. In narrow columns the repo and time drop to a second line. The ⋯ button is gone on touch screens: you hold the card to open its menu, as in the thread list. Groups keep theirs. With a mouse, ⋯ appears when you point at the card.` },
            { id: `tidy`, name: `Same content, less padding`, pro: `Nothing is hidden`, con: `Idle threads stay as tall as urgent ones`, info: `Status moves down beside the repo, and the time and ⋯ sit on the title line. The agent's letter, status in words and two lines of text all stay.` },
        ],
    },
    {
        id: `group`, title: `2. How should a group of agents look?`, devices: [ `phone`, `tablet`, `landscape`, `desktop` ],
        text: `When you send one prompt to several agents, they share one card with a smaller card inside for each agent. With three agents that card fills over a third of a phone screen.`,
        why: `★ is “One row per agent”. It removes the boxes inside the box, and you still see every agent without an extra tap.`,
        more: `Each agent row is at least 44px tall, so it stays easy to tap. Tapping it opens that agent's thread, as it does now.`,
        options: [
            { id: `slim`, star: true, name: `One row per agent`, pro: `Every agent stays visible, and a question gets three lines`, con: `Other agents' text is cut off sooner`, info: `Each row has the status icon, the agent's name, its text and its ⋯ menu. An agent that asks you something gets up to three lines of text, the others get one. The blue stripe on the group makes way for each agent's own status color.` },
            { id: `fold`, name: `Folded until you tap it`, pro: `A group is about as tall as a normal card`, con: `One more tap to read or open an agent`, info: `You see each agent's letter with its status icon. The stripe takes the color of the most urgent agent. Tap that line to unfold the agents. You can try it in the preview.` },
            { id: `today`, name: `Keep it as it is`, pro: `Nothing changes`, con: `Much taller than the new cards around it`, info: `Only the cards outside groups get smaller.` },
        ],
    },
    {
        id: `frame`, title: `3. How much space should there be around the cards?`, devices: [ `phone`, `tablet` ],
        text: `On a phone, cards sit in a tinted panel, which sits inside the page margin. That costs 56px of a 390px wide screen. The large heading takes room at the top.`,
        why: `★ is “No panel, small heading”. Cards get 32px wider, so titles and questions fit better, and they still look like cards.`,
        more: `This applies where the three columns are stacked: phones, upright tablets and narrow windows. When the columns sit side by side they keep their tinted panel, because it shows where a column starts and ends. I also tried Working and Idle side by side on an upright tablet. It saved little and cut off titles, so the columns stay in one stack.`,
        options: [
            { id: `flat`, star: true, name: `No panel, small heading`, pro: `Wider cards and a higher first card`, con: `Columns are separated by their heading only`, info: `The page margin becomes 12px. “Board” and the counts share one line when they fit.` },
            { id: `edge`, name: `Edge to edge`, pro: `Uses the full width of the screen`, con: `Looks like a list, less like a board`, info: `Rows touch both sides of the screen, with a thin line between them, like a mail app.` },
            { id: `today`, name: `Keep the panel and large heading`, pro: `Nothing changes around the cards`, con: `Keeps the empty space at the sides`, info: `Only the cards themselves get smaller.` },
        ],
    },
    {
        id: `where`, title: `4. Should desktop get the compact cards too?`, devices: [ `desktop` ],
        text: `A desktop column is a little narrower than a phone, so the same card fits. In this sample, today's Needs you column shows 5 threads before you scroll, counting each agent in a group. With the recommended cards it shows 8.`,
        why: `★ is “Yes, everywhere”. You learn one card, there is one design to maintain, and the busiest column shows more at once.`,
        more: `With a mouse, the ⋯ button stays hidden until you point at a card, as it does now. Dragging a card onto Idle to snooze it keeps working.`,
        options: [
            { id: `all`, star: true, name: `Yes, everywhere`, pro: `Same card on every device, less scrolling`, con: `Desktop loses some of its open look`, info: `Desktop columns keep their tinted panels and large heading.` },
            { id: `small`, name: `No, phones and tablets only`, pro: `Desktop stays exactly as you know it`, con: `Two card designs to maintain`, info: `Tablets get compact cards both upright and sideways.` },
        ],
    },
]

const star_of = decision => decision.options.find( option => option.star ).id
const STARS = Object.fromEntries( DECISIONS.map( decision => [ decision.id, star_of( decision ) ] ) )

const answers = { picks: {}, comments: {}, general: `` }
const look_now = () => ( { ...STARS, ...answers.picks } )

// ── Preview stages ──────────────────────────────────────────────────

// The option each stage shows; `today` is always there to compare
const stages = {
    overview: { device: `phone`, show: `after` },
    ...Object.fromEntries( DECISIONS.map( decision => [ decision.id, { device: decision.devices[ 0 ], show: star_of( decision ) } ] ) ),
}

const today_value = { card: `today`, group: `today`, frame: `today`, where: `small` }

/** Threads whose own row is fully on screen before scrolling (agents in a folded group do not count). */
const visible_threads = device => {
    const page = $( `.scroll`, device )
    const inside = node => {
        // Side by side, each column scrolls on its own
        const box = ( $( `.wide`, device ) ? node.closest( `.col` ) : page ).getBoundingClientRect()
        const { top, bottom, height } = node.getBoundingClientRect()
        return height && top >= box.top - 1 && bottom <= box.bottom + 1
    }
    return [ ...device.querySelectorAll( `.card, .member, .m` ) ].filter( inside ).length
}

const count_text = device => `· ${ visible_threads( device ) } of 12 threads on screen`

const paint_stage = id => {

    const root = $( `[data-stage='${ id }']` )
    const stage = stages[ id ]
    const decision = DECISIONS.find( entry => entry.id === id )
    const device = DEVICES[ stage.device ]

    // Every other part follows your picks, except where compact cards apply: "not on desktop" would make all desktop previews equal
    const look = { ...look_now(), where: `all` }

    // What to compare. A choice's own Today differs from the full Today: only that part goes back
    const views = decision
        ? [ ...decision.options.some( option => option.id === today_value[ id ] ) ? [] : [ { id: `today`, name: `Today's card`, look: { ...look, [ id ]: today_value[ id ] } } ],
            ...decision.options.map( option => ( { id: option.id, name: `${ option.star ? `★ ` : `` }${ option.name }`, look: { ...look, [ id ]: option.id } } ) ) ]
        : [ { id: `today`, name: `Today`, look: TODAY }, { id: `after`, name: `After`, look: look_now() } ]

    // Two phones fit side by side on a wide page: always show Today beside the option
    const room = root.clientWidth
    const base = views.find( view => view.id === `today` )
    const pair = stage.device === `phone` && room >= 820 && base
    const current = views.find( view => view.id === stage.show ) || views[ 0 ]
    const shown = pair ? current === base ? [ base, id === `overview` ? views[ 1 ] : views.find( view => view.id === STARS[ id ] ) ] : [ base, current ] : [ current ]

    const button = ( kind, value, on, label ) => `<button type="button" data-${ kind }="${ value }" aria-pressed="${ on }">${ label }</button>`
    // Only the devices this choice changes; one device needs no switch
    const devices = decision?.devices || Object.keys( DEVICES )
    root.innerHTML = `<div class="bar">
        <div class="seg" role="group" aria-label="Device"${ devices.length < 2 ? ` hidden` : `` }>${ devices.map( key => [ key, DEVICES[ key ] ] ).map( ( [ key, { label, icon } ] ) => button( `device`, key, key === stage.device, ICONS[ icon ] + label ) ).join( `` ) }</div>
        ${ pair && id === `overview` ? `` : `<div class="seg" role="group" aria-label="Version">${ views.filter( view => !pair || view !== base ).map( view => button( `show`, view.id, view === current, view.name ) ).join( `` ) }</div>` }
    </div><div class="shots">${ shown.map( view => `<figure class="shot"><figcaption><b>${ view.name }</b> <span></span></figcaption><div class="box"><div class="device">${ draw( stage.device, view.look ) }</div></div></figure>` ).join( `` ) }</div>`

    // Real size, shrunk only when the page is narrower than the device
    const scale = Math.min( 1, room / device.width )
    root.querySelectorAll( `.shot` ).forEach( shot => {
        const frame = $( `.device`, shot )
        Object.assign( frame.style, { width: `${ device.width }px`, height: `${ device.height }px`, transform: `scale(${ scale })` } )
        Object.assign( $( `.box`, shot ).style, { width: `${ device.width * scale }px`, height: `${ device.height * scale }px` } )
        $( `figcaption span`, shot ).textContent = count_text( frame )
    } )
}

const paint_all = () => Object.keys( stages ).forEach( paint_stage )

// ── Decisions ───────────────────────────────────────────────────────

const option_html = ( decision, option ) => `<div class="option" data-option="${ option.id }">
    <button class="pick" type="button" aria-pressed="false">
        <span class="name"><i>${ ICONS.Check }</i><span>${ option.star ? `<span class="star" title="Recommended">★</span> ` : `` }${ option.name }</span></span>
        <span class="pro">${ option.pro }</span><span class="con">${ option.con }</span>
    </button>
    <details><summary>${ ICONS.Info }What this means</summary><p>${ option.info }</p></details>
</div>`

$( `#decisions` ).innerHTML = DECISIONS.map( decision => `<section class="decision" id="d-${ decision.id }" data-decision="${ decision.id }">
    <h2>${ decision.title }</h2>
    <p>${ decision.text }</p>
    <p>${ decision.why }</p>
    <div class="stage" data-stage="${ decision.id }"></div>
    <div class="options">${ decision.options.map( option => option_html( decision, option ) ).join( `` ) }</div>
    <details class="more"><summary>More background</summary><p>${ decision.more }</p></details>
    <label class="field">Comment<textarea data-comment="${ decision.id }" rows="2"></textarea></label>
</section>` ).join( `` )

const name_of = decision => decision.options.find( option => option.id === answers.picks[ decision.id ] )?.name

const paint_picks = () => {
    DECISIONS.forEach( decision => document.querySelectorAll( `#d-${ decision.id } .option` ).forEach( node => {
        const on = answers.picks[ decision.id ] === node.dataset.option
        node.dataset.on = on
        $( `.pick`, node ).setAttribute( `aria-pressed`, on )
    } ) )
    $( `#summary` ).innerHTML = DECISIONS.map( decision => `<li>${ decision.title.replace( /^\d\. /, `` ) } <b>${ name_of( decision ) || `Not picked yet` }</b></li>` ).join( `` )
}

const save = () => parent.postMessage( { type: `babysit:save`, state: answers }, `*` )

const choose = ( id, option ) => {
    answers.picks[ id ] = option
    stages[ id ].show = option
}

// ── Events ──────────────────────────────────────────────────────────

document.addEventListener( `click`, event => {

    const hit = selector => event.target.closest( selector )

    const tab = hit( `[data-device], [data-show]` )
    if( tab ) {
        const { stage } = tab.closest( `[data-stage]` ).dataset
        const [ kind, value ] = Object.entries( tab.dataset )[ 0 ]
        stages[ stage ][ kind ] = value
        paint_stage( stage )
        $( `[data-stage='${ stage }'] [data-${ kind }='${ value }']` )?.focus( { preventScroll: true } )
        return
    }

    const pick = hit( `.pick` )
    if( pick ) {
        choose( pick.closest( `[data-decision]` ).dataset.decision, pick.parentNode.dataset.option )
        paint_picks()
        paint_all()
        save()
        return
    }

    const fold = hit( `.fold` )
    if( fold ) {
        const open = fold.getAttribute( `aria-expanded` ) !== `true`
        fold.setAttribute( `aria-expanded`, open )
        fold.nextElementSibling.hidden = !open
        const shot = fold.closest( `.shot` )
        $( `figcaption span`, shot ).textContent = count_text( $( `.device`, shot ) )
    }
} )

document.addEventListener( `input`, event => {
    const { comment } = event.target.dataset
    if( comment ) answers.comments[ comment ] = event.target.value
    else answers.general = event.target.value
    save()
} )

$( `#stars` ).addEventListener( `click`, () => {
    DECISIONS.filter( decision => !answers.picks[ decision.id ] ).forEach( decision => choose( decision.id, star_of( decision ) ) )
    paint_picks()
    paint_all()
    save()
} )

$( `#copy` ).addEventListener( `click`, async () => {
    const text = [ `Compact board cards`, ...DECISIONS.map( decision => `${ decision.title } ${ name_of( decision ) || `(not picked)` }${ answers.comments[ decision.id ] ? `. Comment: ${ answers.comments[ decision.id ] }` : `` }` ), answers.general && `Anything else: ${ answers.general }` ].filter( Boolean ).join( `\n` )

    // The sandboxed page may not reach the clipboard: fall back to a selectable box
    const area = Object.assign( document.createElement( `textarea` ), { value: text, rows: 8, readOnly: true } )
    const copied = await navigator.clipboard?.writeText( text ).then( () => true, () => false )
    if( !copied ) {
        $( `#finish textarea[readonly]` )?.remove()
        $( `#status` ).before( area )
        area.select()
    }
    $( `#status` ).textContent = copied || document.execCommand( `copy` ) ? `Copied.` : `Select the text above and copy it.`
} )

// ── Theme, size, first paint ────────────────────────────────────────

const set_theme = theme => {
    document.documentElement.dataset.theme = theme
    $( `#theme` ).innerHTML = theme === `dark` ? `${ ICONS.Sun }Light colors` : `${ ICONS.Moon }Dark colors`
}
$( `#theme` ).addEventListener( `click`, () => set_theme( document.documentElement.dataset.theme === `dark` ? `light` : `dark` ) )
set_theme( matchMedia( `(prefers-color-scheme: dark)` ).matches ? `dark` : `light` )

let width = innerWidth
addEventListener( `resize`, () => {
    // Phones fire resize while the address bar moves: only a new width matters
    if( innerWidth === width ) return
    width = innerWidth
    paint_all()
} )

/** The lead's numbers come from drawing both boards, never from a hand-typed claim. */
const lead = () => {
    const probe = Object.assign( document.createElement( `div` ), { className: `device` } )
    Object.assign( probe.style, { width: `390px`, height: `844px`, visibility: `hidden` } )
    document.body.append( probe )
    const count = look => {
        probe.innerHTML = draw( `phone`, look )
        return visible_threads( probe )
    }
    const [ before, after ] = [ count( TODAY ), count( STARS ) ]
    probe.remove()
    $( `#lead` ).textContent = `Today one phone screen fits ${ before } threads. With the recommended design it fits ${ after }, and the questions waiting for you still show two lines.`
}

// Measure once the fonts are in, or the counts are off
document.fonts.ready.then( () => Promise.all( [ document.fonts.load( `400 1rem Nunito` ), document.fonts.load( `400 1rem Montserrat` ) ] ) ).catch( () => null ).then( () => {
    paint_picks()
    paint_all()
    lead()
} )
