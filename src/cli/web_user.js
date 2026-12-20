import { realpathSync, statSync } from 'fs'
import { homedir } from 'os'
import { isAbsolute, join, relative, resolve } from 'path'
import { createInterface } from 'readline/promises'

import { SUPPORTED_AGENTS } from '../agents/index.js'
import { DEVICE_NAMES } from '../devices/kinds.js'
import { nested_launch, protected_paths, read_mounts } from '../mounts/store.js'
import { read_babysitrc_groups } from '../utils/babysitrc.js'
import { AGENTS_DIR } from '../utils/paths.js'
import { read_web_roots } from '../web_host/authorize.js'
import { public_origin } from '../control/artifact.js'
import { web_bridge_initialized } from '../web_bridge/bridge.js'
import { disable_effects } from '../users/sessions.js'
import { EMPTY_GRANTS, new_invite, new_user_id, read_users, write_users } from '../users/store.js'
import { DEFAULT_ACCOUNT, list_claude_accounts } from './claude_accounts.js'
import { form_menu } from './form.js'
import { cmd_freeze } from './freeze.js'

/*
 * `babysit web user list|add|edit|invite|disable|enable`: the admin's CLI for
 * Babysit Web colleagues (src/users). add and edit ask every option, show a
 * summary, then write users.json. Scripts pass the same options as flags with
 * --yes. Trusted colleagues: the checks here stop typos and accidents.
 */

// Shapes of the comma lists the options take
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
const list_of = value => String( value ?? `` ).split( `,` ).map( item => item.trim() ).filter( Boolean )
const yes_no = ( value, option ) => {
    if( /^(y|yes|true|1)$/i.test( value ) ) return true
    if( /^(n|no|false|0|)$/i.test( value ) ) return false
    throw new Error( `--${ option } takes yes or no` )
}

// `a` is `b` or sits below it
const within = ( a, b ) => {
    const rel = relative( b, a )
    return rel === `` || !rel.startsWith( `..` ) && !isAbsolute( rel )
}

/**
 * Everything the options are checked against, read once per command.
 * @param {Object} [seams] - roots, protect, agents_dir, mounts, logins, rc_names, home
 * @returns {Object}
 */
export const grant_choices = ( {
    roots = () => read_web_roots().roots,
    protect = () => protected_paths(),
    agents_dir = AGENTS_DIR,
    mounts = () => read_mounts().mounts.map( mount => mount.name ),
    logins = () => [ ...new Set( [ DEFAULT_ACCOUNT, ...list_claude_accounts().map( account => account.name ), ...SUPPORTED_AGENTS.filter( name => name !== `claude` ) ] ) ],
    rc_names = () => read_babysitrc_groups().flatMap( group => group.keys ),
    home = homedir(),
} = {} ) => ( {
    roots: roots(),
    protect: protect(),
    agents_dir,
    mounts: mounts(),
    logins: logins(),
    rc_names: rc_names(),
    home,
} )

/**
 * One granted folder: real, under web.roots, clear of Babysit's own paths
 * and of ~/.agents (colleagues get that read-only, never as a repo).
 * @param {string} entry - Folder as typed (absolute or ~/…)
 * @param {Object} choices - From grant_choices
 * @returns {string} Realpath
 */
export const validate_folder = ( entry, { roots, protect, agents_dir, home } ) => {

    const typed = entry.startsWith( `~/` ) || entry === `~` ? join( home, entry.slice( 1 ) ) : entry
    if( !isAbsolute( typed ) ) throw new Error( `Folder ${ entry }: use an absolute path or ~/…` )

    let real
    try {
        real = realpathSync( resolve( typed ) )
        if( !statSync( real ).isDirectory() ) throw new Error( `not a folder` )
    } catch {
        throw new Error( `Folder ${ entry } does not exist` )
    }

    if( !roots.some( root => within( real, root ) ) ) throw new Error( `Folder ${ entry } is outside the web roots (babysit web roots)` )

    const agents_real = ( () => {
        try {
            return realpathSync( agents_dir )
        } catch {
            return agents_dir
        }
    } )()
    const clash = [ ...protect, agents_dir, agents_real ].find( path => within( real, path ) || within( path, real ) )
    if( clash ) throw new Error( `Folder ${ entry } overlaps ${ clash }, which colleagues never get` )

    return real

}

/**
 * Turn option strings into a user's fields; options left out keep `current`.
 * @param {Object} raw - `{ field: string }` from flags or the form
 * @param {Object} current - The user as it stands (EMPTY_GRANTS for a new one)
 * @param {Object} choices - From grant_choices
 * @returns {Object} `{ name, git_name, git_email, grants }`
 */
