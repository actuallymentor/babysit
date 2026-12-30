import { emitKeypressEvents } from 'readline'

import { SUPPORTED_AGENTS, has_accounts } from '../agents/index.js'
import { read_launch_defaults } from '../babysit/launch_defaults.js'
import { command_to_launch, launch_to_command, read_launch_section, validate_launch } from '../babysit/launch_config.js'
import { log } from '../utils/log.js'
import { list_sessions } from '../tmux/session.js'
import { list_stored_sessions } from '../sessions/store.js'
import { parse_args } from './parse.js'
// Top-level switches are the only ones the menu remembers per project. Advanced
// ones are never remembered, prefilled only from flags, --config or a fork's parent.
import { all_devices, DEVICE_NAMES } from '../devices/kinds.js'
import { FORK_NEGATABLE_FLAGS, MENU_ADVANCED_TOGGLES as ADVANCED_TOGGLES, MENU_LABELS as LABELS, MENU_TOGGLES as TOGGLES, flags_from_modifiers } from './registry.js'
import { active_accounts, cached_account_usage, list_claude_accounts, probe_accounts } from './claude_accounts.js'
import { fork_tree_prefixes, order_active_sessions, stored_by_tmux } from './list.js'
import { read_babysitrc_groups } from '../utils/babysitrc.js'
import { default_fork_filesystem, merge_fork_flags } from './fork.js'
import { HOST_AGENTS, HOST_OPENCODE_RESTRICTED, host_conflicts } from '../modes/host.js'
import { DEFAULT_DNS, DNS_NAMES, DNS_PRESETS } from '../docker/dns.js'

const MODES = [ `regular`, `sandbox`, `mudbox` ]

const ADVANCED_TEXT = [ `ports`, `log`, `args` ]
const TEXT_LABELS = { name: `Name`, ports: `Ports`, log: `Log`, args: `Args` }
const TEXT_HINTS = { name: `(optional)`, ports: `(e.g. 5173, 3000:80)`, log: `(off; "on" for the default path)`, args: `(agent arguments, e.g. --model opus)` }

/**
 * Host (experimental) runs Claude or Codex without a container: refuse what it cannot honour.
 * @param {Object} chosen - Parsed menu choice { agent, flags }
 */
export const refuse_host_choice = ( { agent, flags = {} } ) => {
    if( !flags.host ) return
    if( agent === `opencode` && ( flags.sandbox || flags.mudbox ) ) throw new Error( HOST_OPENCODE_RESTRICTED.replace( /\.$/, `` ) )
    if( !HOST_AGENTS.includes( agent ) ) throw new Error( `Host supports Claude and Codex for now` )
    const conflicts = host_conflicts( flags )
    if( conflicts.length ) throw new Error( `Host cannot be combined with ${ conflicts.join( `, ` ) }` )
}

// Share of the tightest rate window spent, from a probe reading's headroom
const used_text = reading => typeof reading?.headroom === `number` ? `${ 100 - reading.headroom }% used` : `usage unknown`

const cycle = ( choices, value, direction ) =>
    choices[ ( choices.indexOf( value ) + direction + choices.length ) % choices.length ]

