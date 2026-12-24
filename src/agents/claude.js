/**
 * Claude Code adapter
 * CLI docs: https://code.claude.com/docs/en/cli-reference
 */
import { homedir } from 'os'
import { join, resolve } from 'path'
import { claude_screen } from './screens/claude.js'
import { is_esc_footer, is_question_title } from './question.js'

// A probe with this much access left uses the token as is, so it cannot
// rotate a refresh token that a running session holds too
const REFRESH_MARGIN_MS = 10 * 60_000

const oauth_field = ( credential, key ) => {
    try {
        return Number( JSON.parse( credential )?.claudeAiOauth?.[ key ] ) || NaN
    } catch {
        return NaN
    }
}

// A relocated config dir holds other credentials than the ones Babysit stages
const uses_default_config_dir = ( env = process.env ) => !env.CLAUDE_CONFIG_DIR
    || resolve( env.CLAUDE_CONFIG_DIR.replace( /^~(?=$|\/)/, env.HOME || homedir() ) ) === join( env.HOME || homedir(), `.claude` )
const INITIAL_PROMPT_BLOCKERS = [
    /Choose the text style/i,
    /Select (?:a )?login method/i,
    /Press Enter to continue/i,
    /Update available/i,
    /Bypass Permissions mode/i,
    /Do you trust the files in this folder/i,
    // 2.1.330+ folder trust (default "No, exit": never answer it with Enter)
    /Quick safety check/i,
    /Yes, I trust this folder/i,
    // An ANTHROPIC_API_KEY in the env asks once; the answer persists
    /Detected a custom API key/i,
    /Do you want to use this API key/i,
]

// Claude Code <=2.1.28x shows "? for shortcuts" under an idle composer; 2.1.287+
// replaced it with the permission-mode footer "⏵⏵ auto mode on (shift+tab to cycle)".
const COMPOSER_FOOTERS = [ /\?\s+for shortcuts/i, /shift\+tab to cycle/i ]

// A resumed long conversation scrolls the `Claude Code v…` banner off the pane
// (verified on 2.1.322: --continue leaves only the composer and its footer), so a
// composer at the bottom counts on its own: the input line, a rule, the footer.
// A dialog's `❯ 1. Yes` option is not an input line.
const has_bottom_composer = output => {

    const tail = output.split( `\n` ).filter( line => line.trim() ).slice( -8 )
    // The live input line is the last one: history above it shows past `❯ prompt` lines too
    const input = tail.findLastIndex( line => /^\s*❯(?!\s*\d+\.)/.test( line ) )

    return input !== -1
        && /^\s*[─╌-]{10,}/.test( tail[ input + 1 ] || `` )
        && COMPOSER_FOOTERS.some( pattern => tail.slice( input + 1 ).some( line => pattern.test( line ) ) )

}

// Startup dialogs that own the pane before the composer exists. Trust and
// bypass default to "No, exit": any Enter Babysit sends there ends Claude.
const STARTUP_DIALOGS = [
    [ `trust`, [ /Quick safety check/i, /Yes, I trust this folder/i, /Do you trust the files in this folder/i ] ],
    [ `api_key`, [ /Detected a custom API key/i, /Do you want to use this API key/i ] ],
    [ `onboarding`, [ /Choose the text style/i, /Select (?:a )?login method/i, /Press Enter to continue/i, /Bypass Permissions mode/i ] ],
]

// The theme picker's preview makes it the tallest; the composer check keeps history out
const STARTUP_DIALOG_LINES = 40

/**
 * Name the startup dialog holding the pane bottom. Only the bottom counts:
 * the same words in transcript history above a live composer never match.
 * @param {string} screen - ANSI-free pane capture
 * @returns {'trust'|'api_key'|'onboarding'|null} Dialog kind
 */
