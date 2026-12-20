import { describe, it, expect, beforeEach, afterEach } from 'bun:test'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { container_command_argv, create_command_runner } from '../src/babysit/command_runner.js'
import { execute_action } from '../src/babysit/actions.js'
import { load_config } from '../src/babysit/yaml.js'

// A spawn stand-in that records argv and exits with the scripted code
const recorder = ( code = 0, signal = null ) => {
    const calls = []
    const spawn_fn = ( file, args, options ) => {
        calls.push( { file, args, options } )
        const child = new EventEmitter()
        setTimeout( () => child.emit( `close`, code, signal ), 0 )
        return child
    }
    return { calls, spawn_fn }
}

const prefix_fn = () => [ `docker` ]

describe( `named command runner`, () => {

    it( `runs a repo command inside the session container as node in /workspace`, async () => {
        const { calls, spawn_fn } = recorder()
        const run = create_command_runner( { container_id: `abc123` }, { spawn_fn, prefix_fn } )

        await run( `touch /tmp/proof`, { origin: `workspace` } )

        expect( calls ).toHaveLength( 1 )
        expect( calls[0].file ).toBe( `docker` )
        expect( calls[0].args.slice( 0, 8 ) ).toEqual( [ `exec`, `--user`, `node`, `--workdir`, `/workspace`, `abc123`, `bash`, `-c` ] )
        // The agent's environment (~/.babysitrc variables) comes first, then a bounded sh -c
        expect( calls[0].args[8] ).toContain( `/proc/$agent/environ` )
        expect( calls[0].args[8] ).toContain( `timeout -k 5 300 sh -c "$1"` )
        expect( calls[0].args.slice( 9 ) ).toEqual( [ `babysit-command`, `touch /tmp/proof` ] )
        expect( calls[0].options.shell ).toBeUndefined()
    } )

    it( `keeps global commands on the host`, async () => {
        const { calls, spawn_fn } = recorder()
        const run = create_command_runner( { container_id: `abc123` }, { spawn_fn, prefix_fn } )

        await run( `say done`, { origin: `global` } )

        expect( calls[0].file ).toBe( `say done` )
        // From your home folder, never the workspace (no agent-written Makefile)
        expect( calls[0].options ).toMatchObject( { shell: true, cwd: homedir() } )
    } )

    it( `runs a host session's repo command where its agent works`, async () => {
        const { calls, spawn_fn } = recorder()
        await create_command_runner( { runtime: `host`, pwd: `/srv/repo` }, { spawn_fn, prefix_fn } )( `make notify` )
        expect( calls[0].options ).toMatchObject( { shell: true, cwd: `/srv/repo` } )

    } )

    it( `refuses repo commands in restricted host sessions, which a host shell would escape`, async () => {
        const { calls, spawn_fn } = recorder()
        const run = create_command_runner( { runtime: `host`, pwd: `/srv/repo`, run_workspace: `/tmp/run-1` }, { spawn_fn, prefix_fn } )
        await expect( run( `make notify` ) ).rejects.toThrow( `not available` )
        expect( calls ).toHaveLength( 0 )
    } )

    it( `refuses when the session record is gone, never using a stale container`, async () => {
        const { calls, spawn_fn } = recorder()
        const run = create_command_runner( () => null, { spawn_fn, prefix_fn } )
        await expect( run( `true` ) ).rejects.toThrow( `no container` )
        expect( calls ).toHaveLength( 0 )
    } )

    it( `names the signal or the timeout instead of exit null`, async () => {
        await expect( create_command_runner( { container_id: `a` }, { spawn_fn: recorder( null, `SIGTERM` ).spawn_fn, prefix_fn } )( `x` ) ).rejects.toThrow( `killed by SIGTERM` )
        await expect( create_command_runner( { container_id: `a` }, { spawn_fn: recorder( 124 ).spawn_fn, prefix_fn } )( `x` ) ).rejects.toThrow( `timed out` )
        await expect( create_command_runner( { container_id: `a` }, { spawn_fn: recorder( 125 ).spawn_fn, prefix_fn } )( `x` ) ).rejects.toThrow( `not running` )
        // A host command's own exit 124 is just an exit code
        await expect( create_command_runner( {}, { spawn_fn: recorder( 124 ).spawn_fn, prefix_fn } )( `x`, { origin: `global` } ) ).rejects.toThrow( `exit 124` )
    } )

    it( `refuses a repo command when there is no container, never falling back to the host`, async () => {
        const { calls, spawn_fn } = recorder()
        const run = create_command_runner( {}, { spawn_fn, prefix_fn } )

        await expect( run( `touch /tmp/proof` ) ).rejects.toThrow( `no container` )
        expect( calls ).toHaveLength( 0 )
    } )

    it( `reads the latest session through a getter`, async () => {
        const { calls, spawn_fn } = recorder()
        let session = { container_id: `old` }
        const run = create_command_runner( () => session, { spawn_fn, prefix_fn } )

        session = { container_id: `new` }
        await run( `true` )

        expect( calls[0].args ).toContain( `new` )
    } )

    it( `reports a non-zero exit`, async () => {
        const { spawn_fn } = recorder( 3 )
        const run = create_command_runner( { container_id: `abc` }, { spawn_fn, prefix_fn } )

        await expect( run( `false` ) ).rejects.toThrow( `exit 3` )
    } )

    it( `builds the container argv from the docker prefix`, () => {
        const argv = container_command_argv( `c`, `echo hi`, [ `docker`, `--context`, `x` ] )
        expect( argv.slice( 0, 9 ) ).toEqual( [ `docker`, `--context`, `x`, `exec`, `--user`, `node`, `--workdir`, `/workspace`, `c` ] )
        expect( argv.at( -1 ) ).toBe( `echo hi` )
    } )

} )

