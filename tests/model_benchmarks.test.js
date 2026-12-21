import { afterEach, expect, it } from 'bun:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { load_benchmarks, normalise_benchmark, safe_text } from '../src/docker/assets/effort/benchmark-cache.mjs'
import { benchmark_providers } from '../src/docker/assets/effort/benchmark-providers.mjs'
import { agy_oauth, discover_credentials } from '../src/docker/assets/usage/credentials.mjs'
import { parse_benchmarks, select_benchmarks, run_benchmarks, build_overview, format_overview, load_benchmark_state } from '../src/docker/assets/effort/benchmarks.mjs'

const directories = []
afterEach( async () => {
    await Promise.all( directories.splice( 0 ).map( path => rm( path, { recursive: true, force: true } ) ) )
} )
const fixture = async () => {
    const directory = await mkdtemp( join( tmpdir(), `babysit-benchmarks-` ) )
    directories.push( directory )
    return { cache_path: join( directory, `benchmarks.json` ), env: { ARTIFICIAL_ANALYSIS_API_KEY: `fixture-secret` } }
}
const model = ( id, intelligence = 20, cost = 2, provider = `OpenAI` ) => ( {
    id, name: id, model_creator: { name: provider },
    evaluations: { artificial_analysis_intelligence_index: intelligence, artificial_analysis_coding_index: null, artificial_analysis_agentic_index: null },
    artificial_analysis_intelligence_index_cost: { cost_per_task: { total_cost: cost } },
    pricing: { price_1m_input_tokens: 99 },
} )
const page = ( data, current = 1, has_more = false ) => ( {
    data, intelligence_index_version: 4.3, pagination: { page: current, has_more },
} )

it( `defaults to intelligence; provider filter, sort, then limit; missing metrics stay`, async () => {
    const models = [ model( `cheap`, 40, 1 ), model( `coder`, 20, 4 ), model( `missing`, 90, null ), model( `foreign`, 99, 1, `Google` ) ].map( normalise_benchmark )
    const providers = new Set( [ `OpenAI` ] )
    expect( parse_benchmarks( [ `--benchmarks` ] ).sort ).toBe( `intelligence` )
    expect( select_benchmarks( models, providers, { limit: 1 } ).map( row => row.name ) ).toEqual( [ `missing` ] )
    expect( select_benchmarks( models, providers, { sort: `cost-per-point` } ).map( row => row.name ) ).toEqual( [ `cheap`, `coder`, `missing` ] )
    expect( select_benchmarks( models, providers ).map( row => row.name ) ).toEqual( [ `missing`, `cheap`, `coder` ] )
    expect( parse_benchmarks( [ `--benchmarks`, `--all` ] ) ).toEqual( parse_benchmarks( [ `--benchmarks` ] ) )
    const text = await run_benchmarks( [ `--benchmarks`, `--limit`, `1` ], {
        load: async () => ( { fetched_at: Date.now(), models } ), providers: async () => providers,
    } )
    expect( text ).toContain( `sorted by intelligence` )
    expect( text ).toContain( `1/3 rows` )
    expect( text ).toContain( `$/point` )
    expect( text ).not.toContain( `price_1m` )
    const full = await run_benchmarks( [ `--benchmarks` ], { load: async () => ( { fetched_at: Date.now(), models } ), providers: async () => providers } )
    expect( full.split( `\n` ).find( line => line.startsWith( `missing` ) ) ).toContain( `—` )
    const json = JSON.parse( await run_benchmarks( [ `--benchmarks`, `--json` ], { load: async () => ( { fetched_at: Date.now(), models } ), providers: async () => providers } ) )
    expect( json.models.find( row => row.name === `missing` ).cost ).toBeNull()
    expect( json.models[0] ).not.toContainKeys( [ `coding`, `agentic` ] )
    expect( full ).not.toContain( `Coding` )
} )

