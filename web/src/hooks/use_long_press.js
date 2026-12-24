import { useEffect, useRef } from 'react'

const HOLD_MS = 500

// A finger wobbles this much while holding still
const SLOP_PX = 8

// A release fires its click within this, when it fires one at all (iOS can take ~350 ms)
const RELEASE_MS = 600

// The release after a hold clicks whatever is under the finger by then, often
// an item of the menu the hold just opened: catch it before anything hears it.
// Listens on the window, as a live update can remove the row under the finger.
// The next press ends the watch, so a quick tap on the menu always counts; a
// second finger landing meanwhile does not
export const swallow_release_click = () => {
    const watch = new AbortController()
    const options = { capture: true, signal: watch.signal }
    const pressed = event => event.isPrimary && watch.abort()
    const released = event => event.isPrimary && setTimeout( () => watch.abort(), RELEASE_MS )
    window.addEventListener( `pointerup`, released, options )
    window.addEventListener( `pointercancel`, released, options )
    window.addEventListener( `pointerdown`, pressed, options )
    const swallow = event => {
        // Keyboard and assistive clicks have no detail: never the finger's
        if( !event.detail ) return
        event.preventDefault()
        event.stopPropagation()
        if( event.type === `click` ) watch.abort()
    }
    // The mousedown before that click would move focus, which closes the menu
    window.addEventListener( `mousedown`, swallow, options )
    window.addEventListener( `click`, swallow, options )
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
        // One finger, on the row itself (React also bubbles touches from a menu's portal)
        if( !hold || event.pointerType === `mouse` || !event.isPrimary || !event.currentTarget.contains( event.target ) ) return

        const timer = setTimeout( () => {
            swallow_release_click()
            navigator.vibrate?.( 10 )
            hold()
        }, HOLD_MS )
        gesture.current = { x: event.clientX, y: event.clientY, timer }
    }

    const move = event => {
        const { current } = gesture
        if( !current ) return
        if( Math.abs( event.clientX - current.x ) >= SLOP_PX || Math.abs( event.clientY - current.y ) >= SLOP_PX ) end()
    }

    return {
        // The browser's own long-press menu; a mouse right-click has no gesture
        onContextMenu: event => gesture.current && event.preventDefault(),
        onPointerCancel: end,
        onPointerDown: down,
        onPointerMove: move,
        onPointerUp: end,
    }

}
