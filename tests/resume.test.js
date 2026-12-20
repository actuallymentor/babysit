import { describe, it, expect, beforeEach, afterEach } from 'bun:test'
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import {
    cmd_resume,
    is_monitor_alive,
    is_resume_listing,
    merge_resume_flags,
    print_resumable_sessions_table,
    resolve_numbered_resume,
    resolve_resume_target,
    select_resumable_sessions,
} from '../src/cli/resume.js'
import {
    cmd_start,
    cleanup_failed_launch_credentials,
    resolve_agent_resume_target,
    resolve_session_display_name,
    resolve_stored_agent_resume_session,
    should_ignore_host_agent_context,
    should_send_initial_prompt,
} from '../src/cli/start.js'
import { parse_args } from '../src/cli/parse.js'
import { resolve_current_session } from '../src/sessions/recovery.js'
import { generate_session_id } from '../src/sessions/store.js'

// Build realistic metadata without touching the developer's session registry.
const make_session = ( pwd ) => {

    const id = generate_session_id()
    return {
        babysit_id: id,
        agent: `claude`,
        agent_session_id: null,
        // Pretend the original session's tmux name died so the resume path
        // takes the "restart with resume flag" branch. The branch chdirs to
        // session.pwd before delegating to cmd_start.
        tmux_session: `babysit_dead_${ id }`,
        pwd,
        modifiers: [ `yolo` ],
        creds_tmpfile: null,
        started_at: new Date().toISOString(),
    }

}

const capture_console = async ( fn ) => {

    const original_log = console.log
    const lines = []

    console.log = ( line = `` ) => lines.push( String( line ) )

    try {
        await fn()
    } finally {
        console.log = original_log
    }

    return lines.join( `\n` )

}

