// Draws the usage and disk options into the real app (fixture data) and saves one picture per
// option, screen and theme. Run after a web build: node .notes/artifacts/usage-disk-shots.mjs
import { createRequire } from 'node:module'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { start_fixture_server } from '../../web/dev/fixture-server.js'

const load = createRequire( new URL( '../../web/', import.meta.url ) )
const puppeteer = load( 'puppeteer-core' )
const lucide = load( 'lucide-react' )
const { renderToStaticMarkup } = load( 'react-dom/server' )
const { createElement } = load( 'react' )
const OUT = new URL( './usage-disk/img/', import.meta.url ).pathname
const wait = ms => new Promise( done => setTimeout( done, ms ) )
mkdirSync( OUT, { recursive: true } )

const icon = name => renderToStaticMarkup( createElement( lucide[ name ], { strokeWidth: 1.5 } ) )

// ── Usage ───────────────────────────────────────────────────────────

const HOUR = 3_600_000
const soon = hours => new Date( Date.now() + hours * HOUR + 60_000 ).toISOString()
const limit = ( name, used_percent, hours, more = {} ) => ( { name, used_percent, remaining_percent: null, used: null, limit: null, remaining: null, unit: null, unlimited: false, resets_at: hours ? soon( hours ) : null, ...more } )
const credits = limit( 'credit balance', null, null, { remaining: '1250.0000000000', unit: 'credits' } )

// Shaped and named like real provider answers, Antigravity's twin names included
const USAGE = {
    fetched_at: new Date( Date.now() - 120_000 ).toISOString(), stale: false,
    agents: [
        { agent: 'claude', account: 'work', provider: 'anthropic', status: 'ok', message: null, limits: [ limit( 'five_hour', 62, 1.2 ), limit( 'seven_day', 84, 74 ), limit( 'weekly_scoped / Fable', 40, 74 ) ] },
        { agent: 'claude', account: 'personal', provider: 'anthropic', status: 'ok', message: null, limits: [ limit( 'five_hour', 18, 3.4 ), limit( 'seven_day', 23, 122 ) ] },
        { agent: 'codex', account: null, provider: 'openai', status: 'ok', message: null, limits: [ limit( 'codex / 10080 min', 2, 159 ), credits ] },
        { agent: 'antigravity', account: null, provider: 'google', status: 'ok', message: null, limits: [ limit( 'Weekly Limit Remaining / weekly', 18.1, 74 ), limit( 'Five Hour Limit Remaining / 5h', 1.5, 4.7 ), limit( 'Weekly Limit Remaining / weekly', 0 ), limit( 'Five Hour Limit Remaining / 5h', 0 ) ] },
        { agent: 'opencode', account: null, provider: 'openai', status: 'ok', message: null, limits: [ limit( 'codex / 10080 min', 2, 159 ), credits ] },
    ],
}

// The same numbers, tidied: [ name, account, 5-hour, its reset, week, its reset, extra ]
const ROWS = [
    { name: 'Claude', sub: 'work', five: [ 62, '1h 12m' ], week: [ 84, '3d 2h' ] },
    { name: 'Claude', sub: 'work, Fable', five: null, week: [ 40, '3d 2h' ] },
    { name: 'Claude', sub: 'personal', five: [ 18, '3h 24m' ], week: [ 23, '5d 2h' ] },
    { name: 'Codex, OpenCode', sub: '', five: null, week: [ 2, '6d 15h' ] },
    { name: 'Antigravity', sub: 'pool 1', five: [ 1.5, '4h 42m' ], week: [ 18, '3d 2h' ] },
    { name: 'Antigravity', sub: 'pool 2', five: [ 0, '' ], week: [ 0, '' ] },
]
const EXTRA = 'Codex, OpenCode: 1,250 credits left'

