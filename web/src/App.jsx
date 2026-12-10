import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { BrowserRouter, useLocation } from 'react-router-dom'
import { api } from './modules/api.js'
import { force_update, navigated, register_pwa } from './modules/pwa.js'
import { discard_resume, restore_fields } from './modules/resume.js'
import { reset_ui, set_state } from './modules/store.js'
import { use_install } from './hooks/use_install.js'
import { Shell } from './components/organisms/Shell.jsx'
import { use_reading_preferences } from './hooks/use_reading_preferences.js'
import { Notice } from './components/atoms/Notice.jsx'
import { LoginPage } from './components/pages/LoginPage.jsx'
import { Routes } from './routes/Routes.jsx'

// Tells the PWA when the person moves to another page: a pending update reloads
// then. Layout effect: the reload starts before the new page paints, so it reads
// as one page load. The first run is boot, not a move, and is skipped.
function NavigationSignal() {
    const { pathname } = useLocation()
    const booted = useRef( false )
    useLayoutEffect( () => {
        if( booted.current ) navigated()
        booted.current = true
    }, [ pathname ] )
    return null
}

/** Owns authentication and the PWA lifecycle (updates reload themselves, see pwa.js). */
export function App() {
    const [ identity, set_identity ] = useState( null )
    const [ is_loading, set_is_loading ] = useState( true )
    const [ unreachable, set_unreachable ] = useState( null )
    const { can_install, install } = use_install()

    // The role gates write-only controls (artifact Submit, Make public, Delete)
    useEffect( () => set_state( { role: identity?.role || null } ), [ identity ] )
    const reading = use_reading_preferences()

    useEffect( () => {
        // Signed out: an update snapshot must not refill the next sign-in's screen
        const expire_authentication = () => {
            discard_resume()
            reset_ui()
            set_identity( null )
        }
        let retry_timer = null

        // Only a real 401 means logged out. A redeploy (502), a cold proxy, or a
        // stalled mobile connection keeps retrying instead of showing login.
        const load_identity = ( attempt = 0 ) => api( `/api/me` )
            .then( found => {
                set_identity( found )
                set_unreachable( null )
                set_is_loading( false )
            } )
            .catch( failure => {
                if( failure.status_code === 401 ) {
                    discard_resume()
                    reset_ui()
                    set_identity( null )
                    set_unreachable( null )
                    set_is_loading( false )
                    return
                }
                // The cached PWA shell loads offline, so say why we are stuck
                set_unreachable( failure.status_code ? `Babysit server error (${ failure.status_code })` : `Can't reach the Babysit server` )
                retry_timer = setTimeout( () => load_identity( attempt + 1 ), Math.min( 1_000 * 2 ** attempt, 15_000 ) )
            } )

        load_identity()
        register_pwa()
        window.addEventListener( `babysit-auth-expired`, expire_authentication )
        return () => {
            clearTimeout( retry_timer )
            window.removeEventListener( `babysit-auth-expired`, expire_authentication )
        }
    }, [] )

    const login = async token => set_identity( await api( `/api/login`, { body: JSON.stringify( { token } ), method: `POST` } ) )
    const logout = async () => {
        await api( `/api/logout`, { body: `{}`, method: `POST` } )
        discard_resume()
        reset_ui()
        set_identity( null )
    }

    // After an update reload, refill what was typed once the app is on screen
    const signed_in = Boolean( identity )
    useEffect( () => {
        if( signed_in ) restore_fields()
    }, [ signed_in ] )

    if( is_loading && unreachable ) return <Notice $error role="alert">{ unreachable }. Retrying…</Notice>
    if( is_loading ) return <Notice role="status">Opening Babysit…</Notice>
    if( !identity ) return <LoginPage login={ login } />

    return <BrowserRouter>
        <NavigationSignal />
        <Shell menu={ { can_install, force_update, install, logout, reading } }>
            <Routes />
        </Shell>
    </BrowserRouter>
}
