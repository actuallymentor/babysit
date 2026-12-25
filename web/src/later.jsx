import { useEffect, useState } from 'react'
import styled from 'styled-components'
import { navigated, want_reload } from './modules/pwa.js'

/**
 * Parts of the app the first screen doesn't need, each its own file. They are
 * fetched one after another as soon as the first screen stands (`fetch_rest`), so
 * a tap finds them there, and a page left open runs on after a deploy took its files away.
 */
const PARTS = {
    thread: () => import( './components/organisms/ThreadView.jsx' ),
    artifacts: () => import( './components/organisms/Artifacts.jsx' ),
    sheets: () => import( './components/organisms/sheets.js' ),
    settings: () => import( './components/organisms/Settings.jsx' ),
    pages: () => import( './components/pages/pages.js' ),
}

const RETRY_MS = 3_000
const RELOADED_KEY = `babysit-part-reload`

const loaded = {}
const loading = {}

/** Load one part. A failed download is tried again by whoever asks next. */
export const load_part = name => loading[ name ] ||= PARTS[ name ]()
    .then( part => loaded[ name ] = part )
    .catch( error => {
        delete loading[ name ]
        throw error
    } )

/** Load every part, one at a time: the line stays free for what is being done. */
export const fetch_rest = async () => {
    for( const name of Object.keys( PARTS ) ) await load_part( name ).catch( () => {} )
}

// Online and still failing: a deploy replaced the file, and the new version has its own. Once per
// page: a second failure has another cause
const reload_into_new_version = async () => {
    const reachable = await fetch( `/healthz` ).then( ( { ok } ) => ok, () => false )
    try {
        if( !reachable || sessionStorage.getItem( RELOADED_KEY ) === __APP_VERSION__ ) return
        sessionStorage.setItem( RELOADED_KEY, __APP_VERSION__ )
    } catch {
        // No storage to count in: better no reload than one after another
        return
    }
    want_reload()
    // Waiting on a tap that shows nothing: as good a break as moving to another page
    navigated()
}

// Only when it takes a moment
const Pill = styled.div`
    animation: opening 0s 200ms both;
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 999px;
    color: var(--muted);
    left: 50%;
    padding: 0.5rem 1rem;
    position: fixed;
    top: max(1rem, env(safe-area-inset-top));
    transform: translateX(-50%);
    z-index: 60;
    @keyframes opening { from { visibility: hidden; } to { visibility: visible; } }
`

/** Something was tapped whose code is still on its way. */
export const Opening = () => <Pill role="status">Opening…</Pill>

/**
 * A component out of a part: there at once when the part is, else as soon as it lands.
 * @param {string} name - Key of PARTS
 * @param {string} component - Its export name
 * @param {Function} [Waiting] - Shown until then
 */
export const later = ( name, component, Waiting = Opening ) => function Later( props ) {

    const [ , set_ready ] = useState( Boolean( loaded[ name ] ) )
    useEffect( () => {
        // It may have landed between the drawing and this: draw again then
        if( loaded[ name ] ) return set_ready( true )
        let timer = null
        let tries = 0
        let gone = false
        const load = () => load_part( name ).then( () => gone || set_ready( true ), () => {
            if( gone ) return
            if( ++tries === 2 ) reload_into_new_version()
            timer = setTimeout( load, RETRY_MS )
        } )
        load()
        return () => {
            gone = true
            clearTimeout( timer )
        }
    }, [] )

    const Component = loaded[ name ]?.[ component ]
    return Component ? <Component { ...props } /> : <Waiting { ...props } />

}