const tone = percent => percent >= 100 ? 'var(--critical)' : percent > 80 ? 'var(--warning)' : 'var(--primary)'
const bar = percent => `<i class="ud-bar"><b style="background:${ tone( percent ) };width:${ percent }%"></b></i>`
const who = row => `<span class="ud-who"><b>${ row.name }</b>${ row.sub ? ` ${ row.sub }` : '' }</span>`

const usage_table = () => {
    const cell = value => value ? `<span class="ud-cell">${ bar( value[ 0 ] ) }<b${ value[ 0 ] > 80 ? ' class="ud-warn"' : '' }>${ value[ 0 ] }%</b><small>${ value[ 1 ] }</small></span>` : '<span class="ud-cell"><i></i><small>–</small><small></small></span>'
    return `<div class="ud-table"><div class="ud-tr ud-th"><span></span><span>5 hours <small>resets in</small></span><span>Week <small>resets in</small></span></div>${ ROWS.map( row => `<div class="ud-tr">${ who( row ) }${ cell( row.five ) }${ cell( row.week ) }</div>` ).join( '' ) }<p>${ EXTRA }</p></div>`
}

const usage_lines = () => {
    const tightest = ROWS.map( row => {
        const [ five, week ] = [ row.five?.[ 0 ] ?? -1, row.week?.[ 0 ] ?? -1 ]
        return { row, percent: Math.max( five, week ), kind: five > week ? '5 hours' : 'Week', reset: ( five > week ? row.five : row.week )[ 1 ] }
    } ).sort( ( one, two ) => two.percent - one.percent )
    return `<div class="ud-lines">${ tightest.map( ( { row, percent, kind, reset } ) => `<div>${ who( row ) }${ bar( percent ) }<b${ percent > 80 ? ' class="ud-warn"' : '' }>${ percent }%</b><small>${ kind }${ reset ? ` · ${ reset }` : '' }</small></div>` ).join( '' ) }</div>`
}

const usage_rings = () => {
    const ring = ( percent, radius ) => {
        const around = 2 * Math.PI * radius
        return `<circle cx="32" cy="32" r="${ radius }" stroke="var(--line)"/>${ percent > 0 ? `<circle cx="32" cy="32" r="${ radius }" stroke="${ tone( percent ) }" stroke-dasharray="${ around * percent / 100 } ${ around }" stroke-linecap="round" transform="rotate(-90 32 32)"/>` : '' }`
    }
    return `<div class="ud-rings">${ ROWS.map( row => {
        const five = row.five?.[ 0 ]
        const week = row.week?.[ 0 ]
        return `<div><svg viewBox="0 0 64 64" fill="none" stroke-width="5">${ ring( week, 28 ) }${ five === undefined ? '' : ring( five, 20 ) }<text x="32" y="36.5" text-anchor="middle">${ Math.round( Math.max( five ?? 0, week ) ) }%</text></svg><span><b>${ row.name }</b><small>${ row.sub || '&nbsp;' }</small></span></div>`
    } ).join( '' ) }</div><p class="ud-key">Outer ring: week. Inner ring: 5 hours. The number is the fuller one.</p>`
}

const LOOKS = { table: usage_table, lines: usage_lines, rings: usage_rings }

// ── Disk ────────────────────────────────────────────────────────────

