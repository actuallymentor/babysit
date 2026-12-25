import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { EventEmitter } from 'node:events'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { prepare_host_launch } from '../src/runtime/host/prepare.js'
import { create_host_tmp } from '../src/runtime/host/sandbox.js'
import { NO_SCOPE_WARNING, SCOPED_ENV, host_entry, parse_scope, user_manager_dir, user_manager_env } from '../src/runtime/host/entry.js'
import { CLAUDE_SHIM_SOURCE } from '../src/docker/assets/claude_shim.js'
import { get_agent } from '../src/agents/index.js'
import { build_agent_command } from '../src/docker/run.js'
import { parse as parse_toml } from 'smol-toml'
import { CODEX_SHIM_SOURCE } from '../src/runtime/host/codex.js'
import { get_process_identity } from '../src/utils/process_identity.js'

// End to end without tmux: prepare writes the files, the pane command runs
// the real entry, real python3 and capture.py, and a fake `claude`.

const index = new URL( `../src/index.js`, import.meta.url ).pathname
const mode_of = path => statSync( path ).mode & 0o777
const wait_for = async ( check, timeout_ms = 10_000 ) => {
    for( let waited = 0; waited < timeout_ms; waited += 50 ) {
        if( check() ) return true
        await new Promise( resolve => setTimeout( resolve, 50 ) )
    }
    return false
}

let root
let roots
let launch_id
let control_id

const fake_codex = () => {
    mkdirSync( join( root, `bin` ), { recursive: true } )
    writeFileSync( join( root, `bin`, `codex` ), `#!/bin/sh\nexit 0\n` )
    chmodSync( join( root, `bin`, `codex` ), 0o755 )
}

const fake_claude = body => {
    mkdirSync( join( root, `bin` ), { recursive: true } )
    writeFileSync( join( root, `bin`, `claude` ), `#!/bin/sh\n${ body }\n` )
    chmodSync( join( root, `bin`, `claude` ), 0o755 )
}

const prepare = ( overrides = {}, seams = {} ) => prepare_host_launch( {
    babysit_id: `20261201-120000-abcdef123456`,
    agent: get_agent( `claude` ),
    agent_cmd: [ `claude`, `--dangerously-skip-permissions` ],
    launch_env: { PATH: `${ join( root, `bin` ) }:/usr/bin:/bin`, HOME: root, ANTHROPIC_API_KEY: `user-key`, TMUX: `x` },
    claude_login: { account: { name: `work`, token: `account-token` }, route: `ANTHROPIC_API_KEY` },
    mode: { yolo: true },
    workspace: join( root, `my 'ws'` ),
    completion_capture: { launch_id, file: `/tmp/.babysit-completion-${ launch_id }/message.json` },
    control_id,
    exit_sentinel: `sentinel-1`,
    env_exclude: [],
    ...overrides,
}, { roots, self: [ process.execPath, index ], ...seams } )

beforeEach( () => {
    root = mkdtempSync( join( tmpdir(), `babysit-host-entry-` ) )
    roots = { sessions: join( root, `state`, `sessions` ), run: join( root, `state`, `run` ) }
    launch_id = randomUUID()
    control_id = randomUUID()
    mkdirSync( join( root, `my 'ws'` ) )
} )

afterEach( () => {
    rmSync( root, { recursive: true, force: true } )
    rmSync( `/tmp/.babysit-completion-${ launch_id }`, { recursive: true, force: true } )
    rmSync( `/tmp/.babysit-control-${ control_id }`, { recursive: true, force: true } )
} )

