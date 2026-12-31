import { describe, expect, it } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

import { antigravity } from '../src/agents/antigravity.js'
import { agy_oauth } from '../src/docker/assets/usage/credentials.mjs'
import { composer_text, effort_labels } from '../src/agents/screens/antigravity.js'
import { agent_activity, agent_status } from '../src/babysit/activity.js'
import { model_from_screen } from '../src/agents/model_screen.js'
import { decode_go_keyring, read_keychain_item } from '../src/credentials/keychain.js'
import { add_antigravity_completion_hooks, antigravity_extra_mounts } from '../src/agents/setup.js'
import { parse_agy_models, resolve_agy_model, format_agy_catalog } from '../src/docker/assets/effort/agy-catalog.mjs'
import { agy_usage_rows, antigravity_usage } from '../src/docker/assets/usage/antigravity.mjs'
import { SECRET_FILE } from '../src/sessions/archive_remote.js'
import { extract_session_id } from '../src/sessions/extract.js'
import { terminal_control } from '../src/control/terminal.js'

const fixture = name => readFileSync( join( import.meta.dir, `fixtures/antigravity`, name ), `utf8` )

// Screens captured from agy 1.5.26 in tmux (120 columns)
const RULE = `─`.repeat( 120 )
const pane = ( composer, footer = `? for shortcuts                                                                                  Gemini 3.8 Flash · high` ) => [
    `      ▄▀▀▄        Antigravity CLI 1.5.26`,
    `    ▀▀▀▀▀▀▀▀      Gemini 3.8 Flash (High)`,
    `> say hi`,
    `  Fixture answer 1.`,
    RULE,
    `>${ composer ? ` ${ composer }` : `` }`,
    RULE,
    footer,
].join( `\n` )
const IDLE = pane( `` )
const WORKING = [ `> again SLOW`, `⣾  Generating...`, RULE, `>`, RULE, `esc to cancel                                                                                       Gemini 3.1 Pro · low` ].join( `\n` )
const TRUST = [
    `Accessing workspace:`, `/workspace`, `Do you trust the contents of this project?`,
    `Antigravity CLI requires permission to read, edit, and execute files here.`,
    `> Yes, I trust this folder`, `  No, exit`, `  ↑/↓ Navigate · enter Confirm`,
    `                                                                                                    Gemini 3.1 Pro · low`,
].join( `\n` )
const TERMS = [ `Terms of Service & Data Use`, `  > [x] Yes, I agree to help improve Antigravity CLI by allowing`, `    [Previous]      [Done]`, `  ↑/↓ Navigate · enter Toggle` ].join( `\n` )
const EFFORT_PICKER = [ IDLE, `Set Effort`, `  ◂        ●━━━━━━━━━━━━━━●━━━━━━━━━━━━━━◉        ▸`, `          low          medium          high`,
    `    Deeper reasoning for complex problems — slower but stronger  (current)`, `Keyboard: ←/→ Effort  enter Select  esc Go Back` ].join( `\n` )