export const apply_options = ( raw, current, choices ) => {

    const has = field => Object.hasOwn( raw, field )
    const grants = { ...current.grants }

    const name = has( `name` ) ? raw.name.trim() : current.name
    if( !name ) throw new Error( `A colleague needs a name` )

    const git_email = has( `git_email` ) ? raw.git_email.trim() : current.git_email
    if( git_email && !/^[^\s@]+@[^\s@]+$/.test( git_email ) ) throw new Error( `Git email ${ git_email } does not look like an email address` )

    if( has( `folders` ) ) grants.folders = [ ...new Set( list_of( raw.folders ).map( entry => validate_folder( entry, choices ) ) ) ]

    if( has( `devices` ) ) {
        grants.devices = list_of( raw.devices ).filter( name => name !== `none` )
        const unknown = grants.devices.find( name => !DEVICE_NAMES.includes( name ) )
        if( unknown ) throw new Error( `Unknown device kind ${ unknown }; pick from ${ DEVICE_NAMES.join( `, ` ) }` )
    }

    if( has( `ports` ) ) grants.ports = yes_no( raw.ports, `ports` )
    if( has( `env` ) ) grants.env = yes_no( raw.env, `env` )

    if( has( `rc_names` ) ) {
        grants.rc_names = list_of( raw.rc_names )
        const bad = grants.rc_names.find( key => !ENV_NAME.test( key ) )
        if( bad ) throw new Error( `${ bad } is not a variable name` )
    }

    if( has( `mounts` ) ) grants.mounts = list_of( raw.mounts ).map( entry => {
        const [ mount, access = `ro` ] = entry.split( `:` )
        if( !choices.mounts.includes( mount ) ) throw new Error( `Unknown mount ${ mount } (babysit mounts)` )
        if( ![ `ro`, `rw` ].includes( access ) ) throw new Error( `Mount ${ entry }: use NAME, NAME:ro or NAME:rw` )
        return { name: mount, writable: access === `rw` }
    } )

    if( has( `logins` ) ) {
        grants.logins = list_of( raw.logins )
        const unknown = grants.logins.find( login => !choices.logins.includes( login ) )
        if( unknown ) throw new Error( `Unknown login ${ unknown }; pick from ${ choices.logins.join( `, ` ) }` )
    }

    if( has( `session_cap` ) ) {
        const cap = Number( raw.session_cap )
        if( !/^\d+$/.test( raw.session_cap.trim() ) || !Number.isInteger( cap ) ) throw new Error( `--session-cap takes a whole number` )
        grants.session_cap = cap
    }

    return {
        name,
        git_name: has( `git_name` ) ? raw.git_name.trim() : current.git_name,
        git_email,
        grants,
    }

}

// A user's fields as the option strings the form edits
const as_options = ( { name, git_name, git_email, grants } ) => ( {
    name,
    git_name,
    git_email,
    folders: grants.folders.join( `, ` ),
    devices: grants.devices.join( `, ` ),
    ports: grants.ports ? `yes` : `no`,
    env: grants.env ? `yes` : `no`,
    rc_names: grants.rc_names.join( `, ` ),
    mounts: grants.mounts.map( mount => `${ mount.name }:${ mount.writable ? `rw` : `ro` }` ).join( `, ` ),
    logins: grants.logins.join( `, ` ),
    session_cap: String( grants.session_cap ),
} )

/**
 * What a colleague holds, one line per option.
 * @param {Object} user - Normalised user
 * @returns {string[]}
 */
export const user_summary = user => {
    const none = list => list.length ? list : `none`
    const options = as_options( user )
    return [
        `Name:         ${ user.name }${ user.id ? `  (${ user.id })` : `` }`,
        `Git identity: ${ user.git_name || user.name } <${ user.git_email || `no email` }>`,
        `Folders:      ${ none( options.folders ) }`,
        `Devices:      ${ none( options.devices ) }`,
        `Ports:        ${ options.ports }`,
        `Env values:   ${ options.env }`,
        `rc variables: ${ none( options.rc_names ) }`,
        `Mounts:       ${ none( options.mounts ) }`,
        `Logins:       ${ none( options.logins ) }`,
        `Session cap:  ${ options.session_cap }`,
    ]
}

/**
 * Ask every option on one form, prefilled with what the colleague holds now.
 * @param {Object} current - User fields
 * @param {Object} choices - From grant_choices
 * @param {Object} seams - `form`
 * @returns {Promise<Object|null>} Option strings, or null when cancelled
 */
