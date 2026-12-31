const parse_response = async response => {
    // An answer cut off halfway is no answer: only a refusal may come without a body
    const body = await response.json().catch( error => {
        if( response.ok ) throw error
        return {}
    } )
    if( !response.ok ) throw Object.assign( new Error( body.error || `Request failed` ), { status_code: response.status } )
    return body
}

// Writes on the wire right now: an update reload waits for them (see pwa.js)
let writes = 0
export const writes_in_flight = () => writes

/** Hold updates through a multi-request step (gaps between its writes too); returns the release. */
export const hold_updates = () => {
    writes++
    let held = true
    return () => held && ( held = false, writes-- )
}

// A slow line still brings something within this; a dead one is given up, and tried again
const ANSWER_MS = 20_000
const BODY_MS = 60_000

/**
 * One same-origin request: the parsed body along with its response.
 * @param {string} path - API path
 * @param {RequestInit} options - Fetch options; `signal` replaces the time limits, `stop` (a signal too) adds to them
 * @returns {Promise<{ body: Object, response: Response }>}
 */
export const request = async ( path, { stop, ...options }={} ) => {
    const headers = options.body ? { 'Content-Type': `application/json`, ...options.headers } : options.headers
    const writing = Boolean( options.method ) && options.method !== `GET`
    if( writing ) writes++

    const limit = new AbortController()
    const give_up = () => limit.abort( new DOMException( `The connection is too slow`, `TimeoutError` ) )
    let timer = setTimeout( give_up, ANSWER_MS )
    const stop_now = () => limit.abort()
    if( stop?.aborted ) stop_now()
    stop?.addEventListener( `abort`, stop_now )

    // Counted until the body is in: the reply is what clears the composer
    try {
        const response = await fetch( path, { signal: limit.signal, ...options, credentials: `same-origin`, headers } )
        clearTimeout( timer )
        timer = setTimeout( give_up, BODY_MS )
        if( response.status === 401 && ![ `/api/login`, `/api/invite` ].includes( path ) && typeof window !== `undefined` ) window.dispatchEvent( new Event( `babysit-auth-expired` ) )
        return { body: await parse_response( response ), response }
    } finally {
        clearTimeout( timer )
        stop?.removeEventListener( `abort`, stop_now )
        if( writing ) writes--
    }
}

/**
 * Calls a same-origin Babysit Web API endpoint.
 * @param {string} path - API path
 * @param {RequestInit} options - Fetch options
 * @returns {Promise<Object>} Parsed response body
 */
export const api = async ( path, options={} ) => ( await request( path, options ) ).body
