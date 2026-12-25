import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { spawn } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { begin_update, create_update_report, read_update_status, UPDATE_STEPS } from '../src/cli/update_status.js'

let root, path
beforeEach( () => {
    root = mkdtempSync( join( tmpdir(), `babysit-update-status-` ) )
    path = join( root, `update-status.json` )
} )
afterEach( () => rmSync( root, { recursive: true, force: true } ) )

const quietly = async run => {
    const { log } = console
    console.log = () => {}
    try {
        return await run()
    } finally {
        console.log = log
    }
}

describe( `what an update leaves for the web`, () => {

    it( `follows each step, and reads its outcome from the printed marks`, () => quietly( async () => {
        const { say, step, finish } = create_update_report( { path } )
        const states = () => read_update_status( { path } ).steps.map( ( { state } ) => state )

        const changed = await step( `babysit`, async () => {
            expect( states()[0] ).toBe( `running` )
            say( `      → skipped (already on latest)\n` )
            return `value`
        } )
        expect( changed ).toBe( `value` )
        await step( `agents_repo`, async () => say( `      ✗ git pull failed: https://me:secret@github.com/o/r refused\nprogress\nfatal: the reason` ) )
        // One agent failing is a failed step, and only that one is worth reading
        await step( `clis`, async () => [ `      claude: ✓ updated via npm`, `      codex: ✗ all strategies failed` ].forEach( say ) )

        expect( read_update_status( { path } ) ).toMatchObject( { state: `running`, finished_at: null } )
        finish()

        const { state, steps } = read_update_status( { path } )
        expect( state ).toBe( `done` )
        expect( steps.map( ( { id } ) => id ) ).toEqual( UPDATE_STEPS.map( ( { id } ) => id ) )
        expect( steps[0] ).toMatchObject( { state: `skipped`, detail: `skipped (already on latest)` } )
        expect( steps[1] ).toMatchObject( { state: `failed`, detail: `git pull failed: https://***@github.com/o/r refused … fatal: the reason` } )
        expect( steps[4] ).toMatchObject( { state: `failed`, detail: `codex: all strategies failed` } )
    } ) )

    it( `one that died halfway is stopped, never running forever`, () => {
        create_update_report( { path } )
        expect( read_update_status( { path } ).state ).toBe( `running` )
        writeFileSync( path, readFileSync( path, `utf8` ).replace( `waiting`, `running` ) )
        const stopped = read_update_status( { path, alive: () => false } )
        expect( stopped.state ).toBe( `stopped` )
        expect( stopped.steps[0] ).toMatchObject( { state: `failed`, detail: `stopped during this step` } )
        expect( read_update_status( { path, now: () => Date.now() + 3 * 60 * 60_000 } ).state ).toBe( `stopped` )
        writeFileSync( path, `{ half` )
        expect( read_update_status( { path } ) ).toBe( null )
    } )

} )

describe( `starting one from the web`, () => {

    const read = () => read_update_status( { path } )

    it( `waits until it is under way, and joins one that already runs`, async () => {
        const launch = () => new Promise( () => setTimeout( () => create_update_report( { path } ), 50 ) )
        expect( await begin_update( { launch, read } ) ).toBe( `Updating…` )
        expect( await begin_update( { launch: () => expect.unreachable(), read } ) ).toBe( `Already updating` )
    } )

    it( `joins one that took the lock a moment earlier`, async () => {
        const launch = async () => void setTimeout( () => create_update_report( { path } ), 400 )
        expect( [ `Already updating`, `Updating…` ] ).toContain( await begin_update( { launch, read } ) )
    } )

    it( `says so when nothing started`, async () => {
        await expect( begin_update( { launch: async () => 1, read } ) ).rejects.toThrow( /did not start/ )
        await expect( begin_update( { launch: () => new Promise( () => {} ), read, wait_ms: 300 } ) ).rejects.toThrow( /did not start/ )
    } )

    // The real command in a home of its own, without network, Docker or agents to update
    it( `runs babysit update itself, start to end`, async () => {
        const home = join( root, `home` )
        const bin = join( root, `bin` )
        ;[ home, bin ].forEach( dir => mkdirSync( dir ) )
        // The checkout this runs from must not really pull
        for( const name of [ `git`, `docker` ] ) writeFileSync( join( bin, name ), `#!/bin/sh\necho "no ${ name } here" >&2\nexit 1\n`, { mode: 0o755 } )

        const status_path = join( home, `.babysit`, `update-status.json` )
        const env = { ...process.env, HOME: home, BABYSIT_HOME: join( home, `.babysit` ), PATH: bin }
        let exit
        const launch = () => exit = new Promise( resolve => {
            spawn( process.execPath, [ join( import.meta.dir, `../src/index.js` ), `update` ], { env, stdio: `ignore` } ).on( `exit`, resolve )
        } )

        expect( await begin_update( { launch, read: () => read_update_status( { path: status_path } ) } ) ).toBe( `Updating…` )
        expect( await exit ).toBe( 0 )

        const { state, steps } = read_update_status( { path: status_path } )
        expect( state ).toBe( `done` )
        expect( steps.map( step => step.state ) ).toEqual( [ `failed`, `skipped`, `failed`, `failed`, `skipped` ] )
        expect( steps[1].detail ).toContain( `no git repo at ~/.agents` )
        expect( existsSync( join( home, `.babysit`, `update.lock` ) ) ).toBe( false )
        expect( readFileSync( status_path, `utf8` ) ).not.toContain( `waiting` )
    }, 30_000 )

} )
