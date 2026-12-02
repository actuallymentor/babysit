import { useEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { open_search } from '../components/molecules/SidebarSearch.jsx'
import { close, mark_read, restart, toggle_freeze } from '../modules/actions.js'
import { DESKTOP_QUERY } from './use_media.js'
import { get_state, on_launch_result, patch_prefs, set_ui, start_live, use_store } from '../modules/store.js'
import { select_model } from '../modules/triage.js'

const AWAY_MS = 2 * 60 * 60_000
const PRESENCE_EVERY_MS = 5 * 60_000
const PRESENCE_KEY = `babysit.presence_at`

// Private mode or blocked storage: the host stamp alone throttles
const read_presence = () => {
    try {
        return Number( localStorage.getItem( PRESENCE_KEY ) ) || 0
    } catch {
        return 0
    }
}
const write_presence = at => {
    try {
        localStorage.setItem( PRESENCE_KEY, String( at ) )
    } catch { /* see read_presence */ }
}

/** Thread the keyboard acts on: the open one, else the list cursor. */
const target_row = pathname => {
    const model = select_model( get_state() )
    const open_id = pathname.match( /^\/t\/([^/]+)/ )?.[ 1 ]
    const id = open_id || get_state().ui.cursor
    return model.rows.find( row => row.thread_id === id ) || null
}

const typing = element => element?.closest?.( `input, textarea, select, [contenteditable='true']` )

/**
 * Global keyboard: j/k move, Enter open, e done → next, x close (confirms),
 * r restart, f freeze, n new, / search, ⌘K palette, ? help.
 */
export const use_shortcuts = () => {

    const navigate = useNavigate()
    const { pathname } = useLocation()
    const path_ref = useRef( pathname )
    path_ref.current = pathname

    useEffect( () => {

        const keydown = event => {

            // ⌘K / Ctrl-K works everywhere, even mid-typing
            if( ( event.metaKey || event.ctrlKey ) && event.key.toLowerCase() === `k` ) {
                event.preventDefault()
                return set_ui( ui => ( { palette: !ui.palette } ) )
            }
            if( event.metaKey || event.ctrlKey || event.altKey ) return
            if( typing( event.target ) ) {
                if( event.key === `Escape` ) event.target.blur()
                return
            }
            if( document.querySelector( `dialog[open]` ) ) return

            const { ui } = get_state()
            const model = select_model( get_state() )
            const row = target_row( path_ref.current )

            const move = step => {
                const order = ui.order || []
                if( !order.length ) return
                const at = order.indexOf( ui.cursor )
                const next = order[ at === -1 ? 0 : Math.max( 0, Math.min( order.length - 1, at + step ) ) ]
                set_ui( { cursor: next } )
                document.querySelector( `[data-thread="${ next }"]` )?.scrollIntoView( { block: `nearest` } )
            }

            const actions = {
                j: () => move( 1 ),
                k: () => move( -1 ),
                ArrowDown: () => move( 1 ),
                ArrowUp: () => move( -1 ),
                Enter: () => ui.cursor && navigate( `/t/${ ui.cursor }` ),
                e: () => {
                    if( !row ) return
                    mark_read( row.session )
                    const next = model.needs.find( candidate => candidate.thread_id !== row.thread_id )
                    if( next ) navigate( `/t/${ next.thread_id }` )
                    else navigate( `/` )
                },
                x: () => row && close( row.session ),
                r: () => row && restart( row.session ),
                f: () => row && toggle_freeze( row.session ),
                n: () => set_ui( { sheet: {} } ),
                // Search hides behind a magnifier: open the field (phone: on the Threads tab)
                '/': () => {
                    // Collapsed sidebar never expands by itself: search through the palette
                    if( document.querySelector( `[data-rail]` ) ) return set_ui( { palette: true } )
                    if( !document.querySelector( `[data-sidebar]` ) && window.location.pathname !== `/threads` ) navigate( `/threads` )
                    open_search()
                },
                '?': () => set_ui( { help: true } ),
            }

            const action = actions[ event.key ]
            // Arrows keep scrolling the page unless a list cursor exists
            if( !action || event.key.startsWith( `Arrow` ) && !ui.order?.length ) return
            if( event.key === `Enter` && event.target.closest?.( `a, button` ) ) return
            event.preventDefault()
            action()

        }

        document.addEventListener( `keydown`, keydown )
        return () => document.removeEventListener( `keydown`, keydown )

    }, [] )

}

/**
 * App lifecycle signals: open the live connection, follow launches to their
 * thread, mirror the needs-you count in the tab title and PWA badge, record
 * presence (throttled, host-synced) and open the brief after 2 h away (desktop only).
 */
export const use_app_signals = () => {

    const navigate = useNavigate()
    const count = use_store( state => select_model( state ).needs.length )
    // Fresh host prefs only: the cached snapshot would misjudge presence and the brief
    const prefs_loaded = use_store( state => Boolean( state.snapshot?.prefs ) && state.loaded && !state.stale )
    const checked = useRef( false )

    useEffect( () => {
        start_live()
        on_launch_result( thread_id => navigate( `/t/${ thread_id }` ) )
    }, [] )

    // Tab title + app badge = needs-you count; no push of any kind
    useEffect( () => {
        document.title = count ? `(${ count }) Babysit` : `Babysit`
        if( count && navigator.setAppBadge ) navigator.setAppBadge( count ).catch( () => {} )
        if( !count && navigator.clearAppBadge ) navigator.clearAppBadge().catch( () => {} )
    }, [ count ] )

    // Brief after a long absence, judged once against the host's last presence
    useEffect( () => {
        if( !prefs_loaded || checked.current ) return
        checked.current = true
        const { last_active_at } = select_model( get_state() ).prefs
        // Phones open straight to the list: the brief would cover the whole screen
        const desktop = window.matchMedia( DESKTOP_QUERY ).matches
        if( desktop && last_active_at && Date.now() - last_active_at >= AWAY_MS ) set_ui( { brief: true } )

        // At most one write per PRESENCE_EVERY_MS across reloads, tabs and devices:
        // this browser's last write and the host's stamp both count
        const mark_present = () => {
            const stamped = Math.max( read_presence(), select_model( get_state() ).prefs.last_active_at || 0 )
            if( document.visibilityState !== `visible` || Date.now() - stamped < PRESENCE_EVERY_MS ) return
            write_presence( Date.now() )
            patch_prefs( { last_active_at: new Date().toISOString() } )
        }
        mark_present()
        const timer = setInterval( mark_present, 60_000 )
        document.addEventListener( `visibilitychange`, mark_present )
        return () => {
            clearInterval( timer )
            document.removeEventListener( `visibilitychange`, mark_present )
        }
    }, [ prefs_loaded ] )

}
