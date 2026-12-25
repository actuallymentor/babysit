import { describe, it, expect } from 'bun:test'
import {
    agent_exit_status,
    publish_agent_status,
    unread_seams,
    should_fire_rule,
    start_monitor,
    AGENT_EXIT_SENTINEL,
    DEBOUNCE_MS,
    LOGOUT_RECHECK_MS,
    shows_logout,
} from '../src/babysit/monitor.js'
import { get_agent } from '../src/agents/index.js'
import { create_session_logout_handler } from '../src/cli/monitor.js'

const make_rule = ( overrides = {} ) => ( {
    on: { type: `regex`, value: /error/i },
    do: `notify_command`,
    timeout_s: null,
    last_fired_at: 0,
    ...overrides,
} )

const make_context = ( overrides = {} ) => ( {
    output: `everything fine`,
    idle_seconds: 0,
    config: { idle_timeout_s: 300 },
    ...overrides,
} )

describe( `should_fire_rule`, () => {

    describe( `non-idle rules with no timeout`, () => {

        it( `fires immediately on match`, () => {
            const rule = make_rule()
            const ctx = make_context( { output: `something error happened` } )
            expect( should_fire_rule( rule, ctx, 1_000_000 ) ).toBe( true )
        } )

        it( `does not fire when match is absent`, () => {
            const rule = make_rule()
            const ctx = make_context()
            expect( should_fire_rule( rule, ctx, 1_000_000 ) ).toBe( false )
        } )

    } )

    describe( `literal and regex rules`, () => {

        it( `fire as soon as they match, however busy the pane is`, () => {
            const rule = make_rule( { timeout_s: null } )
            const ctx = make_context( { output: `error here`, idle_seconds: 0 } )
            expect( should_fire_rule( rule, ctx, 1_000_000 ) ).toBe( true )
        } )

        it( `do not fire without a match`, () => {
            const rule = make_rule( { timeout_s: null } )
            const ctx = make_context( { output: `all good now` } )
            expect( should_fire_rule( rule, ctx, 1_000_000 ) ).toBe( false )
        } )

    } )

    describe( `idle rules`, () => {

        it( `fires when evaluate_rule says idle_seconds >= timeout`, () => {
            const rule = make_rule( {
                on: { type: `idle` },
                timeout_s: 30,
            } )
            const ctx = make_context( { idle_seconds: 30 } )
            expect( should_fire_rule( rule, ctx, 1_000_000 ) ).toBe( true )
        } )

        it( `does not double-time-gate idle rules`, () => {

            // Idle rules already use the IdleTracker for timing; no second window applies.
            const rule = make_rule( {
                on: { type: `idle` },
                timeout_s: 30,
            } )
            const ctx = make_context( { idle_seconds: 30 } )

            expect( should_fire_rule( rule, ctx, 1_000_000 ) ).toBe( true )
        } )

        it( `run_on_start fires on the first short idle, then waits the timeout`, () => {
            const rule = make_rule( {
                on: { type: `idle` },
                timeout_s: 6 * 3600,
                run_on_start: true,
            } )
            expect( should_fire_rule( rule, make_context( { idle_seconds: 10 } ), 1_000_000 ) ).toBe( false )
            expect( should_fire_rule( rule, make_context( { idle_seconds: 30 } ), 1_000_000 ) ).toBe( true )
            rule.last_fired_at = 1_000_000
            expect( should_fire_rule( rule, make_context( { idle_seconds: 600 } ), 2_000_000_000 ) ).toBe( false )
            expect( should_fire_rule( rule, make_context( { idle_seconds: 6 * 3600 } ), 2_000_000_000 ) ).toBe( true )
        } )

        it( `does not fire when idle_seconds is below the timeout`, () => {
            const rule = make_rule( {
                on: { type: `idle` },
                timeout_s: 30,
            } )
            const ctx = make_context( { idle_seconds: 10 } )
            expect( should_fire_rule( rule, ctx, 1_000_000 ) ).toBe( false )
        } )

    } )

    describe( `debounce`, () => {

        it( `suppresses re-fire within DEBOUNCE_MS`, () => {

            // Debounce is the redraw-flicker guard. Without it, a TUI redraw
            // can produce two captures in a row that both contain the match,
            // and we'd send the action twice.
            const rule = make_rule( { last_fired_at: 1_000_000 } )
            const ctx = make_context( { output: `error here` } )

            const within = 1_000_000 + DEBOUNCE_MS - 100
            expect( should_fire_rule( rule, ctx, within ) ).toBe( false )
        } )

        it( `allows re-fire after DEBOUNCE_MS has elapsed`, () => {
            const rule = make_rule( { last_fired_at: 1_000_000 } )
            const ctx = make_context( { output: `error here` } )

            const after = 1_000_000 + DEBOUNCE_MS + 100
            expect( should_fire_rule( rule, ctx, after ) ).toBe( true )
        } )

    } )

} )