const ask_options = ( current, choices, { form, title } ) => {

    const shown = list => list.length ? list.join( `, ` ) : `none`
    const fields = [
        { key: `name`, label: `Name`, hint: `shown in the web app` },
        { key: `git_name`, label: `Git name`, hint: `commits are authored as this` },
        { key: `git_email`, label: `Git email`, hint: `commit email` },
        { key: `folders`, label: `Folders`, hint: `comma list of repos under the web roots` },
        { key: `devices`, label: `Devices`, hint: DEVICE_NAMES.join( `, ` ) },
        { key: `ports`, label: `Ports`, hint: `yes or no` },
        { key: `env`, label: `Env values`, hint: `yes or no` },
        { key: `rc_names`, label: `rc variables`, hint: `~/.babysitrc names they get` },
        { key: `mounts`, label: `Mounts`, hint: `NAME:ro or NAME:rw` },
        { key: `logins`, label: `Logins`, hint: `agent logins and Claude accounts` },
        { key: `session_cap`, label: `Session cap`, hint: `running sessions at once` },
    ]
    const values = as_options( current )

    return form( {
        title,
        fields: fields.map( field => ( { ...field, value: values[ field.key ] } ) ),
        validate: raw => apply_options( raw, current, choices ),
        submit: `review`,
        notes: [
            `Web roots:    ${ shown( choices.roots ) }`,
            `rc variables: ${ shown( choices.rc_names ) }`,
            `Mounts:       ${ shown( choices.mounts ) }`,
            `Logins:       ${ shown( choices.logins ) }`,
        ],
    } )

}

/**
 * Ask y/N on the terminal.
 * @param {string} question - Ends in [y/N]
 * @returns {Promise<boolean>}
 */
const confirm_save = async question => {
    const rl = createInterface( { input: process.stdin, output: process.stdout } )
    try {
        return /^y(es)?$/i.test( ( await rl.question( question ) ).trim() )
    } finally {
        rl.close()
    }
}

/**
 * The invite link line(s): always the path, plus the full URL when the
 * web's public origin is known.
 * @param {string} invite - Plaintext invite
 * @param {string|null} origin - Public origin
 * @returns {string[]}
 */
export const invite_lines = ( invite, origin ) => [
    `Invite link (shown once, valid 7 days): ${ origin ? `${ origin }/invite#${ invite }` : `/invite#${ invite }` }`,
    ...origin ? [] : [ `Prefix it with your Babysit Web address.` ],
]

/**
 * The colleague an ID or name points at.
 * @param {Object[]} users - Every colleague
 * @param {string} target - Id or name (case-insensitive)
 * @returns {Object}
 */
export const find_target = ( users, target ) => {
    const match = users.find( user => user.id === target ) || users.filter( user => user.name.toLowerCase() === target.toLowerCase() )
    if( !Array.isArray( match ) ) return match
    if( match.length === 1 ) return match[0]
    throw new Error( match.length ? `Several colleagues are named ${ target }; use the id` : `No colleague ${ target } (babysit web user list)` )
}

/**
 * Stop a disabled colleague's work, as the web console does: queues paused,
 * scheduled wakes cleared (src/users/sessions.js), and every running launch
 * frozen right here (the CLI runs on the host). A launch that can't freeze
 * (no container yet) is counted, never fatal.
 * @param {string} id - Colleague id
 * @param {Object} [seams] - `effects` (disable_effects), `freeze` (cmd_freeze)
 * @returns {Promise<{ running: number, frozen: number }>}
 */
export const stop_colleague_work = async ( id, { effects = disable_effects, freeze = cmd_freeze } = {} ) => {
    const running = await effects( id )
    let frozen = 0
    for( const { babysit_id } of running ) {
        try {
            if( await freeze( { verb: `freeze`, session_ids: [ babysit_id ] }, { print: () => {} } ) === 0 ) frozen += 1
        } catch {
            // Gone or not freezable yet; the disabled flag already stops anything new
        }
    }
    return { running: running.length, frozen }
}

// One status word per colleague
const status_of = ( user, now ) => user.disabled ? `disabled`
    : user.token_sha256 ? `active`
        : user.invite_expires_at && Date.parse( user.invite_expires_at ) > now ? `invited` : `invite expired`

/**
 * `babysit web user …`
 * @param {Object} cmd - From parse_web_user_args
 * @param {Object} [seams] - print, store ({ path, lock_dir }), choices, form, confirm, nested, initialized, stop_work, origin, interactive, now
 * @returns {Promise<number>} Exit code
 */