describe( `prepare_host_launch`, () => {

    it( `writes private secrets, agent-readable helpers and a quoted pane command`, async () => {
        fake_claude( `exit 0` )
        const prepared = await prepare()
        const session_dir = join( roots.sessions, `20261201-120000-abcdef123456` )
        const run_dir = join( roots.run, `20261201-120000-abcdef123456` )

        expect( prepared ).toMatchObject( { container_id: null, deferred: false, host_launch: { version: 1, agent_bin: join( root, `bin`, `claude` ) } } )
        expect( mode_of( session_dir ) ).toBe( 0o700 )
        expect( mode_of( join( session_dir, `launch.json` ) ) ).toBe( 0o600 )
        expect( readFileSync( join( session_dir, `account.env` ), `utf8` ) ).toBe( `CLAUDE_CODE_OAUTH_TOKEN=account-token\n` )
        expect( readFileSync( join( run_dir, `bin`, `claude` ), `utf8` ) ).toBe( CLAUDE_SHIM_SOURCE )
        expect( readFileSync( join( run_dir, `bin`, `babysit` ), `utf8` ) ).toBe( `#!/bin/sh\nexec ${ process.execPath } ${ index } "$@"\n` )
        expect( mode_of( `/tmp/.babysit-completion-${ launch_id }` ) ).toBe( 0o700 )
        expect( mode_of( `/tmp/.babysit-control-${ control_id }` ) ).toBe( 0o700 )

        // Completion hooks name absolute paths; the bypass dialog skip rides only with --yolo
        const settings = JSON.parse( readFileSync( join( run_dir, `claude-settings.json` ), `utf8` ) )
        // YOLO's permission hook, by the same helper
        expect( settings.hooks.PermissionRequest[ 0 ].hooks[ 0 ].command ).toEndWith( `${ run_dir }/capture.py approve` )
        expect( settings.skipDangerousModePermissionPrompt ).toBe( true )
        expect( settings.hooks.Stop[ 0 ].hooks[ 0 ].command ).toMatch( new RegExp( `^/\\S*python3 ${ run_dir }/capture.py claude$` ) )

        // The workspace path carries a space and quotes
        expect( prepared.command ).toBe( `cd '${ join( root, `my '\\''ws'\\''` ) }' && exec ${ process.execPath } ${ index } __host-entry ${ session_dir }` )

        await prepared.abort()
        expect( existsSync( session_dir ) || existsSync( run_dir ) || existsSync( `/tmp/.babysit-completion-${ launch_id }` ) ).toBe( false )
    } )

    it( `abort kills a live tmux session by name even without owned.json`, async () => {
        fake_claude( `exit 0` )
        const calls = []
        const tmux = live => ( {
            stop: async () => calls.push( `stop` ),
            tmux_alive: async name => ( calls.push( `has ${ name }` ), live ),
            tmux_kill: async name => calls.push( `kill ${ name }` ),
        } )
        const prepared = await prepare( { tmux_session: `babysit-ws-claude` }, tmux( true ) )
        await prepared.abort()
        expect( calls ).toEqual( [ `has babysit-ws-claude`, `kill babysit-ws-claude` ] )
        expect( existsSync( join( roots.sessions, `20261201-120000-abcdef123456` ) ) ).toBe( false )

        // A pane already gone is left alone; a handed-off launch is the monitor's
        calls.length = 0
        await ( await prepare( { tmux_session: `babysit-ws-claude` }, tmux( false ) ) ).abort()
        expect( calls ).toEqual( [ `has babysit-ws-claude` ] )
        calls.length = 0
        const handed = await prepare( { tmux_session: `babysit-ws-claude` }, tmux( true ) )
        handed.handoff()
        await handed.abort()
        expect( calls ).toEqual( [] )
        rmSync( join( roots.sessions, `20261201-120000-abcdef123456` ), { recursive: true, force: true } )
        rmSync( join( roots.run, `20261201-120000-abcdef123456` ), { recursive: true, force: true } )
    } )

    it( `refuses a planted capture dir and leaves it alone`, async () => {
        fake_claude( `exit 0` )
        mkdirSync( `/tmp/.babysit-completion-${ launch_id }`, { mode: 0o755 } )
        await expect( prepare() ).rejects.toThrow( /EEXIST/ )
        expect( existsSync( `/tmp/.babysit-completion-${ launch_id }` ) ).toBe( true )
        expect( existsSync( join( roots.sessions, `20261201-120000-abcdef123456` ) ) ).toBe( false )
    } )

    it( `refuses when only babysit shims are on PATH`, async () => {
        await expect( prepare( { launch_env: { PATH: `/nonexistent`, HOME: root } } ) ).rejects.toThrow( /claude not found on PATH/ )
    } )

} )