export const startup_dialog = screen => {

    if( has_bottom_composer( screen ) ) return null

    const tail = screen.split( `\n` ).filter( line => line.trim() ).slice( -STARTUP_DIALOG_LINES ).join( `\n` )
    const [ kind ] = STARTUP_DIALOGS.find( ( [ , patterns ] ) => patterns.some( pattern => pattern.test( tail ) ) ) || []

    return kind || null

}

/**
 * The folder Claude's trust dialog asks about ("Accessing workspace: <path>"),
 * or null. Claude hard-wraps a long path, so its lines join without spaces;
 * a path with spaces may then misread, which only ever means "no match".
 * @param {string} screen - ANSI-free pane capture
 * @returns {string|null} Path as shown
 */
export const trust_dialog_path = screen => {

    if( startup_dialog( screen ) !== `trust` ) return null

    // The path sits between the "Accessing workspace:" label and the question
    const lines = screen.split( `\n` )
    const label = lines.findLastIndex( line => /^\s*Accessing workspace:\s*$/.test( line ) )
    if( label === -1 ) return null
    const question = lines.findIndex( ( line, index ) => index > label && /Quick safety check|Do you trust the files/i.test( line ) )
    if( question === -1 ) return null

    const path = lines.slice( label + 1, question ).map( line => line.trim() ).join( `` )
    return path.startsWith( `/` ) ? path : null

}

const is_initial_prompt_ready = output => {

    const has_composer = COMPOSER_FOOTERS.some( pattern => pattern.test( output ) )
        && ( /Claude Code v\d/i.test( output ) || has_bottom_composer( output ) )
    const has_startup_blocker = INITIAL_PROMPT_BLOCKERS.some( pattern => pattern.test( output ) )

    return has_composer && !has_startup_blocker

}

// YOLO answers any Claude prompt that still stops a --dangerously-skip-permissions
// session (bypass-immune rm checks, unchecked shell -c scripts, folder trust, …)
// by accepting its default, when that default is a plain yes. Matched by shape,
// not wording, so new prompt variants need no code change:
//
//    <question ending in ?>
//    ❯ 1. Yes                 ← cursor already on an approving answer
//      2. No
//    Esc to cancel · …        ← last line: the dialog owns the pane bottom
//                               (2.1.341+: `tab to amend · … · esc to cancel`)
//
// Never answered for the user: model swaps (fallback/usage-limit offers),
// billing, and prompts raised by a person's own deny rule.
//
// tests/e2e/claude-dangerous-dialog.js reports when this layout drifts.
export const YOLO_DIALOG = {
    footer: is_esc_footer,
    option: /^\s*(❯\s*)?(\d+)\.\s+(\S.*?)\s*$/,
    question: /\?\s*$/,
    approve: /^(?:Yes|Continue|Accept|Allow|Approve|Proceed|Confirm|OK|Trust)\b/i,
    veto: /\b(?:models?|fallback|opus|sonnet|haiku|fable|downgrade|api key|billing|credits?|extra usage|purchase|upgrade|subscribe|pay)\b/i,
    denied: /A permission rule denies/,
    rule: /^\s*─{4,}\s*$/,
    free_text: /^type something\b/i,
    max_notices: 2,
}

/**
 * Find a live Claude dialog YOLO may accept: its default answer is a plain yes.
 * Only the pane's bottom counts: the same words in transcript history, or a
 * cursor a person moved elsewhere, never match.
 * @param {string} screen - ANSI-free pane capture
 * @returns {{ title: string, question: string, answer: string, key: string } | null} Dialog details; `key` tells two dialogs apart
 */
