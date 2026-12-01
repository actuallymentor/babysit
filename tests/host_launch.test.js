import { describe, it, expect, beforeEach, afterEach } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

import { get_agent } from '../src/agents/index.js'
import { parse_args } from '../src/cli/parse.js'
import { refuse_host_choice } from '../src/cli/launcher.js'
import { HOST_ROUTE_ENV, claude_settings_route } from '../src/cli/claude_token.js'
import { check_dependencies, find_real_claude, runtime_hint } from '../src/deps/check.js'
import { host_conflicts, host_refusal, host_resume_refusal, HOST_LINUX_ONLY } from '../src/modes/host.js'
import { session_runtime } from '../src/sessions/store.js'
import {
    LAUNCH_SEAMS,
    acquire_credentials,
    create_launch_transaction,
    env_exclude_warning,
    host_settings_refusal,
    monitor_environment,
    prepare_container,
    prepare_runtime,
    start_tmux_and_prompt,
} from '../src/cli/start.js'
import { log } from '../src/utils/log.js'

const claude = get_agent( `claude` )

// Capture log lines without printing them
const quietly = async task => {
    const lines = []
    const saved = { error: log.error, warn: log.warn, info: log.info }
    Object.assign( log, { error: line => lines.push( line ), warn: line => lines.push( line ), info: () => {} } )
    try {
        return { result: await task(), lines }
    } finally {
        Object.assign( log, saved )
    }
}

describe( `runtime selection`, () => {

    it( `hints host only for --host on the command line`, () => {
        expect( runtime_hint( parse_args( [ `claude`, `--host` ] ) ) ).toBe( `host` )
        expect( runtime_hint( parse_args( [ `claude` ] ) ) ).toBe( `docker` )
        expect( runtime_hint( parse_args( [ `resume`, `3` ] ) ) ).toBe( `docker` )
        expect( runtime_hint( {} ) ).toBe( `docker` )
    } )

    it( `reads a record's runtime, docker when absent`, () => {
        expect( session_runtime( { runtime: `host` } ) ).toBe( `host` )
        expect( session_runtime( {} ) ).toBe( `docker` )
        expect( session_runtime( null ) ).toBe( `docker` )
    } )

} )

describe( `host dependency preflight`, () => {

    const healthy = { platform: `linux`, exists: () => true, run: cmd => cmd === `python3` ? `3.12` : `2.1.330 (Claude Code)`, find_claude: () => `/usr/bin/claude` }

    it( `refuses --host off Linux before probing anything`, async () => {
        const { result, lines } = await quietly( () => check_dependencies( { ...healthy, runtime: `host`, platform: `darwin`, exists: () => {
            throw new Error( `probed` )
        } } ) )
        expect( result ).toBe( false )
        expect( lines ).toEqual( [ HOST_LINUX_ONLY ] )
    } )

    it( `needs no Docker for host, but tmux, git, python3 >= 3.9 and a real claude`, async () => {
        const probed = []
        const exists = cmd => probed.push( cmd ) && cmd !== `docker`
        expect( ( await quietly( () => check_dependencies( { ...healthy, runtime: `host`, exists } ) ) ).result ).toBe( true )
        expect( probed ).toEqual( [ `tmux`, `git` ] )

        const old_python = await quietly( () => check_dependencies( { ...healthy, runtime: `host`, run: cmd => cmd === `python3` ? `3.8` : `2.1.330` } ) )
        expect( old_python.result ).toBe( false )
        expect( old_python.lines.join( `\n` ) ).toContain( `python3 >= 3.9` )

        const no_claude = await quietly( () => check_dependencies( { ...healthy, runtime: `host`, find_claude: () => null } ) )
        expect( no_claude.result ).toBe( false )
        expect( no_claude.lines.join( `\n` ) ).toContain( `not a babysit shim` )
    } )

    it( `only warns about a Claude older than the tested version`, async () => {
        const { result, lines } = await quietly( () => check_dependencies( { ...healthy, runtime: `host`, run: cmd => cmd === `python3` ? `3.10` : `2.1.200 (Claude Code)` } ) )
        expect( result ).toBe( true )
        expect( lines.join( `\n` ) ).toContain( `older than 2.1.330` )
    } )

    it( `keeps requiring Docker for the default runtime`, async () => {
        const { result, lines } = await quietly( () => check_dependencies( { exists: cmd => cmd !== `docker` } ) )
        expect( result ).toBe( false )
        expect( lines.join( `\n` ) ).toContain( `or run with --host` )
    } )

    it( `skips babysit's claude shim on PATH`, () => {
        const files = { '/shim/claude': `# Installed ahead of the real claude on PATH.`, '/real/claude': `` }
        const found = find_real_claude( { env: { PATH: `/none:/shim:/real` }, is_executable: path => path in files, second_line: path => files[ path ] } )
        expect( found ).toBe( `/real/claude` )
        expect( find_real_claude( { env: { PATH: `/shim` }, is_executable: path => path in files, second_line: path => files[ path ] } ) ).toBeNull()
    } )

} )

