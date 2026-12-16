#!/usr/bin/env node

// A host session's tmux pane runs `babysit __host-entry <abs session dir>`.
// It dispatches before anything else loads: ~/.babysitrc sourcing and
// BABYSIT_HOME resolution (static imports of the CLI) would read the tmux
// server's stale environment. Everything the entry needs is in the session dir.
const [ , , word, session_dir ] = process.argv

if( word === `__host-entry` ) {
    const { host_entry } = await import( './runtime/host/entry.js' )
    await host_entry( session_dir )
} else if( process.argv.length === 3 && ( word === `--version` || word === `-v` ) ) {
    // Fast-path metadata flags before loading the full CLI module graph
    const { default: pkg } = await import( '../package.json', { with: { type: 'json' } } )
    console.log( `babysit v${ pkg.version }` )
} else if( process.argv.length === 3 && word === `mode` ) {
    // `babysit mode` is called frequently by scripts and skills; avoid loading CLI handlers
    const { detect_mode } = await import( './utils/platform.js' )
    console.log( detect_mode() )
} else {
    await import( './cli/main.js' )
}
