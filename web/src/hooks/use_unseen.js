import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { unseen_since } from '../modules/cards.js'
import { read_last_read, write_last_read } from '../modules/last_read.js'

/**
 * New since you left: where the last visit ended, the jump pill, and the
 * reading position this visit leaves behind. The timeline is keyed by
 * thread, so every hook here lives exactly one visit.
 * @param {Object} options
 * @param {string} [options.thread_id] - Thread whose reading position is remembered
 * @param {Object[]} options.flow - Flow nodes from turn_cards, oldest first
 * @param {number|null} options.newest - Newest entry time on screen
 * @param {Function} [options.hold] - Tells the view's pin-to-bottom to let go
 * @returns {{ unseen: Object, pill: boolean, divider_ref: Object, end_ref: Object, jump: Function }}
 */
export function use_unseen( { thread_id, flow, newest, hold } ) {

    // Snapshot the last visit's position once, so the marker holds still while you read
    const [ mark ] = useState( () => read_last_read( thread_id ) )
    const [ pill, set_pill ] = useState( false )
    const unseen = useMemo( () => unseen_since( flow, mark ), [ flow, mark ] )

    const divider_ref = useRef( null )
    const end_ref = useRef( null )
    const landed = useRef( false )

    // Remember the newest entry as read whenever it is on a visible page
    useEffect( () => {
        if( !thread_id || !newest ) return
        const remember = () => document.visibilityState !== `hidden` && write_last_read( thread_id, newest )
        remember()
        document.addEventListener( `visibilitychange`, remember )
        return () => document.removeEventListener( `visibilitychange`, remember )
    }, [ thread_id, newest ] )

    // Several unseen cards: land on the divider once, before paint, and offer a
    // jump to the newest. The view pins to the bottom in its own layout effect,
    // which runs after ours: hold() makes it yield instead of racing it
    useLayoutEffect( () => {
        if( landed.current || unseen.count < 2 || !divider_ref.current ) return
        landed.current = true
        hold?.()
        divider_ref.current.scrollIntoView( { block: `start` } )
        set_pill( true )
    }, [ unseen.key, unseen.count ] )

    // Reaching the end of the stream retires the pill
    useEffect( () => {
        if( !pill || !end_ref.current ) return
        const observer = new IntersectionObserver( ( [ entry ] ) => entry.isIntersecting && set_pill( false ) )
        observer.observe( end_ref.current )
        return () => observer.disconnect()
    }, [ pill ] )

    const jump = () => {
        const smooth = !window.matchMedia( `(prefers-reduced-motion: reduce)` ).matches
        end_ref.current?.scrollIntoView( { block: `end`, behavior: smooth ? `smooth` : `auto` } )
        set_pill( false )
    }

    return { unseen, pill, divider_ref, end_ref, jump }

}
