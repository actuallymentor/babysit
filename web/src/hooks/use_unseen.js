import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { unseen_since } from '../modules/cards.js'
import { read_last_read, write_last_read } from '../modules/last_read.js'

const NOTHING = { key: null, count: 0, ids: [] }

// The transcript's bottom fades out under the composer (ThreadView's FADE, 1.5rem): not yet seen
const FADE_REM = 1.5

/**
 * The lowest visible y on screen: the visual viewport's bottom (above an iOS
 * keyboard, which `innerHeight` reaches under), and inside the scroller, above its fade.
 * @param {HTMLElement|null} scroller
 * @returns {number}
 */
const visible_bottom = scroller => {
    const view = window.visualViewport
    const screen = view ? view.offsetTop + view.height : window.innerHeight
    if( !scroller ) return screen
    const fade = FADE_REM * parseFloat( getComputedStyle( document.documentElement ).fontSize )
    return Math.min( screen, scroller.getBoundingClientRect().bottom - fade )
}

/**
 * The nearest scrolling ancestor: where the reader's scrolls happen.
 * @param {HTMLElement|null} element
 * @returns {HTMLElement|null}
 */
const scroller_of = element => {
    for( let box = element?.parentElement; box; box = box.parentElement ) {
        if( /auto|scroll/.test( getComputedStyle( box ).overflowY ) ) return box
    }
    return null
}

/**
 * Scroll `element` to its scroller's top or bottom edge (nearest: whichever it hangs over), moving only that
 * scroller: scrollIntoView also drags the column around it, header and all.
 * @param {HTMLElement|null} element
 * @param {"start"|"end"|"nearest"} edge
 * @param {ScrollBehavior} [behavior]
 */
export const scroll_within = ( element, edge, behavior = `auto` ) => {
    const scroller = scroller_of( element )
    if( !scroller ) return element?.scrollIntoView( { block: edge, behavior } )
    const box = element.getBoundingClientRect()
    const view = scroller.getBoundingClientRect()
    const margin = parseFloat( getComputedStyle( element )[ edge === `start` ? `scrollMarginTop` : `scrollMarginBottom` ] ) || 0
    // Phones: the header lies over the stream, scroll-padding-top is its height
    const covered = parseFloat( getComputedStyle( scroller ).scrollPaddingTop ) || 0
    const to_start = box.top - margin - covered - view.top
    const to_end = box.bottom + margin - view.bottom
    const nearest = to_start < 0 ? to_start : Math.max( 0, Math.min( to_end, to_start ) )
    scroller.scrollBy( { top: { start: to_start, end: to_end, nearest }[ edge ], behavior } )
}

/**
 * How many unseen cards are still ahead: their bottom edge sits below the
 * visible bottom of the scroller (or the screen), so they were not yet read
 * through. Cards marked `data-unseen` by the timeline.
 * @param {HTMLElement|null} list - The timeline list
 * @param {HTMLElement|null} scroller - Its scrolling ancestor
 * @returns {number}
 */
const unseen_ahead = ( list, scroller ) => {
    if( !list?.isConnected ) return 0
    const floor = visible_bottom( scroller )
    return [ ...list.querySelectorAll( `[data-unseen]` ) ].filter( card => card.getBoundingClientRect().bottom > floor + 1 ).length
}

/**
 * Whether the reader reached the end of the stream: the end marker sits above
 * the visible bottom (in view, or already scrolled past, e.g. reading an ask
 * below it). Measured on demand, never left to an IntersectionObserver alone:
 * an end already in view when the view landed never reports again.
 * @param {HTMLElement|null} end - The stream's end marker
 * @returns {boolean}
 */
// Behind the phone's full-screen message box nothing is seen (ThreadView makes the stream inert)
const covered = end => Boolean( end?.closest( `[inert]` ) )
const reached = end => end?.isConnected && end.getBoundingClientRect().top <= visible_bottom( scroller_of( end ) ) + 1