// Made-up sizes in GB on a 480 GB disk. `can`: what `babysit prune` would offer to delete
const COPIES = [
    { name: 'copy-table-buttons', note: 'babysit · unused 41d ago', gb: 14, can: 14 },
    { name: 'player-rewrite', note: 'dolist · unused 38d ago', gb: 12, can: 12 },
    { name: 'web-notes-autosave', note: 'babysit · open', gb: 11, can: 0 },
    { name: 'login-jump', note: 'dolist · unused 33d ago', gb: 11, can: 11 },
    { name: '19 more', note: '', gb: 48, can: 0 },
]
const DOCKER = [ { name: 'Build cache', gb: 61, can: 44 }, { name: 'Images', gb: 54, can: 18 }, { name: 'Containers, volumes', gb: 33 } ]
const PROJECTS = [ { name: 'couchcaster', gb: 29 }, { name: 'babysit', gb: 17 }, { name: 'loopneus', gb: 14 }, { name: '11 more', gb: 11 } ]
const OURS = [
    { name: 'Docker', note: 'all projects', gb: 148, can: 62, hue: 200, kids: DOCKER },
    { name: 'Thread copies', note: '~/.babysit/clones', gb: 96, can: 37, hue: 235, kids: COPIES, open: true },
    { name: 'Projects', note: '~/code', gb: 71, hue: 305, kids: PROJECTS },
    { name: 'Babysit data', note: 'archive, files, voice', gb: 9, can: 2, hue: 165, kids: [ { name: 'Archive', gb: 5 }, { name: 'Pages and files', gb: 3, can: 2 }, { name: 'Voice', gb: 1 } ] },
]
const TREES = {
    ours: [ ...OURS, { name: 'Everything else', note: 'not looked into', gb: 78, plain: true } ],
    whole: [ ...OURS, { name: 'Home folder', note: '~, the rest', gb: 38, hue: 270, kids: [ { name: '.cache', gb: 15 }, { name: 'Downloads', gb: 13 }, { name: '.npm', gb: 6 }, { name: 'more', gb: 4 } ] }, { name: 'System', note: '/usr, /var, logs', gb: 31, hue: 130, kids: [ { name: '/var', gb: 17 }, { name: '/usr', gb: 14 } ] }, { name: 'Not measured', note: 'no permission', gb: 9, plain: true } ],
}
const FREE = 78
const TOTAL = 480

const fill = part => part.plain ? 'var(--border)' : `oklch(var(--repo-dot) ${ part.hue })`
const by_size = parts => [ ...parts ].sort( ( one, two ) => two.gb - one.gb )

const disk_strip = parts => `<div class="ud-strip">${ parts.map( part => `<i style="background:${ fill( part ) };flex:${ part.gb }"></i>` ).join( '' ) }<i class="ud-free" style="flex:${ FREE }"></i></div>`

const disk_list = ( parts, clear, dots ) => {
    const top = Math.max( ...parts.map( part => part.gb ) )
    const row = ( part, parent ) => `<div class="ud-row${ parent ? ' ud-kid' : '' }">
        <span class="ud-fold">${ part.kids ? icon( part.open ? 'ChevronDown' : 'ChevronRight' ) : '' }</span>
        <span class="ud-name">${ dots && !parent ? `<i class="ud-dot" style="background:${ fill( part ) }"></i>` : '' }<b>${ part.name }</b> <small>${ part.note || '' }</small></span>
        ${ clear === 'none' || !part.can ? '<span></span>' : clear === 'buttons' && !parent ? `<span class="ud-btn">Free up to ${ part.can } GB…</span>` : `<span class="ud-can">${ parent ? '' : 'up to ' }${ part.can } GB can go</span>` }
        <i class="ud-bar"><b style="background:${ fill( parent || part ) };width:${ part.gb / top * 100 }%"></b></i><b class="ud-gb">${ part.gb } GB</b></div>`
    return `<div class="ud-list">${ by_size( parts ).map( part => row( part ) + ( part.open ? part.kids.map( kid => row( kid, part ) ).join( '' ) : '' ) ).join( '' ) }</div>`
}

