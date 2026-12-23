import { useCallback, useEffect, useRef, useState } from 'react'
import { load_usage_stats } from '../modules/data.js'

/**
 * Usage statistics, fetched when the page opens and on refresh. A failed
 * refresh keeps the last numbers and reports the error beside them.
 * @returns {{ stats: Object|null, loading: boolean, error: string|null, reload: Function }}
 */
export const use_usage_stats = () => {

    const [ state, set_state ] = useState( { stats: null, loading: true, error: null } )
    const latest = useRef( 0 )

    const reload = useCallback( async () => {
        const turn = ++latest.current
        set_state( before => ( { ...before, loading: true } ) )
        try {
            const stats = await load_usage_stats()
            if( turn === latest.current ) set_state( { stats, loading: false, error: null } )
        } catch ( error ) {
            if( turn === latest.current ) set_state( before => ( { ...before, loading: false, error: error.message } ) )
        }
    }, [] )

    useEffect( () => {
        reload()
        // Leaving the page: a late answer has nowhere to go
        return () => {
            latest.current++
        }
    }, [ reload ] )

    return { ...state, reload }

}
