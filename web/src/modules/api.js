const parse_response = async response => {
    const body = await response.json().catch( () => ( {} ) )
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

/**
 * Calls a same-origin Babysit Web API endpoint.
 * @param {string} path - API path
 * @param {RequestInit} options - Fetch options
 * @returns {Promise<Object>} Parsed response body
 */
export const api = async ( path, options={} ) => {
    const headers = options.body ? { 'Content-Type': `application/json`, ...options.headers } : options.headers
    const writing = Boolean( options.method ) && options.method !== `GET`
    if( writing ) writes++

    // Counted until the body is in: the reply is what clears the composer
    try {
        // Bound stalled mobile connections so polling can report failure and retry.
        const response = await fetch( path, { signal: AbortSignal.timeout( 10_000 ), ...options, credentials: `same-origin`, headers } )
        if( response.status === 401 && ![ `/api/login`, `/api/invite` ].includes( path ) && typeof window !== `undefined` ) window.dispatchEvent( new Event( `babysit-auth-expired` ) )
        return await parse_response( response )
    } finally {
        if( writing ) writes--
    }
}