// Squarified: rows of blocks as close to square as they get
const squares = ( parts, x, y, w, h ) => {
    const area = parts.reduce( ( sum, part ) => sum + part.gb, 0 )
    const left = by_size( parts )
    const placed = []
    const worst = ( line, side, scale ) => {
        const sum = line.reduce( ( total, part ) => total + part.gb, 0 ) * scale
        return Math.max( ...line.map( part => {
            const size = part.gb * scale
            return Math.max( side * side * size / ( sum * sum ), sum * sum / ( side * side * size ) )
        } ) )
    }
    const scale = w * h / area
    while( left.length ) {
        const side = Math.min( w, h )
        const line = [ left.shift() ]
        while( left.length && worst( [ ...line, left[ 0 ] ], side, scale ) <= worst( line, side, scale ) ) line.push( left.shift() )
        const deep = line.reduce( ( total, part ) => total + part.gb, 0 ) * scale / side
        let at = 0
        for( const part of line ) {
            const long = part.gb * scale / deep
            placed.push( w >= h ? { part, x, y: y + at, w: deep, h: long } : { part, x: x + at, y, w: long, h: deep } )
            at += long
        }
        if( w >= h ) { x += deep; w -= deep } else { y += deep; h -= deep }
    }
    return placed
}

const disk_blocks = ( parts, clear, view ) => {
    const [ w, h ] = view === 'phone' ? [ 350, 430 ] : [ 726, 400 ]
    const box = ( { x, y, w: wide, h: tall }, cls, style, body ) => `<div class="${ cls }" style="height:${ tall - 3 }px;left:${ x }px;top:${ y }px;width:${ wide - 3 }px;${ style }">${ body }</div>`
    return `<div class="ud-map" style="height:${ h }px;width:${ w }px">${ squares( parts, 0, 0, w, h ).map( block => {
        const { part } = block
        const paint = part.plain ? 'background:var(--line);' : `background:oklch(var(--repo-fill) ${ part.hue });color:oklch(var(--repo-ink) ${ part.hue });`
        const roomy = block.w > 84 && block.h > 34
        const head = roomy ? `<b>${ part.name }</b><small>${ part.gb } GB${ clear !== 'none' && part.can && block.w > 190 ? ` · up to ${ part.can } GB can go` : '' }</small>` : ''
        const kids = part.kids && roomy ? squares( part.kids, 4, 40, block.w - 11, block.h - 47 ).map( kid => box( kid, 'ud-in', '', kid.w > 44 && kid.h > 34 ? `<span>${ kid.part.name }</span><small>${ kid.part.gb } GB</small>` : '' ) ).join( '' ) : ''
        return box( block, 'ud-block', paint, head + kids )
    } ).join( '' ) }</div>`
}

const disk_view = ( { look, scope, clear }, view ) => {
    // Phones: folded, so the advice at the bottom shows
    const parts = TREES[ scope ].map( part => view === 'phone' ? { ...part, open: false } : part )
    const head = `<div class="ud-head"><b>${ TOTAL - FREE } GB used</b><span>${ FREE } GB free of ${ TOTAL } GB</span><small>Measured 4 min ago ${ icon( 'RefreshCw' ) }</small></div>`
    const foot = clear === 'hint' ? `<div class="ud-foot"><span><b>Up to 101 GB can go.</b> On the server, run <code>babysit prune</code>. It asks before it deletes.</span>${ icon( 'Copy' ) }</div>`
        : clear === 'buttons' && look === 'blocks' ? '<div class="ud-foot"><span><b>Up to 101 GB can go.</b></span><span class="ud-btn">Docker: free up to 62 GB…</span><span class="ud-btn">Thread copies: free up to 37 GB…</span></div>' : ''
    return head + { list: () => disk_list( parts, clear ), strip: () => disk_strip( by_size( parts ) ) + disk_list( parts, clear, true ), blocks: () => disk_blocks( parts, clear, view ) }[ look ]() + foot
}

// ── Pictures ────────────────────────────────────────────────────────