describe( `cmd_resume session listing`, () => {

    const sessions = [
        {
            babysit_id: `20260804-120000-c0de`,
            name: `session registry`,
            agent: `codex`,
            agent_session_id: `019fcd12-c0de-7000-8000-000000000001`,
            pwd: `/workspace/codex-project`,
            started_at: `2026-08-04T12:00:00.000Z`,
        },
        {
            babysit_id: `20260803-120000-c1a0`,
            name: null,
            agent: `claude`,
            agent_session_id: `019fc7ec-c1a0-7000-8000-000000000002`,
            pwd: `/workspace/claude-project`,
            started_at: `2026-08-03T12:00:00.000Z`,
        },
        {
            babysit_id: `20260802-120000-babe`,
            name: null,
            agent: `codex`,
            agent_session_id: null,
            pwd: `/workspace/legacy-project`,
            started_at: `2026-08-02T12:00:00.000Z`,
        },
    ]

    it( `lists every session when the current workspace has no history`, async () => {

        let rendered_sessions = null
        let rendered_options = null
        let start_called = false

        await cmd_resume( { session_id: null }, {
            list_stored_sessions_fn: () => sessions,
            print_sessions: ( value, options ) => {
                rendered_sessions = value
                rendered_options = options
            },
            get_cwd: () => `/workspace/untracked-project`,
            start: async () => {
                start_called = true
            },
        } )

        expect( rendered_sessions ).toEqual( sessions )
        expect( rendered_options ).toEqual( { workspace: null, total: sessions.length } )
        expect( start_called ).toBe( false )

    } )

    it( `lists only sessions from the current workspace by default`, async () => {

        let rendered_sessions = null
        let rendered_options = null

        await cmd_resume( { session_id: null }, {
            list_stored_sessions_fn: () => sessions,
            print_sessions: ( value, options ) => {
                rendered_sessions = value
                rendered_options = options
            },
            get_cwd: () => `/workspace/claude-project/`,
        } )

        expect( rendered_sessions ).toEqual( [ sessions[1] ] )
        expect( rendered_options ).toEqual( { workspace: `/workspace/claude-project`, total: 1 } )

    } )

    it( `lists every workspace when --all is provided`, async () => {

        let rendered_sessions = null
        let rendered_options = null

        await cmd_resume( { session_id: null, flags: { all: true } }, {
            list_stored_sessions_fn: () => sessions,
            print_sessions: ( value, options ) => {
                rendered_sessions = value
                rendered_options = options
            },
            get_cwd: () => `/workspace/claude-project`,
        } )

        expect( rendered_sessions ).toEqual( sessions )
        expect( rendered_options ).toEqual( { workspace: null, all: true, total: sessions.length } )

    } )

    it( `shows ten rows by default, -n rows on request, and every row with --all`, async () => {

        const many = Array.from( { length: 14 }, ( _, index ) => ( { ...sessions[0], babysit_id: `many-${ index }` } ) )
        const render = async flags => {
            let rendered = null
            await cmd_resume( { session_id: null, flags }, {
                list_stored_sessions_fn: () => many,
                print_sessions: ( value, options ) => {
                    rendered = { count: value.length, total: options.total } 
                },
                get_cwd: () => `/workspace/codex-project`,
            } )
            return rendered
        }

        expect( await render( {} ) ).toEqual( { count: 10, total: 14 } )
        expect( await render( { limit: 3 } ) ).toEqual( { count: 3, total: 14 } )
        expect( await render( { all: true } ) ).toEqual( { count: 14, total: 14 } )
        expect( await render( { all: true, limit: 2 } ) ).toEqual( { count: 2, total: 14 } )

    } )

    it( `keeps history numbers aligned with the truncated listing`, () => {

        const many = Array.from( { length: 14 }, ( _, index ) => ( { ...sessions[0], babysit_id: `many-${ index }` } ) )
        const cmd = resolve_numbered_resume( { session_id: `12`, flags: {} }, {
            list_stored_sessions_fn: () => many,
            get_cwd: () => `/workspace/codex-project`,
        } )

        expect( cmd.session_id ).toBe( `many-11` )

    } )

    it( `hides pruned clone sessions from resume history`, async () => {

        let rendered_sessions = null
        const pruned = {
            ...sessions[0],
            babysit_id: `pruned-clone`,
            clone_path: `/home/user/.babysit/clones/pruned-clone`,
            clone_pruned_at: `2026-09-04T12:00:00.000Z`,
        }

        await cmd_resume( { session_id: null, flags: { all: true } }, {
            list_stored_sessions_fn: () => [ pruned, ...sessions ],
            print_sessions: value => {
                rendered_sessions = value
            },
        } )

        expect( rendered_sessions ).toEqual( sessions )

    } )

    it( `explains when an explicitly selected clone was pruned`, async () => {

        const pruned = {
            ...sessions[0],
            clone_path: `/home/user/.babysit/clones/pruned-clone`,
            clone_pruned_at: `2026-09-04T12:00:00.000Z`,
        }

        await expect( cmd_resume( { session_id: pruned.babysit_id }, {
            load_session_fn: () => pruned,
        } ) ).rejects.toThrow( `Clone workspace was pruned at 2026-09-04T12:00:00.000Z` )

    } )

    it( `keeps every matching launch from the current workspace`, () => {

        const duplicate_workspace_session = {
            ...sessions[0],
            babysit_id: `20260801-120000-f00d`,
            pwd: `/workspace/claude-project`,
        }

        expect( select_resumable_sessions(
            [ ...sessions, duplicate_workspace_session ],
            `/workspace/claude-project`
        ) ).toEqual( [ sessions[1], duplicate_workspace_session ] )

    } )

    it( `does not mistake an explicit-agent resume for a local history listing`, () => {

        expect( is_resume_listing( {
            verb: `resume`,
            agent: null,
            session_id: null,
        } ) ).toBe( true )
        expect( is_resume_listing( {
            verb: `resume`,
            agent: `claude`,
            session_id: null,
        } ) ).toBe( false )
        expect( is_resume_listing( {
            verb: `resume`,
            agent: null,
            session_id: `baby-1`,
        } ) ).toBe( false )

    } )

    it( `prints canonical Babysit ids beside captured native agent ids`, async () => {

        const output = await capture_console( async () => {
            print_resumable_sessions_table( sessions )
        } )

        expect( output ).toContain( `Resumable babysit sessions:` )
        expect( output ).toContain( `BABYSIT ID` )
        expect( output ).toContain( `AGENT SESSION ID` )
        expect( output ).toContain( `20260804-120000-c0de` )
        expect( output ).toContain( `019fcd12-c0de-7000-8000-000000000001` )
        expect( output ).toContain( `codex` )
        expect( output ).toContain( `20260803-120000-c1a0` )
        expect( output ).toContain( `019fc7ec-c1a0-7000-8000-000000000002` )
        expect( output ).toContain( `claude` )
        expect( output ).toContain( `20260802-120000-babe` )
        expect( output ).toContain( `Resume one with: babysit resume <number|babysit_id>` )

    } )

    it( `shows a clone's active workspace path`, async () => {

        const output = await capture_console( async () => {
            print_resumable_sessions_table( [ {
                babysit_id: `clone-session`,
                name: null,
                agent: `codex`,
                agent_session_id: `native-clone`,
                pwd: `/projects/original`,
                clone_path: `/home/user/.babysit/clones/clone-session`,
                started_at: `2026-09-03T12:00:00.000Z`,
            } ] )
        } )

        expect( output ).toContain( `/home/user/.babysit/clones/clone-session` )
        expect( output ).not.toContain( `/projects/original` )

    } )

    it( `labels workspace-filtered output and exposes the --all escape hatch`, async () => {

        const output = await capture_console( async () => {
            print_resumable_sessions_table( [ sessions[1] ], {
                workspace: `/workspace/claude-project`,
            } )
        } )

        expect( output ).toContain( `Resumable babysit sessions for /workspace/claude-project:` )
        expect( output ).toContain( `Show every workspace with: babysit resume --all` )

    } )

    it( `says how many rows were hidden and how to see more`, async () => {

        const output = await capture_console( async () => {
            print_resumable_sessions_table( [ sessions[0] ], { total: 12 } )
        } )

        expect( output ).toContain( `Showing 1 of 12. Show all 12 rows: babysit resume -n 12` )

    } )

    it( `prints a clear empty state`, async () => {

        const output = await capture_console( async () => {
            print_resumable_sessions_table( [] )
        } )

        expect( output ).toBe( `No resumable babysit sessions.` )

    } )

    it( `renders null legacy timestamps as unknown instead of the Unix epoch`, async () => {

        const output = await capture_console( async () => {
            print_resumable_sessions_table( [ {
                babysit_id: `legacy`,
                agent: `claude`,
                started_at: null,
            } ] )
        } )

        expect( output ).toContain( `unknown` )
        expect( output ).not.toContain( `1970-01-01` )

    } )

} )

