/**
 * OpenCode adapter
 * CLI docs: https://opencode.ai/docs/cli/
 */
import { existsSync, readFileSync } from 'fs'
import { homedir } from 'os'

import { resolve_opencode_route_config } from './opencode_config.js'
import { compose_opencode_auth, read_host_codex_login, strip_lent_logins } from './opencode_codex_login.js'
import { opencode_screen } from './screens/opencode.js'

export const OPENCODE_DEFAULT_MODEL = `openai/gpt-5.6-sol`
export const OPENCODE_OPENROUTER_DEFAULT_MODEL = `openrouter/openai/gpt-5.6-sol`

// Best of OpenCode's free (`opencode/*`) models by Artificial Analysis coding
// index, checked 2026-10-28: GLM-5.3-Flash 71.5, MiMo-V2.6-Flash and the rest
// lower or unscored. Re-rank with `babysit model --benchmarks` when the free list changes.
export const OPENCODE_FREE_DEFAULT_MODEL = `opencode/glm-5.3-flash-free`
export const OPENCODE_CREDENTIAL_FILE = `~/.local/share/opencode/auth.json`
export const OPENCODE_AUTH_AGENT = `babysit-auth`
export const OPENCODE_AUTH_PROFILE_VERSION = `tool-free-v1`
export const OPENCODE_TRANSIENT_SERVER_ERROR = /Unexpected server error\. Check server logs for details\./i

const PROVIDER_DEFAULT_MODELS = {
    openrouter: OPENCODE_OPENROUTER_DEFAULT_MODEL,
    openai: OPENCODE_DEFAULT_MODEL,
}

const has_config_template = value => typeof value === `string`
    && /\{(?:env|file):[^}]+\}/.test( value )

const is_literal_api_key = value => Boolean( value && !has_config_template( value ) )

/**
 * Read only the provider ids from OpenCode's credential store.
 * @param {Object} [options]
 * @param {string} [options.home_dir=homedir()] - Host home directory
 * @param {Function} [options.path_exists=existsSync] - Filesystem seam
 * @param {Function} [options.read_file=readFileSync] - File reader seam
 * @param {Function} [options.read_codex] - Host Codex login reader seam (lent to OpenCode)
 * @param {boolean} [options.subscriptions_only] - Only OAuth (subscription) logins
 * @returns {string[]} Authenticated provider ids without credential values
 */
export const resolve_opencode_auth_providers = ( {
    home_dir = homedir(),
    path_exists = existsSync,
    read_file = path => readFileSync( path, `utf8` ),
    read_codex = read_host_codex_login,
    subscriptions_only = false,
} = {} ) => {

    // The container's view: host entries plus the lent Codex login
    const auth_path = OPENCODE_CREDENTIAL_FILE.replace( /^~(?=\/|$)/, () => home_dir )
    const content = compose_opencode_auth( path_exists( auth_path ) ? read_file( auth_path ) : null, read_codex() )
    if( !content ) return []

    try {
        const credentials = JSON.parse( content )
        if( !credentials || typeof credentials !== `object` || Array.isArray( credentials ) ) return []

        return Object.entries( credentials )
            .filter( ( [ , credential ] ) => credential
                && typeof credential === `object`
                && typeof credential.type === `string`
                && ( !subscriptions_only || credential.type === `oauth` )
            )
            .map( ( [ provider ] ) => provider )
    } catch {
        return []
    }

}

/**
 * Resolve OpenCode's configured or provider-compatible default model.
 * @param {Object} [options] - Workspace/profile context
 * @returns {string|null} Model slug, or null when OpenCode should choose
 */
