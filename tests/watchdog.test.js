import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'bun:test'
import { create_watchdog, replied_idle, CHECK_IN_NUDGE, WATCHDOG_NUDGE } from '../src/babysit/watchdog.js'
import { build_judge_prompt, judge_session, parse_verdict } from '../src/babysit/judge.js'
import { start_monitor } from '../src/babysit/monitor.js'

// Let a fire-and-forget check settle
const settle = () => new Promise( resolve => setTimeout( resolve, 0 ) )

const make_watchdog = ( overrides = {} ) => {

    const clock = { now: 0 }
    const calls = []
    const watchdog = create_watchdog( {
        session_name: `babysit_test`,
        idle_s: 1_800,
        waiting_s: 900,
        judge: async input => {
            calls.push( input )
            return { nudge: true, reason: `stalled`, judge: `claude` }
        },
        typed_at: async () => null,
        now: () => clock.now,
        ...overrides,
    } )

    return { watchdog, clock, calls }

}

describe( `watchdog`, () => {

    it( `judges an idle stretch once it outlasts the idle threshold, then nudges once`, async () => {
        const { watchdog, clock, calls } = make_watchdog()

        watchdog.observe( `idle` )
        clock.now = 1_799_000
        watchdog.observe( `idle` )
        await settle()
        expect( calls ).toHaveLength( 0 )

        clock.now = 1_800_000
        watchdog.observe( `idle` )
        await settle()
        expect( calls ).toEqual( [ { status: `idle`, quiet_minutes: 30 } ] )
        expect( await watchdog.take( `idle` ) ).toBe( WATCHDOG_NUDGE )
        expect( await watchdog.take( `idle` ) ).toBeNull()

        // Judged once per stretch, however long it stays quiet
        clock.now = 99_000_000
        watchdog.observe( `idle` )
        await settle()
        expect( calls ).toHaveLength( 1 )
    } )

    it( `checks in on a waiting agent without a judge, and again every threshold`, async () => {
        const { watchdog, clock, calls } = make_watchdog()

        watchdog.observe( `waiting` )
        clock.now = 899_000
        watchdog.observe( `waiting` )
        await settle()
        expect( await watchdog.take( `waiting` ) ).toBeNull()

        clock.now = 900_000
        watchdog.observe( `waiting` )
        await settle()
        expect( await watchdog.take( `waiting` ) ).toBe( CHECK_IN_NUDGE )
        expect( await watchdog.take( `waiting` ) ).toBeNull()

        // Still waiting and silent: the next check-in is a full threshold away
        clock.now = 1_799_000
        watchdog.observe( `waiting` )
        await settle()
        expect( await watchdog.take( `waiting` ) ).toBeNull()
        clock.now = 1_800_000
        watchdog.observe( `waiting` )
        await settle()
        expect( await watchdog.take( `waiting` ) ).toBe( CHECK_IN_NUDGE )

        expect( calls ).toHaveLength( 0 )
    } )

    it( `drops a check-in once the agent stopped waiting, is stuck, or the user typed`, async () => {
        const due = async overrides => {
            const made = make_watchdog( overrides )
            made.watchdog.observe( `waiting` )
            made.clock.now = 900_000
            made.watchdog.observe( `waiting` )
            await settle()
            return made.watchdog
        }

        expect( await ( await due() ).take( `idle` ) ).toBeNull()

        let stuck = false
        const stuck_dog = await due( { is_stuck: () => stuck } )
        stuck = true
        expect( await stuck_dog.take( `waiting` ) ).toBeNull()

        let typed = null
        const typing_dog = await due( { typed_at: async () => typed } )
        typed = 950_000
        expect( await typing_dog.take( `waiting` ) ).toBeNull()
    } )

    it( `starts a fresh stretch after the agent runs, dropping a stale nudge`, async () => {
        const { watchdog, clock, calls } = make_watchdog()

        watchdog.observe( `idle` )
        clock.now = 1_800_000
        watchdog.observe( `idle` )
        await settle()
        watchdog.observe( `running` )
        expect( await watchdog.take( `idle` ) ).toBeNull()

        watchdog.observe( `idle` )
        clock.now = 3_599_000
        watchdog.observe( `idle` )
        await settle()
        expect( calls ).toHaveLength( 1 )

        clock.now = 3_600_000
        watchdog.observe( `idle` )
        await settle()
        expect( calls ).toHaveLength( 2 )
    } )

    it( `leaves parked agents alone`, async () => {
        const { watchdog, clock } = make_watchdog( { judge: async () => ( { nudge: false, reason: `asked a question`, judge: `claude` } ) } )
        watchdog.observe( `idle` )
        clock.now = 1_800_000
        watchdog.observe( `idle` )
        await settle()
        expect( await watchdog.take( `idle` ) ).toBeNull()
    } )

    it( `skips stuck sessions, disabled thresholds, and idle agents an idle rule already nudges`, async () => {
        for( const overrides of [ { is_stuck: () => true }, { idle_s: 0 }, { skips_idle: () => true } ] ) {
            const { watchdog, clock, calls } = make_watchdog( overrides )
            watchdog.observe( `idle` )
            clock.now = 10_000_000
            watchdog.observe( `idle` )
            await settle()
            expect( calls ).toHaveLength( 0 )
        }

        // An idle rule does not cover waiting
        const { watchdog, clock } = make_watchdog( { skips_idle: () => true } )
        watchdog.observe( `waiting` )
        clock.now = 900_000
        watchdog.observe( `waiting` )
        await settle()
        expect( await watchdog.take( `waiting` ) ).toBe( CHECK_IN_NUDGE )
    } )

    it( `restarts the stretch when the user typed, and retries after a failed judgment`, async () => {
        let typed = 1_000_000
        let verdict = null
        const { watchdog, clock, calls } = make_watchdog( {
            typed_at: async () => typed,
            judge: async input => {
                calls.push( input )
                return verdict
            },
        } )

        watchdog.observe( `idle` )
        clock.now = 1_800_000
        watchdog.observe( `idle` )
        await settle()
        expect( calls ).toHaveLength( 0 )

        // Quiet since the keypress; still short of the threshold
        clock.now = 2_799_000
        watchdog.observe( `idle` )
        await settle()
        expect( calls ).toHaveLength( 0 )

        typed = null
        clock.now = 2_800_000
        watchdog.observe( `idle` )
        await settle()
        expect( calls ).toHaveLength( 1 )

        // No verdict: wait a full threshold, then ask again
        verdict = { nudge: true, reason: `stalled`, judge: `codex` }
        clock.now = 4_599_000
        watchdog.observe( `idle` )
        await settle()
        expect( calls ).toHaveLength( 1 )
        clock.now = 4_600_000
        watchdog.observe( `idle` )
        await settle()
        expect( calls ).toHaveLength( 2 )
        expect( await watchdog.take( `idle` ) ).toBe( WATCHDOG_NUDGE )
    } )

    it( `drops a verdict when the user typed while the judge was thinking`, async () => {
        let typed = null
        const { watchdog, clock, calls } = make_watchdog( {
            typed_at: async () => typed,
            judge: async input => {
                calls.push( input )
                if( calls.length === 1 ) typed = clock.now + 1
                return { nudge: true, reason: `stalled`, judge: `claude` }
            },
        } )

        watchdog.observe( `idle` )
        clock.now = 1_800_000
        watchdog.observe( `idle` )
        await settle()
        expect( calls ).toHaveLength( 1 )
        expect( await watchdog.take( `idle` ) ).toBeNull()

        // The stretch restarted at the keypress, so it is judged again later
        typed = null
        clock.now = 3_600_001
        watchdog.observe( `idle` )
        await settle()
        expect( calls ).toHaveLength( 2 )
        expect( await watchdog.take( `idle` ) ).toBe( WATCHDOG_NUDGE )
    } )

    it( `cancels a queued nudge when the user started typing before delivery`, async () => {
        let typed = null
        const { watchdog, clock } = make_watchdog( { typed_at: async () => typed } )
        watchdog.observe( `idle` )
        clock.now = 1_800_000
        watchdog.observe( `idle` )
        await settle()

        typed = 1_800_500
        expect( await watchdog.take( `idle` ) ).toBeNull()
    } )

    it( `cancels a queued nudge when the session became stuck or covered by an idle rule`, async () => {
        for( const late of [ { stuck: true }, { idle_rule: true } ] ) {
            const state = { stuck: false, idle_rule: false }
            const { watchdog, clock } = make_watchdog( { is_stuck: () => state.stuck, skips_idle: () => state.idle_rule } )
            watchdog.observe( `waiting` )
            clock.now = 3_600_000
            watchdog.observe( `waiting` )
            await settle()
            Object.assign( state, late )
            expect( await watchdog.take( `idle` ) ).toBeNull()
        }
    } )

    it( `waits a full threshold after a judge throws`, async () => {
        const { watchdog, clock, calls } = make_watchdog( {
            judge: async input => {
                calls.push( input )
                throw new Error( `tmux capture failed` )
            },
        } )

        watchdog.observe( `idle` )
        clock.now = 1_800_000
        for( let tick = 0; tick < 3; tick++ ) {
            watchdog.observe( `idle` )
            await settle()
            clock.now += 1_000
        }
        expect( calls ).toHaveLength( 1 )
    } )

    it( `restarts on web companion input`, async () => {
        const { watchdog, clock, calls } = make_watchdog()
        watchdog.observe( `idle` )
        clock.now = 1_799_000
        watchdog.restart()
        watchdog.observe( `idle` )
        clock.now = 1_800_000
        watchdog.observe( `idle` )
        await settle()
        expect( calls ).toHaveLength( 0 )
    } )

} )