const CSS = `
.ud-bar { background: var(--soft); border-radius: 99px; display: block; height: 6px; overflow: hidden; }
.ud-bar > b { border-radius: inherit; display: block; height: 100%; min-width: 2px; }
.ud-who { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); } .ud-who b { color: var(--text); font-weight: 600; }
.ud-warn { color: var(--warning-text); }
.ud-table, .ud-lines { display: grid; font-size: .875rem; font-variant-numeric: tabular-nums; padding: .5rem 1rem; }
.ud-table > p, .ud-key { color: var(--muted); font-size: .8125rem; margin: 0; padding: .375rem 0 .25rem; }
.ud-tr { align-items: center; display: grid; gap: 1.5rem; grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr) minmax(0, 1fr); min-height: 1.75rem; }
.ud-tr + .ud-tr, .ud-lines > div + div { border-top: 1px solid var(--line); }
.ud-th span { display: flex; justify-content: space-between; } .ud-th small { font-weight: 400; } .ud-th { color: var(--muted); font-size: .75rem; font-weight: 700; min-height: 1.5rem; }
.ud-cell { align-items: center; display: grid; gap: .5rem; grid-template-columns: minmax(1rem, 1fr) 2.375rem 3.25rem; } .ud-cell b { font-weight: 600; text-align: right; } .ud-cell small { color: var(--muted); font-size: .75rem; text-align: right; }
.ud-lines > div { align-items: center; display: grid; gap: .75rem; grid-template-columns: minmax(0, 1fr) minmax(2rem, 1fr) 2.5rem 6.5rem; min-height: 1.75rem; } .ud-lines div > b { font-weight: 600; text-align: right; } .ud-lines small { color: var(--muted); font-size: .75rem; }
.ud-rings { display: flex; flex-wrap: wrap; gap: .75rem .5rem; padding: .75rem 1rem .25rem; } .ud-rings > div { display: grid; flex: 1 0 5.75rem; gap: .25rem; justify-items: center; text-align: center; }
.ud-rings svg { height: 4rem; width: 4rem; } .ud-rings text { fill: var(--text); font: 700 14px 'Nunito Variable', system-ui; } .ud-rings span { display: grid; font-size: .8125rem; line-height: 1.3; } .ud-rings b { font-weight: 600; } .ud-rings small { color: var(--muted); }
.ud-key { padding: .25rem 1rem .75rem; }
/* Hover card, as the server card looks today */
.ud-card { background: var(--surface); border: 1px solid var(--line); border-radius: .75rem; bottom: calc(100% + .375rem); box-shadow: 0 10px 28px rgb(0 0 0 / 18%); color: var(--text); left: .5rem; padding: .25rem 0 .375rem; position: absolute; width: 29rem; z-index: 99; }
.ud-card > h4 { display: flex; font: 700 .8125rem 'Nunito Variable', system-ui; justify-content: space-between; margin: 0; padding: .5rem .875rem .125rem; } .ud-card h4 small { color: var(--muted); font-weight: 400; }
.ud-card .ud-table, .ud-card .ud-lines { font-size: .8125rem; padding: .125rem .875rem; } .ud-card .ud-tr { gap: .75rem; grid-template-columns: 8.75rem 1fr 1fr; } .ud-card .ud-rings { padding: .5rem .875rem 0; } .ud-card .ud-rings > div { flex-basis: 30%; } .ud-card .ud-key { padding: .375rem .875rem; }
.ud-server { border-top: 1px solid var(--line); display: grid; font-size: .8125rem; gap: .125rem 1.25rem; grid-template-columns: 1fr 1fr; margin-top: .375rem; padding: .5rem .875rem .25rem; } .ud-server h4 { font: 700 .8125rem 'Nunito Variable', system-ui; grid-column: 1 / -1; margin: 0; }
.ud-server div { align-items: center; display: grid; gap: .5rem; grid-template-columns: 2.5rem 1fr 2.5rem; min-height: 1.5rem; } .ud-server div > b { text-align: right; font-weight: 600; }
.ud-tip { background: var(--text); border-radius: .25rem; bottom: 3rem; color: var(--background); font-size: .75rem; left: 2.5rem; padding: .125rem .5rem; position: absolute; white-space: nowrap; z-index: 99; }
.ud-pointer { height: 1.5rem; left: 3.75rem; position: absolute; top: .9rem; width: 1.25rem; z-index: 100; }
/* Disk */
.ud-head { align-items: baseline; display: flex; flex-wrap: wrap; gap: .125rem .75rem; } .ud-head > b { font-size: 1.125rem; } .ud-head span, .ud-head small { color: var(--muted); } .ud-head small { align-items: center; display: inline-flex; font-size: .8125rem; gap: .375rem; margin-left: auto; } .ud-head svg { height: .875rem; width: .875rem; }
.ud-strip { border-radius: .5rem; display: flex; gap: 2px; height: 1.75rem; overflow: hidden; } .ud-free { background: repeating-linear-gradient(135deg, var(--soft) 0 4px, transparent 4px 8px); }
.ud-list { display: grid; font-size: .9375rem; font-variant-numeric: tabular-nums; }
.ud-row { align-items: center; display: grid; gap: .625rem; grid-template-columns: 1rem minmax(0, 1fr) auto 9rem 3.75rem; min-height: 2.25rem; } .ud-row + .ud-row { border-top: 1px solid var(--line); }
.ud-kid { font-size: .875rem; min-height: 1.875rem; padding-left: 1.5rem; } .ud-kid .ud-name b { font-weight: 400; }
.ud-fold svg { color: var(--muted); display: block; height: 1rem; width: 1rem; } .ud-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .ud-name b { font-weight: 600; } .ud-name small { color: var(--muted); font-size: .8125rem; }
.ud-dot { border-radius: 3px; display: inline-block; height: .625rem; margin-right: .5rem; width: .625rem; } .ud-gb { font-weight: 600; text-align: right; }
.ud-can { color: var(--success); font-size: .8125rem; font-weight: 600; white-space: nowrap; } .ud-btn { border: 1px solid var(--border); border-radius: 99px; color: var(--primary); font-size: .8125rem; font-weight: 600; padding: .125rem .625rem; white-space: nowrap; }
.ud-foot { align-items: center; background: var(--soft); border-radius: .5rem; display: flex; flex-wrap: wrap; font-size: .875rem; gap: .5rem .75rem; padding: .5rem .75rem; } .ud-foot > span:first-child { flex: 1; } .ud-foot svg { color: var(--muted); height: 1rem; width: 1rem; } .ud-foot code { font-family: ui-monospace, Menlo, monospace; font-size: .8125rem; }
.ud-map { position: relative; } .ud-block { border-radius: .5rem; font-size: .875rem; overflow: hidden; position: absolute; } .ud-block > b, .ud-block > small { display: block; line-height: 1.25; padding: 0 .5rem; white-space: nowrap; } .ud-block > b { padding-top: .25rem; } .ud-block small { font-size: .75rem; }
.ud-in > span { overflow: hidden; text-overflow: ellipsis; } .ud-in { background: color-mix(in srgb, var(--surface) 45%, transparent); border-radius: .3rem; display: grid; align-content: start; font-size: .75rem; line-height: 1.25; overflow: hidden; padding: .25rem .375rem; position: absolute; white-space: nowrap; }
@media (max-width: 47.99rem) {
    .ud-table, .ud-lines { padding: .375rem .75rem; } .ud-tr { gap: .625rem; grid-template-columns: minmax(0, 1fr) 6.25rem 6.25rem; min-height: 2.5rem; } .ud-tr.ud-th { min-height: 1.5rem; } .ud-who b { display: block; }
    .ud-who { line-height: 1.2; white-space: normal; } .ud-cell { gap: .125rem .25rem; grid-template-columns: 1fr auto; } .ud-cell .ud-bar { grid-column: 1 / -1; } .ud-cell b { text-align: left; } .ud-cell > i:not(.ud-bar) { display: none; }
    .ud-lines > div { gap: .5rem; grid-template-columns: minmax(0, 1fr) 3rem 2.375rem 5.75rem; min-height: 2.5rem; } .ud-rings > div { flex-basis: 30%; }
    .ud-row { gap: 0 .5rem; grid-template-columns: 1rem minmax(0, 1fr) auto 3.75rem; padding: .375rem 0; } .ud-row .ud-bar { grid-column: 2 / -1; grid-row: 2; } .ud-name small { display: block; overflow: hidden; text-overflow: ellipsis; } .ud-kid { column-gap: .375rem !important; } .ud-kid .ud-can { font-size: .75rem; } .ud-kid { padding-left: 1rem; } .ud-btn { font-size: .75rem; padding: .125rem .5rem; }
}
`

