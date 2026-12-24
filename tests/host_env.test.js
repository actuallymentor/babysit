import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { build_host_env, claude_env_script, resolve_host_bin, COMPETING_ROUTES } from '../src/runtime/host/env.js'
import { shell_quote } from '../src/docker/run.js'
import { read_head, second_line } from '../src/utils/file_head.js'
import { detect_mode } from '../src/utils/platform.js'
import { get_agent } from '../src/agents/index.js'
import { host_codex_home, host_state_roots, session_host_roots } from '../src/runtime/host/layout.js'
import { CODEX_SHIM_SOURCE } from '../src/runtime/host/codex.js'

const account = { name: `work`, token: `account-token` }
const routes = { ANTHROPIC_API_KEY: `key`, ANTHROPIC_AUTH_TOKEN: `auth`, CLAUDE_CODE_USE_BEDROCK: `1`, CLAUDE_CODE_USE_VERTEX: `1`, CLAUDE_CODE_USE_FOUNDRY: `1`, ANTHROPIC_PROFILE: `p` }

let root
beforeEach( () => {
    root = mkdtempSync( join( tmpdir(), `babysit-host-env-` ) )
} )
afterEach( () => rmSync( root, { recursive: true, force: true } ) )

describe( `build_host_env`, () => {

    it( `puts the account token in and scrubs every competing route, keeping config dirs`, () => {
        const env = build_host_env( {
            launch_env: { ...routes, CLAUDE_CONFIG_DIR: `/cfg`, CODEX_HOME: `/codex`, OPENCODE_CONFIG_DIR: `/oc`, PATH: `/usr/bin`, HOME: `/home/u` },
            claude_login: { account, route: `ANTHROPIC_API_KEY` },
        } )
        expect( env.CLAUDE_CODE_OAUTH_TOKEN ).toBe( `account-token` )
        COMPETING_ROUTES.forEach( key => expect( env[ key ] ).toBeUndefined() )
        expect( env ).toMatchObject( { CLAUDE_CONFIG_DIR: `/cfg`, CODEX_HOME: `/codex`, OPENCODE_CONFIG_DIR: `/oc` } )
    } )

    it( `gives Babysit settings from the web even when the launch excluded the variable`, () => {
        const env = build_host_env( { launch_env: { ARTIFICIAL_ANALYSIS_API_KEY: `rc`, OTHER: `o` }, env_exclude: [ `ARTIFICIAL_ANALYSIS_API_KEY`, `OTHER` ], settings: { ARTIFICIAL_ANALYSIS_API_KEY: `web` } } )
        expect( env.ARTIFICIAL_ANALYSIS_API_KEY ).toBe( `web` )
        expect( env.OTHER ).toBeUndefined()
    } )

    it( `passes a configured route unchanged when no account was chosen`, () => {
        const env = build_host_env( { launch_env: { ANTHROPIC_API_KEY: `key` }, claude_login: { account: null, route: `ANTHROPIC_API_KEY` } } )
        expect( env.ANTHROPIC_API_KEY ).toBe( `key` )
        expect( env.CLAUDE_CODE_OAUTH_TOKEN ).toBeUndefined()
    } )

    it( `drops tmux, parent-session and launch-scoped babysit variables, but no CLAUDE_CODE_* blanket`, () => {
        const env = build_host_env( { launch_env: {
            TMUX: `/tmp/tmux-1/default,1,0`, TMUX_PANE: `%1`, CLAUDECODE: `1`, CLAUDE_CODE_ENTRYPOINT: `cli`, CLAUDE_CODE_SSE_PORT: `1`,
            BABYSIT_MODIFIERS: `yolo`, BABYSIT_DOCKER: `1`, BABYSIT_CONTROL_ID: `parent`, BABYSIT_HOME: `/bh`, BABYSIT_TMUX_SOCKET: `s`,
            CLAUDE_CODE_MAX_OUTPUT_TOKENS: `9`, AGENT_AUTONOMY_MODE: `yolo`,
        } } )
        for( const key of [ `TMUX`, `TMUX_PANE`, `CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_CODE_SSE_PORT`, `BABYSIT_MODIFIERS`, `BABYSIT_DOCKER`, `BABYSIT_CONTROL_ID`, `AGENT_AUTONOMY_MODE` ] ) {
            expect( env[ key ] ).toBeUndefined()
        }
        expect( env ).toMatchObject( { BABYSIT_HOME: `/bh`, BABYSIT_TMUX_SOCKET: `s`, CLAUDE_CODE_MAX_OUTPUT_TOKENS: `9` } )
        expect( detect_mode( { env } ) ).toBe( `host` )
    } )

    it( `honours env_exclude and adds the session wiring`, () => {
        const env = build_host_env( {
            launch_env: { PATH: `/usr/bin`, SECRET: `x`, HOME: `/home/u` },
            env_exclude: [ `SECRET` ],
            agent: get_agent( `claude` ),
            mode: { yolo: true },
            ids: { babysit_id: `id1`, launch_id: `l`, control_id: `c`, exit_sentinel: `s` },
            paths: { bin_dir: `/run/id1/bin`, account_env: `/s/account.env`, receipt_dir: `/s/receipts`, env_file: `/run/id1/env.sh`, completion_file: `/tmp/x/message.json`, rc_path: `/home/u/.babysitrc` },
        } )
        expect( env.SECRET ).toBeUndefined()
        expect( env ).toMatchObject( {
            PATH: `/run/id1/bin:/usr/bin`,
            AGENT_AUTONOMY_MODE: `yolo`,
            DISABLE_AUTOUPDATER: `1`,
            BABYSIT_RC_LOADED: `1`,
            BABYSIT_RC_EXCLUDE: `SECRET`,
            BABYSIT_CLAUDE_ACCOUNT_ENV: `/s/account.env`,
            BABYSIT_RECEIPT_DIR: `/s/receipts`,
            BABYSIT_RECOVERY_IDENTITY: `1`,
            BABYSIT_EXIT_SENTINEL: `s`,
            BABYSIT_CONTROL_ID: `c`,
            BABYSIT_COMPLETION_LAUNCH_ID: `l`,
            CLAUDE_ENV_FILE: `/run/id1/env.sh`,
        } )
        expect( detect_mode( { env } ) ).toBe( `host` )
    } )

    it( `codex: names the capture helper and its own home, never the container SQLite path`, () => {
        const paths = { bin_dir: `/run/id1/bin`, account_env: `/s/account.env`, receipt_dir: `/s/receipts`, env_file: `/run/id1/env.sh`, completion_file: `/tmp/x/message.json`, rc_path: `/home/u/.babysitrc`, helper: `/run/id1/capture.py` }
        const ids = { babysit_id: `id1`, launch_id: `l`, control_id: `c`, exit_sentinel: `s` }
        const codex = build_host_env( { launch_env: { PATH: `/usr/bin`, HOME: `/home/u` }, agent: get_agent( `codex` ), mode: { host: true }, ids, paths } )
        expect( codex ).toMatchObject( { BABYSIT_CAPTURE_HELPER: `/run/id1/capture.py`, CODEX_HOME: `/home/u/.codex`, BABYSIT_CONTROL_AGENT: `codex`, CLAUDE_ENV_FILE: `/run/id1/env.sh` } )
        expect( codex.CODEX_SQLITE_HOME ).toBeUndefined()

        // A configured home is expanded; Claude gets no CODEX_HOME of its own
        expect( build_host_env( { launch_env: { HOME: `/home/u`, CODEX_HOME: `~/alt/` }, agent: get_agent( `codex` ), mode: { host: true }, ids, paths } ).CODEX_HOME ).toBe( `/home/u/alt` )
        expect( build_host_env( { launch_env: { HOME: `/home/u` }, agent: get_agent( `claude` ), ids, paths } ).CODEX_HOME ).toBeUndefined()
    } )

} )