describe( `host refusals`, () => {

    const base = { flags: {}, agent: `claude`, platform: `linux` }
    const refusal = ( mode = {}, extra = {} ) => host_refusal( { ...base, mode: { host: true, ...mode }, ...extra } )

    it( `accepts a plain or clone Claude launch on Linux`, () => {
        expect( refusal() ).toBeNull()
        expect( refusal( { clone: true, yolo: true } ) ).toBeNull()
        expect( host_refusal( { ...base, mode: {} } ) ).toBeNull()
    } )

    it( `refuses every combination P1 cannot honour`, () => {
        expect( refusal( {}, { platform: `darwin` } ) ).toBe( HOST_LINUX_ONLY )
        expect( refusal( {}, { agent: `codex` } ) ).toContain( `Claude only` )
        expect( refusal( {}, { agent: `opencode` } ) ).toContain( `Claude only` )
        expect( refusal( {}, { fork: true } ) ).toContain( `not supported yet` )
        expect( refusal( { sandbox: true } ) ).toContain( `--sandbox (not yet supported on host)` )
        expect( refusal( { mudbox: true } ) ).toContain( `--mudbox (not yet supported on host)` )
        expect( refusal( { docker: true } ) ).toContain( `--docker` )
        expect( refusal( { adb: true } ) ).toContain( `--adb` )
        expect( refusal( {}, { flags: { ports: [ `3000:3000` ] } } ) ).toContain( `--port` )
        expect( refusal( { ignore_host_agents_md: true } ) ).toContain( `--ignore-host-agents-md` )
    } )

    it( `keeps runtime fixed per conversation`, () => {
        expect( host_refusal( { ...base, flags: { host: true }, mode: { host: true }, stored_runtime: `docker` } ) ).toContain( `runtime is fixed` )
        expect( host_refusal( { ...base, flags: { host: true }, mode: { host: true }, stored_runtime: `host` } ) ).toBeNull()
    } )

    it( `lists device kinds and ports as typed`, () => {
        expect( host_conflicts( parse_args( [ `claude`, `--devices`, `--port`, `80` ] ).flags ) ).toEqual( [ `--adb`, `--ios`, `--mac`, `--windows`, `--port` ] )
        expect( host_conflicts( parse_args( [ `claude`, `--host`, `--clone`, `--yolo` ] ).flags ) ).toEqual( [] )
    } )

    it( `the launch menu refuses host with docker, devices, ports, sandbox, mudbox or another agent`, () => {
        const choose = argv => () => refuse_host_choice( parse_args( argv ) )
        expect( choose( [ `claude`, `--host`, `--clone` ] ) ).not.toThrow()
        expect( choose( [ `codex`, `--docker` ] ) ).not.toThrow()
        expect( choose( [ `claude`, `--host`, `--docker` ] ) ).toThrow( `--docker` )
        expect( choose( [ `claude`, `--host`, `--devices` ] ) ).toThrow( `--adb` )
        expect( choose( [ `claude`, `--host`, `--port`, `80` ] ) ).toThrow( `--port` )
        expect( choose( [ `claude`, `--host`, `--sandbox` ] ) ).toThrow( `--sandbox` )
        expect( choose( [ `claude`, `--host`, `--mudbox` ] ) ).toThrow( `--mudbox` )
        expect( choose( [ `codex`, `--host` ] ) ).toThrow( `Claude only` )
    } )

} )

