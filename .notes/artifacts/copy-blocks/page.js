// Pictures are the real app with one option drawn in: img/<view>-<option>-<theme>.webp
// (made by ../copy-blocks-shots.mjs)
const SCREENS = [ [ 'desk', 'Desktop' ], [ 'phone', 'Phone' ] ]

// One copied table, as two kinds of app may show it after a paste
const RICH = `<table><tr><th>Screen</th><th>Before</th><th>Now</th></tr><tr><td>Login</td><td>Button jumps</td><td><b>Stays put</b></td></tr><tr><td>Sign up</td><td>No error text</td><td>Shows the error</td></tr></table>`
const RAW = `<pre>| Screen | Before | Now |
|---|---|---|
| Login | Button jumps | **Stays put** |
| Sign up | No error text | Shows the error |</pre>`
const PLAIN = `<pre>Screen\tBefore\tNow
Login\tButton jumps\tStays put
Sign up\tNo error text\tShows the error</pre>`
const chat = text => `<p>Hi all, the login button ${ text } when an error shows.</p>`
const paste = ( docs, editor, quote ) => [ [ 'A table, in a document or email', docs ], [ 'A table, in a code editor or terminal', editor ], [ 'A quote, in a plain text chat', chat( quote ) ] ].map( ( [ title, body ] ) => `<div><h3>${ title }</h3><section>${ body }</section></div>` ).join( '' )

