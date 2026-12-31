// Pictures are the real app with one option drawn in: img/<view>-<option>-<theme>.webp
// (made by ../usage-resets-shots.mjs)
const SCREENS = [ [ 'desk', 'Desktop' ], [ 'phone', 'Phone' ] ]
const RESET_SCREENS = [ [ 'desk', 'Settings' ], [ 'hover', 'Sidebar hover' ], [ 'phone', 'Phone' ] ]
const reset_shot = ( look, view ) => view === 'hover' ? `desk-hover-${ look }` : `${ view }-resets-${ look }`

// The card a tap can open is the usage view, so it follows that pick
const chosen = id => picks[ id ].pick || DECISIONS.find( d => d.id === id ).rec
const tap_shot = ( tap, view ) => tap !== 'card' ? `${ view }-tap-${ tap }` : reset_shot( chosen( 'resets' ), view === 'desk' ? 'hover' : view )

const DECISIONS = [
    {
        id: 'system', part: 'Server usage in Settings', title: 'How should CPU, memory, swap and disk look?', rec: 'rings', screens: SCREENS, now: view => `${ view }-system-now`, shot: ( look, view ) => `${ view }-system-${ look }`,
        why: 'Today this block fills most of the Settings window. On a phone it needs more than half the screen. ',
        rec_why: 'It matches the account rings right below it, so the page reads as one thing. Less than half as high as today on a computer, under a third on a phone.',
        options: [
            { id: 'rings', name: 'Rings, like account usage', info: 'One ring each, with the amount below it. Tap Disk to see what is using it, and any other ring for load, containers and the heaviest threads. Amber and red come at the same levels as now.', plus: [ 'Same look as the account rings', 'You see the state without reading' ], minus: [ 'Load and heaviest threads need a tap' ] },
            { id: 'lines', name: 'Small bars', info: 'The bars from the sidebar card, with the amount beside each. Two columns on a computer, one on a phone. Tap Disk to see what is using it, and any other line for load, containers and the heaviest threads.', plus: [ 'On a computer the smallest block that still has amounts', 'Same look as the server part of the sidebar card' ], minus: [ 'A second style next to the account rings', 'Load and heaviest threads need a tap' ] },
            { id: 'strip', name: 'One line of numbers', info: 'Four percentages on one line. A number turns amber or red when it is high. Tap Disk to see what is using it, and anywhere else for amounts, load, containers and the heaviest threads.', plus: [ 'The smallest' ], minus: [ 'No drawing: you have to read the numbers', 'Amounts need a tap too' ] },
        ],
    },
    {
        id: 'resets', part: 'Using it up before it resets', title: 'How should you see when each subscription resets?', rec: 'labels', screens: RESET_SCREENS, now: view => reset_shot( 'now', view ), shot: reset_shot,
        why: 'Reset times exist today, but only after you point at or tap a ring. Your pick is used in Settings and in the sidebar card.',
        rec_why: 'You keep the rings you chose, and the one thing that was missing is now always visible.',
        options: [
            { id: 'labels', name: 'Rings, with the time below', info: 'The rings stay as they are. Below each one is the time until its week resets. One that resets soon with a lot left gets an hourglass. Pointing at a ring still gives the 5-hour limit and its reset.', plus: [ 'Nothing new to learn', 'The least work to build' ], minus: [ 'Rings show what is used, so you work out what is left yourself', 'The number can be the 5-hour limit, while the time is always the week’s', 'Not sorted by reset time' ] },
            { id: 'timeline', name: 'Timeline of the week', info: 'One bar per subscription, as long as the time until it resets, soonest on top. The text says how much of the week is left. Tap a bar for the 5-hour limit.', plus: [ 'You see the order of resets, and the gaps between them' ], minus: [ 'Replaces the rings', 'A short bar means “soon”, not “almost empty”: easy to misread' ] },
            { id: 'list', name: 'Bars of what is left', info: 'One line per subscription, soonest reset on top. The bar is what is left of the week: a long bar on top is what you want to use up. Tap a line for the 5-hour limit.', plus: [ 'Shows best what goes to waste, and when' ], minus: [ 'Replaces the rings', 'Bars fill the other way round from every other bar in the app' ] },
        ],
    },
    {
        id: 'cue', part: 'Using it up before it resets', title: 'Where should the nudge show while you work?', rec: 'chip', screens: SCREENS, now: view => `${ view }-cue-now`, shot: ( cue, view ) => `${ view }-cue-${ cue }`,
        why: 'It shows only while a subscription is about to reset with a lot left. On a phone the first two options are the same: a small button next to the gear.',
        rec_why: 'On a computer it is where you start threads, it has room to say what is left, and nothing you use today changes place.',
        options: [
            { id: 'foot', name: 'In the usage line', info: 'The line at the bottom left of the sidebar normally names your fullest limit. It switches to the subscription that is about to reset, unless another limit is above 80%. With the sidebar folded, an hourglass shows above the gear.', plus: [ 'On a computer also visible inside a thread', 'Nothing extra on a computer' ], minus: [ 'The easiest to miss', 'No room for how much is left', 'Hides your fullest limit while that is below 80%', 'A click no longer opens Settings while the nudge shows' ] },
            { id: 'chip', name: 'Next to New thread', info: 'A small button with an hourglass beside New thread on the board. On a phone it sits next to the gear, on every page except inside a thread.', plus: [ 'Right where you start a thread', 'Has room for what is left and when it resets' ], minus: [ 'On a computer only on the board', 'One more thing in the header' ] },
            { id: 'banner', name: 'A bar above the board', info: 'A full sentence that names the subscription, what is left and when it resets. You can close it until the next reset.', plus: [ 'Hard to miss', 'Explains itself' ], minus: [ 'Pushes the board down', 'Only on the board' ] },
        ],
    },
    {
        id: 'tap', part: 'Using it up before it resets', title: 'What should tapping the nudge do?', rec: 'new', screens: SCREENS, now: view => `${ view }-tap-now`, shot: tap_shot,
        why: 'Normally a new thread runs on the first subscription in your order that has room. That is often not the one about to reset.',
        rec_why: 'It is the shortest way from “77% left” to a running prompt. Your saved prompts are already one tap away in that window.',
        options: [
            { id: 'new', name: 'Open New thread on that subscription', info: 'New thread opens with the agent and the subscription already chosen, and says so above the message. You can still change both. Type a prompt or pick a saved one.', plus: [ 'Two taps and a prompt', 'Starts with the right subscription selected' ], minus: [ 'You need to be there, with a prompt in mind' ] },
            { id: 'queue', name: 'The same, plus prompts that wait for it', info: 'Everything of the first option. Launch also gets a new choice in its arrow menu: “When a subscription is about to reset”. You queue big prompts whenever you think of them. Babysit starts them, oldest first and one at a time, when one of that agent’s subscriptions is about to reset with at least 25% left, and uses that subscription.', plus: [ 'Also works while you sleep', 'A place to keep big jobs for later' ], minus: [ 'Clearly more work to build', 'Threads start without you watching' ], note: { desk: 'A normal New thread, with the new last choice in the menu.', phone: 'A normal New thread, with the new last choice in the menu.' } },
            { id: 'card', name: 'Only show the usage', info: 'Opens the usage view from question 2: the card on a computer, Settings on a phone. You start a thread yourself and pick the subscription under Advanced.', plus: [ 'The least work to build' ], minus: [ 'If you forget to pick it, the thread may run on another subscription' ] },
        ],
    },
    {
        id: 'early', part: 'Using it up before it resets', title: 'When should the nudge appear?', rec: 'day', screens: [],
        why: 'In every option at least 25% must be left; if you want another number, say so in the comment. Too late and the 5-hour limit stops you from using it up; too often and you stop seeing it.',
        rec_why: 'A day leaves room for several 5-hour windows, and you only see it during a subscription’s last day.',
        options: [
            { id: 'day', name: 'Last 24 hours of the week', info: 'Looks at weekly limits only. So you see it for at most one day per subscription per week.', plus: [ 'Rare, so it means something' ], minus: [ 'A nearly unused week may not fit in one day', 'With four subscriptions you can still see it on four days a week' ] },
            { id: 'two', name: 'Last 48 hours of the week', info: 'The same, a day earlier.', plus: [ 'More time to use up a lot' ], minus: [ 'With several subscriptions it may show most of the week' ] },
            { id: 'both', name: 'Also the 5-hour limit', info: 'The last 24 hours of the week, plus the last hour of a 5-hour window.', plus: [ 'Also uses quiet hours in the middle of the week' ], minus: [ 'Can show many times a day', 'Filling every 5-hour window can finish your week days early' ] },
        ],
    },
]

