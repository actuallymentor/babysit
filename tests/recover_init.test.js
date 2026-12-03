import { describe, expect, it } from 'bun:test'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

import { check_recovery_environment, cmd_recover_init, install_recovery_service, recovery_needs, LOGIND_DROP_IN, render_logind_drop_in, render_notice_service, render_recovery_service } from '../src/cli/recover_init.js'

const settings = { uid: 1000, gid: 1000, home: `/home/alice`, command: [ `/usr/bin/true` ], path: `/usr/bin:/bin`, babysit_home: `/home/alice/.babysit` }

describe( `boot recovery service`, () => {
    it( `retains detached children and stops recovery before Docker during shutdown`, () => {
        const unit = render_recovery_service( settings )
        expect( unit ).toContain( `After=network-online.target docker.service` )
        expect( unit ).toContain( `Type=exec` )
        expect( unit ).toContain( `RemainAfterExit=yes` )
        expect( unit ).toContain( `TimeoutStartSec=30\n` )
        expect( unit ).toContain( `ExecStart="/usr/bin/true" recover --boot` )
        expect( unit ).toContain( `ExecStop="/usr/bin/true" recover --shutdown` )
        expect( unit ).toContain( `TimeoutStopSec=120` )
        expect( unit ).toContain( `KillMode=control-group` )
        expect( unit ).toContain( `User=1000\nGroup=1000` )
    } )

    it( `captures custom storage and waits for its mount at boot`, () => {
        const unit = render_recovery_service( { ...settings, babysit_home: `/mnt/state 100% $literal/babysit` } )
        expect( unit ).toContain( `Environment="BABYSIT_HOME=/mnt/state 100%% $literal/babysit"` )
        expect( unit.split( `\n` ).find( line => line.startsWith( `RequiresMountsFor=` ) ) ).toContain( `"/mnt/state 100%% $literal/babysit"` )
        expect( () => render_recovery_service( { ...settings, babysit_home: `relative/path` } ) ).toThrow( `absolute` )
    } )

    it( `escapes systemd expansion and rejects injected directives`, () => {
        const unit = render_recovery_service( { ...settings, command: [ `/opt/100%/$user/"babysit"` ], home: `/home/100%`, workspaces: [ `/mnt/work space` ] } )
        expect( unit ).toContain( `ExecStart="/opt/100%%/$user/\\"babysit\\""` )
        expect( unit ).toContain( `"/mnt/work space"` )
        expect( unit ).toContain( `Environment="HOME=/home/100%%"` )
        expect( () => render_recovery_service( { ...settings, path: `/bin\nExecStart=/evil` } ) ).toThrow( `control characters` )
        expect( () => render_recovery_service( { ...settings, command: [ `babysit` ] } ) ).toThrow( `absolute` )
        expect( () => render_recovery_service( { ...settings, uid: NaN } ) ).toThrow( `account` )
    } )

    it.skipIf( !existsSync( `/usr/bin/systemd-analyze` ) )( `passes the real systemd unit verifier`, () => {
        const directory = mkdtempSync( join( tmpdir(), `babysit-unit-check-` ) )
        try {
            const file = join( directory, `babysit-recover-1000.service` )
            const executable = join( directory, `babysit 100% $literal` )
            copyFileSync( `/usr/bin/true`, executable )
            writeFileSync( file, render_recovery_service( { ...settings, command: [ executable ], home: `/home/space user`, babysit_home: `/mnt/state 100% $literal`, workspaces: [ `/mnt/space work` ] } ) )
            const result = spawnSync( `/usr/bin/systemd-analyze`, [ `verify`, file ], { encoding: `utf8`, timeout: 10_000 } )
            // The verifier also lints the host's own units (e.g. CI runners warn about
            // their removed CPUAccounting=); only complaints about our unit count
            const ours = result.stderr.split( `\n` ).filter( line => line.includes( file ) || line.includes( `babysit-recover` ) )
            expect( ours ).toEqual( [] )
            expect( result.status ).toBe( 0 )
        } finally {
            rmSync( directory, { recursive: true, force: true } )
        }
    }, 15_000 )

    it( `installs private staged content and enables without starting or restarting`, async () => {
        const calls = []
        let staged
        const unit = render_recovery_service( settings )
        const execute = async ( command, args ) => {
            calls.push( [ command, ...args ] )
            if( command === `/usr/bin/install` ) {
                staged = args.at( -2 )
                expect( readFileSync( staged, `utf8` ) ).toBe( unit )
            }
        }
        const result = await install_recovery_service( { unit, uid: 1000, privileged: true }, { execute } )
        expect( result.name ).toBe( `babysit-recover-1000.service` )
        expect( calls.slice( 1 ) ).toEqual( [ [ `/usr/bin/systemctl`, `daemon-reload` ], [ `/usr/bin/systemctl`, `enable`, result.name ] ] )
        expect( existsSync( staged ) ).toBe( false )
    } )

    it( `holds shutdown behind a delay lock in a unit that owns no sessions`, () => {
        const unit = render_notice_service( { ...settings, command: [ `/opt/$user/babysit` ] } )
        expect( unit ).toContain( `ExecStart=/usr/bin/systemd-inhibit --what=shutdown --mode=delay --who=babysit "--why=Agents are saving their state" "/opt/$$user/babysit" recover --notify` )
        expect( unit ).toContain( `Restart=always` )
        expect( unit ).toContain( `Environment="BABYSIT_HOME=/home/alice/.babysit"` )
        expect( unit ).not.toContain( `ExecStop` )
        expect( unit ).not.toContain( `RemainAfterExit` )
        expect( render_logind_drop_in() ).toBe( `[Login]\nInhibitDelayMaxSec=150\n` )
    } )

    it( `installs the notice unit and logind cap, starting only the watcher`, async () => {
        const calls = []
        const installed = {}
        const execute = async ( command, args ) => {
            calls.push( [ command, ...args ] )
            if( command === `/usr/bin/install` ) installed[ args.at( -1 ) ] = readFileSync( args.at( -2 ), `utf8` )
        }
        const result = await install_recovery_service( { unit: `recovery`, notice_unit: `notice`, uid: 1000, privileged: true }, { execute } )
        expect( installed ).toEqual( {
            '/etc/systemd/system/babysit-recover-1000.service': `recovery`,
            '/etc/systemd/system/babysit-reboot-notice-1000.service': `notice`,
            [ LOGIND_DROP_IN ]: render_logind_drop_in(),
        } )
        expect( calls.slice( 3 ) ).toEqual( [
            [ `/usr/bin/systemctl`, `daemon-reload` ],
            [ `/usr/bin/systemctl`, `enable`, `babysit-recover-1000.service` ],
            [ `/usr/bin/systemctl`, `reload`, `systemd-logind.service` ],
            [ `/usr/bin/systemctl`, `enable`, `babysit-reboot-notice-1000.service` ],
            [ `/usr/bin/systemctl`, `restart`, `babysit-reboot-notice-1000.service` ],
        ] )
        expect( result ).toMatchObject( { notice_name: `babysit-reboot-notice-1000.service`, reloaded: true } )
    } )

    it( `still installs when logind cannot reload`, async () => {
        const execute = async ( command, args ) => {
            if( args.includes( `reload` ) ) throw new Error( `Job type reload is not applicable` )
        }
        const result = await install_recovery_service( { unit: `recovery`, notice_unit: `notice`, uid: 1000, privileged: true }, { execute } )
        expect( result.reloaded ).toBe( false )
    } )

    it( `fails before installing when sudo cannot run noninteractively`, async () => {
        const calls = []
        const error = await install_recovery_service( { unit: render_recovery_service( settings ), uid: 1000, privileged: false }, {
            interactive: false,
            execute: async ( command, args ) => {
                calls.push( [ command, ...args ] )
                throw new Error( `sudo requires a password` )
            },
        } ).catch( error => error )
        expect( error.message ).toContain( `Run babysit recover init in a terminal` )
        expect( error.message ).toContain( `sudo requires a password` )
        expect( calls ).toEqual( [ [ `/usr/bin/sudo`, `-n`, `-v` ] ] )
    } )

    it( `authenticates through the user's terminal before installing`, async () => {
        const calls = []
        await install_recovery_service( { unit: render_recovery_service( settings ), uid: 1000, privileged: false }, {
            interactive: true,
            execute: async ( command, args, options, timeout ) => calls.push( { command, args, options, timeout } ),
        } )
        expect( calls[ 0 ] ).toEqual( { command: `/usr/bin/sudo`, args: [ `-v` ], options: { stdio: [ `inherit`, `pipe`, `pipe` ] }, timeout: 300_000 } )
        expect( calls.slice( 1 ).map( call => call.args.slice( 0, 2 ) ) ).toEqual( [ [ `--`, `/usr/bin/install` ], [ `--`, `/usr/bin/systemctl` ], [ `--`, `/usr/bin/systemctl` ] ] )
        expect( calls.every( call => !call.args.includes( `-n` ) ) ).toBe( true )
    } )

    it( `does not install after terminal authentication fails`, async () => {
        let attempts = 0
        await expect( install_recovery_service( { unit: `unit`, uid: 1000, privileged: false }, {
            interactive: true,
            execute: async () => { attempts++; throw new Error( `authentication failed` ) },
        } ) ).rejects.toThrow( `Sudo authentication failed` )
        expect( attempts ).toBe( 1 )
    } )
} )