describe( `antigravity screen`, () => {

    it( `reads the composer between the bottom rules`, () => {
        expect( composer_text( IDLE ) ).toBe( `` )
        expect( composer_text( pane( `half typed` ) ) ).toBe( `half typed` )
        expect( composer_text( TRUST ) ).toBeNull()
        expect( antigravity.screen.composer_visible( IDLE ) ).toBe( true )
        expect( antigravity.screen.composer_visible( pane( `half typed` ) ) ).toBe( true )
        expect( antigravity.screen.composer_visible( WORKING ) ).toBe( true )
        expect( antigravity.screen.composer_visible( TRUST ) ).toBe( false )
        expect( antigravity.screen.composer_visible( TERMS ) ).toBe( false )
    } )

    it( `reads agy 1.5.27's mode hint as an empty composer`, () => {
        const hints = [
            `Auto mode: edits & safe commands auto-approved (shift+tab to cycle)`,
            `Plan mode: research & plan only (shift+tab to cycle)`,
            `Accept-edits mode: file edits auto-approved (shift+tab to cycle)`,
            `Best-of-N mode: parallel arms, /model to pick models (shift+tab to cycle)`,
        ]
        for( const hint of hints ) {
            expect( composer_text( pane( hint ) ) ).toBe( `` )
            expect( agent_activity( pane( hint ), `antigravity` ) ).toBe( `idle` )
            expect( antigravity.initial_prompt_ready( pane( hint ) ) ).toBe( true )
        }
        // Text around a hint is a draft
        expect( composer_text( pane( `fix this\nAuto mode: x (shift+tab to cycle)` ) ) ).not.toBe( `` )
    } )

    it( `knows idle, running and startup screens`, () => {
        expect( agent_activity( IDLE, `antigravity` ) ).toBe( `idle` )
        expect( agent_activity( WORKING, `antigravity` ) ).toBe( `running` )
        // A custom statusLine replaces the footer; the composer still decides
        expect( agent_activity( pane( ``, `STATUS` ), `antigravity` ) ).toBe( `idle` )
        expect( antigravity.startup_dialog( TRUST ) ).toBe( `trust` )
        expect( antigravity.startup_dialog( TERMS ) ).toBe( `onboarding` )
        expect( antigravity.startup_dialog( IDLE ) ).toBeNull()
    } )

    it( `stays running while a queued message hides the interrupt hint (agy 1.5.28+)`, () => {
        // Live capture: a turn mid-thought with one queued message
        const queued = [
            `● Ran 3 commands (node -e ' import { p... · python3 -c ' import ...) (ctrl+o to expand)`,
            `⢿  Validating against auxiliary action prompts like submission buttons... 29s`,
            `└ Tip: When reviewing a file edit, press f to see the full diff.`,
            `▸ here are the screenshots... (alt+m to send immediately)`,
            `  wrapped tail of a long queued message`,
            RULE, `>`, RULE,
            `  Press up to edit queued messages                                                         auto · Gemini 4 Neon · high`,
        ].join( `\n` )
        const spinner_only = [ `⣾  Generating...`, RULE, `>`, RULE, `STATUS` ].join( `\n` )
        const footer_only = [ RULE, `>`, RULE, `  Press up to edit queued messages`, `  auto · Gemini 4 Neon · high` ].join( `\n` )
        const live = fixture( `queued-task-1.5.29.txt` )

        // A wrapped Tip under a custom statusLine: the spinner is the only signal
        const tip_wrap = [ `⢿  Loading...`, `└ Tip: a long tip that wraps`, `  onto an indented row`, RULE, `>`, RULE, `STATUS` ].join( `\n` )

        for( const screen of [ queued, spinner_only, footer_only, live, tip_wrap ] ) {
            expect( agent_activity( screen, `antigravity` ) ).toBe( `running` )
            // Never type a launch prompt / reset into a busy turn
            expect( antigravity.initial_prompt_ready( screen ) ).toBe( false )
        }

        // The edit key follows keybindings
        expect( agent_activity( footer_only.replace( `Press up`, `Press ctrl+e` ), `antigravity` ) ).toBe( `running` )
    } )

    it( `reads agy 1.5.29 panes with a background task panel below the composer`, () => {
        // Escape: spinner + queue footer vanish, queued text returns as a draft; the task still runs
        const escaped = fixture( `escaped-draft-task-1.5.29.txt` )
        expect( composer_text( escaped ) ).toBe( `queued two` )
        expect( agent_activity( escaped, `antigravity` ) ).toBe( `waiting` )
        // Turn over, `sleep 45` still running in the panel: waiting, not idle
        const idle = fixture( `idle-task-1.5.29.txt` )
        expect( composer_text( idle ) ).toBe( `` )
        expect( agent_activity( idle, `antigravity` ) ).toBe( `waiting` )
        expect( antigravity.initial_prompt_ready( idle ) ).toBe( true )
    } )

    it( `waits while subagents or tasks outlive the turn`, () => {

        // Live 1.5.29 pane: parent turn done, two subagents still working below the composer
        const live = fixture( `subagents-idle-composer-1.5.29.txt` )
        expect( composer_text( live ) ).toBe( `` )
        expect( agent_activity( live, `antigravity` ) ).toBe( `waiting` )

        expect( model_from_screen( `antigravity`, live ) ).toBe( `Gemini 4 Neon` )

        // The native footer count decides: 1+ waits, 0 or absent is idle even with a stale panel row
        const native = ( count, row = `` ) => pane( ``, `${ row ? `${ row }\n${ RULE }\n` : `` }? for shortcuts      Gemini 4 Neon · high${ count }` )
        expect( agent_activity( native( ` · 1 subagent(s)` ), `antigravity` ) ).toBe( `waiting` )
        expect( agent_activity( native( ` · 3 task(s) · /tasks` ), `antigravity` ) ).toBe( `waiting` )
        // agy drops finished counts rather than printing 0 (live 1.5.32); a 0 still reads idle
        expect( agent_activity( native( ` · 0 subagent(s)` ), `antigravity` ) ).toBe( `idle` )
        expect( agent_activity( native( ``, `  ● Agent(self: Gone) · Gemini 4 Neon  Done · 3m` ), `antigravity` ) ).toBe( `idle` )
        // A panel command quoting a count is not the footer
        expect( agent_activity( native( ``, `  ● [12:26:56] echo '· 2 task(s)' done` ), `antigravity` ) ).toBe( `idle` )

        // Mixed counts, and the draft-time footer without `? for shortcuts`
        expect( agent_activity( native( ` · 1 task(s) · /tasks · 2 subagent(s)` ), `antigravity` ) ).toBe( `waiting` )
        expect( model_from_screen( `antigravity`, native( ` · 1 task(s) · /tasks · 2 subagent(s)` ) ) ).toBe( `Gemini 4 Neon` )
        expect( agent_activity( pane( `draft`, `                    auto · Gemini 4 Neon · low · 1 subagent(s)` ), `antigravity` ) ).toBe( `waiting` )

        // A live turn outranks background work: spinner or queue footer, no `esc to cancel`
        // (the shared INTERRUPT scan would answer before the adapter runs)
        const agent_row = `  ● Agent(self: Worker) · Gemini 4 Neon  Working · 1m`
        const spinning = [ `⣾  Generating...`, RULE, `>`, RULE, agent_row, RULE, `? for shortcuts      Gemini 4 Neon · high · 1 subagent(s)` ].join( `\n` )
        const queued = [ RULE, `>`, RULE, agent_row, RULE, `  Press up to edit queued messages      Gemini 4 Neon · high · 1 subagent(s)` ].join( `\n` )
        for( const screen of [ spinning, queued ] ) expect( agent_activity( screen, `antigravity` ) ).toBe( `running` )

        // Quiet for minutes: the panel still beats the pane-stability fallback
        expect( agent_status( live, `antigravity`, 600 ) ).toBe( `waiting` )

        // A custom statusLine hides the count: panel rows decide. Finished rows leave
        // the panel (live 1.5.32), so a non-running shell row is only a guard
        const panel = row => pane( ``, `${ row }\n${ RULE }\nSTATUS` )
        expect( agent_activity( panel( `  ● Agent(self: Worker) · Gemini 4 Neon  Reading file · 2m01s` ), `antigravity` ) ).toBe( `waiting` )
        expect( agent_activity( panel( `  ● Agent(research: Worker) · Gemini 4 Neon  Reading file · 2m01s` ), `antigravity` ) ).toBe( `waiting` )
        expect( agent_activity( panel( `  ● [12:26:56] sleep 45 running` ), `antigravity` ) ).toBe( `waiting` )
        expect( agent_activity( panel( `  ● [12:26:56] sleep 45 done` ), `antigravity` ) ).toBe( `idle` )

        // Transcript above the composer never counts: only the controls below it
        const quoted = [ `● Agent(self: Old) · Gemini 4 Neon  Done · 1m`, `  · 2 subagent(s)`, RULE, `>`, RULE, `? for shortcuts` ].join( `\n` )
        expect( agent_activity( quoted, `antigravity` ) ).toBe( `idle` )

    } )

    it( `follows live agy 1.5.32 background work from start to finish`, () => {

        // 160 columns, native footer: `· 1 subagent(s) · 1 task(s) · /tasks`, then the task alone, then nothing
        expect( agent_activity( fixture( `subagent-task-1.5.32.txt` ), `antigravity` ) ).toBe( `waiting` )
        expect( model_from_screen( `antigravity`, fixture( `subagent-task-1.5.32.txt` ) ) ).toBe( `Gemini 4 Hydrogen` )
        expect( agent_activity( fixture( `task-only-1.5.32.txt` ), `antigravity` ) ).toBe( `waiting` )
        expect( agent_activity( fixture( `all-done-1.5.32.txt` ), `antigravity` ) ).toBe( `idle` )

        // 80 columns under `/statusline echo MYSTATUS`: rows truncate mid-command, `running` survives
        expect( agent_activity( fixture( `narrow-statusline-1.5.32.txt` ), `antigravity` ) ).toBe( `waiting` )

    } )

    it( `reads its last reply for the watchdog's bare-idle check`, () => {
        const reply = antigravity.screen.last_reply
        expect( reply( fixture( `idle-reply-1.5.32.txt` ) ) ).toBe( `idle` )
        expect( reply( fixture( `subagent-task-1.5.32.txt` ) ) ).toBe( `Started the background sleep command and spawned the subagent.` )
        // The user turn or a tool row as the last paragraph is no reply
        expect( reply( [ `> idle`, RULE, `>`, RULE, `? for shortcuts` ].join( `\n` ) ) ).toBeNull()
        expect( reply( [ `● Ran (sleep 1)`, RULE, `>`, RULE, `? for shortcuts` ].join( `\n` ) ) ).toBeNull()
        expect( reply( TRUST ) ).toBeNull()
    } )

    it( `ignores look-alikes above the composer`, () => {
        // A finished reply quoting the queue footer, indented rows, blank braille padding
        const quoted = [ `  Press up to edit queued messages`, RULE, `>`, RULE, `? for shortcuts` ].join( `\n` )
        const replied = [ `● Ran 1 command`, `  indented reply line`, `    - nested item`, ``, RULE, `>`, RULE, `? for shortcuts` ].join( `\n` )
        const padded = [ `\u2800 padding`, RULE, `>`, RULE, `STATUS` ].join( `\n` )
        // A braille line in old output above an indented reply is not a live spinner
        const stale = [ `⣾  pasted log line`, `  indented reply line`, `  ⎿  Interrupted`, RULE, `>`, RULE, `? for shortcuts` ].join( `\n` )
        // Picker hints in old transcript text do not block a launch prompt
        const mentions = [ `Keyboard: ←/→ Effort  enter Select`, ...Array( 12 ).fill( `  reply` ), RULE, `>`, RULE, `? for shortcuts` ].join( `\n` )
        for( const screen of [ quoted, replied, padded, stale, mentions, IDLE ] ) {
            expect( agent_activity( screen, `antigravity` ) ).toBe( `idle` )
            expect( antigravity.initial_prompt_ready( screen ) ).toBe( true )
        }
    } )

    it( `types the launch prompt only into an empty, settled composer`, () => {
        expect( antigravity.initial_prompt_ready( IDLE ) ).toBe( true )
        expect( antigravity.initial_prompt_ready( WORKING ) ).toBe( false )
        expect( antigravity.initial_prompt_ready( TRUST ) ).toBe( false )
        expect( antigravity.initial_prompt_ready( pane( `draft` ) ) ).toBe( false )
        expect( antigravity.initial_prompt_ready( EFFORT_PICKER ) ).toBe( false )
    } )

    it( `names the model from the footer and parses effort labels`, () => {
        expect( model_from_screen( `antigravity`, IDLE ) ).toBe( `Gemini 3.8 Flash` )
        expect( model_from_screen( `antigravity`, WORKING ) ).toBe( `Gemini 3.1 Pro` )
        expect( model_from_screen( `antigravity`, fixture( `idle-task-1.5.29.txt` ) ) ).toBe( `auto · Gemini 4 Hydrogen` )
        expect( effort_labels( EFFORT_PICKER ) ).toEqual( [ `low`, `medium`, `high` ] )
        expect( antigravity.screen.owned_dialog( EFFORT_PICKER ) ).toBe( true )
    } )

    it( `captures the native resume hint`, () => {
        const exit = `Resume with -c (or command below):\nagy --conversation=372b0ece-de59-4de5-b266-a53fe3bb4511`
        expect( extract_session_id( exit, antigravity.session_id_pattern ) ).toBe( `372b0ece-de59-4de5-b266-a53fe3bb4511` )
    } )

} )