describe( `judge`, () => {

    it( `reads the last verdict out of a chatty reply`, () => {
        expect( parse_verdict( `banner\n{"nudge": false, "reason": "asked"}\n{"nudge": true, "reason": " waits on a   finished agent "}` ) )
            .toEqual( { nudge: true, reason: `waits on a finished agent` } )
        expect( parse_verdict( `{"nudge": "yes"}` ) ).toBeNull()
        expect( parse_verdict( `no json here` ) ).toBeNull()
    } )

    it( `describes the quiet state and keeps only the screen tail`, () => {
        const prompt = build_judge_prompt( { screen: `x`.repeat( 30_000 ) + `\nlast line\n\n`, status: `waiting`, quiet_minutes: 61 } )
        expect( prompt ).toContain( `no work for 61 minutes` )
        expect( prompt ).toContain( `still lists background` )
        expect( prompt ).toContain( `last line\n</terminal>` )
        // The nudge's opt-out reply must read as parked, or idle agents get nudged every stretch
        expect( WATCHDOG_NUDGE ).toContain( `reply "idle"` )
        expect( prompt ).toContain( `just "idle", answering an earlier nudge` )
        expect( prompt.length ).toBeLessThan( 26_000 )
    } )

    it( `runs Claude Haiku in the session container, falling back to Codex`, async () => {
        const commands = []
        const verdict = await judge_session( { container_id: `abc123`, screen: `done`, status: `idle`, quiet_minutes: 30 }, {
            run_command: async ( command, args ) => {
                commands.push( args )
                if( args.includes( `claude` ) ) throw new Error( `not logged in` )
                return `codex banner\n{"nudge": false, "reason": "finished"}`
            },
        } )

        expect( verdict ).toEqual( { nudge: false, reason: `finished`, judge: `codex` } )
        expect( commands[ 0 ].slice( 0, 8 ) ).toEqual( [ `exec`, `--user`, `node`, `--workdir`, `/tmp`, `abc123`, `bash`, `-c` ] )

        // Borrows the agent's environment and kills the judge itself on timeout
        expect( commands[ 0 ][ 8 ] ).toContain( `/proc/$agent/environ` )
        expect( commands[ 0 ][ 8 ] ).toContain( `exec timeout -k 5 110 "$@"` )
        expect( commands[ 0 ].slice( 9, 11 ) ).toEqual( [ `judge`, `claude` ] )
        expect( commands[ 0 ] ).toContain( `haiku` )
        expect( commands[ 0 ].at( -1 ) ).toBe( `` )
        expect( commands[ 1 ] ).toContain( `codex` )
    } )

    it( `returns null when no judge answers`, async () => {
        const verdict = await judge_session( { container_id: `abc123`, screen: ``, status: `idle`, quiet_minutes: 30 }, {
            run_command: async () => `I cannot comply`,
        } )
        expect( verdict ).toBeNull()
    } )

} )