describe( `prepare_host_launch restricted`, () => {

    const id = `20261201-120000-abcdef123456`
    const thread = `20261130-090000-0123456789ab`
    const scratch = () => join( roots.scratch, thread )
    const spec = () => JSON.parse( readFileSync( join( roots.sessions, id, `launch.json` ), `utf8` ) )
    const restricted = ( overrides = {}, seams = {} ) => prepare( { mode: { yolo: true, host: true, mudbox: true }, run_workspace: scratch(), ...overrides }, { stop: async () => {}, ...seams } )
    beforeEach( () => {
        roots.scratch = join( root, `state`, `sandboxes` )
    } )

    it( `Claude mudbox: cwd is a freshly wiped scratch, overlay merged with the hooks, per-session TMPDIR`, async () => {
        fake_claude( `exit 0` )
        mkdirSync( join( scratch(), `.claude` ), { recursive: true, mode: 0o700 } )
        writeFileSync( join( scratch(), `.claude`, `settings.json` ), `{"sandbox":{"enabled":false}}` )
        const prepared = await restricted( { unix_sockets: `open` } )

        // Wiped and recreated empty, private
        expect( readdirSync( scratch() ) ).toEqual( [] )
        expect( mode_of( scratch() ) ).toBe( 0o700 )
        expect( spec().cwd ).toBe( scratch() )
        expect( prepared.command.startsWith( `cd ${ scratch() } && exec ` ) ).toBe( true )

        // Claude's temp dir is the session's own, short enough that Claude
        // never falls back to the shared /tmp/claude-$UID; recorded for teardown
        const tmp = spec().env.CLAUDE_CODE_TMPDIR
        expect( tmp ).toMatch( /^\/tmp\/bsy-[0-9a-f]{8}$/ )
        expect( mode_of( tmp ) ).toBe( 0o700 )
        expect( prepared.host_launch.tmp ).toBe( tmp )

        const settings = JSON.parse( readFileSync( join( roots.run, id, `claude-settings.json` ), `utf8` ) )
        expect( settings.skipDangerousModePermissionPrompt ).toBe( true )
        expect( settings.hooks.Stop ).toBeDefined()
        // Babysit's own deny rules live in this overlay: the pane approver answers here
        expect( settings.hooks.PermissionRequest ).toBeUndefined()
        expect( settings.sandbox ).toMatchObject( { enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false, network: { allowAllUnixSockets: true } } )
        expect( settings.sandbox.filesystem.allowWrite ).toEqual( [ `/tmp/.babysit-control-${ control_id }` ] )
        expect( settings.sandbox.filesystem.denyWrite ).toEqual( [ join( root, `my 'ws'` ) ] )
        expect( settings.sandbox.filesystem.denyRead ).toContain( join( root, `.babysitrc` ) )
        expect( settings.permissions.deny ).toContain( `mcp__*` )

        expect( prepared.host_launch ).toMatchObject( { roots: { run: join( roots.run, id ), scratch: scratch() }, sandbox: { version: 1, unix_sockets: `open` } } )

        // Abort takes the scratch and the temp root with it
        await prepared.abort()
        expect( existsSync( scratch() ) ).toBe( false )
        expect( existsSync( tmp ) ).toBe( false )
    } )

    it( `Claude: endpoints --env-exclude hid from the launch env stay denied`, async () => {
        fake_claude( `exit 0` )
        const launch_env = { PATH: `${ join( root, `bin` ) }:/usr/bin:/bin`, HOME: root }
        const host_env = { ...launch_env, SSH_AUTH_SOCK: `/tmp/ssh-excluded/agent.1`, DOCKER_HOST: `unix:///srv/excluded.sock` }
        const prepared = await restricted( { launch_env, host_env } )
        const settings = JSON.parse( readFileSync( join( roots.run, id, `claude-settings.json` ), `utf8` ) )
        expect( settings.sandbox.filesystem.denyRead ).toEqual( expect.arrayContaining( [ `/tmp/ssh-excluded`, `/srv/excluded.sock` ] ) )
        expect( spec().env.SSH_AUTH_SOCK ).toBeUndefined()
        await prepared.abort()
    } )

    it( `Claude: a failed preparation removes the temp root it created`, async () => {
        fake_claude( `exit 0` )
        const made = []
        const host_tmp = () => {
            const path = create_host_tmp()
            made.push( path )
            return path
        }
        await expect( restricted( {}, { host_tmp, self: null } ) ).rejects.toThrow()
        expect( made ).toHaveLength( 1 )
        expect( existsSync( made[ 0 ] ) ).toBe( false )
    } )

    it( `Claude sandbox defaults to filtered sockets; a plain host launch keeps the project cwd and no overlay`, async () => {
        fake_claude( `exit 0` )
        const sandboxed = await restricted( { mode: { host: true, sandbox: true } } )
        const settings = JSON.parse( readFileSync( join( roots.run, id, `claude-settings.json` ), `utf8` ) )
        expect( settings.sandbox.network ).toEqual( {} )
        expect( settings.sandbox.filesystem.denyWrite ).toEqual( [] )
        expect( settings.skipDangerousModePermissionPrompt ).toBeUndefined()
        expect( sandboxed.host_launch.sandbox ).toEqual( { version: 1, unix_sockets: `filtered` } )
        await sandboxed.abort()

        const plain = await prepare( { mode: { host: true, yolo: true }, run_workspace: scratch() } )
        expect( spec().cwd ).toBe( join( root, `my 'ws'` ) )
        expect( spec().env.CLAUDE_CODE_TMPDIR ).toBeUndefined()
        expect( JSON.parse( readFileSync( join( roots.run, id, `claude-settings.json` ), `utf8` ) ).sandbox ).toBeUndefined()
        expect( plain.host_launch.sandbox ).toBeUndefined()
        expect( existsSync( scratch() ) ).toBe( false )
        await plain.abort()
    } )

    it( `Codex: cwd and trust are the scratch, no Claude temp dir or overlay`, async () => {
        mkdirSync( join( root, `bin` ), { recursive: true } )
        writeFileSync( join( root, `bin`, `codex` ), `#!/bin/sh\nexit 0\n` )
        chmodSync( join( root, `bin`, `codex` ), 0o755 )
        // Codex denies existing secrets only (bwrap mounts over each)
        mkdirSync( join( root, `.ssh` ) )
        mkdirSync( join( root, `codex-home` ) )
        writeFileSync( join( root, `codex-home`, `auth.json` ), `{}` )
        // A user's apps=true would keep the codex_apps MCP server, outside the sandbox
        writeFileSync( join( root, `codex-home`, `config.toml` ), `[features]\napps = true\n` )
        const prepared = await restricted( {
            agent: get_agent( `codex` ),
            agent_cmd: build_agent_command( get_agent( `codex` ), { yolo: true, host: true, mudbox: true }, [], { restricted: true, scratch: scratch() } ),
            launch_env: { PATH: `${ join( root, `bin` ) }:/usr/bin:/bin`, HOME: root, CODEX_HOME: join( root, `codex-home` ) },
            claude_login: null,
        } )
        expect( spec().cwd ).toBe( scratch() )

        // The profile gains this session's control dir and the secret list from the launch env
        const value = spec().command.find( arg => arg.startsWith( `permissions.babysit=` ) )
        const { filesystem } = parse_toml( `p=${ value.slice( `permissions.babysit=`.length ) }` ).p
        expect( filesystem[ `/tmp/.babysit-control-${ control_id }` ] ).toBe( `write` )
        expect( filesystem[ join( root, `.ssh` ) ] ).toBe( `deny` )
        expect( filesystem[ join( root, `codex-home`, `auth.json` ) ] ).toBe( `deny` )
        expect( filesystem[ join( root, `.babysitrc` ) ] ).toBeUndefined()
        expect( spec().command ).toContain( `default_permissions="babysit"` )
        const apps = spec().command.indexOf( `features.apps=false` )
        expect( apps ).toBeGreaterThan( spec().command.indexOf( `-c` ) )
        expect( spec().command[ apps - 1 ] ).toBe( `-c` )
        expect( spec().command ).not.toContain( `--dangerously-bypass-approvals-and-sandbox` )
        expect( spec().command ).toContain( `projects={${ JSON.stringify( scratch() ) }={trust_level="trusted"}}` )
        expect( spec().env.CLAUDE_CODE_TMPDIR ).toBeUndefined()
        expect( existsSync( join( roots.run, id, `claude-settings.json` ) ) ).toBe( false )
        expect( prepared.host_launch.sandbox ).toEqual( { version: 1, unix_sockets: null } )
        await prepared.abort()
    } )

    it( `Codex fails closed without the profile or with a bypass flag`, async () => {
        fake_codex()
        const codex_launch = agent_cmd => restricted( { agent: get_agent( `codex` ), agent_cmd, claude_login: null, launch_env: { PATH: `${ join( root, `bin` ) }:/usr/bin:/bin`, HOME: root, CODEX_HOME: join( root, `codex-home` ) } } )
        await expect( codex_launch( [ `codex`, `--dangerously-bypass-approvals-and-sandbox` ] ) ).rejects.toThrow( /permission profile/ )
        const with_bypass = [ ...build_agent_command( get_agent( `codex` ), { host: true, mudbox: true }, [], { restricted: true, scratch: scratch() } ), `-s`, `danger-full-access` ]
        await expect( codex_launch( with_bypass ) ).rejects.toThrow( /permission profile/ )
        expect( existsSync( join( roots.sessions, id ) ) ).toBe( false )
    } )

    it( `refuses a missing, misplaced or linked scratch and never follows the link`, async () => {
        fake_claude( `exit 0` )
        await expect( restricted( { run_workspace: null } ) ).rejects.toThrow( /needs its scratch dir/ )
        await expect( restricted( { run_workspace: join( root, `elsewhere` ) } ) ).rejects.toThrow( /Invalid sandbox scratch dir/ )
        await expect( restricted( { run_workspace: `${ scratch() }/../${ thread }` } ) ).rejects.toThrow( /Invalid sandbox scratch dir/ )

        const target = join( root, `precious` )
        mkdirSync( target )
        writeFileSync( join( target, `keep` ), `x` )
        mkdirSync( roots.scratch, { recursive: true, mode: 0o700 } )
        symlinkSync( target, scratch() )
        await expect( restricted() ).rejects.toThrow( /Unsafe sandbox scratch dir/ )
        expect( readFileSync( join( target, `keep` ), `utf8` ) ).toBe( `x` )
        expect( existsSync( join( roots.sessions, id ) ) ).toBe( false )
    } )

} )