describe( `host resume fails closed`, () => {

    it( `refuses resume-latest without a native id`, () => {
        expect( host_resume_refusal( { resume_latest: true } ) ).toContain( `No native Claude session id` )
        expect( host_resume_refusal( { resume_latest: false } ) ).toBeNull()
    } )

    it( `refuses --continue, -c and a valueless --resume / -r (bare or empty =), but not a named resume`, () => {
        for( const passthrough of [ [ `--continue` ], [ `-c` ], [ `--model`, `opus`, `--resume` ], [ `-r`, `--model`, `opus` ], [ `--continue=yes` ], [ `--resume=` ], [ `-r=` ], [ `--resume=`, `0b5c-uuid` ] ] ) {
            expect( host_resume_refusal( { passthrough } ) ).toContain( `without a session id` )
        }
        for( const passthrough of [ [ `--resume`, `0b5c-uuid` ], [ `-r`, `0b5c-uuid` ], [ `--resume=0b5c-uuid` ], [ `--`, `-c` ], [ `--model`, `opus` ] ] ) {
            expect( host_resume_refusal( { passthrough } ) ).toBeNull()
        }
    } )

} )

describe( `--env-exclude warning`, () => {

    const groups = [ { title: `work`, default: false, keys: [ `GH_TOKEN`, `AWS_KEY` ] }, { title: `base`, default: true, keys: [ `EDITOR` ] } ]

    it( `warns when a typed list drops default-off groups, naming the keys`, () => {
        expect( env_exclude_warning( { env_exclude: [ `GH_TOKEN` ] }, { groups } ) ).toContain( `AWS_KEY will reach the agent.` )
        expect( env_exclude_warning( { env_exclude: [] }, { groups } ) ).toContain( `GH_TOKEN, AWS_KEY will reach the agent` )
    } )

    it( `is louder for host, silent for launcher picks, no flag, or a complete list`, () => {
        expect( env_exclude_warning( { env_exclude: [] }, { groups, host: true } ) ).toContain( `runs as you on this machine with no container` )
        expect( env_exclude_warning( { env_exclude: [] }, { groups, env_picks: { GH_TOKEN: true } } ) ).toBeNull()
        expect( env_exclude_warning( { env_exclude: null }, { groups } ) ).toBeNull()
        expect( env_exclude_warning( { env_exclude: [ `GH_TOKEN`, `AWS_KEY` ] }, { groups } ) ).toBeNull()
    } )

} )

describe( `host settings.json auth`, () => {

    const read_settings = settings => () => settings

    it( `names a competing route in settings.json env or apiKeyHelper`, () => {
        const route = settings => claude_settings_route( { env: { HOME: `/h` }, read: read_settings( settings ) } )
        expect( route( { env: { ANTHROPIC_API_KEY: `sk` } } ) ).toEqual( { path: `/h/.claude/settings.json`, key: `ANTHROPIC_API_KEY` } )
        expect( route( { env: { CLAUDE_CODE_USE_BEDROCK: `1` } } )?.key ).toBe( `CLAUDE_CODE_USE_BEDROCK` )
        expect( route( { env: { ANTHROPIC_AUTH_TOKEN: `t` } } )?.key ).toBe( `ANTHROPIC_AUTH_TOKEN` )
        expect( route( { apiKeyHelper: `/bin/key` } )?.key ).toBe( `apiKeyHelper` )
        expect( route( { env: { EDITOR: `vim` } } ) ).toBeNull()
        expect( claude_settings_route( { env: { CLAUDE_CONFIG_DIR: `/cfg` }, read: read_settings( { apiKeyHelper: `x` } ) } )?.path ).toBe( `/cfg/settings.json` )
    } )

    it( `checks project settings too, local > project > user, and an OAuth token in settings env`, () => {
        const files = {
            '/w/.claude/settings.local.json': { env: { CLAUDE_CODE_OAUTH_TOKEN: `sk-ant-oat-x` } },
            '/w/.claude/settings.json': { apiKeyHelper: `/bin/key` },
            '/h/.claude/settings.json': { env: { ANTHROPIC_API_KEY: `sk` } },
        }
        const read = path => {
            if( !files[ path ] ) throw new Error( `ENOENT` )
            return files[ path ]
        }
        const route = workspace => claude_settings_route( { env: { HOME: `/h` }, workspace, env_keys: HOST_ROUTE_ENV, read } )
        expect( route( `/w` ) ).toEqual( { path: `/w/.claude/settings.local.json`, key: `CLAUDE_CODE_OAUTH_TOKEN` } )
        delete files[ `/w/.claude/settings.local.json` ]
        expect( route( `/w` ) ).toEqual( { path: `/w/.claude/settings.json`, key: `apiKeyHelper` } )
        delete files[ `/w/.claude/settings.json` ]
        expect( route( `/w` ) ).toEqual( { path: `/h/.claude/settings.json`, key: `ANTHROPIC_API_KEY` } )

        // The real refusal reads the workspace files and names file and key
        const workspace = mkdtempSync( join( tmpdir(), `babysit-host-settings-` ) )
        try {
            mkdirSync( join( workspace, `.claude` ) )
            writeFileSync( join( workspace, `.claude`, `settings.local.json` ), JSON.stringify( { env: { CLAUDE_CODE_OAUTH_TOKEN: `sk-ant-oat-x` } } ) )
            const refusal = host_settings_refusal( { mode: { host: true }, account: { name: `work` }, env: { HOME: workspace }, workspace } )
            expect( refusal ).toContain( `${ join( workspace, `.claude`, `settings.local.json` ) } sets CLAUDE_CODE_OAUTH_TOKEN` )
        } finally {
            rmSync( workspace, { recursive: true, force: true } )
        }

        // Docker's claude_api_route keeps its keys: a settings OAuth token is not an API route
        expect( claude_settings_route( { env: { HOME: `/x` }, read: () => ( { env: { CLAUDE_CODE_OAUTH_TOKEN: `t` } } ) } ) ).toBeNull()
    } )

    it( `refuses a host launch on a babysit account only`, () => {
        const settings_route = () => ( { path: `/h/.claude/settings.json`, key: `apiKeyHelper` } )
        const account = { name: `work` }
        expect( host_settings_refusal( { mode: { host: true }, account, env: {}, settings_route } ) ).toContain( `/h/.claude/settings.json sets apiKeyHelper` )
        expect( host_settings_refusal( { mode: { host: true }, account: null, env: {}, settings_route } ) ).toBeNull()
        expect( host_settings_refusal( { mode: {}, account, env: {}, settings_route } ) ).toBeNull()
        expect( host_settings_refusal( { mode: { host: true }, account, env: {}, settings_route: () => null } ) ).toBeNull()
    } )

} )