export const find_yolo_dialog = screen => {

    const lines = screen.split( `\n` ).filter( line => line.trim() ).slice( -40 )
    if( !YOLO_DIALOG.footer( lines.at( -1 ) ) ) return null

    // Claude may slot status notices between options and footer (2.1.309:
    // a right-aligned `+1 file edited before this session (show)`). Allow a
    // couple, never more: the bottom anchor is what keeps history out.
    let bottom = lines.length - 1
    const lowest = bottom - YOLO_DIALOG.max_notices
    while( bottom > lowest && !YOLO_DIALOG.option.test( lines[ bottom - 1 ] || `` ) ) bottom--
    const notices = lines.slice( bottom, -1 )

    // Options stack up from there; the question sits directly on them
    let top = bottom
    while( top > 0 && YOLO_DIALOG.option.test( lines[ top - 1 ] ) ) top--
    const options = lines.slice( top, bottom ).map( line => line.match( YOLO_DIALOG.option ) )
    const question = lines[ top - 1 ]?.trim() || ``
    if( options.length < 2 || !YOLO_DIALOG.question.test( question ) ) return null
    if( options.some( ( option, index ) => Number( option[ 2 ] ) !== index + 1 ) ) return null

    // The default must already approve, and nothing may hand over a model or money
    const selected = options.filter( option => option[ 1 ] )
    const answer = selected[ 0 ]?.[ 3 ] || ``
    if( selected.length !== 1 || !YOLO_DIALOG.approve.test( answer ) ) return null
    if( [ question, ...options.map( option => option[ 3 ] ), ...notices ].some( text => YOLO_DIALOG.veto.test( text ) ) ) return null

    // A person's deny rule matched: never approve on their behalf
    const opened = lines.findLastIndex( ( line, index ) => index < top && YOLO_DIALOG.rule.test( line ) )
    const body = lines.slice( opened + 1, top - 1 )
    if( body.some( line => YOLO_DIALOG.denied.test( line ) ) ) return null

    // An AskUserQuestion (titled by its tab bar or header, or offering free text) is the person's
    // to answer, whatever its options say: its footer reads like a permission dialog's since 2.1.346
    if( is_question_title( body[ 0 ] ) || options.some( option => YOLO_DIALOG.free_text.test( option[ 3 ] ) ) ) return null

    // The whole dialog, minus what ticks while it waits: the countdown and the title's
    // `1 of 2`. Without its top border on screen, count from the command box: rows
    // above that belong to the transcript and tick too
    const box = lines.findIndex( line => /^\s*╌{4,}/.test( line ) )
    const shown = opened >= 0 ? body : lines.slice( box >= 0 && box < top ? box : top - 1, top - 1 )
    const key = [ ...shown, question, ...options.map( option => option[ 0 ] ) ]
        .map( ( line, index ) => index ? line.replace( /(this request in) \d+:\d{2}/, `$1` ) : line.replace( /\d+ of \d+\s*$/, `` ) )
        .join( `\n` )
    return { title: body[ 0 ]?.trim() || ``, question, answer, key }

}