const picks = Object.fromEntries( DECISIONS.map( ( { id } ) => [ id, { pick: null, comment: '' } ] ) )
const dark = matchMedia( '(prefers-color-scheme: dark)' )
const small = matchMedia( '(max-width: 48rem)' ).matches
const redraws = []
const sections = new Map()
let part = null

const show_progress = () => {
    const open = DECISIONS
    const done = open.filter( ( { id } ) => picks[ id ].pick ).length
    open.forEach( ( { id }, at ) => { sections.get( id ).querySelector( 'h3 span' ).textContent = `${ at + 1 }. ` } )
    document.getElementById( 'progress' ).textContent = done < open.length ? `${ done } of ${ open.length } picked` : 'All picked. Press Submit in Babysit.'
}

const save = () => {
    const open = DECISIONS
    const done = open.filter( ( { id } ) => picks[ id ].pick ).length
    show_progress()
    if( done || open.some( ( { id } ) => picks[ id ].comment ) ) parent.postMessage( { type: 'babysit:save', state: { picks: Object.fromEntries( open.map( ( { id } ) => [ id, picks[ id ] ] ) ) } }, '*' )
}

const list = ( items, cls, sign ) => items.map( text => `<li class="${ cls }"><b>${ sign }</b>${ text }</li>` ).join( '' )

