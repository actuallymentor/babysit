import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { effort as codex_effort } from './codex.mjs'
import { effort as opencode_effort } from './opencode.mjs'
import { model as codex_model } from './codex-model.mjs'
import { opencode_catalog, resolve_opencode_model } from './catalog.mjs'
import { terminal_request } from './terminal-client.mjs'
import { agy_catalog, format_agy_catalog, resolve_agy_model } from './agy-catalog.mjs'
import { run_benchmarks, benchmarks_help } from './benchmarks.mjs'

export const effort_help = `Usage: babysit effort [level]
Run inside a managed agent session. Omit level to list supported values.
Changes are session-only. Native terminal controls queue for up to 60s when unsafe.
Use --status <request-id> to inspect a queued result.
OpenCode: 'default' restores the TUI's variant; overrides do not update its footer.
Antigravity: levels depend on the model; 'babysit effort' lists this model's.

Examples:
  babysit effort
  babysit effort high
  babysit effort --status <request-id>`

export const model_help = `Usage: babysit model [model-name]
List models or switch within the current managed agent session.
With no arguments, append the top 35 benchmarks, sorted by intelligence; missing metrics show as —.
Preserves compatible effort, otherwise uses the new model's default.
Terminal controls queue for up to 60s; --status <request-id> reads the result.

${ benchmarks_help }

Examples:
  babysit model
  babysit model sonnet
  babysit model --benchmarks --sort cost --limit 10`

const parse_control = ( args, help ) => {
    if( args.length === 1 && [ `--help`, `-h` ].includes( args[0] ) ) return { help }
    if( args.length === 2 && args[0] === `--status` ) return { status_id: args[1] }
    if( args.length > 1 || args.some( arg => !arg || arg.startsWith( `-` ) ) ) throw new Error( help )
    return { value: args[0] }
}

/** Run the same command from the host CLI and the small container executable. */
export const exit_help = `Usage: babysit exit [--yes] [--status <request-id>]
Ends this session gracefully: the agent quits after its current turn and Babysit cleans up.
Asks for confirmation first; --yes skips the prompt once the user has explicitly asked you to exit.

Examples:
  babysit exit
  babysit exit --yes`

export const EXIT_CONFIRMATION = `You may only exit if the user explicitly told you to do so, not because you are done. Exit? Y/n `

export const stuck_help = `Usage: babysit stuck [--status <request-id>]
Marks this session "stuck" in babysit list until the user types into it.

Example:
  babysit stuck`

// Session-level requests the host monitor applies itself; no agent dialog involved.
const session_request = ( operation, help, args = [] ) => {
    if( args.includes( `--help` ) || args.includes( `-h` ) ) return help
    const status_index = args.indexOf( `--status` )
    if( !process.env.BABYSIT_CONTROL_ID ) throw new Error( `babysit ${ operation } runs inside a managed session` )
    return terminal_request( operation, status_index >= 0 ? { status_id: args[ status_index + 1 ] } : {} )
}

// Prompt on a terminal only. Agent tools hold stdin open or closed without a
// TTY; either way there is nobody to answer, so refuse instead of hanging.
const ask = ( question, { input = process.stdin, output = process.stdout } = {} ) => new Promise( resolve => {
    if( !input.isTTY ) return resolve( null )
    output.write( question )
    const lines = createInterface( { input } )
    let answered = false
    lines.once( `line`, line => {
        answered = true
        lines.close()
        input.unref?.()
        resolve( line.trim() )
    } )
    // Ctrl-D on the terminal: no answer given.
    lines.once( `close`, () => {
        if( !answered ) resolve( null )
    } )
} )