it( `handles every sort, missing columns, zero cost and undefined ratios`, () => {
    const rows = [ model( `B`, 40, 0 ), model( `A`, 20, 2 ), model( `Zero`, 0, 1 ), model( `No cost`, 30, null ) ].map( normalise_benchmark )
    const providers = new Set( [ `OpenAI` ] )
    for( const sort of [ `intelligence`, `cost`, `cost-per-point` ] ) expect( select_benchmarks( rows, providers, { sort } )[0].name ).toBe( `B` )
    expect( select_benchmarks( rows, providers, { sort: `name` } )[0].name ).toBe( `A` )
    expect( select_benchmarks( rows, providers, { sort: `cost-per-point` } ).slice( -2 ).every( row => row.cost_per_point === null ) ).toBe( true )
    const incomplete = rows.map( row => ( { ...row, intelligence: null } ) )
    expect( select_benchmarks( incomplete, providers ) ).toHaveLength( 4 )
} )

it( `rejects invalid flags and model-switch combinations`, () => {
    for( const value of [ `0`, `-1`, `1.5`, `NaN`, `99999999999999999`, undefined ] ) {
        expect( () => parse_benchmarks( [ `--benchmarks`, `--limit`, value ] ) ).toThrow( `positive integer` )
    }
    for( const args of [ [ `--sort`, `nope` ], [ `--sort`, `coding` ], [ `--sort`, `agentic` ], [ `--status`, `id` ], [ `some-model` ], [ `--wat` ] ] ) {
        expect( () => parse_benchmarks( [ `--benchmarks`, ...args ] ) ).toThrow( `Usage` )
    }
} )

it( `requires installed CLIs plus credentials; routers never imply every creator`, async () => {
    const discover = async () => ( { env: {}, codex: { tokens: { access_token: `secret` } }, claude: {},
        opencode: { anthropic: { key: `secret` }, google: { access: `secret` }, openrouter: { key: `secret` }, deepseek: {} },
    } )
    expect( [ ...await benchmark_providers( { discover, has_cli: async () => false } ) ] ).toEqual( [] )
    expect( [ ...await benchmark_providers( { discover, has_cli: async () => true } ) ].sort() ).toEqual( [ `Anthropic`, `Google`, `OpenAI` ] )
} )

it( `unwraps agy's nested token file once, at discovery`, async () => {
    expect( agy_oauth( { token: { access_token: `a` }, auth_method: `consumer` } ) ).toEqual( { access_token: `a` } )
    expect( agy_oauth( { access_token: `a` } ) ).toEqual( { access_token: `a` } )
    expect( agy_oauth( { token: `opaque`, refresh_token: `r` } ) ).toEqual( { token: `opaque`, refresh_token: `r` } )
    expect( agy_oauth( null ) ).toBeNull()
    const file = JSON.stringify( { token: { access_token: `secret`, refresh_token: `r` }, auth_method: `consumer` } )
    const auth = await discover_credentials( { env: {}, home: `/nowhere`, platform: `linux`,
        read_file: async path => {
            if( path.endsWith( `antigravity-oauth-token` ) ) return file
            throw new Error( `absent` )
        },
        run: async () => {
            throw new Error( `no keyring` )
        } } )
    expect( auth.antigravity.refresh_token ).toBe( `r` )
    expect( [ ...await benchmark_providers( { discover: async () => auth, has_cli: async () => true } ) ] ).toEqual( [ `Google` ] )
} )

it( `the agent image installs every CLI the host counts by credentials alone`, async () => {
    const dockerfile = await readFile( new URL( `../src/docker/assets/Dockerfile`, import.meta.url ), `utf8` )
    for( const install of [ `@openai/codex@`, `opencode-ai@`, `claude.ai/install.sh`, `install-antigravity.sh` ] ) expect( dockerfile ).toContain( install )
} )