/**
 * New since you left: where the last visit ended, the jump pill, and the
 * reading position this visit leaves behind. The timeline is keyed by
 * thread, so every hook here lives exactly one visit.
 *
 * - Unseen is settled once, at the first non-empty flow of a settled
 *   document: only entries up to the newest one then can count. Live
 *   arrivals during the visit never draw a divider or move the scroll.
 * - The document must be fresh (`settled`): a copy cached from an earlier
 *   visit renders first, and what arrived since is exactly what is unseen.
 * - The reading position only moves forward, and only while the end of the
 *   stream is on a visible page: leaving right after landing keeps the rest
 *   unseen; entries rendering while you sit at the end are read.
 * - A first unseen card beyond the window's cap: land at the window's top,
 *   the pill still jumps to the newest.
 * - The pill starts at the unseen count (matching the divider), then counts
 *   down as you scroll: a card is passed once its bottom edge scrolls into
 *   view. Only your own scrolling lowers it, never the landing or layout
 *   settling, and never back up. Per visit: the stored reading position
 *   still moves only when the end is reached.
 * - Measured on every scroll, never left to an IntersectionObserver alone:
 *   an end already in view when the view landed never reports again.
 * @param {Object} options
 * @param {string} [options.thread_id] - Thread whose reading position is remembered
 * @param {Object[]} options.flow - Flow nodes from turn_cards, oldest first
 * @param {number|null} options.newest - Newest entry time on screen
 * @param {boolean} [options.settled=true] - The document is fresh, not a copy cached from an earlier visit
 * @param {Function} [options.hold] - Tells the view's pin-to-bottom to let go
 * @returns {{ unseen: Object, pill: number, top_ref: Object, divider_ref: Object, end_ref: Object, jump: Function }} `pill`: unseen cards left to show on the jump pill, 0 hides it
 */
