import { useState } from 'react'

const storage_key = `babysit-reading-width`

/** Thread column width in rem: the default, and how far a drag may take it. */
export const READING_WIDTH = { initial: 54, min: 36, max: 120 }

const clamp = rem => Math.round( Math.max( READING_WIDTH.min, Math.min( READING_WIDTH.max, rem ) ) )

// A saved width, or null for the default
const read_width = () => {
    try {
        const saved = Number( localStorage.getItem( storage_key ) )
        return saved ? clamp( saved ) : null
    } catch {
        return null
    }
}

/**
 * The thread's reading width, remembered per browser. In rem so it follows the
 * text size setting. `set_width( null )` returns to the default.
 * @returns {{ width: number, custom: boolean, set_width: ( rem: number|null ) => number|null }} `set_width` returns what it stored
 */
export const use_reading_width = () => {

    const [ saved, set_saved ] = useState( read_width )

    const set_width = rem => {
        // Within a rem of the default counts as the default, so dragging back clears the custom width
        const next = rem === null || Math.abs( rem - READING_WIDTH.initial ) <= 1 ? null : clamp( rem )
        set_saved( next )

        // Storage can be unavailable in private or restricted browser contexts
        try {
            if( next === null ) localStorage.removeItem( storage_key )
            else localStorage.setItem( storage_key, String( next ) )
        } catch { /* Keep this visit's width usable. */ }

        return next
    }

    return { width: saved ?? READING_WIDTH.initial, custom: saved !== null, set_width }

}
