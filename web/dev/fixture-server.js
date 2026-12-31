/**
 * Dev fixture server: every endpoint the web app talks to, served from
 * realistic in-memory state, so the UI runs and e2e tests pass without a host
 * bridge. Mutations from POSTs change state and broadcast over SSE like the
 * real server would. Not shipped; never imported by `web/server`.
 *
 * Run: `npm run fixture --prefix web` (serves web/dist on :4318) or
 * `npm run dev:fixture --prefix web` beside it (vite proxies /api here).
 */

import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, extname, join, normalize, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { compute_views } from '../server/views.js'
import { IMAGE_SIGNATURES } from '../server/bridge.js'
import { DEFAULT_REPORT_PROMPT, PROTOCOL, queued_requests, validate_host_request, validate_prefs_patch, message_text, with_message_text } from '../server/protocol.js'
import { security_headers } from '../server/headers.js'
import { scope_usage } from '../server/scope.js'
import { parse_range } from '../server/artifacts.js'
import { with_attachments } from '../../src/threads/attachments.js'
import { with_transcript } from '../../src/voice/store.js'
import { parse_question } from '../../src/agents/question.js'
// The host's own rules, so the fixture waits for what the real one waits for
import { check_when } from '../../src/web_host/launch_when.js'
import { published_prompts } from '../../src/settings/prompt_catalog.js'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const HOST_DELAY_MS = 300
const REPORT_DELAY_MS = 1_500
const HEARTBEAT_MS = 25_000

const CONTENT_TYPES = {
    '.html': `text/html; charset=utf-8`,
    '.js': `text/javascript; charset=utf-8`,
    '.css': `text/css; charset=utf-8`,
    '.json': `application/json`,
    '.webmanifest': `application/manifest+json`,
    '.svg': `image/svg+xml`,
    '.png': `image/png`,
    '.ico': `image/x-icon`,
    '.woff2': `font/woff2`,
    '.woff': `font/woff`,
    '.txt': `text/plain; charset=utf-8`,
}

const ALL_ACTIONS = [ `read`, `shelve`, `freeze`, `unfreeze`, `restart`, `force_restart`, `summarize` ]
const ALL_CAPABILITIES = [ `text`, `action`, `keys`, `typing`, `queue`, `attachments`, `files`, `many_files`, `queue_now`, `loop_timer`, `loop_move`, `close_check`, `close_when_safe` ]

// A real Claude AskUserQuestion walk-through, one pane per answered step
const QUESTION_PANES = [ `ask-user-question-2.1.333`, `ask-user-question-multi-2.1.333`, `ask-user-question-multi-checked-2.1.333`, `ask-user-question-review-2.1.333` ]
    .map( name => readFileSync( new URL( `../../tests/fixtures/claude/${ name }.txt`, import.meta.url ), `utf8` ) )

// New projects made through the fixture, by path: `{ group, repo }` (group reuse, as on the host)
const new_projects = new Map()

const HOST_REQUIRED = {
    queue_launch: [ `when`, `launch`, `agents` ],
    voice: [ `clip`, `sends` ],
    voice_clip: [ `id`, `op` ],
    voice_setup: [],
    count_usage: [],
    measure_disk: [],
    prompt: [ `key` ],
    logo: [ `op` ],
    update: [],
    queued_launch: [ `id`, `op`, `rev` ],
    pulls: [ `repo_key` ],
    repo_sync: [ `repo_key` ],
    // `repo_key`, or `project` + `root` for a new project (checked in the launch handler)
    launch: [ `agent` ],
    fork: [ `babysit_id`, `epoch`, `agent` ],
    close: [ `babysit_id`, `epoch` ],
    close_when_safe: [ `babysit_id`, `on` ],
    archive: [ `babysit_id`, `epoch` ],
    restart: [ `babysit_id`, `epoch` ],
    freeze: [ `babysit_id`, `epoch` ],
    account: [ `babysit_id`, `epoch`, `account` ],
    resume: [ `thread_id` ],
    recover: [ `babysit_id` ],
    dismiss: [ `babysit_id` ],
    rename: [ `thread_id`, `name` ],
    // Thread groups: with `group` join it, without leave the current one
    group: [ `thread_id` ],
    prefs: [ `patch` ],
    notify: [ `thread_id`, `level` ],
    ask: [ `ask_id`, `op` ],
    queue: [ `thread_id`, `op` ],
    // Archived threads (round 5): wake now / with text / schedule, or drop the archived state
    wake: [ `thread_id` ],
    unarchive: [ `thread_id` ],
    // Artifacts: submit answers, delete, make public; revoke a public link
    artifact: [ `artifact_id`, `op` ],
    public_link: [ `public_id`, `op` ],
    // Multi-user (lane C tests): admin user management, merge-back, pasted logins
    user_save: [ `profile` ],
    user_disable: [ `id`, `disabled` ],
    merge_branch: [ `babysit_id` ],
    ready: [ `babysit_id`, `ready` ],
    login_add: [ `name`, `token` ],
    // Ranked logins and signing in from the web (admin; the fleet lists them once a test sets `subscriptions`)
    subscription: [ `op`, `agent` ],
    signin: [ `op` ],
    // Admin Babysit settings: write-only, the fleet says only whether each is set
    setting: [ `name` ],
}

// The invite every fixture user_save hands out (a real host makes a random one per user)
export const FIXTURE_INVITE = `fixture-invite-0123456789abcdef`

// ── Seed data ───────────────────────────────────────────────────────

// ── Artifacts ───────────────────────────────────────────────────────
// A page that collects answers (th-ask's ask) and a CSV, the CSV shared publicly

const PAGE_ID = `0a7e5d1c3b9f4e2d8c6a1b0f9e8d7c6b`
const CSV_ID = `c5f0a1b2c3d4e5f60718293a4b5c6d7e`
const FOLDER_ID = `f01de2a3b4c5d6e7f8091a2b3c4d5e6f`
const PUBLIC_ID = `9b8a7f6e5d4c3b2a1908f7e6d5c4b3a2`

// The page's whole SDK is one postMessage; the button saves a pick
const FIXTURE_PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><title>Density options</title>
<style>body { font: 16px system-ui, sans-serif; margin: 2rem; color: #222; } button { font: inherit; padding: 0.5rem 1rem; margin-right: 0.5rem; }</style></head>
<body>
<h1>Density options</h1>
<p>Pick the default density for desktop.</p>
<button id="pick-a" type="button">A · Compact</button><button id="pick-b" type="button">B · Comfortable</button>
<p id="said"></p>
<script>
const babysit = { save: state => parent.postMessage( { type: 'babysit:save', state }, '*' ) }
for( const [ id, pick ] of [ [ 'pick-a', 'A' ], [ 'pick-b', 'B' ] ] ) document.getElementById( id ).addEventListener( 'click', () => {
    babysit.save( { pick } )
    document.getElementById( 'said' ).textContent = 'Saved: ' + pick
} )
</script>
</body></html>
`

const FIXTURE_CSV = `repo,threads,tokens\nbabysit,12,1840000\ncouchcaster,4,420000\ndolist,7,960000\n`

const ARTIFACT_FILES = {
    [ PAGE_ID ]: { 'index.html': FIXTURE_PAGE },
    [ CSV_ID ]: { 'usage.csv': FIXTURE_CSV },
    // A folder without index.html: kind file, entry = first path
    [ FOLDER_ID ]: { 'logs/run #1.txt': `run 1: ok\n`, 'logs/summary.txt': `1 run, 0 failures\n` },
}

const folder_files = Object.entries( ARTIFACT_FILES[ FOLDER_ID ] ).map( ( [ path, body ] ) => ( { path, size: body.length } ) )

const version_of = id => createHash( `sha256` ).update( `${ id }:v1` ).digest( `hex` )

const seed_artifacts = now => [
    {
        id: PAGE_ID, thread_id: `th-ask`, babysit_id: `bs-ask`, agent: `claude`, title: `Density options`, kind: `page`, entry: `index.html`,
        files: [ { path: `index.html`, size: FIXTURE_PAGE.length } ], bytes: FIXTURE_PAGE.length, version: version_of( PAGE_ID ),
        created_at: iso( now, 7 ), ask_id: `ask-density`, answers: `waiting`, serving: true,
    },
    {
        id: CSV_ID, thread_id: `th-ask`, babysit_id: `bs-ask`, agent: `claude`, title: `Token usage by repo`, kind: `file`, entry: `usage.csv`,
        files: [ { path: `usage.csv`, size: FIXTURE_CSV.length } ], bytes: FIXTURE_CSV.length, version: version_of( CSV_ID ),
        created_at: iso( now, 20 ), ask_id: null, answers: `none`, serving: true,
    },
    {
        id: FOLDER_ID, thread_id: `th-ask`, babysit_id: `bs-ask`, agent: `claude`, title: `Run logs`, kind: `file`, entry: folder_files[ 0 ].path,
        files: folder_files, bytes: folder_files.reduce( ( sum, { size } ) => sum + size, 0 ), version: version_of( FOLDER_ID ),
        created_at: iso( now, 30 ), ask_id: null, answers: `none`, serving: true,
    },
]

const seed_public = ( now, artifacts ) => {
    const csv = artifacts.find( ( { id } ) => id === CSV_ID )
    const { id, thread_id, title, kind, entry, files, bytes, version } = csv
    return [ { public_id: PUBLIC_ID, artifact_id: id, thread_id, title, kind, entry, files, bytes, version, created_at: iso( now, 15 ), expires_at: iso( now, -6 * 24 * 60 ) } ]
}

const PUBLIC_EXPIRY_MS = { '24h': 24 * HOUR, '7d': 7 * 24 * HOUR, '30d': 30 * 24 * HOUR }

// The host's artifacts.json: each artifact carries its live public id
const artifacts_doc = state => ( {
    protocol: 1, kind: `artifacts`, published_at: new Date().toISOString(),
    artifacts: state.artifacts.map( artifact => ( { ...artifact, public_id: state.public.find( link => link.artifact_id === artifact.id )?.public_id || null } ) ),
    public: state.public,
} )

// The companion's artifact header set: an opaque-origin sandbox, whatever the status
const ARTIFACT_HEADERS = {
    'Content-Security-Policy': `sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads; default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob: https:; style-src 'self' 'unsafe-inline' https:; img-src 'self' data: blob: https:; base-uri 'none'`,
    'X-Content-Type-Options': `nosniff`,
    'Referrer-Policy': `no-referrer`,
    'Cache-Control': `no-store`,
}

// Real keys are 16-hex hashes of the path (= the `workspace` monitors publish);
// readable keys keep the fixture legible. Paths are full host paths, as fleet.json has them.
const REPOS = [
    { key: `babysit`, path: `/home/me/babysit`, name: `babysit`, recent: 5 * MINUTE },
    { key: `couchcaster`, path: `/home/me/couchcaster`, name: `couchcaster`, recent: 2 * HOUR },
    { key: `dolist`, path: `/home/me/dolist`, name: `dolist`, recent: 26 * HOUR },
    // A folder of repos (a web root that is not itself a repo): the picker pins it, its threads group as "dev · all repos"
    { key: `dev-workspace`, path: `/home/me/dev`, name: `dev`, kind: `workspace`, repo_count: 4 },
    { key: `mentie`, path: `/home/me/mentie`, name: `mentie` },
    { key: `airier`, path: `/home/me/airier`, name: `airier` },
    { key: `notes-site`, path: `/home/me/sites/notes-site`, name: `notes-site` },
    // A long name and path: the repo picker, chip and footer must truncate it, never overflow
    { key: `observability-pipeline`, path: `/home/me/work/clients/northwind-logistics/platform-observability-pipeline-multi-tenant-experiments`, name: `platform-observability-pipeline-multi-tenant-experiments` },
]

// As the host keeps them, by repo key: one that fills its square, and a white one that needs a dark tile.
// The other repositories have none
const LOGOS = Object.fromEntries( Object.entries( {
    babysit: readFileSync( new URL( `../public/icon.svg`, import.meta.url ), `utf8` ),
    couchcaster: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="M35 25l40 25-40 25z" fill="#fff"/></svg>`,
} ).map( ( [ key, svg ] ) => [ key, { id: createHash( `sha256` ).update( svg ).digest( `hex` ).slice( 0, 12 ), svg } ] ) )

// The monitor's `directory` label: last two path levels
const compact_directory = path => path.split( `/` ).filter( Boolean ).slice( -2 ).join( `/` )

const RAW_SCREEN = `╭───────────────────────────────────────────╮
│ ✻ Welcome back                            │
╰───────────────────────────────────────────╯

● Read(src/web/bridge.js)
  ⎿  Read 212 lines

● Update(src/web/bridge.js)
  ⎿  Updated with 14 additions and 3 removals

● Bash(npm test)
  ⎿  ✔ 128 passing (4.1s)

> `

const REPLY_TABLE = `## Queue executor landed

The monitor now drains the per-thread queue before idle rules fire.

| Trigger | When it fires |
|---|---|
| \`idle\` | Ready for 5 s, after the previous item |
| \`at\` | At the time; waits for ready unless *interrupt* |
| \`repeat\` | Ready for the loop timeout |

\`\`\`js
const next = pick_item( queue, { ready, now } )
if( next ) await deliver( next )
\`\`\`

Tests: \`npm test\` → 128 passing.`

const REPLY_SHORT = `Done. The **reconnect banner** now waits 2 s before showing, so brief Wi‑Fi blips no longer flash it.

- Added \`use_grace\` hook
- Covered with a fake-clock test`

/**
 * One live session definition; everything else is derived in `build_session`.
 * Offsets are minutes before now.
 */