describe( `boot recovery prerequisites`, () => {
    const account = { ...settings, username: `alice` }

    it( `checks executables with a clean environment after dropping sudo privileges`, async () => {
        const calls = []
        const dependencies = await check_recovery_environment( account, {
            current_uid: 0,
            execute: async ( binary, args, options ) => {
                calls.push( { binary, args, options } )
                return args.includes( `command -v "$1"` ) ? `/usr/bin/${ args.at( -1 ) }` : `ok`
            },
        } )
        expect( dependencies ).toEqual( [ `/usr/bin/sh`, `/usr/bin/tmux`, `/usr/bin/docker`, `/usr/bin/cat`, `/usr/bin/ps`, `/usr/bin/systemd-inhibit`, `/usr/bin/gdbus` ] )
        for( const call of calls ) {
            expect( call.binary ).toBe( `/usr/sbin/runuser` )
            expect( call.args.slice( 0, 5 ) ).toEqual( [ `--user`, `alice`, `--`, `/usr/bin/env`, `-i` ] )
            expect( call.args ).toContain( `HOME=/home/alice` )
            expect( call.args ).toContain( `BABYSIT_HOME=/home/alice/.babysit` )
            expect( call.args ).toContain( `PATH=/usr/bin:/bin` )
            expect( call.options ).toEqual( { cwd: `/home/alice` } )
        }
        expect( calls.find( call => call.args.at( -1 ) === `--version` ).args.slice( -2 ) ).toEqual( [ `/usr/bin/true`, `--version` ] )
        expect( calls.at( -1 ).args.slice( -6 ) ).toEqual( [ `docker`, `--host`, `unix:///var/run/docker.sock`, `info`, `--format`, `{{.ID}}` ] )
    } )

    it( `preserves custom storage in the sanitized prerequisite environment`, async () => {
        const babysit_home = `/mnt/babysit state`
        await check_recovery_environment( { ...account, babysit_home }, {
            current_uid: 1000,
            execute: async ( binary, args ) => {
                expect( binary ).toBe( `/usr/bin/env` )
                expect( args ).toContain( `BABYSIT_HOME=${ babysit_home }` )
                return args.includes( `command -v "$1"` ) ? `/usr/bin/${ args.at( -1 ) }` : `ok`
            },
        } )
    } )

    it( `explains stripped PATH failures before any privileged installation`, async () => {
        const calls = []
        const error = await check_recovery_environment( account, {
            current_uid: 1000,
            execute: async ( binary, args ) => {
                calls.push( binary )
                if( args.at( -1 ) === `tmux` ) throw new Error( `tmux unavailable` )
                return args.includes( `command -v "$1"` ) ? `/usr/bin/${ args.at( -1 ) }` : `ok`
            },
        } ).catch( error => error )
        expect( error.message ).toContain( `tmux on the service PATH` )
        expect( error.message ).toContain( `as alice without a sudo prefix` )
        expect( calls.every( binary => binary === `/usr/bin/env` ) ).toBe( true )
    } )

    it( `checks real storage access without creating directories`, async () => {
        const root = mkdtempSync( join( tmpdir(), `babysit-storage-access-` ) )
        const existing = join( root, `existing state` )
        const missing = join( root, `new state`, `nested` )
        const file = join( root, `file` )
        const broken = join( root, `broken` )
        mkdirSync( existing )
        writeFileSync( file, `` )
        symlinkSync( join( root, `absent` ), broken )

        const check = babysit_home => check_recovery_environment( { ...account, babysit_home }, {
            current_uid: 1000,
            execute: async ( binary, args ) => {
                if( args.at( -1 ) === babysit_home ) {
                    const result = spawnSync( binary, args, { encoding: `utf8`, timeout: 5000 } )
                    if( result.status !== 0 ) throw new Error( `Storage inaccessible` )
                }
                return args.includes( `command -v "$1"` ) ? `/usr/bin/${ args.at( -1 ) }` : `ok`
            },
        } )

        try {
            await check( existing )
            await check( missing )
            expect( existsSync( missing ) ).toBe( false )
            await expect( check( file ) ).rejects.toThrow( `Babysit storage access` )
            await expect( check( broken ) ).rejects.toThrow( `Babysit storage access` )
            if( process.getuid() !== 0 ) {
                chmodSync( existing, 0o500 )
                await expect( check( existing ) ).rejects.toThrow( `Babysit storage access` )
            }
        } finally {
            chmodSync( existing, 0o700 )
            rmSync( root, { recursive: true, force: true } )
        }
    } )

    it( `actually rejects a runtime that relies on login-only environment`, async () => {
        const directory = mkdtempSync( join( tmpdir(), `babysit-boot-env-` ) )
        const previous = process.env.BABYSIT_BOOT_TEST_LOGIN
        try {
            process.env.BABYSIT_BOOT_TEST_LOGIN = `yes`
            const script = join( directory, `needs-login.js` )
            writeFileSync( script, `if (!process.env.PATH || process.env.HOME !== ${ JSON.stringify( directory ) }) process.exit(2); process.exit(process.env.BABYSIT_BOOT_TEST_LOGIN ? 0 : 7)` )
            const result = spawnSync( process.execPath, [ script ], { env: { ...process.env, HOME: directory, BABYSIT_BOOT_TEST_LOGIN: `yes` } } )
            expect( result.status ).toBe( 0 )
            await expect( check_recovery_environment( {
                ...account, uid: process.getuid(), home: directory, babysit_home: join( directory, `state` ), command: [ process.execPath, script ],
            } ) ).rejects.toThrow( `Babysit executable` )
        } finally {
            if( previous === undefined ) delete process.env.BABYSIT_BOOT_TEST_LOGIN
            else process.env.BABYSIT_BOOT_TEST_LOGIN = previous
            rmSync( directory, { recursive: true, force: true } )
        }
    } )
} )