describe( `host launch phases make zero Docker calls`, () => {

    let dir
    beforeEach( () => {
        dir = mkdtempSync( join( tmpdir(), `babysit-host-launch-` ) )
    } )
    afterEach( () => rmSync( dir, { recursive: true, force: true } ) )

    // Every Docker seam records its name and throws; host seams are fakes
    const DOCKER_KEYS = [ `docker_socket`, `docker_daemon`, `watchtower`, `image_facts`, `docker_identity`, `prepare_docker_launch`, `container_image`, `recover_clone_container` ]
    const harness = () => {
        const calls = []
        const record = name => ( ...args ) => {
            calls.push( { name, args } )
            return name
        }
        const docker = Object.fromEntries( DOCKER_KEYS.map( name => [ name, ( ...args ) => {
            calls.push( { name, args } )
            throw new Error( `Docker seam ${ name } called on a host launch` )
        } ] ) )
        const aborted = []
        const prepared = { command: `host-pane-cmd`, container_id: null, deferred: false, await_started: async () => true, handoff: () => {}, abort: async () => aborted.push( true ) }
        const seams = {
            ...LAUNCH_SEAMS,
            ...docker,
            host_identity: () => ( { host: `box`, docker_id: null } ),
            prepare_host_launch: async options => {
                calls.push( { name: `prepare_host_launch`, args: [ options ] } )
                return prepared
            },
            record_progress: record( `record_progress` ),
            update_session: record( `update_session` ),
            write_loop_deadline: () => true,
            create_session: async ( ...args ) => {
                calls.push( { name: `create_session`, args } )
                return { pipe_started: false }
            },
            has_session: async () => true,
            send_text: record( `send_text` ),
            wait_ready: async () => false,
            defer_initial_prompt: record( `defer_initial_prompt` ),
            wait: async () => {},
        }
        return { calls, seams, prepared, aborted, docker_calls: () => calls.filter( call => DOCKER_KEYS.includes( call.name ) ) }
    }

    const host_launch = () => ( {
        agent: claude,
        cmd: { verb: `start` },
        flags: { log: join( dir, `pane.log` ) },
        mode: { host: true, yolo: true, env_exclude: [ `GH_TOKEN` ] },
        passthrough: [ `--model`, `sonnet` ],
        workspace: dir,
        original_workspace: dir,
        config_path: null,
        fork_launch: null,
        babysit_id: `host-test`,
        session_name: `babysit_host-test`,
        launch_env: { PATH: `/usr/bin` },
        claude_login: { account: { name: `work` }, route: null, mounts: [] },
        base_session_data: { babysit_id: `host-test`, launch_spec: {} },
        transaction: create_launch_transaction( { babysit_id: `host-test`, mark_failed: () => {} } ),
    } )

    it( `resolve: no socket, daemon, Watchtower or image inspect`, () => {
        const { seams, docker_calls } = harness()
        expect( prepare_runtime( { host: true, docker: false }, seams ) ).toEqual( { docker_socket_path: null, docker_id: null, watchtower_check: null } )
        expect( docker_calls() ).toEqual( [] )
    } )

    it( `credentials, prepare and tmux reach only the host runtime, and record runtime host`, async () => {
        const { calls, seams, docker_calls } = harness()
        const launch = host_launch()

        // No lease, no credential capture
        const throwing = () => {
            throw new Error( `credential seam called on a host launch` )
        }
        await acquire_credentials( launch, { acquire_lease: throwing, setup: throwing, register_recovery: throwing, gate: throwing, cache_contexts: throwing } )
        expect( launch.credentials ).toEqual( { mounts: [], sync: null, states: {}, tmpfiles: {} } )
        expect( launch.auth_cache_contexts ).toEqual( {} )

        await quietly( () => prepare_container( launch, seams ) )
        await quietly( () => start_tmux_and_prompt( launch, seams ) )
        expect( docker_calls() ).toEqual( [] )

        // The one agent command builder: yolo bypass, explicit model kept, default effort
        const [ { args: [ options ] } ] = calls.filter( call => call.name === `prepare_host_launch` )
        expect( options.agent_cmd ).toEqual( [ `claude`, `--dangerously-skip-permissions`, `--effort`, `medium`, `--model`, `sonnet` ] )
        expect( options ).toMatchObject( { babysit_id: `host-test`, workspace: dir, env_exclude: [ `GH_TOKEN` ], launch_env: { PATH: `/usr/bin` } } )
        expect( options.control_id ).toBe( options.completion_capture.launch_id )
        expect( options.exit_sentinel ).toBe( options.completion_capture.launch_id )

        const [ , recorded ] = calls.find( call => call.name === `record_progress` ).args
        expect( recorded ).toMatchObject( { runtime: `host`, container_id: null, image_id: null, control_id: options.control_id } )
        expect( calls.find( call => call.name === `create_session` ).args[1] ).toBe( `host-pane-cmd` )
    } )

    it( `defers the initial prompt when Claude is not ready, and never types it`, async () => {
        const { calls, seams } = harness()
        const launch = host_launch()
        await acquire_credentials( launch )
        await quietly( () => prepare_container( launch, seams ) )
        launch.initial_prompt = `Build the thing`

        const { lines } = await quietly( () => start_tmux_and_prompt( launch, seams ) )
        expect( calls.filter( call => call.name === `defer_initial_prompt` ).map( call => call.args ) ).toEqual( [ [ `host-test`, `Build the thing` ] ] )
        expect( calls.some( call => call.name === `send_text` ) ).toBe( false )
        expect( lines.join( `\n` ) ).toContain( `may be asking to trust` )
    } )

    it( `a failure after prepare aborts the host launch`, async () => {
        const { seams, aborted } = harness()
        const launch = host_launch()
        await acquire_credentials( launch )
        await quietly( () => prepare_container( launch, seams ) )

        await launch.transaction.fail( new Error( `tmux failed` ) )
        expect( aborted ).toEqual( [ true ] )
    } )

} )

describe( `monitor environment`, () => {

    it( `is the filtered launch env for host, the full env for docker`, () => {
        const env = { PATH: `/bin`, GH_TOKEN: `secret` }
        expect( monitor_environment( { runtime: `host`, env_exclude: [ `GH_TOKEN` ] }, env ) ).toEqual( { PATH: `/bin` } )
        expect( monitor_environment( { env_exclude: [ `GH_TOKEN` ] }, env ) ).toEqual( env )
        expect( monitor_environment( null, env ) ).toEqual( env )
    } )

} )
