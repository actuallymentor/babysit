import { useSyncExternalStore } from 'react'

/** Desktop layout from this width up; phones and narrow windows below. */
export const DESKTOP_QUERY = `(min-width: 48rem)`

// Cache stable subscribe/getSnapshot pairs per query so useSyncExternalStore
// does not tear down and re-attach matchMedia listeners on every render.
const MEDIA_STORES = new Map()

const media_store_for = query => {
    let store = MEDIA_STORES.get( query )
    if( !store ) {
        const list = window.matchMedia( query )
        store = {
            subscribe: listener => {
                list.addEventListener( `change`, listener )
                return () => list.removeEventListener( `change`, listener )
            },
            getSnapshot: () => list.matches,
        }
        MEDIA_STORES.set( query, store )
    }
    return store
}

/**
 * Live media-query match.
 * @param {string} query - CSS media query
 * @returns {boolean}
 */
export const use_media = query => {
    const store = media_store_for( query )
    return useSyncExternalStore( store.subscribe, store.getSnapshot )
}

export const use_desktop = () => use_media( DESKTOP_QUERY )

/** The device asks for less movement: loops stand still. */
export const use_reduced_motion = () => use_media( `(prefers-reduced-motion: reduce)` )

/** Touch-first device: Enter inserts a newline instead of sending. */
export const use_coarse = () => use_media( `(pointer: coarse)` )