describe( `publish_agent_status`, () => {

    it( `hands the unread verdict to a thread that reads transcripts`, async () => {

        const calls = []
        const thread = { judges_unread: () => true, turn_finished: () => calls.push( `finished` ), turn_started: () => calls.push( `started` ) }
        const seams = unread_seams( thread, {
            mark_idle_fn: async ( name, options ) => calls.push( [ `idle`, options ] ),
            mark_read_fn: async () => calls.push( `read` ),
        } )
        const publish = async () => true
        const step = ( agent_status, last_agent_status ) => publish_agent_status( { session_name: `babysit_one`, agent_status, last_agent_status, publish, ...seams } )

        // First look: age only, no verdict; a finish: age only, then the thread decides
        await step( `idle`, null )
        await step( `running`, `idle` )
        await step( `idle`, `running` )
        expect( calls ).toEqual( [
            [ `idle`, { finished: false, unread: false } ],
            `started`, `read`,
            [ `idle`, { finished: true, unread: false } ], `finished`,
        ] )

        // No transcript reader: the monitor keeps stamping
        expect( unread_seams( { judges_unread: () => false } ) ).toEqual( {} )
        expect( unread_seams( null ) ).toEqual( {} )

    } )


    it( `publishes transitions but skips unchanged activity`, async () => {

        const published = []
        const publish = async ( session_name, status ) => {
            published.push( [ session_name, status ] )
            return true
        }

        const running = await publish_agent_status( {
            session_name: `babysit_one`,
            agent_status: `running`,
            last_agent_status: null,
            publish,
        } )
        const unchanged = await publish_agent_status( {
            session_name: `babysit_one`,
            agent_status: `running`,
            last_agent_status: running,
            publish,
        } )
        const idle = await publish_agent_status( {
            session_name: `babysit_one`,
            agent_status: `idle`,
            last_agent_status: unchanged,
            publish,
            mark: async () => true,
        } )

        expect( published ).toEqual( [
            [ `babysit_one`, `running` ],
            [ `babysit_one`, `idle` ],
        ] )
        expect( idle ).toBe( `idle` )

    } )

    it( `clears unread when a turn starts from idle, never on a first observation or a waiting flip`, async () => {

        const cleared = []
        const clear = async session_name => cleared.push( session_name )
        const publish = async () => true

        await publish_agent_status( { session_name: `babysit_first`, agent_status: `running`, last_agent_status: null, publish, clear } )
        await publish_agent_status( { session_name: `babysit_turn`, agent_status: `running`, last_agent_status: `idle`, publish, clear } )
        await publish_agent_status( { session_name: `babysit_bg`, agent_status: `waiting`, last_agent_status: `idle`, publish, clear } )
        await publish_agent_status( { session_name: `babysit_flip`, agent_status: `running`, last_agent_status: `waiting`, publish, clear } )

        expect( cleared ).toEqual( [ `babysit_turn` ] )

    } )

    it( `retains the previous state so failed transitions are retried`, async () => {

        let attempts = 0
        const publish = async () => ++attempts > 1
        const failed = await publish_agent_status( {
            session_name: `babysit_one`,
            agent_status: `idle`,
            last_agent_status: `running`,
            publish,
            mark: async () => true,
        } )
        const retried = await publish_agent_status( {
            session_name: `babysit_one`,
            agent_status: `idle`,
            last_agent_status: failed,
            publish,
            mark: async () => true,
        } )

        expect( failed ).toBe( `running` )
        expect( retried ).toBe( `idle` )
        expect( attempts ).toBe( 2 )

    } )

    it( `stamps idle stretches, as finished turns only after running or waiting`, async () => {

        const marked = []
        const step = ( agent_status, last_agent_status ) => publish_agent_status( {
            session_name: `babysit_one`,
            agent_status,
            last_agent_status,
            publish: async () => true,
            mark: async ( name, { finished } ) => marked.push( [ last_agent_status, finished ] ),
        } )

        // First observation (fresh monitor or recovery) is not a finished turn
        await step( `idle`, null )
        await step( `idle`, `idle` )
        await step( `idle`, `running` )
        await step( `idle`, `waiting` )
        await step( `running`, `idle` )
        await step( `waiting`, `running` )

        expect( marked ).toEqual( [ [ null, false ], [ `running`, true ], [ `waiting`, true ] ] )

    } )

} )

