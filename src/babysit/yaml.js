import { readFileSync, writeFileSync, existsSync, realpathSync } from 'fs'
import { basename, dirname, isAbsolute, relative, resolve } from 'path'
import { parse } from 'yaml'
import { log } from '../utils/log.js'
import { parse_timeout } from './timeout.js'
import { DEFAULT_PROMPTS, resolve_prompts } from './prompts.js'
import { GLOBAL_CONFIG_PATH } from '../utils/paths.js'
import { build_system_prompt } from '../modes/prompt.js'
import { build_launch_yaml, default_launch } from './launch_config.js'

// Every line of the generated file is a comment: defaults apply until a line
// is uncommented, and the file documents what can be changed.
const comment_block = ( text, indent = `        ` ) => String( text ).split( `\n` )
    .map( line => `#${ indent }${ line }` )
    .join( `\n` )

const LOCAL_HEADER = `# babysit.yaml
#
# Babysit configuration. Only launch.agent and the launch keys you changed are
# live; every other value shown is a default. Uncomment a line to change it. Delete this file to go
# back to the defaults entirely.
#
# Layers, last wins: defaults < ~/.babysitrc.yaml < this file < command line flags.`

const GLOBAL_HEADER = `# ~/.babysitrc.yaml
#
# Global Babysit configuration for every workspace. Every value shown is a default;
# uncomment a line to change it everywhere.
#
# Layers, last wins: defaults < this file < a workspace's babysit.yaml < command line flags.
# config: and prompts: merge key by key; a workspace babysit: list replaces this one.
# launch: is per workspace and stays in babysit.yaml.`

// Host-wide, so only the global file has it
const GLOBAL_PRUNE = `# prune:
#     # babysit prune clears Docker build cache no build has used for this many hours.
#     # The whole host shares it, so a workspace babysit.yaml cannot set this.
#     build_cache_hours: 72
`

const build_default_yaml = ( { initial_prompt = build_system_prompt( {} ), launch = default_launch(), global = false } = {} ) => `${ global ? GLOBAL_HEADER : LOCAL_HEADER }

${ global ? GLOBAL_PRUNE : build_launch_yaml( launch ) }
# config:
#     # Prompt typed into the agent once it is ready. null or "" sends nothing.
#     initial_prompt: |-
${ comment_block( initial_prompt ) }
#
#     # Seconds without new output before the agent counts as idle (on: idle, --loop).
#     idle_timeout_s: 300
#
#     # Idle: seconds before a cheap LLM reads the screen and nudges the agent to
#     # resume if it stalled mid-task (judged once per quiet stretch).
#     # Waiting on background work: every this many seconds the agent is asked to
#     # check its background jobs, until it runs again. Typing restarts both. 0 disables.
#     watchdog_idle_s: 1800
#     watchdog_waiting_s: 900
#
#     # YOLO only: accept any Claude prompt that still blocks (rm safety checks, folder trust, …) when its default is yes.
#     # Model swaps, billing and deny-rule prompts always stay with a person. false leaves every prompt to a person.
#     yolo_approve_dangerous_commands: true
#
#     # Claude with two or more accounts (babysit auth accounts): when one hits its limit,
#     # resume the session on the account with most headroom and tell it to continue.
#     claude_account_auto_switch: true
#
#     # Mount Docker volumes over dependency folders (node_modules and friends) so the
#     # container's Linux binaries never land in the host checkout.
#     isolate_dependencies: true
#
#     # Pass the host GPU/NPU (/dev/kfd, /dev/dri, /dev/accel: AMD and Intel) into the container when present.
#     gpu: true
#     # Lift the container's memlock limit for NPU runtimes (XRT). Rootless Docker refuses it.
#     npu_memlock: false
#
#     # --clone workspace creation.
#     clone:
#         mode: git                   # git: clone the committed state (fast); copy: copy the working tree
#         carry: ['.env', '.env.*', '.notes', 'babysit.yaml'] # git mode: untracked or ignored paths copied in (gitignore-style)
#         changes: false              # git mode: also carry uncommitted edits and untracked files
#         depth: null                 # git mode: shallow history depth; null keeps full history
#         exclude: ['node_modules']   # directory or file names skipped everywhere
#
#     # Shell commands a rule can run by name. A command from this file runs in
#     # the session's container; one from ~/.babysitrc.yaml runs on the host.
#     commands:
#         notify_command: >
#             curl -f -X POST -d \\
#                 "message=I need your input" "$NOTIFY_URL"

# Supervision rules, checked top-down every second; the first match acts.
#
#   on:  idle                 no new output for idle_timeout_s (or this rule's timeout)
#        "literal text"       text seen in the last 10 lines of the pane
#        /regex/flags         regex matched against the last 10 lines
#   do:  enter                press Enter
#        notify_command       run a command named under config.commands
#        ./FILE.md            type the file's contents; === on its own line splits it
#                             into steps, and Babysit waits for idle between steps
#        any other text       type it, followed by Enter
#   timeout: SS | MM:SS | HH:MM:SS   idle rules only; overrides idle_timeout_s
#   run_on_start: true               idle rules only; fire on the first idle (30s quiet),
#                                    then every timeout
#
# --loop replaces the idle rule's action with ./LOOP.md, ~/.agents/LOOP.md, or the loop prompt below.

# Texts Babysit types into the agent on its own, each followed by Enter. Uncomment a key
# to replace its text. Settings › Prompts in Babysit Web beats ~/.babysitrc.yaml. Defaults: https://github.com/actuallymentor/babysit/blob/main/src/babysit/prompts.js
#
# prompts:
#     loop: ...            --loop with no LOOP.md to type at idle
#     watchdog: ...        idle agent that looks stalled mid-task
#     check_in: ...        agent waiting on background work, asked to audit it
#     recovery: ...        first message after a crashed or rebooted session resumes
#     account_switch: ...  after a Claude limit hit moved the session to another account

# babysit:
#     - on: idle
#       do: ./IDLE.md
#       timeout: 30:00
#
#     - on: /error/i
#       do: notify_command
`