export const cmd_web_user = async ( cmd, {
    print = console.log,
    store = {},
    choices = grant_choices,
    form = form_menu,
    confirm = confirm_save,
    nested = nested_launch(),
    initialized = () => web_bridge_initialized(),
    stop_work = stop_colleague_work,
    origin = () => public_origin(),
    interactive = Boolean( process.stdin.isTTY && process.stdout.isTTY ),
    now = Date.now,
} = {} ) => {

    const { user_action: action, user_target: target } = cmd
    const users = read_users( store )

    if( action === `list` ) {
        if( !users.length ) {
            print( `No colleagues. Add one with: babysit web user add` )
            return 0
        }
        const width = Math.max( ...users.map( user => user.name.length ) )
        for( const user of users ) print( `${ user.id }  ${ user.name.padEnd( width ) }  ${ status_of( user, now() ).padEnd( 14 ) }  ${ user.grants.folders.join( `, ` ) || `no folders` }` )
        return 0
    }

    // users.json lives under the web bridge, which a session never sees
    if( nested ) throw new Error( `Babysit Web users are managed on the host only; run babysit web user ${ action } outside a session` )
    if( !initialized() ) throw new Error( `Babysit Web is not set up on this host; run babysit web init first` )

    if( action === `disable` || action === `enable` ) {
        const { id, name } = find_target( users, target )
        write_users( list => list.map( user => user.id === id ? { ...user, disabled: action === `disable` } : user ), store )
        if( action === `enable` ) {
            print( `Enabled ${ name }. Paused queues and frozen sessions stay as they are.` )
            return 0
        }
        // The same half as the web console's disable: their running work stops too
        const { running, frozen } = await stop_work( id )
        const sessions = count => `${ count } running session${ count === 1 ? `` : `s` }`
        print( `Disabled ${ name }: they can no longer sign in or start sessions; queues paused, wakes cleared.` )
        if( running ) print( `Froze ${ frozen } of ${ sessions( running ) }${ frozen < running ? `; close the rest with babysit close` : `` }.` )
        return 0
    }

    if( action === `invite` ) {
        const { id, name, disabled } = find_target( users, target )
        if( disabled ) throw new Error( `${ name } is disabled; babysit web user enable ${ id } first` )
        const { invite, invite_sha256, invite_expires_at } = new_invite( { now } )
        // The old sign-in key goes too, so a leaked key stops working at once
        write_users( list => list.map( user => user.id === id ? { ...user, invite_sha256, invite_expires_at, token_sha256: null } : user ), store )
        print( `New invite for ${ name }; their sign-in key and any earlier invite link stop working.` )
        invite_lines( invite, origin() ).forEach( line => print( line ) )
        return 0
    }

    // add / edit: every option asked (or given as flags with --yes), then a summary
    const current = action === `edit`
        ? find_target( users, target )
        : { id: null, name: ``, git_name: ``, git_email: ``, grants: { ...EMPTY_GRANTS } }
    const known = choices()
    const ask = interactive && !cmd.flags.yes

    const raw = ask
        ? await ask_options( current, known, { form, title: action === `add` ? `New Babysit Web colleague` : `Edit ${ current.name }` } )
        : cmd.options
    if( !raw ) {
        print( `Cancelled; nothing changed.` )
        return 1
    }

    const fields = apply_options( raw, current, known )
    const clash = users.find( user => user.id !== current.id && user.name.toLowerCase() === fields.name.toLowerCase() )
    if( clash ) throw new Error( `${ clash.id } is already named ${ clash.name }; pick another name` )

    user_summary( { ...current, ...fields } ).forEach( line => print( line ) )
    if( !fields.grants.folders.length ) print( `No folders yet: they can sign in but not start sessions.` )
    if( ask && !await confirm( `Save ${ fields.name }? [y/N] ` ) ) {
        print( `Cancelled; nothing changed.` )
        return 1
    }

    if( action === `edit` ) {
        write_users( list => list.map( user => user.id === current.id ? { ...user, ...fields } : user ), store )
        print( `Saved ${ fields.name }; their next launch uses the new grants.` )
        return 0
    }

    const { invite, invite_sha256, invite_expires_at } = new_invite( { now } )
    const id = new_user_id()
    write_users( list => [ ...list, { id, ...fields, disabled: false, created_at: new Date( now() ).toISOString(), token_sha256: null, invite_sha256, invite_expires_at } ], store )
    print( `Added ${ fields.name } (${ id }).` )
    invite_lines( invite, origin() ).forEach( line => print( line ) )
    return 0

}