export const run_exit = async ( args, { confirm = ask, request = session_request } = {} ) => {
    const skip = args.includes( `--yes` ) || args.includes( `-y` )
    const passthrough = args.filter( arg => ![ `--yes`, `-y` ].includes( arg ) )
    // A status query must never turn into an exit request: insist on its id.
    const status_index = passthrough.indexOf( `--status` )
    if( status_index >= 0 && !passthrough[ status_index + 1 ] ) throw new Error( exit_help )
    if( skip || status_index >= 0 || passthrough.includes( `--help` ) || passthrough.includes( `-h` ) ) {
        return request( `exit`, exit_help, passthrough )
    }
    const answer = await confirm( EXIT_CONFIRMATION )
    if( answer === null ) throw new Error( `${ EXIT_CONFIRMATION.trim() }\nNo terminal to answer on. If the user explicitly asked you to exit, run: babysit exit --yes` )
    if( ![ ``, `y`, `yes` ].includes( answer.toLowerCase() ) ) throw new Error( `Exit cancelled.` )
    return request( `exit`, exit_help, passthrough )
}

/** Flag this session as blocked on the user. */
export const run_stuck = args => session_request( `stuck`, stuck_help, args )

export const reset_help = `Usage: babysit reset [--status <request-id>]
Clears this session's context and types the configured initial prompt again.
Runs once the current turn ends.

Example:
  babysit reset`

/** Clear the context and resend the initial prompt. */
export const run_reset = args => session_request( `reset`, reset_help, args )

export const ask_help = `Usage: babysit ask "note for your person"
Leaves a note (question, decision, heads-up) for the person who runs this session
and returns at once; keep working. Their answer arrives later as a message that starts
"This is a response to your note". Up to 4000 characters.

Example:
  babysit ask "Should the migration drop the legacy table or keep it read-only?"`

export const ASK_ACKNOWLEDGEMENT = `Noted for your person; keep working.`

/** Leave a non-blocking note for the person; the host files it per repository. */
export const run_ask = async ( args, { request = terminal_request } = {} ) => {
    if( args.includes( `--help` ) || args.includes( `-h` ) ) return ask_help
    const status_index = args.indexOf( `--status` )
    if( !process.env.BABYSIT_CONTROL_ID ) throw new Error( `babysit ask runs inside a managed session` )
    if( status_index >= 0 ) return request( `ask`, { status_id: args[ status_index + 1 ] } )
    const text = args.join( ` ` ).trim()
    if( !text ) throw new Error( ask_help )
    if( text.length > 4_000 ) throw new Error( `babysit ask takes at most 4000 characters` )
    return request( `ask`, { text } )
}

export const artifact_help = `Usage: babysit artifact <file|dir> [--title "Title"] [--ask]
       babysit artifact answers [id]
Publishes a page or files to your person in Babysit Web (thread → Artifacts).
An .html file is a page; a folder with index.html is a site; anything else downloads.
Pages run sandboxed: no cookies or localStorage, use relative URLs; https CDNs work.
Publishing the same path again replaces the previous version.
Up to 50 MB and 2000 files.

--ask  The page collects answers. It saves them with
         parent.postMessage( { type: 'babysit:save', state }, '*' )
       and your person submits; you are then told to run
         babysit artifact answers <id>
       which prints { id, title, status, payload, submitted_at } as JSON.
       Without an id: the newest --ask page of this thread.

Examples:
  babysit artifact report.html --title "Benchmark report"
  babysit artifact ./site --ask
  babysit artifact answers`

/** Publish a file or folder to the web companion; the host copies and serves it. */
export const run_artifact = async ( args, { request = terminal_request, cwd = process.cwd(), exists = existsSync } = {} ) => {
    if( args.includes( `--help` ) || args.includes( `-h` ) ) return artifact_help
    if( !process.env.BABYSIT_CONTROL_ID ) throw new Error( `babysit artifact runs inside a managed session` )

    const status_index = args.indexOf( `--status` )
    if( status_index >= 0 ) {
        if( !args[ status_index + 1 ] ) throw new Error( artifact_help )
        return request( `artifact`, { status_id: args[ status_index + 1 ] } )
    }

    // `answers [id]`: read what the person submitted
    if( args[0] === `answers` ) {
        if( args.length > 2 || args[1] !== undefined && !/^[0-9a-f]{32}$/.test( args[1] ) ) throw new Error( artifact_help )
        return request( `artifact_answers`, { ...args[1] ? { value: args[1] } : {}, wait_ms: 10_000 } )
    }

    let title
    let ask = false
    const paths = []
    for( let index = 0; index < args.length; index++ ) {
        const arg = args[ index ]
        if( arg === `--ask` ) ask = true
        else if( arg === `--title` ) title = args[ ++index ]
        else if( arg.startsWith( `--title=` ) ) title = arg.slice( `--title=`.length )
        else if( arg.startsWith( `-` ) && arg !== `-` ) throw new Error( artifact_help )
        else paths.push( arg )
    }
    if( paths.length !== 1 || title !== undefined && !title.trim() ) throw new Error( artifact_help )
    if( title !== undefined && ( title.length > 200 || /[\x00-\x1f\x7f-\x9f]/.test( title ) ) ) throw new Error( `The title must be one line of at most 200 characters` )

    const path = resolve( cwd, paths[0] )
    if( !exists( path ) ) throw new Error( `No such file or directory: ${ path }` )

    // Copying can take a while: wait up to the request's lifetime for the link
    return request( `artifact`, { path, value: ask ? `ask` : `plain`, ...title !== undefined ? { text: title.trim() } : {}, wait_ms: 62_000 } )
}

