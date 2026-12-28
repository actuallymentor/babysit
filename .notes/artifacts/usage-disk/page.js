// Pictures are the real app with one option drawn in: img/<view>-<option>-<theme>.webp
// (made by ../usage-disk-shots.mjs)
const USAGE_SCREENS = [ [ 'desk', 'Settings' ], [ 'hover', 'Sidebar hover' ], [ 'phone', 'Phone' ] ]
const HOVER_SCREENS = [ [ 'hover', 'Sidebar hover' ] ]
const DISK_SCREENS = [ [ 'desk', 'Desktop' ], [ 'phone', 'Phone' ] ]

// Later pictures show your earlier picks; until you pick, the recommended ones
const chosen = id => picks[ id ].pick || DECISIONS.find( d => d.id === id ).rec
const usage_shot = ( { look = chosen( 'look' ), hover = chosen( 'hover' ) }, view ) => view === 'hover' ? `desk-hover-${ look }-${ hover }` : `${ view }-usage-${ look }`
const disk_shot = ( { view: look = chosen( 'view' ), scope = chosen( 'scope' ), clear = chosen( 'clear' ) }, screen ) => `${ screen }-disk-${ look }-${ scope }-${ clear }`
const usage_now = view => view === 'hover' ? 'desk-hover-now' : `${ view }-usage-now`
const disk_now = view => `${ view }-disk-now`

