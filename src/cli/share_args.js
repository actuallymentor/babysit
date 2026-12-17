/*
 * `babysit share` grammar, kept apart from cli/share.js so the parser stays
 * free of store imports.
 */

import { PUBLIC_EXPIRY_MS } from '../web_bridge/protocol.js'

export const SHARE_USAGE = `Usage: babysit share
       babysit share <number|id> [--for 24h|7d|30d]
       babysit share revoke <number|id>`

const EXPIRIES = Object.keys( PUBLIC_EXPIRY_MS )

/**
 * Parse `babysit share` argv (argv[0] is `share`).
 * @param {string[]} argv - process.argv.slice(2)
 * @returns {Object} `{ verb: 'share', action, selector, expiry, explicit_expiry }`
 */
export const parse_share_args = argv => {

    let expiry = null
    const words = []

    for( let index = 1; index < argv.length; index++ ) {
        const arg = String( argv[ index ] )
        // No unattended mode: a person answers y/N on a terminal, every time
        if( arg === `--yes` || arg === `-y` ) throw new Error( `babysit share always asks y/N on a terminal; there is no --yes` )
        else if( arg === `--for` || arg.startsWith( `--for=` ) ) {
            if( expiry ) throw new Error( `--for given twice\n${ SHARE_USAGE }` )
            expiry = arg.includes( `=` ) ? arg.slice( 6 ) : argv[ ++index ]
            if( !EXPIRIES.includes( expiry ) ) throw new Error( `--for takes ${ EXPIRIES.join( `, ` ) }\n${ SHARE_USAGE }` )
        } else if( arg.startsWith( `-` ) ) throw new Error( `Unknown share option: ${ arg }\n${ SHARE_USAGE }` )
        else words.push( arg )
    }

    const revoke = words[0] === `revoke`
    const [ selector = null, ...extra ] = revoke ? words.slice( 1 ) : words
    if( extra.length || revoke && !selector ) throw new Error( SHARE_USAGE )

    const action = revoke ? `revoke` : selector ? `publicize` : `list`

    // Options that would be silently ignored are refused instead
    if( action === `list` && expiry ) throw new Error( `babysit share (the list) takes no options\n${ SHARE_USAGE }` )
    if( action === `revoke` && expiry ) throw new Error( `revoke takes no --for\n${ SHARE_USAGE }` )

    return { verb: `share`, agent: null, action, selector, expiry: expiry || `7d`, explicit_expiry: Boolean( expiry ), flags: {}, passthrough: [] }

}
