/*
 * `babysit share` grammar, kept apart from cli/share.js so the parser stays
 * free of store imports.
 */

export const SHARE_USAGE = `Usage: babysit share
       babysit share <number|id> [--for 24h|7d|30d] [--yes]
       babysit share revoke <number|id>`

const EXPIRIES = [ `24h`, `7d`, `30d` ]

/**
 * Parse `babysit share` argv (argv[0] is `share`).
 * @param {string[]} argv - process.argv.slice(2)
 * @returns {Object} `{ verb: 'share', action, selector, expiry, yes }`
 */
export const parse_share_args = argv => {

    let expiry = `7d`
    let yes = false
    const words = []

    for( let index = 1; index < argv.length; index++ ) {
        const arg = String( argv[ index ] )
        if( arg === `--yes` || arg === `-y` ) yes = true
        else if( arg === `--for` || arg.startsWith( `--for=` ) ) {
            expiry = arg.includes( `=` ) ? arg.slice( 6 ) : argv[ ++index ]
            if( !EXPIRIES.includes( expiry ) ) throw new Error( `--for takes ${ EXPIRIES.join( `, ` ) }\n${ SHARE_USAGE }` )
        } else if( arg.startsWith( `-` ) ) throw new Error( `Unknown share option: ${ arg }\n${ SHARE_USAGE }` )
        else words.push( arg )
    }

    const revoke = words[0] === `revoke`
    const [ selector = null, ...extra ] = revoke ? words.slice( 1 ) : words
    if( extra.length || revoke && !selector ) throw new Error( SHARE_USAGE )

    const action = revoke ? `revoke` : selector ? `publicize` : `list`
    return { verb: `share`, agent: null, action, selector, expiry, yes, flags: {}, passthrough: [] }

}