describe( `cmd_resume cwd handling`, () => {

    let original_cwd
    let temp_workspace

    beforeEach( () => {
        original_cwd = process.cwd()
        temp_workspace = mkdtempSync( join( tmpdir(), `babysit-resume-test-` ) )
    } )

    afterEach( () => {
        // Restore cwd no matter what happened, then clean up
        try {
            process.chdir( original_cwd )
        } catch { /* best effort */ }
        rmSync( temp_workspace, { recursive: true, force: true } )
    } )

    it( `chdirs to session.pwd before delegating to cmd_start`, async () => {

        // Seed a session whose pwd is the temp workspace; we run cmd_resume
        // from a different cwd and assert it ends up in temp_workspace before
        // cmd_start picks up babysit.yaml.
        const session = make_session( temp_workspace )

        // Place a marker babysit.yaml in temp_workspace so we can verify that
        // load_config inside cmd_start would find it (cmd_start uses cwd).
        writeFileSync( join( temp_workspace, `babysit.yaml` ), `config: {}\nbabysit: []\n` )

        // Stand somewhere else so the chdir is observable
        const elsewhere = mkdtempSync( join( tmpdir(), `babysit-resume-elsewhere-` ) )
        process.chdir( elsewhere )

        let start_cwd = null

        await cmd_resume( {
            session_id: session.babysit_id,
            flags: { yolo: false, sandbox: false, mudbox: false, loop: false },
            passthrough: [],
        }, {
            load_session_fn: id => id === session.babysit_id ? session : null,
            start: async () => {
                start_cwd = process.cwd()
            },
        } )

        // Process cwd should now be the seeded session's pwd before the start
        // delegate sees the resumed command.
        expect( process.cwd() ).toBe( temp_workspace )
        expect( start_cwd ).toBe( temp_workspace )

        // Cleanup
        rmSync( elsewhere, { recursive: true, force: true } )

    } )

    it( `warns and skips chdir when session.pwd no longer exists`, async () => {

        // Park the test in a throwaway dir so cmd_start (called by cmd_resume)
        // doesn't drop a default babysit.yaml into the source tree when it
        // fails to run docker. The test only cares that the chdir did NOT
        // jump to the ghost path; everything after that is best-effort.
        const safe_cwd = mkdtempSync( join( tmpdir(), `babysit-safe-` ) )
        process.chdir( safe_cwd )

        // Seed a session pointing at a since-deleted directory
        const ghost_pwd = join( tmpdir(), `babysit-ghost-${ Date.now() }` )
        mkdirSync( ghost_pwd )
        const session = make_session( ghost_pwd )
        rmSync( ghost_pwd, { recursive: true, force: true } )

        await cmd_resume( {
            session_id: session.babysit_id,
            flags: { yolo: false, sandbox: false, mudbox: false, loop: false },
            passthrough: [],
        }, {
            load_session_fn: id => id === session.babysit_id ? session : null,
            start: async () => {},
        } )

        // We should NOT have chdir'd into the ghost path
        expect( process.cwd() ).not.toBe( ghost_pwd )

        rmSync( safe_cwd, { recursive: true, force: true } )

    } )

    it( `restores a clone workspace while retaining original session metadata`, async () => {

        const original_workspace = mkdtempSync( join( tmpdir(), `babysit-original-` ) )
        const session = {
            ...make_session( original_workspace ),
            clone_path: temp_workspace,
            clone_id: `clone-id`,
            modifiers: [ `clone` ],
        }
        let resumed_command = null

        await cmd_resume( {
            session_id: session.babysit_id,
            flags: {},
            passthrough: [],
        }, {
            load_session_fn: () => session,
            has_session_fn: async () => false,
            start: async command => {
                resumed_command = command
            },
        } )

        expect( process.cwd() ).toBe( temp_workspace )
        expect( resumed_command.stored_session ).toBe( session )
        expect( resumed_command.flags.clone ).toBe( true )

        rmSync( original_workspace, { recursive: true, force: true } )

    } )

    it( `lets a restart's menu switches replace the stored ones`, async () => {

        const session = { ...make_session( temp_workspace ), modifiers: [ `yolo`, `adb` ] }
        let resumed_command = null

        await cmd_resume( {
            session_id: session.babysit_id,
            flags: {},
            modes: { yolo: false, adb: false, docker: true },
            passthrough: [],
        }, {
            load_session_fn: () => session,
            has_session_fn: async () => false,
            start: async command => {
                resumed_command = command
            },
        } )

        expect( resumed_command.flags ).toMatchObject( { yolo: false, adb: false, docker: true } )
        expect( resumed_command.modes ).toEqual( { yolo: false, adb: false, docker: true } )

    } )

    it( `fails rather than recreating a missing clone`, async () => {

        const missing_clone = join( tmpdir(), `babysit-missing-clone-${ Date.now() }` )
        const session = {
            ...make_session( temp_workspace ),
            clone_path: missing_clone,
            modifiers: [ `clone` ],
        }

        await expect( cmd_resume( {
            session_id: session.babysit_id,
            flags: {},
        }, {
            load_session_fn: () => session,
            has_session_fn: async () => false,
        } ) ).rejects.toThrow( `Session workspace no longer exists` )

    } )

} )