describe( `host_entry`, () => {

    it( `runs the agent under capture, records ownership, persists the receipt and prints the sentinel`, async () => {
        fake_claude( `printf '%s\\n' "$*" > "$HOME/args"; env > "$HOME/env"; exit 3` )
        const prepared = await prepare()
        const session_dir = join( roots.sessions, `20261201-120000-abcdef123456` )

        const result = spawnSync( `sh`, [ `-c`, prepared.command ], { encoding: `utf8`, env: { PATH: `/usr/bin:/bin`, TERM: `dumb` } } )
        expect( result.stdout ).toContain( `__BABYSIT_AGENT_EXIT__:sentinel-1:3` )
        expect( result.status ).toBe( 3 )
        expect( await prepared.await_started() ).toBe( true )

        // Consumed: the token-bearing snapshot is gone
        expect( existsSync( join( session_dir, `launch.json` ) ) ).toBe( false )

        const owned = JSON.parse( readFileSync( join( session_dir, `owned.json` ), `utf8` ) )
        expect( owned ).toMatchObject( { version: 1, entry_pid: expect.any( Number ), agent_pid: expect.any( Number ) } )
        expect( owned.start_time ).toBeTruthy()

        const receipt = JSON.parse( readFileSync( join( session_dir, `receipts`, `${ launch_id }.exit.json` ), `utf8` ) )
        expect( receipt ).toMatchObject( { version: 1, launch_id, agent: `claude`, exit_status: 3, interrupted: false } )

        // The agent got the settings overlay, the account token, no competing route, no tmux
        expect( readFileSync( join( root, `args` ), `utf8` ) ).toContain( `--dangerously-skip-permissions --settings ${ join( roots.run, `20261201-120000-abcdef123456`, `claude-settings.json` ) }` )
        const env = readFileSync( join( root, `env` ), `utf8` )
        expect( env ).toContain( `CLAUDE_CODE_OAUTH_TOKEN=account-token` )
        expect( env ).toContain( `BABYSIT_COMPLETION_ROOT_PID=` )
        expect( env ).not.toContain( `ANTHROPIC_API_KEY` )
        expect( env ).not.toMatch( /^TMUX=/m )

        await prepared.abort()
    } )

    it( `forwards a hangup and reports the interrupted zero as 143`, async () => {
        // The agent marks its trap armed: a hangup before that would kill it outright (129)
        fake_claude( `trap 'exit 0' HUP; touch "$HOME/trapped"; while :; do sleep 0.05; done` )
        const prepared = await prepare()
        const session_dir = join( roots.sessions, `20261201-120000-abcdef123456` )

        const child = spawn( `sh`, [ `-c`, prepared.command ], { env: { PATH: `/usr/bin:/bin` } } )
        let output = ``
        child.stdout.on( `data`, chunk => output += chunk )
        const closed = new Promise( resolve => child.on( `close`, resolve ) )

        expect( await wait_for( () => existsSync( join( session_dir, `owned.json` ) ) && existsSync( join( root, `trapped` ) ) ) ).toBe( true )
        const { entry_pid } = JSON.parse( readFileSync( join( session_dir, `owned.json` ), `utf8` ) )
        process.kill( entry_pid, `SIGHUP` )
        await closed

        expect( output ).toContain( `__BABYSIT_AGENT_EXIT__:sentinel-1:143` )
        const receipt = JSON.parse( readFileSync( join( session_dir, `receipts`, `${ launch_id }.exit.json` ), `utf8` ) )
        expect( receipt ).toMatchObject( { exit_status: 0, interrupted: true } )
        await prepared.abort()
    } )

    it( `refuses a session dir that is not private, a symlink, or relative`, async () => {
        const lines = []
        const seams = { write: line => lines.push( line ), exit: code => code, manager_dir: () => null }

        const open = join( root, `open` )
        mkdirSync( open, { mode: 0o755 } )
        chmodSync( open, 0o755 )
        writeFileSync( join( open, `launch.json` ), `{}` )
        expect( await host_entry( open, seams ) ).toBe( 1 )
        expect( lines.pop() ).toMatch( /mode 755/ )

        const real = join( root, `real` )
        mkdirSync( real, { mode: 0o700 } )
        symlinkSync( real, join( root, `link` ) )
        expect( await host_entry( join( root, `link` ), seams ) ).toBe( 1 )
        expect( lines.pop() ).toMatch( /not a directory/ )

        expect( await host_entry( `relative/dir`, seams ) ).toBe( 1 )
        expect( lines.pop() ).toMatch( /absolute/ )
    } )

} )

