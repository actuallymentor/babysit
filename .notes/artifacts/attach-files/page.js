// Pictures are the real app with one option drawn in: img/<place>-<view>-<option>-<theme>.webp
// (made by ../attach-files-shots.mjs)
const SCREENS = [ [ 'new-desk', 'New thread, desktop' ], [ 'new-phone', 'New thread, phone' ], [ 'msg-desk', 'Message, desktop' ], [ 'msg-phone', 'Message, phone' ] ]

const DECISIONS = [
    {
        id: 'look', title: 'How should attached files look?', rec: 'tiles', today: 'now',
        why: 'The previews show five files on one message. Today it stops at four, and New thread takes none.',
        rec_why: 'You see at a glance which screenshots you attached. On a phone, four fit on the screen, against two with name labels.',
        options: [
            { id: 'tiles', name: 'Small squares', info: 'Every file is a small square with its name below. Images show the image, other files show their type. The paperclip adds more. With many files, swipe or scroll sideways.', plus: [ 'You recognise a screenshot at a glance', 'Fits the most files on a phone screen' ], minus: [ 'Long names are cut off', 'A little taller than name labels' ] },
            { id: 'chips', name: 'Name labels', info: 'What messages have today: a label per file with its name and a × to remove it. New thread gets the same. On a phone they move to one line that you swipe; today they stack up.', plus: [ 'Names are easy to read', 'Looks like today' ], minus: [ 'Images are tiny', 'On a phone you see two files, and swipe for the rest' ] },
            { id: 'fold', name: 'A count on the paperclip', info: 'The paperclip shows how many files you attached: “5 files”, or just “5” where a phone is short on room. Tap it to see the list, remove files or add more. The preview shows the list open.', plus: [ 'The box stays as small as without files' ], minus: [ 'You need a tap to check what you attached' ] },
        ],
        more: [ '× removes a file before you send.', 'You can see when a file is still uploading.', 'Your files stay in the box if sending fails.' ],
    },
    {
        id: 'pick', title: 'What should the paperclip do?', rec: 'split', today: 'nowmenu',
        why: 'Babysit keeps files you sent before (30 days, unless you changed it), so you can send them again without looking for them. The pictures assume “Small squares” from decision 1.',
        rec_why: 'New files are one tap away, and you can still take several recent files in one go. Send and Launch have the same small ▾.',
        options: [
            { id: 'split', name: 'Straight to your device, ▾ for recent files', info: 'The paperclip opens your device’s own file picker, where you can select several. The ▾ next to it opens your recent files: tick several, then Done. Without recent files there is no ▾.', plus: [ 'One tap for new files and photos', 'Several recent files in one go' ], minus: [ 'One more small button under your message' ], note: 'The picture shows the ▾ opened.' },
            { id: 'tick', name: 'One list for both', info: '“Upload files…” opens your device’s file picker, where you can select several. Below it are recent files to tick. Each one is attached as soon as you tick it. Done, or a tap next to the list, closes it.', plus: [ 'Everything in one place', 'Several recent files in one go' ], minus: [ 'New files take two taps' ] },
            { id: 'direct', name: 'Only your device', info: 'No list: the paperclip opens your device’s own file picker, where you can select several.', note: 'The preview is a sketch: this window comes from your phone or computer, not from Babysit.', plus: [ 'Fastest for new files and photos' ], minus: [ 'No list of recent files: find them on your device again' ] },
        ],
        more: [ 'If you pick a file Babysit still keeps, it usually skips the upload.' ],
    },
    {
        id: 'limit', title: 'How many files can one message have?', rec: '10',
        why: 'Today it is four. If you pick more than the limit, the extra files are left out and Babysit tells you.',
        rec_why: 'Enough for a set of screenshots plus a few documents, and you can still see what you attached.',
        options: [
            { id: '10', name: '10 files', info: 'One limit for New thread and messages.', plus: [ 'Covers a series of screenshots' ], minus: [ 'More than 10 needs a zip or a second message' ] },
            { id: '20', name: '20 files', info: 'One limit for New thread and messages.', plus: [ 'You will rarely hit it' ], minus: [ 'A long line to scroll through and check' ] },
            { id: '4', name: 'Keep 4', info: 'New thread gets the same limit of four.', plus: [ 'Messages keep today’s limit' ], minus: [ 'You hit it quickly with screenshots' ] },
        ],
        more: [ 'Your limit per file and the total storage in Settings › Files stay the same.' ],
    },
    {
        id: 'drop', title: 'Extra: also drag files in, or paste them?', rec: 'yes', screens: [ 'new-desk', 'msg-desk' ],
        why: 'You did not ask for this. It is a way to attach files on a computer without the paperclip.',
        rec_why: 'Pasting a screenshot saves you from storing it as a file first, and it adds no buttons.',
        options: [
            { id: 'yes', shot: 'drop', name: 'Yes, drag and paste', info: 'Drag files onto the message box, or press Ctrl+V (⌘V on a Mac) with a screenshot copied. The dashed area only shows while you drag.', plus: [ 'Copy a screenshot, press Ctrl+V or ⌘V, done' ], minus: [ 'Mostly useful on a computer, not on a phone' ] },
            { id: 'no', name: 'No, only the paperclip', info: 'Files are attached with the paperclip only.', plus: [ 'Less to build and test' ], minus: [ 'A screenshot has to be saved as a file first' ] },
        ],
    },
]