describe( `antigravity native controls`, () => {

    // A fake pane that answers slash commands like agy 1.5.26
    const fake = ( responder ) => {
        let screen = IDLE
        const sent = []
        return {
            sent,
            capture: async () => screen,
            send_text: async text => { sent.push( text ); screen = responder( text, screen ) },
            send_keys: async ( ...keys ) => { sent.push( keys.join( ` ` ) ); if( keys.includes( `Escape` ) ) screen = IDLE },
        }
    }

    it( `switches model by exact slug and checks the confirmation and footer`, async () => {
        const io = fake( text => text === `/model gemini-3.7-flash-low`
            ? pane( ``, `? for shortcuts                                          Gemini 3.7 Flash · low` ).replace( `> say hi`, `> /model\n  ⎿  Model set to Gemini 3.7 Flash (Low)` )
            : IDLE )
        const target = { id: `gemini-3.7-flash-low`, name: `Gemini 3.7 Flash (Low)`, effort: `low` }
        const result = await terminal_control( { agent: `antigravity`, operation: `model`, value: target.id, target, ...io, timeout_ms: 500 } )
        expect( result.applied ).toBe( `gemini-3.7-flash-low` )
        expect( io.sent ).toEqual( [ `/model gemini-3.7-flash-low` ] )
    } )

    it( `accepts the model footer while background tasks append to it (agy 1.5.29)`, async () => {
        const io = fake( text => text === `/model gemini-3.7-flash-low`
            ? pane( ``, `  ● [12:26:56] task one running\n  ● [12:27:01] task two running\n${ RULE }\n? for shortcuts                     Gemini 3.7 Flash · low · 2 task(s) · /tasks` ).replace( `> say hi`, `> /model\n  ⎿  Model set to Gemini 3.7 Flash (Low)` )
            : IDLE )
        const target = { id: `gemini-3.7-flash-low`, name: `Gemini 3.7 Flash (Low)`, effort: `low` }
        const result = await terminal_control( { agent: `antigravity`, operation: `model`, value: target.id, target, ...io, timeout_ms: 500 } )
        expect( result.applied ).toBe( `gemini-3.7-flash-low` )
    } )

    it( `sets effort, and reports the model's supported levels when refused`, async () => {
        const io = fake( text => text === `/effort high`
            ? IDLE.replace( `> say hi`, `> /effort\n  ⎿  Effort set to high` )
            : IDLE.replace( `> say hi`, `> /effort\n  ⎿  gemini-3.8-flash has no "xhigh" effort (available: low, medium, high)` ) )
        expect( ( await terminal_control( { agent: `antigravity`, operation: `effort`, value: `high`, ...io, timeout_ms: 500 } ) ).applied ).toBe( `high` )
        await expect( terminal_control( { agent: `antigravity`, operation: `effort`, value: `xhigh`, ...io, timeout_ms: 500 } ) )
            .rejects.toMatchObject( { code: `CONTROL_UNSUPPORTED`, message: expect.stringContaining( `low, medium, high` ) } )
    } )

    it( `ignores a refusal left on screen by an earlier attempt`, async () => {
        const old = IDLE.replace( `> say hi`, `> /effort\n  ⎿  gemini-3.8-flash has no "max" effort (available: low, medium, high)` )
        const done = `${ old.split( RULE )[ 0 ] }> /effort\n  ⎿  Effort set to max\n${ RULE }\n>\n${ RULE }\nfooter`
        // agy redraws a beat after the command: the first captures still show the old refusal
        let captures = 0
        const io = fake( () => old )
        io.capture = async () => io.sent.length && ++captures > 2 ? done : old
        expect( ( await terminal_control( { agent: `antigravity`, operation: `effort`, value: `max`, ...io, timeout_ms: 500 } ) ).applied ).toBe( `max` )
    } )

    it( `never types over a draft`, async () => {
        const io = fake( () => IDLE )
        io.capture = async () => pane( `my words` )
        await expect( terminal_control( { agent: `antigravity`, operation: `effort`, value: `high`, ...io } ) ).rejects.toMatchObject( { code: `CONTROL_PENDING` } )
        expect( io.sent ).toEqual( [] )
    } )

} )

