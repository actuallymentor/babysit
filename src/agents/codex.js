/**
 * OpenAI Codex CLI adapter
 * CLI docs: https://developers.openai.com/codex/cli
 */
import { codex_screen } from './screens/codex.js'

/**
 * Resolve the host Codex home. Users can set CODEX_HOME to move Codex's
 * config/auth state; babysit must read host credentials from that location
 * even though it pins the in-container CODEX_HOME separately.
 * @returns {string} Host Codex home path, possibly with a leading ~
 */
export const get_host_codex_home = () => ( process.env.CODEX_HOME || `~/.codex` ).replace( /\/$/, `` )

// The permission profile restricted host launches define inline (`-c`)
export const CODEX_PERMISSION_PROFILE = `babysit`

/**
 * Codex's restricted host args: a permission profile, never `-s` (it silently
 * wins over `default_permissions`) and never the bypass flag. The profile
 * extends `:workspace` (cwd writable), pins network off (`:workspace` only
 * defaults it: a host `[network]` would re-enable it), takes /tmp and $TMPDIR
 * back to read-only, opens this session's control dir for writes and denies
 * the secret list. One inline table: dotted path keys keep their quotes and
 * fail (p3-spike Q6).
 * @param {Object} mode - Launch mode (`yolo`)
 * @param {Object} options
 * @param {string} options.scratch - Agent cwd
 * @param {string} [options.control_dir] - This session's control queue dir
 * @param {string[]} [options.deny] - Absolute paths denied for read and write
 * @returns {string[]} Args
 */
const restricted_args = ( mode, { scratch, control_dir = null, deny = [] } ) => {
    const filesystem = {
        ':slash_tmp': `read`,
        ':tmpdir': `read`,
        ...control_dir && { [ control_dir ]: `write` },
        ...Object.fromEntries( deny.map( path => [ path, `deny` ] ) ),
    }
    const entries = Object.entries( filesystem ).map( ( [ path, access ] ) => `${ JSON.stringify( path ) }=${ JSON.stringify( access ) }` )
    return [
        `-a`, mode.yolo ? `never` : `on-request`,
        `-C`, scratch,
        `-c`, `permissions.${ CODEX_PERMISSION_PROFILE }={extends=":workspace", network={enabled=false}, filesystem={${ entries.join( `, ` ) }}}`,
        `-c`, `default_permissions="${ CODEX_PERMISSION_PROFILE }"`,
    ]
}

/**
 * Resolve the host Codex auth file path.
 * @returns {string} Host auth.json path, possibly with a leading ~
 */
export const get_host_codex_auth_file = () => `${ get_host_codex_home() }/auth.json`

// Codex refreshes when the access token expires or the last refresh is over
// eight days old. Inside both bounds a probe cannot rotate the refresh token
// a running session holds too.
const REFRESH_MARGIN_MS = 10 * 60_000
const REFRESH_INTERVAL_MS = 7 * 24 * 60 * 60_000

const jwt_expiry = token => {
    try {
        return JSON.parse( Buffer.from( token.split( `.` )[1], `base64url` ).toString() ).exp * 1_000
    } catch {
        return NaN
    }
}

const refresh_free = ( credential, now = Date.now() ) => {
    try {
        const { tokens, last_refresh } = JSON.parse( credential )
        // API-key logins have nothing to rotate
        if( !tokens ) return true
        return jwt_expiry( tokens.access_token ) - now > REFRESH_MARGIN_MS
            && now - Date.parse( last_refresh ) < REFRESH_INTERVAL_MS
    } catch {
        return false
    }
}

const INITIAL_PROMPT_BLOCKERS = [
    /\b(?:model|directory):\s*loading\b/i,
    /Update available/i,
    /Update now/i,
    /Skip until next version/i,
    /Press enter to continue/i,
    /Do you trust the contents of this directory/i,
    /Trust this folder\?/i,
    /Trust and continue/i,
    /Choose an approval mode/i,
    /Sign in to Codex/i,
]

// 0.171 paints the logo and a composer for ~0.6s before the trust dialog
// replaces them. 0.172 keeps the logo above the settled composer, whose
// footer then names `<model> <effort> · <cwd>`: only a footer-less logo blocks.
const LOGO = /⣿{4,}/
const SETTLED_FOOTER = /^\s*\S.*\s·\s+[~/]/m

const is_intro_frame = output => LOGO.test( output ) && !SETTLED_FOOTER.test( output )

const is_initial_prompt_ready = output => {

    const has_composer = /\bAsk Codex to do anything\b/i.test( output )
    const has_startup_blocker = INITIAL_PROMPT_BLOCKERS.some( pattern => pattern.test( output ) ) || is_intro_frame( output )

    return has_composer && !has_startup_blocker

}