/**
 * Default configuration values
 */
export const DEFAULT_CONFIG = {
    initial_prompt: null,
    idle_timeout_s: 300,
    watchdog_idle_s: 1_800,
    watchdog_waiting_s: 900,
    yolo_approve_dangerous_commands: true,
    claude_account_auto_switch: true,
    commands: {},
    isolate_dependencies: true,
    gpu: true,
    npu_memlock: false,
    prompts: DEFAULT_PROMPTS,
}

/**
 * Clone creation defaults. Secrets and notes are the usual untracked files a
 * clone still needs; dependencies are never worth copying.
 */
export const DEFAULT_CLONE_CONFIG = {
    mode: `git`,
    carry: [ `.env`, `.env.*`, `.notes`, `babysit.yaml` ],
    changes: false,
    depth: null,
    exclude: [ `node_modules` ],
}

const string_list = ( value, fallback ) => Array.isArray( value )
    ? value.filter( item => typeof item === `string` && item.trim() ).map( item => item.trim() )
    : fallback

/**
 * Read `config.clone` from a workspace's config without creating the file.
 * Clone creation runs before the workspace config is loaded and must read the
 * source, which may have no babysit.yaml yet.
 * @param {string} [dir=process.cwd()] - Source workspace
 * @param {Object} [options]
 * @param {string|null} [options.config_path] - Explicit --config file
 * @param {string|null} [options.global_path] - Global yaml layered underneath
 * @returns {{ mode: string, carry: string[], changes: boolean, depth: number|null, exclude: string[] }}
 */
