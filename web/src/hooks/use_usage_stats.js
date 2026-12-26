import { useCallback, useEffect, useRef, useState } from 'react'
import { can_recount, recount_usage } from '../modules/actions.js'
import { load_recent_threads, load_usage_stats } from '../modules/data.js'
import { get_state } from '../modules/store.js'

// The host counts every 10 minutes; an open page follows without a tap
const RELOAD_MS = 5 * 60_000

/**
 * Usage statistics and the newest threads, fetched when the page opens, on refresh, every few
 * minutes while it is visible and when it becomes visible again. A failed refresh keeps the last
 * numbers and reports the error beside them. `recount` has the host count again first, at new prices.
 * @returns {{ stats: Object|null, recent: Object[]|null, loading: boolean, error: string|null, counting: boolean, reload: Function, recount: Function }}
 */
export const use_usage_stats = () => {

    const [ state, set_state ] = useState( { stats: null, recent: null, loading: true, error: null } )
    const [ counting, set_counting ] = useState( false )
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

    const recount = useCallback( async () => {
        set_counting( true )
        const problem = can_recount( get_state() ) ? await recount_usage().then( () => null, error => error.message ) : null
        // Whatever the host said, show the newest it has
        await reload()
        if( problem ) set_state( before => ( { ...before, error: problem } ) )
        set_counting( false )
    }, [ reload ] )

    useEffect( () => {
        const reload_visible = () => document.visibilityState === `visible` && reload()
        reload()
        const timer = setInterval( reload_visible, RELOAD_MS )
        document.addEventListener( `visibilitychange`, reload_visible )
        // Leaving the page: a late answer has nowhere to go
        return () => {
            clearInterval( timer )
            document.removeEventListener( `visibilitychange`, reload_visible )
            latest.current++
        }
    }, [ reload ] )

    return { ...state, counting, reload, recount }

}