describe( `background shell waiting`, () => {

    it( `publishes waiting and restarts the idle loop only after shells finish`, async () => {
        const original_now = Date.now
        let now = 1_000_000
        let tick = 0
        const statuses = []
        const fired = []
        const deadlines = []
        const next_turns = []
        Date.now = () => now
        try {
            await start_monitor( {
                session_name: `babysit_waiting`,
                config: { idle_timeout_s: 2 },
                rules: [ make_rule( { on: { type: `idle` }, timeout_s: 2 } ) ],
                agent: { name: `claude` },
                has_session_fn: async () => tick < 4,
                capture_pane_fn: async () => tick < 2
                    ? `❯\n⏵⏵ bypass permissions on · 1 shell · ← for agents`
                    : `❯\n? for shortcuts`,
                publish_agent_status_fn: async ( { agent_status } ) => {
                    statuses.push( agent_status )
                    return agent_status
                },
                execute_action_fn: async () => fired.push( tick ),
                write_loop_deadline_fn: value => deadlines.push( value ),
                set_next_turn_fn: async ( _, value ) => next_turns.push( value ),
                wait_fn: async () => {
                    await Promise.resolve()
                    tick++
                    now += 5_000
                },
            } )
        } finally {
            Date.now = original_now
        }
        expect( statuses ).toEqual( [ `waiting`, `waiting`, `idle`, `idle` ] )
        expect( deadlines[0] ).toBe( `idle` )
        expect( deadlines[1] ).toBe( 1_012 )
        expect( fired ).toEqual( [ 3 ] )
        // Per session for watch: the activity word, then the deadline once idle, once each
        expect( next_turns ).toEqual( [ `waiting`, 1_012 ] )
    } )

    it( `readiness sees how long a waiting pane has been still, so an abandoned turn goes stale`, async () => {
        // Escape fires no hook: the turn stays open while its shell runs on
        const original_now = Date.now
        let now = 1_000_000
        let tick = 0
        const seen = []
        Date.now = () => now
        try {
            await start_monitor( {
                session_name: `babysit_still`,
                config: { idle_timeout_s: 2 },
                rules: [],
                agent: { name: `claude` },
                launch_channel: { tick: () => {}, reports_turns: () => true, turn: () => ( { state: `open` } ), exit: () => null },
                thread: { observe: ( { activity, idle_seconds } ) => seen.push( [ activity, idle_seconds ] ), next_delivery: () => null },
                has_session_fn: async () => tick < 3,
                capture_pane_fn: async () => `❯\n⏵⏵ bypass permissions on · 1 shell · ← for agents`,
                publish_agent_status_fn: async ( { agent_status } ) => agent_status,
                write_loop_deadline_fn: () => {},
                set_next_turn_fn: async () => true,
                wait_fn: async () => {
                    await Promise.resolve()
                    tick++
                    now += 60_000
                },
            } )
        } finally {
            Date.now = original_now
        }
        expect( seen ).toEqual( [ [ `waiting`, 0 ], [ `waiting`, 60 ], [ `waiting`, 120 ] ] )
    } )

} )

