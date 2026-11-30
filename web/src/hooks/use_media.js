import { useSyncExternalStore } from 'react'

/** Desktop layout from this width up; phones and narrow windows below. */
export const DESKTOP_QUERY = `(min-width: 48rem)`

/**
 * Live media-query match.
 * @param {string} query - CSS media query
 * @returns {boolean}
 */
export const use_media = query => useSyncExternalStore(
    listener => {
        const list = window.matchMedia( query )
        list.addEventListener( `change`, listener )
        return () => list.removeEventListener( `change`, listener )
    },
    () => window.matchMedia( query ).matches,
)

export const use_desktop = () => use_media( DESKTOP_QUERY )

/** Touch-first device: Enter inserts a newline instead of sending. */
export const use_coarse = () => use_media( `(pointer: coarse)` )
