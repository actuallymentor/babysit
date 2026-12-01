import { readFileSync } from 'fs'
import { parse } from 'yaml'

import { SUPPORTED_AGENTS } from '../agents/index.js'
import { parse_args } from '../cli/parse.js'
import { FLAGS, LAUNCH_TOGGLES, launch_flags } from '../cli/registry.js'
import { every_device } from '../devices/kinds.js'

// Toggles and the flags a section stands for come from the flag registry
export { LAUNCH_TOGGLES, launch_flags }

export const LAUNCH_MODES = [ `regular`, ...FLAGS.filter( flag => flag.yaml === `mode` ).map( flag => flag.name ) ]

// Every key a `launch:` section accepts. Only `agent` is required; the rest fall
// back to the defaults, and `name` to the yaml path in directory launches.
export const LAUNCH_KEYS = [ `agent`, `name`, `mode`, ...LAUNCH_TOGGLES, `ports`, `log`, `args`, `queue` ]

// `queue:` seeds the thread's message queue once, on its first launch. It is
// monitor data, never a flag: launch_flags and launch_to_command ignore it.
const QUEUE_ITEM_KEYS = [ `text`, `trigger`, `at`, `busy` ]
const queue_problem = items => {
    if( !Array.isArray( items ) ) return `must be a list of { text, trigger } items`
    for( const item of items ) {
        if( !item || typeof item !== `object` || Array.isArray( item ) ) return `items must be mappings`
        const unknown = Object.keys( item ).find( key => !QUEUE_ITEM_KEYS.includes( key ) )
        if( unknown ) return `item key ${ unknown } is not one of ${ QUEUE_ITEM_KEYS.join( `, ` ) }`
        if( typeof item.text !== `string` || !item.text.trim() ) return `items need a text`
        if( item.trigger !== undefined && ![ `idle`, `at`, `repeat` ].includes( item.trigger ) ) return `trigger must be idle, at or repeat`
        if( item.trigger === `at` && !/^\d{1,2}:\d{2}$/.test( String( item.at ?? `` ) ) && Number.isNaN( Date.parse( item.at ) ) ) return `at items need at: HH:MM or an ISO time`
        if( item.busy !== undefined && ![ `wait`, `interrupt` ].includes( item.busy ) ) return `busy must be wait or interrupt`
    }
    if( items.filter( item => item.trigger === `repeat` ).length > 1 ) return `may hold one repeat item`
    return null
}

/**
 * Fresh launch defaults, matching an unflagged `babysit <agent>`.
 * @param {Object} [overrides] - Values to replace
 * @returns {Object} Complete launch section
 */
export const default_launch = ( overrides = {} ) => ( {
    agent: SUPPORTED_AGENTS[0],
    mode: `regular`,
    ...Object.fromEntries( LAUNCH_TOGGLES.map( key => [ key, false ] ) ),
    ports: [],
    log: false,
    args: [],
    ...overrides,
} )

/**
 * Read the raw `launch:` section of a yaml file.
 * @param {string} path - Yaml file
 * @returns {Object|null} Raw section, or null when the file has none
 * @throws On unreadable files and yaml syntax errors
 */
export const read_launch_section = path => {

    const parsed = parse( readFileSync( path, `utf-8` ) ) || {}
    return parsed.launch ?? null

}

// One check per key: returns an error message, or nothing when the value is valid.
const CHECKS = {
    agent: value => SUPPORTED_AGENTS.includes( value ) ? null : `must be one of ${ SUPPORTED_AGENTS.join( `, ` ) }`,
    name: value => typeof value === `string` && value.trim() ? null : `must be a non-empty string`,
    mode: value => LAUNCH_MODES.includes( value ) ? null : `must be one of ${ LAUNCH_MODES.join( `, ` ) }`,
    ...Object.fromEntries( LAUNCH_TOGGLES.map( key => [ key, value => typeof value === `boolean` ? null : `must be true or false` ] ) ),
    ports: value => Array.isArray( value ) && value.every( port => [ `string`, `number` ].includes( typeof port ) ) ? null : `must be a list of PORT or HOST:CONTAINER entries ([] for none)`,
    log: value => typeof value === `boolean` || typeof value === `string` && value.trim() ? null : `must be false, true (default path), or a file path`,
    args: value => Array.isArray( value ) && value.every( arg => [ `string`, `number` ].includes( typeof arg ) ) ? null : `must be a list of agent CLI arguments ([] for none)`,
    queue: queue_problem,
}

/**
 * Problem with one `launch:` value, as validate_launch words it after the key.
 * @param {string} key - Launch key
 * @param {*} value - Raw value
 * @returns {string|null} e.g. `must be true or false`; null when valid or the key is unknown
 */
export const launch_key_problem = ( key, value ) => CHECKS[ key ]?.( value ) ?? null

/**
 * Validate a `launch:` section.
 *
 * Strict mode (directory launches) requires the section and its `agent`, and
 * rejects bad values and unknown keys; everything else falls back to the
 * defaults. Lenient mode (menu prefill) also accepts a section without an agent.
 *
 * @param {Object|null} raw - Raw section
 * @param {Object} [options]
 * @param {boolean} [options.strict=false] - Require every key
 * @returns {{ launch: Object, declared: Object, errors: string[] }} Normalised section, the valid keys it set, and problems found
 */