// Startup dialogs that own the pane before the composer is usable. Both
// defaults are dangerous: trust Enter persists trust into the user's
// config.toml, update Enter updates the codex binary mid-session.
const STARTUP_DIALOGS = [
    [ `trust`, [ /Trust this folder\?/i, /Trust and continue/i, /Do you trust the contents of this directory/i ] ],
    [ `update`, [ /Update now/i, /Skip until next version/i, /Update available/i ] ],
    [ `onboarding`, [ /Sign in to Codex/i, /Choose an approval mode/i, /Press enter to continue/i ] ],
]

// Dialogs are short; the logo above them is blank-padded
const STARTUP_DIALOG_LINES = 20

// A live composer near the bottom, empty or drafted: a `›` row that is not a
// dialog's numbered option (`› 1. Trust and continue`)
const has_bottom_composer = screen => screen.split( `\n` )
    .filter( line => line.trim() )
    .slice( -8 )
    .some( line => /^\s*›(?!\s*\d+\.)/.test( line ) )

/**
 * Name the startup dialog holding the pane bottom. Only the bottom counts:
 * the same words in transcript history above a live composer never match.
 * @param {string} screen - ANSI-free pane capture
 * @returns {'trust'|'update'|'onboarding'|null} Dialog kind
 */
export const startup_dialog = screen => {

    if( has_bottom_composer( screen ) ) return null

    const tail = screen.split( `\n` ).filter( line => line.trim() ).slice( -STARTUP_DIALOG_LINES ).join( `\n` )
    const [ kind ] = STARTUP_DIALOGS.find( ( [ , patterns ] ) => patterns.some( pattern => pattern.test( tail ) ) ) || []

    return kind || null

}

