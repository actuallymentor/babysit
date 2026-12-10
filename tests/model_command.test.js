import { expect, it } from 'bun:test'
import { run_model } from '../src/docker/assets/effort/command.mjs'

it( `appends a default 30-row benchmark listing after the available models`, async () => {
    const calls = []
    const output = await run_model( [], {
        control: async args => {
            calls.push( [ `control`, args ] )
            return `Available: model-one`
        },
        benchmarks: async args => {
            calls.push( [ `benchmarks`, args ] )
            return `Coding benchmarks`
        },
    } )
    expect( calls ).toEqual( [ [ `control`, [] ], [ `benchmarks`, [ `--benchmarks`, `--limit`, `35` ] ] ] )
    expect( output ).toBe( `Available: model-one\n\nCoding benchmarks` )
} )

it( `keeps the model list when the benchmark key is absent or the API fails`, async () => {
    for( const message of [ `Artificial analysis API key not set, could not get latest benchmarks`, `Could not get latest benchmarks` ] ) {
        const output = await run_model( [], {
            control: async () => `Available: model-one`,
            benchmarks: async () => {
                throw new Error( message ) 
            },
        } )
        expect( output ).toBe( `Available: model-one\n\n${ message }` )
    }
} )

it( `does not append benchmarks to switches, help, or queued-status queries`, async () => {
    for( const args of [ [ `model-one` ], [ `--help` ], [ `--status`, `request-id` ] ] ) {
        let benchmark_calls = 0
        expect( await run_model( args, {
            control: async () => `Control result`,
            benchmarks: async () => {
                benchmark_calls++; return `Benchmarks` 
            },
        } ) ).toBe( `Control result` )
        expect( benchmark_calls ).toBe( 0 )
    }
} )

it( `keeps explicit benchmark output and errors separate from model control`, async () => {
    let control_calls = 0
    const args = [ `--benchmarks`, `--all`, `--limit`, `5`, `--json` ]
    const control = async () => {
        control_calls++; return `Available` 
    }
    expect( await run_model( args, { control, benchmarks: async received => JSON.stringify( received ) } ) ).toBe( JSON.stringify( args ) )
    await expect( run_model( args, { control, benchmarks: async () => {
        throw new Error( `No key` ) 
    } } ) ).rejects.toThrow( `No key` )
    expect( control_calls ).toBe( 0 )
} )

// Run with a clean session env; restore whatever the test runner had
const without_session = async run => {
    const saved = { control: process.env.BABYSIT_CONTROL_AGENT, effort: process.env.BABYSIT_EFFORT_AGENT }
    delete process.env.BABYSIT_CONTROL_AGENT
    delete process.env.BABYSIT_EFFORT_AGENT
    try {
        return await run()
    } finally {
        if( saved.control !== undefined ) process.env.BABYSIT_CONTROL_AGENT = saved.control
        if( saved.effort !== undefined ) process.env.BABYSIT_EFFORT_AGENT = saved.effort
    }
}

it( `on a bare host shell, prints the benchmark board instead of failing control`, async () => {
    await without_session( async () => {
        const calls = []
        const output = await run_model( [], {
            host: true,
            control: async () => {
                throw new Error( `Model control is unavailable` )
            },
            benchmarks: async ( args, options ) => {
                calls.push( [ args, options ] ); return `Board`
            },
        } )
        expect( output ).toBe( `Board` )
        expect( calls ).toEqual( [ [ [ `--benchmarks`, `--limit`, `35` ], { host: true } ] ] )
    } )
} )

it( `a --host session still lists its own models first`, async () => {
    await without_session( async () => {
        process.env.BABYSIT_CONTROL_AGENT = `claude`
        const output = await run_model( [], { host: true, control: async () => `Available`, benchmarks: async () => `Board` } )
        expect( output ).toBe( `Available\n\nBoard` )
    } )
} )
