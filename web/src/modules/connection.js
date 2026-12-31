/**
 * The live stream, kept alive. A phone that locks, a network that changes and a
 * proxy that restarts all break it, and the browser's own reconnect is slow (3 s,
 * then waits on whatever hangs) and blind (a dead socket still says OPEN).
 */

// Between tries, and how long one may take: what hangs is given up sooner than it would fail
const RETRY_MS = [ 300, 1_000, 2_000, 5_000 ]
const OPEN_MS = [ 2_500, 5_000, 10_000, 20_000 ]
// The very first one competes with the app itself for a slow line: 10 s
const FIRST_TRY = 2
// A server that restarts says no for a moment; one that keeps saying it means it
const REFUSALS = 3
const REFUSED_MS = 30_000
// A stream that lived this long was fine: the next try is a first one again
const STEADY_MS = 10_000

const CHECK_MS = 1_000
// A gap this big between checks: the page slept, and sockets rarely survive that. Desktop tabs hidden for
// minutes look the same (their timers are slowed down): they get a new stream too, which costs next to nothing
const FROZEN_MS = 3_000
// How long after two missed beats the server counts as gone
const SLACK_MS = 5_000

// HTTP/1.1 browsers keep up to six idle connections to a server, and reuse one without knowing it died
const POOL_SIZE = 6
const FLUSH_MS = 100

/**
 * Giving up a request closes the connection it was on: do that to all of them, so the next ones are new.
 * Over HTTP/2 everything shares one connection and this changes nothing: the browser itself has to notice.
 */
const flush_pool = () => {
    const flush = new AbortController()
    for( let left = POOL_SIZE; left; left-- ) fetch( `/healthz`, { cache: `no-store`, signal: flush.signal } ).catch( () => { /* As meant */ } )
    setTimeout( () => flush.abort(), FLUSH_MS )
}

const nth = ( list, index ) => list[ Math.min( index, list.length - 1 ) ]

/**
 * @param {Object} options
 * @param {string} options.url - Event stream
 * @param {Function} options.wire - `on => void`: listens on every new stream, through `on( type, handler )`
 * @param {Function} options.opened - `{ recovered }` (tries failed before this one): the stream is up: something came through, not just an open door (proxies hold back the rest)
 * @param {Function} options.lost - `{ tries, refused }`: it is not; the next try is planned already
 * @param {Function} options.renewing - Everything on the wire is presumed dead, a new stream is on its way
 * @param {Function} options.flushed - Connections are fresh from here on, just before that stream starts
 * @returns {Object} The connection
 */
export const make_connection = ( { url, wire, opened, lost, renewing, flushed } ) => {

    let source = null
    let timer = null
    let active = false
    let ever_opened = false
    let opened_at = 0
    let tries = 0
    // Moves with every new stream: an answer asked for on an older one may be too late to matter
    let round = 0

    // The server's rhythm, once it told us (older ones don't), and the last sign of life
    let beat_ms = 0
    let heard_at = 0

    const settle = () => {
        clearTimeout( timer )
        ever_opened = true
        opened_at = Date.now()
        opened( { recovered: tries > 0 } )
    }

    const on = ( type, handler ) => {
        const stream = source
        const listener = event => {
            heard_at = Date.now()
            if( !opened_at ) settle()
            handler( JSON.parse( event.data || `{}` ) )
        }
        stream?.addEventListener( type, listener )
        return () => stream?.removeEventListener( type, listener )
    }

    const drop = () => {
        clearTimeout( timer )
        source?.close()
        source = null
    }

    /** This stream is no good: plan the next. */
    const give_up = ( { refused = false, timed_out = false } = {} ) => {
        drop()
        const steady = opened_at && Date.now() - opened_at > STEADY_MS
        tries = steady ? 1 : tries + 1
        opened_at = 0
        // One that hung has waited long enough
        timer = setTimeout( connect, timed_out ? 0 : refused && tries > REFUSALS ? REFUSED_MS : nth( RETRY_MS, tries - 1 ) )
        lost( { tries, refused: refused || !ever_opened } )
    }

    function connect() {
        drop()
        active = true
        round++
        const stream = source = new EventSource( url )

        timer = setTimeout( () => give_up( { timed_out: true } ), nth( OPEN_MS, ever_opened ? Math.max( tries - 1, 0 ) : FIRST_TRY ) )
        // CLOSED: the server answered, and it was no. Anything else: the line broke
        stream.addEventListener( `error`, () => stream === source && give_up( { refused: stream.readyState === EventSource.CLOSED } ) )

        on( `beat`, ( { beat_ms: ms } ) => beat_ms = ms || beat_ms )
        wire( on )
    }

    /** Start over at once, whatever the current stream claims. */
    const renew = () => {
        if( !active ) return
        drop()
        tries = 0
        opened_at = 0
        round++
        renewing()
        flush_pool()
        // A read that follows a given-up one would land on a dead connection again
        timer = setTimeout( () => {
            flushed()
            connect()
        }, FLUSH_MS )
    }

    // ── Noticing ────────────────────────────────────────────────────

    let checked_at = Date.now()
    let frozen = false

    const check = () => {
        const now = Date.now()
        frozen ||= now - checked_at > FROZEN_MS
        checked_at = now
        // Nobody is looking: it can wait until somebody is
        if( document.visibilityState !== `visible` ) return

        const silent = beat_ms && opened_at && now - heard_at > beat_ms * 2 + SLACK_MS
        if( !frozen && !silent ) return
        frozen = false
        renew()
    }

    /** Watch for sleep, silence and network changes; once per page. */
    const watch = () => {
        checked_at = Date.now()
        setInterval( check, CHECK_MS )
        window.addEventListener( `online`, renew )
        document.addEventListener( `visibilitychange`, () => {
            // Back, and still waiting for the next try: now is better
            if( document.visibilityState === `visible` && source?.readyState !== EventSource.OPEN ) frozen = true
            check()
        } )
    }

    return {
        connect,
        give_up,
        on,
        watch,
        close: () => {
            drop()
            active = false
            opened_at = tries = beat_ms = 0
            round++
        },
        expect_beat: ms => beat_ms = ms || 0,
        get active() {
            return active
        },
        get live() {
            return Boolean( opened_at )
        },
        get round() {
            return round
        },
    }

}
