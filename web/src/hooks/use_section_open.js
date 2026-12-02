import { useState } from 'react'

const KEY = `babysit.sections`

// Browser storage may be blocked (private mode, previews): fall back to memory
const read_all = () => {
    try {
        return JSON.parse( localStorage.getItem( KEY ) || `{}` )
    } catch {
        return {}
    }
}

const write = ( id, open ) => {
    try {
        localStorage.setItem( KEY, JSON.stringify( { ...read_all(), [ id ]: open } ) )
    } catch {
        // Storage unavailable: the choice lasts this page load only
    }
}

/**
 * Open/closed state of one sidebar section, remembered per device. A section
 * the person folded stays folded across remounts and reloads; nothing opens
 * it again by itself.
 * @param {string} id - Section key (`needs`, `threads`, `loops`, …)
 * @param {boolean} [fallback=true] - State before the person ever toggled it
 * @returns {Object} Props for a <details>: `open` and `onToggle`
 */
export const use_section_open = ( id, fallback = true ) => {

    const [ open, set_open ] = useState( () => read_all()[ id ] ?? fallback )

    const onToggle = event => {
        // Only toggles that change state: React fires onToggle after the initial render too
        const next = event.currentTarget.open
        if( next === open ) return
        set_open( next )
        write( id, next )
    }

    return { open, onToggle }

}