describe( `named command wiring`, () => {

    it( `hands the runner to actions and reports a failed command in the thread`, async () => {
        const original_now = Date.now
        let now = 1_000_000
        let tick = 0
        const events = []
        const runner = async () => {}
        let seen_runner = null
        Date.now = () => now
        try {
            await start_monitor( {
                session_name: `babysit_cmd`,
                config: { idle_timeout_s: 2 },
                rules: [ make_rule( { on: { type: `idle` }, timeout_s: 2 } ) ],
                agent: { name: `claude` },
                command_runner: runner,
                thread: {
                    event: ( ...args ) => events.push( args ),
                    next_delivery: () => null,
                    judges_unread: () => false,
                    on_user_input: () => {},
                    deliver: () => {},
                    observe: () => {},
                    turn_finished: () => {},
                    turn_started: () => {},
                },
                has_session_fn: async () => tick < 3,
                capture_pane_fn: async () => `❯\n? for shortcuts`,
                publish_agent_status_fn: async ( { agent_status } ) => agent_status,
                execute_action_fn: async ( target, action, config, options ) => {
                    seen_runner = options.run_command
                    options.on_command_failed( `notify`, `exit 1` )
                },
                write_loop_deadline_fn: () => {},
                set_next_turn_fn: async () => {},
                wait_fn: async () => {
                    await Promise.resolve()
                    tick++
                    now += 5_000
                },
            } )
        } finally {
            Date.now = original_now
        }
        expect( seen_runner ).toBe( runner )
        const failure = events.find( ( [ type, text ] ) => type === `rule` && text === `Command notify failed: exit 1` )
        expect( failure?.[2] ).toEqual( { on: `command`, command: `notify` } )
    } )

} )

describe( `supervised agent exit`, () => {

    const sentinel = `9d057b50-c4be-430b-b41d-a2c574487afa`

    it( `recognises only complete, valid entrypoint markers`, () => {
        expect( agent_exit_status( `${ AGENT_EXIT_SENTINEL }:${ sentinel }:0`, sentinel ) ).toBe( 0 )
        expect( agent_exit_status( `before\r\n${ AGENT_EXIT_SENTINEL }:${ sentinel }:143\r\nafter`, sentinel ) ).toBe( 143 )
        expect( agent_exit_status( `${ AGENT_EXIT_SENTINEL }:${ sentinel }:999`, sentinel ) ).toBeNull()
        expect( agent_exit_status( `prefix-${ AGENT_EXIT_SENTINEL }:${ sentinel }:0`, sentinel ) ).toBeNull()
        expect( agent_exit_status( `${ AGENT_EXIT_SENTINEL }:forged:0`, sentinel ) ).toBeNull()
        expect( agent_exit_status( `${ AGENT_EXIT_SENTINEL }:${ sentinel }:0` ) ).toBeNull()
    } )

    it( `captures the native session id before releasing tmux and cleanup`, async () => {
        const events = []
        const native_id = `00000000-0000-4000-8000-000000000001`

        await start_monitor( {
            session_name: `babysit_test`,
            config: { idle_timeout_s: 300 },
            rules: [],
            agent: { session_id_pattern: /session: ([0-9a-f-]+)/i },
            agent_exit_sentinel: sentinel,
            on_session_id: id => events.push( [ `session`, id ] ),
            on_exit: async () => events.push( [ `cleanup` ] ),
            has_session_fn: async () => true,
            capture_pane_fn: async () => `session: ${ native_id }\n${ AGENT_EXIT_SENTINEL }:${ sentinel }:0`,
            kill_session_fn: async session_name => events.push( [ `kill`, session_name ] ),
            publish_agent_status_fn: async ( { agent_status } ) => agent_status,
            write_loop_deadline_fn: value => events.push( [ `deadline`, value ] ),
            wait_fn: async () => {
                throw new Error( `monitor should not poll after the exit marker` )
            },
        } )

        expect( events ).toEqual( [
            [ `session`, native_id ],
            [ `deadline`, `idle` ],
            [ `kill`, `babysit_test` ],
            [ `cleanup` ],
        ] )
    } )

} )

