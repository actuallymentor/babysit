import { registerSW } from 'virtual:pwa-register'
import { writes_in_flight } from './api.js'
import { has_kept_prompt } from './report_prompt.js'
import { capture_resume, is_restoring } from './resume.js'
import { get_state } from './store.js'

const CHECK_EVERY_MS = 5 * 60 * 1_000
const CHECK_GAP_MS = 30_000
const NAV_WINDOW_MS = 1_500
const IDLE_MS = 10 * 60 * 1_000
const POLL_MS = 500

let update_app = async () => undefined

// ── Finding updates ─────────────────────────────────────────────────

/**
 * Ask the server for a new worker on a timer and whenever the app wakes
 * (tab shown, network back, live stream reconnected after a redeploy).
 * Throttled: wake-ups cluster, one fetch of sw.js per CHECK_GAP_MS is plenty.
 */
const watch_for_updates = registration => {

    let checked_at = 0
    const check = () => {
        if( Date.now() - checked_at < CHECK_GAP_MS ) return
        checked_at = Date.now()
        registration.update().catch( () => { /* Offline: the next wake retries */ } )
    }

    window.setInterval( check, CHECK_EVERY_MS )
    window.addEventListener( `online`, check )
    window.addEventListener( `babysit-live-open`, check )
    document.addEventListener( `visibilitychange`, () => document.visibilityState === `visible` && check() )

}

// ── When to swap ────────────────────────────────────────────────────

// What the person is doing; programmatic scrolling (timeline pinning) is not them
const activity = { at: Date.now(), typed_at: 0, nav_at: 0, composing: false, pressing: false }

const track_activity = () => {
    const touch = () => activity.at = Date.now()
    const type = () => Object.assign( activity, { at: Date.now(), typed_at: Date.now() } )
    const options = { capture: true, passive: true }
    ;[ `wheel`, `touchmove` ].forEach( name => window.addEventListener( name, touch, options ) )
    // Trusted only: a restore refilling fields is not the person typing
    ;[ `keydown`, `input` ].forEach( name => window.addEventListener( name, event => event.isTrusted && type(), options ) )
    window.addEventListener( `pointerdown`, () => Object.assign( activity, { pressing: true, at: Date.now() } ), options )
    window.addEventListener( `pointerup`, () => Object.assign( activity, { pressing: false, at: Date.now() } ), options )
    window.addEventListener( `pointercancel`, () => activity.pressing = false, options )
    window.addEventListener( `compositionstart`, () => activity.composing = true, options )
    window.addEventListener( `compositionend`, () => Object.assign( activity, { composing: false, at: Date.now() } ), options )

    // Leaving the window can swallow pointerup/compositionend: let them go after a
    // moment (a hidden page mid-IME still gets to commit its text first)
    const let_go = () => setTimeout( () => Object.assign( activity, { pressing: false, composing: false } ), 2_000 )
    window.addEventListener( `blur`, let_go )
    document.addEventListener( `visibilitychange`, () => document.hidden && let_go() )
}

/**
 * One rule for every tab:
 * - never with a yes/no question open (its answer is a live callback), an
 *   editor whose state can't be carried (`data-unsaved`: attachments, the
 *   new-thread sheet…), a write still on the wire, nor mid-IME or mid-press
 * - a hidden page goes at once
 * - a visible one goes with a navigation: right after moving to another
 *   page (NAV_WINDOW_MS, unless typing started), the reload reads as part of
 *   that page load. Or, as a last resort, after IDLE_MS untouched with no
 *   sheet open (someone may be reading one). Reading never counts as a break.
 */
const can_swap = () => {
    const { ui, launches, follows } = get_state()
    if( ui.confirm || document.querySelector( `[data-unsaved]` ) || writes_in_flight() || is_restoring() ) return false
    // Launches and host results are awaited in memory: a reload would drop their outcome
    if( launches.length || Object.keys( follows ).length ) return false
    // A report prompt edit kept in memory outlives its dialog and thread page
    if( has_kept_prompt() ) return false
    if( activity.composing || activity.pressing ) return false
    if( document.visibilityState === `hidden` ) return true
    const just_moved = Date.now() - activity.nav_at < NAV_WINDOW_MS && activity.typed_at <= activity.nav_at
    const left_alone = Date.now() - activity.at >= IDLE_MS && !document.querySelector( `dialog[open]` )
    return just_moved || left_alone
}

// ── Applying updates ────────────────────────────────────────────────

/*
 * A waiting worker takes over at once: the open page keeps running its
 * already-loaded bundle (a single file, no lazy chunks, checked in the update
 * e2e), so nothing breaks under it. Only the reload into the new version waits
 * for a break. Every tab hears the takeover through controllerchange, also
 * tabs that never saw the worker waiting.
 */
let reload_wanted = false
let reloading = false
let poller = 0

const attempt = () => {
    if( !reload_wanted || reloading || !can_swap() ) return
    // Leaving for another page: that page hasn't scrolled anywhere yet, so its scroll isn't saved
    const navigating = Date.now() - activity.nav_at < NAV_WINDOW_MS
    if( !capture_resume( get_state().ui, { panes: !navigating } ) ) return
    reloading = true
    window.clearInterval( poller )
    window.location.reload()
}

const want_reload = () => {
    reload_wanted = true
    poller ||= window.setInterval( attempt, POLL_MS )
    attempt()
}

/** The app moved to another page (called from the router): the moment to slip an update in. */
export const navigated = () => {
    activity.nav_at = Date.now()
    attempt()
}

/** Registers the service worker; new versions take over and reload at a natural break, keeping the open page. */
export const register_pwa = () => {

    track_activity()
    document.addEventListener( `visibilitychange`, attempt )

    // Every takeover means a new version, except the first claim of a page
    // that loaded with no worker at all (first visit, after force_update): that
    // worker serves the very build this page runs. A hard reload also boots
    // uncontrolled, but its registration is already active: its next takeover is real.
    if( `serviceWorker` in navigator ) {
        let baseline = false
        if( !navigator.serviceWorker.controller ) navigator.serviceWorker.getRegistration()
            .then( registration => baseline = !registration?.active )
            .catch( () => undefined )
        navigator.serviceWorker.addEventListener( `controllerchange`, () => {
            if( baseline ) baseline = false
            else want_reload()
        } )
    }

    update_app = registerSW( {
        immediate: true,
        onNeedRefresh: () => update_app( true ),
        // Reloads go through our break gate, not the plugin's instant one
        onNeedReload: () => undefined,
        onRegisteredSW: ( _, registration ) => registration && watch_for_updates( registration ),
    } )

}

/** Removes every old app worker/cache and reloads from the network, keeping what is open. */
export const force_update = async () => {

    const registrations = `serviceWorker` in navigator ? await navigator.serviceWorker.getRegistrations() : []
    await Promise.all( registrations.map( registration => registration.unregister() ) )

    const cache_names = `caches` in window ? await caches.keys() : []
    await Promise.all( cache_names.map( cache_name => caches.delete( cache_name ) ) )

    reloading = true
    capture_resume( get_state().ui )
    window.location.reload()

}
