/**
 * `useState` that survives a page reload, and only that.
 *
 * The value is mirrored to this tab's sessionStorage and forgotten when the
 * component unmounts. A reload never unmounts (React runs no cleanup on
 * unload), so an update reload puts it back exactly; closing the dialog or
 * leaving the page drops it exactly as plain state would.
 *
 * For state the person is building up: half-typed text, an open dialog,
 * picks in a form. A value equal to `initial` is not stored, everything is
 * dropped on sign-out, and a second tab starts clean.
 *
 *   const [ label, set_label ] = use_draft( `labels:${ thread_id }`, `` )
 */
import { useCallback, useEffect, useRef, useState } from 'react'

const PREFIX = `babysit-keep:`

const read = ( key, fallback ) => {
    try {
        const stored = sessionStorage.getItem( PREFIX + key )
        return stored === null ? fallback : JSON.parse( stored )
    } catch {
        return fallback
    }
}

const write = ( key, value, initial ) => {
    try {
        if( value === initial ) return sessionStorage.removeItem( PREFIX + key )
        const encoded = JSON.stringify( value )
        if( encoded === JSON.stringify( initial ) ) sessionStorage.removeItem( PREFIX + key )
        else sessionStorage.setItem( PREFIX + key, encoded )
    } catch { /* Quota or private mode: it still works as plain state */ }
}

/** Read a kept draft outside React (null when none). */
export const kept = key => read( key, null )

/** Keep a draft outside React; null forgets it. */
export const keep = ( key, value ) => write( key, value, null )

/**
 * Forget drafts whose key starts with `prefix` (all of them without one).
 * @param {string} [prefix] - e.g. `new-thread:` when the sheet closes
 */
export const clear_drafts = ( prefix = `` ) => {
    try {
        Object.keys( sessionStorage )
            .filter( key => key.startsWith( PREFIX + prefix ) )
            .forEach( key => sessionStorage.removeItem( key ) )
    } catch { /* Nothing stored */ }
}

/**
 * @param {string} key - Unique per piece of state (include the thread or session id); may change
 * @param {*} initial - Value when nothing is stored; also what counts as "nothing to keep"
 * @returns {[*, Function]} Like useState: value and setter (accepts an updater)
 */
export const use_draft = ( key, initial ) => {

    // The key travels with the value: a new key (a session that just loaded) reads its own draft
    const [ state, set_state ] = useState( () => ( { key, value: read( key, initial ) } ) )
    const initial_ref = useRef( initial )
    initial_ref.current = initial
    // The latest value, set synchronously: storage is current the moment set() returns,
    // so an update reload right after (a send that just finished) never sees a stale draft
    const latest_ref = useRef( state )
    const mounted_ref = useRef( true )

    // Stable per key, like a useState setter
    const set = useCallback( next => {
        // Landed after unmount (an upload or report finishing late): plain state would drop it too
        if( !mounted_ref.current ) return
        const current = latest_ref.current.key === key ? latest_ref.current.value : read( key, initial_ref.current )
        const value = typeof next === `function` ? next( current ) : next
        write( key, value, initial_ref.current )
        latest_ref.current = { key, value }
        set_state( latest_ref.current )
    }, [ key ] )

    // Unmounted (closed, left): forget it. A reload never gets here.
    useEffect( () => {
        mounted_ref.current = true
        return () => {
            mounted_ref.current = false
            write( key, initial_ref.current, initial_ref.current )
        }
    }, [ key ] )

    if( state.key !== key ) {
        const fresh = { key, value: read( key, initial ) }
        latest_ref.current = fresh
        set_state( fresh )
        return [ fresh.value, set ]
    }

    return [ state.value, set ]

}
