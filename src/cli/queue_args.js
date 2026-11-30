/*
 * `babysit queue` grammar, kept apart from cli/queue.js so the parser stays
 * free of store and tmux imports.
 */

export const QUEUE_USAGE = `Usage: babysit queue <number|id> ["text"] [--at HH:MM] [--repeat] [--interrupt]
       babysit queue <number|id> --list | --remove N | --clear | --pause | --resume
       babysit queue [--list]`

const VALUE_OPTIONS = [ `--at`, `--remove` ]
const SWITCHES = [ `--repeat`, `--interrupt`, `--list`, `--clear`, `--pause`, `--resume` ]

/**
 * Parse `babysit queue` argv (argv[0] is `queue`).
 * @param {string[]} argv - process.argv.slice(2)
 * @returns {Object} `{ verb: 'queue', selector, text, options }`
 */
export const parse_queue_args = argv => {

    const options = {}
    const words = []

    for( let index = 1; index < argv.length; index++ ) {
        const arg = String( argv[ index ] )
        const [ flag, inline ] = arg.startsWith( `--` ) && arg.includes( `=` ) ? [ arg.slice( 0, arg.indexOf( `=` ) ), arg.slice( arg.indexOf( `=` ) + 1 ) ] : [ arg, undefined ]
        if( VALUE_OPTIONS.includes( flag ) ) {
            const value = inline ?? argv[ ++index ]
            if( value === undefined ) throw new Error( `${ flag } needs a value\n${ QUEUE_USAGE }` )
            options[ flag.slice( 2 ) ] = String( value )
        } else if( SWITCHES.includes( flag ) ) options[ flag.slice( 2 ) ] = true
        else if( arg === `--` ) words.push( ...argv.slice( index + 1 ).map( String ) ), index = argv.length
        else if( arg.startsWith( `-` ) && words.length < 1 ) throw new Error( `Unknown queue option: ${ arg }\n${ QUEUE_USAGE }` )
        else words.push( arg )
    }

    const [ selector = null, ...text ] = words
    const actions = [ `list`, `remove`, `clear`, `pause`, `resume` ].filter( key => options[ key ] !== undefined )
    if( actions.length > 1 ) throw new Error( `Choose one of --list, --remove, --clear, --pause, --resume` )
    if( actions.length && text.length ) throw new Error( `--${ actions[ 0 ] } takes no text` )
    if( !selector && actions.some( action => action !== `list` ) ) throw new Error( QUEUE_USAGE )
    if( ( options.at || options.repeat || options.interrupt ) && !text.length ) throw new Error( `--at, --repeat and --interrupt need a text` )
    if( options.repeat && ( options.at || options.interrupt ) ) throw new Error( `--repeat cannot be combined with --at or --interrupt` )

    return { verb: `queue`, agent: null, selector, text: text.join( ` ` ), options, flags: {}, passthrough: [] }

}