const SEEDS = [
    {
        id: `bs-question`, thread: `th-question`, name: `alibterize-deepseek`, title: `Pick a database`, repo: `babysit`,
        agent: `claude`, model: `opus`, effort: `high`, account: `work`, modifiers: [ `yolo` ],
        activity: `idle`, blocked: `dialog`, needs: `question`, opened: 20, active: 2, question_step: 0,
        last_message: `Before I wire storage, two quick choices.`, preview: `Asked which database and which features to build`,
        summary: `Scaffolding storage; blocked on a database choice and a feature list.`,
        plan: [ [ `Scaffold`, true ], [ `Storage`, false ] ],
    },
    {
        id: `bs-ask`, thread: `th-ask`, name: `thread-view`, title: `Thread view redesign`, repo: `babysit`,
        agent: `claude`, model: `opus`, effort: `high`, account: `work`, modifiers: [ `yolo` ],
        activity: `idle`, needs: `ask`, ready: true, unread: true, opened: 40, active: 6,
        last_message: REPLY_TABLE, preview: `Asked which density should be the default before wiring prefs`,
        summary: `Building the new thread view: header, summary card, TL;DR timeline and composer are in. Waiting on a decision about the default density before persisting view prefs through the host.`,
        plan: [ [ `Header + ⋯ menu`, true ], [ `Summary card + plan checklist`, true ], [ `TL;DR timeline`, true ], [ `Persist view prefs`, false ], [ `Phone layout pass`, false ] ],
    },
    {
        id: `bs-stuck`, thread: `th-stuck`, name: `cast-sync`, title: `Fix cast session sync drift`, repo: `couchcaster`,
        agent: `codex`, model: `gpt-6.1`, effort: `medium`, account: `main`, modifiers: [],
        activity: `running`, status: `stuck`, needs: `stuck`, opened: 120, active: 38,
        last_message: REPLY_SHORT, preview: `Same failing test for 30 minutes; no progress since the last retry`,
        summary: `Chasing a clock-drift bug in cast sync. The agent keeps re-running the same flaky integration test without changing code.`,
        plan: [ [ `Reproduce drift`, true ], [ `Patch offset math`, false ], [ `Stabilise integration test`, false ] ],
    },
    {
        id: `bs-limit`, thread: `th-limit`, name: `dolist-api`, title: `Paginate the tasks API`, repo: `dolist`,
        agent: `claude`, model: `sonnet`, effort: `medium`, account: `personal`, modifiers: [ `sandbox` ],
        activity: `idle`, blocked: `limit`, needs: `auth`, opened: 300, active: 55,
        last_message: `I hit the usage limit for this account. Resume after the reset or move me to another account.`, preview: `Usage limit hit on personal; resets in 1h 12m`,
        summary: `Cursor pagination for /tasks is half done; blocked on the account usage limit.`,
        plan: [ [ `Cursor encoding`, true ], [ `Paginate /tasks`, false ], [ `Client update`, false ] ],
    },
    {
        id: `bs-done`, thread: `th-done`, name: `pwa-cache`, title: `PWA cache busting`, repo: `babysit`,
        agent: `codex`, model: `gpt-6.1`, effort: `high`, account: `main`, modifiers: [ `clone` ],
        activity: `idle`, needs: `done`, ready: true, unread: true, opened: 90, active: 12, mixed: true,
        close_check: { verdict: `safe`, reasons: [] },
        last_message: REPLY_SHORT, preview: `Service worker now skips immutable caching for sw.js and the manifest`,
        summary: `Finished: sw.js, manifest and icons are no longer cached immutably; fingerprinted assets still are. Build and e2e green.`,
        plan: [ [ `Audit cache headers`, true ], [ `Fix static server`, true ], [ `e2e for update flow`, true ] ],
    },
    {
        id: `bs-dry`, thread: `th-dry`, name: `queue-docs`, title: `Document babysit queue`, repo: `couchcaster`,
        agent: `opencode`, model: `kimi-k2`, effort: `low`, account: `main`, modifiers: [],
        activity: `idle`, needs: `dry`, ready: true, opened: 200, active: 25,
        close_check: { verdict: `unsafe`, reasons: [ `3 files not committed`, `2 commits not pushed` ] },
        launch: { clone: true, ports: [], dns: `cf-malware`, env_exclude: [], env_known: [ `GH_TOKEN` ] },
        last_message: `All three queued items are delivered and done. Nothing left in the queue.`, preview: `Queue ran dry after the third docs pass`,
        summary: `Worked through a three-item docs queue; idle with nothing left to do.`,
        plan: [ [ `README section`, true ], [ `CLI help text`, true ], [ `Examples`, true ] ],
    },
    {
        id: `bs-run`, thread: `th-run`, name: `thread-view-phone`, title: `Phone layout for thread view`, repo: `babysit`,
        agent: `claude`, model: `opus`, effort: `medium`, account: `work`, modifiers: [ `yolo` ], forked_from: `th-ask`,
        activity: `running`, opened: 8, active: 3, mixed: true,
        last_message: `Started on the bottom tab bar; stacked board next.`, preview: `Bottom tabs in; working on the stacked board`,
        summary: `Forked from thread-view to build the phone layout: bottom tabs done, stacked board in progress.`,
        plan: [ [ `Bottom tabs`, true ], [ `Stacked board`, false ], [ `Long-press menu`, false ] ],
        queue: [
            { id: `q-run-1`, text: `Run the e2e suite at 390px and fix anything that overflows`, trigger: `idle`, busy: `wait`, state: `pending`, source: `web` },
            { id: `q-run-2`, text: `Write the changelog entry`, trigger: `idle`, busy: `wait`, state: `pending`, source: `ask` },
            { id: `q-run-3`, text: `Check the stacked board on light theme`, trigger: `idle`, busy: `wait`, state: `uncertain`, source: `web` },
        ],
    },
    {
        id: `bs-wait`, thread: `th-wait`, name: `nightly-loop`, title: `Nightly dependency loop`, repo: `dolist`,
        agent: `codex`, model: `gpt-6.1-mini`, effort: `low`, account: `main`, modifiers: [ `yolo`, `loop` ],
        activity: `waiting`, opened: 600, active: 2,
        last_message: `Waiting on the background \`npm audit\` run before the next pass.`, preview: `Waiting on npm audit in the background`,
        summary: `Loop session that bumps dependencies and runs the suite each pass.`,
        plan: [ [ `Bump deps`, true ], [ `Run suite`, false ] ],
        queue: [ { id: `q-loop`, text: `Continue with LOOP.md`, trigger: `repeat`, busy: `wait`, state: `pending`, source: `loop` } ],
    },
    {
        id: `bs-parked`, thread: `th-parked`, name: `old-spike`, title: `Host mode spike`, repo: `couchcaster`,
        agent: `claude`, model: `sonnet`, effort: `medium`, account: `work`, modifiers: [], legacy: true,
        activity: `idle`, parked: true, opened: 3 * 24 * 60, active: 30 * 60,
        last_message: `Spike notes are in .notes/HOST_MODE_SPIKE.md.`, preview: `Spike written up; parked`,
        summary: `Exploratory spike for host mode; results written up.`, plan: [],
    },
    {
        id: `bs-frozen`, thread: `th-frozen`, name: `ios-wda`, title: `WDA supervisor`, repo: `babysit`,
        agent: `opencode`, model: `kimi-k2`, effort: `medium`, account: `main`, modifiers: [],
        activity: `idle`, status: `frozen`, opened: 500, active: 240,
        last_message: `Supervisor loop restarts WDA only while :8100 is unreachable.`, preview: `Frozen to free memory`,
        summary: `WDA supervisor loop works; frozen to save RAM.`, plan: [ [ `Supervisor loop`, true ], [ `Docs`, false ] ],
    },
]

// ── Round 5: where we're at + status reports (thread view lane) ─────

// Structured "where we're at" on a few sessions; the rest fall back to `summary`
const WHERE = {
    'bs-run': { now: `Stacking the Board's columns on phones, Needs you first. Nothing needed from you.`, needs: ``, next: `Long-press opens the thread menu.`, minutes: 4 },
    'bs-ask': { now: `Header, summary card, timeline and composer are in.`, needs: `Your call: compact or comfortable as the desktop default?`, next: `Phone pass after prefs are stored on the host.`, minutes: 6 },
    'bs-wait': { now: `Run 3 done: three minor bumps, tests green. React 20 left for you (major).`, needs: ``, next: `Next run once the background audit finishes.`, minutes: 2 },
}
const where_of = ( seed, now ) => {
    const where = WHERE[ seed.id ]
    if( !where ) return undefined
    const { minutes, ...sentences } = where
    return { ...sentences, at: new Date( now - minutes * MINUTE ).toISOString() }
}

// Monitors that answer status reports; bs-ask's predates custom report prompts
const REPORT_CAPABLE = [ `bs-run`, `bs-ask` ]
const PROMPT_CAPABLE = [ `bs-run` ]
const capabilities_of = seed => seed.legacy ? [] : REPORT_CAPABLE.includes( seed.id )
    ? [ ...ALL_CAPABILITIES, `report`, ...PROMPT_CAPABLE.includes( seed.id ) ? [ `report_prompt` ] : [] ]
    : ALL_CAPABILITIES

// The workhorse model a report runs on, per agent family
const report_model = agent => agent === `claude` ? `Opus 5.5` : `gpt-6.2-sol`

/**
 * A plausible report from the seed's plan and where: sections for the first
 * ask, a short answer for follow-ups. A question containing "[fail]" fails.
 */
const report_result = ( session, { request_id, question } ) => {
    const base = { request_id, model: report_model( session.agent ), ms: 14_200, at: new Date().toISOString() }
    if( question?.includes( `[fail]` ) ) return { ...base, status: `failed`, error: `The model timed out` }
    if( question ) {
        const queued = session.queue.items.map( item => item.text )
        const answers = {
            'What changed today?': `Today it finished ${ session.plan.filter( step => step.status === `done` ).map( step => step.text.toLowerCase() ).join( `, ` ) || `nothing yet` }.`,
            'Any risks?': `One: the e2e suite has not run at 390px since the last layout change.`,
            "What's in the queue?": queued.length ? `${ queued.length } queued: ${ queued.join( `; ` ) }.` : `The queue is empty.`,
        }
        return { ...base, status: `done`, ms: 6_100, answer: answers[ question ] || `Short answer to "${ question.slice( 0, 80 ) }": nothing in the transcript contradicts the plan.` }
    }
    const done = session.plan.filter( step => step.status === `done` ).map( step => step.text )
    const next = session.plan.find( step => step.status === `pending` )
    return {
        ...base, status: `done`,
        sections: {
            done: done.length ? `${ done.join( `, ` ) }. Tests pass.` : `Nothing finished yet.`,
            now: session.where?.now || session.summary,
            needs: session.where?.needs || ``,
            next: session.where?.next || ( next ? `${ next.text }.` : `Nothing planned.` ),
        },
    }
}

// ── Loops (round 5) ─────────────────────────────────────────────────
// A second loop whose finished run stays out of Needs you unless "+ Loops" is on
SEEDS.push( {
    id: `bs-triage`, thread: `th-triage`, name: `inbox-triage`, title: `Inbox triage`, repo: `mentie`,
    // A babysit.yaml `on: idle` loop: no --loop modifier, no repeat item, only the monitor's verdict
    agent: `claude`, model: `sonnet`, effort: `low`, account: `work`, modifiers: [], loop: true,
    activity: `idle`, needs: `done`, ready: true, unread: true, opened: 900, active: 64,
    last_message: `Run finished: nothing new in the inbox.`, preview: `Nothing new in the inbox`,
    close_check: { verdict: `unsure`, reasons: [ `A loop is set and stops when closed` ] },
    summary: `Loop that triages the issue inbox every hour.`, plan: [ [ `Triage new issues`, true ] ],
} )

// ── Thread groups ───────────────────────────────────────────────────
// One multi-agent submit: the same prompt in three agents, one group id.
// Claude asks, Codex works, Antigravity is done and read
const GROUP_PROMPT = `Find bugs in this repository`
const GROUP_ID = `g-find-bugs`
const group_seed = fields => ( {
    title: GROUP_PROMPT, repo: `babysit`, group: GROUP_ID, first_message: GROUP_PROMPT, account: `main`, modifiers: [ `yolo` ],
    plan: [ [ `Read the code`, true ], [ `List suspects`, false ] ],
    ...fields,
} )
SEEDS.push(
    group_seed( {
        id: `bs-grp-claude`, thread: `th-grp-claude`, name: `find-bugs-claude`, agent: `claude`, model: `opus`, effort: `high`, account: `work`,
        activity: `idle`, needs: `ask`, ready: true, unread: true, opened: 35, active: 10,
        last_message: `Two suspects so far: a race in the queue claim and an unchecked JSON parse. Fix them now, or keep looking and report first?`,
        preview: `Asked whether to fix the two suspects now or report first`,
        summary: `Hunting bugs; found two suspects and asked how to proceed.`,
    } ),
    group_seed( {
        id: `bs-grp-codex`, thread: `th-grp-codex`, name: `find-bugs-codex`, agent: `codex`, model: `gpt-6.1`, effort: `high`,
        activity: `running`, opened: 35, active: 1,
        last_message: `Reading src/threads for unguarded state writes.`, preview: `Reading src/threads for unguarded state writes`,
        summary: `Hunting bugs; scanning the thread runtime.`,
    } ),
    group_seed( {
        id: `bs-grp-agy`, thread: `th-grp-agy`, name: `find-bugs-antigravity`, agent: `antigravity`, model: `gemini-3-pro`, effort: `medium`,
        activity: `idle`, ready: true, opened: 35, active: 15,
        last_message: `Done: one off-by-one in the history cap, with a failing test and a fix on a branch.`,
        preview: `Found an off-by-one in the history cap`,
        summary: `Finished: one bug found and fixed on a branch.`,
        plan: [ [ `Read the code`, true ], [ `List suspects`, true ] ],
    } ),
)

// Counting loops: minutes to the next run and the wait (queue.loop_at / loop_idle_s).
// bs-wait waits on background work, so like a real monitor it publishes no countdown
const LOOP_TIMERS = { 'bs-triage': { next: 56, wait_s: 3_600 } }

const apply_loop_timers = ( sessions, now ) => sessions.forEach( session => {
    const timer = LOOP_TIMERS[ session.session_id ]
    // A moved loop counts down to its chosen time, as the host publishes it
    const moved = session.queue.items.find( item => item.trigger === `repeat` )?.next_at
    session.queue.loop_at = moved || ( timer ? new Date( now + timer.next * MINUTE ).toISOString() : null )
    session.queue.loop_idle_s = timer?.wait_s || ( session.queue.items.some( item => item.trigger === `repeat` ) ? 300 : null )
} )

// Plan rows as the bridge normalizes them: the first open step is the active one
const plan_entries = plan => plan.map( ( [ text, done ], index ) => ( {
    status: done ? `done` : index === plan.findIndex( ( [ , open_done ] ) => !open_done ) ? `active` : `pending`,
    text,
} ) )

// The runtime's stats keys: tokens, input/output split, active/idle seconds
const thread_stats = minutes => {
    const tokens = 180_000 + minutes * 900
    return { tokens, input_tokens: Math.round( tokens * 0.8 ), output_tokens: Math.round( tokens * 0.2 ), active_s: Math.round( minutes * 36 ), idle_s: Math.round( minutes * 24 ) }
}

const iso = ( now, minutes_ago ) => new Date( now - minutes_ago * MINUTE ).toISOString()

const build_session = ( seed, now ) => {
    const repo = REPOS.find( ( { key } ) => key === seed.repo )
    const queue_items = ( seed.queue || [] ).map( item => ( { ...item, ...item.at !== undefined && { at: iso( now, -item.at ) } } ) )
    const next_at = queue_items.find( item => item.trigger === `at` )?.at || null

    return {
        session_id: seed.id, babysit_id: seed.id, thread_id: seed.thread, forked_from: seed.forked_from || null,
        // Thread group + launch prompt (thread meta on the host)
        group: seed.group || null, first_message: seed.first_message || null,
        epoch: `ep-${ seed.id }`, name: seed.name, title: seed.title,
        agent: seed.agent, model: seed.model, effort: seed.effort, account: seed.account, modifiers: seed.modifiers,
        // Restart-sheet prefill; legacy monitors publish none
        launch: seed.legacy ? null : seed.launch || { ports: [], dns: `cf-malware`, env_exclude: [ `STRIPE_SECRET_KEY` ], env_known: [ `GH_TOKEN`, `GITHUB_USER`, `CF_API_TOKEN`, `STRIPE_SECRET_KEY` ] },
        // The monitor's loop verdict: idle rule or repeat item
        loop: Boolean( seed.loop || seed.modifiers.includes( `loop` ) ),
        directory: compact_directory( repo.path ), workspace: repo.key, repo_key: repo.key, workspace_kind: repo.kind === `workspace` ? `workspace` : `repo`,
        activity: seed.activity, status: seed.status || null, blocked: seed.blocked || null, needs: seed.needs || null,
        ready: !!seed.ready, unread: !!seed.unread, parked: !!seed.parked,
        last_opened: Math.floor( ( now - seed.opened * MINUTE ) / 1_000 ),
        last_activity_at: iso( now, seed.active ), started_at: iso( now, seed.opened + 30 ), updated_at: new Date( now ).toISOString(),
        attachment: seed.id === `bs-run` ? `attached` : `detached`,
        container: { cpu_percent: seed.activity === `running` ? 38.5 : 1.2, memory_bytes: ( seed.activity === `idle` ? 420 : 1_350 ) * 1024 ** 2, host_cpus: 16, host_memory_bytes: 64 * 1024 ** 3 },
        actions: seed.legacy ? [] : ALL_ACTIONS,
        capabilities: capabilities_of( seed ),
        // Safe to close? (null = busy or not checked yet)
        close_check: seed.close_check ? { ...seed.close_check, at: iso( now, 1 ) } : null,
        where: where_of( seed, now ),
        revision: 1,
        last_message: seed.last_message, preview: seed.preview,
        raw_screen: seed.question_step === undefined ? RAW_SCREEN : QUESTION_PANES[ seed.question_step ],
        question: seed.question_step === undefined ? null : parse_question( QUESTION_PANES[ seed.question_step ] ),
        question_step: seed.question_step,
        summary: seed.summary, plan: plan_entries( seed.plan ), plan_at: iso( now, seed.active ),
        stats: thread_stats( seed.opened ),
        versions: seed.legacy ? { babysit: `2.7.3` } : { babysit: `2.9.0`, protocol: `1` },
        queue: { paused: false, next_at, items: queue_items },
        results: [],
    }
}