describe( `recover init without Docker`, () => {

    // A home whose babysit storage holds these session records
    const with_records = ( records, task ) => async () => {
        const home = mkdtempSync( join( tmpdir(), `babysit-recover-init-` ) )
        const sessions = join( home, `.babysit`, `sessions` )
        mkdirSync( sessions, { recursive: true } )
        records.forEach( ( record, index ) => writeFileSync( join( sessions, `s${ index }.json` ), JSON.stringify( record ) ) )
        try {
            await task( home )
        } finally {
            rmSync( home, { recursive: true, force: true } )
        }
    }

    // Every execute call as one line, the clean env prefix dropped
    const run_init = async ( home, env = {} ) => {
        const calls = []
        const printed = []
        const execute = async ( binary, args ) => {
            if( binary === `/usr/bin/getent` ) return `alice:x:1000:1000::${ home }:/bin/sh\n`
            const tail = binary === `/usr/bin/env` ? args.slice( args.findIndex( arg => arg.startsWith( `DOCKER_HOST=` ) ) + 1 ) : [ binary, ...args ]
            calls.push( tail.join( ` ` ) )
            if( binary === `/usr/bin/systemctl` ) return `loaded`
            return args.includes( `command -v "$1"` ) ? `/usr/bin/${ args.at( -1 ) }` : `ok`
        }
        const install = async () => ( { name: `babysit-recover-1000.service`, notice_name: `babysit-reboot-notice-1000.service`, reloaded: true } )
        await cmd_recover_init( {}, {
            execute, install, print: line => printed.push( line ),
            env: { PATH: `/usr/bin:/bin`, ...env }, systemd: () => true, os_release: () => `ID=ubuntu\n`, current_uid: 1000, lingering: () => false,
        } )
        return { calls, printed }
    }

    // A docker executable or probe argument; never a substring of a temp path
    const runs_docker = call => call.split( ` ` ).some( token => token === `docker` || token.endsWith( `/docker` ) )

    const docker_only = [ { expected_open: true, recovery_version: 1, agent: `claude` } ]
    const host_only = [
        { expected_open: true, recovery_version: 1, runtime: `host`, agent: `claude` },
        { expected_open: true, recovery_version: 1, runtime: `host`, agent: `codex` },
        { expected_open: false, recovery_version: 1, agent: `claude` },
        // Never replayed, so never a reason to need Docker
        { expected_open: true, recovery_version: 1, agent: `claude`, modifiers: [ `sandbox` ] },
        { expected_open: true, agent: `claude` },
    ]

    it( `needs Docker only for recoverable Docker records`, () => {
        expect( recovery_needs( docker_only ) ).toEqual( { docker: true, host_agents: [] } )
        expect( recovery_needs( host_only.filter( record => record.expected_open && record.runtime ) ) ).toEqual( { docker: false, host_agents: [ `claude`, `codex` ] } )
        expect( recovery_needs( [] ) ).toEqual( { docker: false, host_agents: [] } )
    } )

    it( `host records only: no Docker probe, service or context refusal; python3 and the agent CLIs instead`, with_records( host_only, async home => {
        const { calls, printed } = await run_init( home, { DOCKER_HOST: `tcp://remote:2375` } )
        expect( calls.some( runs_docker ) ).toBe( false )
        for( const tool of [ `python3`, `claude`, `codex` ] ) {
            expect( calls ).toContain( `/bin/sh -c command -v "$1" sh ${ tool }` )
            expect( calls ).toContain( `/usr/bin/${ tool } --version` )
        }
        expect( printed ).toContain( `No recoverable Docker sessions: Docker was not checked.` )
        expect( printed.join( `\n` ) ).toContain( `loginctl enable-linger alice` )
    } ) )

    it( `no records at all: nothing Docker is probed, installed binary or not`, with_records( [], async home => {
        const { calls } = await run_init( home )
        expect( calls.some( runs_docker ) ).toBe( false )
        expect( calls.some( call => call.includes( `python3` ) ) ).toBe( false )
    } ) )

    it( `Docker records: today's sequence, byte for byte`, with_records( docker_only, async home => {
        const { calls, printed } = await run_init( home )
        const probe = ( tool, args ) => [ `/bin/sh -c command -v "$1" sh ${ tool }`, `/usr/bin/${ tool } ${ args }` ]
        expect( calls[ 0 ] ).toBe( `/usr/bin/systemctl show docker.service --property=LoadState --value` )
        expect( calls.slice( 4 ) ).toEqual( [
            ...probe( `sh`, `-c true` ),
            ...probe( `tmux`, `-V` ),
            ...probe( `docker`, `--version` ),
            ...probe( `cat`, `--version` ),
            ...probe( `ps`, `--version` ),
            ...probe( `systemd-inhibit`, `--version` ),
            ...probe( `gdbus`, `help` ),
            `docker --host unix:///var/run/docker.sock info --format {{.ID}}`,
        ] )
        expect( printed.join( `\n` ) ).not.toContain( `Docker was not checked` )
        await expect( run_init( home, { DOCKER_CONTEXT: `rootless` } ) ).rejects.toThrow( `local system Docker daemon` )
    } ) )

} )
