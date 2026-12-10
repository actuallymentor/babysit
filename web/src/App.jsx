import { useEffect, useState } from 'react'
import { BrowserRouter } from 'react-router-dom'
import { api } from './modules/api.js'
import { set_state } from './modules/store.js'
import { activate_update, force_update, register_pwa } from './modules/pwa.js'
import { use_install } from './hooks/use_install.js'
import { Shell } from './components/organisms/Shell.jsx'
import { use_reading_preferences } from './hooks/use_reading_preferences.js'
import { Notice } from './components/atoms/Notice.jsx'
import { LoginPage } from './components/pages/LoginPage.jsx'
import { Routes } from './routes/Routes.jsx'

/** Owns authentication and PWA lifecycle state. */
export function App() {
    const [ identity, set_identity ] = useState( null )
    const [ is_loading, set_is_loading ] = useState( true )
    const [ unreachable, set_unreachable ] = useState( null )
    const [ has_update, set_has_update ] = useState( false )
    const { can_install, install } = use_install()

    // The role gates write-only controls (artifact Submit, Make public, Delete)
    useEffect( () => set_state( { role: identity?.role || null } ), [ identity ] )
    const reading = use_reading_preferences()

    useEffect( () => {
        const expire_authentication = () => set_identity( null )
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
        register_pwa( set_has_update )
        window.addEventListener( `babysit-auth-expired`, expire_authentication )
        return () => {
            clearTimeout( retry_timer )
            window.removeEventListener( `babysit-auth-expired`, expire_authentication )
        }
    }, [] )

    const login = async token => set_identity( await api( `/api/login`, { body: JSON.stringify( { token } ), method: `POST` } ) )
    const logout = async () => {
        await api( `/api/logout`, { body: `{}`, method: `POST` } )
        set_identity( null )
    }
    const update = async () => {
        await activate_update()
        set_has_update( false )
    }

    if( is_loading && unreachable ) return <Notice $error role="alert">{ unreachable }. Retrying…</Notice>
    if( is_loading ) return <Notice role="status">Opening Babysit…</Notice>
    if( !identity ) return <LoginPage login={ login } />

    return <BrowserRouter>
        <Shell has_update={ has_update } menu={ { can_install, force_update, install, logout, reading } } update={ update }>
            <Routes />
        </Shell>
    </BrowserRouter>
}