describe( `monitor watchdog wiring`, () => {

    it( `types the nudge as a regular action, and only for the stretch it judged`, async () => {
        let tick = 0
        let queued = false
        const observed = []
        const sent = []
        const watchdog = {
            observe: status => {
                observed.push( status )
                if( tick === 1 ) queued = true
            },
            take: () => {
                const value = queued
                queued = false
                return value ? WATCHDOG_NUDGE : null
            },
        }

        await start_monitor( {
            session_name: `babysit_watchdog`,
            config: { idle_timeout_s: 300 },
            rules: [],
            agent: { name: `claude` },
            watchdog,
            has_session_fn: async () => tick < 4,
            capture_pane_fn: async () => `❯\n? for shortcuts`,
            publish_agent_status_fn: async ( { agent_status } ) => agent_status,
            execute_action_fn: async ( target, action ) => sent.push( [ tick, action ] ),
            write_loop_deadline_fn: () => {},
            wait_fn: async () => {
                await Promise.resolve()
                tick++
            },
        } )

        expect( observed ).toHaveLength( 4 )
        expect( sent ).toEqual( [ [ 1, { text: WATCHDOG_NUDGE } ] ] )
    } )

} )

describe( `nudge text`, () => {

    it( `puts every audit bullet on its own line`, () => {
        for( const nudge of [ WATCHDOG_NUDGE, CHECK_IN_NUDGE ] ) {
            const bullets = nudge.split( `\n` ).filter( line => line.startsWith( `- ` ) )
            expect( bullets.length ).toBeGreaterThanOrEqual( 4 )
            bullets.forEach( line => expect( line.match( /(?<!^)- / ) ).toBeNull() )
        }
    } )

} )