describe( `claude_env_script (CLAUDE_ENV_FILE)`, () => {

    const source = ( shell, script_env = {} ) => spawnSync( shell, [ `-c`, `. "$1"; printf '%s|%s' "\${CLAUDE_CODE_OAUTH_TOKEN:-none}" "\${ANTHROPIC_API_KEY:-none}"`, `sh`, join( root, `env.sh` ) ], {
        encoding: `utf8`, env: { PATH: process.env.PATH, ANTHROPIC_API_KEY: `user-key`, ...script_env },
    } ).stdout

    it( `exports the session token and unsets competing routes, in sh and zsh`, () => {
        writeFileSync( join( root, `account.env` ), `CLAUDE_CODE_OAUTH_TOKEN=session-token\n` )
        writeFileSync( join( root, `env.sh` ), claude_env_script( { account_env: join( root, `account.env` ), quote: shell_quote } ) )
        expect( source( `sh` ) ).toBe( `session-token|none` )
        expect( source( `bash` ) ).toBe( `session-token|none` )
        if( spawnSync( `zsh`, [ `-c`, `true` ] ).status === 0 ) expect( source( `zsh` ) ).toBe( `session-token|none` )
    } )

    it( `does nothing for a route session (no account.env) and chains the user's own env file`, () => {
        writeFileSync( join( root, `user.sh` ), `export USER_FILE=1\n` )
        writeFileSync( join( root, `env.sh` ), claude_env_script( { account_env: join( root, `account.env` ), user_env_file: join( root, `user.sh` ), quote: shell_quote } ) )
        expect( source( `sh` ) ).toBe( `none|user-key` )
        expect( spawnSync( `sh`, [ `-c`, `. "$1"; echo $USER_FILE`, `sh`, join( root, `env.sh` ) ], { encoding: `utf8` } ).stdout.trim() ).toBe( `1` )
    } )

} )