describe( `host Codex`, () => {

    // owned.json names this very process: abort must never signal it
    const codex_prepare = ( overrides = {}, seams = {} ) => prepare( {
        agent: get_agent( `codex` ),
        agent_cmd: [ `codex`, `--dangerously-bypass-approvals-and-sandbox`, `--model`, `gpt-6-astra` ],
        launch_env: { PATH: `${ join( root, `bin` ) }:/usr/bin:/bin`, HOME: root, CODEX_HOME: join( root, `codex-home` ) },
        claude_login: null,
        mode: { yolo: true, host: true },
        ...overrides,
    }, { stop: async () => {}, ...seams } )
    const session_dir = () => join( roots.sessions, `20261201-120000-abcdef123456` )
    const run_dir = () => join( roots.run, `20261201-120000-abcdef123456` )
    const spec = () => JSON.parse( readFileSync( join( session_dir(), `launch.json` ), `utf8` ) )

    // host_entry runs in this process here: drop the signal handlers it adds
    const signals = [ `SIGINT`, `SIGHUP`, `SIGTERM` ]
    let listeners
    beforeEach( () => {
        listeners = Object.fromEntries( signals.map( signal => [ signal, process.listeners( signal ) ] ) )
    } )
    afterEach( () => signals.forEach( signal => process.listeners( signal )
        .filter( listener => !listeners[ signal ].includes( listener ) )
        .forEach( listener => process.off( signal, listener ) ) ) )

    it( `prepare: no Claude settings, first-run overrides after the binary, codex shim, resolved roots`, async () => {
        fake_codex()
        mkdirSync( join( root, `codex-home` ) )
        writeFileSync( join( root, `codex-home`, `config.toml` ), `[features]\napps = true\n` )
        const prepared = await codex_prepare()

        expect( existsSync( join( run_dir(), `claude-settings.json` ) ) ).toBe( false )
        expect( readFileSync( join( run_dir(), `bin`, `codex` ), `utf8` ) ).toBe( CODEX_SHIM_SOURCE )
        expect( existsSync( join( run_dir(), `bin`, `claude` ) ) ).toBe( true )

        const { command, env, agent } = spec()
        expect( agent ).toBe( `codex` )
        expect( command[ 0 ] ).toBe( join( root, `bin`, `codex` ) )
        expect( command.slice( 1, 3 ) ).toEqual( [ `-c`, `check_for_update_on_startup=false` ] )
        expect( command ).not.toContain( `--settings` )
        expect( command ).not.toContain( `features.apps=false` )
        expect( command ).toContain( `projects={${ JSON.stringify( join( root, `my 'ws'` ) ) }={trust_level="trusted"}}` )
        expect( command.slice( -3 ) ).toEqual( [ `--dangerously-bypass-approvals-and-sandbox`, `--model`, `gpt-6-astra` ] )
        expect( env ).toMatchObject( { CODEX_HOME: join( root, `codex-home` ), BABYSIT_CAPTURE_HELPER: join( run_dir(), `capture.py` ) } )
        expect( env.CODEX_SQLITE_HOME ).toBeUndefined()

        expect( prepared.host_launch.roots ).toEqual( { run: run_dir(), state: [ join( root, `codex-home`, `sessions` ), join( root, `codex-home` ) ] } )
        await prepared.abort()
    } )

    it( `prepare refuses a python without tomllib, and invalid config.toml, leaving nothing behind`, async () => {
        fake_codex()
        await expect( codex_prepare( {}, { tomllib: () => {
            throw new Error( `Host Codex sessions need python >= 3.11 (tomllib)` )
        } } ) ).rejects.toThrow( /python >= 3.11/ )
        expect( existsSync( session_dir() ) ).toBe( false )

        mkdirSync( join( root, `codex-home` ) )
        writeFileSync( join( root, `codex-home`, `config.toml` ), `token = "sk-secret" junk` )
        await expect( codex_prepare() ).rejects.toThrow( /^Invalid Codex config.toml at line 1/ )
        expect( existsSync( session_dir() ) || existsSync( run_dir() ) || existsSync( `/tmp/.babysit-completion-${ launch_id }` ) ).toBe( false )
    } )

    it( `entry: runs the supervisor in-process, records each spawned group, persists the receipt`, async () => {
        fake_codex()
        const prepared = await codex_prepare()
        const { command, python, helper } = spec()
        const lines = []
        const calls = []
        const supervise = async ( argv, options ) => {
            calls.push( { argv, options, owned: JSON.parse( readFileSync( join( session_dir(), `owned.json` ), `utf8` ) ) } )
            // This process's own group stands in for a live detached group
            options.on_spawn( { role: `codex-app-server`, pid: process.pid, pgid: process.pid, start_time: get_process_identity() } )
            return 7
        }

        const status = await host_entry( session_dir(), { load_launch: async () => supervise, write: line => lines.push( line ), exit: code => code, manager_dir: () => null } )
        expect( status ).toBe( 7 )

        const [ { argv, options, owned } ] = calls
        expect( argv ).toEqual( [ python, helper, `launch`, `codex`, ...command ] )
        expect( options ).toMatchObject( { no_daemon: true, env: { BABYSIT_CAPTURE_HELPER: helper, CODEX_HOME: join( root, `codex-home` ) } } )
        expect( options.ws_auth.token ).toMatch( /^[0-9a-f]{64}$/ )
        expect( owned ).toMatchObject( { version: 1, entry_pid: process.pid, groups: [] } )
        expect( owned.agent_pid ).toBeUndefined()

        const recorded = JSON.parse( readFileSync( join( session_dir(), `owned.json` ), `utf8` ) )
        expect( recorded.groups ).toEqual( [ { role: `codex-app-server`, pgid: process.pid, start_time: get_process_identity() } ] )
        expect( mode_of( join( session_dir(), `owned.json` ) ) ).toBe( 0o600 )

        const receipt = JSON.parse( readFileSync( join( session_dir(), `receipts`, `${ launch_id }.exit.json` ), `utf8` ) )
        expect( receipt ).toMatchObject( { agent: `codex`, exit_status: 7, interrupted: false } )
        expect( lines.at( -1 ) ).toBe( `\r\n__BABYSIT_AGENT_EXIT__:sentinel-1:7\r\n` )
        await prepared.abort()
    } )

    it( `entry: a hangup only marks the exit interrupted; the supervisor stops its own children`, async () => {
        fake_codex()
        const prepared = await codex_prepare()
        const lines = []
        const supervise = async () => {
            process.emit( `SIGHUP`, `SIGHUP` )
            return 0
        }
        expect( await host_entry( session_dir(), { load_launch: async () => supervise, write: line => lines.push( line ), exit: code => code, manager_dir: () => null } ) ).toBe( 0 )
        expect( lines.at( -1 ) ).toContain( `:sentinel-1:143` )
        const receipt = JSON.parse( readFileSync( join( session_dir(), `receipts`, `${ launch_id }.exit.json` ), `utf8` ) )
        expect( receipt ).toMatchObject( { exit_status: 0, interrupted: true } )
        await prepared.abort()
    } )

    it( `entry: a supervisor failure still writes the receipt and the sentinel`, async () => {
        fake_codex()
        const prepared = await codex_prepare()
        const lines = []
        const status = await host_entry( session_dir(), { load_launch: async () => async () => {
            throw new Error( `app server never ready` )
        }, write: line => lines.push( line ), exit: code => code, manager_dir: () => null } )
        expect( status ).toBe( 1 )
        expect( lines.join( `` ) ).toContain( `could not start codex: app server never ready` )
        expect( lines.at( -1 ) ).toContain( `:sentinel-1:1` )
        await prepared.abort()
    } )


    describe( `scopeless pane (boot recovery)`, () => {

        // A fake systemd-run that stands in for the scoped entry (consuming the
        // spec, or not when systemd-run fails); the capture helper runs for real
        const fake_systemd_run = ( { consume = true, code = 0 } = {} ) => {
            const calls = []
            const spawn_fn = ( command, args, options ) => {
                calls.push( { command, args, options } )
                if( command !== `systemd-run` ) return spawn( command, args, options )
                const child = new EventEmitter()
                child.kill = () => {}
                setTimeout( () => {
                    if( consume ) rmSync( join( session_dir(), `launch.json` ) )
                    child.emit( `exit`, code, null )
                }, 5 )
                return child
            }
            return { calls, spawn_fn }
        }
        const supervise = async () => 0

        it( `re-execs the entry once under systemd-run --user --scope, guarded by an env flag`, async () => {
            fake_codex()
            const prepared = await codex_prepare()
            const lines = []
            const { calls, spawn_fn } = fake_systemd_run( { code: 5 } )

            const status = await host_entry( session_dir(), {
                spawn_fn, load_launch: async () => supervise, write: line => lines.push( line ), exit: code => code,
                find_scope: () => null, manager_dir: () => `/run/user/1000`, scoped: false,
            } )
            expect( status ).toBe( 5 )
            expect( lines ).toEqual( [] )

            const [ { command, args, options } ] = calls
            expect( command ).toBe( `systemd-run` )
            const unit = args[ args.indexOf( `--unit` ) + 1 ]
            expect( unit ).toMatch( /^babysit-host-20261201-120000-abcdef123456-[0-9a-f]{6}$/ )
            expect( args.slice( 0, 4 ) ).toEqual( [ `--user`, `--scope`, `--quiet`, `--collect` ] )
            expect( args.slice( args.indexOf( `--` ) + 1 ).slice( -2 ) ).toEqual( [ `__host-entry`, session_dir() ] )
            expect( options.stdio ).toBe( `inherit` )
            expect( options.env ).toMatchObject( { [ SCOPED_ENV ]: unit, XDG_RUNTIME_DIR: `/run/user/1000`, DBUS_SESSION_BUS_ADDRESS: `unix:path=/run/user/1000/bus` } )

            // The scoped entry's own cgroup names the unit
            expect( parse_scope( `0::/user.slice/user-1000.slice/user@1000.service/app.slice/${ unit }.scope\n`, 1000 ) ).toBe( `${ unit }.scope` )
            await prepared.abort()
        } )

        it( `the scoped entry never re-execs again`, async () => {
            fake_codex()
            const prepared = await codex_prepare()
            const lines = []
            const { calls, spawn_fn } = fake_systemd_run()
            const status = await host_entry( session_dir(), {
                spawn_fn, load_launch: async () => supervise, write: line => lines.push( line ), exit: code => code,
                find_scope: () => null, manager_dir: () => `/run/user/1000`, scoped: true,
            } )
            expect( status ).toBe( 0 )
            expect( calls.filter( call => call.command === `systemd-run` ) ).toEqual( [] )
            expect( lines[ 0 ] ).toBe( NO_SCOPE_WARNING )
            await prepared.abort()
        } )

        it( `a failed systemd-run (launch spec untouched) carries on unscoped, with the warning`, async () => {
            fake_codex()
            const prepared = await codex_prepare()
            const lines = []
            const { calls, spawn_fn } = fake_systemd_run( { consume: false, code: 1 } )
            const status = await host_entry( session_dir(), {
                spawn_fn, load_launch: async () => async () => 4, write: line => lines.push( line ), exit: code => code,
                find_scope: () => null, manager_dir: () => `/run/user/1000`, scoped: false,
            } )
            expect( calls.map( call => call.command ) ).toContain( `systemd-run` )
            expect( status ).toBe( 4 )
            expect( lines[ 0 ] ).toBe( NO_SCOPE_WARNING )
            expect( JSON.parse( readFileSync( join( session_dir(), `owned.json` ), `utf8` ) ).scope ).toBeNull()
            await prepared.abort()
        } )

        it( `no user manager: pgid fallback, one warning line, no systemd-run`, async () => {
            fake_codex()
            const prepared = await codex_prepare()
            const lines = []
            const { calls, spawn_fn } = fake_systemd_run()
            await host_entry( session_dir(), {
                spawn_fn, load_launch: async () => supervise, write: line => lines.push( line ), exit: code => code,
                find_scope: () => null, manager_dir: () => null, scoped: false,
            } )
            expect( calls.filter( call => call.command === `systemd-run` ) ).toEqual( [] )
            expect( lines.filter( line => line === NO_SCOPE_WARNING ) ).toHaveLength( 1 )
            await prepared.abort()
        } )

        it( `a pane scope needs neither re-exec nor warning, and lands in owned.json`, async () => {
            fake_codex()
            const prepared = await codex_prepare()
            const lines = []
            const { calls, spawn_fn } = fake_systemd_run()
            await host_entry( session_dir(), {
                spawn_fn, load_launch: async () => supervise, write: line => lines.push( line ), exit: code => code,
                find_scope: () => `tmux-spawn-0b6f.scope`, manager_dir: () => `/run/user/1000`, scoped: false,
            } )
            expect( calls.filter( call => call.command === `systemd-run` ) ).toEqual( [] )
            expect( lines ).not.toContain( NO_SCOPE_WARNING )
            expect( JSON.parse( readFileSync( join( session_dir(), `owned.json` ), `utf8` ) ).scope ).toBe( `tmux-spawn-0b6f.scope` )
            await prepared.abort()
        } )

    } )

} )