export const resolve_opencode_default_model = ( options = {} ) => {

    const route = options.route || resolve_opencode_route_config( options )
    if( typeof route.model === `string` && route.model ) {
        return has_config_template( route.model ) ? null : route.model
    }

    const stored_providers = resolve_opencode_auth_providers( options )
    const providers = new Set( [
        ...stored_providers,
        ...Object.keys( PROVIDER_DEFAULT_MODELS ).filter( candidate => {
            const configured_provider = route.provider?.[ candidate ]
                || route.providers?.[ candidate ]
            return is_literal_api_key( configured_provider?.options?.apiKey )
        } ),
    ] )
    const disabled_providers = new Set(
        Array.isArray( route.disabled_providers ) ? route.disabled_providers : []
    )
    const enabled_providers = Array.isArray( route.enabled_providers )
        ? route.enabled_providers
        : null
    // A ChatGPT subscription (own or lent from Codex) costs nothing per call,
    // so it beats OpenRouter; OpenRouter still beats a plain OpenAI API key
    const subscription = resolve_opencode_auth_providers( { ...options, subscriptions_only: true } ).includes( `openai` )
    const preferred_providers = enabled_providers
        ? enabled_providers
        : subscription ? [ `openai`, `openrouter` ] : Object.keys( PROVIDER_DEFAULT_MODELS )
    const provider = preferred_providers.find( candidate =>
        providers.has( candidate )
        && PROVIDER_DEFAULT_MODELS[ candidate ]
        && !disabled_providers.has( candidate )
    )

    if( provider ) return PROVIDER_DEFAULT_MODELS[ provider ]

    // Keys sourced through ~/.babysitrc, a project .env, config templates or
    // the host environment resolve only at exec time, and any provider setting
    // hints at a route we cannot see: leave those unpinned for OpenCode.
    // With nothing signed in or configured, OpenCode only has its free models.
    const env_keys = Object.keys( options.env || process.env ).some( name => /_API_KEY$/.test( name ) )
    const configured = [ route.provider, route.providers ].some( table => Object.keys( table || {} ).length )
        || enabled_providers || disabled_providers.size
    return providers.size || env_keys || configured ? null : OPENCODE_FREE_DEFAULT_MODEL

}

/**
 * The model an OpenCode argument list names explicitly. OpenCode accepts
 * long/short and separate/equals forms; the last flag wins.
 *
 * @param {string[]} agent_args - Arguments passed through to OpenCode
 * @returns {string|null} provider/model slug, or null when no flag names one
 */
export const opencode_model_flag = ( agent_args = [] ) => agent_args.reduce( ( model, argument, index ) => {
    if( [ `--model`, `-m` ].includes( argument ) ) return agent_args[ index + 1 ] || model

    const inline_model = argument.match( /^(?:--model|-m)=(.+)$/ )?.[1]
    return inline_model || model
}, null )

/**
 * Resolve OpenCode's effective model from Babysit passthrough arguments.
 *
 * @param {string[]} agent_args - Arguments passed through to OpenCode
 * @param {Object} [options] - Workspace/profile context
 * @returns {string|null} Effective provider/model slug
 */
export const resolve_opencode_model = ( agent_args = [], options = {} ) => opencode_model_flag( agent_args ) || resolve_opencode_default_model( options )

