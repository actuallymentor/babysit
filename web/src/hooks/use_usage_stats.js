import { useCallback, useEffect, useRef, useState } from 'react'
import { load_recent_threads, load_usage_stats } from '../modules/data.js'

/**
 * Usage statistics and the newest threads, fetched when the page opens and on refresh. A failed
 * refresh keeps the last numbers and reports the error beside them.
 * @returns {{ stats: Object|null, recent: Object[]|null, loading: boolean, error: string|null, reload: Function }}
 */
export const use_usage_stats = () => {

    const [ state, set_state ] = useState( { stats: null, recent: null, loading: true, error: null } )
    const latest = useRef( 0 )

    const reload = useCallback( async () => {
        const turn = ++latest.current
        set_state( before => ( { ...before, loading: true } ) )
        try {
            const [ stats, recent ] = await Promise.all( [ load_usage_stats(), load_recent_threads() ] )
            if( turn === latest.current ) set_state( { stats, recent, loading: false, error: null } )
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
