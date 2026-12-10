import { access } from 'node:fs/promises'
import { constants } from 'node:fs'
import { delimiter, join } from 'node:path'
import { discover_credentials } from '../usage/credentials.mjs'

const installed = async name => {
    const found = await Promise.all( ( process.env.PATH || `` ).split( delimiter ).map( async path => {
        try {
            await access( join( path, name ), constants.X_OK )
            return true
        } catch {
            return false
        }
    } ) )
    return found.some( Boolean )
}

const creator_names = {
    openai: `OpenAI`, anthropic: `Anthropic`, google: `Google`,
    deepseek: `DeepSeek`, mistral: `Mistral`, cohere: `Cohere`,
    xai: `SpaceXAI`, alibaba: `Alibaba`, moonshotai: `Kimi`,
    minimax: `MiniMax`, zai: `Z AI`, 'zai-coding-plan': `Z AI`,
}

// Each agent's executable; Antigravity's is agy
const AGENT_CLIS = { codex: `codex`, claude: `claude`, antigravity: `agy`, opencode: `opencode` }

// Agents with one login the host launcher can judge; OpenCode's per-provider logins are read below
export const STAGED_AGENTS = [ `claude`, `codex`, `antigravity` ]

/**
 * Credential discovery is local/read-only; never authenticate by making paid inference calls.
 * In a session: installed CLI + its credentials. On a bare host, `staged` holds the launcher's
 * verdict per agent (what a container launched now would get), since the image ships every CLI.
 */
export const benchmark_providers = async ( { discover = discover_credentials, has_cli = installed, staged } = {} ) => {
    const auth = await discover()
    const env = auth.env || {}

    const credentials = {
        codex: auth.codex?.tokens?.access_token || auth.codex?.tokens?.refresh_token || auth.codex?.OPENAI_API_KEY || env.OPENAI_API_KEY || env.CODEX_API_KEY,
        claude: auth.claude?.claudeAiOauth?.accessToken || env.CLAUDE_CODE_OAUTH_TOKEN || env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN,
        antigravity: auth.antigravity?.access_token || auth.antigravity?.refresh_token || env.GEMINI_API_KEY,
        // OpenCode's per-provider logins are read below; a free tier needs none
        opencode: true,
    }
    const logged_in = async agent => {
        // The image ships OpenCode; its per-provider logins decide below
        if( staged ) return agent === `opencode` || Boolean( staged[ agent ] )
        return Boolean( await has_cli( AGENT_CLIS[ agent ] ) && credentials[ agent ] )
    }
    const [ codex, claude, antigravity, opencode ] = await Promise.all( [ `codex`, `claude`, `antigravity`, `opencode` ].map( logged_in ) )

    const providers = new Set()
    if( codex ) providers.add( `OpenAI` )
    if( claude ) providers.add( `Anthropic` )
    if( antigravity ) providers.add( `Google` )
    if( opencode ) {
        for( const [ provider, credential ] of Object.entries( auth.opencode || {} ) ) {
            if( ( credential?.key || credential?.access ) && creator_names[provider] ) providers.add( creator_names[provider] )
        }
        for( const [ provider, key ] of Object.entries( {
            openai: env.OPENAI_API_KEY, anthropic: env.ANTHROPIC_API_KEY,
            google: env.GOOGLE_GENERATIVE_AI_API_KEY, deepseek: env.DEEPSEEK_API_KEY,
            mistral: env.MISTRAL_API_KEY, cohere: env.COHERE_API_KEY,
        } ) ) {
            if( key ) providers.add( creator_names[provider] )
        }
    }
    return providers
}