const DECISIONS = [
    {
        id: 'look', part: 'Account usage', title: 'How should account usage look?', rec: 'table', screens: USAGE_SCREENS, now: usage_now, shot: ( look, view ) => usage_shot( { look }, view ),
        why: 'Today the sample accounts take 1,327 pixels, about two screens of scrolling. Your pick is used in Settings and in the card the sidebar shows when you point at usage.',
        rec_why: 'It is the only one that shows every limit with its reset time, and it fits in 240 pixels on a computer. You compare accounts by looking down one column.',
        options: [
            { id: 'table', name: 'One table', info: 'One row per account, one column for the 5-hour limit and one for the week. Each has a small bar, the percentage used and the time until it resets. A limit for one model gets its own row. Credits, and limits with another period, are a line below. An account that cannot be read says why.', plus: [ 'Every limit and reset time in one view', 'Easy to compare accounts' ], minus: [ 'The most numbers of the three' ] },
            { id: 'lines', name: 'Only the fullest limit', info: 'One line per account with the limit that is closest to running out, fullest on top. A model with its own limit gets its own line. Tap a line to see its other limits.', plus: [ 'The account to worry about is always on top', 'Least to read' ], minus: [ 'Other limits and credits need a tap', 'Accounts change places as you use them' ] },
            { id: 'rings', name: 'Rings', info: 'One ring per account, and one for a model with its own limit. The outer ring is the week, the inner ring the 5-hour limit. The number is the fuller of the two. Point at or tap a ring for exact numbers and reset times.', plus: [ 'You see the state without reading' ], minus: [ 'Reset times and credits need a tap', 'You have to learn which ring is which' ] },
        ],
    },
    {
        id: 'hover', part: 'Account usage', title: 'What should the sidebar show when you point at usage?', rec: 'own', screens: HOVER_SCREENS, now: usage_now, shot: ( hover, view ) => usage_shot( { hover }, view ),
        why: 'Pointing at the usage line at the bottom left now shows one line of text for one account. The server button next to it already opens a card with CPU, memory and disk.',
        rec_why: 'You get what you point at, and the card stays small.',
        options: [
            { id: 'own', name: 'A card for usage', info: 'Pointing at the usage line opens a card with all accounts. The server button keeps its own card.', plus: [ 'Small card, one subject' ], minus: [ 'Two places to point at for the full picture' ] },
            { id: 'joined', name: 'One card for usage and server', info: 'Pointing at the usage line or the server button opens the same card: accounts on top, CPU, memory, swap and disk below. To fit, the server part keeps only percentages. Sizes, load and the heaviest threads move to Settings.', plus: [ 'Everything in one look' ], minus: [ 'A taller card that covers more of the list', 'The server part shows percentages only: no sizes, no heaviest threads' ] },
        ],
    },
    {
        id: 'view', part: 'Disk space', title: 'How should you see what fills the disk?', rec: 'strip', screens: DISK_SCREENS, now: disk_now, shot: ( view, screen ) => disk_shot( { view }, screen ),
        why: 'Clicking Disk opens this window: in the server card, in Settings, or on the button at the bottom left when that warns about the disk. You can open every measured folder to see what is in it. Folder names and sizes in the pictures are made up.',
        rec_why: 'The bar gives the whole disk in one look, and the list keeps every name readable, also on a phone.',
        options: [
            { id: 'strip', name: 'List with one bar on top', info: 'The bar is the whole disk: one color per group, striped for free space. Below it, folders from large to small. Tap one to open it in place, like a tree.', plus: [ 'Whole disk in one look, including free space', 'Every name and size readable' ], minus: [ 'More colors than the plain list' ] },
            { id: 'list', name: 'List only', info: 'Like ncdu: folders from large to small, each with a bar for its size. Tap one to open it in place.', plus: [ 'The least work to build', 'The calmest' ], minus: [ 'You do not see how much of the disk each part is' ] },
            { id: 'blocks', name: 'Squares', info: 'The bigger the block, the bigger the folder. Tap a block to zoom in, and small ones get their names too.', plus: [ 'Big folders jump out, also deep inside others' ], minus: [ 'Small blocks have no name until you zoom in', 'Hard to use on a phone', 'The most work to build' ] },
        ],
    },
    {
        id: 'scope', part: 'Disk space', title: 'Which folders should it measure?', rec: 'whole', screens: DISK_SCREENS, now: disk_now, shot: ( scope, screen ) => disk_shot( { scope }, screen ),
        why: 'Both options include the copies Babysit makes for threads, Docker, your project folders and Babysit’s own data.',
        rec_why: 'You want to know what uses the space, and that may be something outside Babysit, such as downloads or logs.',
        options: [
            { id: 'whole', name: 'The whole disk', info: 'Also measures the rest of your home folder and the system folders. Babysit runs as a normal user, so some system folders stay closed. The used space that is left over shows as one row, “Not measured”. A second disk gets a list of its own.', plus: [ 'Finds large files anywhere' ], minus: [ 'More work to build than the other', 'Can take minutes on a large disk; results appear as they come in' ] },
            { id: 'ours', name: 'Only Babysit and your projects', info: 'Measures thread copies, Docker, the project folders Babysit knows and its own data. All other used space is one row, “Everything else”, that you cannot open.', plus: [ 'Faster, and less work to build', 'Only things you manage with Babysit' ], minus: [ 'If “Everything else” is big, you still do not know why' ] },
        ],
    },
    {
        id: 'clear', part: 'Disk space', title: 'How should it help you free up space?', rec: 'hint', screens: DISK_SCREENS, now: disk_now, shot: ( clear, screen ) => disk_shot( { clear }, screen ),
        why: 'The command “babysit prune” already deletes safely, but only in a terminal on the server. The pictures count what it clears by default.',
        rec_why: 'It answers “what can go?” with little work, and nothing can be deleted from the browser by accident. Buttons can be added later.',
        options: [
            { id: 'hint', name: 'Say what can go, and how', info: 'Rows show how much “babysit prune” clears by default: thread copies unused for 30 days, pages and files an agent published over 30 days ago in a thread that is now closed, Babysit’s own unused Docker images, and Docker’s build cache unused for 7 days. That cache is shared by all projects on the server, which rebuild what they need. Copies in use or archived stay. “Up to”, because Docker’s parts can share data. The bottom line has the command to copy. Your projects and other folders never get this label: only you know what may go there.', plus: [ 'You see at once where the easy space is', 'Nothing is deleted from the browser' ], minus: [ 'You need a terminal on the server to do it' ] },
            { id: 'buttons', name: 'Buttons that free it up', info: 'The same labels as buttons. A button lists exactly what will be deleted and asks you to confirm. Same safety rules as “babysit prune”. Only the admin sees them.', plus: [ 'Clean up from the browser, also on a phone' ], minus: [ 'Clearly more work: a new, careful way to delete from the web' ] },
            { id: 'none', name: 'Only show sizes', info: 'No labels and no buttons. You decide what to delete and do it yourself.', plus: [ 'The simplest window' ], minus: [ 'You have to work out what is safe to delete' ] },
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
    const shown = { option: best, today: false, screen: small && screens.some( ( [ id ] ) => id === 'phone' ) ? 'phone' : screens[ 0 ][ 0 ] }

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
        <div class="screens" role="group" aria-label="Picture">${ screens.map( ( [ id, name ] ) => `<button data-screen="${ id }">${ name }</button>` ).join( '' ) }<label><input type="checkbox" data-today > Show today’s version</label></div><figure><figcaption data-caption></figcaption><div class="stage"><img></div></figure>
        <label class="comment">Comment<textarea rows="1" placeholder="Optional"></textarea></label>`
    sections.set( d.id, section )
    if( d.part !== part ) {
        part = d.part
        document.getElementById( 'page' ).append( Object.assign( document.createElement( 'h2' ), { className: 'part', textContent: part } ) )
    }
    document.getElementById( 'page' ).append( section )

    const draw = () => {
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
    const text = `Account usage and disk space:\n${ DECISIONS.map( ( { id, title, options } ) => `- ${ title } ${ options.find( option => option.id === picks[ id ].pick )?.name || 'not picked' }${ picks[ id ].comment ? ` (${ picks[ id ].comment })` : '' }` ).join( '\n' ) }`
    const area = Object.assign( document.createElement( 'textarea' ), { value: text } )
    const copied = await navigator.clipboard?.writeText( text ).then( () => true, () => false ) || ( document.body.append( area ), area.select(), document.execCommand( 'copy' ) )
    area.remove()
    button.textContent = copied ? 'Copied' : 'Copy failed'
    setTimeout( () => button.textContent = 'Copy all decisions', 2_000 )
}
