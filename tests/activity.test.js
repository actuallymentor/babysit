import { describe, it, expect } from 'bun:test'
import { readFileSync } from 'fs'
import { join } from 'path'
import { agent_activity, agent_status, OPEN_TURN_STALE_S } from '../src/babysit/activity.js'
import { claude } from '../src/agents/claude.js'
import { shows_composer } from '../src/threads/readiness.js'

describe( `agent activity controls`, () => {

    it( `keeps an idle Claude composer idle while its loop countdown changes`, () => {
        for( const countdown of [ `00:04:59`, `00:04:58` ] ) {
            const output = `Finished the requested changes.\n❯ \n  ? for shortcuts\nloop ${ countdown } · workspace`
            expect( agent_status( output, `claude`, 0 ) ).toBe( `idle` )
        }
    } )

    it( `keeps a static busy control running beyond the idle threshold`, () => {
        const screens = {
            codex: `• Working (30s • esc to interrupt)\n\n› Ask a follow-up question`,
            claude: `✻ Thinking…\n  esc to interrupt\n❯ `,
        }

        for( const [ agent, screen ] of Object.entries( screens ) ) {
            expect( agent_status( screen, agent, 30 ) ).toBe( `running` )
        }
    } )

    it( `keeps Claude waiting while background shells outlive the completed reply`, () => {
        for( const footer of [
            `⏵⏵ bypass permissions on · 1 shell · ← for agents`,
            `  2 shells · ← for agents`,
            `⏵⏵ bypass permissions on · 2 shells, 2 monitors · ← for agents`,
            `⏵⏵ bypass permissions on · 0 shells, 1 monitor · ← for agents`,
            // 2.1.302 dropped the agents hint
            `⏵⏵ bypass permissions on · 1 shell`,
            `  2 shells, 1 monitor`,
            // 2.1.341: "↓ to manage", and mixed kinds fold into background tasks
            `⏵⏵ bypass permissions on · 1 shell · ↓ to manage`,
            `⏵⏵ bypass permissions on · 2 background tasks · ↓ to manage`,
            `⏵⏵ bypass permissions on · 1 background task`,
        ] ) {
            const screen = `✻ Churned for 2m 4s · done 1:03 PM · 1 shell still running\n────\n❯ ok, keep going\n────\nyolo·docker workspace\n${ footer }`
            expect( agent_status( screen, `claude`, 0 ) ).toBe( `waiting` )
            expect( agent_status( screen, `claude`, 300 ) ).toBe( `waiting` )
            expect( agent_status( `\x1b[32m${ screen }\x1b[0m\n\n`, `claude`, 300 ) ).toBe( `waiting` )
            expect( agent_status( `✻ Working… (esc to interrupt)\n❯\n${ footer }`, `claude`, 300 ) ).toBe( `running` )
        }
    } )

    it( `keeps Claude waiting with the › composer and an expanded agent list`, () => {
        const screen = [
            `✻ Cogitated for 29s · done 7:37 PM · 2 shells, 2 monitors still running`,
            ``, `────`, `› `, `────`,
            `yolo·docker·clone org/repo ⎇ babysit/branch`,
            `⏵⏵ bypass permissions on · 2 shells, 2 monitors · ← for agents`,
            ``, `● main`, `○ general-purpose  Running WorkerTests device-memory release test`,
        ].join( `\n` )
        expect( agent_status( screen, `claude`, 300 ) ).toBe( `waiting` )

        // A long agent list pushes the footer above the last 8 rows.
        const rows = Array.from( { length: 60 }, ( _, i ) => `○ worker-${ i }  Running task ${ i }` ).join( `\n` )
        expect( agent_status( `${ screen }\n${ rows }`, `claude`, 300 ) ).toBe( `waiting` )
    } )

    it( `keeps a real 2.1.341 pane with a shell plus a scheduled wakeup waiting`, () => {
        const pane = readFileSync( join( import.meta.dir, `fixtures`, `claude`, `background-tasks-2.1.341.txt` ), `utf8` )
        expect( agent_status( pane, `claude`, 300 ) ).toBe( `waiting` )
    } )

    it( `ignores shell counts in prose when no composer is visible`, () => {
        const prose = `The documentation says · 2 monitors · ← for agents\n? for shortcuts`
        expect( agent_status( prose, `claude`, 300 ) ).toBe( `idle` )
    } )

    it( `returns to idle when shells finish and ignores historical shell counts`, () => {
        for( const screen of [
            `✻ Churned · 1 shell still running\n❯\n? for shortcuts`,
            `⏵⏵ bypass permissions on · 1 shell · ← for agents\n❯\n? for shortcuts`,
            `❯\n0 shells · ← for agents\n? for shortcuts`,
            `›\n0 shells, 0 monitors · ← for agents\n? for shortcuts`,
            `❯\n⏵⏵ bypass permissions on · 0 shells\n? for shortcuts`,
            `❯\n⏵⏵ bypass permissions on · 0 background tasks\n? for shortcuts`,
            `❯\n⏵⏵ bypass permissions on · 1 feedback draft\n? for shortcuts`,
            `The task has 1 shell still running\n❯\n? for shortcuts`,
        ] ) expect( agent_status( screen, `claude`, 300 ) ).toBe( `idle` )
        expect( agent_activity( `❯\n1 shell · ← for agents`, `codex` ) ).toBeNull()
    } )

    it( `recognizes approval controls as waiting for input despite cancellation hints`, () => {
        const dialogs = [
            [ `codex`, `Would you like to run the following command?\n› 1. Yes, proceed\n  2. No\n  Press enter to confirm or esc to cancel` ],
            [ `codex`, `Implement this plan?\n› 1. Yes, implement this plan\n  2. No, stay in Plan mode\n  Press enter to confirm or esc to go back` ],
            [ `claude`, `Do you want to proceed?\n❯ 1. Yes\n  2. No\nEsc to cancel · Tab to amend · ctrl+e to explain` ],
        ]

        for( const [ agent, dialog ] of dialogs ) {
            expect( agent_status( dialog, agent, 0 ) ).toBe( `idle` )
            expect( agent_status( dialog, agent, 30 ) ).toBe( `idle` )
        }
    } )

    it( `does not mistake prose about approval controls for a live dialog`, () => {
        const output = `The dialog says Press enter to confirm or esc to cancel\n• Working (30s • esc to interrupt)`
        expect( agent_activity( output, `codex` ) ).toBe( `running` )
    } )

    it( `uses the latest explicit control when an old dialog or busy line remains`, () => {
        const approval = `Esc to cancel · Tab to amend`
        const busy = `✻ Working… (30s · esc to interrupt)`

        expect( agent_activity( `${ approval }\n${ busy }\n? for shortcuts`, `claude` ) ).toBe( `running` )
        expect( agent_activity( `${ busy }\n${ approval }`, `claude` ) ).toBe( `idle` )
    } )

    it( `gives interrupt controls priority over a visible composer`, () => {
        expect( agent_activity( `Working… (esc to interrupt)\n› Ask a follow-up question\n? for shortcuts`, `codex` ) ).toBe( `running` )
    } )

    it( `recognizes supported idle controls with ANSI and trailing blank pane rows`, () => {
        const screens = {
            codex: `› Ask Codex to do anything`,
            claude: `  ? for shortcuts`,
            opencode: `tab agents  ctrl+p commands`,
        }

        for( const [ agent, screen ] of Object.entries( screens ) ) {
            expect( agent_activity( `\x1b[32m${ screen }\x1b[0m${ `\n`.repeat( 20 ) }`, agent ) ).toBe( `idle` )
        }
    } )

    it( `ignores controls in older transcript rows`, () => {
        const output = `Old tool: esc to interrupt\n${ `Transcript line\n`.repeat( 10 ) }› Ask a follow-up question`
        expect( agent_activity( output, `codex` ) ).toBe( `idle` )
    } )

    it( `does not treat prose mentioning shortcut text as an idle control`, () => {
        expect( agent_activity( `The documentation says ? for shortcuts`, `claude` ) ).toBeNull()
        expect( agent_activity( `The documentation says esc to interrupt\n› Ask a follow-up question`, `codex` ) ).toBe( `idle` )
    } )

    it( `falls back to stability for unknown screens and agents`, () => {
        expect( agent_activity( `Authentication required`, `codex` ) ).toBeNull()
        expect( agent_activity( `? for shortcuts`, `unknown` ) ).toBeNull()
        expect( agent_status( `Authentication required`, `codex`, 0 ) ).toBe( `running` )
        expect( agent_status( `Authentication required`, `codex`, 2 ) ).toBe( `idle` )
    } )

    it( `keeps Claude waiting while background subagents run, captured from a live pane`, () => {
        const screen = [
            `● Agent "Research Cloudflare email + platform" finished · 3m 16s`,
            `────`, `❯ `, `────`,
            `  yolo·docker·adb org/repo ⎇ main`,
            `  ⏵⏵ bypass permissions on (shift+tab to cycle) · /tasks to see subagents · ← for agents · 1 feedback draft`,
            `  ● main`,
            `  ◯ general-purpose  Checking wgt default MTU and qdisc          2m 59s · ↓ 35.6k tokens`,
        ].join( `\n` )
        expect( agent_status( screen, `claude`, 300 ) ).toBe( `waiting` )

        // Main alone is the thread list, not background work.
        const main_only = screen.split( `\n` ).slice( 0, -1 ).join( `\n` )
        expect( agent_status( main_only, `claude`, 300 ) ).toBe( `idle` )
    } )

    it( `a working Claude stays running above a long subagent list`, () => {
        const agents = Array.from( { length: 9 }, ( _, i ) => `  ◯ general-purpose  Task ${ i }   2m 59s · ↓ 35.6k tokens` )
        const screen = hint => [ `❯ `, `────────────`, `  ⏵⏵ bypass permissions on${ hint } · ↓ to manage`, `  ● main`, ...agents ].join( `\n` )
        expect( agent_status( screen( ` · esc to interrupt` ), `claude`, 300 ) ).toBe( `running` )
        expect( agent_status( screen( `` ), `claude`, 300 ) ).toBe( `waiting` )
        // and its empty composer is still found, so queued messages go out
        const pane = `● Done.\n────────────\n${ screen( `` ) }`
        expect( shows_composer( claude, pane ) ).toBe( true )
        expect( shows_composer( claude, pane.replace( `❯ `, `❯ my draft` ) ) ).toBe( false )
    } )

    it( `reads Claude shell counts followed by extra footer segments`, () => {
        const screen = `❯ \n────\n  ⏵⏵ bypass permissions on · 1 shell · ← for agents · 1 feedback draft`
        expect( agent_status( screen, `claude`, 300 ) ).toBe( `waiting` )
        expect( agent_status( screen.replace( `1 shell`, `0 shells` ), `claude`, 300 ) ).toBe( `idle` )
    } )

    it( `keeps Codex waiting while a background terminal outlives the turn`, () => {
        const screen = [
            `• started`, `  Worked for 6s • 3:21 PM`,
            `  1 background terminal running · /ps to view · /stop to close`,
            `› Ask Codex to do anything`,
            `  GPT-6-Luna medium · ~/project · Main [default]`,
            `  ? for shortcuts`,
        ].join( `\n` )
        expect( agent_status( screen, `codex`, 300 ) ).toBe( `waiting` )
        expect( agent_status( screen.replace( `1 background terminal`, `2 background terminals` ), `codex`, 300 ) ).toBe( `waiting` )

        // A finished subagent leaves only transcript lines: idle, for the watchdog to judge.
        const finished = screen.replace( /\n.*background terminal.*/, `\n• Completed \`/root/sleep_task\`` )
        expect( agent_status( finished, `codex`, 300 ) ).toBe( `idle` )

        // Tool output quoting the indicator is transcript, not the native line
        const quoted = screen.replace( `  1 background terminal running · /ps to view · /stop to close`, `  └ 1 background terminal running\n• Done.` )
        expect( agent_status( quoted, `codex`, 300 ) ).toBe( `idle` )
        const reply = screen.replace( `  1 background terminal running · /ps to view · /stop to close`, `• 1 background terminal running` )
        expect( agent_status( reply, `codex`, 300 ) ).toBe( `idle` )
    } )

} )