export const codex = {

    name: `codex`,
    bin: `codex`,

    // Takes several ChatGPT logins; a thread stays on the one it started with
    logins: true,

    credentials: {
        // Launch gate (no model call). Codex refreshes an expired access
        // token itself, so a refresh token alone still logs in. Only an absent
        // file or tokens with neither access nor refresh count as missing.
        gate: ( { file, env, now = Date.now() } ) => {
            if( env ) return `usable`
            if( file === null ) return `missing`
            try {
                const { tokens, OPENAI_API_KEY: api_key } = JSON.parse( file ) || {}
                if( api_key ) return `usable`
                // A shape this gate does not know is no evidence of logout
                if( !tokens ) return `unknown`
                if( jwt_expiry( tokens?.access_token ) > now ) return `usable`
                return tokens?.refresh_token ? `refreshable` : `missing`
            } catch {
                return `unknown`
            }
        },
        // Codex caches OAuth credentials at `${CODEX_HOME}/auth.json` (the
        // ChatGPT-login flow writes tokens here). API-key users can also set
        // CODEX_API_KEY / OPENAI_API_KEY — try the file first because it is
        // what `codex login` populates by default. The resolver intentionally
        // reads the host's CODEX_HOME; the container CODEX_HOME is pinned
        // separately below.
        sources: {
            darwin: [ { file: get_host_codex_auth_file } ],
            linux: [ { file: get_host_codex_auth_file } ],
        },
        env_key: `CODEX_API_KEY`,
        fallback_env: `OPENAI_API_KEY`,
        // auth.json is the login: deleting it logs out, partial writes are
        // retried, and a host re-login is watched for
        file_required: true,
    },

    // Pin the codex home dir inside the container so we control exactly where
    // global instructions are read from — and so a stray CODEX_HOME from the
    // host doesn't accidentally redirect codex to a path we never mount.
    // Default container value is the same as codex's own ($HOME/.codex), but
    // declaring it explicitly lets `build_docker_command` set CODEX_HOME=...
    // for the agent and derive `user_globals_file` from the same source.
    home: {
        env_var: `CODEX_HOME`,
        dir: `/home/node/.codex`,
    },

    // Rollouts and the SQLite thread index, scoped to the workspace
    state: {
        volumes: [
            { label: `sessions`, target: `/home/node/.codex/sessions` },
            { label: `sqlite`, target: `/home/node/.codex/sqlite` },
        ],
    },

    container_paths: {
        // Mirror `${CODEX_HOME}/auth.json` from host into container so OAuth
        // sessions started with `codex auth login` flow through.
        creds: `/home/node/.codex/auth.json`,
        // Codex's global instructions path: `${CODEX_HOME}/AGENTS.md`.
        // Babysit bind-mounts host `~/.agents/AGENTS.md` here read-only so
        // codex picks up the user's cross-agent globals via its own discovery.
        // The babysit base prompt is delivered separately as
        // config.initial_prompt typed into the tmux pane on launch.
        user_globals_file: `/home/node/.codex/AGENTS.md`,
    },

    // Raw passthrough that turns off approvals: the session counts as YOLO for babysit threads.
    // `-c`/`--config` values compare without quotes or spaces (approval_policy="never").
    approval_bypass_flags: [
        [ `--dangerously-bypass-approvals-and-sandbox` ],
        [ `--yolo` ],
        [ `-a`, `never` ],
        [ `--ask-for-approval`, `never` ],
        [ `-c`, `approval_policy=never` ],
        [ `--config`, `approval_policy=never` ],
    ],

    flags: {
        // Codex's --yolo (alias for --dangerously-bypass-approvals-and-sandbox) skips
        // both approvals AND its built-in sandbox. We already wrap codex in our own
        // docker sandbox, so the internal one is redundant — and --full-auto would
        // leave the workspace-write sandbox active, blocking real edits in babysit
        // --yolo mode. Use the most permissive flag.
        skip_permissions: () => `--dangerously-bypass-approvals-and-sandbox`,
        // Non-yolo Babysit sessions should still ask for approvals, but Codex's
        // own bubblewrap sandbox cannot create user namespaces inside the
        // unprivileged Docker container. Use Codex's no-sandbox mode while
        // preserving its approval policy.
        bypass_sandbox: () => [ `--sandbox`, `danger-full-access` ],
        // Host --sandbox/--mudbox: Codex's own sandbox through a permission profile
        restricted: restricted_args,
        // Interactive resume — `codex resume <id>`. The non-interactive form
        // (`codex exec resume`) wouldn't be supervisable through tmux.
        resume: ( id ) => [ `resume`, id ],
        resume_latest: () => [ `resume`, `--last` ],
        // Interactive fork subcommand: a new thread seeded with the old one
        fork: ( id ) => [ `fork`, id ],
        model: ( m ) => [ `--model`, m ],
        // Codex reasoning effort lives behind the `model_reasoning_effort` config key
        // (the docs example "reasoning_effort" alone is silently ignored). Pass via -c.
        effort: ( e ) => [ `-c`, `model_reasoning_effort="${ e }"` ],
    },

    auth_check: {
        args: prompt => [ `exec`, `--ephemeral`, `--skip-git-repo-check`, `--color`, `never`, prompt ],

        // Host probe: no session record, read-only sandbox, no MCP servers
        host_args: prompt => [ `exec`, `--ephemeral`, `--skip-git-repo-check`, `--sandbox`, `read-only`, `--color`, `never`, `-c`, `mcp_servers={}`, prompt ],

        // Logged-out phrasings beyond the generic patterns. Also the pane
        // trigger for a running session.
        failure_pattern: /refresh token (?:was |has )?already (?:been )?used|could not be refreshed|(?:log|sign) in again|not logged in|\b401 Unauthorized\b/i,

        refresh_free,
    },

    // `-m` is --model, its value attached too (`-mgpt-6`)
    options: {
        model_short: `-m`,
        model_short_attached: true,
    },

    defaults: {
        // No model pin: Codex picks its newest default itself (or the
        // `model` in the user's config.toml), so a model that drops needs no
        // Babysit release. A pinned slug is versioned (`gpt-6-astra` is 6.0
        // forever) and goes stale silently. `--model`/`--effort` override.
        effort: `medium`,
    },

    // Codex prints a ready-to-paste exit hint like:
    // "To continue this session, run codex resume <uuid>". Capture that as
    // well as status-style "Session ID: ..." output; otherwise Babysit falls
    // back to `codex resume --last`, which is inherently less precise.
    session_id_pattern: /(?:codex\s+resume\s+|session(?:\s+id)?[:\s]+)([0-9a-f-]{36})/i,

    // The banner can scroll away and the shortcut footer collapses at narrow
    // widths. The empty-composer placeholder remains stable. Startup/update
    // dialogs keep that composer behind them and consume Enter themselves, so
    // reject every known startup blocker before typing.
    initial_prompt_ready: is_initial_prompt_ready,

    // Gates monitor input and defers the initial prompt while a dialog shows
    startup_dialog,

    // Pane knowledge: activity, owned dialogs, composer drafts, native controls
    screen: codex_screen,

    // `babysit reset`: new conversation in the same process
    reset_command: `/new`,
    initial_prompt_ready_timeout_ms: 15_000,

    /**
     * Keep Codex's newer SQLite-backed state under CODEX_HOME too. The
     * matching Docker volume is mounted in docker/run.js; the env var covers
     * Codex versions that would otherwise choose a temp sqlite home in some
     * sandbox modes. Host Codex keeps its own state paths: /home/node is
     * the container's home, not the user's.
     * @param {Object} [mode={}] - Launch mode
     * @returns {Object} Environment variables
     */
    extra_env: ( mode = {} ) => mode.host ? {} : {
        CODEX_SQLITE_HOME: `/home/node/.codex/sqlite`,
    },

    // Codex has no documented brew formula and no built-in self-update — the
    // canonical upgrade path per OpenAI's docs is `npm install -g @openai/codex@latest`.
    update: {
        npm_package: `@openai/codex`,
    },

}
