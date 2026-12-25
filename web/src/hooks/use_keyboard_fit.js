import { useEffect } from 'react'

// Less than this is a browser bar sliding, not a keyboard (px)
const KEYBOARD_MIN = 120

/**
 * Fits the phone shell above the soft keyboard on browsers that slide it over
 * the page and pan (iOS). Android shrinks the page itself (index.html's
 * `interactive-widget`), so nothing is set there.
 *
 * Sets on <html>, only while such a keyboard is up: `--screen`, the visible
 * height, `--pan`, how far the page was pushed up, and `--below`, no home
 * indicator to stay clear of. A pinch-zoom shrinks
 * the visual viewport too and counts as no keyboard. Dialogs measure their own
 * (Sheet.jsx), so typing in one leaves the page behind it alone.
 * @param {boolean} active - Off (and cleared) when false
 */
export const use_keyboard_fit = active => useEffect( () => {

    const viewport = window.visualViewport
    if( !active || !viewport ) return

    const { style } = document.documentElement
    const clear = () => [ `--screen`, `--pan`, `--below` ].forEach( name => style.removeProperty( name ) )

    const measure = () => {
        // The layout's own height: iOS Safari shrinks innerHeight along with the keyboard
        const covered = document.documentElement.clientHeight - viewport.height
        const zoomed = viewport.scale > 1.01
        if( zoomed || covered < KEYBOARD_MIN || document.querySelector( `dialog[open]` ) ) return clear()
        style.setProperty( `--screen`, `${ Math.round( viewport.height ) }px` )
        style.setProperty( `--below`, `0px` )
        style.setProperty( `--pan`, `${ Math.max( 0, Math.round( viewport.offsetTop ) ) }px` )
    }

    measure()
    viewport.addEventListener( `resize`, measure )
    viewport.addEventListener( `scroll`, measure )
    // A dialog opening or closing with the keyboard up: the viewport says nothing, focus does
    document.addEventListener( `focusin`, measure )
    return () => {
        viewport.removeEventListener( `resize`, measure )
        viewport.removeEventListener( `scroll`, measure )
        document.removeEventListener( `focusin`, measure )
        clear()
    }

}, [ active ] )