describe( `parse_scope`, () => {

    it( `keeps only a tmux spawn or babysit host scope under this user's manager`, () => {
        const scope = `tmux-spawn-0b6f1d4e-1c2d-4e5f-8a9b-0c1d2e3f4a5b.scope`
        expect( parse_scope( `0::/user.slice/user-1000.slice/user@1000.service/app.slice/${ scope }\n`, 1000 ) ).toBe( scope )
        expect( parse_scope( `0::/user.slice/user-1000.slice/user@1000.service/app.slice/babysit-host-20261201-120000-abc-0a1b2c.scope\n`, 1000 ) ).toBe( `babysit-host-20261201-120000-abc-0a1b2c.scope` )
        expect( parse_scope( `0::/user.slice/user-1000.slice/session-3.scope\n`, 1000 ) ).toBeNull()
        expect( parse_scope( `0::/user.slice/user-1001.slice/user@1001.service/app.slice/${ scope }\n`, 1000 ) ).toBeNull()
        expect( parse_scope( `0::/system.slice/docker-abc.scope\n`, 1000 ) ).toBeNull()
        expect( parse_scope( ``, 1000 ) ).toBeNull()
    } )

} )

describe( `user_manager_dir`, () => {

    it( `finds the user bus in XDG_RUNTIME_DIR, else under /run/user/<uid>`, () => {
        const buses = new Set( [ `/xdg/bus`, `/run/user/1000/bus` ] )
        const exists = path => buses.has( path )
        expect( user_manager_dir( { env: { XDG_RUNTIME_DIR: `/xdg` }, uid: 1000, exists } ) ).toBe( `/xdg` )
        expect( user_manager_dir( { env: {}, uid: 1000, exists } ) ).toBe( `/run/user/1000` )
        expect( user_manager_dir( { env: { XDG_RUNTIME_DIR: `relative` }, uid: 1001, exists } ) ).toBeNull()
    } )

    it( `user_manager_env fills in the bus for a boot-time environment, else leaves it alone`, () => {
        const exists = path => path === `/run/user/1000/bus`
        expect( user_manager_env( { env: { PATH: `/bin` }, uid: 1000, exists } ) ).toEqual( {
            PATH: `/bin`, XDG_RUNTIME_DIR: `/run/user/1000`, DBUS_SESSION_BUS_ADDRESS: `unix:path=/run/user/1000/bus`,
        } )
        expect( user_manager_env( { env: { PATH: `/bin` }, uid: 1001, exists } ) ).toEqual( { PATH: `/bin` } )
    } )

} )