DECISIONS.forEach( d => {

    const best = d.options.find( ( { id } ) => id === d.rec )
    const { screens } = d
    const shown = { option: best, today: false, screen: small && screens.some( ( [ id ] ) => id === 'phone' ) ? 'phone' : screens[ 0 ]?.[ 0 ] }

    const section = document.createElement( 'section' )
    section.className = 'decision'
    section.innerHTML = `
        <div class="head"><h3><span></span>${ d.title }</h3><p class="muted">${ d.why }</p>
            <p><span class="rec">★ Recommended</span> <b>${ best.name }.</b> ${ d.rec_why }</p></div>
        <div class="cards" role="group" aria-label="${ d.title }">${ d.options.map( o => `<div class="card" data-option="${ o.id }">
            <button class="pick" aria-pressed="false"><i aria-hidden="true">✓</i><span>${ o.name }${ o === best ? ' <span class="rec" title="Recommended">★</span>' : '' }</span></button>
            <button class="info" aria-expanded="false" aria-label="More about ${ o.name }"><span>i</span></button>
            <div class="more" hidden>${ o.info }</div>
            <ul>${ list( o.plus, 'plus', '+' ) }${ list( o.minus, 'minus', '−' ) }</ul>
        </div>` ).join( '' ) }</div>
        ${ screens.length ? `<div class="screens" role="group" aria-label="Picture">${ screens.map( ( [ id, name ] ) => `<button data-screen="${ id }">${ name }</button>` ).join( '' ) }<label><input type="checkbox" data-today > Show today’s version</label></div><figure><figcaption data-caption></figcaption><div class="stage"><img></div></figure>` : '' }
        <label class="comment">Comment<textarea rows="1" placeholder="Optional"></textarea></label>`
    sections.set( d.id, section )
    if( d.part !== part ) {
        part = d.part
        document.getElementById( 'page' ).append( Object.assign( document.createElement( 'h2' ), { className: 'part', textContent: part } ) )
    }
    document.getElementById( 'page' ).append( section )

    const draw = () => {
        if( !screens.length ) return
        const { option, today, screen: view } = shown
        const picked = section.querySelector( '.card[data-on]' )
        const caption = section.querySelector( '[data-caption]' )
        caption.textContent = today ? 'Picture: today.' : [ `Picture: ${ option.name }${ picked ? ' (your pick)' : ' (recommended, not picked yet). Tap another option to see it; you can change your pick until you submit' }.`, option.note?.[ view ] ].filter( Boolean ).join( ' ' )
        section.querySelector( '.stage' ).dataset.view = view
        const image = section.querySelector( '.stage img' )
        image.src = `img/${ today ? d.now( view ) : d.shot( option.id, view ) }-${ dark.matches ? 'dark' : 'light' }.webp`
        image.alt = caption.textContent
        section.querySelectorAll( '[data-screen]' ).forEach( button => button.setAttribute( 'aria-pressed', button.dataset.screen === view ) )
    }
    redraws.push( draw )

    section.querySelectorAll( '[data-screen]' ).forEach( button => button.onclick = () => { shown.screen = button.dataset.screen; draw() } )
    const today = section.querySelector( '[data-today]' )
    if( today ) today.onchange = () => { shown.today = today.checked; draw() }
    section.querySelectorAll( '.card' ).forEach( card => {
        const more = card.querySelector( '.more' )
        card.querySelector( '.info' ).onclick = event => {
            more.hidden = !more.hidden
            event.currentTarget.setAttribute( 'aria-expanded', !more.hidden )
        }
        // The whole card picks; only the i does something else
        card.onclick = event => {
            if( event.target.closest( '.info, .more' ) ) return
            const { option } = card.dataset
            picks[ d.id ].pick = option
            shown.option = d.options.find( o => o.id === option )
            shown.today = false
            if( today ) today.checked = false
            section.querySelectorAll( '.card' ).forEach( other => {
                other.toggleAttribute( 'data-on', other === card )
                other.querySelector( '.pick' ).setAttribute( 'aria-pressed', other === card )
            } )
            // Later pictures build on earlier picks
            redraws.forEach( redraw => redraw() )
            save()
        }
    } )
    section.querySelector( '.comment textarea' ).oninput = event => { picks[ d.id ].comment = event.target.value; save() }
    draw()

} )

dark.addEventListener( 'change', () => redraws.forEach( draw => draw() ) )

show_progress()

// Backup for when Submit is not around
document.getElementById( 'copy' ).onclick = async ( { currentTarget: button } ) => {
    const text = `Server usage and resets:\n${ DECISIONS.map( ( { id, title, options } ) => `- ${ title } ${ options.find( option => option.id === picks[ id ].pick )?.name || 'not picked' }${ picks[ id ].comment ? ` (${ picks[ id ].comment })` : '' }` ).join( '\n' ) }`
    const area = Object.assign( document.createElement( 'textarea' ), { value: text } )
    const copied = await navigator.clipboard?.writeText( text ).then( () => true, () => false ) || ( document.body.append( area ), area.select(), document.execCommand( 'copy' ) )
    area.remove()
    button.textContent = copied ? 'Copied' : 'Copy failed'
    setTimeout( () => button.textContent = 'Copy all decisions', 2_000 )
}