describe( `logout screen trigger`, () => {

    const claude = get_agent( `claude` )
    const logged_out = `⏺ working\n  ⎿  Not logged in · Please run /login\n\n> `

    it( `matches only the agent's own phrasing near the bottom of the pane`, () => {
        expect( shows_logout( logged_out, claude ) ).toBe( true )
        expect( shows_logout( `Please run /login\n${ `line\n`.repeat( 40 ) }`, claude ) ).toBe( false )
        expect( shows_logout( logged_out, get_agent( `opencode` ) ) ).toBe( false )
        expect( shows_logout( `401 Unauthorized`, get_agent( `codex` ) ) ).toBe( true )
    } )

    it( `requests a check, then re-asks only after the cooldown`, async () => {
        const requests = []
        let ticks = 0
        const real_now = Date.now
        let clock = real_now()
        Date.now = () => clock

        try {
            await start_monitor( {
                session_name: `babysit_test`,
                config: { idle_timeout_s: 300 },
                rules: [],
                agent: claude,
                on_logout_screen: name => requests.push( name ),
                has_session_fn: async () => ticks++ < 4,
                capture_pane_fn: async () => logged_out,
                publish_agent_status_fn: async ( { agent_status } ) => agent_status,
                write_loop_deadline_fn: () => {},
                on_exit: async () => {},
                wait_fn: async () => {
                    clock += ticks === 2 ? LOGOUT_RECHECK_MS : 1_000
                },
            } )
        } finally {
            Date.now = real_now
        }

        expect( requests ).toEqual( [ `claude`, `claude` ] )
    } )

    describe( `session logout handler`, () => {

        const session = { babysit_id: `20261010-120000-abc` }

        it( `re-stages the host login, then asks the host for a verdict`, async () => {

            const seen = { restaged: [], checks: [] }
            const handle = create_session_logout_handler( session, {
                restage: async name => seen.restaged.push( name ),
                request_check: name => seen.checks.push( name ),
            } )

            await handle( `claude` )

            expect( seen.restaged ).toEqual( [ `claude` ] )
            expect( seen.checks ).toEqual( [ `claude` ] )

        } )

        it( `still asks for the check when re-staging fails`, async () => {

            const checks = []
            const handle = create_session_logout_handler( session, {
                restage: async () => {
                    throw new Error( `docker unavailable` )
                },
                request_check: name => checks.push( name ),
            } )

            await handle( `codex` )

            expect( checks ).toEqual( [ `codex` ] )

        } )

    } )

} )