export const validate_launch = ( raw, { strict = false } = {} ) => {

    if( raw === null || raw === undefined ) {
        return { launch: default_launch(), declared: {}, errors: strict ? [ `missing launch: section` ] : [] }
    }
    if( typeof raw !== `object` || Array.isArray( raw ) ) return { launch: default_launch(), declared: {}, errors: [ `launch: must be a mapping of keys` ] }

    const errors = []

    for( const key of Object.keys( raw ) ) {
        if( !LAUNCH_KEYS.includes( key ) ) errors.push( `launch.${ key } is not a known key` )
    }

    for( const key of LAUNCH_KEYS ) {

        const present = Object.hasOwn( raw, key ) && raw[ key ] !== null
        if( !present ) {
            if( strict && key === `agent` ) errors.push( `launch.${ key } is required` )
            continue
        }

        const problem = CHECKS[ key ]( raw[ key ] )
        if( problem ) errors.push( `launch.${ key } ${ problem }` )

    }

    // Valid keys the file actually sets; the menu prefill takes only these
    const declared = Object.fromEntries( LAUNCH_KEYS
        .filter( key => Object.hasOwn( raw, key ) && raw[ key ] !== null && !CHECKS[ key ]( raw[ key ] ) )
        .map( key => [ key, raw[ key ] ] ) )
    const launch = default_launch( declared )

    if( launch.clone && launch.mode !== `regular` ) errors.push( `launch.clone cannot be combined with mode: ${ launch.mode }` )

    return { launch, declared, errors }

}

/**
 * Build the start command a launch section describes.
 * @param {Object} launch - Validated launch section
 * @param {Object} [options]
 * @param {string|null} [options.config_path] - Absolute yaml path the session supervises with
 * @param {string|null} [options.name] - Name used when the section has none
 * @returns {Object} Parsed command, as `babysit <agent> [flags]` would produce
 * @throws When the flags are rejected, e.g. an all-digit name
 */
export const launch_to_command = ( launch, { config_path = null, name = null } = {} ) => {

    const session_name = launch.name || name
    const argv = [
        launch.agent,
        // `--log=` pins the default path; a bare `--log` would read the next word
        ...launch_flags( launch ).map( flag => flag === `--log` ? `--log=` : flag ),
        ...session_name ? [ `--name=${ session_name }` ] : [],
        ...config_path ? [ `--config=${ config_path }` ] : [],
    ]

    // Agent arguments bypass Babysit's parser so they can never be read as Babysit flags
    return { ...parse_args( argv ), passthrough: launch.args.map( String ) }

}

/**
 * Turn a parsed start command back into a launch section (`babysit init`).
 * @param {Object} cmd - Parsed start command
 * @returns {Object} Launch section; `name` only when one was given
 */
export const command_to_launch = ( { agent, flags = {}, passthrough = [] } ) => default_launch( {
    agent,
    mode: flags.sandbox ? `sandbox` : flags.mudbox ? `mudbox` : `regular`,
    ...Object.fromEntries( LAUNCH_TOGGLES.map( key => [ key, Boolean( flags[ key ] ) ] ) ),

    // --devices expands to every device kind when parsed; keep the one key the user wrote
    ...flags.devices ? every_device( false ) : {},
    ports: flags.ports || [],
    log: typeof flags.log === `string` ? flags.log || true : false,
    args: passthrough,
    ...flags.name ? { name: flags.name } : {},
} )

/**
 * Render a launch section as commented yaml (`babysit init`).
 * @param {Object} launch - Launch section
 * @returns {string} `launch:` block
 */
export const build_launch_yaml = launch => {

    const list = items => `[${ items.map( item => JSON.stringify( String( item ) ) ).join( `, ` ) }]`
    const log = typeof launch.log === `string` ? JSON.stringify( launch.log ) : launch.log

    // Defaults are written commented: they apply until the line is uncommented.
    // The agent is the one key a directory launch needs, so it is always live.
    const defaults = default_launch()
    const entry = ( key, value ) => {
        const is_default = key !== `agent` && JSON.stringify( launch[ key ] ) === JSON.stringify( defaults[ key ] )
        return `${ is_default ? `# ` : `` }${ key }: ${ value }`
    }

    // One line per toggle, with its registry note above it
    const toggles = FLAGS.filter( flag => LAUNCH_TOGGLES.includes( flag.yaml ) && flag.yaml_template !== false )
        .flatMap( flag => [ ...flag.yaml_note ? [ `# ${ flag.yaml_note }` ] : [], entry( flag.yaml, launch[ flag.yaml ] ) ] )
        .join( `\n    ` )

    return `# How the session starts. \`babysit --config DIR/\` starts one session per yaml in
# DIR and needs only agent; commented keys show their defaults. A bare
# \`babysit --config FILE\` opens the launch menu with these values.
launch:
    # ${ SUPPORTED_AGENTS.join( ` | ` ) }
    ${ entry( `agent`, launch.agent ) }

    # Directory launches default to the yaml path relative to DIR.
    ${ launch.name ? `name: ${ JSON.stringify( launch.name ) }` : `# name: my session` }

    # regular | sandbox | mudbox; clone needs regular.
    ${ entry( `mode`, launch.mode ) }

    ${ toggles }

    # PORT or HOST:CONTAINER entries.
    ${ entry( `ports`, list( launch.ports ) ) }

    # false, true for the default path, or a file path.
    ${ entry( `log`, log ) }

    # Passed to the agent CLI as-is, e.g. ["--model", "opus"].
    ${ entry( `args`, list( launch.args ) ) }
`

}
