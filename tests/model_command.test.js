import { expect, it } from 'bun:test'
import { run_model } from '../src/docker/assets/effort/command.mjs'

const sample_report = ( models = [
    { id: `m1`, name: `Claude Fable 5.2 (Max)`, provider: `Anthropic`, intelligence: 65, cost: 26.54, cost_per_point: 26.54 / 65 },
] ) => ( {
    fetched_at: `2026-12-11T11:37:00.000Z`,
    index_version: 5,
    stale: false,
    logged_in: [ `Anthropic` ],
    overview: { top: models.slice( 0, 1 ), workhorse: [], cheap: [] },
    sort: `intelligence`,
    total: models.length,
    models,
} )

it( `starts bare listing with overview, then available models, then top-35 benchmarks`, async () => {
    const calls = []
    const output = await run_model( [], {
        control: async args => {
            calls.push( [ `control`, args ] )
            return `Available: model-one`
        },
        benchmark_state: async ( options, deps ) => {
            calls.push( [ `benchmark_state`, options, deps ] )
            return { logged_in: [ `Anthropic` ], report: sample_report(), error: null, error_source: null }
        },
    } )
    expect( calls ).toEqual( [
        [ `control`, [] ],
        [ `benchmark_state`, { sort: `intelligence`, limit: 35 }, { staged_logins: undefined } ],
    ] )
    const sections = output.split( `\n\n` )
    expect( sections[0] ).toStartWith( `Overview · benchmark picks for locally authenticated providers\nLogged in: Anthropic` )
    expect( output.indexOf( `Overview ·` ) ).toBeLessThan( output.indexOf( `Available: model-one` ) )
    expect( output.indexOf( `Available: model-one` ) ).toBeLessThan( output.indexOf( `Artificial Analysis · sorted by intelligence · 1/1 rows` ) )
    // Bare listing prints Logged in once (in Overview), not repeated before the table
    expect( output.match( /Logged in:/g ) ).toHaveLength( 1 )
} )

it( `omits the benchmark table when no models match, without duplicating empty messages`, async () => {
    const output = await run_model( [], {
        control: async () => `Available: model-one`,
        benchmark_state: async () => ( { logged_in: [], report: { ...sample_report( [] ), logged_in: [] }, error: null, error_source: null } ),
    } )
    expect( output ).toBe( `Overview · benchmark picks for locally authenticated providers\nLogged in: none\n\nAvailable: model-one` )
} )

it( `keeps the model list when benchmarks fail, providers fail, or formatting throws`, async () => {
    for( const message of [ `ARTIFICIAL_ANALYSIS_API_KEY not set (free key: Babysit Web › Settings › Babysit, or ~/.babysitrc); could not get latest benchmarks`, `Could not get latest benchmarks` ] ) {
        const output = await run_model( [], {
            control: async () => `Available: model-one`,
            benchmark_state: async () => ( { logged_in: [ `Anthropic` ], report: null, error: new Error( message ), error_source: `load` } ),
        } )
        expect( output ).toBe( `Overview · benchmark picks for locally authenticated providers\nLogged in: Anthropic\nBenchmarks unavailable: ${ message }\n\nAvailable: model-one` )
    }

    const providers_failed = await run_model( [], {
        control: async () => `Available: model-one`,
        benchmark_state: async () => ( { logged_in: null, report: null, error: new Error( `Could not determine logged-in CLI providers` ), error_source: `providers` } ),
    } )
    expect( providers_failed ).toBe( `Overview · benchmark picks for locally authenticated providers\nLogged in: unavailable\nCould not determine logged-in CLI providers\n\nAvailable: model-one` )

    const warnings = []
    const thrown = await run_model( [], {
        control: async () => `Available: model-one`,
        benchmark_state: async () => {
            throw new Error( `ENOENT /secret/path` )
        },
        warn: message => warnings.push( message ),
    } )
    expect( thrown ).toBe( `Overview · benchmark picks for locally authenticated providers\nLogged in: unavailable\nBenchmarks unavailable\n\nAvailable: model-one` )
    expect( thrown ).not.toContain( `/secret/path` )
    expect( warnings ).toEqual( [ `Warning: benchmark overview failed; falling back to session models` ] )
} )

it( `fails fast outside a session without starting benchmark loading`, async () => {
    let benchmark_calls = 0
    await expect( run_model( [], {
        control: async () => {
            throw new Error( `Model control is unavailable` )
        },
        benchmark_state: async () => {
            benchmark_calls++
            return { logged_in: [], report: sample_report(), error: null, error_source: null }
        },
    } ) ).rejects.toThrow( `Model control is unavailable` )
    expect( benchmark_calls ).toBe( 0 )
} )

