/*
 * `babysit share` grammar, kept apart from cli/share.js so the parser stays
 * free of store imports.
 */

import { PUBLIC_EXPIRY_MS } from '../web_bridge/protocol.js'

export const SHARE_USAGE = `Usage: babysit share
       babysit share <number|id> [--for 24h|7d|30d] [--password]
       babysit share password <number|id>
       babysit share revoke <number|id>`

const EXPIRIES = Object.keys( PUBLIC_EXPIRY_MS )

/**
 * Parse `babysit share` argv (argv[0] is `share`).
 * @param {string[]} argv - process.argv.slice(2)
 * @returns {Object} `{ verb: 'share', action, selector, expiry, explicit_expiry, password }`
 */
export const parse_share_args = argv => {

    let expiry = null
    let password = false
    const words = []

    for( let index = 1; index < argv.length; index++ ) {
        const arg = String( argv[ index ] )
        // No unattended mode: a person answers y/N on a terminal, every time
        if( arg === `--yes` || arg === `-y` ) throw new Error( `babysit share always asks y/N on a terminal; there is no --yes` )
        else if( arg === `--for` || arg.startsWith( `--for=` ) ) {
            if( expiry ) throw new Error( `--for given twice\n${ SHARE_USAGE }` )
            expiry = arg.includes( `=` ) ? arg.slice( 6 ) : argv[ ++index ]
            if( !EXPIRIES.includes( expiry ) ) throw new Error( `--for takes ${ EXPIRIES.join( `, ` ) }\n${ SHARE_USAGE }` )
        } else if( arg === `--password` ) password = true
        // On the command line it would land in the shell history
        else if( arg.startsWith( `--password=` ) ) throw new Error( `--password takes no value: Babysit makes one and shows it once\n${ SHARE_USAGE }` )
        else if( arg.startsWith( `-` ) ) throw new Error( `Unknown share option: ${ arg }\n${ SHARE_USAGE }` )
        else words.push( arg )
    }

    const verb = [ `revoke`, `password` ].find( word => word === words[0] )
    const [ selector = null, ...extra ] = verb ? words.slice( 1 ) : words
    if( extra.length || verb && !selector ) throw new Error( SHARE_USAGE )

    const action = verb || ( selector ? `publicize` : `list` )

    // Options that would be silently ignored are refused instead
    if( action === `list` && ( expiry || password ) ) throw new Error( `babysit share (the list) takes no options\n${ SHARE_USAGE }` )
    if( verb && ( expiry || password ) ) throw new Error( `${ verb } takes no --for or --password\n${ SHARE_USAGE }` )

    return { verb: `share`, agent: null, action, selector, expiry: expiry || `7d`, explicit_expiry: Boolean( expiry ), password, flags: {}, passthrough: [] }

}