export const opencode = {

    name: `opencode`,
    bin: `opencode`,

    credentials: {
        // Launch gate (no model call). Some models need no credentials, so
        // an empty store is never missing.
        gate: ( { file, env } ) => {
            if( env ) return `usable`
            try {
                return Object.keys( JSON.parse( file ) || {} ).length ? `usable` : `unknown`
            } catch {
                return `unknown`
            }
        },
        // No Keychain on any platform
        sources: {
            darwin: [ { file: OPENCODE_CREDENTIAL_FILE } ],
            linux: [ { file: OPENCODE_CREDENTIAL_FILE } ],
        },
        // The Codex ChatGPT login is lent to OpenCode's `openai` provider
        // (access token only, never written back): see opencode_codex_login.js.
        // Only where this launch may hold the Codex login (a colleague needs the grant)
        compose: {
            read: ( host, { allow_agent = () => true, codex_file = null } = {} ) => compose_opencode_auth( host, allow_agent( `codex` ) ? read_host_codex_login( codex_file ) : null ),
            strip: strip_lent_logins,
        },
    },

    // OPENCODE_CONFIG_DIR points at the config dir directly (it does NOT
    // append `.opencode` or similar). Pin to the same XDG-style location
    // opencode would pick up by default, so the global AGENTS.md and any
    // user-supplied agents/commands/modes/plugins all resolve from the
    // same root.
    home: {
        env_var: `OPENCODE_CONFIG_DIR`,
        dir: `/home/node/.config/opencode`,
    },

    // OpenCode's whole data dir (SQLite sessions), scoped to the workspace
    state: {
        volumes: [
            { label: `data`, target: `/home/node/.local/share/opencode` },
        ],
    },

    container_paths: {
        creds: `/home/node/.local/share/opencode/auth.json`,
        // ${OPENCODE_CONFIG_DIR}/AGENTS.md — opencode's global instructions
        // path. Babysit bind-mounts host `~/.agents/AGENTS.md` here so
        // opencode picks up the user's cross-agent globals via its own
        // discovery. Babysit's base prompt is delivered as
        // config.initial_prompt typed into the tmux pane on launch.
        user_globals_file: `/home/node/.config/opencode/AGENTS.md`,
    },

    // Raw passthrough that turns off approvals: the session counts as YOLO for babysit threads
    approval_bypass_flags: [ [ `--dangerously-skip-permissions` ] ],

    flags: {
        skip_permissions: () => `--dangerously-skip-permissions`,
        resume: ( id ) => [ `--session`, id ],
        resume_latest: () => [ `--continue` ],
        // --fork only applies together with --session or --continue
        fork: ( id ) => [ `--session`, id, `--fork` ],
        model: ( m ) => [ `--model`, m ],
        effort: null,
    },

    auth_check: {
        // .babysitrc is sourced by the entrypoint after Docker env flags. Pin
        // only the config directory at exec time so the generated tool-free
        // agent cannot be bypassed while provider/token env remains available.
        command_prefix: [
            `env`,
            `-u`, `OPENCODE_CONFIG`,
            `-u`, `OPENCODE_CONFIG_CONTENT`,
            `OPENCODE_CONFIG_DIR=/home/node/.config/opencode`,
        ],
        // OpenCode otherwise collapses provider/network faults into a generic
        // UnknownError. ERROR logs expose the real cause without DEBUG noise.
        retry_once_pattern: OPENCODE_TRANSIENT_SERVER_ERROR,
        args: ( prompt, { agent_args = [], ...options } = {} ) => {
            const model = resolve_opencode_model( agent_args, options )

            return [
                `run`,
                `--print-logs`,
                `--log-level`, `ERROR`,
                ... model ? [ `--model`, model ] : [],
                `--agent`, OPENCODE_AUTH_AGENT,
                prompt,
            ]
        },
        cache_context: ( agent_args = [], options = {} ) => {
            const route = resolve_opencode_route_config( options )

            return {
                model: resolve_opencode_model( agent_args, { ...options, route } ) || `auto`,
                profile: OPENCODE_AUTH_PROFILE_VERSION,
                route: JSON.stringify( route ),
            }
        },
    },

    // `-m` is --model (separate or `=` value; see opencode_model_flag)
    options: {
        model_short: `-m`,
    },

    // Keep the launch model on the provider the user authenticated. Explicit
    // passthrough flags still win because they are appended after defaults.
    defaults: {
        model: resolve_opencode_default_model,
    },

    // OpenCode session ids are commonly `ses_...`, not UUIDs. Capture its
    // native `opencode --session <id>` resume hint as well as generic status
    // lines so Babysit does not reduce OpenCode to an imprecise --continue.
    session_id_pattern: /(?:opencode\s+.*?--session\s+|session(?:\s+id)?[:\s]+)([a-z]+_[A-Za-z0-9]+|[0-9a-f-]{36})/i,

    // OpenCode shows this placeholder only after its composer accepts pasted
    // text: 1.18.15 ends it with `...`, 1.19.3 with a single `…` character.
    // The non-modal `/update to upgrade` banner above it does not block input.
    // Provider/auth modals and model errors can leave that composer visible in
    // the background, so reject their stable headings before sending.
    initial_prompt_ready_pattern: /^(?![\s\S]*(?:Connect a provider|Select auth method|Manually enter API Key|Model .+ is not valid))[\s\S]*Ask anything(?:\.\.\.|…)/i,

    // Pane knowledge: activity, owned dialogs, composer drafts, native controls
    screen: opencode_screen,

    // `babysit reset`: new conversation in the same process
    reset_command: `/new`,

    extra_env: () => ( {} ),

    update: {
        self_update: { cmd: `opencode`, args: [ `upgrade` ] },
        npm_package: `opencode-ai`,
        brew_package: `opencode`,
    },

}