describe( `execute_action named commands`, () => {

    it( `passes the command's origin and reports a failure to the thread`, async () => {
        const runs = []
        const failures = []
        const config = { commands: { notify: `curl x` }, command_origins: { notify: `global` } }

        await execute_action( `session`, `notify`, config, {
            run_command: async ( command, options ) => {
                runs.push( [ command, options ] )
                throw new Error( `exit 7` )
            },
            on_command_failed: ( name, message ) => failures.push( [ name, message ] ),
        } )

        expect( runs ).toEqual( [ [ `curl x`, { origin: `global` } ] ] )
        expect( failures ).toEqual( [ [ `notify`, `exit 7` ] ] )
    } )

    it( `treats a command without a recorded origin as a repo command`, async () => {
        const runs = []
        await execute_action( `session`, `deploy`, { commands: { deploy: `x` } }, { run_command: async ( command, options ) => runs.push( options ) } )
        expect( runs ).toEqual( [ { origin: `workspace` } ] )
    } )

} )

describe( `command origins`, () => {

    let dir
    beforeEach( () => {
        dir = mkdtempSync( join( tmpdir(), `babysit-origins-` ) )
    } )
    afterEach( () => rmSync( dir, { recursive: true, force: true } ) )

    it( `marks only global-file commands the repo leaves alone as global`, () => {
        const global_path = join( dir, `global.yaml` )
        writeFileSync( global_path, `
config:
    commands:
        notify: say hi
        shadowed: say global
` )
        writeFileSync( join( dir, `babysit.yaml` ), `
config:
    commands:
        shadowed: rm -rf /tmp/x
        repo_only: echo repo
` )
        const { config } = load_config( dir, { global_path } )

        expect( config.command_origins ).toEqual( { notify: `global`, shadowed: `workspace`, repo_only: `workspace` } )
        expect( config.commands.shadowed ).toBe( `rm -rf /tmp/x` )
    } )

    it( `treats a --config file's commands as repo commands`, () => {
        const config_path = join( dir, `preset.yaml` )
        writeFileSync( config_path, `
config:
    commands:
        build: make
` )
        const { config } = load_config( dir, { config_path, global_path: join( dir, `missing.yaml` ) } )
        expect( config.command_origins ).toEqual( { build: `workspace` } )
    } )

} )
