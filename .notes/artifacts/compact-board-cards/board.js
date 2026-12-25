// Sample threads (the app's own test data) and every way to draw them

const STATES = {
    question: { icon: `ListChecks`, label: `Waiting on your answer`, tint: `--warning`, ink: `--warning-text`, edge: `--warning` },
    ask: { icon: `MessageCircleQuestion`, label: `Asks you`, tint: `--warning`, ink: `--warning-text`, edge: `--warning` },
    stuck: { icon: `CircleAlert`, label: `Stuck`, tint: `--danger`, ink: `--danger`, edge: `--danger` },
    auth: { icon: `Gauge`, label: `Logged out or limit hit`, tint: `--critical`, ink: `--critical-text`, edge: `--warning` },
    done: { icon: `CircleCheck`, label: `Finished, unread`, tint: `--success`, ink: `--success`, edge: `--success` },
    dry: { icon: `ListX`, label: `Queue ran dry`, tint: `--warning`, ink: `--warning-text`, edge: `--warning` },
    running: { icon: `Activity`, label: `Running`, tint: `--accent`, ink: `--primary`, edge: `--accent` },
    frozen: { icon: `Snowflake`, label: `Frozen`, tint: `--accent`, ink: `--muted` },
    idle: { icon: `Moon`, label: `Idle`, tint: `--muted`, ink: `--muted` },
}

const AGENTS = { claude: [ `C`, `Claude`, `#e07c5a` ], codex: [ `X`, `Codex`, `#88a0d0` ], opencode: [ `O`, `OpenCode`, `#8fbf7a` ], agy: [ `A`, `Antigravity`, `#c7a3e8` ] }

const HUES = { babysit: 86, couchcaster: 40, dolist: 119 }

const BOARD = {
    needs: [
        { state: `question`, agent: `claude`, title: `Pick a database`, repo: `babysit`, time: `2m`, text: `Scaffolding storage; blocked on a database choice and a feature list.` },
        { state: `ask`, agent: `claude`, title: `Thread view redesign`, repo: `babysit`, time: `6m`, text: `Should compact density be the default on desktop, or comfortable?` },
        { group: `Find bugs in this repository`, repo: `babysit`, members: [
            { state: `ask`, agent: `claude`, text: `Two suspects so far: a race in the queue claim and an unchecked JSON parse. Fix them now, or keep looking and report first?` },
            { state: `running`, agent: `codex`, text: `Hunting bugs; scanning the thread runtime.` },
            { state: `idle`, agent: `agy`, text: `Finished: one bug found and fixed on a branch.` },
        ] },
        { state: `stuck`, agent: `codex`, title: `Fix cast session sync drift`, repo: `couchcaster`, time: `38m`, text: `Chasing a clock-drift bug in cast sync. The agent keeps re-running the same flaky integration test without changing code.` },
        { state: `auth`, agent: `claude`, title: `Paginate the tasks API`, repo: `dolist`, time: `55m`, text: `Cursor pagination for /tasks is half done; blocked on the account usage limit.`, note: `Ask Sam before changing the page size` },
        { state: `done`, agent: `codex`, title: `PWA cache busting for the service worker`, repo: `babysit`, time: `12m`, text: `Finished: sw.js, manifest and icons are no longer cached immutably; fingerprinted assets still are. Build and e2e green.` },
        { state: `dry`, agent: `opencode`, title: `Document babysit queue`, repo: `couchcaster`, time: `25m`, text: `Worked through a three-item docs queue; idle with nothing left to do.` },
    ],
    working: [
        { state: `running`, agent: `claude`, title: `Phone layout for thread view`, repo: `babysit`, time: `3m`, text: `Forked from thread-view to build the phone layout: bottom tabs done, stacked board in progress.` },
    ],
    idle: [
        { state: `frozen`, agent: `opencode`, title: `WDA supervisor`, repo: `babysit`, time: `4h`, text: `WDA supervisor loop works; frozen to save RAM.` },
        { state: `idle`, agent: `claude`, title: `Host mode spike`, repo: `couchcaster`, time: `1d`, text: `Exploratory spike for host mode; results written up.`, snoozed: `Mon 09:00` },
    ],
}