export const claude = {

    name: `claude`,
    bin: `claude`,

    // Named subscriptions (`babysit auth accounts`, `--account`, limit-hit switching)
    accounts: true,

    // CLAUDE_CODE_OAUTH_TOKEN is the one-year `claude setup-token` login. It
    // outranks the /login file and never rotates, so sessions cannot race
    // each other for a one-use refresh token. It only makes model requests.
    // It is the only subscription login staged into containers (account env
    // file, hot swap); the host /login below is read for host probes and for
    // legacy sessions that captured it, never staged anew.
    credentials: {
        stage_host_login: false,
        // Launch gate (no model call): a configured route or a staged
        // setup-token. Setup-token expiry is estimated at import, may be absent.
        gate: ( { route, account, now = Date.now() } ) => {
            if( route ) return `usable`
            if( !account ) return `missing`
            const expires_at = Date.parse( account.expires_at )
            if( !Number.isFinite( expires_at ) ) return `unknown`
            return expires_at > now ? `usable` : `missing`
        },
        sources: {
            darwin: [ { keychain: `Claude Code-credentials` }, { file: `~/.claude/.credentials.json` } ],
            linux: [ { file: `~/.claude/.credentials.json` } ],
        },
        env_key: `CLAUDE_CODE_OAUTH_TOKEN`,
    },

    // CLAUDE_CONFIG_DIR controls where claude reads its config / credentials /
    // sessions from. We already mount our host-derived state under
    // /home/node/.claude inside the container, so pin the env var to that
    // path — this also prevents a stray host CLAUDE_CONFIG_DIR from leaking
    // through and redirecting claude to an unmounted location.
    home: {
        env_var: `CLAUDE_CONFIG_DIR`,
        dir: `/home/node/.claude`,
    },

    // Native state that outlives a container (resume, fork, recovery). A
    // `name` volume is shared by every workspace, a `label` one is scoped to
    // the workspace. The first volume also holds Babysit's durable receipts.
    state: {
        volumes: [
            { name: `babysit-claude-projects`, target: `/home/node/.claude/projects` },
            { name: `babysit-claude-plans`, target: `/home/node/.claude/plans` },
            { name: `babysit-claude-todos`, target: `/home/node/.claude/todos` },
        ],
    },

    container_paths: {
        creds: `/home/node/.claude/.credentials.json`,
        config: `/home/node/.claude/settings.json`,
        // Claude reads ~/.claude/CLAUDE.md as global context. Babysit
        // bind-mounts host `~/.agents/AGENTS.md` here so claude picks up
        // the user's cross-agent globals via its own discovery. Babysit's
        // base prompt is delivered separately as config.initial_prompt typed
        // into the tmux pane on launch.
        user_globals_file: `/home/node/.claude/CLAUDE.md`,
    },

    // Raw passthrough that turns off approvals: the session counts as YOLO for babysit threads
    approval_bypass_flags: [
        [ `--dangerously-skip-permissions` ],
        [ `--permission-mode`, `bypassPermissions` ],
    ],

    flags: {
        skip_permissions: () => `--dangerously-skip-permissions`,
        resume: ( id ) => [ `--resume`, id ],
        resume_latest: () => [ `--continue` ],
        // Branch a copy of the conversation under a new session id (babysit fork)
        fork: ( id ) => [ `--resume`, id, `--fork-session` ],
        model: ( m ) => [ `--model`, m ],
        effort: ( e ) => [ `--effort`, e ],
    },

    // A subscription limit stopped the session. Rendered by 2.1.304 against a
    // fake 429 (tests/fixtures/claude/usage-limit-*.txt): `You've hit your
    // ${ session | weekly | Opus | Sonnet | Fable } limit · resets 3pm`, the
    // bare `You've hit your limit · resets 3pm` when the claim is anything
    // else (overage, none), and the auto-wait status, which Claude prefixes
    // with `●` or `⚠`: `● Usage limit reached · continuing automatically …`.
    // A model limit (Opus) opens a picker whose height pushes that line out of
    // the scanned tail, so its `Stop and wait for limit to reset` row counts too.
    // Older builds: `5-hour limit reached ∙ resets 3pm` / `Claude usage limit reached`.
    // Spend caps (monthly, usage credits) are not account quotas: excluded.
    limit_pattern: /You[’']ve hit your (?:session|weekly|Opus|Sonnet|Fable) limit\b|You[’']ve hit your limit · resets\b|\b(?:5-hour|weekly|Opus) limit reached\b|Claude (?:AI )?usage limit reached\b|^[\s●⚠]*Usage limit reached(?: again)?\b|^[\s❯]*\d\. Stop and wait for limit to reset\b/m,

    auth_check: {
        args: prompt => [ `-p`, prompt, `--no-session-persistence` ],

        // Host probe: the user's own CLI with every customization (CLAUDE.md,
        // hooks, plugins, MCP) and every tool off. `--tools ""` stays last:
        // it is variadic.
        host_args: ( prompt, { env } = {} ) => uses_default_config_dir( env )
            ? [ `-p`, prompt, `--no-session-persistence`, `--safe-mode`, `--strict-mcp-config`, `--tools`, `` ]
            : null,

        // Logged-out phrasings the generic patterns miss, captured from real
        // runs. Also the pane trigger for a running session.
        failure_pattern: /Please run \/login|Failed to authenticate|authentication_error|OAuth (?:session|token) (?:has )?(?:expired|been revoked)/i,

        refresh_free: ( credential, now = Date.now() ) => oauth_field( credential, `expiresAt` ) - now > REFRESH_MARGIN_MS,

        // Past this the login is gone, no network needed to know it
        refresh_expires_at: credential => oauth_field( credential, `refreshTokenExpiresAt` ),
    },

    // Passthrough option rules Babysit reads before the args reach the CLI
    options: {
        // Claude's Commander parser consumes required operands even when they
        // look like options, so `--name --model` names a session `--model`.
        // Optional-value flags are intentionally absent: they consume nothing.
        // Claude has no `-m` short form for --model.
        value_options: new Set( [
            `--add-dir`, `--agent`, `--agents`, `--allowedTools`, `--allowed-tools`,
            `--append-system-prompt`, `--append-system-prompt-file`, `--autocompact`,
            `--betas`, `--debug-file`, `--disallowedTools`, `--disallowed-tools`,
            `--effort`, `--environment`, `--fallback-model`, `--file`, `--input-format`,
            `--json-schema`, `--max-budget-usd`, `--mcp-config`, `-n`, `--name`, `--output-format`,
            `--permission-mode`, `--permission-prompts`, `--plugin-dir`, `--plugin-url`,
            `--remote-control-session-name-prefix`, `--session-id`, `--setting-sources`,
            `--settings`, `--system-prompt`, `--system-prompt-file`,
            `--system-prompt-snapshot`, `--tools`,
        ] ),
        // Recovery saves the default effort as a replayable `--effort` flag
        replay_effort: true,
    },

    defaults: {
        // `opus` is the latest Opus whatever the login: setup-token sessions cannot
        // read the subscription profile, so Claude's own `default` falls back to
        // Sonnet there. `best` (Fable) has its own much smaller weekly cap and, at
        // medium effort, benchmarks below Opus 5.5 at twice the cost; keep it opt-in.
        // Start with balanced reasoning; deeper effort remains an explicit opt-in.
        model: `opus`,
        effort: `medium`,
    },

    // Pattern to capture the session ID from claude's output. The TUI can show
    // either a status-style "Session ID: ..." line or a ready-to-paste
    // `claude --resume ...` command when it exits.
    session_id_pattern: /(?:claude\s+(?:--resume|-r)\s+|session(?:\s+id)?[:\s]+)([0-9a-f-]{36})/i,

    // Claude prints its version on the splash before its composer exists.
    // First-run/theme/trust screens reuse the splash and consume Enter too.
    // The shortcuts footer appears only with the interactive composer.
    initial_prompt_ready: is_initial_prompt_ready,

    // Trust, API-key and first-run screens: Babysit keeps its input off them
    startup_dialog,
    trust_dialog_path,

    // `babysit reset`: new conversation in the same process
    reset_command: `/clear`,

    // Pane knowledge: activity, owned dialogs, composer drafts, native controls
    screen: claude_screen,

    // YOLO monitors answer this bypass-immune prompt with Enter on "Yes".
    yolo_dialog: find_yolo_dialog,

    /**
     * Get extra environment variables for this agent
     * @returns {Object} Environment variables
     */
    extra_env: () => ( {
        DISABLE_AUTOUPDATER: `1`,
    } ),

    // Per-agent update strategies for the host-installed CLI. Tried in order:
    // built-in self-update → npm global install → brew. The runner detects the
    // install method from the binary's resolved path before invoking the
    // package-manager strategies, so an npm-installed agent never accidentally
    // triggers brew (and vice versa).
    update: {
        self_update: { cmd: `claude`, args: [ `update` ] },
        npm_package: `@anthropic-ai/claude-code`,
        // claude on Homebrew is a cask, not a formula — `brew upgrade --cask`
        // is the right invocation. `brew_cask: true` flips the args shape.
        brew_package: `claude-code`,
        brew_cask: true,
    },

}
