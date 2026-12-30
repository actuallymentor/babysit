import { discover_credentials } from './credentials.mjs'
import { read_codex_limits } from './codex.mjs'
import { claude_header_request, claude_usage, codex_usage, openrouter_usage, provider_request } from './providers.mjs'
import { format_usage } from './format.mjs'
import { antigravity_usage } from './antigravity.mjs'

export { format_usage }

const unavailable = message => ( { status: `unavailable`, message, limits: [] } )
const unauthenticated = () => ( { status: `unauthenticated`, message: `No credentials found`, limits: [] } )
const unsupported = () => unavailable( `This provider does not expose account limits through this credential; local token/cost history is not an account quota` )

/** Collect all locally authenticated providers independently; one failure cannot hide others. */
export const collect_usage = async ( {
    credentials,
    discover = discover_credentials,
    fetch_fn = fetch,
    codex_read = read_codex_limits,
    agy_read = antigravity_usage,
    allow_native_refresh = false,
    claude_accounts = async () => null,
    codex_accounts = async () => null,
    now = () => new Date().toISOString(),
} = {} ) => {

    const auth = credentials || await discover()
    const env = auth.env || {}
    const tasks = []
    const attempt = async ( agent, provider, task ) => {
        try {
            const result = await task()
            return { agent, provider, fetched_at: now(), ...result }
        } catch ( error ) {
            // OpenCode owns its OAuth refresh tokens. Never refresh those through
            // another agent's CLI, which may represent a different account.
            const message = agent === `opencode` && [ 401, 403 ].includes( error.http_status )
                ? `Usage endpoint returned HTTP ${ error.http_status }; run opencode auth login for this provider, then retry`
                : error.message
            return { agent, provider, fetched_at: now(), status: `error`, message, limits: [] }
        }
    }
    const query = ( ...args ) => tasks.push( attempt( ...args ) )
    const request = ( url, token, headers ) => provider_request( url, token, { headers, fetch_fn } )
    const successful = ( limits, source ) => limits.length
        ? { status: `ok`, source, limits }
        : { ...unavailable( `Provider returned no account limits` ), source }
    const claude = async token => successful( claude_usage( await request(
        `https://api.anthropic.com/api/oauth/usage`, token, { 'anthropic-beta': `oauth-2025-04-20` }
    ) ), `Claude OAuth usage` )
    const codex_oauth = async ( token, account ) => successful( codex_usage( await request(
        `https://chatgpt.com/backend-api/wham/usage`, token, account ? { 'ChatGPT-Account-Id': account } : {}
    ) ), `Codex account usage` )
    const openrouter = async token => successful( openrouter_usage( await request(
        `https://openrouter.ai/api/v1/key`, token
    ) ), `OpenRouter API key` )

    const claude_headers = async token => successful(
        await claude_header_request( token, { fetch_fn } ), `Claude rate-limit headers (1-token request)`
    )

    // The host splits Claude per registered account (one entry each); null keeps the single entry
    const claude_single = () => {

        if( env.ANTHROPIC_API_KEY ) return unsupported()

        // A `claude setup-token` token can only make model requests. The free
        // usage endpoint goes first with the /login token; once nothing keeps
        // that token fresh, the setup-token buys the same numbers with one
        // output token. Its error is the one to report: sessions run on it.
        const login = auth.claude?.claudeAiOauth?.accessToken
        const long_lived = env.CLAUDE_CODE_OAUTH_TOKEN
        if( long_lived && long_lived !== login ) return login
            ? claude( login ).catch( () => claude_headers( long_lived ) )
            : claude_headers( long_lived )

        return login ? claude( login ) : unauthenticated()

    }
    // A failed account split falls back to the single entry rather than dropping Claude
    const claude_entries = claude_accounts().catch( () => null ).then( results => results || attempt( `claude`, `anthropic`, claude_single ) )
    tasks.push( claude_entries )
    const codex_own = async () => {
        const managed = env.BABYSIT_EFFORT_AGENT === `codex` && env.BABYSIT_EFFORT_ENDPOINT
        const token = auth.codex?.tokens?.access_token
        // Access-token reads never rotate credentials. Only the host wrapper,
        // holding its authentication lease, permits a native refresh fallback.
        if( token && !managed ) {
            try {
                return await codex_oauth( token, auth.codex.tokens.account_id )
            } catch ( error ) {
                if( !allow_native_refresh || ![ 401, 403 ].includes( error.http_status ) ) throw error
            }
        }
        if( !token && ( env.CODEX_API_KEY || env.OPENAI_API_KEY || auth.codex?.OPENAI_API_KEY ) ) return unsupported()
        try {
            const snapshot = await codex_read( { env } )
            if( !snapshot ) return unauthenticated()
            if( snapshot.unsupported ) return unsupported()
            return successful( codex_usage( snapshot ), `Codex app-server` )
        } catch ( error ) {
            if( !token && error.message === `Codex CLI unavailable` ) return unauthenticated()
            throw error
        }
    }
    // The host splits Codex per added login too; `auth` null is this computer's own
    const codex_entry = async ( { account, auth: login } ) => {
        const { access_token, account_id } = login?.tokens || {}
        const own = () => access_token ? codex_oauth( access_token, account_id ) : unauthenticated()
        return { ...await attempt( `codex`, `openai`, login ? own : codex_own ), account }
    }
    tasks.push( codex_accounts().catch( () => null ).then( accounts => accounts
        ? Promise.all( accounts.map( codex_entry ) )
        : attempt( `codex`, `openai`, codex_own ) ) )

    // Antigravity answers for its own login through its CLI (no inference)
    query( `antigravity`, `google`, () => agy_read() )

    const provider_auth = { ...auth.opencode }
    // OpenCode also resolves standard provider environment keys. Their budgets
    // remain separate from subscription OAuth even on the same provider.
    const environment_providers = {
        openrouter: env.OPENROUTER_API_KEY,
        anthropic: env.ANTHROPIC_API_KEY,
        openai: env.OPENAI_API_KEY,
        google: env.GOOGLE_GENERATIVE_AI_API_KEY,
    }
    Object.entries( environment_providers ).forEach( ( [ provider, key ] ) => {
        if( key && !provider_auth[ provider ] ) provider_auth[ provider ] = { type: `api`, key }
    } )
    const providers = Object.entries( provider_auth ).filter( ( [ , credential ] ) => credential && typeof credential === `object` )
    if( !providers.length ) query( `opencode`, null, unauthenticated )
    providers.forEach( ( [ provider, credential ] ) => query( `opencode`, provider, () => {
        if( provider === `openrouter` && credential.type === `api` && credential.key ) return openrouter( credential.key )
        if( provider === `anthropic` && credential.type === `oauth` && credential.access ) return claude( credential.access )
        if( provider === `openai` && credential.type === `oauth` && credential.access ) return codex_oauth( credential.access, credential.accountId )
        return unsupported()
    } ) )
    return { fetched_at: now(), agents: ( await Promise.all( tasks ) ).flat() }

}

export const usage_help = `Usage: babysit usage [--json]
Show account limits for authenticated agents: Claude/Codex/Antigravity quota windows
with resets, OpenRouter budgets. Exit 1 means some usage is unavailable. Starts no inference, except
one 1-token Claude request when only a setup-token can read Claude's limits. On the host
with two or more Claude accounts (babysit auth accounts), one row set and request per account.

Examples:
  babysit usage
  babysit usage --json`

/** Run the same command on host and in the image; return a partial-failure exit code. */
export const run_usage = async ( args = [], { output = process.stdout, ...options } = {} ) => {

    if( args.includes( `--help` ) || args.includes( `-h` ) ) {
        output.write( `${ usage_help }\n` )
        return 0
    }
    if( args.some( argument => argument !== `--json` ) ) throw new Error( `Usage: babysit usage [--json]` )
    const report = await collect_usage( options )
    output.write( `${ args.includes( `--json` ) ? JSON.stringify( report, null, 2 ) : format_usage( report, { stream: output } ) }\n` )
    return report.agents.some( result => result.status === `error` || result.status === `unavailable` ) ? 1 : 0

}