describe( `cmd_resume live isolation`, () => {

    const live_session = modifiers => ( {
        babysit_id: `20260807-120000-live`,
        agent: `claude`,
        tmux_session: `babysit-live`,
        modifiers,
    } )

    it( `refuses to attach when isolation is newly requested for a live session`, async () => {

        let opened = false

        await expect( cmd_resume( {
            session_id: `20260807-120000-live`,
            flags: { ignore_host_agents_md: true },
        }, {
            load_session_fn: () => live_session( [] ),
            has_session_fn: async () => true,
            open_session: async () => {
                opened = true
            },
        } ) ).rejects.toThrow( `cannot be applied to an already-running session` )

        expect( opened ).toBe( false )

    } )

    it( `attaches when the live session was already isolated`, async () => {

        let opened_session = null

        await cmd_resume( {
            session_id: `20260807-120000-live`,
            flags: { ignore_host_agents_md: true },
        }, {
            load_session_fn: () => live_session( [ `ignore-host-agents-md` ] ),
            has_session_fn: async () => true,
            open_session: async command => {
                opened_session = command.session_id
            },
        } )

        expect( opened_session ).toBe( `babysit-live` )

    } )

} )

describe( `cmd_resume live clone recovery`, () => {

    const clone_session = {
        babysit_id: `20260903-120000-clone`,
        agent: `codex`,
        tmux_session: `babysit-clone-live`,
        pwd: `/workspace/original`,
        clone_path: `/tmp/clone`,
        modifiers: [ `clone` ],
        monitor_pid: 123,
        monitor_token: `monitor-token`,
    }

    it( `restarts a dead clone monitor before attaching`, async () => {

        const calls = []

        await cmd_resume( {
            session_id: clone_session.babysit_id,
            flags: {},
        }, {
            load_session_fn: () => clone_session,
            has_session_fn: async () => true,
            monitor_is_alive: () => false,
            spawn_monitor: async ( id, token ) => {
                calls.push( [ `spawn`, id, token ] )
                return 456
            },
            update_session_fn: ( id, updates ) => calls.push( [ `update`, id, updates ] ),
            open_session: async command => calls.push( [ `open`, command ] ),
        } )

        expect( calls ).toEqual( [
            [ `spawn`, clone_session.babysit_id, clone_session.monitor_token ],
            [ `update`, clone_session.babysit_id, { monitor_pid: 456 } ],
            [ `open`, { session_id: clone_session.tmux_session } ],
        ] )

    } )

    it( `does not add clone mode to a non-clone conversation`, async () => {
        await expect( cmd_resume( {
            session_id: clone_session.babysit_id,
            flags: { clone: true },
        }, {
            load_session_fn: () => ( { ...clone_session, clone_path: null, modifiers: [] } ),
        } ) ).rejects.toThrow( `cannot be added while resuming a non-clone session` )
    } )

    it( `checks persisted monitor pids and rejects reused processes`, () => {
        expect( is_monitor_alive( 123, null, { kill: ( pid, signal ) => {
            expect( [ pid, signal ] ).toEqual( [ 123, 0 ] )
        } } ) ).toBe( true )
        expect( is_monitor_alive( null ) ).toBe( false )
        expect( is_monitor_alive( 123, null, {
            kill: () => {
                throw new Error( `missing` )
            },
        } ) ).toBe( false )
        expect( is_monitor_alive( 123, `expected-token`, {
            kill: () => {},
            read_command: () => `node babysit __monitor session expected-token`,
        } ) ).toBe( true )
        expect( is_monitor_alive( 123, `expected-token`, {
            kill: () => {},
            read_command: () => `unrelated process`,
        } ) ).toBe( false )
    } )

} )