export function use_unseen( { thread_id, flow, newest, settled = true, hold } ) {

    // Snapshot the last visit's position once, so the marker holds still while you read
    const [ mark ] = useState( () => read_last_read( thread_id ) )
    const [ showing, set_showing ] = useState( false )
    // Unseen cards still below the fold: only ever counts down
    const [ left, set_left ] = useState( Infinity )

    const top_ref = useRef( null )
    const divider_ref = useRef( null )
    const end_ref = useRef( null )
    const decided = useRef( false )
    const at_end = useRef( false )
    const offered = useRef( false )
    // The reader has scrolled, swiped or keyed since landing: only then may the count go down
    const reading = useRef( false )
    const written = useRef( 0 )
    const newest_ref = useRef( newest )
    newest_ref.current = newest

    // Freeze the horizon in the very render the stream first shows, so the
    // divider mounts with it and the landing below runs before paint
    const horizon = useRef( null )
    if( horizon.current === null && settled && flow.length ) horizon.current = newest || Infinity

    const unseen = useMemo( () => horizon.current === null ? NOTHING : unseen_since( flow, mark, horizon.current ), [ flow, mark, horizon.current ] )


    // ── Landing ─────────────────────────────────────────────────────

    // Decided once: several unseen cards land on the divider (or the window's
    // top, when the divider lies beyond it) and offer a jump to the newest;
    // otherwise the view keeps pinning to the bottom. The view
    // pins in its own layout effect, which runs after ours: hold() makes it
    // yield instead of racing it
    useLayoutEffect( () => {
        if( decided.current || horizon.current === null ) return
        decided.current = true
        const target = divider_ref.current || top_ref.current
        if( unseen.count < 2 || !target ) return
        hold?.()
        scroll_within( target, `start` )
        // A short tail lands at the end anyway: nothing to offer
        if( reached( end_ref.current ) ) return
        // Counting starts here: input before the landing (a swipe on the cached copy) is not reading these
        reading.current = false
        set_left( unseen.count )
        offered.current = true
        set_showing( true )
    }, [ unseen.key, unseen.count, flow.length ] )


    // ── Reading position ────────────────────────────────────────────

    // Read means seen: the end of the stream is in view on a visible page
    // Not before the fresh copy settled: a cached copy pinned to its bottom was not read
    const remember = () => {
        if( horizon.current === null || !at_end.current || covered( end_ref.current ) || document.visibilityState !== `visible` ) return
        if( !newest_ref.current || newest_ref.current <= written.current ) return
        written.current = newest_ref.current
        write_last_read( thread_id, newest_ref.current )
    }

    const retire = () => {
        offered.current = false
        set_showing( false )
    }

    // Where the reader is now: at the end (read, the pill retires), else how many
    // unseen cards are still ahead. Geometry, so it holds however the view got
    // here: a landing, a pin, your scroll, a collapsed card, a reload.
    // Only your own scrolling of the stream (`scrolled`) counts it down
    const measure = ( { scrolled = false } = {} ) => {
        if( covered( end_ref.current ) ) return
        at_end.current = reached( end_ref.current )
        remember()
        if( !offered.current ) return
        if( at_end.current ) return retire()
        if( !scrolled || !reading.current ) return
        const list = top_ref.current
        // Unseen cards not on screen (behind Show older entries, hidden artifacts) stay counted until the end
        const unrendered = unseen.count - ( list?.querySelectorAll( `[data-unseen]` ).length || 0 )
        const ahead = unseen_ahead( list, scroller_of( end_ref.current ) ) + Math.max( 0, unrendered )
        set_left( current => Math.min( current, ahead ) )
        if( !ahead ) retire()
    }
    const measure_ref = useRef( measure )
    measure_ref.current = measure

    // Scrolls (captured: scroll does not bubble), size changes and coming back to
    // the page, one measure per frame. Only the stream's own scroller, the window
    // or an iOS visual viewport pan count as moving through it, not a sidebar
    useEffect( () => {
        if( !thread_id ) return
        let frame = null
        let moved = false
        const schedule = () => {
            if( frame ) return
            frame = requestAnimationFrame( () => {
                frame = null
                measure_ref.current( { scrolled: moved } )
                moved = false
            } )
        }
        const on_scroll = event => {
            const target = event?.target
            if( !target || target === document || target === window.visualViewport || target === scroller_of( end_ref.current ) ) moved = true
            schedule()
        }
        const on_visible = () => measure_ref.current()
        const on_input = () => {
            reading.current = true
        }
        const listen = { capture: true, passive: true }
        const inputs = [ `wheel`, `touchmove`, `keydown`, `pointerdown` ]
        document.addEventListener( `scroll`, on_scroll, listen )
        inputs.forEach( type => document.addEventListener( type, on_input, listen ) )
        window.addEventListener( `resize`, schedule )
        window.visualViewport?.addEventListener( `resize`, schedule )
        window.visualViewport?.addEventListener( `scroll`, on_scroll )
        document.addEventListener( `visibilitychange`, on_visible )
        // A card collapsing or a panel closing can bring the end into view without a scroll
        const resized = new ResizeObserver( schedule )
        if( top_ref.current ) resized.observe( top_ref.current )
        // The stream's column: a notice above it or an ask below it coming and going
        if( end_ref.current?.parentElement ) resized.observe( end_ref.current.parentElement )
        const scroller = scroller_of( end_ref.current )
        if( scroller ) resized.observe( scroller )
        return () => {
            cancelAnimationFrame( frame )
            resized.disconnect()
            document.removeEventListener( `scroll`, on_scroll, listen )
            inputs.forEach( type => document.removeEventListener( type, on_input, listen ) )
            window.removeEventListener( `resize`, schedule )
            window.visualViewport?.removeEventListener( `resize`, schedule )
            window.visualViewport?.removeEventListener( `scroll`, on_scroll )
            document.removeEventListener( `visibilitychange`, on_visible )
        }
    }, [ thread_id ] )

    // The stream changed (fresh copy, a landing, live arrivals): measure where
    // the end is now, after the view pinned or landed. Sitting at the end, you read what lands
    useEffect( () => {
        measure()
    }, [ flow, newest, showing ] )


    const jump = () => {
        const smooth = !window.matchMedia( `(prefers-reduced-motion: reduce)` ).matches
        scroll_within( end_ref.current, `end`, smooth ? `smooth` : `auto` )
        // Asking for the newest is reading it: no need to wait for the scroll to land
        at_end.current = true
        remember()
        retire()
    }

    const pill = showing ? Math.min( left, unseen.count ) : 0

    return { unseen, pill, top_ref, divider_ref, end_ref, jump }

}