describe( `antigravity credentials`, () => {

    it( `gates on the native token file or an API key`, () => {
        const { gate } = antigravity.credentials
        expect( gate( { file: null, env: false } ) ).toBe( `missing` )
        expect( gate( { file: null, env: true } ) ).toBe( `usable` )
        expect( gate( { file: JSON.stringify( { access_token: `a`, refresh_token: `r` } ), env: false } ) ).toBe( `usable` )
        expect( gate( { file: JSON.stringify( { refresh_token: `r` } ), env: false } ) ).toBe( `refreshable` )
        // agy's real file nests the OAuth fields under `token`
        expect( gate( { file: JSON.stringify( { token: { access_token: `a`, refresh_token: `r` }, auth_method: `consumer` } ), env: false } ) ).toBe( `usable` )
        expect( gate( { file: JSON.stringify( { token: { refresh_token: `r` } } ), env: false } ) ).toBe( `refreshable` )
        expect( gate( { file: `not json`, env: false } ) ).toBe( `unknown` )
    } )

    // The gate keeps its own copy of agy_oauth (host agents don't import container assets): pin them together
    it( `gate and agy_oauth agree on every token shape`, () => {
        const { gate } = antigravity.credentials
        const shapes = [ { access_token: `a` }, { refresh_token: `r` }, { token: { access_token: `a` } },
            { token: { refresh_token: `r` } }, { token: `opaque`, refresh_token: `r` }, {} ]
        for( const shape of shapes ) {
            const login = agy_oauth( shape )
            const expected = login.access_token ? `usable` : login.refresh_token ? `refreshable` : `unknown`
            expect( gate( { file: JSON.stringify( shape ), env: false } ) ).toBe( expected )
        }
    } )

    it( `decodes go-keyring envelopes and rejects malformed ones`, () => {
        const secret = `{"refresh_token":"r"}`
        expect( decode_go_keyring( `go-keyring-base64:${ Buffer.from( secret ).toString( `base64` ) }` ) ).toBe( secret )
        expect( decode_go_keyring( `go-keyring-encoded:${ Buffer.from( secret ).toString( `hex` ) }` ) ).toBe( secret )
        expect( decode_go_keyring( `go-keyring-encoded:zz` ) ).toBeNull()
        expect( decode_go_keyring( secret ) ).toBe( secret )
    } )

    it( `reads the Linux Secret Service without a shell, keeping "no item" apart from "cannot ask"`, () => {
        const calls = []
        const source = antigravity.credentials.sources.linux[ 0 ]
        const spawn = result => ( command, args ) => { calls.push( [ command, ...args ] ); return result }
        const encoded = `go-keyring-base64:${ Buffer.from( `{"access_token":"a"}` ).toString( `base64` ) }`
        expect( read_keychain_item( source, { spawn_sync: spawn( { status: 0, stdout: encoded } ) } ) ).toEqual( { state: `present`, text: `{"access_token":"a"}` } )
        expect( calls[ 0 ] ).toEqual( [ `secret-tool`, `lookup`, `service`, `gemini`, `username`, `antigravity` ] )
        expect( read_keychain_item( source, { spawn_sync: spawn( { status: 1, stdout: `` } ) } ).state ).toBe( `missing` )
        expect( read_keychain_item( source, { spawn_sync: spawn( { status: null, error: new Error( `ENOENT` ) } ) } ).state ).toBe( `unknown` )
    } )

    it( `never archives the file-backed login`, () => {
        expect( SECRET_FILE.test( `antigravity-oauth-token` ) ).toBe( true )
        expect( SECRET_FILE.test( `transcript_full.jsonl` ) ).toBe( false )
    } )

} )