describe( `merge_resume_flags`, () => {

    it( `keeps logging disabled when resume did not pass --log`, () => {

        const flags = merge_resume_flags(
            [ `yolo` ],
            { yolo: false, sandbox: false, mudbox: false, loop: false, log: false }
        )

        expect( flags ).toEqual( {
            yolo: true,
            sandbox: false,
            mudbox: false,
            docker: false,
            adb: false,
            mac: false,
            windows: false,
            ios: false,
            clone: false,
            loop: false,
            ignore_host_agents_md: false,
            read_transcripts: false,
            host: false,
            name: false,
            log: false,
            config: false,
            ports: [],
            mounts: null,
        } )

    } )

    it( `preserves bare --log as the default-path sentinel`, () => {

        const flags = merge_resume_flags(
            [],
            { yolo: false, sandbox: false, mudbox: false, loop: false, log: `` }
        )

        expect( flags.log ).toBe( `` )

    } )

    it( `preserves explicit --log paths`, () => {

        const flags = merge_resume_flags(
            [],
            { yolo: false, sandbox: false, mudbox: false, loop: false, log: `runs/babysit.log` }
        )

        expect( flags.log ).toBe( `runs/babysit.log` )

    } )

    it( `preserves stored port mappings on dead-session resume`, () => {

        const flags = merge_resume_flags(
            [ `yolo` ],
            { yolo: false, sandbox: false, mudbox: false, loop: false, log: false, ports: [] },
            { ports: [ `80:80`, `663:12345` ] }
        )

        expect( flags.ports ).toEqual( [ `80:80`, `663:12345` ] )

    } )

    it( `lets explicit resume-time ports replace stored mappings`, () => {

        const flags = merge_resume_flags(
            [ `yolo` ],
            { yolo: false, sandbox: false, mudbox: false, loop: false, log: false, ports: [ `3000:3000` ] },
            { ports: [ `80:80` ] }
        )

        expect( flags.ports ).toEqual( [ `3000:3000` ] )

    } )

    it( `preserves a stored session name across resume`, () => {

        const flags = merge_resume_flags(
            [ `yolo` ],
            { name: false },
            { name: `feature 1` }
        )

        expect( flags.name ).toBe( `feature 1` )

    } )

    it( `preserves host-profile isolation across resume`, () => {

        const flags = merge_resume_flags(
            [ `yolo`, `ignore-host-agents-md` ],
            { ignore_host_agents_md: false }
        )

        expect( flags.ignore_host_agents_md ).toBe( true )

    } )

    it( `lets an explicit resume-time name replace the stored name`, () => {

        const flags = merge_resume_flags(
            [ `yolo` ],
            { name: `feature 2` },
            { name: `feature 1` }
        )

        expect( flags.name ).toBe( `feature 2` )

    } )

} )

describe( `resumed session names`, () => {

    it( `keeps a stored name for explicit-agent resumes`, () => {
        expect( resolve_session_display_name(
            { name: false },
            { name: `feature 1` }
        ) ).toBe( `feature 1` )
    } )

    it( `prefers an explicit replacement name`, () => {
        expect( resolve_session_display_name(
            { name: `feature 2` },
            { name: `feature 1` }
        ) ).toBe( `feature 2` )
    } )

} )

describe( `resume target resolution`, () => {

    it( `uses captured agent-native session ids when present`, () => {

        const target = resolve_resume_target( {
            babysit_id: `20260505-120000-abcd`,
            agent_session_id: `019df81b-ce45-70f0-ab6e-3cbd64c83397`,
        } )

        expect( target ).toEqual( {
            session_id: `019df81b-ce45-70f0-ab6e-3cbd64c83397`,
            resume_latest: false,
        } )

    } )

    it( `uses latest-session fallback instead of passing Babysit ids to agents`, () => {

        const target = resolve_resume_target( {
            babysit_id: `20260505-120000-abcd`,
            agent_session_id: null,
        } )

        expect( target ).toEqual( {
            session_id: null,
            resume_latest: true,
        } )

    } )

} )