const picks = Object.fromEntries( DECISIONS.map( ( { id } ) => [ id, { pick: null, comment: '' } ] ) )
const dark = matchMedia( '(prefers-color-scheme: dark)' )
const small = matchMedia( '(max-width: 48rem)' ).matches
const redraws = []

const save = () => {
    const done = DECISIONS.filter( ( { id } ) => picks[ id ].pick ).length
    document.getElementById( 'progress' ).textContent = done < DECISIONS.length ? `${ done } of ${ DECISIONS.length } picked` : 'All picked. Press Submit in Babysit.'
    parent.postMessage( { type: 'babysit:save', state: { picks } }, '*' )
}

const list = ( items, cls, sign ) => items.map( text => `<li class="${ cls }"><b>${ sign }</b>${ text }</li>` ).join( '' )

DECISIONS.forEach( ( d, number ) => {

    const best = d.options.find( ( { id } ) => id === d.rec )
    const screens = SCREENS.filter( ( [ id ] ) => !d.screens || d.screens.includes( id ) )
    // What can be previewed: today, and every option with a picture
    const shots = d.id === 'limit' ? [] : [
        ...d.today ? [ [ d.today, 'Today' ] ] : [],
        ...d.options.filter( ( { id } ) => id !== 'no' ).map( o => [ o.shot || o.id, o.name ] ),
    ]
    const shown = { shot: best.shot || best.id, screen: screens[ small && !d.screens ? 1 : 0 ][ 0 ] }

    const section = document.createElement( 'section' )
    section.className = 'decision'
    section.innerHTML = `
        <div class="head"><h2>${ number + 1 }. ${ d.title }</h2><p class="muted">${ d.why }</p>
            <p><span class="rec">★ Recommended</span> <b>${ best.name }.</b> ${ d.rec_why }</p></div>
        ${ shots.length > 1 ? `<div class="tabs" role="group" aria-label="Option to preview"><span>Preview</span>${ shots.map( ( [ id, name ] ) => `<button data-shot="${ id }">${ name }</button>` ).join( '' ) }</div>` : '' }
        ${ shots.length ? `<div class="screens" role="group" aria-label="Screen to preview">${ screens.map( ( [ id, name ] ) => `<button data-screen="${ id }">${ name }</button>` ).join( '' ) }</div><figure><div class="stage"><img></div><figcaption hidden></figcaption></figure>` : '' }
        <div class="cards" role="group" aria-label="${ d.title }">${ d.options.map( o => `<div class="card" data-option="${ o.id }">
            <button class="pick" aria-pressed="false"><i aria-hidden="true">✓</i><span>${ o.name }${ o === best ? ' <span class="rec" title="Recommended">★</span>' : '' }</span></button>
            <button class="info" aria-expanded="false" aria-label="More about ${ o.name }"><span>i</span></button>
            <div class="more" hidden>${ o.info }</div>
            <ul>${ list( o.plus, 'plus', '+' ) }${ list( o.minus, 'minus', '−' ) }</ul>
        </div>` ).join( '' ) }</div>
        ${ d.more ? `<details><summary>Good to know</summary><ul>${ d.more.map( text => `<li>${ text }</li>` ).join( '' ) }</ul></details>` : '' }
        <label class="comment">Comment<textarea rows="1" placeholder="Optional"></textarea></label>`
    document.getElementById( 'page' ).append( section )

    const draw = () => {
        if( !shots.length ) return
        const [ , view ] = shown.screen.split( '-' )
        const image = section.querySelector( '.stage img' )
        section.querySelector( '.stage' ).dataset.view = view
        image.width = view === 'desk' ? 1280 : 390
        image.height = view === 'desk' ? 820 : 760
        image.src = `img/${ shown.screen }-${ shown.shot }-${ dark.matches ? 'dark' : 'light' }.webp`
        // Small screens scroll a desktop picture: start where the message is
        const stage = image.parentElement
        stage.scrollLeft = ( stage.scrollWidth - stage.clientWidth ) * ( shown.screen === 'msg-desk' ? 1 : .5 )
        const note = [
            shown.shot === d.today && shown.screen.startsWith( 'new' ) && 'New thread has no paperclip today. Pick a Message screen to see how it works there.',
            d.options.find( o => o.id === shown.shot )?.note,
            small && view === 'desk' && 'Swipe sideways to see the whole screen.',
        ].filter( Boolean ).join( ' ' )
        Object.assign( section.querySelector( 'figcaption' ), { textContent: note, hidden: !note } )
        image.alt = `${ shots.find( ( [ id ] ) => id === shown.shot )[ 1 ] }: ${ SCREENS.find( ( [ id ] ) => id === shown.screen )[ 1 ] }`
        section.querySelectorAll( '[data-shot]' ).forEach( button => button.setAttribute( 'aria-pressed', button.dataset.shot === shown.shot ) )
        section.querySelectorAll( '[data-screen]' ).forEach( button => button.setAttribute( 'aria-pressed', button.dataset.screen === shown.screen ) )
    }
    redraws.push( draw )

    section.querySelectorAll( '[data-shot]' ).forEach( button => button.onclick = () => {
        shown.shot = button.dataset.shot
        draw()
    } )
    section.querySelectorAll( '[data-screen]' ).forEach( button => button.onclick = () => { shown.screen = button.dataset.screen; draw() } )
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
            section.querySelectorAll( '.card' ).forEach( other => {
                other.toggleAttribute( 'data-on', other === card )
                other.querySelector( '.pick' ).setAttribute( 'aria-pressed', other === card )
            } )
            if( shots.some( ( [ id ] ) => id === option ) ) shown.shot = option
            draw()
            save()
        }
    } )
    section.querySelector( '.comment textarea' ).oninput = event => { picks[ d.id ].comment = event.target.value; save() }
    draw()

} )

dark.addEventListener( 'change', () => redraws.forEach( draw => draw() ) )

// Backup for when Submit is not around
document.getElementById( 'copy' ).onclick = async ( { currentTarget: button } ) => {
    const text = `Attach several files:\n${ DECISIONS.map( ( { id, title, options } ) => `- ${ title } ${ options.find( option => option.id === picks[ id ].pick )?.name || 'not picked' }${ picks[ id ].comment ? ` (${ picks[ id ].comment })` : '' }` ).join( '\n' ) }`
    const area = Object.assign( document.createElement( 'textarea' ), { value: text } )
    const copied = await navigator.clipboard?.writeText( text ).then( () => true, () => false ) || ( document.body.append( area ), area.select(), document.execCommand( 'copy' ) )
    area.remove()
    button.textContent = copied ? 'Copied' : 'Copy failed'
    setTimeout( () => button.textContent = 'Copy all decisions', 2_000 )
}