export const load_clone_config = ( dir = process.cwd(), { config_path = null, global_path = GLOBAL_CONFIG_PATH } = {} ) => {

    const path = config_path || resolve( dir, `babysit.yaml` )
    let local = {}

    try {
        local = parse( readFileSync( path, `utf-8` ) )?.config?.clone || {}
    } catch {
        // Missing or unreadable yaml means defaults; load_config reports syntax later.
    }

    // The workspace file wins over the global one, key by key
    const raw = merge_layers( read_global_config( global_path )?.config?.clone || {}, local )

    if( raw.mode !== undefined && ![ `git`, `copy` ].includes( raw.mode ) ) log.warn( `config.clone.mode "${ raw.mode }" is not git or copy; using git` )
    if( raw.depth !== undefined && raw.depth !== null && !( Number.isInteger( raw.depth ) && raw.depth > 0 ) ) log.warn( `config.clone.depth must be a positive integer; keeping full history` )
    const depth = Number.isInteger( raw.depth ) && raw.depth > 0 ? raw.depth : null

    // Excludes feed rsync and the matcher alike, so only plain names are allowed.
    const exclude = string_list( raw.exclude, DEFAULT_CLONE_CONFIG.exclude ).filter( name => {
        const plain = !/[/*?[\]\\]/.test( name )
        if( !plain ) log.warn( `config.clone.exclude entry "${ name }" ignored: use plain directory or file names` )
        return plain
    } )

    return {
        mode: raw.mode === `copy` ? `copy` : `git`,
        carry: string_list( raw.carry, DEFAULT_CLONE_CONFIG.carry ),
        changes: raw.changes === true,
        depth,
        exclude,
    }

}

/**
 * Write the commented default babysit.yaml into a workspace (`babysit init`).
 * @param {string} [dir=process.cwd()] - Workspace
 * @param {Object} [options]
 * @param {string} [options.initial_prompt] - Prompt to embed
 * @param {string} [options.file] - File name or path, relative to dir
 * @param {Object} [options.launch] - Launch section to write uncommented
 * @returns {string} Path written
 */
export const write_default_config = ( dir = process.cwd(), { initial_prompt = build_system_prompt( {} ), file = `babysit.yaml`, launch } = {} ) => {

    const config_path = resolve( dir, file )
    if( existsSync( config_path ) ) throw new Error( `${ config_path } already exists; edit it or remove it first` )
    writeFileSync( config_path, build_default_yaml( { initial_prompt, launch } ), `utf-8` )
    return config_path

}

/**
 * Write the commented global ~/.babysitrc.yaml (`babysit init --global`).
 * Overwrites: the caller asks first.
 * @param {Object} [options]
 * @param {string} [options.path=GLOBAL_CONFIG_PATH] - Target file
 * @param {string} [options.initial_prompt] - Prompt to embed
 * @returns {string} Path written
 */
export const write_global_config = ( { path = GLOBAL_CONFIG_PATH, initial_prompt = build_system_prompt( {} ) } = {} ) => {
    writeFileSync( path, build_default_yaml( { initial_prompt, global: true } ), `utf-8` )
    return path
}

/** Whether a parsed yaml value is `key: value` pairs, not a list, text or number. */
export const is_mapping = value => Boolean( value ) && typeof value === `object` && !Array.isArray( value )

/**
 * Layer one yaml mapping over another: mappings merge key by key, anything
 * else (lists, text, null) from `over` replaces `base`. Pure.
 * @param {*} base - Lower layer
 * @param {*} over - Higher layer
 * @returns {*} Merged value
 */
export const merge_layers = ( base, over ) => {
    if( over === undefined ) return base
    if( !is_mapping( base ) || !is_mapping( over ) ) return over
    const merged = { ...base }
    for( const [ key, value ] of Object.entries( over ) ) merged[ key ] = merge_layers( base[ key ], value )
    return merged
}

/**
 * The parsed global layer. Missing means empty; a broken one warns and is
 * skipped, so one typo cannot stop every launch on the machine.
 * @param {string} [path=GLOBAL_CONFIG_PATH] - Global yaml
 * @param {Object} [options]
 * @param {boolean} [options.strict=false] - Throw on a broken file, for a reader that must not miss an opt-out
 * @returns {Object} Parsed mapping, {} when absent or unreadable
 */
export const read_global_config = ( path = GLOBAL_CONFIG_PATH, { strict = false } = {} ) => {
    if( !path || !existsSync( path ) ) return {}
    try {
        const parsed = parse( readFileSync( path, `utf-8` ) )
        if( strict && parsed !== null && !is_mapping( parsed ) ) throw new Error( `expected key: value pairs` )
        return is_mapping( parsed ) ? parsed : {}
    } catch ( error ) {
        if( strict ) throw error
        log.warn( `Ignoring ${ path }: ${ error.message }` )
        return {}
    }
}

/**
 * Load the workspace config. A missing babysit.yaml means the defaults and
 * nothing is written (`babysit init` creates it); an explicit --config file
 * must exist.
 * @param {string} [dir=process.cwd()] - Directory to look for babysit.yaml
 * @param {Object} [options]
 * @param {string} [options.default_initial_prompt] - Prompt used when the file omits initial_prompt
 * @param {string|null} [options.config_path] - Explicit --config file
 * @param {string|null} [options.source_dir] - Clone source; a config inside it anchors its markdown to `dir` instead
 * @param {Object} [options.web_prompts] - The admin's own prompts (Settings › Prompts), layered between the two files
 * @param {boolean} [options.web_start] - They hold this session's opening prompt: it beats the global file's initial_prompt
 * @param {string|null} [options.global_path] - Global ~/.babysitrc.yaml, layered under the workspace file
 * @returns {{ config: Object, rules: Array }} Parsed config and rules
 */
export const load_config = ( dir = process.cwd(), {
    default_initial_prompt = build_system_prompt( {} ),
    config_path = null,
    source_dir = null,
    web_prompts = {},
    web_start = false,
    global_path = GLOBAL_CONFIG_PATH,
} = {} ) => {

    if( config_path && !existsSync( config_path ) ) throw new Error( `Config file not found: ${ config_path }` )
    const path = config_path || resolve( dir, `babysit.yaml` )
    const parsed = ( existsSync( path ) ? parse( readFileSync( path, `utf-8` ) ) : null ) || {}
    const global = read_global_config( global_path )

    // Layers, last wins: defaults < ~/.babysitrc.yaml < workspace file. Older
    // files may predate config.initial_prompt; absence in both layers means
    // "use the generated default", while explicit null / "" opt out.
    const raw_config = merge_layers( global.config || {}, parsed.config || {} )
    const config = { ...DEFAULT_CONFIG, ...raw_config }

    // Where each named command came from decides where it runs: only one the
    // global file defines (and the repo file leaves alone) may run on the host
    const own_commands = is_mapping( parsed.config?.commands ) ? parsed.config.commands : {}
    const global_commands = is_mapping( global.config?.commands ) ? global.config.commands : {}
    config.command_origins = Object.fromEntries( Object.keys( is_mapping( config.commands ) ? config.commands : {} ).map( name => [
        name,
        Object.hasOwn( global_commands, name ) && !Object.hasOwn( own_commands, name ) ? `global` : `workspace`,
    ] ) )

    // Top-level `prompts:` overrides the texts babysit types to nudge agents
    // (Settings › Prompts in Babysit Web beats the global file; a workspace beats both)
    const web_nudges = Object.fromEntries( Object.entries( web_prompts ).filter( ( [ key ] ) => Object.hasOwn( DEFAULT_PROMPTS, key ) ) )
    config.prompts = resolve_prompts( merge_layers( Object.keys( web_nudges ).length ? merge_layers( global.prompts, web_nudges ) : global.prompts, parsed.prompts ) )
    if( !Object.hasOwn( web_start ? parsed.config || {} : raw_config, `initial_prompt` ) ) {
        config.initial_prompt = default_initial_prompt
    }

    if( typeof config.claude_account_auto_switch !== `boolean` ) {
        log.warn( `config.claude_account_auto_switch must be true or false; using true` )
        config.claude_account_auto_switch = true
    }

    // Watchdog thresholds are seconds; 0 turns that check off
    for( const key of [ `watchdog_idle_s`, `watchdog_waiting_s` ] ) {
        if( Number.isFinite( config[ key ] ) && config[ key ] >= 0 ) continue
        log.warn( `config.${ key } must be a number of seconds (0 disables); using ${ DEFAULT_CONFIG[ key ] }` )
        config[ key ] = DEFAULT_CONFIG[ key ]
    }

    // Markdown actions live next to the file that names them, so `./FILE.md`
    // in a --config file outside the workspace still resolves. A clone keeps
    // reading the source's config file but must run the clone's own markdown.
    // A workspace `babysit:` list replaces the global one; global rules
    // resolve their markdown beside ~/.babysitrc.yaml.
    const local_rules = Object.hasOwn( parsed, `babysit` )
    const config_dir = local_rules ? rebase_dir( dirname( path ), source_dir, dir ) : dirname( global_path || path )
    const rule_source = local_rules ? parsed.babysit : global.babysit
    const raw_rules = Array.isArray( rule_source ) ? rule_source : []
    const parse_rules = () => raw_rules.map( raw_rule => parse_rule( raw_rule, config_dir, config.commands ) )

    // Like a broken global file, a broken global rule warns instead of stopping every launch
    let rules = []
    try {
        rules = parse_rules()
    } catch ( error ) {
        if( local_rules ) throw error
        log.warn( `Ignoring the babysit: rules in ${ global_path }: ${ error.message }` )
    }

    return { config, rules }

}

// 1800 → 30m, 90 → 90s: the shortest exact unit
const short_duration = seconds => seconds % 3600 === 0 ? `${ seconds / 3600 }h` : seconds % 60 === 0 ? `${ seconds / 60 }m` : `${ seconds }s`

/**
 * Short labels for a session's FLAGS column: the --config file name, then
 * each rule's trigger (`on:idle/30m`, `on:/error/i`, `on:"Continue?"`).
 * @param {Array} rules - Rules from load_config
 * @param {string|null} [config_path] - Explicit --config file
 * @returns {string[]}
 */
export const config_flags = ( rules = [], config_path = null ) => [
    ...config_path ? [ `config:${ basename( config_path ) }` ] : [],
    ...rules.map( ( { on, timeout_s } ) => {
        if( on.type === `idle` ) return `on:idle${ timeout_s ? `/${ short_duration( timeout_s ) }` : `` }`
        if( on.type === `regex` ) return `on:${ on.value }`

        // Long literals are cut so one rule cannot swallow the column
        const text = on.value.length > 20 ? `${ on.value.slice( 0, 19 ) }…` : on.value
        return `on:"${ text }"`
    } ),
]

/**
 * Map a directory inside `from` to the same relative spot inside `to`.
 * Directories outside `from` (or without a `from`) are returned unchanged.
 * @param {string} dir - Directory to map
 * @param {string|null} from - Source root
 * @param {string} to - Target root
 * @returns {string}
 */
const rebase_dir = ( dir, from, to ) => {

    if( !from ) return dir

    // Compare canonical paths: the launcher canonicalizes the source workspace,
    // while --config may have been typed through a symlinked alias.
    const inside = relative( real_path( from ), real_path( dir ) )
    if( inside === `..` || inside.startsWith( `../` ) || isAbsolute( inside ) ) return dir
    return resolve( to, inside )

}

const real_path = path => {
    try {
        return realpathSync( path )
    } catch {
        return path
    }
}

/**
 * Anchor a relative markdown action to the config file's directory. Falls back
 * to the raw value (resolved against cwd at execution time) when no such file
 * exists beside the config, so workspace-relative paths keep working. Named
 * commands are dispatched first by execute_action, so they are never touched.
 * @param {*} value - Raw do: value
 * @param {string} config_dir - Directory holding the yaml file
 * @param {Object} [commands={}] - config.commands lookup
 * @returns {*} Absolute markdown path, or the untouched value
 */
const resolve_markdown_action = ( value, config_dir, commands = {} ) => {

    if( typeof value !== `string` ) return value
    const action = value.trim()
    if( commands?.[ action ] || !action.endsWith( `.md` ) || isAbsolute( action ) ) return value

    const beside_config = resolve( config_dir, action )
    return existsSync( beside_config ) ? beside_config : value

}

/**
 * Parse a single babysit rule from the yaml
 * @param {Object} raw_rule - Raw { on, do, timeout } from yaml
 * @param {string} [config_dir=process.cwd()] - Directory of the yaml file; relative `.md` actions resolve here
 * @param {Object} [commands={}] - config.commands, which take precedence over file paths
 * @returns {Object} Parsed rule with type, matcher, action, timeout_s
 */
const parse_rule = ( raw_rule, config_dir = process.cwd(), commands = {} ) => {

    const { on: on_value, do: raw_do, timeout, run_on_start } = raw_rule
    const on = parse_on( on_value )
    const do_value = resolve_markdown_action( raw_do, config_dir, commands )

    // Only idle has a duration to override; other rules fire as soon as they match.
    if( timeout && on.type !== `idle` ) log.warn( `babysit.yaml: timeout on an "${ on_value }" rule is ignored; only idle rules take one` )
    if( run_on_start && on.type !== `idle` ) log.warn( `babysit.yaml: run_on_start on an "${ on_value }" rule is ignored; only idle rules take one` )

    return {
        on,
        do: do_value,
        timeout_s: timeout && on.type === `idle` ? parse_timeout( timeout ) : null,

        // First fire on the first idle instead of waiting a full timeout.
        run_on_start: on.type === `idle` && run_on_start === true,

        // Last-fire timestamp for the per-rule debounce that suppresses
        // double-fires from TUI redraw flicker.
        last_fired_at: 0,
    }

}

/**
 * Parse the `on:` field into a structured matcher descriptor
 * @param {string} value - The on: value from yaml
 * @returns {{ type: string, value: any }}
 */
const parse_on = ( value ) => {

    const str = String( value ).trim()

    // Keywords
    if( str === `idle` ) return { type: `idle` }

    // Regex: /pattern/flags
    const regex_match = str.match( /^\/(.+)\/([gimsuy]*)$/ )
    if( regex_match ) {
        return { type: `regex`, value: new RegExp( regex_match[1], regex_match[2] ) }
    }

    // Literal string (quoted or unquoted)
    return { type: `literal`, value: str.replace( /^["']|["']$/g, `` ) }

}

/**
 * Get the raw default yaml template string
 * @param {Object} [options]
 * @param {string} [options.initial_prompt] - Prompt to include in the default yaml
 * @returns {string} The default babysit.yaml content
 */
export const get_default_yaml = ( options = {} ) => build_default_yaml( options )