describe( `explicit agent resume target resolution`, () => {

    const codex = { name: `codex` }

    it( `passes unknown ids through as native agent ids`, () => {

        const target = resolve_agent_resume_target(
            { verb: `resume`, session_id: `019df81b-ce45-70f0-ab6e-3cbd64c83397` },
            codex,
            () => null
        )

        expect( target ).toEqual( {
            session_id: `019df81b-ce45-70f0-ab6e-3cbd64c83397`,
            resume_latest: false,
        } )

    } )

    it( `translates Babysit ids to captured native ids`, () => {

        const target = resolve_agent_resume_target(
            { verb: `resume`, session_id: `20260505-120000-abcd` },
            codex,
            () => ( {
                agent: `codex`,
                agent_session_id: `019df81b-ce45-70f0-ab6e-3cbd64c83397`,
            } )
        )

        expect( target ).toEqual( {
            session_id: `019df81b-ce45-70f0-ab6e-3cbd64c83397`,
            resume_latest: false,
        } )

    } )

    it( `falls back to latest when a Babysit record lacks a native id`, () => {

        const target = resolve_agent_resume_target(
            { verb: `resume`, session_id: `20260505-120000-abcd` },
            codex,
            () => ( {
                agent: `codex`,
                agent_session_id: null,
            } )
        )

        expect( target ).toEqual( {
            session_id: null,
            resume_latest: true,
        } )

    } )

    it( `reports an agent mismatch instead of passing the wrong id through`, () => {

        const target = resolve_agent_resume_target(
            { verb: `resume`, session_id: `20260505-120000-abcd` },
            codex,
            () => ( {
                agent: `claude`,
                agent_session_id: `019df81b-ce45-70f0-ab6e-3cbd64c83397`,
            } )
        )

        expect( target.agent_mismatch ).toBe( `claude` )

    } )

    it( `finds stored metadata so explicit agent resumes can restore cwd`, () => {

        const stored = {
            agent: `codex`,
            pwd: `/workspace/app`,
            agent_session_id: `019df81b-ce45-70f0-ab6e-3cbd64c83397`,
        }

        expect( resolve_stored_agent_resume_session(
            { verb: `resume`, session_id: `20260505-120000-abcd` },
            codex,
            () => stored
        ) ).toEqual( stored )

    } )

    it( `keeps host-profile isolation on explicit-agent resumes`, () => {

        const stored = resolve_stored_agent_resume_session(
            { verb: `resume`, session_id: `20260505-120000-abcd` },
            codex,
            () => ( {
                agent: `codex`,
                modifiers: [ `ignore-host-agents-md` ],
            } )
        )

        expect( should_ignore_host_agent_context(
            { ignore_host_agents_md: false },
            stored
        ) ).toBe( true )

    } )

    it( `uses explicit host-profile isolation for native agent resumes`, () => {
        expect( should_ignore_host_agent_context( {
            ignore_host_agents_md: true,
        } ) ).toBe( true )
    } )

    it( `keeps host agent context by default`, () => {
        expect( should_ignore_host_agent_context() ).toBe( false )
    } )

    it( `marks stored metadata mismatches before cwd restoration`, () => {

        const stored = resolve_stored_agent_resume_session(
            { verb: `resume`, session_id: `20260505-120000-abcd` },
            codex,
            () => ( { agent: `claude`, pwd: `/workspace/app` } )
        )

        expect( stored.agent_mismatch ).toBe( `claude` )

    } )

} )

describe( `resume prompt handling`, () => {

    it( `does not type the startup prompt into resumed sessions`, () => {
        expect( should_send_initial_prompt( { verb: `resume` } ) ).toBe( false )
    } )

    it( `still types the startup prompt into fresh sessions`, () => {
        expect( should_send_initial_prompt( { verb: `start` } ) ).toBe( true )
    } )

} )

describe( `failed launch credential cleanup`, () => {

    it( `retains recovery state when the final credential flush fails`, async () => {

        const calls = []
        const result = await cleanup_failed_launch_credentials( {
            creds_sync: {
                stop: async () => {
                    calls.push( `stop` )
                    throw new Error( `docker copy unavailable` )
                },
                cleanup: () => calls.push( `cleanup` ),
            },
            prepared_launch: {
                retain: async options => {
                    calls.push( [ `retain`, options ] )
                    return `container-id`
                },
                abort: async () => calls.push( `abort` ),
            },
            context: `test failure`,
        } )

        expect( result.cleaned ).toBe( false )
        expect( result.retained_container ).toBe( `container-id` )
        expect( result.flush_error.message ).toBe( `docker copy unavailable` )
        expect( calls ).toEqual( [
            `stop`,
            [ `retain`, { stop: true } ],
        ] )

    } )

    it( `removes recovery state only after a successful final flush`, async () => {

        const calls = []
        const result = await cleanup_failed_launch_credentials( {
            creds_sync: {
                stop: async () => calls.push( `stop` ),
                cleanup: () => {
                    calls.push( `cleanup` )
                    return true
                },
            },
            prepared_launch: {
                abort: async () => calls.push( `abort` ),
            },
            recovery_id: `foreground-recovery`,
            clear_recovery: id => {
                calls.push( [ `clear`, id ] )
                return true
            },
        } )

        expect( result ).toEqual( {
            cleaned: true,
            retained_container: null,
            flush_error: null,
        } )
        expect( calls ).toEqual( [
            `stop`,
            `cleanup`,
            [ `clear`, `foreground-recovery` ],
            `abort`,
        ] )

    } )

    it( `keeps foreground recovery ownership when a pre-container flush fails`, async () => {

        const calls = []
        const result = await cleanup_failed_launch_credentials( {
            creds_sync: {
                stop: async () => {
                    throw new Error( `host credential write failed` )
                },
            },
            recovery_id: `foreground-recovery`,
            clear_recovery: id => calls.push( [ `clear`, id ] ),
            context: `authentication abort`,
        } )

        expect( result.cleaned ).toBe( false )
        expect( result.retained_container ).toBeNull()
        expect( result.flush_error.message ).toBe( `host credential write failed` )
        expect( calls ).toEqual( [] )

    } )

} )


