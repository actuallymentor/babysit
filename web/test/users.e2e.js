/**
 * Multi-user end-to-end against the dev fixture server: a colleague's invite
 * (key made in the browser, shown once, then sent), the colleague's New thread
 * sheet (only granted options), merge-back, and the admin console (create a
 * colleague with every grant, invite link, disable, owner pills, All users).
 * Run: `npm run build --prefix web && node web/test/users.e2e.js`
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import puppeteer from 'puppeteer-core'
import { FIXTURE_INVITE, start_fixture_server } from '../dev/fixture-server.js'

const chrome_path = process.env.CHROME_PATH || [ `/usr/bin/google-chrome`, `/usr/bin/chromium` ].find( existsSync )
if( !chrome_path ) throw new Error( `Set CHROME_PATH to run the browser test` )

const fixture = await start_fixture_server( { static_dir: resolve( import.meta.dirname, `../dist` ) } )
const browser = await puppeteer.launch( { executablePath: chrome_path, headless: true, args: [ `--no-sandbox` ] } )
const errors = []

const ADMIN = { role: `write`, user: { id: `admin`, name: `Admin`, admin: true, grants: null } }
const ADA_ID = `u_0123456789ab`
const ADA = { role: `write`, user: { id: ADA_ID, name: `Ada`, admin: false, grants: {
    folders: [ `/home/me/babysit` ], devices: [ `adb` ], ports: false, env: false, rc_names: [ `GITHUB_USER`, `GH_TOKEN` ],
    mounts: [ { name: `nas`, writable: false } ], logins: [ `work` ], session_cap: 2,
} } }
const ADA_USER = { id: ADA_ID, name: `Ada`, disabled: false, invited: false, invite_expires_at: null, git_name: `Ada L`, git_email: `ada@example.com`, grants: ADA.user.grants }

// ── Helpers ─────────────────────────────────────────────────────────

const wait = ms => new Promise( done => setTimeout( done, ms ) )

const posted = async ( match, timeout = 5_000 ) => {
    const deadline = Date.now() + timeout
    while( Date.now() < deadline ) {
        const found = fixture.requests.find( request => request.method === `POST` && match( request ) )
        if( found ) return found
        await wait( 50 )
    }
    throw new Error( `No matching POST; saw ${ fixture.requests.map( request => `${ request.path } ${ JSON.stringify( request.body ) }` ).join( `\n` ) }` )
}

const click_text = async ( page, selector, text ) => {
    const handle = await page.waitForFunction( ( css, wanted ) => [ ...document.querySelectorAll( css ) ].find( element => element.textContent.trim().includes( wanted ) && !element.disabled ), {}, selector, text )
    await handle.click()
}

const texts = ( page, selector ) => page.$$eval( selector, nodes => nodes.map( node => node.textContent.trim() ) )

// Signed in as `me` (the fixture's /api/me), at `path`
// `fresh`: its own browser context, so no earlier step's cached snapshot (the
// fixture rewinds revisions on reset; a stale cache can outrank the new state)
const open_as = async ( me, path = `/`, { fresh = false } = {} ) => {
    fixture.set_me( me )
    const page = fresh ? await ( await browser.createBrowserContext() ).newPage() : await browser.newPage()
    page.on( `pageerror`, error => errors.push( error.message ) )
    await page.setViewport( { width: 1280, height: 900 } )
    await page.goto( fixture.origin, { waitUntil: `networkidle2` } )
    if( await page.$( `input[name="access-key"]` ) ) {
        await page.type( `input[name="access-key"]`, `fixture` )
        await page.click( `button[type="submit"]` )
    }
    await page.waitForSelector( `[aria-label="Settings"]` )
    if( path !== `/` ) await page.evaluate( target => {
        window.history.pushState( {}, ``, target )
        window.dispatchEvent( new PopStateEvent( `popstate` ) )
    }, path )
    return page
}

const step = async ( name, run ) => {
    if( process.env.ONLY && !new RegExp( process.env.ONLY ).test( name ) ) return
    fixture.reset()
    fixture.set_users( [] )
    const started = Date.now()
    await run()
    console.log( `✓ ${ name } (${ Date.now() - started } ms)` )
}

// ── Cases ───────────────────────────────────────────────────────────

try {

    await step( `invite: the browser makes the key, shows it once, sends it after "I saved it"`, async () => {
        fixture.set_me( ADA )
        const context = await browser.createBrowserContext()
        const page = await context.newPage()
        page.on( `pageerror`, error => errors.push( error.message ) )
        await page.goto( `${ fixture.origin }/invite#${ FIXTURE_INVITE }`, { waitUntil: `networkidle2` } )

        // The invite leaves the address bar at once
        await page.waitForSelector( `input[aria-label="Your Babysit key"]` )
        assert.equal( await page.evaluate( () => window.location.hash ), `` )

        const first_token = await page.$eval( `input[aria-label="Your Babysit key"]`, input => input.value )

        // A refresh before sending keeps the link working (this tab holds it until accepted),
        // and the same key: the host may already have bound the invite to it
        await page.reload( { waitUntil: `networkidle2` } )
        await page.waitForSelector( `input[aria-label="Your Babysit key"]` )
        assert.equal( await page.evaluate( () => window.location.hash ), `` )
        const token = await page.$eval( `input[aria-label="Your Babysit key"]`, input => input.value )
        assert.match( token, /^[A-Za-z0-9_-]{43}$/ )
        assert.equal( token, first_token, `a refresh keeps the key` )
        const body = await page.$eval( `main`, node => node.textContent )
        assert.ok( body.includes( `Save this in your password manager. It's your key to Babysit; it won't be shown again.` ), body )

        // Nothing goes out until the person says they saved it
        assert.equal( await page.$eval( `button[type="submit"]`, button => button.disabled ), true )
        await click_text( page, `label`, `I saved it` )
        await page.click( `button[type="submit"]` )
        const sent = await posted( request => request.path === `/api/invite` )
        assert.deepEqual( sent.body, { invite: FIXTURE_INVITE, token } )
        await page.waitForSelector( `[aria-label="Settings"]` )
        assert.equal( await page.evaluate( () => sessionStorage.getItem( `babysit-invite` ) ), null, `forgotten once accepted` )
        assert.equal( await page.evaluate( () => sessionStorage.getItem( `babysit-invite-key` ) ), null, `its key too` )

        // Signed in, as Ada, on the board
        await page.waitForSelector( `[aria-label="Settings"]` )
        assert.equal( await page.evaluate( () => window.location.pathname ), `/` )
        assert.equal( await page.$eval( `[data-who]`, node => node.textContent ), `Ada` )

        // The link a second time (no hash left): a clear dead end, no key
        await page.goto( `${ fixture.origin }/invite`, { waitUntil: `networkidle2` } )
        await page.waitForSelector( `[role="alert"]` )
        assert.equal( await page.$( `input[aria-label="Your Babysit key"]` ), null )
        await context.close()
    } )

    await step( `colleague: New thread offers only granted folders, devices, mounts and env; no Docker, host, transcripts, ports or new project`, async () => {
        const page = await open_as( ADA )
        await page.keyboard.press( `c` )
        await page.waitForSelector( `dialog [role="option"]` )
        const repos = await texts( page, `dialog [role="option"] span` )
        assert.deepEqual( repos, [ `babysit` ] )
        assert.ok( !( await texts( page, `dialog [role="listbox"] li` ) ).some( text => text.includes( `Create new project` ) ), `no new project` )
        await page.keyboard.press( `Enter` )
        await page.waitForSelector( `dialog [aria-label="Repo: babysit, change"]` )

        const switches = await texts( page, `dialog [aria-label="Switches"] > button, dialog [aria-label="Switches"] > div > button` )
        assert.ok( !switches.some( text => /Docker|Clone/.test( text ) ), `no Docker or Clone: ${ switches }` )
        assert.ok( switches.some( text => /Devices/.test( text ) ), `Devices offered: ${ switches }` )
        // Only the granted mount, marked read-only; the other host mount is gone
        assert.ok( switches.includes( `nasread-only` ), `nas read-only: ${ switches }` )
        assert.ok( !switches.some( text => text.startsWith( `media` ) ), `media hidden: ${ switches }` )

        // Devices lists only the granted kind
        await click_text( page, `dialog [aria-label="Switches"] button`, `Devices` )
        assert.deepEqual( await texts( page, `dialog [aria-label="Devices"] [role="menuitemcheckbox"]` ), [ `All devices`, `Android` ] )
        await page.keyboard.press( `Escape` )

        await click_text( page, `dialog button[aria-controls="launch-advanced"]`, `Advanced` )
        await page.waitForSelector( `#launch-advanced` )
        const advanced = await page.$eval( `#launch-advanced`, node => node.textContent )
        assert.ok( !/Host runtime|Read transcripts|Ports/.test( advanced ), `no admin-only options: ${ advanced }` )
        // Only the GitHub group, holding only GITHUB_USER: GH_TOKEN is named in her rc grant, but she lacks host env
        const env = await page.$$eval( `#launch-advanced [aria-labelledby="env-label"] button`, buttons => buttons.map( button => [ button.textContent.trim(), button.title ] ) )
        assert.deepEqual( env, [ [ `GitHub`, `GITHUB_USER` ] ] )
        // Accounts: only the granted login (the host also has personal, and a Codex one)
        const accounts = await texts( page, `#launch-advanced [aria-labelledby="account-label"] [role="radio"] > span` )
        assert.deepEqual( accounts, [ `work` ] )

        // Launch: nothing admin-only goes out on
        await page.type( `#first-message`, `Hello` )
        await click_text( page, `dialog button[type="submit"]`, `Launch` )
        const launch = await posted( request => request.body?.kind === `launch` )
        assert.equal( launch.body.repo_key, `babysit` )
        assert.equal( launch.body.docker, false )
        assert.equal( launch.body.host, false )
        assert.equal( `read_transcripts` in launch.body, false )
        await page.close()
    } )

    await step( `colleague: Logins explains GitHub, no admin console; ready to merge on their clone`, async () => {
        const session = fixture.state.sessions.find( item => item.session_id === `bs-ask` ) || fixture.state.sessions[ 0 ]
        Object.assign( session, { owner: ADA_ID, modifiers: [ ...session.modifiers, `clone` ] } )
        fixture.touch_sessions()
        const page = await open_as( ADA, `/t/${ session.thread_id }` )

        // Header toggle hands the clone over
        await page.waitForSelector( `button[aria-label="Ready to merge"]` )
        await page.click( `button[aria-label="Ready to merge"]` )
        const ready = await posted( request => request.body?.kind === `ready` )
        assert.deepEqual( [ ready.body.babysit_id, ready.body.ready ], [ session.babysit_id, true ] )
        await page.waitForSelector( `[data-merge-ready]` )

        await page.click( `[aria-label="Settings"]` )
        assert.ok( !( await texts( page, `dialog#settings nav button` ) ).includes( `Babysit` ), `Babysit settings are admin only` )
        await click_text( page, `dialog#settings nav button`, `Logins` )
        const pane = await page.$eval( `dialog#settings [role="region"]`, node => node.textContent )
        assert.ok( pane.includes( `Babysit gives you no GitHub credentials. You can push only if the repo's own local .env files hold a GitHub token.` ), pane )
        assert.ok( !pane.includes( `For the host` ), `colleagues add only their own` )
        await page.type( `dialog#settings input[placeholder="work"]`, `mine` )
        await page.type( `dialog#settings input[type="password"]`, `sk-ant-oat01-fixture` )

        // Offline: an error, and the token never enters the outbox (localStorage)
        await page.setOfflineMode( true )
        await click_text( page, `dialog#settings button[type="submit"]`, `Add login` )
        await page.waitForFunction( () => document.body.textContent.includes( `Add login mine:` ) )
        assert.ok( !( await page.evaluate( () => JSON.stringify( { ...localStorage } ) ) ).includes( `sk-ant-oat01-fixture` ), `token kept nowhere` )
        assert.equal( await page.$eval( `dialog#settings input[type="password"]`, input => input.value ), `sk-ant-oat01-fixture`, `kept in the field for a retry` )
        await page.setOfflineMode( false )

        await click_text( page, `dialog#settings button[type="submit"]`, `Add login` )
        const login = await posted( request => request.body?.kind === `login_add` )
        assert.deepEqual( [ login.body.name, login.body.token, login.body.host ], [ `mine`, `sk-ant-oat01-fixture`, undefined ] )

        await click_text( page, `dialog#settings nav button`, `Account` )
        assert.ok( !( await page.$eval( `dialog#settings [role="region"]`, node => node.textContent ) ).includes( `Users` ), `no admin console link` )
        await page.close()
    } )

    await step( `admin console: create a colleague with every grant, get the invite link, disable`, async () => {
        const page = await open_as( ADMIN, `/admin` )
        await page.waitForSelector( `h1` )
        await click_text( page, `button`, `New colleague` )
        await page.waitForSelector( `dialog #user-name` )
        await page.type( `dialog #user-name`, `Grace` )
        await page.type( `dialog #user-git-name`, `Grace H` )
        await page.type( `dialog #user-git-email`, `grace@example.com` )
        await click_text( page, `dialog [aria-labelledby="grant-folders"] button`, `babysit` )
        await click_text( page, `dialog [aria-labelledby="grant-devices"] button`, `Android` )
        await click_text( page, `dialog label`, `Ports` )
        await click_text( page, `dialog label`, `Host env` )
        await click_text( page, `dialog [aria-labelledby="grant-rc"] button`, `GH_TOKEN` )
        await page.type( `dialog input[aria-label="Add a variable name"]`, `NPM_TOKEN` )
        await page.keyboard.press( `Enter` )
        await click_text( page, `dialog [aria-labelledby="grant-mounts"] button`, `nas` )
        await click_text( page, `dialog [aria-labelledby="grant-mounts"] button`, `Writable` )
        // Claude accounts and agent logins, apart: default never stands for Codex
        assert.deepEqual( await texts( page, `dialog [aria-labelledby="grant-logins"] button` ), [ `default`, `work`, `personal` ] )
        assert.deepEqual( await texts( page, `dialog [aria-labelledby="grant-agent-logins"] button` ), [ `Codex`, `OpenCode`, `Antigravity` ] )
        await click_text( page, `dialog [aria-labelledby="grant-logins"] button`, `work` )
        await click_text( page, `dialog [aria-labelledby="grant-agent-logins"] button`, `Codex` )
        await page.$eval( `dialog #user-cap`, input => input.select() )
        await page.type( `dialog #user-cap`, `3` )
        await click_text( page, `dialog button[type="submit"]`, `Create` )

        const save = await posted( request => request.body?.kind === `user_save` )
        assert.equal( `user` in save.body, false )
        assert.deepEqual( save.body.profile, {
            name: `Grace`, git_name: `Grace H`, git_email: `grace@example.com`,
            grants: { folders: [ `/home/me/babysit` ], devices: [ `adb` ], ports: true, env: true, rc_names: [ `GH_TOKEN`, `NPM_TOKEN` ], mounts: [ { name: `nas`, writable: true } ], logins: [ `work`, `codex` ], session_cap: 3 },
        } )

        // The link, once, with this page's origin
        await page.waitForSelector( `dialog input[aria-label="Invite link for Grace"]` )
        assert.equal( await page.$eval( `dialog input[aria-label="Invite link for Grace"]`, input => input.value ), `${ fixture.origin }/invite#${ FIXTURE_INVITE }` )
        await click_text( page, `dialog button`, `Done` )

        // Listed as invited (the console reloads users once the host answers)
        await page.waitForSelector( `[data-user] [data-status="invited"]` )

        // A new invite says the old key dies now (the host revokes it at once)
        await click_text( page, `[data-user] button`, `New invite` )
        await page.waitForSelector( `[data-confirm]` )
        const warning = await page.$eval( `dialog[open]`, node => node.textContent )
        assert.ok( warning.includes( `Their current key stops working right away` ), warning )
        await page.click( `[data-confirm]` )
        const reinvite = await posted( request => request.body?.kind === `user_save` && request.body.invite === true )
        assert.equal( reinvite.body.profile.id, fixture.users[ 0 ].id )
        await page.waitForSelector( `dialog input[aria-label="Invite link for Grace"]` )
        await page.waitForFunction( () => document.querySelector( `dialog[open]` )?.textContent.includes( `Their old key no longer works.` ) )
        assert.doesNotMatch( await page.$eval( `dialog[open]`, node => node.textContent ), /keeps working/ )
        await click_text( page, `dialog button`, `Close` )
        await page.waitForFunction( () => !document.querySelector( `dialog input[aria-label="Invite link for Grace"]` ) )

        // Disable asks first, saying what happens to their sessions
        await click_text( page, `[data-user] button`, `Disable` )
        await page.waitForSelector( `[data-confirm]` )
        assert.ok( ( await page.$eval( `dialog[open]`, node => node.textContent ) ).includes( `running sessions freeze` ) )
        await page.click( `[data-confirm]` )
        const disable = await posted( request => request.body?.kind === `user_disable` )
        assert.deepEqual( [ disable.body.id, disable.body.disabled ], [ fixture.users[ 0 ].id, true ] )
        await page.waitForSelector( `[data-user] [data-status="disabled"]` )
        await page.close()
    } )

    await step( `admin: owner pills, All users toggle, merge a colleague's branch`, async () => {
        fixture.set_users( [ ADA_USER ] )
        const session = fixture.state.sessions.find( item => item.session_id === `bs-ask` ) || fixture.state.sessions[ 0 ]
        Object.assign( session, { owner: ADA_ID, modifiers: [ ...session.modifiers, `clone` ], ready_to_merge: true } )
        fixture.touch_sessions()
        const page = await open_as( ADMIN )

        // Ada's card names her; the admin's own carry no pill
        const card = `[data-thread="${ session.thread_id }"]`
        await page.waitForSelector( `${ card } [data-owner]` )
        assert.equal( await page.$eval( `${ card } [data-owner]`, node => node.textContent ), `Ada` )
        assert.equal( ( await page.$$( `[data-owner]` ) ).length, 2, `one pill on the card, one in the sidebar row` )
        assert.ok( await page.$( `${ card } [data-merge-ready]` ) )
        assert.equal( await page.$eval( `[data-who]`, node => node.textContent ), `Admin` )

        // All users off: only the admin's own threads
        await click_text( page, `main button[aria-pressed]`, `All users` )
        await page.waitForFunction( selector => !document.querySelector( selector ), {}, card )
        await click_text( page, `main button[aria-pressed]`, `All users` )
        await page.waitForSelector( card )

        // Merge from the thread header: confirm, then the branch it landed on
        await page.evaluate( target => {
            window.history.pushState( {}, ``, target )
            window.dispatchEvent( new PopStateEvent( `popstate` ) )
        }, `/t/${ session.thread_id }` )
        await page.waitForSelector( `button[aria-label="Merge branch"]` )
        await page.click( `button[aria-label="Merge branch"]` )
        await page.waitForSelector( `[data-confirm]` )
        await page.click( `[data-confirm]` )
        const merge = await posted( request => request.body?.kind === `merge_branch` )
        assert.equal( merge.body.babysit_id, session.babysit_id )
        await page.waitForFunction( () => document.body.textContent.includes( `Merged into users/u_0123456789ab/` ) )

        // The console lists Ada's live session, with Stop
        await page.evaluate( () => {
            window.history.pushState( {}, ``, `/admin` )
            window.dispatchEvent( new PopStateEvent( `popstate` ) )
        } )
        await page.waitForSelector( `[aria-label="Ada's sessions"]` )
        await click_text( page, `[aria-label="Ada's sessions"] button`, `Stop` )
        await page.waitForSelector( `[data-confirm]` )
        await page.click( `[data-confirm]` )
        await posted( request => request.body?.kind === `close` && request.body.babysit_id === session.babysit_id )
        await page.close()
    } )

    await step( `admin: Logins has no host switch, the console counts colleagues with All users off`, async () => {
        fixture.set_users( [ ADA_USER ] )
        const session = fixture.state.sessions.find( item => item.session_id === `bs-ask` ) || fixture.state.sessions[ 0 ]
        Object.assign( session, { owner: ADA_ID } )
        fixture.touch_sessions()
        const page = await open_as( ADMIN, `/`, { fresh: true } )

        // The admin's login always goes to the host: no switch, no `host` field
        await page.click( `[aria-label="Settings"]` )
        await click_text( page, `dialog#settings nav button`, `Logins` )
        assert.ok( !( await page.$eval( `dialog#settings [role="region"]`, node => node.textContent ) ).includes( `For the host` ) )
        await page.type( `dialog#settings input[placeholder="work"]`, `spare` )
        await page.type( `dialog#settings input[type="password"]`, `sk-ant-oat01-admin` )
        await click_text( page, `dialog#settings button[type="submit"]`, `Add login` )
        const login = await posted( request => request.body?.kind === `login_add` )
        assert.equal( `host` in login.body, false )
        // Sent: the fields clear, then Settings closes
        await page.waitForFunction( () => !document.querySelector( `dialog#settings input[type="password"]` )?.value )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog#settings[open]` ) )

        // Settings › Babysit: write-only key, status from the fleet, never shown back
        await page.click( `[aria-label="Settings"]` )
        await click_text( page, `dialog#settings nav button`, `Babysit` )
        const region = () => page.$eval( `dialog#settings [role="region"]`, node => node.textContent )
        assert.ok( ( await region() ).includes( `the host has its own` ), await region() )
        await page.type( `dialog#settings input[type="password"]`, `aa-fixture-key` )
        await click_text( page, `dialog#settings button[type="submit"]`, `Save` )
        const saved = await posted( request => request.body?.kind === `setting` && request.body.value )
        assert.deepEqual( [ saved.body.name, saved.body.value ], [ `ARTIFICIAL_ANALYSIS_API_KEY`, `aa-fixture-key` ] )
        await page.waitForFunction( () => document.querySelector( `dialog#settings [role="region"]` )?.textContent.includes( `Set here` ) )
        assert.equal( await page.$eval( `dialog#settings input[type="password"]`, input => input.value ), `` )
        assert.ok( !( await page.evaluate( () => JSON.stringify( { ...localStorage } ) ) ).includes( `aa-fixture-key` ), `key kept nowhere` )
        await click_text( page, `dialog#settings button`, `Clear` )
        const cleared = await posted( request => request.body?.kind === `setting` && !( `value` in request.body ) )
        assert.equal( cleared.body.name, `ARTIFICIAL_ANALYSIS_API_KEY` )
        await page.waitForFunction( () => !document.querySelector( `dialog#settings [role="region"]` )?.textContent.includes( `Set here` ) )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog#settings[open]` ) )

        // Settings › Prompts: read, explain, replace, reset
        await page.click( `[aria-label="Settings"]` )
        await click_text( page, `dialog#settings nav button`, `Prompts` )
        const loop = `dialog#settings [data-prompt="loop"]`
        const pills = () => page.$$eval( `${ loop } header span span`, nodes => nodes.map( node => node.textContent ) )
        await page.waitForSelector( loop )
        await page.click( `${ loop } [aria-label="What Loop does"]` )
        await page.waitForSelector( `dialog[open][aria-label="Loop"]` )
        assert.match( await page.$eval( `dialog[open][aria-label="Loop"]`, node => node.textContent ), /goes idle/ )
        // Escape closes the explanation, not Settings
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog[open][aria-label="Loop"]` ) )
        await page.click( `${ loop } header > button` )
        assert.equal( await page.$eval( `${ loop } textarea`, node => node.value ), `Keep going` )
        await page.type( `${ loop } textarea`, `Now: ` )
        assert.deepEqual( await pills(), [ `Unsaved` ] )
        // An unsaved edit survives closing Settings
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog#settings[open]` ) )
        await page.click( `[aria-label="Settings"]` )
        await click_text( page, `dialog#settings nav button`, `Prompts` )
        await page.waitForSelector( loop )
        assert.deepEqual( await pills(), [ `Unsaved` ] )
        await page.click( `${ loop } header > button` )
        await page.click( `${ loop } button[type="submit"]` )
        const replaced = await posted( request => request.body?.kind === `prompt` && request.body.value )
        assert.equal( replaced.body.key, `loop` )
        assert.match( replaced.body.value, /Now: / )
        await page.waitForFunction( selector => document.querySelector( `${ selector } header span span` )?.textContent === `Custom`, {}, loop )
        await click_text( page, `${ loop } button`, `Reset to default` )
        await page.waitForSelector( `[data-confirm]` )
        await new Promise( resolve => setTimeout( resolve, 500 ) )
        await page.click( `[data-confirm]` )
        await posted( request => request.body?.kind === `prompt` && request.body.key === `loop` && !( `value` in request.body ) )
        await page.waitForFunction( selector => !document.querySelector( `${ selector } header span span` ), {}, loop )
        // The one that guards against losing work can be read, not changed
        await page.click( `dialog#settings [data-prompt="close_check"] header > button` )
        assert.equal( await page.$eval( `dialog#settings [data-prompt="close_check"] textarea`, node => node.readOnly ), true )
        // The bundled menu prompts come back with one click
        await click_text( page, `dialog#settings button`, `Add defaults` )
        const restored = await posted( request => request.body?.kind === `prefs` && request.body.patch?.prompts )
        assert.deepEqual( restored.body.patch.prompts.map( ( { name } ) => name ).slice( -2 ), [ `remindme`, `safeclose` ] )
        await page.keyboard.press( `Escape` )
        await page.waitForFunction( () => !document.querySelector( `dialog#settings[open]` ) )

        // All users off hides Ada's thread on the board, not in the console
        const card = `[data-thread="${ session.thread_id }"]`
        await page.waitForSelector( card )
        await click_text( page, `main button[aria-pressed]`, `All users` )
        await page.waitForFunction( selector => !document.querySelector( selector ), {}, card )
        await page.evaluate( () => {
            window.history.pushState( {}, ``, `/admin` )
            window.dispatchEvent( new PopStateEvent( `popstate` ) )
        } )
        await page.waitForSelector( `[aria-label="Ada's sessions"]` )
        // Back on for the next steps (the toggle is kept per device)
        await page.evaluate( () => localStorage.setItem( `babysit-all-users`, `true` ) )
        await page.close()
    } )

    await step( `identity: another person signing in, or logging out, drops the cache and the outbox unsent`, async () => {
        const page = await open_as( ADMIN )
        // The admin's offline cache, and a write parked while offline
        await page.waitForFunction( () => localStorage.getItem( `babysit-snapshot` ), { timeout: 6_000 } )
        await page.evaluate( () => localStorage.setItem( `babysit-outbox`, JSON.stringify( [ { path: `/api/host`, body: { kind: `rename`, thread_id: `th-ask`, name: `stale`, request_id: `stale-1` }, label: `Rename`, follow: false } ] ) ) )

        // Ada signs in on this browser: nothing of the admin's survives or replays
        fixture.set_me( ADA )
        await page.reload( { waitUntil: `networkidle2` } )
        await page.waitForSelector( `[aria-label="Settings"]` )
        assert.equal( await page.$eval( `[data-who]`, node => node.textContent ), `Ada` )
        assert.equal( await page.evaluate( () => localStorage.getItem( `babysit-outbox` ) ), null )
        assert.equal( await page.evaluate( () => localStorage.getItem( `babysit-identity` ) ), JSON.stringify( ADA_ID ) )
        await wait( 1_500 )
        assert.equal( fixture.requests.some( request => request.body?.request_id === `stale-1` ), false, `the parked write never went out` )

        // Log out: the cache goes with them
        await page.waitForFunction( () => localStorage.getItem( `babysit-snapshot` ), { timeout: 6_000 } )
        await page.evaluate( () => localStorage.setItem( `babysit-repo-filter`, `["dolist"]` ) )
        await page.click( `[aria-label="Settings"]` )
        await click_text( page, `dialog#settings nav button`, `Account` )
        await click_text( page, `dialog#settings button`, `Log out` )
        await page.waitForSelector( `input[name="access-key"]` )
        assert.deepEqual( await page.evaluate( () => [ `babysit-snapshot`, `babysit-outbox`, `babysit-identity`, `babysit-repo-filter` ].map( key => localStorage.getItem( key ) ) ), [ null, null, null, null ] )
        await page.close()
    } )

    await step( `identity: a message still on its way at log out is not left for the next person`, async () => {
        const page = await open_as( ADMIN, `/t/th-done`, { fresh: true } )
        const composer = `textarea[aria-label="Message"]`
        await page.waitForSelector( composer )
        let sending = null
        await page.setRequestInterception( true )
        page.on( `request`, request => request.url().endsWith( `/messages` ) ? sending = request : request.continue() )
        await page.type( composer, `Only mine to read` )
        await click_text( page, `form button[type="submit"]`, `Send` )
        for( let tries = 0; !sending && tries < 100; tries++ ) await wait( 50 )
        assert.ok( sending, `the message was sent` )
        await page.type( composer, `A draft of mine` )

        await page.click( `[aria-label="Settings"]` )
        await click_text( page, `dialog#settings nav button`, `Account` )
        await click_text( page, `dialog#settings button`, `Log out` )
        await page.waitForSelector( `input[name="access-key"]` )
        // The line drops only now: too late to queue it
        await sending.abort()
        await wait( 500 )
        assert.doesNotMatch( await page.evaluate( () => JSON.stringify( { ...localStorage } ) ), /mine/ )
        await page.close()
    } )

    await step( `identity: a message sent just as the login ended goes out once the same person is back`, async () => {
        const page = await open_as( ADMIN, `/t/th-done`, { fresh: true } )
        const composer = `textarea[aria-label="Message"]`
        await page.waitForSelector( composer )
        let ended = true
        await page.setRequestInterception( true )
        page.on( `request`, request => ended && request.url().endsWith( `/messages` ) ? request.respond( { status: 401, contentType: `application/json`, body: `{"error":"Sign in"}` } ) : request.continue() )
        await page.type( composer, `Sent at the last moment` )
        await click_text( page, `form button[type="submit"]`, `Send` )
        await page.waitForSelector( `input[name="access-key"]` )
        assert.match( await page.evaluate( () => localStorage.getItem( `babysit-outbox` ) ), /last moment/ )

        ended = false
        await page.type( `input[name="access-key"]`, `fixture` )
        await page.click( `button[type="submit"]` )
        await posted( request => request.body?.text === `Sent at the last moment`, 8_000 )
        await page.close()
    } )

    await step( `identity: logging out clears this browser too when the server had already ended the login`, async () => {
        const page = await open_as( ADMIN, `/`, { fresh: true } )
        await page.waitForFunction( () => localStorage.getItem( `babysit-snapshot` ), { timeout: 6_000 } )
        await page.setRequestInterception( true )
        page.on( `request`, request => request.url().endsWith( `/api/logout` ) ? request.respond( { status: 401, contentType: `application/json`, body: `{"error":"Sign in"}` } ) : request.continue() )
        await page.click( `[aria-label="Settings"]` )
        await click_text( page, `dialog#settings nav button`, `Account` )
        await click_text( page, `dialog#settings button`, `Log out` )
        await page.waitForSelector( `input[name="access-key"]` )
        await page.waitForFunction( () => !localStorage.getItem( `babysit-snapshot` ) && !localStorage.getItem( `babysit-identity` ), { timeout: 3_000 } )
        await page.close()
    } )

    assert.deepEqual( errors, [] )
    console.log( `users e2e: all passed` )

} finally {
    await browser.close()
    await fixture.close()
}
