#!/usr/bin/env node

// A host session's tmux pane runs `babysit __host-entry <abs session dir>`.
// It dispatches before anything else loads: ~/.babysitrc sourcing and
// BABYSIT_HOME resolution (static imports of the CLI) would read the tmux
// server's stale environment. Everything the entry needs is in the session dir.
const [ , , word, session_dir ] = process.argv

if( word === `__host-entry` ) {
    const { host_entry } = await import( './runtime/host/entry.js' )
    await host_entry( session_dir )
} else {
    await import( './cli/main.js' )
}
