import { useEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { open_search } from '../components/molecules/SidebarSearch.jsx'
import { mark_read } from '../modules/actions.js'
import { get_state, set_state, set_ui, start_live, use_store } from '../modules/store.js'
import { needs_count, select_model } from '../modules/triage.js'
import { MAC } from '../modules/format.js'

/** Thread the keyboard acts on: the open one, else the list cursor. */
const target_row = pathname => {
    const model = select_model( get_state() )
    const open_id = pathname.match( /^\/t\/([^/]+)/ )?.[ 1 ]
    const id = open_id || get_state().ui.cursor
    return model.rows.find( row => row.thread_id === id ) || null
}

const typing = element => element?.closest?.( `input, textarea, select, [contenteditable='true']` )

/**
 * Global keyboard: j/k move, Enter open, e done → next, c new, n note,
 * / search, ⌘K palette, ⌘B board, ? help.
 */
export const use_shortcuts = () => {

    const navigate = useNavigate()
    const { pathname } = useLocation()
    const path_ref = useRef( pathname )
    path_ref.current = pathname

    useEffect( () => {

        const keydown = event => {

            // An artifact in its own tab: no list to move in, and leaving would drop unsent answers
            if( path_ref.current.startsWith( `/artifact/` ) ) return

            // The platform's command key: ⌘ on Apple, Ctrl elsewhere. On a Mac, Ctrl+K/B
            // stay emacs kill-line / back-char while typing
            const command = MAC ? event.metaKey : event.ctrlKey

            // ⌘K / Ctrl-K works everywhere, even mid-typing
            if( command && !event.altKey && !event.shiftKey && event.key.toLowerCase() === `k` ) {
                event.preventDefault()
                return set_ui( ui => ( { palette: !ui.palette } ) )
            }

            // ⌘B / Ctrl-B: the board, also mid-typing. An open dialog keeps its draft, so it wins
            if( command && !event.altKey && !event.shiftKey && event.key.toLowerCase() === `b` ) {
                if( document.querySelector( `dialog[open]` ) ) return
                event.preventDefault()
                return navigate( `/` )
            }
            if( event.metaKey || event.ctrlKey || event.altKey ) return
            if( typing( event.target ) ) {
                if( event.key === `Escape` ) event.target.blur()
                return
            }
            if( document.querySelector( `dialog[open], form[data-mode="full"]` ) ) return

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
                c: () => set_ui( { sheet: {} } ),
                // Note to self on the open thread: the post-it editor lives in the thread view
                n: () => {
                    const open_id = path_ref.current.match( /^\/t\/([^/]+)/ )?.[ 1 ]
                    if( !open_id ) return
                    // Already open (e.g. after Escape blurred it): just focus the field
                    if( ui.note_edit === open_id ) return document.querySelector( `textarea[data-note]` )?.focus()
                    set_ui( { note_edit: open_id } )
                },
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
 * App lifecycle signals: open the live connection, mirror the needs-you
 * count in the tab title and PWA badge. Launches never navigate.
 * @param {string|null} [title] - Names the tab instead (an artifact in its own tab)
 */
export const use_app_signals = ( title = null ) => {

    const count = use_store( state => needs_count( select_model( state ) ) )

    useEffect( () => {
        start_live()
    }, [] )

    // Tab title + app badge = needs-you count; no push of any kind
    useEffect( () => {
        document.title = title || ( count ? `(${ count }) Babysit` : `Babysit` )
        if( count && navigator.setAppBadge ) navigator.setAppBadge( count ).catch( () => {} )
        if( !count && navigator.clearAppBadge ) navigator.clearAppBadge().catch( () => {} )
    }, [ count, title ] )

}

// setTimeout overflows past ~24.8 days: wait in chunks (each tick re-arms)
const MAX_TIMER = 2 ** 31 - 1

/**
 * Wake snoozes on time: when the soonest one runs out, bump the store's
 * wake tick so the model re-derives (Idle → top of Needs you) without
 * waiting for the next snapshot. Armed from what the model still shows as
 * snoozed, so a deadline that slipped by between renders fires at once;
 * keyed on the tick too, as prefs keep their identity across one. A tab
 * coming back (sleep, throttled timers) re-derives right away.
 */
const select_next_snooze = state => {
    const { rows } = select_model( state )
    let soonest = null
    for( const row of rows ) {
        // Kept in Idle with no end: nothing to wait for
        if( Number.isFinite( row.snoozed ) && ( soonest === null || row.snoozed < soonest ) ) soonest = row.snoozed
    }
    return soonest
}

export const use_snooze_wake = () => {
    // Narrow primitive selector keeps Shell from re-rendering on every snapshot tick
    const at = use_store( select_next_snooze )
    const tick = use_store( state => state.wake_tick )

    useEffect( () => {
        if( !at ) return
        const timer = setTimeout( () => set_state( { wake_tick: get_state().wake_tick + 1 } ), Math.min( Math.max( at - Date.now() + 50, 0 ), MAX_TIMER ) )
        return () => clearTimeout( timer )
    }, [ at, tick ] )

    useEffect( () => {
        const back = () => {
            if( document.visibilityState !== `visible` ) return
            // Skip waking when nothing is snoozed so tab switches don't rebuild the whole model
            if( select_next_snooze( get_state() ) !== null ) set_state( { wake_tick: get_state().wake_tick + 1 } )
        }
        document.addEventListener( `visibilitychange`, back )
        return () => document.removeEventListener( `visibilitychange`, back )
    }, [] )
}