it( `does not append benchmarks to switches, help, or queued-status queries`, async () => {
    for( const args of [ [ `model-one` ], [ `--help` ], [ `--status`, `request-id` ] ] ) {
        let benchmark_calls = 0
        expect( await run_model( args, {
            control: async () => `Control result`,
            benchmark_state: async () => {
                benchmark_calls++
                return { logged_in: [], report: sample_report(), error: null, error_source: null }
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

// Record what the board was asked for; answer with a fixed string or report
const recorder = () => {
    const calls = []
    return {
        calls,
        benchmarks: async ( args, options ) => {
            calls.push( [ args, options ] ); return `Board`
        },
        benchmark_state: async ( opts, deps ) => {
            calls.push( [ opts, deps ] )
            return { logged_in: [ `Anthropic` ], report: sample_report(), error: null, error_source: null }
        },
    }
}
const no_control = async () => {
    throw new Error( `Model control is unavailable` )
}

it( `on a bare host shell, prints the hinted overview and board instead of failing control`, async () => {
    const { calls, benchmarks, benchmark_state } = recorder()
    const output = await run_model( [], { host: true, session: null, control: no_control, benchmarks, benchmark_state } )
    expect( output ).toStartWith( `No agent session · benchmarks for providers a new container logs in to` )
    expect( output ).toContain( `\n\nOverview\nLogged in: Anthropic` )
    expect( output ).toContain( `Artificial Analysis · sorted by intelligence · 1/1 rows` )
    expect( calls ).toEqual( [ [ { sort: `intelligence`, limit: 35 }, { staged_logins: undefined } ] ] )

    // Bare host load failure preserves Logged in line and handles null error safely
    await expect( run_model( [], {
        host: true, session: null, control: no_control, benchmarks,
        benchmark_state: async () => ( { logged_in: [ `Anthropic` ], report: null, error: new Error( `No key` ), error_source: `load` } ),
    } ) ).rejects.toThrow( `Logged in: Anthropic\nNo key` )
    await expect( run_model( [], {
        host: true, session: null, control: no_control, benchmarks,
        benchmark_state: async () => ( { logged_in: null, report: null, error: null, error_source: null } ),
    } ) ).rejects.toThrow( `Benchmarks unavailable` )
} )

it( `on a bare host, board flags reach the board and --json stays parseable`, async () => {
    const { calls, benchmarks, benchmark_state } = recorder()
    expect( await run_model( [ `--sort`, `cost`, `--json` ], { host: true, session: null, control: no_control, benchmarks, benchmark_state } ) ).toBe( `Board` )
    expect( calls[0] ).toEqual( [ [ `--benchmarks`, `--sort`, `cost`, `--json` ], { staged_logins: undefined } ] )
    // Unknown flags go to the board, whose parser rejects them; they never become a model name
    await run_model( [ `--limt`, `5` ], { host: true, session: null, control: no_control, benchmarks, benchmark_state } )
    expect( calls[1][0] ).toEqual( [ `--benchmarks`, `--limt`, `5` ] )
} )

it( `on a bare host, a model name points at launching with it; help still reaches control`, async () => {
    const { benchmarks, benchmark_state } = recorder()
    await expect( run_model( [ `sonnet` ], { host: true, session: null, control: no_control, benchmarks, benchmark_state } ) ).rejects.toThrow( `babysit <agent> --model <id> (babysit model inside it lists ids)` )
    expect( await run_model( [ `--help` ], { host: true, session: null, control: async () => `Help`, benchmarks, benchmark_state } ) ).toBe( `Help` )
} )

it( `a --host session lists its own models and keeps the real CLI check`, async () => {
    const { calls, benchmarks, benchmark_state } = recorder()
    const output = await run_model( [], { host: true, session: `claude`, control: async () => `Available`, benchmarks, benchmark_state } )
    expect( output ).toContain( `Overview · benchmark picks for locally authenticated providers` )
    expect( output ).toContain( `Available` )
    await run_model( [ `--benchmarks` ], { host: true, session: `claude`, control: no_control, benchmarks, benchmark_state } )
    expect( calls.map( ( [ , options ] ) => options ) ).toEqual( [ { staged_logins: undefined }, { staged_logins: undefined } ] )
} )

it( `a bare host asks what a new container would get; sessions never do`, async () => {
    const { calls, benchmarks, benchmark_state } = recorder()
    const staged_logins = () => ( { claude: true, codex: false, antigravity: true } )
    await run_model( [], { host: true, session: null, staged_logins, control: no_control, benchmarks, benchmark_state } )
    await run_model( [ `--benchmarks` ], { host: true, session: `codex`, staged_logins, control: no_control, benchmarks, benchmark_state } )
    expect( calls.map( ( [ , options ] ) => options.staged_logins ) ).toEqual( [ staged_logins, undefined ] )
} )
