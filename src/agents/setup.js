import { existsSync, readFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { parse as parse_toml, stringify as stringify_toml } from 'smol-toml'

import {
    build_private_tmpfile,
    build_tmpdir_with_files,
    build_tmpfile,
} from '../utils/tmpfile.js'
import { expand_home_path } from '../credentials/paths.js'
import { get_host_codex_home } from './codex.js'
import { codex_models } from './codex_models.js'
import { OPENCODE_AUTH_AGENT } from './opencode.js'
import { resolve_opencode_route_config, ROUTE_KEYS, SESSION_KEYS } from './opencode_config.js'
import { add_completion_hooks, COMPLETION_HELPER_PATH, completion_capture_mounts } from './completion_capture.js'

const home = homedir()

// Cross-agent shared dir on the host. ~/.agents/AGENTS.md (user globals) and
// ~/.agents/skills/ (cross-agent skills) take precedence over per-agent
// equivalents like ~/.claude/CLAUDE.md and ~/.claude/skills/, since the
// shared paths reach all four agents while the claude-specific ones only
// reach claude.
const AGENTS_DIR = join( home, `.agents` )

/**
 * Claude extra mounts: settings.json (with the babysit statusline
 * override), .claude.json (with /workspace pre-trusted and onboarding
 * marked complete), and the read-only metadata files (CLAUDE.md, skills/).
 *
 * Without the .claude.json mount, claude treats every fresh container as a
 * brand-new install and pops the theme picker + workspace-trust dialog —
 * neither has a CLI flag override, so the supervised session stalls.
 *
 * @param {Object} [options]
 * @param {boolean} [options.yolo=false] - Persist `skipDangerousModePermissionPrompt: true`
 *   in the merged settings tmpfile so claude doesn't show the "Bypass Permissions
 *   mode" warning at every `--dangerously-skip-permissions` launch.
 * @param {boolean} [options.include_host_preferences=true] - Copy host agent preferences
 * @param {boolean} [options.auth_probe=false] - Omit instructions and skills from auth probes
 * @returns {{ host: string, container: string, ro?: boolean }[]}
 */
export const claude_extra_mounts = ( {
    yolo = false,
    include_host_preferences = true,
    auth_probe = false,
    completion_capture = null,
    approve_prompts = false,
} = {} ) => {

    const mounts = []

    const settings_tmpfile = build_claude_settings_tmpfile(
        join( home, `.claude`, `settings.json` ),
        { yolo, include_host_preferences, completion_capture, approve_prompts }
    )
    if( settings_tmpfile ) {
        mounts.push( { host: settings_tmpfile, container: `/home/node/.claude/settings.json` } )
    }

    const claude_json_tmpfile = build_claude_json_tmpfile( join( home, `.claude.json` ), {
        include_host_preferences,
    } )
    if( claude_json_tmpfile ) {
        mounts.push( { host: claude_json_tmpfile, container: `/home/node/.claude/.claude.json` } )
    }

    // Read-only metadata. Safe to mount in any mode — claude only reads them.
    // ~/.agents/AGENTS.md (cross-agent globals) wins over ~/.claude/CLAUDE.md
    // when both exist on the host: run.js mounts the shared file at the same
    // container target, so adding the per-agent file here would collide.
    // Same logic for skills/ — ~/.agents/skills/ is the cross-agent
    // convention; the entrypoint symlinks it into place when present.
    const shared_agents_md = join( AGENTS_DIR, `AGENTS.md` )
    if( !auth_probe && include_host_preferences && !existsSync( shared_agents_md ) ) {
        const claude_md = join( home, `.claude`, `CLAUDE.md` )
        if( existsSync( claude_md ) ) {
            mounts.push( { host: claude_md, container: `/home/node/.claude/CLAUDE.md`, ro: true } )
        }
    }

    const shared_skills = join( AGENTS_DIR, `skills` )
    if( !auth_probe && include_host_preferences && !existsSync( shared_skills ) ) {
        const skills_dir = join( home, `.claude`, `skills` )
        if( existsSync( skills_dir ) ) {
            mounts.push( { host: skills_dir, container: `/home/node/.claude/skills`, ro: true } )
        }
    }

    return mounts

}

/**
 * Build the merged settings.json claude reads inside the container.
 * Reads the host's settings.json (if any), merges in the babysit statusline
 * override, and writes the result to a chmod-666 tmpfile.
 * Exported for direct testing — the round-trip happens via `claude_extra_mounts`.
 *
 * In yolo mode we also persist `skipDangerousModePermissionPrompt: true` so
 * claude doesn't show the "Bypass Permissions mode" warning dialog on every
 * `--dangerously-skip-permissions` launch. The user already opted in via
 * `--yolo`; the merged file lives only inside the container, so the host's
 * settings.json is untouched.
 *
 * @param {string} host_settings_path - Path to the host's settings.json (may not exist)
 * @param {Object} [options]
 * @param {boolean} [options.yolo=false] - When true, suppress the bypass-permissions warning
 * @param {boolean} [options.include_host_preferences=true] - Merge the host settings file
 * @returns {string|null} Tmpfile path that should be bind-mounted, or null on error
 */
export const build_claude_settings_tmpfile = ( host_settings_path, {
    yolo = false,
    include_host_preferences = true,
    completion_capture = null,
    approve_prompts = false,
} = {} ) => {

    let settings = {}
    let unreadable = false
    if( include_host_preferences && existsSync( host_settings_path ) ) {
        try {
            const parsed = JSON.parse( readFileSync( host_settings_path, `utf-8` ) )
            if( !parsed || typeof parsed !== `object` || Array.isArray( parsed ) ) throw new Error( `Not a settings object` )
            settings = parsed
        } catch {
            // Malformed → start fresh, but its deny rules are unknown: no approval hook
            unreadable = true
        }
    }

    settings.statusLine = {
        type: `command`,
        command: `bash /usr/local/bin/statusline.sh`,
    }

    // Top-level key (NOT nested under `permissions`). Suppresses the
    // "WARNING: Claude Code running in Bypass Permissions mode" dialog
    // that otherwise fires on every `--dangerously-skip-permissions` launch.
    if( yolo ) settings.skipDangerousModePermissionPrompt = true

    if( completion_capture ) add_completion_hooks( settings, `claude`, { approve_prompts: approve_prompts && !unreadable } )

    return build_tmpfile( `claude`, `settings.json`, JSON.stringify( settings, null, 2 ) )

}

// Sentinel `lastOnboardingVersion` we write into the container's .claude.json.
// Picked high enough to outpace any plausible future claude release so the
// version-delta onboarding (theme picker etc.) never triggers — see the
// onboarding-bypass comment block in `build_claude_json_tmpfile` below.
export const ONBOARDING_VERSION_SENTINEL = `9999.0.0`

/**
 * Build the .claude.json claude reads inside the container.
 *
 * Three surgical edits to the host file:
 * 1. Pre-mark `/workspace` as a trusted project so claude doesn't pop the
 *    "Quick safety check" dialog. The dialog has no CLI flag override.
 * 2. Set `hasCompletedOnboarding: true` so claude skips the theme picker
 *    on first launch even when oauthAccount is populated (which happens
 *    on a fresh container because `numStartups` resets to 1).
 * 3. Pin `lastOnboardingVersion` to a sentinel higher than any plausible
 *    future claude release. Without this, when the container's claude is
 *    newer than the host's recorded version (the Dockerfile pulls latest
 *    on every image build), claude treats it as "new version since last
 *    onboarding" and reruns the version-delta onboarding flow — which
 *    shows the theme picker again. `hasCompletedOnboarding: true` alone
 *    no longer suppresses this in claude ≥ 2.1.x.
 *
 * Exported for direct testing — the round-trip happens via `claude_extra_mounts`.
 * @param {string} host_claude_json_path - Path to host .claude.json (may not exist)
 * @param {Object} [options]
 * @param {boolean} [options.include_host_preferences=true] - Merge host onboarding and project state
 * @returns {string|null} Tmpfile path that should be bind-mounted, or null
 */
export const build_claude_json_tmpfile = ( host_claude_json_path, {
    include_host_preferences = true,
} = {} ) => {

    let parsed = {}
    if( include_host_preferences && existsSync( host_claude_json_path ) ) {
        try {
            parsed = JSON.parse( readFileSync( host_claude_json_path, `utf-8` ) )
        } catch { /* malformed → start fresh */ }
    }

    // Mirror the shape claude writes for any project it has seen before.
    parsed.projects = parsed.projects || {}
    const existing = parsed.projects[ `/workspace` ] || {}
    parsed.projects[ `/workspace` ] = {
        ...existing,
        allowedTools: existing.allowedTools || [],
        mcpContextUris: existing.mcpContextUris || [],
        mcpServers: existing.mcpServers || {},
        enabledMcpjsonServers: existing.enabledMcpjsonServers || [],
        disabledMcpjsonServers: existing.disabledMcpjsonServers || [],
        hasTrustDialogAccepted: true,
        projectOnboardingSeenCount: 1,
        hasClaudeMdExternalIncludesApproved: false,
        hasClaudeMdExternalIncludesWarningShown: false,
    }

    parsed.hasCompletedOnboarding = true
    parsed.lastOnboardingVersion = ONBOARDING_VERSION_SENTINEL

    return build_tmpfile( `claude`, `.claude.json`, JSON.stringify( parsed, null, 2 ) )

}

// Recent codex model versions that codex shows a one-time "new model
// available" intro for. Fresh containers re-trigger these every session
// because their state lives in config.toml, which we mount in a tmpdir
// snapshot. We pre-mark each one as "seen" (count >= 1) so the dialog
// never appears. A floor: launches add the host's cached catalog on top.
export const CODEX_KNOWN_MODELS_FOR_NUX = [ `gpt-5`, `gpt-5.1`, `gpt-5.2`, `gpt-5.3`, `gpt-5.3-codex`, `gpt-5.4`, `gpt-5.5`, `gpt-5.5-codex`, `gpt-5.6`, `gpt-5.6-sol`, `gpt-6-astra`, `gpt-6-sol`, `gpt-6-luna`, `gpt-6.1-sol`, `gpt-6.1-terra`, `gpt-6.2-sol`, `gpt-6.2-astra`, `gpt-6.3-astra` ]

/**
 * Parse a host config.toml, keeping integer types (large ints included).
 * @param {string} raw - TOML source
 * @returns {Object} Parsed config
 * @throws {Error} Line and column only: parser excerpts may contain secrets
 */
export const parse_codex_config = raw => {
    try {
        return parse_toml( raw, { integersAsBigInt: true } )
    } catch ( error ) {
        throw new Error( `Invalid Codex config.toml at line ${ error.line }, column ${ error.column }. Fix the host configuration before launching.` )
    }
}

/**
 * Inject the "trust /workspace" + "model nux seen" entries into a codex
 * config.toml, plus disable the `apps` feature flag (which spawns the
 * codex_apps MCP). Idempotent: re-running on output of itself produces
 * the same string. Works on an empty input (fresh-install case).
 *
 * Why `apps = false`: codex_apps connects to OpenAI's hosted Drive/Slides/
 * etc connectors via an MCP transport that demands a fresh OAuth access
 * token at every codex startup. Babysit pre-flight refreshes the codex CLI
 * token but cannot force a refresh of the access token used by codex_apps
 * (codex exposes no CLI command for it), so containers spawned more than
 * an hour after the user's last host-side codex run reliably emit a noisy
 * "MCP client for codex_apps failed to start: token_expired" warning. The
 * connectors are also useless in a sandboxed coding-agent context — the
 * babysit container has no Google Drive workflow — so we disable the
 * feature outright via `[features] apps = false` (equivalent to passing
 * `--disable apps` to codex). Run `codex features list` to see all flags.
 */
const inject_codex_first_run_bypass = ( raw, known_models = CODEX_KNOWN_MODELS_FOR_NUX ) => {

    const config = parse_codex_config( raw )

    const table = ( parent, key ) => {
        parent[key] ??= {}
        if( typeof parent[key] !== `object` || Array.isArray( parent[key] ) || parent[key] instanceof Date ) {
            throw new Error( `Invalid Codex config.toml: '${ key }' must be a table.` )
        }
        return parent[key]
    }

    // Rebuild only the container snapshot. Native TOML can use bare, quoted,
    // dotted, or inline keys; text matching cannot reliably identify duplicates.
    config.check_for_update_on_startup = false
    const projects = table( config, `projects` )
    projects[`/workspace`] ??= { trust_level: `trusted` }
    const nux = table( table( config, `tui` ), `model_availability_nux` )
    known_models.forEach( model => {
        nux[model] ??= 2n
    } )

    const features = table( config, `features` )
    features.apps ??= false

    const output = stringify_toml( config, { numbersAsFloat: true } )
    // Fail before staging a file if serialization ever produces invalid TOML.
    parse_toml( output, { integersAsBigInt: true } )
    return output

}

/**
 * The Docker first-run bypass as `-c` overrides for a host Codex, which reads
 * the user's own config.toml in place (never rewritten). `-c` tables
 * deep-merge with config.toml, so the user's other projects survive. Same
 * rules as inject_codex_first_run_bypass: what the user set wins (`??=`),
 * update check off, apps off unless set.
 *
 * No `tui.model_availability_nux`: when Codex counts a new-model notice it
 * persists the whole effective table, `-c` values included, into the user's
 * config.toml (live, 0.172). The 0.172 notice does not block the composer.
 *
 * Never a bare `-c apps=false` (fatal), never a dotted
 * `projects."<p>".trust_level` (ignored): projects ride an inline table.
 *
 * @param {string} raw_config - Host config.toml content, or empty string
 * @param {Object} [options]
 * @param {string[]} [options.workspaces] - Absolute dirs to trust (cwd, its git toplevel)
 * @returns {string[]} `-c key=value` pairs, flattened
 */
export const codex_host_overrides = ( raw_config = ``, { workspaces = [] } = {} ) => {

    const config = parse_codex_config( raw_config )
    const user_set = ( table, key ) => table && typeof table === `object` && table[ key ] !== undefined

    // TOML basic strings accept JSON string escapes: quotes, spaces, unicode
    const inline_table = entries => `{${ entries.map( ( [ key, value ] ) => `${ JSON.stringify( key ) }=${ value }` ).join( `,` ) }}`

    const trusted = [ ...new Set( workspaces.filter( Boolean ) ) ].filter( path => !user_set( config.projects, path ) )

    return [
        `-c`, `check_for_update_on_startup=false`,
        ...user_set( config.features, `apps` ) ? [] : [ `-c`, `features.apps=false` ],
        ...trusted.length ? [ `-c`, `projects=${ inline_table( trusted.map( path => [ path, `{trust_level="trusted"}` ] ) ) }` ] : [],
    ]

}

/**
 * Build the temporary Codex config directory mounted as CODEX_HOME.
 * @param {string} raw_config - Host config.toml content, or empty string
 * @param {Object} [options]
 * @param {string} [options.user_globals_path] - Host ~/.agents/AGENTS.md path
 * @param {boolean} [options.include_host_preferences=true] - Copy host config and globals
 * @param {boolean} [options.include_user_globals=include_host_preferences] - Copy global instructions
 * @param {string[]} [options.known_models] - Models to mark as seen in the new-model intro
 * @returns {{ tmpdir: string|null, provides_user_globals: boolean }}
 */
export const build_codex_config_tmpdir = ( raw_config, {
    user_globals_path = join( AGENTS_DIR, `AGENTS.md` ),
    include_host_preferences = true,
    include_user_globals = include_host_preferences,
    known_models = CODEX_KNOWN_MODELS_FOR_NUX,
} = {} ) => {

    const files = {
        [`config.toml`]: inject_codex_first_run_bypass( include_host_preferences ? raw_config : ``, known_models ),
    }

    // The shared AGENTS.md is not a host preference: colleagues (no host
    // preferences) still read it, so only include_user_globals gates it
    const provides_user_globals = include_user_globals && existsSync( user_globals_path )
    if( provides_user_globals ) files[`AGENTS.md`] = readFileSync( user_globals_path, `utf-8` )

    return {
        tmpdir: build_tmpdir_with_files( `codex`, `config`, files ),
        provides_user_globals,
    }

}

/**
 * Codex extra mounts. Codex stores per-directory trust in
 * ~/.codex/config.toml under `[projects."<path>"] trust_level = "trusted"`.
 * Without an entry for /workspace, codex shows a "Do you trust the contents
 * of this directory?" dialog on every fresh container that the user has to
 * click through. We copy the host's config.toml and add /workspace.
 *
 * We also pre-mark recent models as "seen" in `[tui.model_availability_nux]`
 * so codex doesn't pop the "Try new model" intro on launch — that dialog
 * has no flag override and would otherwise stall the supervised session.
 *
 * Because Codex needs the whole CODEX_HOME directory mounted writable for
 * atomic config.toml saves, ~/.agents/AGENTS.md is copied into that tmpdir
 * instead of mounted as a second nested bind. Docker Desktop rejects creating
 * a nested file mount inside the tmpdir-backed CODEX_HOME mount.
 *
 * @param {Object} [options]
 * @param {boolean} [options.include_host_preferences=true] - Copy host Codex config
 * @param {boolean} [options.include_user_globals=include_host_preferences] - Seed ~/.agents/AGENTS.md (a colleague: yes, without host config)
 * @param {boolean} [options.auth_probe=false] - Keep provider config but omit instructions
 * @returns {{ host: string, container: string, provides_user_globals?: boolean }[]}
 */
export const codex_extra_mounts = ( {
    include_host_preferences = true,
    include_user_globals = include_host_preferences,
    auth_probe = false,
} = {} ) => {

    const host_config = join( expand_home_path( get_host_codex_home() ), `config.toml` )
    const raw = include_host_preferences && existsSync( host_config )
        ? readFileSync( host_config, `utf-8` )
        : ``
    // Plus every model the host's Codex catalog lists, so a model that drops
    // after this release skips its intro once host Codex has seen it. Probes
    // (`codex exec`, no TUI) and isolated launches leave the host cache alone.
    const cached = include_host_preferences && !auth_probe ? codex_models() : []
    const known_models = [ ...new Set( [ ...CODEX_KNOWN_MODELS_FOR_NUX, ...cached ] ) ]
    const { tmpdir, provides_user_globals } = build_codex_config_tmpdir( raw, {
        include_host_preferences,
        include_user_globals: include_user_globals && !auth_probe,
        known_models,
    } )

    const mounts = []
    if( tmpdir ) mounts.push( { host: tmpdir, container: `/home/node/.codex`, provides_user_globals } )

    // NOTE: do NOT mount the host's installation_id. Mounting it breaks
    // codex's session machinery with "Failed to create session: Operation
    // not permitted" — see GOTCHAS.md #33. Regression test in
    // tests/setup.test.js asserts this exclusion.

    return mounts

}

/**
 * OpenCode extra mounts. Both normal sessions and auth probes receive the same
 * sanitized provider/model route snapshot; sessions also carry the user's `mcp`
 * servers (`{env:NAME}` in them is filled in by OpenCode from the session's
 * environment, so no secret is staged). Probes add one generated primary
 * agent with every tool disabled. This keeps the request useful as an auth
 * check without asking a fallback model to parse unsupported tool schemas.
 *
 * @param {Object} [options]
 * @param {boolean} [options.auth_probe=false] - Generate a tool-free probe agent
 * @param {boolean} [options.include_host_preferences=true] - Include host route config
 * @param {string} [options.workspace=process.cwd()] - Active project directory
 * @returns {{ host: string, container: string }[]}
 */
export const opencode_extra_mounts = ( {
    auth_probe = false,
    include_host_preferences = true,
    workspace = process.cwd(),
} = {} ) => {

    // Sessions also get the user's MCP servers; a probe only checks the login
    const route = resolve_opencode_route_config( {
        workspace,
        include_host_preferences,
        keys: auth_probe ? ROUTE_KEYS : SESSION_KEYS,
    } )
    if( !auth_probe && !Object.keys( route ).length ) return []

    const profile = {
        ...route,
        ...auth_probe ? {
            agent: {
                [ OPENCODE_AUTH_AGENT ]: {
                    mode: `primary`,
                    permission: `deny`,
                    tools: { '*': false },
                },
            },
        } : {},
    }
    const transport = build_private_tmpfile(
        `opencode`,
        `opencode.json`,
        `${ JSON.stringify( profile, null, 2 ) }\n`,
        { file_mode: 0o644 }
    )
    if( !transport ) return []

    return [ {
        host: transport.file,
        container: `/home/node/.config/opencode/opencode.json`,
        type: `seed_file`,
        source: transport.file,
        target: `/home/node/.config/opencode/opencode.json`,
        cleanup: transport.directory,
    } ]

}

// Babysit's completion hooks in Antigravity's hooks.json shape: one named
// group with handlers per event (agy 1.5.26 runs them through a shell)
export const ANTIGRAVITY_HOOK_GROUP = `babysit-completion`
export const ANTIGRAVITY_HOOK_EVENTS = [ `SessionStart`, `PreInvocation`, `Stop` ]

/**
 * Add the completion group to an Antigravity hooks.json object, keeping the user's groups.
 * @param {Object} hooks - Parsed hooks.json
 * @param {Object} [options] - Interpreter/helper overrides (tests)
 * @returns {Object} Updated hooks
 */
export const add_antigravity_completion_hooks = ( hooks, { python = `python3`, helper = COMPLETION_HELPER_PATH } = {} ) => ( {
    ...hooks,
    [ ANTIGRAVITY_HOOK_GROUP ]: {
        enabled: true,
        ...Object.fromEntries( ANTIGRAVITY_HOOK_EVENTS.map( event => [ event, [
            { type: `command`, command: `${ python } ${ helper } antigravity ${ event }`, timeout: 5 },
        ] ] ) ),
    },
} )

const read_json_object = path => {
    try {
        const value = JSON.parse( readFileSync( path, `utf8` ) )
        return value && typeof value === `object` && !Array.isArray( value ) ? value : null
    } catch {
        return null
    }
}

/**
 * Antigravity extra mounts, all writable seed copies (agy writes atomically;
 * host files are never bound):
 *   ~/.babysit-antigravity-settings.json  host settings.json, merged into the
 *                                         state volume by antigravity-settings.py
 *   <state>/cache/onboarding.json         only a completed host onboarding:
 *                                         consent is the user's, never invented
 *   ~/.gemini/config/{config,mcp_config}.json  host plugin / MCP setup
 *   ~/.gemini/config/hooks.json           host hooks + Babysit's completion group
 * Isolation (`include_host_preferences: false`) keeps only the account route
 * (`modelProvider`) and model. A host statusLine command never runs here: it
 * names host paths and replaces the footer Babysit reads.
 * @param {Object} [options]
 * @returns {Object[]} Seed descriptors
 */
export const antigravity_extra_mounts = ( {
    include_host_preferences = true,
    auth_probe = false,
    completion_capture = null,
    state_dir = join( home, `.gemini`, `antigravity-cli` ),
    config_dir = join( home, `.gemini`, `config` ),
} = {} ) => {

    const seeds = []
    const seed = ( name, content, target ) => {
        const transport = build_private_tmpfile( `antigravity`, name, content, { file_mode: 0o644 } )
        if( transport ) seeds.push( { host: transport.file, container: target, type: `seed_file`, source: transport.file, target, cleanup: transport.directory } )
    }

    const host_settings = read_json_object( join( state_dir, `settings.json` ) ) || {}
    const { statusLine: _status_line, ...settings } = include_host_preferences
        ? host_settings
        : Object.fromEntries( [ `modelProvider`, `model` ].filter( key => key in host_settings ).map( key => [ key, host_settings[ key ] ] ) )
    seed( `settings.json`, `${ JSON.stringify( settings, null, 2 ) }\n`, `/home/node/.babysit-antigravity-settings.json` )

    if( auth_probe ) return seeds

    const onboarding = read_json_object( join( state_dir, `cache`, `onboarding.json` ) )
    if( onboarding?.onboardingComplete === true ) {
        seed( `onboarding.json`, `${ JSON.stringify( onboarding, null, 2 ) }\n`, `/home/node/.gemini/antigravity-cli/cache/onboarding.json` )
    }

    if( include_host_preferences ) {
        for( const file of [ `config.json`, `mcp_config.json` ] ) {
            const value = read_json_object( join( config_dir, file ) )
            if( value ) seed( file, `${ JSON.stringify( value, null, 2 ) }\n`, `/home/node/.gemini/config/${ file }` )
        }
    }

    const host_hooks = include_host_preferences ? read_json_object( join( config_dir, `hooks.json` ) ) || {} : {}
    const hooks = completion_capture ? add_antigravity_completion_hooks( host_hooks ) : host_hooks
    if( Object.keys( hooks ).length ) seed( `hooks.json`, `${ JSON.stringify( hooks, null, 2 ) }\n`, `/home/node/.gemini/config/hooks.json` )

    return seeds

}

const NO_EXTRA_MOUNTS = () => []

const EXTRA_MOUNTS_BY_AGENT = {
    claude: claude_extra_mounts,
    codex: codex_extra_mounts,
    opencode: opencode_extra_mounts,
    antigravity: antigravity_extra_mounts,
}

/**
 * Look up the extra mounts builder for a given agent. The returned function
 * accepts an options object that adapters can use for mode-dependent behaviour
 * (currently: claude reads `yolo` to suppress the bypass-permissions warning,
 * and all builders honor `include_host_preferences`).
 * Adapters that don't care about options ignore them.
 * @param {string} agent_name
 * @returns {(options?: { yolo?: boolean, include_host_preferences?: boolean, auth_probe?: boolean, workspace?: string }) => { host: string, container: string, ro?: boolean }[]}
 */
export const get_extra_mounts = ( agent_name ) => ( options = {} ) => {

    const build_mounts = EXTRA_MOUNTS_BY_AGENT[ agent_name ] || NO_EXTRA_MOUNTS
    const mounts = build_mounts( { ...options, completion_capture: options.auth_probe ? null : options.completion_capture } )
    if( options.completion_capture && !options.auth_probe ) mounts.push( ...completion_capture_mounts( agent_name ) )
    return mounts

}