// Split a typed line into words, keeping "quoted phrases" together
const words = text => ( text.match( /"[^"]*"|'[^']*'|\S+/g ) || [] ).map( word => word.replace( /^(["'])(.*)\1$/, `$2` ) )

// Launch-section values as the text a row shows
const as_text = {
    ports: value => Array.isArray( value ) ? value.join( `, ` ) : value || ``,
    log: value => value === true ? `on` : value || ``,
    args: value => Array.isArray( value ) ? value.map( arg => /\s/.test( arg ) ? JSON.stringify( arg ) : arg ).join( ` ` ) : value || ``,
}

/**
 * Select a launch using arrow keys, editable name, and Space toggles.
 * @param {Object} [options] - Initial name and values, terminal streams, and defaults location
 * @param {Object} [options.initial] - Menu values that override the remembered defaults
 * @param {string} [options.submit] - What Enter does, for the key hint
 * @param {boolean} [options.fork_key=false] - Offer `f` to fork a running session instead
 * @param {Function} [options.validate] - Throws to refuse a choice; the message shows under the menu
 * @param {string[]} [options.fixed] - Rows shown but not changeable, e.g. a restart's agent
 * @param {Function} [options.list_accounts] - Claude account seam (names only are kept)
 * @param {Function} [options.cached_usage] - Cached per-account readings, free
 * @param {Function} [options.probe_usage] - Quota probe, reused for 5 min by the launch itself
 * @param {Function} [options.read_groups] - ~/.babysitrc variable groups (names only)
 * @returns {Promise<Object|null>} Parsed launch, `{ verb: 'fork_menu' }`, or null when cancelled
 */
export const launch_menu = async ( {
    name = ``, initial = {}, submit = `launch`, fork_key = false, validate = () => {}, fixed = [], input = process.stdin, output = process.stdout,
    list_accounts = list_claude_accounts, cached_usage = cached_account_usage, probe_usage = probe_accounts,
    read_groups = read_babysitrc_groups,
    ...defaults_options
} = {} ) => {

    if( !input.isTTY || !output.isTTY || typeof input.setRawMode !== `function` ) {
        throw new Error( `The launch menu requires an interactive terminal. Use babysit <agent> [flags], or babysit --help.` )
    }

    const state = { ...read_launch_defaults( defaults_options ), ...initial }
    if( state.mode !== `regular` ) state.clone = false

    // Text rows keep their own value and cursor; Advanced starts open only when it was prefilled
    const text = { name, ports: as_text.ports( initial.ports ), log: as_text.log( initial.log ), args: as_text.args( initial.args ) }
    const cursors = Object.fromEntries( Object.entries( text ).map( ( [ key, value ] ) => [ key, Array.from( value ).length ] ) )
    // Collapsible sections, keyed like their expand rows
    const open = { advanced: [ ...ADVANCED_TOGGLES, ...ADVANCED_TEXT, `account`, `dns` ].some( key => initial[ key ] ), env: false }

    // ~/.babysitrc variables: picked per session, prefilled from flags, then
    // this workspace's last picks, then each group's `# default:`. A saved
    // config has no env key, so `init` gets no section.
    const groups = submit === `save` ? [] : read_groups()
    const passed = Object.fromEntries( groups.flatMap( group => group.keys.map( key => [ key,
        Array.isArray( initial.env_exclude ) ? !initial.env_exclude.includes( key ) : state.env?.[ key ] ?? group.default,
    ] ) ) )
    const env_keys = Object.keys( passed )
    // Exclusions the menu cannot show (a shell-only GH_TOKEN, a variable since removed) are kept
    const unseen = ( initial.env_exclude || [] ).filter( key => !env_keys.includes( key ) )
    const expanded = new Set()

    // Sourcing the rc is part of host context, which Ignore host AGENTS.md drops whole
    const env_shown = () => env_keys.length > 0 && !state.ignore_host_agents_md
    let row = 0
    let error = ``
    const was_raw = Boolean( input.isRaw )
    const was_flowing = input.readableFlowing === true

    // A fork takes its agent arguments from the parent, so it has no Args row
    const advanced_text = ADVANCED_TEXT.filter( key => key !== `args` || submit !== `fork` )

    // Claude subscriptions: `auto` (false) lets the launch pick by rank.
    // A saved config has no account key, so `init` gets no row.
    const account_names = submit === `save` ? [] : active_accounts( list_accounts() ).map( ( { name } ) => name )
    state.account = state.account || false

    // An unknown --account stays selectable, so the launch reports the typo instead of picking another
    // DNS preset; a fork can also inherit its parent's (false)
    const dns_choices = submit === `fork` ? [ false, ...DNS_NAMES ] : DNS_NAMES
    state.dns = initial.dns || ( submit === `fork` ? false : DEFAULT_DNS )

    const accounts = [ false, ...account_names, ...state.account && !account_names.includes( state.account ) ? [ state.account ] : [] ]
    const usage = cached_usage()
    let readings = `cached`
    let closed = false

    // Cached readings show at once; one probe per menu replaces them, failures as unknown
    const refresh_usage = () => {
        readings = `checking`
        probe_usage( active_accounts( list_accounts() ) )
            .then( fresh => fresh.forEach( reading => usage[ reading.name ] = reading ) )
            .catch( () => {} )
            .finally( () => {
                readings = `fresh`
                if( !closed ) render()
            } )
    }

    const account_label = () => {
        const checking = readings === `checking` ? ` (checking…)` : ``
        if( state.account ) return `‹ ${ state.account } ›  ${ used_text( usage[ state.account ] ) }${ checking }`

        // A fork without --account keeps the parent's subscription
        if( submit === `fork` ) return `‹ inherit ›  parent's account`

        // Auto previews the account the launch would pick
        const best = account_names
            .filter( name => typeof usage[ name ]?.headroom === `number` )
            .reduce( ( top, name ) => !top || usage[ name ].headroom > usage[ top ].headroom ? name : top, null )
        return `‹ auto ›  ${ best ? `most headroom → ${ best }, ${ used_text( usage[ best ] ) }` : `most headroom` }${ checking }`
    }

    const visible_rows = () => [
        { type: `cycle`, key: `agent` },
        { type: `text`, key: `name` },
        ...TOGGLES.map( key => ( { type: `toggle`, key } ) ),
        { type: `cycle`, key: `mode` },
        { type: `expand`, key: `advanced` },
        ...open.advanced ? [
            ...ADVANCED_TOGGLES.map( key => ( { type: `toggle`, key } ) ),
            ...advanced_text.map( key => ( { type: `text`, key } ) ),
            // Host sessions use this machine's resolvers
            // (a saved config has no dns key, so `init` gets no row)
            ...state.host || submit === `save` ? [] : [ { type: `cycle`, key: `dns` } ],
            ...has_accounts( state.agent ) && account_names.length ? [ { type: `cycle`, key: `account` } ] : [],
        ] : [],
        ...env_shown() ? [ { type: `expand`, key: `env` } ] : [],
        ...env_shown() && open.env ? groups.flatMap( ( group, index ) => group.title
            ? [ { type: `env_group`, group: index }, ...expanded.has( index ) ? group.keys.map( name => ( { type: `env_key`, name, depth: 2 } ) ) : [] ]
            // Variables above the first comment have no group row
            : group.keys.map( name => ( { type: `env_key`, name, depth: 1 } ) ) ) : [],
    ]

    const box = keys => keys.every( key => passed[ key ] ) ? `x` : keys.some( key => passed[ key ] ) ? `-` : ` `

    const render = () => {

        // Collapsing a section can leave the cursor past the last row
        row = Math.min( row, visible_rows().length - 1 )
        const rows = visible_rows().map( ( { type, key, group, name, depth }, index ) => {
            if( key === `dns` ) return `  DNS     ‹ ${ state.dns ? DNS_PRESETS[ state.dns ].label : `inherit` } ›  ${ state.dns ? DNS_PRESETS[ state.dns ].servers.join( `, ` ) || `this machine's resolvers` : `parent's DNS` }`
            if( key === `account` ) {
                if( readings === `cached` ) refresh_usage()
                return `  Account ${ account_label() }`
            }
            // Fixed rows drop their ‹ › and say why they do not move
            const note = fixed.includes( key ) ? `  (fixed)` : ``
            if( type === `cycle` ) return `${ key === `agent` ? `Model` : `Mode ` }   ${ note ? state[ key ] : `‹ ${ state[ key ] } ›` }${ note }`
            if( type === `expand` && key === `env` ) {
                const count = env_keys.filter( name => passed[ name ] ).length
                return `Environment ${ open.env ? `▾` : `▸` }  ${ count }/${ env_keys.length } ~/.babysitrc variables passed`
            }
            if( type === `expand` ) return `Advanced ${ open.advanced ? `▾` : `▸` }`
            if( type === `env_group` ) return `  [${ box( groups[ group ].keys ) }] ${ expanded.has( group ) ? `▾` : `▸` } ${ groups[ group ].title }`
            if( type === `env_key` ) return `${ `  `.repeat( depth ) }[${ box( [ name ] ) }] ${ name }`
            if( type === `toggle` ) return `${ open.advanced && ADVANCED_TOGGLES.includes( key ) ? `  ` : `` }[${ state[ key ] ? `x` : ` ` }] ${ LABELS[ key ] || key[0].toUpperCase() + key.slice( 1 ) }${ note }`
            const letters = Array.from( text[ key ] )
            const value = index === row
                ? [ ...letters.slice( 0, cursors[ key ] ), `│`, ...letters.slice( cursors[ key ] ) ].join( `` )
                : text[ key ] || TEXT_HINTS[ key ]
            return `${ ADVANCED_TEXT.includes( key ) ? `  ` : `` }${ TEXT_LABELS[ key ].padEnd( 8 ) }${ value }`
        } )
        const lines = [
            ...rows.map( ( line, index ) => `${ index === row ? `›` : ` ` } ${ line }` ),
            ``,
            `↑/↓ move · ←/→ choose · Space toggle · Enter ${ submit }${ fork_key ? ` · f fork a session` : `` } · Esc cancel`,
            error,
        ]
        // Redraw the alternate screen; truncate rows to avoid terminal wrapping.
        const width = Math.max( 1, ( output.columns || 80 ) - 1 )
        output.write( `\x1b[H\x1b[2J${ lines.map( line => Array.from( line ).slice( 0, width ).join( `` ) ).join( `\r\n` ) }` )

    }

    // The command line the menu stands for; bad values throw and show under the menu
    const to_command = () => {
        const argv = [ state.agent, ...[ ...TOGGLES, ...ADVANCED_TOGGLES ].filter( flag => state[ flag ] ).map( flag => `--${ flag.replaceAll( `_`, `-` ) }` ) ]
        if( state.mode !== `regular` ) argv.push( `--${ state.mode }` )
        if( text.name.trim() ) argv.push( `--name=${ text.name }` )
        for( const port of text.ports.split( /[,\s]+/ ).filter( Boolean ) ) argv.push( `--port=${ port }` )
        if( text.log.trim() ) argv.push( text.log.trim() === `on` ? `--log=` : `--log=${ text.log.trim() }` )
        if( has_accounts( state.agent ) && state.account ) argv.push( `--account=${ state.account }` )
        // The default stays implicit, so a resume keeps whatever the session had
        if( !state.host && state.dns && ( state.dns !== DEFAULT_DNS || initial.dns ) ) argv.push( `--dns=${ state.dns }` )
        // Always explicit when shown: an empty list means every variable was picked
        if( env_shown() ) argv.push( `--env-exclude=${ [ ...env_keys.filter( key => !passed[ key ] ), ...unseen ].join( `,` ) }` )

        // Agent arguments skip Babysit's parser so they can never be read as Babysit flags
        // env_picks is exactly what the menu showed, for the workspace's launch defaults
        return { ...parse_args( argv ), passthrough: submit === `fork` ? [] : words( text.args ), ...env_shown() && { env_picks: { ...passed } } }
    }

    emitKeypressEvents( input )
    let handle_key
    let handle_end
    let handle_error
    let raw_changed = false

    try {
        output.write( `\x1b[?1049h\x1b[?25l` )
        input.setRawMode( true )
        raw_changed = true
        input.resume()

        return await new Promise( ( resolve, reject ) => {

            handle_end = () => resolve( null )
            handle_error = reject
            handle_key = ( chars, key = {} ) => {

                const rows = visible_rows()
                const current = rows[ row ]

                if( key.name === `escape` || key.ctrl && key.name === `c` ) return resolve( null )
                // `f` types into text rows; everywhere else it switches to forking
                if( fork_key && current.type !== `text` && chars === `f` ) return resolve( { verb: `fork_menu` } )
                if( key.name === `return` ) {
                    try {
                        const chosen = to_command()
                        refuse_host_choice( chosen )
                        validate( chosen )
                        return resolve( chosen )
                    } catch ( failure ) {
                        error = failure.message
                        render()
                        return
                    }
                }

                error = ``
                if( key.name === `up` ) row = ( row + rows.length - 1 ) % rows.length
                else if( key.name === `down` || key.name === `tab` ) row = ( row + 1 ) % rows.length
                else if( fixed.includes( current.key ) ) {
                    // Shown for context only
                } else if( current.type === `text` ) {
                    const letters = Array.from( text[ current.key ] )
                    let cursor = cursors[ current.key ]
                    if( key.name === `left` ) cursor = Math.max( 0, cursor - 1 )
                    else if( key.name === `right` ) cursor = Math.min( letters.length, cursor + 1 )
                    else if( key.name === `home` ) cursor = 0
                    else if( key.name === `end` ) cursor = letters.length
                    else if( key.name === `backspace` && cursor ) letters.splice( --cursor, 1 )
                    else if( key.name === `delete` ) letters.splice( cursor, 1 )
                    else if( chars && !key.ctrl && !key.meta && !/[\u0000-\u001f\u007f]/.test( chars ) ) {
                        letters.splice( cursor, 0, ...Array.from( chars ) )
                        cursor += Array.from( chars ).length
                    }
                    text[ current.key ] = letters.join( `` )
                    cursors[ current.key ] = cursor
                } else if( current.type === `cycle` && [ `left`, `right` ].includes( key.name ) ) {
                    const choices = { agent: SUPPORTED_AGENTS, mode: MODES, account: accounts, dns: dns_choices }[ current.key ]
                    state[ current.key ] = cycle( choices, state[ current.key ], key.name === `right` ? 1 : -1 )
                    if( state.mode !== `regular` && !fixed.includes( `clone` ) ) state.clone = false
                } else if( current.type === `expand` && [ `space`, `left`, `right` ].includes( key.name ) ) {
                    open[ current.key ] = key.name === `left` ? false : key.name === `right` ? true : !open[ current.key ]
                } else if( current.type === `env_group` && [ `left`, `right` ].includes( key.name ) ) {
                    if( key.name === `right` ) expanded.add( current.group )
                    else expanded.delete( current.group )
                } else if( current.type === `env_group` && key.name === `space` ) {
                    // A fully picked group clears; anything less picks it whole
                    const { keys } = groups[ current.group ]
                    const pick = box( keys ) !== `x`
                    keys.forEach( name => passed[ name ] = pick )
                } else if( current.type === `env_key` && key.name === `space` ) {
                    passed[ current.name ] = !passed[ current.name ]
                } else if( current.type === `toggle` && key.name === `space` ) {
                    state[ current.key ] = !state[ current.key ]
                    if( current.key === `clone` && state.clone ) state.mode = `regular`
                }
                render()

            }

            input.on( `keypress`, handle_key )
            input.on( `end`, handle_end )
            input.on( `error`, handle_error )
            output.on( `resize`, render )
            render()

        } )
    } finally {
        closed = true
        if( handle_key ) input.removeListener( `keypress`, handle_key )
        if( handle_end ) input.removeListener( `end`, handle_end )
        if( handle_error ) input.removeListener( `error`, handle_error )
        output.removeListener( `resize`, render )
        try {
            if( raw_changed ) input.setRawMode( was_raw )
        } finally {
            if( !was_flowing ) input.pause()
            output.write( `\x1b[?25h\x1b[?1049l` )
        }
    }

}

/**
 * Pick one line with ↑/↓ and Enter; Esc cancels.
 * @param {Object} options
 * @param {string} options.title - Heading above the choices
 * @param {string[]} options.choices - One line per choice
 * @param {NodeJS.ReadStream} [options.input=process.stdin] - Raw-capable TTY
 * @param {NodeJS.WriteStream} [options.output=process.stdout] - Terminal
 * @returns {Promise<number|null>} Chosen index, or null
 */
export const pick_from_list = async ( { title, choices, input = process.stdin, output = process.stdout } ) => {

    let row = 0
    const was_raw = Boolean( input.isRaw )
    const was_flowing = input.readableFlowing === true
    const width = () => Math.max( 1, ( output.columns || 80 ) - 1 )
    const render = () => output.write( `\x1b[H\x1b[2J${ [
        title,
        ``,
        ...choices.map( ( choice, index ) => `${ index === row ? `›` : ` ` } ${ choice }` ),
        ``,
        `↑/↓ move · Enter choose · Esc cancel`,
    ].map( line => Array.from( line ).slice( 0, width() ).join( `` ) ).join( `\r\n` ) }` )

    emitKeypressEvents( input )
    let handle_key
    let handle_end
    try {
        output.write( `\x1b[?1049h\x1b[?25l` )
        input.setRawMode( true )
        input.resume()
        return await new Promise( resolve => {
            handle_end = () => resolve( null )
            handle_key = ( _, key = {} ) => {
                if( key.name === `escape` || key.ctrl && key.name === `c` ) return resolve( null )
                if( key.name === `return` ) return resolve( row )
                if( key.name === `up` ) row = ( row + choices.length - 1 ) % choices.length
                if( key.name === `down` || key.name === `tab` ) row = ( row + 1 ) % choices.length
                render()
            }
            input.on( `keypress`, handle_key )
            input.on( `end`, handle_end )
            render()
        } )
    } finally {
        if( handle_key ) input.removeListener( `keypress`, handle_key )
        if( handle_end ) input.removeListener( `end`, handle_end )
        input.setRawMode( was_raw )
        if( !was_flowing ) input.pause()
        output.write( `\x1b[?25h\x1b[?1049l` )
    }

}

/**
 * Menu switches for a set of launch flags: mode, top toggles, and devices.
 * Every device kind is the Devices switch; a lone kind sits under Advanced.
 * @param {Object} flags - Launch flags, e.g. from flags_from_modifiers
 * @returns {Object} Menu `initial` values
 */
export const menu_switches = flags => ( {
    mode: flags.sandbox ? `sandbox` : flags.mudbox ? `mudbox` : `regular`,
    ...Object.fromEntries( TOGGLES.map( flag => [ flag, Boolean( flags[ flag ] ) ] ) ),
    devices: all_devices( flags ),
    ...Object.fromEntries( DEVICE_NAMES.map( name => [ name, Boolean( flags[ name ] && !all_devices( flags ) ) ] ) ),
    ignore_host_agents_md: Boolean( flags.ignore_host_agents_md ),
    read_transcripts: Boolean( flags.read_transcripts ),
} )

/**
 * Turn a launch-menu choice into the fork command for a parent. The menu
 * shows the complete state, so every switch it leaves off is unset too.
 * @param {Object} parent - Parent session record
 * @param {Object} chosen - parse_args result of the menu (a start command)
 * @returns {Object} Parsed `fork` command
 */
export const fork_command_from_menu = ( parent, chosen ) => {

    const { flags } = chosen
    const regular = !flags.sandbox && !flags.mudbox

    return {
        verb: `fork`,
        agent: chosen.agent,
        session_id: parent.babysit_id,
        flags: {
            ...flags,
            regular,
            // The Clone toggle answers the filesystem question for a regular fork
            clone: regular && flags.clone,
            share: regular && !flags.clone,
            history: true,
            takeover: false,
            unset: FORK_NEGATABLE_FLAGS.filter( flag => !flags[ flag.replaceAll( `-`, `_` ) ] ),
        },
        passthrough: [],
    }

}

/**
 * Launcher fork action: pick a listed session, then adjust the fork in the
 * normal menu, prefilled from the parent (Clone checked when that is the default).
 * @param {Object} [options] - Seams for tests
 * @returns {Promise<Object|null>} Parsed `fork` command, or null when cancelled
 */
export const fork_from_menu = async ( {
    menu = launch_menu,
    pick = pick_from_list,
    list_sessions_fn = list_sessions,
    list_stored_sessions_fn = list_stored_sessions,
} = {} ) => {

    const stored = list_stored_sessions_fn()
    const live = await list_sessions_fn()
    const by_tmux = stored_by_tmux( stored )
    const rows = order_active_sessions( live, stored )
        .map( ( row, index ) => ( { row, number: index + 1, parent: by_tmux.get( row.name ) } ) )
        .filter( ( { parent } ) => parent )
    if( !rows.length ) throw new Error( `No sessions to fork. Start one with babysit <agent>.` )

    const { prefixes } = fork_tree_prefixes( rows.map( ( { row } ) => row ), stored )
    const index = await pick( {
        title: `Fork which session?`,
        choices: rows.map( ( { row, number, parent }, position ) =>
            `${ String( number ).padStart( 2 ) }  ${ prefixes[ position ] }${ parent.name || parent.babysit_id }  ${ parent.agent }${ row.exited ? `  (exited)` : `` }` ),
    } )
    if( index === null ) return null

    const { row, parent } = rows[ index ]
    const inherited = merge_fork_flags( parent, {}, rows.map( ( { parent: { name } } ) => name ).filter( Boolean ) )
    const filesystem = default_fork_filesystem( { parent_live: !row.exited, parent_stuck: Boolean( parent.stuck_at ), flags: inherited } )

    const chosen = await menu( {
        name: inherited.name || ``,
        initial: {
            agent: parent.agent,
            ...menu_switches( inherited ),
            clone: filesystem === `clone`,
            // Shown as the parent's subscription rather than auto, which a fork would not do
            account: has_accounts( parent.agent ) && parent.claude_account || false,
            ...Array.isArray( parent.env_exclude ) && { env_exclude: parent.env_exclude },
            ...parent.dns && { dns: parent.dns },
        },
        submit: `fork`,
    } )
    if( !chosen ) return null

    return fork_command_from_menu( parent, chosen )

}

// Flags a restart takes from the menu: switches, name, ports, log, rc picks, DNS. The rest
// (account, continue prompt, detach) stay the restart's own.
const RESTART_KEYS = [ ...Object.keys( flags_from_modifiers() ), `devices`, `name`, `ports`, `log`, `env_exclude`, `dns`, `mounts` ]

/**
 * Why a restart cannot take these switches, or null. Shared by the terminal
 * menu and the web's restart sheet, checked before the close.
 * @param {Object} session - Stored session
 * @param {Object} flags - Chosen flags
 * @returns {string|null}
 */
export const restart_refusal = ( session, flags ) => {
    // Sandbox mounts no conversation storage, so the resumed agent would start blank
    if( flags.sandbox ) return `Sandbox has no conversation storage; a restart would lose the conversation`
    // Legacy clones carry the path without the modifier
    const clone = Boolean( session.clone_path || session.modifiers?.includes( `clone` ) )
    if( clone && flags.mudbox ) return `A clone session restarts in regular mode (--clone cannot be combined with --mudbox)`
    return null
}

/**
 * The modes a restart resumes with: every switch the menu (or the web's
 * restart sheet) produced, unchecked included.
 * @param {Object} session - Stored session
 * @param {Object} flags - parse_args flags of the chosen launch
 * @returns {Object} Modes for cmd_resume
 */
export const restart_modes = ( session, flags ) => ( {
    ...Object.fromEntries( RESTART_KEYS.map( key => [ key, flags[ key ] ] ) ),
    // Clone cannot change, so the stored value stands (legacy clones lack the modifier)
    clone: flags_from_modifiers( session.modifiers ).clone,
} )

/**
 * Launch menu for `babysit restart`, prefilled with the session as it runs.
 * The agent, the clone workspace and the runtime (host) are fixed, and Sandbox is refused (no
 * conversation storage); everything else may change.
 * @param {Object} session - Stored session
 * @param {Object} [options]
 * @param {string|false} [options.account] - --account typed on the command line
 * @param {Function} [options.menu] - Menu seam
 * @returns {Promise<{ modes: Object, passthrough: string[], account: string|false }|null>} null when cancelled
 */
export const restart_from_menu = async ( session, { account = false, menu = launch_menu } = {} ) => {

    const flags = flags_from_modifiers( session.modifiers )
    const clone = Boolean( session.clone_path || flags.clone )

    const chosen = await menu( {
        name: session.name || ``,
        initial: {
            agent: session.agent,
            ...menu_switches( flags ),
            clone,
            ports: session.ports,
            args: session.launch_spec?.args,
            // An empty log path means the default path, which the menu writes as `on`
            log: session.launch_spec?.log === `` ? true : session.launch_spec?.log,
            account,
            ...Array.isArray( session.env_exclude ) && { env_exclude: session.env_exclude },
            ...session.dns && { dns: session.dns },
        },
        submit: `restart`,
        // Runtime is fixed per conversation
        fixed: [ `agent`, `clone`, `host` ],
        validate: ( { flags: next } ) => {
            const refusal = restart_refusal( session, next )
            if( refusal ) throw new Error( refusal )
        },
    } )
    if( !chosen ) return null

    return {
        modes: restart_modes( session, chosen.flags ),
        passthrough: chosen.passthrough,
        account: chosen.flags.account || false,
    }

}

// Valid `launch:` keys a config file sets; problems warn and fall back to the menu
const read_declared_launch = config => {
    try {
        const { declared, errors } = validate_launch( read_launch_section( config ) )
        errors.forEach( error => log.warn( `${ config }: ${ error }; using the menu default` ) )
        return declared
    } catch {
        // A missing or unparsable file is reported by load_config at launch
        return {}
    }
}

/**
 * Open the launch menu prefilled from a config file's `launch:` section and
 * from the flags typed on the command line (which win).
 * @param {Object} [options]
 * @param {string} [options.name] - Name typed on the command line; wins over the file
 * @param {string|false} [options.config] - Absolute --config file
 * @param {Object} [options.flags] - Flags typed on the command line
 * @param {Function} [options.menu] - Menu seam
 * @returns {Promise<Object|null>} Parsed start command, or null when cancelled
 */
export const launch_from_menu = async ( { name = ``, config = false, flags = {}, menu = launch_menu, fork = fork_from_menu } = {} ) => {

    const declared = config ? read_declared_launch( config ) : {}
    const pick = keys => Object.fromEntries( keys.filter( key => Object.hasOwn( declared, key ) ).map( key => [ key, declared[ key ] ] ) )

    // --devices expands to every device kind when parsed; show it as the one switch the user typed
    const typed_toggles = [ ...TOGGLES, ...ADVANCED_TOGGLES ].filter( flag => flags[ flag ] && !( flags.devices && DEVICE_NAMES.includes( flag ) ) )
    const typed = {
        ...Object.fromEntries( typed_toggles.map( flag => [ flag, true ] ) ),
        ...flags.sandbox ? { mode: `sandbox` } : flags.mudbox ? { mode: `mudbox` } : {},
        ...flags.ports?.length ? { ports: flags.ports } : {},
        ...typeof flags.log === `string` ? { log: flags.log || true } : {},
        ...flags.account ? { account: flags.account } : {},
        ...flags.env_exclude ? { env_exclude: flags.env_exclude } : {},
        ...flags.dns ? { dns: flags.dns } : {},
    }

    const keys = [ `agent`, `mode`, ...TOGGLES, ...ADVANCED_TOGGLES, ...ADVANCED_TEXT ]
    const chosen = await menu( { name: name || declared.name || ``, initial: { ...pick( keys ), ...typed }, fork_key: true } )
    if( !chosen ) return null
    if( chosen.verb === `fork_menu` ) {
        // A typed --mounts (even an empty one) rides into the fork too
        const forked = await fork( { menu } )
        return forked && Array.isArray( flags.mounts ) ? { ...forked, flags: { ...forked.flags, mounts: flags.mounts } } : forked
    }

    // The menu's choice is the whole launch; the account is per launch, not a config key
    const cmd = launch_to_command( command_to_launch( chosen ), { config_path: config || null } )
    // Named mounts have no menu row: typed --mounts rides through
    return { ...cmd, flags: { ...cmd.flags, account: chosen.flags.account, env_exclude: chosen.flags.env_exclude, dns: chosen.flags.dns, mounts: flags.mounts ?? null }, env_picks: chosen.env_picks }

}