const VIEWS = { desk: { width: 1280, height: 800, deviceScaleFactor: 1.5 }, phone: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true } }
const POINTER = '<svg class="ud-pointer" viewBox="0 0 20 24"><path d="M3 2v17l4.5-4 3 7 3-1.3-3-6.7H17z" fill="#111" stroke="#fff" stroke-width="1.5"/></svg>'
const SERVER = `<div class="ud-server"><h4>Server · chonki</h4>${ [ [ 'CPU', 18 ], [ 'RAM', 42 ], [ 'Swap', 0 ], [ 'Disk', 84 ] ].map( ( [ name, percent ] ) => `<div><span>${ name }</span>${ name === 'Disk' ? bar( percent ).replace( 'var(--warning)', 'var(--critical-text)' ) : bar( percent ) }<b>${ percent }%</b></div>` ).join( '' ) }</div>`

const fixture = await start_fixture_server( { static_dir: new URL( '../../web/dist', import.meta.url ).pathname } )
fixture.state.usage = USAGE
Object.assign( fixture.state.system.disk, { used_bytes: 402 * 1024 ** 3, free_bytes: 78 * 1024 ** 3, total_bytes: 480 * 1024 ** 3, percent: 84, clones_bytes: 96 * 1024 ** 3, build_cache_bytes: 61 * 1024 ** 3 } )

