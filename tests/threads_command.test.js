import { afterEach, expect, test } from 'bun:test'

import { parse_threads, run_threads, threads_help } from '../src/docker/assets/effort/command.mjs'

afterEach( () => delete process.env.BABYSIT_CONTROL_ID )

test( `babysit threads arguments become one strict control value`, () => {
    expect( parse_threads( [] ) ).toEqual( { value: `list` } )
    expect( parse_threads( [ `--all` ] ) ).toEqual( { value: `list-all` } )
    expect( parse_threads( [ `read`, `3F2A9C1E` ] ) ).toEqual( { value: `read:3f2a9c1e` } )
    expect( parse_threads( [ `read`, `3f2a`, `--before`, `65536` ] ) ).toEqual( { value: `read:3f2a@65536` } )
    expect( parse_threads( [ `send`, `3f2a`, `rebase`, `please` ] ) ).toEqual( { value: `send:3f2a`, text: `rebase please` } )
    expect( parse_threads( [ `--status`, `abc` ] ) ).toEqual( { status_id: `abc` } )
    expect( parse_threads( [ `--help` ] ).help ).toBe( threads_help )
    for( const args of [ [ `read` ], [ `read`, `3f2` ], [ `read`, `3f2a`, `--before` ], [ `read`, `3f2a`, `--before`, `x` ], [ `send`, `3f2a` ], [ `send`, `zzzz`, `hi` ], [ `nope` ] ] ) {
        expect( () => parse_threads( args ) ).toThrow( `Usage: babysit threads` )
    }
    expect( () => parse_threads( [ `send`, `3f2a`, `x`.repeat( 4_001 ) ] ) ).toThrow( `at most 4000` )
} )

test( `run_threads queues through the request seam, waiting out a poll`, async () => {
    process.env.BABYSIT_CONTROL_ID = `11111111-1111-1111-1111-111111111111`
    const calls = []
    const request = async ( operation, input ) => { calls.push( [ operation, input ] ); return `queued` }
    expect( await run_threads( [ `send`, `3f2a`, `hi` ], { request } ) ).toBe( `queued` )
    expect( calls ).toEqual( [ [ `threads`, { value: `send:3f2a`, text: `hi`, wait_ms: 8_000 } ] ] )
    delete process.env.BABYSIT_CONTROL_ID
    await expect( run_threads( [], { request } ) ).rejects.toThrow( `inside a managed session` )
} )