describe( `replied_idle`, () => {

    it( `is true only when the last message is a bare idle`, () => {
        expect( replied_idle( `● Checked.\n\n● idle\n\n❯ ` ) ).toBe( true )
        expect( replied_idle( `• idle.\n› Ask Codex` ) ).toBe( true )
        expect( replied_idle( `● idle\n● Bash(sleep 1)\n  ⎿ done` ) ).toBe( false )
        expect( replied_idle( `● Two jobs alive.\n❯ ` ) ).toBe( false )
        expect( replied_idle( `` ) ).toBe( false )
    } )

    it( `reads Antigravity's bullet-less replies, not its subagent panel`, () => {
        const rule = `─`.repeat( 80 )
        const agy = ( reply, panel = [] ) => [ `> Status report`, ``, ...reply, ``, rule, `>`, rule, ...panel, ...panel.length ? [ rule ] : [], `? for shortcuts      Gemini 4 Neon · high` ].join( `\n` )
        const worker = `  ● Agent(self: Worker) · Gemini 4 Neon  Working · 3m`
        expect( replied_idle( agy( [ `  idle` ], [ worker ] ), `antigravity` ) ).toBe( true )
        expect( replied_idle( agy( [ `  Idle.` ] ), `antigravity` ) ).toBe( true )
        expect( replied_idle( agy( [ `  Two workers alive, idle otherwise.` ], [ worker ] ), `antigravity` ) ).toBe( false )
        expect( replied_idle( agy( [ `  Status:`, `  idle` ] ), `antigravity` ) ).toBe( false )
        // Every paragraph since the turn's last step counts; a step row right above is fine
        expect( replied_idle( [ `● Ran (ps)`, ``, `  Killed a stale worker.`, ``, `  idle`, rule, `>`, rule, `?` ].join( `\n` ), `antigravity` ) ).toBe( false )
        expect( replied_idle( [ `● Ran (ps)`, `▸ Thought for 3s`, `  idle`, rule, `>`, rule, `?` ].join( `\n` ), `antigravity` ) ).toBe( true )
        // A prompt's own rows: hugging its `>` row is wrap, not a reply; past a blank, the last paragraph is
        expect( replied_idle( [ `> say`, `  idle`, rule, `>`, rule, `?` ].join( `\n` ), `antigravity` ) ).toBe( false )
        expect( replied_idle( [ `> say`, `  it`, ``, `  idle`, rule, `>`, rule, `?` ].join( `\n` ), `antigravity` ) ).toBe( true )
        // The real multi-paragraph check-in as agy draws it (live 1.5.32), answered without a tool call
        const prompt = readFileSync( join( import.meta.dir, `fixtures/antigravity/check-in-prompt-1.5.32.txt` ), `utf8` ).trimEnd()
        expect( replied_idle( [ prompt, ``, `  idle`, rule, `>`, rule, `?` ].join( `\n` ), `antigravity` ) ).toBe( true )
        expect( replied_idle( [ prompt, rule, `>`, rule, `?` ].join( `\n` ), `antigravity` ) ).toBe( false )
        // Turn boundary scrolled off: no verdict
        expect( replied_idle( [ `  Fixed it.`, ``, `  idle`, rule, `>`, rule, `?` ].join( `\n` ), `antigravity` ) ).toBe( false )
        // Live: the real check-in prompt answered after a `ps` audit (agy 1.5.32, custom statusLine)
        const live = readFileSync( join( import.meta.dir, `fixtures/antigravity/check-in-idle-1.5.32.txt` ), `utf8` )
        expect( replied_idle( live, `antigravity` ) ).toBe( true )
        expect( replied_idle( live, `agy` ) ).toBe( true )
    } )

    it( `ignores Claude's agent list below the composer`, () => {
        const screen = [ `● idle`, `────`, `❯ `, `────`, `  ⏵⏵ bypass permissions on · ← for agents`, `  ● main`, `  ◯ general-purpose  Checking MTU   2m 59s` ].join( `\n` )
        expect( replied_idle( screen, `claude` ) ).toBe( true )
        expect( replied_idle( screen.replace( `● idle`, `● Two jobs alive.` ), `claude` ) ).toBe( false )
    } )

    it( `reads a whole Claude reply, skipping padding and status rows`, () => {
        const rule = `────`
        // Continuation rows belong to the bullet
        expect( replied_idle( [ `● idle`, `  Actually, a worker is stuck.`, rule, `❯ `, rule ].join( `\n` ), `claude` ) ).toBe( false )
        // Column-0 status and rule rows end it; blank padding never hides it
        expect( replied_idle( [ `● idle`, ``, `✻ Cogitated for 29s`, ``, rule, `❯ `, rule ].join( `\n` ), `claude` ) ).toBe( true )
        expect( replied_idle( [ `● idle`, ...Array( 40 ).fill( `` ), rule, `❯ `, rule ].join( `\n` ), `claude` ) ).toBe( true )
        // A numbered dialog option is not the composer
        expect( replied_idle( [ `● idle`, rule, `❯ `, rule, `Allow?`, `❯ 1. Yes`, `  2. No` ].join( `\n` ), `claude` ) ).toBe( true )
    } )

} )