describe( `antigravity launch seeds`, () => {

    const host = () => {
        const root = mkdtempSync( join( tmpdir(), `babysit-agy-` ) )
        const state_dir = join( root, `antigravity-cli` )
        const config_dir = join( root, `config` )
        mkdirSync( join( state_dir, `cache` ), { recursive: true } )
        mkdirSync( config_dir )
        writeFileSync( join( state_dir, `settings.json` ), JSON.stringify( { model: `Gemini 4 Neon (High)`, colorScheme: `dark`, statusLine: { type: `command`, command: `~/bin/status` } } ) )
        writeFileSync( join( config_dir, `hooks.json` ), JSON.stringify( { mine: { enabled: true, Stop: [] } } ) )
        writeFileSync( join( config_dir, `mcp_config.json` ), JSON.stringify( { mcpServers: {} } ) )
        return { root, state_dir, config_dir }
    }
    const content = ( mounts, target ) => JSON.parse( readFileSync( mounts.find( mount => mount.target === target ).source, `utf8` ) )

    it( `stages host preferences without the host statusLine, and adds completion hooks`, () => {
        const { root, state_dir, config_dir } = host()
        try {
            const mounts = antigravity_extra_mounts( { state_dir, config_dir, completion_capture: {} } )
            expect( mounts.every( mount => mount.type === `seed_file` ) ).toBe( true )
            expect( content( mounts, `/home/node/.babysit-antigravity-settings.json` ) ).toEqual( { model: `Gemini 4 Neon (High)`, colorScheme: `dark` } )
            const hooks = content( mounts, `/home/node/.gemini/config/hooks.json` )
            expect( Object.keys( hooks ) ).toEqual( [ `mine`, `babysit-completion` ] )
            expect( Object.keys( hooks[ `babysit-completion` ] ) ).toEqual( [ `enabled`, `SessionStart`, `PreInvocation`, `Stop` ] )
            expect( mounts.some( mount => mount.target.endsWith( `onboarding.json` ) ) ).toBe( false )
        } finally { rmSync( root, { recursive: true, force: true } ) }
    } )

    it( `carries only a completed onboarding, and only the route under isolation`, () => {
        const { root, state_dir, config_dir } = host()
        try {
            writeFileSync( join( state_dir, `cache`, `onboarding.json` ), JSON.stringify( { onboardingComplete: true } ) )
            const mounts = antigravity_extra_mounts( { state_dir, config_dir, include_host_preferences: false } )
            expect( content( mounts, `/home/node/.babysit-antigravity-settings.json` ) ).toEqual( { model: `Gemini 4 Neon (High)` } )
            expect( mounts.map( mount => mount.target ) ).toEqual( [
                `/home/node/.babysit-antigravity-settings.json`,
                `/home/node/.gemini/antigravity-cli/cache/onboarding.json`,
            ] )
            writeFileSync( join( state_dir, `cache`, `onboarding.json` ), JSON.stringify( { onboardingComplete: false } ) )
            expect( antigravity_extra_mounts( { state_dir, config_dir } ).some( mount => mount.target.endsWith( `onboarding.json` ) ) ).toBe( false )
        } finally { rmSync( root, { recursive: true, force: true } ) }
    } )

    it( `merges settings into the volume keeping trust, and picks the API route without a login`, () => {
        const home = mkdtempSync( join( tmpdir(), `babysit-agy-home-` ) )
        const state = join( home, `.gemini`, `antigravity-cli` )
        const run = env => spawnSync( `python3`, [ `-I`, `src/docker/assets/antigravity-settings.py`, `agy` ], { env: { PATH: process.env.PATH, HOME: home, ...env }, encoding: `utf8` } )
        const settings = () => JSON.parse( readFileSync( join( state, `settings.json` ), `utf8` ) )
        try {
            mkdirSync( state, { recursive: true } )
            writeFileSync( join( state, `settings.json` ), JSON.stringify( { trustedWorkspaces: [ `/workspace/sub` ], model: `old` } ) )
            writeFileSync( join( home, `.babysit-antigravity-settings.json` ), JSON.stringify( { model: `new`, trustedWorkspaces: [ `/host/repo` ] } ) )
            expect( run( {} ).status ).toBe( 0 )
            expect( settings() ).toEqual( { model: `new`, trustedWorkspaces: [ `/workspace/sub`, `/host/repo`, `/workspace` ] } )

            expect( run( { GEMINI_API_KEY: `k` } ).status ).toBe( 0 )
            expect( settings().modelProvider ).toBe( `gemini` )

            // A later Google login wins over a stray API key, and unpins the API route
            writeFileSync( join( state, `settings.json` ), JSON.stringify( { modelProvider: `gemini`, colorScheme: `dark` } ) )
            writeFileSync( join( state, `antigravity-oauth-token` ), `{}` )
            writeFileSync( join( home, `.babysit-antigravity-settings.json` ), `{}` )
            expect( run( { GEMINI_API_KEY: `k` } ).status ).toBe( 0 )
            expect( settings().modelProvider ).toBeUndefined()
            expect( settings().colorScheme ).toBe( `dark` )

            // Other agents' sessions never touch Antigravity settings
            rmSync( join( state, `settings.json` ) )
            expect( spawnSync( `python3`, [ `-I`, `src/docker/assets/antigravity-settings.py`, `claude` ], { env: { PATH: process.env.PATH, HOME: home }, encoding: `utf8` } ).status ).toBe( 0 )
            expect( existsSync( join( state, `settings.json` ) ) ).toBe( false )
        } finally { rmSync( home, { recursive: true, force: true } ) }
    } )

    it( `fills MCP header and env placeholders from the session environment only`, () => {
        const home = mkdtempSync( join( tmpdir(), `babysit-agy-mcp-` ) )
        const config = join( home, `.gemini`, `config` )
        const run = env => spawnSync( `python3`, [ `-I`, `src/docker/assets/antigravity-settings.py`, `agy` ], { env: { PATH: process.env.PATH, HOME: home, ...env }, encoding: `utf8` } )
        const mcp = () => JSON.parse( readFileSync( join( config, `mcp_config.json` ), `utf8` ) )
        const staged = { mcpServers: {
            voice: { serverUrl: `https://mcp.example.test/\${VOICE_TOKEN}`, headers: { Authorization: `Bearer \${VOICE_TOKEN}`, 'X-Other': `\${MISSING_TOKEN}` } },
            local: { command: `npx`, args: [ `\${VOICE_TOKEN}` ], env: { KEY: `\${VOICE_TOKEN}` } },
        } }
        try {
            mkdirSync( config, { recursive: true } )
            writeFileSync( join( config, `mcp_config.json` ), JSON.stringify( staged ) )

            // A session without the variable keeps the placeholder, so the server fails loudly
            expect( run( {} ).status ).toBe( 0 )
            expect( mcp() ).toEqual( staged )

            // Only headers and env are filled in: URLs and args stay as written
            expect( run( { VOICE_TOKEN: `s3cret` } ).status ).toBe( 0 )
            expect( mcp().mcpServers.voice ).toEqual( { serverUrl: `https://mcp.example.test/\${VOICE_TOKEN}`, headers: { Authorization: `Bearer s3cret`, 'X-Other': `\${MISSING_TOKEN}` } } )
            expect( mcp().mcpServers.local ).toEqual( { command: `npx`, args: [ `\${VOICE_TOKEN}` ], env: { KEY: `s3cret` } } )

            // Other agents' sessions never touch the Antigravity MCP setup
            writeFileSync( join( config, `mcp_config.json` ), JSON.stringify( staged ) )
            expect( spawnSync( `python3`, [ `-I`, `src/docker/assets/antigravity-settings.py`, `claude` ], { env: { PATH: process.env.PATH, HOME: home, VOICE_TOKEN: `s3cret` }, encoding: `utf8` } ).status ).toBe( 0 )
            expect( mcp() ).toEqual( staged )
        } finally { rmSync( home, { recursive: true, force: true } ) }
    } )

    it( `shapes completion hooks the way agy reads hooks.json`, () => {
        const hooks = add_antigravity_completion_hooks( {}, { helper: `/h.py` } )
        expect( hooks[ `babysit-completion` ].Stop ).toEqual( [ { type: `command`, command: `python3 /h.py antigravity Stop`, timeout: 5 } ] )
    } )

} )