describe( `replacement launch aliases`, () => {

    const original = { ...make_session( process.cwd() ), babysit_id: `original`, agent_session_id: `native-id`, superseded_by: `replacement` }
    const replacement = { ...original, babysit_id: `replacement`, resumed_from: `original`, superseded_by: `latest`, tmux_session: `replacement-tmux` }
    const latest = { ...replacement, babysit_id: `latest`, resumed_from: `replacement`, superseded_by: null, status: `failed`, tmux_session: `latest-tmux`, modifiers: [ `sandbox` ], name: `current name`, ports: [ `8080:8080` ] }
    const sessions = [ latest, replacement, original ]
    const load = id => sessions.find( session => session.babysit_id === id )

    it( `retries the latest failed launch from the original ID`, async () => {

        let launched
        await cmd_resume( { session_id: original.babysit_id }, {
            load_session_fn: load,
            list_stored_sessions_fn: () => sessions,
            has_session_fn: async () => false,
            start: async cmd => {
                launched = cmd
            },
        } )
        expect( launched.stored_session ).toBe( latest )
        expect( launched.session_id ).toBe( `native-id` )

    } )

    it( `attaches to a live successor without starting another launch`, async () => {

        let opened
        await cmd_resume( { session_id: original.babysit_id }, {
            load_session_fn: load,
            list_stored_sessions_fn: () => sessions,
            has_session_fn: async name => name === latest.tmux_session,
            open_session: async cmd => {
                opened = cmd
            },
            start: async () => {
                throw new Error( `Unexpected duplicate launch` )
            },
        } )
        expect( opened.session_id ).toBe( latest.tmux_session )

    } )

    it( `shows only current launches and their failure status`, async () => {

        const output = await capture_console( () => cmd_resume( { flags: { all: true } }, {
            list_stored_sessions_fn: () => sessions,
        } ) )
        expect( output ).toContain( `latest` )
        expect( output ).toContain( `failed` )
        expect( output ).not.toContain( `original` )
        expect( output ).not.toContain( `replacement` )

    } )

    for( const explicit_agent of [ false, true ] ) it( `revalidates ${ explicit_agent ? `explicit-agent` : `agent-less` } resume after lock acquisition`, async () => {

        let locked = false
        let released = false
        let launched
        const initial = { ...original, superseded_by: null }
        const load_after_lock = id => id === `original` && !locked ? initial : load( id )
        await cmd_start( {
            verb: `resume`, agent: `claude`, session_id: `original`, flags: {}, passthrough: [],
            ...explicit_agent ? {} : { stored_session: initial, metadata_resolved: true },
        }, {
            load_session_fn: load_after_lock,
            acquire_lock: () => {
                locked = true
                return () => {
                    released = true
                }
            },
            resume: ( cmd, options ) => cmd_resume( cmd, {
                ...options,
                list_stored_sessions_fn: () => sessions,
                has_session_fn: async () => false,
            } ),
            start: async cmd => {
                expect( locked ).toBe( true )
                expect( released ).toBe( false )
                launched = cmd
                cmd.on_handoff()
            },
        } )
        expect( launched.stored_session ).toBe( latest )
        expect( launched.session_id ).toBe( `native-id` )
        expect( launched.flags.yolo ).toBe( false )
        expect( launched.flags.sandbox ).toBe( true )
        expect( launched.flags.name ).toBe( `current name` )
        expect( launched.flags.ports ).toEqual( [ `8080:8080` ] )
        expect( released ).toBe( true )

    } )

} )


describe( `resume alias integrity`, () => {

    const parent = { babysit_id: `parent`, agent: `codex`, pwd: process.cwd() }
    const child = { ...parent, babysit_id: `child`, resumed_from: `parent` }

    it( `finds a durable child before the superseded pointer is saved`, () => {
        expect( resolve_current_session( parent, { list: () => [ child, parent ] } ) ).toBe( child )
    } )

    it( `rejects missing replacements instead of launching the stale parent`, () => {
        expect( () => resolve_current_session( { ...parent, superseded_by: `missing` }, {
            list: () => [ parent ], load: () => null,
        } ) ).toThrow( `Replacement session is missing: missing` )
    } )

    it( `rejects replacement cycles`, () => {
        const cyclic = [ { ...parent, superseded_by: `child` }, { ...child, superseded_by: `parent` } ]
        expect( () => resolve_current_session( cyclic[0], {
            list: () => cyclic, load: id => cyclic.find( session => session.babysit_id === id ),
        } ) ).toThrow( `Session replacement cycle` )
    } )

} )


