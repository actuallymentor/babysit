/*
 * `babysit web user` grammar, kept apart from cli/web_user.js so the parser
 * stays free of store imports.
 */

export const WEB_USER_USAGE = `Usage: babysit web user list
       babysit web user add [OPTIONS] [--yes]
       babysit web user edit ID|NAME [OPTIONS] [--yes]
       babysit web user invite ID|NAME
       babysit web user disable|enable ID|NAME`

export const WEB_USER_ACTIONS = [ `list`, `add`, `edit`, `invite`, `disable`, `enable` ]

// --option → the field it sets; every grant a colleague can hold has one
export const WEB_USER_OPTIONS = {
    'name': `name`,
    'git-name': `git_name`,
    'git-email': `git_email`,
    'folders': `folders`,
    'devices': `devices`,
    'ports': `ports`,
    'host-env': `env`,
    'rc-names': `rc_names`,
    'mounts': `mounts`,
    'logins': `logins`,
    'session-cap': `session_cap`,
}

// Actions that take a target and the ones that take options
const TARGETED = [ `edit`, `invite`, `disable`, `enable` ]
const WITH_OPTIONS = [ `add`, `edit` ]

/**
 * Parse `babysit web user …` argv (argv[0] is `web`, argv[1] is `user`).
 * Option values stay raw strings; cli/web_user.js validates them.
 * @param {string[]} argv - process.argv.slice(2)
 * @returns {Object} `{ verb: 'web', web_verb: 'user', user_action, user_target, options, flags }`
 */
export const parse_web_user_args = argv => {

    const options = {}
    const words = []
    let yes = false
    let help = false

    for( let index = 2; index < argv.length; index++ ) {

        const arg = String( argv[ index ] )
        if( arg === `--help` || arg === `-h` ) help = true
        else if( arg === `--yes` || arg === `-y` ) yes = true
        else if( arg.startsWith( `--` ) ) {
            const [ name, ...inline ] = arg.slice( 2 ).split( `=` )
            const field = WEB_USER_OPTIONS[ name ]
            if( !field ) throw new Error( `Unknown web user option: ${ arg }\n${ WEB_USER_USAGE }` )
            if( Object.hasOwn( options, field ) ) throw new Error( `--${ name } given twice` )
            const value = inline.length ? inline.join( `=` ) : argv[ ++index ]
            if( value === undefined ) throw new Error( `--${ name } needs a value` )
            options[ field ] = String( value )
        } else if( arg.startsWith( `-` ) ) throw new Error( `Unknown web user option: ${ arg }\n${ WEB_USER_USAGE }` )
        else words.push( arg )

    }

    const flags = { help, yes }
    if( help ) return { verb: `web`, web_verb: `user`, user_action: words[0] || null, user_target: null, options, flags, agent: null, passthrough: [] }

    const [ action = `list`, target = null, ...extra ] = words
    if( !WEB_USER_ACTIONS.includes( action ) ) throw new Error( `Unknown web user command: ${ action }\n${ WEB_USER_USAGE }` )
    if( extra.length ) throw new Error( `Unknown web user argument: ${ extra[0] }\n${ WEB_USER_USAGE }` )
    if( TARGETED.includes( action ) && !target ) throw new Error( `babysit web user ${ action } needs an ID or NAME` )
    if( !TARGETED.includes( action ) && target ) throw new Error( `Unknown web user argument: ${ target }\n${ WEB_USER_USAGE }` )
    if( !WITH_OPTIONS.includes( action ) && ( Object.keys( options ).length || yes ) ) throw new Error( `babysit web user ${ action } takes no options` )

    return { verb: `web`, web_verb: `user`, user_action: action, user_target: target, options, flags, agent: null, passthrough: [] }

}