describe( `web bridge coordination`, () => {

    it( `discovers a bridge enabled after launch and retries an unavailable bridge`, async () => {
        let ticks = 0
        let attempts = 0
        const capture_targets = []
        const published = []
        const bridge = {
            tmux_target: `%19`,
            publish: async snapshot => published.push( snapshot.output ),
            process_requests: async () => ( { sent: false } ),
            close: async () => published.push( `closed` ),
        }

        await start_monitor( {
            session_name: `babysit_late`, config: {}, rules: [],
            open_web_bridge_fn: async () => ++attempts === 3 ? bridge : null,
            has_session_fn: async () => ++ticks <= 4,
            capture_pane_fn: async target => {
                capture_targets.push( target ); return `ready`
            },
            publish_agent_status_fn: async ( { agent_status } ) => agent_status,
            write_loop_deadline_fn: () => null,
            wait_fn: async () => null,
        } )

        expect( attempts ).toBe( 3 )
        expect( capture_targets ).toEqual( [ `babysit_late`, `babysit_late`, `%19`, `%19` ] )
        expect( published ).toEqual( [ `ready`, `ready`, `closed` ] )
    } )


    it( `keeps publishing and taking web input while an action runs`, async () => {
        const published = []
        let requests = 0
        let action_done
        let alive_checks = 0
        let wait_count = 0
        const capture_targets = []
        const action_targets = []

        const action = new Promise( resolve => {
            action_done = resolve
        } )
        const web_bridge = {
            publish: async ( { output } ) => published.push( output ),
            process_requests: async () => {
                requests += 1
                return { sent: false, processed: 0 }
            },
            close: async () => published.push( `closed` ),
            tmux_target: `%42`,
        }

        await start_monitor( {
            session_name: `babysit_test`,
            config: { idle_timeout_s: 300 },
            rules: [ make_rule() ],
            agent: null,
            web_bridge,
            has_session_fn: async () => ++alive_checks <= 2,
            capture_pane_fn: async target => {
                capture_targets.push( target )
                return `error`
            },
            publish_agent_status_fn: async ( { agent_status } ) => agent_status,
            execute_action_fn: async target => {
                action_targets.push( target )
                return action
            },
            write_loop_deadline_fn: () => null,
            wait_fn: async () => {
                wait_count += 1
                if( wait_count === 2 ) action_done()
            },
        } )

        expect( published ).toEqual( [ `error`, `error`, `closed` ] )
        expect( requests ).toBe( 2 )
        expect( capture_targets ).toEqual( [ `%42`, `%42` ] )
        expect( action_targets ).toEqual( [ `%42` ] )
    } )

    it( `defers web input during control polls while still publishing`, async () => {
        let checks = 0
        let requests = 0
        const published = []
        const control_bridge = { revision: 0, busy: true, applying: false, tick() {}, async close() {} }
        await start_monitor( {
            session_name: `babysit_test`, config: {}, rules: [],
            control_bridge,
            web_bridge: {
                publish: async ( { output } ) => published.push( output ),
                process_requests: async () => {
                    requests++; return { sent: true } 
                },
                close: async () => {},
            },
            has_session_fn: async () => ++checks <= 2,
            capture_pane_fn: async () => `ready`,
            publish_agent_status_fn: async ( { agent_status } ) => agent_status,
            write_loop_deadline_fn: () => null,
            wait_fn: async () => {
                control_bridge.busy = false 
            },
        } )
        expect( published ).toEqual( [ `ready`, `ready` ] )
        expect( requests ).toBe( 1 )
    } )

    it( `does not run a rule against a screen captured before a control finishes`, async () => {
        let alive_checks = 0
        let action_count = 0
        const control_bridge = { revision: 0, busy: true, tick() {}, async close() {} }
        await start_monitor( {
            session_name: `babysit_test`,
            config: { idle_timeout_s: 300 },
            rules: [ make_rule() ],
            agent: null,
            control_bridge,
            web_bridge: {
                tmux_target: `%7`,
                publish: async () => {
                    control_bridge.revision++; control_bridge.busy = false 
                },
                process_requests: async () => ( { sent: false } ),
                close: async () => {},
            },
            has_session_fn: async () => ++alive_checks <= 1,
            capture_pane_fn: async () => `error`,
            publish_agent_status_fn: async ( { agent_status } ) => agent_status,
            execute_action_fn: async () => {
                action_count++ 
            },
            write_loop_deadline_fn: () => null,
            wait_fn: async () => null,
        } )
        expect( action_count ).toBe( 0 )
    } )

    it( `does not match a second rule against the screen captured as an action finishes`, async () => {
        let action_done
        let publish_count = 0
        let alive_checks = 0
        let action_count = 0
        const action = new Promise( resolve => {
            action_done = resolve
        } )
        const web_bridge = {
            tmux_target: `%7`,
            publish: async () => {
                publish_count += 1
                if( publish_count === 2 ) {
                    action_done()
                    await action
                    await Promise.resolve()
                }
            },
            process_requests: async () => ( { sent: false, processed: 0 } ),
            close: async () => null,
        }

        await start_monitor( {
            session_name: `babysit_test`,
            config: { idle_timeout_s: 300 },
            rules: [ make_rule(), make_rule() ],
            agent: null,
            web_bridge,
            has_session_fn: async () => ++alive_checks <= 2,
            capture_pane_fn: async () => `error`,
            publish_agent_status_fn: async ( { agent_status } ) => agent_status,
            execute_action_fn: async () => {
                action_count += 1
                return action
            },
            write_loop_deadline_fn: () => null,
            wait_fn: async () => null,
        } )

        expect( action_count ).toBe( 1 )
    } )

} )