describe( `antigravity model catalog`, () => {

    const OUTPUT = `Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\ngemini-4-neon-medium\tGemini 4 Neon (Medium)\ngemini-4-neon-low\tGemini 4 Neon (Low)\ngemini-3.1-pro-high\tGemini 3.1 Pro (High)\ngemini-3.1-pro-low\tGemini 3.1 Pro (Low)\n`
    const catalog = async () => ( { models: parse_agy_models( OUTPUT ) } )

    it( `parses native rows and lists families with their efforts`, () => {
        const models = parse_agy_models( OUTPUT )
        expect( models[ 0 ] ).toEqual( { id: `gemini-4-neon-high`, name: `Gemini 4 Neon (High)`, effort: `high`, family: `gemini-4-neon`, family_name: `Gemini 4 Neon` } )
        expect( format_agy_catalog( models ) ).toContain( `gemini-3.1-pro — Gemini 3.1 Pro; efforts: high, low` )
    } )

    it( `resolves slugs, names and families to one exact slug`, async () => {
        expect( ( await resolve_agy_model( `gemini-4-neon-low`, { catalog } ) ).id ).toBe( `gemini-4-neon-low` )
        expect( ( await resolve_agy_model( `Gemini 3.1 Pro (High)`, { catalog } ) ).id ).toBe( `gemini-3.1-pro-high` )
        expect( ( await resolve_agy_model( `gemini-4-neon`, { catalog } ) ).id ).toBe( `gemini-4-neon-medium` )
        // No medium variant: the family's first
        expect( ( await resolve_agy_model( `gemini-3.1-pro`, { catalog } ) ).id ).toBe( `gemini-3.1-pro-high` )
        await expect( resolve_agy_model( `gpt-9`, { catalog } ) ).rejects.toThrow( `Unsupported Antigravity model` )
    } )

} )

