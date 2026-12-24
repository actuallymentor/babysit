import { useEffect, useRef } from 'react'

const HOLD_MS = 500

// A finger wobbles this much while holding still
const SLOP_PX = 8

// A release fires its click right away, when it fires one at all
const RELEASE_MS = 300

// The release after a hold clicks whatever is under the finger by then, often
// an item of the menu the hold just opened: catch it before anything hears it.
// The next touch ends the watch, so a quick tap on the menu always counts
const swallow_release_click = () => {
    const watch = new AbortController()
    const options = { capture: true, signal: watch.signal }
    window.addEventListener( `click`, event => {
        event.preventDefault()
        event.stopPropagation()
        watch.abort()
    }, options )
    window.addEventListener( `pointerdown`, () => watch.abort(), options )
    setTimeout( () => watch.abort(), RELEASE_MS )
}

/**
 * Long-press for touch rows: a hold calls `hold` and swallows the click its
 * release fires, so it never activates anything. Moving (scrolling) cancels it. Mice are ignored.
 * @param {Function|null} hold - Long-pressed; null turns it off
 * @returns {Object} Props to spread on the element
 */
export const use_long_press = hold => {

    // The press under way: null once it is released, moved or taken by the browser
    const gesture = useRef( null )

    const end = () => {
        clearTimeout( gesture.current?.timer )
        gesture.current = null
    }

    // A live update can remove the row mid-press
    useEffect( () => end, [] )

    const down = event => {
        end()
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
        const { current } = gesture
        if( !current || current.held ) return
        if( Math.abs( event.clientX - current.x ) >= SLOP_PX || Math.abs( event.clientY - current.y ) >= SLOP_PX ) end()
    }

    const up = () => {
        if( gesture.current?.held ) swallow_release_click()
        end()
    }

    return {
        // The browser's own long-press menu; a mouse right-click has no gesture
        onContextMenu: event => gesture.current && event.preventDefault(),
        onPointerCancel: end,
        onPointerDown: down,
        onPointerMove: move,
        onPointerUp: up,
    }

}
