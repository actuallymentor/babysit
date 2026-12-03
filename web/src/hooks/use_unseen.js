import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { unseen_since } from '../modules/cards.js'
import { read_last_read, write_last_read } from '../modules/last_read.js'

const NOTHING = { key: null, count: 0 }

/**
 * Whether an element is on screen right now: inside the viewport and every
 * scrolling ancestor's box. Measured on demand, for the moments an
 * IntersectionObserver stays silent (content grows while the end stays put).
 * @param {HTMLElement|null} element
 * @returns {boolean}
 */
const in_view = element => {
    if( !element?.isConnected ) return false
    const { top, bottom } = element.getBoundingClientRect()
    if( bottom < 0 || top > window.innerHeight ) return false
    for( let box = element.parentElement; box; box = box.parentElement ) {
        if( !/auto|scroll/.test( getComputedStyle( box ).overflowY ) ) continue
        const frame = box.getBoundingClientRect()
        if( bottom < frame.top - 1 || top > frame.bottom + 1 ) return false
    }
    return true
}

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
 * @param {Object} options
 * @param {string} [options.thread_id] - Thread whose reading position is remembered
 * @param {Object[]} options.flow - Flow nodes from turn_cards, oldest first
 * @param {number|null} options.newest - Newest entry time on screen
 * @param {boolean} [options.settled=true] - The document is fresh, not a copy cached from an earlier visit
 * @param {Function} [options.hold] - Tells the view's pin-to-bottom to let go
 * @returns {{ unseen: Object, pill: boolean, top_ref: Object, divider_ref: Object, end_ref: Object, jump: Function }}
 */
export function use_unseen( { thread_id, flow, newest, settled = true, hold } ) {

    // Snapshot the last visit's position once, so the marker holds still while you read
    const [ mark ] = useState( () => read_last_read( thread_id ) )
    const [ pill, set_pill ] = useState( false )

    const top_ref = useRef( null )
    const divider_ref = useRef( null )
    const end_ref = useRef( null )
    const decided = useRef( false )
    const at_end = useRef( false )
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
        target.scrollIntoView( { block: `start` } )
        set_pill( true )
    }, [ unseen.key, unseen.count, flow.length ] )


    // ── Reading position ────────────────────────────────────────────

    // Read means seen: the end of the stream is in view on a visible page
    const remember = () => {
        if( !at_end.current || document.visibilityState !== `visible` ) return
        write_last_read( thread_id, newest_ref.current )
    }

    // Watch the end of the stream: scrolling to it records the read and retires the pill
    useEffect( () => {
        if( !thread_id || !end_ref.current ) return
        const observer = new IntersectionObserver( ( [ entry ] ) => {
            at_end.current = entry.isIntersecting
            if( !entry.isIntersecting ) return
            remember()
            set_pill( false )
        } )
        observer.observe( end_ref.current )
        document.addEventListener( `visibilitychange`, remember )
        return () => {
            observer.disconnect()
            document.removeEventListener( `visibilitychange`, remember )
        }
    }, [ thread_id ] )

    // The stream changed (fresh copy, a landing, live arrivals): measure where
    // the end is now, after the view pinned or landed, instead of trusting the
    // observer's last word. Sitting at the end, you read what lands
    useEffect( () => {
        at_end.current = in_view( end_ref.current )
        remember()
    }, [ flow, newest ] )


    const jump = () => {
        const smooth = !window.matchMedia( `(prefers-reduced-motion: reduce)` ).matches
        end_ref.current?.scrollIntoView( { block: `end`, behavior: smooth ? `smooth` : `auto` } )
        set_pill( false )
    }

    return { unseen, pill, top_ref, divider_ref, end_ref, jump }

}