describe( `session liveness`, () => {

    const run_monitor = async alive => {
        let checks = 0
        let exits = 0
        await start_monitor( {
            session_name: `babysit_test`, config: {}, rules: [], agent: null,
            has_session_fn: async () => alive[ checks++ ] ?? false,
            capture_pane_fn: async () => `working`,
            publish_agent_status_fn: async ( { agent_status } ) => agent_status,
            write_loop_deadline_fn: () => null,
            on_exit: async () => exits++,
            wait_fn: async () => {},
        } )
        return { checks, exits }
    }

    it( `survives a transient has-session miss`, async () => {
        // Live, one blip, live again, then really gone
        const { checks, exits } = await run_monitor( [ true, false, true ] )
        expect( checks ).toBe( 3 + 5 )
        expect( exits ).toBe( 1 )
    } )

    it( `ends once every confirmation check misses`, async () => {
        const { checks, exits } = await run_monitor( [] )
        expect( checks ).toBe( 5 )
        expect( exits ).toBe( 1 )
    } )

} )

describe( `launch events in the monitor`, () => {

    // A still Claude pane with no idle-only control: pane alone reads idle
    const quiet = `● Reading files\n❯ \n  ⏵⏵ bypass permissions on (shift+tab to cycle)`

    const fake_channel = ( { turn = null, reports_turns = true, identity = null, exit = null } = {} ) => ( {
        ticks: [],
        tick( options ) { this.ticks.push( options?.eager || false ) },
        turn: () => turn,
        reports_turns: () => reports_turns,
        identity: () => identity,
        exit: () => exit,
        last_seq: () => 0,
        set( next ) { turn = next },
    } )

    // Runs `ticks` monitor ticks, 10s apart, over a still pane
    const run = async ( { launch_channel, ticks = 6, on_tick = null, capture = quiet, agent = { name: `claude` }, ...rest } ) => {
        const original_now = Date.now
        let now = 1_000_000
        let tick = 0
        const statuses = []
        const fired = []
        Date.now = () => now
        try {
            await start_monitor( {
                session_name: `babysit_events`,
                config: { idle_timeout_s: 30 },
                rules: [ make_rule( { on: { type: `idle` }, timeout_s: 30 } ) ],
                agent,
                launch_channel,
                has_session_fn: async () => tick < ticks,
                capture_pane_fn: async () => capture,
                publish_agent_status_fn: async ( { agent_status } ) => {
                    statuses.push( agent_status )
                    return agent_status
                },
                execute_action_fn: async ( target, action, config, options ) => fired.push( [ tick, options.launch_channel === launch_channel ] ),
                write_loop_deadline_fn: () => null,
                set_next_turn_fn: async () => true,
                kill_session_fn: async () => {},
                wait_fn: async () => {
                    await Promise.resolve()
                    tick++
                    now += 10_000
                    on_tick?.( tick, launch_channel )
                },
                ...rest,
            } )
        } finally {
            Date.now = original_now
        }
        return { statuses, fired }
    }

    it( `an open turn holds idle rules through a still pane until it goes stale`, async () => {
        const launch_channel = fake_channel( { turn: { state: `open` } } )
        const { statuses, fired } = await run( { launch_channel, ticks: 16 } )
        // Running for OPEN_TURN_STALE_S (120s) of stillness, then pane fallback
        expect( statuses.slice( 0, 12 ).every( status => status === `running` ) ).toBe( true )
        expect( statuses ).toContain( `idle` )
        expect( fired.length ).toBeGreaterThan( 0 )
        expect( fired[ 0 ][ 0 ] ).toBeGreaterThanOrEqual( 12 )
        // The segment action gets the channel; the monitor polls it eagerly while running
        expect( fired[ 0 ][ 1 ] ).toBe( true )
        expect( launch_channel.ticks.slice( 1, 4 ) ).toEqual( [ true, true, true ] )
    } )

    it( `a completed turn releases the idle rule at its normal pane timing`, async () => {
        const launch_channel = fake_channel( { turn: { state: `open` } } )
        const { fired } = await run( { launch_channel, on_tick: ( tick, channel ) => tick === 2 && channel.set( { state: `closed`, status: `completed` } ) } )
        // Quiet since tick 0: the 30s idle rule fires as soon as events stop holding it
        expect( fired[ 0 ][ 0 ] ).toBe( 3 )
    } )

    it( `hands the watchdog each tick's turn events, or null without them`, async () => {
        const seen = []
        const watchdog = { observe: ( status, screen, turn ) => seen.push( turn ), take: async () => null, restart: () => {} }
        await run( { launch_channel: fake_channel( { turn: { state: `closed`, started_seq: 3, seq: 4 } } ), ticks: 2, watchdog } )
        expect( seen[ 0 ] ).toEqual( { state: `closed`, started_seq: 3, seq: 4, reports_turns: true } )
        seen.length = 0
        await run( { launch_channel: fake_channel( { reports_turns: false } ), ticks: 2, watchdog } )
        expect( seen[ 0 ] ).toBeNull()
    } )

    it( `without events (old container) the pane alone decides, unchanged`, async () => {
        for( const launch_channel of [ null, fake_channel(), fake_channel( { turn: { state: `open` }, reports_turns: false } ) ] ) {
            const { statuses, fired } = await run( { launch_channel } )
            expect( statuses[ 0 ] ).toBe( `running` )
            expect( statuses[ 1 ] ).toBe( `idle` )
            expect( fired[ 0 ][ 0 ] ).toBe( 3 )
        }
    } )

    it( `a structured identity skips session-id scraping; the exit event ends the session`, async () => {
        const seen = []
        const exits = []
        const launch_channel = fake_channel( { identity: { session_id: `structured` } } )
        await run( {
            launch_channel, ticks: 3, rules: [],
            capture: `session: 00000000-0000-4000-8000-000000000001`,
            agent: { name: `claude`, session_id_pattern: /session: ([0-9a-f-]+)/i },
            on_session_id: id => seen.push( id ),
            on_tick: ( tick, channel ) => {
                if( tick === 1 ) channel.exit = () => ( { exit_status: 0 } )
            },
            on_exit: async ( { exit_status } ) => exits.push( exit_status ),
        } )
        expect( seen ).toEqual( [] )
        expect( exits ).toEqual( [ 0 ] )
    } )

} )