describe( `antigravity usage`, () => {

    it( `reads quota rows by shape`, () => {
        const rows = agy_usage_rows( { limits: [
            { model_group: `Gemini`, window: `weekly`, remaining_fraction: 0.75, reset_time: `2026-12-10T00:00:00Z` },
            { model_group: `Claude+GPT`, window: `5h`, used_percent: 40, reset_in_seconds: 60 },
        ] } )
        expect( rows[ 0 ] ).toEqual( { name: `Gemini / weekly`, kind: `window`, used_percent: 25, remaining_percent: 75, resets_at: `2026-12-10T00:00:00.000Z` } )
        expect( rows[ 1 ] ).toMatchObject( { name: `Claude+GPT / 5h`, used_percent: 40 } )
    } )

    it( `maps a missing CLI or login, and API-key mode, without inventing limits`, async () => {
        const fail = ( stderr, code = 1 ) => async () => { throw Object.assign( new Error( `x` ), { stderr, code } ) }
        expect( ( await antigravity_usage( { run: fail( ``, `ENOENT` ) } ) ).status ).toBe( `unauthenticated` )
        expect( ( await antigravity_usage( { run: fail( `Error: Please sign in to view account usage.` ) } ) ).status ).toBe( `unauthenticated` )
        expect( ( await antigravity_usage( { run: fail( `error: usage is not available with a Gemini API key` ) } ) ).status ).toBe( `unavailable` )
        expect( ( await antigravity_usage( { run: async () => ( { stdout: `{"limits":[{"name":"Gemini","remaining_fraction":0.5}]}` } ) } ) ).status ).toBe( `ok` )
    } )

} )
