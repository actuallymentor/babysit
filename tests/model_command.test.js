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
    for( const message of [ `ARTIFICIAL_ANALYSIS_API_KEY not set (free key, add it to ~/.babysitrc); could not get latest benchmarks`, `Could not get latest benchmarks` ] ) {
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

// Record what the board was asked for; answer with a fixed string
const recorder = () => {
    const calls = []
    return { calls, benchmarks: async ( args, options ) => {
        calls.push( [ args, options ] ); return `Board`
    } }
}
const no_control = async () => {
    throw new Error( `Model control is unavailable` )
}

it( `on a bare host shell, prints the hinted board instead of failing control`, async () => {
    const { calls, benchmarks } = recorder()
    const output = await run_model( [], { host: true, session: null, control: no_control, benchmarks } )
    expect( output ).toStartWith( `No agent session · benchmarks for providers a new container logs in to` )
    expect( output ).toEndWith( `\n\nBoard` )
    expect( calls ).toEqual( [ [ [ `--benchmarks`, `--limit`, `35` ], { staged_logins: undefined } ] ] )
} )

it( `on a bare host, board flags reach the board and --json stays parseable`, async () => {
    const { calls, benchmarks } = recorder()
    expect( await run_model( [ `--sort`, `cost`, `--json` ], { host: true, session: null, control: no_control, benchmarks } ) ).toBe( `Board` )
    expect( calls[0] ).toEqual( [ [ `--benchmarks`, `--sort`, `cost`, `--json` ], { staged_logins: undefined } ] )
    // Unknown flags go to the board, whose parser rejects them; they never become a model name
    await run_model( [ `--limt`, `5` ], { host: true, session: null, control: no_control, benchmarks } )
    expect( calls[1][0] ).toEqual( [ `--benchmarks`, `--limt`, `5` ] )
} )

it( `on a bare host, a model name points at launching with it; help still reaches control`, async () => {
    const { benchmarks } = recorder()
    await expect( run_model( [ `sonnet` ], { host: true, session: null, control: no_control, benchmarks } ) ).rejects.toThrow( `babysit <agent> --model <id> (babysit model inside it lists ids)` )
    expect( await run_model( [ `--help` ], { host: true, session: null, control: async () => `Help`, benchmarks } ) ).toBe( `Help` )
} )

it( `a --host session lists its own models and keeps the real CLI check`, async () => {
    const { calls, benchmarks } = recorder()
    expect( await run_model( [], { host: true, session: `claude`, control: async () => `Available`, benchmarks } ) ).toBe( `Available\n\nBoard` )
    await run_model( [ `--benchmarks` ], { host: true, session: `claude`, control: no_control, benchmarks } )
    expect( calls.map( ( [ , options ] ) => options ) ).toEqual( [ { staged_logins: undefined }, { staged_logins: undefined } ] )
} )

it( `a bare host asks what a new container would get; sessions never do`, async () => {
    const { calls, benchmarks } = recorder()
    const staged_logins = () => ( { claude: true, codex: false, antigravity: true } )
    await run_model( [], { host: true, session: null, staged_logins, control: no_control, benchmarks } )
    await run_model( [ `--benchmarks` ], { host: true, session: `codex`, staged_logins, control: no_control, benchmarks } )
    expect( calls.map( ( [ , options ] ) => options.staged_logins ) ).toEqual( [ staged_logins, undefined ] )
} )
