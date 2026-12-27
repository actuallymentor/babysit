import { useEffect, useState } from 'react'
import { write_clipboard } from '../modules/copy.js'

const SHOWN_MS = 2_000

/**
 * Copies on demand and says how it went; success fades after a moment, a failure stays.
 * @param {Function} read - Returns what to copy, `{ text, html }`
 * @returns {{ copy: Function, copied: boolean, failed: boolean }}
 */
export function use_copy( read ) {

    // A new object per copy, so a second one restarts the moment
    const [ result, set_result ] = useState( null )

    useEffect( () => {
        if( !result?.ok ) return
        const timer = setTimeout( () => set_result( null ), SHOWN_MS )
        return () => clearTimeout( timer )
    }, [ result ] )

    const copy = async () => {
        try {
            await write_clipboard( read() )
            set_result( { ok: true } )
        } catch {
            set_result( { ok: false } )
        }
    }

    return { copy, copied: result?.ok === true, failed: result?.ok === false }
}