export const loop_help = `Usage: babysit loop [--status <request-id>]
Toggles --loop for this session: when idle, Babysit types LOOP.md (or "Keep going").

Example:
  babysit loop`

/** Toggle looping on this session. */
export const run_loop = args => session_request( `loop`, loop_help, args )

export const run_effort = async args => {
    const parsed = parse_control( args, effort_help )
    if( parsed.help ) return parsed.help
    const agent = process.env.BABYSIT_EFFORT_AGENT || process.env.BABYSIT_CONTROL_AGENT
    if( parsed.status_id || [ `claude`, `antigravity` ].includes( agent ) ) return terminal_request( `effort`, parsed )
    if( !process.env.BABYSIT_EFFORT_ENDPOINT ) {
        throw new Error( `Effort control is unavailable. Run this command inside a newly started managed agent session with a supported CLI and model.` )
    }
    switch ( agent ) {
    case `codex`: return codex_effort( parsed.value )
    case `opencode`: return opencode_effort( parsed.value )
    default: throw new Error( `Effort control is unavailable for this agent session.` )
    }
}

/** List or switch models in the caller's agent; never migrate conversations. */
const model_control = async args => {
    const parsed = parse_control( args, model_help )
    if( parsed.help ) return parsed.help
    if( parsed.status_id ) return terminal_request( `model`, parsed )
    const agent = process.env.BABYSIT_EFFORT_AGENT || process.env.BABYSIT_CONTROL_AGENT
    if( agent === `codex` && process.env.BABYSIT_EFFORT_ENDPOINT ) return codex_model( parsed.value )
    if( agent === `opencode` && process.env.BABYSIT_EFFORT_ENDPOINT ) {
        if( parsed.value === undefined ) {
            const { models, current } = await opencode_catalog()
            return [ `OpenCode model: ${ current?.id || `not selected` }. Connected models:`,
                ...models.map( model => `${ model.id } — ${ model.name }; efforts: ${ model.efforts.join( `, ` ) || `default` }` ),
            ].join( `\n` )
        }
        const target = await resolve_opencode_model( parsed.value )
        return terminal_request( `model`, { value: target.id, target } )
    }
    if( agent === `claude` ) return terminal_request( `model`, parsed )
    if( agent === `antigravity` ) {
        if( parsed.value === undefined ) return format_agy_catalog( ( await agy_catalog() ).models )
        const target = await resolve_agy_model( parsed.value )
        return terminal_request( `model`, { value: target.id, target } )
    }
    throw new Error( `Model control is unavailable. Run inside a newly started managed agent session.` )
}

/** Supplement bare model listings without making benchmarks a control dependency. */
export const run_model = async ( args, { control = model_control, benchmarks = run_benchmarks } = {} ) => {
    if( args.includes( `--benchmarks` ) ) return benchmarks( args )
    const result = await control( args )
    if( args.length ) return result
    try {
        return `${ result }\n\n${ await benchmarks( [ `--benchmarks`, `--limit`, `35` ] ) }`
    } catch ( error ) {
        // A missing API key or offline endpoint must not hide available models.
        return `${ result }\n\n${ error.message }`
    }
}
