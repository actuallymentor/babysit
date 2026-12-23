import { useCallback, useRef, useState } from 'react'

/**
 * Live content width of an element, for charts that draw in real pixels.
 * @returns {[Function, number]} `[ ref, width ]`; width is 0 until measured
 */
export const use_width = () => {
    const [ width, set_width ] = useState( 0 )
    const observer = useRef( null )
    const ref = useCallback( element => {
        observer.current?.disconnect()
        if( !element ) return
        observer.current = new ResizeObserver( ( [ entry ] ) => set_width( Math.floor( entry.contentRect.width ) ) )
        observer.current.observe( element )
    }, [] )
    return [ ref, width ]
}
