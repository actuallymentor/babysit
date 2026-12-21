import { realpathSync, statSync } from 'fs'
import { homedir } from 'os'
import { isAbsolute, join, resolve } from 'path'
import { createInterface } from 'readline/promises'

import { DEVICE_NAMES } from '../devices/kinds.js'
import { nested_launch } from '../mounts/store.js'
import { read_babysitrc_groups } from '../utils/babysitrc.js'
import { read_web_roots } from '../web_host/authorize.js'
import { grantable_logins, grantable_mounts, guarded_paths, profile_problem, save_user_profile, set_user_disabled } from '../web_host/users.js'
import { public_origin } from '../control/artifact.js'
import { web_bridge_initialized } from '../web_bridge/bridge.js'
import { disable_effects } from '../users/sessions.js'
import { EMPTY_GRANTS, read_users } from '../users/store.js'
import { form_menu } from './form.js'
import { cmd_freeze } from './freeze.js'

/*
 * `babysit web user list|add|edit|invite|disable|enable`: the admin's CLI for
 * Babysit Web colleagues (src/users). add and edit ask every option, show a
 * summary, then save. Scripts pass the same options as flags with --yes.
 * Every write and every check goes through the web console's own functions
 * (src/web_host/users.js), so both accept exactly the same profiles; this
 * file only turns option strings into fields and prints.
 */

// Shapes of the comma lists the options take
const list_of = value => String( value ?? `` ).split( `,` ).map( item => item.trim() ).filter( Boolean )
const yes_no = ( value, option ) => {
    if( /^(y|yes|true|1)$/i.test( value ) ) return true
    if( /^(n|no|false|0|)$/i.test( value ) ) return false
    throw new Error( `--${ option } takes yes or no` )
}

/**
 * Everything the options are checked against, read once per command.
 * @param {Object} [seams] - roots, guarded, mounts, logins, rc_names, home
 * @returns {Object} `{ roots, guarded, mounts, logins, rc_names, home }`
 */
export const grant_choices = ( {
    roots = () => read_web_roots().roots,
    guarded = () => guarded_paths(),
    mounts = grantable_mounts,
    logins = grantable_logins,
    rc_names = () => read_babysitrc_groups().flatMap( group => group.keys ),
    home = homedir(),
} = {} ) => ( {
    roots: roots(),
    guarded: guarded(),
    mounts: mounts(),
    logins: logins(),
    rc_names: rc_names(),
    home,
} )

// What save_user_profile / profile_problem check against, from the choices
const checks_of = ( { roots, guarded, mounts, logins } ) => ( { roots, guarded, mounts, logins } )

/**
 * One granted folder as typed (absolute or ~/…), turned into its realpath.
 * Whether it may be granted (web roots, Babysit's own paths, ~/.agents) is
 * the shared check's call (grant_problem).
 * @param {string} entry - Folder as typed
 * @param {Object} choices - From grant_choices (`home`)
 * @returns {string} Realpath
 */
export const validate_folder = ( entry, { home } ) => {

    const typed = entry.startsWith( `~/` ) || entry === `~` ? join( home, entry.slice( 1 ) ) : entry
    if( !isAbsolute( typed ) ) throw new Error( `Folder ${ entry }: use an absolute path or ~/…` )

    try {
        const real = realpathSync( resolve( typed ) )
        if( !statSync( real ).isDirectory() ) throw new Error( `not a folder` )
        return real
    } catch {
        throw new Error( `Folder ${ entry } does not exist` )
    }

}

/**
 * Turn option strings into a user's fields; options left out keep `current`.
 * Then the shared check (profile_problem), so a bad pick fails on the form.
 * @param {Object} raw - `{ field: string }` from flags or the form
 * @param {Object} current - The user as it stands (EMPTY_GRANTS for a new one)
 * @param {Object} choices - From grant_choices
 * @param {Object[]} [others] - Every other colleague, for the name clash
 * @returns {Object} `{ name, git_name, git_email, grants }`
 */