const COLUMN_TITLES = { needs: `Needs you · 7`, working: `Working · 1`, idle: `Idle · 2` }

// ── Parts ───────────────────────────────────────────────────────────

const paint = row => {
    const { tint, ink, edge } = STATES[ row.state ]
    return `--tint:var(${ tint });--ink:var(${ ink });${ edge && !row.snoozed ? `--stripe:var(${ edge })` : `` }`
}
const words = row => `<span class="words">${ ICONS[ STATES[ row.state ].icon ] }<span>${ STATES[ row.state ].label }</span></span>`
const glyph = row => `<span class="glyph" role="img" aria-label="${ STATES[ row.state ].label }" title="${ STATES[ row.state ].label }">${ ICONS[ STATES[ row.state ].icon ] }</span>`
const mono = row => `<span class="mono" style="--agent:${ AGENTS[ row.agent ][ 2 ] }" title="${ AGENTS[ row.agent ][ 1 ] }">${ AGENTS[ row.agent ][ 0 ] }</span>`
const pill = row => `<span class="pill" style="--hue:${ HUES[ row.repo ] }">${ row.repo }</span>`
const dots = `<span class="dots">${ ICONS.Ellipsis }</span>`
const note = row => row.note ? `<span class="note">${ ICONS.StickyNote }<span>${ row.note }</span></span>` : ``
const note_mark = row => row.note ? `<span class="notemark" title="${ row.note }">${ ICONS.StickyNote }</span>` : ``
const snooze = row => `<span class="snooze">${ ICONS.AlarmClock }${ row.snoozed }</span>`
const when = row => row.snoozed ? snooze( row ) : `<time>${ row.time }</time>`

const wrap = ( kind, row, inner ) => `<article class="card ${ kind }${ row.snoozed ? ` hollow` : `` }" style="${ paint( row ) }">${ inner }</article>`

// ── Cards ───────────────────────────────────────────────────────────

const two_lines = row => wrap( `c two`, row, `${ glyph( row ) }<div class="body">
    <div class="row"><strong>${ row.title }</strong>${ note_mark( row ) }${ when( row ) }${ dots }</div>
    <div class="second">${ pill( row ) }<p>${ row.text }</p></div></div>` )

const one_line = ( row, menu = false ) => wrap( `c line${ menu ? ` keep` : `` }`, row, `${ glyph( row ) }
    <div class="row"><strong>${ row.title }</strong>${ note_mark( row ) }${ pill( row ) }${ when( row ) }${ menu ? dots : `<span class="hover">${ dots }</span>` }</div>` )

// Trouble is named in words; a question or a finished thread speaks for itself
const trouble = row => [ `stuck`, `auth`, `dry` ].includes( row.state ) ? `<b class="trouble">${ STATES[ row.state ].label }:</b> ` : ``

const ask_card = row => wrap( `c two ask`, row, `${ glyph( row ) }<div class="body">
    <div class="row"><strong>${ row.title }</strong>${ when( row ) }${ dots }</div>
    <p>${ pill( row ) } ${ trouble( row ) }${ row.text }</p>${ note( row ) }</div>` )

const CARDS = {

    today: row => wrap( `today`, row, `<div>${ words( row ) }<time>${ row.time }</time></div>
        <div>${ mono( row ) }<strong>${ row.title }</strong></div><p>${ row.text }</p>${ note( row ) }${ pill( row ) }${ row.snoozed ? snooze( row ) : `` }${ dots }` ),

    tidy: row => wrap( `c tidy`, row, `<div class="row">${ mono( row ) }<strong>${ row.title }</strong><time>${ row.time }</time>${ dots }</div>
        <p>${ row.text }</p>${ note( row ) }<div class="row foot">${ words( row ) }${ row.snoozed ? snooze( row ) : `` }${ pill( row ) }</div>` ),

    two: two_lines,
    line: row => one_line( row ),

    // Size follows urgency: two lines for the ask, work in two lines, rest in one
    urgent: ( row, column ) => column === `needs` ? ask_card( row ) : column === `working` ? two_lines( row ) : one_line( row, true ),
}

// ── Groups ──────────────────────────────────────────────────────────