const DECISIONS = [
    {
        id: 'what', title: 'What should get a Copy button?', rec: 'blocks',
        why: 'A “block” can mean one part of a reply, or everything the agent wrote in it. Code blocks keep the Copy button they have today, whatever you pick. Paragraphs and lists get none of their own: that would fill the page with buttons.',
        rec_why: 'The button is on the thing you want to copy, and replies without a table or quote stay as they are.',
        shot: pick => ( { blocks: 'corner', both: 'corner-end', reply: 'end' } )[ pick ],
        options: [
            { id: 'blocks', name: 'Each table and quote', info: 'Every table and quote gets its own Copy button. To copy a paragraph or list you still select it by hand.', plus: [ 'The button is on the thing you want', 'Plain replies stay as they are' ], minus: [ 'Paragraphs and lists still need selecting by hand' ] },
            { id: 'reply', name: 'The whole reply', info: 'One button per reply copies everything in it. Tables and quotes get no button of their own.', plus: [ 'Only one new button', 'Covers paragraphs and lists too' ], minus: [ 'For one table you copy everything, then cut the rest' ] },
            { id: 'both', name: 'Both', info: 'Tables and quotes get a button, and each reply gets one that copies all of it.', plus: [ 'Copy one part or everything' ], minus: [ 'The most buttons on screen' ] },
        ],
    },
    {
        id: 'look', title: 'How should the button on a table or quote look?', rec: 'corner', needs: () => picks.what.pick !== 'reply',
        why: 'Each option shows the button in a sample reply.',
        rec_why: 'It is always there, also on a phone, and on a computer it takes no extra line.',
        shot: pick => [ pick, picks.what.pick === 'both' && 'end' ].filter( Boolean ).join( '-' ),
        options: [
            { id: 'corner', name: 'Small icon beside it', info: 'A round copy icon at the top right, always visible. It has its own space, so it never covers text, also when a wide table scrolls sideways.', plus: [ 'Always visible, on every device', 'No extra line on a computer' ], minus: [ 'Looks different from the button on code blocks', 'On a phone, tables and quotes get narrower' ] },
            { id: 'hover', name: 'Icon only when you point at it', info: 'The same icon, but on a computer it appears when your mouse is over the table or quote, or when you reach it with the keyboard. A touch screen has no mouse, so there it is always visible.', note: { desk: 'In the picture the mouse is over the table, so only the table shows its icon.', phone: 'On a phone this looks the same as “Small icon beside it”.' }, plus: [ 'The calmest page on a computer' ], minus: [ 'You have to know it is there', 'No change on a phone: always visible there' ] },
            { id: 'pill', name: '“Copy” label above it', info: 'The same button code blocks have today, above every table and quote.', plus: [ 'The label says what it does', 'Same as on code blocks' ], minus: [ 'An extra line above every table and quote' ] },
        ],
    },
    {
        id: 'place', title: 'Where should the button for the whole reply sit?', rec: 'end', needs: () => [ 'reply', 'both' ].includes( picks.what.pick ),
        why: 'This question is here because you want to copy whole replies.',
        rec_why: 'You decide to copy after reading, and then you are at the end. It works for every reply, and there is room for a label.',
        shot: pick => [ picks.what.pick === 'both' && ( picks.look.pick || 'corner' ), pick ].filter( Boolean ).join( '-' ),
        options: [
            { id: 'end', name: 'Below the reply', info: 'A “Copy reply” button under the last line, visible when the reply is open.', plus: [ 'Right there when you finish reading', 'Has a label' ], minus: [ 'Adds a line to every open reply' ] },
            { id: 'head', name: 'Next to the title', info: 'A copy icon at the right of the title. It also works while the reply is folded shut. While a reply is still being written, it sits next to the terminal button. Replies without a title get it below the text.', plus: [ 'Copy without opening the reply', 'No extra line on a computer' ], minus: [ 'Titles get less room on a phone', 'Not in the same place for every reply' ] },
        ],
    },
    {
        id: 'format', title: 'What should you get when you paste?', rec: 'smart', demo: { smart: paste( RICH, RAW, '**no longer moves**' ), markdown: paste( RAW, RAW, '**no longer moves**' ), plain: paste( PLAIN, PLAIN, 'no longer moves' ) },
        why: 'Agents write Markdown: plain text with signs such as ** for bold and | for table columns. Babysit shows it formatted. The examples are sketches; apps differ a little.',
        rec_why: 'A table stays a table in a document, email or spreadsheet, and an editor still gets the Markdown.',
        options: [
            { id: 'smart', name: 'Formatted where the app supports it', info: 'Babysit copies two versions at once: formatted text and Markdown. The app you paste into chooses. Apps that only take plain text, such as editors and many chat apps, get the Markdown. On a computer, “paste without formatting” usually gives you the Markdown too.', plus: [ 'Good in documents, email and spreadsheets', 'Still Markdown in editors and terminals' ], minus: [ 'Chat apps that take only plain text show ** and | signs' ] },
            { id: 'markdown', name: 'Always Markdown', info: 'Babysit copies the Markdown text the agent wrote. Only a single quote loses the “&gt;” signs in front.', plus: [ 'You always know what you get' ], minus: [ 'Documents, email and spreadsheets show ** and | signs' ] },
            { id: 'plain', name: 'Plain text', info: 'Babysit copies the text as you read it, without signs. Table columns are separated by tabs, so a spreadsheet still puts them in cells.', plus: [ 'Clean in every chat app', 'Tables still work in spreadsheets' ], minus: [ 'Bold, headings and links are lost', 'Tables are hard to read outside a spreadsheet' ] },
        ],
    },
]

const picks = Object.fromEntries( DECISIONS.map( ( { id } ) => [ id, { pick: null, comment: '' } ] ) )
const dark = matchMedia( '(prefers-color-scheme: dark)' )
const small = matchMedia( '(max-width: 48rem)' ).matches
const redraws = []
const sections = new Map()

// A question about buttons you did not choose drops out
const asked = () => DECISIONS.filter( d => !d.needs || d.needs() )

const show_progress = () => {
    const open = asked()
    const done = open.filter( ( { id } ) => picks[ id ].pick ).length
    DECISIONS.forEach( d => { sections.get( d.id ).hidden = !open.includes( d ) } )
    open.forEach( ( { id }, at ) => { sections.get( id ).querySelector( 'h2 span' ).textContent = `${ at + 1 }. ` } )
    document.getElementById( 'progress' ).textContent = done < open.length ? `${ done } of ${ open.length } picked` : 'All picked. Press Submit in Babysit.'
}

