import { describe, it, expect, beforeEach, afterEach } from 'bun:test'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { container_command_argv, create_command_runner } from '../src/babysit/command_runner.js'
import { execute_action } from '../src/babysit/actions.js'
import { load_config } from '../src/babysit/yaml.js'

// A spawn stand-in that records argv and exits with the scripted code
const recorder = ( code = 0 ) => {
    const calls = []
    const spawn_fn = ( file, args, options ) => {
        calls.push( { file, args, options } )
        const child = new EventEmitter()
        setTimeout( () => child.emit( `close`, code ), 0 )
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
        expect( calls[0].args ).toEqual( [ `exec`, `--user`, `node`, `--workdir`, `/workspace`, `abc123`, `sh`, `-c`, `touch /tmp/proof` ] )
        expect( calls[0].options.shell ).toBeUndefined()
    } )

    it( `keeps global commands on the host`, async () => {
        const { calls, spawn_fn } = recorder()
        const run = create_command_runner( { container_id: `abc123` }, { spawn_fn, prefix_fn } )

        await run( `say done`, { origin: `global` } )

        expect( calls[0].file ).toBe( `say done` )
        expect( calls[0].options.shell ).toBe( true )
    } )

    it( `runs a host session's repo command in its own folder`, async () => {
        const { calls, spawn_fn } = recorder()
        const run = create_command_runner( { runtime: `host`, pwd: `/srv/repo` }, { spawn_fn, prefix_fn } )

        await run( `make notify` )

        expect( calls[0].options ).toMatchObject( { shell: true, cwd: `/srv/repo` } )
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
        expect( container_command_argv( `c`, `echo hi`, [ `docker`, `--context`, `x` ] ) ).toEqual( [ `docker`, `--context`, `x`, `exec`, `--user`, `node`, `--workdir`, `/workspace`, `c`, `sh`, `-c`, `echo hi` ] )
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