it( `on a bare host, the launcher's staging verdict decides; OpenCode providers still count`, async () => {
    // Host /login, codex tokens, no CLIs on PATH: only the staged verdict matters
    const discover = async () => ( { env: {}, claude: { claudeAiOauth: { accessToken: `a` } }, codex: { tokens: { access_token: `a` } },
        opencode: { deepseek: { key: `k` } } } )
    const staged = { claude: false, codex: true, antigravity: true }
    expect( [ ...await benchmark_providers( { discover, staged, has_cli: async () => false } ) ].sort() ).toEqual( [ `DeepSeek`, `Google`, `OpenAI` ] )
} )

it( `in a session, counts refresh-only Codex and ANTHROPIC_AUTH_TOKEN`, async () => {
    const providers = async auth => [ ...await benchmark_providers( { discover: async () => ( { env: {}, ...auth } ), has_cli: async name => name !== `opencode` } ) ]
    expect( await providers( { codex: { tokens: { refresh_token: `r` } } } ) ).toEqual( [ `OpenAI` ] )
    expect( await providers( { env: { ANTHROPIC_AUTH_TOKEN: `t` } } ) ).toEqual( [ `Anthropic` ] )
    expect( await providers( {} ) ).toEqual( [] )
} )

it( `reads logins lazily: never for help, and before a load that may fail`, async () => {
    let reads = 0
    const staged_logins = () => {
        reads++; return { claude: true }
    }
    const providers = async ( { staged } ) => new Set( staged?.claude ? [ `Anthropic` ] : [] )
    expect( await run_benchmarks( [ `--benchmarks`, `--help` ], { staged_logins, providers, load: async () => ( { fetched_at: Date.now(), models: [] } ) } ) ).toContain( `Usage` )
    expect( reads ).toBe( 0 )
    // Offline or keyless: the login line still answers the question
    await expect( run_benchmarks( [ `--benchmarks` ], { staged_logins, providers, load: async () => {
        throw new Error( `Could not get latest benchmarks` )
    } } ) ).rejects.toThrow( `Logged in: Anthropic\nCould not get latest benchmarks` )
    expect( reads ).toBe( 1 )
} )

it( `every board names the logged-in families, JSON included`, async () => {
    const options = { load: async () => ( { fetched_at: Date.now(), models: [ normalise_benchmark( model( `m` ) ) ] } ), providers: async () => new Set( [ `OpenAI`, `Google` ] ) }
    expect( ( await run_benchmarks( [ `--benchmarks` ], options ) ).split( `\n` )[0] ).toBe( `Logged in: Google · OpenAI` )
    expect( JSON.parse( await run_benchmarks( [ `--benchmarks`, `--json` ], options ) ).logged_in ).toEqual( [ `Google`, `OpenAI` ] )
    const none = await run_benchmarks( [ `--benchmarks` ], { ...options, providers: async () => new Set() } )
    expect( none ).toStartWith( `Logged in: none\n` )
} )

it( `fetches all pages once, sanitizes fields, and reuses the shared snapshot`, async () => {
    const options = await fixture()
    const calls = []
    const fetch_fn = async ( url, init ) => {
        calls.push( url )
        expect( init.headers[`x-api-key`] ).toBe( `fixture-secret` )
        const current = Number( new URL( url ).searchParams.get( `page` ) )
        return Response.json( page( [ model( `model-${ current }` ) ], current, current === 1 ) )
    }
    const first = await load_benchmarks( { ...options, fetch_fn } )
    expect( first.models ).toHaveLength( 2 )
    await load_benchmarks( { ...options, fetch_fn } )
    expect( calls ).toHaveLength( 2 )
    const cache = await readFile( options.cache_path, `utf8` )
    expect( cache ).not.toContain( `pricing` )
    expect( cache ).not.toContain( `fixture-secret` )
    expect( normalise_benchmark( model( `name\n\x1b` ) ).name ).toBe( `name` )
} )