describe( `activity with launch events`, () => {

    // Claude 2.1.318 bypass footer: no idle-only control, so the pane alone
    // reads idle after one still second
    const quiet = `● Reading files\n❯ \n  ⏵⏵ bypass permissions on (shift+tab to cycle)`
    const open = { state: `open`, reports_turns: true }

    it( `an open turn keeps a still pane running (silent tool calls)`, () => {
        expect( agent_status( quiet, `claude`, 5 ) ).toBe( `idle` )
        expect( agent_status( quiet, `claude`, 5, open ) ).toBe( `running` )
        expect( agent_status( quiet, `claude`, OPEN_TURN_STALE_S - 1, open ) ).toBe( `running` )
    } )

    it( `a stale open turn falls back to the pane (Escape fires no Claude hook)`, () => {
        expect( agent_status( quiet, `claude`, OPEN_TURN_STALE_S, open ) ).toBe( `idle` )
    } )

    it( `explicit pane controls outrank events (gotcha 130)`, () => {
        const shells = `❯ \n⏵⏵ bypass permissions on · 1 shell · ← for agents`
        expect( agent_status( shells, `claude`, 5, { state: `closed`, reports_turns: true } ) ).toBe( `waiting` )
        expect( agent_status( shells, `claude`, 5, open ) ).toBe( `waiting` )
        expect( agent_status( `❯ \n? for shortcuts`, `claude`, 0, open ) ).toBe( `idle` )
    } )

    it( `blocked, closed, absent or start-less turns defer to pane stability`, () => {
        for( const turn of [ null, { state: `blocked`, reports_turns: true }, { state: `closed`, reports_turns: true }, { state: `open`, reports_turns: false } ] ) {
            expect( agent_status( quiet, `claude`, 5, turn ) ).toBe( `idle` )
            expect( agent_status( quiet, `claude`, 0, turn ) ).toBe( `running` )
        }
    } )

} )