describe( `check-in back-off`, () => {

    const RULE = `─`.repeat( 40 )
    const agy = reply => [ `> check in`, ``, `  ${ reply }`, ``, RULE, `>`, RULE, `  ● [12:26:18] sleep 900 running`, RULE, `? for shortcuts      Gemini 4 Hydrogen · low · 1 task(s) · /tasks` ].join( `\n` )
    const turn = ( state, started_seq, seq, status = state === `closed` ? `completed` : null ) => ( { reports_turns: true, state, started_seq, seq, status } )

    // Quiet for `wait_s`, then the check-in goes out: its text, or null
    const due = async ( { watchdog, clock }, wait_s, screen = ``, events = null ) => {
        watchdog.observe( `waiting`, screen, events )
        clock.now += wait_s * 1_000
        watchdog.observe( `waiting`, screen, events )
        await settle()
        return watchdog.take( `waiting` )
    }

    // The agent runs, prints `answer` and settles past SETTLED_MS (3 s); those
    // quiet seconds already count towards the next stretch (`harness.spent`)
    const answer = ( harness, text ) => {
        const { watchdog, clock } = harness
        watchdog.observe( `running`, `` )
        watchdog.observe( `waiting`, text )
        clock.now += 3_000
        watchdog.observe( `waiting`, text )
        harness.spent = 3
    }

    // One full round: due after `wait_s` of quiet (and not a second before), then answered
    const round = async ( harness, wait_s, text ) => {
        expect( await due( harness, wait_s - 1 - ( harness.spent ?? 0 ) ) ).toBeNull()
        expect( await due( harness, 1 ) ).toBe( CHECK_IN_NUDGE )
        answer( harness, text )
    }

    it( `adds another waiting_s after each bare-idle answer, up to 4x`, async () => {
        const harness = make_watchdog()
        for( const wait of [ 900, 1_800, 2_700, 3_600, 3_600 ] ) await round( harness, wait, `● idle\n❯ ` )
    } )

    it( `starts over when the agent did something other than answer idle`, async () => {
        const harness = make_watchdog()
        await round( harness, 900, `● idle\n❯ ` )
        await round( harness, 1_800, `● Killed two stale shells.\n❯ ` )
        await round( harness, 900, `● idle\n❯ ` )
    } )

    it( `backs off for Antigravity, whose replies carry no bullet`, async () => {
        const harness = make_watchdog( { agent: `antigravity` } )
        await round( harness, 900, agy( `idle` ) )
        await round( harness, 1_800, agy( `Restarted the stuck worker.` ) )
        await round( harness, 900, agy( `idle` ) )
    } )

    it( `needs the reply to settle for 3 s before reading it`, async () => {
        const harness = make_watchdog()
        const { watchdog, clock } = harness
        expect( await due( harness, 900 ) ).toBe( CHECK_IN_NUDGE )
        watchdog.observe( `running`, `` )
        watchdog.observe( `waiting`, `● Checking the workers…\n❯ ` )
        clock.now += 2_900
        watchdog.observe( `waiting`, `● Checking the workers…\n❯ ` )
        // Still settling: the finished answer replaces the partial one
        watchdog.observe( `waiting`, `● idle\n❯ ` )
        clock.now += 100
        watchdog.observe( `waiting`, `● idle\n❯ ` )
        // Backed off to 30 min of quiet, 3 s of which have passed
        expect( await due( harness, 1_796 ) ).toBeNull()
        expect( await due( harness, 1 ) ).toBe( CHECK_IN_NUDGE )
    } )

    it( `counts a reply that started and ended between two polls, from turn events`, async () => {
        const harness = make_watchdog()
        const { watchdog } = harness
        expect( await due( harness, 900, `● Two jobs alive.\n❯ `, turn( `closed`, 1, 2 ) ) ).toBe( CHECK_IN_NUDGE )

        // Quiet polls of the old turn, with an old idle on screen, prove nothing
        for( let tick = 0; tick < 5; tick++ ) watchdog.observe( `waiting`, `● idle\n❯ `, turn( `closed`, 1, 2 ) )
        // The pane never showed `running`: events say turn 3..4 answered
        watchdog.observe( `waiting`, `● Both jobs still needed.\n❯ `, turn( `closed`, 3, 4 ) )
        // Not idle: no back-off
        expect( await due( harness, 900, `● Both jobs still needed.\n❯ `, turn( `closed`, 3, 4 ) ) ).toBe( CHECK_IN_NUDGE )
        watchdog.observe( `waiting`, `● idle\n❯ `, turn( `closed`, 5, 6 ) )
        expect( await due( harness, 1_799, `● idle\n❯ `, turn( `closed`, 5, 6 ) ) ).toBeNull()
        expect( await due( harness, 1, `● idle\n❯ `, turn( `closed`, 5, 6 ) ) ).toBe( CHECK_IN_NUDGE )
    } )

    it( `reads a closed turn one poll after the close, once the pane caught up`, async () => {
        const harness = make_watchdog()
        const { watchdog } = harness
        expect( await due( harness, 900, `● Two jobs alive.\n❯ `, turn( `closed`, 1, 2 ) ) ).toBe( CHECK_IN_NUDGE )
        expect( watchdog.awaiting() ).toBe( true )
        // The hook beat the pane: the old idle is still drawn when the close lands
        watchdog.observe( `waiting`, `● idle\n❯ `, turn( `closed`, 3, 4 ) )
        expect( watchdog.awaiting() ).toBe( true )
        watchdog.observe( `waiting`, `● One job still needed.\n❯ `, turn( `closed`, 3, 4 ) )
        expect( watchdog.awaiting() ).toBe( false )
        // Not idle: due again after 15 min
        expect( await due( harness, 900, `● One job still needed.\n❯ `, turn( `closed`, 3, 4 ) ) ).toBe( CHECK_IN_NUDGE )
    } )

    it( `forgets an awaited reply when someone else takes the session`, async () => {
        // Web input
        const web = make_watchdog()
        expect( await due( web, 900 ) ).toBe( CHECK_IN_NUDGE )
        web.watchdog.restart()
        expect( web.watchdog.awaiting() ).toBe( false )
        answer( web, `● idle\n❯ ` )
        expect( await due( web, 897 ) ).toBe( CHECK_IN_NUDGE )

        // A keypress between judging and delivery: no nudge, and an earlier awaited reply is dropped
        let typed = null
        const typing = make_watchdog( { typed_at: async () => typed } )
        expect( await due( typing, 900 ) ).toBe( CHECK_IN_NUDGE )
        typing.watchdog.observe( `waiting`, `` )
        typing.clock.now += 900_000
        typing.watchdog.observe( `waiting`, `` )
        await settle()
        typed = typing.clock.now + 1
        expect( await typing.watchdog.take( `waiting` ) ).toBeNull()
        expect( typing.watchdog.awaiting() ).toBe( false )
    } )

    it( `settles an agy reply whose turn stays open behind background work, counting from its start`, async () => {
        const harness = make_watchdog( { agent: `antigravity` } )
        const { watchdog, clock } = harness
        expect( await due( harness, 900, agy( `Timer running.` ), turn( `open`, 2, 2 ) ) ).toBe( CHECK_IN_NUDGE )

        // Event lag: quiet polls before the new turn shows up do not count towards settling
        for( let tick = 0; tick < 5; tick++ ) {
            clock.now += 1_000
            watchdog.observe( `waiting`, agy( `Timer running.` ), turn( `open`, 2, 2 ) )
        }
        // Turn 3 starts, never closes (Stop is not fullyIdle), and no running tick is sampled;
        // its first frame is still partial, so settling early would read the wrong text
        watchdog.observe( `waiting`, agy( `Checking the timer…` ), turn( `open`, 3, 3 ) )
        clock.now += 3_000
        watchdog.observe( `waiting`, agy( `idle` ), turn( `open`, 3, 3 ) )
        // Backed off to 30 min from the check-in, 8 s of which have passed
        expect( await due( harness, 1_791, agy( `idle` ), turn( `open`, 3, 3 ) ) ).toBeNull()
        expect( await due( harness, 1, agy( `idle` ), turn( `open`, 3, 3 ) ) ).toBe( CHECK_IN_NUDGE )
    } )

    it( `never settles a permission-blocked turn, and an interrupted one is no idle answer`, async () => {
        const harness = make_watchdog()
        const { watchdog, clock } = harness
        expect( await due( harness, 900, `● idle\n❯ `, turn( `closed`, 1, 2 ) ) ).toBe( CHECK_IN_NUDGE )

        // Blocked on a dialog for a minute: not over
        watchdog.observe( `waiting`, `● idle\n❯ `, turn( `blocked`, 3, 4 ) )
        clock.now += 60_000
        watchdog.observe( `waiting`, `● idle\n❯ `, turn( `blocked`, 3, 4 ) )
        expect( watchdog.awaiting() ).toBe( true )
        // Interrupted with the old idle still on screen: over, no back-off
        watchdog.observe( `waiting`, `● idle\n❯ `, turn( `closed`, 3, 5, `interrupted` ) )
        watchdog.observe( `waiting`, `● idle\n❯ `, turn( `closed`, 3, 5, `interrupted` ) )
        expect( watchdog.awaiting() ).toBe( false )
        expect( await due( harness, 839, `● idle\n❯ `, turn( `closed`, 3, 5, `interrupted` ) ) ).toBeNull()
        expect( await due( harness, 1, `● idle\n❯ `, turn( `closed`, 3, 5, `interrupted` ) ) ).toBe( CHECK_IN_NUDGE )
    } )

} )
