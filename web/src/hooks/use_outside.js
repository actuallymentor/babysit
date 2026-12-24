import { useEffect, useRef } from 'react'

/**
 * Close a list on a click outside it; Escape is handled by its owner.
 * On the click, not the press: a phone's list is part of the sheet, and folding it
 * mid-tap would move the tapped button out from under the finger. Only when the press
 * began outside too: selecting text past the edge leaves it open.
 */
export const use_outside = ( open, ref, close ) => {

    // Latest close in a ref: it reads the render's state, the listener lives across renders
    const close_ref = useRef( close )
    close_ref.current = close

    useEffect( () => {
        if( !open ) return
        let pressed = false
        const press = event => {
            pressed = !ref.current?.contains( event.target )
        }
        const outside = event => {
            if( pressed && !ref.current?.contains( event.target ) ) close_ref.current()
            pressed = false
        }
        document.addEventListener( `pointerdown`, press, true )
        document.addEventListener( `click`, outside, true )
        return () => {
            document.removeEventListener( `pointerdown`, press, true )
            document.removeEventListener( `click`, outside, true )
        }
    }, [ open ] )

}
