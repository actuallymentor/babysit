import { describe, it, expect, beforeEach, afterEach } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { spawnSync } from 'child_process'
import { join } from 'path'
import { tmpdir } from 'os'

import { get_agent } from '../src/agents/index.js'
import { parse_args } from '../src/cli/parse.js'
import { refuse_host_choice } from '../src/cli/launcher.js'
import { HOST_ROUTE_ENV, claude_settings_route } from '../src/cli/claude_token.js'
import { check_dependencies, find_real_claude, runtime_hint } from '../src/deps/check.js'
import { host_conflicts, host_refusal, host_resume_refusal, HOST_LINUX_ONLY, HOST_OPENCODE_RESTRICTED, HOST_SANDBOX_RESUME } from '../src/modes/host.js'
import { session_agent_cwd, session_runtime, session_workspace } from '../src/sessions/store.js'
import {
    LAUNCH_SEAMS,
    acquire_credentials,
    create_launch_transaction,
    env_exclude_warning,
    deferred_prompt_warning,
    host_settings_refusal,
    host_settings_warning,
    monitor_environment,
    restricted_host_gate,
    runtime_preflight,
    prepare_container,
    prepare_runtime,
    start_tmux_and_prompt,
} from '../src/cli/start.js'
import { log } from '../src/utils/log.js'
import { CODEX_SHIM_SOURCE, codex_host_command } from '../src/runtime/host/codex.js'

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

    it( `hints host for a typed --host, Docker for Docker-driving verbs, else runtime-neutral`, () => {
        expect( runtime_hint( parse_args( [ `claude`, `--host` ] ) ) ).toBe( `host` )
        expect( runtime_hint( parse_args( [ `claude` ] ) ) ).toBe( `any` )
        expect( runtime_hint( parse_args( [ `resume`, `3` ] ) ) ).toBe( `any` )
        expect( runtime_hint( parse_args( [ `list` ] ) ) ).toBe( `any` )
        expect( runtime_hint( { verb: `doctor`, flags: {} } ) ).toBe( `docker` )
        expect( runtime_hint( { verb: `auth`, flags: {} } ) ).toBe( `docker` )
        expect( runtime_hint( {} ) ).toBe( `any` )
    } )

    it( `reads a record's runtime, docker when absent`, () => {
        expect( session_runtime( { runtime: `host` } ) ).toBe( `host` )
        expect( session_runtime( {} ) ).toBe( `docker` )
        expect( session_runtime( null ) ).toBe( `docker` )
    } )

} )

