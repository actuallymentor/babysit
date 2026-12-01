import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { prepare_host_launch } from '../src/runtime/host/prepare.js'
import { host_entry, parse_scope } from '../src/runtime/host/entry.js'
import { CLAUDE_SHIM_SOURCE } from '../src/docker/assets/claude_shim.js'
import { get_agent } from '../src/agents/index.js'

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
        const seams = { write: line => lines.push( line ), exit: code => code }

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

describe( `parse_scope`, () => {

    it( `keeps only a tmux spawn scope under this user's manager`, () => {
        const scope = `tmux-spawn-0b6f1d4e-1c2d-4e5f-8a9b-0c1d2e3f4a5b.scope`
        expect( parse_scope( `0::/user.slice/user-1000.slice/user@1000.service/app.slice/${ scope }\n`, 1000 ) ).toBe( scope )
        expect( parse_scope( `0::/user.slice/user-1001.slice/user@1001.service/app.slice/${ scope }\n`, 1000 ) ).toBeNull()
        expect( parse_scope( `0::/system.slice/docker-abc.scope\n`, 1000 ) ).toBeNull()
        expect( parse_scope( ``, 1000 ) ).toBeNull()
    } )

} )
