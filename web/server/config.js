import { resolve } from 'node:path'

const positive_integer = ( value, fallback ) => {
    const number = Number.parseInt( value, 10 )
    return Number.isSafeInteger( number ) && number > 0 ? number : fallback
}

const configured_origin = value => {
    if( !value ) return null

    const url = new URL( value )
    if( ![ `http:`, `https:` ].includes( url.protocol ) || url.origin !== value.replace( /\/$/, `` ) ) throw new Error( `BABYSIT_WEB_PUBLIC_ORIGIN must be an HTTP origin without a path` )

    return url
}

/**
 * Requests mount, resolvable before (and without) validating the rest of the
 * config: startup clears the host's origin note here even if config fails.
 * @param {NodeJS.ProcessEnv} environment - Environment variables to read
 * @returns {string} Absolute request directory
 */
export const request_dir_of = ( environment=process.env ) => resolve( environment.BABYSIT_WEB_REQUEST_DIR || `/bridge/requests` )

/**
 * Resolves and validates server configuration.
 * @param {NodeJS.ProcessEnv} environment - Environment variables to read
 * @returns {Object} Validated server configuration
 */
export const read_config = ( environment=process.env ) => ( {
    access_file: resolve( environment.BABYSIT_WEB_ACCESS_FILE || `/bridge/access/access.json` ),
    // Read-only API keys; unset means api-keys.json next to the access file
    api_keys_file: environment.BABYSIT_WEB_API_KEYS_FILE ? resolve( environment.BABYSIT_WEB_API_KEYS_FILE ) : null,
    allow_insecure_http: environment.BABYSIT_WEB_ALLOW_INSECURE_HTTP === `1`,
    heartbeat_ttl_ms: positive_integer( environment.BABYSIT_WEB_HEARTBEAT_TTL_MS, 15_000 ),
    // How long accepting an invite waits for the host to write the new login
    invite_timeout_ms: positive_integer( environment.BABYSIT_WEB_INVITE_TIMEOUT_MS, 10_000 ),
    login_limit: positive_integer( environment.BABYSIT_WEB_LOGIN_LIMIT, 8 ),
    login_window_ms: positive_integer( environment.BABYSIT_WEB_LOGIN_WINDOW_MS, 60_000 ),
    port: positive_integer( environment.PORT, 3_000 ),
    public_origin: configured_origin( environment.BABYSIT_WEB_PUBLIC_ORIGIN ),
    request_dir: request_dir_of( environment ),
    request_ttl_ms: positive_integer( environment.BABYSIT_WEB_REQUEST_TTL_MS, 20_000 ),
    // 30 days, renewed on use (see /api/me).
    session_ttl_ms: positive_integer( environment.BABYSIT_WEB_SESSION_TTL_MS, 2_592_000_000 ),
    // SSE: shared poll interval, heartbeat comment period, concurrent stream cap
    stream_heartbeat_ms: positive_integer( environment.BABYSIT_WEB_STREAM_HEARTBEAT_MS, 25_000 ),
    stream_max_clients: positive_integer( environment.BABYSIT_WEB_STREAM_MAX_CLIENTS, 16 ),
    stream_tick_ms: positive_integer( environment.BABYSIT_WEB_STREAM_TICK_MS, 1_000 ),
    state_dir: resolve( environment.BABYSIT_WEB_STATE_DIR || `/bridge/state` ),
    static_dir: resolve( environment.BABYSIT_WEB_STATIC_DIR || new URL( `../dist`, import.meta.url ).pathname ),
    trust_proxy: environment.BABYSIT_WEB_TRUST_PROXY === `1`,
} )
