import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { claude, startup_dialog, trust_dialog_path } from '../src/agents/claude.js'
import { codex, startup_dialog as codex_startup_dialog } from '../src/agents/codex.js'
import { start_monitor } from '../src/babysit/monitor.js'
import { is_initial_prompt_ready } from '../src/cli/start.js'
import { defer_initial_prompt, deliver_initial_prompt, initial_prompt_path, owes_initial_prompt, release_initial_prompt_claim } from '../src/sessions/initial_prompt.js'
import { load_session, save_session, update_session } from '../src/sessions/store.js'

const fixture = name => readFileSync( new URL( `./fixtures/claude/${ name }`, import.meta.url ), `utf8` )

// Verbatim from the S0 spike (Claude 2.1.330): folder trust and the API-key prompt
const trust = fixture( `trust-dialog-2.1.330.txt` )
const trust_numbered = fixture( `trust-dialog-numbered.txt` )
const api_key = fixture( `api-key-dialog.txt` )
const theme = ` Let's get started.\n\n Choose the text style that looks best with your terminal\n ❯ 1. Dark mode ✔\n   2. Light mode\n`
const composer = ` ✻ Welcome to Claude Code v2.1.330\n\n────────────────\n❯ \n────────────────\n  ⏵⏵ bypass permissions on (shift+tab to cycle)\n`

describe( `Claude startup dialogs`, () => {

    it( `names the trust, API-key and onboarding screens, numbered or not`, () => {
        expect( startup_dialog( trust ) ).toBe( `trust` )
        expect( startup_dialog( trust_numbered ) ).toBe( `trust` )
        expect( startup_dialog( api_key ) ).toBe( `api_key` )
        expect( startup_dialog( theme ) ).toBe( `onboarding` )
        expect( claude.startup_dialog ).toBe( startup_dialog )
    } )

    it( `keeps every dialog from counting as ready (the readiness contract stays boolean)`, () => {
        [ trust, trust_numbered, api_key, theme ].forEach( screen => expect( is_initial_prompt_ready( claude, screen ) ).toBe( false ) )
        expect( is_initial_prompt_ready( claude, composer ) ).toBe( true )
    } )

    it( `ignores the same words in history above a live composer`, () => {
        expect( startup_dialog( composer ) ).toBeNull()
        expect( startup_dialog( `> what does "Quick safety check" mean?\n⏺ It is Claude's folder trust prompt.\n${ composer }` ) ).toBeNull()
        expect( startup_dialog( `${ trust }\n${ `⏺ output line\n`.repeat( 45 ) }` ) ).toBeNull()
    } )

    it( `reads the trust dialog's folder, joining a hard-wrapped path`, () => {
        expect( trust_dialog_path( trust ) ).toBe( `/home/node/spike-host/auth/fresh1` )
        expect( trust_dialog_path( trust_numbered ) ).toBe( `/home/me/projects/app` )
        const wrapped = trust.replace( `/home/node/spike-host/auth/fresh1`, `/home/me/.local/state/babysit/sandboxes/20261201-1200\n 00-abcdef123456` )
        expect( trust_dialog_path( wrapped ) ).toBe( `/home/me/.local/state/babysit/sandboxes/20261201-120000-abcdef123456` )
        expect( claude.trust_dialog_path ).toBe( trust_dialog_path )
    } )

    it( `reads no folder off other screens`, () => {
        expect( trust_dialog_path( api_key ) ).toBeNull()
        expect( trust_dialog_path( composer ) ).toBeNull()
        expect( trust_dialog_path( `${ trust }\n${ composer }` ) ).toBeNull()
        expect( trust_dialog_path( trust.replace( `Accessing workspace:`, `` ) ) ).toBeNull()
    } )

} )