const browser = await puppeteer.launch( { executablePath: '/usr/bin/google-chrome', headless: true, args: [ '--no-sandbox' ] } )
const tmp = mkdtempSync( join( process.env.SCRATCH || '/tmp', 'shots-' ) )

const capture = async ( view, theme ) => {

    const page = await ( await browser.createBrowserContext() ).newPage()
    page.on( 'pageerror', error => console.log( 'page error', error.message ) )
    await page.setViewport( VIEWS[ view ] )
    await page.emulateMediaFeatures( [ { name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: 'reduce' } ] )
    await page.goto( fixture.origin )
    await page.waitForSelector( 'input[name="access-key"]' )
    await page.type( 'input[name="access-key"]', 'x' )
    await page.click( 'button[type=submit]' )
    await page.waitForSelector( '[data-thread]' )
    await page.mouse.move( 1270, 5 )
    await wait( 1500 )
    await page.addStyleTag( { content: CSS } )

    const save = async name => {
        const png = join( tmp, `${ view }-${ theme }-${ name }.png` )
        await page.screenshot( { path: png } )
        await promisify( execFile )( 'convert', [ png, '-quality', '80', join( OUT, `${ view }-${ name }-${ theme }.webp` ) ] )
    }

    // The sidebar card, pointer on the usage line
    if( view === 'desk' ) {
        const cards = { now: `<div class="ud-tip">Claude · work 84% · usage and host</div>` }
        for( const [ look, make ] of Object.entries( LOOKS ) ) for( const place of [ 'own', 'joined' ] ) cards[ `${ look }-${ place }` ] = `<div class="ud-card"><h4>Usage <small>Updated 2m ago</small></h4>${ make() }${ place === 'joined' ? SERVER : '' }</div>`
        for( const [ name, html ] of Object.entries( cards ) ) {
            await page.evaluate( html => {
                const foot = document.querySelector( '[data-server-load]' ).parentElement.parentElement
                foot.querySelectorAll( '.ud' ).forEach( node => node.remove() )
                foot.insertAdjacentHTML( 'beforeend', `<div class="ud" style="display:contents">${ html }</div>` )
            }, html + POINTER )
            await save( `hover-${ name }` )
        }
        await page.evaluate( () => document.querySelectorAll( '.ud' ).forEach( node => node.remove() ) )
    }

    // Settings → System
    if( view === 'desk' ) await page.click( 'button[aria-label*="open usage and host details"]' )
    else {
        await page.click( '[aria-label^="Settings"]' )
        await wait( 700 )
        const tab = await page.$( 'dialog[open] ::-p-text(System)' )
        await tab?.click()
    }
    await page.waitForSelector( '#usage-heading' )
    await wait( 900 )
    if( view === 'desk' ) await save( 'disk-now' )
    const height = await page.evaluate( () => {
        const surface = document.querySelector( '#usage-heading' ).closest( 'details' ).querySelector( 'summary' ).nextElementSibling
        window.surface = surface
        document.querySelector( '#usage-heading' ).scrollIntoView( { block: 'start', behavior: 'instant' } )
        return surface.offsetHeight
    } )
    if( theme === 'light' ) console.log( view, 'usage today:', height, 'px' )
    if( view === 'phone' ) {
        await page.evaluate( () => document.querySelector( '#host-heading' ).scrollIntoView( { block: 'start', behavior: 'instant' } ) )
        await save( 'disk-now' )
        await page.evaluate( () => document.querySelector( '#usage-heading' ).scrollIntoView( { block: 'start', behavior: 'instant' } ) )
    }
    await save( 'usage-now' )
    for( const [ look, make ] of Object.entries( LOOKS ) ) {
        const tall = await page.evaluate( html => {
            document.querySelector( '.ud-swap' )?.remove()
            const copy = window.surface.cloneNode( false )
            copy.classList.add( 'ud-swap' )
            Object.assign( copy.style, { display: 'block' } )
            copy.innerHTML = html
            window.surface.style.display = 'none'
            window.surface.after( copy )
            document.querySelector( '#usage-heading' ).scrollIntoView( { block: 'start', behavior: 'instant' } )
            return copy.offsetHeight
        }, make() )
        if( theme === 'light' ) console.log( view, look, tall, 'px' )
        await save( `usage-${ look }` )
    }

    // The disk view, in the app's own sheet
    await page.goto( `${ fixture.origin }/t/th-ask` )
    await page.waitForSelector( '[aria-label="Thread actions"]' )
    await wait( 1200 )
    await page.addStyleTag( { content: CSS } )
    await page.click( '[aria-label="Thread actions"]' )
    await ( await page.waitForSelector( '[data-item="artifacts"]', { visible: true } ) ).click()
    await page.waitForSelector( 'dialog[open] li[data-artifact]' )
    await wait( 700 )
    for( const look of [ 'strip', 'list', 'blocks' ] ) for( const scope of [ 'whole', 'ours' ] ) for( const clear of [ 'hint', 'buttons', 'none' ] ) {
        await page.evaluate( ( html, wide ) => {
            const sheet = document.querySelector( 'dialog[open]' )
            if( wide ) sheet.style.width = '48rem'
            sheet.querySelector( 'h2' ).textContent = 'What is using the disk?'
            const section = sheet.querySelector( ':scope > section' )
            let own = sheet.querySelector( '.ud-sheet' )
            if( !own ) {
                own = section.cloneNode( false )
                own.classList.add( 'ud-sheet' )
                section.style.display = 'none'
                section.after( own )
            }
            own.innerHTML = html
        }, disk_view( { look, scope, clear }, view ), view === 'desk' )
        await save( `disk-${ look }-${ scope }-${ clear }` )
    }
}

await Promise.all( Object.keys( VIEWS ).flatMap( view => [ 'light', 'dark' ].map( theme => capture( view, theme ) ) ) )

rmSync( tmp, { recursive: true } )
await browser.close()
await fixture.close()
process.exit()