it( `failed later pages preserve the last complete snapshot and warn on stderr`, async () => {
    const options = await fixture()
    await load_benchmarks( { ...options, fetch_fn: async () => Response.json( page( [ model( `old` ) ] ) ) } )
    const cache = JSON.parse( await readFile( options.cache_path, `utf8` ) )
    cache.fetched_at -= 16 * 60_000
    await writeFile( options.cache_path, JSON.stringify( cache ) )
    const warnings = []
    const result = await load_benchmarks( { ...options, warn: value => warnings.push( value ), fetch_fn: async url => {
        if( new URL( url ).searchParams.get( `page` ) === `1` ) return Response.json( page( [ model( `partial` ) ], 1, true ) )
        return new Response( `secret upstream body`, { status: 429 } )
    } } )
    expect( result.stale ).toBe( true )
    expect( result.models[0].name ).toBe( `old` )
    expect( warnings[0] ).toContain( `stale` )
    expect( await readFile( options.cache_path, `utf8` ) ).toBe( JSON.stringify( cache ) )
} )

it( `TTL zero bypasses disk; invalid TTL and missing key never fetch`, async () => {
    const options = await fixture()
    let calls = 0
    const fetch_fn = async () => {
        calls++; return Response.json( page( [] ) ) 
    }
    for( let index = 0; index < 2; index++ ) await load_benchmarks( { ...options, env: { ...options.env, ARTIFICIAL_ANALYSIS_TTL_MINUTES: `0` }, fetch_fn } )
    expect( calls ).toBe( 2 )
    await expect( readFile( options.cache_path ) ).rejects.toThrow()
    for( const setting of [ `-1`, `nonsense`, ``, `Infinity` ] ) await expect( load_benchmarks( { ...options, env: { ...options.env, ARTIFICIAL_ANALYSIS_TTL_MINUTES: setting }, fetch_fn } ) ).rejects.toThrow( `nonnegative` )
    await expect( load_benchmarks( { ...options, env: {}, fetch_fn } ) ).rejects.toThrow( `ARTIFICIAL_ANALYSIS_API_KEY not set (free key: Babysit Web › Settings › Babysit, or ~/.babysitrc); could not get latest benchmarks` )
    expect( calls ).toBe( 2 )
} )

it( `invalid caches refetch; cached extra fields never enter JSON output`, async () => {
    const options = await fixture()
    await writeFile( options.cache_path, `{broken` )
    await load_benchmarks( { ...options, fetch_fn: async () => Response.json( page( [ model( `safe` ) ] ) ) } )
    const cache = JSON.parse( await readFile( options.cache_path, `utf8` ) )
    cache.models[0].pricing = { secret: `must-not-appear` }
    await writeFile( options.cache_path, JSON.stringify( cache ) )
    const output = await run_benchmarks( [ `--benchmarks`, `--json` ], {
        load: () => load_benchmarks( options ), providers: async () => new Set( [ `OpenAI` ] ),
    } )
    expect( JSON.parse( output ).models[0].name ).toBe( `safe` )
    expect( output ).not.toContain( `must-not-appear` )
} )

it.skipIf( spawnSync( `flock`, [ `--version` ] ).status !== 0 )( `concurrent processes share one refresh using the kernel lock`, async () => {
    const options = await fixture()
    let requests = 0
    const server = createServer( ( request, response ) => {
        requests++
        setTimeout( () => {
            response.setHeader( `content-type`, `application/json` ); response.end( JSON.stringify( page( [ model( `shared` ) ] ) ) ) 
        }, 80 )
    } )
    await new Promise( resolve => server.listen( 0, `127.0.0.1`, resolve ) )
    const module_url = new URL( `../src/docker/assets/effort/benchmark-cache.mjs`, import.meta.url ).href
    const script = `import { load_benchmarks } from ${ JSON.stringify( module_url ) }; const result = await load_benchmarks({cache_path:process.argv[1],fetch_fn:()=>fetch(process.argv[2])}); console.log(result.models[0].name)`
    const run = () => new Promise( ( resolve, reject ) => {
        const child = spawn( `node`, [ `--input-type=module`, `-e`, script, options.cache_path, `http://127.0.0.1:${ server.address().port }` ], { env: { ...process.env, ...options.env, ARTIFICIAL_ANALYSIS_TTL_MINUTES: `15` }, stdio: [ `ignore`, `pipe`, `pipe` ] } )
        let output = ``
        child.stdout.on( `data`, chunk => {
            output += chunk 
        } )
        child.stderr.on( `data`, chunk => {
            output += chunk 
        } )
        child.on( `error`, reject )
        child.on( `close`, code => code ? reject( new Error( output ) ) : resolve( output.trim() ) )
    } )
    try {
        expect( await Promise.all( [ run(), run(), run() ] ) ).toEqual( [ `shared`, `shared`, `shared` ] )
        expect( requests ).toBe( 1 )
    } finally {
        await new Promise( resolve => server.close( resolve ) )
    }
} )

