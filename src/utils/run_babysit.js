import { spawn } from 'node:child_process'

// Colors and cursor moves in the child's output
const ESCAPE_SEQUENCE_ALL = /\x1b\[[\d;]*[A-Za-z]/g

/**
 * How to run this very babysit again: the compiled binary alone, or the
 * runtime plus its script. Bun-compiled binaries put a synthetic /$bunfs path
 * in argv[1]; node and bun put the script there.
 * @returns {string[]} Command prefix
 */
export const self_command = () => {
    const script = process.argv[1] || ``
    const compiled = script.startsWith( `/$bunfs` ) || script === ``
    return compiled ? [ process.execPath ] : [ process.execPath, script ]
}

/**
 * Run a babysit command in the background, detached so it outlives its caller
 * (a restart takes minutes and kills the monitor that asked for it). Output is
 * collected, not shown; its first line is the result (errors lead, stack frames follow).
 * Shared by `babysit watch` shortcuts and web bridge actions.
 * @param {string[]} args - babysit arguments
 * @returns {Promise<{ ok: boolean, out: string }>}
 */
export const run_babysit = args => new Promise( resolve => {

    const [ command, ...prefix ] = self_command()
    const child = spawn( command, [ ...prefix, ...args ], { detached: true, stdio: [ `ignore`, `pipe`, `pipe` ] } )

    let output = ``
    const collect = chunk => output += chunk
    child.stdout.on( `data`, collect )
    child.stderr.on( `data`, collect )
    child.on( `error`, error => resolve( { ok: false, out: error.message } ) )
    child.on( `close`, code => resolve( { ok: code === 0, out: output.replace( ESCAPE_SEQUENCE_ALL, `` ).trim().split( `\n` )[0] || `` } ) )
    child.unref()

} )
