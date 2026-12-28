import { useCallback, useEffect, useRef, useState } from 'react'
import { can_measure_disk, measure_disk } from '../modules/actions.js'
import { load_disk_map } from '../modules/data.js'
import { is_due, is_measuring } from '../modules/disk_map.js'
import { get_state } from '../modules/store.js'

const FOLLOW_MS = 3_000

/**
 * What fills the disk. Opening it has the host measure again when the last time is over an
 * hour ago; while the host is at it, what it has so far keeps coming in.
 * @returns {{ map: Object|null, loading: boolean, measuring: boolean, error: string|null, measure: Function }}
 */
export const use_disk_map = () => {

    const [ map, set_map ] = useState( null )
    const [ loading, set_loading ] = useState( true )
    const [ asking, set_asking ] = useState( false )
    const [ error, set_error ] = useState( null )
    const gone = useRef( false )

    const load = useCallback( async () => {
        const next = await load_disk_map()
        if( !gone.current ) set_map( next )
        return next
    }, [] )

    const attempt = useCallback( async work => {
        try {
            await work()
            if( !gone.current ) set_error( null )
        } catch ( problem ) {
            if( !gone.current ) set_error( problem.message )
        }
    }, [] )

    const measure = useCallback( async () => {
        set_asking( true )
        await attempt( async () => {
            await measure_disk()
            await load()
        } )
        if( !gone.current ) set_asking( false )
    }, [ attempt, load ] )

    useEffect( () => {
        gone.current = false
        let found
        attempt( async () => {
            found = await load()
        } ).then( () => {
            if( gone.current ) return
            set_loading( false )
            // Undefined: it could not be read, and the error says so
            if( found !== undefined && is_due( found ) && can_measure_disk( get_state() ) ) measure()
        } )
        return () => {
            gone.current = true
        }
    }, [ attempt, load, measure ] )

    // Followed for as long as the host says so, however old that is: a tab in the background
    // skips turns and must not give up when it is back
    const following = Boolean( map?.measuring )
    const measuring = is_measuring( map )
    useEffect( () => {
        if( !following ) return
        const timer = setInterval( () => document.visibilityState === `visible` && attempt( load ), FOLLOW_MS )
        return () => clearInterval( timer )
    }, [ following, attempt, load ] )

    const busy = measuring || asking
    const stopped = following ? `the host stopped halfway` : map?.error
    return { map, loading, measuring: busy, error: busy ? null : error || stopped, measure }

}
