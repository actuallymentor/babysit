import { useRef, useState } from 'react'

const THRESHOLD_PX = 80
const HOLD_MS = 500

/**
 * Horizontal swipe + long-press for touch rows and cards.
 * Swipe right/left past the threshold calls `right`/`left`; a hold calls
 * `hold` and swallows the click that follows, so a long-press never activates.
 * Vertical movement cancels both, leaving the page free to scroll.
 * @param {Object} handlers
 * @param {Function} [handlers.right] - Swiped right
 * @param {Function} [handlers.left] - Swiped left
 * @param {Function} [handlers.hold] - Long-pressed
 * @returns {{ offset: number, bind: Object }} Current drag offset and props to spread
 */
export const use_swipe = ( { right, left, hold } ) => {

    const [ offset, set_offset ] = useState( 0 )
    const gesture = useRef( null )

    const reset = () => {
        clearTimeout( gesture.current?.timer )
        set_offset( 0 )
    }

    const down = event => {
        // A stale gesture (a hold with no click after it) must not eat this click
        clearTimeout( gesture.current?.timer )
        gesture.current = null
        if( event.pointerType === `mouse` ) return
        const timer = setTimeout( () => {
            if( !gesture.current || gesture.current.moved ) return
            gesture.current.held = true
            navigator.vibrate?.( 10 )
            hold?.()
        }, HOLD_MS )
        gesture.current = { x: event.clientX, y: event.clientY, timer, moved: false, held: false, horizontal: null }
    }

    const move = event => {
        const current = gesture.current
        if( !current || current.held ) return
        const dx = event.clientX - current.x
        const dy = event.clientY - current.y
        if( Math.abs( dx ) < 8 && Math.abs( dy ) < 8 ) return
        current.moved = true
        clearTimeout( current.timer )
        if( current.horizontal === null ) current.horizontal = Math.abs( dx ) > Math.abs( dy )
        if( !current.horizontal ) return
        set_offset( Math.max( left ? -140 : 0, Math.min( right ? 140 : 0, dx ) ) )
    }

    const up = () => {
        const current = gesture.current
        if( !current ) return
        if( offset >= THRESHOLD_PX ) right?.()
        if( offset <= -THRESHOLD_PX ) left?.()
        current.swiped = Math.abs( offset ) >= THRESHOLD_PX
        reset()
    }

    // A hold or a swipe must not also count as a tap
    const click = event => {
        const current = gesture.current
        if( current && ( current.held || current.moved ) ) {
            event.preventDefault()
            event.stopPropagation()
        }
        gesture.current = null
    }

    return {
        offset,
        bind: {
            onClickCapture: click,
            onContextMenu: event => hold && event.pointerType !== `mouse` && gesture.current && event.preventDefault(),
            onPointerCancel: reset,
            onPointerDown: down,
            onPointerMove: move,
            onPointerUp: up,
        },
    }

}