describe( `numbered resume actions`, () => {

    const cwd = process.cwd()
    const other = { babysit_id: `elsewhere`, agent: `codex`, pwd: `/other`, agent_session_id: `native-other` }
    const old = { babysit_id: `old`, agent: `claude`, pwd: cwd }
    const current = { babysit_id: `current`, agent: `claude`, pwd: cwd, resumed_from: `old`, agent_session_id: `native-current` }
    const pruned = { babysit_id: `pruned`, agent: `claude`, pwd: cwd, clone_pruned_at: `2026-09-24` }
    const history = [ other, pruned, current, old ]
    const dependencies = {
        list_stored_sessions_fn: () => history,
        load_session_fn: id => history.find( session => session.babysit_id === id ),
        get_cwd: () => cwd,
        has_session_fn: async () => false,
    }

    it( `selects the visible workspace row after hiding retired and pruned launches`, async () => {
        let launch
        await cmd_resume( parse_args( [ `resume`, `1`, `--yolo` ] ), {
            ...dependencies,
            start: async cmd => {
                launch = cmd
            },
        } )
        expect( launch.session_id ).toBe( `native-current` )
        expect( launch.stored_session.babysit_id ).toBe( `current` )
        expect( launch.flags.yolo ).toBe( true )
        expect( launch.passthrough ).toEqual( [] )
    } )

    it( `uses global history with --all and retains agent passthrough`, async () => {
        let launch
        await cmd_resume( parse_args( [ `resume`, `1`, `--all`, `--model`, `example` ] ), {
            ...dependencies,
            start: async cmd => {
                launch = cmd
            },
        } )
        expect( launch.session_id ).toBe( `native-other` )
        expect( launch.passthrough ).toEqual( [ `--model`, `example` ] )
    } )

    it( `falls back to global history outside known workspaces`, async () => {
        let launch
        await cmd_resume( parse_args( [ `resume`, `1` ] ), {
            ...dependencies,
            get_cwd: () => `/unknown`,
            start: async cmd => {
                launch = cmd
            },
        } )
        expect( launch.session_id ).toBe( `native-other` )
    } )

    it( `attaches a selected live session`, async () => {
        let opened
        await cmd_resume( parse_args( [ `resume`, `1` ] ), {
            ...dependencies,
            load_session_fn: id => ( { ...dependencies.load_session_fn( id ), tmux_session: `babysit_live` } ),
            has_session_fn: async () => true,
            open_session: async cmd => {
                opened = cmd
            },
            start: async () => {
                throw new Error( `Must not relaunch` )
            },
        } )
        expect( opened.session_id ).toBe( `babysit_live` )
    } )

    it( `pins explicit-agent selection before acquiring the lifecycle lock`, async () => {
        let resolved
        let locked = false
        await cmd_start( parse_args( [ `codex`, `resume`, `1`, `--all` ] ), {
            ...dependencies,
            list_stored_sessions_fn: () => {
                expect( locked ).toBe( false )
                return history
            },
            acquire_lock: () => {
                locked = true
                return () => {}
            },
            resume: async cmd => {
                resolved = cmd
            },
        } )
        expect( resolved.session_id ).toBe( `elsewhere` )
        expect( resolved.passthrough ).toEqual( [] )
    } )

    it( `rejects an explicit agent mismatch without selecting a different row`, async () => {
        await expect( cmd_start( parse_args( [ `codex`, `resume`, `1` ] ), {
            ...dependencies,
            acquire_lock: () => () => {},
            start: async () => {
                throw new Error( `Unexpected launch` )
            },
        } ) ).rejects.toThrow( `belongs to claude, not codex` )
    } )

    it( `rejects invalid numbers instead of forwarding them as native IDs`, async () => {
        for( const selector of [ `0`, `99`, `9999999999999999999999999999999` ] ) {
            for( const args of [ [ `resume`, selector ], [ `claude`, `resume`, selector ] ] ) {
                const cmd = parse_args( args )
                const run = cmd.agent ? cmd_start : cmd_resume
                await expect( run( cmd, dependencies ) ).rejects.toThrow( `No resumable session numbered ${ selector }` )
            }
        }
        await expect( cmd_resume( parse_args( [ `resume`, `1` ] ), {
            ...dependencies, list_stored_sessions_fn: () => [],
        } ) ).rejects.toThrow( `No resumable session numbered 1` )
    } )

    it( `preserves resolved numeric native IDs during internal recovery`, async () => {
        let launched
        await cmd_start( {
            verb: `resume`, agent: `claude`, session_id: `42`,
            recovering: true, metadata_resolved: true, stored_session: current,
        }, {
            ...dependencies,
            list_stored_sessions_fn: () => {
                throw new Error( `Must not resolve native ID` )
            },
            acquire_lock: () => () => {},
            start: async cmd => {
                launched = cmd
            },
        } )
        expect( launched.session_id ).toBe( `42` )
    } )

    it( `prints sequential numbers and the global selection hint`, async () => {
        const output = await capture_console( () => cmd_resume( parse_args( [ `resume`, `--all` ] ), dependencies ) )
        expect( output ).toMatch( /1\s+elsewhere/ )
        expect( output ).toMatch( /2\s+current/ )
        expect( output ).not.toContain( `pruned` )
        expect( output ).toContain( `babysit resume <number|babysit_id> --all` )
    } )

} )
