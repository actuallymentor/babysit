import { useEffect, useRef, useState } from 'react'
import { BrowserRouter, useLocation } from 'react-router-dom'
import { api } from './modules/api.js'
import { adopt_identity, first_data, forget_identity_data, last_identity, reset_ui, set_state, sign_out_live, use_store } from './modules/store.js'
import { fetch_rest } from './later.jsx'
import { force_update, navigated, register_pwa } from './modules/pwa.js'
import { flush_clips, start_voice } from './modules/voice.js'
import { discard_resume, restore_caret } from './modules/resume.js'
import { use_install } from './hooks/use_install.js'
import { Shell } from './components/organisms/Shell.jsx'
import { use_reading_preferences } from './hooks/use_reading_preferences.js'
import { Notice } from './components/atoms/Notice.jsx'
import { InvitePage } from './components/pages/InvitePage.jsx'
import { LoginPage } from './components/pages/LoginPage.jsx'
import { load_users, normalize_me } from './modules/users.js'
import { Routes } from './routes/Routes.jsx'

// Signed out: nothing from an update snapshot or open overlays carries to the next sign-in
const forget_open_state = () => {
    discard_resume()
    reset_ui()
    sign_out_live()
}

// Tells the PWA when the person moves to another page: a pending update reloads
// then. Layout effect: the reload starts before the new page paints, so it reads
// as one page load. The first run is boot, not a move, and is skipped.
function NavigationSignal() {
    const { pathname } = useLocation()
    const booted = useRef( false )
    // A passive effect: the page just left has run its cleanups (use_draft forgets) by now
    useEffect( () => {
        if( booted.current ) navigated()
        booted.current = true
    }, [ pathname ] )
    return null
}

// Someone signed in: another person's cached snapshot, prefs and outbox go first
const signed_in = found => {
    adopt_identity( found )
    return found
}

/** Owns authentication and the PWA lifecycle (updates reload themselves, see pwa.js). */
export function App() {
    // Known from the last visit: the app is there at once, while the server confirms it
    const [ identity, set_identity ] = useState( last_identity )
    const [ is_loading, set_is_loading ] = useState( !identity )
    const [ unreachable, set_unreachable ] = useState( null )
    // A colleague's invite link: its own page, signed in or not, until the key is set
    const [ inviting, set_inviting ] = useState( () => window.location.pathname === `/invite` )
    const { can_install, install } = use_install()

    // The role gates write-only controls (artifact Submit, Make public, Delete);
    // who it is (admin or a colleague) gates what lists and sheets offer
    useEffect( () => {
        const me = identity ? normalize_me( identity ) : null
        set_state( { role: identity?.role || null, me, users: [] } )
    }, [ identity ] )

    // The admin's owner pills and console name colleagues. Again once the server answered: opened offline, there were none to get
    const confirmed = use_store( state => state.confirmed )
    useEffect( () => {
        const me = identity ? normalize_me( identity ) : null
        if( me?.admin && me.multi ) load_users().then( users => users.length && set_state( { users } ) )
    }, [ identity, confirmed ] )
    const reading = use_reading_preferences()

    useEffect( () => {
        const expire_authentication = () => {
            forget_open_state()
            set_identity( null )
        }
        let retry_timer = null

        // Only a real 401 means logged out. A redeploy (502), a cold proxy, or a
        // stalled mobile connection keeps retrying instead of showing login.
        const load_identity = ( attempt = 0 ) => api( `/api/me` )
            .then( found => {
                signed_in( found )
                // The same person as last time: nothing to draw again
                set_identity( known => JSON.stringify( known ) === JSON.stringify( found ) ? known : found )
                set_unreachable( null )
                set_is_loading( false )
                // Voice messages an earlier page could not send
                flush_clips()
            } )
            .catch( failure => {
                if( failure.status_code === 401 ) {
                    forget_open_state()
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
        // The first screen has the line to itself, then the other parts of the app, then the
        // offline copy, which finds them in the browser's cache
        const settled = first_data().then( fetch_rest )
        register_pwa( { first_visit: settled } )
        start_voice()
        window.addEventListener( `babysit-auth-expired`, expire_authentication )
        return () => {
            clearTimeout( retry_timer )
            window.removeEventListener( `babysit-auth-expired`, expire_authentication )
        }
    }, [] )

    // After an update reload: the caret goes back into the field it was in
    const signed = Boolean( identity )
    useEffect( () => {
        if( signed ) restore_caret()
    }, [ signed ] )

    const login = async token => set_identity( signed_in( await api( `/api/login`, { body: JSON.stringify( { token } ), method: `POST` } ) ) )
    const logout = async () => {
        // Logged out already, by the server: this browser still has to forget
        await api( `/api/logout`, { body: `{}`, method: `POST` } ).catch( error => {
            if( error.status_code !== 401 ) throw error
        } )
        forget_open_state()
        // Nothing of theirs stays in this browser for the next person
        forget_identity_data()
        set_identity( null )
    }

    const invited = found => {
        set_identity( signed_in( found ) )
        set_inviting( false )
    }

    if( inviting ) return <InvitePage done={ invited } />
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
