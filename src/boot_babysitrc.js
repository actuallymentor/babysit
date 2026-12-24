// Imported first by the CLI entry: import-time constants (BABYSIT_HOME,
// BABYSIT_TMUX_SOCKET, ...) must see ~/.babysitrc before their modules load.
import { BABYSITRC_LOADED_ENV, load_babysitrc } from './utils/babysitrc.js'

// Children inherit both the rc and the web settings from the first process
const first_in_tree = !process.env[ BABYSITRC_LOADED_ENV ]

load_babysitrc()

// Web-set Babysit settings win over the rc. Imported only now: its paths
// module reads BABYSIT_HOME at import time, which the rc may have just set
if( first_in_tree ) {
    const { apply_settings } = await import( './settings/store.js' )
    apply_settings()
    // Marked even without an rc, so children keep what this process handed them
    process.env[ BABYSITRC_LOADED_ENV ] = `1`
}
