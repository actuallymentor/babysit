import { useRef } from 'react'

const HOLD_MS = 500

// A finger wobbles this much while holding still
const SLOP_PX = 8

// The click a release fires comes right after it; later clicks are the user's own
const RELEASE_MS = 300

// The release after a hold clicks whatever is under the finger by then, often
// an item of the menu the hold just opened: catch it before anything hears it
const swallow_release_click = () => {
    const swallow = event => {
        event.preventDefault()
        event.stopPropagation()
    }
    window.addEventListener( `click`, swallow, { capture: true, once: true } )
    setTimeout( () => window.removeEventListener( `click`, swallow, { capture: true } ), RELEASE_MS )
}

/**
 * Long-press for touch rows: a hold calls `hold` and swallows the click its
 * release fires, so it never activates anything. Moving (scrolling) cancels it. Mice are ignored.
 * @param {Function|null} hold - Long-pressed; null turns it off
 * @returns {Object} Props to spread on the element
 */
export const use_long_press = hold => {

    const gesture = useRef( null )

    const cancel = () => clearTimeout( gesture.current?.timer )

    const down = event => {
        cancel()
        gesture.current = null
        if( !hold || event.pointerType === `mouse` ) return

        const current = { x: event.clientX, y: event.clientY, held: false }
        current.timer = setTimeout( () => {
            current.held = true
            navigator.vibrate?.( 10 )
            hold()
        }, HOLD_MS )
        gesture.current = current
    }

    const move = event => {
        const current = gesture.current
        if( !current ) return
        if( Math.abs( event.clientX - current.x ) >= SLOP_PX || Math.abs( event.clientY - current.y ) >= SLOP_PX ) cancel()
    }

    const up = () => {
        cancel()
        if( gesture.current?.held ) swallow_release_click()
    }

    return {
        // A plain tap is over
        onClickCapture: () => {
            gesture.current = null
        },
        // The browser's own long-press menu; a mouse right-click has no gesture
        onContextMenu: event => gesture.current && event.preventDefault(),
        onPointerCancel: cancel,
        onPointerDown: down,
        onPointerMove: move,
        onPointerUp: up,
    }

}