// Twelve-ish chronological entries per thread, with the seed's own flavour
const build_thread = ( seed, now ) => {
    const base = seed.opened + 30
    const step = base / 12
    const at = index => iso( now, base - step * index )
    const entry = ( index, kind, text, meta, turn_id ) => ( { id: `${ seed.thread }-e${ index }`, at: at( index ), kind, text, ...turn_id && { turn_id }, ...meta && { meta } } )
    const turn = index => `reply:${ seed.thread }-r${ index }`

    const entries = [
        entry( 0, `event`, `Launched ${ seed.agent } in ${ seed.repo }`, { type: `launch` } ),
        entry( 1, `user`, `Let's work on: ${ seed.title.toLowerCase() }. Read the notes first and propose a plan.` ),
        entry( 2, `reply`, `Plan:\n\n${ seed.plan.map( ( [ text ], index ) => `${ index + 1 }. ${ text }` ).join( `\n` ) || `1. Explore` }`, null, turn( 1 ) ),
        entry( 3, `tldr`, `Read the notes and proposed a ${ seed.plan.length || 3 }-step plan`, { turn_end: true }, turn( 1 ) ),
        entry( 4, `user`, `Looks good, go ahead.` ),
        entry( 4.5, `reply`, `First step is in. ${ seed.plan[ 0 ]?.[ 0 ] || `Exploration` } works end to end and the suite is green.`, null, turn( 3 ) ),
        entry( 5, `tldr`, `Finished the first step; tests green`, { turn_end: true }, turn( 3 ) ),
        entry( 6, `event`, `Run the full suite`, { type: `queue`, trigger: `idle`, source: `web` } ),
        entry( 6.2, `user`, `Run the full suite` ),
        entry( 6.6, `reply`, `The sheet tests assumed 300 ms animations; both now wait for transitionend instead of a timer.`, null, turn( 4 ) ),
        entry( 7, `tldr`, `Full suite passed after fixing two flaky assertions`, { turn_end: true }, turn( 4 ) ),
        entry( 8, `event`, `Dialog auto-answered by rule "trust folder"`, { type: `rule` } ),
        entry( 9, `reply`, seed.last_message, null, turn( 2 ) ),
        entry( 10, `tldr`, seed.preview, { turn_end: true }, turn( 2 ) ),
    ]

    // Loops: each run is a repeat delivery, its prompt and a turn
    if( seed.modifiers.includes( `loop` ) ) [ 0, 1, 2 ].forEach( run => {
        const index = 10.2 + run * 0.25
        entries.push(
            entry( index, `event`, `Continue with LOOP.md`, { type: `queue`, trigger: `repeat`, source: `loop` } ),
            entry( index + 0.05, `user`, `Continue with LOOP.md` ),
            entry( index + 0.1, `reply`, run === 1 ? `Nothing to update: every dependency is current.` : `Bumped ${ run ? `react-router, vite and lucide-react` : `vitest 3.2 → 3.3` }; tests green. React 20 is out; I left it for you because it's a major.`, null, turn( 10 + run ) ),
            entry( index + 0.15, `tldr`, run === 1 ? `Nothing to update` : `Bumped ${ run ? `react-router, vite and lucide-react` : `vitest` }; tests green`, { turn_end: true }, turn( 10 + run ) ),
        )
    } )

    // A run with nothing to do: its `idle` reply is muted by default (prefs `muted`)
    if( seed.modifiers.includes( `loop` ) ) entries.push(
        entry( 10.95, `event`, `Continue with LOOP.md`, { type: `queue`, trigger: `repeat`, source: `loop` } ),
        entry( 10.96, `user`, `Continue with LOOP.md` ),
        entry( 10.97, `reply`, `idle`, null, turn( 13 ) ),
        // A nudge of yours that matches a pattern folds too; the reply keeps its card
        entry( 10.98, `user`, `continue` ),
        entry( 10.99, `reply`, `Checked again: React 20 still waits on your call.`, null, turn( 14 ) ),
    )

    // Mixed weights: short untitled updates (slim rows) between turns, and one long report
    if( seed.mixed ) entries.push(
        entry( 5.3, `reply`, `Pushed ${ seed.plan[ 0 ]?.[ 0 ].toLowerCase() || `the first step` } to the branch; CI is running.` ),
        entry( 5.6, `reply`, `CI is green on all three platforms.` ),
        entry( 8.3, `reply`, REPLY_TABLE, null, turn( 5 ) ),
        entry( 8.6, `tldr`, `Queue executor landed with tests`, { turn_end: true }, turn( 5 ) ),
    )

    if( seed.needs === `ask` ) entries.push( entry( 11, `ask`, `Should compact density be the default on desktop, or comfortable?`, { ask_id: `ask-density` } ) )
    // Published artifacts: the CSV earlier, the answer page with the ask
    if( seed.thread === `th-ask` ) entries.push(
        entry( 9.5, `artifact`, `Token usage by repo`, { artifact_id: CSV_ID, kind: `file`, entry: `usage.csv`, bytes: FIXTURE_CSV.length } ),
        entry( 10.8, `artifact`, `Density options`, { artifact_id: PAGE_ID, kind: `page`, entry: `index.html`, bytes: FIXTURE_PAGE.length } ),
    )
    if( seed.needs === `auth` ) entries.push( entry( 11, `event`, `Usage limit hit on ${ seed.account }`, { type: `limit` } ) )
    if( seed.status === `frozen` ) entries.push( entry( 11, `event`, `Frozen`, { type: `freeze` } ) )
    if( seed.status === `stuck` ) entries.push( entry( 11, `event`, `Restarted after a hang`, { type: `restart` } ) )

    // The host journals in time order
    entries.sort( ( first, second ) => Date.parse( first.at ) - Date.parse( second.at ) )

    return {
        thread_id: seed.thread, launches: [ seed.id ], name: seed.name,
        summary: seed.summary, plan: plan_entries( seed.plan ), plan_at: iso( now, seed.active ), where: where_of( seed, now ),
        stats: thread_stats( seed.opened ),
        entries, truncated: seed.thread === `th-ask`,
        // The ingester's tool records: `{ id, at, name, target }`
        tools: [ `Read`, `Edit`, `Bash`, `Grep`, `Bash` ].map( ( name, index ) => ( {
            id: `${ seed.thread }-tool${ index }`, at: iso( now, 10 - index * 2 ), name,
            target: [ `src/web/bridge.js`, `src/web/bridge.js (+14 −3)`, `npm test → 128 passing`, `"needs" in web/src`, `git status` ][ index ],
        } ) ),
        updated_at: new Date( now ).toISOString(),
    }
}

const HISTORY = [
    { thread_id: `th-closed-1`, name: `usage-meters`, repo_key: `babysit`, agent: `claude`, closed: 6 * 60, summary: `Added per-account usage meters to the overview.`,
        queue: [ { id: `q-dormant`, text: `Pick the meters back up tomorrow`, trigger: `idle`, busy: `wait`, state: `pending`, source: `web` } ] },
    { thread_id: `th-closed-2`, name: `cast-retry`, repo_key: `couchcaster`, agent: `codex`, closed: 26 * 60, summary: `Retry with backoff for cast discovery.` },
    { thread_id: `th-closed-3`, name: `due-dates`, repo_key: `dolist`, agent: `claude`, closed: 3 * 24 * 60, summary: `Natural-language due dates.` },
    { thread_id: `th-closed-4`, name: `log-levels`, repo_key: `mentie`, agent: `opencode`, closed: 9 * 24 * 60, summary: `Tidied log level defaults.` },
]

// ── Archived threads (round 5) ──────────────────────────────────────
// History entries with `archived: { at, wake_at }` and the kept clone's `disk_bytes`
const ARCHIVED = [
    { thread_id: `th-arch-1`, name: `host-mode-spike`, repo_key: `couchcaster`, agent: `claude`, days: 9, wake_days: 7, mb: 640, summary: `Spiked the host runtime: tmux + native sandbox without Docker.`,
        queue: [ { id: `q-arch-1`, text: `Pick up the three open questions`, trigger: `idle`, busy: `wait`, state: `pending`, source: `web` } ] },
    { thread_id: `th-arch-2`, name: `pricing-copy`, repo_key: `notes-site`, agent: `codex`, days: 35, mb: 120, summary: `Pricing page copy, second draft.` },
    { thread_id: `th-arch-3`, name: `cast-receiver-spike`, repo_key: `couchcaster`, agent: `claude`, days: 42, mb: 1_126, summary: `Cast receiver spike on the new SDK.` },
    { thread_id: `th-arch-4`, name: `old-auth-refactor`, repo_key: `babysit`, agent: `opencode`, days: 56, mb: 210, summary: `Auth refactor, parked before 2.0.` },
]

const DAY_MINUTES = 24 * 60

const seed_archived = ( now, threads ) => ARCHIVED.map( entry => {
    const repo = REPOS.find( ( { key } ) => key === entry.repo_key )
    const archived_at = iso( now, entry.days * DAY_MINUTES )
    threads[ entry.thread_id ] = {
        thread_id: entry.thread_id, launches: [ `bs-${ entry.name }` ], name: entry.name, summary: entry.summary, plan: [],
        stats: thread_stats( 120 ),
        entries: [
            { id: `${ entry.thread_id }-e0`, at: iso( now, entry.days * DAY_MINUTES + 180 ), kind: `event`, text: `Launched`, meta: { type: `launch` } },
            { id: `${ entry.thread_id }-e1`, at: iso( now, entry.days * DAY_MINUTES + 30 ), kind: `tldr`, text: entry.summary, meta: { turn_end: true } },
            { id: `${ entry.thread_id }-e2`, at: archived_at, kind: `event`, text: `Archived · session closed, clone kept`, meta: { type: `close` } },
        ],
        truncated: false, tools: [], updated_at: archived_at,
        queue: { rev: 1, paused: true, items: entry.queue || [] },
    }
    return {
        thread_id: entry.thread_id, name: entry.name, agent: entry.agent, repo_key: entry.repo_key, directory: compact_directory( repo.path ),
        closed_at: archived_at, closed: true, summary: entry.summary, launches: [ `bs-${ entry.name }` ],
        queue: { count: ( entry.queue || [] ).length, paused: true, uncertain: 0, rev: 1 },
        archived: { at: archived_at, wake_at: entry.wake_days ? iso( now, -entry.wake_days * DAY_MINUTES ) : null },
        disk_bytes: entry.mb * 1024 ** 2,
    }
} )

const usage_limits = ( now, five, seven ) => [
    { name: `five_hour`, used_percent: five, remaining_percent: null, used: null, limit: null, unit: null, unlimited: false, resets_at: iso( now, -72 ) },
    { name: `seven_day`, used_percent: seven, remaining_percent: null, used: null, limit: null, unit: null, unlimited: false, resets_at: iso( now, -3 * 24 * 60 ) },
]

/**
 * Fresh fixture state, timestamps relative to now.
 * @param {Object} options
 * @param {boolean} [options.no_roots] - Publish no roots (web launch disabled)
 */
const seed_state = ( { no_roots = false } = {} ) => {
    const now = Date.now()
    const sessions = SEEDS.map( seed => build_session( seed, now ) )
    const threads = Object.fromEntries( SEEDS.map( seed => [ seed.thread, build_thread( seed, now ) ] ) )

    const history = HISTORY.map( closed => {
        const repo = REPOS.find( ( { key } ) => key === closed.repo_key )
        threads[ closed.thread_id ] = {
            thread_id: closed.thread_id, launches: [ `bs-${ closed.name }` ], name: closed.name, summary: closed.summary, plan: [],
            stats: thread_stats( 60 ),
            entries: [
                { id: `${ closed.thread_id }-e0`, at: iso( now, closed.closed + 60 ), kind: `event`, text: `Launched`, meta: { type: `launch` } },
                { id: `${ closed.thread_id }-e1`, at: iso( now, closed.closed + 30 ), kind: `tldr`, text: closed.summary },
                { id: `${ closed.thread_id }-e2`, at: iso( now, closed.closed ), kind: `event`, text: `Closed`, meta: { type: `close` } },
            ],
            truncated: false, tools: [], updated_at: iso( now, closed.closed ),
            // Dormant queue, as the dispatcher publishes it on closed thread docs
            queue: { rev: 1, paused: false, items: closed.queue || [] },
        }
        return {
            thread_id: closed.thread_id, name: closed.name, agent: closed.agent, repo_key: closed.repo_key, directory: compact_directory( repo.path ),
            closed_at: iso( now, closed.closed ), closed: true, summary: closed.summary, launches: [ `bs-${ closed.name }` ],
            queue: { count: ( closed.queue || [] ).length, paused: false, uncertain: 0, rev: 1 },
        }
    } )
    history.push( ...seed_archived( now, threads ) )
    apply_loop_timers( sessions, now )

    const asks = [
        { id: `ask-density`, repo_key: `babysit`, repo_name: `babysit`, thread_id: `th-ask`, babysit_id: `bs-ask`, agent: `claude`, text: `Should compact density be the default on desktop, or comfortable?`, created_at: iso( now, 6 ), status: `open`, artifact_id: PAGE_ID },
        { id: `ask-tokens`, repo_key: `dolist`, repo_name: `dolist`, thread_id: `th-wait`, babysit_id: `bs-wait`, agent: `codex`, text: `The nightly loop wants to bump React to 20 (major). OK to include majors, or patch/minor only?`, created_at: iso( now, 50 ), status: `open` },
        { id: `ask-group`, repo_key: `babysit`, repo_name: `babysit`, thread_id: `th-grp-claude`, babysit_id: `bs-grp-claude`, agent: `claude`, text: `Two suspects so far: a race in the queue claim and an unchecked JSON parse. Fix them now, or keep looking and report first?`, created_at: iso( now, 10 ), status: `open` },
        { id: `ask-old`, repo_key: `couchcaster`, repo_name: `couchcaster`, thread_id: `th-stuck`, babysit_id: `bs-stuck`, agent: `codex`, text: `Use NTP or the cast device clock as the source of truth?`, created_at: iso( now, 8 * 60 ), status: `resolved`, response: `Device clock.`, delivery: { state: `delivered` } },
    ]

    const artifacts = seed_artifacts( now )

    return {
        now,
        sessions,
        threads,
        artifacts,
        public: seed_public( now, artifacts ),
        // Launches waiting for their moment, and the open pull requests GitHub would list
        launch_queue: [],
        // Voice messages: `answer` is what the next recording says (an Error fails it), `ms` how long that takes
        voice: { supported: true, ready: true, installing: false, done_bytes: 0, bytes: 3_095_033_483, error: null, clips: [] },
        voice_answer: `Make the login button blue, and run the tests again.`,
        voice_ms: 1_500,
        remotes: {},
        pulls: [ { number: 94, title: `Attach any file to a thread`, author: `me`, draft: false }, { number: 95, title: `Web fits tablets, phones and enlarged text`, author: `me`, draft: true } ],
        fleet: {
            version: `2.9.0`,
            host_kinds: [ `launch`, `fork`, `close`, `close_when_safe`, `resume`, `recover`, `dismiss`, `restart`, `freeze`, `archive`, `wake`, `unarchive`, `rename`, `group`, `prefs`, `prompt`, `notify`, `ask`, `queue`, `account`, `artifact`, `public_link`, `user_save`, `user_disable`, `merge_branch`, `ready`, `login_add`, `setting`, `queue_launch`, `queued_launch`, `pulls`, `voice`, `voice_clip`, `voice_setup`, `repo_sync`, `update`, `count_usage`, `measure_disk`, `logo` ],
            // The last `babysit update`; none yet
            update: null,
            host_features: [ `prompts`, `sections`, `loop_countdown`, `muted`, `launch_options`, `launch_model`, `launch_prompt`, `long_notes`, `snooze`, `snooze_open`, `groups`, `new_project`, `mounts`, `skills`, `public_passwords`, `files`, `launch_queue`, `voice`, `repo_sync`, `message_files` ],
            logos: Object.fromEntries( Object.entries( LOGOS ).map( ( [ key, { id } ] ) => [ key, id ] ) ),
            logo_control: { on: true, sources: Object.fromEntries( Object.keys( LOGOS ).map( key => [ key, `found` ] ) ) },
            // The composer's / menu: the user's own skills, then one repo's
            skills: {
                user: [
                    { name: `changelog`, description: `Update CHANGELOG.md, version numbers and recent changes`, agents: [ `claude`, `codex`, `opencode`, `antigravity` ] },
                    { name: `council`, description: `Ask other agents for suggestions`, agents: [ `claude`, `codex`, `opencode`, `antigravity` ] },
                    { name: `housekeeping`, description: `Keep the code and docs clean and up to date, remove what nobody uses, and check that every note is still true`, agents: [ `claude`, `codex`, `opencode`, `antigravity` ] },
                    { name: `test`, description: `Discover, run and analyse the tests`, agents: [ `claude`, `codex`, `opencode`, `antigravity` ] },
                ],
                shared: true,
                repos: { babysit: [ { name: `release`, description: `Cut a Babysit release`, agents: [ `claude`, `opencode` ] } ] },
            },
            // Babysit settings: never a value
            settings: [ { name: `ARTIFICIAL_ANALYSIS_API_KEY`, label: `Artificial Analysis API key`, hint: `Benchmarks for babysit model (free key at artificialanalysis.ai)`, set: false, on_host: true } ],
            // Named host mounts (babysit mounts): names and container paths only
            mounts: [ { name: `nas`, target: `/mnt/nas`, readonly: false }, { name: `media`, target: `/data`, readonly: true } ],
            models: { codex: [ `gpt-6.3-astra`, `gpt-6.2-sol`, `gpt-6.1-terra` ] },
            defaults: { claude: { model: `opus`, isolated_model: `opus`, effort: `medium` }, codex: { model: `gpt-6.3-astra`, isolated_model: `gpt-6.3-astra`, effort: `medium` } },
            env_groups: [
                { title: `GitHub`, keys: [ `GH_TOKEN`, `GITHUB_USER` ], default: true },
                { title: `Cloudflare`, keys: [ `CF_API_TOKEN` ], default: true },
                { title: `Stripe live`, keys: [ `STRIPE_SECRET_KEY` ], default: false },
            ],
            roots: no_roots ? [] : [ `/home/me` ],
            repos: no_roots ? [] : REPOS.map( ( { key, path, name, recent, kind = `repo`, repo_count } ) => ( { key, path, name, recent_at: recent ? iso( now, recent / MINUTE ) : null, kind, ...kind === `workspace` && { repo_count } } ) ),
            presets: no_roots ? [] : [
                { id: `babysit-review`, repo_key: `babysit`, label: `Review PR` },
                { id: `babysit-release`, repo_key: `babysit`, label: `Release checklist` },
                { id: `dolist-nightly`, repo_key: `dolist`, label: `Nightly loop` },
            ],
            history,
            recover: [ { id: `bs-crashed`, name: `crashed-session`, blockers: [] }, { id: `bs-stale`, name: `stale-session`, status: `blocked`, blockers: [ `Docker daemon differs from the original launch` ] } ],
        },
        usage_stats: seed_usage_stats( now ),
        disk_map: seed_disk_map( now ),
        // The real catalogue, without anybody's own texts
        prompts: published_prompts( { path: `/nonexistent/prompts.json`, yaml_path: `/nonexistent/babysitrc.yaml` } ),
        recent_threads: {
            // Newest first, live and closed alike
            threads: [ ...sessions, ...history ].filter( ( { thread_id }, index, all ) => all.findIndex( other => other.thread_id === thread_id ) === index ).slice( 0, 30 ).map( ( thread, index ) => ( {
                thread_id: thread.thread_id, name: thread.name, repo: thread.repo_key, agent: thread.agent,
                started_at: iso( now, 7 + index * index * 23 ), owner: PEOPLE[ index % 4 === 1 ? 1 : index % 7 === 5 ? 2 : 0 ].id,
            } ) ),
        },
        asks,
        prefs: {
            rev: 1,
            pins: [ `th-ask` ],
            labels: { 'th-ask': [ `urgent` ], 'th-frozen': [ `infra` ] },
            label_colors: { urgent: `#e07c5a`, infra: `#7ec0d0` },
            view: { sort: `recent`, group_repo: true, rail: false, board: false, include_loops: false, include_quiet: false },
            notify: { 'th-wait': `mute` },
            // The host's default (src/web_host/prefs.js DEFAULT_MUTED) plus a nudge of yours
            muted: [ `idle`, `continue` ],
            files: { max_mb: 100, keep_days: 30, store_gb: 5 },
        },
        // Stored uploads; the second one's bytes are `stored before` (duplicate check)
        files: [
            { sha256: `a`.repeat( 64 ), name: `quarterly-report.pdf`, size: 2_411_724, used_at: iso( now, 30 ) },
            { sha256: createHash( `sha256` ).update( `stored before` ).digest( `hex` ), name: `notes.txt`, size: 13, used_at: iso( now, 90 ) },
        ],
        results: [],
        system: {
            hostname: `chonki`,
            sampled_at: new Date( now ).toISOString(),
            cpu: { percent: 18, cores: 16, load_avg: [ 1.4, 1.2, 0.9 ] },
            memory: { used_bytes: Math.round( 26.8 * 1024 ** 3 ), total_bytes: 64 * 1024 ** 3, percent: 42 },
            swap: { used_bytes: 0, total_bytes: 8 * 1024 ** 3, percent: 0 },
            disk: {
                path: `~/.babysit/clones`,
                used_bytes: 245e9, total_bytes: 480e9, free_bytes: 235e9, percent: 51,
                clones_bytes: 18e9, build_cache_bytes: 24e9,
            },
        },
        usage: {
            fetched_at: iso( now, 2 ), stale: false,
            agents: [
                { agent: `claude`, account: `work`, provider: `anthropic`, status: `ok`, message: null, limits: usage_limits( now, 62, 41 ) },
                { agent: `claude`, account: `personal`, provider: `anthropic`, status: `ok`, message: null, limits: usage_limits( now, 18, 23 ) },
                { agent: `codex`, account: `main`, provider: `openai`, status: `ok`, message: null, limits: usage_limits( now, 35, 52 ) },
            ],
        },
    }
}

