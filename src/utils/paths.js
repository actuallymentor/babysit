import { isAbsolute, join, normalize } from 'path'
import { homedir } from 'os'
import { mkdirSync } from 'fs'

/**
 * Resolve host state independently of the working directory, including at boot.
 * @param {string} [home] - Account home used for the default
 * @param {string} [value] - BABYSIT_HOME override; empty uses the default
 * @returns {string} Absolute state directory
 */
export const resolve_babysit_home = ( home = homedir(), value = process.env.BABYSIT_HOME ) => {

    if( !value ) return join( home, `.babysit` )
    if( !isAbsolute( value ) || /[\x00-\x1f\x7f]/.test( value ) ) {
        throw new Error( `BABYSIT_HOME must be an absolute path without control characters` )
    }

    return normalize( value )

}

// Base directories
const home = homedir()

export const BABYSIT_DIR = resolve_babysit_home()
export const SESSIONS_DIR = join( BABYSIT_DIR, `sessions` )
export const CLONES_DIR = join( BABYSIT_DIR, `clones` )
// Web thread app: host-only stores, never mounted into containers or the web image
export const THREADS_DIR = join( BABYSIT_DIR, `threads` )
export const ASKS_DIR = join( BABYSIT_DIR, `asks` )
// Artifacts agents publish: host index + submitted answers (the files live in the web bridge state)
export const ARTIFACTS_DIR = join( BABYSIT_DIR, `artifacts` )
export const FILES_DIR = join( BABYSIT_DIR, `files` )
// Voice messages: which recordings exist and whether the speech model is installed
export const VOICE_DIR = join( BABYSIT_DIR, `voice` )
/** Every repository's picture for the web, drawn once (src/web_host/pictures.js) */
export const PICTURES_PATH = join( BABYSIT_DIR, `pictures.json` )
export const WEB_HOST_DIR = join( BABYSIT_DIR, `web-host` )
// Usage statistics: one row per agent reply, rebuilt from the transcript archive when missing
export const USAGE_INDEX_PATH = join( BABYSIT_DIR, `usage-stats`, `index.db` )
// Model prices fetched for its cost estimate
export const USAGE_PRICES_PATH = join( BABYSIT_DIR, `usage-stats`, `prices.json` )

export const WEB_PREFS_PATH = join( BABYSIT_DIR, `web-prefs.json` )
export const CREDENTIAL_RECOVERY_DIR = join( BABYSIT_DIR, `credential-recovery` )
// Durable credential sync state (hashes + copy location), never secrets
export const CREDENTIAL_STATE_DIR = join( BABYSIT_DIR, `credential-sync` )
export const AGENTS_DIR = join( home, `.agents` )
// Global babysit.yaml layer: defaults < ~/.babysitrc.yaml < ./babysit.yaml < CLI flags
export const GLOBAL_CONFIG_PATH = join( home, `.babysitrc.yaml` )
export const TMUX_SOCKET = process.env.BABYSIT_TMUX_SOCKET || `babysit`

/**
 * Ensure the babysit config directories exist
 */
export const ensure_dirs = () => {

    mkdirSync( SESSIONS_DIR, { recursive: true } )

}
