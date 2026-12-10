import { useSyncExternalStore } from 'react'

// One second hand for every countdown on screen: a single interval, started
// by the first reader and stopped when the last one unmounts
const listeners = new Set()
let now = Date.now()
let timer = null

const tick = () => {
    now = Date.now()
    for( const listener of listeners ) listener()
}

const subscribe = listener => {
    listeners.add( listener )
    if( !timer ) {
        now = Date.now()
        timer = setInterval( tick, 1_000 )
    }
    return () => {
        listeners.delete( listener )
        if( listeners.size ) return
        clearInterval( timer )
        timer = null
    }
}

/**
 * Epoch ms, or a value derived from it, read once a second. A reader whose
 * derived value didn't change (a `4m` that stays `4m`) skips the re-render.
 * @param {Function} [select] - `now => value`; return a primitive
 * @returns {*}
 */
export const use_clock = ( select = at => at ) => useSyncExternalStore( subscribe, () => select( now ) )