// ── Disk map ────────────────────────────────────────────────────────

const GB = 1024 ** 3
const folder = ( path, gb, more = {} ) => ( { name: path.split( `/` ).at( -1 ), path, bytes: gb * GB, ...more } )

/** Made-up sizes on a 480 GB disk, the shape of state/host/disk_map.json. */
export const seed_disk_map = now => ( {
    protocol: 1, kind: `disk_map`, measuring: false, error: null, measured_at: iso( now, 4 ), checked_at: iso( now, 4 ),
    disks: [ {
        path: `/`, total_bytes: 480 * GB, free_bytes: 78 * GB, used_bytes: 402 * GB,
        groups: [
            { id: `docker`, name: `Docker`, note: `all projects`, bytes: 148 * GB, can_bytes: 62 * GB, kids: [
                { name: `Build cache`, bytes: 61 * GB, can_bytes: 44 * GB }, { name: `Images`, bytes: 54 * GB, can_bytes: 18 * GB }, { name: `Containers`, bytes: 21 * GB }, { name: `Volumes`, bytes: 12 * GB },
            ] },
            { id: `clones`, name: `Thread copies`, note: `~/.babysit/clones`, bytes: 96 * GB, can_bytes: 37 * GB, kids: [
                folder( `~/.babysit/clones/copy-1`, 14, { name: `copy-table-buttons`, note: `babysit · unused 41d`, can_bytes: 14 * GB, kids: [ folder( `~/.babysit/clones/copy-1/node_modules`, 9 ), folder( `~/.babysit/clones/copy-1/.git`, 4 ) ] } ),
                folder( `~/.babysit/clones/copy-2`, 12, { name: `player-rewrite`, note: `dolist · unused 38d`, can_bytes: 12 * GB } ),
                folder( `~/.babysit/clones/copy-3`, 11, { name: `web-notes-autosave`, note: `babysit · open` } ),
                folder( `~/.babysit/clones/copy-4`, 11, { name: `login-jump`, note: `dolist · unused 33d`, can_bytes: 11 * GB } ),
                { name: `Smaller folders and files`, bytes: 48 * GB },
            ] },
            { id: `projects`, name: `Projects`, note: `~/code`, bytes: 71 * GB, can_bytes: 0, kids: [ folder( `~/code/couchcaster`, 29 ), folder( `~/code/babysit`, 17 ), folder( `~/code/loopneus`, 14 ), { name: `Smaller folders and files`, bytes: 11 * GB } ] },
            { id: `home`, name: `Home folder`, note: `the rest of ~`, bytes: 38 * GB, can_bytes: 0, kids: [ folder( `~/.cache`, 15 ), folder( `~/Downloads`, 13 ), folder( `~/.npm`, 6 ), { name: `Smaller folders and files`, bytes: 4 * GB } ] },
            { id: `system`, name: `System`, note: `everything else`, bytes: 31 * GB, can_bytes: 0, kids: [ folder( `/var`, 17 ), folder( `/usr`, 14 ) ] },
            { id: `babysit`, name: `Babysit data`, note: `~/.babysit`, bytes: 9 * GB, can_bytes: 2 * GB, kids: [ folder( `~/.babysit/transcripts`, 5 ), folder( `~/.babysit/web-bridge`, 4 ) ] },
            { id: `rest`, name: `Not measured`, note: `no permission, or kept free by the system`, bytes: 9 * GB },
        ],
    } ],
} )

// ── Usage statistics ────────────────────────────────────────────────

const PEOPLE = [ { id: `admin`, name: `Admin` }, { id: `u_00000000a11a`, name: `Anna` }, { id: `u_000000005a11`, name: `Sam` } ]

/** 90 days of made-up but repeatable hourly rows, the shape of state/host/usage_stats.json. */
export const seed_usage_stats = now => {
    const models = [ `claude-opus-5-6`, `claude-fable-5-2`, `gpt-6.3-astra`, `claude-sonnet-5-6`, `claude-haiku-4-5-20251001`, `gemini-4-neon`, `gpt-6.2-sol` ]
    const repos = [ `babysit`, `dolist`, `couchcaster`, `loopneus`, `yolo-factory`, `mentie`, `a-repository-with-quite-a-long-name`, `notes`, `website`, `dotfiles` ]
    const last = Math.floor( now / HOUR )
    const rows = []
    for( let back = 90 * 24; back >= 0; back-- ) {
        const hour = last - back
        const of_day = hour % 24
        const awake = of_day > 7 && of_day < 22 ? 1 : 0.12
        for( let k = 0; k < 4; k++ ) {
            // Cheap repeatable noise in 0–1
            const noise = Math.abs( Math.sin( hour * 12.9898 + k * 78.233 ) * 43758.5453 ) % 1
            const pick = ( length, salt ) => Math.floor( ( Math.abs( Math.sin( hour * salt + k * 3.7 ) * 1e4 ) % 1 ) ** 2 * length )
            const tokens = Math.round( awake * noise ** 3 * 160_000 * ( 1.4 - back / 3_000 ) )
            if( tokens < 500 ) continue
            const linked = noise < 0.85
            const model = pick( models.length, 1.3 )
            // Dollars per million written, context included; the last model has no known price
            const rate = [ 70, 160, 120, 35, 14, 50 ][ model ]
            rows.push( [ hour, model, linked ? pick( repos.length, 2.1 ) : -1, linked ? pick( PEOPLE.length, 0.7 ) : 0, tokens, rate ? tokens * rate / 1e6 : null ] )
        }
    }
    return { protocol: 1, generated_at: new Date( now - 4 * MINUTE ).toISOString(), since: last - 90 * 24, prices_at: `2026-12-23`, status: `ok`, models, repos, people: PEOPLE, rows }
}

// ── Derived documents ───────────────────────────────────────────────

// The server's state_summary shape, key for key
const SUMMARY_KEYS = [
    `activity`, `actions`, `last_opened`, `parked`, `status`, `title`, `unread`,
    `babysit_id`, `blocked`, `capabilities`, `needs`, `loop`, `question`, `ready`, `stats`, `summary`, `thread_id`, `versions`,
    `agent`, `attachment`, `container`, `directory`, `workspace`, `epoch`, `modifiers`, `launch`, `name`, `revision`, `session_id`, `owner`, `ready_to_merge`, `close_when_safe`,
    `model`, `effort`, `account`, `repo_key`, `workspace_kind`, `forked_from`, `group`, `preview`, `started_at`, `last_activity_at`, `close_check`,
]

const summarize = session => ( {
    ...Object.fromEntries( SUMMARY_KEYS.map( key => [ key, session[ key ] ] ) ),
    // As the server: list rows carry the launch prompt only for grouped threads
    first_message: session.group ? session.first_message : null,
    queue: { count: session.queue.items.length, paused: session.queue.paused, next_at: session.queue.next_at, loop_at: session.queue.loop_at, loop_idle_s: session.queue.loop_idle_s, uncertain: session.queue.items.filter( item => item.state === `uncertain` ).length, repeat: session.queue.items.some( item => item.trigger === `repeat` && item.state === `pending` ), moved_to: session.queue.items.find( item => item.trigger === `repeat` )?.next_at || null },
    updated_at: new Date().toISOString(),
} )

/** `{ sessions, usage, views }`, exactly what GET /api/sessions and the `sessions` event carry. A colleague (`me`) sees only granted logins' usage, as on the real server. */
const overview_doc = ( state, me ) => {
    const sessions = state.sessions.map( summarize )
    const usage = me?.user?.admin === false ? scope_usage( state.usage, me.user.grants ) : state.usage
    return { sessions, usage, views: compute_views( sessions, usage, state.prefs ) }
}

const status_doc = ( state, me ) => {
    const { sessions } = state
    return {
        ...overview_doc( state, me ),
        generated_at: new Date().toISOString(),
        containers: {
            sessions: sessions.length, sampled: sessions.length,
            cpu_percent: sessions.reduce( ( total, { container } ) => total + container.cpu_percent, 0 ),
            memory_bytes: sessions.reduce( ( total, { container } ) => total + container.memory_bytes, 0 ),
            host_cpus: 16, host_memory_bytes: 64 * 1024 ** 3,
        },
    }
}

const HOST_NAMES = [ `fleet`, `prefs`, `asks`, `results`, `artifacts`, `system`, `files`, `launch_queue`, `voice` ]

// A request error whose message is safe to show
const failure = ( status_code, message ) => Object.assign( new Error( message ), { status_code } )

// ── HTTP helpers ────────────────────────────────────────────────────

const json = ( response, status_code, body, headers = {} ) => {
    response.writeHead( status_code, { 'Content-Type': `application/json`, 'Cache-Control': `no-store`, ...headers } )
    response.end( JSON.stringify( body ) )
}

const text = ( response, status_code, body ) => {
    response.writeHead( status_code, { 'Content-Type': `text/plain; charset=utf-8` } )
    response.end( body )
}

const read_raw = request => new Promise( ( resolve_body, reject ) => {
    const chunks = []
    request.on( `data`, chunk => chunks.push( chunk ) )
    request.on( `end`, () => resolve_body( Buffer.concat( chunks ) ) )
    request.on( `error`, reject )
} )

const parse_json = raw => {
    try {
        return raw.length ? JSON.parse( raw.toString( `utf8` ) ) : {}
    } catch {
        throw failure( 400, `Invalid JSON` )
    }
}

// SPA: real files as-is, everything else falls back to index.html
const serve_static = ( static_dir, pathname, response ) => {
    const root = resolve( static_dir )
    const candidate = normalize( join( root, decodeURIComponent( pathname ) ) )
    const inside = candidate.startsWith( root )
    const is_file = inside && existsSync( candidate ) && statSync( candidate ).isFile()
    const path = is_file ? candidate : join( root, `index.html` )
    if( !existsSync( path ) ) return text( response, 404, `Build the app first: npm run build --prefix web` )

    // The real CSP, so browser tests catch what it blocks (blob: previews)
    response.writeHead( 200, { ...security_headers, 'Content-Type': CONTENT_TYPES[ extname( path ) ] || `application/octet-stream`, 'Cache-Control': `no-cache` } )
    response.end( readFileSync( path ) )
}

// ── Mutations ───────────────────────────────────────────────────────

/** Apply one queue op to a `{paused, items}` queue; throws on bad input. */
const apply_queue_op = ( queue, body ) => {
    const index_of = id => {
        const index = queue.items.findIndex( item => item.id === id )
        if( index < 0 ) throw failure( 404, `Queue item not found` )
        return index
    }

    if( body.op === `add` ) {
        if( !body.item?.text ) throw failure( 400, `Queue item is empty` )
        queue.items.push( { busy: `wait`, ...body.item, id: body.item.id || randomUUID(), state: `pending`, source: `web` } )
    } else if( body.op === `update` ) {
        const index = index_of( body.item?.id )
        queue.items[ index ] = { ...queue.items[ index ], ...body.item }
    } else if( body.op === `remove` ) {
        queue.items.splice( index_of( body.item_id ), 1 )
    } else if( body.op === `move` ) {
        const [ item ] = queue.items.splice( index_of( body.item_id ), 1 )
        queue.items.splice( Math.max( 0, Math.min( body.to, queue.items.length ) ), 0, item )
    } else if( body.op === `pause` ) queue.paused = true
    else if( body.op === `resume` ) queue.paused = false
    else if( body.op === `clear` ) queue.items = []
    else if( body.op === `ack_uncertain` ) {
        const index = index_of( body.item_id )
        if( body.resolution === `drop` ) queue.items.splice( index, 1 )
        else queue.items[ index ] = { ...queue.items[ index ], state: `pending` }
    } else if( body.op === `run_loop` ) {
        const index = index_of( body.item_id )
        if( queue.items[ index ].trigger !== `repeat` ) throw failure( 400, `Only the loop can run now` )
        const item = { ...queue.items[ index ], run_now: true }
        delete item.next_at
        queue.items[ index ] = item
    } else if( body.op === `move_loop` ) {
        const index = queue.items.findIndex( item => item.trigger === `repeat` )
        if( index === -1 ) throw failure( 400, `This thread has no loop` )
        const item = { ...queue.items[ index ] }
        delete item.next_at
        // Same refusals as the host, so e2e can't pass on what it would refuse
        const at = Date.parse( body.at )
        if( body.at !== null && !( at > Date.now() - 60_000 ) ) throw failure( 400, `That time has passed` )
        if( body.at !== null && at > Date.now() + 7 * 86_400_000 + 60_000 ) throw failure( 400, `Move it at most a week ahead` )
        if( body.at !== null ) delete item.run_now
        queue.items[ index ] = body.at === null ? item : { ...item, next_at: new Date( Date.parse( body.at ) ).toISOString() }
        // The countdown follows: the chosen time, or a fresh usual wait
        if( `loop_at` in queue ) queue.loop_at = queue.items[ index ].next_at || new Date( Date.now() + ( queue.loop_idle_s || 300 ) * 1_000 ).toISOString()
    } else throw failure( 400, `Unsupported queue operation` )

    queue.next_at = queue.items.find( item => item.trigger === `at` )?.at || null
}