const save = () => {
    const open = asked()
    const done = open.filter( ( { id } ) => picks[ id ].pick ).length
    show_progress()
    if( done || open.some( ( { id } ) => picks[ id ].comment ) ) parent.postMessage( { type: 'babysit:save', state: { picks: Object.fromEntries( open.map( ( { id } ) => [ id, picks[ id ] ] ) ) } }, '*' )
}

const list = ( items, cls, sign ) => items.map( text => `<li class="${ cls }"><b>${ sign }</b>${ text }</li>` ).join( '' )

DECISIONS.forEach( d => {

    const best = d.options.find( ( { id } ) => id === d.rec )
    const screens = d.demo ? [] : SCREENS
    const shown = { option: best, today: false, screen: small ? 'phone' : 'desk' }

    const section = document.createElement( 'section' )
    section.className = 'decision'
    section.innerHTML = `
        <div class="head"><h2><span></span>${ d.title }</h2><p class="muted">${ d.why }</p>
            <p><span class="rec">★ Recommended</span> <b>${ best.name }.</b> ${ d.rec_why }</p></div>
        <div class="cards" role="group" aria-label="${ d.title }">${ d.options.map( o => `<div class="card" data-option="${ o.id }">
            <button class="pick" aria-pressed="false"><i aria-hidden="true">✓</i><span>${ o.name }${ o === best ? ' <span class="rec" title="Recommended">★</span>' : '' }</span></button>
            <button class="info" aria-expanded="false" aria-label="More about ${ o.name }"><span>i</span></button>
            <div class="more" hidden>${ o.info }</div>
            <ul>${ list( o.plus, 'plus', '+' ) }${ list( o.minus, 'minus', '−' ) }</ul>
        </div>` ).join( '' ) }</div>
        ${ d.demo ? '<p class="muted" data-caption></p><div class="paste"></div>' : `<div class="screens" role="group" aria-label="Picture">${ screens.map( ( [ id, name ] ) => `<button data-screen="${ id }">${ name }</button>` ).join( '' ) }<label><input type="checkbox" data-today > Show today’s version</label></div><figure><figcaption data-caption></figcaption><div class="stage"><img></div></figure>` }
        <label class="comment">Comment<textarea rows="1" placeholder="Optional"></textarea></label>`
    sections.set( d.id, section )
    document.getElementById( 'page' ).append( section )

    const draw = () => {
        const { option, today, screen: view } = shown
        const picked = section.querySelector( '.card[data-on]' )
        const caption = section.querySelector( '[data-caption]' )
        caption.textContent = today ? 'Picture: today.' : [ `${ d.demo ? 'Example' : 'Picture' }: ${ option.name }${ picked ? ' (your pick)' : ' (recommended, not picked yet). Tap another option to see it; you can change your pick until you submit' }.`, option.note?.[ view ] ].filter( Boolean ).join( ' ' )
        if( d.demo ) {
            section.querySelector( '.paste' ).innerHTML = d.demo[ option.id ]
            return
        }
        section.querySelector( '.stage' ).dataset.view = view
        const image = section.querySelector( '.stage img' )
        image.src = `img/${ view }-${ today ? 'now' : d.shot( option.id ) }-${ dark.matches ? 'dark' : 'light' }.webp`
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
    const text = `Copy buttons on agent replies:\n${ asked().map( ( { id, title, options } ) => `- ${ title } ${ options.find( option => option.id === picks[ id ].pick )?.name || 'not picked' }${ picks[ id ].comment ? ` (${ picks[ id ].comment })` : '' }` ).join( '\n' ) }`
    const area = Object.assign( document.createElement( 'textarea' ), { value: text } )
    const copied = await navigator.clipboard?.writeText( text ).then( () => true, () => false ) || ( document.body.append( area ), area.select(), document.execCommand( 'copy' ) )
    area.remove()
    button.textContent = copied ? 'Copied' : 'Copy failed'
    setTimeout( () => button.textContent = 'Copy all decisions', 2_000 )
}