it( `hosts without flock still write and reuse an atomic cache`, async () => {
    const options = await fixture()
    const original_path = process.env.PATH
    let requests = 0
    const fetch_fn = async () => {
        requests++
        return Response.json( page( [ model( `portable` ) ] ) )
    }
    try {
        process.env.PATH = `/nonexistent-babysit-test-path`
        await load_benchmarks( { ...options, fetch_fn } )
        const second = await load_benchmarks( { ...options, fetch_fn } )
        expect( second.models[0].name ).toBe( `portable` )
        expect( requests ).toBe( 1 )
    } finally {
        if( original_path === undefined ) delete process.env.PATH
        else process.env.PATH = original_path
    }
} )

it( `builds per-provider top, workhorse, and cheap picks with family dedup, cost ties, and edge guards`, () => {
    const named = ( id, name, intelligence, cost, provider = `OpenAI`, extra = {} ) => ( {
        ...normalise_benchmark( {
            id, name, model_creator: { name: provider },
            evaluations: { artificial_analysis_intelligence_index: intelligence },
            artificial_analysis_intelligence_index_cost: { cost_per_task: { total_cost: cost } },
        } ),
        ...extra,
    } )
    const models = [
        // Anthropic: next-gen Fable 5.3 must exclude Fable 5.2 from Workhorse (picks Opus 5.5)
        named( `a1`, `Claude Fable 5.3 (High, Default Fallback)`, 68, 12, `Anthropic`, { leaked: `secret` } ),
        named( `a2`, `Claude Fable 5.2 (Max, Default Fallback)`, 65, 26.54, `Anthropic` ),
        named( `a3`, `Claude Opus 5.5 (Max, Default Fallback)`, 59, 10.04, `Anthropic` ),
        named( `a4`, `Claude Haiku 5.5 (Low)`, 19, 0.12, `Anthropic` ),
        // OpenAI: equal intelligence breaks by lower cost; GPT-6 Astra excluded from Workhorse by family
        named( `o1`, `GPT-6.2 Astra (Max)`, 62, 4.0, `OpenAI` ),
        named( `o2`, `GPT-6.2 Astra (Xhigh)`, 62, 2.52, `OpenAI` ),
        named( `o3`, `GPT-6 Astra (Max)`, 58, 7.09, `OpenAI` ),
        named( `o4`, `GPT-6.2 Sol (Max)`, 57, 1.01, `OpenAI` ),
        named( `o5`, `GPT-6 Luna (Low)`, 10, 0.0056, `OpenAI` ),
        // SpaceXAI: single-family provider falls back to paren-stripped base model for Workhorse; no Cheap
        named( `x1`, `Grok 4.7 (High)`, 35, 9.39, `SpaceXAI` ),
        named( `x2`, `Grok 4.7 (Low)`, 31, 3.72, `SpaceXAI` ),
        named( `x3`, `Grok 4.6 (Xhigh)`, 31, 6.26, `SpaceXAI` ),
        // Two-family provider (Z AI): older Top version must NOT sneak into Cheap; bare stage words collapse into family
        named( `za1`, `GLM-5.4 (Max)`, 42, 5.08, `Z AI` ),
        named( `za1p`, `GLM-5.4 Preview`, 39, 4.9, `Z AI` ),
        named( `za2`, `GLM-5.3-Flash (Max)`, 28, 0.58, `Z AI` ),
        named( `za3`, `GLM-5.3 (Low)`, 23, 1.57, `Z AI` ),
        // Null-cost tie-break must still fall through to name/id order (no Infinity - Infinity NaN)
        // Also tests upfront normalization: negative cost rejected, trailing ANSI stripped before paren dedup
        named( `n2`, `Beta (High)`, 50, null, `NullCo` ),
        named( `n1`, `Alpha (High)\x1b[0m`, 50, null, `NullCo` ),
        { id: `n3`, name: `Alpha (Low)`, provider: `NullCo`, intelligence: 50, cost: -5, cost_per_point: null },
        // Alibaba: glued versions stay distinct (known limitation); nested & adjacent parens strip cleanly
        named( `q1`, `Qwen4 Max (v2 (beta))`, 43, 3.27, `Alibaba` ),
        named( `q2`, `Qwen3.8 Max (Q4_K_M) (64K Context)`, 34, 10.03, `Alibaba` ),
        named( `q3`, `Qwen4 35B A3B (Low)`, 23, 0.39, `Alibaba` ),
        // Zero-cost tie-break prefers higher intelligence; unmatched ')' stays intact; all-paren uses \0id: namespace
        named( `z1`, `Free )`, 20, 0, `Zed` ),
        named( `z2`, `Free ) (High)`, 10, 0, `Zed` ),
        named( `foo`, `(Preview)`, 15, 0.5, `Zed` ),
        named( `z3`, `Foo (High)`, 12, 0.01, `Zed` ),
        named( `z4`, `Zero Bigger`, 5, 0, `Zed` ),
        named( `z5`, `Zero Smaller`, 2, 0, `Zed` ),
        // Non-finite metrics and unlogged-in providers must be ignored
        { id: `bad`, name: `Broken`, provider: `Anthropic`, intelligence: NaN, cost: undefined, cost_per_point: NaN },
        named( `ext`, `Unlogged Top`, 99, 0.01, `Foreign` ),
    ]

    const overview = build_overview( models, [ `OpenAI`, `Anthropic`, `OpenAI`, `SpaceXAI`, `Alibaba`, `Zed`, `Z AI`, `NullCo` ] )
    expect( overview.top.map( m => [ m.provider, m.id ] ) ).toEqual( [
        [ `Alibaba`, `q1` ], [ `Anthropic`, `a1` ], [ `NullCo`, `n1` ], [ `OpenAI`, `o2` ], [ `SpaceXAI`, `x1` ], [ `Z AI`, `za1` ], [ `Zed`, `z1` ],
    ] )
    expect( overview.workhorse.map( m => [ m.provider, m.id ] ) ).toEqual( [
        [ `Alibaba`, `q2` ], [ `Anthropic`, `a3` ], [ `NullCo`, `n2` ], [ `OpenAI`, `o4` ], [ `SpaceXAI`, `x3` ], [ `Z AI`, `za2` ], [ `Zed`, `foo` ],
    ] )
    // SpaceXAI (1 family, 2 bases) and Z AI (2 families) omit Cheap rather than recycling Top's family
    expect( overview.cheap.map( m => [ m.provider, m.id ] ) ).toEqual( [
        [ `Alibaba`, `q3` ], [ `Anthropic`, `a4` ], [ `OpenAI`, `o5` ], [ `Zed`, `z4` ],
    ] )
    // Strict 6-field allowlist drops extra keys
    expect( Object.keys( overview.top.find( m => m.id === `a1` ) ).sort() ).toEqual( [ `cost`, `cost_per_point`, `id`, `intelligence`, `name`, `provider` ] )
} )