/**
 * Start the fixture server.
 * @param {Object} [options]
 * @param {number} [options.port=0] - Port (0 picks a free one)
 * @param {string|null} [options.static_dir=null] - Built app to serve for non-API GETs
 * @param {boolean} [options.sse=true] - Whether /api/stream answers
 * @param {boolean} [options.no_roots=false] - Publish no launch roots
 * @returns {Promise<Object>} `{ server, origin, state, requests, reset, set_sse, close, show_question, touch_thread, remote_prefs, set_host_delay, set_fleet, end_session }`
 */
export async function start_fixture_server( { port = 0, static_dir = null, sse = true, no_roots = false } = {} ) {

    // host_delay_ms: how long the fake dispatcher takes to answer (set_host_delay slows it for tests)
    // me / users: who /api/me says is signed in and the colleagues /api/users lists (multi-user tests set them)
    const fixture = { state: seed_state( { no_roots } ), requests: [], sse_enabled: sse, verdicts: new Map(), host_delay_ms: HOST_DELAY_MS, me: { role: `write` }, users: [] }
    const streams = new Set()
    const host_receipts = new Map()
    const timers = new Set()

    // ── Broadcasting ────────────────────────────────────────────────

    const send_event = ( response, event, data ) => response.write( `event: ${ event }\ndata: ${ JSON.stringify( data ) }\n\n` )
    const broadcast = ( event, data ) => streams.forEach( response => send_event( response, event, data ) )

    // Markers are revision counters as strings, like the server's cheap file markers
    const markers = { host: {}, threads: {}, sessions: new Map() }
    const host_markers = () => Object.fromEntries( HOST_NAMES.map( name => [ name, String( markers.host[ name ] || 0 ) ] ) )
    const thread_marker = thread_id => String( markers.threads[ thread_id ] || 0 )
    const thread_markers = () => Object.fromEntries( [ ...new Set( fixture.state.sessions.map( ( { thread_id } ) => thread_id ) ) ].map( id => [ id, thread_marker( id ) ] ) )

    // Every session whose content moved gets a new revision, so the UI refetches its full state
    const bump_revisions = () => fixture.state.sessions.forEach( session => {
        const { revision, ...content } = session
        const snapshot = JSON.stringify( content )
        if( markers.sessions.has( session.session_id ) && markers.sessions.get( session.session_id ) !== snapshot ) session.revision = revision + 1
        markers.sessions.set( session.session_id, snapshot )
    } )

    const changed = ( { sessions = false, host = [], threads = [] } = {} ) => {
        if( sessions ) {
            bump_revisions()
            broadcast( `sessions`, overview_doc( fixture.state, fixture.me ) )
        }
        if( host.length ) {
            host.forEach( name => markers.host[ name ] = ( markers.host[ name ] || 0 ) + 1 )
            broadcast( `host`, { changed: Object.fromEntries( host.map( name => [ name, String( markers.host[ name ] ) ] ) ) } )
        }
        threads.forEach( thread_id => {
            const thread = fixture.state.threads[ thread_id ]
            if( !thread ) return
            thread.updated_at = new Date().toISOString()
            markers.threads[ thread_id ] = ( markers.threads[ thread_id ] || 0 ) + 1
            broadcast( `thread:${ thread_id }`, { thread_id, marker: thread_marker( thread_id ) } )
        } )
    }
    bump_revisions()

    const later = ( fn, delay ) => {
        const timer = setTimeout( () => {
            timers.delete( timer )
            fn()
        }, delay )
        timers.add( timer )
    }

    // ── State helpers ───────────────────────────────────────────────

    const find_session = id => fixture.state.sessions.find( session => session.session_id === id || session.babysit_id === id )
    const live_session = id => find_session( id ) || ( () => {
        throw failure( 404, `Session is unavailable or stale` )
    } )()
    const add_entry = ( thread_id, kind, text, meta ) => {
        const thread = fixture.state.threads[ thread_id ]
        thread?.entries.push( { id: randomUUID(), at: new Date().toISOString(), kind, text, ...meta && { meta } } )
    }

    const retire = ( session, reason ) => {
        fixture.state.sessions = fixture.state.sessions.filter( other => other !== session )
        fixture.state.fleet.history.unshift( {
            thread_id: session.thread_id, name: session.name, agent: session.agent, repo_key: session.repo_key, directory: session.directory,
            closed_at: new Date().toISOString(), closed: true, summary: session.summary, launches: fixture.state.threads[ session.thread_id ]?.launches || [ session.babysit_id ],
        } )
        add_entry( session.thread_id, `event`, reason, { type: `close` } )
    }

    // Queued launches with what each waits for now (the dispatcher's public_entry)
    const judge_queue = () => {
        const { state } = fixture
        const threads = state.sessions.map( session => ( { thread_id: session.thread_id, name: session.name, owner: session.owner || `admin`, workspace: session.repo_key, state: `running`, loop: session.modifiers.includes( `loop` ) || session.queue.items.some( item => item.trigger === `repeat` ) } ) )
        const polls = new Map( [ [ `fixture`, { started_at: Infinity, finished_at: Date.now(), pulls: state.pulls, closed: { has: number => !state.pulls.some( pull => pull.number === number ) }, doubts: new Map() } ] ] )
        return state.launch_queue.map( entry => {
            const { waiting_on, note } = check_when( { ...entry, slug: `fixture`, repo: entry.repo && { workspace: entry.repo.key } }, { threads, known: { has: () => true }, entries: state.launch_queue, is_loop: thread => thread.loop, polls, problem: null, now: Date.now() } )
            return { ...entry, waiting_on: entry.state === `waiting` ? waiting_on : [], waiting_count: waiting_on.length, note }
        } )
    }

    // Start whatever waits for nothing any more, as the dispatcher's next look would
    const run_queue = () => {
        const due = judge_queue().find( entry => entry.state === `waiting` && !entry.waiting_count && !entry.note )
        return due ? start_queued( due.id ) : {}
    }
    const start_queued = id => {
        const { state } = fixture
        const entry = state.launch_queue.find( candidate => candidate.id === id )
        state.launch_queue = state.launch_queue.filter( candidate => candidate !== entry )
        const outcomes = queued_requests( entry ).map( request => apply_host( { kind: `launch`, ...request } ) )
        const thread_ids = outcomes.map( ( { ref } ) => ref.thread_id )
        for( const { when } of state.launch_queue ) {
            if( !when.entry_ids?.includes( id ) ) continue
            when.entry_ids = when.entry_ids.filter( other => other !== id )
            when.thread_ids = [ ...when.thread_ids || [], ...thread_ids ]
        }
        return { ...outcomes[ 0 ], host: [ `fleet`, `launch_queue` ] }
    }

    // ── Voice messages ──────────────────────────────────────────────

    const uploads = new Map()
    const recordings = new Map()
    // Sent images by short hash, as the host publishes them
    const images = new Map()

    const transcribe = clip => later( () => {
        const { state } = fixture
        const { voice, voice_answer: answer } = state
        // Deleted meanwhile
        if( !voice.clips.includes( clip ) ) return
        if( answer instanceof Error ) Object.assign( clip, { state: `failed`, error: answer.message } )
        else {
            voice.clips = voice.clips.filter( entry => entry !== clip )
            for( const send of clip.sends ) {
                const text = with_transcript( message_text( send ), answer )
                const session = send.kind === `queue` && state.sessions.find( ( { thread_id } ) => thread_id === send.thread_id )
                // Send now lands in the conversation, as the monitor's journal would show it
                if( session && send.item.trigger === `at` ) add_entry( send.thread_id, `user`, text, { source: `web` } )
                else apply_host( with_message_text( send, text ) )
            }
        }
        changed( { sessions: true, host: [ `voice`, `fleet`, `asks`, `launch_queue` ], threads: clip.thread_ids } )
    }, fixture.state.voice_ms )

    // Files become lines the agent reads, and images are offered to the web, as the host does
    const name_files = ( text, files ) => with_attachments( text, files.map( ( { id, sha256, name } ) => {
        const bytes = uploads.get( id ) || Buffer.alloc( 0 )
        const hash = ( sha256 || createHash( `sha256` ).update( bytes ).digest( `hex` ) ).slice( 0, 12 )
        const type = IMAGE_SIGNATURES.find( ( { matches } ) => matches( bytes ) )
        if( type ) images.set( hash, { bytes, mime: type.mime } )
        return { path: `/tmp/babysit-attachments/${ hash }/${ name }`, size: bytes.length, image: images.has( hash ) }
    } ) )

    // Apply one dispatcher request; returns `{ message, ref?, sessions?, host?, threads? }`
    const apply_host = body => {
        const { state } = fixture
        const by_babysit = () => {
            const session = live_session( body.babysit_id )
            if( session.epoch !== body.epoch ) throw failure( 409, `That launch was replaced` )
            return session
        }

        if( body.files ) {
            // Tests set `state.files_error`: the host could not take them
            if( state.files_error ) throw failure( 400, state.files_error )
            const { files, ...rest } = body
            const with_files = send => with_message_text( send, name_files( message_text( send ) || ``, files ) )
            return apply_host( body.kind === `voice` ? { ...rest, sends: rest.sends.map( with_files ) } : with_files( rest ) )
        }

        if( body.kind === `voice` ) {
            const { id, seconds, upload } = body.clip
            if( !uploads.has( upload ) ) throw failure( 400, `Attachment not found or expired` )
            recordings.set( id, uploads.get( upload ) )
            uploads.delete( upload )
            const thread_ids = body.sends.map( send => send.thread_id || state.asks.find( ask => ask.id === send.ask_id )?.thread_id ).filter( Boolean )
            const clip = { id, owner: fixture.me.user?.id || `admin`, thread_ids, seconds, state: `waiting`, error: null, created_at: new Date().toISOString(), text: message_text( body.sends[ 0 ] ), kind: body.sends[ 0 ].kind, sends: body.sends }
            state.voice.clips.push( clip )
            transcribe( clip )
            return { message: `Transcribing…`, host: [ `voice` ] }
        }
        if( body.kind === `voice_clip` ) {
            const clip = state.voice.clips.find( entry => entry.id === body.id )
            if( body.op === `retry` ) {
                Object.assign( clip, { state: `waiting`, error: null } )
                transcribe( clip )
                return { message: `Transcribing…`, host: [ `voice` ] }
            }
            state.voice.clips = state.voice.clips.filter( entry => entry !== clip )
            recordings.delete( body.id )
            return { message: `Recording deleted`, host: [ `voice` ] }
        }
        // Starts the run; tests move `state.fleet.update` along with `set_fleet`
        if( body.kind === `update` ) {
            if( state.update_error ) throw failure( 400, state.update_error )
            const labels = { babysit: `Babysit`, agents_repo: `~/.agents`, image: `Docker image`, web: `Babysit web`, clis: `Agent CLIs` }
            state.fleet.update = {
                state: `running`, started_at: Date.now(), finished_at: null,
                steps: Object.entries( labels ).map( ( [ id, label ], index ) => ( { id, label, state: index ? `waiting` : `running`, detail: `` } ) ),
            }
            return { message: `Updating…`, host: [ `fleet` ] }
        }

        // Tests set `state.usage_recount`: what the host finds when it counts again
        if( body.kind === `count_usage` ) {
            if( state.usage_error ) throw failure( 400, state.usage_error )
            Object.assign( state.usage_stats, { generated_at: new Date().toISOString() }, state.usage_recount )
            return { message: `Counted`, host: [ `usage_stats` ] }
        }

        // Under way until a test puts a finished `state.disk_map` there
        if( body.kind === `measure_disk` ) {
            state.disk_map = { ...state.disk_map, measuring: true, checked_at: new Date().toISOString() }
            return { message: `Measuring…`, host: [] }
        }

        if( body.kind === `logo` ) {
            const { op, repo_key, png } = body
            // An own image is only replaced by who saw it
            if( state.fleet.logo_control.sources[ repo_key ] === `own` && body.logo !== state.fleet.logos[ repo_key ] ) throw failure( 400, `The logo has changed meanwhile` )
            const { fleet } = state
            if( op === `on` || op === `off` ) {
                fleet.logo_control.on = op === `on`
                // As the host: none are listed while they are off
                if( op === `off` ) [ state.kept_logos, fleet.logos ] = [ fleet.logos, {} ]
                else fleet.logos = state.kept_logos
            } else {
                delete fleet.logos[ repo_key ]
                fleet.logo_control.sources[ repo_key ] = { upload: `own`, letter: `letter`, ignore: `none`, find: `none` }[ op ]
                if( op === `upload` ) {
                    const data = Buffer.from( png, `base64` )
                    const id = createHash( `sha256` ).update( data ).digest( `hex` ).slice( 0, 12 )
                    state.own_logos = { ...state.own_logos, [ id ]: data }
                    fleet.logos[ repo_key ] = id
                }
                // An agent finds it again in no time
                if( op === `find` && LOGOS[ repo_key ] ) {
                    fleet.logos[ repo_key ] = LOGOS[ repo_key ].id
                    fleet.logo_control.sources[ repo_key ] = `found`
                }
            }
            return { message: `Done`, host: [ `fleet` ] }
        }

        if( body.kind === `voice_setup` ) {
            Object.assign( state.voice, { installing: true, done_bytes: state.voice.bytes / 2 } )
            later( () => {
                Object.assign( state.voice, { installing: false, ready: true } )
                changed( { host: [ `voice` ] } )
            }, state.voice_ms )
            return { message: `Downloading the speech model`, host: [ `voice` ] }
        }

        if( body.kind === `launch` ) {
            // A new project: a fresh repo under one of the roots, like the dispatcher's mkdir + git init
            const fresh = body.project && ( () => {
                if( !state.fleet.roots.includes( body.root ) ) throw failure( 400, `That folder is not a launch root; refresh the folder list` )
                const path = `${ body.root.replace( /\/$/, `` ) }/${ body.project }`
                // Like the dispatcher's .git marker: the same launch group joins the project it made
                const made = new_projects.get( path )
                if( made && body.group && made.group === body.group ) return made.repo
                if( state.fleet.repos.some( repo => repo.path === path ) ) throw failure( 400, `${ body.project } already exists in ${ body.root }` )
                const repo = { key: `new-${ body.project }`, path, name: body.project }
                new_projects.set( path, { group: body.group, repo } )
                state.fleet.repos.push( repo )
                return repo
            } )()
            const repo = fresh || state.fleet.repos.find( ( { key } ) => key === body.repo_key ) || ( () => {
                throw failure( 400, `Unknown repository` )
            } )()
            const id = `bs-${ randomUUID().slice( 0, 8 ) }`
            const thread_id = `th-${ id.slice( 3 ) }`
            const name = body.name || `${ repo.name }-${ id.slice( 3, 7 ) }`
            const seed = {
                id, thread: thread_id, name, title: body.message?.split( `\n` )[ 0 ].slice( 0, 60 ) || `New thread`, repo: repo.key,
                agent: body.agent, model: body.model || ( body.agent === `claude` ? `opus` : body.agent === `codex` ? `gpt-6.1` : `kimi-k2` ), effort: body.effort || `medium`,
                account: body.account || ( body.agent === `codex` ? `main` : `personal` ),
                // A multi-agent submit: each launch carries the same group id
                group: body.group || null, first_message: body.message || null,
                modifiers: [ body.mode !== `regular` && body.mode, body.yolo && `yolo`, body.clone && `clone`, body.loop && `loop`, body.docker === false && `no-docker` ].filter( Boolean ),
                activity: `running`, opened: 0, active: 0, last_message: ``, preview: `Just launched`, summary: `Just launched.`, plan: [],
                ...body.loop && { queue: [ { id: randomUUID(), text: `Continue with LOOP.md`, trigger: `repeat`, busy: `wait`, state: `pending`, source: `loop` } ] },
            }
            if( !REPOS.find( ( { key } ) => key === repo.key ) ) REPOS.push( repo )
            state.sessions.unshift( build_session( seed, Date.now() ) )
            state.threads[ thread_id ] = { ...build_thread( { ...seed, plan: [] }, Date.now() ), entries: [
                { id: randomUUID(), at: new Date().toISOString(), kind: `event`, text: `Launched ${ body.agent } in ${ repo.name }`, meta: { type: `launch` } },
                ...body.message ? [ { id: randomUUID(), at: new Date().toISOString(), kind: `user`, text: body.message } ] : [],
            ] }
            repo.recent_at = new Date().toISOString()
            return { message: `Launched ${ name }`, ref: { babysit_id: id, thread_id }, sessions: true, host: [ `fleet` ] }
        }

        // A copy of a live thread: same repo, its own options, nested under the parent
        if( body.kind === `fork` ) {
            const parent = by_babysit()
            const id = `bs-${ randomUUID().slice( 0, 8 ) }`
            const thread_id = `th-${ id.slice( 3 ) }`
            const name = body.name || `${ parent.name }-fork`
            const seed = {
                id, thread: thread_id, name, title: body.message?.split( `\n` )[ 0 ].slice( 0, 60 ) || parent.title, repo: parent.repo_key,
                agent: body.agent, model: body.model || ( body.agent === `claude` ? `opus` : `gpt-6.1` ), effort: body.effort || `medium`,
                account: body.account || parent.account,
                modifiers: [ body.mode && body.mode !== `regular` && body.mode, body.yolo && `yolo`, `clone`, body.loop && `loop` ].filter( Boolean ),
                activity: `running`, opened: 0, active: 0, last_message: ``, preview: `Just forked`, summary: `Forked from ${ parent.name }.`, plan: [],
            }
            state.sessions.unshift( build_session( { ...seed, forked_from: parent.thread_id }, Date.now() ) )
            state.threads[ thread_id ] = { ...build_thread( { ...seed, plan: [] }, Date.now() ), entries: [
                { id: randomUUID(), at: new Date().toISOString(), kind: `event`, text: `Forked from ${ parent.name }`, meta: { type: `launch` } },
                ...body.message ? [ { id: randomUUID(), at: new Date().toISOString(), kind: `user`, text: body.message } ] : [],
            ] }
            return { message: `Forked into ${ name }`, ref: { babysit_id: id, thread_id }, sessions: true, host: [ `fleet` ] }
        }

        // Like the host: marked now, closed later (a test closes it itself)
        if( body.kind === `close_when_safe` ) {
            live_session( body.babysit_id ).close_when_safe = body.on
            return { message: body.on ? `Closes when safe` : `Stays open`, sessions: true }
        }

        if( body.kind === `close` || body.kind === `archive` ) {
            const session = by_babysit()
            retire( session, body.kind === `close` ? `Closed from the web` : `Archived` )
            if( body.kind === `archive` ) Object.assign( state.fleet.history[ 0 ], { archived: { at: new Date().toISOString(), wake_at: null }, disk_bytes: 512 * 1024 ** 2, queue: { count: session.queue.items.length, paused: true, uncertain: 0, rev: 1 } } )
            // Closing may be what a queued launch waited for
            run_queue()
            return { message: `${ body.kind === `close` ? `Closed` : `Archived` } ${ session.name }`, sessions: true, host: [ `fleet`, `launch_queue` ], threads: [ session.thread_id ] }
        }

        if( body.kind === `resume` ) {
            const closed = state.fleet.history.find( ( { thread_id } ) => thread_id === body.thread_id ) || ( () => {
                throw failure( 404, `Thread not found` )
            } )()
            state.fleet.history = state.fleet.history.filter( other => other !== closed )
            const id = `bs-${ randomUUID().slice( 0, 8 ) }`
            const session = build_session( {
                id, thread: closed.thread_id, name: closed.name, title: closed.summary, repo: REPOS.some( ( { key } ) => key === closed.repo_key ) ? closed.repo_key : `babysit`,
                agent: closed.agent, model: `opus`, effort: `medium`, account: `work`, modifiers: [], activity: `idle`, ready: true, opened: 0, active: 0,
                last_message: ``, preview: closed.summary, summary: closed.summary, plan: [],
            }, Date.now() )
            state.sessions.unshift( session )
            state.threads[ closed.thread_id ]?.launches.push( id )
            add_entry( closed.thread_id, `event`, `Resumed`, { type: `launch` } )
            return { message: `Resumed ${ closed.name }`, ref: { thread_id: closed.thread_id, babysit_id: id }, sessions: true, host: [ `fleet` ], threads: [ closed.thread_id ] }
        }

        if( body.kind === `queue_launch` ) {
            const { when, launch, agents, replaces } = body
            const repo = state.fleet.repos.find( ( { key } ) => key === launch.repo_key )
            const was = state.launch_queue.find( ( { id } ) => id === replaces )
            if( was && was.rev !== body.rev ) throw failure( 400, `It changed while you were editing; open it again` )
            const entry = { id: was?.id || randomUUID(), rev: ( was?.rev || 0 ) + 1, owner: `admin`, state: `waiting`, when, launch, agents, repo: repo && { key: repo.key, name: repo.name, path: repo.path }, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), error: null }
            if( was ) state.launch_queue[ state.launch_queue.indexOf( was ) ] = entry
            else state.launch_queue.push( entry )
            const started = run_queue()
            return { ...started, message: was ? `Queue updated` : `Queued`, ref: { queued_id: entry.id }, host: [ `fleet`, `launch_queue` ] }
        }

        if( body.kind === `queued_launch` ) {
            if( body.op === `run` ) return start_queued( body.id )
            state.launch_queue = state.launch_queue.filter( ( { id } ) => id !== body.id )
            return { message: `Removed from the queue`, host: [ `launch_queue` ] }
        }

        if( body.kind === `pulls` ) {
            if( !state.pulls ) throw failure( 400, `This repo has no GitHub remote` )
            return { message: `${ state.pulls.length } open`, ref: { pulls: state.pulls } }
        }

        // `state.remotes[ repo_key ]`: that repo's status (a string fails the check); others are up to date
        if( body.kind === `repo_sync` ) {
            const status = state.remotes[ body.repo_key ] || { remote: true, branch: `main`, on: `main`, ahead: 0, behind: 0 }
            if( typeof status === `string` ) throw failure( 400, status )
            if( !body.pull || !status.behind || status.problem ) return { message: `Checked`, ref: body.pull ? status : { ...status, problem: undefined } }
            state.remotes[ body.repo_key ] = { ...status, behind: 0 }
            return { message: `Checked`, ref: state.remotes[ body.repo_key ] }
        }

        if( body.kind === `dismiss` ) {
            state.fleet.recover = state.fleet.recover.filter( ( { id } ) => id !== body.babysit_id )
            return { message: `Dismissed ${ body.babysit_id }`, host: [ `fleet` ] }
        }

        if( body.kind === `recover` ) {
            state.fleet.recover = state.fleet.recover.filter( ( { id } ) => id !== body.babysit_id )
            return { message: `Recovered ${ body.babysit_id }`, host: [ `fleet` ] }
        }

        if( body.kind === `restart` ) {
            const session = by_babysit()
            Object.assign( session, { activity: `running`, status: null, needs: null, epoch: `ep-${ randomUUID().slice( 0, 8 ) }` } )
            // Restart-sheet picks replace the switches (clone and host stay)
            if( body.mode !== undefined ) {
                const kept = session.modifiers.filter( modifier => [ `clone`, `host` ].includes( modifier ) )
                const kinds = [ `adb`, `ios`, `mac`, `windows` ].filter( kind => body[ kind ] )
                session.modifiers = [ ...kept, body.mode !== `regular` && body.mode, body.yolo && `yolo`, body.loop && `loop`, body.docker && `docker`, ...kinds, body.ignore_host_agents_md && `ignore-host-agents-md` ].filter( Boolean )
                session.launch = { ports: ( body.ports || [] ).map( port => port.includes( `:` ) ? port : `${ port }:${ port }` ), dns: body.dns || null, env_exclude: body.env_exclude ?? session.launch?.env_exclude ?? null, env_known: session.launch?.env_known ?? null }
            }
            add_entry( session.thread_id, `event`, `Restarted from the web`, { type: `restart` } )
            return { message: `Restarted ${ session.name }`, sessions: true, threads: [ session.thread_id ] }
        }

        if( body.kind === `freeze` ) {
            const session = by_babysit()
            session.status = body.unfreeze ? null : `frozen`
            add_entry( session.thread_id, `event`, body.unfreeze ? `Unfrozen` : `Frozen`, { type: body.unfreeze ? `unfreeze` : `freeze` } )
            return { message: `${ body.unfreeze ? `Unfroze` : `Froze` } ${ session.name }`, sessions: true, threads: [ session.thread_id ] }
        }

        if( body.kind === `account` ) {
            const session = by_babysit()
            session.account = body.account
            add_entry( session.thread_id, `event`, `Moved to account ${ body.account }`, { type: `account` } )
            return { message: `Moved ${ session.name } to ${ body.account }`, sessions: true, threads: [ session.thread_id ] }
        }

        if( body.kind === `rename` ) {
            state.sessions.filter( ( { thread_id } ) => thread_id === body.thread_id ).forEach( session => session.name = body.name )
            if( state.threads[ body.thread_id ] ) state.threads[ body.thread_id ].name = body.name
            return { message: `Renamed to ${ body.name }`, sessions: true, threads: [ body.thread_id ] }
        }

        // Join a group, or (no `group`) leave it: live sessions, the thread doc and history alike
        if( body.kind === `group` ) {
            const group = body.group || null
            const known = state.sessions.some( ( { thread_id } ) => thread_id === body.thread_id ) || state.threads[ body.thread_id ] || state.fleet.history.some( ( { thread_id } ) => thread_id === body.thread_id )
            if( !known ) throw failure( 404, `Unknown thread` )
            state.sessions.filter( ( { thread_id } ) => thread_id === body.thread_id ).forEach( session => session.group = group )
            if( state.threads[ body.thread_id ] ) state.threads[ body.thread_id ].group = group
            state.fleet.history.filter( ( { thread_id } ) => thread_id === body.thread_id ).forEach( closed => closed.group = group )
            return { message: group ? `Grouped` : `Ungrouped`, sessions: true, host: [ `fleet` ], threads: [ body.thread_id ] }
        }

        if( body.kind === `prefs` ) {
            // Notes and snoozes merge per thread (null deletes) and sections per id, as the host does
            const { notes, sections, snooze, files, ...rest } = body.patch
            Object.assign( state.prefs, rest, { rev: state.prefs.rev + 1 } )
            if( files ) state.prefs.files = { ...state.prefs.files, ...files }
            if( sections ) state.prefs.sections = { ...state.prefs.sections, ...Object.fromEntries( Object.entries( sections ).map( ( [ id, section ] ) => [ id, { ...state.prefs.sections?.[ id ], ...section } ] ) ) }
            if( notes ) {
                state.prefs.notes = { ...state.prefs.notes, ...notes }
                Object.keys( notes ).forEach( thread_id => notes[ thread_id ] === null && delete state.prefs.notes[ thread_id ] )
            }
            if( snooze ) {
                state.prefs.snooze = { ...state.prefs.snooze, ...snooze }
                Object.keys( snooze ).forEach( thread_id => snooze[ thread_id ] === null && delete state.prefs.snooze[ thread_id ] )
            }
            return { message: `Preferences saved`, sessions: true, host: [ `prefs` ] }
        }

        if( body.kind === `notify` ) {
            state.prefs.notify = { ...state.prefs.notify, [ body.thread_id ]: body.level }
            state.prefs.rev++
            return { message: `Notifications set to ${ body.level }`, sessions: true, host: [ `prefs` ] }
        }

        if( body.kind === `ask` ) {
            const ask = state.asks.find( ( { id } ) => id === body.ask_id ) || ( () => {
                throw failure( 404, `Ask not found` )
            } )()
            if( body.op === `respond` ) Object.assign( ask, { status: `resolved`, response: body.text, delivery: { state: body.deliver === `now` ? `delivered` : `queued`, thread_id: ask.thread_id } } )
            else ask.status = `dismissed`
            const session = state.sessions.find( ( { thread_id } ) => thread_id === ask.thread_id )
            if( session?.needs === `ask` ) session.needs = null
            if( body.op === `respond` ) add_entry( ask.thread_id, `event`, `Answer ${ body.deliver === `now` ? `sent` : `queued for idle` }`, { type: `queue` } )
            return { message: body.op === `respond` ? `Answer ${ body.deliver === `now` ? `sent` : `queued` }` : `Ask dismissed`, sessions: true, host: [ `asks` ], threads: [ ask.thread_id ] }
        }

        if( body.kind === `queue` ) {
            const session = state.sessions.find( ( { thread_id } ) => thread_id === body.thread_id )
            if( session ) {
                apply_queue_op( session.queue, body )
                return { message: `Queue updated`, sessions: true }
            }
            // Dormant thread: the host store, republished on its closed doc and in fleet history
            const doc = state.threads[ body.thread_id ]
            const closed = state.fleet.history.find( ( { thread_id } ) => thread_id === body.thread_id )
            if( !doc?.queue || !closed ) throw failure( 404, `Thread not found` )
            apply_queue_op( doc.queue, body )
            doc.queue.rev += 1
            closed.queue = { ...closed.queue, count: doc.queue.items.length, paused: doc.queue.paused === true, rev: doc.queue.rev }
            return { message: `Queue updated`, host: [ `fleet` ], threads: [ body.thread_id ] }
        }

        // Archived threads: schedule a wake, wake now (optionally with a first message), or drop the archived state
        if( body.kind === `wake` || body.kind === `unarchive` ) {
            const archived = state.fleet.history.find( ( { thread_id } ) => thread_id === body.thread_id )
            if( !archived?.archived ) throw failure( 404, `Thread is not archived` )
            if( body.kind === `unarchive` ) {
                delete archived.archived
                return { message: `Closed ${ archived.name } for good`, host: [ `fleet` ] }
            }
            if( `wake_at` in body && !body.text ) {
                archived.archived = { ...archived.archived, wake_at: body.wake_at }
                return { message: body.wake_at ? `${ archived.name } wakes at ${ body.wake_at }` : `Wake date cleared`, host: [ `fleet` ] }
            }
            delete archived.archived
            const outcome = apply_host( { kind: `resume`, thread_id: body.thread_id } )
            const session = find_session( outcome.ref.babysit_id )
            const dormant = state.threads[ body.thread_id ]?.queue?.items || []
            session.queue.items = [ ...body.text ? [ { id: randomUUID(), text: body.text, trigger: `idle`, busy: `wait`, state: `pending`, source: `web` } ] : [], ...dormant ]
            return { ...outcome, message: `Woke ${ archived.name }` }
        }

        if( body.kind === `artifact` ) {
            const artifact = state.artifacts.find( ( { id } ) => id === body.artifact_id ) || ( () => {
                throw failure( 404, `Artifact not found` )
            } )()
            const ask = state.asks.find( ( { id } ) => id === artifact.ask_id )

            if( body.op === `delete` ) {
                state.artifacts = state.artifacts.filter( other => other !== artifact )
                state.public = state.public.filter( link => link.artifact_id !== artifact.id )
                if( ask?.status === `open` ) ask.status = `dismissed`
                return { message: `Deleted ${ artifact.title }`, host: [ `artifacts`, `asks` ], threads: [ artifact.thread_id ] }
            }

            if( body.op === `submit` ) {
                // Like the host: a resubmit overwrites the answers and tells the agent again
                if( !artifact.ask_id ) throw failure( 409, `This page doesn't take answers` )
                Object.assign( artifact, { answers: `submitted` } )
                if( ask ) Object.assign( ask, { status: `resolved`, response: `Decisions answered`, delivery: { state: `queued`, thread_id: ask.thread_id } } )
                add_entry( artifact.thread_id, `event`, `Answers to "${ artifact.title }" queued for idle`, { type: `queue` } )
                return { message: `Answers submitted`, host: [ `artifacts`, `asks` ], threads: [ artifact.thread_id ] }
            }

            if( body.op === `publicize` ) {
                if( body.version !== artifact.version ) throw failure( 409, `The agent republished it; review the new version first` )
                if( !PUBLIC_EXPIRY_MS[ body.expiry ] ) throw failure( 400, `Unsupported expiry` )
                state.public = state.public.filter( link => link.artifact_id !== artifact.id )
                const { id, thread_id, title, kind, entry, files, bytes, version } = artifact
                const expires = new Date( Date.now() + PUBLIC_EXPIRY_MS[ body.expiry ] ).toISOString()
                state.public.unshift( { public_id: randomBytes( 16 ).toString( `hex` ), artifact_id: id, thread_id, title, kind, entry, files, bytes, version, created_at: new Date().toISOString(), expires_at: expires, ...body.password && { locked: true } } )
                add_entry( thread_id, `event`, `Made "${ title }" public until ${ expires.slice( 0, 10 ) }`, { type: `share` } )
                return { message: `${ title } is public`, ref: { artifact_id: id, public_id: state.public[ 0 ].public_id }, host: [ `artifacts` ], threads: [ thread_id ] }
            }

            throw failure( 400, `Unsupported artifact operation` )
        }

        if( body.kind === `public_link` ) {
            const link = state.public.find( ( { public_id } ) => public_id === body.public_id ) || ( () => {
                throw failure( 404, `Public link not found` )
            } )()
            if( body.op === `protect` ) {
                if( !body.password ) throw failure( 400, `Invalid link password` )
                link.locked = true
                return { message: `Password set`, ref: { public_id: link.public_id }, host: [ `artifacts` ], threads: [ link.thread_id ] }
            }
            state.public = state.public.filter( other => other !== link )
            add_entry( link.thread_id, `event`, `Revoked public link for "${ link.title }"`, { type: `share` } )
            return { message: `Revoked the public link`, host: [ `artifacts` ], threads: [ link.thread_id ] }
        }

        // ── Multi-user: a stand-in for the host's user store and merge-back ──
        if( body.kind === `user_save` ) {
            const { profile: user } = body
            if( !user?.name?.trim() ) throw failure( 400, `A user needs a name` )
            const existing = user.id && fixture.users.find( candidate => candidate.id === user.id )
            if( user.id && !existing ) throw failure( 404, `No such user` )
            const id = existing?.id || `u_${ String( fixture.users.length + 1 ).padStart( 12, `0` ) }`
            const invite = !existing || body.invite
            const saved = { disabled: false, ...existing, ...user, id, ...invite && { invited: true, invite_expires_at: new Date( Date.now() + 7 * 86_400_000 ).toISOString() } }
            fixture.users = existing ? fixture.users.map( candidate => candidate.id === id ? saved : candidate ) : [ ...fixture.users, saved ]
            return { message: existing ? `Saved ${ saved.name }` : `Created ${ saved.name }`, ref: { id, ...invite && { invite_url_path: `/invite#${ FIXTURE_INVITE }` } } }
        }
        if( body.kind === `user_disable` ) {
            const user = fixture.users.find( candidate => candidate.id === body.id ) || ( () => {
                throw failure( 404, `No such user` )
            } )()
            user.disabled = body.disabled
            return { message: `${ body.disabled ? `Disabled` : `Enabled` } ${ user.name }` }
        }
        if( body.kind === `ready` ) {
            const session = live_session( body.babysit_id )
            session.ready_to_merge = body.ready
            return { message: body.ready ? `Marked ready to merge` : `No longer ready to merge`, sessions: true }
        }
        if( body.kind === `merge_branch` ) {
            const session = live_session( body.babysit_id )
            return { message: `Merged`, ref: { branch: `users/${ session.owner }/${ session.name }` } }
        }
        const keep_login = ( agent, name ) => {
            const rows = state.fleet.subscriptions
            if( !rows || rows.some( row => row.agent === agent && row.name === name ) ) return
            rows.push( { agent, name, default: false, paused: false, added_at: new Date().toISOString(), expires_at: agent === `claude` ? iso( Date.now(), -365 * 24 * 60 ) : null, removable: true } )
        }

        if( body.kind === `login_add` ) {
            keep_login( `claude`, body.name )
            return { message: `Added login ${ body.name }`, host: [ `fleet` ] }
        }

        if( body.kind === `subscription` ) {
            const { op, agent, name, names } = body
            const mine = state.fleet.subscriptions.filter( row => row.agent === agent )
            const others = state.fleet.subscriptions.filter( row => row.agent !== agent )
            const known = mine.find( row => row.name === name )
            // Test hook: what the host refuses with
            if( state.refuse_subscription ) throw failure( 400, state.refuse_subscription )
            if( op !== `order` && !known ) throw failure( 400, `Unknown subscription` )
            if( op === `order` ) mine.sort( ( first, second ) => names.indexOf( first.name ) - names.indexOf( second.name ) )
            if( [ `pause`, `unpause` ].includes( op ) ) known.paused = op === `pause`
            state.fleet.subscriptions = [ ...others, ...mine.filter( row => op !== `remove` || row !== known ) ]
            return { message: `Done`, host: [ `fleet` ] }
        }

        if( body.kind === `signin` ) {
            // The person signs in elsewhere: a test sets `signin.done`; the only good pasted code is `good-code`
            if( body.op === `start` ) {
                const needs_code = body.agent !== `codex`
                state.signin = { id: randomUUID(), agent: body.agent, name: body.name, done: false }
                return { message: `Sign in on the page`, ref: { id: state.signin.id, url: `https://example.com/sign-in`, code: needs_code ? null : `ABCD-12345`, needs_code } }
            }
            const { signin } = state
            if( signin?.id !== body.id ) throw failure( 400, `That sign-in is over; start again` )
            if( body.op === `cancel` ) {
                state.signin = null
                return { message: `Cancelled` }
            }
            if( body.op === `code` ) {
                if( body.code !== `good-code` ) return { message: `The code was refused`, ref: { state: `failed`, message: `The code was refused` } }
                signin.done = true
            }
            if( !signin.done ) return { message: `Waiting`, ref: { state: `waiting`, message: null } }
            keep_login( signin.agent, signin.name )
            state.signin = null
            return { message: `Signed in`, ref: { state: `done`, message: `Added ${ signin.name }` }, host: [ `fleet` ] }
        }

        if( body.kind === `prompt` ) {
            if( fixture.me.user?.admin === false ) throw failure( 403, `Only the admin can do that` )
            const prompts = state.prompts.prompts.map( prompt => [ prompt.key, `all` ].includes( body.key ) ? { ...prompt, custom: body.value ?? null } : prompt )
            state.prompts = { ...state.prompts, prompts }
            return { message: body.value === undefined ? `Back to its default` : `Saved`, host: [ `fleet` ] }
        }

        if( body.kind === `setting` ) {
            // Like the host: admin only (the value was checked at ingress), status flips with the save
            if( fixture.me.user?.admin === false ) throw failure( 403, `Only the admin can do that` )
            const setting = state.fleet.settings.find( ( { name } ) => name === body.name )
            if( !setting ) throw failure( 400, `Unknown setting` )
            setting.set = body.value !== undefined
            return { message: setting.set ? `Saved ${ setting.label }; new sessions get it` : `Cleared ${ setting.label }; new sessions fall back to ~/.babysitrc`, host: [ `fleet` ] }
        }

        throw failure( 400, `Unsupported request kind` )
    }

    // ── Artifact serving (a stand-in for web/server/artifacts.js) ───

    const artifact_file = ( id, path ) => ARTIFACT_FILES[ id ]?.[ path ]

    const send_artifact = ( response, status_code, body, path, download ) => {
        response.writeHead( status_code, {
            ...ARTIFACT_HEADERS,
            'Content-Type': path.endsWith( `.html` ) ? `text/html; charset=utf-8` : `text/plain; charset=utf-8`,
            ...download && { 'Content-Disposition': `attachment; filename="${ path.split( `/` ).pop() }"` },
        } )
        response.end( body )
    }

    // /a/<id>/… → 302 to a "viewkey" URL, which serves the file (cookie required throughout)
    const serve_artifact = ( url, authed, request, response ) => {
        const [ , id, rest = `` ] = url.pathname.match( /^\/a\/([0-9a-f]{32})(?:\/(.*))?$/ ) || []
        const artifact = id && fixture.state.artifacts.find( candidate => candidate.id === id )
        if( !authed ) return send_artifact( response, 401, `Log in to Babysit to view this`, `401.txt` )
        if( !artifact ) return send_artifact( response, 404, `Not found`, `404.txt` )
        if( !artifact.serving ) return send_artifact( response, 410, `This thread is closed. Resume it to view.`, `410.txt` )
        // An --ask page as its own tab opens in the app's viewer, as the companion does
        if( artifact.ask_id && [ ``, artifact.entry ].includes( rest ) && request.headers[ `sec-fetch-dest` ] === `document` && !url.searchParams.has( `download` ) ) {
            response.writeHead( 302, { ...ARTIFACT_HEADERS, Location: `/?artifact=${ id }` } )
            return response.end()
        }
        if( !rest.startsWith( `~fixture/` ) ) {
            response.writeHead( 302, { ...ARTIFACT_HEADERS, Location: `/a/${ id }/~fixture/${ rest || artifact.entry.split( `/` ).map( encodeURIComponent ).join( `/` ) }${ url.search }` } )
            return response.end()
        }
        const path = decodeURIComponent( rest.slice( `~fixture/`.length ) )
        const body = artifact_file( id, path )
        if( body === undefined ) return send_artifact( response, 404, `Not found`, `404.txt` )
        return send_artifact( response, 200, body, path, url.searchParams.has( `download` ) )
    }

    // /p/<pid>/ → a static shell around the sandboxed raw copy; /p/<pid>/raw/<path> → the file
    const serve_public = ( url, response ) => {
        const [ , public_id, rest = `` ] = url.pathname.match( /^\/p\/([0-9a-f]{32})(?:\/(.*))?$/ ) || []
        const link = public_id && fixture.state.public.find( candidate => candidate.public_id === public_id && Date.parse( candidate.expires_at ) > Date.now() )
        if( !link ) return text( response, 404, `Not found` )
        if( rest.startsWith( `raw/` ) ) {
            const path = decodeURIComponent( rest.slice( 4 ) )
            const body = artifact_file( link.artifact_id, path )
            if( body === undefined ) return send_artifact( response, 404, `Not found`, `404.txt` )
            return send_artifact( response, 200, body, path, url.searchParams.has( `download` ) )
        }
        const escape = value => value.replace( /[&<>"']/g, character => `&#${ character.charCodeAt( 0 ) };` )
        const raw = `raw/${ link.entry.split( `/` ).map( encodeURIComponent ).join( `/` ) }`
        response.writeHead( 200, { ...security_headers, 'Content-Security-Policy': `default-src 'self'; style-src 'unsafe-inline'; frame-src 'self'`, 'Content-Type': `text/html; charset=utf-8`, 'X-Frame-Options': `SAMEORIGIN` } )
        response.end( `<!doctype html><meta charset="utf-8"><title>${ escape( link.title ) }</title>
<style>body { display: flex; flex-direction: column; font: 14px system-ui, sans-serif; height: 100vh; margin: 0; } header { padding: 0.5rem 1rem; border-bottom: 1px solid #ddd; } iframe { border: 0; flex: 1; }</style>
<header>Shared via Babysit · made by an AI agent · view only · expires ${ escape( link.expires_at.slice( 0, 10 ) ) } · <a href="${ raw }">Open raw</a></header>
${ link.kind === `file` ? `<p style="padding: 1rem"><a download href="${ raw }?download">Download ${ escape( link.entry ) }</a></p>` : `<iframe sandbox="allow-scripts allow-forms allow-popups allow-modals allow-downloads" src="${ raw }"></iframe>` }` )
    }

    // ── Routes ──────────────────────────────────────────────────────

    const read_routes = {
        '/api/status': () => status_doc( fixture.state, fixture.me ),
        // A colleague never gets the admin's Babysit settings (web/server/scope.js)
        '/api/fleet': () => fixture.me.user?.admin === false ? { ...fixture.state.fleet, settings: [] } : fixture.state.fleet,
        '/api/asks': () => ( { asks: fixture.state.asks } ),
        '/api/prefs': () => fixture.state.prefs,
        '/api/results': () => ( { results: fixture.state.results } ),
        '/api/artifacts': () => artifacts_doc( fixture.state ),
        '/api/system': () => fixture.state.system,
        '/api/files': () => ( { files: fixture.state.files } ),
        // What a clip sends stays on the host
        '/api/voice': () => ( { ...fixture.state.voice, clips: fixture.state.voice.clips.map( ( { sends: _sends, ...clip } ) => clip ) } ),
        '/api/launch-queue': () => ( { entries: judge_queue() } ),
        '/api/usage-stats': () => fixture.state.usage_stats,
        '/api/recent-threads': () => fixture.state.recent_threads,
        '/api/disk-map': () => fixture.state.disk_map,
        '/api/prompts': () => fixture.state.prompts,
        '/api/sessions': () => overview_doc( fixture.state, fixture.me ),
    }

    const handle_get = ( pathname, response, request ) => {
        const recording = pathname.match( /^\/api\/voice\/(v[0-9a-f]{16})$/ )
        if( recording ) {
            const bytes = recordings.get( recording[ 1 ] )
            if( !bytes ) return json( response, 404, { error: `This recording is deleted` } )
            const range = parse_range( request.headers.range, bytes.length )
            const { start, end } = range || { start: 0, end: bytes.length - 1 }
            response.writeHead( range ? 206 : 200, { 'Accept-Ranges': `bytes`, 'Content-Type': `audio/webm`, 'Content-Length': end - start + 1, ...range && { 'Content-Range': `bytes ${ start }-${ end }/${ bytes.length }` } } )
            return response.end( bytes.subarray( start, end + 1 ) )
        }
        const image = images.get( pathname.match( /^\/api\/images\/([0-9a-f]{12})$/ )?.[ 1 ] )
        if( image ) {
            response.writeHead( 200, { 'Content-Type': image.mime, 'Content-Length': image.bytes.length } )
            return response.end( image.bytes )
        }
        if( pathname === `/api/system` && !fixture.state.system ) return json( response, 404, { error: `Not published yet` } )
        if( pathname === `/api/usage-stats` && !fixture.state.usage_stats ) return json( response, 404, { error: `Not published yet` } )
        if( pathname === `/api/prompts` && fixture.me.user?.admin === false ) return json( response, 404, { error: `Not published yet` } )
        if( pathname === `/api/disk-map` && ( !fixture.state.disk_map || fixture.me.user?.admin === false ) ) return json( response, 404, { error: `Not published yet` } )
        if( read_routes[ pathname ] ) return json( response, 200, read_routes[ pathname ]() )

        const session_match = pathname.match( /^\/api\/sessions\/([A-Za-z0-9-]+)$/ )
        // Recent monitor requests with their verdicts, like the real bridge's pending_for
        if( session_match ) return json( response, 200, { session: live_session( session_match[ 1 ] ), pending: [ ...fixture.verdicts.values() ].filter( entry => entry.session_id === session_match[ 1 ] ).map( ( { session_id, ...entry } ) => entry ) } )

        const thread_match = pathname.match( /^\/api\/threads\/([A-Za-z0-9-]+)$/ )
        if( thread_match ) {
            const thread = fixture.state.threads[ thread_match[ 1 ] ]
            if( !thread ) throw failure( 404, `Thread not found` )
            return json( response, 200, thread )
        }

        throw failure( 404, `Not found` )
    }

    const handle_stream = ( request, response ) => {
        if( !fixture.sse_enabled ) return json( response, 503, { error: `Streaming disabled` } )

        response.writeHead( 200, { 'Content-Type': `text/event-stream`, 'Cache-Control': `no-cache, no-transform`, Connection: `keep-alive`, 'X-Accel-Buffering': `no` } )
        response.write( `retry: 3000\n\n` )
        send_event( response, `snapshot`, { ...overview_doc( fixture.state, fixture.me ), host: host_markers(), threads: thread_markers(), generated_at: new Date().toISOString() } )
        streams.add( response )

        const heartbeat = setInterval( () => response.write( `: heartbeat\n\n` ), HEARTBEAT_MS )
        request.on( `close`, () => {
            clearInterval( heartbeat )
            streams.delete( response )
        } )
    }

    const handle_post = async ( pathname, request, response ) => {
        const { state } = fixture

        if( pathname === `/api/uploads` ) {
            const raw = await read_raw( request )
            const content_type = request.headers[ `content-type` ] || ``
            fixture.requests.push( { method: `POST`, path: pathname, body: { bytes: raw.length, content_type }, at: new Date().toISOString() } )
            if( raw.length > state.prefs.files.max_mb * 1024 ** 2 ) throw failure( 413, `File is larger than ${ state.prefs.files.max_mb } MB` )
            const id = randomUUID()
            uploads.set( id, raw )
            return json( response, 201, { id, bytes: raw.length, type: `application/octet-stream` } )
        }

        // Drained first: a discard has no body
        const raw_json = await read_raw( request )
        if( /^\/api\/uploads\/[0-9a-f-]{36}\/discard$/.test( pathname ) ) {
            fixture.requests.push( { method: `POST`, path: pathname, at: new Date().toISOString() } )
            return json( response, 200, {} )
        }

        const body = parse_json( raw_json )
        fixture.requests.push( { method: `POST`, path: pathname, body, at: new Date().toISOString() } )
        const request_id = body.request_id || randomUUID()
        const accepted = () => json( response, 202, { request_id, status: `pending` } )

        if( pathname === `/api/host` ) {
            if( host_receipts.has( request_id ) ) return json( response, 202, host_receipts.get( request_id ) )
            const required = HOST_REQUIRED[ body.kind ]
            if( !required ) throw failure( 400, `Unsupported request kind` )
            const missing = required.find( key => body[ key ] === undefined )
            if( missing ) throw failure( 400, `Missing ${ missing }` )

            // A setting is checked up front with the real validator (400), as the web server does
            if( body.kind === `setting` ) {
                try {
                    const { name, value } = body
                    validate_host_request( { protocol: PROTOCOL, request_id: randomUUID(), kind: `setting`, name, ...value !== undefined && { value } } )
                } catch ( error ) {
                    throw failure( 400, error.message )
                }
            }

            // Only for the web server, which checks it against the login
            const { signed_in_as: _, ...host_body } = body
            // Queue requests too: a wrong shape here is a wrong shape on the host
            if( host_body.files || [ `queue_launch`, `queued_launch`, `pulls`, `repo_sync`, `voice`, `voice_clip`, `logo`, `prompt` ].includes( body.kind ) ) {
                try {
                    validate_host_request( { ...host_body, request_id } )
                } catch ( error ) {
                    throw failure( 400, error.message )
                }
            }

            // Prefs patches are refused up front with a 400, as the real web server does
            if( body.kind === `prefs` ) {
                try {
                    validate_prefs_patch( body.patch )
                } catch ( error ) {
                    throw failure( 400, error.message )
                }
            }

            const receipt = { request_id, status: `pending` }
            host_receipts.set( request_id, receipt )
            state.results.unshift( { request_id, kind: body.kind, state: `claimed`, message: `Working…`, ref: null, claimed_at: new Date().toISOString(), finished_at: null, watched: true } )
            changed( { host: [ `results` ] } )

            // The dispatcher claims, applies, then publishes a receipt
            later( () => {
                const result = state.results.find( entry => entry.request_id === request_id )
                try {
                    const outcome = apply_host( body )
                    delete result.watched
                    Object.assign( result, { state: `done`, message: outcome.message, ref: outcome.ref || null, finished_at: new Date().toISOString() } )
                    changed( { sessions: outcome.sessions, host: [ ...new Set( [ ...outcome.host || [], `results` ] ) ], threads: outcome.threads || [] } )
                } catch ( error ) {
                    delete result.watched
                    Object.assign( result, { state: `failed`, message: error.message, finished_at: new Date().toISOString() } )
                    changed( { host: [ `results` ] } )
                }
                state.results = state.results.slice( 0, 50 )
            }, fixture.host_delay_ms )

            return json( response, 202, receipt )
        }

        const session_match = pathname.match( /^\/api\/sessions\/([A-Za-z0-9-]+)\/(messages|queue|keys|actions|report)$/ )
        if( !session_match ) throw failure( 404, `Not found` )

        const [ , session_id, verb ] = session_match
        // The monitor accepts everything it applies; the detail lists the verdict
        const ok = () => {
            fixture.verdicts.set( request_id, { session_id, request_id, status: `accepted`, message: `Done` } )
            return accepted()
        }
        const session = live_session( session_id )
        const capable = kind => session.capabilities?.includes( kind )

        if( verb === `messages` ) {
            if( typeof body.text !== `string` || !body.text.trim() ) throw failure( 400, `Message cannot be empty` )
            if( body.attachments?.length && !capable( `attachments` ) ) throw failure( 409, `Restart session to enable` )
            add_entry( session.thread_id, `user`, name_files( body.text, body.attachments || [] ), body.attachments?.length ? { attachments: body.attachments } : undefined )
            Object.assign( session, { activity: `running`, unread: false, needs: null, ready: false, last_activity_at: new Date().toISOString() } )
            changed( { sessions: true, threads: [ session.thread_id ] } )
            return ok()
        }

        if( verb === `queue` ) {
            if( !capable( `queue` ) ) throw failure( 409, `Restart session to enable` )
            apply_queue_op( session.queue, body )
            if( session.needs === `dry` && session.queue.items.length ) session.needs = null
            changed( { sessions: true } )
            return ok()
        }

        // Status report: a side chat the monitor answers off its tick, never typed into the pane
        if( verb === `report` ) {
            if( !capable( `report` ) ) throw failure( 409, `Restart session to enable` )
            if( body.question !== undefined && ( typeof body.question !== `string` || !body.question.trim() || body.question.length > 2_000 ) ) throw failure( 400, `Invalid question` )
            const context_ok = body.context === undefined || Array.isArray( body.context ) && body.context.length <= 8
                && body.context.every( entry => [ `user`, `assistant` ].includes( entry?.role ) && typeof entry.text === `string` && entry.text.length <= 8_000 )
            if( !context_ok ) throw failure( 400, `Invalid context` )
            session.report = { request_id, status: `pending`, model: report_model( session.agent ), ms: 0, at: new Date().toISOString() }
            // Prompt-aware monitors publish the instructions they read when the report started
            const prompt = capable( `report_prompt` ) ? { prompt: fixture.state.prefs.report_prompt?.trim() || DEFAULT_REPORT_PROMPT } : {}
            changed( { sessions: true } )
            later( () => {
                if( session.report?.request_id !== request_id ) return
                session.report = { ...report_result( session, { request_id, question: body.question } ), ...prompt }
                changed( { sessions: true } )
            }, REPORT_DELAY_MS )
            return accepted()
        }

        if( verb === `keys` ) {
            if( !capable( `keys` ) ) throw failure( 409, `Restart session to enable` )
            if( !Array.isArray( body.keys ) || !body.keys.length ) throw failure( 400, `Invalid keys` )
            if( body.keys.some( key => key.length === 1 || ![ `esc`, `enter`, `up`, `down`, `tab`, `ctrl_c` ].includes( key ) ) && !capable( `typing` ) ) throw failure( 409, `Restart session to enable typing` )
            console.log( `keys → ${ session.session_id }: ${ JSON.stringify( body.keys ) }` )

            // Walk the AskUserQuestion panes like Claude would, a monitor tick later
            // Like the monitor: an answer meant for another dialog is refused
            const stale = body.expect && session.question && session.question.fingerprint !== body.expect
            if( session.question_step !== undefined && session.question && !stale ) setTimeout( () => {
                // 0 single → 1 multi → 2 toggled (digits) → 3 review (`right`) → answered
                const step = session.question_step
                const next = body.keys.includes( `esc` ) || step === 3 ? null
                    : step === 0 ? 1
                        : body.keys.includes( `right` ) ? 3 : 2
                if( next === null ) Object.assign( session, { question: null, needs: null, blocked: null, activity: `running`, raw_screen: RAW_SCREEN } )
                else Object.assign( session, { question_step: next, question: parse_question( QUESTION_PANES[ next ] ), raw_screen: QUESTION_PANES[ next ] } )
                session.revision += 1
                changed( { sessions: true } )
            }, 900 )
            return ok()
        }

        // actions
        if( !session.actions.includes( body.action ) ) throw failure( 409, `This session runs an older babysit. Restart it on the host for web actions.` )
        if( body.action === `read` ) Object.assign( session, { unread: false, ...session.needs === `done` && { needs: null } } )
        if( body.action === `shelve` ) session.parked = true
        if( body.action === `freeze` ) session.status = `frozen`
        if( body.action === `unfreeze` ) session.status = null
        if( body.action.endsWith( `restart` ) ) Object.assign( session, { activity: `running`, status: null, needs: null } )
        // A refresh answers after a model-ish pause with a rewritten "where we're at";
        // like the monitor, it publishes only the outcome
        if( body.action === `summarize` ) {
            setTimeout( () => {
                const now = `Refreshed at ${ new Date().toLocaleTimeString() }: ${ ( session.where?.now || session.summary || `` ).replace( /^Refreshed at [^:]+: /, `` ) }`
                Object.assign( session, { summary: now, where: { ...session.where, now, at: new Date().toISOString() } } )
                session.results = [ ...session.results, { request_id, status: `accepted`, message: `Summary refreshed`, completed_at: new Date().toISOString() } ].slice( -20 )
                changed( { sessions: true } )
            }, 1_500 )
            return ok()
        }
        session.results = [ ...session.results, { request_id, status: `accepted`, message: `Done`, completed_at: new Date().toISOString() } ].slice( -20 )
        changed( { sessions: true } )
        return ok()
    }

    // ── Server ──────────────────────────────────────────────────────

    const server = createServer( async ( request, response ) => {
        try {
            const { pathname } = new URL( request.url, `http://localhost` )
            const authed = /(?:^|;\s*)fixture=1(?:;|$)/.test( request.headers.cookie || `` )

            // Test hooks: no auth on purpose
            if( pathname === `/__fixture/requests` ) return json( response, 200, { requests: fixture.requests } )
            if( pathname === `/__fixture/reset` && request.method === `POST` ) {
                reset()
                return json( response, 200, { ok: true } )
            }
            if( pathname === `/healthz` ) return text( response, 200, `ok\n` )
            // Test hook: fresh activity on one session (reorder checks)
            if( pathname === `/__fixture/touch` && request.method === `POST` ) {
                const session = find_session( new URL( request.url, `http://localhost` ).searchParams.get( `session` ) )
                if( !session ) return json( response, 404, { error: `No such session` } )
                session.last_activity_at = new Date().toISOString()
                changed( { sessions: true } )
                return json( response, 200, { ok: true } )
            }

            // Artifacts: handled before the app, with their own sandbox headers
            if( pathname.startsWith( `/a/` ) ) return serve_artifact( new URL( request.url, `http://localhost` ), authed, request, response )
            if( pathname.startsWith( `/p/` ) ) return serve_public( new URL( request.url, `http://localhost` ), response )

            if( pathname.startsWith( `/api/` ) ) {
                if( pathname === `/api/login` && request.method === `POST` ) {
                    const { token } = parse_json( await read_raw( request ) )
                    if( !token || token === `wrong` ) return json( response, 401, { error: `Invalid access key` } )
                    // Like /api/me (the real server answers `{ role, user }` on login too)
                    return json( response, 200, fixture.me, { 'Set-Cookie': `fixture=1; Path=/; HttpOnly; SameSite=Strict` } )
                }
                // A colleague's first visit: the browser made the token; the real server hashes both and asks the host
                if( pathname === `/api/invite` && request.method === `POST` ) {
                    const body = parse_json( await read_raw( request ) )
                    fixture.requests.push( { method: `POST`, path: pathname, body, at: new Date().toISOString() } )
                    if( body.invite !== FIXTURE_INVITE ) return json( response, 401, { error: `This invite was already used or is unknown` } )
                    if( typeof body.token !== `string` || body.token.length < 16 ) return json( response, 400, { error: `Invalid token` } )
                    if( typeof body.token !== `string` || body.token.length > 256 ) return json( response, 400, { error: `Invalid token` } )
                    return json( response, 200, fixture.me, { 'Set-Cookie': `fixture=1; Path=/; HttpOnly; SameSite=Strict` } )
                }
                if( !authed ) return json( response, 401, { error: `Authentication required` } )
                if( pathname === `/api/logout` && request.method === `POST` ) return json( response, 200, { ok: true }, { 'Set-Cookie': `fixture=; Path=/; Max-Age=0` } )
                if( pathname === `/api/me` ) return json( response, 200, fixture.me )
                if( pathname === `/api/users` ) return fixture.me.user?.admin === false ? json( response, 403, { error: `Admin only` } ) : json( response, 200, { users: fixture.users } )
                if( pathname === `/api/stream` ) return handle_stream( request, response )
                const own = fixture.state.own_logos?.[ pathname.match( /^\/api\/logos\/([a-f0-9]{12})$/ )?.[ 1 ] ]
                if( own ) return response.writeHead( 200, { 'Content-Type': `image/png` } ).end( own )
                const logo = Object.values( LOGOS ).find( ( { id } ) => pathname === `/api/logos/${ id }` )
                if( logo ) return response.writeHead( 200, { 'Content-Type': `image/svg+xml`, 'Cache-Control': `private, max-age=31536000, immutable` } ).end( logo.svg )
                if( request.method === `GET` ) return handle_get( pathname, response, request )
                if( request.method === `POST` ) return await handle_post( pathname, request, response )
                return json( response, 405, { error: `Method not allowed` } )
            }

            if( static_dir && [ `GET`, `HEAD` ].includes( request.method ) ) return serve_static( static_dir, pathname, response )
            return text( response, 404, `Not found` )
        } catch ( error ) {
            const status_code = error.status_code || 500
            if( status_code === 500 ) console.error( error )
            if( !response.headersSent ) json( response, status_code, { error: error.message } )
        }
    } )

    function reset() {

        // Prefs rev never goes backwards on a real host: a client's optimistic patch
        // predicts the rev that will carry it, so a rewound rev would keep it "fresh".
        // The margin covers saves the last step left stacked in the fake dispatcher
        const prefs_rev = fixture.state.prefs.rev
        fixture.state = seed_state( { no_roots } )
        fixture.state.prefs.rev = prefs_rev + 100
        // The last step's fake dispatcher work (host ops, reports) belongs to the old state
        timers.forEach( clearTimeout )
        timers.clear()

        fixture.requests.length = 0
        host_receipts.clear()
        fixture.verdicts.clear()
        fixture.host_delay_ms = HOST_DELAY_MS
        markers.sessions.clear()
        changed( { sessions: true, host: [ `fleet`, `asks`, `prefs`, `results`, `artifacts`, `system`, `files` ] } )
    }

    const set_sse = enabled => {
        fixture.sse_enabled = enabled
        if( enabled ) return
        streams.forEach( response => response.end() )
        streams.clear()
    }

    const close = () => new Promise( resolve_close => {
        timers.forEach( clearTimeout )
        streams.forEach( response => response.end() )
        streams.clear()
        server.closeAllConnections?.()
        server.close( () => resolve_close() )
    } )

    await new Promise( resolve_listen => server.listen( port, `127.0.0.1`, resolve_listen ) )
    const origin = `http://127.0.0.1:${ server.address().port }`

    /**
     * Put a captured pane on a session as its question (tests: preview, OpenCode, editing).
     * The step walk stops: the card stays until the next pane is shown.
     * @param {string} session_id
     * @param {string} screen - ANSI-free pane, already through the agent's screen.view
     * @param {string} [agent=`claude`] - Whose pane: OpenCode's own shapes need `opencode`
     */
    const show_question = ( session_id, screen, agent = `claude` ) => {
        const session = fixture.state.sessions.find( item => item.session_id === session_id )
        Object.assign( session, { question_step: undefined, question: parse_question( screen, agent ), raw_screen: screen, needs: `question`, blocked: `dialog` } )
        changed( { sessions: true } )
    }

    // Test hook: a thread's entries moved (pushed by a test), as the host would announce it
    const touch_thread = thread_id => changed( { threads: [ thread_id ] } )

    // Test hook: an older (or newer) dispatcher's fleet facts, e.g. fewer host_features
    const set_fleet = patch => {
        Object.assign( fixture.state.fleet, patch )
        changed( { host: [ `fleet` ] } )
    }
    // Test hook: another device edited prefs (patch merges, rev bumps, SSE tells the page)
    const remote_prefs = patch => {
        Object.assign( fixture.state.prefs, patch, { rev: fixture.state.prefs.rev + 1 } )
        changed( { sessions: true, host: [ `prefs` ] } )
    }

    // Test hook: update whole-host system metrics (null hides the indicator, like an older host)
    const set_system = next => {
        fixture.state.system = next === null ? null : { ...fixture.state.system, ...next, sampled_at: new Date().toISOString() }
        changed( { host: [ `system` ] } )
    }

    // Test hook: slow the fake dispatcher down (reset restores the default)
    const set_host_delay = ms => {
        fixture.host_delay_ms = ms
    }

    // Test hooks (multi-user): who /api/me says is signed in, the colleagues /api/users lists,
    // and sessions edited in place (an owner, a clone) announced as the monitors would
    const set_me = me => {
        fixture.me = me
    }
    const set_users = users => {
        fixture.users = users
    }
    const touch_sessions = () => changed( { sessions: true } )

    // Test hook: a session ended elsewhere (terminal, the agent itself). `closed: false` is the
    // moment between a restart's close and its next launch
    const end_session = ( thread_id, { closed = true } = {} ) => {
        const session = fixture.state.sessions.find( item => item.thread_id === thread_id )
        retire( session, closed ? `Closed` : `Restarting` )
        fixture.state.fleet.history[ 0 ].closed = closed
        changed( { sessions: true, host: [ `fleet` ], threads: [ thread_id ] } )
        return session
    }

    // Test hook: a recording edited in place, announced as the host would
    const touch_voice = () => changed( { host: [ `voice` ] } )

    return {
        server, origin, reset, set_sse, close, show_question, touch_thread, remote_prefs, set_host_delay, set_fleet, set_system, set_me, set_users, touch_sessions, touch_voice, end_session,
        get state() {
            return fixture.state
        },
        get users() {
            return fixture.users
        },
        requests: fixture.requests,
    }

}

// ── CLI ─────────────────────────────────────────────────────────────

if( process.argv[ 1 ] && import.meta.url === pathToFileURL( process.argv[ 1 ] ).href ) {
    const dist = resolve( dirname( fileURLToPath( import.meta.url ) ), `../dist` )
    const fixture = await start_fixture_server( {
        port: Number( process.env.BABYSIT_FIXTURE_PORT ) || 4318,
        static_dir: existsSync( dist ) ? dist : null,
        no_roots: process.argv.includes( `--no-roots` ) || process.env.BABYSIT_FIXTURE_NO_ROOTS === `1`,
    } )
    console.log( `Babysit fixture server on ${ fixture.origin } (any access key works, except "wrong")${ existsSync( dist ) ? `` : ` — no web/dist, API only` }` )
}
