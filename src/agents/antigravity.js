/**
 * Google Antigravity CLI adapter (`agy`).
 * CLI docs: https://antigravity.google/docs/cli/reference/
 * Flags, hooks, screens and storage verified against agy 1.5.26 (.notes/RESEARCH.md).
 */
import { antigravity_screen, composer_text, turn_signal } from './screens/antigravity.js'

// Native app data dir. Antigravity keeps Google's `.gemini` naming; nothing
// here is Gemini CLI. Conversations (SQLite), brain/ transcripts, settings
// and the file-backed OAuth token all live under it.
export const ANTIGRAVITY_STATE_DIR = `/home/node/.gemini/antigravity-cli`
export const ANTIGRAVITY_CONFIG_DIR = `/home/node/.gemini/config`

// Without an OS keyring (every container) agy falls back to this file
export const ANTIGRAVITY_TOKEN_FILE = `~/.gemini/antigravity-cli/antigravity-oauth-token`

// go-keyring item: service `gemini`, account `antigravity`
const KEYRING = { service: `gemini`, account: `antigravity` }

// Startup screens that own the pane before the composer exists. Trust's
// second option is "No, exit"; onboarding is the user's own consent.
const STARTUP_DIALOGS = [
    [ `trust`, [ /Do you trust the contents of this project\?/i, /Yes, I trust this folder/i ] ],
    [ `onboarding`, [ /Welcome to Antigravity CLI!/i, /Choose your color scheme/i, /Terms of Service & Data Use/i, /Sign in with Google/i, /Choose (?:a|your) sign-in method/i ] ],
    [ `update`, [ /Update available/i, /Update now/i ] ],
]

/**
 * Name the startup dialog holding the pane bottom, or null.
 * @param {string} screen - ANSI-free pane capture
 * @returns {'trust'|'onboarding'|'update'|null}
 */
export const startup_dialog = screen => {

    if( composer_text( screen ) !== null ) return null

    const tail = screen.split( `\n` ).filter( line => line.trim() ).slice( -40 ).join( `\n` )
    const [ kind ] = STARTUP_DIALOGS.find( ( [ , patterns ] ) => patterns.some( pattern => pattern.test( tail ) ) ) || []
    return kind || null

}

// Idle composer: empty `>` between rules, no picker or slash menu open,
// no startup screen. The footer line is `? for shortcuts` unless a custom
// statusLine replaces it, so the composer alone decides. A queued message
// hides `esc to cancel`: the queue footer / spinner row still mean busy.
const is_initial_prompt_ready = output => composer_text( output ) === ``
    && !/esc to cancel/i.test( output.trimEnd().split( `\n` ).slice( -2 ).join( `\n` ) )
    && !turn_signal( output )
    // Pickers and the slash menu draw their key hints at the bottom; transcript text above must not block
    && !/Keyboard:|tab Complete/.test( output.trimEnd().split( `\n` ).slice( -12 ).join( `\n` ) )

/**
 * Launch gate (no model call). The token file is agy's native JSON; an
 * access or refresh token logs in (agy refreshes itself). A shape this
 * gate does not know is no evidence of logout.
 * @returns {'usable'|'refreshable'|'unknown'|'missing'}
 */
const gate = ( { file, env } ) => {
    if( env ) return `usable`
    if( file === null ) return `missing`
    try {
        // agy nests the OAuth fields under `token`; older files were flat.
        // Same unwrap as agy_oauth (usage/credentials.mjs), copied: host agents don't import container assets
        const parsed = JSON.parse( file ) || {}
        const token = parsed.token && typeof parsed.token === `object` ? parsed.token : parsed
        if( token.access_token ) return `usable`
        if( token.refresh_token ) return `refreshable`
        return `unknown`
    } catch {
        return `unknown`
    }
}

export const antigravity = {

    name: `antigravity`,
    bin: `agy`,
    // `babysit agy …` is the same agent
    aliases: [ `agy` ],

    // Takes several Google logins; a thread stays on the one it started with
    logins: true,

    credentials: {
        gate,
        // Keyring first (one-way), else the file agy writes without one
        sources: {
            darwin: [ { keychain: KEYRING.service, account: KEYRING.account, encoding: `go-keyring` }, { file: ANTIGRAVITY_TOKEN_FILE } ],
            linux: [ { secret_service: KEYRING, encoding: `go-keyring` }, { file: ANTIGRAVITY_TOKEN_FILE } ],
        },
        // API-key route: the entrypoint also sets settings `modelProvider: gemini`
        env_key: `GEMINI_API_KEY`,
        // The token file is the login: deleting it logs out, so a container
        // refresh never resurrects it; a host re-login is watched for (as Codex)
        file_required: true,
    },

    // No home override: agy resolves every path from HOME (/home/node)

    // Conversations, transcripts, settings and history, scoped to the workspace.
    // The token file inside is staged per launch and never archived.
    state: {
        volumes: [
            { label: `state`, target: ANTIGRAVITY_STATE_DIR },
        ],
    },

    container_paths: {
        creds: `${ ANTIGRAVITY_STATE_DIR }/antigravity-oauth-token`,
        // agy's global instructions file
        user_globals_file: `/home/node/.gemini/GEMINI.md`,
    },

    // Raw passthrough that turns off approvals: the session counts as YOLO for babysit threads
    approval_bypass_flags: [ [ `--dangerously-skip-permissions` ] ],

    flags: {
        skip_permissions: () => `--dangerously-skip-permissions`,
        resume: id => [ `--conversation`, id ],
        resume_latest: () => [ `--continue` ],
        // Only the in-app /fork exists: babysit fork hands off a summary instead
        fork: null,
        model: model => [ `--model`, model ],
        effort: effort => [ `--effort`, effort ],
    },

    auth_check: {
        // --print takes the very next argument as its prompt
        args: prompt => [ `--print`, prompt ],
        failure_pattern: /not logged into Antigravity|authentication required|failed to retrieve token|sign in again/i,
    },

    // Let the account and native CLI pick the model (host settings carry the user's choice)
    defaults: {},

    session_id_pattern: /(?:agy\s+(?:--conversation|-r|--resume)[=\s]+|conversation(?:\s+id)?[:\s]+)([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i,

    initial_prompt_ready: is_initial_prompt_ready,
    startup_dialog,

    // Pane knowledge: activity, owned pickers, composer drafts, native controls
    screen: antigravity_screen,

    // `babysit reset`: /clear starts a new conversation in the same process
    reset_command: `/clear`,

    // Never update or phone the updater mid-session; `babysit update` owns that
    extra_env: () => ( { AGY_CLI_DISABLE_AUTO_UPDATE: `1` } ),

    update: {
        self_update: { cmd: `agy`, args: [ `update` ] },
    },

}