it( `keeps overview invariant across --limit and --sort, formats stale/empty/degraded states, and strips terminal escapes`, async () => {
    const models = [
        model( `Alpha (High)`, 60, 6, `OpenAI` ),
        model( `Beta (High)`, 50, 2, `OpenAI` ),
        model( `Gamma (Low)`, 20, 0.1, `OpenAI` ),
    ].map( normalise_benchmark )
    const providers = async () => new Set( [ `OpenAI` ] )
    const load = async () => ( { fetched_at: Date.parse( `2026-12-11T11:37:00.000Z` ), index_version: 5, stale: true, models } )

    const by_intel = JSON.parse( await run_benchmarks( [ `--benchmarks`, `--limit`, `1`, `--json` ], { load, providers } ) )
    const by_cost = JSON.parse( await run_benchmarks( [ `--benchmarks`, `--sort`, `cost`, `--limit`, `1`, `--json` ], { load, providers } ) )
    expect( by_intel.models ).toHaveLength( 1 )
    expect( by_intel.total ).toBe( 3 )
    expect( by_intel.overview.cheap[0].id ).toBe( `Gamma (Low)` )
    expect( by_cost.overview ).toEqual( by_intel.overview )

    // Stale header shows UTC stamp when fetched_at is valid, falls back to bare stale when null/invalid
    const stale_text = format_overview( by_intel )
    expect( stale_text ).toContain( `stale (2026-12-11 11:37 UTC)` )
    expect( stale_text ).toContain( `Top        OpenAI` )
    expect( stale_text ).toContain( `Workhorse  OpenAI` )
    expect( stale_text ).toContain( `Cheap      OpenAI` )
    expect( format_overview( { logged_in: new Set( [ `OpenAI` ] ), overview: { top: [], workhorse: [], cheap: [] }, stale: true, fetched_at: null } ) )
        .toBe( `Overview · benchmark picks for locally authenticated providers · stale\nLogged in: OpenAI\nNo scored benchmarks for logged-in providers.` )
    expect( format_overview( { logged_in: [], overview: { top: [], workhorse: [], cheap: [] } } ) )
        .toBe( `Overview · benchmark picks for locally authenticated providers\nLogged in: none` )

    // Bad snapshot or non-iterable providers return structured errors without throwing
    const bad_snapshot = await load_benchmark_state( {}, { providers, load: async () => null } )
    expect( bad_snapshot.error_source ).toBe( `load` )
    expect( bad_snapshot.report ).toBeNull()
    const bad_providers = await load_benchmark_state( {}, { providers: async () => 123, load } )
    expect( bad_providers.error_source ).toBe( `providers` )
    expect( bad_providers.logged_in ).toBeNull()

    // Partial tiers emit no trailing blank separator line
    const two_tier = format_overview( { logged_in: [ `OpenAI` ], overview: { top: [ models[0] ], workhorse: [], cheap: [] } } )
    expect( two_tier ).not.toContain( `\n\nTop: max` )

    // Sync throws settle both legs; load error takes precedence; providers-only failure omits "Benchmarks unavailable:"
    const both_sync = await load_benchmark_state( {}, {
        providers: () => {
            throw new Error( `secret /home/user/.creds` )
        },
        load: () => {
            throw new Error( `Missing key` )
        },
    } )
    expect( both_sync.logged_in ).toBeNull()
    expect( both_sync.error_source ).toBe( `load` )
    expect( both_sync.error.message ).toBe( `Missing key` )

    const providers_only = await load_benchmark_state( {}, {
        providers: async () => {
            throw new Error( `EACCES /root/.claude` )
        },
        load,
    } )
    expect( providers_only.error_source ).toBe( `providers` )
    expect( providers_only.error.message ).toBe( `Could not determine logged-in CLI providers` )
    expect( providers_only.error.cause ).toBeInstanceOf( Error )
    expect( format_overview( providers_only ) ).not.toContain( `Benchmarks unavailable` )
    expect( format_overview( providers_only ) ).not.toContain( `/root/.claude` )

    // Sanitizer strips 7-bit & 8-bit CSI/OSC/DCS/charset sequences and Unicode BiDi overrides
    expect( safe_text( `\x1b[31mred\x1b[0m \x9b1mbold \x1b]0;title\x07 \x9d0;evil\x9c \x1b(B\u202espoof\u2066` ) ).toBe( `red bold   spoof` )
} )