const slim_member = row => `<div class="m${ row.state === `ask` ? ` asks` : `` }" style="${ paint( row ) }">${ glyph( row ) }<span><b>${ AGENTS[ row.agent ][ 1 ] }</b>${ row.text }</span>${ dots }</div>`
const compact_head = item => `<header>${ ICONS.Layers }<strong>${ item.group }</strong>${ pill( item ) }${ dots }</header>`

const GROUPS = {

    today: item => `<article class="group g-today"><header>${ ICONS.Layers }<strong>${ item.group }</strong><small>3 agents</small>${ dots }</header>
        ${ item.members.map( row => `<div class="member" style="${ paint( row ) }"><div>${ mono( row ) }<strong>${ AGENTS[ row.agent ][ 1 ] }</strong>${ words( row ) }${ dots }</div><p>${ row.text }</p></div>` ).join( `` ) }
        <footer style="display:flex;padding:2px 2px 0">${ pill( item ) }</footer></article>`,

    slim: item => `<article class="group g-c">${ compact_head( item ) }${ item.members.map( slim_member ).join( `` ) }</article>`,

    fold: item => `<article class="group g-c g-fold" style="${ paint( item.members[ 0 ] ) }">${ compact_head( item ) }
        <button class="fold" type="button" aria-expanded="false" aria-label="Show the 3 agents">${ item.members.map( row => `<span class="duo" style="${ paint( row ) }">${ mono( row ) }${ ICONS[ STATES[ row.state ].icon ] }</span>` ).join( `` ) }${ ICONS.ChevronDown }</button>
        <div hidden>${ item.members.map( slim_member ).join( `` ) }</div></article>`,
}

// ── Devices ─────────────────────────────────────────────────────────

const DEVICES = {
    phone: { label: `Phone`, icon: `Smartphone`, width: 390, height: 844, touch: true, stacked: true },
    tablet: { label: `Tablet`, icon: `Tablet`, width: 820, height: 1180, side: 288, touch: true, stacked: true },
    landscape: { label: `Tablet, wide`, icon: `Tablet`, width: 1180, height: 820, side: 306, touch: true },
    desktop: { label: `Desktop`, icon: `Monitor`, width: 1440, height: 900, side: 368 },
}

const TODAY = { card: `today`, group: `today`, frame: `today`, where: `all` }

/**
 * One whole screen of the app.
 * @param {string} device - Key of DEVICES
 * @param {Object} look - { card, group, frame, where }
 */
const draw = ( device, look ) => {

    const { side, touch, stacked } = DEVICES[ device ]

    // "Small screens only": anything with a mouse keeps today's cards
    const kept = look.where !== `all` && device === `desktop`
    const { card, group, frame } = kept ? TODAY : look

    const classes = [ `app`, side ? `side` : `phone`, touch && `touch`, !stacked && `wide`, stacked && frame !== `today` && `flat`, stacked && frame === `edge` && `edge` ]
    const columns = Object.entries( BOARD ).map( ( [ column, items ] ) => `<section class="col"><h4>${ COLUMN_TITLES[ column ] }</h4>
        ${ items.map( item => item.group ? GROUPS[ group ]( item ) : CARDS[ card ]( item, column ) ).join( `` ) }</section>` ).join( `` )

    const counts = stacked && frame !== `today` ? `7 need you · 14 live · 2 loops` : `7 threads need you · 14 live · 2 loops running`
    const board = `<div class="scroll" tabindex="0" aria-label="Sample board"><div class="page"><header><div><h3>Board</h3><p>${ counts }</p></div><span class="new">${ ICONS.Plus }New thread</span></header><div class="cols">${ columns }</div></div></div>`

    return `<div class="${ classes.filter( Boolean ).join( ` ` ) }" style="--side:${ side || 0 }px">
        ${ side ? `<div class="sidebar" data-side="${ device }"></div>${ board }` : `<div class="topbar"><img src="icon.svg" alt="">Babysit${ ICONS.ChartColumn }${ ICONS.Settings }</div>${ board }<div class="tabs"><span class="home">${ ICONS.LayoutDashboard }<b>7</b></span>${ ICONS.MessagesSquare }${ ICONS.SquarePen }</div>` }
    </div>`
}