export const apply_options = ( raw, current, choices, others = [] ) => {

    const has = field => Object.hasOwn( raw, field )
    const grants = { ...current.grants }

    if( has( `folders` ) ) grants.folders = [ ...new Set( list_of( raw.folders ).map( entry => validate_folder( entry, choices ) ) ) ]
    if( has( `devices` ) ) grants.devices = list_of( raw.devices ).filter( name => name !== `none` )
    if( has( `ports` ) ) grants.ports = yes_no( raw.ports, `ports` )
    if( has( `env` ) ) grants.env = yes_no( raw.env, `env` )
    if( has( `rc_names` ) ) grants.rc_names = list_of( raw.rc_names )

    if( has( `mounts` ) ) grants.mounts = list_of( raw.mounts ).map( entry => {
        const [ mount, access = `ro` ] = entry.split( `:` )
        if( ![ `ro`, `rw` ].includes( access ) ) throw new Error( `Mount ${ entry }: use NAME, NAME:ro or NAME:rw` )
        return { name: mount, writable: access === `rw` }
    } )

    if( has( `logins` ) ) grants.logins = list_of( raw.logins )

    if( has( `session_cap` ) ) {
        const cap = Number( raw.session_cap )
        if( !/^\d+$/.test( raw.session_cap.trim() ) || !Number.isInteger( cap ) ) throw new Error( `--session-cap takes a whole number` )
        grants.session_cap = cap
    }

    const fields = {
        name: has( `name` ) ? raw.name.trim() : current.name,
        git_name: has( `git_name` ) ? raw.git_name.trim() : current.git_name,
        git_email: has( `git_email` ) ? raw.git_email.trim() : current.git_email,
        grants,
    }

    const problem = profile_problem( fields, { others, ...checks_of( choices ) } )
    if( problem ) throw new Error( problem )
    return fields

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
        `Host env:     ${ options.env }`,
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
const ask_options = ( current, choices, { form, title, others } ) => {

    const shown = list => list.length ? list.join( `, ` ) : `none`
    const fields = [
        { key: `name`, label: `Name`, hint: `shown in the web app` },
        { key: `git_name`, label: `Git name`, hint: `commits are authored as this` },
        { key: `git_email`, label: `Git email`, hint: `commit email` },
        { key: `folders`, label: `Folders`, hint: `comma list of repos under the web roots` },
        { key: `devices`, label: `Devices`, hint: DEVICE_NAMES.join( `, ` ) },
        { key: `ports`, label: `Ports`, hint: `yes or no` },
        { key: `env`, label: `Host env`, hint: `yes or no: your GitHub login (GH_TOKEN, gh) reaches their sessions` },
        { key: `rc_names`, label: `rc variables`, hint: `~/.babysitrc names they get` },
        { key: `mounts`, label: `Mounts`, hint: `NAME:ro or NAME:rw` },
        { key: `logins`, label: `Logins`, hint: `agent logins and Claude accounts` },
        { key: `session_cap`, label: `Session cap`, hint: `running sessions at once` },
    ]
    const values = as_options( current )

    return form( {
        title,
        fields: fields.map( field => ( { ...field, value: values[ field.key ] } ) ),
        validate: raw => apply_options( raw, current, choices, others ),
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
        set_user_disabled( id, action === `disable`, store )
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
        const { id, name, git_name, git_email, disabled } = find_target( users, target )
        if( disabled ) throw new Error( `${ name } is disabled; babysit web user enable ${ id } first` )
        // An edit with no grants keeps them; the old sign-in key goes too, so a leaked key stops working at once
        const { invite } = save_user_profile( { id, name, git_name, git_email }, { invite: true, roots: [], store, now } )
        print( `New invite for ${ name }; their sign-in key and any earlier invite link stop working.` )
        invite_lines( invite, origin() ).forEach( line => print( line ) )
        return 0
    }

    // add / edit: every option asked (or given as flags with --yes), then a summary
    const current = action === `edit`
        ? find_target( users, target )
        : { id: null, name: ``, git_name: ``, git_email: ``, grants: { ...EMPTY_GRANTS } }
    const known = choices()
    const others = users.filter( user => user.id !== current.id )
    const ask = interactive && !cmd.flags.yes

    const raw = ask
        ? await ask_options( current, known, { form, title: action === `add` ? `New Babysit Web colleague` : `Edit ${ current.name }`, others } )
        : cmd.options
    if( !raw ) {
        print( `Cancelled; nothing changed.` )
        return 1
    }

    const fields = apply_options( raw, current, known, others )

    user_summary( { ...current, ...fields } ).forEach( line => print( line ) )
    if( !fields.grants.folders.length ) print( `No folders yet: they can sign in but not start sessions.` )
    if( ask && !await confirm( `Save ${ fields.name }? [y/N] ` ) ) {
        print( `Cancelled; nothing changed.` )
        return 1
    }

    // The web console's own save: same checks again, under the users lock
    const saving = { roots: known.roots, guarded: known.guarded, mounts: known.mounts, logins: known.logins, store, now }
    if( action === `edit` ) {
        save_user_profile( { id: current.id, ...fields }, saving )
        print( `Saved ${ fields.name }; their next launch uses the new grants.` )
        return 0
    }

    const { user, invite } = save_user_profile( fields, saving )
    print( `Added ${ fields.name } (${ user.id }).` )
    invite_lines( invite, origin() ).forEach( line => print( line ) )
    return 0

}