describe( `host dependency preflight`, () => {

    const healthy = { platform: `linux`, agent: `claude`, exists: () => true, run: cmd => cmd === `python3` ? `3.12` : `2.1.330 (Claude Code)`, find_claude: () => `/usr/bin/claude` }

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

    it( `defers agent checks until the agent is known (resume --host before the record resolves)`, async () => {
        const probed = []
        const { result } = await quietly( () => check_dependencies( { ...healthy, agent: null, runtime: `host`, exists: cmd => probed.push( cmd ), run: () => {
            throw new Error( `probed` )
        }, find_claude: () => null } ) )
        expect( result ).toBe( true )
        expect( probed ).toEqual( [ `tmux`, `git` ] )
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

    it( `runtime-neutral: tmux and git only, never Docker or a host probe`, async () => {
        const probed = []
        const exists = cmd => probed.push( cmd ) && cmd !== `docker`
        const never = () => {
            throw new Error( `host probe on a runtime-neutral check` )
        }
        expect( ( await quietly( () => check_dependencies( { runtime: `any`, exists, run: never, find_claude: never } ) ) ).result ).toBe( true )
        expect( probed ).toEqual( [ `tmux`, `git` ] )

        const { result, lines } = await quietly( () => check_dependencies( { runtime: `any`, exists: cmd => cmd !== `tmux` } ) )
        expect( result ).toBe( false )
        expect( lines.join( `\n` ) ).toContain( `tmux not found` )
    } )

    describe( `codex`, () => {

        const help = { codex: `--no-daemon`, app: `--ws-token-sha256` }
        const codex_run = ( { python = `3.12`, root = help.codex, app = help.app } = {} ) => ( cmd, args ) => {
            if( cmd === `python3` ) return python
            if( cmd === `/usr/bin/codex` ) return args[ 0 ] === `app-server` ? app : root
            return `2.1.330 (Claude Code)`
        }
        const codex_host = ( overrides = {} ) => quietly( () => check_dependencies( { ...healthy, runtime: `host`, agent: `codex`, run: codex_run(), find_codex: () => `/usr/bin/codex`, ...overrides } ) )

        it( `passes with python >= 3.11 (tomllib) and a capable codex, probing both help screens`, async () => {
            const calls = []
            const run = ( cmd, args ) => calls.push( [ cmd, ...args ] ) && codex_run()( cmd, args )
            expect( ( await codex_host( { run } ) ).result ).toBe( true )
            expect( calls ).toContainEqual( [ `/usr/bin/codex`, `--help` ] )
            expect( calls ).toContainEqual( [ `/usr/bin/codex`, `app-server`, `--help` ] )
            expect( calls.find( ( [ cmd ] ) => cmd === `python3` ).join( ` ` ) ).toContain( `import sys, tomllib` )
        } )

        it( `refuses python 3.10 (Ubuntu 22.04), or a failed tomllib import`, async () => {
            for( const python of [ `3.10`, null ] ) {
                const { result, lines } = await codex_host( { run: codex_run( { python } ) } )
                expect( result ).toBe( false )
                expect( lines.join( `\n` ) ).toContain( `python3 >= 3.11` )
            }
        } )

        it( `refuses a missing codex or one without --no-daemon / --ws-token-sha256`, async () => {
            const missing = await codex_host( { find_codex: () => null } )
            expect( missing.result ).toBe( false )
            expect( missing.lines.join( `\n` ) ).toContain( `codex (the real CLI` )

            const old = await codex_host( { run: codex_run( { root: `--remote`, app: null } ) } )
            expect( old.result ).toBe( false )
            expect( old.lines.join( `\n` ) ).toContain( `codex >= 0.171 for --host (no --no-daemon, --ws-token-sha256)` )
        } )

        it( `only warns without a real claude`, async () => {
            const { result, lines } = await codex_host( { find_claude: () => null } )
            expect( result ).toBe( true )
            expect( lines.join( `\n` ) ).toContain( `nested claude and the watchdog judge are unavailable` )
        } )

        it( `never probes codex for a Claude session`, async () => {
            const find_codex = () => {
                throw new Error( `codex probed` )
            }
            expect( ( await quietly( () => check_dependencies( { ...healthy, runtime: `host`, agent: `claude`, find_codex } ) ) ).result ).toBe( true )
        } )

    } )

    it( `skips babysit's claude shim on PATH`, () => {
        const files = { '/shim/claude': `# Installed ahead of the real claude on PATH.`, '/real/claude': `` }
        const found = find_real_claude( { env: { PATH: `/none:/shim:/real` }, is_executable: path => path in files, second_line: path => files[ path ] } )
        expect( found ).toBe( `/real/claude` )
        expect( find_real_claude( { env: { PATH: `/shim` }, is_executable: path => path in files, second_line: path => files[ path ] } ) ).toBeNull()
    } )

} )

describe( `Docker-less preflight`, () => {

    const healthy = { platform: `linux`, run: cmd => cmd === `python3` ? `3.12` : `2.1.330 (Claude Code)`, find_claude: () => `/usr/bin/claude` }
    const no_docker = args => check_dependencies( { ...healthy, ...args, exists: cmd => cmd !== `docker` } )

    // The runtime resolve_launch derives from a stored record
    const resolved = record => ( { host: session_runtime( record ) === `host` } )

    it( `a stored host record resumes without a docker binary`, async () => {
        const { lines } = await quietly( () => runtime_preflight( { cmd: { verb: `resume` }, mode: resolved( { runtime: `host` } ), agent: `claude` }, no_docker ) )
        expect( lines ).toEqual( [] )
    } )

    it( `a stored Docker record fails with "Docker not found … or run with --host"`, async () => {
        const lines = []
        const saved = log.error
        log.error = line => lines.push( line )
        try {
            expect( () => runtime_preflight( { cmd: { verb: `resume` }, mode: resolved( {} ), agent: `claude` }, no_docker ) ).toThrow( `Session launch aborted` )
        } finally {
            log.error = saved
        }
        expect( lines.join( `\n` ) ).toMatch( /Docker not found[\s\S]*or run with --host/ )
    } )

    it( `checks the resolved runtime with the agent, once per what main already passed`, () => {
        const calls = []
        const check = args => calls.push( args ) && true
        runtime_preflight( { cmd: {}, mode: { host: true }, agent: `codex` }, check )
        runtime_preflight( { cmd: { preflight: { runtime: `any`, agent: null } }, mode: {}, agent: `claude` }, check )
        // A typed `babysit codex --host` was checked up front
        runtime_preflight( { cmd: { preflight: { runtime: `host`, agent: `codex` } }, mode: { host: true }, agent: `codex` }, check )
        // `babysit resume 3 --host` knew no agent then
        runtime_preflight( { cmd: { preflight: { runtime: `host`, agent: null } }, mode: { host: true }, agent: `codex` }, check )
        expect( calls ).toEqual( [
            { runtime: `host`, agent: `codex` },
            { runtime: `docker`, agent: `claude` },
            { runtime: `host`, agent: `codex` },
        ] )
    } )

    it( `babysit list runs with no docker on PATH`, () => {
        const root = mkdtempSync( join( tmpdir(), `babysit-no-docker-` ) )
        try {
            const bin = join( root, `bin` )
            mkdirSync( bin )
            for( const tool of [ `tmux`, `git` ] ) symlinkSync( spawnSync( `sh`, [ `-c`, `command -v ${ tool }` ], { encoding: `utf8` } ).stdout.trim(), join( bin, tool ) )
            const index = new URL( `../src/index.js`, import.meta.url ).pathname
            const env = { HOME: root, PATH: bin, BABYSIT_HOME: join( root, `state` ), BABYSIT_TMUX_SOCKET: `babysit-no-docker-${ process.pid }`, TERM: `dumb` }

            const list = spawnSync( process.execPath, [ index, `list` ], { encoding: `utf8`, env, timeout: 30_000 } )
            expect( list.stderr ).not.toContain( `not found` )
            expect( list.status ).toBe( 0 )

            // A Docker-driving verb still names Docker up front
            const doctor = spawnSync( process.execPath, [ index, `doctor`, `--auth`, `claude` ], { encoding: `utf8`, env, timeout: 30_000 } )
            expect( doctor.status ).toBe( 1 )
            expect( `${ doctor.stdout }${ doctor.stderr }` ).toContain( `or run with --host` )
        } finally {
            rmSync( root, { recursive: true, force: true } )
        }
    }, 60_000 )

} )

describe( `agent cwd`, () => {

    it( `is the recorded scratch for restricted host launches; the workspace stays the project`, () => {
        const mudbox = { pwd: `/home/u/app`, run_workspace: `/home/u/.local/state/babysit/sandboxes/t1` }
        expect( session_agent_cwd( mudbox ) ).toBe( mudbox.run_workspace )
        expect( session_workspace( mudbox ) ).toBe( `/home/u/app` )
        expect( session_agent_cwd( { pwd: `/a`, clone_path: `/c` } ) ).toBe( `/c` )
        expect( session_agent_cwd( null ) ).toBeNull()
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
        expect( refusal( {}, { agent: `codex` } ) ).toBeNull()
        expect( refusal( {}, { agent: `opencode` } ) ).toContain( `--host supports Claude and Codex for now` )
        expect( refusal( { docker: true } ) ).toContain( `--docker` )
        expect( refusal( { adb: true } ) ).toContain( `--adb` )
        expect( refusal( {}, { flags: { ports: [ `3000:3000` ] } } ) ).toContain( `--port` )
        expect( refusal( { ignore_host_agents_md: true } ) ).toContain( `--ignore-host-agents-md` )
    } )

    it( `accepts mudbox and sandbox for Claude and Codex, refuses them for OpenCode`, () => {
        for( const agent of [ `claude`, `codex` ] ) {
            expect( refusal( { sandbox: true }, { agent } ) ).toBeNull()
            expect( refusal( { mudbox: true, yolo: true }, { agent } ) ).toBeNull()
        }
        expect( refusal( { sandbox: true }, { agent: `opencode` } ) ).toBe( HOST_OPENCODE_RESTRICTED )
        expect( refusal( { mudbox: true }, { agent: `opencode` } ) ).toBe( HOST_OPENCODE_RESTRICTED )
        expect( host_conflicts( { sandbox: true, mudbox: true } ) ).toEqual( [] )
    } )

    it( `refuses resuming a closed host sandbox, after the platform and agent checks`, () => {
        expect( refusal( { sandbox: true }, { resuming_sandbox: true } ) ).toBe( HOST_SANDBOX_RESUME )
        expect( refusal( { sandbox: true }, { resuming_sandbox: true, platform: `darwin` } ) ).toBe( HOST_LINUX_ONLY )
        expect( refusal( { mudbox: true } ) ).toBeNull()
    } )

    it( `keeps runtime fixed per conversation`, () => {
        expect( host_refusal( { ...base, flags: { host: true }, mode: { host: true }, stored_runtime: `docker` } ) ).toContain( `runtime is fixed` )
        expect( host_refusal( { ...base, flags: { host: true }, mode: { host: true }, stored_runtime: `host` } ) ).toBeNull()
    } )

    it( `lists device kinds and ports as typed`, () => {
        expect( host_conflicts( parse_args( [ `claude`, `--devices`, `--port`, `80` ] ).flags ) ).toEqual( [ `--adb`, `--ios`, `--mac`, `--windows`, `--port` ] )
        expect( host_conflicts( parse_args( [ `claude`, `--host`, `--clone`, `--yolo` ] ).flags ) ).toEqual( [] )
    } )

    it( `the launch menu refuses host with docker, devices, ports, sandbox, mudbox or OpenCode`, () => {
        const choose = argv => () => refuse_host_choice( parse_args( argv ) )
        expect( choose( [ `claude`, `--host`, `--clone` ] ) ).not.toThrow()
        expect( choose( [ `codex`, `--docker` ] ) ).not.toThrow()
        expect( choose( [ `claude`, `--host`, `--docker` ] ) ).toThrow( `--docker` )
        expect( choose( [ `claude`, `--host`, `--devices` ] ) ).toThrow( `--adb` )
        expect( choose( [ `claude`, `--host`, `--port`, `80` ] ) ).toThrow( `--port` )
        expect( choose( [ `claude`, `--host`, `--sandbox` ] ) ).not.toThrow()
        expect( choose( [ `codex`, `--host`, `--mudbox` ] ) ).not.toThrow()
        expect( choose( [ `opencode`, `--host`, `--sandbox` ] ) ).toThrow( `OpenCode has no OS sandbox` )
        expect( choose( [ `codex`, `--host` ] ) ).not.toThrow()
        expect( choose( [ `codex`, `--host`, `--docker` ] ) ).toThrow( `--docker` )
        expect( choose( [ `opencode`, `--host` ] ) ).toThrow( `Claude and Codex` )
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

    describe( `codex`, () => {

        const codex = passthrough => host_resume_refusal( { agent: `codex`, passthrough } )

        it( `refuses resume-latest naming Codex, the shared ~/.codex and the uuid form`, () => {
            const message = host_resume_refusal( { agent: `codex`, resume_latest: true } )
            expect( message ).toContain( `No native Codex session id` )
            expect( message ).toContain( `shared ~/.codex` )
            expect( message ).toContain( `babysit codex resume <session-uuid>` )
        } )

        // live: `babysit codex --host resume --last` parsed as Babysit's resume verb, passthrough [ --last ]
        it( `refuses Babysit's selector-less resume verb as Codex's own resume form`, () => {
            expect( host_resume_refusal( { agent: `codex`, bare_resume: true, passthrough: [ `--last` ] } ) ).toContain( `resume --last without a session id` )
            expect( host_resume_refusal( { agent: `codex`, bare_resume: true } ) ).toContain( `resume without a session id` )
            expect( host_resume_refusal( { agent: `codex`, bare_resume: true, passthrough: [ `-c`, `model=x` ] } ) ).toContain( `resume without` )
            expect( host_resume_refusal( { agent: `codex`, passthrough: [ `-c`, `model=x` ] } ) ).toBeNull()
        } )

        it( `refuses --last, --all and bare resume / fork (the picker)`, () => {
            const refused = [
                [ [ `resume`, `--last` ], `resume --last` ],
                [ [ `fork`, `--last` ], `fork --last` ],
                [ [ `resume`, `--all` ], `resume --all` ],
                [ [ `resume` ], `resume` ],
                [ [ `fork` ], `fork` ],
                [ [ `-m`, `gpt-5`, `resume`, `-c`, `model=x` ], `resume` ],
                [ [ `--yolo`, `resume`, `--last`, `fix it` ], `resume --last` ],
            ]
            for( const [ passthrough, form ] of refused ) expect( codex( passthrough ) ).toStartWith( `${ form } without a session id` )
        } )

        it( `never reads -c as continue; allows named resume / fork and plain prompts`, () => {
            const allowed = [
                [ `-c`, `model=x` ], [ `-c` ], [ `--continue` ],
                [ `resume`, `0b5c-uuid` ], [ `fork`, `0b5c-uuid`, `-c`, `k=v` ], [ `resume`, `0b5c-uuid`, `next prompt` ],
                [ `-c`, `resume` ], [ `fix the resume bug` ], [ `do this`, `resume` ], [ `--`, `resume` ],
            ]
            for( const passthrough of allowed ) expect( codex( passthrough ) ).toBeNull()
        } )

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

    it( `only warns for a Codex session: the route reaches nested claude, not the agent`, () => {
        const settings_route = () => ( { path: `/h/.claude/settings.json`, key: `ANTHROPIC_API_KEY` } )
        const check = { mode: { host: true }, account: { name: `work` }, env: {}, settings_route }
        expect( host_settings_refusal( { ...check, agent: `codex` } ) ).toBeNull()
        expect( host_settings_warning( { ...check, agent: `codex` } ) ).toContain( `nested claude in this --host session will use it` )
        expect( host_settings_warning( { ...check, agent: `claude` } ) ).toBeNull()
        expect( host_settings_warning( { ...check, agent: `codex`, account: null } ) ).toBeNull()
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
            startup_dialog: async () => null,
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

    it( `a Docker launch skips a prompt its agent never got ready for, and never parks it`, async () => {
        const { calls, seams } = harness()
        const launch = host_launch()
        await acquire_credentials( launch )
        await quietly( () => prepare_container( launch, seams ) )
        launch.initial_prompt = `Build the thing`
        // Past this point only the runtime flag differs from a Docker launch. Parking here would
        // also catch agents already busy on a typed prompt (reverted in 2.42.3)
        launch.mode = { ...launch.mode, host: false }

        const { lines } = await quietly( () => start_tmux_and_prompt( launch, seams ) )
        expect( calls.some( call => call.name === `defer_initial_prompt` ) ).toBe( false )
        expect( calls.some( call => call.name === `send_text` ) ).toBe( false )
        expect( lines.join( `\n` ) ).toContain( `Skipped initial prompt` )
    } )

    it( `names the startup dialog on screen when deferring`, async () => {
        const { seams } = harness()
        seams.startup_dialog = async () => `update`
        const launch = { ...host_launch(), agent: get_agent( `codex` ) }
        await acquire_credentials( launch, { host_gate: () => `usable` } )
        await quietly( () => prepare_container( launch, seams ) )
        launch.initial_prompt = `Build the thing`

        const { lines } = await quietly( () => start_tmux_and_prompt( launch, seams ) )
        expect( lines.join( `\n` ) ).toContain( `codex is offering an update (accepting it updates codex mid-session; skip it)` )
    } )

    it( `deferred prompt warning per dialog kind`, () => {
        expect( deferred_prompt_warning( `codex`, `trust`, `/w` ) ).toStartWith( `codex is asking to trust /w; answer in the session` )
        expect( deferred_prompt_warning( `claude`, `onboarding`, `/w` ) ).toContain( `first-run setup screen` )
        expect( deferred_prompt_warning( `claude`, `api_key`, `/w` ) ).toContain( `custom API key` )
        expect( deferred_prompt_warning( `claude`, null, `/w` ) ).toContain( `may be asking to trust /w` )
    } )

    it( `restricted: prepare gets the scratch cwd and socket mode, the prompt works in the scratch`, async () => {
        const { calls, seams } = harness()
        const scratch = join( dir, `state`, `sandboxes`, `host-test` )
        const launch = {
            ...host_launch(),
            mode: { host: true, mudbox: true, env_exclude: [] },
            restricted_launch: { run_workspace: scratch, unix_sockets: `open` },
            base_session_data: { babysit_id: `host-test`, launch_spec: {}, run_workspace: scratch },
        }
        await acquire_credentials( launch )
        await quietly( () => prepare_container( launch, seams ) )

        const [ { args: [ options ] } ] = calls.filter( call => call.name === `prepare_host_launch` )
        expect( options ).toMatchObject( { workspace: dir, run_workspace: scratch, unix_sockets: `open` } )
        expect( launch.initial_prompt ).toContain( `Workspace: ${ scratch }.` )
        expect( launch.initial_prompt ).toContain( `the project ${ dir } is read-only` )
    } )

    it( `unrestricted: prepare gets no scratch`, async () => {
        const { calls, seams } = harness()
        const launch = host_launch()
        await acquire_credentials( launch )
        await quietly( () => prepare_container( launch, seams ) )
        const [ { args: [ options ] } ] = calls.filter( call => call.name === `prepare_host_launch` )
        expect( options ).toMatchObject( { run_workspace: null, unix_sockets: null } )
    } )

    describe( `codex auth gate`, () => {

        const codex_launch = ( cmd = { verb: `start` } ) => ( { ...host_launch(), agent: get_agent( `codex` ), cmd } )
        const no_capture = {
            acquire_lease: () => {
                throw new Error( `lease on a host launch` )
            },
            setup: () => {
                throw new Error( `credential capture on a host launch` )
            },
        }

        it( `gates the user's own login from the launch env, never staging`, async () => {
            const envs = []
            const launch = codex_launch()
            await acquire_credentials( launch, { ...no_capture, host_gate: ( agent, env ) => envs.push( [ agent.name, env ] ) && `usable` } )
            expect( envs ).toEqual( [ [ `codex`, launch.launch_env ] ] )
            expect( launch.credentials.mounts ).toEqual( [] )
        } )

        it( `missing: asks, and aborts when declined or when nobody can be asked`, async () => {
            const asked = []
            const confirm = async names => asked.push( names ) && false
            await expect( quietly( () => acquire_credentials( codex_launch(), { ...no_capture, host_gate: () => `missing`, confirm } ) ) ).rejects.toThrow( `Session launch aborted` )
            expect( asked ).toEqual( [ [ `codex` ] ] )

            for( const cmd of [ { verb: `start`, recovering: true }, { verb: `start`, batch: true } ] ) {
                const launch = codex_launch( cmd )
                await expect( quietly( () => acquire_credentials( launch, { ...no_capture, host_gate: () => `missing`, confirm } ) ) ).rejects.toThrow( `Session launch aborted` )
                expect( launch.transaction.context ).toBe( `authentication abort` )
            }
            expect( asked ).toHaveLength( 1 )
        } )

        it( `missing but confirmed, refreshable and unknown all launch`, async () => {
            await acquire_credentials( codex_launch(), { ...no_capture, host_gate: () => `missing`, confirm: async () => true } )
            for( const state of [ `refreshable`, `unknown` ] ) await acquire_credentials( codex_launch(), { ...no_capture, host_gate: () => state } )
        } )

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

describe( `host codex shim`, () => {

    let dir
    beforeEach( () => {
        dir = mkdtempSync( join( tmpdir(), `babysit-codex-shim-` ) )
        for( const name of [ `shim`, `copy`, `real` ] ) mkdirSync( join( dir, name ) )
        writeFileSync( join( dir, `shim`, `codex` ), CODEX_SHIM_SOURCE )
        // A second babysit shim further along must be skipped, not chained into
        writeFileSync( join( dir, `copy`, `codex` ), CODEX_SHIM_SOURCE.replace( `exec "$real" --no-daemon`, `exec "$real" --twice` ) )
        writeFileSync( join( dir, `real`, `codex` ), `#!/bin/sh\nprintf '%s\\n' "$@"\n` )
        for( const name of [ `shim`, `copy`, `real` ] ) chmodSync( join( dir, name, `codex` ), 0o755 )
    } )
    afterEach( () => rmSync( dir, { recursive: true, force: true } ) )

    const run = ( ...args ) => {
        const PATH = [ `shim`, `copy`, `real` ].map( name => join( dir, name ) ).join( `:` ) + `:/usr/bin:/bin`
        const result = spawnSync( join( dir, `shim`, `codex` ), args, { encoding: `utf8`, env: { PATH } } )
        expect( result.status ).toBe( 0 )
        return result.stdout.split( `\n` ).filter( Boolean )
    }

    it( `adds --no-daemon to the interactive forms`, () => {
        expect( run() ).toEqual( [ `--no-daemon` ] )
        expect( run( `fix the bug` ) ).toEqual( [ `--no-daemon`, `fix the bug` ] )
        expect( run( `resume`, `abc` ) ).toEqual( [ `--no-daemon`, `resume`, `abc` ] )
        expect( run( `-c`, `model="x"`, `fork`, `--last` ) ).toEqual( [ `--no-daemon`, `-c`, `model="x"`, `fork`, `--last` ] )
        // A flag value that looks like a subcommand is not one
        expect( run( `-m`, `exec`, `hello` ) ).toEqual( [ `--no-daemon`, `-m`, `exec`, `hello` ] )
    } )

    it( `passes everything else through untouched`, () => {
        expect( run( `exec`, `hi` ) ).toEqual( [ `exec`, `hi` ] )
        expect( run( `-c`, `a=b`, `app-server`, `--listen`, `ws://x` ) ).toEqual( [ `-c`, `a=b`, `app-server`, `--listen`, `ws://x` ] )
        expect( run( `login`, `status` ) ).toEqual( [ `login`, `status` ] )
        expect( run( `features`, `list` ) ).toEqual( [ `features`, `list` ] )
        // --remote and --no-daemon are fatal together; one already given stays single
        expect( run( `resume`, `--remote`, `ws://x`, `abc` ) ).toEqual( [ `resume`, `--remote`, `ws://x`, `abc` ] )
        expect( run( `--remote=ws://x` ) ).toEqual( [ `--remote=ws://x` ] )
        expect( run( `--no-daemon`, `resume` ) ).toEqual( [ `--no-daemon`, `resume` ] )
        expect( run( `--help` ) ).toEqual( [ `--help` ] )
    } )

    it( `fails cleanly without a real codex`, () => {
        const result = spawnSync( join( dir, `shim`, `codex` ), [], { encoding: `utf8`, env: { PATH: `${ join( dir, `shim` ) }:${ join( dir, `copy` ) }` } } )
        expect( result.status ).toBe( 127 )
        expect( result.stderr ).toContain( `codex: not found on PATH` )
    } )

} )

describe( `restricted host gate`, () => {

    const state = `/home/u/.local/state/babysit/sandboxes`
    const gate_seams = ( overrides = {} ) => {
        const calls = []
        const seams = {
            scratch_dir: thread_id => `${ state }/${ thread_id }`,
            restricted_passthrough_refusal: options => {
                calls.push( [ `passthrough`, options ] )
                return null
            },
            restricted_readiness: async options => {
                calls.push( [ `readiness`, options ] )
                return { ok: true, unix_sockets: `filtered` }
            },
            ...overrides,
        }
        return { calls, seams }
    }

    // Run the gate quietly: { result } when it passes, { refused } with the logged reason when it throws
    const gate = async ( options = {}, seams = gate_seams().seams ) => {
        const { result, lines } = await quietly( () => restricted_host_gate( {
            mode: { host: true, mudbox: true }, agent: `claude`, passthrough: [ `--model`, `opus` ],
            workspace: `/home/u/app`, thread_id: `t1`, launch_env: { PATH: `/bin` }, babysit_dir: `/home/u/.babysit`,
            ...options,
        }, seams ).catch( error => ( { error } ) ) )
        if( result?.error ) return { refused: lines.join( `\n` ), error: result.error.message }
        return { result }
    }

    it( `does nothing for unrestricted launches`, async () => {
        const { calls, seams } = gate_seams()
        expect( ( await gate( { mode: { host: true } }, seams ) ).result ).toEqual( {} )
        expect( ( await gate( { mode: { sandbox: true } }, seams ) ).result ).toEqual( {} )
        expect( calls ).toEqual( [] )
    } )

    it( `returns the thread's scratch and probed socket mode, after passthrough then readiness`, async () => {
        const { calls, seams } = gate_seams()
        const { result } = await gate( {}, seams )
        expect( result ).toEqual( { run_workspace: `${ state }/t1`, unix_sockets: `filtered` } )
        expect( calls ).toEqual( [
            [ `passthrough`, { agent: `claude`, passthrough: [ `--model`, `opus` ] } ],
            [ `readiness`, { agent: `claude`, mode: { host: true, mudbox: true }, workspace: `/home/u/app`, scratch: `${ state }/t1`, launch_env: { PATH: `/bin` } } ],
        ] )
    } )

    it( `keeps a resumed thread's recorded scratch when it is still babysit's own, else derives it`, async () => {
        const base = mkdtempSync( join( tmpdir(), `babysit-gate-` ) )
        try {
            // Launched under another XDG_STATE_HOME: same cwd on resume or boot recovery
            const kept = join( base, `babysit`, `sandboxes`, `t1` )
            mkdirSync( kept, { recursive: true, mode: 0o700 } )
            expect( ( await gate( { stored_scratch: kept } ) ).result.run_workspace ).toBe( kept )

            // Another thread's dir, a path off babysit's shape, a linked root: derived from the current root
            const odd = join( base, `odd`, `sandboxes`, `t1` )
            mkdirSync( odd, { recursive: true } )
            const linked = join( base, `linked`, `babysit` )
            mkdirSync( linked, { recursive: true } )
            symlinkSync( join( base, `babysit`, `sandboxes` ), join( linked, `sandboxes` ) )
            for( const stored_scratch of [ join( base, `babysit`, `sandboxes`, `t2` ), odd, join( linked, `sandboxes`, `t1` ), `${ kept }/../t1`, null ] ) {
                expect( ( await gate( { stored_scratch } ) ).result.run_workspace ).toBe( `${ state }/t1` )
            }
        } finally {
            rmSync( base, { recursive: true, force: true } )
        }
    } )

    it( `refuses overlapping paths before any probe`, async () => {
        const overlaps = [
            [ { workspace: `/home/u` }, `would sit inside the read-only workspace /home/u` ],
            [ { workspace: state }, `would sit inside the read-only workspace` ],
            [ { workspace: `${ state }/t1`, mode: { host: true, sandbox: true } }, `sits inside the host scratch dir` ],
            [ { workspace: `${ state }/t1/sub` }, `sits inside the host scratch dir` ],
            [ { babysit_dir: `/home/u/.local` }, `which the sandbox hides` ],
        ]
        for( const [ options, reason ] of overlaps ) {
            const { calls, seams } = gate_seams()
            const { refused, error } = await gate( options, seams )
            expect( error ).toBe( `Session launch aborted; see diagnostic above` )
            expect( refused ).toContain( reason )
            expect( calls ).toEqual( [] )
        }
        expect( ( await gate( { workspace: `/home/u/.local/state/babysit/sandboxes-other` } ) ).result.run_workspace ).toBe( `${ state }/t1` )
        // A sandbox attaches no workspace: launching from home is fine
        expect( ( await gate( { workspace: `/home/u`, mode: { host: true, sandbox: true } } ) ).result.run_workspace ).toBe( `${ state }/t1` )
    } )

    it( `refuses a passthrough the allowlist rejects, without probing`, async () => {
        const { calls, seams } = gate_seams( { restricted_passthrough_refusal: () => `--add-dir is not allowed with --mudbox on the host.` } )
        expect( ( await gate( {}, seams ) ).refused ).toBe( `--add-dir is not allowed with --mudbox on the host.` )
        expect( calls ).toEqual( [] )
    } )

    it( `refuses with the readiness error`, async () => {
        const { seams } = gate_seams( { restricted_readiness: async () => ( { ok: false, error: `socat is missing: sudo apt-get install -y socat` } ) } )
        expect( ( await gate( { mode: { host: true, sandbox: true } }, seams ) ).refused ).toBe( `socat is missing: sudo apt-get install -y socat` )
    } )

} )

describe( `codex_host_command tool-shell PATH`, () => {

    const base = { binary: `/usr/bin/codex`, args: [ `-m`, `x` ], workspace: `/w`, launch_env: { HOME: `/h` } }
    const command = ( config = ``, options = {} ) => codex_host_command( { ...base, ...options }, { read: () => config, toplevel: () => null } )
    const path_pair = cmd => cmd.find( arg => arg.startsWith( `shell_environment_policy.set.PATH=` ) )

    // Codex sources the user's rc snapshot, which prepends ~/.local/bin ahead of the shims
    it( `pins the agent PATH (run/<id>/bin first) ahead of the passthrough args`, () => {
        const cmd = command( ``, { path: `/run/x/bin:/usr/bin` } )
        expect( path_pair( cmd ) ).toBe( `shell_environment_policy.set.PATH="/run/x/bin:/usr/bin"` )
        expect( cmd.slice( -2 ) ).toEqual( [ `-m`, `x` ] )
    } )

    it( `leaves a user's own set.PATH and a missing PATH alone`, () => {
        expect( path_pair( command( `[shell_environment_policy.set]\nPATH = "/mine"\n`, { path: `/run/x/bin` } ) ) ).toBeUndefined()
        expect( path_pair( command( `` ) ) ).toBeUndefined()
    } )

} )