describe( `Codex startup dialogs`, () => {

    const codex_fixture = name => readFileSync( new URL( `./fixtures/codex/${ name }`, import.meta.url ), `utf8` )

    // Captured from codex 0.171 in a fresh git repo (path anonymised)
    const trust = codex_fixture( `trust-dialog-0.171.txt` )
    const intro = codex_fixture( `intro-before-trust-0.171.txt` )
    const composer = codex_fixture( `idle-placeholder-0.171.txt` )
    // codex 0.172 on --host: the logo stays above the settled composer (live, chonki)
    const welcome = codex_fixture( `welcome-settled-0.172.txt` )
    // Reconstructed from the E11 spike notes (blocking update modal, 0.171)
    const update = `  ✨ Update available! 0.171.0 -> 0.172.0\n\n› 1. Update now\n  2. Skip\n  3. Skip until next version\n\n  Press enter to continue\n`
    const sign_in = `  Welcome to Codex\n\n  Sign in to Codex\n\n› 1. Sign in with ChatGPT\n  2. Provide your own API key\n\n  Press enter to continue\n`

    it( `names the trust, update and onboarding screens`, () => {
        expect( codex_startup_dialog( trust ) ).toBe( `trust` )
        expect( codex_startup_dialog( update ) ).toBe( `update` )
        expect( codex_startup_dialog( sign_in ) ).toBe( `onboarding` )
        expect( codex.startup_dialog ).toBe( codex_startup_dialog )
    } )

    it( `keeps every dialog, and the intro frame painted before trust, from counting as ready`, () => {
        [ trust, update, sign_in, intro ].forEach( screen => expect( is_initial_prompt_ready( codex, screen ) ).toBe( false ) )
        expect( is_initial_prompt_ready( codex, composer ) ).toBe( true )
    } )

    it( `counts 0.172's settled welcome (logo above a composer with a model · cwd footer) as ready`, () => {
        expect( is_initial_prompt_ready( codex, welcome ) ).toBe( true )
        expect( codex_startup_dialog( welcome ) ).toBeNull()
    } )

    it( `ignores the same words in history above a live composer, empty or drafted`, () => {
        const history = `› what does "Trust this folder?" mean\n\n• It is Codex's trust prompt: 1. Trust and continue, 2. Back.\n\n`
        expect( codex_startup_dialog( composer ) ).toBeNull()
        expect( codex_startup_dialog( `${ history }${ composer }` ) ).toBeNull()
        expect( codex_startup_dialog( `${ history }› half-typed draft\n\n  ? for shortcuts\n` ) ).toBeNull()
        expect( codex_startup_dialog( `${ trust }\n${ `• output line\n`.repeat( 25 ) }` ) ).toBeNull()
    } )

} )

describe( `deferred initial prompt`, () => {

    const id = `20261201-120000-abcdef123456`
    let directory

    beforeEach( () => {
        directory = mkdtempSync( join( tmpdir(), `babysit-initial-prompt-` ) )
        save_session( { babysit_id: id, tmux_session: `babysit_test` }, { directory } )
    } )

    afterEach( () => rmSync( directory, { recursive: true, force: true } ) )

    const state = () => load_session( id, { directory } ).initial_prompt_state

    it( `parks the prompt owner-only and marks the record pending`, () => {
        defer_initial_prompt( id, `Fix the bug`, { directory } )

        const path = initial_prompt_path( id, { directory } )
        expect( readFileSync( path, `utf8` ) ).toBe( `Fix the bug` )
        expect( statSync( path ).mode & 0o777 ).toBe( 0o600 )
        expect( statSync( join( directory, id ) ).mode & 0o777 ).toBe( 0o700 )
        expect( state() ).toBe( `pending` )
        expect( owes_initial_prompt( state() ) ).toBe( true )
    } )

    it( `delivers once, then marks it sent and removes the file`, async () => {
        const sent = []
        defer_initial_prompt( id, `Fix the bug`, { directory } )

        expect( await deliver_initial_prompt( id, `%7`, { directory, send: async ( ...args ) => sent.push( args ) } ) ).toBe( true )
        expect( await deliver_initial_prompt( id, `%7`, { directory, send: async ( ...args ) => sent.push( args ) } ) ).toBe( false )

        expect( sent ).toEqual( [ [ `%7`, `Fix the bug`, { redact: true } ] ] )
        expect( state() ).toBe( `sent` )
        expect( owes_initial_prompt( state() ) ).toBe( false )
        expect( existsSync( initial_prompt_path( id, { directory } ) ) ).toBe( false )
    } )

    it( `keeps the prompt pending when the paste fails`, async () => {
        defer_initial_prompt( id, `Fix the bug`, { directory } )

        const failing = deliver_initial_prompt( id, `%7`, { directory, send: async () => {
            throw new Error( `tmux gone` )
        } } )

        await expect( failing ).rejects.toThrow( `tmux gone` )
        expect( state() ).toBe( `pending` )
        expect( existsSync( initial_prompt_path( id, { directory } ) ) ).toBe( true )
    } )

    it( `a restarted monitor releases a crashed predecessor's sending claim and retries`, async () => {
        defer_initial_prompt( id, `Fix the bug`, { directory } )
        // The old monitor claimed it, then died before sent/pending was written
        update_session( id, { initial_prompt_state: `sending` }, { directory } )
        expect( await deliver_initial_prompt( id, `%7`, { directory, send: async () => {} } ) ).toBe( false )

        expect( release_initial_prompt_claim( id, { directory } ) ).toBe( true )
        expect( state() ).toBe( `pending` )
        expect( release_initial_prompt_claim( id, { directory } ) ).toBe( false )

        const sent = []
        expect( await deliver_initial_prompt( id, `%7`, { directory, send: async ( ...args ) => sent.push( args ) } ) ).toBe( true )
        expect( sent ).toHaveLength( 1 )
        // Nothing to release once delivered
        expect( release_initial_prompt_claim( id, { directory } ) ).toBe( false )
        expect( state() ).toBe( `sent` )
    } )

    it( `releases the gate when the file vanished`, async () => {
        defer_initial_prompt( id, `Fix the bug`, { directory } )
        rmSync( initial_prompt_path( id, { directory } ) )

        expect( await deliver_initial_prompt( id, `%7`, { directory, send: async () => {} } ) ).toBe( false )
        expect( owes_initial_prompt( state() ) ).toBe( false )
    } )

} )