describe( `resolve_host_bin`, () => {

    it( `skips babysit shims and host session bin dirs`, () => {
        const dirs = [ `shim`, `run/abc/bin`, `real` ].map( name => join( root, name ) )
        dirs.forEach( dir => mkdirSync( dir, { recursive: true } ) )
        const shim = readFileSync( new URL( `../src/docker/assets/claude-shim.sh`, import.meta.url ) )
        writeFileSync( join( dirs[ 0 ], `claude` ), shim )
        writeFileSync( join( dirs[ 1 ], `claude` ), `#!/bin/sh\n` )
        writeFileSync( join( dirs[ 2 ], `claude` ), `#!/bin/sh\necho real\n` )
        dirs.forEach( dir => chmodSync( join( dir, `claude` ), 0o755 ) )

        expect( resolve_host_bin( `claude`, dirs.join( `:` ), { run_root: join( root, `run` ) } ) ).toBe( join( dirs[ 2 ], `claude` ) )
        expect( resolve_host_bin( `claude`, dirs.slice( 0, 2 ).join( `:` ), { run_root: join( root, `run` ) } ) ).toBeNull()
        // Relative PATH entries never resolve
        expect( resolve_host_bin( `claude`, `relative:` ) ).toBeNull()
    } )

    it( `skips the host codex shim too`, () => {
        const dirs = [ `shim`, `real` ].map( name => join( root, name ) )
        dirs.forEach( dir => mkdirSync( dir, { recursive: true } ) )
        writeFileSync( join( dirs[ 0 ], `codex` ), CODEX_SHIM_SOURCE )
        writeFileSync( join( dirs[ 1 ], `codex` ), `#!/bin/sh\n` )
        dirs.forEach( dir => chmodSync( join( dir, `codex` ), 0o755 ) )
        expect( resolve_host_bin( `codex`, dirs.join( `:` ) ) ).toBe( join( dirs[ 1 ], `codex` ) )
    } )

    it( `reads only a file's head for the shim marker, never a whole binary`, () => {
        const big = join( root, `big` )
        writeFileSync( big, `#!/bin/sh\n# Installed ahead of the real claude on PATH.\n${ `x`.repeat( 4 * 1024 * 1024 ) }` )
        expect( read_head( big ).length ).toBe( 512 )
        expect( second_line( big ) ).toBe( `# Installed ahead of the real claude on PATH.` )
        expect( read_head( join( root, `missing` ) ) ).toBe( `` )
        expect( second_line( join( root, `missing` ) ) ).toBe( `` )
    } )

} )

describe( `host state roots`, () => {

    it( `claude: config dir projects, plans, todos`, () => {
        expect( host_state_roots( `claude`, { HOME: `/h` } ) ).toEqual( [ `/h/.claude/projects`, `/h/.claude/plans`, `/h/.claude/todos` ] )
        expect( host_state_roots( `claude`, { CLAUDE_CONFIG_DIR: `/cfg` } )[ 0 ] ).toBe( `/cfg/projects` )
    } )

    it( `codex: sessions first, then the SQLite home`, () => {
        expect( host_state_roots( `codex`, { HOME: `/h` } ) ).toEqual( [ `/h/.codex/sessions`, `/h/.codex` ] )
        expect( host_state_roots( `codex`, { HOME: `/h`, CODEX_HOME: `/c` } ) ).toEqual( [ `/c/sessions`, `/c` ] )
        expect( host_state_roots( `codex`, { HOME: `/h`, CODEX_HOME: `/c`, CODEX_SQLITE_HOME: `/sql` } ) ).toEqual( [ `/c/sessions`, `/sql` ] )
        expect( host_codex_home( { HOME: `/h`, CODEX_HOME: `~` } ) ).toBe( `/h` )
    } )

    it( `a record prefers its resolved roots, else derives them from its agent and environment`, () => {
        expect( session_host_roots( { agent: `codex`, host_launch: { roots: { run: `/r`, state: [ `/x/sessions`, `/x` ] } } } ) ).toEqual( [ `/x/sessions`, `/x` ] )
        expect( session_host_roots( { agent: `codex`, launch_spec: { environment: { CODEX_HOME: `/c` } } } ) ).toEqual( [ `/c/sessions`, `/c` ] )
        expect( session_host_roots( { launch_spec: { environment: { CLAUDE_CONFIG_DIR: `/cfg` } } } )[ 0 ] ).toBe( `/cfg/projects` )
    } )

} )