describe( `monitor input while a startup dialog shows`, () => {

    // Runs the real monitor over a scripted pane, one screen per tick.
    // `extra` gets the tick counter and returns more monitor options.
    const run = async ( screens, extra = () => ( {} ) ) => {
        const seen = { actions: [], keys: [], web: [], control: [] }
        let tick = 0
        await start_monitor( {
            session_name: `babysit_test`,
            config: { idle_timeout_s: 1 },
            rules: [ { on: { type: `regex`, value: /trust|ready|API key/i }, do: { text: `rule text` }, timeout_s: null, last_fired_at: 0 } ],
            agent: claude,
            approve_dialogs: true,
            web_bridge: {
                tmux_target: `%3`,
                publish: async () => {},
                process_requests: async ( flags = {} ) => ( seen.web.push( flags.submit_blocked ), { sent: false } ),
                close: async () => {},
            },
            control_bridge: { busy: false, revision: 0, tick: flags => seen.control.push( flags.blocked ), close: async () => {} },
            has_session_fn: async () => tick < screens.length,
            capture_pane_fn: async () => screens[ tick++ ],
            publish_agent_status_fn: async ( { agent_status } ) => agent_status,
            publish_model_fn: async () => true,
            set_next_turn_fn: async () => true,
            write_loop_deadline_fn: () => {},
            execute_action_fn: async ( target, action ) => seen.actions.push( [ tick, action.text ] ),
            send_keys_fn: async ( ...args ) => seen.keys.push( args ),
            on_exit: async () => {},
            wait_fn: async () => {},
            ...extra( () => tick ),
        } )
        return seen
    }

    it( `fires no rule, YOLO answer or control/web submission until the dialog clears`, async () => {
        const seen = await run( [ trust, trust_numbered, api_key ] )

        expect( seen.actions ).toEqual( [] )
        expect( seen.keys ).toEqual( [] )
        expect( seen.web.every( Boolean ) ).toBe( true )
        expect( seen.control.every( Boolean ) ).toBe( true )
    } )

    it( `answers "Yes" to the trust dialog for the session's scratch dir, once`, async () => {
        const scratch = `/home/node/spike-host/auth/fresh1`
        const seen = await run( [ trust, trust, trust ], () => ( { trust_path: scratch } ) )
        expect( seen.keys ).toEqual( [ [ `%3`, `Down` ], [ `%3`, `Enter` ] ] )
        expect( seen.actions ).toEqual( [] )
    } )

    it( `never answers the trust dialog for any other folder`, async () => {
        expect( ( await run( [ trust, trust_numbered ], () => ( { trust_path: `/home/node/spike-host/auth` } ) ) ).keys ).toEqual( [] )
        expect( ( await run( [ trust_numbered ], () => ( { trust_path: `/home/me/projects/app/` } ) ) ).keys ).toEqual( [] )
        expect( ( await run( [ trust, api_key ], () => ( { trust_path: null } ) ) ).keys ).toEqual( [] )
    } )

    it( `delivers a deferred prompt on the first ready tick, then lets rules run`, async () => {
        const id = `20261201-130000-abcdef123456`
        const directory = mkdtempSync( join( tmpdir(), `babysit-initial-prompt-` ) )
        const sent = []

        try {
            save_session( { babysit_id: id, tmux_session: `babysit_test` }, { directory } )
            defer_initial_prompt( id, `Fix the bug`, { directory } )

            const seen = await run( [ trust, trust, composer, composer, composer, `${ composer }ready` ], tick => ( {
                initial_prompt: {
                    state: () => load_session( id, { directory } ).initial_prompt_state,
                    ready: screen => is_initial_prompt_ready( claude, screen ),
                    deliver: target => deliver_initial_prompt( id, target, { directory, send: async ( ...args ) => sent.push( [ tick(), ...args ] ) } ),
                },
            } ) )

            // Typed once, into the web bridge's pane, after the dialog cleared
            expect( sent ).toEqual( [ [ 3, `%3`, `Fix the bug`, { redact: true } ] ] )
            expect( load_session( id, { directory } ).initial_prompt_state ).toBe( `sent` )
            expect( existsSync( initial_prompt_path( id, { directory } ) ) ).toBe( false )
            // Web messages waited on the dialog and on the owed prompt, then flowed
            expect( seen.web.slice( 0, 2 ) ).toEqual( [ true, true ] )
            expect( seen.web.at( -1 ) ).toBe( false )
            // The rule only fired once the prompt was in
            expect( seen.actions.length ).toBeGreaterThan( 0 )
            expect( seen.actions.every( ( [ at ] ) => at > 3 ) ).toBe( true )
        } finally {
            rmSync( directory, { recursive: true, force: true } )
        }
    } )

} )
